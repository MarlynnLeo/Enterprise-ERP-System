'use strict';

const { filterMenuPermissionCodesForRole } = require('../src/services/PermissionRegistry');
const { isSuperAdminRole } = require('../src/authorization/superAdmin');

const pages = [
  {
    path: '/basedata/ai-agent',
    parentPath: '/basedata',
    name: 'AI 助手',
    component: 'baseData/AIAgentAssistant',
    icon: 'icon-chat-dot-round',
    permission: null,
    sort_order: 2,
  },
  {
    path: '/system/ai-config',
    parentPath: '/system',
    name: 'AI 引擎管理',
    component: 'system/AiApiSettings',
    icon: 'icon-setting',
    permission: 'system:settings:read',
    sort_order: 99,
  },
];

exports.up = async function up(knex) {
  await knex.transaction(async (trx) => {
    const roles = await trx('roles').select('id', 'code', 'status', 'is_super_admin');
    for (const page of pages) {
      const parent = await trx('menus').where({ path: page.parentPath }).first();
      if (!parent) throw new Error(`AI navigation parent is missing: ${page.parentPath}`);
      let permission = null;
      if (page.permission) {
        permission = await trx('permissions').where({ code: page.permission }).first();
        // This migration repairs navigation, never activates a disabled authority
        // or creates new runtime grants as a side effect of showing a menu.
        if (!permission || Number(permission.status) !== 1) {
          throw new Error(`AI navigation permission is unavailable: ${page.permission}`);
        }
      }
      let menu = await trx('menus').where({ path: page.path }).first();
      const payload = {
        parent_id: parent.id,
        name: page.name,
        path: page.path,
        component: page.component,
        icon: page.icon,
        type: 1,
        visible: menu?.visible ?? 1,
        status: menu?.status ?? 1,
        sort_order: page.sort_order,
        permission: page.permission,
        permission_id: permission?.id || null,
        updated_at: trx.fn.now(),
      };
      if (menu) {
        await trx('menus').where({ id: menu.id }).update(payload);
      } else {
        const [id] = await trx('menus').insert({ ...payload, created_at: trx.fn.now() });
        menu = { id };
      }
      const inherited = await trx('role_menus').where({ menu_id: parent.id }).select('role_id');
      const inheritedIds = new Set(inherited.map((row) => Number(row.role_id)));
      const runtimeGrants = permission
        ? await trx('role_permissions').where({ permission_id: permission.id }).select('role_id')
        : [];
      const grantedIds = new Set(runtimeGrants.map((row) => Number(row.role_id)));
      const allowedRoles = roles.filter(
        (role) =>
          Number(role.status) === 1 &&
          (isSuperAdminRole(role) ||
            (permission
              ? grantedIds.has(Number(role.id)) &&
                filterMenuPermissionCodesForRole(role, [page.permission]).length > 0
              : inheritedIds.has(Number(role.id))))
      );
      const allowedIds = allowedRoles.map((role) => Number(role.id));
      const assignments = trx('role_menus').where({ menu_id: menu.id });
      if (allowedIds.length) await assignments.whereNotIn('role_id', allowedIds).del();
      else await assignments.del();
      for (const roleId of allowedIds) {
        await trx('role_menus')
          .insert({ role_id: roleId, menu_id: menu.id, created_at: trx.fn.now() })
          .onConflict(['role_id', 'menu_id'])
          .ignore();
      }
    }
  });
};

exports.down = async function down() {
  // Keep corrected bindings and existing navigation identities. Reverting to
  // the former broad settings code would reintroduce inconsistent authorization.
};
