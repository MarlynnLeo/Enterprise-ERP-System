/**
 * aiAgentController.js
 * @description Kacon ERP 内置 AI 智能体与 API 集中配置控制器
 * 支持标准 JSON 响应与 SSE (Server-Sent Events) 实时工具轨迹/流式回复双模式
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const AiSettingsService = require('../../../services/ai/AiSettingsService');
const AIChatHistoryService = require('../../../services/ai/AIChatHistoryService');
const {
  confirmWriteSqlOperation,
  cancelWriteSqlOperation,
  getWriteSqlOperation,
} = require('../../../services/ai/KaconErpTools');

function isModelNotFoundUpstreamError(error) {
  const errObj =
    error?.data && typeof error.data === 'object' && !Array.isArray(error.data)
      ? error.data.error
      : null;
  if (!errObj || typeof errObj !== 'object' || Array.isArray(errObj)) return false;
  const errCode = typeof errObj.code === 'string' ? errObj.code.trim().toLowerCase() : '';
  const errMsg = typeof errObj.message === 'string' ? errObj.message : '';
  return errCode === 'model_not_found' || /\bmodel\b.*(?:does not exist|not found)/i.test(errMsg);
}

function resolveSanitizedErrorPayload(error, defaultMessage = '操作失败') {
  const err = error && typeof error === 'object' ? error : {};
  const status = [400, 401, 403, 404, 409].includes(err.statusCode) ? err.statusCode : 503;
  let message = defaultMessage;
  if (status < 500) {
    message = err.message || defaultMessage;
  } else if (
    [
      'ECONNRESET',
      'ETIMEDOUT',
      'ECONNREFUSED',
      'EPIPE',
      'ENOTFOUND',
      'EAI_AGAIN',
      'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC',
      'UPSTREAM_NETWORK_RESET',
      'UPSTREAM_NETWORK_ERROR',
    ].includes(err.code)
  ) {
    message = 'AI 服务上游网络连接异常或被对端重置，已自动重试未果，请稍后重新发送。';
  } else if (err.status === 404 && isModelNotFoundUpstreamError(err)) {
    message = '当前配置的 AI 模型不存在，请在 AI 设置中点击「获取模型」重新选择可用模型。';
  } else if (err.status === 401 || err.status === 403) {
    message = 'AI 服务认证失败，请检查 AI 设置中的 API 密钥或模型访问权限。';
  } else if (err.status === 429) {
    message = 'AI 服务请求过于频繁或额度不足，请稍后重试。';
  } else if (err.message && err.statusCode === 503) {
    message = err.message;
  }
  const errorCode =
    status < 500 ? err.code || 'BUSINESS_ERROR' : err.code || 'SERVER_ERROR';
  return { status, message, errorCode };
}

function respondError(res, error, defaultMessage = '操作失败') {
  const { status, message, errorCode } = resolveSanitizedErrorPayload(error, defaultMessage);
  if (status >= 500) {
    return res.status(status).json({
      success: false,
      message,
      errorCode,
      code: errorCode,
      timestamp: new Date().toISOString(),
    });
  }
  return ResponseHandler.error(res, message, errorCode, status);
}

function writeSseFrame(res, payload) {
  if (res.writableEnded || res.destroyed) return;
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
  if (typeof res.flush === 'function') {
    res.flush();
  }
}

const aiAgentController = {
  async chat(req, res) {
    const body = req.body || {};
    const useStream =
      body.stream === true ||
      /\btext\/event-stream\b/i.test(String(req.headers?.accept || ''));

    const sanitizeChatErr = (err) =>
      resolveSanitizedErrorPayload(err, 'AI 服务暂时不可用，请稍后重试').message;

    if (!useStream) {
      try {
        const result = await AIChatHistoryService.chat(body, req, undefined, {
          sanitizeErrorMessage: sanitizeChatErr,
        });
        return ResponseHandler.success(res, result);
      } catch (error) {
        if (req.aborted || res.destroyed) return;
        logger.error('AI 对话失败', {
          code: error?.code,
          status: error?.statusCode || error?.status,
        });
        return respondError(res, error, 'AI 服务暂时不可用，请稍后重试');
      }
    }

    // SSE 实时流式模式：先校验输入非空，确保 400 能以标准 HTTP 状态码返回
    const trimmedMessage = typeof body.message === 'string' ? body.message.trim() : '';
    if (!trimmedMessage || trimmedMessage.length > 8000) {
      return ResponseHandler.error(
        res,
        !trimmedMessage ? '请输入对话内容' : '单次提问内容不能超过 8000 字符',
        'VALIDATION_ERROR',
        400
      );
    }

    res.status(200);
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') {
      res.flushHeaders();
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded && !res.destroyed) {
        res.write(': keepalive\n\n');
      }
    }, 15000);

    try {
      const result = await AIChatHistoryService.chat(body, req, undefined, {
        sanitizeErrorMessage: sanitizeChatErr,
        onEvent: (evt) => writeSseFrame(res, evt),
      });
      writeSseFrame(res, { type: 'done', data: result });
    } catch (error) {
      if (!req.aborted && !res.destroyed && error?.code !== 'ABORT_ERR') {
        logger.error('AI 流式对话失败', {
          code: error?.code,
          status: error?.statusCode || error?.status,
        });
        const sanitized = resolveSanitizedErrorPayload(error, 'AI 服务暂时不可用，请稍后重试');
        writeSseFrame(res, {
          type: 'error',
          status: sanitized.status,
          code: sanitized.errorCode,
          message: sanitized.message,
        });
      }
    } finally {
      clearInterval(heartbeat);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  },

  async getHistory(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.get(req, req.query));
    } catch (error) {
      return respondError(res, error, 'AI 历史记录暂时无法加载，请稍后重试');
    }
  },

  async listSessions(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.listSessions(req, req.query));
    } catch (error) {
      return respondError(res, error, 'AI 对话列表暂时无法加载，请稍后重试');
    }
  },

  async createSession(req, res) {
    try {
      return ResponseHandler.success(
        res,
        await AIChatHistoryService.createSession(req),
        '已新建对话'
      );
    } catch (error) {
      return respondError(res, error, '新建 AI 对话失败，请稍后重试');
    }
  },

  async deleteSession(req, res) {
    try {
      return ResponseHandler.success(
        res,
        await AIChatHistoryService.deleteSession(req, req.params.generation),
        '已删除对话记录'
      );
    } catch (error) {
      return respondError(res, error, '删除对话记录失败，请稍后重试');
    }
  },

  async clearHistory(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.clear(req));
    } catch (error) {
      return respondError(res, error, 'AI 历史记录暂时无法清空，请稍后重试');
    }
  },

  async confirmOperation(req, res) {
    try {
      const body = req.body || {};
      const result = await confirmWriteSqlOperation(req.params.id, body.confirmationToken, req);
      return ResponseHandler.success(res, result, '写 SQL 操作已执行完成');
    } catch (error) {
      logger.error('AI 写 SQL 确认执行失败', {
        operationId: req.params.id,
        code: error?.code,
      });
      return respondError(res, error, '确认执行失败，请检查操作状态');
    }
  },

  async cancelOperation(req, res) {
    try {
      const result = await cancelWriteSqlOperation(req.params.id, req);
      return ResponseHandler.success(res, result, '已取消该写 SQL 操作');
    } catch (error) {
      return respondError(res, error, '取消操作失败');
    }
  },

  async getOperation(req, res) {
    try {
      const result = await getWriteSqlOperation(req.params.id, req);
      return ResponseHandler.success(res, result);
    } catch (error) {
      return respondError(res, error, '无法获取操作记录');
    }
  },

  async getConfig(req, res) {
    try {
      const config = await AiSettingsService.getConfig();
      return ResponseHandler.success(res, config);
    } catch (error) {
      logger.error('获取 AI 配置失败', { code: error?.code });
      return respondError(res, error, '获取 AI 配置失败');
    }
  },

  async saveConfig(req, res) {
    try {
      const result = await AiSettingsService.saveConfig(req.body);
      return ResponseHandler.success(res, result.data, result.message);
    } catch (error) {
      logger.error('保存 AI 配置失败', { code: error?.code });
      return respondError(res, error, '保存 AI 配置失败');
    }
  },

  async testConfig(req, res) {
    try {
      const testResult = await AiSettingsService.testConnection(req.body || {});
      return ResponseHandler.success(res, testResult, testResult.message);
    } catch (error) {
      logger.error('测试 AI 配置失败', { code: error?.code });
      return respondError(res, error, '测试 AI 连接失败');
    }
  },

  async fetchModels(req, res) {
    try {
      const result = await AiSettingsService.fetchModels(req.body || {});
      return ResponseHandler.success(res, result, result.message);
    } catch (error) {
      logger.error('获取 AI 模型列表失败', { code: error?.code });
      return respondError(res, error, '获取 AI 模型列表失败');
    }
  },
};

module.exports = aiAgentController;
