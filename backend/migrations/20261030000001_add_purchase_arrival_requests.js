'use strict';

exports.up = async function (knex) {
  if (!(await knex.schema.hasTable('purchase_arrival_requests'))) {
    await knex.schema.createTable('purchase_arrival_requests', (table) => {
      table.increments('id');
      table.integer('order_id').notNullable();
      table.string('idempotency_key', 191).notNullable();
      table.string('payload_hash', 64).notNullable();
      table.json('result_json').notNullable();
      table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
      table.unique(['order_id', 'idempotency_key'], 'uq_purchase_arrival_request');
    });
  }
};

exports.down = async function () {
  throw new Error('Purchase arrival replay records must be preserved; use a forward migration.');
};
