/* global beforeAll, afterAll, beforeEach, describe, test, expect */
'use strict';

const { DatabaseSync } = require('node:sqlite');
const { consistencyRules } = require('../../src/services/business/DataConsistencyRules');

// Exercise the shipped SQL, including its MySQL alias and DECIMAL semantics.
// MySQL is opt-in and may only create/drop a new, explicitly named local test DB.
const mysqlDatabase = process.env.FINANCE_CONTROL_MYSQL_DATABASE;
const drivers = ['sqlite', ...(mysqlDatabase ? ['mysql'] : [])];
const tableSql = {
  gl_entries: `id INTEGER PRIMARY KEY, entry_number VARCHAR(60), document_number VARCHAR(60), status VARCHAR(30),
    is_posted INTEGER, is_reversed INTEGER, reversal_entry_id INTEGER`,
  gl_entry_items: `id INTEGER PRIMARY KEY, entry_id INTEGER, account_id INTEGER DEFAULT 0,
    debit_amount DECIMAL(15,2), credit_amount DECIMAL(15,2)`,
  document_links: `source_type VARCHAR(60), source_id INTEGER, target_type VARCHAR(60), target_id INTEGER`,
  bank_transactions: `id INTEGER PRIMARY KEY, transaction_number VARCHAR(60), reference_number VARCHAR(60),
    bank_account_id INTEGER, transaction_type VARCHAR(30), amount DECIMAL(15,2), status VARCHAR(30), gl_entry_id INTEGER`,
  cash_transactions: `id INTEGER PRIMARY KEY, transaction_number VARCHAR(60), reference_number VARCHAR(60),
    category VARCHAR(60), transaction_type VARCHAR(30), amount DECIMAL(15,2), status VARCHAR(30), gl_entry_id INTEGER`,
  tax_invoices: `id INTEGER PRIMARY KEY, invoice_number VARCHAR(60), status VARCHAR(30), gl_entry_id INTEGER`,
  tax_returns: `id INTEGER PRIMARY KEY, return_period VARCHAR(30), return_type VARCHAR(30),
    status VARCHAR(30), tax_payable DECIMAL(15,2), income_tax_payable DECIMAL(15,2), gl_entry_id INTEGER`,
  fixed_asset_depreciation_details: `id INTEGER PRIMARY KEY, asset_id INTEGER,
    depreciation_date VARCHAR(30), depreciation_amount DECIMAL(15,2), entry_id INTEGER`,
};
for (const kind of ['ar', 'ap']) {
  const settlement = kind === 'ar' ? 'receipt' : 'payment';
  tableSql[`${kind}_invoices`] =
    `id INTEGER PRIMARY KEY, invoice_number VARCHAR(60), status VARCHAR(30),
    total_amount DECIMAL(15,2), paid_amount DECIMAL(15,2), balance_amount DECIMAL(15,2),
    currency_code VARCHAR(8), exchange_rate DECIMAL(18,8)`;
  tableSql[`${kind}_${settlement}s`] = `id INTEGER PRIMARY KEY, ${settlement}_number VARCHAR(60),
    status VARCHAR(30), total_amount DECIMAL(15,2), currency_code VARCHAR(8),
    exchange_rate DECIMAL(18,8), base_amount DECIMAL(15,2)`;
  tableSql[`${kind}_${settlement}_items`] = `id INTEGER PRIMARY KEY, ${settlement}_id INTEGER,
    invoice_id INTEGER, amount DECIMAL(15,2), discount_amount DECIMAL(15,2),
    base_settlement_amount DECIMAL(15,2)`;
}

describe.each(drivers)('real finance audit controls (%s)', (driver) => {
  let query, close;
  beforeAll(async () => {
    if (driver === 'sqlite') {
      const database = new DatabaseSync(':memory:');
      database.function('CONCAT', (...values) => values.join(''));
      query = async (sql, values = []) => database.prepare(sql).all(...values);
      close = async () => database.close();
    } else {
      if (process.env.FINANCE_CONTROL_MYSQL_WRITE !== '1')
        throw new Error('FINANCE_CONTROL_MYSQL_WRITE=1 is required');
      const host = process.env.FINANCE_CONTROL_MYSQL_HOST;
      if (!['127.0.0.1', 'localhost', '::1'].includes(host))
        throw new Error('Only a dedicated local MySQL is allowed');
      if (!/^erp_finance_audit_test_\d{8}_controls\w*$/.test(mysqlDatabase))
        throw new Error('Explicit isolated controls database required');
      const mysql = require('mysql2/promise');
      const connection = await mysql.createConnection({
        host,
        port: Number(process.env.FINANCE_CONTROL_MYSQL_PORT || 3306),
        user: process.env.FINANCE_CONTROL_MYSQL_USER || 'root',
        password: process.env.FINANCE_CONTROL_MYSQL_PASSWORD || '',
        decimalNumbers: true,
      });
      const [existing] = await connection.query(
        'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME=?',
        [mysqlDatabase]
      );
      if (existing.length) {
        await connection.end();
        throw new Error('Controls test refuses an existing database');
      }
      await connection.query(`CREATE DATABASE \`${mysqlDatabase}\` CHARACTER SET utf8mb4`);
      await connection.changeUser({ database: mysqlDatabase });
      query = async (sql, values = []) => (await connection.query(sql, values))[0];
      close = async () => {
        await connection.query(`DROP DATABASE \`${mysqlDatabase}\``);
        await connection.end();
      };
    }
    for (const [table, columns] of Object.entries(tableSql))
      await query(`CREATE TABLE ${table} (${columns})`);
    if (driver === 'mysql') {
      // Production migrations left these tables with different collations.
      // Execute the same mixed-collation reference comparisons on real MySQL.
      await query(
        'ALTER TABLE gl_entries CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci'
      );
      await query(
        'ALTER TABLE cash_transactions CONVERT TO CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
      );
    }
  });
  afterAll(async () => {
    if (close) await close();
  });
  beforeEach(async () => {
    for (const table of Object.keys(tableSql)) await query(`DELETE FROM ${table}`);
  });
  const rule = (id) => query(consistencyRules.find((item) => item.id === id).sql);
  const insert = async (table, row) =>
    query(
      `INSERT INTO ${table} (${Object.keys(row).join(',')}) VALUES (${Object.keys(row)
        .map(() => '?')
        .join(',')})`,
      Object.values(row)
    );
  const seedVoucher = async (
    overrides = {},
    items = [
      [100, 0],
      [0, 100],
    ]
  ) => {
    await insert('gl_entries', {
      id: 10,
      entry_number: 'GL-10',
      status: 'posted',
      is_posted: 1,
      is_reversed: 0,
      ...overrides,
    });
    for (const [index, [debit, credit]] of items.entries())
      await insert('gl_entry_items', {
        id: index + 1,
        entry_id: 10,
        account_id: index + 1,
        debit_amount: debit,
        credit_amount: credit,
      });
  };
  const seedSettlement = async (kind, { invoice = {}, header = {}, item = {} } = {}) => {
    const settlement = kind === 'ar' ? 'receipt' : 'payment';
    await insert(`${kind}_invoices`, {
      id: 1,
      invoice_number: `${kind}-1`,
      status: '已付款',
      total_amount: 100,
      paid_amount: 100,
      balance_amount: 0,
      currency_code: 'CNY',
      exchange_rate: 1,
      ...invoice,
    });
    await insert(`${kind}_${settlement}s`, {
      id: 1,
      [`${settlement}_number`]: `${kind}-SET-1`,
      status: 'normal',
      total_amount: 95,
      currency_code: 'CNY',
      exchange_rate: 1,
      base_amount: 95,
      ...header,
    });
    await insert(`${kind}_${settlement}_items`, {
      id: 1,
      [`${settlement}_id`]: 1,
      invoice_id: 1,
      amount: 95,
      discount_amount: 5,
      base_settlement_amount: null,
      ...item,
    });
  };
  const balanceRule = (kind) =>
    `finance.${kind}_invoice_balance_matches_${kind === 'ar' ? 'receipts' : 'payments'}`;
  const currencyRule = (kind) =>
    `finance.${kind}_${kind === 'ar' ? 'receipt' : 'payment'}_currency_evidence`;

  describe.each(['ar', 'ap'])('%s original and base currency reconciliation', (kind) => {
    test('95 cash + 5 legitimate discount settles an original-currency 100 invoice', async () => {
      await seedSettlement(kind);
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toEqual([]);
    });
    test('corrupt paid amount is detected independently of the settlement aggregate alias', async () => {
      await seedSettlement(kind, { invoice: { paid_amount: 95 } });
      expect(await rule(balanceRule(kind))).toEqual([
        expect.objectContaining({ id: 1, settled_original_amount: 100 }),
      ]);
    });
    test.each(['void', 'cancelled', '已取消', '作废', '已作废'])(
      'a %s settlement contributes nothing',
      async (status) => {
        await seedSettlement(kind, {
          invoice: { paid_amount: 0, balance_amount: 100 },
          header: { status },
        });
        expect(await rule(balanceRule(kind))).toEqual([]);
        expect(await rule(currencyRule(kind))).toEqual([]);
      }
    );
    test('one-cent paid or balance corruption is detected', async () => {
      await seedSettlement(kind, { invoice: { paid_amount: 99.99 } });
      expect(await rule(balanceRule(kind))).toHaveLength(1);
      await query(`UPDATE ${kind}_invoices SET paid_amount=100, balance_amount=0.01`);
      expect(await rule(balanceRule(kind))).toHaveLength(1);
    });
    test('negative CNY credit-note refunds reconcile as negative original-currency settlements', async () => {
      await seedSettlement(kind, {
        invoice: { total_amount: -100, paid_amount: -100 },
        header: { total_amount: -100, base_amount: -100 },
        item: { amount: -100, discount_amount: 0 },
      });
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toEqual([]);
    });
    const usd = {
      invoice: { currency_code: 'USD', exchange_rate: 6.5 },
      header: { currency_code: 'USD', exchange_rate: 6.5, total_amount: 100, base_amount: 650 },
      item: { amount: 100, discount_amount: 0, base_settlement_amount: 650 },
    };
    test('USD 100 reconciles original totals separately from CNY 650 base evidence', async () => {
      await seedSettlement(kind, usd);
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toEqual([]);
      await seedVoucher({}, [
        [650, 0],
        [0, 650],
      ]);
      await insert('document_links', {
        source_type: `${kind}_invoice`,
        source_id: 1,
        target_type: 'finance_voucher',
        target_id: 10,
      });
      expect(await rule(`finance.${kind}_confirmed_invoice_has_gl_entry`)).toEqual([]);
    });
    test.each([
      ['missing item base', { item: { base_settlement_amount: null } }],
      ['wrong item base', { item: { base_settlement_amount: 649.99 } }],
      ['wrong currency', { header: { currency_code: 'CNY' } }],
      ['wrong original rate', { header: { exchange_rate: 6.49 } }],
      ['unsupported USD discount', { item: { amount: 95, discount_amount: 5 } }],
    ])('%s is flagged without comparing USD directly with CNY', async (_label, changes) => {
      await seedSettlement(kind, {
        invoice: { ...usd.invoice, ...changes.invoice },
        header: { ...usd.header, ...changes.header },
        item: { ...usd.item, ...changes.item },
      });
      expect(await rule(balanceRule(kind))).toHaveLength(1);
    });
    test('wrong USD header base is caught even when invoice allocations reconcile', async () => {
      await seedSettlement(kind, { ...usd, header: { ...usd.header, base_amount: 100 } });
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toHaveLength(1);
    });
    test('CNY cash header excludes discount while optional line base includes it', async () => {
      await seedSettlement(kind, { item: { base_settlement_amount: 100 } });
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toEqual([]);
      const settlement = kind === 'ar' ? 'receipt' : 'payment';
      await query(`UPDATE ${kind}_${settlement}s SET base_amount=100`);
      expect(await rule(currencyRule(kind))).toHaveLength(1);
    });
    test('cumulative USD rounding allocation reconciles over partial receipts/payments', async () => {
      await seedSettlement(kind, {
        invoice: {
          currency_code: 'USD',
          exchange_rate: 6.66666667,
          paid_amount: 0.03,
          balance_amount: 99.97,
        },
        header: {
          total_amount: 0.01,
          currency_code: 'USD',
          exchange_rate: 6.66666667,
          base_amount: 0.07,
        },
        item: { amount: 0.01, discount_amount: 0, base_settlement_amount: 0.07 },
      });
      const settlement = kind === 'ar' ? 'receipt' : 'payment';
      await insert(`${kind}_${settlement}s`, {
        id: 2,
        [`${settlement}_number`]: 'PART-2',
        status: 'normal',
        total_amount: 0.02,
        currency_code: 'USD',
        exchange_rate: 6.66666667,
        base_amount: 0.13,
      });
      await insert(`${kind}_${settlement}_items`, {
        id: 2,
        [`${settlement}_id`]: 2,
        invoice_id: 1,
        amount: 0.02,
        discount_amount: 0,
        base_settlement_amount: 0.13,
      });
      expect(await rule(balanceRule(kind))).toEqual([]);
      expect(await rule(currencyRule(kind))).toEqual([]);
    });
  });

  const sourceRules = [
    'finance.ap_confirmed_invoice_has_gl_entry',
    'finance.ar_confirmed_invoice_has_gl_entry',
    'finance.approved_bank_transactions_have_balanced_gl_entry',
    'finance.approved_cash_transactions_have_balanced_gl_entry',
    'finance.tax_invoices_have_gl_entry_after_certification',
    'finance.paid_tax_returns_have_gl_entry',
    'finance.asset_depreciation_details_have_gl_entry',
  ];
  const seedSources = async () => {
    for (const kind of ['ar', 'ap']) {
      await insert(`${kind}_invoices`, {
        id: 1,
        invoice_number: `${kind}-1`,
        status: '已确认',
        total_amount: 100,
      });
      await insert('document_links', {
        source_type: `${kind}_invoice`,
        source_id: 1,
        target_type: 'finance_voucher',
        target_id: 10,
      });
    }
    for (const table of ['bank_transactions', 'cash_transactions'])
      await insert(table, {
        id: 1,
        transaction_number: 'TX-1',
        status: 'approved',
        gl_entry_id: 10,
      });
    await insert('tax_invoices', {
      id: 1,
      invoice_number: 'TAX-1',
      status: '已认证',
      gl_entry_id: 10,
    });
    await insert('tax_returns', {
      id: 1,
      return_period: '2026-10',
      return_type: 'vat',
      status: '已缴纳',
      tax_payable: 100,
      income_tax_payable: 0,
      gl_entry_id: 10,
    });
    await insert('fixed_asset_depreciation_details', {
      id: 1,
      asset_id: 1,
      depreciation_date: '2026-10-31',
      depreciation_amount: 100,
      entry_id: 10,
    });
  };
  test('every source accepts a posted valid balanced voucher', async () => {
    await seedSources();
    await seedVoucher();
    for (const id of sourceRules) expect(await rule(id)).toEqual([]);
  });
  test.each([
    ['missing', null, []],
    [
      'draft',
      { status: 'draft', is_posted: 0 },
      [
        [100, 0],
        [0, 100],
      ],
    ],
    [
      'unposted',
      { is_posted: 0 },
      [
        [100, 0],
        [0, 100],
      ],
    ],
    ['empty', {}, []],
    ['one-sided single line', {}, [[100, 100]]],
    [
      'unbalanced by exactly one cent',
      {},
      [
        [100, 0],
        [0, 99.99],
      ],
    ],
    [
      'zero totals',
      {},
      [
        [0, 0],
        [0, 0],
      ],
    ],
    [
      'negative lines',
      {},
      [
        [-100, 0],
        [0, -100],
      ],
    ],
    [
      'double-sided lines',
      {},
      [
        [100, 100],
        [100, 100],
      ],
    ],
    [
      'null amount',
      {},
      [
        [100, null],
        [0, 100],
      ],
    ],
    [
      'reversed',
      { is_reversed: 1 },
      [
        [100, 0],
        [0, 100],
      ],
    ],
  ])('every linked source rejects a %s voucher', async (_label, header, items) => {
    await seedSources();
    if (header) await seedVoucher(header, items);
    for (const id of sourceRules) expect(await rule(id)).toHaveLength(1);
  });
  test('posted GL audit catches an exact one-cent imbalance using database decimals', async () => {
    await seedVoucher({}, [
      [100, 0],
      [0, 99.99],
    ]);
    expect(await rule('gl.posted_entries_balanced')).toHaveLength(1);
  });
  test('is_posted cannot hide invalid lines behind a draft status', async () => {
    await seedVoucher({ status: 'draft' }, [
      [100, 100],
      [100, 100],
    ]);
    expect(await rule('gl.posted_entry_items_valid')).toHaveLength(1);
  });
  test('an empty posted header is flagged independently of its debit-credit total', async () => {
    await seedVoucher({}, []);
    expect(await rule('gl.posted_entries_have_items')).toHaveLength(1);
  });
  test('a reversed entry requires a posted valid reversal, not just an existing header', async () => {
    await seedVoucher({ is_reversed: 1, reversal_entry_id: 20 });
    await insert('gl_entries', { id: 20, entry_number: 'REV-20', status: 'draft', is_posted: 0 });
    expect(await rule('gl.reversed_entries_have_reversal')).toHaveLength(1);
    await query("UPDATE gl_entries SET status='posted', is_posted=1 WHERE id=20");
    await insert('gl_entry_items', { id: 3, entry_id: 20, debit_amount: 100, credit_amount: 0 });
    await insert('gl_entry_items', { id: 4, entry_id: 20, debit_amount: 0, credit_amount: 100 });
    expect(await rule('gl.reversed_entries_have_reversal')).toEqual([]);
  });

  describe.each(['bank', 'cash'])('%s settlement reversal journal evidence', (kind) => {
    const ruleId = `finance.approved_${kind}_transactions_have_balanced_gl_entry`;
    const seedPair = async () => {
      await seedVoucher({ document_number: 'SET-1', is_reversed: 1, reversal_entry_id: 20 });
      await insert('gl_entries', {
        id: 20,
        entry_number: 'REV-20',
        document_number: 'SET-1-VOID',
        status: 'posted',
        is_posted: 1,
        is_reversed: 0,
      });
      await insert('gl_entry_items', {
        id: 3,
        entry_id: 20,
        account_id: 1,
        debit_amount: 0,
        credit_amount: 100,
      });
      await insert('gl_entry_items', {
        id: 4,
        entry_id: 20,
        account_id: 2,
        debit_amount: 100,
        credit_amount: 0,
      });
      const dimensions = kind === 'bank' ? { bank_account_id: 7 } : { category: 'ar_settlement' };
      await insert(`${kind}_transactions`, {
        id: 1,
        transaction_number: 'SET-1',
        reference_number: 'SET-1',
        transaction_type: 'income',
        amount: 95,
        status: 'approved',
        gl_entry_id: 10,
        ...dimensions,
      });
      await insert(`${kind}_transactions`, {
        id: 2,
        transaction_number: 'SET-1-VOID',
        reference_number: 'SET-1',
        transaction_type: 'expense',
        amount: 95,
        status: 'approved',
        gl_entry_id: 20,
        ...dimensions,
      });
      await insert('document_links', {
        source_type: `${kind}_transaction`,
        source_id: 1,
        target_type: `${kind}_transaction`,
        target_id: 2,
      });
    };
    test('an explicitly paired same-amount reverse journal preserves its reversed original as valid history', async () => {
      await seedPair();
      expect(await rule(ruleId)).toEqual([]);
    });
    test.each([
      ['missing source link', 'DELETE FROM document_links'],
      ['wrong cash amount', `UPDATE ${kind}_transactions SET amount=94.99 WHERE id=2`],
      ['same direction', `UPDATE ${kind}_transactions SET transaction_type='income' WHERE id=2`],
      ['wrong reference', `UPDATE ${kind}_transactions SET reference_number='OTHER' WHERE id=2`],
      [
        'case-changed reference',
        `UPDATE ${kind}_transactions SET reference_number='set-1' WHERE id=2`,
      ],
      [
        'wrong source number',
        `UPDATE ${kind}_transactions SET transaction_number='OTHER-VOID' WHERE id=2`,
      ],
      ['unposted reversal', 'UPDATE gl_entries SET is_posted=0 WHERE id=20'],
      ['wrong reversal accounts', 'UPDATE gl_entry_items SET account_id=999 WHERE entry_id=20'],
    ])('%s does not excuse a reversed original', async (_label, sql) => {
      await seedPair();
      await query(sql);
      expect((await rule(ruleId)).map((item) => item.id)).toContain(1);
    });
    if (kind === 'bank')
      test('a reversal in another bank account cannot preserve the original', async () => {
        await seedPair();
        await query('UPDATE bank_transactions SET bank_account_id=8 WHERE id=2');
        expect((await rule(ruleId)).map((item) => item.id)).toContain(1);
      });
    test('an ambiguous second reversal link is flagged', async () => {
      await seedPair();
      await insert('document_links', {
        source_type: `${kind}_transaction`,
        source_id: 1,
        target_type: `${kind}_transaction`,
        target_id: 999,
      });
      expect((await rule(ruleId)).map((item) => item.id)).toContain(1);
    });
  });

  if (driver === 'mysql')
    test('legacy AP HAVING paid_amount resolves to invoice field and misses corrupt paid amount', async () => {
      await seedSettlement('ap', {
        invoice: { paid_amount: 95, balance_amount: 5 },
        item: { amount: 100, discount_amount: 0 },
      });
      const oldRows = await query(`SELECT i.id, i.total_amount, i.paid_amount, i.balance_amount,
        SUM(pi.amount) AS paid_amount FROM ap_invoices i
      LEFT JOIN ap_payment_items pi ON pi.invoice_id=i.id
      LEFT JOIN ap_payments p ON p.id=pi.payment_id
      GROUP BY i.id, i.total_amount, i.paid_amount, i.balance_amount
      HAVING ABS(i.balance_amount-(i.total_amount-COALESCE(paid_amount,0)))>0.01`);
      expect(oldRows).toEqual([]);
      expect(await rule(balanceRule('ap'))).toHaveLength(1);
    });
});
