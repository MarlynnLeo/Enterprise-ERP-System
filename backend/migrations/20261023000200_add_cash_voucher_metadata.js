'use strict';

// Persist business auxiliary values while a cash transaction is still a draft.
// Existing records remain empty until an operator supplies their actual source.
exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('cash_transactions'))) return;
  if (!(await knex.schema.hasColumn('cash_transactions', 'voucher_metadata'))) {
    await knex.schema.alterTable('cash_transactions', table => {
      table.json('voucher_metadata').nullable().comment('Explicit cash voucher auxiliary dimensions');
    });
  }
};

exports.down = async function down(knex) {
  if (await knex.schema.hasColumn('cash_transactions', 'voucher_metadata')) {
    await knex.schema.alterTable('cash_transactions', table => table.dropColumn('voucher_metadata'));
  }
};
