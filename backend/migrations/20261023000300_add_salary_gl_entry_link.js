'use strict';

// Salary confirmation and its idempotent retry must persist the same voucher.
// Do not guess a historical link from a reused or ambiguous document number.
exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('hr_salary_records'))) return;
  if (!(await knex.schema.hasColumn('hr_salary_records', 'gl_entry_id'))) {
    await knex.schema.alterTable('hr_salary_records', table => {
      table.integer('gl_entry_id').nullable().index('idx_hr_salary_gl_entry_id');
    });
  }
};

exports.down = async function down(knex) {
  if (await knex.schema.hasColumn('hr_salary_records', 'gl_entry_id')) {
    await knex.schema.alterTable('hr_salary_records', table => table.dropColumn('gl_entry_id'));
  }
};
