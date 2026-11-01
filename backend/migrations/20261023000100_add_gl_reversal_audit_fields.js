/** Persist the reversal metadata read by the voucher list and detail APIs. */
exports.up = async function up(knex) {
  if (!(await knex.schema.hasTable('gl_entries'))) return;
  for (const column of ['reversed_at', 'reversed_by']) {
    if (await knex.schema.hasColumn('gl_entries', column)) continue;
    await knex.schema.alterTable('gl_entries', (table) => {
      if (column === 'reversed_at') table.dateTime(column).nullable();
      else table.integer(column).nullable();
    });
  }
};

exports.down = async function down(knex) {
  if (!(await knex.schema.hasTable('gl_entries'))) return;
  for (const column of ['reversed_by', 'reversed_at']) {
    if (!(await knex.schema.hasColumn('gl_entries', column))) continue;
    await knex.schema.alterTable('gl_entries', (table) => table.dropColumn(column));
  }
};
