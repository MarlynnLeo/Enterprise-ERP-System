/**
 * requestAuthContext.js - 单次 HTTP 请求内传递已验证身份的异步上下文
 *
 * authenticateToken 在入口已查询 users 校验 status / token_version，
 * 同一次请求生命周期内下游鉴权可直接复用该已提交 tokenVersion，避免重复查 users 表，
 * 同时保持 PermissionService.getUserPermissions(userId) 函数签名与调用契约不变。
 */

const { AsyncLocalStorage } = require('node:async_hooks');

const verifiedAuthStorage = new AsyncLocalStorage();

function runWithVerifiedAuth(user, fn) {
  if (!user || !Number.isSafeInteger(Number(user.id)) || Number(user.id) <= 0) {
    return fn();
  }
  return verifiedAuthStorage.run(
    {
      userId: Number(user.id),
      tokenVersion: Number(user.tokenVersion ?? 0),
    },
    fn
  );
}

function getVerifiedAuthUser(userId) {
  const store = verifiedAuthStorage.getStore();
  if (!store || Number(store.userId) !== Number(userId)) {
    return null;
  }
  return store;
}

module.exports = {
  runWithVerifiedAuth,
  getVerifiedAuthUser,
};
