'use strict';

const RETIRED_MENU_PATH = '/basedata/ai-agent';

/**
 * Retire the base-data "AI 助手" navigation entry from menus and role/user menu
 * assignments. The `/basedata/ai-agent` frontend route stays available for the
 * floating AI drawer's standalone workbench action.
 */
exports.up = async function up(knex) {
  const hasMenus = await knex.schema.hasTable('menus');
  if (!hasMenus) return;
  const hasRoleMenus = await knex.schema.hasTable('role_menus');
  const hasUserMenus = await knex.schema.hasTable('user_menus');

  await knex.transaction(async (trx) => {
    const menus = await trx('menus')
      .where({ path: RETIRED_MENU_PATH })
      .select('id', 'parent_id');
    if (!menus.length) return;

    for (const menu of menus) {
      // Preserve any custom child items by re-parenting them to the base-data root.
      await trx('menus')
        .where({ parent_id: menu.id })
        .update({ parent_id: menu.parent_id ?? null });
      if (hasRoleMenus) {
        await trx('role_menus').where({ menu_id: menu.id }).del();
      }
      if (hasUserMenus) {
        await trx('user_menus').where({ menu_id: menu.id }).del();
      }
      await trx('menus').where({ id: menu.id }).del();
    }
  });
};

exports.down = async function down() {
  // Forward-only navigation retirement; do not restore the removed menu entry.
};
