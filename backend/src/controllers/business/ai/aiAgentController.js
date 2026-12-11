/**
 * aiAgentController.js
 * @description 处理 AI Agent 对话与 API 集中配置管理的控制器
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const AiSettingsService = require('../../../services/ai/AiSettingsService');
const AIMutationOperationService = require('../../../services/ai/AIMutationOperationService');
const AIChatHistoryService = require('../../../services/ai/AIChatHistoryService');

async function updateHistoryOperation(id, result, req) {
  try {
    return await AIChatHistoryService.updateOperation(id, result, req);
  } catch (error) {
    // The business receipt is already committed. A history projection failure
    // must not turn the operation into a failure or encourage another write.
    logger.warn('AI操作历史等待恢复同步', {
      operationId: id,
      code: error.code || 'HISTORY_SYNC_FAILED',
    });
  }
}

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

function respondError(res, error, defaultMessage = '操作失败') {
  const status = [400, 401, 403, 404, 409].includes(error.statusCode) ? error.statusCode : 503;
  let message = defaultMessage;
  if (status < 500) {
    message = error.message;
  } else if (error.historyProjectionFailed === true) {
    message = error.historyOperationCheckpoint
      ? '聊天记录暂时无法同步，请重新打开聊天读取原操作回执，避免重复办理同一请求。'
      : '聊天记录暂时无法保存，请稍后重试读取历史。';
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
    ].includes(error.code)
  ) {
    message = 'AI 服务上游网络连接异常或被对端重置，已自动重试未果，请稍后重新发送。';
  } else if (error.status === 404 && isModelNotFoundUpstreamError(error)) {
    message = '当前配置的 AI 模型不存在，请在 AI 设置中点击「获取模型」重新选择可用模型。';
  } else if (error.status === 401 || error.status === 403) {
    message = 'AI 服务认证失败，请检查 AI 设置中的 API 密钥或模型访问权限。';
  } else if (error.status === 429) {
    message = 'AI 服务请求过于频繁或额度不足，请稍后重试。';
  } else if (error.message && error.statusCode === 503) {
    message = error.message;
  }
  if (error.operationId || error.transactionCommitted !== undefined) {
    if (status >= 500 && error.transactionCommitted === null)
      message = '提交结果尚未确认，请重新打开聊天读取原操作结果';
    return res.status(status).json({
      success: false,
      message,
      code: error.code || 'OPERATION_FAILED',
      errorCode: error.code || 'OPERATION_FAILED',
      timestamp: new Date().toISOString(),
      data: {
        operationId: error.operationId || null,
        transactionCommitted: error.transactionCommitted ?? null,
      },
    });
  }
  if (status >= 500) {
    const errorCode = error.code || 'SERVER_ERROR';
    return res.status(status).json({
      success: false,
      message,
      errorCode,
      code: errorCode,
      timestamp: new Date().toISOString(),
    });
  }
  return ResponseHandler.error(res, message, error.code || 'BUSINESS_ERROR', status);
}

const aiAgentController = {
  async confirmOperation(req, res) {
    try {
      const body = req.body || {};
      if (Object.keys(body).some((key) => key !== 'confirmationToken')) {
        throw Object.assign(new Error('确认时仅能提交预览的确认凭据'), {
          statusCode: 400,
          code: 'VALIDATION_ERROR',
          operationId: req.params.id,
          transactionCommitted: null,
        });
      }
      const result = await AIMutationOperationService.confirm(
        req.params.id,
        body.confirmationToken,
        req
      );
      const historyUpdate = await updateHistoryOperation(req.params.id, result, req);
      return ResponseHandler.success(res, {
        ...result,
        ...(historyUpdate ? { historyUpdate } : {}),
      });
    } catch (error) {
      logger.error('AI业务确认失败', { operationId: req.params.id, code: error.code });
      return respondError(res, error, '业务提交失败，请核对原操作结果');
    }
  },

  async getOperation(req, res) {
    try {
      const result = await AIMutationOperationService.get(req.params.id, req);
      const historyUpdate = await updateHistoryOperation(req.params.id, result, req);
      return ResponseHandler.success(res, {
        ...result,
        ...(historyUpdate ? { historyUpdate } : {}),
      });
    } catch (error) {
      return respondError(res, error, '暂时无法取得操作结果，请稍后核对');
    }
  },

  async getHistory(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.get(req, req.query));
    } catch (error) {
      return respondError(res, error, 'AI历史暂时无法加载，请稍后重试');
    }
  },

  async clearHistory(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.clear(req));
    } catch (error) {
      return respondError(res, error, 'AI历史暂时无法清空，请稍后重试');
    }
  },

  async importHistory(req, res) {
    try {
      return ResponseHandler.success(res, await AIChatHistoryService.import(req, req.body));
    } catch (error) {
      return respondError(res, error, '旧AI历史尚未迁移成功，请稍后重试');
    }
  },

  /**
   * 核心对话接口
   */
  async chat(req, res) {
    try {
      const result = await AIChatHistoryService.chat(req.body || {}, req);

      return ResponseHandler.success(res, result);
    } catch (error) {
      if (req.aborted || res.destroyed) return;
      logger.error('AI 对话失败', { code: error.code, status: error.statusCode });
      return respondError(res, error, 'AI 服务暂时不可用，请稍后重试');
    }
  },

  /**
   * 获取当前 AI 引擎与 API 基础配置
   */
  async getConfig(req, res) {
    try {
      const config = await AiSettingsService.getConfig();
      return ResponseHandler.success(res, config);
    } catch (error) {
      logger.error('获取 AI 配置失败', { code: error.code });
      return respondError(res, error, '获取 AI 配置失败');
    }
  },

  /**
   * 保存并热更新 AI 引擎配置
   */
  async saveConfig(req, res) {
    try {
      const result = await AiSettingsService.saveConfig(req.body);
      return ResponseHandler.success(res, result.data, result.message);
    } catch (error) {
      logger.error('保存 AI 配置失败', { code: error.code });
      return respondError(res, error, '保存 AI 配置失败');
    }
  },

  /**
   * 在线测试所选模型的聊天连接
   */
  async testConfig(req, res) {
    try {
      const testResult = await AiSettingsService.testConnection(req.body || {});
      return ResponseHandler.success(res, testResult, testResult.message);
    } catch (error) {
      logger.error('测试 AI 配置失败', { code: error.code });
      return respondError(res, error, '测试 AI 连接失败');
    }
  },

  async fetchModels(req, res) {
    try {
      const result = await AiSettingsService.fetchModels(req.body || {});
      return ResponseHandler.success(res, result, result.message);
    } catch (error) {
      logger.error('获取 AI 模型列表失败', { code: error.code });
      return respondError(res, error, '获取 AI 模型列表失败');
    }
  },
};

module.exports = aiAgentController;
