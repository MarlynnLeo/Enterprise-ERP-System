/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const controller = require('../../src/controllers/business/production/equipmentController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const master = () => fixture.prepare('SELECT inspection_date, next_inspection_date FROM equipment WHERE id = 7').get();
const count = () => fixture.prepare('SELECT COUNT(*) AS count FROM equipment_inspection').get().count;
const inspect = async changes => {
  const res = response();
  await controller.addInspectionRecord({ params: { equipment_id: 7 }, body: {
    inspectionDate: '2026-09-20', inspector: '检查人', result: 'pass', inspectionItems: '紧固与运转', nextInspectionDate: '2026-10-20', ...changes,
  } }, res);
  return res;
};
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.function('GREATEST', { varargs: true }, (...values) => values.sort().at(-1));
  fixture.function('NOW', () => '2026-10-25 12:00:00');
  fixture.exec(`CREATE TABLE equipment (id INTEGER PRIMARY KEY, inspection_date TEXT, next_inspection_date TEXT, updated_at TEXT, deleted_at TEXT);
    CREATE TABLE equipment_inspection (id INTEGER PRIMARY KEY, equipment_id INTEGER, inspection_date TEXT, inspector TEXT,
      inspection_type TEXT, inspection_items TEXT, inspection_result TEXT, abnormal_items TEXT, action_taken TEXT, next_inspection_date TEXT, remarks TEXT);
    INSERT INTO equipment (id, inspection_date, next_inspection_date) VALUES (7, '2026-09-21', '2026-10-21');`);
  connection = {
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
    release: jest.fn(),
    query: jest.fn(async (sql, params = []) => {
      const statement = fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, ''));
      if (/^\s*SELECT/i.test(sql)) return [statement.all(...params)];
      const result = statement.run(...params.map(value => value ?? null));
      return [{ insertId: Number(result.lastInsertRowid), affectedRows: result.changes }];
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => fixture.close());
test('historical inspection is saved without rolling back the latest master schedule', async () => {
  expect((await inspect()).status).toHaveBeenCalledWith(201);
  expect(count()).toBe(1);
  expect(master()).toMatchObject({ inspection_date: '2026-09-21', next_inspection_date: '2026-10-21' });
});
test('new inspection updates both master dates in the same transaction', async () => {
  expect((await inspect({ inspectionDate: '2026-10-01', nextInspectionDate: '2026-11-01' })).status).toHaveBeenCalledWith(201);
  expect(master()).toMatchObject({ inspection_date: '2026-10-01', next_inspection_date: '2026-11-01' });
  expect(count()).toBe(1);
});
test.each([
  { inspectionDate: '2026-02-30' }, { inspectionDate: '2099-01-01' }, { inspectionDate: '' },
  { inspector: '  ' }, { inspector: 12 }, { inspector: 'a'.repeat(51) },
  { nextInspectionDate: '2026-09-19' }, { nextInspectionDate: '2026-02-30' },
  { result: 'fail', abnormalItems: '' }, { result: 'conditional_pass', abnormalItems: ' ' },
])('invalid inspection is rejected before a transaction/write: %j', async changes => {
  expect((await inspect(changes)).status).toHaveBeenCalledWith(400);
  expect(count()).toBe(0);
  expect(pool.getConnection).not.toHaveBeenCalled();
});
test('schedule failure rolls back the inserted inspection', async () => {
  const realQuery = connection.query.getMockImplementation();
  connection.query.mockImplementation(async (sql, params) => {
    if (/UPDATE equipment SET/.test(sql)) throw new Error('schedule failed');
    return realQuery(sql, params);
  });
  expect((await inspect()).status).toHaveBeenCalledWith(500);
  expect(count()).toBe(0);
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});
