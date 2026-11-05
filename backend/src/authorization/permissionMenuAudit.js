const { filterMenuPermissionCodesForRole } = require('../services/PermissionRegistry');
const { isSuperAdminRole } = require('./superAdmin');

async function findMissingRoleMenuPermissions(connection) {
  const [candidates] = await connection.query(
    `SELECT r.id AS role_id, r.code, r.is_super_admin, m.id AS menu_id, m.permission
       FROM role_menus rm
       JOIN roles r ON r.id = rm.role_id AND r.status = 1
       JOIN menus m ON m.id = rm.menu_id AND m.status = 1 AND m.permission_id IS NOT NULL
       LEFT JOIN role_permissions rp
         ON rp.role_id = rm.role_id AND rp.permission_id = m.permission_id
       WHERE rp.role_id IS NULL`
  );
  // Managed roles intentionally retain shared navigation containers while
  // excluding their broad permission codes. Audit the same grant policy as
  // the registry writer instead of equating every visible menu with authority.
  return candidates.filter(
    (row) =>
      !isSuperAdminRole(row) && filterMenuPermissionCodesForRole(row, [row.permission]).length > 0
  );
}

module.exports = { findMissingRoleMenuPermissions };
