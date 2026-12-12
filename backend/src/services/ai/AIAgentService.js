/**
 * AIAgentService.js
 * @description 原生内置 Kacon ERP 多轮 Tool-Calling 智能体引擎
 * 增强特性：
 * - 东八区/本地精准业务日期上下文（避免 UTC 跨零点日期偏差）
 * - 同轮只读工具并发执行（Promise.all 受控并发度 4，保持结果确定性顺序）
 * - 连续重复错误工具调用检测与死循环熔断
 * - 实时生命周期事件回调 onEvent（支撑 SSE 实时工具执行轨迹与流式回复推送）
 */

const { logger } = require('../../utils/logger');
const { currentDateString } = require('../../utils/dateUtils');
const UnifiedAIClient = require('./UnifiedAIClient');
const {
  ERP_SYSTEM_PROMPT,
  OPENAI_TOOLS,
  CONCURRENCY_SAFE_TOOLS,
  presentToolCall,
  executeTool,
} = require('./KaconErpTools');
const { requestAbortError, throwIfRequestAborted } = require('./aiRequestAbort');

const MAX_TOOL_ROUNDS = 8;
const MAX_PARALLEL_READ_TOOLS = 4;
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

function canonicalToolFingerprint(toolName, args) {
  const canonical = (val) => {
    if (Array.isArray(val)) return val.map(canonical);
    if (val && typeof val === 'object') {
      return Object.fromEntries(
        Object.keys(val)
          .sort()
          .map((k) => [k, canonical(val[k])])
      );
    }
    return val;
  };
  return `${toolName}::${JSON.stringify(canonical(args))}`;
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
        targetTable: result.pendingOperation?.targetTable,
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
      return `${result.tableName || result.table || '表结构'}（${result.columns?.length ?? 0} 个字段）`;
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
      targetTable: result.pendingOperation.targetTable,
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
  const today = currentDateString();
  const identityLine = user.username
    ? `\n\n当前会话上下文：本地业务日期 ${today}；登录账号 ${user.username}${user.realName ? `（${user.realName}）` : ''}，角色 ${user.role || '未知'}。`
    : `\n\n当前会话上下文：本地业务日期 ${today}。`;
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
  const onClose = () => {
    if (!req?.complete) onAborted();
  };
  if (req?.aborted) {
    onAborted();
  } else if (req && typeof req.on === 'function') {
    req.on('aborted', onAborted);
    req.on('close', onClose);
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      if (req && typeof req.off === 'function') {
        req.off('aborted', onAborted);
        req.off('close', onClose);
      }
    },
  };
}

function safeEmit(onEvent, payload) {
  if (typeof onEvent !== 'function') return;
  try {
    onEvent(payload);
  } catch {
    // Never let observer callbacks interrupt business execution
  }
}

async function runWithConcurrencyLimit(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx], idx);
    }
  });
  await Promise.all(runners);
  return results;
}

class AIAgentService {
  static async chat({ message, history = [], req, onEvent = null, executeToolImpl = executeTool }) {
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
    const seenToolCalls = new Map();
    let finalModel = null;

    const messages = [
      { role: 'system', content: buildSystemMessage(req) },
      ...sanitizeHistory(history),
      { role: 'user', content: userText },
    ];

    const executeOneCall = async (call) => {
      throwIfRequestAborted(signal);
      const toolName = call.function?.name;
      const parsedArgs = parseToolArguments(call.function?.arguments);
      const presentation = presentToolCall(toolName, parsedArgs);
      const startedAt = Date.now();

      safeEmit(onEvent, {
        type: 'tool_start',
        step: {
          id: call.id,
          name: toolName,
          title: presentation.title,
          kind: presentation.kind,
        },
      });

      const fingerprint = canonicalToolFingerprint(toolName, parsedArgs);
      const prevRecord = seenToolCalls.get(fingerprint);
      let result;

      if (prevRecord && (prevRecord.failed || prevRecord.count >= 2)) {
        result = {
          ok: false,
          error:
            '死循环保护：检测到与前序轮次完全相同的重复工具调用，已拦截。请根据前序报错调整 SQL/表名/权限范围，或直接基于已有数据给出结论。',
        };
      } else {
        try {
          result = await executeToolImpl(toolName, parsedArgs, { req, signal });
        } catch (toolError) {
          if (toolError?.code === 'ABORT_ERR' || signal.aborted) {
            throw toolError;
          }
          logger.warn('Kacon ERP Agent 工具执行异常', {
            toolName,
            code: toolError?.code || 'TOOL_ERROR',
            message: toolError?.message,
          });
          result = { ok: false, error: toolError?.message || '工具执行失败' };
        }
        seenToolCalls.set(fingerprint, {
          count: (prevRecord?.count || 0) + 1,
          failed: result?.ok === false,
        });
      }

      const durationMs = Math.max(0, Date.now() - startedAt);
      const stepRecord = {
        id: call.id,
        name: toolName,
        title: presentation.title,
        kind: presentation.kind,
        ok: result?.ok !== false,
        durationMs,
        summary: buildTraceSummary(toolName, result),
        args: parsedArgs,
        preview: buildTracePreview(toolName, parsedArgs, result),
      };

      safeEmit(onEvent, { type: 'tool_end', step: stepRecord });
      return { call, toolName, result, stepRecord };
    };

    try {
      let finalReply = '';

      for (let round = 0; round < MAX_TOOL_ROUNDS; round += 1) {
        throwIfRequestAborted(signal);
        safeEmit(onEvent, { type: 'round_start', round: round + 1 });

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
        const assistantContent =
          typeof completion.content === 'string' ? completion.content.trim() : '';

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

        const allConcurrencySafe =
          toolCalls.length > 1 &&
          toolCalls.every((c) => CONCURRENCY_SAFE_TOOLS.has(c.function?.name));

        const outcomes = allConcurrencySafe
          ? await runWithConcurrencyLimit(toolCalls, MAX_PARALLEL_READ_TOOLS, executeOneCall)
          : [];

        if (!allConcurrencySafe) {
          for (const call of toolCalls) {
            outcomes.push(await executeOneCall(call));
          }
        }

        for (const { call, toolName, result, stepRecord } of outcomes) {
          if (result?.pendingConfirmation && result.pendingOperation) {
            pendingOperations.push(result.pendingOperation);
          }
          toolSteps.push(stepRecord);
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
        safeEmit(onEvent, { type: 'summarizing' });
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

      // 向流式观察者渐进推送回复文本块，使前端实时呈现流畅打字效果
      if (typeof onEvent === 'function' && finalReply) {
        const chunkSize = 48;
        for (let offset = 0; offset < finalReply.length; offset += chunkSize) {
          safeEmit(onEvent, {
            type: 'reply_chunk',
            delta: finalReply.slice(offset, offset + chunkSize),
          });
        }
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
