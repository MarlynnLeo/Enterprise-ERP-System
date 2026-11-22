/**
 * Online time tracking middleware.
 *
 * Records lightweight user activity events without blocking the request.
 */

const db = require('../config/db');
const { logger } = require('../utils/logger');

class OnlineTimeTracker {
  constructor() {
    this.excludePaths = [
      '/api/ping',
      '/api/health',
      '/ping',
      '/health',
      '/api/auth/refresh',
      '/api/system/notifications/unread-count',
      '/system/notifications/unread-count',
      '/api/notifications/unread-count',
      '/notifications/unread-count',
    ];
    this.lastRecordTime = new Map();
    this.minInterval = 60000;
  }

  createMiddleware() {
    return (req, res, next) => {
      // 使用 res.on('finish') 确保在所有中间件（包括异步的 authenticateToken）
      // 执行完毕后再记录活动，此时 req.user 已被正确设置
      res.on('finish', () => {
        this.recordActivity(req).catch((error) => {
          logger.debug('Failed to record online activity:', error.message);
        });
      });
      next();
    };
  }

  async recordActivity(req) {
    try {
      if (!this.shouldRecord(req)) {
        return;
      }

      const userId = req.user?.id;
      const username = req.user?.username;

      if (!userId || !username) {
        return;
      }

      const now = Date.now();
      const lastTime = this.lastRecordTime.get(userId) || 0;
      if (now - lastTime < this.minInterval) {
        return;
      }

      this.lastRecordTime.set(userId, now);

      const sql = `
        INSERT INTO audit_logs (
          user_id, username, module, action, method, path,
          ip_address, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NOW())
      `;

      const values = [
        userId,
        username,
        'system',
        'ACTIVITY',
        req.method,
        req.path,
        this.getClientIP(req),
      ];

      await db.query(sql, values);
    } catch (error) {
      logger.debug('Failed to record activity:', error.message);
    }
  }

  shouldRecord(req) {
    if (this.excludePaths.some((path) => req.path.startsWith(path))) {
      return false;
    }

    return Boolean(req.user);
  }

  getClientIP(req) {
    // Prefer Express-resolved req.ip (honours trust proxy). Never trust raw
    // X-Forwarded-For / X-Real-IP from untrusted clients when trust proxy is off.
    if (req?.ip) return req.ip;
    return (
      req.connection?.remoteAddress ||
      req.socket?.remoteAddress ||
      req.connection?.socket?.remoteAddress ||
      'unknown'
    );
  }

  cleanupCache() {
    const now = Date.now();
    const maxAge = 60000;

    for (const [userId, timestamp] of this.lastRecordTime.entries()) {
      if (now - timestamp > maxAge) {
        this.lastRecordTime.delete(userId);
      }
    }
  }
}

const tracker = new OnlineTimeTracker();
const onlineTimeCleanupTimer = setInterval(() => {
  tracker.cleanupCache();
}, 60000);
onlineTimeCleanupTimer.unref?.();

module.exports = tracker;
