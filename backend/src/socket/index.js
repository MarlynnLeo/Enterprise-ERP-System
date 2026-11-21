/**
 * socket/index.js
 * @description Socket.IO 服务初始化与事件管理
 */

const { Server } = require('socket.io');
const proxyaddr = require('proxy-addr');
const { isIP } = require('node:net');
const { logger } = require('../utils/logger');
const { pool } = require('../config/db');
const { createCorsOptions } = require('../config/cors');
const { verifyAccessToken } = require('../config/jwtEnhanced');
const PermissionService = require('../services/PermissionService');
const { PermissionUtils } = require('../utils/authUtils');
const { normalizeId } = require('../utils/safeParseId');
const ChatMessageService = require('../services/ChatMessageService');

let io = null;
// userId -> Set<socketId> 的映射，支持多端登录
const onlineUsers = new Map();
const allowLegacyAccessTokens =
  process.env.NODE_ENV !== 'production' && process.env.ALLOW_LEGACY_ACCESS_TOKENS === 'true';
const CHAT_ACCESS_PERMISSIONS = ['chat:access', 'system:notifications'];
const CHAT_SEND_PERMISSIONS = ['chat:send', 'chat:access', 'system:notifications'];
const SOCKET_AUTH_REFRESH_INTERVAL_MS = 30 * 1000;
const SOCKET_MAX_CONNECTIONS_PER_IP =
  Number.parseInt(process.env.SOCKET_MAX_CONNECTIONS_PER_IP, 10) || 25;
// Use the same trusted-proxy boundary as Express. Direct clients cannot change
// their quota by supplying forwarding headers; trusted Nginx clients get their
// own quota instead of sharing the reverse proxy's transport address.
function getSocketConnectionKey(request, trustProxy = () => false) {
  const remoteAddress = request?.socket?.remoteAddress || request?.connection?.remoteAddress;
  if (!remoteAddress) return 'unknown';
  const address = proxyaddr(
    { socket: { remoteAddress }, headers: request.headers || {} },
    trustProxy
  );
  return isIP(address) ? address : remoteAddress;
}

function hasAnyPermission(userPermissions, permissions) {
  return permissions.some((permission) =>
    PermissionUtils.hasPermission(userPermissions, permission)
  );
}

function getCookieValue(cookieHeader, name) {
  if (!cookieHeader) return null;
  const cookies = cookieHeader.split(';');
  for (const cookie of cookies) {
    const [rawKey, ...valueParts] = cookie.trim().split('=');
    if (rawKey === name) {
      return decodeURIComponent(valueParts.join('='));
    }
  }
  return null;
}

function authenticationError(message) {
  return Object.assign(new Error(message), { data: { code: 'AUTHENTICATION_ERROR' } });
}

async function verifySocketToken(token) {
  const decoded = verifyAccessToken(token);
  const userId = normalizeId(decoded?.id ?? decoded?.userId);
  if (userId === null) {
    throw new Error('Invalid token user');
  }

  const [users] = await pool.execute(
    `SELECT id, username, real_name, status, token_version
     FROM users
     WHERE id = ?
     LIMIT 1`,
    [userId]
  );
  const user = users[0];
  if (!user || Number(user.status) !== 1) {
    throw new Error('User is unavailable');
  }

  if (
    decoded.tokenVersion === undefined
      ? !allowLegacyAccessTokens
      : Number(decoded.tokenVersion) !== Number(user.token_version || 0)
  ) {
    throw new Error('Token has been revoked');
  }

  return {
    id: userId,
    username: user.username,
    realName: user.real_name,
    tokenVersion: Number(user.token_version || 0),
  };
}

async function isConversationMember(conversationId, userId) {
  const [memberRows] = await pool.execute(
    `SELECT cm.id FROM chat_conversation_members cm
     JOIN chat_conversations c ON c.id = cm.conversation_id
     WHERE cm.conversation_id = ? AND cm.user_id = ? AND c.deleted_at IS NULL LIMIT 1`,
    [conversationId, userId]
  );
  return memberRows.length > 0;
}

async function refreshSocketAuthorization(socket) {
  const [users] = await pool.execute(
    'SELECT id, username, real_name, status, token_version FROM users WHERE id = ? LIMIT 1',
    [socket.userId]
  );
  const user = users[0];
  if (
    !user ||
    Number(user.status) !== 1 ||
    Number(socket.tokenVersion) !== Number(user.token_version || 0)
  ) {
    socket.disconnect(true);
    return false;
  }

  const permissions = await PermissionService.getUserPermissions(user.id);
  socket.userPermissions = permissions;
  socket.chatAccessAllowed = hasAnyPermission(permissions, CHAT_ACCESS_PERMISSIONS);
  socket.chatSendAllowed = hasAnyPermission(permissions, CHAT_SEND_PERMISSIONS);
  socket.lastAuthorizationCheckAt = Date.now();
  return true;
}

/**
 * 初始化 Socket.IO
 * @param {import('http').Server} httpServer
 */
function initSocket(httpServer, { trustProxy = () => false } = {}) {
  const socketConnectionsByIp = new Map();
  io = new Server(httpServer, {
    cors: createCorsOptions({ methods: ['GET', 'POST'] }),
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    maxHttpBufferSize: 1e6,
    allowRequest: (request, callback) => {
      const ip = getSocketConnectionKey(request, trustProxy);
      const count = socketConnectionsByIp.get(ip) || 0;
      if (count >= SOCKET_MAX_CONNECTIONS_PER_IP) {
        return callback('Too many socket connections', false);
      }
      socketConnectionsByIp.set(ip, count + 1);
      let released = false;
      const release = () => {
        if (released) return;
        released = true;
        const current = socketConnectionsByIp.get(ip) || 0;
        if (current <= 1) socketConnectionsByIp.delete(ip);
        else socketConnectionsByIp.set(ip, current - 1);
        detachHandshakeListeners();
      };
      const detachHandshakeListeners = () => {
        request.removeListener('aborted', release);
        request.socket?.removeListener('close', release);
      };
      // Reserve before the asynchronous Engine.IO handshake so simultaneous
      // requests cannot exceed the limit. Release pre-connection failures too.
      request.once('aborted', release);
      request.socket?.once('close', release);
      request.socketQuota = { release, detachHandshakeListeners, isReleased: () => released };
      return callback(null, true);
    },
    connectTimeout: 10000,
    pingTimeout: 20000,
    pingInterval: 25000,
  });

  io.engine.on('connection_error', ({ req }) => req?.socketQuota?.release());
  io.engine.on('connection', (transportSocket) => {
    const quota = transportSocket.request?.socketQuota;
    if (!quota) return;
    quota.detachHandshakeListeners();
    if (quota.isReleased()) {
      transportSocket.close(true);
      return;
    }
    // Authentication failures and timeouts still close Engine.IO. A polling
    // HTTP request ending is not the end of the underlying Engine.IO session.
    transportSocket.once('close', quota.release);
  });

  // JWT 鉴权中间件
  io.use(async (socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        getCookieValue(socket.handshake.headers?.cookie, 'accessToken');
      if (!token) {
        return next(authenticationError('未提供认证令牌'));
      }
      const user = await verifySocketToken(token);
      const userPermissions = await PermissionService.getUserPermissions(user.id);
      socket.userId = user.id;
      socket.userName = user.realName || user.username;
      socket.tokenVersion = user.tokenVersion;
      socket.userPermissions = userPermissions;
      socket.chatAccessAllowed = hasAnyPermission(userPermissions, CHAT_ACCESS_PERMISSIONS);
      socket.chatSendAllowed = hasAnyPermission(userPermissions, CHAT_SEND_PERMISSIONS);
      next();
    } catch (error) {
      logger.warn('[Socket] Token validation failed:', { error: error.message });
      return next(authenticationError('令牌无效或已过期'));
    }
  });

  io.on('connection', (socket) => {
    const userId = socket.userId;
    logger.info(`[Socket] 用户 ${userId} 已连接 (${socket.id})`);

    // 记录在线状态
    if (!onlineUsers.has(userId)) {
      onlineUsers.set(userId, new Set());
    }
    onlineUsers.get(userId).add(socket.id);

    // 加入用户专属房间
    socket.join(`user:${userId}`);

    // 广播在线状态
    io.emit('user:online', { userId, online: true });

    const ensureFreshAuthorization = async () => {
      if (
        socket.lastAuthorizationCheckAt &&
        Date.now() - socket.lastAuthorizationCheckAt < SOCKET_AUTH_REFRESH_INTERVAL_MS
      ) {
        return true;
      }
      try {
        return await refreshSocketAuthorization(socket);
      } catch (error) {
        logger.warn('[Socket] authorization refresh failed', { userId, error: error.message });
        socket.disconnect(true);
        return false;
      }
    };
    socket.lastAuthorizationCheckAt = Date.now();

    // ==================== 聊天事件 ====================

    // 加入会话房间
    socket.on('chat:join', async (conversationId, callback) => {
      try {
        conversationId = normalizeId(conversationId);
        if (conversationId === null) return callback?.({ error: '参数不完整' });
        if (!(await ensureFreshAuthorization())) return callback?.({ error: 'UNAUTHORIZED' });
        if (!socket.chatAccessAllowed) {
          return callback?.({ error: 'FORBIDDEN' });
        }
        if (!(await isConversationMember(conversationId, userId))) {
          return callback?.({ error: 'FORBIDDEN' });
        }

        await socket.join(`conv:${conversationId}`);
        callback?.({ success: true });
      } catch (err) {
        logger.error('[Socket] 加入会话房间失败:', err.message);
        callback?.({ error: 'JOIN_FAILED' });
      }
    });

    // 离开会话房间
    socket.on('chat:leave', (conversationId) => {
      conversationId = normalizeId(conversationId);
      if (conversationId === null) return;
      socket.leave(`conv:${conversationId}`);
    });

    // 发送消息
    socket.on('chat:send', async (data, callback) => {
      try {
        const normalized = ChatMessageService.normalizeChatMessage(data);
        if (normalized.error) return callback?.({ error: normalized.error });
        if (!(await ensureFreshAuthorization())) return callback?.({ error: 'UNAUTHORIZED' });
        if (!socket.chatSendAllowed) {
          return callback?.({ error: 'FORBIDDEN' });
        }

        const { conversationId } = normalized;
        const { message, preview, recipients, duplicate } = await ChatMessageService.sendMessage(
          { id: userId, tokenVersion: socket.tokenVersion },
          normalized
        );
        // Nothing is observable on the socket until every database change has
        // committed. Retried keys acknowledge the stored message without replay.
        if (!duplicate) {
          io.to(`conv:${conversationId}`).emit('chat:message', message);
          recipients.forEach((member) => {
            io.to(`user:${member.user_id}`).emit('chat:new-message', {
              conversationId,
              messageId: message.id,
              preview,
              senderName: message.sender_name,
              createdAt: message.created_at,
              unreadCount: Number(member.unread_count),
            });
          });
        }

        callback?.({ success: true, message });
      } catch (err) {
        logger.error('[Socket] 发送消息失败:', err.message);
        callback?.({ error: err.statusCode ? err.message : '发送失败' });
      }
    });

    // 正在输入
    socket.on('chat:typing', async (conversationId) => {
      try {
        conversationId = normalizeId(conversationId);
        if (conversationId === null) return;
        if (!(await ensureFreshAuthorization())) return;
        if (!socket.chatAccessAllowed) {
          return;
        }
        if (!(await isConversationMember(conversationId, userId))) {
          return;
        }
        socket.to(`conv:${conversationId}`).emit('chat:typing', {
          conversationId,
          userId,
          userName: socket.userName,
        });
      } catch (err) {
        logger.error('[Socket] 正在输入事件失败:', err.message);
      }
    });

    // 断开连接
    socket.on('disconnect', () => {
      logger.info(`[Socket] 用户 ${userId} 已断开 (${socket.id})`);
      const userSockets = onlineUsers.get(userId);
      if (userSockets) {
        userSockets.delete(socket.id);
        if (userSockets.size === 0) {
          onlineUsers.delete(userId);
          io.emit('user:online', { userId, online: false });
        }
      }
    });
  });

  logger.info('[Socket] Socket.IO 服务已初始化');
  return io;
}

/** Immediately revoke all live sockets for a user after password/status/role
 * changes.  HTTP token_version checks alone cannot invalidate a long-lived
 * Socket.IO connection. */
function disconnectUserSockets(userId, reason = 'authorization_revoked') {
  const normalizedUserId = normalizeId(userId);
  if (!io || normalizedUserId === null) return 0;
  const sockets = onlineUsers.get(normalizedUserId);
  if (!sockets) return 0;
  let count = 0;
  for (const socketId of sockets) {
    const socket = io.sockets.sockets.get(socketId);
    if (socket) {
      socket.emit('auth:revoked', { reason });
      socket.disconnect(true);
      count += 1;
    }
  }
  onlineUsers.delete(normalizedUserId);
  return count;
}

/**
 * 获取 Socket.IO 实例
 */
function getIO() {
  return io;
}

/**
 * 获取在线用户列表
 */
function getOnlineUsers() {
  return Array.from(onlineUsers.keys());
}

/**
 * 优雅关闭 Socket.IO 服务
 */
async function closeSocket() {
  if (!io) return;
  const activeIo = io;
  io = null;
  onlineUsers.clear();
  await new Promise((resolve) => {
    try {
      activeIo.close(() => resolve());
    } catch {
      resolve();
    }
  });
  logger.info('[Socket] Socket.IO 服务已关闭');
}

module.exports = { initSocket, closeSocket, getIO, getOnlineUsers, disconnectUserSockets };
module.exports.getSocketConnectionKey = getSocketConnectionKey;
