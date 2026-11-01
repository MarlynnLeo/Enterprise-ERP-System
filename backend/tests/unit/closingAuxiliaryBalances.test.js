const { DatabaseSync } = require('node:sqlite');
jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorUserId: async () => 2 }));
const finance = require('../../src/models/finance');
const db = require('../../src/config/db');
const closing = require('../../src/services/business/periodEnd/closingMethods');
const { accountingConfig } = require('../../src/config/accountingConfig');
const {
  normalizeEntryItems,
  assertEntryAuxiliaries,
} = require('../../src/utils/finance/entryDataIntegrity');

let fixture;
let connection;
let nextId;
const dimensions = [
  'department_id',
  'cost_center_id',
  'customer_id',
  'supplier_id',
  'employee_id',
  'employee_source',
  'project_id',
  'project_name',
  'invoice_number',
  'settlement_method',
];
const context = {
  ...closing,
  roundMoney: (value) => Math.round(Number(value) * 100) / 100,
  getCurrentYearProfitAccountId: async () => 99,
  generateTransferEntryNumber: async () => 'PL1',
};

function insertLine(id, accountId, debit, credit, metadata = {}) {
  fixture
    .prepare(
      `INSERT INTO gl_entry_items (entry_id,account_id,debit_amount,credit_amount,${dimensions.join(',')})
    VALUES (${Array(14).fill('?').join(',')})`
    )
    .run(id, accountId, debit, credit, ...dimensions.map((field) => metadata[field] ?? null));
}
function post(accountId, debit, credit, metadata = {}) {
  const id = ++nextId;
  fixture.prepare('INSERT INTO gl_entries VALUES (?,1,1)').run(id);
  insertLine(id, accountId, debit, credit, metadata);
  insertLine(id, 100, credit, debit);
}

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE system_settings (key TEXT,value TEXT);
    CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY,account_code TEXT,account_name TEXT,account_type TEXT,
      parent_id INTEGER,has_department INTEGER,has_project INTEGER,has_employee INTEGER);
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY,period_id INTEGER,is_posted INTEGER);
    CREATE TABLE gl_entry_items (entry_id INTEGER,account_id INTEGER,debit_amount NUMERIC,credit_amount NUMERIC,
      department_id INTEGER,cost_center_id INTEGER,customer_id INTEGER,supplier_id INTEGER,employee_id INTEGER,
      employee_source TEXT,project_id INTEGER,project_name TEXT,invoice_number TEXT,settlement_method TEXT);
    CREATE TABLE departments (id INTEGER PRIMARY KEY,status INTEGER);
    CREATE TABLE hr_employees (id INTEGER PRIMARY KEY,employment_status TEXT);
    INSERT INTO departments VALUES (3,1),(4,1);
    INSERT INTO hr_employees VALUES (7,'active'),(8,'active');
    INSERT INTO gl_accounts VALUES (1,'6001','收入','收入',NULL,1,1,0),
      (2,'5602','费用','费用',NULL,1,1,1),(3,'4001','生产成本','成本',NULL,1,0,0),
      (99,'4103','本年利润','权益',NULL,1,1,0),(100,'1002','银行','资产',NULL,0,0,0);`);
  nextId = 0;
  accountingConfig.clearCache();
  const read = async (sql, params = []) => [
    fixture.prepare(sql.replace(/\s+LOCK IN SHARE MODE/g, '')).all(...params),
  ];
  connection = { execute: read, query: read };
  db.pool.execute = read;
  db.pool.query = read;
  finance.createEntry.mockReset();
  finance.createEntry.mockImplementation(async (_entry, items, conn) => {
    const normalized = normalizeEntryItems(items);
    await assertEntryAuxiliaries(
      conn,
      normalized,
      fixture.prepare('SELECT * FROM gl_accounts').all()
    );
    const id = ++nextId;
    fixture.prepare('INSERT INTO gl_entries VALUES (?,1,1)').run(id);
    for (const item of normalized)
      insertLine(id, item.account_id, item.debit_amount, item.credit_amount, item);
    return nextId;
  });
});
afterEach(() => fixture.close());

test('closing clears each real department, project and employee balance without merging dimensions', async () => {
  const a = { department_id: 3, project_name: '项目A' },
    b = { department_id: 4, project_name: '项目B' };
  post(1, 0, 100, a);
  post(1, 0, 200, b);
  post(2, 40, 0, { ...a, employee_id: 7, employee_source: 'hr' });
  post(2, 70, 0, { ...b, employee_id: 8, employee_source: 'hr' });
  post(3, 80, 0, { department_id: 3 });
  const result = await context.transferProfitAndLoss(
    connection,
    1,
    { period_name: '2026-10', end_date: '2026-10-31' },
    2
  );
  expect(result).toMatchObject({ totalIncome: 300, totalExpense: 110, netProfit: 190 });
  const remaining = fixture
    .prepare(
      `SELECT account_id,department_id,project_name,employee_id,employee_source,
    SUM(debit_amount-credit_amount) balance FROM gl_entry_items WHERE account_id IN (1,2)
    GROUP BY account_id,department_id,project_name,employee_id,employee_source`
    )
    .all();
  expect(remaining.every((row) => row.balance === 0)).toBe(true);
  expect(
    fixture
      .prepare(
        'SELECT SUM(debit_amount-credit_amount) balance FROM gl_entry_items WHERE account_id=3'
      )
      .get().balance
  ).toBe(80);
  const items = finance.createEntry.mock.calls[0][1];
  expect(items.filter((item) => item.account_id === 2)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ ...a, employee_id: 7, employee_source: 'hr', credit_amount: 40 }),
      expect.objectContaining({ ...b, employee_id: 8, employee_source: 'hr', credit_amount: 70 }),
    ])
  );
});

test('equal opposite balances across departments still close when total profit is zero', async () => {
  post(1, 0, 100, { department_id: 3, project_name: '项目A' });
  post(1, 100, 0, { department_id: 4, project_name: '项目B' });
  const result = await context.transferProfitAndLoss(
    connection,
    1,
    { period_name: '2026-10', end_date: '2026-10-31' },
    2
  );
  expect(result).toMatchObject({ totalIncome: 0, totalExpense: 0, netProfit: 0 });
  expect(finance.createEntry).toHaveBeenCalledTimes(1);
  const rows = fixture
    .prepare(
      'SELECT department_id,SUM(debit_amount-credit_amount) balance FROM gl_entry_items WHERE account_id=1 GROUP BY department_id'
    )
    .all();
  expect(rows.map((row) => row.balance)).toEqual([0, 0]);
});

test('missing original required auxiliary stays a blocking error', async () => {
  post(2, 40, 0, { project_name: '无部门', employee_id: 7, employee_source: 'hr' });
  await expect(
    context.transferProfitAndLoss(
      connection,
      1,
      { period_name: '2026-10', end_date: '2026-10-31' },
      2
    )
  ).rejects.toThrow('要求填写部门');
});
