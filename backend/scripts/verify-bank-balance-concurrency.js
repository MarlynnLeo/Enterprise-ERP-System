'use strict';

// node scripts/verify-bank-balance-concurrency.js --write [--output report.json]
// Creates its own empty random schema, tests real InnoDB locking, then drops only
// that schema. Never selects or modifies the database configured as DB_NAME.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../.env'), quiet: true });
const mysql = require('mysql2/promise');
const BankBalanceService = require('../src/services/business/BankBalanceService');

const args = process.argv.slice(2);
if (!args.includes('--write')) {
  console.error(
    'Usage: node scripts/verify-bank-balance-concurrency.js --write [--output report.json]'
  );
  process.exitCode = 1;
} else {
  run().catch((error) => {
    console.error(error.stack);
    process.exitCode = 1;
  });
}

async function run() {
  const schema = `erp_finance_audit_test_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const assertIsolated = () => {
    assert.match(schema, /^erp_finance_audit_test_\d+_[a-f0-9]{8}$/);
    assert.notEqual(schema, process.env.DB_NAME);
  };
  assertIsolated();
  const config = {
    host: process.env.TEST_DB_HOST || process.env.DB_HOST,
    port: Number(process.env.TEST_DB_PORT || process.env.DB_PORT || 3306),
    user: process.env.TEST_DB_USER || process.env.DB_USER,
    password: process.env.TEST_DB_PASSWORD ?? process.env.DB_PASSWORD,
    dateStrings: true,
    multipleStatements: false,
  };
  const report = {
    fixtureDatabase: schema,
    productionDataAccessed: false,
    cases: [],
    cleanedUp: false,
  };
  const admin = await mysql.createConnection(config);
  const connections = [];
  let created = false;
  try {
    await admin.query(`CREATE DATABASE \`${schema}\` CHARACTER SET utf8mb4`);
    created = true;
    for (let i = 0; i < 3; i++)
      connections.push(await mysql.createConnection({ ...config, database: schema }));
    const [observer, first, second] = connections;
    assert.equal((await observer.query('SELECT DATABASE() AS db'))[0][0].db, schema);
    report.serverVersion = (await observer.query('SELECT VERSION() AS version'))[0][0].version;
    await observer.execute(`CREATE TABLE bank_accounts (
      id INT PRIMARY KEY, account_name VARCHAR(100), opening_balance DECIMAL(18,2),
      current_balance DECIMAL(18,2), last_transaction_date DATE
    ) ENGINE=InnoDB`);
    await observer.execute(`CREATE TABLE bank_transactions (
      id INT AUTO_INCREMENT PRIMARY KEY, bank_account_id INT NOT NULL,
      transaction_date DATE, transaction_type VARCHAR(30), amount DECIMAL(18,2),
      status VARCHAR(20), KEY account_status (bank_account_id, status, id)
    ) ENGINE=InnoDB`);
    await observer.execute(
      "INSERT INTO bank_accounts VALUES (1, 'Isolated bank', 1000, 1000, NULL)"
    );

    const reset = async () => {
      await observer.execute('DELETE FROM bank_transactions');
      await observer.execute(
        'UPDATE bank_accounts SET opening_balance=1000, current_balance=1000, last_transaction_date=NULL'
      );
    };
    const invariant = async () => {
      const [[row]] = await observer.execute(`SELECT a.current_balance, a.opening_balance +
        COALESCE((SELECT SUM(CASE WHEN transaction_type='income' THEN amount ELSE -amount END)
          FROM bank_transactions WHERE bank_account_id=a.id AND (status='approved' OR status IS NULL)),0)
        AS expected_balance FROM bank_accounts a WHERE id=1`);
      assert.equal(
        row.current_balance,
        row.expected_balance,
        'bank balance must equal approved ledger movements'
      );
      return Number(row.current_balance);
    };
    const prepare = async (isolation) => {
      for (const connection of [first, second]) {
        await connection.query(`SET SESSION TRANSACTION ISOLATION LEVEL ${isolation}`);
        await connection.beginTransaction();
        // Deliberately establish a read view before either writer takes the bank lock.
        await connection.execute('SELECT COUNT(*) AS existing FROM bank_transactions');
      }
    };
    const pay = async (connection, amount, { rollback = false, rejectOverdraft = false } = {}) => {
      try {
        const [[account]] = await connection.execute(
          'SELECT current_balance FROM bank_accounts WHERE id=1 FOR UPDATE'
        );
        if (rejectOverdraft && Number(account.current_balance) < amount)
          throw new Error('INSUFFICIENT_BALANCE');
        await connection.execute(
          "INSERT INTO bank_transactions (bank_account_id,transaction_date,transaction_type,amount,status) VALUES (1,'2026-10-23','expense',?,'approved')",
          [amount]
        );
        const result = await BankBalanceService.syncAccountBalance(connection, 1);
        if (rollback) {
          await connection.rollback();
          return { amount, rolledBack: true };
        }
        await connection.commit();
        return { amount, balance: result.balance };
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    };

    for (const isolation of ['REPEATABLE READ', 'READ COMMITTED']) {
      await reset();
      await prepare(isolation);
      const payments = await Promise.all([pay(first, 200), pay(second, 100)]);
      assert.equal(await invariant(), 700);
      report.cases.push({
        name: 'two committed payments after old read views',
        isolation,
        payments,
        balance: 700,
        passed: true,
      });
    }

    await reset();
    await prepare('REPEATABLE READ');
    await Promise.all([pay(first, 500, { rollback: true }), pay(second, 100)]);
    assert.equal(await invariant(), 900);
    const [[count]] = await observer.execute('SELECT COUNT(*) AS total FROM bank_transactions');
    assert.equal(count.total, 1, 'rolled back movement must not survive');
    report.cases.push({
      name: 'rollback leaves neither movement nor balance drift',
      balance: 900,
      passed: true,
    });

    await reset();
    await prepare('REPEATABLE READ');
    const overdraft = await Promise.allSettled([
      pay(first, 700, { rejectOverdraft: true }),
      pay(second, 500, { rejectOverdraft: true }),
    ]);
    const committed = overdraft.filter((item) => item.status === 'fulfilled');
    const rejected = overdraft.filter((item) => item.status === 'rejected');
    assert.equal(committed.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.message, 'INSUFFICIENT_BALANCE');
    assert.equal(await invariant(), 1000 - committed[0].value.amount);
    report.cases.push({
      name: 'concurrent overdraft blocked before ledger write',
      balance: await invariant(),
      passed: true,
    });

    await reset();
    await observer.execute(
      "INSERT INTO bank_transactions (bank_account_id,transaction_date,transaction_type,amount,status) VALUES (1,'2026-10-23','income',0.10,'approved'),(1,'2026-10-23','expense',0.20,NULL),(1,'2026-10-23','expense',300,'draft'),(1,'2026-10-23','expense',400,'pending'),(1,'2026-10-23','expense',500,'rejected'),(1,'2026-10-23','expense',600,'void')"
    );
    await first.beginTransaction();
    await BankBalanceService.syncAccountBalance(first, 1);
    await first.commit();
    assert.equal(await invariant(), 999.9);
    report.cases.push({
      name: 'decimal amounts and approved/legacy status only',
      balance: 999.9,
      passed: true,
    });
  } finally {
    await Promise.allSettled(
      connections.map(async (connection) => {
        try {
          await connection.rollback();
        } finally {
          await connection.end();
        }
      })
    );
    try {
      if (created) {
        assertIsolated();
        await admin.query(`DROP DATABASE \`${schema}\``);
        report.cleanedUp = true;
      }
    } finally {
      await admin.end();
      const outputIndex = args.indexOf('--output');
      if (outputIndex !== -1) {
        assert.ok(args[outputIndex + 1], '--output requires a filename');
        fs.writeFileSync(path.resolve(args[outputIndex + 1]), JSON.stringify(report, null, 2));
      }
      console.log(JSON.stringify(report, null, 2));
    }
  }
}
