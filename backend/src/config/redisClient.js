/**
 * redisClient.js
 * @description Redis 客户端单例 — 供限流、缓存等模块共用同一连接
 * @date 2026-04-17
 * @version 1.0.0
 */

const redis = require('redis');
const { logger } = require('../utils/logger');

let client = null;
let connectPromise = null;
const DEFAULT_REDIS_HOST = 'localhost';

/**
 * 获取或创建 Redis 客户端（懒初始化，保证单例）
 * @returns {Promise<import('redis').RedisClientType|null>}
 */
async function getRedisClient() {
  if (client && client.isOpen) return client;
  if (connectPromise) return connectPromise;

  const enabled = process.env.REDIS_ENABLED === 'true';
  if (!enabled) {
    logger.debug('Redis is disabled; connection skipped');
    return null;
  }

  connectPromise = (async () => {
    try {
      const url = buildRedisUrl();
      client = redis.createClient({
        url,
        socket: {
          // 取消固定次数放弃重连上限，采用有界退避（最高 10s）持续重连，确保 Redis 重启或网络闪断后自动恢复
          reconnectStrategy: (retries) => {
            const delayMs = Math.min(Math.max(retries, 1) * 500, 10000);
            if (retries === 1 || retries % 10 === 0) {
              logger.warn(`Redis 断连重连中 (第 ${retries} 次，下次退避 ${delayMs}ms)`);
            }
            return delayMs;
          },
        },
      });

      client.on('error', (err) => logger.error('Redis 错误:', err.message));
      client.on('reconnecting', () => logger.warn('Redis 重连中…'));

      await client.connect();
      logger.info(
        `Redis connected (${process.env.REDIS_HOST || DEFAULT_REDIS_HOST}:${process.env.REDIS_PORT || 6379})`
      );
      return client;
    } catch (err) {
      logger.error('Redis 连接失败，限流将回退到内存:', err.message);
      client = null;
      return null;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

function buildRedisUrl() {
  const host = process.env.REDIS_HOST || DEFAULT_REDIS_HOST;
  const port = process.env.REDIS_PORT || 6379;
  const password = process.env.REDIS_PASSWORD || '';
  const username = process.env.REDIS_USERNAME || '';
  const db = process.env.REDIS_DB || 0;
  // Redis default user: redis://:password@host:port/db
  // Redis 6+ ACL user: redis://username:password@host:port/db
  const encodedPassword = encodeURIComponent(password);
  const encodedUsername = encodeURIComponent(username);
  const auth = password ? `${username ? `${encodedUsername}:` : ':'}${encodedPassword}@` : '';
  return `redis://${auth}${host}:${port}/${db}`;
}

/**
 * 优雅关闭
 */
async function closeRedis() {
  if (client && client.isOpen) {
    await client.quit();
    logger.info('Redis 连接已关闭');
    client = null;
  }
}

module.exports = { getRedisClient, closeRedis };
