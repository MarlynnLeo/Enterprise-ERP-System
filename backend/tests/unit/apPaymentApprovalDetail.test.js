jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({ denyUnlessAccess: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const apModel = require('../../src/models/ap');
const controller = require('../../src/controllers/business/finance/apController');
const { toPaymentApi } = require('../../src/utils/finance/invoiceFieldMap');

describe('payment detail preserves the stored approval link through the model and API', () => {
  let fixture;

  beforeEach(() => {
    jest.clearAllMocks();
    ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
    fixture = new DatabaseSync(':memory:');
    fixture.function('DATE_FORMAT', (value, format) =>
      value == null ? null : String(value).slice(0, format === '%Y-%m-%d' ? 10 : 19)
    );
    fixture.exec(`
      CREATE TABLE ap_payments (
        id INTEGER PRIMARY KEY, payment_number TEXT, supplier_id INTEGER, payment_date TEXT,
        total_amount NUMERIC, currency_code TEXT, exchange_rate NUMERIC, base_amount NUMERIC,
        payment_method TEXT, reference_number TEXT, bank_account_id INTEGER, approval_id INTEGER,
        notes TEXT, status TEXT, voided_at TEXT, voided_by INTEGER, void_reason TEXT, created_at TEXT
      );
      INSERT INTO ap_payments VALUES
        (1,'PAY-APPROVED',9,'2026-11-06',60000,'CNY',1,60000,'bank_transfer',
          'REF-1',7,42,'经独立审核','normal',NULL,NULL,NULL,'2026-11-06 08:00:00'),
        (2,'PAY-ORDINARY',9,'2026-11-06',100,'CNY',1,100,'cash',
          NULL,NULL,NULL,NULL,'normal',NULL,NULL,NULL,'2026-11-06 08:00:00');
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
      INSERT INTO suppliers VALUES (9,'供应商甲');
      CREATE TABLE bank_accounts (id INTEGER PRIMARY KEY, account_name TEXT);
      INSERT INTO bank_accounts VALUES (7,'人民币账户');
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT);
      CREATE TABLE ap_invoices (id INTEGER PRIMARY KEY, invoice_number TEXT);
      INSERT INTO ap_invoices VALUES (8,'INV-8');
      CREATE TABLE ap_payment_items (
        id INTEGER PRIMARY KEY, payment_id INTEGER, invoice_id INTEGER, amount NUMERIC,
        discount_amount NUMERIC, created_at TEXT, base_settlement_amount NUMERIC
      );
      INSERT INTO ap_payment_items VALUES
        (11,1,8,60000,50,'2026-11-06 08:00:00',60050),
        (12,2,8,100,0,'2026-11-06 08:00:00',100);
    `);
    db.pool.execute.mockImplementation(async (sql, params = []) => [
      fixture.prepare(sql).all(...params),
    ]);
  });

  afterEach(() => fixture.close());

  test('the real detail SELECT and HTTP mapper expose approvalId with payment amounts and items', async () => {
    const req = { params: { id: '1' }, user: { id: 2 } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };

    await controller.getPaymentById(req, res);

    expect(ScopeGuard.denyUnlessAccess).toHaveBeenCalledWith(
      res,
      db.pool,
      req,
      'ap_payment',
      1,
      expect.any(String)
    );
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: expect.objectContaining({
          id: 1,
          approvalId: 42,
          paymentNumber: 'PAY-APPROVED',
          supplierId: 9,
          supplierName: '供应商甲',
          amount: 60000,
          totalAmount: 60000,
          bankAccountId: 7,
          invoiceId: 8,
          items: [
            expect.objectContaining({
              id: 11,
              invoiceId: 8,
              amount: 60000,
              discountAmount: 50,
              baseSettlementAmount: 60050,
            }),
          ],
        }),
      })
    );
  });

  test('ordinary payments return an explicit null link and retain their details', async () => {
    const payment = toPaymentApi(await apModel.getPaymentById(2));

    expect(payment).toMatchObject({
      approvalId: null,
      amount: 100,
      items: [{ invoiceId: 8, amount: 100, discountAmount: 0 }],
    });
    expect(await apModel.getPaymentById(999)).toBeNull();
  });

  test('the mapper retains an approval link that is already camelCase', () => {
    expect(toPaymentApi({ id: 1, approvalId: 42 })).toMatchObject({ approvalId: 42 });
  });
});
