/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
const { pool } = require('../../src/config/db');
const allocate = require('../../src/services/masterDataCodeTransaction');
const customers = require('../../src/services/customerService');
const suppliers = require('../../src/services/supplierService');
beforeEach(() => {
  jest.resetAllMocks();
  pool.execute.mockResolvedValue([[{ data_type: 'tinyint', column_type: 'tinyint' }]]);
});
const fixture = ({ max = '999', failWrite = false, failUnlock = false, acquired = 1 } = {}) => {
  const connections = [], committed = [], events = [], waiting = [];
  let held = false, maximum = max, nextId = 10;
  pool.getConnection.mockImplementation(async () => {
    const id = connections.length;
    let pending;
    const connection = {
      query: jest.fn(async (sql, params) => {
        if (sql.includes('GET_LOCK')) {
          if (held) await new Promise(resolve => waiting.push(resolve));
          held = true; events.push(`${id}:lock`); return [[{ acquired }]];
        }
        if (sql.includes('RELEASE_LOCK')) {
          events.push(`${id}:unlock`);
          if (failUnlock) throw new Error('network error');
          const next = waiting.shift();
          if (next) next(); else held = false;
          return [[{ released: 1 }]];
        }
        if (sql.includes('MAX(CAST')) { events.push(`${id}:max`); return [[{ max_sequence: maximum }]]; }
        if (sql.startsWith('INSERT') || sql.trimStart().startsWith('INSERT')) {
          if (failWrite) throw new Error('insert failed');
          pending = { id: nextId++, code: params[0] }; events.push(`${id}:insert`); return [{ insertId: pending.id }];
        }
        if (sql.includes('WHERE id = ?')) return [[pending]];
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
      beginTransaction: jest.fn(async () => { events.push(`${id}:begin`); }),
      commit: jest.fn(async () => { events.push(`${id}:commit`); if (pending) { committed.push(pending); maximum = pending.code.match(/\d+$/)[0].slice(4); } }),
      rollback: jest.fn(async () => { events.push(`${id}:rollback`); pending = null; }),
      release: jest.fn(), destroy: jest.fn()
    };
    connections.push(connection);
    return connection;
  });
  return { connections, committed, events };
};

describe('dedicated-connection master code allocation (mocked MySQL lock protocol)', () => {
  test.each([
    ['customer', async () => customers.createCustomer({ name: '客户', payment_term_days: 0 }), 4],
    ['supplier', async () => suppliers.createSupplier({ name: '供应商', payment_term_days: 0 }), 3]
  ])('two parallel %s creates serialize MAX and commit, including 999 overflow', async (_resource, create, width) => {
    const state = fixture();
    const result = await Promise.all([create(), create()]);
    expect(result.map(row => row.code.slice(-Math.max(width, 4)))).toEqual(['1000', '1001']);
    expect(new Set(result.map(row => row.code)).size).toBe(2);
    expect(state.committed).toHaveLength(2);
    expect(state.events.indexOf('0:commit')).toBeLessThan(state.events.indexOf('1:max'));
    for (const connection of state.connections) {
      expect(connection.commit).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);
      expect(connection.query.mock.calls[1][0]).toContain('MAX(CAST(SUBSTRING(code, ?) AS UNSIGNED))');
      expect(connection.query.mock.calls.at(-1)[0]).toContain('RELEASE_LOCK');
    }
    expect(pool.query).not.toHaveBeenCalled();
  });
  test('numeric strings are incremented arithmetically and explicit customer codes are preserved', async () => {
    fixture({ max: '5' });
    const generated = await customers.createCustomer({ name: '自动客户' });
    expect(generated.code).toMatch(/^KH\d{4}0006$/);
    const explicit = await customers.createCustomer({ code: 'CUSTOM-007', name: '指定客户' });
    expect(explicit.code).toBe('CUSTOM-007');
    const connection = await pool.getConnection.mock.results[1].value;
    expect(connection.query.mock.calls.some(([sql]) => sql.includes('MAX(CAST'))).toBe(false);
  });
  test('insert failures roll back and unlock the same connection', async () => {
    const state = fixture({ failWrite: true });
    await expect(suppliers.createSupplier({ name: '失败供应商' })).rejects.toThrow('insert failed');
    expect(state.committed).toHaveLength(0);
    expect(state.events).toEqual(['0:lock', '0:begin', '0:max', '0:rollback', '0:unlock']);
    expect(state.connections[0].release).toHaveBeenCalledTimes(1);
  });
  test('lock timeouts return a conflict without starting a transaction or writing', async () => {
    const state = fixture({ acquired: 0 });
    await expect(suppliers.createSupplier({ name: '忙碌供应商' })).rejects.toMatchObject({ statusCode: 409 });
    expect(state.events).toEqual(['0:lock']);
    expect(state.connections[0].beginTransaction).not.toHaveBeenCalled();
    expect(state.connections[0].release).toHaveBeenCalledTimes(1);
  });
  test('unsafe aggregate sequence values abort before any insert', async () => {
    const state = fixture({ max: '9007199254740992' });
    const write = jest.fn();
    await expect(allocate({ table: 'suppliers', prefix: 'GYS2610', width: 3 }, write)).rejects.toMatchObject({ statusCode: 409 });
    expect(write).not.toHaveBeenCalled();
    expect(state.connections[0].rollback).toHaveBeenCalledTimes(1);
    expect(state.events.at(-1)).toBe('0:unlock');
  });
  test('failed lock release destroys the connection after a committed create', async () => {
    const state = fixture({ failUnlock: true });
    await expect(suppliers.createSupplier({ name: '已保存供应商' })).resolves.toHaveProperty('id');
    expect(state.connections[0].commit).toHaveBeenCalledTimes(1);
    expect(state.connections[0].destroy).toHaveBeenCalledTimes(1);
    expect(state.connections[0].release).not.toHaveBeenCalled();
  });
});
