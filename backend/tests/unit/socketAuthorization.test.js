/* global describe, expect, jest, test, beforeEach, afterEach */
const http = require('node:http');
const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/config/jwtEnhanced', () => ({ verifyAccessToken: jest.fn() }));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));

const { initSocket, disconnectUserSockets, getOnlineUsers } = require('../../src/socket');
const { pool } = require('../../src/config/db');
const { verifyAccessToken } = require('../../src/config/jwtEnhanced');
const PermissionService = require('../../src/services/PermissionService');
const ChatMessageService = require('../../src/services/ChatMessageService');

describe('Socket authorization through the actual Engine.IO polling transport', () => {
  let httpServer;
  let io;
  let endpoint;
  let users;
  let tokens;
  let grants;
  let writes;
  let database;
  let connection;
  let inTransaction;
  let failureStage;

  beforeEach(async () => {
    users = new Map(
      [7, 8, 9].map((id) => [
        id,
        {
          id,
          username: `socket-user-${id}`,
          real_name: `Member ${id}`,
          status: 1,
          token_version: 0,
          avatar: null,
        },
      ])
    );
    tokens = new Map([
      ['member-token', { id: 7, tokenVersion: 0 }],
      ['observer-token', { id: 8, tokenVersion: 0 }],
      ['outsider-token', { id: 9, tokenVersion: 0 }],
    ]);
    grants = new Map([
      [7, ['chat:access']],
      [8, ['chat:access']],
      [9, ['*']],
    ]);
    writes = [];
    failureStage = null;
    inTransaction = false;
    database = new DatabaseSync(':memory:');
    database.exec(`
      CREATE TABLE chat_conversations (id INTEGER PRIMARY KEY, last_message_at TEXT,
        last_message_preview TEXT, deleted_at TEXT);
      CREATE TABLE chat_conversation_members (id INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id INTEGER, user_id INTEGER, unread_count INTEGER DEFAULT 0, last_read_at TEXT);
      CREATE TABLE chat_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER,
        sender_id INTEGER, content TEXT, type TEXT, client_message_id TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(sender_id,client_message_id));
      INSERT INTO sqlite_sequence(name,seq) VALUES ('chat_messages',500);
      INSERT INTO chat_conversations(id) VALUES (42),(43);
      INSERT INTO chat_conversation_members(conversation_id,user_id) VALUES (42,7),(42,8),(43,7),(43,8);
    `);
    verifyAccessToken.mockImplementation((token) => {
      if (!tokens.has(token)) throw new Error('Invalid test token signature');
      return tokens.get(token);
    });
    PermissionService.getUserPermissions.mockImplementation(async (id) => grants.get(id) || []);
    const execute = async (query, parameters = []) => {
      const sql = query.replace(/\s+/g, ' ').trim();
      if (failureStage && sql.startsWith(failureStage))
        throw new Error('Injected chat SQL failure');
      if (sql.startsWith('SELECT id, username, real_name, status, token_version FROM users')) {
        const user = users.get(Number(parameters[0]));
        return [user ? [{ ...user }] : []];
      }
      if (sql.startsWith('SELECT id, username, real_name, avatar, token_version FROM users')) {
        const user = users.get(Number(parameters[0]));
        return [user && Number(user.status) === 1 ? [{ ...user }] : []];
      }
      const translated = sql
        .replace(/\s+FOR UPDATE\b/g, '')
        .replace(/NOW\(\)/g, 'CURRENT_TIMESTAMP');
      const statement = database.prepare(translated);
      if (sql.startsWith('SELECT')) return [statement.all(...parameters)];
      if (sql.startsWith('INSERT') || sql.startsWith('UPDATE')) {
        writes.push({ sql, parameters: [...parameters] });
        const result = statement.run(...parameters);
        return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
      }
      throw new Error(`Unexpected socket database query: ${sql}`);
    };
    connection = {
      execute: jest.fn(execute),
      release: jest.fn(),
      beginTransaction: jest.fn(async () => {
        database.exec('BEGIN');
        inTransaction = true;
      }),
      commit: jest.fn(async () => {
        if (failureStage === 'commit') throw new Error('Injected chat commit failure');
        database.exec('COMMIT');
        inTransaction = false;
        if (failureStage === 'commit_ack')
          throw new Error('Injected chat lost commit acknowledgement');
      }),
      rollback: jest.fn(async () => {
        if (inTransaction) database.exec('ROLLBACK');
        inTransaction = false;
      }),
    };
    pool.execute.mockImplementation(execute);
    pool.getConnection.mockResolvedValue(connection);
    httpServer = http.createServer();
    io = initSocket(httpServer);
    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${httpServer.address().port}/socket.io/?EIO=4&transport=polling`;
  });

  afterEach(async () => {
    await new Promise((resolve) => io.close(resolve));
    httpServer.closeAllConnections();
    database.close();
  });

  // These helpers encode only the public Engine.IO / Socket.IO wire protocol.
  // Authorization, rooms, message writes and broadcasts execute production code.
  async function open(auth = {}, cookie) {
    const headers = cookie ? { Cookie: cookie } : {};
    const handshake = await fetch(endpoint, { headers, signal: AbortSignal.timeout(2000) });
    expect(handshake.status).toBe(200);
    const { sid } = JSON.parse((await handshake.text()).slice(1));
    const url = `${endpoint}&sid=${sid}`;
    const client = { sid, frames: [], history: [], ackId: 0 };
    client.post = async (packet) => {
      const response = await fetch(url, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'text/plain' },
        body: packet,
        signal: AbortSignal.timeout(2000),
      });
      expect(response.status).toBe(200);
      await response.text();
    };
    client.poll = async () => {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(2000) });
      expect(response.status).toBe(200);
      const frames = (await response.text()).split('\x1e');
      client.frames.push(...frames);
      client.history.push(...frames);
      return frames;
    };
    client.readUntil = async (predicate) => {
      for (let attempt = 0; attempt < 8; attempt++) {
        const index = client.frames.findIndex(predicate);
        if (index >= 0) return client.frames.splice(index, 1)[0];
        await client.poll();
      }
      throw new Error('Expected Socket.IO response was not received');
    };
    client.emit = async (event, ...args) => client.post(`42${JSON.stringify([event, ...args])}`);
    client.emitAck = async (event, ...args) => {
      const id = ++client.ackId;
      await client.post(`42${id}${JSON.stringify([event, ...args])}`);
      const frame = await client.readUntil((value) => value.startsWith(`43${id}[`));
      return JSON.parse(frame.slice(frame.indexOf('[')))[0];
    };
    client.readEvent = async (event) => {
      const frame = await client.readUntil(
        (value) => value.startsWith('42[') && JSON.parse(value.slice(2))[0] === event
      );
      return JSON.parse(frame.slice(2))[1];
    };
    client.events = (event) =>
      client.history
        .filter((value) => value.startsWith('42['))
        .map((value) => JSON.parse(value.slice(2)))
        .filter((value) => value[0] === event);
    await client.post(`40${JSON.stringify(auth)}`);
    const result = await client.readUntil(
      (value) => value.startsWith('40') || value.startsWith('44')
    );
    if (result.startsWith('44')) {
      const error = JSON.parse(result.slice(2));
      client.error = error.message;
      client.errorData = error.data;
    } else client.id = JSON.parse(result.slice(2)).sid;
    return client;
  }

  async function connect(token, cookie) {
    const client = await open(token ? { token } : {}, cookie);
    expect(client.error).toBeUndefined();
    expect(io.sockets.sockets.has(client.id)).toBe(true);
    return client;
  }

  test('a client-supplied user identity without a token cannot connect', async () => {
    const client = await open({ userId: 7, username: 'socket-user-7' });
    expect(client.error).toBe('未提供认证令牌');
    expect(verifyAccessToken).not.toHaveBeenCalled();
    expect(PermissionService.getUserPermissions).not.toHaveBeenCalled();
    expect(io.sockets.sockets.size).toBe(0);
  });

  test.each(['bad signature', 'wrong token version', 'disabled account', 'missing account'])(
    'rejects a real namespace handshake with %s',
    async (failure) => {
      if (failure === 'wrong token version') users.get(7).token_version = 1;
      if (failure === 'disabled account') users.get(7).status = 0;
      if (failure === 'missing account') users.delete(7);
      const client = await open({
        token: failure === 'bad signature' ? 'unverified-token' : 'member-token',
      });
      expect(client.error).toBe('令牌无效或已过期');
      expect(client.errorData).toEqual({ code: 'AUTHENTICATION_ERROR' });
      expect(PermissionService.getUserPermissions).not.toHaveBeenCalled();
      expect(io.sockets.sockets.size).toBe(0);
      expect(getOnlineUsers()).not.toContain(7);
    }
  );

  test('the HttpOnly-cookie handshake is accepted without trusting a payload userId', async () => {
    const client = await open({ userId: 9 }, 'accessToken=member-token');
    expect(client.error).toBeUndefined();
    expect(io.sockets.sockets.get(client.id).userId).toBe(7);
    expect(verifyAccessToken).toHaveBeenCalledWith('member-token');
  });

  test('missing authentication uses the same public error code as an invalid token', async () => {
    const client = await open({ userId: 7 });
    expect(client.error).toBe('未提供认证令牌');
    expect(client.errorData).toEqual({ code: 'AUTHENTICATION_ERROR' });
    expect(pool.execute).not.toHaveBeenCalled();
  });

  test('nonmember join and send are denied even for wildcard permissions, with no writes', async () => {
    const outsider = await connect('outsider-token');
    expect(await outsider.emitAck('chat:join', 42)).toEqual({ error: 'FORBIDDEN' });
    expect(io.sockets.sockets.get(outsider.id).rooms.has('conv:42')).toBe(false);
    expect(
      await outsider.emitAck('chat:send', {
        conversationId: 42,
        senderId: 7,
        content: 'unauthorized',
        type: 'text',
      })
    ).toEqual({ error: '您不是该会话的成员' });
    expect(writes).toEqual([]);
    expect(connection.execute).toHaveBeenCalledWith(
      expect.stringContaining('FROM chat_conversation_members'),
      [42, 9]
    );
  });

  test('nonmember typing never reaches a real room member', async () => {
    const sender = await connect('member-token');
    const observer = await connect('observer-token');
    expect(await observer.emitAck('chat:join', 42)).toEqual({ success: true });
    const outsider = await connect('outsider-token');
    await outsider.emit('chat:typing', 42);
    // An acknowledged event on the same transport follows the typing decision.
    expect(await outsider.emitAck('chat:join', 42)).toEqual({ error: 'FORBIDDEN' });
    expect(
      (await sender.emitAck('chat:send', { conversationId: 42, content: 'delivery barrier' }))
        .success
    ).toBe(true);
    expect((await observer.readEvent('chat:message')).content).toBe('delivery barrier');
    expect(observer.events('chat:typing')).toEqual([]);
  });

  test('joining a conversation does not mark unseen messages as read', async () => {
    database.exec(
      "UPDATE chat_conversation_members SET unread_count=5, last_read_at='2026-11-01' WHERE conversation_id=42 AND user_id=7"
    );
    const sender = await connect('member-token');
    expect(await sender.emitAck('chat:join', 42)).toEqual({ success: true });
    expect(
      database
        .prepare(
          'SELECT unread_count,last_read_at FROM chat_conversation_members WHERE conversation_id=42 AND user_id=7'
        )
        .get()
    ).toMatchObject({ unread_count: 5, last_read_at: '2026-11-01' });
    expect(writes).toEqual([]);
  });

  test('authorized room members can send and type, using their verified sender identity', async () => {
    const sender = await connect('member-token');
    const observer = await connect('observer-token');
    expect(await sender.emitAck('chat:join', 42)).toEqual({ success: true });
    expect(await observer.emitAck('chat:join', 42)).toEqual({ success: true });
    const acknowledgement = await sender.emitAck('chat:send', {
      conversationId: 42,
      senderId: 9,
      content: '  authorized text  ',
      type: 'text',
    });
    expect(acknowledgement).toEqual({
      success: true,
      message: expect.objectContaining({
        id: 501,
        conversation_id: 42,
        sender_id: 7,
        content: 'authorized text',
        type: 'text',
      }),
    });
    expect(
      writes.find((write) => write.sql.startsWith('INSERT INTO chat_messages')).parameters
    ).toEqual([42, 7, 'authorized text', 'text', null]);
    expect(await observer.readEvent('chat:message')).toEqual(acknowledgement.message);
    await sender.emit('chat:typing', 42);
    expect(await observer.readEvent('chat:typing')).toEqual({
      conversationId: 42,
      userId: 7,
      userName: 'Member 7',
    });
  });

  test('conversation membership alone does not grant chat actions', async () => {
    grants.set(7, []);
    const member = await connect('member-token');
    expect(await member.emitAck('chat:join', 42)).toEqual({ error: 'FORBIDDEN' });
    expect(await member.emitAck('chat:send', { conversationId: 42, content: 'denied' })).toEqual({
      error: 'FORBIDDEN',
    });
    expect(writes).toEqual([]);
  });

  test('revocation after the socket precheck rejects the queued send at the locked principal', async () => {
    const sender = await connect('member-token');
    const broadcast = jest.spyOn(io, 'to');
    pool.getConnection.mockImplementationOnce(async () => {
      users.get(7).token_version = 1;
      return connection;
    });
    expect(
      await sender.emitAck('chat:send', { conversationId: 42, content: 'revoked queued message' })
    ).toEqual({ error: 'UNAUTHORIZED' });
    expect(database.prepare('SELECT COUNT(*) AS count FROM chat_messages').get().count).toBe(0);
    expect(
      database.prepare('SELECT SUM(unread_count) AS count FROM chat_conversation_members').get()
        .count
    ).toBe(0);
    expect(writes).toEqual([]);
    expect(broadcast).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test.each([undefined, null, true, false, '0', -1, 1.5, Number.MAX_SAFE_INTEGER + 1])(
    'service refuses missing or malformed trusted session version %p before SQL',
    async (tokenVersion) => {
      await expect(
        ChatMessageService.sendMessage(
          { id: 7, tokenVersion },
          { conversationId: 42, content: 'invalid principal' }
        )
      ).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
      expect(pool.getConnection).not.toHaveBeenCalled();
      expect(connection.execute).not.toHaveBeenCalled();
    }
  );

  test.each([
    'UPDATE chat_conversations',
    'UPDATE chat_conversation_members SET unread_count = unread_count + 1',
    'SELECT user_id, unread_count',
    'commit',
  ])(
    '%s failure rolls back message, summary and unread counts before any broadcast',
    async (stage) => {
      const sender = await connect('member-token');
      const broadcast = jest.spyOn(io, 'to');
      failureStage = stage;
      expect(
        await sender.emitAck('chat:send', { conversationId: 42, content: 'must roll back' })
      ).toEqual({ error: '发送失败' });
      expect(database.prepare('SELECT COUNT(*) AS count FROM chat_messages').get().count).toBe(0);
      expect(
        database.prepare('SELECT last_message_preview FROM chat_conversations WHERE id=42').get()
          .last_message_preview
      ).toBeNull();
      expect(
        database.prepare('SELECT SUM(unread_count) AS count FROM chat_conversation_members').get()
          .count
      ).toBe(0);
      expect(broadcast).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);
    }
  );

  test('a retry returns the original message and leaves unread counts and broadcasts unchanged', async () => {
    const sender = await connect('member-token');
    const observer = await connect('observer-token');
    await observer.emitAck('chat:join', 42);
    const broadcast = jest.spyOn(io, 'to');
    const data = {
      conversationId: 42,
      content: 'exactly once',
      type: 'text',
      clientMessageId: 'abc12345-1111-4111-8111-111111111111',
    };
    const original = await sender.emitAck('chat:send', data);
    expect(await observer.readEvent('chat:message')).toEqual(original.message);
    expect(await observer.readEvent('chat:new-message')).toMatchObject({
      messageId: 501,
      unreadCount: 1,
    });
    const broadcasts = broadcast.mock.calls.length;
    expect(await sender.emitAck('chat:send', data)).toEqual(original);
    expect(broadcast).toHaveBeenCalledTimes(broadcasts);
    expect(database.prepare('SELECT COUNT(*) AS count FROM chat_messages').get().count).toBe(1);
    expect(
      database
        .prepare(
          'SELECT unread_count FROM chat_conversation_members WHERE conversation_id=42 AND user_id=8'
        )
        .get().unread_count
    ).toBe(1);
    expect(connection.commit).toHaveBeenCalledTimes(2);
    expect(connection.release).toHaveBeenCalledTimes(2);
  });

  test('same sender retry keys cannot be rebound to another conversation or message body', async () => {
    const sender = await connect('member-token');
    const data = {
      conversationId: 42,
      content: 'original',
      clientMessageId: 'abc12345-1111-4111-8111-111111111111',
    };
    expect((await sender.emitAck('chat:send', data)).success).toBe(true);
    const broadcast = jest.spyOn(io, 'to');
    for (const change of [{ conversationId: 43 }, { content: 'changed' }]) {
      expect(await sender.emitAck('chat:send', { ...data, ...change })).toEqual({
        error: '消息重试标识与原消息不一致',
      });
    }
    expect(database.prepare('SELECT COUNT(*) AS count FROM chat_messages').get().count).toBe(1);
    expect(broadcast).not.toHaveBeenCalled();
  });

  test('retrying after a lost commit acknowledgement returns the committed row without a copy', async () => {
    const sender = await connect('member-token');
    const broadcast = jest.spyOn(io, 'to');
    const data = {
      conversationId: 42,
      content: 'committed despite lost acknowledgement',
      clientMessageId: 'abc12345-1111-4111-8111-111111111111',
    };
    failureStage = 'commit_ack';
    expect(await sender.emitAck('chat:send', data)).toEqual({ error: '发送失败' });
    failureStage = null;
    expect(await sender.emitAck('chat:send', data)).toMatchObject({
      success: true,
      message: { id: 501 },
    });
    expect(database.prepare('SELECT COUNT(*) AS count FROM chat_messages').get().count).toBe(1);
    expect(
      database
        .prepare(
          'SELECT unread_count FROM chat_conversation_members WHERE conversation_id=42 AND user_id=8'
        )
        .get().unread_count
    ).toBe(1);
    expect(broadcast).not.toHaveBeenCalled();
  });

  test.each([true, false, '42junk', '42.5', [], {}, Number.MAX_SAFE_INTEGER + 1])(
    'malformed conversation %p reaches no SQL even when authorization refresh is due',
    async (id) => {
      const sender = await connect('member-token');
      io.sockets.sockets.get(sender.id).lastAuthorizationCheckAt = Date.now() - 31000;
      pool.execute.mockClear();
      pool.getConnection.mockClear();
      expect(await sender.emitAck('chat:send', { conversationId: id, content: 'invalid' })).toEqual(
        { error: '参数不完整' }
      );
      expect(await sender.emitAck('chat:join', id)).toEqual({ error: '参数不完整' });
      await sender.emit('chat:typing', id);
      await sender.emit('chat:leave', id);
      await sender.emitAck('chat:join', id);
      expect(pool.execute).not.toHaveBeenCalled();
      expect(pool.getConnection).not.toHaveBeenCalled();
    }
  );

  test.each([true, false, [], {}, '7junk', Number.MAX_SAFE_INTEGER + 1])(
    'malformed verified token user %p is rejected before database access',
    async (id) => {
      tokens.set('malformed-token', { id, tokenVersion: 0 });
      pool.execute.mockClear();
      expect((await open({ token: 'malformed-token' })).error).toBe('令牌无效或已过期');
      expect(pool.execute).not.toHaveBeenCalled();
    }
  );

  test('committed revocation disconnects every live user socket and rejects old-token reconnection', async () => {
    const first = await connect('member-token');
    const second = await connect('member-token');
    const unaffected = await connect('observer-token');
    users.get(7).token_version = 1;
    expect(disconnectUserSockets(7, 'role_menus_changed')).toBe(2);
    expect(io.sockets.sockets.has(first.id)).toBe(false);
    expect(io.sockets.sockets.has(second.id)).toBe(false);
    expect(getOnlineUsers()).not.toContain(7);
    await Promise.all(
      [first, second].map(async (client) => {
        expect(await client.readEvent('auth:revoked')).toEqual({ reason: 'role_menus_changed' });
        await client.readUntil((value) => value === '41');
        if (io.engine.clients[client.sid]) await client.poll();
        expect(io.engine.clients[client.sid]).toBeUndefined();
      })
    );
    expect(await unaffected.emitAck('chat:join', 42)).toEqual({ success: true });
    const stale = await open({ token: 'member-token' });
    expect(stale.error).toBe('令牌无效或已过期');
    tokens.set('current-member-token', { id: 7, tokenVersion: 1 });
    const current = await connect('current-member-token');
    expect(await current.emitAck('chat:join', 42)).toEqual({ success: true });
  });
});
