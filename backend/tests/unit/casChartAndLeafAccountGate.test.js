/* global describe, test, expect, jest, beforeEach, afterEach */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const { DEFAULT_ACCOUNT_CODES, accountingConfig } = require('../../src/config/accountingConfig');
const LeafAccountResolver = require('../../src/services/finance/LeafAccountResolver');
const GLService = require('../../src/services/finance/GLService');
const { classifyProfitLossAccounts, profitLossAccountRules } = require('../../src/utils/finance/profitLossAccounts');

describe('CAS 5xxx/6xxx chart & leaf-account posting gate', () => {
  let sqlite;
  let connection;

  beforeEach(() => {
    jest.clearAllMocks();
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE gl_accounts (
        id INTEGER PRIMARY KEY,
        account_code TEXT,
        account_name TEXT,
        account_type TEXT,
        currency_code TEXT DEFAULT 'CNY',
        parent_id INTEGER,
        is_active INTEGER DEFAULT 1,
        has_customer INTEGER DEFAULT 0,
        has_supplier INTEGER DEFAULT 0,
        has_employee INTEGER DEFAULT 0,
        has_department INTEGER DEFAULT 0,
        has_project INTEGER DEFAULT 0
      );
      CREATE TABLE bank_accounts (
        id INTEGER PRIMARY KEY,
        account_number TEXT,
        account_name TEXT,
        bank_name TEXT,
        currency_code TEXT DEFAULT 'CNY',
        gl_account_id INTEGER
      );
      CREATE TABLE gl_periods (
        id INTEGER PRIMARY KEY,
        period_name TEXT,
        start_date TEXT,
        end_date TEXT,
        is_closed INTEGER DEFAULT 0,
        is_locked INTEGER DEFAULT 0,
        status TEXT DEFAULT 'open'
      );
      CREATE TABLE users (
        id INTEGER PRIMARY KEY,
        username TEXT,
        real_name TEXT,
        status INTEGER DEFAULT 1
      );
      INSERT INTO users VALUES (1, 'admin', 'Admin', 1);
      INSERT INTO gl_periods VALUES (1, '2026-12', '2026-12-01', '2026-12-31', 0, 0, 'open');
      INSERT INTO gl_accounts (id, account_code, account_name, account_type, currency_code, parent_id) VALUES
        (2, '1002', '银行存款', '资产', 'CNY', NULL),
        (201, '100202', '工行美元户', '资产', 'USD', 2),
        (202, '100203', '工行人民币户', '资产', 'CNY', 2),
        (3, '1122', '应收账款', '资产', 'CNY', NULL),
        (301, '112201', '应收账款-人民币', '资产', 'CNY', 3),
        (302, '112202', '应收账款-美元', '资产', 'USD', 3),
        (8, '2202', '应付账款', '负债', 'CNY', NULL),
        (801, '220201', '暂估', '负债', 'CNY', 8),
        (802, '220202', '应付账款-人民币', '负债', 'CNY', 8),
        (803, '220203', '应付账款-美元', '负债', 'USD', 8),
        (50, '5001', '生产成本', '成本', 'CNY', NULL),
        (51, '5101', '制造费用', '成本', 'CNY', NULL),
        (60, '6001', '主营业务收入', '收入', 'CNY', NULL),
        (64, '6401', '主营业务成本', '成本', 'CNY', NULL),
        (643, '6403', '税金及附加', '费用', 'CNY', NULL),
        (662, '6602', '管理费用', '费用', 'CNY', NULL);
      INSERT INTO bank_accounts VALUES
        (10, '100203', '工行人民币基本户', '工商银行', 'CNY', 202),
        (11, '100202', '工行美元结算户', '工商银行', 'USD', NULL);
    `);

    const exec = async (sql, params = []) => {
      const clean = sql.replace(/\s+(?:FOR UPDATE|LOCK IN SHARE MODE)\b/g, '');
      const stmt = sqlite.prepare(clean);
      if (/^\s*SELECT/i.test(clean)) return [stmt.all(...params)];
      const res = stmt.run(...params);
      return [{ insertId: Number(res.lastInsertRowid), affectedRows: Number(res.changes) }];
    };
    connection = {
      execute: jest.fn(exec),
      query: jest.fn(exec),
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);
    db.pool.execute.mockImplementation(exec);
  });

  afterEach(() => sqlite.close());

  test('DEFAULT_ACCOUNT_CODES uses CAS 5xxx cost and 6xxx P&L standard numbering', () => {
    expect(DEFAULT_ACCOUNT_CODES).toMatchObject({
      PRODUCTION_COST: '5001',
      MANUFACTURING_EXPENSE: '5101',
      WORK_IN_PROCESS: '1409',
      SALES_REVENUE: '6001',
      OTHER_REVENUE: '6051',
      ASSET_DISPOSAL_GAIN_LOSS: '6115',
      NON_OPERATING_INCOME: '6301',
      SALES_COST: '6401',
      COST_OF_GOODS_SOLD: '6401',
      TAX_AND_SURCHARGES: '6403',
      SALES_EXPENSE: '6601',
      ADMIN_EXPENSE: '6602',
      FINANCE_EXPENSE: '6603',
      EXCHANGE_GAIN_LOSS: '660304',
      ASSET_IMPAIRMENT_LOSS: '6701',
      CREDIT_IMPAIRMENT_LOSS: '6702',
      NON_OPERATING_EXPENSE: '6711',
    });
  });

  test('profitLossAccounts classifies 5001/5101 as production and 6001/6401/6403/6602 as P&L', () => {
    const accounts = sqlite
      .prepare('SELECT id, account_code, account_type, parent_id FROM gl_accounts')
      .all();
    const categories = classifyProfitLossAccounts(accounts, profitLossAccountRules(accountingConfig));
    expect(categories.get(50)).toBe('production');
    expect(categories.get(51)).toBe('production');
    expect(categories.get(60)).toBe('income');
    expect(categories.get(64)).toBe('cost');
    expect(categories.get(643)).toBe('expense');
    expect(categories.get(662)).toBe('expense');
  });

  test('LeafAccountResolver resolves CNY/USD AR, AP (excluding 220201 GR/IR), and specific bank accounts', async () => {
    await expect(
      LeafAccountResolver.resolveLeafAccountId(connection, { accountCode: '1122', currencyCode: 'CNY' })
    ).resolves.toBe(301);
    await expect(
      LeafAccountResolver.resolveLeafAccountId(connection, { accountCode: '1122', currencyCode: 'USD' })
    ).resolves.toBe(302);
    await expect(
      LeafAccountResolver.resolveLeafAccountId(connection, {
        accountCode: '2202',
        currencyCode: 'CNY',
        excludeCodes: ['220201'],
      })
    ).resolves.toBe(802);
    await expect(
      LeafAccountResolver.resolveLeafAccountId(connection, {
        accountCode: '2202',
        currencyCode: 'USD',
        excludeCodes: ['220201'],
      })
    ).resolves.toBe(803);
    await expect(
      LeafAccountResolver.resolveBankGlAccountId(connection, { bankAccountId: 10, accountingConfig })
    ).resolves.toBe(202);
    await expect(
      LeafAccountResolver.resolveBankGlAccountId(connection, { bankAccountId: 11, accountingConfig })
    ).resolves.toBe(201);
  });

  test('GLService.createEntry rejects non-leaf parent accounts even for automated vouchers', async () => {
    await expect(
      GLService.createEntry(
        {
          entry_date: '2026-12-07',
          posting_date: '2026-12-07',
          period_id: 1,
          document_type: 'sales_invoice',
          document_number: 'AR-TEST-1',
          created_by: 1,
          is_posted: 1,
          status: 'posted',
        },
        [
          { account_id: 3, debit_amount: 100, credit_amount: 0, description: '父科目1122' },
          { account_id: 60, debit_amount: 0, credit_amount: 100, description: '收入' },
        ],
        connection
      )
    ).rejects.toThrow('存在下级明细科目');
  });
});
