/* global jest, afterEach, describe, test, expect */

const { DatabaseSync } = require('node:sqlite');

function mockRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
    headers: {},
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
  };
}

function buildSnapshotLedgerDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE gl_accounts (
      id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT,
      account_type TEXT, is_debit INTEGER, is_active INTEGER,
      opening_debit REAL, opening_credit REAL, opening_balance_date TEXT,
      parent_id INTEGER, currency_code TEXT
    );
    CREATE TABLE gl_periods (
      id INTEGER PRIMARY KEY, period_name TEXT, start_date TEXT, end_date TEXT, is_closed INTEGER
    );
    CREATE TABLE gl_period_balances (
      id INTEGER PRIMARY KEY, period_id INTEGER, account_id INTEGER,
      debit_balance REAL, credit_balance REAL
    );
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_date TEXT, is_posted INTEGER);
    CREATE TABLE gl_entry_items (entry_id INTEGER, account_id INTEGER, debit_amount REAL, credit_amount REAL);

    INSERT INTO gl_accounts VALUES
      (1, '1001', '库存现金', '资产', 1, 1, 1000, 0, '2026-08-01', NULL, 'CNY'),
      (2, '2001', '应付账款', '负债', 0, 1, 0, 500, '2026-08-01', NULL, 'CNY'),
      (3, '3001', '实收资本', '所有者权益', 0, 1, 0, 500, '2026-08-01', NULL, 'CNY'),
      (4, '1122', '应收账款', '资产', 1, 1, 200, 0, '2026-10-05', NULL, 'CNY');

    INSERT INTO gl_periods VALUES
      (1, '2026-09', '2026-09-01', '2026-09-30', 1),
      (2, '2026-10', '2026-10-01', '2026-10-31', 0);

    -- Period 1 closed entries: debit cash 300, credit ap 300 => ending net cash=+1300, ap=-800, eq=-500
    INSERT INTO gl_entries VALUES
      (10, '2026-09-15', 1),
      (11, '2026-10-10', 1),
      (12, '2026-10-20', 0);
    INSERT INTO gl_entry_items VALUES
      (10, 1, 300, 0), (10, 2, 0, 300),
      (11, 1, 0, 150), (11, 4, 150, 0),
      (12, 1, 999, 0), (12, 2, 0, 999);

    -- Snapshot stored at end of 2026-09 (account 4 opening activates 2026-10-05 so NOT in period 1 snapshot!)
    INSERT INTO gl_period_balances VALUES
      (1, 1, 1, 1300, 0),
      (2, 1, 2, 0, 800),
      (3, 1, 3, 0, 500);
  `);
  return sqlite;
}

describe('Step 6: gl_period_balances snapshots, N+1 removal & dataYearScope', () => {
  afterEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  test('balanceMethods matches full historical scan cent-for-cent using closed snapshot + incremental entries + later opening date', async () => {
    const sqlite = buildSnapshotLedgerDb();
    const exec = async (sql, params = []) => [sqlite.prepare(sql).all(...params)];
    jest.doMock('../../src/config/db', () => ({
      pool: { execute: exec, query: exec, getConnection: async () => ({ execute: exec, release: () => {} }) },
    }));
    jest.doMock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

    const balances = require('../../src/services/business/financialReports/balanceMethods');
    const connection = { execute: jest.fn(exec) };

    const snapResult = await balances.getBatchAccountBalances.call(
      balances,
      connection,
      [1, 2, 3, 4],
      '2026-10-31',
      null,
      { includeYearBeginning: true }
    );
    const snapSqlCalls = connection.execute.mock.calls.map(([sql]) => sql);
    expect(snapSqlCalls.some((s) => s.includes('gl_period_balances'))).toBe(true);
    expect(snapResult.current).toEqual({ 1: 1150, 2: 800, 3: 500, 4: 350 });

    // Single-account lookup also hits snapshot incrementally
    const cashAtOct = await balances.getAccountBalanceAtDate.call(balances, connection, 1, '2026-10-31');
    expect(cashAtOct).toBe(1150);

    // Compare against un-snapshotted full scan (delete snapshots) -> must match 100%
    sqlite.exec('DELETE FROM gl_period_balances');
    const fullResult = await balances.getBatchAccountBalances.call(
      balances,
      connection,
      [1, 2, 3, 4],
      '2026-10-31',
      null,
      { includeYearBeginning: true }
    );
    expect(fullResult.current).toEqual(snapResult.current);

    sqlite.close();
  });

  test('trialBalance uses preceding closed snapshot identically to full historical scan', async () => {
    const sqlite = buildSnapshotLedgerDb();
    const exec = async (sql, params = []) => [sqlite.prepare(sql).all(...params)];
    jest.doMock('../../src/config/db', () => ({ pool: { execute: exec, query: exec } }));
    jest.doMock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));

    const trialBalance = require('../../src/models/finance/trialBalance');
    const connection = { execute: jest.fn(exec), query: jest.fn(exec) };

    const snapOct = await trialBalance.getTrialBalance(2, connection);
    expect(connection.execute.mock.calls.some(([s]) => s.includes('gl_period_balances'))).toBe(true);
    expect(snapOct.summary).toMatchObject({
      total_opening_debit: 1300,
      total_opening_credit: 1300,
      total_opening_adjustment_debit: 200,
      total_debit: 150,
      total_credit: 150,
      total_debit_balance: 1500,
      total_credit_balance: 1300,
    });

    // Clear snapshot rows -> un-snapshotted query must produce identical figures
    sqlite.exec('DELETE FROM gl_period_balances');
    const fullOct = await trialBalance.getTrialBalance(2, connection);
    expect(fullOct.summary).toEqual(snapOct.summary);
    expect(fullOct.trialBalance).toEqual(snapOct.trialBalance);

    sqlite.close();
  });

  test('OverheadAllocationService batch preload eliminates N+1 queries across WIP tasks', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE overhead_allocation_config (
        id INTEGER PRIMARY KEY, name TEXT, allocation_base TEXT, rate REAL,
        cost_center_id INTEGER, product_id INTEGER, product_category TEXT,
        effective_date TEXT, expiry_date TEXT, priority INTEGER, is_active INTEGER, deleted_at TEXT
      );
      INSERT INTO overhead_allocation_config VALUES
        (1, '全局工时', 'labor_hours', 20, NULL, NULL, NULL, '2026-01-01', NULL, 1, 1, NULL),
        (2, '指定产品', 'labor_hours', 35, NULL, 99, NULL, '2026-01-01', NULL, 5, 1, NULL);
    `);

    const executeMock = jest.fn(async (sql, params = []) => [sqlite.prepare(sql).all(...params)]);
    jest.doMock('../../src/config/db', () => ({ pool: { execute: executeMock } }));
    jest.doMock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn() } }));

    const OverheadAllocationService = require('../../src/services/business/OverheadAllocationService');
    const configs = await OverheadAllocationService.loadActiveConfigsForDate('2026-10-31');
    expect(executeMock).toHaveBeenCalledTimes(1);

    const resGlobal = OverheadAllocationService.calculateOverheadFromConfigs(configs, {
      productId: 10,
      costCenterId: null,
      laborHours: 3,
      date: '2026-10-31',
    });
    const resProduct = OverheadAllocationService.calculateOverheadFromConfigs(configs, {
      productId: 99,
      costCenterId: null,
      laborHours: 3,
      date: '2026-10-31',
    });
    expect(resGlobal.overhead).toBe(60);
    expect(resProduct.overhead).toBe(105);
    expect(executeMock).toHaveBeenCalledTimes(1);

    sqlite.close();
  });

  test('costAccounting.getCostTrendData issues single grouped SQL queries instead of month loops', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE actual_costs (id INTEGER PRIMARY KEY, calculated_at TEXT, material_cost REAL, labor_cost REAL, overhead_cost REAL, total_cost REAL);
      CREATE TABLE wip_snapshots (id INTEGER PRIMARY KEY, snapshot_date TEXT, wip_material_cost REAL, wip_labor_cost REAL, wip_overhead_cost REAL, wip_total_cost REAL);
      INSERT INTO actual_costs VALUES (1, '2026-08-15 10:00:00', 100, 40, 20, 160);
      INSERT INTO wip_snapshots VALUES (1, '2026-09-30', 50, 10, 5, 65);
    `);

    const executeMock = jest.fn(async (sql, params = []) => {
      const normalized = sql.replace(/DATE_FORMAT\(([^,]+),\s*'%Y-%m'\)/g, 'substr($1, 1, 7)');
      return [sqlite.prepare(normalized).all(...params)];
    });
    jest.doMock('../../src/config/db', () => ({ pool: { execute: executeMock } }));

    const reportsMethods = require('../../src/services/business/costAccounting/reportsMethods');
    const ctx = {
      parsePeriodRange: reportsMethods.parsePeriodRange,
      _parseNumericFields: reportsMethods._parseNumericFields,
    };
    const trend = await reportsMethods.getCostTrendData.call(ctx, 6, {
      startDate: '2026-08-01',
      endDate: '2026-10-31',
    });

    expect(executeMock).toHaveBeenCalledTimes(2);
    expect(trend).toEqual([
      { month: '08月', period: '2026-08', materialCost: 100, laborCost: 40, overheadCost: 20, totalCost: 160 },
      { month: '09月', period: '2026-09', materialCost: 50, laborCost: 10, overheadCost: 5, totalCost: 65 },
      { month: '10月', period: '2026-10', materialCost: 0, laborCost: 0, overheadCost: 0, totalCost: 0 },
    ]);

    sqlite.close();
  });

  test('dataYearScope covers finance dashboard/cost/profitability/trial routes and tax returns + expenseStats monthlyTrend consume year bounds', async () => {
    const { DATA_YEAR_ROUTE_MODES, dataYearScopeMiddleware } = require('../../src/middleware/dataYearScope');
    for (const route of [
      '/finance/reports/dashboard',
      '/finance/profitability/summary',
      '/finance/cost-ledger',
      '/finance/cost/trend',
      '/finance/automation/history',
      '/finance/gl/trial-balance',
    ]) {
      expect(DATA_YEAR_ROUTE_MODES.has(route)).toBe(true);
    }

    const req = {
      method: 'GET',
      path: '/api/finance/tax/returns',
      query: {},
      headers: { 'x-data-year': '2025' },
    };
    const res = mockRes();
    dataYearScopeMiddleware(req, res, jest.fn());
    expect(req.dataYearApplied).toBe(true);
    expect(req.query.startDate).toBe('2025-01-01');
    expect(req.query.endDate).toBe('2025-12-31');

    // Verify taxController forwards inferred year & bounds into taxModel.getTaxReturns
    const getTaxReturnsMock = jest.fn(async () => ({ list: [], total: 0 }));
    jest.doMock('../../src/models/tax', () => ({ getTaxReturns: getTaxReturnsMock }));
    jest.doMock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
    jest.doMock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
    const taxController = require('../../src/controllers/business/finance/taxController');
    const taxRes = mockRes();
    await taxController.getTaxReturns(req, taxRes);
    expect(getTaxReturnsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        year: '2025',
        startDate: '2025-01-01',
        endDate: '2025-12-31',
      })
    );

    // Verify expense.getExpenseStats passes filters.startDate/endDate into monthlyTrend SQL (not hardcoded CURDATE)
    jest.resetModules();
    const expExec = jest.fn(async () => [[{ total_count: 1 }]]);
    jest.doMock('../../src/config/db', () => ({ pool: { execute: expExec } }));
    jest.doMock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
    const expenseModel = require('../../src/models/expense');
    await expenseModel.getExpenseStats({ startDate: '2025-01-01', endDate: '2025-12-31' });
    const monthlyTrendCall = expExec.mock.calls[2];
    expect(monthlyTrendCall[0]).toContain('AND e.expense_date >= ? AND e.expense_date <= ?');
    expect(monthlyTrendCall[0]).not.toContain('CURDATE()');
    expect(monthlyTrendCall[1]).toEqual(['2025-01-01', '2025-12-31']);
  });
});
