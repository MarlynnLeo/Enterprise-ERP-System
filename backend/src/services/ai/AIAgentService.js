/**
 * AIAgentService.js
 * @description 原生内置 Kacon ERP 多轮 Tool-Calling 智能体引擎（参考 F:\kacon bot 重构）
 * 采用标准 OpenAI Function Calling 循环，结合 8 大受控 ERP 工具自主探索表结构、查询数据并调用业务接口。
 */

const { logger } = require('../../utils/logger');
const UnifiedAIClient = require('./UnifiedAIClient');
const {
  ERP_SYSTEM_PROMPT,
  OPENAI_TOOLS,
  presentToolCall,
  executeTool,
} = require('./KaconErpTools');
const { requestAbortError, throwIfRequestAborted } = require('./aiRequestAbort');

const MAX_TOOL_ROUNDS = 8;
const MAX_HISTORY_MESSAGES = 12;
const MAX_TOOL_OUTPUT_CHARS = 12000;
const MAX_TRACE_PREVIEW_CHARS = 2400;
const AGENT_REQUEST_TIMEOUT_MS = 115000;

function parseToolArguments(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw !== 'string') return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function truncateText(text, limit) {
  const str = String(text ?? '');
  if (str.length <= limit) return str;
  return `${str.slice(0, limit)}\n...(结果过长已截断，共 ${str.length} 字符)`;
}

function serializeToolOutputForModel(result) {
  const payload = result?.pendingConfirmation
    ? {
        ok: true,
        pendingConfirmation: true,
        operationId: result.pendingOperation?.operationId,
        operation: result.pendingOperation?.operation,
        sql: result.pendingOperation?.sql,
        reason: result.pendingOperation?.reason,
        message: result.message,
      }
    : result;
  return truncateText(JSON.stringify(payload), MAX_TOOL_OUTPUT_CHARS);
}

function buildTraceSummary(name, result) {
  if (!result || result.ok === false) {
    return String(result?.error || '执行失败').slice(0, 180);
  }
  if (result.pendingConfirmation) {
    return `待管理员确认 (${result.pendingOperation?.operation || 'WRITE'})`;
  }
  switch (name) {
    case 'erp_get_current_user':
      return `当前员工：${result.user?.realName || result.user?.username || '已登录'}`;
    case 'erp_list_tables':
      return `匹配到 ${result.tableCount ?? 0} 张表`;
    case 'erp_describe_table':
      return `${result.tableName}（${result.columns?.length ?? 0} 个字段）`;
    case 'erp_query_production_plans':
      return `返回 ${result.rowCount ?? 0} 条计划记录`;
    case 'erp_execute_readonly_sql':
      return `返回 ${result.rowCount ?? 0} 行${result.truncated ? '（已截断前 100 行）' : ''}`;
    case 'erp_create_material':
      return `物料创建成功 (HTTP ${result.status || 200})`;
    case 'erp_call_backend_api':
      return `接口返回 HTTP ${result.status || 200}`;
    default:
      return '执行完成';
  }
}

function buildTracePreview(name, args, result) {
  if (!result) return null;
  if (result.ok === false) {
    return { error: result.error };
  }
  if (name === 'erp_execute_readonly_sql') {
    return {
      sql: result.sql || args.sql,
      columns: Array.isArray(result.columns) ? result.columns.slice(0, 20) : [],
      rowCount: result.rowCount ?? 0,
      rows: Array.isArray(result.rows) ? result.rows.slice(0, 10) : [],
    };
  }
  if (name === 'erp_execute_write_sql' && result.pendingOperation) {
    return {
      operationId: result.pendingOperation.operationId,
      operation: result.pendingOperation.operation,
      sql: result.pendingOperation.sql,
      reason: result.pendingOperation.reason,
    };
  }
  const raw = JSON.stringify(result);
  if (raw.length <= MAX_TRACE_PREVIEW_CHARS) return result;
  return { preview: truncateText(raw, MAX_TRACE_PREVIEW_CHARS) };
}

function buildSystemMessage(req) {
  const user = req?.user || {};
  const today = new Date().toISOString().slice(0, 10);
  const identityLine = user.username
    ? `\n\n当前会话上下文：日期 ${today}；登录账号 ${user.username}${user.realName ? `（${user.realName}）` : ''}，角色 ${user.role || '未知'}。`
    : `\n\n当前会话上下文：日期 ${today}。`;
  return `${ERP_SYSTEM_PROMPT}${identityLine}`;
}

function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  const valid = [];
  for (const item of history) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role === 'user' || item.role === 'assistant' ? item.role : null;
    const content = typeof item.content === 'string' ? item.content.trim() : '';
    if (!role || !content) continue;
    valid.push({ role, content: truncateText(content, 4000) });
  }
  return valid.slice(-MAX_HISTORY_MESSAGES);
}

function bindRequestAbortSignal(req) {
  const controller = new AbortController();
  const onAborted = () => {
    if (!controller.signal.aborted) {
      controller.abort(requestAbortError());
    }
  };
  if (req?.aborted) {
    onAborted();
  } else if (req && typeof req.on === 'function') {
    req.on('aborted', onAborted);
    req.on('close', () => {
      if (!req.complete) onAborted();
    });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (req && typeof req.off === 'function') {
        req.off('aborted', onAborted);
      }
    },
  };
}

class AIAgentService {
  static async chat({ message, history = [], req, executeToolImpl = executeTool }) {
    const userText = typeof message === 'string' ? message.trim() : '';
    if (!userText) {
      const err = new Error('请输入对话内容');
      err.statusCode = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }
    if (userText.length > 8000) {
      const err = new Error('单次提问内容不能超过 8000 字符');
      err.statusCode = 400;
      err.code = 'VALIDATION_ERROR';
      throw err;
    }

    const { signal, cleanup } = bindRequestAbortSignal(req);
    const deadline = Date.now() + AGENT_REQUEST_TIMEOUT_MS;
    const toolSteps = [];
    const pendingOperations = [];
    let finalModel = null;

    const messages = [
      { role: 'system', content: buildSystemMessage(req) },
      ...sanitizeHistory(history),
      { role: 'user', content: userText },
    ];

    try {
      let finalReply = '';

      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        throwIfRequestAborted(signal);
        const completion = await UnifiedAIClient.createChatCompletion({
          serviceName: 'Kacon ERP Agent',
          messages,
          tools: OPENAI_TOOLS,
          toolChoice: 'auto',
          temperature: 0.2,
          deadline,
          signal,
          requestId: req?.headers?.['x-request-id'],
        });
        finalModel = completion.model || finalModel;

        const toolCalls = Array.isArray(completion.toolCalls) ? completion.toolCalls : [];
        const assistantContent = typeof completion.content === 'string' ? completion.content.trim() : '';

        if (toolCalls.length === 0) {
          finalReply = assistantContent || '已完成查询，暂无更多补充内容。';
          break;
        }

        messages.push({
          role: 'assistant',
          content: assistantContent || null,
          tool_calls: toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: {
              name: call.function.name,
              arguments: call.function.arguments || '{}',
            },
          })),
        });

        for (const call of toolCalls) {
          throwIfRequestAborted(signal);
          const toolName = call.function?.name;
          const parsedArgs = parseToolArguments(call.function?.arguments);
          const presentation = presentToolCall(toolName, parsedArgs);
          const startedAt = Date.now();

          let result;
          try {
            result = await executeToolImpl(toolName, parsedArgs, { req });
          } catch (toolError) {
            logger.warn('Kacon ERP Agent 工具执行异常', {
              toolName,
              code: toolError?.code || 'TOOL_ERROR',
              message: toolError?.message,
            });
            result = { ok: false, error: toolError?.message || '工具执行失败' };
          }

          const durationMs = Math.max(0, Date.now() - startedAt);
          if (result?.pendingConfirmation && result.pendingOperation) {
            pendingOperations.push(result.pendingOperation);
          }

          toolSteps.push({
            id: call.id,
            name: toolName,
            title: presentation.title,
            kind: presentation.kind,
            ok: result?.ok !== false,
            durationMs,
            summary: buildTraceSummary(toolName, result),
            args: parsedArgs,
            preview: buildTracePreview(toolName, parsedArgs, result),
          });

          messages.push({
            role: 'tool',
            tool_call_id: call.id,
            name: toolName,
            content: serializeToolOutputForModel(result),
          });
        }
      }

      if (!finalReply) {
        throwIfRequestAborted(signal);
        const summaryCompletion = await UnifiedAIClient.createChatCompletion({
          serviceName: 'Kacon ERP Agent summary',
          messages: [
            ...messages,
            {
              role: 'user',
              content: '请基于以上已获取的工具查询结果，直接给出清晰完整的中文汇总回答。',
            },
          ],
          temperature: 0.2,
          deadline,
          signal,
          requestId: req?.headers?.['x-request-id'],
        });
        finalModel = summaryCompletion.model || finalModel;
        finalReply = String(summaryCompletion.content || '').trim() || '已完成数据检索。';
      }

      return {
        reply: finalReply,
        model: finalModel,
        toolSteps,
        pendingOperations,
      };
    } finally {
      cleanup();
    }
  }
}

AIAgentService.MAX_TOOL_ROUNDS = MAX_TOOL_ROUNDS;

module.exports = AIAgentService;
