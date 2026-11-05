/**
 * rateLimiter.js
 * @description API限流中间件 — Redis 分布式 + 内存回退
 * @date 2026-04-18
 * @version 3.1.0
 *
 * ✅ v3.1: 修复 ERR_ERL_STORE_REUSE 和 ERR_ERL_DOUBLE_COUNT
 *   - 每个 limiter 使用独立的 RedisStore 实例（不同 prefix）
 *   - limiter 在初始化时创建一次，不在每次请求时重复创建
 */

const rateLimit = require('express-rate-limit');
const { RedisStore } = require('rate-limit-redis');
const { logger } = require('../utils/logger');
const { RATE_LIMIT_CONFIG } = require('../config/security');
const { getRedisClient } = require('../config/redisClient');
const { ResponseHandler } = require('../utils/responseHandler');
const { verifyAccessToken, getTokensFromCookies } = require('../config/jwtEnhanced');

// This limiter runs before authentication. Only a verified token may select a
// user bucket; arbitrary Bearer strings must remain in the caller's IP bucket.
function getApiRateLimitKey(req) {
  if (req.user?.id) return `user_${req.user.id}`;
  const { accessToken } = getTokensFromCookies(req);
  const authorization = req.headers?.authorization;
  const token =
    accessToken || (authorization?.startsWith('Bearer ') ? authorization.split(' ')[1] : null);
  if (token) {
    try {
      const userId = Number(verifyAccessToken(token).id);
      if (Number.isSafeInteger(userId) && userId > 0) return `user_${userId}`;
    } catch {
      // Invalid/expired credentials do not grant a separate rate limit bucket.
    }
  }
  return req.ip;
}

const ALLOW_MEMORY_FALLBACK =
  process.env.NODE_ENV !== 'production' || process.env.RATE_LIMIT_ALLOW_MEMORY_FALLBACK === 'true';

/**
 * 为指定配置创建 RedisStore（每个 limiter 独立实例）
 * @param {import('redis').RedisClientType} redisClient
 * @param {string} prefix - 唯一前缀
 */
function createRedisStore(redisClient, prefix) {
  return new RedisStore({
    sendCommand: (...args) => redisClient.sendCommand(args),
    prefix,
  });
}

/**
 * 构建限流器
 * @param {object} config - 限流配置
 * @param {import('redis').RedisClientType|null} redisClient
 * @param {string} storePrefix - Redis key 前缀
 * @param {object} extra - 额外选项
 */
function buildLimiter(config, redisClient, storePrefix, extra = {}) {
  const opts = {
    windowMs: config.windowMs,
    max: config.max,
    standardHeaders: config.standardHeaders ?? true,
    legacyHeaders: config.legacyHeaders ?? false,
    message: config.message,
    ...extra,
  };

  // 如果 Redis 可用，创建独立的 RedisStore
  if (redisClient) {
    opts.store = createRedisStore(redisClient, storePrefix);
    logger.info(`Rate limiter enabled with Redis store: prefix=${storePrefix}`);
  }

  return rateLimit(opts);
}

// 限流器引用（延迟初始化）
let _apiLimiter = null;
let _authLimiter = null;
let _aiLimiter = null;

/**
 * 初始化所有限流器（只执行一次）
 */
async function initLimiters() {
  let redisClient = null;
  try {
    redisClient = await getRedisClient();
  } catch (err) {
    if (!ALLOW_MEMORY_FALLBACK) {
      logger.error('Redis connection failed; production rate limiting cannot start safely', err);
      throw new Error(`Production rate limiting requires Redis: ${err.message}`, { cause: err });
    }
    logger.warn('Redis connection failed; rate limiting is using in-memory mode:', err.message);
  }

  if (!redisClient) {
    if (!ALLOW_MEMORY_FALLBACK) {
      throw new Error(
        'Production rate limiting requires Redis. Set RATE_LIMIT_ALLOW_MEMORY_FALLBACK=true only for an explicitly accepted single-instance deployment.'
      );
    }
    logger.warn('Redis is unavailable; rate limiting is using in-memory mode');
  }

  // 通用 API 限流器 — 独立 prefix: rl:api:
  _apiLimiter = buildLimiter(RATE_LIMIT_CONFIG.global, redisClient, 'rl:api:', {
    keyGenerator: getApiRateLimitKey,
    skip: RATE_LIMIT_CONFIG.global.skip,
    handler: (req, res, _next, options) => {
      logger.warn(`API Rate Limit Exceeded: ${req.ip} -> ${req.originalUrl}`);
      ResponseHandler.error(
        res,
        options.message?.message || '请求过于频繁，请稍后再试',
        options.message?.code || 'RATE_LIMIT_EXCEEDED',
        options.statusCode
      );
    },
  });

  // 登录/认证限流器 — 独立 prefix: rl:auth:
  _authLimiter = buildLimiter(RATE_LIMIT_CONFIG.login, redisClient, 'rl:auth:', {
    skipSuccessfulRequests: RATE_LIMIT_CONFIG.login.skipSuccessfulRequests,
    handler: (req, res, _next, options) => {
      logger.warn(`Auth Rate Limit Exceeded: ${req.ip}`);
      ResponseHandler.error(
        res,
        options.message?.message || '登录尝试次数过多，请稍后再试',
        options.message?.code || 'AUTH_RATE_LIMIT_EXCEEDED',
        options.statusCode
      );
    },
  });

  _aiLimiter = buildLimiter(RATE_LIMIT_CONFIG.ai, redisClient, 'rl:ai:', {
    keyGenerator: getApiRateLimitKey,
    handler: (_req, res, _next, options) =>
      ResponseHandler.error(res, options.message.message, options.message.code, options.statusCode),
  });
}

// 启动时异步初始化
const storeReady = initLimiters();

// All limiter entry points use the same fail-closed initialization lifecycle.
const delegateLimiter = (getLimiter, code, message) => (req, res, next) => {
  const limiter = getLimiter();
  if (limiter) return limiter(req, res, next);
  return storeReady
    .then(() => getLimiter()(req, res, next))
    .catch((error) => {
      logger.error('Rate limiter initialization failed', { code, cause: error.message });
      return ResponseHandler.error(res, message, code, 503);
    });
};

const apiLimiter = delegateLimiter(
  () => _apiLimiter,
  'RATE_LIMIT_SERVICE_UNAVAILABLE',
  '请求保护服务暂不可用，请稍后重试'
);
const authLimiter = delegateLimiter(
  () => _authLimiter,
  'AUTH_RATE_LIMIT_SERVICE_UNAVAILABLE',
  '登录保护服务暂不可用，请稍后重试'
);
const aiLimiter = delegateLimiter(
  () => _aiLimiter,
  'AI_RATE_LIMIT_SERVICE_UNAVAILABLE',
  'AI 请求保护服务暂不可用，请稍后重试'
);

// 导出限流器
module.exports = {
  apiLimiter,
  authLimiter,
  aiLimiter,
};
