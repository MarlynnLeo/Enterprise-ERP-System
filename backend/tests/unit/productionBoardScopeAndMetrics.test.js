/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/authorization/ScopeGuard', () => ({ applyListScope: jest.fn() }));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const controller = require('../../src/controllers/public/productionBoardController');
let fixture;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const call = async (method = 'getProductionBoardData') => {
  const res = response();
  await controller[method]({ user: { id: 7 }, query: { limit: 12 } }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0].data;
};
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.function('CURDATE', () => '2026-10-25');
  fixture.function('DATE_FORMAT', (date, format) => format === '%Y-%m-%d' ? date?.slice(0, 10) || null : date);
  fixture.exec(`CREATE TABLE production_plans (id INTEGER PRIMARY KEY, code TEXT, name TEXT, status TEXT, quantity NUMERIC,
      start_date TEXT, end_date TEXT, product_id INTEGER, department_id INTEGER, created_at TEXT, deleted_at TEXT);
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, plan_id INTEGER, status TEXT, manager TEXT, deleted_at TEXT);
    CREATE TABLE production_processes (id INTEGER PRIMARY KEY, task_id INTEGER, status TEXT);
    CREATE TABLE quality_inspections (id INTEGER PRIMARY KEY, task_id INTEGER, reference_id INTEGER, inspector_id INTEGER,
      inspection_type TEXT, status TEXT, qualified_quantity NUMERIC, unqualified_quantity NUMERIC, deleted_at TEXT);
    CREATE TABLE inventory_inbound (id INTEGER PRIMARY KEY, inspection_id INTEGER, inbound_type TEXT, status TEXT,
      location_id INTEGER, deleted_at TEXT, is_deleted INTEGER);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, unit_id INTEGER);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO materials VALUES (1,'M-1','成品',1); INSERT INTO units VALUES (1,'件');
    INSERT INTO production_plans (id,code,status,department_id,product_id,created_at) VALUES
      (1,'PP-1','completed',1,1,'2026-10-25'), (2,'PP-2','in_progress',1,1,'2026-10-25'),
      (3,'PP-3','cancelled',1,1,'2026-10-25'), (4,'PP-4','paused',1,1,'2026-10-25'), (5,'PP-5','completed',2,1,'2026-10-25');
    INSERT INTO production_tasks VALUES (1,1,'completed','A',NULL),(2,2,'in_progress','A',NULL),(3,3,'cancelled','A',NULL),(4,5,'completed','B',NULL);
    INSERT INTO production_processes VALUES (1,1,'completed'),(2,2,'in_progress'),(3,2,'cancelled'),(4,3,'completed'),(5,4,'completed');
    INSERT INTO quality_inspections VALUES (1,1,NULL,7,'final','passed',10,0,NULL),(2,2,NULL,7,'final','pending',0,0,NULL),
      (3,2,NULL,7,'final','partial',8,2,NULL),(4,2,NULL,7,'incoming','passed',10,0,NULL),(5,4,NULL,7,'final','passed',10,0,NULL),
      (6,2,NULL,9,'final','passed',10,0,NULL),(7,2,NULL,7,'final','passed',10,0,'2026-10-25');
    INSERT INTO inventory_inbound VALUES (1,1,'production','completed',1,NULL,0),(2,4,'purchase','completed',1,NULL,0),
      (3,1,'production','completed',1,'2026-10-25',0),(4,1,'production','completed',1,NULL,1),
      (5,1,'production','cancelled',1,NULL,0),(6,5,'production','completed',1,NULL,0),(7,1,'production','completed',2,NULL,0);`);
  ScopeGuard.applyListScope.mockImplementation(async (_, policy, options) => {
    const column = { production_plan: 'department_id', production_task: 'manager', quality_inspection: 'inspector_id', inventory_inbound: 'location_id' }[policy];
    const value = { production_plan: 1, production_task: 'A', quality_inspection: 7, inventory_inbound: 1 }[policy];
    return { join: '', where: ` AND ${options.tableAlias}.${column} = ?`, params: [value] };
  });
  pool.query.mockImplementation(async (sql, params) => [fixture.prepare(sql).all(...params)]);
});
afterEach(() => fixture.close());
test('every card uses scoped production, inspection and warehouse facts', async () => {
  const data = await call();
  expect(data.flowStats).toMatchObject({ totalPlans: 4, totalTasks: 3, activePlans: 3, activeTasks: 2, planCompletionRate: 33.33, taskCompletionRate: 50 });
  expect(data.flowStats.plans.paused).toBe(1);
  expect(data.recentPlans.map(plan => plan.code).sort()).toEqual(['PP-1','PP-2','PP-3','PP-4']);
  expect(data.processStats).toMatchObject({ total: 2, completed: 1, completionRate: 50 });
  expect(ScopeGuard.applyListScope.mock.calls.map(([, policy]) => policy)).toEqual(['production_plan','production_task','quality_inspection','inventory_inbound']);
});
test('inspection pass rate uses completed decisions; pending inspections are not failures', async () => {
  expect((await call()).inspectionStats).toMatchObject({ total: 3, passed: 1, pending: 1, decided: 2, passRate: 50 });
});
test('production inbound excludes IQC purchase receipts, archived documents and other scopes', async () => {
  expect((await call()).inboundStats).toMatchObject({ total: 1, completed: 1, completionRate: 100 });
});
test('polling stats apply exactly the same plan and workshop scopes', async () => {
  const data = await call('getProductionBoardStats');
  expect(data.plans).toEqual({ cancelled: 1, completed: 1, inProgress: 1, paused: 1 });
  expect(data.tasks).toEqual({ cancelled: 1, completed: 1, inProgress: 1 });
  expect(ScopeGuard.applyListScope).toHaveBeenCalledTimes(2);
});
