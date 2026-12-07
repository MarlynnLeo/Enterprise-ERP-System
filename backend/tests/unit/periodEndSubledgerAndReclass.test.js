const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/config/financeConfig', () => ({
  financeConfig: { get: jest.fn((_key, fallback) => fallback) },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorUserId: jest.fn().mockResolvedValue(2),
}));

const db = require('../../src/config/db');
const controls = require('../../src/services/business/periodEnd/controlsMethods');
const reports = require('../../src/services/business/FinancialReportsService');
const MonthEndAccrualService = require('../../src/services/finance/MonthEndAccrualService');
const financeModel = require('../../src/models/finance');

describe('Step 5: Period-End Subledger Gate, Advisories & CAS 30 Reclassification', () => {
  let sqlite;

  const makeSqliteConn = (database) => {
    const exec = async (sql, params = []) => {
      const cleaned = sql
        .replace(/\s+LOCK IN SHARE MODE/gi, '')
        .replace(/\s+FOR UPDATE/gi, '');
      const stmt = database.prepare(cleaned);
      if (/^\s*(SELECT|WITH)/i.test(cleaned)) {
        return [stmt.all(...params)];
      }
      const res = stmt.run(...params);
      return [{ insertId: Number(res.lastInsertRowid || 0), affectedRows: Number(res.changes || 0) }];
    };
    return {
      execute: exec,
      query: exec,
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
  };

  afterEach(() => {
    if (sqlite) {
      sqlite.close();
      sqlite = null;
    }
  });

  test('CAS 30 reclassifies AR credit, AP debit (excluding 220201), and deductible VAT to assets/liabilities while preserving balance', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        account_type TEXT,
        parent_id INTEGER,
        is_debit INTEGER,
        is_active INTEGER,
        currency_code TEXT,
        opening_balance_date TEXT,
        opening_debit REAL,
        opening_credit REAL
      );
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        entry_date TEXT,
        is_posted INTEGER,
        document_type TEXT
      );
      CREATE TABLE gl_entry_items (
        entry_id INTEGER,
        account_id INTEGER,
        debit_amount REAL,
        credit_amount REAL,
        customer_id INTEGER,
        supplier_id INTEGER
      );

      INSERT INTO gl_accounts VALUES
        (1, '100201', '银行存款-基本户', '资产', NULL, 1, 1, 'CNY', NULL, 0, 0),
        (2, '112201', '应收账款-人民币', '资产', NULL, 1, 1, 'CNY', NULL, 0, 0),
        (3, '220201', '应付账款-暂估', '负债', NULL, 0, 1, 'CNY', NULL, 0, 0),
        (4, '220202', '应付账款-人民币', '负债', NULL, 0, 1, 'CNY', NULL, 0, 0),
        (5, '222101001', '应交增值税-进项税额', '负债', NULL, 0, 1, 'CNY', NULL, 0, 0),
        (6, '222101005', '应交增值税-销项税额', '负债', NULL, 0, 1, 'CNY', NULL, 0, 0),
        (7, '4001', '实收资本', '所有者权益', NULL, 0, 1, 'CNY', NULL, 0, 0);
    `);

    const postEntry = (id, date, lines) => {
      sqlite.prepare('INSERT INTO gl_entries VALUES (?, ?, 1, ?)').run(id, date, 'manual');
      for (const [accId, dr, cr, custId = null, suppId = null] of lines) {
        sqlite
          .prepare('INSERT INTO gl_entry_items VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, accId, dr, cr, custId, suppId);
      }
    };

    // Capital injection: Dr Bank 1000 / Cr Capital 1000
    postEntry(1, '2026-10-01', [
      [1, 1000, 0],
      [7, 0, 1000],
    ]);
    // Customer 101 owes +200; Customer 102 overpaid -50 on 112201 (net 112201 = +150; reclass = +50)
    postEntry(2, '2026-10-05', [
      [2, 200, 0, 101, null],
      [1, 0, 200],
    ]);
    postEntry(3, '2026-10-06', [
      [1, 50, 0],
      [2, 0, 50, 102, null],
    ]);
    // Supplier 201 owed +300; Supplier 202 overpaid -80 on 220202 (net 220202 = +220; reclass = +80)
    postEntry(4, '2026-10-08', [
      [1, 300, 0],
      [4, 0, 300, null, 201],
    ]);
    postEntry(5, '2026-10-09', [
      [4, 80, 0, null, 202],
      [1, 0, 80],
    ]);
    // Deductible VAT: Input VAT 130 debit (liability -130), Output VAT 90 credit (liability +90) -> net -40 -> reclass +40
    postEntry(6, '2026-10-12', [
      [5, 130, 0],
      [6, 0, 90],
      [1, 0, 40],
    ]);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;

    const bs = await reports.generateBalanceSheet('2026-10-31');
    expect(bs.summary.isBalanced).toBe(true);
    expect(bs.summary.balanceDifference).toBe(0);
    expect(bs.reclassifications.current).toEqual({
      arCreditToAdvance: 50,
      apDebitToPrepay: 80,
      vatCreditToAsset: 40,
    });

    const currentAssetCodes = bs.assets.subCategories.currentAssets.items.map((i) => i.code);
    const currentLiabCodes = bs.liabilities.subCategories.currentLiabilities.items.map((i) => i.code);
    expect(currentAssetCodes).toEqual(expect.arrayContaining(['1122-RC', '1123-RC', '1499-VAT']));
    expect(currentLiabCodes).toEqual(expect.arrayContaining(['2203-RC', '2202-RC', '2221-RC']));
  });

  test('getSubledgerReconciliation reconciles 5 subledgers and enforces strictMode when requested', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        opening_balance_date TEXT,
        opening_debit REAL,
        opening_credit REAL
      );
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        entry_date TEXT,
        is_posted INTEGER,
        transaction_type TEXT
      );
      CREATE TABLE gl_entry_items (
        entry_id INTEGER,
        account_id INTEGER,
        debit_amount REAL,
        credit_amount REAL
      );
      CREATE TABLE ar_invoices (
        id INTEGER PRIMARY KEY,
        invoice_date TEXT,
        balance_amount REAL,
        exchange_rate REAL,
        status TEXT
      );
      CREATE TABLE ap_invoices (
        id INTEGER PRIMARY KEY,
        invoice_date TEXT,
        balance_amount REAL,
        exchange_rate REAL,
        status TEXT
      );
      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY,
        currency_code TEXT,
        current_balance REAL,
        is_active INTEGER
      );
      CREATE TABLE exchange_rates (
        id INTEGER PRIMARY KEY,
        from_currency TEXT,
        to_currency TEXT,
        rate REAL,
        effective_date TEXT
      );
      CREATE TABLE inventory_stock_balances (
        id INTEGER PRIMARY KEY,
        total_value REAL
      );
      CREATE TABLE fixed_assets (
        id INTEGER PRIMARY KEY,
        acquisition_date TEXT,
        acquisition_cost REAL,
        accumulated_depreciation REAL,
        audit_status TEXT,
        status TEXT
      );

      INSERT INTO gl_accounts VALUES
        (1, '112201', NULL, 0, 0),
        (2, '220202', NULL, 0, 0),
        (3, '100201', NULL, 0, 0),
        (4, '1405', NULL, 0, 0),
        (5, '1601', NULL, 0, 0),
        (6, '1602', NULL, 0, 0);

      INSERT INTO gl_entries VALUES (1, '2026-10-15', 1, 'NORMAL');
      INSERT INTO gl_entry_items VALUES
        (1, 1, 500, 0),
        (1, 2, 0, 300),
        (1, 3, 1000, 0),
        (1, 4, 200, 0),
        (1, 5, 800, 0),
        (1, 6, 0, 100);

      INSERT INTO ar_invoices VALUES (1, '2026-10-15', 500, 1, '已确认');
      INSERT INTO ap_invoices VALUES (1, '2026-10-15', 250, 1, '已确认');
      INSERT INTO bank_accounts VALUES (1, 'CNY', 1000, 1);
      INSERT INTO inventory_stock_balances VALUES (1, 200);
      INSERT INTO fixed_assets VALUES (1, '2026-01-10', 800, 100, 'approved', '在用');
    `);

    const conn = makeSqliteConn(sqlite);
    const advisory = await controls.getSubledgerReconciliation(conn, { end_date: '2026-10-31' });
    expect(advisory.passed).toBe(true);
    expect(advisory.hasDiscrepancy).toBe(true);
    expect(advisory.discrepancyCount).toBe(1);
    const apItem = advisory.items.find((i) => i.key === 'ap');
    expect(apItem).toMatchObject({
      glBalance: 300,
      subledgerBalance: 250,
      difference: 50,
      matched: false,
    });

    const strict = await controls.getSubledgerReconciliation(
      conn,
      { end_date: '2026-10-31' },
      { strictMode: true }
    );
    expect(strict.passed).toBe(false);
  });

  test('ensurePriorPeriodPartyFxReversal auto-reverses prior month unrealized party FX when next period opens later', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER,
        is_locked INTEGER
      );
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        period_id INTEGER,
        transaction_type TEXT,
        document_number TEXT,
        is_posted INTEGER,
        is_reversed INTEGER,
        reversal_entry_id INTEGER
      );
      CREATE TABLE gl_entry_items (
        id INTEGER PRIMARY KEY,
        entry_id INTEGER,
        account_id INTEGER,
        debit_amount REAL,
        credit_amount REAL,
        description TEXT,
        department_id INTEGER,
        cost_center_id INTEGER,
        customer_id INTEGER,
        supplier_id INTEGER,
        employee_id INTEGER,
        employee_source TEXT,
        project_id INTEGER,
        project_name TEXT,
        invoice_number TEXT,
        settlement_method TEXT,
        currency_code TEXT,
        exchange_rate REAL,
        foreign_amount REAL
      );
      INSERT INTO gl_periods VALUES
        (1, '2026-10', '2026-10-01', '2026-10-31', 1, 1),
        (2, '2026-11', '2026-11-01', '2026-11-30', 0, 0);
      INSERT INTO gl_entries VALUES
        (10, 1, 'FX_REVALUATION_PARTY', 'FXRP-2026-10', 1, 0, NULL);
      INSERT INTO gl_entry_items VALUES
        (1, 10, 112202, 120, 0, '应收调汇', NULL, NULL, 88, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'USD', 7.12, 0),
        (2, 10, 660304, 0, 120, '汇兑损益', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'CNY', 1, 0);
    `);

    const createSpy = jest.spyOn(financeModel, 'createEntry').mockResolvedValue(99);
    const conn = makeSqliteConn(sqlite);
    const entryId = await MonthEndAccrualService.ensurePriorPeriodPartyFxReversal(
      conn,
      { id: 2, period_name: '2026-11', start_date: '2026-11-01', is_closed: 0, is_locked: 0 },
      2
    );
    expect(entryId).toBe(99);
    expect(createSpy).toHaveBeenCalledTimes(1);
    const [header, lines] = createSpy.mock.calls[0];
    expect(header).toMatchObject({
      entry_date: '2026-11-01',
      period_id: 2,
      document_number: 'FXRPR-2026-10',
      transaction_type: 'FX_REVALUATION_PARTY_REVERSAL',
    });
    expect(lines).toEqual([
      expect.objectContaining({ account_id: 112202, debit_amount: 0, credit_amount: 120, customer_id: 88 }),
      expect.objectContaining({ account_id: 660304, debit_amount: 120, credit_amount: 0 }),
    ]);
    createSpy.mockRestore();
  });
});
