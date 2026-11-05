const PermissionService = require('./PermissionService');
const { PermissionUtils } = require('../utils/authUtils');
const { isSuperAdminRole } = require('../authorization/superAdmin');
const { normalizeId } = require('../utils/safeParseId');

function forbidden(message) {
  return Object.assign(new Error(`FORBIDDEN: ${message}`), { statusCode: 403, code: 'FORBIDDEN' });
}

class AuthorizationManagementService {
  static async loadActor(connection, actor, requiredPermission) {
    // Internal migrations/bootstrap callers have no HTTP actor. Controllers
    // always pass the authenticated principal; never take it from request body.
    if (!actor) return null;
    const actorId = normalizeId(actor.id);
    if (actorId === null) throw forbidden('操作会话身份无效，请重新登录');
    const [[user]] = await connection.execute(
      'SELECT id, status, token_version FROM users WHERE id = ? FOR UPDATE',
      [actorId]
    );
    if (
      !user ||
      Number(user.status) !== 1 ||
      !['number', 'string'].includes(typeof actor.tokenVersion) ||
      Number(actor.tokenVersion) < 0 ||
      !Number.isSafeInteger(Number(actor.tokenVersion)) ||
      actor.tokenVersion == null ||
      Number(actor.tokenVersion) !== Number(user.token_version)
    ) {
      throw forbidden('操作会话已失效，请重新登录');
    }
    const permissions = (await PermissionService.isAdmin(actorId, connection))
      ? ['*']
      : await PermissionService.getUserRolePermissions(actorId, connection);
    const context = { id: actorId, permissions, isSuperAdmin: permissions.includes('*') };
    this.assertPermissions(context, [requiredPermission]);
    return context;
  }

  static assertPermissions(context, permissions) {
    if (!context || context.isSuperAdmin) return;
    if (
      permissions.some(
        (permission) => !PermissionUtils.hasPermission(context.permissions, permission)
      )
    ) {
      throw forbidden('不能管理或授予超出本人授权范围的权限');
    }
  }

  static async assertRoleAssignment(connection, context, roles) {
    if (!context || context.isSuperAdmin) return;
    for (const role of roles) {
      this.assertPermissions(
        context,
        await PermissionService.getRoleEffectivePermissions(role, connection)
      );
    }
  }

  static async assertTargetUser(connection, context, userId) {
    userId = normalizeId(userId);
    if (userId === null) throw forbidden('目标账户身份无效');
    if (!context || context.isSuperAdmin) return;
    // Include disabled roles: enabling an account must not become an alternate
    // path to manage a more privileged identity or reset its password.
    const [roles] = await connection.execute(
      `SELECT r.id, r.code, r.status, r.is_super_admin FROM roles r
       JOIN user_roles ur ON ur.role_id = r.id
       WHERE ur.user_id = ? ORDER BY r.id FOR UPDATE`,
      [userId]
    );
    await this.assertRoleAssignment(connection, context, roles);
  }

  static async snapshotRoles(
    connection,
    context,
    roleIds = null,
    { protectSuperAdmin = false } = {}
  ) {
    if (roleIds !== null && !Array.isArray(roleIds)) throw forbidden('角色身份无效');
    const ids = roleIds && [...new Set(roleIds.map(normalizeId))];
    if (ids?.includes(null)) throw forbidden('角色身份无效');
    if (!context || context.isSuperAdmin) return null;
    if (ids && !ids.length) return new Map();
    const [roles] = await connection.execute(
      `SELECT id, code, status, is_super_admin FROM roles${ids ? ` WHERE id IN (${ids.map(() => '?').join(',')})` : ''}
       ORDER BY id FOR UPDATE`,
      ids || []
    );
    const snapshot = new Map();
    for (const role of roles) {
      if (protectSuperAdmin && isSuperAdminRole(role))
        throw forbidden('禁止越权修改超级管理员角色');
      const permissions =
        Number(role.status) === 1
          ? await PermissionService.getRoleEffectivePermissions(role, connection)
          : [];
      snapshot.set(Number(role.id), new Set(permissions));
    }
    return snapshot;
  }

  static async assertRoleChanges(connection, context, before, roleIds = null) {
    if (!context || context.isSuperAdmin) return;
    const after = await this.snapshotRoles(connection, context, roleIds);
    const changedRoleIds = new Set([...(before?.keys() || []), ...after.keys()]);
    for (const roleId of changedRoleIds) {
      const permissions = after.get(roleId) || new Set();
      const previous = before?.get(roleId) || new Set();
      // Revocation is also an administrative action. Otherwise a limited
      // manager can strip a privileged role, then reset its users' credentials.
      this.assertPermissions(context, [
        ...[...permissions].filter((permission) => !previous.has(permission)),
        ...[...previous].filter((permission) => !permissions.has(permission)),
      ]);
    }
  }
}

module.exports = AuthorizationManagementService;
