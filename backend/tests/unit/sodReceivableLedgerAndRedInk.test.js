const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const db = require('../../src/config/db');
const { getProfile, permissionAllowed, menuAllowed } = require('../../src/authorization/roleAccessProfiles');
const budgetController = require('../../src/controllers/business/finance/budgetController');
const budgetModel = require('../../src/models/budget');
const FinancialLedgerService = require('../../src/services/business/FinancialLedgerService');
const CounterpartyOffsetService = require('../../src/services/finance/CounterpartyOffsetService');
const { normalizeEntryItems } = require('../../src/utils/finance/entryDataIntegrity');

describe('Step 8: Accountant/Cashier SoD, Budget Self-Approval Gate, Receivable Sub-Ledger, Red-Ink & Statement', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('SoD: accountant cannot execute AR receipt / AP payment / Expense payment; cashier can execute treasury settlement', () => {
    const accountant = getProfile('accountant');
    const cashier = getProfile('cashier');
    const manager = getProfile('finance_manager');

    expect(permissionAllowed('finance:entries:create', accountant)).toBe(true);
    expect(permissionAllowed('finance:ar:create', accountant)).toBe(true);
    expect(permissionAllowed('finance:ap:create', accountant)).toBe(true);
    expect(permissionAllowed('finance:ar:receive', accountant)).toBe(false);
    expect(permissionAllowed('finance:ap:pay', accountant)).toBe(false);
    expect(permissionAllowed('finance:expenses:pay', accountant)).toBe(false);

    expect(permissionAllowed('finance:ar:receive', cashier)).toBe(true);
    expect(permissionAllowed('finance:ap:pay', cashier)).toBe(true);
    expect(permissionAllowed('finance:expenses:pay', cashier)).toBe(true);
    expect(permissionAllowed('finance:entries:create', cashier)).toBe(false);
    expect(menuAllowed({ path: '/finance/ar/receipts', permission: 'finance:ar:view' }, cashier)).toBe(true);
    expect(menuAllowed({ path: '/finance/ap/payments', permission: 'finance:ap:view' }, cashier)).toBe(true);

    expect(permissionAllowed('finance:ar:receive', manager)).toBe(true);
    expect(permissionAllowed('finance:ap:pay', manager)).toBe(true);
  });

  test('Budget SoD: creator cannot approve their own budget', async () => {
    jest.spyOn(budgetModel, 'getBudgetById').mockResolvedValue({
      id: 12,
      status: 'pending_approval',
      created_by: 7,
    });
    jest.spyOn(budgetModel, 'isBudgetStatus').mockReturnValue(true);
    const updateSpy = jest.spyOn(budgetModel, 'updateBudgetStatus').mockResolvedValue(true);

    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await budgetController.approveBudget(
      { params: { id: '12' }, body: { approved: true }, user: { id: 7, is_super_admin: 0 } },
      res
    );

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: 'SEPARATION_OF_DUTIES' })
    );
    expect(updateSpy).not.toHaveBeenCalled();
  });

  test('Red-ink voucher: normalizeEntryItems accepts negative same-side red-ink amounts when balanced', () => {
    const redInkSameSide = normalizeEntryItems([
      { account_id: 6602, debit_amount: '-500.00', credit_amount: 0 },
      { account_id: 100201, debit_amount: 0, credit_amount: '-500.00' },
    ]);
    expect(redInkSameSide[0].debit_amount).toBe(-500);
    expect(redInkSameSide[1].credit_amount).toBe(-500);

    // Classic PRC interest income on 6603 debit negative + 1002 debit positive -> sum(debit)=0 == sum(credit)=0!
    const redInkInterest = normalizeEntryItems([
      { account_id: 100201, debit_amount: '120.50', credit_amount: 0 },
      { account_id: 660302, debit_amount: '-120.50', credit_amount: 0 },
    ]);
    expect(redInkInterest[0].debit_amount + redInkInterest[1].debit_amount).toBe(0);
  });

  test('Receivable Sub-Ledger & Customer Reconciliation Statement compute chronological running balances', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE customers (id INTEGER PRIMARY KEY, code TEXT, name TEXT, contact_person TEXT, contact_phone TEXT);
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        parent_id INTEGER,
        is_debit INTEGER,
        is_active INTEGER,
        currency_code TEXT,
        opening_debit REAL,
        opening_credit REAL,
        opening_balance_date TEXT
      );
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        entry_date TEXT,
        entry_number TEXT,
        voucher_word TEXT,
        voucher_number INTEGER,
        description TEXT,
        is_posted INTEGER
      );
      CREATE TABLE gl_entry_items (
        id INTEGER PRIMARY KEY,
        entry_id INTEGER,
        line_number INTEGER,
        account_id INTEGER,
        customer_id INTEGER,
        supplier_id INTEGER,
        debit_amount REAL,
        credit_amount REAL,
        description TEXT
      );
      CREATE TABLE ar_invoices (
        id INTEGER PRIMARY KEY,
        invoice_number TEXT,
        customer_id INTEGER,
        invoice_date TEXT,
        total_amount REAL,
        tax_amount REAL,
        currency_code TEXT,
        status TEXT,
        notes TEXT
      );
      CREATE TABLE ar_receipts (
        id INTEGER PRIMARY KEY,
        receipt_number TEXT,
        customer_id INTEGER,
        receipt_date TEXT,
        total_amount REAL,
        payment_method TEXT,
        is_advance INTEGER,
        currency_code TEXT,
        status TEXT,
        notes TEXT
      );
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);

      INSERT INTO customers VALUES (5, 'C005', '比亚迪汽车', '王经理', '13800000000');
      INSERT INTO gl_accounts VALUES
        (11, '1122', '应收账款', NULL, 1, 1, 'CNY', 0, 0, NULL),
        (12, '112201', '应收账款-人民币', 11, 1, 1, 'CNY', 0, 0, NULL);
      INSERT INTO gl_entries VALUES (1, '2026-11-05', 'GL-1', '记', 1, '销售开票', 1);
      INSERT INTO gl_entry_items VALUES (1, 1, 1, 12, 5, NULL, 1130, 0, '销售应收');

      INSERT INTO ar_invoices VALUES
        (1, 'AR-OLD', 5, '2026-10-20', 500, 50, 'CNY', '已确认', '上月结转'),
        (2, 'AR-NOV', 5, '2026-11-05', 1130, 130, 'CNY', '已确认', '本月发货');
      INSERT INTO ar_receipts VALUES
        (1, 'RC-NOV', 5, '2026-11-12', 630, '银行转账', 0, 'CNY', 'normal', '回款');
    `);

    const exec = async (sql, params = []) => {
      if (/^(SET TRANSACTION|START TRANSACTION)/i.test(sql.trim())) return [[]];
      const cleaned = sql.replace(/DATE_FORMAT\(([^,]+),\s*'%Y-%m-%d'\)/gi, '$1');
      return [sqlite.prepare(cleaned).all(...params)];
    };
    const conn = { execute: exec, query: exec, commit: jest.fn(), rollback: jest.fn(), release: jest.fn() };
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = exec;

    try {
      const ledger = await FinancialLedgerService.getLedger('receivable', {
        startMonth: '2026-11',
        endMonth: '2026-11',
        customerId: '5',
      });
      expect(ledger.title).toBe('应收账款明细分类账');
      expect(ledger.summary.totalDebit).toBe(1130);
      expect(ledger.rows.some((r) => r.customerName === '比亚迪汽车')).toBe(true);

      const stmt = await CounterpartyOffsetService.getReconciliationStatement('ar', {
        customerId: 5,
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        currencyCode: 'CNY',
      });
      expect(stmt.summary).toEqual({
        openingBalance: 500,
        periodInvoiced: 1130,
        periodSettled: 630,
        closingBalance: 1000,
      });
      expect(stmt.lines).toHaveLength(2);
      expect(stmt.lines[1].runningBalance).toBe(1000);
    } finally {
      sqlite.close();
    }
  });
});
