exports.up = async function up(knex) {
  await knex.schema.alterTable('chat_messages', (table) => {
    // NULL preserves old clients and system messages. A sender owns each key,
    // so retrying an acknowledged or unacknowledged send cannot create a copy.
    table.string('client_message_id', 36).nullable();
    table.unique(['sender_id', 'client_message_id'], 'uq_chat_sender_client_message');
  });
};

exports.down = async function down(knex) {
  await knex.schema.alterTable('chat_messages', (table) => {
    table.dropUnique(['sender_id', 'client_message_id'], 'uq_chat_sender_client_message');
    table.dropColumn('client_message_id');
  });
};
