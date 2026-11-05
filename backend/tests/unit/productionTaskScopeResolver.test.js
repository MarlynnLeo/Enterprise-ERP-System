/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const ProductionTaskScope = require('../../src/authorization/ProductionTaskScope');
let fixture;
beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, department_id INTEGER, status INTEGER);
    CREATE TABLE roles (id INTEGER PRIMARY KEY, status INTEGER, is_super_admin INTEGER);
    CREATE TABLE user_roles (user_id INTEGER, role_id INTEGER);
    CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT, code TEXT, parent_id INTEGER);
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, manager TEXT, plan_id INTEGER,
      product_id INTEGER, deleted_at TEXT);
    CREATE TABLE production_plans (id INTEGER PRIMARY KEY, department_id INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, production_group_id INTEGER);
    INSERT INTO departments VALUES (5,'生产部','10005',NULL),(25,'车间A','A',5),(26,'车间B','B',5),
      (251,'小组A1','A1',25),(90,'重复车间','D1',5),(91,'重复车间','D2',5),
      (92,'异常部门','BAD',999),(93,'循环1','C1',94),(94,'循环2','C2',93),(10,'财务部','F',NULL);
    INSERT INTO users VALUES (7,25,1),(8,251,1),(9,5,1),(10,10,1),(11,NULL,1),(12,92,1),
      (13,93,1),(14,25,0),(100,25,1);
    INSERT INTO roles VALUES (1,1,0),(2,1,1);
    INSERT INTO user_roles VALUES (7,1),(100,2);
    INSERT INTO production_plans VALUES (1,25,NULL),(2,26,NULL),(3,251,NULL),(4,25,'2026-11-01');
    INSERT INTO materials VALUES (1,25),(2,26);
    INSERT INTO production_tasks VALUES
      (8,'车间A',2,2,NULL),(99,'车间B',1,1,NULL),(10,'个人负责人',1,2,NULL),
      (11,'未分配',2,1,NULL),(12,'未分配',NULL,1,NULL),(13,'重复车间',1,1,NULL),
      (14,'未分配',4,2,NULL),(15,'小组A1',3,1,NULL),(16,'车间A',1,1,'2026-11-01');`);
  pool.query.mockImplementation(async (sql, params = []) => [
    fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, '')).all(...params),
  ]);
});
afterEach(() => fixture.close());

test('current database workshop overrides forged request department and super-admin fields', async () => {
  const req = { user: { id: 7, department_id: 26, is_super_admin: 1 }, authzScope: { type: 1 } };
  expect(await ProductionTaskScope.assertAccess(pool, req, 99)).toBe(false);
  expect(await ProductionTaskScope.assertAccess(pool, req, 8)).toBe(true);
});

test('list and detail apply identical manager, plan, product fallback and ambiguity rules', async () => {
  const req = { user: { id: 7 } };
  const clause = await ProductionTaskScope.buildRequestClause(req, { tableAlias: 'pt' });
  const [rows] = await pool.query(
    `SELECT pt.id FROM production_tasks pt
    WHERE pt.deleted_at IS NULL${clause.where} ORDER BY pt.id`,
    clause.params
  );
  expect(rows.map((row) => row.id)).toEqual([8, 10, 12]);
  for (const id of [8, 99, 10, 11, 12, 13, 14, 15, 16]) {
    expect(await ProductionTaskScope.assertAccess(pool, req, id)).toBe([8, 10, 12].includes(id));
  }
});

test('production subgroups see their exact current department and do not inherit their parent workshop', async () => {
  const req = { user: { id: 8 } };
  expect(await ProductionTaskScope.assertAccess(pool, req, 8)).toBe(false);
  expect(await ProductionTaskScope.assertAccess(pool, req, 15)).toBe(true);
});

test('mutation rechecks explicitly use a locking current read instead of a snapshot SELECT', async () => {
  const req = { user: { id: 7 } };
  expect(await ProductionTaskScope.assertAccess(pool, req, 8, { lock: true })).toBe(true);
  const taskQuery = pool.query.mock.calls.find(([sql]) =>
    /SELECT pt.id FROM production_tasks/.test(sql)
  );
  expect(taskQuery[0]).toMatch(/LIMIT 1 FOR UPDATE$/);
  expect(taskQuery[0]).toContain('task_scope_department.name = TRIM(pt.manager)');
  expect(taskQuery[1]).toEqual([8, 25]);
});

test.each([9, 10, 11, 100])(
  'documented management/shared/super-admin account %i retains unrestricted scope',
  async (id) => {
    const clause = await ProductionTaskScope.buildRequestClause({ user: { id } });
    expect(clause).toEqual({ join: '', where: '', params: [] });
  }
);

test.each([12, 13, 14, 999])(
  'broken hierarchy, cycle, inactive or missing user %i fails closed',
  async (id) => {
    const req = { user: { id } };
    expect(await ProductionTaskScope.buildRequestClause(req)).toEqual({
      join: '',
      where: ' AND 1 = 0',
      params: [],
    });
    expect(await ProductionTaskScope.assertAccess(pool, req, 8)).toBe(false);
  }
);
