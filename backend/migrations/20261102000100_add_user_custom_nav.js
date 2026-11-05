/**
 * 20261102000100_add_user_custom_nav.js
 * @description 为 users 表增加用户自定义常用导航菜单配置字段 (custom_nav JSON)
 */
exports.up = async function up(knex) {
  const hasColumn = await knex.schema.hasColumn('users', 'custom_nav');
  if (!hasColumn) {
    await knex.raw(`
      ALTER TABLE users
      ADD COLUMN custom_nav JSON NULL COMMENT '用户自定义常用导航菜单配置'
      AFTER theme_settings
    `);
  }
};

exports.down = async function down(knex) {
  const hasColumn = await knex.schema.hasColumn('users', 'custom_nav');
  if (hasColumn) {
    await knex.raw(`
      ALTER TABLE users
      DROP COLUMN custom_nav
    `);
  }
};
