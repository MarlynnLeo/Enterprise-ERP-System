/**
 * 20261020000100_add_a3_gl_account_fields.js
 * @description 为 gl_accounts 表增加对应 A3 (新中大) 科目特征、简码、合并科目、科目冻结、合同核算、是否计息字段
 */

exports.up = async function up(knex) {
  const hasTable = await knex.schema.hasTable('gl_accounts');
  if (!hasTable) return;

  const definitions = {
    account_char: (table) => table.string('account_char', 50).nullable().comment('科目特征'),
    short_code: (table) => table.string('short_code', 50).nullable().comment('科目简码'),
    is_merge: (table) => table.boolean('is_merge').defaultTo(false).comment('合并科目'),
    is_frozen: (table) => table.boolean('is_frozen').defaultTo(false).comment('科目冻结'),
    has_contract: (table) => table.boolean('has_contract').defaultTo(false).comment('合同核算'),
    is_interest: (table) => table.boolean('is_interest').defaultTo(false).comment('是否计息'),
  };
  // Some restored A3 schemas already carry these fields before this migration
  // has been registered. Preserve their values and finish any partial schema.
  for (const [column, add] of Object.entries(definitions)) {
    if (!(await knex.schema.hasColumn('gl_accounts', column))) {
      await knex.schema.alterTable('gl_accounts', add);
    }
  }
};

exports.down = async function down(knex) {
  const hasTable = await knex.schema.hasTable('gl_accounts');
  if (!hasTable) return;

  await knex.schema.alterTable('gl_accounts', (table) => {
    table.dropColumn('is_interest');
    table.dropColumn('has_contract');
    table.dropColumn('is_frozen');
    table.dropColumn('is_merge');
    table.dropColumn('short_code');
    table.dropColumn('account_char');
  });
};
