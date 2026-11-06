/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: { loadFromDatabase: jest.fn(), getAccountCode: (key) => key },
}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const Bank = require('../../src/models/cash/Transaction');
const {
  assertEntryAuxiliaries,
  normalizeEntryItems,
} = require('../../src/utils/finance/entryDataIntegrity');

let database;
let connection;
const row = () => database.prepare('SELECT * FROM bank_transactions WHERE id = 1').get();
const balance = () =>
  database.prepare('SELECT current_balance FROM bank_accounts WHERE id = 2').get().current_balance;
const count = (table) => database.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count;
const writeCalls = () =>
  connection.execute.mock.calls.filter(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql));

beforeEach(() => {
  jest.clearAllMocks();
  database = new DatabaseSync(':memory:');
  database.function('NOW', () => '2026-11-06 00:00:00');
  database.exec(`
    CREATE TABLE departments (id INTEGER PRIMARY KEY, name TEXT, status INTEGER);
    CREATE TABLE users (id INTEGER PRIMARY KEY, department_id INTEGER, status INTEGER);
    CREATE TABLE bank_accounts (id INTEGER PRIMARY KEY, bank_name TEXT, account_name TEXT,
      currency_code TEXT, current_balance NUMERIC, is_active INTEGER, last_transaction_date TEXT);
    CREATE TABLE bank_transactions (id INTEGER PRIMARY KEY, transaction_number TEXT,
      bank_account_id INTEGER, transaction_date TEXT, transaction_type TEXT, amount NUMERIC,
      reference_number TEXT, description TEXT, is_reconciled INTEGER, related_party TEXT,
      created_by INTEGER, updated_by INTEGER, related_invoice_id INTEGER,
      related_invoice_type TEXT, tax_return_id INTEGER, gl_entry_id INTEGER, status TEXT,
      category TEXT, payment_method TEXT, approved_by INTEGER, approved_at TEXT, reject_reason TEXT,
      created_at TEXT, updated_at TEXT);
    CREATE TABLE gl_accounts (id INTEGER PRIMARY KEY, account_code TEXT, is_active INTEGER,
      has_department INTEGER DEFAULT 0);
    CREATE TABLE gl_periods (id INTEGER PRIMARY KEY, period_name TEXT, start_date TEXT,
      end_date TEXT, is_closed INTEGER, is_locked INTEGER, status TEXT);
    CREATE TABLE gl_entries (id INTEGER PRIMARY KEY, entry_number TEXT, document_type TEXT,
      document_number TEXT, created_by INTEGER, is_reversed INTEGER DEFAULT 0);
    CREATE TABLE gl_entry_items (id INTEGER PRIMARY KEY, entry_id INTEGER, account_id INTEGER,
      debit_amount NUMERIC, credit_amount NUMERIC, department_id INTEGER);
    INSERT INTO departments VALUES (21, '制单部门', 1), (22, '审核部门', 1);
    INSERT INTO users VALUES (11, 21, 1), (22, 22, 1);
    INSERT INTO bank_accounts VALUES (2, '本地银行', '人民币账户', 'CNY', 1000, 1, NULL);
    INSERT INTO gl_accounts VALUES (1002, 'BANK_DEPOSIT', 1, 0),
      (6602, 'ADMIN_EXPENSE', 1, 1), (6603, 'FINANCE_EXPENSE', 1, 1),
      (6051, 'OTHER_REVENUE', 1, 0);
    INSERT INTO gl_periods VALUES (1, '2026-11', '2026-11-01', '2026-11-30', 0, 0, 'open');
    INSERT INTO bank_transactions (id, transaction_number, bank_account_id, transaction_date,
      transaction_type, amount, is_reconciled, created_by, status, category)
      VALUES (1, 'BANK-DEPT-1', 2, '2026-11-06', '取款', 25, 0, 11, 'draft', 'office');
  `);
  const execute = async (sql, parameters = []) => {
    const statement = database.prepare(sql.replace(/\s+(?:FOR UPDATE|LOCK IN SHARE MODE)\b/g, ''));
    if (/^\s*SELECT/i.test(sql)) return [statement.all(...parameters)];
    const result = statement.run(...parameters);
    return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
  };
  connection = {
    beginTransaction: jest.fn(async () => database.exec('BEGIN')),
    commit: jest.fn(async () => database.exec('COMMIT')),
    rollback: jest.fn(async () => database.exec('ROLLBACK')),
    release: jest.fn(),
    execute: jest.fn(execute),
    query: jest.fn(execute),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockImplementation(async (header, items, executor) => {
    const normalized = normalizeEntryItems(items);
    const accounts = database.prepare('SELECT * FROM gl_accounts').all();
    await assertEntryAuxiliaries(executor, normalized, accounts);
    const entry = database
      .prepare(
        'INSERT INTO gl_entries (entry_number, document_type, document_number, created_by) VALUES (?, ?, ?, ?)'
      )
      .run('GL-DEPT-1', header.document_type, header.document_number, header.created_by);
    const entryId = Number(entry.lastInsertRowid);
    for (const item of normalized) {
      database
        .prepare(
          'INSERT INTO gl_entry_items (entry_id, account_id, debit_amount, credit_amount, department_id) VALUES (?, ?, ?, ?, ?)'
        )
        .run(entryId, item.account_id, item.debit_amount, item.credit_amount, item.department_id);
    }
    return entryId;
  });
});

afterEach(() => database.close());

describe('bank journal department follows the real source creator', () => {
  test.each([
    ['取款', 6602],
    ['费用', 6603],
  ])(
    '%s submits and posts the exact amount with the creator department, preserving independent audit',
    async (type, contraId) => {
      database.prepare('UPDATE bank_transactions SET transaction_type = ? WHERE id = 1').run(type);
      await Bank.submitForAudit(1);
      expect(row().status).toBe('pending');
      expect(balance()).toBe(1000);
      await expect(Bank.approveTransaction(1, 11)).rejects.toThrow('不能审核自己');
      await Bank.approveTransaction(1, 22);
      expect(row()).toMatchObject({ status: 'approved', approved_by: 22, gl_entry_id: 1 });
      expect(balance()).toBe(975);
      const items = database.prepare('SELECT * FROM gl_entry_items ORDER BY id').all();
      expect(items).toHaveLength(2);
      expect(items[0]).toMatchObject({
        account_id: contraId,
        debit_amount: 25,
        credit_amount: 0,
        department_id: 21,
      });
      expect(items[1]).toMatchObject({
        account_id: 1002,
        debit_amount: 0,
        credit_amount: 25,
        department_id: 21,
      });
      expect(database.prepare('SELECT created_by FROM gl_entries').get().created_by).toBe(22);
      const departmentLookup = connection.execute.mock.calls.filter(([sql]) =>
        sql.includes('FROM users u')
      );
      expect(departmentLookup.every(([, params]) => params[0] === 11)).toBe(true);
      expect(departmentLookup.every(([sql]) => !sql.includes('deleted_at'))).toBe(true);
    }
  );

  test.each([
    ['missing creator', 'DELETE FROM users WHERE id = 11'],
    ['missing department', 'UPDATE users SET department_id = NULL WHERE id = 11'],
    ['unknown department', 'UPDATE users SET department_id = 99 WHERE id = 11'],
    ['inactive department', 'UPDATE departments SET status = 0 WHERE id = 21'],
  ])('%s is rejected at submit before any journal or balance write', async (_label, change) => {
    database.exec(change);
    await expect(Bank.submitForAudit(1)).rejects.toMatchObject({
      errorCode: 'BANK_TRANSACTION_DEPARTMENT_REQUIRED',
      httpStatus: 400,
      action: { route: '/system/users', buttonText: '完善制单人所属部门' },
    });
    expect(row()).toMatchObject({ status: 'draft', gl_entry_id: null });
    expect(balance()).toBe(1000);
    expect(count('gl_entries')).toBe(0);
    expect(writeCalls()).toHaveLength(0);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(finance.createEntry).not.toHaveBeenCalled();
  });

  test('department invalidated after submit rolls back the approval balance adjustment', async () => {
    await Bank.submitForAudit(1);
    database.exec('UPDATE departments SET status = 0 WHERE id = 21');
    await expect(Bank.approveTransaction(1, 22)).rejects.toMatchObject({
      errorCode: 'BANK_TRANSACTION_DEPARTMENT_REQUIRED',
      httpStatus: 400,
    });
    expect(row()).toMatchObject({ status: 'pending', approved_by: null, gl_entry_id: null });
    expect(balance()).toBe(1000);
    expect(count('gl_entries')).toBe(0);
    expect(count('gl_entry_items')).toBe(0);
    expect(finance.createEntry).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('a failed voucher write really rolls back balance and pending status', async () => {
    await Bank.submitForAudit(1);
    finance.createEntry.mockImplementationOnce(async () => {
      database.exec("INSERT INTO gl_entries (entry_number) VALUES ('ROLLBACK-ONLY')");
      throw new Error('真实凭证写入失败');
    });
    await expect(Bank.approveTransaction(1, 22)).rejects.toThrow('真实凭证写入失败');
    expect(row()).toMatchObject({ status: 'pending', gl_entry_id: null });
    expect(balance()).toBe(1000);
    expect(count('gl_entries')).toBe(0);
    expect(count('gl_entry_items')).toBe(0);
    expect(connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('an inflow account without required department keeps its existing posting path', async () => {
    database.exec(
      "UPDATE bank_transactions SET transaction_type = '存款' WHERE id = 1; DELETE FROM users WHERE id = 11;"
    );
    await Bank.submitForAudit(1);
    await Bank.approveTransaction(1, 22);
    expect(balance()).toBe(1025);
    expect(row().status).toBe('approved');
    expect(
      database
        .prepare('SELECT department_id FROM gl_entry_items')
        .all()
        .map((item) => item.department_id)
    ).toEqual([null, null]);
    expect(connection.execute.mock.calls.some(([sql]) => sql.includes('FROM users u'))).toBe(false);
  });
});
