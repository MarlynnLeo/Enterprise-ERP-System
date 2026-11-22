/**
 * appCache.js - 统一应用层读缓存安全封装（自动适配 Redis / NodeCache 与测试环境）
 *
 * 1. 默认在 NODE_ENV=test 下旁路缓存（除非设置 ENABLE_APP_CACHE_IN_TEST=true），
 *    防止直接操作测试库 Fixture 的集成测试命中陈旧快照。
 * 2. 所有方法安全兼容只 mock 了部分方法的 Jest CacheManager Stub。
 */

const cacheService = require('../services/cache/CacheManager');

function isAppCacheEnabled() {
  return process.env.NODE_ENV !== 'test' || process.env.ENABLE_APP_CACHE_IN_TEST === 'true';
}

async function get(key) {
  if (!isAppCacheEnabled() || typeof cacheService?.get !== 'function') {
    return null;
  }
  return cacheService.get(key);
}

async function set(key, value, ttlSeconds = 60) {
  if (!isAppCacheEnabled() || typeof cacheService?.set !== 'function') {
    return false;
  }
  return cacheService.set(key, value, ttlSeconds);
}

async function del(key) {
  if (typeof cacheService?.delete === 'function') {
    return cacheService.delete(key);
  }
  if (typeof cacheService?.del === 'function') {
    return cacheService.del(key);
  }
  return false;
}

async function deleteByPrefix(prefix) {
  if (typeof cacheService?.deleteByPrefix !== 'function') {
    return 0;
  }
  return cacheService.deleteByPrefix(prefix);
}

async function getOrSet(key, fetchFn, ttlSeconds = 60) {
  if (!isAppCacheEnabled()) {
    return fetchFn();
  }
  const hit = await get(key);
  if (hit !== null && hit !== undefined) {
    return hit;
  }
  const value = await fetchFn();
  if (value !== null && value !== undefined) {
    await set(key, value, ttlSeconds);
  }
  return value;
}

function getRequestDataYear(req) {
  return String(req?.headers?.['x-data-year'] || 'default').trim() || 'default';
}

module.exports = {
  isAppCacheEnabled,
  get,
  set,
  del,
  deleteByPrefix,
  getOrSet,
  getRequestDataYear,
};
