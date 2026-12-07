const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorUserId: jest.fn().mockResolvedValue(1),
  resolveActorLabel: jest.fn().mockResolvedValue('tester'),
}));

const db = require('../../src/config/db');
const financeModel = require('../../src/models/finance');
const assetsModel = require('../../src/models/assets');
const expenseModel = require('../../src/models/expense');
const AssetCostSourceService = require('../../src/services/business/AssetCostSourceService');
const InventoryCostService = require('../../src/services/business/InventoryCostService');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');
const CodeGeneratorService = require('../../src/services/business/CodeGeneratorService');
const {
  calculateDepreciationSnapshot,
  nextMonthFirstDay,
} = require('../../src/utils/finance/assetDepreciation');

describe('Step 7: Fixed Asset CAS 4/42, AP Invoice Capitalization, Expense Accrual/VAT & Inventory 190101', () => {
  let sqlite;

  const makeSqliteConn = (database) => {
    const exec = async (sql, params = []) => {
      const cleaned = sql
        .replace(/\bNOW\(\)/gi, "datetime('now')")
        .replace(/DATE_FORMAT\(([^,]+),\s*'%Y-%m'\)/gi, "strftime('%Y-%m', $1)")
        .replace(/\s+LOCK IN SHARE MODE/gi, '')
        .replace(/\s+FOR UPDATE/gi, '');
      const safeParams = params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));
      const stmt = database.prepare(cleaned);
      if (/^\s*(SELECT|WITH)/i.test(cleaned)) {
        return [stmt.all(...safeParams)];
      }
      const res = stmt.run(...safeParams);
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
    jest.restoreAllMocks();
  });

  test('CAS 4 Art. 18: nextMonthFirstDay sets new asset depreciation_start_date so acquisition month = 0 and next month depreciates', async () => {
    expect(nextMonthFirstDay('2026-10-18')).toBe('2026-11-01');
    expect(nextMonthFirstDay('2026-12-25')).toBe('2027-01-01');

    const newCard = {
      acquisition_date: '2026-10-18',
      depreciation_start_date: nextMonthFirstDay('2026-10-18'),
      acquisition_cost: 12000,
      salvage_value: 0,
      useful_life: 12,
      depreciation_method: 'straight_line',
      accumulated_depreciation: 0,
      impairment_amount: 0,
    };
    expect(calculateDepreciationSnapshot(newCard, '2026-10-01').depreciationAmount).toBe(0);
    expect(calculateDepreciationSnapshot(newCard, '2026-11-01').depreciationAmount).toBe(1000);
  });

  test('submitDepreciation routes workshop dept to 5101, sales dept to 6601, and admin dept to 660209', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_periods (id INTEGER PRIMARY KEY, start_date TEXT, end_date TEXT, is_closed INTEGER, is_locked INTEGER);
      CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT, parent_id INTEGER, is_active INTEGER, currency_code TEXT);
      CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT);
      CREATE TABLE fixed_assets (
        id INTEGER PRIMARY KEY,
        asset_code TEXT,
        asset_name TEXT,
        asset_type TEXT,
        category_id INTEGER,
        acquisition_date TEXT,
        acquisition_cost REAL,
        depreciation_method TEXT,
        useful_life INTEGER,
        salvage_value REAL,
        current_value REAL,
        accumulated_depreciation REAL,
        impairment_amount REAL,
        location_id TEXT,
        department_id INTEGER,
        custodian TEXT,
        status TEXT,
        audit_status TEXT,
        audited_by TEXT,
        audited_at TEXT,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT,
        depreciation_start_date TEXT,
        depreciation_end_date TEXT,
        last_depreciation_date TEXT,
        net_value REAL
      );
      CREATE TABLE fixed_asset_depreciation_details (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_id INTEGER,
        depreciation_date TEXT,
        depreciation_amount REAL,
        accumulated_depreciation REAL,
        net_value REAL,
        book_value_before REAL,
        book_value_after REAL,
        voucher_no TEXT,
        entry_id INTEGER,
        notes TEXT
      );

      INSERT INTO gl_periods VALUES (1, '2026-11-01', '2026-11-30', 0, 0);
      INSERT INTO gl_accounts VALUES
        (5101, '5101', '制造费用', NULL, 1, 'CNY'),
        (6601, '6601', '销售费用', NULL, 1, 'CNY'),
        (6602, '660209', '管理费用-折旧费', NULL, 1, 'CNY'),
        (1602, '1602', '累计折旧', NULL, 1, 'CNY');
      INSERT INTO departments VALUES (10, '一车间'), (20, '国际销售部'), (30, '行政管理部');
      INSERT INTO fixed_assets (id, asset_code, asset_name, acquisition_date, depreciation_start_date, acquisition_cost, depreciation_method, useful_life, salvage_value, current_value, net_value, accumulated_depreciation, impairment_amount, department_id, status, audit_status)
      VALUES
        (1, 'FA-WS', '冲床', '2026-09-10', '2026-10-01', 12000, '直线法', 12, 0, 12000, 12000, 0, 0, 10, '在用', 'approved'),
        (2, 'FA-SL', '展车', '2026-09-10', '2026-10-01', 24000, '直线法', 12, 0, 24000, 24000, 0, 0, 20, '在用', 'approved'),
        (3, 'FA-AD', '服务器', '2026-09-10', '2026-10-01', 6000, '直线法', 12, 0, 6000, 6000, 0, 0, 30, '在用', 'approved');
    `);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;
    jest.spyOn(CodeGeneratorService, 'nextCode').mockResolvedValue('DEP-202611');
    jest.spyOn(DocumentLinkService, 'tryAutoLink').mockResolvedValue();
    const createEntrySpy = jest.spyOn(financeModel, 'createEntry').mockResolvedValue(701);

    const res = await assetsModel.submitDepreciation(
      '2026-11',
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      { created_by: 1 }
    );
    expect(res.totalAmount).toBe(3500);
    const lines = createEntrySpy.mock.calls[0][1];
    expect(lines).toEqual([
      expect.objectContaining({ account_id: 5101, department_id: 10, debit_amount: 1000 }),
      expect.objectContaining({ account_id: 1602, department_id: 10, credit_amount: 1000 }),
      expect.objectContaining({ account_id: 6601, department_id: 20, debit_amount: 2000 }),
      expect.objectContaining({ account_id: 1602, department_id: 20, credit_amount: 2000 }),
      expect.objectContaining({ account_id: 6602, department_id: 30, debit_amount: 500 }),
      expect.objectContaining({ account_id: 1602, department_id: 30, credit_amount: 500 }),
    ]);
  });

  test('AssetCostSourceService accepts posted AP purchase_invoice on leaf 160101 account', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, is_active INTEGER);
      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY,
        entry_number TEXT,
        entry_date TEXT,
        posting_date TEXT,
        status TEXT,
        is_posted INTEGER,
        is_reversed INTEGER,
        document_type TEXT,
        transaction_type TEXT,
        transaction_id INTEGER
      );
      CREATE TABLE gl_entry_items (
        id INTEGER PRIMARY KEY,
        entry_id INTEGER,
        account_id INTEGER,
        debit_amount REAL,
        credit_amount REAL,
        currency_code TEXT,
        exchange_rate REAL
      );
      INSERT INTO gl_accounts VALUES (160101, '160101001', 1);
      INSERT INTO gl_entries VALUES (50, 'APV-50', '2026-11-10', '2026-11-10', 'posted', 1, 0, 'purchase_invoice', '', NULL);
      INSERT INTO gl_entry_items VALUES (51, 50, 160101, 88000, 0, 'CNY', 1);
    `);
    const conn = makeSqliteConn(sqlite);
    const readRes = await AssetCostSourceService.read(conn, 51, 'asset', 9);
    expect(readRes.entry.id).toBe(50);
    expect(readRes.line.debit_amount).toBe(88000);
  });

  test('Expense approval accrues 2241 + input VAT 222101001, and payment clears 2241 with employee advance 1221 offset', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_periods (id INTEGER PRIMARY KEY, period_name TEXT, start_date TEXT, end_date TEXT, is_closed INTEGER, is_locked INTEGER, status TEXT);
      CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT, parent_id INTEGER, is_active INTEGER, currency_code TEXT);
      CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_number TEXT, document_type TEXT, document_number TEXT, is_posted INTEGER, is_reversed INTEGER);
      CREATE TABLE expense_categories (id INTEGER PRIMARY KEY, name TEXT, code TEXT, parent_id INTEGER, description TEXT, status INTEGER, sort_order INTEGER, created_at TEXT, updated_at TEXT, gl_account_code TEXT, deleted_at TEXT);
      CREATE TABLE expenses (
        id INTEGER PRIMARY KEY,
        expense_number TEXT,
        category_id INTEGER,
        title TEXT,
        amount REAL,
        amount_excluding_tax REAL,
        tax_rate REAL,
        tax_amount REAL,
        advance_offset_amount REAL,
        department_id INTEGER,
        accrual_gl_entry_id INTEGER,
        expense_date TEXT,
        payee TEXT,
        invoice_number TEXT,
        description TEXT,
        attachment_path TEXT,
        status TEXT,
        submitted_by INTEGER,
        submitted_at TEXT,
        approved_by INTEGER,
        approved_at TEXT,
        approval_remark TEXT,
        paid_at TEXT,
        payment_bank_account_id INTEGER,
        payment_transaction_id INTEGER,
        created_by INTEGER,
        created_at TEXT,
        updated_at TEXT,
        dingtalk_instance_id TEXT,
        dingtalk_status TEXT,
        dingtalk_result TEXT,
        dingtalk_submit_time TEXT,
        deleted_at TEXT
      );
      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY,
        account_number TEXT,
        account_name TEXT,
        bank_name TEXT,
        branch_name TEXT,
        currency_code TEXT,
        current_balance REAL,
        opening_balance REAL,
        account_type TEXT,
        is_active INTEGER,
        contact_person TEXT,
        contact_phone TEXT,
        notes TEXT,
        created_at TEXT,
        updated_at TEXT,
        created_by INTEGER,
        updated_by INTEGER,
        last_transaction_date TEXT
      );
      CREATE TABLE bank_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_number TEXT,
        bank_account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount REAL,
        reference_number TEXT,
        description TEXT,
        is_reconciled INTEGER,
        related_party TEXT,
        status TEXT,
        gl_entry_id INTEGER,
        created_by INTEGER
      );

      INSERT INTO gl_periods VALUES (1, '2026-11', '2026-11-01', '2026-11-30', 0, 0, 'open');
      INSERT INTO gl_accounts VALUES
        (6602, '6602', '管理费用', NULL, 1, 'CNY'),
        (2221, '222101001', '应交增值税-进项税额', NULL, 1, 'CNY'),
        (2241, '2241', '其他应付款', NULL, 1, 'CNY'),
        (1002, '100201', '银行存款-基本户', NULL, 1, 'CNY'),
        (1221, '1221', '其他应收款-备用金', NULL, 1, 'CNY');
      INSERT INTO expense_categories VALUES (3, '差旅费', 'TRAVEL', NULL, '', 1, 1, '', '', '6602', NULL);
      INSERT INTO expenses (id, expense_number, category_id, title, amount, amount_excluding_tax, tax_rate, tax_amount, advance_offset_amount, department_id, expense_date, payee, status, submitted_by, created_by)
      VALUES (21, 'EXP-202611-21', 3, '北京差旅专票', 1130, 1000, 0.13, 130, 300, 8, '2026-11-12', '张三', 'pending', 10, 10);
      INSERT INTO bank_accounts (id, account_number, account_name, bank_name, currency_code, current_balance, is_active)
      VALUES (7, '100201', '工行基本户', '工商银行', 'CNY', 5000, 1);
    `);

    const conn = makeSqliteConn(sqlite);
    db.pool.getConnection.mockResolvedValue(conn);
    db.pool.execute = conn.execute;
    const BudgetControlService = require('../../src/services/business/BudgetControlService');
    jest.spyOn(BudgetControlService, 'checkBudgetAvailability').mockResolvedValue({ available: true, budget: null });
    jest.spyOn(BudgetControlService, 'executeBudgetControl').mockResolvedValue({ controlled: false });
    jest.spyOn(DocumentLinkService, 'createLink').mockResolvedValue();
    const { CodeGenerators } = require('../../src/utils/codeGenerator');
    jest.spyOn(CodeGenerators, 'generateExpensePaymentCode').mockResolvedValue('EXPPAY-21');
    const createEntrySpy = jest
      .spyOn(financeModel, 'createEntry')
      .mockImplementationOnce(async () => {
        sqlite.prepare('INSERT INTO gl_entries VALUES (801, ?, ?, ?, 1, 0)').run('GL-801', '报销单', 'EXP-202611-21-ACC');
        return 801;
      })
      .mockImplementationOnce(async () => {
        sqlite.prepare('INSERT INTO gl_entries VALUES (802, ?, ?, ?, 1, 0)').run('GL-802', '报销单', 'EXP-202611-21');
        return 802;
      });

    // 1. Manager approves -> accrues Dr 6602 (1000) + Dr 222101001 (130) / Cr 2241 (1130)
    const appRes = await expenseModel.approveExpense(21, 99, 'approve', '同意');
    expect(appRes.accrualGlEntryId).toBe(801);
    expect(createEntrySpy.mock.calls[0][1]).toEqual([
      expect.objectContaining({ account_id: 6602, debit_amount: 1000, credit_amount: 0, department_id: 8 }),
      expect.objectContaining({ account_id: 2221, debit_amount: 130, credit_amount: 0 }),
      expect.objectContaining({ account_id: 2241, debit_amount: 0, credit_amount: 1130, department_id: 8 }),
    ]);

    // 2. Cashier pays -> clears Dr 2241 (1130) / Cr 100201 (830) + Cr 1221 (300); bank deducted by 830!
    const payRes = await expenseModel.payExpense(21, {
      bank_account_id: 7,
      payment_date: '2026-11-15',
      created_by: 99,
    });
    expect(payRes.newBankBalance).toBe(4170);
    expect(createEntrySpy.mock.calls[1][1]).toEqual([
      expect.objectContaining({ account_id: 2241, debit_amount: 1130, credit_amount: 0 }),
      expect.objectContaining({ account_id: 1002, debit_amount: 0, credit_amount: 830 }),
      expect.objectContaining({ account_id: 1221, debit_amount: 0, credit_amount: 300 }),
    ]);
  });

  test('InventoryCostService routes check_in/check_out to 190101 and posts 222101007 abnormal loss VAT transfer-out', async () => {
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE system_settings (key TEXT, value TEXT);
      CREATE TABLE gl_periods (id INTEGER PRIMARY KEY, start_date TEXT, end_date TEXT, is_closed INTEGER, is_locked INTEGER);
      CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, account_name TEXT, parent_id INTEGER, is_active INTEGER, currency_code TEXT);
      CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_number TEXT);
      INSERT INTO gl_periods VALUES (1, '2026-11-01', '2026-11-30', 0, 0);
      INSERT INTO gl_accounts VALUES
        (1901, '190101', '待处理流动资产损溢', NULL, 1, 'CNY'),
        (2227, '222101007', '应交增值税-进项税额转出', NULL, 1, 'CNY');
    `);
    const conn = makeSqliteConn(sqlite);
    db.pool.execute = conn.execute;

    expect(await InventoryCostService.getSourceAccountId(conn, 'check_in')).toBe(1901);
    expect(await InventoryCostService.getCostAccountId(conn, 'check_out')).toBe(1901);

    jest.spyOn(InventoryCostService, 'generateEntryNumber').mockResolvedValue('IVT20261120001');
    const createEntrySpy = jest.spyOn(financeModel, 'createEntry').mockResolvedValue(990);

    const entryId = await InventoryCostService.createAbnormalLossVatTransferEntry(conn, {
      lossCostAmount: 1000,
      vatRate: 0.13,
      periodDate: '2026-11-20',
      documentNo: 'CHK-202611-01',
      departmentId: 4,
      userId: 1,
    });
    expect(entryId).toBe(990);
    expect(createEntrySpy.mock.calls[0][1]).toEqual([
      expect.objectContaining({ account_id: 1901, debit_amount: 130, credit_amount: 0, department_id: 4 }),
      expect.objectContaining({ account_id: 2227, debit_amount: 0, credit_amount: 130 }),
    ]);
  });
});
