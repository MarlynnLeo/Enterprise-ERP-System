/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/services/business/ProductProcessTaskService', () => ({}));
jest.mock('../../src/services/business/ProductProcessExecutionService', () => ({}));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const AssemblyExecutionService = require('../../src/services/business/AssemblyExecutionService');
const AssemblyVerificationService = require('../../src/services/business/AssemblyVerificationService');
let fixture;
const scope = (tableAlias) => ({
  join: '',
  where: ` AND ${tableAlias}.department_id = ?`,
  params: [25],
});

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, code TEXT, product_id INTEGER, status TEXT,
      process_template_version INTEGER, deleted_at TEXT, department_id INTEGER);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, station_id INTEGER,
      process_name TEXT, status TEXT, operator_id INTEGER, actual_start_time TEXT);
    CREATE TABLE work_stations (id INTEGER PRIMARY KEY, code TEXT, name TEXT, line_code TEXT,
      line_name TEXT, station_type TEXT, is_active INTEGER, sort_order INTEGER);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, real_name TEXT);
    CREATE TABLE assembly_verification_logs (id INTEGER PRIMARY KEY, task_id INTEGER,
      material_id INTEGER, operator_id INTEGER, result TEXT, created_at TEXT);
    INSERT INTO materials VALUES (1,'P1','本车间产品'),(2,'P2','其他车间产品');
    INSERT INTO users VALUES (7,'本车间操作人'),(9,'其他车间操作人');
    INSERT INTO production_tasks VALUES
      (8,'TASK-A',1,'in_progress',1,NULL,25),(99,'TASK-B',2,'in_progress',1,NULL,26),
      (100,'DELETED',2,'in_progress',1,'2026-11-01',25);
    INSERT INTO work_stations VALUES
      (1,'S1','本车间工位','L1','生产线1','assembly',1,1),
      (2,'S2','共享工位','L1','生产线1','assembly',1,2);
    INSERT INTO production_processes VALUES
      (1,8,1,'本车间工序','in_progress',7,'2026-11-01'),
      (2,99,2,'其他车间工序','in_progress',9,'2026-11-01'),
      (3,100,2,'已删除任务工序','in_progress',9,'2026-11-01');
    INSERT INTO assembly_verification_logs VALUES
      (1,8,1,7,'pass','2026-11-01'),(2,8,1,7,'fail','2026-11-02'),
      (3,99,2,9,'pass','2026-11-03'),(4,100,2,9,'pass','2026-11-03');`);
  pool.query.mockImplementation(async (sql, params = []) => [fixture.prepare(sql).all(...params)]);
});
afterEach(() => fixture.close());

test('scoped log counts and paginated rows contain only permitted active tasks', async () => {
  const result = await AssemblyVerificationService.getLogs({ page: 1, pageSize: 1 }, scope('pt'));
  expect(result.total).toBe(2);
  expect(result.list.map((row) => row.id)).toEqual([2]);
  const page2 = await AssemblyVerificationService.getLogs({ page: 2, pageSize: 1 }, scope('pt'));
  expect(page2.list.map((row) => row.id)).toEqual([1]);
});

test('attacker task/operator filters cannot widen the log SQL scope', async () => {
  const result = await AssemblyVerificationService.getLogs(
    { taskId: 99, operatorId: 9 },
    scope('pt')
  );
  expect(result.total).toBe(0);
  expect(result.list).toEqual([]);
});

test('log pagination remains bounded for negative and excessive query parameters', async () => {
  const result = await AssemblyVerificationService.getLogs(
    { page: -1, pageSize: 1000000 },
    scope('pt')
  );
  expect(result).toMatchObject({ page: 1, pageSize: 100, total: 2 });
  expect(result.list.map((row) => row.id)).toEqual([2, 1]);
});

test('board progress and occupied station projections hide other workshop task data', async () => {
  const result = await AssemblyExecutionService.getBoardData(scope('t'));
  expect(result.taskProgress.map((row) => row.task_id)).toEqual([8]);
  expect(result.stations).toHaveLength(2);
  expect(result.stations[0]).toMatchObject({ task_id: 8, task_code: 'TASK-A', status: 'busy' });
  expect(result.stations[1]).toMatchObject({
    task_id: null,
    task_code: null,
    operator_name: null,
    product_name: null,
    current_step: null,
    status: 'idle',
  });
});

test('unrestricted callers retain all active task data', async () => {
  const all = { join: '', where: '', params: [] };
  const logs = await AssemblyVerificationService.getLogs({}, all);
  expect(logs.total).toBe(3);
  const board = await AssemblyExecutionService.getBoardData(all);
  expect(board.taskProgress.map((row) => row.task_id).sort()).toEqual([8, 99]);
});

test('missing authorization clauses fail closed for both service read entry points', async () => {
  expect((await AssemblyVerificationService.getLogs()).total).toBe(0);
  const board = await AssemblyExecutionService.getBoardData();
  expect(board.taskProgress).toEqual([]);
  expect(board.stations.every((row) => row.task_id === null)).toBe(true);
});
