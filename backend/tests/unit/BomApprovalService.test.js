jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { warn: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const { approveBom } = require('../../src/services/BomApprovalService');
let database;
let connection;
let writes;

beforeEach(() => {
  jest.clearAllMocks();
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE units(id INTEGER PRIMARY KEY,name TEXT,code TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE materials(id INTEGER PRIMARY KEY,code TEXT,name TEXT,unit_id INTEGER,status INTEGER,deleted_at TEXT);
    CREATE TABLE bom_masters(id INTEGER PRIMARY KEY,product_id INTEGER,version TEXT,status INTEGER,remark TEXT,
      created_at TEXT,created_by TEXT,updated_at TEXT,updated_by TEXT,attachment TEXT,approved_by TEXT,approved_at TEXT,deleted_at TEXT);
    CREATE TABLE bom_details(id INTEGER PRIMARY KEY,bom_id INTEGER,material_id INTEGER,quantity REAL,base_quantity REAL,
      unit_id INTEGER,level INTEGER,parent_id INTEGER,has_sub_bom INTEGER DEFAULT 0,ref_bom_id INTEGER);
    INSERT INTO units VALUES(2,'个','PCS',1,NULL);
    INSERT INTO materials VALUES(100,'105224999','成品',2,1,NULL);
    INSERT INTO bom_masters(id,product_id,version,status) VALUES(10,100,'V1.1',1);
  `);
  for (let index = 1; index <= 53; index++) {
    database
      .prepare('INSERT INTO materials VALUES(?,?,?,2,1,NULL)')
      .run(2000 + index, index === 53 ? '3012001071' : `PART-${index}`, `子件${index}`);
    database
      .prepare(
        'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id) VALUES(?,10,?,?,1,2,1,0)'
      )
      .run(index, 2000 + index, index === 53 ? 4 : 1);
  }
  writes = [];
  const run = async (sql, parameters = []) => {
    const values = [];
    let offset = 0;
    const query = sql
      .replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '')
      .replace(/NOW\(\)/g, 'CURRENT_TIMESTAMP')
      .replace(/\?/g, () => {
        const value = parameters[offset++];
        if (Array.isArray(value)) {
          values.push(...value);
          return value.map(() => '?').join(',');
        }
        values.push(value);
        return '?';
      });
    const statement = database.prepare(query);
    if (/^\s*SELECT/i.test(query)) return [statement.all(...values)];
    writes.push(query);
    return [statement.run(...values)];
  };
  connection = {
    query: jest.fn(run),
    execute: jest.fn(run),
    beginTransaction: jest.fn(async () => database.exec('BEGIN')),
    commit: jest.fn(async () => database.exec('COMMIT')),
    rollback: jest.fn(async () => database.exec('ROLLBACK')),
    release: jest.fn(),
    destroy: jest.fn(),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => database.close());

test('all 53 active rows, including an original zero quantity, are checked before approval', async () => {
  database.exec('UPDATE bom_details SET quantity=0 WHERE id=1');
  await expect(approveBom(10, 7)).resolves.toEqual({ id: 10, productId: 100 });
  expect(
    Number(database.prepare('SELECT approved_by FROM bom_masters WHERE id=10').get().approved_by)
  ).toBe(7);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(1);
});

test('approval cannot reactivate an archived version or change its original approval', async () => {
  database.exec("UPDATE bom_masters SET status=2,approved_by='8',approved_at='2026-10-01' WHERE id=10");
  const before = database.prepare('SELECT * FROM bom_masters WHERE id=10').get();
  await expect(approveBom(10, 7)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
    statusCode: 400,
    message: '历史版本BOM不能审核，请使用当前版本',
  });
  expect(database.prepare('SELECT * FROM bom_masters WHERE id=10').get()).toEqual(before);
  expect(writes).toHaveLength(0);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
});

test.each([
  'UPDATE materials SET status=0 WHERE id=2053',
  'UPDATE materials SET deleted_at=CURRENT_TIMESTAMP WHERE id=2053',
  'DELETE FROM materials WHERE id=2053',
  'UPDATE units SET status=0 WHERE id=2',
])('an invalid final row or unit leaves the whole draft unapproved: %s', async (sql) => {
  database.exec(sql);
  await expect(approveBom(10, 7)).rejects.toMatchObject({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
  });
  expect(
    database.prepare('SELECT approved_by FROM bom_masters WHERE id=10').get().approved_by
  ).toBeNull();
  expect(writes).toHaveLength(0);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
});

test('approval validates the actually pinned old child, rather than a newer active child', async () => {
  database.exec(`
    UPDATE bom_details SET has_sub_bom=1,ref_bom_id=80 WHERE id=12;
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at) VALUES(80,2012,'V1.0',2,'7','2026-10-01'),(90,2012,'V2.0',1,'7','2026-11-01');
    INSERT INTO bom_details VALUES(100,80,2053,1,1,2,1,0,0,NULL),(101,90,2052,1,1,2,1,0,0,NULL);
    UPDATE materials SET status=0 WHERE id=2053;
    DELETE FROM bom_details WHERE id=53;
  `);
  await expect(approveBom(10, 7)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  expect(writes).toHaveLength(0);
});

test('an unapproved or deleted pinned child cannot be concealed by an approved newer revision', async () => {
  database.exec(`
    UPDATE bom_details SET has_sub_bom=1,ref_bom_id=80 WHERE id=12;
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at) VALUES(80,2012,'V1.0',1,NULL,NULL),(90,2012,'V2.0',1,'7','2026-11-01');
    INSERT INTO bom_details VALUES(100,80,2053,1,1,2,1,0,0,NULL),(101,90,2052,1,1,2,1,0,0,NULL);
  `);
  await expect(approveBom(10, 7)).rejects.toThrow('尚未审核');
  database.exec("UPDATE bom_masters SET approved_by='7',deleted_at=CURRENT_TIMESTAMP WHERE id=80");
  await expect(approveBom(10, 7)).rejects.toThrow('已删除');
  expect(writes).toHaveLength(0);
});

test('a direct or indirect reference to the current product never changes approval fields', async () => {
  database.exec('UPDATE bom_details SET material_id=100 WHERE id=53');
  await expect(approveBom(10, 7)).rejects.toThrow('循环引用');
  expect(writes).toHaveLength(0);
});

test('a failed dependency query rolls back and never publishes approval', async () => {
  connection.query.mockRejectedValueOnce(
    Object.assign(new Error('synthetic query failure'), { code: 'DB_TEST_FAILURE' })
  );
  await expect(approveBom(10, 7)).rejects.toMatchObject({ code: 'DB_TEST_FAILURE' });
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(writes).toHaveLength(0);
});
