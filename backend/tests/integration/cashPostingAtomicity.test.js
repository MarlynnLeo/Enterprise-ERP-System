jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: { loadFromDatabase: jest.fn(), getAccountCode: (key) => key },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAccess: jest.fn().mockResolvedValue(true),
  stampOwner: (req) => ({ created_by: req.user.id }),
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generateExpensePaymentCode: jest.fn().mockResolvedValue('EXP-PAY-31') },
}));

const mysql = require('mysql2/promise');
const express = require('express');
const request = require('supertest');
const config = require('../../knexfile').test;
const db = require('../../src/config/db');
const BankTransaction = require('../../src/models/cash/Transaction');
const CashTransaction = require('../../src/models/cash/CashTransaction');
const FundTransfer = require('../../src/models/cash/Transfer');
const bankController = require('../../src/controllers/business/finance/cash/bankTransactionController');
const cashController = require('../../src/controllers/business/finance/cash/cashTransactionController');
const reconciliationController = require('../../src/controllers/business/finance/cash/reconciliationController');
const expenseController = require('../../src/controllers/business/finance/expenseController');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const SalaryService = require('../../src/services/business/hr/salaryService');
const EquipmentLifecycle = require('../../src/services/business/EquipmentRecordLifecycleService');

const nativePool = mysql.createPool({
  ...config.connection,
  connectionLimit: 3,
  dateStrings: true,
});
const tables = [
  'bank_accounts',
  'bank_transactions',
  'cash_transactions',
  'fund_transfer_requests',
  'gl_periods',
  'gl_accounts',
  'gl_entries',
  'gl_entry_items',
  'coding_sequences',
  'document_links',
  'sys_failed_jobs',
  'users',
  'ar_invoices',
  'ap_invoices',
  'expenses',
  'expense_categories',
  'budgets',
  'budget_details',
  'budget_execution',
  'cost_centers',
  'hr_employees',
  'hr_salary_records',
  'equipment',
  'equipment_maintenance',
  'audit_logs',
];
const prefix = `audit_cash_${process.pid}_${Date.now()}_`;
const names = Object.fromEntries(tables.map((table) => [table, prefix + table]));
const trigger = `${prefix}reject_link`;
const tablePattern = new RegExp(`\\b(${tables.join('|')})\\b`, 'g');
const remap = (sql) => sql.replace(tablePattern, (table) => names[table]);
let acquired;

async function openConnection() {
  const connection = await nativePool.getConnection();
  const adapter = {
    execute: jest.fn((sql, bindings) => connection.execute(remap(sql), bindings)),
    query: jest.fn((sql, bindings) => connection.query(remap(sql), bindings)),
    beginTransaction: jest.fn(() => connection.beginTransaction()),
    commit: jest.fn(() => connection.commit()),
    rollback: jest.fn(() => connection.rollback()),
    release: jest.fn(() => connection.release()),
  };
  acquired.push(adapter);
  return adapter;
}

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.user = { id: req.get('x-test-actor') === 'author' ? 7 : 8 };
  next();
});
app.post('/bank-transactions', bankController.createBankTransaction);
app.put('/bank-transactions/:id', bankController.updateBankTransaction);
app.post('/bank-transactions/transfer', bankController.transferFunds);
app.post('/bank-transactions/transfers/:id/approve', bankController.approveFundTransfer);
app.post('/bank-transactions/transfers/:id/reject', bankController.rejectFundTransfer);
app.post('/bank-transactions/:id/audit', reconciliationController.auditTransaction);
app.post('/cash-transactions/:id/approve', cashController.approveCashTransaction);
app.post('/expenses/:id/pay', expenseController.payExpense);

const endpoints = [
  { label: 'bank create', method: 'post', path: '/bank-transactions', table: 'bank_transactions' },
  {
    label: 'bank update',
    method: 'put',
    path: '/bank-transactions/11',
    table: 'bank_transactions',
  },
  {
    label: 'fund transfer',
    method: 'post',
    path: '/bank-transactions/transfer',
    table: 'fund_transfer_requests',
  },
];
const body = {
  transactionNumber: 'INPUT-1',
  bankAccountId: 2,
  fromAccountId: 2,
  toAccountId: 3,
  transactionType: '存款',
  transactionDate: '2026-11-04',
  amount: '10.01',
  description: '现金边界审计',
};
const write = (endpoint, changes = {}) =>
  request(app)
    [endpoint.method](endpoint.path)
    .send({ ...body, ...changes });

async function snapshot() {
  const [banks, journals, transfers, entries, lines, links, expenses, failedJobs] =
    await Promise.all([
      nativePool.query('SELECT id, current_balance FROM ?? ORDER BY id', [names.bank_accounts]),
      nativePool.query(
        'SELECT id, bank_account_id, transaction_date, amount, status, gl_entry_id FROM ?? ORDER BY id',
        [names.bank_transactions]
      ),
      nativePool.query('SELECT id, amount, transaction_date, status FROM ?? ORDER BY id', [
        names.fund_transfer_requests,
      ]),
      nativePool.query('SELECT id FROM ?? ORDER BY id', [names.gl_entries]),
      nativePool.query('SELECT id FROM ?? ORDER BY id', [names.gl_entry_items]),
      nativePool.query('SELECT id FROM ?? ORDER BY id', [names.document_links]),
      nativePool.query(
        'SELECT id, status, paid_at, payment_bank_account_id, payment_transaction_id FROM ?? ORDER BY id',
        [names.expenses]
      ),
      nativePool.query('SELECT id FROM ?? ORDER BY id', [names.sys_failed_jobs]),
    ]);
  return [
    banks[0],
    journals[0],
    transfers[0],
    entries[0],
    lines[0],
    links[0],
    expenses[0],
    failedJobs[0],
  ];
}

beforeAll(async () => {
  if (!/(test|uat)/i.test(config.connection.database || ''))
    throw new Error('Cash posting fixtures require an isolated test database');
  for (const table of tables)
    await nativePool.query('CREATE TABLE ?? LIKE ??', [names[table], table]);
});

beforeEach(async () => {
  jest.clearAllMocks();
  acquired = [];
  db.pool.getConnection.mockImplementation(openConnection);
  db.pool.execute.mockImplementation((sql, bindings) => nativePool.execute(remap(sql), bindings));
  db.pool.query.mockImplementation((sql, bindings) => nativePool.query(remap(sql), bindings));
  ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
  for (const table of [...tables].reverse())
    await nativePool.query('DELETE FROM ??', [names[table]]);
  await nativePool.query(
    "INSERT INTO ?? (id, username, password, real_name, status) VALUES (7, 'cash_author', 'fixture', '制单员', 1), (8, 'cash_reviewer', 'fixture', '审核员', 1)",
    [names.users]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, account_name, account_number, bank_name, currency_code, current_balance, opening_balance, is_active, created_by) VALUES (2, '来源账户', 'AUD-CASH-2', '审计银行', 'CNY', 500, 500, 1, 7), (3, '目标账户', 'AUD-CASH-3', '审计银行', 'CNY', 500, 500, 1, 7)",
    [names.bank_accounts]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, period_name, fiscal_year, start_date, end_date, is_closed, is_locked) VALUES (1, '2026-11 audit', 2026, '2026-11-01', '2026-11-30', 0, 0)",
    [names.gl_periods]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, account_code, account_name, account_type, is_debit, is_active, currency_code, has_customer, has_supplier, has_employee, has_department, has_project) VALUES (101, 'CASH', '现金', '资产', 1, 1, 'CNY', 0, 0, 0, 0, 0), (102, 'BANK_DEPOSIT', '银行存款', '资产', 1, 1, 'CNY', 0, 0, 0, 0, 0), (103, 'OTHER_REVENUE', '其他收入', '收入', 0, 1, 'CNY', 0, 0, 0, 0, 0), (104, 'ADMIN_EXPENSE', '管理费用', '费用', 1, 1, 'CNY', 0, 0, 0, 0, 0)",
    [names.gl_accounts]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, transaction_number, bank_account_id, transaction_date, transaction_type, amount, status, created_by, is_reconciled) VALUES (11, 'BANK-11', 2, '2026-11-04', '存款', 1.01, 'draft', 7, 0)",
    [names.bank_transactions]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, transaction_number, transaction_date, transaction_type, amount, category, description, status, created_by, voucher_metadata) VALUES (21, 'CASH-21', '2026-11-04', 'income', 1.01, 'other_income', '现金审计', 'draft', 7, '{}')",
    [names.cash_transactions]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, name, code, gl_account_code) VALUES (41, '审计费用', 'AUDIT-EXPENSE', 'ADMIN_EXPENSE')",
    [names.expense_categories]
  );
  await nativePool.query(
    "INSERT INTO ?? (id, expense_number, category_id, title, amount, expense_date, status, created_by, approved_by) VALUES (31, 'EXP-31', 41, '费用付款审计', 1.01, '2026-11-04', 'approved', 7, 8)",
    [names.expenses]
  );
});

afterEach(async () => {
  await nativePool.query('DROP TRIGGER IF EXISTS ??', [trigger]);
});

afterAll(async () => {
  try {
    await nativePool.query('DROP TRIGGER IF EXISTS ??', [trigger]);
    for (const table of [...tables].reverse())
      await nativePool.query('DROP TABLE IF EXISTS ??', [names[table]]);
  } finally {
    await nativePool.end();
  }
});

describe.each([endpoints[0], endpoints[1]])('$label stores accepted aliases in the real bank ENUM', (endpoint) => {
  test.each([
    ['income', '存款'], ['deposit', '存款'], ['收入', '存款'],
    ['expense', '取款'], ['withdrawal', '取款'], ['支出', '取款'],
    ['transfer_in', '转入'], ['transfer_out', '转出'], ['interest', '利息'], ['fee', '费用'],
  ])('%s is saved and returned as %s', async (input, expected) => {
    const response = await write(endpoint, { transactionType: input });
    expect(response.status).toBe(endpoint.method === 'put' ? 200 : 201);
    const [[journal]] = await nativePool.query(
      `SELECT transaction_type, status FROM ?? WHERE ${endpoint.method === 'put' ? 'id=?' : 'transaction_number=?'}`,
      [names.bank_transactions, endpoint.method === 'put' ? 11 : 'INPUT-1']
    );
    expect(journal).toEqual({ transaction_type: expected, status: 'draft' });
    const savedResponse = response.body.data.data || response.body.data;
    expect(savedResponse.transactionType).toBe(expected);
  });

  test.each(['unknown', 'transfer', 'other', true, { type: 'income' }])(
    'unsupported or directionless type %p is a business 400 without writes', async (transactionType) => {
      const before = await snapshot();
      const response = await write(endpoint, { transactionType });
      expect(response.status).toBe(400);
      expect(await snapshot()).toEqual(before);
    }
  );
});

test('a second salary segregation failure rolls back the first real posted voucher and the whole batch can then commit once', async () => {
  await nativePool.query(
    "INSERT INTO ?? (id, account_code, account_name, account_type, is_debit, is_active, currency_code, has_customer, has_supplier, has_employee, has_department, has_project) VALUES (105, 'EMPLOYEE_PAYABLE', '应付薪酬', '负债', 0, 1, 'CNY', 0, 0, 1, 0, 0)",
    [names.gl_accounts]
  );
  await nativePool.query(
    "INSERT INTO ?? (id,employee_no,name,employment_status) VALUES (51,'AUD-SAL-51','测试员工甲','active'),(52,'AUD-SAL-52','测试员工乙','active')",
    [names.hr_employees]
  );
  await nativePool.query(
    "INSERT INTO ?? (id,employee_id,period,gross_salary,status,calculated_by) VALUES (71,51,'2026-11',1.01,'draft',7),(72,52,'2026-11',2.02,'draft',8)",
    [names.hr_salary_records]
  );
  const salarySnapshot = async () => (await nativePool.query(
    'SELECT id,status,gl_entry_id,approved_by,approved_at FROM ?? ORDER BY id', [names.hr_salary_records]
  ))[0];
  const before = await salarySnapshot();
  await expect(SalaryService.batchConfirmAndPost('2026-11', 8)).rejects.toThrow('核算人与财务确认人必须分离');
  expect(await salarySnapshot()).toEqual(before);
  const [[rolledBack]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [names.gl_entries]);
  expect(Number(rolledBack.count)).toBe(0);
  expect(acquired.some(connection => [...connection.query.mock.calls, ...connection.execute.mock.calls]
    .some(([sql]) => /INSERT\s+INTO\s+gl_entries\b/i.test(sql)))).toBe(true);
  expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
  expect(acquired[0].commit).not.toHaveBeenCalled();
  await nativePool.query('UPDATE ?? SET calculated_by=7 WHERE id=72', [names.hr_salary_records]);
  const result = await SalaryService.batchConfirmAndPost('2026-11', 8);
  expect(result.results.map(row => row.salaryId)).toEqual([71, 72]);
  expect(result.count).toBe(2);
  expect((await salarySnapshot()).every(row => row.status === 'approved' && row.approved_by === 8 && row.gl_entry_id)).toBe(true);
  const [entries] = await nativePool.query('SELECT document_number,is_posted,status,created_by FROM ?? ORDER BY document_number', [names.gl_entries]);
  expect(entries).toEqual([
    { document_number: 'SAL-71', is_posted: 1, status: 'posted', created_by: 8 },
    { document_number: 'SAL-72', is_posted: 1, status: 'posted', created_by: 8 },
  ]);
  expect(await SalaryService.batchConfirmAndPost('2026-11',8)).toEqual({ count: 0, results: [] });
  const [[replayed]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [names.gl_entries]);
  expect(Number(replayed.count)).toBe(2);
});

test('equipment start rejects an earlier next maintenance day and a valid transition commits with an audit in real MySQL', async () => {
  await nativePool.query("INSERT INTO ?? (id,code,name,status) VALUES (61,'AUD-EQ-61','测试设备','normal')", [names.equipment]);
  await nativePool.query(
    "INSERT INTO ?? (id,equipment_id,maintenance_type,maintenance_date,status) VALUES (81,61,'routine','2026-11-04','pending')",
    [names.equipment_maintenance]
  );
  const req = { user: { id: 8, username: 'cash_reviewer' }, method: 'PUT', originalUrl: '/api/equipment/maintenance/81', headers: {} };
  const execute = async body => {
    const connection = await openConnection();
    try {
      await connection.beginTransaction();
      const result = await EquipmentLifecycle.updateRecord(connection, 'maintenance', 81, body, req);
      await connection.commit();
      return result;
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
  };
  const start = { status: 'in_progress', expected_status: 'pending', maintenance_staff: '测试维修员', next_maintenance_date: '2026-11-03' };
  await expect(execute(start)).rejects.toMatchObject({ httpStatus: 400, errorCode: 'VALIDATION_ERROR' });
  const [[unchanged]] = await nativePool.query('SELECT status,next_maintenance_date FROM ?? WHERE id=81', [names.equipment_maintenance]);
  expect(unchanged).toEqual({ status: 'pending', next_maintenance_date: null });
  const [[noAudit]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [names.audit_logs]);
  expect(Number(noAudit.count)).toBe(0);
  const result = await execute({ ...start, next_maintenance_date: '2026-11-05' });
  expect(result.status).toBe('in_progress');
  const [[record]] = await nativePool.query('SELECT status,next_maintenance_date FROM ?? WHERE id=81', [names.equipment_maintenance]);
  expect(record).toEqual({ status: 'in_progress', next_maintenance_date: '2026-11-05' });
  const [[audit]] = await nativePool.query('SELECT user_id,entity_type,entity_id FROM ??', [names.audit_logs]);
  expect(audit).toEqual({ user_id: 8, entity_type: 'equipment_maintenance', entity_id: '81' });
  await expect(execute({ ...start, next_maintenance_date: '2026-11-05' })).rejects.toMatchObject({ httpStatus: 409, errorCode: 'CONFLICT' });
});

describe.each(endpoints)('$label validates raw HTTP values through its real model', (endpoint) => {
  test.each(['1junk', true, [1], { amount: 1 }, '0x10', '0.004', '1e1000'])(
    'amount %p returns 400 and cannot write a truncated receipt',
    async (amount) => {
      const before = await snapshot();
      const response = await write(endpoint, { amount });
      expect(response.status).toBe(400);
      expect(await snapshot()).toEqual(before);
      expect(acquired).toHaveLength(1);
      expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
      expect(acquired[0].commit).not.toHaveBeenCalled();
    }
  );

  test.each(['2026-11-04junk', ['2026-11-04'], true, '2026-02-30'])(
    'date %p returns 400 without changing journals or balances',
    async (transactionDate) => {
      const before = await snapshot();
      expect((await write(endpoint, { transactionDate })).status).toBe(400);
      expect(await snapshot()).toEqual(before);
      expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
      expect(acquired[0].commit).not.toHaveBeenCalled();
    }
  );

  test.each([
    ['0.014999999999999999999', '0.01'],
    ['1.005000000000000000001', '1.01'],
  ])('persists original decimal %s as exactly %s', async (amount, expected) => {
    const response = await write(endpoint, { amount });
    expect(response.status).toBe(endpoint.method === 'put' ? 200 : 201);
    const [stored] = await nativePool.query(
      `SELECT amount FROM ?? WHERE ${endpoint.method === 'put' ? 'id = ?' : 'transaction_number = ?'}`,
      [names[endpoint.table], endpoint.method === 'put' ? 11 : 'INPUT-1']
    );
    expect(stored[0].amount).toBe(expected);
    expect(acquired[0].commit).toHaveBeenCalledTimes(1);
    expect(acquired[0].rollback).not.toHaveBeenCalled();
  });
});

const identifierCases = [
  [endpoints[0], 'bankAccountId'],
  [endpoints[1], 'bankAccountId'],
  [endpoints[2], 'fromAccountId'],
  [endpoints[2], 'toAccountId'],
].flatMap(([endpoint, field]) =>
  ['2junk', true, [2], { id: 2 }, '9007199254740993'].map((value) => ({ endpoint, field, value }))
);

test.each(identifierCases)(
  '$endpoint.label rejects $field $value before acquiring a write connection',
  async ({ endpoint, field, value }) => {
    const before = await snapshot();
    expect((await write(endpoint, { [field]: value })).status).toBe(400);
    expect(await snapshot()).toEqual(before);
    expect(acquired).toHaveLength(0);
  }
);

test('scope denial still returns 403 and cannot reach model writes', async () => {
  ScopeGuard.denyUnlessAccess.mockImplementationOnce(async (res) => {
    ResponseHandler.error(res, '无权修改银行交易', 'FORBIDDEN', 403);
    return false;
  });
  const before = await snapshot();
  expect((await write(endpoints[1])).status).toBe(403);
  expect(await snapshot()).toEqual(before);
  expect(acquired).toHaveLength(0);
});

test('bank creation stays draft despite a posted status and supplied voucher overrides', async () => {
  const response = await write(endpoints[0], {
    status: 'approved',
    glEntry: { periodId: 999, bankGlAccountId: 999, createdBy: 999 },
  });
  expect(response.status).toBe(201);
  const [[journal]] = await nativePool.query(
    'SELECT status, gl_entry_id FROM ?? WHERE transaction_number = ?',
    [names.bank_transactions, 'INPUT-1']
  );
  expect(journal).toEqual({ status: 'draft', gl_entry_id: null });
  const [[bank]] = await nativePool.query('SELECT current_balance FROM ?? WHERE id = 2', [
    names.bank_accounts,
  ]);
  expect(bank.current_balance).toBe('500.00');
  const [[entries]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [
    names.gl_entries,
  ]);
  expect(entries.count).toBe(0);
});

const postingCases = [
  {
    label: 'bank',
    id: 11,
    table: 'bank_transactions',
    path: '/bank-transactions/11/audit',
    submit: () => BankTransaction.submitForAudit(11),
    sourceType: 'bank_transaction',
  },
  {
    label: 'cash',
    id: 21,
    table: 'cash_transactions',
    path: '/cash-transactions/21/approve',
    submit: () => CashTransaction.submitForAudit(21, 7),
    sourceType: 'cash_transaction',
  },
];

describe.each(postingCases)('$label posting is atomic against real MySQL', (journal) => {
  test('a rejected required relation returns 500 and rolls back the voucher, lines, balance, and approval', async () => {
    await journal.submit();
    acquired = [];
    const before = await snapshot();
    await nativePool.query(
      "CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture rejected required voucher relation'",
      [trigger, names.document_links]
    );
    const response = await request(app).post(journal.path).send({ status: 'approved' });
    expect(response.status).toBe(500);
    expect(await snapshot()).toEqual(before);
    const [[stored]] = await nativePool.query('SELECT status, gl_entry_id FROM ?? WHERE id = ?', [
      names[journal.table],
      journal.id,
    ]);
    expect(stored).toEqual({ status: 'pending', gl_entry_id: null });
    expect(
      acquired[0].query.mock.calls.some(([sql]) => sql.includes('INSERT INTO gl_entry_items'))
    ).toBe(true);
    expect(
      acquired[0].query.mock.calls.some(([sql]) =>
        sql.includes('INSERT IGNORE INTO document_links')
      )
    ).toBe(true);
    expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
    expect(acquired[0].commit).not.toHaveBeenCalled();
  });

  test('approval commits a posted voucher and typed relation together and cannot post twice', async () => {
    await journal.submit();
    acquired = [];
    const response = await request(app).post(journal.path).send({ status: 'approved' });
    expect(response.status).toBe(200);
    const [[stored]] = await nativePool.query('SELECT status, gl_entry_id FROM ?? WHERE id = ?', [
      names[journal.table],
      journal.id,
    ]);
    expect(stored.status).toBe('approved');
    const [[entry]] = await nativePool.query(
      'SELECT id, is_posted, status, created_by FROM ?? WHERE id = ?',
      [names.gl_entries, stored.gl_entry_id]
    );
    expect(entry).toMatchObject({ is_posted: 1, status: 'posted', created_by: 8 });
    const [lines] = await nativePool.query(
      'SELECT debit_amount, credit_amount FROM ?? WHERE entry_id = ? ORDER BY line_number',
      [names.gl_entry_items, stored.gl_entry_id]
    );
    expect(lines).toEqual([
      { debit_amount: '1.01', credit_amount: '0.00' },
      { debit_amount: '0.00', credit_amount: '1.01' },
    ]);
    const [links] = await nativePool.query(
      'SELECT source_type, source_id, target_type, target_id FROM ??',
      [names.document_links]
    );
    expect(links).toEqual([
      {
        source_type: journal.sourceType,
        source_id: journal.id,
        target_type: 'finance_voucher',
        target_id: stored.gl_entry_id,
      },
    ]);
    const beforeRetry = await snapshot();
    expect((await request(app).post(journal.path).send({ status: 'approved' })).status).toBe(400);
    expect(await snapshot()).toEqual(beforeRetry);
  });
});

const createTransfer = () =>
  FundTransfer.transferFunds({
    transaction_number: 'AUDIT-TRANSFER',
    from_account_id: 2,
    to_account_id: 3,
    amount: '1.01',
    transaction_date: '2026-11-04',
    created_by: 7,
  });

describe('fund transfer approval HTTP errors preserve the transaction contract', () => {
  test.each(['approve', 'reject'])(
    '%s rejects a tailed request ID before reading a different numeric document',
    async (action) => {
      const transfer = await createTransfer();
      acquired = [];
      const before = await snapshot();
      const response = await request(app)
        .post(`/bank-transactions/transfers/${transfer.id}junk/${action}`)
        .send({ reason: '审计核对' });
      expect(response.status).toBe(400);
      expect(await snapshot()).toEqual(before);
      expect(acquired).toHaveLength(0);
    }
  );

  test('self-approval remains a business 400 and leaves the request pending', async () => {
    const transfer = await createTransfer();
    const before = await snapshot();
    const response = await request(app)
      .post(`/bank-transactions/transfers/${transfer.id}/approve`)
      .set('x-test-actor', 'author')
      .send({});
    expect(response.status).toBe(400);
    expect(await snapshot()).toEqual(before);
  });

  test('required relation SQL failure is a 500 and cannot leave balances, journals, vouchers, or phantom compensation', async () => {
    const transfer = await createTransfer();
    acquired = [];
    const before = await snapshot();
    await nativePool.query(
      "CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture rejected required voucher relation'",
      [trigger, names.document_links]
    );
    const response = await request(app)
      .post(`/bank-transactions/transfers/${transfer.id}/approve`)
      .send({});
    expect(response.status).toBe(500);
    expect(await snapshot()).toEqual(before);
    const [[compensation]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [
      names.sys_failed_jobs,
    ]);
    expect(compensation.count).toBe(0);
    expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
    expect(acquired[0].commit).not.toHaveBeenCalled();
  });

  test('separated approval commits both journals, conserved balances, voucher, and links', async () => {
    const transfer = await createTransfer();
    acquired = [];
    const response = await request(app)
      .post(`/bank-transactions/transfers/${transfer.id}/approve`)
      .send({});
    expect(response.status).toBe(200);
    const [[stored]] = await nativePool.query(
      'SELECT status, from_transaction_id, to_transaction_id, gl_entry_id FROM ?? WHERE id = ?',
      [names.fund_transfer_requests, transfer.id]
    );
    expect(stored.status).toBe('approved');
    const [journals] = await nativePool.query(
      'SELECT id, status, gl_entry_id FROM ?? WHERE id IN (?, ?) ORDER BY id',
      [names.bank_transactions, stored.from_transaction_id, stored.to_transaction_id]
    );
    expect(journals).toHaveLength(2);
    expect(
      journals.every(
        (journal) => journal.status === 'approved' && journal.gl_entry_id === stored.gl_entry_id
      )
    ).toBe(true);
    const [balances] = await nativePool.query('SELECT current_balance FROM ?? ORDER BY id', [
      names.bank_accounts,
    ]);
    expect(balances).toEqual([{ current_balance: '498.99' }, { current_balance: '501.01' }]);
    const [[entry]] = await nativePool.query('SELECT is_posted, status FROM ?? WHERE id = ?', [
      names.gl_entries,
      stored.gl_entry_id,
    ]);
    expect(entry).toEqual({ is_posted: 1, status: 'posted' });
    const [[links]] = await nativePool.query('SELECT COUNT(*) AS count FROM ??', [
      names.document_links,
    ]);
    expect(links.count).toBeGreaterThan(0);
    expect(acquired[0].commit).toHaveBeenCalledTimes(1);
    expect(acquired[0].rollback).not.toHaveBeenCalled();
  });
});

const expensePayment = (changes = {}, id = 31) =>
  request(app)
    .post(`/expenses/${id}/pay`)
    .send({ bankAccountId: 2, paymentDate: '2026-11-04', ...changes });

describe('expense payment HTTP posting is atomic against real MySQL', () => {
  test.each([
    ['expense', 'bank_transaction', 1],
    ['expense', 'finance_voucher', 2],
    ['bank_transaction', 'finance_voucher', 3],
  ])(
    'SQL refusal at %s -> %s returns 500 and rolls back every prior payment step',
    async (sourceType, targetType, attemptedLinks) => {
      const before = await snapshot();
      await nativePool.query(
        `CREATE TRIGGER ?? BEFORE INSERT ON ?? FOR EACH ROW
         BEGIN
           IF NEW.source_type = ? AND NEW.target_type = ? THEN
             SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture rejected required expense relation';
           END IF;
         END`,
        [trigger, names.document_links, sourceType, targetType]
      );
      const response = await expensePayment();
      expect(response.status).toBe(500);
      expect(response.body.errorCode).toBe('SERVER_ERROR');
      expect(await snapshot()).toEqual(before);
      expect(
        acquired[0].execute.mock.calls.some(([sql]) => sql.includes('INSERT INTO gl_entries'))
      ).toBe(true);
      expect(
        acquired[0].query.mock.calls.some(([sql]) => sql.includes('INSERT INTO gl_entry_items'))
      ).toBe(true);
      expect(
        acquired[0].query.mock.calls.filter(([sql]) =>
          sql.includes('INSERT IGNORE INTO document_links')
        )
      ).toHaveLength(attemptedLinks);
      expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
      expect(acquired[0].commit).not.toHaveBeenCalled();
    }
  );

  test('payment commits matching expense, bank, voucher, and relations and a retry cannot pay twice', async () => {
    const response = await expensePayment();
    expect(response.status).toBe(200);
    const [[expense]] = await nativePool.query(
      'SELECT status, paid_at, payment_bank_account_id, payment_transaction_id FROM ?? WHERE id = 31',
      [names.expenses]
    );
    expect(expense).toMatchObject({
      status: 'paid',
      paid_at: '2026-11-04 00:00:00',
      payment_bank_account_id: 2,
    });
    const [[journal]] = await nativePool.query(
      'SELECT id, transaction_number, amount, status, gl_entry_id FROM ?? WHERE id = ?',
      [names.bank_transactions, expense.payment_transaction_id]
    );
    expect(journal).toMatchObject({
      transaction_number: 'EXP-PAY-31',
      amount: '1.01',
      status: 'approved',
    });
    const [[entry]] = await nativePool.query(
      'SELECT id, entry_number, is_posted, status, created_by FROM ?? WHERE id = ?',
      [names.gl_entries, journal.gl_entry_id]
    );
    expect(entry).toMatchObject({ is_posted: 1, status: 'posted', created_by: 8 });
    const [lines] = await nativePool.query(
      'SELECT account_id, debit_amount, credit_amount FROM ?? WHERE entry_id = ? ORDER BY line_number',
      [names.gl_entry_items, entry.id]
    );
    expect(lines).toEqual([
      { account_id: 104, debit_amount: '1.01', credit_amount: '0.00' },
      { account_id: 102, debit_amount: '0.00', credit_amount: '1.01' },
    ]);
    const [links] = await nativePool.query(
      'SELECT source_type, source_id, target_type, target_id, target_code FROM ?? ORDER BY id',
      [names.document_links]
    );
    expect(links).toEqual([
      {
        source_type: 'expense',
        source_id: 31,
        target_type: 'bank_transaction',
        target_id: journal.id,
        target_code: 'EXP-PAY-31',
      },
      {
        source_type: 'expense',
        source_id: 31,
        target_type: 'finance_voucher',
        target_id: entry.id,
        target_code: entry.entry_number,
      },
      {
        source_type: 'bank_transaction',
        source_id: journal.id,
        target_type: 'finance_voucher',
        target_id: entry.id,
        target_code: entry.entry_number,
      },
    ]);
    const [[bank]] = await nativePool.query('SELECT current_balance FROM ?? WHERE id = 2', [
      names.bank_accounts,
    ]);
    expect(bank.current_balance).toBe('498.99');
    expect(acquired[0].commit).toHaveBeenCalledTimes(1);
    expect(acquired[0].rollback).not.toHaveBeenCalled();

    const beforeRetry = await snapshot();
    acquired = [];
    const retry = await expensePayment();
    expect(retry.status).toBe(200);
    expect(retry.body.data.reused).toBe(true);
    expect(await snapshot()).toEqual(beforeRetry);
    expect(
      acquired[0].execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/.test(sql))
    ).toBe(false);
  });

  test.each(['2junk', true, [2], { id: 2 }, '9007199254740993'])(
    'malformed bank ID %p returns 400 before the write connection',
    async (bankAccountId) => {
      const before = await snapshot();
      expect((await expensePayment({ bankAccountId })).status).toBe(400);
      expect(await snapshot()).toEqual(before);
      expect(acquired).toHaveLength(0);
    }
  );

  test('a tailed expense ID cannot read or pay another numeric expense', async () => {
    const before = await snapshot();
    expect((await expensePayment({}, '31junk')).status).toBe(400);
    expect(await snapshot()).toEqual(before);
    expect(acquired).toHaveLength(0);
    expect(ScopeGuard.denyUnlessAccess).not.toHaveBeenCalled();
  });

  test.each(['2026-11-04junk', ['2026-11-04'], true, '2026-02-30'])(
    'invalid payment date %p returns 400 without financial writes',
    async (paymentDate) => {
      const before = await snapshot();
      expect((await expensePayment({ paymentDate })).status).toBe(400);
      expect(await snapshot()).toEqual(before);
      expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
      expect(acquired[0].commit).not.toHaveBeenCalled();
    }
  );

  test.each([
    ['missing expense', 'DELETE FROM ?? WHERE id = 31', 'expenses'],
    ['unapproved expense', "UPDATE ?? SET status = 'pending' WHERE id = 31", 'expenses'],
    ['inactive bank', 'UPDATE ?? SET is_active = 0 WHERE id = 2', 'bank_accounts'],
    ['foreign bank', "UPDATE ?? SET currency_code = 'USD' WHERE id = 2", 'bank_accounts'],
    [
      'insufficient bank balance',
      'UPDATE ?? SET current_balance = 0 WHERE id = 2',
      'bank_accounts',
    ],
    ['missing expense GL account', 'UPDATE ?? SET is_active = 0 WHERE id = 104', 'gl_accounts'],
    ['missing period', 'DELETE FROM ?? WHERE id = 1', 'gl_periods'],
  ])('%s remains a business 400 after the shared error handler', async (_label, sql, table) => {
    await nativePool.query(sql, [names[table]]);
    const before = await snapshot();
    const response = await expensePayment();
    expect(response.status).toBe(400);
    expect(response.body.errorCode).toBe('BUSINESS_ERROR');
    expect(await snapshot()).toEqual(before);
    expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
    expect(acquired[0].commit).not.toHaveBeenCalled();
  });

  test('a budget refusal returns its business reason and rolls back the payment', async () => {
    await nativePool.query(
      "INSERT INTO ?? (id, budget_no, budget_name, budget_year, start_date, end_date, total_amount, remaining_amount, status) VALUES (51, 'AUDIT-BUDGET', '费用预算', 2026, '2026-11-01', '2026-11-30', 0.50, 0.50, '已审批')",
      [names.budgets]
    );
    await nativePool.query(
      'INSERT INTO ?? (id, budget_id, account_id, budget_amount, remaining_amount) VALUES (61, 51, 104, 0.50, 0.50)',
      [names.budget_details]
    );
    const before = await snapshot();
    const response = await expensePayment();
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ errorCode: 'BUSINESS_ERROR', message: '预算余额不足' });
    expect(await snapshot()).toEqual(before);
    expect(acquired[0].rollback).toHaveBeenCalledTimes(1);
    expect(acquired[0].commit).not.toHaveBeenCalled();
  });

  test('expense scope denial returns 403 without acquiring a write connection', async () => {
    ScopeGuard.denyUnlessAccess.mockImplementationOnce(async (res) => {
      ResponseHandler.error(res, '无权付款该费用记录', 'FORBIDDEN', 403);
      return false;
    });
    const before = await snapshot();
    expect((await expensePayment()).status).toBe(403);
    expect(await snapshot()).toEqual(before);
    expect(acquired).toHaveLength(0);
  });
});
