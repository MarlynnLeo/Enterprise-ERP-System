/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(async () => true),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generateReportCode: jest.fn(async () => 'RP-1') },
}));
jest.mock('../../src/utils/userHelper', () => ({
  getCurrentUserName: jest.fn(async () => '当前报工人'),
}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({
  promoteTaskToInspection: jest.fn(),
  promoteTaskToInProgress: jest.fn(),
}));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const controller = require('../../src/controllers/business/production/reportController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const request = () => ({
  user: { id: 7 },
  body: {
    taskId: 1,
    expectedReportedQuantity: 0,
    completedQuantity: 10,
    qualifiedQuantity: 9,
    defectiveQuantity: 1,
    workHours: 2,
    reportTime: '2026-10-25',
  },
});
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, status TEXT, quantity NUMERIC, completed_quantity NUMERIC, progress NUMERIC, pause_reason TEXT, deleted_at TEXT);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, quantity NUMERIC, status TEXT, sequence INTEGER, progress NUMERIC);
    CREATE TABLE quality_inspections (id INTEGER PRIMARY KEY, inspection_no TEXT, inspection_type TEXT, task_id INTEGER, reference_id INTEGER, status TEXT, result TEXT, first_article_result TEXT, production_can_continue INTEGER, inspector_id INTEGER, actual_date TEXT, note TEXT, quantity NUMERIC, unqualified_quantity NUMERIC, deleted_at TEXT);
    CREATE TABLE production_reports (id INTEGER PRIMARY KEY, report_no TEXT, task_id INTEGER, process_id INTEGER, process_name TEXT,
      operator_id INTEGER, operator_name TEXT, report_time TEXT, report_quantity NUMERIC, completed_quantity NUMERIC, qualified_quantity NUMERIC,
      defective_quantity NUMERIC, unqualified_quantity NUMERIC, work_hours NUMERIC, remarks TEXT);
    INSERT INTO production_tasks VALUES (1, 'in_progress', 100, 0, 0, NULL, NULL);`);
  connection = {
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
    release: jest.fn(),
    query: jest.fn(async (sql, params = []) => {
      const statement = fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, ''));
      if (/^\s*SELECT/i.test(sql)) return [statement.all(...params)];
      const result = statement.run(...params.map((value) => value ?? null));
      return [{ insertId: Number(result.lastInsertRowid), affectedRows: result.changes }];
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => fixture.close());
test('response-loss retry cannot create a second partial report even with sufficient remaining capacity', async () => {
  const first = response(),
    retry = response();
  await controller.createReport(request(), first);
  await controller.createReport(request(), retry);
  expect(first.status).toHaveBeenCalledWith(201);
  expect(retry.status).toHaveBeenCalledWith(409);
  expect(fixture.prepare('SELECT COUNT(*) AS count FROM production_reports').get().count).toBe(1);
  expect(
    fixture.prepare('SELECT completed_quantity, progress FROM production_tasks').get()
  ).toMatchObject({ completed_quantity: 10, progress: 10 });
});
test('task progress failure rolls back the report insert and leaves the same snapshot safe to retry', async () => {
  const realQuery = connection.query.getMockImplementation();
  let failOnce = true;
  connection.query.mockImplementation(async (sql, params) => {
    if (failOnce && /UPDATE production_tasks/.test(sql)) {
      failOnce = false;
      throw new Error('progress failed');
    }
    return realQuery(sql, params);
  });
  const failed = response();
  await controller.createReport(request(), failed);
  expect(failed.status).toHaveBeenCalledWith(500);
  expect(fixture.prepare('SELECT COUNT(*) AS count FROM production_reports').get().count).toBe(0);
  const retry = response();
  await controller.createReport(request(), retry);
  expect(retry.status).toHaveBeenCalledWith(201);
  expect(fixture.prepare('SELECT COUNT(*) AS count FROM production_reports').get().count).toBe(1);
});
