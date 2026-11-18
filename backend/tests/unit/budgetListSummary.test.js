/* global jest, beforeEach, afterEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const budgetModel = require('../../src/models/budget');
const budgetController = require('../../src/controllers/business/finance/budgetController');

let fixture;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const bodyOf = (res) => res.json.mock.calls[0][0];
const addBudget = ({ id, year = 2026, type = '年度预算', status = '执行中', department = 2 }) => {
  fixture
    .prepare(
      `INSERT INTO budgets
    (id, budget_no, budget_name, budget_year, budget_type, department_id, start_date,
      end_date, total_amount, used_amount, status, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, '2026-01-01', '2026-12-31', 100, 999, ?, 1, ?)`
    )
    .run(
      id,
      `BG-${id}`,
      "O'Reilly 项目预算",
      year,
      type,
      department,
      status,
      `2026-10-${String(id).padStart(2, '0')}`
    );
};

beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, real_name TEXT);
    CREATE TABLE budgets (id INTEGER PRIMARY KEY, budget_no TEXT, budget_name TEXT,
      budget_year INTEGER, budget_type TEXT, department_id INTEGER, start_date TEXT,
      end_date TEXT, total_amount NUMERIC, used_amount NUMERIC, status TEXT,
      created_by INTEGER, created_at TEXT);
    CREATE TABLE budget_details (id INTEGER PRIMARY KEY, budget_id INTEGER, account_id INTEGER, department_id INTEGER);
    CREATE TABLE cost_centers (id INTEGER PRIMARY KEY, department_id INTEGER);
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_date TEXT, is_posted INTEGER, document_type TEXT);
    CREATE TABLE gl_entry_items (id INTEGER PRIMARY KEY, entry_id INTEGER, account_id INTEGER,
      debit_amount NUMERIC, credit_amount NUMERIC, cost_center_id INTEGER, department_id INTEGER DEFAULT NULL);
    INSERT INTO departments VALUES (1, '生产部'), (2, '财务部'), (3, '销售部');
    INSERT INTO users VALUES (1, '预算员');
    INSERT INTO cost_centers VALUES (1, 1), (2, 2), (3, 3);
  `);
  for (let id = 1; id <= 21; id += 1) {
    addBudget({
      id,
      status: id % 2 ? '执行中' : '已审批',
      department: id === 21 ? null : id === 19 ? 2 : 1,
    });
    if (id !== 19 && id !== 21)
      fixture.prepare('UPDATE budgets SET budget_name = ? WHERE id = ?').run(`经营预算${id}`, id);
    fixture
      .prepare('INSERT INTO budget_details VALUES (?, ?, ?, ?)')
      .run(id, id, 1000 + id, id === 21 ? 2 : null);
  }
  fixture.exec(`
    INSERT INTO gl_entries VALUES
      (1, '2026-10-01', 1, 'expense'), (21, '2026-10-21', 1, 'expense'),
      (30, '2026-10-01', 1, 'profit_loss_transfer'), (31, '2026-10-01', 1, 'year_end_transfer'),
      (32, '2026-10-01', 0, 'expense'), (33, '2025-12-31', 1, 'expense'), (34, '2026-10-01', 1, 'expense');
    INSERT INTO gl_entry_items (id, entry_id, account_id, debit_amount, credit_amount, cost_center_id) VALUES
      (1, 1, 1001, 40, 10, 1), (21, 21, 1021, 25.5, 5.25, 2),
      (30, 30, 1001, 1000, 0, 1), (31, 31, 1001, 2000, 0, 1),
      (32, 32, 1001, 3000, 0, 1), (33, 33, 1001, 4000, 0, 1), (34, 34, 1001, 5000, 0, 3);
  `);
  db.pool.execute.mockImplementation(async (sql, params) => [fixture.prepare(sql).all(...params)]);
});

afterEach(() => fixture.close());

test('21 budgets retain full totals on both pages and use posted GL amounts instead of cached used_amount', async () => {
  const first = await budgetModel.getBudgets({ limit: 20, offset: 0 });
  const second = await budgetModel.getBudgets({ limit: 20, offset: 20 });
  const firstSummary = await budgetModel.getBudgetsSummary({ limit: 20, offset: 0 });
  const secondSummary = await budgetModel.getBudgetsSummary({ limit: 20, offset: 20 });
  expect(first).toHaveLength(20);
  expect(second.map((row) => row.id)).toEqual([1]);
  expect(first.reduce((sum, row) => sum + Number(row.total_amount), 0)).toBe(2000);
  expect(first.reduce((sum, row) => sum + row.used_amount, 0)).toBe(20.25);
  expect(second[0].used_amount).toBe(30);
  expect(firstSummary).toEqual({
    totalCount: 21,
    executingCount: 11,
    totalAmount: 2100,
    usedAmount: 50.25,
  });
  expect(secondSummary).toEqual(firstSummary);
  expect(await budgetModel.getBudgetsCount()).toBe(21);
});

test('list, count and summary share every filter, including header or detail department without duplicate budgets', async () => {
  addBudget({ id: 22, year: 2025 });
  addBudget({ id: 23, type: '专项预算' });
  addBudget({ id: 24, status: '已审批' });
  addBudget({ id: 25, department: 1 });
  fixture.prepare('INSERT INTO budget_details VALUES (50, 21, 2021, 3)').run();
  const filters = {
    budget_year: 2026,
    budget_type: '年度预算',
    status: 'executing',
    department_id: 2,
    keyword: "O'Reilly",
  };
  const first = await budgetModel.getBudgets({ ...filters, limit: 1, offset: 0 });
  const second = await budgetModel.getBudgets({ ...filters, limit: 1, offset: 1 });
  expect(first.map((row) => row.id)).toEqual([21]);
  expect(second.map((row) => row.id)).toEqual([19]);
  expect(await budgetModel.getBudgetsCount(filters)).toBe(2);
  expect(await budgetModel.getBudgetsSummary({ ...filters, limit: 1, offset: 1 })).toEqual({
    totalCount: 2,
    executingCount: 2,
    totalAmount: 200,
    usedAmount: 20.25,
  });
  const boundFilters = [2026, '年度预算', '执行中', 2, 2, "%O'Reilly%", "%O'Reilly%"];
  for (const [sql, params] of db.pool.execute.mock.calls) {
    expect(sql).not.toContain("O'Reilly");
    expect(params).toEqual(
      sql.includes('AS executing_count') ? ['执行中', 'executing', ...boundFilters] : boundFilters
    );
  }
});

test('no matches return an empty page and zero numeric aggregates', async () => {
  const filters = { keyword: "missing' OR 1=1 --" };
  expect(await budgetModel.getBudgets({ ...filters, limit: 20 })).toEqual([]);
  expect(await budgetModel.getBudgetsCount(filters)).toBe(0);
  expect(await budgetModel.getBudgetsSummary(filters)).toEqual({
    totalCount: 0,
    executingCount: 0,
    totalAmount: 0,
    usedAmount: 0,
  });
});

test('executing count accepts both persisted Chinese status and the normalized status code', async () => {
  fixture.prepare("UPDATE budgets SET status = 'executing' WHERE id = 2").run();
  expect((await budgetModel.getBudgetsSummary()).executingCount).toBe(12);
});

test('HTTP pages expose the exact camel summary next to pagination, with totals independent of page size', async () => {
  const first = response(),
    second = response();
  await budgetController.getBudgets({ query: { page: '1', pageSize: '20' } }, first);
  await budgetController.getBudgets({ query: { page: '2', pageSize: '20' } }, second);
  expect(first.status).toHaveBeenCalledWith(200);
  expect(second.status).toHaveBeenCalledWith(200);
  const firstData = bodyOf(first).data,
    secondData = bodyOf(second).data;
  expect(firstData.list).toHaveLength(20);
  expect(secondData.list).toHaveLength(1);
  expect(secondData).toMatchObject({ total: 21, page: 2, pageSize: 20, totalPages: 2 });
  expect(firstData.summary).toEqual({
    totalCount: 21,
    executingCount: 11,
    totalAmount: 2100,
    usedAmount: 50.25,
  });
  expect(secondData.summary).toEqual(firstData.summary);
  expect(secondData.list[0]).toMatchObject({
    id: 1,
    totalAmount: 100,
    usedAmount: 30,
    remainingAmount: 70,
  });
});

test('HTTP filtering passes the same constraints to the page and full summary', async () => {
  const res = response();
  await budgetController.getBudgets(
    { query: { budget_year: 2026, department_id: 2, keyword: "O'Reilly", pageSize: '1' } },
    res
  );
  expect(bodyOf(res).data).toMatchObject({
    list: [{ id: 21 }],
    total: 2,
    page: 1,
    pageSize: 1,
    summary: { totalCount: 2, executingCount: 2, totalAmount: 200, usedAmount: 20.25 },
  });
});

test('decimal and count strings from MySQL become numeric summary values', async () => {
  db.pool.execute.mockResolvedValueOnce([
    [{ total_count: '2', executing_count: '1', total_amount: '200.10', used_amount: '25.50' }],
  ]);
  expect(await budgetModel.getBudgetsSummary()).toEqual({
    totalCount: 2,
    executingCount: 1,
    totalAmount: 200.1,
    usedAmount: 25.5,
  });
});

test('an aggregate query failure returns an error instead of a successful partial summary', async () => {
  const execute = db.pool.execute.getMockImplementation();
  db.pool.execute.mockImplementation((sql, params) => {
    if (sql.includes('AS executing_count')) throw new Error('aggregate connection failed');
    return execute(sql, params);
  });
  const res = response();
  await budgetController.getBudgets({ query: {} }, res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(bodyOf(res)).toMatchObject({ success: false });
  expect(bodyOf(res)).not.toHaveProperty('data');
});
