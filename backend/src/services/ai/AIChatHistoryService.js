const crypto = require('crypto');
const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { PermissionUtils } = require('../../utils/authUtils');
const { mapKeysToCamel } = require('../../utils/fieldMap');
const { payloadHash, parseStoredJson, operationError } = require('../../utils/operationIdentity');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const { logger } = require('../../utils/logger');
const { BOM_CONTEXT_TOOLS, observeBomConversationContext } = require('./aiBomConversationContext');
const { deriveCloneCandidateContinuation } = require('./aiCloneCandidateContinuation');
const { deriveMaterialRequestContinuation } = require('./aiMaterialRequestContinuation');
const PermissionService = require('../PermissionService');
const DataScopeService = require('../DataScopeService');
const ScopeGuard = require('../../authorization/ScopeGuard');

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const AI_CHAT_MESSAGE_COLUMNS =
  'id, user_id, generation, role, client_message_id, request_hash, request_state, content, payload_json, operation_ids_json, authorization_hash, business_result, failed, source_hash, source_message_hash, client_time, created_at, updated_at';
const AI_OPERATION_HISTORY_COLUMNS =
  'id, user_id, auth_version, scope_hash, tool_name, status, preview_json, response_json';
const RESTRICTED_TEXT = '该记录涉及的业务权限或数据范围已变化，内容已隐藏。可按当前权限重新提问。';
const INTERRUPTED_TEXT = '这条提问的处理已中断，尚未取得最终结果。已保留原提问，请使用新提问继续。';
const PENDING_TIMEOUT_MS = 180000;
const BOM_CONTEXT_CANDIDATE_BATCH_SIZE = 8;
const BOM_CONTEXT_CANDIDATE_BATCHES = 4;
const RETRYABLE_HISTORY_SAVE_ERRORS = new Set([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  'PROTOCOL_CONNECTION_LOST',
  'ER_LOCK_DEADLOCK',
]);
const BOM_CONTEXT_TOOL_PATTERNS = BOM_CONTEXT_TOOLS.map((tool) => tool.replace(/[!%_]/g, '!$&'));
const SECRET_FIELDS = new Set([
  'confirmationtoken',
  'apikey',
  'password',
  'secret',
  'authorization',
  'credentials',
  'accesstoken',
  'refreshtoken',
  'token',
  'tokenversion',
]);

function owner(request) {
  const id = normalizeId(request?.user?.id ?? request?.user?.userId);
  if (id === null) throw operationError('请先登录', 401, 'UNAUTHORIZED');
  return id;
}

function normalizedScope(scope) {
  const result = { ...scope };
  for (const key of ['departmentIds', 'locationIds']) {
    if (Array.isArray(result[key])) result[key] = result[key].map(Number).sort((a, b) => a - b);
  }
  return result;
}

async function authorization(request) {
  const userId = owner(request);
  // Read real grants, not the five-minute permission cache used by navigation.
  const permissions = (await PermissionService.isAdmin(userId, pool))
    ? ['*']
    : await PermissionService.getUserRolePermissions(userId, pool);
  const scope = normalizedScope(await DataScopeService.loadUserDataScope(userId, pool));
  return {
    userId,
    permissions,
    scope,
    hash: payloadHash({ permissions: [...permissions].sort(), scope }),
    request: { ...request, userPermissions: permissions, authzScope: scope },
  };
}

function stripSecrets(value) {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([key]) =>
          !SECRET_FIELDS.has(key.replace(/[_-]/g, '').toLowerCase()) && key !== 'historyMessages'
      )
      .map(([key, item]) => [key, stripSecrets(item)])
  );
}

function persistedEnvelope(envelope) {
  return mapKeysToCamel(stripSecrets(envelope || {}));
}

function results(envelope) {
  if (Array.isArray(envelope?.toolResult)) return envelope.toolResult;
  if (Array.isArray(envelope?.toolResults)) return envelope.toolResults;
  return envelope?.toolResult
    ? [{ tool: envelope.toolUsed, args: envelope.toolArgs, result: envelope.toolResult }]
    : [];
}

function operationIds(envelope) {
  return [
    ...new Set(
      results(envelope)
        .map((item) => item?.result?.operationId)
        .filter((id) => typeof id === 'string' && UUID.test(id))
    ),
  ];
}

function linkedOperationIds(row) {
  const stored = parseStoredJson(row.operation_ids_json);
  return Array.isArray(stored)
    ? stored.filter((id) => typeof id === 'string' && UUID.test(id))
    : [];
}

function publicHistoryEnvelope(envelope, pending = false) {
  const safe = persistedEnvelope(envelope);
  delete safe.historySaveCheckpoint;
  delete safe.pendingMaterialRequest;
  const thin = (result) => {
    if (pending && result?.type === 'operation_recovery' && result.executed !== true) {
      // Operation GET may terminalize an unexecuted automatic preparation.
      // Keep that recovery identity private while its original chat is live.
      return {
        success: false,
        executed: false,
        requiresUserAction: false,
        type: 'operation_pending',
        message: '原操作正在处理中，请稍后刷新聊天记录。',
      };
    }
    if (
      !result?.operationId ||
      (!result.awaitingConfirmation && result.type !== 'mutation_preview')
    )
      return result;
    return {
      operationId: result.operationId,
      success: result.success === true,
      executed: false,
      awaitingConfirmation: true,
      type: 'mutation_preview',
      message: '待确认操作，请核对当前结果后再确认',
    };
  };
  if (Array.isArray(safe.toolResult)) {
    safe.toolResult = safe.toolResult.map((item) => {
      const result = thin(item.result);
      return result !== item.result ? { tool: item.tool, result } : item;
    });
  } else if (safe.toolResult) {
    const result = thin(safe.toolResult);
    if (result !== safe.toolResult) delete safe.toolArgs;
    safe.toolResult = result;
  }
  if (Array.isArray(safe.toolResults))
    safe.toolResults = safe.toolResults.map((item) => ({ ...item, result: thin(item.result) }));
  return safe;
}

function timestamp(value) {
  return value instanceof Date ? value.toISOString() : String(value || '');
}

function isExpiredPending(row) {
  if (row.request_state !== 'pending' || !row.client_message_id) return false;
  const raw = timestamp(row.created_at);
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw) ? raw : `${raw.replace(' ', 'T')}+08:00`;
  const startedAt = Date.parse(normalized);
  return Number.isFinite(startedAt) && Date.now() - startedAt >= PENDING_TIMEOUT_MS;
}

async function expirePending(connection, context, generation, rows) {
  const ids = [...new Set(rows.filter(isExpiredPending).map((row) => row.client_message_id))];
  if (!ids.length) return 0;
  const failure = {
    reply: INTERRUPTED_TEXT,
    failed: true,
    failure: { statusCode: 409, code: 'AI_CHAT_INTERRUPTED' },
  };
  for (const id of ids) {
    // Timeline locking and the pending predicate ensure a completed response
    // can never be overwritten by a stale pending check.
    await connection.query(
      `UPDATE ai_chat_messages SET request_state = 'failed', updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND generation = ? AND client_message_id = ?
       AND role = 'user' AND request_state = 'pending'`,
      [context.userId, generation, id]
    );
    await connection.query(
      `UPDATE ai_chat_messages SET request_state = 'failed', content = ?,
       payload_json = CASE WHEN operation_ids_json IS NULL OR operation_ids_json = '[]'
         THEN ? ELSE payload_json END,
       failed = 1, updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND generation = ?
       AND client_message_id = ? AND role = 'assistant' AND request_state = 'pending'`,
      [INTERRUPTED_TEXT, JSON.stringify(failure), context.userId, generation, id]
    );
  }
  const [stored] = await connection.query(
    `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ? AND client_message_id IN (?)`,
    [context.userId, generation, ids]
  );
  const byId = new Map(stored.map((row) => [String(row.id), row]));
  for (const row of rows) {
    if (byId.has(String(row.id))) Object.assign(row, byId.get(String(row.id)));
  }
  return ids.length;
}

function message(row, context) {
  const envelope = publicHistoryEnvelope(
    parseStoredJson(row.payload_json) || {},
    row.request_state === 'pending'
  );
  const restricted =
    row.restricted === true ||
    envelope.restricted === true ||
    (Boolean(row.business_result) && row.authorization_hash !== context.hash);
  const result = {
    id: String(row.id),
    role: row.role,
    content: restricted ? RESTRICTED_TEXT : row.content,
    createdAt: timestamp(row.created_at),
    updatedAt: timestamp(row.updated_at),
    failed: Boolean(row.failed),
    pending: row.role === 'assistant' && row.request_state === 'pending',
    restricted,
  };
  if (row.client_message_id) result.clientMessageId = row.client_message_id;
  if (row.client_time) result.time = row.client_time;
  if (row.source_hash) result.imported = true;
  if (!restricted) {
    for (const key of ['toolUsed', 'toolArgs', 'toolResult', 'toolResults']) {
      if (envelope[key] !== undefined) result[key] = envelope[key];
    }
  }
  return result;
}

async function olderBomConversationObservation(connection, context, generation, before) {
  let cursor = before;
  // Recover a server BOM observation beyond the ordinary recent-text window.
  // The timeline index supplies the user/generation/time range; JSON_SEARCH
  // checks only tool marker paths, never prose. At most 32 related candidates
  // are repaired and projected per request. Budget exhaustion leaves no target.
  const toolMarkers = BOM_CONTEXT_TOOL_PATTERNS.map(
    () =>
      `JSON_SEARCH(payload_json, 'one', ?, '!', '$.toolUsed', '$.toolResult[*].tool', '$.toolResults[*].tool') IS NOT NULL`
  ).join(' OR ');
  for (let batch = 0; batch < BOM_CONTEXT_CANDIDATE_BATCHES; batch += 1) {
    const [rows] = await connection.query(
      `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
       AND role = 'assistant' AND request_state = 'completed' AND failed = 0
       AND business_result = 1 AND source_hash IS NULL AND payload_json IS NOT NULL
       AND (${toolMarkers})
       AND (created_at < ? OR (created_at = ? AND id < ?))
       ORDER BY created_at DESC, id DESC LIMIT ?`,
      [
        context.userId,
        generation,
        ...BOM_CONTEXT_TOOL_PATTERNS,
        cursor.created_at,
        cursor.created_at,
        cursor.id,
        BOM_CONTEXT_CANDIDATE_BATCH_SIZE,
      ]
    );
    if (!rows.length) break;
    await repairOperationRows(rows, context, connection);
    const observation = observeBomConversationContext(
      rows.map((row) => message(row, context)).reverse()
    );
    // A legitimate multiple-product observation has context=null but remains
    // an observation. Do not revive an older single product behind that barrier.
    if (observation.observed) return observation;
    if (rows.length < BOM_CONTEXT_CANDIDATE_BATCH_SIZE) break;
    cursor = rows[rows.length - 1];
  }
  return { observed: false, context: null };
}

async function lockedTimeline(userId, work) {
  const connection = await pool.getConnection();
  let discard = false;
  try {
    await connection.beginTransaction();
    // INSERT IGNORE takes a shared lock on an existing timeline. Two readers
    // can then deadlock while upgrading that lock to FOR UPDATE. The no-op
    // upsert acquires the exclusive row lock directly and preserves generation.
    await connection.query(
      `INSERT INTO ai_chat_timelines (user_id, generation) VALUES (?, 1)
       ON DUPLICATE KEY UPDATE generation = generation`,
      [userId]
    );
    const [[timeline]] = await connection.query(
      'SELECT generation FROM ai_chat_timelines WHERE user_id = ? FOR UPDATE',
      [userId]
    );
    const result = await work(connection, Number(timeline.generation));
    await connection.commit();
    return result;
  } catch (error) {
    try {
      await connection.rollback();
    } catch (rollbackError) {
      discard = true;
      logger.warn('AI历史事务回滚失败', { code: rollbackError.code || 'ROLLBACK_FAILED' });
    }
    throw error;
  } finally {
    await releaseTransactionConnection(connection, { discard, logContext: 'AI历史' });
  }
}

function validateChat(input) {
  if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 8000) {
    throw operationError('提问需为 1 至 8000 字符');
  }
  if (typeof input.clientMessageId !== 'string' || !UUID.test(input.clientMessageId)) {
    throw operationError('请提供本次提问的有效请求标识');
  }
  const history = input.history ?? [];
  // Accept the old field only for validation; it never replaces server history.
  if (
    !Array.isArray(history) ||
    history.length > 40 ||
    history.some(
      (item) =>
        !item ||
        !['user', 'assistant'].includes(item.role) ||
        typeof item.content !== 'string' ||
        item.content.length > 8000
    ) ||
    history.reduce((sum, item) => sum + item.content.length, 0) > 64000
  ) {
    throw operationError('对话历史格式或长度无效');
  }
}

function historicalDate(item, fallback) {
  const value = item.createdAt || item.created_at;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]/.test(value)) return fallback;
  const normalized = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
    ? value
    : `${value.replace(' ', 'T')}+08:00`;
  const parsed = new Date(normalized);
  return Number.isFinite(parsed.getTime()) ? parsed : fallback;
}

function replayEnvelope(userRow, assistantRow, context, generation) {
  const historyMessages = [message(userRow, context), message(assistantRow, context)];
  const envelope = historyMessages[1].restricted
    ? { reply: RESTRICTED_TEXT, restricted: true }
    : publicHistoryEnvelope(
        parseStoredJson(assistantRow.payload_json) || { reply: assistantRow.content }
      );
  return { ...envelope, historyMessages, historyGeneration: generation };
}

async function beginChat(input, context) {
  return lockedTimeline(context.userId, async (connection, generation) => {
    const [[existing]] = await connection.query(
      `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND client_message_id = ?
       AND role = 'user' FOR UPDATE`,
      [context.userId, input.clientMessageId]
    );
    if (existing) {
      if (Number(existing.generation) !== generation || existing.request_state === 'cleared') {
        throw operationError('该提问所属的历史已清空，请使用新提问', 409, 'AI_HISTORY_CLEARED');
      }
      if (existing.request_hash !== payloadHash(input.message.trim())) {
        throw operationError('同一请求标识不能用于不同提问', 409, 'AI_CHAT_REQUEST_CONFLICT');
      }
      const [[assistant]] = await connection.query(
        `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND client_message_id = ?
         AND role = 'assistant'`,
        [context.userId, input.clientMessageId]
      );
      if (!assistant)
        throw operationError('暂时无法取得提问结果', 503, 'AI_CHAT_RESULT_UNAVAILABLE');
      const expired = await expirePending(connection, context, generation, [existing, assistant]);
      const recovered = await repairOperationRows([assistant], context, connection);
      if (recovered.has(input.clientMessageId)) existing.request_state = 'completed';
      if (existing.request_state === 'pending') {
        throw operationError(
          '这条提问仍在处理中，请从历史记录核对结果',
          409,
          'AI_CHAT_IN_PROGRESS'
        );
      }
      if (existing.request_state === 'failed') {
        const savedEnvelope = parseStoredJson(assistant.payload_json) || {};
        const failure =
          savedEnvelope.failure ||
          (savedEnvelope.historySaveCheckpoint
            ? { statusCode: 409, code: 'AI_CHAT_INTERRUPTED' }
            : {});
        if (expired) {
          // Return from the transaction so the interrupted state is committed
          // before the caller receives its error response.
          return {
            failure: {
              message: assistant.content,
              statusCode: failure.statusCode || 409,
              code: failure.code || 'AI_CHAT_INTERRUPTED',
            },
          };
        }
        throw operationError(
          assistant.content,
          failure.statusCode || 503,
          failure.code || 'AI_CHAT_FAILED'
        );
      }
      // A confirmation may have committed while its history projection was
      // unavailable. Replays must use that durable receipt just like GET history.
      return { replay: replayEnvelope(existing, assistant, context, generation) };
    }
    const [previous] = await connection.query(
      `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
       AND request_state IN ('completed', 'imported', 'pending', 'failed')
       ORDER BY created_at DESC, id DESC LIMIT 40`,
      [context.userId, generation]
    );
    await expirePending(connection, context, generation, previous);
    await repairOperationRows(previous, context, connection);
    const projectedPrevious = previous
      .filter((row) => ['completed', 'imported'].includes(row.request_state) && !row.failed)
      .map((row) => message(row, context))
      .reverse();
    const visiblePrevious = projectedPrevious.filter(
      (item) => !item.restricted && !item.pending && !item.failed && item.content
    );
    const cloneCandidateContinuation = deriveCloneCandidateContinuation(
      input.message,
      previous
        .slice(0, 2)
        .reverse()
        .map((row) => ({
          ...message(row, context),
          userId: row.user_id,
          generation: row.generation,
          requestState: row.request_state,
        })),
      { userId: context.userId, generation }
    );
    const materialRequestContinuation = deriveMaterialRequestContinuation(input.message, previous, {
      userId: context.userId,
      generation,
      authorizationHash: context.hash,
    });
    const history = visiblePrevious
      .slice(-6)
      .map((item) => ({ role: item.role, content: item.content.slice(0, 8000) }));
    let bomObservation = observeBomConversationContext(projectedPrevious);
    if (!bomObservation.observed && previous.length === 40)
      bomObservation = await olderBomConversationObservation(
        connection,
        context,
        generation,
        previous[previous.length - 1]
      );
    const bomConversationContext = bomObservation.context;
    const createdAt = new Date();
    for (const role of ['user', 'assistant']) {
      await connection.query(
        `INSERT INTO ai_chat_messages (user_id, generation, role, client_message_id,
         request_hash, request_state, content, authorization_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
        [
          context.userId,
          generation,
          role,
          input.clientMessageId,
          payloadHash(input.message.trim()),
          role === 'user' ? input.message.trim() : 'AI正在处理这条提问，请稍后核对结果。',
          context.hash,
          createdAt,
          createdAt,
        ]
      );
    }
    return {
      generation,
      history,
      bomConversationContext,
      ...(cloneCandidateContinuation ? { cloneCandidateContinuation } : {}),
      ...(materialRequestContinuation ? { materialRequestContinuation } : {}),
    };
  });
}

async function checkpointChatOperation(input, started, context, operation, connection) {
  if (!UUID.test(operation?.operationId || '') || typeof operation?.tool !== 'string')
    throw operationError('操作回执标识无效', 503, 'AI_CHAT_CHECKPOINT_FAILED');
  // Share prepare's transaction: the operation and its chat reference commit
  // together. No second pool connection or timeline lock is acquired here.
  const [[row]] = await connection.query(
    `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
     AND client_message_id = ? AND role = 'assistant' AND request_state = 'pending' FOR UPDATE`,
    [context.userId, started.generation, input.clientMessageId]
  );
  if (!row)
    throw operationError('该提问已结束或历史已清空，未执行新操作', 409, 'AI_HISTORY_CLEARED');
  const envelope = parseStoredJson(row.payload_json) || {};
  const items = results(envelope);
  if (!operationIds(envelope).includes(operation.operationId)) {
    items.push({
      tool: operation.tool,
      result: {
        operationId: operation.operationId,
        type: 'operation_recovery',
        success: false,
        executed: false,
        requiresUserAction: false,
        transactionCommitted: null,
        message: '原操作正在处理中，重新打开聊天可读取原执行回执。',
      },
    });
  }
  const checkpoint = {
    reply: row.content,
    toolUsed: [...new Set(items.map((item) => item.tool))].join(', '),
    toolResult: items,
    historySaveCheckpoint: true,
  };
  await connection.query(
    `UPDATE ai_chat_messages SET payload_json = ?, operation_ids_json = ?, business_result = 1,
     updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND generation = ?
     AND request_state = 'pending'`,
    [
      JSON.stringify(checkpoint),
      JSON.stringify(operationIds(checkpoint)),
      row.id,
      context.userId,
      started.generation,
    ]
  );
}

async function writeChatResult(input, started, context, envelope, failure = null) {
  let safeEnvelope = persistedEnvelope(envelope);
  return lockedTimeline(context.userId, async (connection, generation) => {
    if (generation !== started.generation) return { cleared: true, generation };
    const [[assistant]] = await connection.query(
      `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
       AND client_message_id = ? AND role = 'assistant' FOR UPDATE`,
      [context.userId, generation, input.clientMessageId]
    );
    const checkpoint = parseStoredJson(assistant?.payload_json) || {};
    const returnedIds = new Set(operationIds(safeEnvelope));
    const missing = results(checkpoint).filter(
      (item) =>
        UUID.test(item?.result?.operationId || '') && !returnedIds.has(item.result.operationId)
    );
    if (missing.length) {
      const items = [...results(safeEnvelope), ...missing];
      safeEnvelope = {
        ...safeEnvelope,
        toolUsed: [...new Set(items.map((item) => item.tool))].join(', '),
        toolResult: items,
      };
    }
    if (failure && checkpoint.historySaveCheckpoint) safeEnvelope.historySaveCheckpoint = true;
    await connection.query(
      `UPDATE ai_chat_messages SET request_state = ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND generation = ? AND client_message_id = ? AND role = 'user'`,
      [failure ? 'failed' : 'completed', context.userId, generation, input.clientMessageId]
    );
    const business =
      results(safeEnvelope).length > 0 || Boolean(safeEnvelope.pendingMaterialRequest);
    await connection.query(
      `UPDATE ai_chat_messages SET request_state = ?, content = ?, payload_json = ?,
       operation_ids_json = ?, business_result = ?, failed = ?, updated_at = CURRENT_TIMESTAMP
       WHERE user_id = ? AND generation = ? AND client_message_id = ? AND role = 'assistant'`,
      [
        failure ? 'failed' : 'completed',
        String(safeEnvelope.reply || ''),
        JSON.stringify(safeEnvelope),
        JSON.stringify(operationIds(safeEnvelope)),
        business ? 1 : 0,
        failure ? 1 : 0,
        context.userId,
        generation,
        input.clientMessageId,
      ]
    );
    const [rows] = await connection.query(
      `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
       AND client_message_id = ? ORDER BY id ASC`,
      [context.userId, generation, input.clientMessageId]
    );
    return { rows, generation };
  });
}

async function finishChat(input, started, context, envelope, failure = null) {
  const saveStartedAt = Date.now();
  try {
    return await writeChatResult(input, started, context, envelope, failure);
  } catch (error) {
    if (!RETRYABLE_HISTORY_SAVE_ERRORS.has(error.code) || Date.now() - saveStartedAt >= 5000)
      throw error;
    // Only replay the history projection of the completed execution. Its UUID
    // and generation are unchanged; the model and business writer never rerun.
    logger.warn('AI历史保存暂时失败，重试保存原结果', {
      code: error.code,
      userId: context.userId,
      clientMessageId: input.clientMessageId,
    });
    return writeChatResult(input, started, context, envelope, failure);
  }
}

function changedOperation(envelope, id, replacement) {
  const safeReplacement = persistedEnvelope(replacement);
  if (!Array.isArray(envelope.toolResult) && !Array.isArray(envelope.toolResults)) {
    return envelope.toolResult?.operationId === id ? safeReplacement : null;
  }
  const key = Array.isArray(envelope.toolResult) ? 'toolResult' : 'toolResults';
  let changed = false;
  const items = envelope[key].map((item) => {
    if (item?.result?.operationId !== id) return item;
    changed = true;
    return {
      ...item,
      tool: safeReplacement.toolUsed,
      args: safeReplacement.toolArgs,
      result: safeReplacement.toolResult,
    };
  });
  if (!changed) return null;
  return {
    ...envelope,
    [key]: items,
    // Read results often carry facts in data instead of message. Render every
    // retained result so confirming one item cannot erase its companion query.
    reply: items
      .map((item) => {
        if (item.result?.type === 'navigation') {
          const result = item.result;
          return `${result.message}。[前往${result.targetName}](${result.targetRoute})`;
        }
        return require('./AIAgentService').renderBusinessResultFallback([item]);
      })
      .join('\n\n'),
  };
}

async function readableOperation(record, request, context, connection = pool) {
  const tool = require('./AIAgentService').TOOLS[record.tool_name];
  if (
    !tool ||
    !PermissionUtils.hasAllPermissions(context.permissions, tool.permissions) ||
    record.scope_hash !== payloadHash(context.scope)
  ) {
    return { reply: RESTRICTED_TEXT, restricted: true };
  }
  if (record.status === 'completed') {
    const envelope = persistedEnvelope(parseStoredJson(record.response_json));
    const requisitionId = envelope.toolResult?.data?.requisitionId;
    if (requisitionId) {
      const policy = ScopeGuard.getPolicy('purchase_requisition');
      const allowed = await DataScopeService.assertRecordAccess(
        connection,
        {
          ...request,
          userPermissions: context.permissions,
          authzScope: context.scope,
        },
        policy.table,
        requisitionId,
        { ...policy, deletedAtColumn: false }
      );
      if (!allowed) return { reply: RESTRICTED_TEXT, restricted: true };
    }
    return envelope;
  }
  if (
    record.status === 'pending' &&
    parseStoredJson(record.preview_json)?.executionMode === 'automatic'
  ) {
    // History only projects a recoverable identity. Resolving or terminalizing
    // this automatic operation belongs to the operation service under its lock.
    const text = '原操作结果尚未核实，请核对原操作结果。';
    return {
      reply: text,
      toolUsed: record.tool_name,
      toolResult: {
        operationId: record.id,
        success: false,
        executed: false,
        requiresUserAction: false,
        transactionCommitted: null,
        type: 'operation_recovery',
        message: text,
      },
    };
  }
  // An old pending operation is an identifier, never an imported authority to write.
  return {
    reply: '已保留旧操作记录，请核对当前结果；旧预览不能直接确认。',
    toolUsed: record.tool_name,
    toolResult: {
      operationId: record.id,
      success: true,
      executed: false,
      awaitingConfirmation: true,
      type: 'mutation_preview',
      message: '请核对当前结果，必要时重新生成预览',
    },
  };
}

async function importedOperation(id, request, context) {
  const [[record]] = await pool.query(
    `SELECT ${AI_OPERATION_HISTORY_COLUMNS} FROM ai_operations WHERE id = ? AND user_id = ?`,
    [id, context.userId]
  );
  if (!record) throw operationError('待迁移的操作记录不存在或不属于当前账号', 404, 'NOT_FOUND');
  return readableOperation(record, request, context);
}

async function repairOperationRows(rows, context, connection) {
  const recovered = new Set();
  const ids = [...new Set(rows.flatMap(linkedOperationIds))];
  if (!ids.length) return recovered;
  const [records] = await connection.query(
    `SELECT ${AI_OPERATION_HISTORY_COLUMNS} FROM ai_operations WHERE user_id = ? AND id IN (?) AND status IN ('pending', 'completed')`,
    [context.userId, ids]
  );
  const byId = new Map(
    records
      .filter(
        (record) =>
          record.status === 'completed' ||
          parseStoredJson(record.preview_json)?.executionMode === 'automatic'
      )
      .map((record) => [record.id, record])
  );
  for (const row of rows) {
    let envelope = parseStoredJson(row.payload_json) || {};
    let changed = false;
    const linkedIds = [...new Set([...linkedOperationIds(row), ...operationIds(envelope)])];
    for (const id of linkedIds) {
      if (!byId.has(id)) continue;
      const latest = await readableOperation(byId.get(id), context.request, context, connection);
      if (latest.restricted) {
        row.restricted = true;
        continue;
      }
      let replacement = changedOperation(envelope, id, latest);
      if (!replacement && envelope.historySaveCheckpoint) {
        const items = [...results(envelope), ...results(latest)];
        replacement = {
          ...envelope,
          toolUsed: [...new Set(items.map((item) => item.tool))].join(', '),
          toolResult: items,
          reply: require('./AIAgentService').renderBusinessResultFallback(items),
        };
      }
      if (replacement && JSON.stringify(replacement) !== JSON.stringify(envelope)) {
        envelope = replacement;
        changed = true;
      }
    }
    if (
      envelope.historySaveCheckpoint &&
      row.client_message_id &&
      row.request_state === 'failed' &&
      !row.restricted &&
      row.authorization_hash === context.hash &&
      linkedIds.every((id) => byId.get(id)?.status === 'completed')
    ) {
      // A live multi-tool chat remains pending. Only an interrupted chat whose
      // linked operations are all terminal may be replayed without a new model
      // call. This recovers known receipts, not an unrecorded model plan.
      delete envelope.historySaveCheckpoint;
      delete envelope.failed;
      delete envelope.failure;
      envelope.reply = `这条提问的完整回复未保存，已恢复原操作回执。\n\n${envelope.reply || ''}`;
      await connection.query(
        `UPDATE ai_chat_messages SET request_state = 'completed', failed = 0,
         updated_at = CURRENT_TIMESTAMP WHERE user_id = ? AND generation = ?
         AND client_message_id = ? AND request_state IN ('pending', 'failed')`,
        [context.userId, row.generation, row.client_message_id]
      );
      row.request_state = 'completed';
      row.failed = 0;
      recovered.add(row.client_message_id);
      for (const related of rows) {
        if (related.client_message_id === row.client_message_id) {
          related.request_state = 'completed';
          related.failed = 0;
        }
      }
      changed = true;
    }
    if (!changed) continue;
    row.content = envelope.reply || row.content;
    row.payload_json = JSON.stringify(envelope);
    row.operation_ids_json = JSON.stringify(operationIds(envelope));
    await connection.query(
      `UPDATE ai_chat_messages SET content = ?, payload_json = ?, operation_ids_json = ?,
       updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND generation = ?`,
      [
        row.content,
        row.payload_json,
        row.operation_ids_json,
        row.id,
        context.userId,
        row.generation,
      ]
    );
  }
  return recovered;
}

class AIChatHistoryService {
  static async chat(input, request) {
    const acceptedInput = {
      ...input,
      clientMessageId: input?.clientMessageId ?? crypto.randomUUID(),
    };
    validateChat(acceptedInput);
    const context = await authorization(request);
    const started = await beginChat(acceptedInput, context);
    if (started.failure)
      throw operationError(
        started.failure.message,
        started.failure.statusCode,
        started.failure.code
      );
    if (started.replay)
      return { ...started.replay, clientMessageId: acceptedInput.clientMessageId };
    let envelope;
    try {
      envelope = await require('./AIAgentService').run({
        userPrompt: acceptedInput.message,
        history: started.history,
        bomConversationContext: started.bomConversationContext,
        ...(started.cloneCandidateContinuation
          ? { cloneCandidateContinuation: started.cloneCandidateContinuation }
          : {}),
        ...(started.materialRequestContinuation
          ? { materialRequestContinuation: started.materialRequestContinuation }
          : {}),
        req: request,
        request,
        onMutationPrepared: (operation, connection) =>
          checkpointChatOperation(acceptedInput, started, context, operation, connection),
      });
    } catch (error) {
      const publicMessage =
        error.statusCode < 500 ? error.message : 'AI服务暂时不可用，请稍后使用新提问重试。';
      const failure = { statusCode: error.statusCode || 503, code: error.code || 'AI_CHAT_FAILED' };
      try {
        await finishChat(
          acceptedInput,
          started,
          context,
          { reply: publicMessage, failed: true, failure },
          failure
        );
      } catch (storageError) {
        logger.warn('AI失败记录暂时无法保存', { code: storageError.code || 'HISTORY_SAVE_FAILED' });
      }
      throw error;
    }
    let finished;
    try {
      finished = await finishChat(acceptedInput, started, context, envelope);
    } catch (storageError) {
      // A failed history projection is not an upstream model failure. Keep the
      // original operation identity so the client recovers instead of repeating
      // an already committed business write.
      storageError.historyProjectionFailed = true;
      storageError.statusCode = 503;
      const ids = operationIds(envelope);
      storageError.historyOperationCheckpoint = ids.length > 0;
      if (ids.length === 1) {
        storageError.operationId = ids[0];
        const receipt = results(envelope).find(
          (item) => item?.result?.operationId === ids[0]
        )?.result;
        storageError.transactionCommitted =
          receipt?.executed === true ? true : (receipt?.transactionCommitted ?? null);
      }
      throw storageError;
    }
    if (finished.cleared) {
      throw operationError('该提问所属的历史已清空，旧结果未重新保存', 409, 'AI_HISTORY_CLEARED');
    }
    const currentContext = await authorization(request);
    const stored = replayEnvelope(
      finished.rows[0],
      finished.rows[1],
      currentContext,
      finished.generation
    );
    // Only the immediate authenticated response may carry fresh confirmation credentials.
    if (stored.restricted) return { ...stored, clientMessageId: acceptedInput.clientMessageId };
    delete envelope.pendingMaterialRequest;
    const historyMessages = stored.historyMessages.map((item) =>
      item.role === 'assistant'
        ? {
            ...item,
            content: envelope.reply || item.content,
            toolUsed: envelope.toolUsed,
            toolArgs: envelope.toolArgs,
            toolResult: envelope.toolResult,
          }
        : item
    );
    return {
      ...envelope,
      historyMessages,
      historyGeneration: finished.generation,
      clientMessageId: acceptedInput.clientMessageId,
    };
  }

  static async get(request, query = {}) {
    const context = await authorization(request);
    const limit = query.limit === undefined ? 60 : Number(query.limit);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
      throw operationError('历史条数需为1至100');
    if (
      query.beforeId !== undefined &&
      (typeof query.beforeId !== 'string' || !/^[1-9]\d{0,19}$/.test(query.beforeId))
    )
      throw operationError('历史游标无效');
    return lockedTimeline(context.userId, async (connection, generation) => {
      const [[count]] = await connection.query(
        `SELECT COUNT(*) AS total FROM ai_chat_messages WHERE user_id = ? AND generation = ?
         AND request_state <> 'cleared'`,
        [context.userId, generation]
      );
      const total = Number(count.total);
      let clause = '';
      const values = [context.userId, generation];
      if (query.beforeId) {
        const [[cursor]] = await connection.query(
          'SELECT id, created_at FROM ai_chat_messages WHERE user_id = ? AND generation = ? AND id = ?',
          [context.userId, generation, query.beforeId]
        );
        if (!cursor) return { messages: [], hasMore: false, nextCursor: null, generation, total };
        clause = ' AND (created_at < ? OR (created_at = ? AND id < ?))';
        values.push(cursor.created_at, cursor.created_at, cursor.id);
      }
      values.push(limit + 1);
      const [rows] = await connection.query(
        `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
         AND request_state <> 'cleared'${clause} ORDER BY created_at DESC, id DESC LIMIT ?`,
        values
      );
      const hasMore = rows.length > limit;
      const selected = rows.slice(0, limit).reverse();
      await expirePending(connection, context, generation, selected);
      await repairOperationRows(selected, context, connection);
      return {
        messages: selected.map((row) => message(row, context)),
        hasMore,
        nextCursor: hasMore && selected.length ? String(selected[0].id) : null,
        generation,
        total,
      };
    });
  }

  static async clear(request) {
    return lockedTimeline(owner(request), async (connection, generation) => {
      const next = generation + 1;
      await connection.query(
        'UPDATE ai_chat_timelines SET generation = ?, updated_at = CURRENT_TIMESTAMP WHERE user_id = ?',
        [next, owner(request)]
      );
      // Keep only empty identity tombstones, so neither an in-flight completion nor
      // replaying an old request/import can recreate explicitly cleared content.
      await connection.query(
        `UPDATE ai_chat_messages SET content = '', payload_json = NULL, operation_ids_json = NULL,
         authorization_hash = NULL, business_result = 0, failed = 0, request_state = 'cleared',
         updated_at = CURRENT_TIMESTAMP WHERE user_id = ?`,
        [owner(request)]
      );
      return { generation: next };
    });
  }

  static async import(request, input = {}) {
    if (
      typeof input.sourceKey !== 'string' ||
      !input.sourceKey.trim() ||
      input.sourceKey.length > 256 ||
      !Array.isArray(input.messages) ||
      input.messages.length > 200 ||
      input.messages.some(
        (item) =>
          !item ||
          !['user', 'assistant'].includes(item.role) ||
          typeof item.content !== 'string' ||
          item.content.length > 32000
      )
    ) {
      throw operationError('旧历史记录格式或长度无效');
    }
    const ids = input.operationIds ?? [];
    if (
      !Array.isArray(ids) ||
      ids.length > 100 ||
      ids.some((id) => typeof id !== 'string' || !UUID.test(id))
    ) {
      throw operationError('旧操作记录标识无效');
    }
    const context = await authorization(request);
    const verified = [];
    for (const id of [...new Set(ids)]) {
      try {
        verified.push({ id, envelope: await importedOperation(id, request, context) });
      } catch (error) {
        if (error.statusCode !== 404) throw error;
        // A missing or foreign old reference carries no execution authority.
        // Preserve its identifier as prose, while allowing valid history through.
        verified.push({ id, envelope: null, unverified: true });
      }
    }
    const sourceHash = payloadHash(input.sourceKey.trim());
    return lockedTimeline(context.userId, async (connection, generation) => {
      let imported = 0;
      let skipped = 0;
      const fallback = new Date();
      const entries = input.messages.map((item, index) => {
        const identity =
          item.id !== undefined
            ? { id: String(item.id), role: item.role }
            : {
                role: item.role,
                content: item.content,
                time: item.time || item.createdAt || null,
                index,
              };
        return {
          role: item.role,
          content: item.content,
          envelope: null,
          identity: payloadHash(identity),
          createdAt: historicalDate(item, fallback),
          time: typeof item.time === 'string' ? item.time.slice(0, 64) : null,
          clientMessageId:
            typeof item.clientMessageId === 'string' && UUID.test(item.clientMessageId)
              ? item.clientMessageId
              : null,
        };
      });
      for (const { id, envelope, unverified } of verified)
        entries.push({
          role: 'assistant',
          content: unverified
            ? `旧操作引用 ${id} 无法核验，未取得可信的执行结果。`
            : envelope.reply || '已迁移旧操作回执，请核对业务结果。',
          envelope,
          identity: payloadHash({ operationId: id }),
          createdAt: fallback,
          time: null,
          clientMessageId: null,
        });
      for (const entry of entries) {
        if (!entry.content.trim()) {
          skipped += 1;
          continue;
        }
        // Legacy toolResult is deliberately ignored. Only verified server receipts
        // may become structured results; arbitrary old JSON cannot assert execution.
        const safe = entry.envelope ? persistedEnvelope(entry.envelope) : null;
        const [result] = await connection.query(
          `INSERT IGNORE INTO ai_chat_messages (user_id, generation, role, client_message_id,
           request_state, content, payload_json, operation_ids_json, authorization_hash,
           business_result, source_hash, source_message_hash, client_time, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'imported', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            context.userId,
            generation,
            entry.role,
            entry.clientMessageId,
            entry.content,
            safe ? JSON.stringify(safe) : null,
            safe ? JSON.stringify(operationIds(safe)) : null,
            context.hash,
            safe ? 1 : 0,
            sourceHash,
            entry.identity,
            entry.time,
            entry.createdAt,
            entry.createdAt,
          ]
        );
        if (result.affectedRows) imported += 1;
        else skipped += 1;
      }
      return { imported, skipped };
    });
  }

  static async updateOperation(id, envelope, request) {
    const context = await authorization(request);
    return lockedTimeline(context.userId, async (connection, generation) => {
      const [rows] = await connection.query(
        `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ?
         AND role = 'assistant' AND JSON_CONTAINS(operation_ids_json, ?)`,
        [context.userId, generation, JSON.stringify(id)]
      );
      const updatedIds = [];
      for (const row of rows) {
        const changed = changedOperation(parseStoredJson(row.payload_json) || {}, id, envelope);
        if (!changed) continue;
        await connection.query(
          `UPDATE ai_chat_messages SET content = ?, payload_json = ?, operation_ids_json = ?,
           updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND generation = ?`,
          [
            changed.reply || row.content,
            JSON.stringify(changed),
            JSON.stringify(operationIds(changed)),
            row.id,
            context.userId,
            generation,
          ]
        );
        updatedIds.push(row.id);
      }
      if (!updatedIds.length) return { generation, messages: [] };
      const [updated] = await connection.query(
        `SELECT ${AI_CHAT_MESSAGE_COLUMNS} FROM ai_chat_messages WHERE user_id = ? AND generation = ? AND id IN (?)
         ORDER BY created_at ASC, id ASC`,
        [context.userId, generation, updatedIds]
      );
      return { generation, messages: updated.map((row) => message(row, context)) };
    });
  }
}

module.exports = AIChatHistoryService;
