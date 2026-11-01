/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const { saveGLMapping } = require('../../src/controllers/business/finance/costConfigController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const rows = () => fixture.prepare('SELECT mapping_key, account_id FROM gl_account_mappings ORDER BY mapping_key').all().map(row => ({ ...row }));
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, is_active INTEGER, parent_id INTEGER);
    CREATE TABLE gl_account_mappings (mapping_key TEXT PRIMARY KEY, account_id INTEGER);
    INSERT INTO gl_accounts VALUES (1, 1, NULL), (2, 0, NULL), (3, 1, NULL), (4, 1, 3), (5, 1, NULL);
    INSERT INTO gl_account_mappings VALUES ('material', 1), ('overhead', 1);
  `);
  connection = {
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
    release: jest.fn(),
    execute: jest.fn(async (sql, params) => {
      const statement = fixture.prepare(sql.replace(/ FOR UPDATE/g, ''));
      return [sql.trim().startsWith('SELECT') ? statement.all(...params) : { affectedRows: statement.run(...params).changes }];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => fixture.close());

test('camel and legacy snake mappings persist every submitted row and report the saved count', async () => {
  const res = response();
  await saveGLMapping({ body: { mappings: [{ mappingKey: ' material ', accountId: 4 }, { mapping_key: 'overhead', account_id: '5' }] } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(rows()).toEqual([{ mapping_key: 'material', account_id: 4 }, { mapping_key: 'overhead', account_id: 5 }]);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ data: { message: '映射保存成功', saved: 2 } }));
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test.each([undefined, [], [{ mappingKey: 'material' }], [{ accountId: 4 }], [{ mappingKey: 'material', accountId: -1 }],
  [{ mappingKey: 'material', accountId: 1 }, { mappingKey: 'material', accountId: 4 }],
].map(mappings => ({ mappings })))('rejects empty, incomplete or repeated mappings before starting any writes: %o', async ({ mappings }) => {
  const res = response();
  await saveGLMapping({ body: { mappings } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(db.pool.getConnection).not.toHaveBeenCalled();
  expect(rows().every(row => row.account_id === 1)).toBe(true);
});

test.each([
  [{ mappingKey: 'unknown', accountId: 4 }], [{ mappingKey: 'material', accountId: 2 }],
  [{ mappingKey: 'material', accountId: 3 }], [{ mappingKey: 'material', accountId: 999 }],
].map(mappings => ({ mappings })))('rejects missing mappings and inactive, parent, or missing accounts without changing a valid mapping: %o', async ({ mappings }) => {
  const res = response();
  await saveGLMapping({ body: { mappings } }, res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(rows().every(row => row.account_id === 1)).toBe(true);
  expect(connection.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('a failure saving the second row rolls back the first update', async () => {
  const execute = connection.execute.getMockImplementation();
  connection.execute.mockImplementation(async (sql, params) => {
    if (sql.startsWith('UPDATE') && params[1] === 'overhead') throw new Error('save connection lost');
    return execute(sql, params);
  });
  const res = response();
  await saveGLMapping({ body: { mappings: [{ mappingKey: 'material', accountId: 4 }, { mappingKey: 'overhead', accountId: 5 }] } }, res);
  expect(rows()).toEqual([{ mapping_key: 'material', account_id: 1 }, { mapping_key: 'overhead', account_id: 1 }]);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
