/* global jest, beforeEach, afterEach, describe, test, expect */
jest.mock('../../src/config/db', () => ({
  getConnection: jest.fn(), pool: { query: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({}));
jest.mock('../../src/config/accountingConfig', () => ({ accountingConfig: {} }));
jest.mock('../../src/config/financeConfig', () => ({ financeConfig: {} }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({}));
jest.mock('../../src/services/finance/VoucherReversalService', () => ({}));
jest.mock('../../src/services/finance/SettlementCashService', () => ({}));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const ar = require('../../src/models/ar');
const ap = require('../../src/models/ap');
const { fromPaymentListQuery, fromReceiptListQuery } = require('../../src/utils/finance/invoiceFieldMap');

let fixture, connection;
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.function('DATE_FORMAT', (value, _format) => value);
  fixture.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE ar_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT);
    CREATE TABLE ap_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT);
    CREATE TABLE ar_receipt_items (id INTEGER PRIMARY KEY, receipt_id INTEGER, invoice_id INTEGER);
    CREATE TABLE ap_payment_items (id INTEGER PRIMARY KEY, payment_id INTEGER, invoice_id INTEGER);
    INSERT INTO customers VALUES (7, 'O''Reilly 客户'), (9, '其他客户');
    INSERT INTO suppliers VALUES (7, 'O''Reilly 供应商'), (9, '其他供应商');
    INSERT INTO ar_invoices VALUES (11, 'AR-FIRST'), (12, 'AR-SECOND');
    INSERT INTO ap_invoices VALUES (11, 'AP-FIRST'), (12, 'AP-SECOND');
  `);
  const sharedColumns = `total_amount NUMERIC, payment_method TEXT, reference_number TEXT,
    bank_account_id INTEGER, notes TEXT, status TEXT, voided_at TEXT, voided_by INTEGER,
    void_reason TEXT, created_by INTEGER, updated_by INTEGER, created_at TEXT, updated_at TEXT,
    refund_request_id INTEGER, currency_code TEXT, exchange_rate NUMERIC, base_amount NUMERIC,
    idempotency_key TEXT, idempotency_hash TEXT`;
  for (const [table, prefix, partner] of [
    ['ar_receipts', 'receipt', 'customer'], ['ap_payments', 'payment', 'supplier'],
  ]) {
    fixture.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, ${prefix}_number TEXT,
      ${prefix}_date TEXT, ${partner}_id INTEGER, ${sharedColumns})`);
    const insert = fixture.prepare(`INSERT INTO ${table}
      (id, ${prefix}_number, ${prefix}_date, ${partner}_id, status, created_by, total_amount)
      VALUES (?, ?, ?, ?, ?, ?, 100)`);
    insert.run(1, `${prefix}-1`, '2026-10-01', 7, 'normal', 7);
    insert.run(2, `${prefix}-2`, '2026-10-02', 7, 'normal', 7);
    insert.run(3, `${prefix}-3`, '2026-09-30', 7, 'normal', 7);
    insert.run(4, `${prefix}-4`, '2026-10-04', 7, 'normal', 99);
    insert.run(5, `${prefix}-5`, '2026-10-05', 7, 'voided', 7);
    insert.run(6, `${prefix}-6`, '2026-10-06', 9, 'normal', 7);
    insert.run(7, `${prefix}-7`, '2026-10-07', 999, 'normal', 7);
  }
  fixture.exec(`
    INSERT INTO ar_receipt_items VALUES (1, 1, 11), (2, 1, 12), (3, 6, 12);
    INSERT INTO ap_payment_items VALUES (1, 1, 11), (2, 1, 12), (3, 6, 12);
  `);
  const query = jest.fn(async (sql, params) => [fixture.prepare(sql).all(...params)]);
  connection = { query, execute: query, release: jest.fn() };
  db.getConnection.mockResolvedValue(connection);
  db.pool.query.mockImplementation(query);
  db.pool.execute.mockImplementation(query);
});
afterEach(() => fixture.close());

describe.each([
  { kind: 'ar', map: fromReceiptListQuery, getList: ar.getReceipts, records: 'receipts', prefix: 'receipt', alias: 'r', invoicePrefix: 'AR' },
  { kind: 'ap', map: fromPaymentListQuery, getList: ap.getPayments, records: 'payments', prefix: 'payment', alias: 'p', invoicePrefix: 'AP' },
])('$kind settlement keyword search', ({ map, getList, records, prefix, alias, invoicePrefix }) => {
  test('accepts trimmed keyword and legacy search while preserving existing filters', () => {
    expect(map({ keyword: " O'Reilly ", status: 'normal', startDate: '2026-10-01' }))
      .toEqual({ keyword: "O'Reilly", status: 'normal', start_date: '2026-10-01' });
    expect(map({ search: '  legacy  ' })).toEqual({ keyword: 'legacy' });
    expect(map({ keyword: ' preferred ', search: 'legacy' })).toEqual({ keyword: 'preferred' });
    expect(map({ keyword: ' ', search: ' ' })).toEqual({});
  });

  test('party keyword keeps dates, status, data scope and paginated totals aligned with bound parameters', async () => {
    const filters = { ...map({ keyword: "O'Reilly", status: 'normal', startDate: '2026-10-01', endDate: '2026-10-24' }),
      scopeClause: { join: '', where: ` AND ${alias}.created_by = ?`, params: [7] } };
    const first = await getList(filters, 1, 1);
    const second = await getList(filters, 2, 1);
    expect(first[records].map(row => row.id)).toEqual([2]);
    expect(second[records].map(row => row.id)).toEqual([1]);
    expect(first.pagination).toEqual({ total: 2, page: 1, pageSize: 1, totalPages: 2 });
    expect(second.pagination.total).toBe(2);
    for (const [sql, params] of connection.query.mock.calls) {
      expect(sql).not.toContain("O'Reilly");
      expect(params).toEqual(["%O'Reilly%", "%O'Reilly%", "%O'Reilly%", '2026-10-01', '2026-10-24', 'normal', 7]);
    }
  });

  test('searches a settlement number with missing partner master data', async () => {
    const result = await getList(map({ keyword: `${prefix}-7` }));
    expect(result[records].map(row => row.id)).toEqual([7]);
    expect(result.pagination.total).toBe(1);
  });

  test('searches every linked invoice without duplicate settlement rows or a mismatched total', async () => {
    const result = await getList(map({ keyword: `${invoicePrefix}-SECOND` }));
    expect(result[records].map(row => row.id)).toEqual([6, 1]);
    expect(result.pagination.total).toBe(2);
  });
});
