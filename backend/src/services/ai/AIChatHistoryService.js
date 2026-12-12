/**
 * AIChatHistoryService.js
 * @description 按登录员工隔离的 AI 对话历史持久化服务
 * 增强特性：
 * - 多轮上下文注入历史待确认写 SQL 卡片的最新执行状态（已执行/已取消/待确认/已过期）
 * - 异常与手动中断闭环落库（failed = 1 或已停止标记），杜绝刷新页面后出现孤立的用户提问
 * - 透传 onEvent 生命周期回调以驱动 SSE 实时流式推送
 */

const crypto = require('crypto');
const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { operationError, parseStoredJson } = require('../../utils/operationIdentity');
const { logger } = require('../../utils/logger');
const AIAgentService = require('./AIAgentService');

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;
const DEFAULT_SESSION_LIMIT = 50;
const MAX_SESSION_LIMIT = 100;
const CONTEXT_TURNS = 12;

function buildSessionTitle(rawText, fallbackGeneration = null) {
  const cleaned = String(rawText || '')
    .replace(/[`#*>\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return fallbackGeneration ? `历史对话 #${fallbackGeneration}` : '新对话';
  }
  return cleaned.length > 36 ? `${cleaned.slice(0, 36)}…` : cleaned;
}

function getOwnerId(req) {
  const id = normalizeId(req?.user?.id ?? req?.user?.userId);
  if (id === null) throw operationError('请先登录', 401, 'UNAUTHORIZED');
  return id;
}

async function getCurrentGeneration(userId, dbPool = pool) {
  await dbPool.query(
    `INSERT INTO ai_chat_timelines (user_id, generation) VALUES (?, 1)
     ON DUPLICATE KEY UPDATE user_id = user_id`,
    [userId]
  );
  const [rows] = await dbPool.query(
    'SELECT generation FROM ai_chat_timelines WHERE user_id = ? LIMIT 1',
    [userId]
  );
  return Number(rows?.[0]?.generation || 1);
}

async function getMaxMessageGeneration(userId, dbPool = pool) {
  const [rows] = await dbPool.query(
    'SELECT COALESCE(MAX(generation), 0) AS max_gen FROM ai_chat_messages WHERE user_id = ?',
    [userId]
  );
  return Number(rows?.[0]?.max_gen || 0);
}

async function resolveTargetGeneration(userId, rawGeneration, dbPool = pool) {
  const currentGen = await getCurrentGeneration(userId, dbPool);
  const requested = normalizeId(rawGeneration);
  if (requested === null) {
    return currentGen;
  }
  const maxMsgGen = await getMaxMessageGeneration(userId, dbPool);
  const upperBound = Math.max(currentGen, maxMsgGen);
  if (requested >= 1 && requested <= upperBound) {
    return requested;
  }
  return currentGen;
}

function stripSensitiveOperationFields(pendingOperations = []) {
  return pendingOperations.map((op) => ({
    operationId: op.operationId,
    toolName: op.toolName,
    operation: op.operation,
    targetTable: op.targetTable || null,
    sql: op.sql,
    reason: op.reason,
    affectedSummary: op.affectedSummary || '',
    maxAffectedRows: op.maxAffectedRows || 100,
    requiresDeleteWarning: Boolean(op.requiresDeleteWarning),
    status: op.status || 'pending',
    expiresAt: op.expiresAt || null,
  }));
}

async function hydratePendingOperations(userId, messages, dbPool = pool) {
  const opIds = new Set();
  for (const msg of messages) {
    if (Array.isArray(msg.pendingOperations)) {
      for (const op of msg.pendingOperations) {
        if (op?.operationId) opIds.add(op.operationId);
      }
    }
  }
  if (opIds.size === 0) return messages;

  const idList = [...opIds];
  const placeholders = idList.map(() => '?').join(', ');
  const [rows] = await dbPool.query(
    `SELECT id, status, confirmation_token, response_json, expires_at, completed_at
     FROM ai_operations
     WHERE user_id = ? AND id IN (${placeholders})`,
    [userId, ...idList]
  );

  const byId = new Map();
  for (const row of rows || []) {
    const expired =
      row.status === 'pending' && row.expires_at && new Date(row.expires_at).getTime() < Date.now();
    const effectiveStatus = expired ? 'expired' : row.status;
    byId.set(row.id, {
      status: effectiveStatus,
      confirmationToken: effectiveStatus === 'pending' ? row.confirmation_token : undefined,
      result: parseStoredJson(row.response_json),
      completedAt: row.completed_at || null,
    });
  }

  return messages.map((msg) => {
    if (!Array.isArray(msg.pendingOperations) || msg.pendingOperations.length === 0) return msg;
    return {
      ...msg,
      pendingOperations: msg.pendingOperations.map((op) => {
        const live = byId.get(op.operationId);
        if (!live) return op;
        return {
          ...op,
          status: live.status,
          ...(live.confirmationToken ? { confirmationToken: live.confirmationToken } : {}),
          ...(live.result ? { result: live.result } : {}),
          ...(live.completedAt ? { completedAt: live.completedAt } : {}),
        };
      }),
    };
  });
}

function mapRowToClientMessage(row) {
  const payload = parseStoredJson(row.payload_json) || {};
  return {
    id: String(row.id),
    clientMessageId: row.client_message_id || null,
    role: row.role,
    content: row.content || '',
    model: payload.model || null,
    toolSteps: Array.isArray(payload.toolSteps) ? payload.toolSteps : [],
    pendingOperations: Array.isArray(payload.pendingOperations) ? payload.pendingOperations : [],
    failed: Boolean(row.failed),
    createdAt: row.created_at,
  };
}

function enrichContextMessages(hydratedMessages) {
  return hydratedMessages.map((msg) => {
    if (
      msg.role !== 'assistant' ||
      !Array.isArray(msg.pendingOperations) ||
      msg.pendingOperations.length === 0
    ) {
      return { role: msg.role, content: msg.content };
    }
    const opNotes = msg.pendingOperations
      .map((op) => {
        const affected =
          op.status === 'completed' && op.result
            ? `，实际影响 ${op.result.affectedRows ?? 0} 行`
            : '';
        return `[系统回执：写 SQL 确认单 ${op.operationId}（${op.operation} ${op.targetTable || ''}）当前状态=${op.status}${affected}]`;
      })
      .join('\n');
    return {
      role: 'assistant',
      content: `${msg.content}\n\n${opNotes}`,
    };
  });
}

class AIChatHistoryService {
  static async listSessions(req, query = {}, dbPool = pool) {
    const userId = getOwnerId(req);
    const currentGen = await getCurrentGeneration(userId, dbPool);
    const rawLimit = Number(query.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_SESSION_LIMIT)
      : DEFAULT_SESSION_LIMIT;

    const [groupRows] = await dbPool.query(
      `SELECT
         generation,
         COUNT(id) AS message_count,
         MIN(created_at) AS started_at,
         MAX(created_at) AS updated_at,
         MIN(CASE WHEN role = 'user' THEN id ELSE NULL END) AS first_user_msg_id
       FROM ai_chat_messages
       WHERE user_id = ?
       GROUP BY generation
       ORDER BY MAX(created_at) DESC, generation DESC
       LIMIT ?`,
      [userId, limit]
    );

    const firstMsgIds = (groupRows || [])
      .map((row) => normalizeId(row.first_user_msg_id))
      .filter((id) => id !== null);

    const titleByMsgId = new Map();
    if (firstMsgIds.length > 0) {
      const placeholders = firstMsgIds.map(() => '?').join(', ');
      const [titleRows] = await dbPool.query(
        `SELECT id, SUBSTRING(content, 1, 100) AS title_preview
         FROM ai_chat_messages
         WHERE user_id = ? AND id IN (${placeholders})`,
        [userId, ...firstMsgIds]
      );
      for (const row of titleRows || []) {
        titleByMsgId.set(Number(row.id), row.title_preview || '');
      }
    }

    const sessions = (groupRows || []).map((row) => {
      const gen = Number(row.generation);
      const firstId = normalizeId(row.first_user_msg_id);
      const rawPreview = firstId !== null ? titleByMsgId.get(firstId) : '';
      return {
        generation: gen,
        title: buildSessionTitle(rawPreview, gen),
        messageCount: Number(row.message_count || 0),
        isDraft: false,
        startedAt: row.started_at,
        updatedAt: row.updated_at,
      };
    });

    const hasCurrentInMessages = sessions.some((s) => s.generation === currentGen);
    if (!hasCurrentInMessages && sessions.length > 0) {
      const [[timelineRow]] = await dbPool.query(
        'SELECT updated_at FROM ai_chat_timelines WHERE user_id = ? LIMIT 1',
        [userId]
      );
      const [[currentCountRow]] = await dbPool.query(
        'SELECT COUNT(id) AS cnt FROM ai_chat_messages WHERE user_id = ? AND generation = ?',
        [userId, currentGen]
      );
      if (Number(currentCountRow?.cnt || 0) === 0) {
        const nowIso = timelineRow?.updated_at || new Date().toISOString();
        sessions.unshift({
          generation: currentGen,
          title: '新对话',
          messageCount: 0,
          isDraft: true,
          startedAt: nowIso,
          updatedAt: nowIso,
        });
      }
    }

    const activeGeneration = sessions.length > 0 ? sessions[0].generation : currentGen;
    return {
      currentGeneration: currentGen,
      activeGeneration,
      sessions,
    };
  }

  static async createSession(req, dbPool = pool) {
    const userId = getOwnerId(req);
    const currentGen = await getCurrentGeneration(userId, dbPool);
    const maxMsgGen = await getMaxMessageGeneration(userId, dbPool);
    const topGen = Math.max(currentGen, maxMsgGen);

    const [existingRows] = await dbPool.query(
      'SELECT id FROM ai_chat_messages WHERE user_id = ? AND generation = ? LIMIT 1',
      [userId, topGen]
    );

    const hasMessages = Array.isArray(existingRows) && existingRows.length > 0;
    const nextGen = hasMessages ? topGen + 1 : topGen;

    await dbPool.query(
      `INSERT INTO ai_chat_timelines (user_id, generation) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE generation = VALUES(generation), updated_at = NOW()`,
      [userId, nextGen]
    );

    const nowIso = new Date().toISOString();
    return {
      generation: nextGen,
      title: '新对话',
      messageCount: 0,
      isDraft: true,
      reusedEmpty: !hasMessages,
      startedAt: nowIso,
      updatedAt: nowIso,
    };
  }

  static async deleteSession(req, rawGeneration, dbPool = pool) {
    const userId = getOwnerId(req);
    const targetGen = normalizeId(rawGeneration);
    if (targetGen === null || targetGen <= 0) {
      throw operationError('对话记录编号无效', 400, 'VALIDATION_ERROR');
    }

    const currentGen = await getCurrentGeneration(userId, dbPool);
    const [delHeader] = await dbPool.query(
      'DELETE FROM ai_chat_messages WHERE user_id = ? AND generation = ?',
      [userId, targetGen]
    );

    const [latestRemainingRows] = await dbPool.query(
      `SELECT generation
       FROM ai_chat_messages
       WHERE user_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [userId]
    );
    const latestRemainingGen = Number(latestRemainingRows?.[0]?.generation || 0);
    const maxRemainingGen = await getMaxMessageGeneration(userId, dbPool);

    let nextTimelineGen = currentGen;
    let nextActiveGeneration = latestRemainingGen || currentGen;

    if (maxRemainingGen === 0) {
      nextTimelineGen = Math.max(currentGen, targetGen) + 1;
      nextActiveGeneration = nextTimelineGen;
      await dbPool.query(
        `INSERT INTO ai_chat_timelines (user_id, generation) VALUES (?, ?)
         ON DUPLICATE KEY UPDATE generation = VALUES(generation), updated_at = NOW()`,
        [userId, nextTimelineGen]
      );
    } else if (targetGen === currentGen) {
      nextTimelineGen = maxRemainingGen;
      nextActiveGeneration = latestRemainingGen || maxRemainingGen;
      await dbPool.query(
        'UPDATE ai_chat_timelines SET generation = ?, updated_at = NOW() WHERE user_id = ?',
        [nextTimelineGen, userId]
      );
    }

    return {
      deletedGeneration: targetGen,
      deletedMessages: Number(delHeader?.affectedRows || 0),
      currentGeneration: nextTimelineGen,
      activeGeneration: nextActiveGeneration,
    };
  }

  static async get(req, query = {}, dbPool = pool) {
    const userId = getOwnerId(req);
    const generation = await resolveTargetGeneration(userId, query.generation, dbPool);
    const rawLimit = Number(query.limit);
    const limit = Number.isFinite(rawLimit)
      ? Math.min(Math.max(1, Math.trunc(rawLimit)), MAX_LIMIT)
      : DEFAULT_LIMIT;
    const beforeId = normalizeId(query.beforeId ?? query.cursor);

    const [[countRow]] = await dbPool.query(
      'SELECT COUNT(id) AS total FROM ai_chat_messages WHERE user_id = ? AND generation = ?',
      [userId, generation]
    );
    const total = Number(countRow?.total || 0);

    const conditions = ['user_id = ?', 'generation = ?'];
    const params = [userId, generation];
    if (beforeId !== null) {
      conditions.push('id < ?');
      params.push(beforeId);
    }

    const [rows] = await dbPool.query(
      `SELECT id, client_message_id, role, content, payload_json, failed, created_at
       FROM ai_chat_messages
       WHERE ${conditions.join(' AND ')}
       ORDER BY id DESC
       LIMIT ?`,
      [...params, limit + 1]
    );

    const hasMore = rows.length > limit;
    const pageRows = (hasMore ? rows.slice(0, limit) : rows).reverse();
    const mapped = pageRows.map(mapRowToClientMessage);
    const hydrated = await hydratePendingOperations(userId, mapped, dbPool);
    const nextCursor = hasMore && hydrated.length > 0 ? hydrated[0].id : null;

    return {
      generation,
      total,
      hasMore,
      nextCursor,
      messages: hydrated,
    };
  }

  static async clear(req, dbPool = pool) {
    const userId = getOwnerId(req);
    await dbPool.query(
      `INSERT INTO ai_chat_timelines (user_id, generation) VALUES (?, 2)
       ON DUPLICATE KEY UPDATE generation = generation + 1, updated_at = NOW()`,
      [userId]
    );
    const [rows] = await dbPool.query(
      'SELECT generation FROM ai_chat_timelines WHERE user_id = ? LIMIT 1',
      [userId]
    );
    return { generation: Number(rows?.[0]?.generation || 2) };
  }

  static async chat(body = {}, req, dbPool = pool, options = {}) {
    const { onEvent = null, sanitizeErrorMessage = null } = options;
    const userId = getOwnerId(req);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      throw operationError('请输入对话内容', 400, 'VALIDATION_ERROR');
    }
    if (message.length > 8000) {
      throw operationError('单次提问内容不能超过 8000 字符', 400, 'VALIDATION_ERROR');
    }

    const generation = await resolveTargetGeneration(userId, body.generation, dbPool);

    // 加载最近对话轮次并补充待确认 SQL 卡片的实时执行状态
    const [recentRows] = await dbPool.query(
      `SELECT id, client_message_id, role, content, payload_json, failed, created_at
       FROM ai_chat_messages
       WHERE user_id = ? AND generation = ? AND failed = 0
       ORDER BY id DESC
       LIMIT ?`,
      [userId, generation, CONTEXT_TURNS]
    );
    const mappedRecent = (recentRows || []).reverse().map(mapRowToClientMessage);
    const hydratedRecent = await hydratePendingOperations(userId, mappedRecent, dbPool);
    const dbHistory = enrichContextMessages(hydratedRecent);
    const history =
      dbHistory.length > 0 ? dbHistory : Array.isArray(body.history) ? body.history : [];

    const clientMessageId =
      typeof body.clientMessageId === 'string' && body.clientMessageId.trim().length <= 36
        ? body.clientMessageId.trim()
        : crypto.randomUUID();

    let userMessageId = null;
    try {
      const [insertUser] = await dbPool.query(
        `INSERT INTO ai_chat_messages (
          user_id, generation, role, client_message_id, request_state, content, business_result, failed
        ) VALUES (?, ?, 'user', ?, 'completed', ?, 0, 0)`,
        [userId, generation, clientMessageId, message]
      );
      userMessageId = String(insertUser.insertId);
    } catch (err) {
      if (err?.code === 'ER_DUP_ENTRY') {
        const fallbackId = crypto.randomUUID();
        const [insertUser] = await dbPool.query(
          `INSERT INTO ai_chat_messages (
            user_id, generation, role, client_message_id, request_state, content, business_result, failed
          ) VALUES (?, ?, 'user', ?, 'completed', ?, 0, 0)`,
          [userId, generation, fallbackId, message]
        );
        userMessageId = String(insertUser.insertId);
      } else {
        logger.warn('保存用户 AI 提问记录失败', { code: err?.code });
      }
    }

    let result;
    try {
      result = await AIAgentService.chat({
        message,
        history,
        req,
        onEvent,
      });
    } catch (error) {
      // 闭环记录中断或失败的 assistant 消息，避免刷新页面后出现孤立的用户提问
      const isAborted =
        error?.code === 'ABORT_ERR' || error?.name === 'AbortError' || Boolean(req?.aborted);
      const failureContent = isAborted
        ? '已停止本次生成。'
        : `处理异常：${
            typeof sanitizeErrorMessage === 'function'
              ? sanitizeErrorMessage(error)
              : 'AI 服务暂时不可用，请稍后重试'
          }`;
      try {
        await dbPool.query(
          `INSERT INTO ai_chat_messages (
            user_id, generation, role, client_message_id, request_state,
            content, payload_json, business_result, failed
          ) VALUES (?, ?, 'assistant', ?, ?, ?, NULL, 0, 1)`,
          [
            userId,
            generation,
            crypto.randomUUID(),
            isAborted ? 'aborted' : 'failed',
            failureContent,
          ]
        );
      } catch (persistErr) {
        logger.warn('保存 AI 失败回执记录失败', { code: persistErr?.code });
      }
      throw error;
    }

    const sanitizedPendingOps = stripSensitiveOperationFields(result.pendingOperations);
    const opIds = sanitizedPendingOps.map((op) => op.operationId);

    let assistantMessageId = null;
    try {
      const [insertAssistant] = await dbPool.query(
        `INSERT INTO ai_chat_messages (
          user_id, generation, role, client_message_id, request_state,
          content, payload_json, operation_ids_json, business_result, failed
        ) VALUES (?, ?, 'assistant', ?, 'completed', ?, ?, ?, ?, 0)`,
        [
          userId,
          generation,
          crypto.randomUUID(),
          result.reply,
          JSON.stringify({
            model: result.model || null,
            toolSteps: result.toolSteps || [],
            pendingOperations: sanitizedPendingOps,
          }),
          opIds.length > 0 ? JSON.stringify(opIds) : null,
          result.toolSteps?.length > 0 ? 1 : 0,
        ]
      );
      assistantMessageId = String(insertAssistant.insertId);
    } catch (err) {
      logger.warn('保存 AI 回复记录失败', { code: err?.code });
    }

    return {
      userMessageId,
      assistantMessageId,
      generation,
      reply: result.reply,
      model: result.model || null,
      toolSteps: result.toolSteps || [],
      pendingOperations: result.pendingOperations || [],
    };
  }
}

module.exports = AIChatHistoryService;
