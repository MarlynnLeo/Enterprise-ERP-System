exports.up = async function up(knex) {
  await knex.schema.createTable('business_operation_requests', (table) => {
    table.bigIncrements('id');
    table.integer('user_id').unsigned().notNullable();
    table.string('scope', 64).notNullable();
    table.string('request_key', 128).notNullable();
    table.string('payload_hash', 64).notNullable();
    table.json('response_json').nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('completed_at').nullable();
    table.unique(['user_id', 'scope', 'request_key'], {
      indexName: 'uk_business_operation_request',
    });
  });
  await knex.schema.createTable('ai_operations', (table) => {
    table.string('id', 36).primary();
    table.integer('user_id').unsigned().notNullable();
    table.string('auth_version', 32).notNullable();
    table.string('scope_hash', 64).notNullable();
    table.string('tool_name', 100).notNullable();
    table.json('args_json').notNullable();
    table.json('snapshot_json').notNullable();
    table.string('snapshot_hash', 64).notNullable();
    table.json('preview_json').notNullable();
    table.string('confirmation_token', 64).notNullable();
    table.string('status', 16).notNullable().defaultTo('pending');
    table.json('response_json').nullable();
    table.timestamp('expires_at').notNullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('completed_at').nullable();
    table.index(['user_id', 'created_at'], 'idx_ai_operation_owner');
  });
};

exports.down = async function down(knex) {
  for (const table of ['business_operation_requests', 'ai_operations']) {
    if (await knex(table).first('id')) {
      throw new Error('已记录业务执行或确认凭据，不能删除操作回执表');
    }
  }
  await knex.schema.dropTable('ai_operations');
  await knex.schema.dropTable('business_operation_requests');
};
