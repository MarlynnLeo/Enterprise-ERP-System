jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
  getUserRolePermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({ loadUserDataScope: jest.fn() }));

const { pool } = require('../../src/config/db');
const Service = require('../../src/services/business/IdempotentBusinessRequestService');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const { payloadHash } = require('../../src/utils/operationIdentity');
const operation = (changes = {}) => ({
  request: { user: { id: 7, tokenVersion: 0 } },
  scope: 'boundary.request',
  key: 'request-1',
  payload: { taskId: 8, quantity: 2 },
  ...changes,
});
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

let records;
let locks;
let configurations;
let connections;
let nextId;

// Model only MySQL's unique-key transaction lock and commit visibility. The
// production helper still issues every SQL statement, hashes and saves receipts.
async function lock(connection, key) {
  connection.key = key;
  const current = locks.get(key);
  if (!current) {
    locks.set(key, { owner: connection, waiting: [] });
    return;
  }
  await new Promise((resolve) => {
    current.waiting.push({ connection, resolve });
    connection.onWaiting?.();
  });
}

function unlock(connection) {
  const current = locks.get(connection.key);
  if (!current || current.owner !== connection) return;
  const next = current.waiting.shift();
  if (next) {
    current.owner = next.connection;
    next.resolve();
  } else locks.delete(connection.key);
}

function createConnection(configuration = {}) {
  const connection = { key: null, row: null, committed: false, onWaiting: configuration.onWaiting };
  connection.beginTransaction = jest.fn(async () => {
    if (configuration.failAt === 'begin') throw new Error('begin failed');
  });
  connection.execute = jest.fn(async (sql, parameters) => {
    if (sql.includes('FROM users')) {
      expect(sql).toContain('FOR UPDATE');
      return [[{ id: parameters[0], status: 1, token_version: 0, username: 'worker' }]];
    }
    if (sql.includes('INSERT INTO business_operation_requests')) {
      if (configuration.failAt === 'insert') throw new Error('insert reply lost');
      const key = JSON.stringify(parameters.slice(0, 3));
      await lock(connection, key);
      connection.row = {
        ...(records.get(key) || { id: ++nextId, payload_hash: parameters[3], response_json: null }),
      };
      return [{ affectedRows: 1 }];
    }
    if (sql.includes('SELECT id, payload_hash, response_json')) {
      if (configuration.failAt === 'select') throw new Error('receipt query failed');
      expect(sql).toContain('FOR UPDATE');
      return [[{ ...connection.row }]];
    }
    if (sql.includes('UPDATE business_operation_requests')) {
      if (configuration.failAt === 'save') throw new Error('receipt save failed');
      connection.row.response_json = parameters[0];
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected statement: ${sql}`);
  });
  connection.commit = jest.fn(async () => {
    if (configuration.failAt === 'commitBeforeApply') throw new Error('commit result unknown');
    records.set(connection.key, { ...connection.row });
    connection.committed = true;
    unlock(connection);
    if (configuration.failAt === 'commitAfterApply') throw new Error('commit acknowledgment lost');
  });
  connection.rollback = jest.fn(async () => {
    if (configuration.failRollback) throw new Error('rollback acknowledgment lost');
    connection.row = null;
    unlock(connection);
  });
  connection.release = jest.fn(() => {
    if (configuration.failRelease) throw new Error('release failed');
  });
  connection.destroy = jest.fn(async () => {
    if (configuration.failDestroy) throw new Error('destroy failed');
    connection.row = null;
    unlock(connection);
  });
  return connection;
}

beforeEach(() => {
  jest.clearAllMocks();
  records = new Map();
  locks = new Map();
  configurations = [];
  connections = [];
  nextId = 0;
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockResolvedValue(['boundary:create']);
  DataScopeService.loadUserDataScope.mockResolvedValue({ type: 1 });
  pool.getConnection.mockImplementation(async () => {
    const connection = createConnection(configurations.shift());
    connections.push(connection);
    return connection;
  });
});

test('concurrent identical submissions serialize at the request lock and execute the business write once', async () => {
  const entered = deferred();
  const finish = deferred();
  const write = jest.fn(async () => {
    entered.resolve();
    await finish.promise;
    return { outboundId: 9 };
  });
  const first = Service.execute(operation(), write);
  await entered.promise;
  const second = Service.execute(operation(), write);
  await Promise.resolve();
  await Promise.resolve();
  expect(write).toHaveBeenCalledTimes(1);
  finish.resolve();
  expect(await Promise.all([first, second])).toEqual([
    { outboundId: 9 },
    { outboundId: 9, replayed: true },
  ]);
  expect(write).toHaveBeenCalledTimes(1);
  expect(records.size).toBe(1);
});

test('a waiting same-key submission can execute after the first write is rolled back', async () => {
  const entered = deferred();
  const finish = deferred();
  const rejectedWrite = jest.fn(async () => {
    entered.resolve();
    await finish.promise;
    throw new Error('business validation failed');
  });
  const first = Service.execute(operation(), rejectedWrite).catch((error) => error);
  await entered.promise;
  const replacement = jest.fn(async () => ({ outboundId: 10 }));
  const second = Service.execute(operation(), replacement);
  finish.resolve();
  expect(await first).toMatchObject({ transactionCommitted: false });
  expect(await second).toEqual({ outboundId: 10 });
  expect(replacement).toHaveBeenCalledTimes(1);
});

test('an uncertain rollback never reports confirmed rollback', async () => {
  configurations.push({ failRollback: true });
  await expect(
    Service.execute(operation(), async () => {
      throw new Error('write interrupted');
    })
  ).rejects.toMatchObject({ transactionCommitted: null });
});

test('a failed rollback discards the connection and releases a waiting same-key submission', async () => {
  const entered = deferred();
  const finish = deferred();
  const waiting = deferred();
  configurations.push({ failRollback: true }, { onWaiting: waiting.resolve });
  const originalError = new Error('write interrupted');
  const first = Service.execute(operation(), async () => {
    entered.resolve();
    await finish.promise;
    throw originalError;
  }).catch((error) => error);
  await entered.promise;
  const retryWrite = jest.fn(async () => ({ outboundId: 10 }));
  const retry = Service.execute(operation(), retryWrite);
  await waiting.promise;
  expect(retryWrite).not.toHaveBeenCalled();
  finish.resolve();
  expect(await first).toBe(originalError);
  expect(originalError.transactionCommitted).toBeNull();
  expect(connections[0].destroy).toHaveBeenCalledTimes(1);
  expect(connections[0].release).not.toHaveBeenCalled();
  expect(await retry).toEqual({ outboundId: 10 });
  expect(retryWrite).toHaveBeenCalledTimes(1);
  expect(records.size).toBe(1);
  expect(locks.size).toBe(0);
});

test('a failed connection destruction preserves the original write error after a failed rollback', async () => {
  configurations.push({ failRollback: true, failDestroy: true });
  const originalError = Object.assign(new Error('write interrupted'), {
    code: 'WRITE_INTERRUPTED',
  });
  const failure = await Service.execute(operation(), async () => {
    throw originalError;
  }).catch((error) => error);
  expect(failure).toBe(originalError);
  expect(failure).toMatchObject({ code: 'WRITE_INTERRUPTED', transactionCommitted: null });
  expect(connections[0].destroy).toHaveBeenCalledTimes(1);
  expect(connections[0].release).not.toHaveBeenCalled();
  expect(records.size).toBe(0);
});

test('failed release and destruction after commit preserve the receipt and its safe replay', async () => {
  configurations.push({ failRelease: true, failDestroy: true });
  const receipt = { outboundId: 9 };
  expect(await Service.execute(operation(), async () => receipt)).toBe(receipt);
  expect(connections[0].release).toHaveBeenCalledTimes(1);
  expect(connections[0].destroy).toHaveBeenCalledTimes(1);
  expect(records.size).toBe(1);
  const retryWrite = jest.fn();
  expect(await Service.execute(operation(), retryWrite)).toEqual({ ...receipt, replayed: true });
  expect(retryWrite).not.toHaveBeenCalled();
});

test.each(['commitBeforeApply', 'commitAfterApply'])(
  'a lost COMMIT result remains uncertain: %s',
  async (failAt) => {
    configurations.push({ failAt });
    await expect(
      Service.execute(operation(), async () => ({ outboundId: 9 }))
    ).rejects.toMatchObject({ transactionCommitted: null });
    if (failAt === 'commitAfterApply') {
      const write = jest.fn();
      expect(await Service.execute(operation(), write)).toEqual({ outboundId: 9, replayed: true });
      expect(write).not.toHaveBeenCalled();
    }
  }
);

test('a replay authorization failure preserves the already committed receipt', async () => {
  await Service.execute(operation(), async () => ({ outboundId: 9 }));
  const write = jest.fn();
  const authorizeReplay = jest.fn(async () => {
    throw Object.assign(new Error('access revoked'), { statusCode: 403 });
  });
  await expect(Service.execute(operation({ authorizeReplay }), write)).rejects.toMatchObject({
    statusCode: 403,
    transactionCommitted: true,
  });
  expect(write).not.toHaveBeenCalled();
  expect(records.size).toBe(1);
});

test('a replay authorization failure retains commit evidence when rollback and destruction fail', async () => {
  await Service.execute(operation(), async () => ({ outboundId: 9 }));
  const storedReceipt = records.get(
    JSON.stringify([7, 'boundary.request', 'request-1'])
  ).response_json;
  configurations.push({ failRollback: true, failDestroy: true });
  const write = jest.fn();
  const originalError = Object.assign(new Error('access revoked'), { statusCode: 403 });
  const authorizeReplay = jest.fn(async () => {
    throw originalError;
  });
  const failure = await Service.execute(operation({ authorizeReplay }), write).catch(
    (error) => error
  );
  expect(failure).toBe(originalError);
  expect(failure).toMatchObject({ statusCode: 403, transactionCommitted: true });
  expect(write).not.toHaveBeenCalled();
  expect(connections[1].rollback).toHaveBeenCalledTimes(1);
  expect(connections[1].destroy).toHaveBeenCalledTimes(1);
  expect(connections[1].release).not.toHaveBeenCalled();
  expect(records.size).toBe(1);
  expect(records.get(JSON.stringify([7, 'boundary.request', 'request-1'])).response_json).toBe(
    storedReceipt
  );
});

test('different payloads under one key conflict without another business write', async () => {
  await Service.execute(operation(), async () => ({ outboundId: 9 }));
  const write = jest.fn();
  await expect(
    Service.execute(operation({ payload: { taskId: 8, quantity: 3 } }), write)
  ).rejects.toMatchObject({
    statusCode: 409,
    code: 'IDEMPOTENCY_CONFLICT',
    transactionCommitted: true,
  });
  expect(write).not.toHaveBeenCalled();
});

test('object key ordering does not change operation identity', async () => {
  await Service.execute(operation({ payload: { quantity: 2, taskId: 8 } }), async () => ({
    outboundId: 9,
  }));
  expect(await Service.execute(operation(), jest.fn())).toEqual({ outboundId: 9, replayed: true });
});

test('a request key is isolated by both authenticated user and business scope', async () => {
  const write = jest.fn(async () => ({ outboundId: 9 }));
  await Service.execute(operation(), write);
  await Service.execute(operation({ request: { user: { id: 8, tokenVersion: 0 } } }), write);
  await Service.execute(operation({ scope: 'another.request' }), write);
  expect(write).toHaveBeenCalledTimes(3);
  expect(records.size).toBe(3);
});

test.each([{}, { user: null }, { user: { id: '7bad' } }, { user: { id: 0 } }])(
  'invalid authentication never acquires a business connection: %j',
  async (request) => {
    await expect(Service.execute(operation({ request }), jest.fn())).rejects.toThrow();
    expect(pool.getConnection).not.toHaveBeenCalled();
  }
);

test.each(['', 'spaces are invalid', 'x'.repeat(129), null, 123])(
  'invalid request keys are rejected: %s',
  async (key) => {
    await expect(Service.execute(operation({ key }), jest.fn())).rejects.toMatchObject({
      statusCode: 400,
    });
    expect(pool.getConnection).not.toHaveBeenCalled();
  }
);

test('a connection acquisition failure cannot deny that a prior same-key request committed', async () => {
  await Service.execute(operation(), async () => ({ outboundId: 9 }));
  pool.getConnection.mockRejectedValueOnce(new Error('pool unavailable'));
  await expect(Service.execute(operation(), jest.fn())).rejects.toMatchObject({
    transactionCommitted: null,
  });
});

test.each(['begin', 'insert', 'select'])(
  'a retry failure before reading a receipt cannot claim rollback: %s',
  async (failAt) => {
    await Service.execute(operation(), async () => ({ outboundId: 9 }));
    configurations.push({ failAt });
    await expect(Service.execute(operation(), jest.fn())).rejects.toMatchObject({
      transactionCommitted: null,
    });
    expect(records.size).toBe(1);
  }
);

test('a connection release error does not erase commit evidence', async () => {
  configurations.push({ failRelease: true });
  expect(await Service.execute(operation(), async () => ({ outboundId: 9 }))).toEqual({
    outboundId: 9,
  });
  expect(connections[0].release).toHaveBeenCalledTimes(1);
  expect(connections[0].destroy).toHaveBeenCalledTimes(1);
  expect(records.size).toBe(1);
  expect(await Service.execute(operation(), jest.fn())).toEqual({ outboundId: 9, replayed: true });
});

test('a pending stored key with a different hash reports conflict with unknown prior outcome', async () => {
  records.set(JSON.stringify([7, 'boundary.request', 'request-1']), {
    id: 1,
    payload_hash: payloadHash({ changed: true }),
    response_json: null,
  });
  await expect(Service.execute(operation(), jest.fn())).rejects.toMatchObject({
    code: 'IDEMPOTENCY_CONFLICT',
    transactionCommitted: null,
  });
});
