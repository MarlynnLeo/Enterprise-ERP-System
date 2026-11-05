const { normalizeId } = require('../../utils/safeParseId');
const PermissionService = require('../PermissionService');
const DataScopeService = require('../DataScopeService');

function unauthorized() {
  return Object.assign(new Error('操作会话已失效，请重新登录'), {
    statusCode: 401,
    code: 'UNAUTHORIZED',
  });
}

function normalizeActor(actor) {
  const id = normalizeId(actor?.id);
  const tokenVersion = actor?.tokenVersion;
  if (
    id === null ||
    typeof tokenVersion !== 'number' ||
    !Number.isSafeInteger(tokenVersion) ||
    tokenVersion < 0
  ) {
    throw unauthorized();
  }
  return { id, tokenVersion };
}

/** The caller owns the transaction and keeps the user lock through commit. */
async function lockActor(connection, input) {
  const actor = normalizeActor(input);
  const [[user]] = await connection.execute(
    `SELECT id, username, real_name, avatar, department_id, status, token_version
     FROM users WHERE id = ? AND status = 1 FOR UPDATE`,
    [actor.id]
  );
  const currentVersion =
    user &&
    (typeof user.token_version === 'number' ||
      (typeof user.token_version === 'string' && /^\d+$/.test(user.token_version)))
      ? Number(user.token_version)
      : NaN;
  if (
    !Number.isSafeInteger(currentVersion) ||
    currentVersion < 0 ||
    currentVersion !== actor.tokenVersion
  )
    throw unauthorized();

  const permissions = (await PermissionService.isAdmin(actor.id, connection))
    ? ['*']
    : await PermissionService.getUserRolePermissions(actor.id, connection);
  // Transaction decisions must neither reuse a request scope nor populate the
  // process cache with an uncommitted authorization snapshot.
  const scope = await DataScopeService.loadUserDataScope(actor.id, connection);
  return {
    user: {
      ...user,
      id: actor.id,
      tokenVersion: actor.tokenVersion,
      realName: user.real_name,
      departmentId: user.department_id,
    },
    permissions,
    scope,
  };
}

function buildRequestContext(request, actorContext) {
  return {
    ...request,
    user: actorContext.user,
    userPermissions: actorContext.permissions,
    authzScope: actorContext.scope,
  };
}

module.exports = { normalizeActor, lockActor, buildRequestContext };
