/**
 * AIChatHistoryService.js
 * @description 按登录员工隔离的 AI 对话历史持久化服务（复用既有 ai_chat_timelines / ai_chat_messages / ai_operations 表）
 */

const crypto = require('crypto');
const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { operationError, parseStoredJson } = require('../../utils/operationIdentity');
const { logger } = require('../../utils/logger');
const AIAgentService = require('./AIAgentService');

const DEFAULT_LIMIT = 40;
const MAX_LIMIT = 100;
const CONTEXT_TURNS = 12;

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

function stripSensitiveOperationFields(pendingOperations = []) {
  return pendingOperations.map((op) => ({
    operationId: op.operationId,
    toolName: op.toolName,
    operation: op.operation,
    sql: op.sql,
    reason: op.reason,
    affectedSummary: op.affectedSummary || '',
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

class AIChatHistoryService {
  static async get(req, query = {}, dbPool = pool) {
    const userId = getOwnerId(req);
    const generation = await getCurrentGeneration(userId, dbPool);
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

  static async chat(body = {}, req, dbPool = pool) {
    const userId = getOwnerId(req);
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) {
      throw operationError('请输入对话内容', 400, 'VALIDATION_ERROR');
    }
    if (message.length > 8000) {
      throw operationError('单次提问内容不能超过 8000 字符', 400, 'VALIDATION_ERROR');
    }

    const generation = await getCurrentGeneration(userId, dbPool);

    // Load recent turns from DB so follow-up questions preserve context even across refreshes
    const [recentRows] = await dbPool.query(
      `SELECT role, content
       FROM ai_chat_messages
       WHERE user_id = ? AND generation = ? AND failed = 0
       ORDER BY id DESC
       LIMIT ?`,
      [userId, generation, CONTEXT_TURNS]
    );
    const dbHistory = (recentRows || [])
      .reverse()
      .map((row) => ({ role: row.role, content: row.content }));
    const history = dbHistory.length > 0 ? dbHistory : Array.isArray(body.history) ? body.history : [];

    const clientMessageId =
      typeof body.clientMessageId === 'string' && body.clientMessageId.trim().length <= 36
        ? body.clientMessageId.trim()
        : crypto.randomUUID();

    // Persist user message before running Agent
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
      // If duplicate clientMessageId, generate a fresh id so retries never fail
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

    const result = await AIAgentService.chat({
      message,
      history,
      req,
    });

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
