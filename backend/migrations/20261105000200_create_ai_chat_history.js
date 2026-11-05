exports.up = async function up(knex) {
  await knex.schema.createTable('ai_chat_timelines', (table) => {
    table.integer('user_id').unsigned().primary();
    table.bigInteger('generation').unsigned().notNullable().defaultTo(1);
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
  });
  await knex.schema.createTable('ai_chat_messages', (table) => {
    table.bigIncrements('id');
    table.integer('user_id').unsigned().notNullable();
    table.bigInteger('generation').unsigned().notNullable();
    table.string('role', 12).notNullable();
    table.string('client_message_id', 36).nullable();
    table.string('request_hash', 64).nullable();
    table.string('request_state', 16).notNullable();
    table.text('content', 'mediumtext').notNullable();
    table.json('payload_json').nullable();
    table.json('operation_ids_json').nullable();
    table.string('authorization_hash', 64).nullable();
    table.boolean('business_result').notNullable().defaultTo(false);
    table.boolean('failed').notNullable().defaultTo(false);
    table.string('source_hash', 64).nullable();
    table.string('source_message_hash', 64).nullable();
    table.string('client_time', 64).nullable();
    table.timestamp('created_at').notNullable().defaultTo(knex.fn.now());
    table.timestamp('updated_at').notNullable().defaultTo(knex.fn.now());
    table.unique(['user_id', 'client_message_id', 'role'], {
      indexName: 'uk_ai_chat_request_role',
    });
    table.unique(['user_id', 'source_hash', 'source_message_hash'], {
      indexName: 'uk_ai_chat_import_message',
    });
    table.index(['user_id', 'generation', 'created_at', 'id'], 'idx_ai_chat_timeline');
  });
};

exports.down = async function down(knex) {
  if (await knex('ai_chat_messages').first('id')) {
    throw new Error('AI历史或请求去重记录已存在，请使用向前迁移保留记录');
  }
  await knex.schema.dropTable('ai_chat_messages');
  await knex.schema.dropTable('ai_chat_timelines');
};
