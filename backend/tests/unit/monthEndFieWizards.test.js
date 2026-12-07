/* global beforeEach, describe, expect, jest, test */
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
  getRequestActorLabel: jest.fn(() => 'auditor'),
}));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const MonthEndAccrualService = require('../../src/services/finance/MonthEndAccrualService');
const FinancialReportsService = require('../../src/services/business/FinancialReportsService');
const financeModel = require('../../src/models/finance');

describe('Foreign-Invested Enterprise Month-End Wizards (FX Revaluation, VAT & Export Surcharges, Bad Debt)', () => {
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
    database.function('NOW', () => '2026-01-31 18:00:00');
    database.function('CURDATE', () => '2026-01-31');
    database.function('YEAR', (v) => (v == null ? null : Number(String(v).slice(0, 4))));
    database.function('MONTH', (v) => (v == null ? null : Number(String(v).slice(5, 7))));
    database.function('DATEDIFF', (d1, d2) => {
      if (!d1 || !d2) return 0;
      const t1 = new Date(`${String(d1).slice(0, 10)}T00:00:00Z`).getTime();
      const t2 = new Date(`${String(d2).slice(0, 10)}T00:00:00Z`).getTime();
      return Math.round((t1 - t2) / 86400000);
    });

    database.exec(`
      CREATE TABLE system_configs (config_key TEXT PRIMARY KEY, config_value TEXT);
      CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, real_name TEXT);
      INSERT INTO users (id, username, real_name) VALUES (1, 'auditor', '财务经理');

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
        opening_source_type TEXT,
        opening_source_details TEXT
      );

      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        period_name TEXT NOT NULL,
        fiscal_year INTEGER NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        is_closed INTEGER NOT NULL DEFAULT 0,
        is_locked INTEGER NOT NULL DEFAULT 0,
        status TEXT DEFAULT 'open'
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

      CREATE TABLE exchange_rates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_currency TEXT NOT NULL,
        to_currency TEXT NOT NULL,
        rate NUMERIC NOT NULL,
        effective_date TEXT NOT NULL,
        source TEXT DEFAULT 'manual',
        created_by INTEGER,
        deleted_at TEXT,
        UNIQUE (from_currency, to_currency, effective_date)
      );

      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        account_name TEXT,
        account_number TEXT,
        currency_code TEXT DEFAULT 'CNY',
        current_balance NUMERIC DEFAULT 0,
        status TEXT DEFAULT 'active'
      );

      CREATE TABLE customers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT,
        name TEXT,
        status TEXT DEFAULT 'active',
        deleted_at TEXT
      );

      CREATE TABLE suppliers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT,
        name TEXT,
        status INTEGER DEFAULT 1,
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
        status TEXT DEFAULT '已开票'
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
        status TEXT DEFAULT 'normal',
        voided_at TEXT
      );

      CREATE TABLE ar_receipt_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_id INTEGER NOT NULL,
        invoice_id INTEGER NOT NULL,
        amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0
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
        status TEXT DEFAULT '待付款'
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
        status TEXT DEFAULT 'normal',
        voided_at TEXT
      );

      CREATE TABLE ap_payment_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        payment_id INTEGER NOT NULL,
        invoice_id INTEGER NOT NULL,
        amount NUMERIC DEFAULT 0,
        discount_amount NUMERIC DEFAULT 0
      );

      CREATE TABLE operation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        module TEXT,
        operation TEXT,
        username TEXT,
        request_data TEXT,
        status INTEGER DEFAULT 200,
        created_at TEXT
      );

      CREATE TABLE document_links (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source_type TEXT,
        source_id INTEGER,
        target_type TEXT,
        target_id INTEGER
      );

      CREATE TABLE purchase_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        receipt_no TEXT,
        supplier_id INTEGER,
        receipt_date TEXT,
        status TEXT,
        deleted_at TEXT
      );

      CREATE TABLE sales_outbound (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        outbound_no TEXT,
        order_id INTEGER,
        delivery_date TEXT,
        status TEXT,
        deleted_at TEXT
      );

      CREATE TABLE inventory_posting_documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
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
            // ignore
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

    // Seed periods
    database.exec(`
      INSERT INTO gl_periods (id, period_name, fiscal_year, start_date, end_date, is_closed, is_locked)
      VALUES
        (1, '2026-01', 2026, '2026-01-01', '2026-01-31', 0, 0),
        (2, '2026-02', 2026, '2026-02-01', '2026-02-28', 0, 0);

      INSERT INTO customers (id, code, name) VALUES (101, 'CUST-US', 'Global Tech Inc.');
      INSERT INTO suppliers (id, code, name) VALUES (201, 'SUP-US', 'Pacific Wafer Corp.');
    `);

    // Seed FIE Chart of Accounts matching NG A3 / CAS structure
    const seedAccounts = [
      ['1002', '银行存款', '资产', null, 1, 'CNY', 0, 0],
      ['100201', '工行人民币基本户', '资产', 1, 1, 'CNY', 0, 0],
      ['100202', '工行美元结算户', '资产', 1, 1, 'USD', 0, 0],
      ['1122', '应收账款', '资产', null, 1, 'CNY', 0, 0],
      ['112201', '应收账款-人民币', '资产', 4, 1, 'CNY', 1, 0],
      ['112202', '应收账款-美元', '资产', 4, 1, 'USD', 1, 0],
      ['1221', '其他应收款-出口退税', '资产', null, 1, 'CNY', 0, 0],
      ['2202', '应付账款', '负债', null, 0, 'CNY', 0, 0],
      ['220203', '应付账款-美元', '负债', 8, 0, 'USD', 0, 1],
      ['2221', '应交税费', '负债', null, 0, 'CNY', 0, 0],
      ['222101', '应交增值税', '负债', 10, 0, 'CNY', 0, 0],
      ['222101001', '进项税额', '负债', 11, 1, 'CNY', 0, 0],
      ['222101003', '转出未交增值税', '负债', 11, 1, 'CNY', 0, 0],
      ['222101005', '销项税款', '负债', 11, 0, 'CNY', 0, 0],
      ['222101008', '出口抵减内销产品应纳税额', '负债', 11, 1, 'CNY', 0, 0],
      ['222101009', '出口退税', '负债', 11, 0, 'CNY', 0, 0],
      ['222107', '应交城市维护建设税', '负债', 10, 0, 'CNY', 0, 0],
      ['222112', '应交教育费附加', '负债', 10, 0, 'CNY', 0, 0],
      ['222113', '应交地方教育费附加', '负债', 10, 0, 'CNY', 0, 0],
      ['222117', '未交增值税', '负债', 10, 0, 'CNY', 0, 0],
      ['3001', '实收资本', '权益', null, 0, 'CNY', 0, 0],
      ['3103', '本年利润', '权益', null, 0, 'CNY', 0, 0],
      ['5001', '主营业务收入', '收入', null, 0, 'CNY', 0, 0],
      ['5403', '税金及附加', '成本', null, 1, 'CNY', 0, 0],
      ['540302', '城市维护建设税', '成本', 24, 1, 'CNY', 0, 0],
      ['540306', '教育费附加', '成本', 24, 1, 'CNY', 0, 0],
      ['540307', '地方教育费附加', '成本', 24, 1, 'CNY', 0, 0],
      ['5602', '管理费用', '费用', null, 1, 'CNY', 0, 0],
      ['5603', '财务费用', '费用', null, 1, 'CNY', 0, 0],
      ['560304', '汇兑损益', '费用', 29, 1, 'CNY', 0, 0],
      ['6702', '资产减值损失', '费用', null, 1, 'CNY', 0, 0],
    ];
    const insertAcc = database.prepare(`
      INSERT INTO gl_accounts (account_code, account_name, account_type, parent_id, is_debit, currency_code, has_customer, has_supplier)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of seedAccounts) {
      insertAcc.run(...row);
    }
  });

  const getAccountId = (code) =>
    Number(database.prepare('SELECT id FROM gl_accounts WHERE account_code = ?').get(code).id);

  test('CAS 19 FX revaluation posts cash & party vouchers, reconciles CAS 31 cash flow, and posts only incremental delta next month', async () => {
    const usdBankId = getAccountId('100202');
    const usdArId = getAccountId('112202');
    const usdApId = getAccountId('220203');
    const capitalId = getAccountId('3001');
    const revenueId = getAccountId('5001');
    const expenseId = getAccountId('5602');

    // 1) Foreign capital injection: $10,000 @ 7.00 = ¥70,000
    await financeModel.createEntry(
      {
        voucher_word: '银',
        entry_date: '2026-01-05',
        posting_date: '2026-01-05',
        period_id: 1,
        transaction_type: 'CAPITAL_INJECTION',
        description: '外方股东美元资本金汇入',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        {
          account_id: usdBankId,
          debit_amount: 70000,
          credit_amount: 0,
          currency_code: 'USD',
          exchange_rate: 7.0,
          foreign_amount: 10000,
          description: '收到美元投资款',
        },
        {
          account_id: capitalId,
          debit_amount: 0,
          credit_amount: 70000,
          description: '实收资本',
        },
      ],
      connection
    );

    // 2) Export AR Invoice: $5,000 @ 7.00 = ¥35,000
    database
      .prepare(
        `INSERT INTO ar_invoices (invoice_number, customer_id, customer_name, invoice_date, due_date, amount, total_amount, balance_amount, currency_code, exchange_rate, status)
         VALUES ('AR-USD-001', 101, 'Global Tech Inc.', '2026-01-10', '2026-02-10', 5000, 5000, 5000, 'USD', 7.0, '已开票')`
      )
      .run();
    await financeModel.createEntry(
      {
        voucher_word: '记',
        entry_date: '2026-01-10',
        posting_date: '2026-01-10',
        period_id: 1,
        transaction_type: 'AR_INVOICE',
        description: '出口销售应收确认',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        {
          account_id: usdArId,
          customer_id: 101,
          debit_amount: 35000,
          credit_amount: 0,
          currency_code: 'USD',
          exchange_rate: 7.0,
          foreign_amount: 5000,
          description: '应收 Global Tech',
        },
        {
          account_id: revenueId,
          debit_amount: 0,
          credit_amount: 35000,
          description: '出口销售收入',
        },
      ],
      connection
    );

    // 3) Import AP Invoice: $2,000 @ 7.00 = ¥14,000
    database
      .prepare(
        `INSERT INTO ap_invoices (invoice_number, supplier_id, supplier_name, invoice_date, due_date, total_amount, balance_amount, currency_code, exchange_rate, status)
         VALUES ('AP-USD-001', 201, 'Pacific Wafer Corp.', '2026-01-15', '2026-02-15', 2000, 2000, 'USD', 7.0, '待付款')`
      )
      .run();
    await financeModel.createEntry(
      {
        voucher_word: '记',
        entry_date: '2026-01-15',
        posting_date: '2026-01-15',
        period_id: 1,
        transaction_type: 'AP_INVOICE',
        description: '进口服务应付确认',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        {
          account_id: expenseId,
          debit_amount: 14000,
          credit_amount: 0,
          description: '境外服务费',
        },
        {
          account_id: usdApId,
          supplier_id: 201,
          debit_amount: 0,
          credit_amount: 14000,
          currency_code: 'USD',
          exchange_rate: 7.0,
          foreign_amount: 2000,
          description: '应付 Pacific Wafer',
        },
      ],
      connection
    );

    database
      .prepare(
        `INSERT INTO exchange_rates (from_currency, to_currency, rate, effective_date) VALUES ('USD', 'CNY', 7.2, '2026-01-31')`
      )
      .run();

    const preview1 = await MonthEndAccrualService.previewFxRevaluation({ periodId: 1 });
    expect(preview1.canExecute).toBe(true);
    expect(preview1.summary.cashGainLoss).toBe(2000); // 10,000 * (7.2 - 7.0)
    expect(preview1.summary.partyGainLoss).toBe(600); // AR +1000, AP -400
    expect(preview1.summary.totalNetGainLoss).toBe(2600);

    const exec1 = await MonthEndAccrualService.executeFxRevaluation({ periodId: 1, userId: 1 });
    expect(exec1.entryIds).toHaveLength(3); // cash reval + party reval + next-month-start party reversal

    // Duplicate execution in same period is blocked
    await expect(
      MonthEndAccrualService.executeFxRevaluation({ periodId: 1, userId: 1 })
    ).rejects.toThrow(/已存在期末调汇凭证/);

    // Verify Balance Sheet & CAS 31 Cash Flow Statement reconciliation
    const bs1 = await FinancialReportsService.generateBalanceSheet('2026-01-31');
    expect(bs1.summary.isBalanced).toBe(true);

    const cf1 = await FinancialReportsService.generateCashFlowStatement(
      '2026-01-01',
      '2026-01-31'
    );
    expect(cf1.summary.financingCashFlow).toBe(70000);
    expect(cf1.summary.operatingCashFlow).toBe(0);
    expect(cf1.summary.fxEffectOnCash).toBe(2000);
    expect(cf1.summary.netCashIncrease).toBe(72000);
    expect(cf1.summary.endingCash).toBe(72000);
    expect(cf1.summary.isReconciled).toBe(true);

    // Month 2: Next-month start auto-reversal (FXRPR-2026-01) reversed Month 1 party +600 back to 7.00 book rate;
    // at 2026-02-28 (7.10), cash delta is -1000 (7.20->7.10) and party closing revaluation is +300 (7.00->7.10: AR +500, AP -200),
    // yielding net Month 2 P&L impact = -1000 - 600 + 300 = -1300.
    const nextRevRow = database
      .prepare(
        `SELECT id FROM gl_entries WHERE transaction_type = 'FX_REVALUATION_PARTY_REVERSAL' AND document_number = 'FXRPR-2026-01'`
      )
      .get();
    expect(nextRevRow).toBeTruthy();

    const preview2 = await MonthEndAccrualService.previewFxRevaluation({
      periodId: 2,
      rates: { USD: 7.1 },
    });
    expect(preview2.summary.cashGainLoss).toBe(-1000);
    expect(preview2.summary.partyGainLoss).toBe(300); // Post-reversal 7.00 -> 7.10: AR +500, AP -200 (net Month 2 party P&L = -600 + 300 = -300)
    expect(preview2.summary.totalNetGainLoss).toBe(-700);

    await MonthEndAccrualService.executeFxRevaluation({
      periodId: 2,
      rates: { USD: 7.1 },
      userId: 1,
    });
    const bs2 = await FinancialReportsService.generateBalanceSheet('2026-02-28');
    expect(bs2.summary.isBalanced).toBe(true);
    // Reversing Month 2 FX revaluation restores cash flow fxEffectOnCash to 0 cleanly
    await MonthEndAccrualService.reverseWizard({ periodId: 2, wizardKey: 'fx', userId: 1 });
    const cf2AfterRev = await FinancialReportsService.generateCashFlowStatement(
      '2026-02-01',
      '2026-02-28'
    );
    expect(cf2AfterRev.summary.fxEffectOnCash).toBe(0);
    expect(cf2AfterRev.summary.isReconciled).toBe(true);
  });

  test('protects legacy RMB-only opening foreign bank accounts until foreign balance override is confirmed', async () => {
    const usdBankId = getAccountId('100202');
    const capitalId = getAccountId('3001');
    database
      .prepare(
        `UPDATE gl_accounts
            SET opening_debit = 34024.18,
                opening_balance_date = '2026-01-01',
                opening_source_details = '{"source":"ng_gl_acco"}'
          WHERE id = ?`
      )
      .run(usdBankId);
    database
      .prepare(
        `UPDATE gl_accounts SET opening_credit = 34024.18, opening_balance_date = '2026-01-01' WHERE id = ?`
      )
      .run(capitalId);

    const previewSafe = await MonthEndAccrualService.previewFxRevaluation({
      periodId: 1,
      rates: { USD: 7.2 },
    });
    const cashRow = previewSafe.items.find((i) => i.accountId === usdBankId);
    expect(cashRow.needsForeignConfirm).toBe(true);
    expect(cashRow.deltaCny).toBe(0);
    expect(previewSafe.canExecute).toBe(false);

    // Once accountant confirms actual $4,800 USD balance, revaluation delta is computed accurately
    const previewConfirmed = await MonthEndAccrualService.previewFxRevaluation({
      periodId: 1,
      rates: { USD: 7.2 },
      foreignOverrides: { [`cash:${usdBankId}`]: 4800 },
    });
    const confirmedRow = previewConfirmed.items.find((i) => i.accountId === usdBankId);
    expect(confirmedRow.needsForeignConfirm).toBe(false);
    expect(confirmedRow.revaluedCny).toBe(34560);
    expect(confirmedRow.deltaCny).toBe(535.82);
    expect(previewConfirmed.canExecute).toBe(true);
  });

  test('accrues unpaid VAT + FIE export offset surcharges, supports reversal and half-reduction re-execution', async () => {
    const cnyArId = getAccountId('112201');
    const cnyBankId = getAccountId('100201');
    const exportRefundArId = getAccountId('1221');
    const inputVatId = getAccountId('222101001');
    const outputVatId = getAccountId('222101005');
    const exportOffsetId = getAccountId('222101008');
    const exportRefundVatId = getAccountId('222101009');
    const revenueId = getAccountId('5001');

    // Domestic sales: Output VAT Cr 40,000; Input VAT Dr 25,000 -> Domestic net VAT = 15,000
    await financeModel.createEntry(
      {
        voucher_word: '记',
        entry_date: '2026-01-12',
        posting_date: '2026-01-12',
        period_id: 1,
        description: '内销收入与进项抵扣汇总',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        { account_id: cnyArId, customer_id: 101, debit_amount: 340000, credit_amount: 0 },
        { account_id: revenueId, debit_amount: 0, credit_amount: 300000 },
        { account_id: outputVatId, debit_amount: 0, credit_amount: 40000 },
        { account_id: inputVatId, debit_amount: 25000, credit_amount: 0 },
        { account_id: cnyBankId, debit_amount: 0, credit_amount: 25000 },
      ],
      connection
    );

    // FIE Export 免抵退 entry: 免抵税额 10,000 (222101008 Dr 10,000), 应退 3,000 (1221 Dr 3,000), 出口退税 13,000 (222101009 Cr 13,000)
    // Wait: when 应纳税额 > 0, 应退 = 0 and 免抵 = 10,000 -> Dr 222101008 10,000 / Cr 222101009 10,000
    void exportRefundArId;
    await financeModel.createEntry(
      {
        voucher_word: '记',
        entry_date: '2026-01-25',
        posting_date: '2026-01-25',
        period_id: 1,
        description: '外资出口免抵税额申报确认',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        { account_id: exportOffsetId, debit_amount: 10000, credit_amount: 0 },
        { account_id: exportRefundVatId, debit_amount: 0, credit_amount: 10000 },
      ],
      connection
    );

    const preview = await MonthEndAccrualService.previewVatAndSurcharges({ periodId: 1 });
    expect(preview.unpaidVatTransfer).toBe(15000);
    expect(preview.detectedExportOffset).toBe(10000);
    expect(preview.surchargeBase).toBe(25000); // 15,000 + 10,000 免抵税额
    expect(preview.surcharges).toEqual({
      cityTaxAmount: 1750, // 25,000 * 7%
      eduSurchargeAmount: 750, // 25,000 * 3%
      localEduAmount: 500, // 25,000 * 2%
      totalSurcharges: 3000,
    });

    const execRes = await MonthEndAccrualService.executeVatAndSurcharges({ periodId: 1, userId: 1 });
    expect(execRes.entryIds).toHaveLength(2);

    // Reverse and re-execute with 50% small-profit / policy half-reduction
    const revRes = await MonthEndAccrualService.reverseWizard({
      periodId: 1,
      wizardKey: 'vat',
      reason: '享受六税两费减半优惠重算',
      userId: 1,
    });
    expect(revRes.reversedEntries).toHaveLength(2);

    const execHalf = await MonthEndAccrualService.executeVatAndSurcharges({
      periodId: 1,
      halfReduction: true,
      userId: 1,
    });
    expect(execHalf.unpaidVatTransfer).toBe(15000);
    expect(execHalf.surcharges.totalSurcharges).toBe(1500);

    const bs = await FinancialReportsService.generateBalanceSheet('2026-01-31');
    expect(bs.summary.isBalanced).toBe(true);
  });

  test('auto-creates 1231 bad debt allowance, accrues in Month 1, reverses delta on collection in Month 2, and blocks closed period', async () => {
    const cnyArId = getAccountId('112201');
    const cnyBankId = getAccountId('100201');
    const revenueId = getAccountId('5001');

    // Invoice of ¥100,000 due 2025-12-17 -> 45 days overdue as of 2026-01-31 (31-60d bucket @ 5% = ¥5,000)
    const invInfo = database
      .prepare(
        `INSERT INTO ar_invoices (invoice_number, customer_id, customer_name, invoice_date, due_date, amount, total_amount, balance_amount, currency_code, exchange_rate, status)
         VALUES ('AR-CNY-001', 101, 'Global Tech Inc.', '2025-11-17', '2025-12-17', 100000, 100000, 100000, 'CNY', 1, '已开票')`
      )
      .run();
    const invId = Number(invInfo.lastInsertRowid);

    await financeModel.createEntry(
      {
        voucher_word: '记',
        entry_date: '2026-01-02',
        posting_date: '2026-01-02',
        period_id: 1,
        description: '应收账款入账',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        {
          account_id: cnyArId,
          customer_id: 101,
          invoice_number: 'AR-CNY-001',
          debit_amount: 100000,
          credit_amount: 0,
        },
        { account_id: revenueId, debit_amount: 0, credit_amount: 100000 },
      ],
      connection
    );

    const p1 = await MonthEndAccrualService.previewBadDebtProvision({ periodId: 1 });
    expect(p1.targetAllowance).toBe(5000);
    expect(p1.existingAllowance).toBe(0);
    expect(p1.provisionDelta).toBe(5000);
    expect(p1.direction).toBe('补提');

    await MonthEndAccrualService.executeBadDebtProvision({ periodId: 1, userId: 1 });

    // Indirect cash flow statement must remain reconciled (0 cash impact from non-cash bad debt provision)
    const cf1 = await FinancialReportsService.generateCashFlowStatement(
      '2026-01-01',
      '2026-01-31'
    );
    expect(cf1.summary.operatingCashFlow).toBe(0);
    expect(cf1.summary.isReconciled).toBe(true);

    // Month 2: Collect ¥80,000 on 2026-02-10; remaining ¥20,000 is 73 days overdue on 2026-02-28 (61-90d @ 10% = ¥2,000)
    const recInfo = database
      .prepare(
        `INSERT INTO ar_receipts (receipt_number, invoice_id, customer_id, receipt_date, amount, total_amount, status)
         VALUES ('RC-202602-01', ?, 101, '2026-02-10', 80000, 80000, 'normal')`
      )
      .run(invId);
    database
      .prepare(
        `INSERT INTO ar_receipt_items (receipt_id, invoice_id, amount, discount_amount)
         VALUES (?, ?, 80000, 0)`
      )
      .run(Number(recInfo.lastInsertRowid), invId);
    await financeModel.createEntry(
      {
        voucher_word: '银',
        entry_date: '2026-02-10',
        posting_date: '2026-02-10',
        period_id: 2,
        description: '收回货款',
        created_by: 1,
        posted_by: 1,
        status: 'posted',
        is_posted: 1,
      },
      [
        { account_id: cnyBankId, debit_amount: 80000, credit_amount: 0 },
        {
          account_id: cnyArId,
          customer_id: 101,
          invoice_number: 'AR-CNY-001',
          debit_amount: 0,
          credit_amount: 80000,
        },
      ],
      connection
    );

    const p2 = await MonthEndAccrualService.previewBadDebtProvision({ periodId: 2 });
    expect(p2.existingAllowance).toBe(5000);
    expect(p2.targetAllowance).toBe(2000);
    expect(p2.provisionDelta).toBe(-3000);
    expect(p2.direction).toBe('冲回');

    await MonthEndAccrualService.executeBadDebtProvision({ periodId: 2, userId: 1 });

    const bs2 = await FinancialReportsService.generateBalanceSheet('2026-02-28');
    expect(bs2.summary.isBalanced).toBe(true);
    const cf2 = await FinancialReportsService.generateCashFlowStatement(
      '2026-02-01',
      '2026-02-28'
    );
    expect(cf2.summary.operatingCashFlow).toBe(80000);
    expect(cf2.summary.isReconciled).toBe(true);

    // Closed period strictly blocks reversal
    database.prepare('UPDATE gl_periods SET is_closed = 1 WHERE id = 2').run();
    await expect(
      MonthEndAccrualService.reverseWizard({ periodId: 2, wizardKey: 'badDebt', userId: 1 })
    ).rejects.toThrow(/已关闭或锁定/);
  });
});
