/* global beforeEach, afterEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn(), query: jest.fn() },
  getConnection: jest.fn(),
  execute: jest.fn(),
  query: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorUserId: jest.fn(async (_conn, userId) => Number(userId) || 1),
}));
jest.mock('../../src/services/business/CostClosingService', () => ({
  validateCostClosingBeforePeriodEnd: jest.fn(async () => ({ valid: true })),
  collectChecks: jest.fn(async () => []),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAccess: jest.fn(async () => true),
  denyUnlessAllAccess: jest.fn(async () => true),
}));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const PeriodEndService = require('../../src/services/business/PeriodEndService');
const FinancialReportsService = require('../../src/services/business/FinancialReportsService');
const AdvancedReportsService = require('../../src/services/utils/AdvancedReportsService');
const BankReconciliationReportService = require('../../src/services/finance/BankReconciliationReportService');
const arController = require('../../src/controllers/business/finance/arController');
const { calculateDepreciationSnapshot } = require('../../src/utils/finance/assetDepreciation');
const wipMethods = require('../../src/services/business/costAccounting/wipMethods');

describe('Full-Year Finance Accounting Lifecycle & Cross-Year Rollover Audit', () => {
  let database;
  let connection;
  let txDepth = 0;

  function translateSql(rawSql, rawParams = []) {
    let sql = String(rawSql).trim();
    if (/^SET\s+TRANSACTION\s+ISOLATION\s+LEVEL/i.test(sql)) {
      return { noop: true };
    }
    sql = sql
      .replace(/\s+FOR\s+UPDATE\b/gi, '')
      .replace(/\s+LOCK\s+IN\s+SHARE\s+MODE\b/gi, '')
      .replace(
        /DATE_ADD\(\s*([\s\S]+?)\s*,\s*INTERVAL\s+([\s\S]+?)\s+MONTH\s*\)/gi,
        'DATE_ADD_MONTH($1, $2)'
      )
      .replace(/CAST\(([^)]+?)\s+AS\s+CHAR\)/gi, 'CAST($1 AS TEXT)')
      .replace(/<=>/g, 'IS')
      .replace(/\bIFNULL\(/gi, 'COALESCE(');

    const normParam = (v) => {
      if (v === undefined) return null;
      if (typeof v === 'boolean') return v ? 1 : 0;
      if (v instanceof Date) return v.toISOString().slice(0, 19).replace('T', ' ');
      return v;
    };

    const flat = [];
    let paramIdx = 0;
    const expanded = sql.replace(/VALUES\s*\?/gi, () => {
      const rows = rawParams[paramIdx++];
      if (Array.isArray(rows) && Array.isArray(rows[0])) {
        const tupleSql = rows
          .map((row) => {
            for (const v of row) flat.push(normParam(v));
            return `(${row.map(() => '?').join(', ')})`;
          })
          .join(', ');
        return `VALUES ${tupleSql}`;
      }
      flat.push(normParam(rows));
      return 'VALUES ?';
    });

    let finalSql = expanded;
    if (expanded === sql) {
      paramIdx = 0;
      finalSql = sql.replace(/\?/g, () => {
        const val = rawParams[paramIdx++];
        if (Array.isArray(val)) {
          for (const item of val) flat.push(normParam(item));
          return val.map(() => '?').join(', ');
        }
        flat.push(normParam(val));
        return '?';
      });
    }

    return { sql: finalSql, params: flat };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    txDepth = 0;
    database = new DatabaseSync(':memory:');
    database.function('NOW', () => '2026-12-31 12:00:00');
    database.function('CURDATE', () => '2026-12-31');
    database.function('YEAR', (v) => (v == null ? null : Number(String(v).slice(0, 4))));
    database.function('MONTH', (v) => (v == null ? null : Number(String(v).slice(5, 7))));
    database.function('GREATEST', { varargs: true }, (...vals) =>
      Math.max(...vals.map((x) => Number(x) || 0))
    );
    database.function('LEAST', { varargs: true }, (...vals) =>
      Math.min(...vals.map((x) => Number(x) || 0))
    );
    database.function('JSON_UNQUOTE', (v) =>
      v == null ? null : String(v).replace(/^"|"$/g, '')
    );
    database.function('DATE_FORMAT', { varargs: true }, (v) =>
      v == null ? null : String(v).slice(0, 10)
    );
    database.function('REGEXP', (pattern, value) => {
      if (value == null || pattern == null) return 0;
      return new RegExp(String(pattern), 'i').test(String(value)) ? 1 : 0;
    });
    database.function('DATEDIFF', (d1, d2) => {
      if (!d1 || !d2) return 0;
      const t1 = new Date(`${String(d1).slice(0, 10)}T00:00:00Z`).getTime();
      const t2 = new Date(`${String(d2).slice(0, 10)}T00:00:00Z`).getTime();
      return Math.round((t1 - t2) / 86400000);
    });
    database.function('DATE_ADD_MONTH', (dateStr, months) => {
      if (!dateStr) return null;
      const [y, m, d] = String(dateStr).slice(0, 10).split('-').map(Number);
      const dt = new Date(Date.UTC(y, m - 1 + Number(months || 0), d || 1));
      return dt.toISOString().slice(0, 10);
    });

    database.exec(`
      CREATE TABLE system_configs (config_key TEXT PRIMARY KEY, config_value TEXT);
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT);
      INSERT INTO users (id, username, real_name) VALUES (1, 'auditor', '财务审计员');

      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_code TEXT UNIQUE NOT NULL,
        account_name TEXT NOT NULL,
        account_type TEXT NOT NULL,
        parent_id INTEGER,
        level INTEGER DEFAULT 1,
        is_debit INTEGER NOT NULL DEFAULT 1,
        is_active INTEGER NOT NULL DEFAULT 1,
        is_system INTEGER NOT NULL DEFAULT 1,
        currency_code TEXT DEFAULT 'CNY',
        has_customer INTEGER DEFAULT 0,
        has_supplier INTEGER DEFAULT 0,
        has_employee INTEGER DEFAULT 0,
        has_department INTEGER DEFAULT 0,
        has_project INTEGER DEFAULT 0,
        opening_debit NUMERIC DEFAULT 0,
        opening_credit NUMERIC DEFAULT 0,
        opening_balance_date TEXT,
        opening_source_type TEXT
      );

      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_name TEXT NOT NULL,
        fiscal_year INTEGER NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        is_closed INTEGER NOT NULL DEFAULT 0,
        is_locked INTEGER NOT NULL DEFAULT 0,
        is_adjusting INTEGER NOT NULL DEFAULT 0,
        status TEXT DEFAULT 'open',
        closing_date TEXT,
        closed_by INTEGER,
        closed_at TEXT,
        locked_by INTEGER,
        locked_at TEXT,
        reopened_by INTEGER,
        reopened_at TEXT,
        created_at TEXT DEFAULT '2026-01-01 00:00:00',
        updated_at TEXT DEFAULT '2026-01-01 00:00:00'
      );

      CREATE TABLE gl_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_number TEXT UNIQUE NOT NULL,
        voucher_word TEXT DEFAULT '记',
        voucher_number INTEGER,
        entry_date TEXT NOT NULL,
        posting_date TEXT,
        document_type TEXT,
        document_number TEXT,
        active_document_number TEXT,
        transaction_type TEXT,
        transaction_id INTEGER,
        period_id INTEGER,
        description TEXT,
        total_debit NUMERIC DEFAULT 0,
        total_credit NUMERIC DEFAULT 0,
        attachment_count INTEGER DEFAULT 0,
        status TEXT DEFAULT 'posted',
        is_posted INTEGER NOT NULL DEFAULT 1,
        is_reversed INTEGER NOT NULL DEFAULT 0,
        reversal_entry_id INTEGER,
        reversed_by INTEGER,
        reversed_at TEXT,
        created_by INTEGER,
        approved_by INTEGER,
        posted_by INTEGER,
        posted_at TEXT,
        posting_method TEXT,
        approved_at TEXT,
        approval_comment TEXT,
        created_at TEXT DEFAULT '2026-01-01 00:00:00',
        updated_at TEXT DEFAULT '2026-01-01 00:00:00'
      );

      CREATE TABLE gl_entry_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        entry_id INTEGER NOT NULL,
        line_number INTEGER DEFAULT 1,
        account_id INTEGER NOT NULL,
        debit_amount NUMERIC DEFAULT 0,
        credit_amount NUMERIC DEFAULT 0,
        description TEXT,
        department_id INTEGER,
        cost_center_id INTEGER,
        customer_id INTEGER,
        supplier_id INTEGER,
        employee_id INTEGER,
        employee_source TEXT,
        project_id INTEGER,
        project_name TEXT,
        unit_id INTEGER,
        unit_name TEXT,
        currency_code TEXT DEFAULT 'CNY',
        exchange_rate NUMERIC DEFAULT 1,
        foreign_amount NUMERIC,
        base_rounding_adjustment NUMERIC DEFAULT 0,
        quantity NUMERIC,
        unit_price NUMERIC,
        due_date TEXT,
        invoice_number TEXT,
        settlement_method TEXT,
        cash_flow_item_code TEXT,
        created_at TEXT DEFAULT '2026-01-01 00:00:00',
        updated_at TEXT DEFAULT '2026-01-01 00:00:00'
      );

      CREATE TABLE gl_period_balances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_id INTEGER NOT NULL,
        account_id INTEGER NOT NULL,
        debit_balance NUMERIC DEFAULT 0,
        credit_balance NUMERIC DEFAULT 0
      );

      CREATE TABLE operation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER,
        username TEXT,
        module TEXT,
        operation TEXT,
        method TEXT,
        request_url TEXT,
        request_data TEXT,
        ip_address TEXT,
        status INTEGER DEFAULT 1,
        created_at TEXT DEFAULT '2026-12-31 12:00:00'
      );

      CREATE TABLE sys_failed_jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_name TEXT,
        status TEXT DEFAULT 'resolved'
      );

      CREATE TABLE domain_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        aggregate_type TEXT,
        event_type TEXT,
        event_name TEXT,
        status TEXT DEFAULT 'processed',
        occurred_at TEXT,
        created_at TEXT
      );

      CREATE TABLE document_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT,
        source_id INTEGER,
        target_type TEXT,
        target_id INTEGER
      );

      CREATE TABLE inventory_posting_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        is_legacy INTEGER DEFAULT 0,
        source_no TEXT,
        source_id INTEGER,
        source_type TEXT,
        posting_kind TEXT DEFAULT 'movement',
        locked INTEGER DEFAULT 1,
        transaction_date TEXT,
        finance_status TEXT DEFAULT 'approved'
      );
      CREATE TABLE inventory_posting_lines (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        posting_document_id INTEGER,
        material_id INTEGER,
        reference_no TEXT,
        transaction_type TEXT,
        signed_quantity NUMERIC DEFAULT 0,
        posted_quantity NUMERIC,
        posted_value NUMERIC DEFAULT 0
      );
      CREATE TABLE inventory_stock_balances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        material_id INTEGER,
        location_id INTEGER,
        quantity NUMERIC DEFAULT 0,
        total_value NUMERIC DEFAULT 0
      );

      CREATE TABLE purchase_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_no TEXT,
        supplier_id INTEGER,
        receipt_date TEXT,
        status TEXT,
        deleted_at TEXT
      );
      CREATE TABLE ap_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT,
        supplier_id INTEGER,
        supplier_name TEXT,
        invoice_date TEXT,
        due_date TEXT,
        total_amount NUMERIC DEFAULT 0,
        paid_amount NUMERIC DEFAULT 0,
        balance_amount NUMERIC DEFAULT 0,
        currency_code TEXT DEFAULT 'CNY',
        exchange_rate NUMERIC DEFAULT 1,
        status TEXT,
        source_type TEXT,
        source_id INTEGER
      );
      CREATE TABLE ap_payments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_number TEXT,
        invoice_id INTEGER,
        supplier_id INTEGER,
        payment_date TEXT,
        amount NUMERIC DEFAULT 0,
        currency_code TEXT DEFAULT 'CNY',
        exchange_rate NUMERIC DEFAULT 1,
        payment_method TEXT DEFAULT 'bank_transfer',
        bank_account_id INTEGER,
        status TEXT DEFAULT 'normal',
        voided_at TEXT,
        entry_id INTEGER
      );
      CREATE TABLE ap_payment_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_id INTEGER NOT NULL,
        invoice_id INTEGER NOT NULL,
        amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0
      );

      CREATE TABLE sales_outbound (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        outbound_no TEXT,
        order_id INTEGER,
        delivery_date TEXT,
        status TEXT,
        deleted_at TEXT
      );
      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT,
        name TEXT,
        customer_type TEXT DEFAULT 'direct',
        contact_person TEXT,
        contact_phone TEXT,
        phone TEXT,
        status TEXT DEFAULT 'active',
        deleted_at TEXT
      );
      CREATE TABLE ar_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_number TEXT,
        customer_id INTEGER,
        customer_name TEXT,
        invoice_date TEXT,
        due_date TEXT,
        amount NUMERIC DEFAULT 0,
        tax_amount NUMERIC DEFAULT 0,
        total_amount NUMERIC DEFAULT 0,
        paid_amount NUMERIC DEFAULT 0,
        balance_amount NUMERIC DEFAULT 0,
        currency_code TEXT DEFAULT 'CNY',
        exchange_rate NUMERIC DEFAULT 1,
        status TEXT,
        source_type TEXT,
        source_id INTEGER,
        entry_id INTEGER
      );
      CREATE TABLE ar_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_number TEXT,
        invoice_id INTEGER,
        customer_id INTEGER,
        receipt_date TEXT,
        amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0,
        total_amount NUMERIC DEFAULT 0,
        currency_code TEXT DEFAULT 'CNY',
        exchange_rate NUMERIC DEFAULT 1,
        payment_method TEXT DEFAULT 'bank_transfer',
        bank_account_id INTEGER,
        status TEXT DEFAULT 'normal',
        voided_at TEXT,
        entry_id INTEGER
      );
      CREATE TABLE ar_receipt_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_id INTEGER NOT NULL,
        invoice_id INTEGER NOT NULL,
        amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0
      );

      CREATE TABLE tax_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_type TEXT,
        related_document_type TEXT,
        related_document_id INTEGER,
        status TEXT
      );
      CREATE TABLE production_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_code TEXT,
        product_id INTEGER,
        planned_quantity NUMERIC DEFAULT 0,
        completed_quantity NUMERIC DEFAULT 0,
        status TEXT,
        actual_cost NUMERIC DEFAULT 0,
        completed_at TEXT,
        actual_end_date TEXT,
        created_at TEXT,
        deleted_at TEXT
      );
      CREATE TABLE fixed_assets (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_code TEXT,
        asset_name TEXT,
        audit_status TEXT DEFAULT 'approved',
        status TEXT DEFAULT '在用',
        depreciation_method TEXT DEFAULT '直线法',
        acquisition_date TEXT,
        depreciation_start_date TEXT,
        depreciation_end_date TEXT,
        useful_life INTEGER DEFAULT 60,
        original_value NUMERIC DEFAULT 0,
        salvage_value NUMERIC DEFAULT 0,
        accumulated_depreciation NUMERIC DEFAULT 0,
        current_value NUMERIC DEFAULT 0,
        net_value NUMERIC DEFAULT 0
      );
      CREATE TABLE asset_depreciation (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_id INTEGER,
        period_id INTEGER,
        is_posted INTEGER DEFAULT 1
      );
      CREATE TABLE fixed_asset_depreciation_details (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        asset_id INTEGER,
        depreciation_date TEXT,
        entry_id INTEGER
      );

      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_name TEXT,
        account_number TEXT,
        bank_name TEXT,
        account_type TEXT DEFAULT 'checking',
        currency TEXT DEFAULT 'CNY',
        currency_code TEXT DEFAULT 'CNY',
        opening_balance NUMERIC DEFAULT 500000,
        current_balance NUMERIC DEFAULT 500000,
        balance NUMERIC DEFAULT 500000,
        gl_account_id INTEGER,
        is_active INTEGER DEFAULT 1,
        status TEXT DEFAULT 'active'
      );
      CREATE TABLE bank_reconciliation_matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reconciliation_id INTEGER,
        bank_transaction_id INTEGER,
        statement_item_id INTEGER
      );
      CREATE TABLE bank_statement_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bank_account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount NUMERIC DEFAULT 0,
        balance NUMERIC,
        summary TEXT,
        reference_number TEXT,
        counterparty TEXT,
        status TEXT
      );
      CREATE TABLE bank_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_number TEXT,
        bank_account_id INTEGER,
        account_id INTEGER,
        transaction_date TEXT,
        transaction_type TEXT,
        amount NUMERIC DEFAULT 0,
        balance_after NUMERIC DEFAULT 0,
        description TEXT,
        related_party TEXT,
        reference_number TEXT,
        status TEXT DEFAULT 'approved',
        is_reconciled INTEGER DEFAULT 0,
        reconciliation_id INTEGER,
        reconciliation_date TEXT,
        reconciled_at TEXT,
        entry_id INTEGER
      );
      CREATE TABLE bank_reconciliations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        reconciliation_number TEXT,
        bank_account_id INTEGER,
        statement_date TEXT,
        reconciliation_date TEXT,
        statement_balance NUMERIC DEFAULT 0,
        book_balance NUMERIC DEFAULT 0,
        adjusted_balance NUMERIC DEFAULT 0,
        difference NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'completed'
      );
      CREATE TABLE bank_statement_imports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        bank_account_id INTEGER,
        transaction_date TEXT,
        description TEXT,
        reference_number TEXT,
        debit_amount NUMERIC DEFAULT 0,
        credit_amount NUMERIC DEFAULT 0,
        is_matched INTEGER DEFAULT 0,
        matched_transaction_id INTEGER,
        reconciliation_id INTEGER
      );
      CREATE TABLE cash_transactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transaction_no TEXT,
        transaction_date TEXT,
        type TEXT,
        amount NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'approved',
        entry_id INTEGER
      );
    `);

    const execute = async (rawSql, rawParams = []) => {
      const translated = translateSql(rawSql, rawParams);
      if (translated.noop) return [[]];
      const stmt = database.prepare(translated.sql);
      if (/^\s*(SELECT|WITH)\b/i.test(translated.sql)) {
        return [stmt.all(...translated.params)];
      }
      const res = stmt.run(...translated.params);
      return [{ insertId: Number(res.lastInsertRowid), affectedRows: Number(res.changes) }];
    };

    connection = {
      execute: jest.fn(execute),
      query: jest.fn(execute),
      beginTransaction: jest.fn(async () => {
        if (txDepth === 0) database.exec('BEGIN');
        txDepth += 1;
      }),
      commit: jest.fn(async () => {
        if (txDepth > 0) txDepth -= 1;
        if (txDepth === 0) database.exec('COMMIT');
      }),
      rollback: jest.fn(async () => {
        if (txDepth > 0) {
          txDepth = 0;
          try {
            database.exec('ROLLBACK');
          } catch {
            // Ignore already rolled back
          }
        }
      }),
      release: jest.fn(),
    };

    db.pool.getConnection.mockResolvedValue(connection);
    db.pool.execute.mockImplementation(execute);
    db.pool.query.mockImplementation(execute);
    db.getConnection.mockResolvedValue(connection);
    db.execute.mockImplementation(execute);
    db.query.mockImplementation(execute);

    // Seed standard accounts (with opening balances on 2026-01-01: Assets 650,000 = Equity 650,000)
    const accounts = [
      ['1001', '库存现金', '资产', 1, 50000, 0, '2026-01-01'],
      ['1002', '银行存款', '资产', 1, 500000, 0, '2026-01-01'],
      ['1122', '应收账款', '资产', 1, 0, 0, '2026-01-01'],
      ['1403', '原材料', '资产', 1, 100000, 0, '2026-01-01'],
      ['1409', '在制品', '资产', 1, 0, 0, '2026-01-01'],
      ['1601', '固定资产', '资产', 1, 0, 0, '2026-01-01'],
      ['1602', '累计折旧', '资产', 0, 0, 0, '2026-01-01'],
      ['2202', '应付账款', '负债', 0, 0, 0, '2026-01-01'],
      ['2221', '应交税费', '负债', 0, 0, 0, '2026-01-01'],
      ['3001', '实收资本', '权益', 0, 0, 650000, '2026-01-01'],
      ['3103', '本年利润', '所有者权益', 0, 0, 0, '2026-01-01'],
      ['3104', '利润分配-未分配利润', '所有者权益', 0, 0, 0, '2026-01-01'],
      ['5001', '主营业务收入', '收入', 0, 0, 0, '2026-01-01'],
      ['5401', '主营业务成本', '成本', 1, 0, 0, '2026-01-01'],
      ['5602', '管理费用', '费用', 1, 0, 0, '2026-01-01'],
      ['5603', '财务费用', '费用', 1, 0, 0, '2026-01-01'],
    ];
    const insertAcc = database.prepare(`
      INSERT INTO gl_accounts (account_code, account_name, account_type, is_debit, opening_debit, opening_credit, opening_balance_date)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const acc of accounts) insertAcc.run(...acc);

    // Seed 12 monthly periods for 2026 + January 2027
    const monthEndDays = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const insertPeriod = database.prepare(`
      INSERT INTO gl_periods (period_name, fiscal_year, start_date, end_date, is_closed)
      VALUES (?, ?, ?, ?, 0)
    `);
    for (let m = 1; m <= 12; m += 1) {
      const mm = String(m).padStart(2, '0');
      const dd = String(monthEndDays[m - 1]).padStart(2, '0');
      insertPeriod.run(`2026-${mm}`, 2026, `2026-${mm}-01`, `2026-${mm}-${dd}`);
    }
    insertPeriod.run('2027-01', 2027, '2027-01-01', '2027-01-31');
  });

  afterEach(() => {
    jest.restoreAllMocks();
    database.close();
  });

  function accountId(code) {
    return database.prepare('SELECT id FROM gl_accounts WHERE account_code = ?').get(code).id;
  }

  function periodId(name) {
    return database.prepare('SELECT id FROM gl_periods WHERE period_name = ?').get(name).id;
  }

  function postVoucher(periodName, entryDate, entryNumber, lines, docType = 'manual') {
    const pId = periodId(periodName);
    const totalDebit = lines.reduce((s, l) => s + (l.debit || 0), 0);
    const totalCredit = lines.reduce((s, l) => s + (l.credit || 0), 0);
    const res = database
      .prepare(
        `INSERT INTO gl_entries (entry_number, entry_date, posting_date, period_id, document_type, description, total_debit, total_credit, status, is_posted)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'posted', 1)`
      )
      .run(entryNumber, entryDate, entryDate, pId, docType, `${periodName}业务凭证`, totalDebit, totalCredit);
    const entryId = Number(res.lastInsertRowid);
    const insertItem = database.prepare(
      `INSERT INTO gl_entry_items (entry_id, line_number, account_id, debit_amount, credit_amount, description)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    lines.forEach((line, idx) => {
      insertItem.run(
        entryId,
        idx + 1,
        accountId(line.code),
        line.debit || 0,
        line.credit || 0,
        line.desc || ''
      );
    });
    return entryId;
  }

  test('executes 12-month lifecycle, statement invariants, year-end transfer, Year 2 rollover, and controlled year-end reversal', async () => {
    // 1. Opening Cash Continuity on Opening Balance Date (2026-01-01)
    const janCashFlowBefore = await FinancialReportsService.generateCashFlowStatement(
      '2026-01-01',
      '2026-01-31'
    );
    expect(janCashFlowBefore.summary.beginningCash).toBe(550000);
    expect(janCashFlowBefore.summary.endingCash).toBe(550000);
    expect(janCashFlowBefore.summary.isReconciled).toBe(true);

    // 2. Post full-year monthly operating vouchers (Jan, Jun, Dec)
    // Jan: Cash sales 100,000; COGS 55,000; Admin Expense 15,000 (Jan Net Profit = 30,000)
    postVoucher('2026-01', '2026-01-15', 'V-202601-01', [
      { code: '1002', debit: 100000, desc: '一月销售回款' },
      { code: '5001', credit: 100000, desc: '一月主营业务收入' },
    ]);
    postVoucher('2026-01', '2026-01-20', 'V-202601-02', [
      { code: '5401', debit: 55000, desc: '一月销售成本结转' },
      { code: '1403', credit: 55000, desc: '结转发出材料' },
    ]);
    postVoucher('2026-01', '2026-01-25', 'V-202601-03', [
      { code: '5602', debit: 15000, desc: '一月管理费用' },
      { code: '1002', credit: 15000, desc: '银行支付管理费' },
    ]);

    // Jun: Bank sales 120,000; Raw material purchase 60,000; COGS 65,000; Admin Expense 15,000 (Jun Net Profit = 40,000)
    postVoucher('2026-06', '2026-06-10', 'V-202606-01', [
      { code: '1403', debit: 60000, desc: '六月采购入库' },
      { code: '1002', credit: 60000, desc: '银行支付材料款' },
    ]);
    postVoucher('2026-06', '2026-06-18', 'V-202606-02', [
      { code: '1002', debit: 120000, desc: '六月销售回款' },
      { code: '5001', credit: 120000, desc: '六月主营业务收入' },
    ]);
    postVoucher('2026-06', '2026-06-25', 'V-202606-03', [
      { code: '5401', debit: 65000, desc: '六月销售成本' },
      { code: '1403', credit: 65000, desc: '发出库存成本' },
    ]);
    postVoucher('2026-06', '2026-06-28', 'V-202606-04', [
      { code: '5602', debit: 15000, desc: '六月管理费用' },
      { code: '1002', credit: 15000, desc: '支付管理费' },
    ]);

    // Dec: Bank sales 80,000; COGS 40,000; Admin Expense 10,000 (Dec Net Profit = 30,000)
    // Full-Year Total Revenue = 300,000, Total COGS = 160,000, Total Expense = 40,000 => Full-Year Net Profit = 100,000
    postVoucher('2026-12', '2026-12-12', 'V-202612-01', [
      { code: '1002', debit: 80000, desc: '十二月销售回款' },
      { code: '5001', credit: 80000, desc: '十二月主营业务收入' },
    ]);
    postVoucher('2026-12', '2026-12-20', 'V-202612-02', [
      { code: '5401', debit: 40000, desc: '十二月销售成本' },
      { code: '1403', credit: 40000, desc: '发出库存成本' },
    ]);
    postVoucher('2026-12', '2026-12-28', 'V-202612-03', [
      { code: '5602', debit: 10000, desc: '十二月管理费用' },
      { code: '1002', credit: 10000, desc: '支付管理费' },
    ]);

    // 3. Close Period 1 (2026-01) and verify premature year-end transfer is strictly blocked
    const closeJan = await PeriodEndService.closePeriod({
      period_id: periodId('2026-01'),
      closed_by: 1,
    });
    expect(closeJan.transferResult.netProfit).toBe(30000);

    await expect(
      PeriodEndService.yearEndTransfer({ year: 2026, transferred_by: 1 })
    ).rejects.toThrow(/未关闭的会计期间/);

    // 4. Sequentially close 2026-02 through 2026-12
    for (let m = 2; m <= 12; m += 1) {
      const mm = String(m).padStart(2, '0');
      await PeriodEndService.closePeriod({
        period_id: periodId(`2026-${mm}`),
        closed_by: 1,
      });
    }

    // 5. Verify cross-year closing guard: closing 2027-01 BEFORE 2026 year-end transfer is blocked!
    await expect(
      PeriodEndService.closePeriod({
        period_id: periodId('2027-01'),
        closed_by: 1,
      })
    ).rejects.toThrow(/2026年度尚未完成年度利润结转/);

    // 6. Verify December Income Statement reports both December period amounts AND full-year YTD amounts
    const decIncome = await FinancialReportsService.generateIncomeStatement('2026-12-01', '2026-12-31');
    const incomeGroup = decIncome.find((r) => r.code === 'INCOME');
    const netIncomeRow = decIncome.find((r) => r.code === 'NET_INCOME');
    expect(incomeGroup.amount).toBe(80000);
    expect(incomeGroup.ytdAmount).toBe(300000);
    expect(netIncomeRow.amount).toBe(30000);
    expect(netIncomeRow.ytdAmount).toBe(100000);

    // 7. Verify Advanced Financial Ratios does NOT double-count currentYearProfit after P&L closing
    const finData = await AdvancedReportsService.getFinancialData('2026-01-01', '2026-12-31');
    // Assets: Cash 50,000 + Bank (500,000 + 85,000 + 45,000 + 70,000 = 700,000) + Raw Material (100,000 - 55,000 + 60,000 - 65,000 - 40,000 = 0) = 750,000
    // Equity: Capital 650,000 + CurrentYearProfit (3103) 100,000 = 750,000 (NOT 850,000!)
    expect(finData.assets.totalAssets).toBe(750000);
    expect(finData.equity.totalEquity).toBe(750000);

    // 8. Execute 2026 Year-End Transfer (4103 -> 4104)
    const transferRes = await PeriodEndService.yearEndTransfer({
      year: 2026,
      transferred_by: 1,
    });
    expect(transferRes.netProfit).toBe(100000);

    const statusAfterTransfer = await PeriodEndService.getYearEndStatus(2026);
    expect(statusAfterTransfer.isTransferred).toBe(true);
    expect(statusAfterTransfer.transferredNetProfit).toBe(100000);

    // 9. Verify 2026-12-31 and 2027-01-31 Balance Sheets: Assets == Liabilities + Equity & yearBeginningAmount continuity
    const bs2026 = await FinancialReportsService.generateBalanceSheet('2026-12-31');
    expect(bs2026.summary.isBalanced).toBe(true);
    expect(bs2026.summary.balanceDifference).toBe(0);
    expect(bs2026.summary.assetsTotal).toBe(750000);
    expect(bs2026.summary.equityTotal).toBe(750000);
    expect(bs2026.assets.yearBeginningAmount).toBe(650000);
    expect(bs2026.equity.yearBeginningAmount).toBe(650000);

    const bs2027Jan = await FinancialReportsService.generateBalanceSheet('2027-01-31');
    expect(bs2027Jan.summary.isBalanced).toBe(true);
    expect(bs2027Jan.assets.yearBeginningAmount).toBe(750000);
    expect(bs2027Jan.equity.yearBeginningAmount).toBe(750000);

    // 10. Verify Full-Year Cash Flow Statement reconciles 100%
    const annualCashFlow = await FinancialReportsService.generateCashFlowStatement(
      '2026-01-01',
      '2026-12-31'
    );
    expect(annualCashFlow.summary.beginningCash).toBe(550000);
    expect(annualCashFlow.summary.endingCash).toBe(750000);
    expect(annualCashFlow.summary.netCashIncrease).toBe(200000);
    expect(annualCashFlow.summary.isReconciled).toBe(true);

    // 11. Close 2027-01 (now allowed after 2026 year-end transfer!), verify reverseYearEndTransfer is blocked while 2027-01 is closed
    await PeriodEndService.closePeriod({
      period_id: periodId('2027-01'),
      closed_by: 1,
    });

    await expect(
      PeriodEndService.reverseYearEndTransfer({
        year: 2026,
        user_id: 1,
        reason: '跨年关账门禁验证',
      })
    ).rejects.toThrow(/存在已关闭或锁定的后续会计期间/);

    // 12. Reopen 2027-01, execute controlled reverseYearEndTransfer, verify status resets, and re-transfer cleanly
    await PeriodEndService.reopenPeriod({
      period_id: periodId('2027-01'),
      reopened_by: 1,
    });

    const reverseRes = await PeriodEndService.reverseYearEndTransfer({
      year: 2026,
      user_id: 1,
      reason: '审计调整后重算年结',
    });
    expect(reverseRes.reversedEntries.length).toBeGreaterThan(0);

    const statusAfterReverse = await PeriodEndService.getYearEndStatus(2026);
    expect(statusAfterReverse.isTransferred).toBe(false);

    const reTransferRes = await PeriodEndService.yearEndTransfer({
      year: 2026,
      transferred_by: 1,
    });
    expect(reTransferRes.netProfit).toBe(100000);
  });

  test('verifies point-in-time historical FX AR aging, cross-month bank reconciliation cut-off, straight-line asset final-month clearance, and WIP retention', async () => {
    // A. Multi-Currency USD + CNY AR Invoices for same customer: USD ($1,000 @ 7.10 = ¥7,100) + CNY (¥900) issued 2026-02-01, due 2026-03-01, settled 2026-05-10
    database
      .prepare(
        `INSERT INTO customers (id, code, name, customer_type, contact_person, status) VALUES (10, 'C-USD', '海外客户A', 'direct', 'Alice', 'active')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO ar_invoices (id, invoice_number, customer_id, customer_name, invoice_date, due_date, amount, total_amount, paid_amount, balance_amount, currency_code, exchange_rate, status)
         VALUES
           (101, 'ARI-USD-01', 10, '海外客户A', '2026-02-01', '2026-03-01', 1000, 1000, 1000, 0, 'USD', 7.10, '已收款'),
           (102, 'ARI-CNY-02', 10, '海外客户A', '2026-02-01', '2026-03-01', 900, 900, 900, 0, 'CNY', 1, '已收款')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO ar_receipts (id, receipt_number, invoice_id, customer_id, receipt_date, amount, discount_amount, total_amount, currency_code, exchange_rate, status)
         VALUES
           (201, 'ARR-USD-01', 101, 10, '2026-05-10', 1000, 0, 1000, 'USD', 7.20, 'normal'),
           (202, 'ARR-CNY-02', 102, 10, '2026-05-10', 900, 0, 900, 'CNY', 1, 'normal')`
      )
      .run();
    database
      .prepare(
        `INSERT INTO ar_receipt_items (receipt_id, invoice_id, amount, discount_amount)
         VALUES (201, 101, 1000, 0), (202, 102, 900, 0)`
      )
      .run();

    // Query historical aging as of 2026-04-15 (45 days overdue -> within60Days = ¥7,100 + ¥900 = ¥8,000, NOT 0!)
    const resApril = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await arController.getReceivablesAging(
      { query: { reportDate: '2026-04-15' }, user: { id: 1 } },
      resApril
    );
    const aprilPayload = resApril.json.mock.calls[0][0];
    expect(aprilPayload.data.hasMixedCurrencies).toBe(true);
    expect(aprilPayload.data.data).toHaveLength(1);
    expect(aprilPayload.data.data[0]).toMatchObject({
      customerName: '海外客户A',
      totalAmount: 8000,
      within60Days: 8000,
    });

    // Query aging as of 2026-06-01 (after May settlement -> 0 open receivables)
    const resJune = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    await arController.getReceivablesAging(
      { query: { reportDate: '2026-06-01' }, user: { id: 1 } },
      resJune
    );
    expect(resJune.json.mock.calls[0][0].data.data).toHaveLength(0);

    // B. Cross-month Bank Reconciliation Report historical cut-off
    const bankAccId = Number(
      database
        .prepare(
          `INSERT INTO bank_accounts (account_name, account_number, bank_name, currency, opening_balance, current_balance, balance, gl_account_id)
           VALUES ('工行基本户', '62220001', '工商银行', 'CNY', 500000, 620000, 620000, ?)`
        )
        .run(accountId('1002')).lastInsertRowid
    );
    // Transaction occurred on 2026-03-28, but was reconciled in April (2026-04-05)
    database
      .prepare(
        `INSERT INTO bank_reconciliations (id, reconciliation_number, bank_account_id, statement_date, reconciliation_date, statement_balance, book_balance, status)
         VALUES (1, 'REC-202604', ?, '2026-04-05', '2026-04-05', 620000, 620000, 'completed')`
      )
      .run(bankAccId);
    database
      .prepare(
        `INSERT INTO bank_transactions (transaction_number, bank_account_id, account_id, transaction_date, transaction_type, amount, status, is_reconciled, reconciliation_id, reconciliation_date)
         VALUES ('BT-0328', ?, ?, '2026-03-28', '存款', 120000, 'approved', 1, 1, '2026-04-05')`
      )
      .run(bankAccId, bankAccId);

    const reconMarch = await BankReconciliationReportService.getBalanceSheet({
      accountId: bankAccId,
      asOfDate: '2026-03-31',
    });
    expect(reconMarch.bookBalance).toBe(620000);
    expect(reconMarch.outstandingSum).toBe(120000);

    const reconApril = await BankReconciliationReportService.getBalanceSheet({
      accountId: bankAccId,
      asOfDate: '2026-04-30',
    });
    expect(reconApril.outstandingSum).toBe(0);

    // C. Fixed Asset straight-line final-month rounding clearance (¥10,000 / 3 months = 3333.33 + 3333.33 + 3333.34 = 10,000.00)
    const baseAsset = {
      acquisition_cost: 10000,
      salvage_value: 0,
      useful_life: 3,
      depreciation_start_date: '2026-01-01',
      depreciation_method: 'straight_line',
    };
    const m1 = calculateDepreciationSnapshot(
      { ...baseAsset, accumulated_depreciation: 0 },
      '2026-01-01'
    );
    const m2 = calculateDepreciationSnapshot(
      { ...baseAsset, accumulated_depreciation: m1.depreciationAmount },
      '2026-02-01'
    );
    const m3 = calculateDepreciationSnapshot(
      { ...baseAsset, accumulated_depreciation: m1.depreciationAmount + m2.depreciationAmount },
      '2026-03-01'
    );
    expect([m1.depreciationAmount, m2.depreciationAmount, m3.depreciationAmount]).toEqual([
      3333.33, 3333.33, 3333.34,
    ]);
    expect(m3.netValueAfter).toBe(0);

    // D. WIP uncompleted task retains 100% incurred cost when completed_quantity = 0
    const OverheadAllocationService = require('../../src/services/business/OverheadAllocationService');
    jest.spyOn(OverheadAllocationService, 'calculateOverhead').mockResolvedValue({ overhead: 1000 });
    const mockWipConn = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM gl_periods')) {
          return [[{ start_date: '2026-12-01', end_date: '2026-12-31' }]];
        }
        if (sql.includes('FROM production_tasks')) {
          return [
            [
              {
                task_id: 88,
                task_code: 'PT-WIP-88',
                product_id: 5,
                product_name: '精密组件',
                planned_quantity: 100,
                completed_quantity: 0,
                status: 'in_progress',
                created_at: '2026-12-10',
                finished_at: null,
              },
            ],
          ];
        }
        return [[]];
      }),
    };
    db.pool.getConnection.mockResolvedValueOnce(mockWipConn);
    const wipContext = {
      ...wipMethods,
      toDateOnly: (d) => String(d).slice(0, 10),
      assertOpenPeriod: jest.fn(),
      collectTaskMaterialMovements: jest.fn(async () => [{ task_id: 88, cost: 3500 }]),
      sumMaterialMovementsByTask: jest.fn(() => new Map([[88, 3500]])),
      getCostSettings: jest.fn(async () => ({ laborRate: 50 })),
    };
    const wipResult = await wipMethods.calculateWIPCost.call(wipContext, 12, '2026-12-31');
    expect(wipResult.taskCount).toBe(1);
    expect(wipResult.summary.totalWIPMaterial).toBe(3500);
    expect(wipResult.summary.totalWIPOverhead).toBe(1000);
    expect(wipResult.summary.totalWIPCost).toBe(4500);
  });
});
