/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/responseHandler', () => ({
  ResponseHandler: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({ applyListScope: jest.fn() }));
jest.mock('exceljs', () => ({
  Workbook: jest.fn(() => ({
    addWorksheet: jest.fn(() => ({ addRows: jest.fn(), getRow: jest.fn(() => ({})) })),
    xlsx: { write: jest.fn().mockResolvedValue() },
  })),
}));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const ExcelJS = require('exceljs');
const dashboard = require('../../src/controllers/business/production/dashboardController');
const {
  exportProductionData,
} = require('../../src/controllers/business/production/exportController');
let fixture;
beforeEach(() => {
  jest.clearAllMocks();
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2026-11-03T08:00:00Z'));
  fixture = new DatabaseSync(':memory:');
  fixture.function('YEAR', (date) => Number(String(date).slice(0, 4)));
  fixture.function('MONTH', (date) => Number(String(date).slice(5, 7)));
  fixture.function('CURDATE', () => '2026-11-03');
  fixture.function('DATE_FORMAT', (date, format) =>
    format === '%Y-%m' ? date?.slice(0, 7) : date?.slice(0, 10)
  );
  fixture.exec(`
    CREATE TABLE production_plans (id INTEGER PRIMARY KEY, code TEXT, name TEXT, start_date TEXT,
      end_date TEXT, status TEXT, created_at TEXT, updated_at TEXT, product_id INTEGER,
      quantity NUMERIC, department_id INTEGER, deleted_at TEXT);
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, code TEXT, plan_id INTEGER,
      status TEXT, department_id INTEGER, deleted_at TEXT);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, status TEXT, created_at TEXT);
    CREATE TABLE production_reports (id INTEGER PRIMARY KEY, task_id INTEGER, report_time TEXT,
      completed_quantity NUMERIC, qualified_quantity NUMERIC, defective_quantity NUMERIC);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, name TEXT, code TEXT, specs TEXT, unit_id INTEGER);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO units VALUES (1,'件'); INSERT INTO materials VALUES (1,'成品','P1','',1);
    INSERT INTO production_plans VALUES
      (1,'PLAN-A','共享计划A','2026-11-03','2026-11-04','in_progress','2026-11-03','2026-11-03',1,10,25,NULL),
      (2,'PLAN-B','共享计划B','2026-11-03','2026-11-04','in_progress','2026-11-03','2026-11-03',1,100,26,NULL);
    INSERT INTO production_tasks VALUES (8,'TASK-A',1,'in_progress',25,NULL),(99,'TASK-B',2,'in_progress',26,NULL);
    INSERT INTO production_processes VALUES (1,8,'completed','2026-11-03'),(2,99,'completed','2026-11-03');
    INSERT INTO production_reports VALUES
      (1,8,'2026-11-03 08:00:00',10,9,1),(2,99,'2026-11-03 08:00:00',100,80,20);`);
  ScopeGuard.applyListScope.mockImplementation(async (_, policy, options) =>
    policy === 'production_task'
      ? { join: '', where: ` AND ${options.tableAlias}.department_id = ?`, params: [25] }
      : { join: '', where: '', params: [] }
  );
  pool.query.mockImplementation(async (sql, params = []) => [
    fixture
      .prepare(
        sql
          .replace(/DATE_SUB\(CURDATE\(\), INTERVAL 11 MONTH\)/g, "'2025-12-01'")
          .replace(
            /GROUP_CONCAT\(DISTINCT pt[.]code ORDER BY pt[.]code SEPARATOR ', '\)/g,
            'GROUP_CONCAT(DISTINCT pt.code)'
          )
      )
      .all(...params),
  ]);
});
afterEach(() => {
  fixture.close();
  jest.useRealTimers();
});

test('dashboard task/process/report/quantity aggregates respect workshop scope', async () => {
  await dashboard.getDashboardStatistics({ user: { id: 7 } }, {});
  expect(ResponseHandler.error).not.toHaveBeenCalled();
  expect(ResponseHandler.success.mock.calls[0][1]).toMatchObject({
    tasks: { total: 1 },
    processes: { total: 1, completed: 1 },
    reports: { total: 1, today: 1 },
    production: {
      total_quantity: 10,
      qualified_quantity: 9,
      defective_quantity: 1,
      quality_rate: 90,
    },
  });
});

test.each([
  { startDate: '2026-11-03', endDate: '2026-11-03' },
  { granularity: 'day' },
  { granularity: 'month' },
])('every dashboard trend mode excludes other workshop production: %j', async (query) => {
  await dashboard.getDashboardTrends({ query, user: { id: 7 } }, {});
  expect(ResponseHandler.error).not.toHaveBeenCalled();
  const data = ResponseHandler.success.mock.calls[0][1];
  const total = Array.isArray(data)
    ? data.reduce((sum, row) => sum + row.completed, 0)
    : data.completedData.reduce((sum, value) => sum + value, 0);
  expect(total).toBe(10);
});

test('shared-plan export preserves plans but reveals only authorized task codes', async () => {
  const res = { setHeader: jest.fn(), end: jest.fn() };
  await exportProductionData(
    { query: { type: 'plans', startDate: '2026-11-01', status: 'in_progress' }, user: { id: 7 } },
    res
  );
  expect(ResponseHandler.error).not.toHaveBeenCalled();
  expect(res.end).toHaveBeenCalled();
  const workbook = ExcelJS.Workbook.mock.results[0].value;
  const rows = workbook.addWorksheet.mock.results[0].value.addRows.mock.calls[0][0];
  expect(rows.find((row) => row.id === 1).task_codes).toBe('TASK-A');
  expect(rows.find((row) => row.id === 2).task_codes).toBeNull();
  expect(pool.query.mock.calls[0][1]).toEqual([25, '2026-11-01', 'in_progress']);
});

test('dashboard plan statistics and trends exclude legacy NG-* imported plans', async () => {
  fixture.exec(`
    INSERT INTO production_plans VALUES
      (3,'NG-PP-20260101','老系统导入计划','2026-11-03','2026-11-04','completed','2026-11-03','2026-11-03',1,50000,25,NULL);
  `);
  await dashboard.getDashboardStatistics({ user: { id: 88 } }, {});
  expect(ResponseHandler.success.mock.calls[0][1].plans).toMatchObject({
    total: 2,
    completed: 0,
  });
});
