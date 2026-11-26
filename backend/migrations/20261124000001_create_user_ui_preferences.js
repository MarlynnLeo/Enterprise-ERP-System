exports.up = async function up(knex) {
  const exists = await knex.schema.hasTable('user_ui_preferences');
  if (exists) return;

  await knex.schema.createTable('user_ui_preferences', (table) => {
    table.increments('id');
    table.integer('user_id').notNullable();
    table.string('scope_key', 191).notNullable();
    table.json('config_json').notNullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table
      .timestamp('updated_at')
      .notNullable()
      .defaultTo(knex.raw('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP'));

    table.unique(['user_id', 'scope_key'], { indexName: 'uk_user_ui_pref' });
    table.index(['user_id'], 'idx_user_ui_pref_user');
    table
      .foreign('user_id', 'fk_user_ui_pref_user')
      .references('id')
      .inTable('users')
      .onDelete('CASCADE');
  });
};

exports.down = async function down(knex) {
  await knex.schema.dropTableIfExists('user_ui_preferences');
};
