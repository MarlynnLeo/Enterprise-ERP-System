const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorUserId: jest.fn().mockResolvedValue(1),
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn().mockResolvedValue('SET20261101001'),
}));

const db = require('../../src/config/db');
const financeModel = require('../../src/models/finance');
const apModel = require('../../src/models/ap');
const CounterpartyOffsetService = require('../../src/services/finance/CounterpartyOffsetService');
const FinanceIntegrationService = require('../../src/services/external/FinanceIntegrationService');
const BankBalanceService = require('../../src/services/business/BankBalanceService');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');

describe('Step 6: Counterparty Credit-Note Offset, Advances (2203/1123), GR/IR PPV & Outsourced VAT', () => {
  let sqlite;

  const makeSqliteConn = (database) => {
    const exec = async (sql, params = []) => {
      const cleaned = sql
        .replace(/\bNOW\(\)/gi, "datetime('now')")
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

  test('offsetCreditNote nets AR credit note against positive AR invoice without bank cash and settles FX diff', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER,
        is_locked INTEGER,
        status TEXT
      );
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        parent_id INTEGER,
        is_active INTEGER,
        currency_code TEXT
      );
      CREATE TABLE ar_invoices (
        id INTEGER PRIMARY KEY,
        invoice_number TEXT,
        customer_id INTEGER,
        invoice_date TEXT,
        due_date TEXT,
        total_amount REAL,
        paid_amount REAL,
        balance_amount REAL,
        currency_code TEXT,
        exchange_rate REAL,
        status TEXT,
        updated_by INTEGER,
        updated_at TEXT
      );
      CREATE TABLE ar_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_number TEXT,
        customer_id INTEGER,
        receipt_date TEXT,
        total_amount REAL,
        payment_method TEXT,
        bank_account_id INTEGER,
        currency_code TEXT,
        exchange_rate REAL,
        base_amount REAL,
        notes TEXT,
        status TEXT,
        created_by INTEGER
      );
      CREATE TABLE ar_receipt_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_id INTEGER,
        invoice_id INTEGER,
        amount REAL,
        discount_amount REAL
      );

      INSERT INTO gl_periods VALUES (1, '2026-11', '2026-11-01', '2026-11-30', 0, 0, 'open');
      INSERT INTO gl_accounts VALUES
        (11, '1122', '应收账款', NULL, 1, 'CNY'),
        (12, '112202', '应收账款-美元', 11, 1, 'USD'),
        (66, '660304', '财务费用-汇兑损益', NULL, 1, 'CNY');
      INSERT INTO ar_invoices VALUES
        (101, 'AR-POS-001', 9, '2026-11-02', '2026-12-02', 1000, 0, 1000, 'USD', 7.20, '已确认', 1, '2026-11-02'),
        (102, 'AR-CN-001', 9, '2026-11-05', '2026-11-05', -300, 0, -300, 'USD', 7.10, '已确认', 1, '2026-11-05');
    `);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;
    const createEntrySpy = jest.spyOn(financeModel, 'createEntry').mockResolvedValue(501);
    const linkSpy = jest.spyOn(DocumentLinkService, 'createLink').mockResolvedValue();

    const res = await CounterpartyOffsetService.offsetCreditNote(
      'ar',
      { creditInvoiceId: 102, targetInvoiceId: 101, amount: 300, offsetDate: '2026-11-10' },
      1,
      conn
    );

    expect(res).toMatchObject({
      offsetAmount: 300,
      creditInvoiceBalance: 0,
      targetInvoiceBalance: 700,
      fxEntryId: 501,
    });

    const posInv = sqlite.prepare('SELECT paid_amount, balance_amount, status FROM ar_invoices WHERE id = 101').get();
    const cnInv = sqlite.prepare('SELECT paid_amount, balance_amount, status FROM ar_invoices WHERE id = 102').get();
    expect(posInv).toEqual({ paid_amount: 300, balance_amount: 700, status: '部分付款' });
    expect(cnInv).toEqual({ paid_amount: -300, balance_amount: 0, status: '已付款' });

    // 300 * (7.20 - 7.10) = 30 CNY -> Cr 112202 30 / Dr 660304 30
    expect(createEntrySpy).toHaveBeenCalledTimes(1);
    expect(createEntrySpy.mock.calls[0][1]).toEqual([
      expect.objectContaining({ account_id: 12, debit_amount: 0, credit_amount: 30, customer_id: 9 }),
      expect.objectContaining({ account_id: 66, debit_amount: 30, credit_amount: 0 }),
    ]);

    createEntrySpy.mockRestore();
    linkSpy.mockRestore();
  });

  test('createAdvance & applyAdvanceToInvoice post 2203 advance receipt and clear 2203 into 112201', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER,
        is_locked INTEGER,
        status TEXT
      );
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        parent_id INTEGER,
        is_active INTEGER,
        currency_code TEXT
      );
      CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY,
        account_number TEXT,
        account_name TEXT,
        bank_name TEXT,
        currency_code TEXT,
        current_balance REAL,
        gl_account_id INTEGER,
        is_active INTEGER
      );
      CREATE TABLE bank_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_number TEXT,
        bank_account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount REAL,
        counterparty TEXT,
        description TEXT,
        reference_number TEXT,
        category TEXT,
        is_reconciled INTEGER,
        status TEXT,
        created_by INTEGER
      );
      CREATE TABLE ar_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_number TEXT,
        customer_id INTEGER,
        receipt_date TEXT,
        total_amount REAL,
        applied_amount REAL,
        is_advance INTEGER,
        order_id INTEGER,
        payment_method TEXT,
        reference_number TEXT,
        bank_account_id INTEGER,
        currency_code TEXT,
        exchange_rate REAL,
        base_amount REAL,
        notes TEXT,
        status TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        updated_at TEXT
      );
      CREATE TABLE ar_receipt_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_id INTEGER,
        invoice_id INTEGER,
        amount REAL,
        discount_amount REAL
      );
      CREATE TABLE ar_invoices (
        id INTEGER PRIMARY KEY,
        invoice_number TEXT,
        customer_id INTEGER,
        due_date TEXT,
        total_amount REAL,
        paid_amount REAL,
        balance_amount REAL,
        currency_code TEXT,
        exchange_rate REAL,
        status TEXT,
        updated_by INTEGER,
        updated_at TEXT
      );

      INSERT INTO gl_periods VALUES (1, '2026-11', '2026-11-01', '2026-11-30', 0, 0, 'open');
      INSERT INTO gl_accounts VALUES
        (10, '100201', '银行存款-工行基本户', NULL, 1, 'CNY'),
        (11, '112201', '应收账款-人民币', NULL, 1, 'CNY'),
        (22, '2203', '预收账款', NULL, 1, 'CNY');
      INSERT INTO customers VALUES (5, '博世汽车');
      INSERT INTO bank_accounts VALUES (3, '100201', '工行基本户', '中国工商银行', 'CNY', 50000, 10, 1);
      INSERT INTO ar_invoices VALUES (201, 'AR20261115001', 5, '2026-12-15', 800, 0, 800, 'CNY', 1, '已确认', 1, '2026-11-15');
    `);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;
    const syncSpy = jest.spyOn(BankBalanceService, 'syncAccountBalance').mockResolvedValue();
    const createEntrySpy = jest
      .spyOn(financeModel, 'createEntry')
      .mockResolvedValueOnce(601)
      .mockResolvedValueOnce(602);

    const adv = await CounterpartyOffsetService.createAdvance(
      'ar',
      { partnerId: 5, bankAccountId: 3, amount: 500, date: '2026-11-03', currencyCode: 'CNY' },
      1,
      conn
    );
    expect(adv).toMatchObject({ amount: 500, entryId: 601 });
    expect(createEntrySpy.mock.calls[0][1]).toEqual([
      expect.objectContaining({ account_id: 10, debit_amount: 500, credit_amount: 0 }),
      expect.objectContaining({ account_id: 22, debit_amount: 0, credit_amount: 500, customer_id: 5 }),
    ]);
    expect(syncSpy).toHaveBeenCalledWith(conn, 3);

    const applied = await CounterpartyOffsetService.applyAdvanceToInvoice(
      'ar',
      adv.id,
      { invoiceId: 201, amount: 500, applyDate: '2026-11-16' },
      1,
      conn
    );
    expect(applied).toMatchObject({
      appliedAmount: 500,
      remainingAdvanceAmount: 0,
      invoiceBalanceAmount: 300,
      invoiceStatus: '部分付款',
      entryId: 602,
    });
    expect(createEntrySpy.mock.calls[1][1]).toEqual([
      expect.objectContaining({ account_id: 22, debit_amount: 500, credit_amount: 0, customer_id: 5 }),
      expect.objectContaining({ account_id: 11, debit_amount: 0, credit_amount: 500, customer_id: 5 }),
    ]);

    syncSpy.mockRestore();
    createEntrySpy.mockRestore();
  });

  test('AP invoice confirmation clears exact GR/IR (220201) accrued value and posts PPV difference to 1403', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE finance_account_mapping (
        id INTEGER PRIMARY KEY,
        business_type TEXT,
        transaction_type TEXT,
        supplier_category_id INTEGER,
        customer_category_id INTEGER,
        product_category_id INTEGER,
        debit_account_id INTEGER,
        credit_account_id INTEGER,
        is_default INTEGER,
        is_active INTEGER
      );
      CREATE TABLE purchase_receipts (
        id INTEGER PRIMARY KEY,
        receipt_no TEXT,
        order_id INTEGER,
        department_id INTEGER,
        project_id INTEGER,
        deleted_at TEXT
      );
      CREATE TABLE users (id INTEGER PRIMARY KEY, status TEXT);
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER,
        is_locked INTEGER,
        status TEXT
      );
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        parent_id INTEGER,
        is_active INTEGER,
        currency_code TEXT
      );
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        entry_number TEXT,
        document_type TEXT,
        document_number TEXT,
        is_posted INTEGER,
        is_reversed INTEGER
      );
      CREATE TABLE inventory_posting_documents (
        id INTEGER PRIMARY KEY,
        source_type TEXT,
        source_id INTEGER,
        total_value REAL,
        finance_status TEXT,
        reversed_at TEXT
      );
      CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE ap_invoices (
        id INTEGER PRIMARY KEY,
        invoice_number TEXT,
        supplier_invoice_number TEXT,
        supplier_id INTEGER,
        invoice_date TEXT,
        due_date TEXT,
        total_amount REAL,
        amount_excluding_tax REAL,
        tax_amount REAL,
        tax_rate REAL,
        paid_amount REAL,
        balance_amount REAL,
        currency_code TEXT,
        exchange_rate REAL,
        status TEXT,
        terms TEXT,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT,
        source_type TEXT,
        source_id INTEGER,
        created_by INTEGER,
        updated_by INTEGER,
        approved_by INTEGER,
        approved_at TEXT
      );
      CREATE TABLE ap_invoice_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER,
        material_id INTEGER,
        description TEXT,
        quantity REAL,
        unit_price REAL,
        amount REAL
      );

      INSERT INTO users VALUES (1, 'active');
      INSERT INTO suppliers VALUES (15, '精工钢材');
      INSERT INTO gl_periods VALUES (1, '2026-11', '2026-11-01', '2026-11-30', 0, 0, 'open');
      INSERT INTO gl_accounts VALUES
        (2200, '2202', '应付账款', NULL, 1, 'CNY'),
        (2201, '220201', '应付账款-暂估', 2200, 1, 'CNY'),
        (2202, '220202', '应付账款-人民币', 2200, 1, 'CNY'),
        (1403, '1403', '原材料', NULL, 1, 'CNY'),
        (2221, '222101001', '应交增值税-进项税额', NULL, 1, 'CNY');
      INSERT INTO inventory_posting_documents VALUES
        (10, 'purchase_receipt', 77, 1000.00, 'approved', NULL);
      INSERT INTO ap_invoices VALUES
        (50, 'AP-PPV-001', NULL, 15, '2026-11-20', '2026-12-20', 1186.5, 1050, 136.5, 0.13, 0, 1186.5, 'CNY', 1, '草稿', NULL, NULL, '2026-11-20', '2026-11-20', 'purchase_receipt', 77, 2, 2, NULL, NULL);
    `);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;
    const AccountMappingService = require('../../src/services/finance/AccountMappingService');
    const invoiceVoucherLines = require('../../src/services/finance/invoiceVoucherLines');
    const mappingSpy = jest.spyOn(AccountMappingService, 'getDefaultMapping').mockResolvedValue(null);
    const metaSpy = jest.spyOn(invoiceVoucherLines, 'loadInvoiceLineMetadata').mockResolvedValue({});
    const createEntrySpy = jest.spyOn(financeModel, 'createEntry').mockImplementation(async () => {
      sqlite.prepare('INSERT INTO gl_entries VALUES (888, ?, ?, ?, 1, 0)').run('APV-001', 'purchase_invoice', 'AP-PPV-001');
      return 888;
    });
    const linkSpy = jest.spyOn(DocumentLinkService, 'createLink').mockResolvedValue();

    // Accrued receipt was 1000.00, actual supplier invoice net = 1050.00 + VAT 136.50 = 1186.50
    await apModel.updateInvoiceStatus(50, '已确认', { userId: 1 });

    expect(createEntrySpy).toHaveBeenCalledTimes(1);
    const postedLines = createEntrySpy.mock.calls[0][1];
    // 220201 cleared for exact 1000.00; PPV 50.00 to 1403; VAT 136.50 to 2221; AP 1186.50 to 2202
    expect(postedLines).toEqual([
      expect.objectContaining({ account_id: 2201, debit_amount: 1000, credit_amount: 0 }),
      expect.objectContaining({ account_id: 1403, debit_amount: 50, credit_amount: 0 }),
      expect.objectContaining({ account_id: 2221, debit_amount: 136.5, credit_amount: 0 }),
      expect.objectContaining({ account_id: 2202, debit_amount: 0, credit_amount: 1186.5 }),
    ]);

    mappingSpy.mockRestore();
    metaSpy.mockRestore();
    createEntrySpy.mockRestore();
    linkSpy.mockRestore();
  });

  test('generateAPInvoiceFromOutsourcedReceipt splits input VAT and propagates currency when configured', async () => {
    const conn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM outsourced_processing_receipts opr')) {
          return [[{
            id: 66,
            receipt_no: 'OPR-VAT-01',
            processing_id: 20,
            supplier_id: 8,
            supplier_name: '电镀加工厂',
            receipt_date: '2026-11-22',
            operator: 'admin',
            status: 'completed',
          }]];
        }
        if (sql.includes('FROM outsourced_processing_receipt_items')) {
          return [[{
            id: 1,
            product_id: 301,
            product_code: 'P-301',
            product_name: '电镀件',
            unit: '件',
            actual_quantity: 100,
            unit_price: 10,
          }]];
        }
        if (sql.includes('FROM outsourced_processings')) {
          return [[{ currency_code: 'CNY', exchange_rate: 1, tax_rate: 0.13 }]];
        }
        if (sql.includes('FROM users')) return [[{ id: 1 }]];
        return [{ affectedRows: 1 }];
      }),
    };

    jest.spyOn(FinanceIntegrationService, 'requireApprovedInventoryPosting').mockResolvedValue({ id: 99 });
    jest.spyOn(FinanceIntegrationService, 'getOutsourcedReceiptCostAllocation').mockResolvedValue({
      processingFee: 1000,
      allocatedMaterialCost: 400,
      totalInventoryValue: 1400,
    });
    jest.spyOn(FinanceIntegrationService, 'findExistingInvoiceBySource').mockResolvedValue(null);
    jest.spyOn(FinanceIntegrationService, 'releaseStaleInactiveSource').mockResolvedValue();
    jest.spyOn(FinanceIntegrationService, 'resolveAccountIds').mockImplementation(async (keys) => {
      if (keys.includes('VAT_INPUT_TAX')) return { VAT_INPUT_TAX: 222101001 };
      return { ACCOUNTS_PAYABLE: 220202, GR_IR: 220201 };
    });
    jest.spyOn(FinanceIntegrationService, 'loadConfigurations').mockResolvedValue();
    jest.spyOn(FinanceIntegrationService, 'generateInvoiceNumber').mockResolvedValue('AP-OUT-001');
    jest.spyOn(FinanceIntegrationService, 'getCurrentPeriod').mockResolvedValue({ id: 1 });
    jest.spyOn(FinanceIntegrationService, 'resolvePartyPaymentTermDays').mockResolvedValue(30);
    const createInvSpy = jest.spyOn(apModel, 'createInvoice').mockResolvedValue(901);
    jest.spyOn(DocumentLinkService, 'createLink').mockResolvedValue();

    const res = await FinanceIntegrationService.generateAPInvoiceFromOutsourcedReceipt(
      { id: 66 },
      1,
      { force: true, connection: conn }
    );
    expect(res).toMatchObject({
      invoiceId: 901,
      amount: 1130,
      currencyCode: 'CNY',
    });
    expect(createInvSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        amount_excluding_tax: 1000,
        tax_amount: 130,
        tax_rate: 0.13,
        total_amount: 1130,
        gl_entry: expect.objectContaining({
          payable_account_id: 220202,
          purchase_cost_account_id: 220201,
          input_tax_account_id: 222101001,
        }),
      }),
      conn
    );

    jest.restoreAllMocks();
  });
});
