'use strict';

/**
 * Forward migration:
 * Register `/finance/reports/ledgers/receivable` (应收账款明细分类账) under the Finance Reports menu
 * and grant it to finance_manager and accountant roles if present.
 */
exports.up = async function up(knex) {
  const hasMenus = await knex.schema.hasTable('menus');
  if (!hasMenus) return;

  const existing = await knex('menus')
    .where({ path: '/finance/reports/ledgers/receivable' })
    .first();
  if (existing) return;

  const payableMenu = await knex('menus')
    .where({ path: '/finance/reports/ledgers/payable' })
    .first();
  const reportsParent =
    (payableMenu && payableMenu.parent_id
      ? await knex('menus').where({ id: payableMenu.parent_id }).first()
      : null) || (await knex('menus').where({ path: '/finance/reports' }).first());

  if (!reportsParent) return;

  const hasPermId = await knex.schema.hasColumn('menus', 'permission_id');
  const hasVisible = await knex.schema.hasColumn('menus', 'visible');
  const menuRow = {
    parent_id: reportsParent.id,
    name: '应收账款明细分类账',
    path: '/finance/reports/ledgers/receivable',
    component: 'finance/reports/LedgerReport',
    permission: 'finance:reports:view',
    icon: payableMenu?.icon || 'Document',
    type: payableMenu?.type ?? 1,
    sort_order: payableMenu?.sort_order ? Math.max(1, Number(payableMenu.sort_order) + 1) : 10,
    status: 1,
  };
  if (hasPermId && payableMenu?.permission_id) {
    menuRow.permission_id = payableMenu.permission_id;
  }
  if (hasVisible) {
    menuRow.visible = 1;
  }
  const [insertRes] = await knex('menus').insert(menuRow);

  const newMenuId = typeof insertRes === 'number' ? insertRes : insertRes?.insertId;
  if (!newMenuId) return;

  const hasRoles = await knex.schema.hasTable('roles');
  const hasRoleMenus = await knex.schema.hasTable('role_menus');
  if (hasRoles && hasRoleMenus) {
    const roles = await knex('roles')
      .select('id')
      .whereIn('code', ['admin', 'finance_manager', 'accountant']);
    for (const r of roles) {
      const existsLink = await knex('role_menus')
        .where({ role_id: r.id, menu_id: newMenuId })
        .first();
      if (!existsLink) {
        await knex('role_menus').insert({ role_id: r.id, menu_id: newMenuId });
      }
    }
  }
};

exports.down = async function down() {
  // Forward-only safe migration
};
