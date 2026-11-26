/* global jest, afterEach, describe, test, expect */

const { DatabaseSync } = require('node:sqlite');

function mockRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('financeCache & Step 5 SQL pagination/aging/reconciliation optimizations', () => {
  const originalEnable = process.env.ENABLE_APP_CACHE_IN_TEST;

  afterEach(() => {
    process.env.ENABLE_APP_CACHE_IN_TEST = originalEnable;
    jest.resetModules();
    jest.clearAllMocks();
  });

  test('financeCache caches read-through keys by dataYear and invalidates cleanly on mutations', async () => {
    process.env.ENABLE_APP_CACHE_IN_TEST = 'true';
    jest.resetModules();

    const store = new Map();
    jest.doMock('../../src/services/cache/CacheManager', () => ({
      get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
      set: jest.fn(async (key, val) => {
        store.set(key, val);
        return true;
      }),
      delete: jest.fn(async (key) => store.delete(key)),
      deleteByPrefix: jest.fn(async (prefix) => {
        for (const k of Array.from(store.keys())) {
          if (k.startsWith(prefix)) store.delete(k);
        }
        return true;
      }),
    }));

    const financeCache = require('../../src/utils/finance/financeCache');

    const loader2026 = jest.fn(async () => [{ id: 1, year: 2026 }]);
    const loader2025 = jest.fn(async () => [{ id: 2, year: 2025 }]);

    const key2026 = financeCache.buildPeriodsKey({ isClosed: false }, '2026');
    const key2025 = financeCache.buildPeriodsKey({ isClosed: false }, '2025');

    expect(await financeCache.getOrSet(key2026, loader2026, financeCache.TTL.PERIODS)).toEqual([
      { id: 1, year: 2026 },
    ]);
    expect(await financeCache.getOrSet(key2026, loader2026, financeCache.TTL.PERIODS)).toEqual([
      { id: 1, year: 2026 },
    ]);
    expect(loader2026).toHaveBeenCalledTimes(1);

    expect(await financeCache.getOrSet(key2025, loader2025, financeCache.TTL.PERIODS)).toEqual([
      { id: 2, year: 2025 },
    ]);
    expect(loader2025).toHaveBeenCalledTimes(1);

    // Aging prefix invalidates dashboard too, while AP only clears AP aging
    await financeCache.getOrSet(
      financeCache.buildAgingKey('ap', { asOf: '2026-10-31', dataYear: '2026' }),
      async () => ({ data: [{ supplierId: 1 }] }),
      30
    );
    await financeCache.getOrSet(
      financeCache.buildAgingKey('ar', { asOf: '2026-10-31', dataYear: '2026' }),
      async () => ({ data: [{ customerId: 2 }] }),
      30
    );
    await financeCache.getOrSet(
      financeCache.buildDashboardKey('2026-10-01', '2026-10-31', '2026'),
      async () => ({ summary: { totalRevenue: 100 } }),
      45
    );

    await financeCache.invalidateAging('ap');
    expect(Array.from(store.keys()).some((k) => k.includes('finance:aging:ap:'))).toBe(false);
    expect(Array.from(store.keys()).some((k) => k.includes('finance:aging:ar:'))).toBe(true);
    expect(Array.from(store.keys()).some((k) => k.includes('finance:dashboard:'))).toBe(false);

    await financeCache.invalidatePeriods();
    expect(Array.from(store.keys()).some((k) => k.includes('finance:periods:'))).toBe(false);
  });

  test('apController.getPayablesAging preserves exact voided_at boundary with voided_at >= nextAsOf and supports pagination', async () => {
    process.env.ENABLE_APP_CACHE_IN_TEST = 'false';
    jest.resetModules();

    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT, status INTEGER, contact_person TEXT, contact_phone TEXT);
      CREATE TABLE ap_invoices (id INTEGER PRIMARY KEY, supplier_id INTEGER, invoice_date TEXT, due_date TEXT,
        total_amount REAL, balance_amount REAL, currency_code TEXT, exchange_rate REAL, status TEXT);
      CREATE TABLE ap_payments (id INTEGER PRIMARY KEY, supplier_id INTEGER, payment_date TEXT, status TEXT, voided_at TEXT);
      CREATE TABLE ap_payment_items (id INTEGER PRIMARY KEY, payment_id INTEGER, invoice_id INTEGER, amount REAL, discount_amount REAL);

      INSERT INTO suppliers VALUES
        (1, 'Supplier A', 1, 'Alice', '10001'),
        (2, 'Supplier B', 1, 'Bob', '10002');
      INSERT INTO ap_invoices VALUES
        (10, 1, '2026-10-01', '2026-10-15', 1000, 0, 'CNY', 1, '已付款'),
        (20, 2, '2026-10-01', '2026-10-15', 500, 0, 'CNY', 1, '已付款');

      -- Voided same day (2026-10-31 23:59:59) -> excluded on asOf=2026-10-31 -> balance stays 1000
      INSERT INTO ap_payments VALUES (101, 1, '2026-10-20', 'void', '2026-10-31 23:59:59');
      INSERT INTO ap_payment_items VALUES (1001, 101, 10, 1000, 0);

      -- Voided next day (2026-11-01 00:00:00) -> still settled on asOf=2026-10-31 -> balance = 0 (not shown!)
      -- Plus another active partial payment on Supplier B? Keep Supplier B open with 500 - 100 = 400 so both suppliers appear
      INSERT INTO ap_payments VALUES (102, 2, '2026-10-20', 'void', '2026-11-01 00:00:00');
      INSERT INTO ap_payment_items VALUES (1002, 102, 20, 100, 0);
    `);

    const makeExec = () => async (sql, params = []) => {
      const normalized = sql.replace(
        /DATEDIFF\(\?,\s*([^)]+)\)/g,
        "CAST((julianday(?) - julianday($1)) AS INTEGER)"
      );
      return [sqlite.prepare(normalized).all(...params)];
    };

    jest.doMock('../../src/config/db', () => {
      const exec = makeExec();
      return {
        pool: {
          getConnection: async () => ({
            execute: exec,
            query: exec,
            release: () => {},
          }),
        },
      };
    });
    jest.doMock('../../src/utils/logger', () => ({
      logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
    }));

    const apController = require('../../src/controllers/business/finance/apController');

    const resFull = mockRes();
    await apController.getPayablesAging({ query: { reportDate: '2026-10-31' }, headers: {} }, resFull);
    const fullPayload = resFull.json.mock.calls[0][0].data;
    expect(fullPayload.data.map((r) => [r.supplierId, r.totalAmount])).toEqual([
      [1, 1000],
      [2, 400],
    ]);

    const resPaged = mockRes();
    await apController.getPayablesAging(
      { query: { reportDate: '2026-10-31', page: '2', pageSize: '1' }, headers: {} },
      resPaged
    );
    const pagedPayload = resPaged.json.mock.calls[0][0].data;
    expect(pagedPayload.total).toBe(2);
    expect(pagedPayload.page).toBe(2);
    expect(pagedPayload.pageSize).toBe(1);
    expect(pagedPayload.list).toHaveLength(1);
    expect(pagedPayload.list[0].supplierId).toBe(2);

    sqlite.close();
  });

  test('apController.getUnpaidInvoices supports paged+keyword contract and keeps 0-arg unpaged compat', async () => {
    process.env.ENABLE_APP_CACHE_IN_TEST = 'false';
    jest.resetModules();

    const unpaidMock = jest.fn(async (options) => {
      if (!options) {
        return [{ id: 1, invoiceNumber: 'AP-1', amount: 100, balance: 100, status: '已确认' }];
      }
      return {
        data: [{ id: 2, invoiceNumber: 'AP-2', amount: 200, balance: 200, status: '部分付款' }],
        total: 5,
        page: options.page,
        pageSize: options.pageSize,
      };
    });

    jest.doMock('../../src/models/ap', () => ({ getUnpaidInvoices: unpaidMock }));
    jest.doMock('../../src/utils/logger', () => ({
      logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
    }));
    const apController = require('../../src/controllers/business/finance/apController');

    const resUnpaged = mockRes();
    await apController.getUnpaidInvoices({ query: {} }, resUnpaged);
    expect(unpaidMock).toHaveBeenNthCalledWith(1);
    expect(resUnpaged.json.mock.calls[0][0].data).toHaveLength(1);

    const resPaged = mockRes();
    await apController.getUnpaidInvoices(
      { query: { supplierId: '3', keyword: 'AP-2', page: '2', pageSize: '1' } },
      resPaged
    );
    expect(unpaidMock).toHaveBeenNthCalledWith(2, {
      supplierId: 3,
      keyword: 'AP-2',
      page: 2,
      pageSize: 1,
    });
    expect(resPaged.json.mock.calls[0][0].data).toMatchObject({
      total: 5,
      page: 2,
      pageSize: 1,
    });
  });

  test('BankTransactionModel.getReconciliationSummary computes exact SQL aggregates and reconciliationController avoids double account fetch', async () => {
    process.env.ENABLE_APP_CACHE_IN_TEST = 'false';
    jest.resetModules();

    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE bank_transactions (
        id INTEGER PRIMARY KEY, bank_account_id INTEGER, transaction_date TEXT,
        transaction_type TEXT, amount REAL, is_reconciled INTEGER, status TEXT
      );
      INSERT INTO bank_transactions VALUES
        (1, 9, '2026-10-05', '存款', 1000, 0, 'approved'),
        (2, 9, '2026-10-06', '取款', 250, 0, 'approved'),
        (3, 9, '2026-10-07', '转入', 400, 1, 'approved'),
        (4, 9, '2026-10-08', '费用', 99, 0, 'draft'),
        (5, 8, '2026-10-09', '存款', 500, 0, 'approved');
    `);

    jest.doMock('../../src/config/db', () => ({
      pool: {
        execute: async (sql, params = []) => [sqlite.prepare(sql).all(...params)],
      },
    }));
    const TransactionModel = require('../../src/models/cash/Transaction');
    const summary = await TransactionModel.getReconciliationSummary({
      bank_account_id: 9,
      status: 'approved',
    });
    expect(summary).toEqual({
      unreconciledItems: 2,
      reconciledItems: 1,
      unreconciledNet: 750,
    });
    sqlite.close();

    jest.resetModules();
    const getBankAccountById = jest.fn(async () => ({
      id: 9,
      account_name: '基本户',
      account_number: '6222',
      bank_name: '工行',
      current_balance: 5000,
    }));
    const getReconciliationSummary = jest.fn(async () => ({
      unreconciledItems: 2,
      reconciledItems: 1,
      unreconciledNet: 750,
    }));
    jest.doMock('../../src/models/cash/Account', () => ({ getBankAccountById }));
    jest.doMock('../../src/models/cash/Transaction', () => ({ getReconciliationSummary }));

    const reconciliationController = require('../../src/controllers/business/finance/cash/reconciliationController');
    const res = mockRes();
    await reconciliationController.getReconciliationStats({ query: { accountId: '9' } }, res);
    expect(getBankAccountById).toHaveBeenCalledTimes(1);
    expect(res.json.mock.calls[0][0].data).toMatchObject({
      bookBalance: 5000,
      bankBalance: 4250,
      difference: 750,
      unreconciledItems: 2,
      reconciledItems: 1,
      totalItems: 3,
    });
  });
});
