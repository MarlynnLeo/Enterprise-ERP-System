const { pool } = require('../config/db');
const { normalizeId, safeParseId } = require('../utils/safeParseId');
const { normalizeAvatarUrl } = require('../utils/avatarUrl');
const { logger } = require('../utils/logger');

const MAX_MESSAGE_LENGTH = 2000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MESSAGE_COLUMNS =
  'id, conversation_id, sender_id, content, type, client_message_id, created_at';

function messageError(message, code, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function normalizeChatMessage(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { error: '参数不完整' };
  }
  const conversationId = normalizeId(data.conversationId);
  if (conversationId === null) return { error: '参数不完整' };
  const type = data.type === undefined ? 'text' : data.type;
  if (type !== 'text') return { error: '不支持的消息类型' };
  const content = typeof data.content === 'string' ? data.content.trim() : '';
  if (!content || content.length > MAX_MESSAGE_LENGTH) {
    return { error: `消息长度需在 1-${MAX_MESSAGE_LENGTH} 字之间` };
  }
  let clientMessageId = null;
  if (data.clientMessageId !== undefined && data.clientMessageId !== null) {
    if (typeof data.clientMessageId !== 'string' || !UUID_PATTERN.test(data.clientMessageId)) {
      return { error: '消息重试标识无效' };
    }
    clientMessageId = data.clientMessageId.toLowerCase();
  }
  return { conversationId, content, type, clientMessageId };
}

function formatMessage(row, sender) {
  // Keep the existing Socket.IO wire fields for clients without retry keys.
  return {
    id: Number(row.id),
    conversation_id: Number(row.conversation_id),
    sender_id: Number(row.sender_id),
    sender_name: sender.real_name || sender.username,
    sender_real_name: sender.real_name || null,
    sender_avatar: normalizeAvatarUrl(sender.avatar),
    content: row.content,
    type: row.type,
    client_message_id: row.client_message_id || null,
    created_at: row.created_at,
  };
}

function assertSameMessage(row, senderId, payload) {
  if (
    Number(row.sender_id) !== senderId ||
    Number(row.conversation_id) !== payload.conversationId ||
    row.content !== payload.content ||
    row.type !== payload.type
  ) {
    throw messageError('消息重试标识与原消息不一致', 'IDEMPOTENCY_CONFLICT', 409);
  }
}

async function findRetry(connection, senderId, clientMessageId) {
  if (!clientMessageId) return null;
  const [rows] = await connection.execute(
    `SELECT ${MESSAGE_COLUMNS} FROM chat_messages
     WHERE sender_id = ? AND client_message_id = ? FOR UPDATE`,
    [senderId, clientMessageId]
  );
  return rows[0] || null;
}

function normalizeActor(actor) {
  const userId = normalizeId(actor?.id);
  const tokenVersion = actor?.tokenVersion;
  if (
    userId === null ||
    typeof tokenVersion !== 'number' ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 0
  )
    throw messageError('UNAUTHORIZED', 'UNAUTHORIZED', 401);
  return { userId, tokenVersion };
}

async function lockConversationParticipant(connection, actor, conversationId) {
  // Permission prechecks run before this transaction. A revocation can commit
  // while a send/read waits for the user lock, so bind both writes to the locked
  // principal's current authenticated version.
  const [[user]] = await connection.execute(
    'SELECT id, username, real_name, avatar, token_version FROM users WHERE id = ? AND status = 1 FOR UPDATE',
    [actor.userId]
  );
  if (!user || Number(user.token_version) !== actor.tokenVersion) {
    throw messageError('UNAUTHORIZED', 'UNAUTHORIZED', 401);
  }
  const [[conversation]] = await connection.execute(
    'SELECT id FROM chat_conversations WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
    [conversationId]
  );
  if (!conversation) throw messageError('会话不存在或已删除', 'CONVERSATION_NOT_FOUND', 404);
  const [[member]] = await connection.execute(
    'SELECT id, unread_count FROM chat_conversation_members WHERE conversation_id = ? AND user_id = ? FOR UPDATE',
    [conversationId, actor.userId]
  );
  if (!member) throw messageError('您不是该会话的成员', 'FORBIDDEN', 403);
  return { user, member };
}

async function withConversationTransaction(rawActor, rawConversationId, operation) {
  const actor = normalizeActor(rawActor);
  const conversationId = safeParseId(rawConversationId, '会话ID');
  const connection = await pool.getConnection();
  let inTransaction = false;
  try {
    await connection.beginTransaction();
    inTransaction = true;

    const participant = await lockConversationParticipant(connection, actor, conversationId);
    const result = await operation({
      connection,
      conversationId,
      userId: actor.userId,
      ...participant,
    });
    await connection.commit();
    inTransaction = false;
    return result;
  } catch (error) {
    if (inTransaction) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        logger.error('[Chat] transaction rollback failed', { error: rollbackError.message });
        connection.destroy?.();
      }
    }
    throw error;
  } finally {
    try {
      await connection.release();
    } catch (releaseError) {
      logger.error('[Chat] connection release failed', { error: releaseError.message });
      connection.destroy?.();
    }
  }
}

async function sendMessage(actor, data) {
  const payload = normalizeChatMessage(data);
  if (payload.error) throw messageError(payload.error, 'INVALID_MESSAGE');
  const { conversationId, content, type, clientMessageId } = payload;
  return withConversationTransaction(
    actor,
    conversationId,
    async ({ connection, userId, user }) => {
      // The user lock serializes retry keys across conversations. The unique
      // index also guards callers that do not take that lock.
      let existing = await findRetry(connection, userId, clientMessageId);
      if (existing) {
        assertSameMessage(existing, userId, payload);
        return { message: formatMessage(existing, user), recipients: [], duplicate: true };
      }
      let inserted;
      try {
        [inserted] = await connection.execute(
          'INSERT INTO chat_messages (conversation_id, sender_id, content, type, client_message_id) VALUES (?, ?, ?, ?, ?)',
          [conversationId, userId, content, type, clientMessageId]
        );
      } catch (error) {
        if (!clientMessageId || (error.code !== 'ER_DUP_ENTRY' && error.errno !== 1062))
          throw error;
        existing = await findRetry(connection, userId, clientMessageId);
        if (!existing) throw error;
        assertSameMessage(existing, userId, payload);
        return { message: formatMessage(existing, user), recipients: [], duplicate: true };
      }
      const [[storedMessage]] = await connection.execute(
        `SELECT ${MESSAGE_COLUMNS} FROM chat_messages WHERE id = ?`,
        [inserted.insertId]
      );
      if (!storedMessage) throw new Error('Inserted chat message is unavailable');
      const preview = content.substring(0, 100);
      await connection.execute(
        'UPDATE chat_conversations SET last_message_at = ?, last_message_preview = ? WHERE id = ?',
        [storedMessage.created_at, preview, conversationId]
      );
      await connection.execute(
        'UPDATE chat_conversation_members SET unread_count = unread_count + 1 WHERE conversation_id = ? AND user_id != ?',
        [conversationId, userId]
      );
      const [recipients] = await connection.execute(
        'SELECT user_id, unread_count FROM chat_conversation_members WHERE conversation_id = ? AND user_id != ? FOR UPDATE',
        [conversationId, userId]
      );
      return { message: formatMessage(storedMessage, user), preview, recipients, duplicate: false };
    }
  );
}

async function markRead(actor, rawConversationId, rawMessageId) {
  const messageId = safeParseId(rawMessageId, '消息ID');
  return withConversationTransaction(
    actor,
    rawConversationId,
    async ({ connection, conversationId, userId, member }) => {
      const [[target]] = await connection.execute(
        'SELECT id FROM chat_messages WHERE id = ? AND conversation_id = ? AND deleted_at IS NULL FOR UPDATE',
        [messageId, conversationId]
      );
      if (!target)
        throw messageError('目标消息不存在或不属于该会话', 'CONVERSATION_MESSAGE_NOT_FOUND', 404);
      // The conversation lock excludes intervening sends. A stale read marker
      // can reduce the current unread count, but cannot revive messages already
      // cleared by a more recent read on another device.
      const [[snapshot]] = await connection.execute(
        `SELECT COALESCE(MAX(id), 0) AS latest_message_id,
        COUNT(CASE WHEN id > ? AND sender_id != ? THEN 1 END) AS remaining_count
       FROM chat_messages WHERE conversation_id = ? AND deleted_at IS NULL`,
        [messageId, userId, conversationId]
      );
      const remaining = Number(snapshot.remaining_count);
      await connection.execute(
        'UPDATE chat_conversation_members SET unread_count = LEAST(COALESCE(unread_count, 0), ?), last_read_at = NOW() WHERE id = ?',
        [remaining, member.id]
      );
      return {
        conversationId,
        messageId,
        latestMessageId: Number(snapshot.latest_message_id),
        unreadCount: Math.min(Number(member.unread_count || 0), remaining),
      };
    }
  );
}

module.exports = { sendMessage, markRead, normalizeChatMessage };
