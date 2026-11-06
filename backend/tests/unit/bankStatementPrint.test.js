jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({ applyListScope: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const BankStatementService = require('../../src/services/business/BankStatementService');
const controller = require('../../src/controllers/business/finance/cash/bankTransactionController');

describe('bank statement print uses posted account balances and explicit subset totals', () => {
  let fixture;
  let connection;
  const period = { bank_account_id: 1, startDate: '2026-11-01', endDate: '2026-11-30' };
  function transaction(
    id,
    accountId,
    date,
    type,
    amount,
    status = 'approved',
    owner = 1,
    reconciled = 0
  ) {
    fixture
      .prepare(
        `INSERT INTO bank_transactions
      (id, bank_account_id, transaction_number, transaction_date, transaction_type,
       amount, status, created_by, is_reconciled) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, accountId, `BANK-${id}`, date, type, amount, status, owner, reconciled);
  }
  beforeEach(() => {
    jest.clearAllMocks();
    fixture = new DatabaseSync(':memory:');
    const textColumns = [
      'transaction_number',
      'transaction_date',
      'transaction_type',
      'reference_number',
      'description',
      'reconciliation_date',
      'related_party',
      'created_at',
      'updated_at',
      'updated_by',
      'related_invoice_id',
      'related_invoice_type',
      'tax_return_id',
      'gl_entry_id',
      'audit_status',
      'auditor_id',
      'audit_time',
      'audit_remark',
      'submitted_by',
      'submitted_at',
      'reconcile_confirmed_by',
      'reconcile_confirmed_at',
      'status',
      'approved_by',
      'approved_at',
      'reject_reason',
      'category',
      'payment_method',
    ];
    fixture.exec(`
      CREATE TABLE bank_accounts (id INTEGER PRIMARY KEY, account_number TEXT,
        account_name TEXT, bank_name TEXT, currency_code TEXT, opening_balance NUMERIC,
        current_balance NUMERIC);
      CREATE TABLE bank_transactions (id INTEGER PRIMARY KEY, bank_account_id INTEGER,
        amount NUMERIC, created_by INTEGER, is_reconciled INTEGER DEFAULT 0,
        ${textColumns.map((column) => `${column} TEXT`).join(',')});
      CREATE TABLE ar_invoices (id INTEGER, invoice_number TEXT);
      CREATE TABLE ap_invoices (id INTEGER, invoice_number TEXT);
      INSERT INTO bank_accounts VALUES
        (1, 'CNY-1', 'CNY account', 'Bank', 'CNY', 1000, 9999),
        (2, 'CNY-2', 'Second CNY', 'Bank', 'CNY', 500, 9999),
        (3, 'USD-3', 'USD account', 'Bank', 'USD', 100, 9999);
    `);
    transaction(1, 1, '2026-10-30', '存款', 200);
    transaction(2, 1, '2026-10-31', '取款', 50);
    transaction(10, 1, '2026-11-01', '存款', 0.1, 'approved', 1, 1);
    transaction(11, 1, '2026-11-01', '取款', 0.03, 'approved', 2);
    transaction(12, 1, '2026-11-30', '费用', 0.02);
    transaction(13, 1, '2026-12-01', '存款', 900);
    transaction(14, 1, '2026-11-01', '存款', 777, 'draft');
    transaction(15, 1, '2026-11-01', '存款', 888, 'pending');
    transaction(16, 1, '2026-11-01', '存款', 999, 'void');
    transaction(17, 1, '2026-11-01', '存款', 222, 'rejected');
    transaction(18, 1, '2026-11-01', '存款', 333, 'reviewed');
    transaction(20, 2, '2026-11-05', '取款', 20);
    transaction(21, 3, '2026-11-05', '存款', 10);
    connection = {
      query: jest.fn(async (sql, values = []) => {
        if (/^(SET TRANSACTION|START TRANSACTION)/.test(sql)) return [[]];
        return [fixture.prepare(sql).all(...values)];
      }),
      execute: jest.fn(async (sql, values = []) => [fixture.prepare(sql).all(...values)]),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);
    ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
  });
  afterEach(() => fixture.close());

  test('uses the real opening, prior approved movements and inclusive ordered period rows', async () => {
    const result = await BankStatementService.getPrintData(period);
    expect(result).toMatchObject({
      balanceMode: 'account_balance',
      account: { id: 1, currencyCode: 'CNY', accountNumber: 'CNY-1' },
      summary: {
        openingBalance: 1150,
        closingBalance: 1150.05,
        totalIncome: 0.1,
        totalExpense: 0.05,
        selectedNetAmount: 0.05,
        status: 'approved',
        recordCount: 3,
        balanceUnavailableReasons: [],
      },
    });
    expect(result.list.map((row) => [row.id, row.balance])).toEqual([
      [10, 1150.1],
      [11, 1150.07],
      [12, 1150.05],
    ]);
    expect(connection.query.mock.calls.slice(0, 2).map(([sql]) => sql)).toEqual([
      'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
      'START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY',
    ]);
    expect(connection.query.mock.calls[2][0]).not.toMatch(/LIMIT/);
    expect(db.pool.query).not.toHaveBeenCalled();
    expect(db.pool.execute).not.toHaveBeenCalled();
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('an empty later period keeps its true opening and closing balance', async () => {
    const result = await BankStatementService.getPrintData({
      ...period,
      startDate: '2026-12-02',
      endDate: '2026-12-03',
    });
    expect(result.list).toEqual([]);
    expect(result).toMatchObject({
      balanceMode: 'account_balance',
      summary: { openingBalance: 2050.05, closingBalance: 2050.05, selectedNetAmount: 0 },
    });
  });

  test('an unbounded start begins at the account opening rather than double-counting history', async () => {
    const result = await BankStatementService.getPrintData({
      bank_account_id: 1,
      endDate: period.endDate,
    });
    expect(result.summary).toMatchObject({ openingBalance: 1000, closingBalance: 1150.05 });
    expect(result.list.map((row) => row.id)).toEqual([1, 2, 10, 11, 12]);
  });

  test.each([
    [{ transaction_type: '存款' }, 'type_subset', [10], 0.1],
    [{ minAmount: 0.03, maxAmount: 0.1 }, 'amount_subset', [10, 11], 0.07],
    [{ is_reconciled: 'true' }, 'reconciliation_subset', [10], 0.1],
    [{ status: 'draft' }, 'status_subset', [14], 777],
  ])(
    'selected filter %j returns a selected net and no synthetic balance',
    async (filter, reason, ids, net) => {
      const result = await BankStatementService.getPrintData({ ...period, ...filter });
      expect(result.balanceMode).toBe('selected_net');
      expect(result.list.map((row) => row.id)).toEqual(ids);
      expect(result.list.every((row) => row.balance === null)).toBe(true);
      expect(result.summary).toMatchObject({
        openingBalance: null,
        closingBalance: null,
        selectedNetAmount: net,
      });
      expect(result.summary.balanceUnavailableReasons).toContain(reason);
      expect(connection.execute.mock.calls.some(([sql]) => sql.includes('opening_movement'))).toBe(
        false
      );
    }
  );

  test('owner scope never leaks an unfiltered opening or historical aggregate', async () => {
    const result = await BankStatementService.getPrintData({
      ...period,
      scopeClause: { join: '', where: ' AND t.created_by = ?', params: [1] },
    });
    expect(result.account).toBeNull();
    expect(result.list.map((row) => row.id)).toEqual([10, 12]);
    expect(result.summary).toMatchObject({
      openingBalance: null,
      closingBalance: null,
      selectedNetAmount: 0.08,
    });
    expect(result.summary.balanceUnavailableReasons).toContain('data_scope_subset');
    expect(connection.execute).not.toHaveBeenCalled();
  });

  test('multiple currencies have separate totals and no mixed currency amount or balance', async () => {
    const result = await BankStatementService.getPrintData({
      startDate: period.startDate,
      endDate: period.endDate,
    });
    expect(result.balanceMode).toBe('selected_net');
    expect(result.summary).toMatchObject({
      openingBalance: null,
      closingBalance: null,
      currencyCode: null,
      totalIncome: null,
      totalExpense: null,
      selectedNetAmount: null,
    });
    expect(result.summary.totalsByCurrency).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currencyCode: 'CNY', selectedNetAmount: -19.95 }),
        expect.objectContaining({ currencyCode: 'USD', selectedNetAmount: 10 }),
      ])
    );
    expect(result.list.every((row) => row.balance === null)).toBe(true);
  });

  test('unclassified legacy status cannot silently masquerade as a reconciled account balance', async () => {
    transaction(25, 1, '2026-10-25', '存款', 5, null);
    const result = await BankStatementService.getPrintData(period);
    expect(result.balanceMode).toBe('selected_net');
    expect(result.summary).toMatchObject({
      openingBalance: null,
      closingBalance: null,
      selectedNetAmount: 0.05,
    });
    expect(result.summary.balanceUnavailableReasons).toContain('legacy_status_unresolved');
    expect(result.list.map((row) => row.id)).toEqual([10, 11, 12]);
  });

  test('unknown historical direction disables a false official balance', async () => {
    transaction(25, 1, '2026-10-25', '其他', 5);
    const result = await BankStatementService.getPrintData(period);
    expect(result.balanceMode).toBe('selected_net');
    expect(result.summary.balanceUnavailableReasons).toContain('unknown_historical_direction');
    expect(result.summary.openingBalance).toBeNull();
    expect(result.summary.closingBalance).toBeNull();
  });

  test('a period journal with unknown direction remains visible without invented totals', async () => {
    transaction(25, 1, '2026-11-25', '其他', 5);
    const result = await BankStatementService.getPrintData(period);
    expect(result.list.find((row) => row.id === 25)).toMatchObject({
      amount: 5,
      direction: 'unknown',
      balance: null,
    });
    expect(result.summary).toMatchObject({
      totalIncome: null,
      totalExpense: null,
      selectedNetAmount: null,
    });
    expect(result.summary.totalsByCurrency[0].unknownDirectionCount).toBe(1);
    expect(result.summary.balanceUnavailableReasons).toContain('unknown_direction');
  });

  test.each([
    { bank_account_id: '1oops' },
    { startDate: '2026-02-30' },
    { startDate: '2026-12-01', endDate: '2026-11-01' },
    { minAmount: -1 },
    { minAmount: 20, maxAmount: 10 },
    { status: 'fake' },
    { is_reconciled: 'yes' },
  ])('invalid print filter %j is a 400 before any database read', async (filter) => {
    await expect(BankStatementService.getPrintData({ ...period, ...filter })).rejects.toMatchObject(
      {
        [filter.bank_account_id ? 'statusCode' : 'httpStatus']: 400,
      }
    );
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });

  test('a failed snapshot read rolls back and releases without producing a successful report', async () => {
    connection.execute.mockRejectedValueOnce(new Error('database unavailable'));
    await expect(BankStatementService.getPrintData(period)).rejects.toThrow('database unavailable');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  test('the HTTP print entry preserves both raw filter validation and the complete summary', async () => {
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await controller.getBankTransactionsForPrint(
      { query: { accountId: '1', startDate: period.startDate, endDate: period.endDate } },
      res
    );
    expect(res.json.mock.calls[0][0]).toMatchObject({
      success: true,
      data: {
        balanceMode: 'account_balance',
        summary: { openingBalance: 1150, closingBalance: 1150.05 },
      },
    });
    jest.clearAllMocks();
    await controller.getBankTransactionsForPrint({ query: { accountId: '1oops' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.pool.getConnection).not.toHaveBeenCalled();
  });
});
