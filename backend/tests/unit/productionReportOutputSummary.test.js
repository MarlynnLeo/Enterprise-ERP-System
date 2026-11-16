/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/authorization/ScopeGuard', () => ({ applyListScope: jest.fn(), assertAccess: jest.fn() }));
jest.mock('exceljs', () => ({}));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const controller = require('../../src/controllers/business/production/reportController');
let fixture;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const call = async (method, query = {}) => {
  const res = response();
  await controller[method]({ query, user: { id: 7 } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0].data;
};
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE materials (id INTEGER PRIMARY KEY, name TEXT, specs TEXT);
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, code TEXT, quantity NUMERIC, product_id INTEGER, deleted_at TEXT);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, sequence INTEGER, status TEXT);
    CREATE TABLE production_reports (id INTEGER PRIMARY KEY, task_id INTEGER, process_id INTEGER, completed_quantity NUMERIC,
      qualified_quantity NUMERIC, defective_quantity NUMERIC, work_hours NUMERIC, operator_name TEXT, report_time TEXT);
    INSERT INTO materials VALUES (1, '主产品', 'SPEC-1');
    INSERT INTO production_tasks VALUES (1, 'PT-1', 100, 1, NULL), (2, 'PT-2', 80, 1, NULL), (3, 'PT-3', 10, 1, NULL), (4, 'PT-4', 20, 1, '2026-10-01');
    INSERT INTO production_processes VALUES (11,1,1,'completed'), (12,1,2,'in_progress'), (13,1,3,'cancelled'), (31,3,1,'in_progress');
    INSERT INTO production_reports VALUES
      (1,1,11,100,95,5,3,'甲','2026-10-01'), (2,1,12,40,38,2,2,'乙','2026-10-02'),
      (3,1,13,90,90,0,1,'丙','2026-10-03'), (4,2,NULL,20,19,1,2,'甲','2026-10-02'),
      (5,3,31,5,5,0,1,'乙','2026-10-02'), (6,4,NULL,20,20,0,2,'丙','2026-10-02');`);
  pool.query.mockImplementation(async (sql, params = []) => [fixture.prepare(sql).all(...params)]);
  ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
  ScopeGuard.assertAccess.mockResolvedValue(true);
});
afterEach(() => fixture.close());
test('summary counts final active process output once and retains the real task plan', async () => {
  const data = await call('getReportSummary');
  expect(data).toHaveLength(3);
  expect(data.find(row => row.taskId === 1)).toMatchObject({ plannedQuantity: 100, totalQuantity: 40, totalQualified: 38, totalDefective: 2, reportingConflict: 0 });
  expect(data.find(row => row.taskId === 2)).toMatchObject({ plannedQuantity: 80, totalQuantity: 20 });
});
test('an upstream process report by itself produces zero finished units', async () => {
  fixture.exec('DELETE FROM production_reports WHERE id IN (2,3)');
  expect((await call('getReportSummary', { taskId: 1 }))[0].totalQuantity).toBe(0);
});
test('statistics retain all labor and records while counting only output, excluding deleted tasks', async () => {
  expect(await call('getReportStatistics')).toMatchObject({ total: 5, taskCount: 3, totalCompleted: 65, totalQualified: 62, totalDefective: 3, totalWorkHours: 9, qualifiedRate: '95.38%', conflictTasks: 0 });
});
test('task/date filters apply equally to summary and statistics and are parameter bound', async () => {
  expect(await call('getReportStatistics', { taskId: 1, startDate: '2026-10-01', endDate: '2026-10-01' })).toMatchObject({ total: 1, totalCompleted: 0, totalWorkHours: 3 });
  expect((await call('getReportSummary', { taskId: 1, startDate: '2026-10-02', endDate: '2026-10-02' }))[0].totalQuantity).toBe(40);
  expect(pool.query.mock.calls.every(([, params]) => params.at(-1) === 1)).toBe(true);
});
test('mixed task/process modes are visible as a conflict and cannot inflate output', async () => {
  fixture.exec("INSERT INTO production_reports VALUES (7,1,NULL,10,10,0,1,'甲','2026-10-02')");
  expect((await call('getReportSummary', { taskId: 1 }))[0]).toMatchObject({ reportingConflict: 1, totalQuantity: 0 });
  expect(await call('getReportStatistics', { taskId: 1 })).toMatchObject({ conflictTasks: 1, totalCompleted: 0, totalWorkHours: 7 });
});
test('all aggregate SQL respects caller scope before it counts records', async () => {
  ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: ' AND pt.id = ?', params: [2] });
  expect((await call('getReportSummary')).map(row => row.taskId)).toEqual([2]);
  expect(await call('getReportStatistics')).toMatchObject({ total: 1, totalCompleted: 20, taskCount: 1 });
});
test('statistics reject an explicit task outside scope', async () => {
  ScopeGuard.assertAccess.mockResolvedValue(false);
  const res = response();
  await controller.getReportStatistics({ query: { taskId: 1 }, user: { id: 7 } }, res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(pool.query).not.toHaveBeenCalled();
});
