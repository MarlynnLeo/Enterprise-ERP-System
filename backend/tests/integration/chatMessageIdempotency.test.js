jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));

const mysql = require('mysql2/promise');
const config = require('../../knexfile').test;
const knex = require('knex')(config);
const nativePool = mysql.createPool({
  ...config.connection,
  dateStrings: true,
  connectionLimit: 4,
});
const { pool } = require('../../src/config/db');
const ChatMessageService = require('../../src/services/ChatMessageService');
const migration = require('../../migrations/20261104000400_chat_message_idempotency');

const tables = ['users', 'chat_conversations', 'chat_conversation_members', 'chat_messages'];
const clientMessageId = 'abc12345-1111-4111-8111-111111111111';
let names;
let fixtureSchema;
let acquired;
let onSenderLockRequested;
let onConversationLockRequested;
let beforeStatement;

beforeEach(async () => {
  if (config.connection.database !== (process.env.TEST_DB_NAME || 'erp_test')) {
    throw new Error('Chat integration fixtures require the isolated test database');
  }
  const prefix = `audit_chat_${process.pid}_${Date.now()}_`;
  names = Object.fromEntries(tables.map((table) => [table, `${prefix}${table}`]));
  await knex.raw(
    `CREATE TABLE ?? (id INT PRIMARY KEY, username VARCHAR(50), real_name VARCHAR(50),
    avatar VARCHAR(255), status TINYINT, token_version INT DEFAULT 0) ENGINE=InnoDB`,
    [names.users]
  );
  await knex.raw(
    `CREATE TABLE ?? (id INT PRIMARY KEY, last_message_at TIMESTAMP NULL,
    last_message_preview VARCHAR(200), deleted_at TIMESTAMP NULL) ENGINE=InnoDB`,
    [names.chat_conversations]
  );
  await knex.raw(
    `CREATE TABLE ?? (id INT AUTO_INCREMENT PRIMARY KEY, conversation_id INT, user_id INT,
    unread_count INT DEFAULT 0, last_read_at TIMESTAMP NULL, UNIQUE(conversation_id,user_id)) ENGINE=InnoDB`,
    [names.chat_conversation_members]
  );
  await knex.raw(
    `CREATE TABLE ?? (id INT AUTO_INCREMENT PRIMARY KEY, conversation_id INT, sender_id INT,
    content TEXT NOT NULL, type VARCHAR(20), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMP NULL) ENGINE=InnoDB`,
    [names.chat_messages]
  );
  fixtureSchema = {
    schema: { alterTable: (table, callback) => knex.schema.alterTable(names[table], callback) },
  };
  await migration.up(fixtureSchema);
  await knex(names.users).insert([7, 8].map((id) => ({ id, username: `member-${id}`, status: 1 })));
  await knex(names.chat_conversations).insert([{ id: 42 }, { id: 43 }]);
  await knex(names.chat_conversation_members).insert(
    [42, 43].flatMap((conversation_id) => [7, 8].map((user_id) => ({ conversation_id, user_id })))
  );
  acquired = [];
  onSenderLockRequested = null;
  onConversationLockRequested = null;
  beforeStatement = null;
  pool.getConnection.mockImplementation(async () => {
    const connection = await nativePool.getConnection();
    const adapter = {
      execute: async (sql, bindings) => {
        await beforeStatement?.(sql);
        const operation = connection.execute(
          sql.replace(
            /\b(users|chat_conversations|chat_conversation_members|chat_messages)\b/g,
            (table) => names[table]
          ),
          bindings
        );
        if (sql.includes('FROM users') && sql.includes('FOR UPDATE')) onSenderLockRequested?.();
        if (sql.includes('FROM chat_conversations') && sql.includes('FOR UPDATE'))
          onConversationLockRequested?.();
        return operation;
      },
      beginTransaction: () => connection.beginTransaction(),
      commit: () => connection.commit(),
      rollback: () => connection.rollback(),
      release: jest.fn(() => connection.release()),
      destroy: () => connection.destroy(),
    };
    acquired.push(adapter);
    return adapter;
  });
});

afterEach(async () => {
  for (const table of [...tables].reverse())
    await knex.raw('DROP TABLE IF EXISTS ??', [names[table]]);
});
afterAll(async () => {
  await nativePool.end();
  await knex.destroy();
});

const send = (senderId = 7, changes = {}) =>
  ChatMessageService.sendMessage(
    { id: senderId, tokenVersion: 0 },
    {
      conversationId: 42,
      content: 'stable retry',
      type: 'text',
      clientMessageId,
      ...changes,
    }
  );

test('concurrent same-sender retries commit one row, one unread increment and the same receipt', async () => {
  const results = await Promise.all([send(), send()]);
  expect(results[0].message).toEqual(results[1].message);
  expect(results.map((result) => result.duplicate).sort()).toEqual([false, true]);
  expect(await knex(names.chat_messages).select('id')).toHaveLength(1);
  expect(
    await knex(names.chat_conversation_members).where({ conversation_id: 42, user_id: 8 }).first()
  ).toMatchObject({ unread_count: 1 });
  expect(acquired).toHaveLength(2);
  acquired.forEach((connection) => expect(connection.release).toHaveBeenCalledTimes(1));
});

test('a send waiting on the user lock cannot write after a committed session revocation', async () => {
  const blocker = await nativePool.getConnection();
  let blockingTransaction = false;
  try {
    await blocker.beginTransaction();
    blockingTransaction = true;
    await blocker.execute(`SELECT id FROM ${names.users} WHERE id = 7 FOR UPDATE`);
    let markLockRequested;
    const lockRequested = new Promise((resolve) => {
      markLockRequested = resolve;
    });
    onSenderLockRequested = markLockRequested;
    const queued = send();
    let settled = false;
    queued.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      }
    );
    await lockRequested;
    await blocker.execute(
      `UPDATE ${names.users} SET token_version = token_version + 1 WHERE id = 7`
    );
    expect(settled).toBe(false);
    await blocker.commit();
    blockingTransaction = false;
    await expect(queued).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
    expect(await knex(names.chat_messages).select('id')).toHaveLength(0);
    expect(await knex(names.chat_conversations).whereNotNull('last_message_preview')).toHaveLength(
      0
    );
    const counts = await knex(names.chat_conversation_members)
      .sum({ total: 'unread_count' })
      .first();
    expect(Number(counts.total)).toBe(0);
    expect(acquired[0].release).toHaveBeenCalledTimes(1);
  } finally {
    if (blockingTransaction) await blocker.rollback();
    blocker.release();
  }
});

test('concurrent reuse in another conversation rejects rebinding without partial updates', async () => {
  const results = await Promise.allSettled([send(), send(7, { conversationId: 43 })]);
  expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((result) => result.status === 'rejected').reason).toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
    statusCode: 409,
  });
  expect(await knex(names.chat_messages).select('id')).toHaveLength(1);
  const counts = await knex(names.chat_conversation_members).sum({ total: 'unread_count' }).first();
  expect(Number(counts.total)).toBe(1);
  const summaries = await knex(names.chat_conversations).whereNotNull('last_message_preview');
  expect(summaries).toHaveLength(1);
});

test('retry keys belong to the sender, while legacy clients can deliberately send identical text twice', async () => {
  const results = await Promise.all([send(7), send(8)]);
  expect(new Set(results.map((result) => result.message.id)).size).toBe(2);
  expect(results.every((result) => result.duplicate === false)).toBe(true);
  await send(7, { clientMessageId: null });
  await send(7, { clientMessageId: null });
  expect(await knex(names.chat_messages).select('id')).toHaveLength(4);
});

test('migration preserves existing and system rows and enforces the nullable sender-key constraint', async () => {
  const legacy = { conversation_id: 42, sender_id: 7, content: 'legacy', type: 'system' };
  await knex(names.chat_messages).insert([legacy, legacy]);
  await send();
  await expect(
    knex(names.chat_messages).insert({ ...legacy, client_message_id: clientMessageId })
  ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  await expect(send(7, { content: 'changed' })).rejects.toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
  });
  await knex(names.chat_messages)
    .where({ client_message_id: clientMessageId })
    .update({ type: 'system' });
  await expect(send()).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  await migration.down(fixtureSchema);
  expect(await knex(names.chat_messages).select('id')).toHaveLength(3);
  await migration.up(fixtureSchema);
  expect(await knex(names.chat_messages).select('id')).toHaveLength(3);
});

test('read markers preserve newer unread messages and an old marker cannot revive cleared counts', async () => {
  const first = await send(8, { content: 'first unread', clientMessageId: null });
  await send(8, { content: 'second unread', clientMessageId: null });
  const own = await send(7, { content: 'own message', clientMessageId: null });
  const actor = { id: 7, tokenVersion: 0 };
  expect(await ChatMessageService.markRead(actor, 42, first.message.id)).toEqual({
    conversationId: 42,
    messageId: first.message.id,
    latestMessageId: own.message.id,
    unreadCount: 1,
  });
  expect((await ChatMessageService.markRead(actor, 42, own.message.id)).unreadCount).toBe(0);
  expect((await ChatMessageService.markRead(actor, 42, first.message.id)).unreadCount).toBe(0);
  const newest = await send(8, { content: 'arrived after read', clientMessageId: null });
  expect((await ChatMessageService.markRead(actor, 42, first.message.id)).unreadCount).toBe(1);
  const member = await knex(names.chat_conversation_members)
    .where({ conversation_id: 42, user_id: 7 })
    .first();
  expect(member.unread_count).toBe(1);
  expect(member.last_read_at).not.toBeNull();
  expect((await ChatMessageService.markRead(actor, 42, newest.message.id)).unreadCount).toBe(0);
});

test('the conversation read transaction excludes an intervening send from its unread snapshot', async () => {
  const target = await send(8, { content: 'read this', clientMessageId: null });
  let signalReadUpdate;
  let allowReadUpdate;
  const atReadUpdate = new Promise((resolve) => {
    signalReadUpdate = resolve;
  });
  const readGate = new Promise((resolve) => {
    allowReadUpdate = resolve;
  });
  beforeStatement = (sql) => {
    if (sql.includes('SET unread_count = LEAST')) {
      signalReadUpdate();
      return readGate;
    }
  };
  const read = ChatMessageService.markRead({ id: 7, tokenVersion: 0 }, 42, target.message.id);
  let sent;
  try {
    await atReadUpdate;
    let signalConversationLock;
    const lockRequested = new Promise((resolve) => {
      signalConversationLock = resolve;
    });
    onConversationLockRequested = signalConversationLock;
    sent = send(8, { content: 'later unread', clientMessageId: null });
    let sendSettled = false;
    sent.then(
      () => {
        sendSettled = true;
      },
      () => {
        sendSettled = true;
      }
    );
    await lockRequested;
    expect(await knex(names.chat_messages).select('id')).toHaveLength(1);
    expect(sendSettled).toBe(false);
    allowReadUpdate();
    expect(await read).toMatchObject({ latestMessageId: target.message.id, unreadCount: 0 });
    await sent;
    expect(
      await knex(names.chat_conversation_members).where({ conversation_id: 42, user_id: 7 }).first()
    ).toMatchObject({ unread_count: 1 });
  } finally {
    allowReadUpdate();
    await Promise.allSettled([read, sent].filter(Boolean));
  }
});
