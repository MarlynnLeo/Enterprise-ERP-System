/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const ThreeWayMatchService = require('../../src/services/finance/ThreeWayMatchService');
const Reconciliation = require('../../src/models/cash/Reconciliation');
const { toBankTransactionApi } = require('../../src/utils/finance/glFieldMap');

function createSqliteConnection(fixture) {
  let activeSnapshot = null;
  const runSql = (rawSql, params = []) => {
    const sql = String(rawSql)
      .replace(/\bFOR UPDATE\b/gi, '')
      .replace(/\bNOW\(\)/gi, 'CURRENT_TIMESTAMP')
      .replace(/\s+/g, ' ')
      .trim();
    const upper = sql.toUpperCase();
    const stmt = fixture.prepare(sql);
    if (upper.startsWith('SELECT')) {
      return [stmt.all(...params)];
    }
    const info = stmt.run(...params);
    return [{ affectedRows: info.changes, insertId: Number(info.lastInsertRowid || 0) }];
  };
  return {
    snapshotRestore: null,
    async beginTransaction() {
      activeSnapshot = fixture.serialize?.() || null;
      fixture.exec('SAVEPOINT test_tx');
    },
    async commit() {
      fixture.exec('RELEASE SAVEPOINT test_tx');
    },
    async rollback() {
      fixture.exec('ROLLBACK TO SAVEPOINT test_tx');
      fixture.exec('RELEASE SAVEPOINT test_tx');
      void activeSnapshot;
    },
    execute: jest.fn(async (sql, params) => runSql(sql, params)),
    query: jest.fn(async (sql, params) => runSql(sql, params)),
    release: jest.fn(),
  };
}

describe('Finance guard regressions', () => {
  let fixture;
  let connection;

  beforeEach(() => {
    jest.clearAllMocks();
    fixture = new DatabaseSync(':memory:');
    fixture.function('CONCAT', (...args) => args.map((v) => (v == null ? '' : String(v))).join(''));
    fixture.exec(`
      CREATE TABLE ap_match_headers (
        id INTEGER PRIMARY KEY,
        match_no TEXT,
        supplier_id INTEGER,
        purchase_order_id INTEGER,
        purchase_receipt_id INTEGER,
        ap_invoice_id INTEGER,
        status TEXT,
        match_result TEXT,
        remark TEXT,
        updated_at TEXT
      );
      CREATE TABLE ap_invoices (
        id INTEGER PRIMARY KEY,
        invoice_number TEXT,
        source_type TEXT,
        source_id INTEGER,
        status TEXT
      );
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER,
        is_locked INTEGER
      );
      CREATE TABLE bank_statement_items (
        id INTEGER PRIMARY KEY,
        import_id INTEGER,
        bank_account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount NUMERIC,
        summary TEXT,
        reference_number TEXT,
        counterparty TEXT,
        balance NUMERIC,
        status TEXT,
        created_at TEXT,
        updated_at TEXT
      );
      CREATE TABLE bank_reconciliation_matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        statement_item_id INTEGER,
        bank_transaction_id INTEGER,
        matched_by INTEGER
      );
      CREATE TABLE bank_transactions (
        id INTEGER PRIMARY KEY,
        transaction_number TEXT,
        bank_account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount NUMERIC,
        reference_number TEXT,
        description TEXT,
        is_reconciled INTEGER,
        reconciliation_date TEXT,
        related_party TEXT,
        created_at TEXT,
        updated_at TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        related_invoice_id INTEGER,
        related_invoice_type TEXT,
        tax_return_id INTEGER,
        gl_entry_id INTEGER,
        audit_status TEXT,
        auditor_id INTEGER,
        audit_time TEXT,
        audit_remark TEXT,
        submitted_by INTEGER,
        submitted_at TEXT,
        reconcile_confirmed_by INTEGER,
        reconcile_confirmed_at TEXT,
        status TEXT,
        approved_by INTEGER,
        approved_at TEXT,
        reject_reason TEXT,
        category TEXT,
        payment_method TEXT
      );
    `);
    connection = createSqliteConnection(fixture);
    db.pool.getConnection.mockResolvedValue(connection);
    jest.spyOn(ThreeWayMatchService, 'getById').mockImplementation(async (id) => {
      const row = fixture.prepare('SELECT id, match_no, status, remark FROM ap_match_headers WHERE id = ?').get(id);
      return row || null;
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    fixture.close();
  });

  describe('ThreeWayMatchService.cancel downstream AP invoice protection', () => {
    test('blocks cancellation with 409 CONFLICT when receipt has an active AP invoice and no other confirmed match', async () => {
      fixture.exec(`
        INSERT INTO ap_match_headers VALUES (1, 'M-001', 10, 20, 30, NULL, 'confirmed', 'matched', '', '2026-11-01');
        INSERT INTO ap_invoices VALUES (101, 'AP-101', 'purchase_receipt', 30, '已确认');
      `);

      await expect(ThreeWayMatchService.cancel(1, 7, '重做')).rejects.toMatchObject({
        errorCode: 'CONFLICT',
        httpStatus: 409,
      });

      const row = fixture.prepare('SELECT status FROM ap_match_headers WHERE id = 1').get();
      expect(row.status).toBe('confirmed');
      expect(connection.release).toHaveBeenCalledTimes(1);
    });

    test('allows cancellation when downstream AP invoice is cancelled/draft or another confirmed match covers the receipt', async () => {
      fixture.exec(`
        INSERT INTO ap_match_headers VALUES
          (1, 'M-001', 10, 20, 30, NULL, 'confirmed', 'matched', '', '2026-11-01'),
          (2, 'M-002', 10, 20, 31, NULL, 'confirmed', 'matched', '', '2026-11-01'),
          (3, 'M-003', 10, 20, 31, NULL, 'confirmed', 'matched', '', '2026-11-01');
        INSERT INTO ap_invoices VALUES
          (101, 'AP-101', 'purchase_receipt', 30, 'cancelled'),
          (102, 'AP-102', 'purchase_receipt', 31, '已付款');
      `);

      const cancelledDraft = await ThreeWayMatchService.cancel(1, 7, '作废后重匹配');
      expect(cancelledDraft.status).toBe('cancelled');

      const cancelledCovered = await ThreeWayMatchService.cancel(2, 7, '保留替代匹配');
      expect(cancelledCovered.status).toBe('cancelled');
    });
  });

  describe('Reconciliation.confirmTransactionMatch period guard', () => {
    beforeEach(() => {
      fixture.exec(`
        INSERT INTO bank_statement_items VALUES (50, 1, 9, '2026-10-15', 'income', 1000, '回款', 'REF50', '客户甲', 5000, 'matched', '2026-10-15', '2026-10-15');
        INSERT INTO bank_transactions (id, transaction_number, bank_account_id, transaction_date, transaction_type, amount, is_reconciled, reconciliation_date, status)
        VALUES
          (201, 'BT-201', 9, '2026-10-14', 'income', 1000, 1, '2026-10-15', 'approved'),
          (202, 'BT-202', 9, '2026-10-15', 'income', 1000, 0, NULL, 'approved');
        INSERT INTO bank_reconciliation_matches (statement_item_id, bank_transaction_id, matched_by) VALUES (50, 201, 1);
      `);
    });

    test('blocks re-matching when involved accounting period is closed or locked before altering old matches', async () => {
      fixture.exec(`
        INSERT INTO gl_periods VALUES (1, '2026-10', '2026-10-01', '2026-10-31', 1, 0);
      `);

      await expect(Reconciliation.confirmTransactionMatch(50, [202], 9, 7)).rejects.toMatchObject({
        code: 'PERIOD_CLOSED',
        statusCode: 400,
      });

      const oldMatches = fixture.prepare('SELECT bank_transaction_id FROM bank_reconciliation_matches WHERE statement_item_id = 50').all();
      expect(oldMatches).toEqual([{ bank_transaction_id: 201 }]);
      const tx201 = fixture.prepare('SELECT is_reconciled, reconciliation_date FROM bank_transactions WHERE id = 201').get();
      expect(tx201).toEqual({ is_reconciled: 1, reconciliation_date: '2026-10-15' });
    });

    test('re-matches and updates flags when all involved periods are open', async () => {
      fixture.exec(`
        INSERT INTO gl_periods VALUES (1, '2026-10', '2026-10-01', '2026-10-31', 0, 0);
      `);

      const result = await Reconciliation.confirmTransactionMatch(50, [202], 9, 7);
      expect(result).toEqual({
        statementItemId: 50,
        bankTransactionIds: [202],
        reconciliationDate: '2026-10-15',
      });

      const matches = fixture.prepare('SELECT bank_transaction_id FROM bank_reconciliation_matches WHERE statement_item_id = 50').all();
      expect(matches).toEqual([{ bank_transaction_id: 202 }]);
      expect(fixture.prepare('SELECT is_reconciled, reconciliation_date FROM bank_transactions WHERE id = 201').get()).toEqual({
        is_reconciled: 0,
        reconciliation_date: null,
      });
      expect(fixture.prepare('SELECT is_reconciled, reconciliation_date FROM bank_transactions WHERE id = 202').get()).toEqual({
        is_reconciled: 1,
        reconciliation_date: '2026-10-15',
      });
    });
  });

  test('glFieldMap.toBankTransactionApi propagates currencyCode with CNY default', () => {
    expect(toBankTransactionApi({ id: 1, transaction_type: 'income', amount: '200.5', currency_code: 'USD' })).toMatchObject({
      id: 1,
      currencyCode: 'USD',
      amount: 200.5,
    });
    expect(toBankTransactionApi({ id: 2, transaction_type: 'expense', amount: 50 })).toMatchObject({
      id: 2,
      currencyCode: 'CNY',
    });
  });
});
