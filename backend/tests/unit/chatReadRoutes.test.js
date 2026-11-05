// Production Express routes, ResponseHandler and chat transactions run against
// a database. Only authentication, permissions and transport/event sinks vary.
jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, res, next) => {
    if (!req.headers['x-test-user']) return res.status(401).json({ success: false });
    req.user = {
      id: Number(req.headers['x-test-user']),
      tokenVersion: Number(req.headers['x-test-version'] || 0),
    };
    next();
  },
}));
jest.mock('../../src/middleware/requirePermission', () => ({
  requirePermission: () => (req, res, next) => {
    if (req.headers['x-test-denied']) return res.status(403).json({ success: false });
    next();
  },
}));
jest.mock('../../src/socket/index', () => ({
  getOnlineUsers: () => [],
  getIO: () => mockIo,
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const express = require('express');
const request = require('supertest');
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const app = express();
app.use(express.json());
app.use('/chat', require('../../src/routes/chat'));

let database;
let connection;
let inTransaction;
let failureStage;
let queries;
const mockEvents = [];
const mockIo = {
  to: jest.fn((room) => ({
    emit: (event, data) => {
      mockEvents.push({ room, event, data, inTransaction });
    },
  })),
};
const retryKey = 'abc12345-1111-4111-8111-111111111111';

const member = () =>
  database
    .prepare(
      'SELECT unread_count, last_read_at FROM chat_conversation_members WHERE conversation_id=42 AND user_id=7'
    )
    .get();

async function execute(sql, parameters = []) {
  queries.push({ sql, parameters: [...parameters], inTransaction });
  if (failureStage && sql.replace(/\s+/g, ' ').trim().startsWith(failureStage)) {
    throw new Error('Injected chat read SQL failure');
  }
  const translated = sql
    .replace(/\s+FOR\s+UPDATE\b/gi, '')
    .replace(/NOW\(\)/gi, 'CURRENT_TIMESTAMP')
    .replace(/\bLEAST\(/gi, 'MIN(');
  const statement = database.prepare(translated);
  if (/^\s*SELECT/i.test(translated)) return [statement.all(...parameters)];
  const result = statement.run(...parameters);
  return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
}

beforeEach(() => {
  jest.clearAllMocks();
  database = new DatabaseSync(':memory:');
  inTransaction = false;
  failureStage = null;
  queries = [];
  mockEvents.length = 0;
  database.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT,
      avatar TEXT, status INTEGER DEFAULT 1, token_version INTEGER DEFAULT 0);
    CREATE TABLE chat_conversations (id INTEGER PRIMARY KEY, name TEXT, type TEXT,
      last_message_at TEXT, last_message_preview TEXT, created_at TEXT, deleted_at TEXT);
    CREATE TABLE chat_conversation_members (id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER, user_id INTEGER, unread_count INTEGER DEFAULT 0, last_read_at TEXT,
      UNIQUE(conversation_id,user_id));
    CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER,
      sender_id INTEGER, content TEXT, type TEXT, file_url TEXT, file_name TEXT,
      client_message_id TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, deleted_at TEXT,
      UNIQUE(sender_id,client_message_id));
    INSERT INTO users(id,username,real_name) VALUES (7,'reader','Reader'),(8,'sender','Sender'),(9,'outsider','Outsider');
    INSERT INTO chat_conversations(id,deleted_at) VALUES (42,NULL),(43,NULL),(44,'2026-11-01');
    INSERT INTO chat_conversation_members(conversation_id,user_id,unread_count) VALUES
      (42,7,5),(42,8,0),(43,7,0),(43,8,0),(44,7,0),(44,8,0);
    INSERT INTO chat_messages(id,conversation_id,sender_id,content,type,client_message_id,deleted_at) VALUES
      (101,42,7,'self with retry key','text','${retryKey}',NULL),
      (102,42,8,'first received','text',NULL,NULL),
      (103,42,7,'second self message','text',NULL,NULL),
      (104,42,8,'next received','text',NULL,NULL),
      (105,42,8,'deleted received','text',NULL,'2026-11-01'),
      (106,42,8,'latest received','text',NULL,NULL),
      (201,43,8,'another conversation','text',NULL,NULL),
      (401,44,8,'deleted conversation','text',NULL,NULL);
  `);
  connection = {
    query: jest.fn(execute),
    execute: jest.fn(execute),
    release: jest.fn(),
    destroy: jest.fn(),
    beginTransaction: jest.fn(async () => {
      database.exec('BEGIN');
      inTransaction = true;
    }),
    commit: jest.fn(async () => {
      if (failureStage === 'commit') throw new Error('Injected chat read commit failure');
      database.exec('COMMIT');
      inTransaction = false;
    }),
    rollback: jest.fn(async () => {
      if (inTransaction) database.exec('ROLLBACK');
      inTransaction = false;
    }),
  };
  pool.query.mockImplementation(execute);
  pool.execute.mockImplementation(execute);
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => database.close());

const history = (query = {}, conversationId = 42, userId = 7) =>
  request(app)
    .get(`/chat/conversations/${conversationId}/messages`)
    .set('x-test-user', String(userId))
    .query(query);
const markRead = (messageId, conversationId = 42, userId = 7) =>
  request(app)
    .post(`/chat/conversations/${conversationId}/read`)
    .set('x-test-user', String(userId))
    .send({ messageId });

test('history projects retry keys in camelCase, reverses the newest selection, and never marks unread', async () => {
  const before = { ...member() };
  const response = await history({ pageSize: 100 });
  expect(response.status).toBe(200);
  expect(response.body.data).toMatchObject({ latestMessageId: 106, hasMore: false });
  expect(response.body.data.list.map((message) => message.id)).toEqual([101, 102, 103, 104, 106]);
  expect(response.body.data.list[0]).toMatchObject({
    clientMessageId: retryKey,
    conversationId: 42,
    senderId: 7,
  });
  expect(response.body.data.list[0]).not.toHaveProperty('client_message_id');
  const latest = await history({ pageSize: 2 });
  expect(latest.body.data.list.map((message) => message.id)).toEqual([104, 106]);
  expect(member()).toEqual(before);
  expect(queries.every((query) => /^\s*SELECT/i.test(query.sql))).toBe(true);
  expect(pool.getConnection).not.toHaveBeenCalled();
  expect(mockEvents).toEqual([]);
});

test('cursor pages catch up through more than 100 rows and a fixed watermark excludes concurrent appends', async () => {
  database.exec('DELETE FROM chat_messages');
  const insert = database.prepare(
    "INSERT INTO chat_messages(id,conversation_id,sender_id,content,type) VALUES (?,42,8,?,'text')"
  );
  for (let id = 1; id <= 320; id++) insert.run(id, `message-${id}`);
  const snapshot = await history({ pageSize: 100 });
  expect(snapshot.status).toBe(200);
  expect(snapshot.body.data.latestMessageId).toBe(320);
  expect(snapshot.body.data.list.map((message) => message.id)).toEqual(
    Array.from({ length: 100 }, (_, index) => index + 221)
  );
  const untilId = snapshot.body.data.latestMessageId;
  const received = [];
  let afterId = 1;
  let pages = 0;
  while (pages++ < 5) {
    const response = await history({ afterId, untilId, page: 9, pageSize: 200 });
    expect(response.status).toBe(200);
    const { list, hasMore } = response.body.data;
    expect(list.length).toBeLessThanOrEqual(100);
    expect(list.map((message) => message.id)).toEqual(
      [...list.map((message) => message.id)].sort((left, right) => left - right)
    );
    received.push(...list.map((message) => message.id));
    if (pages === 1) {
      insert.run(321, 'concurrent appended one');
      insert.run(322, 'concurrent appended two');
    }
    if (!hasMore) break;
    expect(list.length).toBeGreaterThan(0);
    afterId = list.at(-1).id;
  }
  expect(pages).toBe(4);
  expect(received).toEqual(Array.from({ length: 319 }, (_, index) => index + 2));
  const appended = await history({ afterId: untilId });
  expect(appended.body.data.list.map((message) => message.id)).toEqual([321, 322]);
  expect(member().unread_count).toBe(5);
});

test('an empty conversation reports watermark zero without changing its unread state', async () => {
  database.exec('DELETE FROM chat_messages WHERE conversation_id=42');
  const response = await history();
  expect(response.status).toBe(200);
  expect(response.body.data).toMatchObject({ list: [], hasMore: false, latestMessageId: 0 });
  expect(member().unread_count).toBe(5);
});

test.each(['42junk', '42.5', 'true', '0', String(Number.MAX_SAFE_INTEGER + 1)])(
  'invalid conversation ID %s cannot read or write a different conversation',
  async (id) => {
    expect((await history({}, id)).status).toBe(400);
    expect((await markRead(101, id)).status).toBe(400);
    expect(queries).toEqual([]);
    expect(pool.getConnection).not.toHaveBeenCalled();
  }
);

test.each(['afterId', 'untilId'])(
  '%s rejects partial, zero, array and unsafe cursor IDs before SQL',
  async (field) => {
    for (const value of [
      '101junk',
      '101.5',
      'true',
      '0',
      '',
      ['101', '102'],
      String(Number.MAX_SAFE_INTEGER + 1),
    ]) {
      expect((await history({ [field]: value })).status).toBe(400);
    }
    expect(queries).toEqual([]);
  }
);

test.each(
  [true, false, [], {}, '101junk', 0, Number.MAX_SAFE_INTEGER + 1].map((messageId) => ({
    messageId,
  }))
)('invalid read message ID %p is rejected before a transaction', async ({ messageId }) => {
  expect((await markRead(messageId)).status).toBe(400);
  expect(pool.getConnection).not.toHaveBeenCalled();
  expect(queries).toEqual([]);
});

test('authentication and chat permission are required for both read endpoints', async () => {
  for (const [method, path] of [
    ['get', '/messages'],
    ['post', '/read'],
  ]) {
    const url = `/chat/conversations/42${path}`;
    expect((await request(app)[method](url).send({ messageId: 101 })).status).toBe(401);
    expect(
      (
        await request(app)
          [method](url)
          .set('x-test-user', '7')
          .set('x-test-denied', '1')
          .send({ messageId: 101 })
      ).status
    ).toBe(403);
  }
  expect(queries).toEqual([]);
});

test('nonmembers cannot fetch history or change another conversation read state', async () => {
  expect((await history({}, 42, 9)).status).toBe(403);
  expect((await markRead(101, 42, 9)).status).toBe(403);
  expect(member().unread_count).toBe(5);
  expect(mockEvents).toEqual([]);
});

test.each([999, 201, 105])(
  'missing, cross-conversation or deleted target %p cannot mark messages read',
  async (messageId) => {
    expect((await markRead(messageId)).status).toBe(404);
    expect(member()).toMatchObject({ unread_count: 5, last_read_at: null });
    expect(mockEvents).toEqual([]);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  }
);

test('revoked actor version and deleted conversation are rejected inside the read transaction', async () => {
  const revoked = await markRead(102).set('x-test-version', '1');
  expect(revoked.status).toBe(401);
  expect((await markRead(401, 44)).status).toBe(404);
  expect(member().unread_count).toBe(5);
  expect(mockEvents).toEqual([]);
});

test('read uses the submitted watermark, counts other senders after it and broadcasts only after commit', async () => {
  const response = await markRead(102);
  expect(response.status).toBe(200);
  expect(response.body.data).toEqual({
    conversationId: 42,
    messageId: 102,
    latestMessageId: 106,
    unreadCount: 2,
  });
  expect(member().unread_count).toBe(2);
  expect(member().last_read_at).not.toBeNull();
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(mockEvents).toEqual([
    { room: 'user:7', event: 'chat:read', data: response.body.data, inTransaction: false },
  ]);
  expect(
    queries.some((query) => /FROM users[\s\S]*FOR UPDATE/.test(query.sql) && query.inTransaction)
  ).toBe(true);
  expect(
    queries.some(
      (query) => /FROM chat_conversations[\s\S]*FOR UPDATE/.test(query.sql) && query.inTransaction
    )
  ).toBe(true);
  expect(
    queries.some(
      (query) =>
        /FROM chat_conversation_members[\s\S]*FOR UPDATE/.test(query.sql) && query.inTransaction
    )
  ).toBe(true);
});

test('an older read watermark cannot raise unread counts, and reading the latest clears them', async () => {
  database.exec(
    'UPDATE chat_conversation_members SET unread_count=1 WHERE conversation_id=42 AND user_id=7'
  );
  expect((await markRead(101)).body.data.unreadCount).toBe(1);
  expect(member().unread_count).toBe(1);
  expect((await markRead(106)).body.data.unreadCount).toBe(0);
  expect(member().unread_count).toBe(0);
  expect((await markRead(101)).body.data.unreadCount).toBe(0);
  expect(member().unread_count).toBe(0);
});

test.each(['UPDATE chat_conversation_members SET', 'commit'])(
  '%s failure rolls back read state and does not broadcast acknowledgement',
  async (stage) => {
    failureStage = stage;
    const response = await markRead(102);
    expect(response.status).toBe(500);
    expect(member()).toMatchObject({ unread_count: 5, last_read_at: null });
    expect(mockEvents).toEqual([]);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  }
);
