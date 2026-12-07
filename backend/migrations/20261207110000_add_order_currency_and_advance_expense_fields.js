'use strict';

/**
 * Forward migration:
 * 1. Add currency_code & exchange_rate to sales_orders, purchase_orders, outsourced_processings (plus tax_rate)
 * 2. Add advance receipt / prepayment fields (is_advance, order_id, applied_amount) to ar_receipts & ap_payments
 * 3. Add accrual & input-VAT & employee-advance-offset fields to expenses
 */

async function addColumnsIfMissing(knex, tableName, columnDefs) {
  const exists = await knex.schema.hasTable(tableName);
  if (!exists) return;

  const missing = [];
  for (const def of columnDefs) {
    const hasCol = await knex.schema.hasColumn(tableName, def.name);
    if (!hasCol) missing.push(def);
  }
  if (!missing.length) return;

  await knex.schema.alterTable(tableName, (table) => {
    for (const def of missing) {
      def.build(table);
    }
  });
}

exports.up = async function up(knex) {
  await addColumnsIfMissing(knex, 'sales_orders', [
    {
      name: 'currency_code',
      build: (t) => t.string('currency_code', 10).notNullable().defaultTo('CNY'),
    },
    {
      name: 'exchange_rate',
      build: (t) => t.decimal('exchange_rate', 18, 8).notNullable().defaultTo(1.0),
    },
  ]);

  await addColumnsIfMissing(knex, 'purchase_orders', [
    {
      name: 'currency_code',
      build: (t) => t.string('currency_code', 10).notNullable().defaultTo('CNY'),
    },
    {
      name: 'exchange_rate',
      build: (t) => t.decimal('exchange_rate', 18, 8).notNullable().defaultTo(1.0),
    },
  ]);

  await addColumnsIfMissing(knex, 'outsourced_processings', [
    {
      name: 'currency_code',
      build: (t) => t.string('currency_code', 10).notNullable().defaultTo('CNY'),
    },
    {
      name: 'exchange_rate',
      build: (t) => t.decimal('exchange_rate', 18, 8).notNullable().defaultTo(1.0),
    },
    {
      name: 'tax_rate',
      build: (t) => t.decimal('tax_rate', 6, 4).notNullable().defaultTo(0.13),
    },
  ]);

  await addColumnsIfMissing(knex, 'ar_receipts', [
    {
      name: 'is_advance',
      build: (t) => t.boolean('is_advance').notNullable().defaultTo(false),
    },
    {
      name: 'order_id',
      build: (t) => t.integer('order_id').nullable(),
    },
    {
      name: 'applied_amount',
      build: (t) => t.decimal('applied_amount', 15, 2).notNullable().defaultTo(0),
    },
  ]);

  await addColumnsIfMissing(knex, 'ap_payments', [
    {
      name: 'is_advance',
      build: (t) => t.boolean('is_advance').notNullable().defaultTo(false),
    },
    {
      name: 'order_id',
      build: (t) => t.integer('order_id').nullable(),
    },
    {
      name: 'applied_amount',
      build: (t) => t.decimal('applied_amount', 15, 2).notNullable().defaultTo(0),
    },
  ]);

  await addColumnsIfMissing(knex, 'expenses', [
    {
      name: 'department_id',
      build: (t) => t.integer('department_id').nullable(),
    },
    {
      name: 'tax_rate',
      build: (t) => t.decimal('tax_rate', 6, 4).notNullable().defaultTo(0),
    },
    {
      name: 'tax_amount',
      build: (t) => t.decimal('tax_amount', 15, 2).notNullable().defaultTo(0),
    },
    {
      name: 'amount_excluding_tax',
      build: (t) => t.decimal('amount_excluding_tax', 15, 2).nullable(),
    },
    {
      name: 'advance_offset_amount',
      build: (t) => t.decimal('advance_offset_amount', 15, 2).notNullable().defaultTo(0),
    },
    {
      name: 'accrual_gl_entry_id',
      build: (t) => t.integer('accrual_gl_entry_id').nullable(),
    },
  ]);
};

exports.down = async function down() {
  // Forward-only safe migration: no destructive column drops on business tables
};
