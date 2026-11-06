'use strict';

// Register the missing default through the shared numbering engine. Existing
// business rules and every allocated sequence remain authoritative.
exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('coding_rules'))) return;

  await knex('coding_rules')
    .insert({
      business_type: 'payment_approval',
      name: '付款审批单',
      prefix: 'PA',
      date_format: 'YYYYMMDD',
      separator: '',
      sequence_length: 4,
      reset_cycle: 'daily',
      initial_value: 1,
      step: 1,
      description: '大额付款审批单号，使用统一编码规则并保留独立业务审核',
      is_active: 1,
    })
    .onConflict('business_type')
    .ignore();
};

exports.down = async function down() {
  // A rule may already have produced business records; preserve it on rollback.
};
