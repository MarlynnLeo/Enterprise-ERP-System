/**
 * routes/chat.js
 * @description 即时通讯 REST API 路由
 */

const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/authEnhanced');
const { requirePermission } = require('../middleware/requirePermission');
const { pool } = require('../config/db');
const { getOnlineUsers, getIO } = require('../socket/index');
const { logger } = require('../utils/logger');
const { ResponseHandler } = require('../utils/responseHandler');
const { parsePagination, appendPaginationSQL } = require('../utils/safePagination');
const { normalizeAvatarUrl } = require('../utils/avatarUrl');
const { normalizeId, safeParseId } = require('../utils/safeParseId');
const ChatMessageService = require('../services/ChatMessageService');

router.use(authenticateToken);

const CHAT_ACCESS_PERMISSIONS = ['chat:access', 'system:notifications'];
const CHAT_SEND_PERMISSIONS = ['chat:send', 'chat:access', 'system:notifications'];
const CHAT_MANAGE_PERMISSIONS = ['chat:manage', 'chat:access', 'system:notifications'];
const MAX_GROUP_NAME_LENGTH = 100;
const MAX_GROUP_MEMBERS = 100;

router.use(requirePermission(CHAT_ACCESS_PERMISSIONS));

const getRequestUserId = (req) => {
  const userId = normalizeId(req.user?.id ?? req.user?.userId);
  if (userId === null) {
    throw Object.assign(new Error('登录身份无效'), { statusCode: 401, code: 'UNAUTHORIZED' });
  }
  return userId;
};

const respondChatError = (res, error, fallback) =>
  ResponseHandler.error(
    res,
    error.statusCode ? error.message : fallback,
    error.statusCode ? error.code || 'VALIDATION_ERROR' : 'SERVER_ERROR',
    error.statusCode || 500,
    error
  );

const getActiveUserIdSet = async (userIds, connection = pool) => {
  const ids = [...new Set(userIds.map(normalizeId))].filter((id) => id !== null);
  if (ids.length === 0) return new Set();

  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await connection.query(
    `SELECT id FROM users WHERE id IN (${placeholders}) AND status = 1`,
    ids
  );
  return new Set(rows.map((row) => normalizeId(row.id)).filter((id) => id !== null));
};

// ==================== 会话管理 ====================

// 获取当前用户的会话列表
router.get('/conversations', async (req, res) => {
  try {
    const userId = getRequestUserId(req);
    const [rows] = await pool.query(
      `
      SELECT
        c.id, c.name, c.type, c.last_message_at, c.last_message_preview, c.created_at,
        cm.unread_count,
        cm.last_read_at
      FROM chat_conversations c
      JOIN chat_conversation_members cm ON cm.conversation_id = c.id
      WHERE cm.user_id = ? AND c.deleted_at IS NULL
      ORDER BY c.last_message_at DESC
    `,
      [userId]
    );

    // 批量查出所有会话的成员信息（消除 N+1）
    const onlineUserIds = getOnlineUsers();
    if (rows.length > 0) {
      const convIds = rows.map((c) => c.id);
      const ph = convIds.map(() => '?').join(',');
      const [allMembers] = await pool.query(
        `
        SELECT cm.conversation_id, u.id, u.username, u.real_name, u.avatar
        FROM chat_conversation_members cm
        JOIN users u ON u.id = cm.user_id
        WHERE cm.conversation_id IN (${ph})
      `,
        convIds
      );
      // 按会话 ID 分组
      const memberMap = new Map();
      for (const m of allMembers) {
        if (!memberMap.has(m.conversation_id)) memberMap.set(m.conversation_id, []);
        memberMap.get(m.conversation_id).push(m);
      }
      for (const conv of rows) {
        conv.members = memberMap.get(conv.id) || [];
        conv.members.forEach((member) => {
          member.avatar = normalizeAvatarUrl(member.avatar);
        });
        if (conv.type === 'private') {
          const other = conv.members.find((m) => m.id !== userId);
          if (other) {
            conv.display_name = other.real_name || other.username;
            conv.display_avatar = other.avatar;
            conv.other_online = onlineUserIds.includes(other.id);
          }
        }
      }
    }

    ResponseHandler.success(res, { list: rows });
  } catch (error) {
    logger.error('获取会话列表失败:', error);
    respondChatError(res, error, '获取会话列表失败');
  }
});

// 创建或获取私聊会话
router.post(
  '/conversations/private',
  requirePermission(CHAT_SEND_PERMISSIONS),
  async (req, res) => {
    try {
      const userId = getRequestUserId(req);
      const targetUserId = normalizeId(req.body.targetUserId);
      if (!targetUserId || targetUserId === userId) {
        return ResponseHandler.error(res, '无效的目标用户', 'VALIDATION_ERROR', 400);
      }

      const activeUserIds = await getActiveUserIdSet([targetUserId]);
      if (!activeUserIds.has(targetUserId)) {
        return ResponseHandler.error(res, '目标用户不存在或已停用', 'VALIDATION_ERROR', 400);
      }

      // 查找是否已有私聊会话
      const [existing] = await pool.query(
        `
      SELECT c.id FROM chat_conversations c
      JOIN chat_conversation_members cm1 ON cm1.conversation_id = c.id AND cm1.user_id = ?
      JOIN chat_conversation_members cm2 ON cm2.conversation_id = c.id AND cm2.user_id = ?
      WHERE c.type = 'private' AND c.deleted_at IS NULL
      LIMIT 1
    `,
        [userId, targetUserId]
      );

      if (existing.length > 0) {
        return ResponseHandler.success(res, { conversationId: existing[0].id, isNew: false });
      }

      // 创建新会话
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [convResult] = await conn.query(
          'INSERT INTO chat_conversations (type, created_by) VALUES (?, ?)',
          ['private', userId]
        );
        const conversationId = convResult.insertId;
        await conn.query(
          'INSERT INTO chat_conversation_members (conversation_id, user_id) VALUES (?, ?), (?, ?)',
          [conversationId, userId, conversationId, targetUserId]
        );
        await conn.commit();
        ResponseHandler.success(res, { conversationId, isNew: true });
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    } catch (error) {
      logger.error('创建私聊会话失败:', error);
      respondChatError(res, error, '创建会话失败');
    }
  }
);

// 创建群聊会话
router.post(
  '/conversations/group',
  requirePermission(CHAT_MANAGE_PERMISSIONS),
  async (req, res) => {
    try {
      const userId = getRequestUserId(req);
      const name = String(req.body.name || '').trim();
      const memberIds = req.body.memberIds || [];
      if (
        !name ||
        name.length > MAX_GROUP_NAME_LENGTH ||
        !Array.isArray(memberIds) ||
        memberIds.length === 0
      ) {
        return ResponseHandler.error(res, '请提供群名和成员列表', 'VALIDATION_ERROR', 400);
      }
      if (memberIds.length > MAX_GROUP_MEMBERS) {
        return ResponseHandler.error(res, '群聊成员数量超出限制', 'VALIDATION_ERROR', 400);
      }

      const parsedMemberIds = memberIds.map(normalizeId);
      if (parsedMemberIds.some((id) => !id)) {
        return ResponseHandler.error(res, '成员列表包含无效用户', 'VALIDATION_ERROR', 400);
      }

      const allMembers = [...new Set([userId, ...parsedMemberIds])];
      const activeUserIds = await getActiveUserIdSet(allMembers);
      if (activeUserIds.size !== allMembers.length) {
        return ResponseHandler.error(
          res,
          '成员列表包含不存在或已停用的用户',
          'VALIDATION_ERROR',
          400
        );
      }

      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const [convResult] = await conn.query(
          'INSERT INTO chat_conversations (name, type, created_by) VALUES (?, ?, ?)',
          [name, 'group', userId]
        );
        const conversationId = convResult.insertId;
        const values = allMembers.map((id) => [conversationId, id]);
        await conn.query(
          'INSERT INTO chat_conversation_members (conversation_id, user_id) VALUES ?',
          [values]
        );
        // 插入系统消息
        await conn.query(
          'INSERT INTO chat_messages (conversation_id, sender_id, content, type) VALUES (?, ?, ?, ?)',
          [conversationId, userId, '群聊已创建', 'system']
        );
        await conn.query(
          'UPDATE chat_conversations SET last_message_at = NOW(), last_message_preview = ? WHERE id = ?',
          ['群聊已创建', conversationId]
        );
        await conn.commit();
        ResponseHandler.success(res, { conversationId });
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    } catch (error) {
      logger.error('创建群聊失败:', error);
      respondChatError(res, error, '创建群聊失败');
    }
  }
);

// ==================== 消息管理 ====================

// 获取会话消息历史
router.get('/conversations/:id/messages', async (req, res) => {
  try {
    const userId = getRequestUserId(req);
    const conversationId = safeParseId(req.params.id, '会话ID');
    const afterId =
      req.query.afterId === undefined ? null : safeParseId(req.query.afterId, 'afterId');
    const untilId =
      req.query.untilId === undefined ? null : safeParseId(req.query.untilId, 'untilId');
    const pagination = parsePagination(
      afterId ? 1 : req.query.page,
      req.query.pageSize ?? req.query.limit,
      {
        defaultPageSize: 30,
        maxPageSize: 100,
      }
    );
    if (!Number.isSafeInteger(pagination.offset)) {
      throw Object.assign(new Error('页码参数无效'), { statusCode: 400, code: 'VALIDATION_ERROR' });
    }

    // 验证成员
    const [memberCheck] = await pool.query(
      `SELECT cm.id FROM chat_conversation_members cm
       JOIN chat_conversations c ON c.id = cm.conversation_id
       WHERE cm.conversation_id = ? AND cm.user_id = ? AND c.deleted_at IS NULL`,
      [conversationId, userId]
    );
    if (memberCheck.length === 0) {
      return ResponseHandler.error(res, '无权访问该会话', 'FORBIDDEN', 403);
    }

    // Freeze the catch-up boundary before reading its pages. New commits above
    // this watermark belong to the next synchronization cycle.
    const [watermarkRows] = await pool.query(
      `SELECT COALESCE(MAX(id), 0) AS latest_message_id FROM chat_messages
       WHERE conversation_id = ? AND deleted_at IS NULL${untilId ? ' AND id <= ?' : ''}`,
      untilId ? [conversationId, untilId] : [conversationId]
    );
    const latestMessageId = Number(watermarkRows[0].latest_message_id);
    const where = `m.conversation_id = ? AND m.deleted_at IS NULL AND m.id <= ?${afterId ? ' AND m.id > ?' : ''}`;
    const parameters = afterId
      ? [conversationId, latestMessageId, afterId]
      : [conversationId, latestMessageId];

    const messageSql = appendPaginationSQL(
      `
      SELECT
        m.id, m.conversation_id, m.sender_id, m.content, m.type,
        m.file_url, m.file_name, m.created_at, m.client_message_id,
        COALESCE(NULLIF(TRIM(u.real_name), ''), u.username) AS sender_name, u.real_name AS sender_real_name, u.avatar AS sender_avatar
      FROM chat_messages m
      LEFT JOIN users u ON u.id = m.sender_id
      WHERE ${where}
      ORDER BY m.id ${afterId ? 'ASC' : 'DESC'}
    `,
      pagination.limit,
      pagination.offset
    );
    const [messages] = await pool.query(messageSql, parameters);
    messages.forEach((message) => {
      message.sender_avatar = normalizeAvatarUrl(message.sender_avatar);
    });

    const [countRows] = await pool.query(
      `SELECT COUNT(*) AS total FROM chat_messages m WHERE ${where}`,
      parameters
    );
    const total = Number(countRows[0].total);
    ResponseHandler.success(res, {
      list: afterId ? messages : messages.reverse(),
      hasMore: total > pagination.offset + messages.length,
      latestMessageId,
      total,
      page: pagination.page,
      pageSize: pagination.pageSize,
    });
  } catch (error) {
    logger.error('获取消息历史失败:', error);
    respondChatError(res, error, '获取消息失败');
  }
});

router.post('/conversations/:id/read', async (req, res) => {
  try {
    const conversationId = safeParseId(req.params.id, '会话ID');
    const messageId = safeParseId(req.body?.messageId, '消息ID');
    const userId = getRequestUserId(req);
    const result = await ChatMessageService.markRead(
      { id: userId, tokenVersion: req.user.tokenVersion },
      conversationId,
      messageId
    );
    getIO()?.to(`user:${userId}`).emit('chat:read', result);
    ResponseHandler.success(res, result);
  } catch (error) {
    logger.error('标记消息已读失败:', error);
    respondChatError(res, error, '标记消息已读失败');
  }
});

// ==================== 用户列表（聊天可选联系人） ====================

router.get('/contacts', requirePermission(CHAT_SEND_PERMISSIONS), async (req, res) => {
  try {
    const userId = getRequestUserId(req);
    const search = String(req.query.search || '')
      .trim()
      .slice(0, 50);
    let query = `
      SELECT id, username, real_name, avatar, department AS department_name
      FROM users
      WHERE id != ? AND status = 1
    `;
    const params = [userId];
    if (search) {
      query += ' AND (username LIKE ? OR real_name LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }
    query += ' ORDER BY real_name ASC LIMIT 50';

    const [users] = await pool.query(query, params);
    users.forEach((user) => {
      user.avatar = normalizeAvatarUrl(user.avatar);
    });
    const onlineUserIds = getOnlineUsers();
    users.forEach((u) => {
      u.online = onlineUserIds.includes(u.id);
    });

    ResponseHandler.success(res, { list: users });
  } catch (error) {
    logger.error('获取联系人列表失败:', error);
    respondChatError(res, error, '获取联系人失败');
  }
});

module.exports = router;
