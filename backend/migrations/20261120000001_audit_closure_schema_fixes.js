'use strict';

/**
 * 20261120000001_audit_closure_schema_fixes.js
 * @description
 * 1. 补齐 standard_costs 冻结审计字段（is_frozen, frozen_at, frozen_by, frozen_period），修复成本冻结/解冻/期末批量冻结接口；
 * 2. 补齐 hr_salary_records 薪资发放闭环字段（payment_gl_entry_id, paid_by, paid_at, bank_account_id）；
 * 3. 补齐 packing_lists.created_by_user_id 以支持 ScopeGuard 写操作数据范围隔离；
 * 4. 补齐 outsourced_processing_receipts.invoice_status 以支持委外入库→应付发票闭环状态追踪。
 */

async function ensureColumn(knex, tableName, columnName, alterFn) {
  if (!(await knex.schema.hasTable(tableName))) return;
  if (await knex.schema.hasColumn(tableName, columnName)) return;
  await knex.schema.alterTable(tableName, alterFn);
}

exports.up = async function up(knex) {
  await ensureColumn(knex, 'standard_costs', 'is_frozen', (table) => {
    table.boolean('is_frozen').notNullable().defaultTo(false).comment('是否冻结');
  });
  await ensureColumn(knex, 'standard_costs', 'frozen_at', (table) => {
    table.dateTime('frozen_at').nullable().comment('冻结时间');
  });
  await ensureColumn(knex, 'standard_costs', 'frozen_by', (table) => {
    table.string('frozen_by', 100).nullable().comment('冻结人');
  });
  await ensureColumn(knex, 'standard_costs', 'frozen_period', (table) => {
    table.string('frozen_period', 20).nullable().comment('冻结会计期间');
  });

  await ensureColumn(knex, 'hr_salary_records', 'payment_gl_entry_id', (table) => {
    table.integer('payment_gl_entry_id').nullable().comment('薪资发放付款凭证ID');
  });
  await ensureColumn(knex, 'hr_salary_records', 'paid_by', (table) => {
    table.bigInteger('paid_by').unsigned().nullable().comment('薪资发放经办人ID');
  });
  await ensureColumn(knex, 'hr_salary_records', 'paid_at', (table) => {
    table.dateTime('paid_at').nullable().comment('薪资发放时间');
  });
  await ensureColumn(knex, 'hr_salary_records', 'bank_account_id', (table) => {
    table.integer('bank_account_id').nullable().comment('付款银行账户ID');
  });

  await ensureColumn(knex, 'packing_lists', 'created_by_user_id', (table) => {
    table.bigInteger('created_by_user_id').unsigned().nullable().comment('创建人用户ID(ScopeGuard)');
  });

  await ensureColumn(knex, 'outsourced_processing_receipts', 'invoice_status', (table) => {
    table
      .string('invoice_status', 20)
      .notNullable()
      .defaultTo('uninvoiced')
      .comment('开票状态: uninvoiced/invoiced');
  });
};

exports.down = async function down() {};
