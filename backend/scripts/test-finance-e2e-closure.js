'use strict';

// Real business lifecycle audit. All model writes commit to an explicitly
// named disposable DB; importing this module never connects to a database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const Decimal = require('decimal.js');

const databasePattern = /^erp_finance_audit_test_\d{8}(?:_\w+)?$/;
const requiredDomains = [
  { name: '会计凭证', ids: ['GL-UNBALANCED', 'GL-POST', 'GL-REVERSE'] },
  {
    name: '销售发票',
    ids: ['AR-CREATE', 'AR-CONFIRM', 'AR-PARTIAL', 'AR-FULL', 'AR-VOID', 'AR-CONCURRENT'],
  },
  {
    name: '采购发票',
    ids: ['AP-CREATE', 'AP-CONFIRM', 'AP-PARTIAL', 'AP-FULL', 'AP-VOID', 'AP-CONCURRENT'],
  },
  {
    name: '出纳管理',
    ids: ['CASH-APPROVE', 'CASH-VOID', 'CASH-SOURCE-AND-AMOUNT', 'TRANSFER-APPROVE', 'BANK-MATCH'],
  },
  { name: '费用管理', ids: ['EXPENSE-PAY', 'EXPENSE-VOID', 'EXPENSE-REPAY'] },
  { name: '固定资产', ids: ['ASSET-APPROVE', 'ASSET-DEPRECIATION', 'ASSET-DEPRECIATION-RETRY'] },
  { name: '财务报表', ids: ['REPORT-TRIAL-BALANCE', 'CLOSE-PREVIEW'] },
  { name: '税务管理', ids: ['TAX-STANDALONE', 'TAX-RETURN-PAY', 'TAX-RETURN-VOID'] },
  {
    name: '预算管理',
    ids: ['BUDGET-APPROVE-START', 'BUDGET-CONSUME', 'BUDGET-OVER-LIMIT', 'BUDGET-RELEASE'],
  },
  { name: '成本核算', ids: ['COST-CLOSING', 'CHAIN-RECEIVE-APPROVE', 'CHAIN-OUTBOUND-APPROVE'] },
  {
    name: '财务设置',
    ids: ['OPTIONS-BUSINESS', 'CLOSE-EXECUTE', 'CLOSE-REOPEN', 'CLOSE-WRITE-GUARD'],
  },
  {
    name: '财务自动化',
    ids: [
      'CHAIN-AP-GENERATE',
      'CHAIN-AP-RETRY',
      'CHAIN-AR-GENERATE',
      'CHAIN-AR-RETRY',
      'CREDIT-INTEGRITY',
    ],
  },
  {
    name: '工资审核',
    ids: ['SALARY-CALCULATE', 'SALARY-SEPARATION', 'SALARY-POST', 'SALARY-IDEMPOTENCY'],
  },
];

function parseOptions(args) {
  const options = { write: false, database: '' };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--write') options.write = true;
    else if (arg === '--database' || arg === '--output') {
      const value = args[++index];
      assert.ok(value && !value.startsWith('--'), `${arg} requires a value`);
      options[arg.slice(2)] = value;
    } else
      throw new Error(`Unsupported argument: ${arg}. Full closure cannot use subset/resume modes.`);
  }
  assert.ok(
    options.write,
    'Explicit --write is required; this audit commits real business transactions to an isolated database'
  );
  assert.match(
    options.database,
    databasePattern,
    'Use an explicitly named erp_finance_audit_test_YYYYMMDD database'
  );
  return options;
}
const cents = (value) =>
  new Decimal(value).times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
function assertBalancedVoucher(entry, items, expectedAmount) {
  assert.ok(entry, 'Business voucher must exist');
  assert.equal(Number(entry.is_posted), 1, 'Voucher must be posted');
  assert.equal(entry.status, 'posted', 'Voucher status must be posted');
  assert.notEqual(Number(entry.is_reversed), 1, 'Voucher must be active');
  assert.ok(items.length >= 2, 'Voucher must have at least two lines');
  let debit = 0,
    credit = 0;
  for (const item of items) {
    assert.ok(
      item.debit_amount != null && item.credit_amount != null,
      'Both monetary fields must be present'
    );
    const d = new Decimal(item.debit_amount),
      c = new Decimal(item.credit_amount);
    assert.ok(
      d.isFinite() && c.isFinite() && d.gte(0) && c.gte(0),
      'Line amounts must be finite and nonnegative'
    );
    assert.ok(
      (d.gt(0) && c.eq(0)) || (c.gt(0) && d.eq(0)),
      'Each line has exactly one positive side'
    );
    debit += cents(d);
    credit += cents(c);
  }
  assert.equal(debit, credit, 'Voucher debit and credit must balance to the cent');
  assert.equal(
    debit,
    cents(expectedAmount),
    'Voucher total must equal its actual business source amount'
  );
  return {
    entryId: entry.id,
    entryNumber: entry.entry_number,
    debit: debit / 100,
    credit: credit / 100,
  };
}
function assertTrialBalance(result, rawTotals) {
  assert.equal(result.isBalanced, true, 'Trial balance must actually be balanced');
  assert.ok(result.trialBalance.length > 0, 'Trial balance must include account rows');
  assert.ok(cents(rawTotals.debit) > 0, 'The report must cover actual posted business');
  assert.equal(
    cents(result.summary.total_debit),
    cents(rawTotals.debit),
    'Report debit must match posted ledger'
  );
  assert.equal(
    cents(result.summary.total_credit),
    cents(rawTotals.credit),
    'Report credit must match posted ledger'
  );
  assert.equal(cents(result.summary.total_debit), cents(result.summary.total_credit));
  assert.equal(
    cents(result.summary.total_debit_balance),
    cents(result.summary.total_credit_balance)
  );
}
function validateFullFlow(report, database, startedAt) {
  assert.equal(report.database, database, 'Full flow report database mismatch');
  assert.ok(
    report.finishedAt && Date.parse(report.startedAt) >= Date.parse(startedAt),
    'Require a fresh, finished full flow report'
  );
  assert.ok(!report.fatal, report.fatal || 'Full flow fatal error');
  assert.equal(
    report.execution?.selectedCases,
    null,
    'Subset reports cannot establish full closure'
  );
  assert.ok(
    Array.isArray(report.cases) && report.cases.length,
    'Full flow must execute actual cases'
  );
  assert.equal(
    new Set(report.cases.map((item) => item.id)).size,
    report.cases.length,
    'Duplicate case identities'
  );
  const failures = report.cases.filter((item) => item.result !== 'PASS');
  assert.deepEqual(
    failures.map((item) => ({ id: item.id, result: item.result, error: item.error })),
    [],
    'Every case must pass; blocked or skipped is incomplete'
  );
}
function summarizeDomains(cases) {
  const passed = new Set(cases.filter((item) => item.result === 'PASS').map((item) => item.id));
  return requiredDomains.map((domain) => ({
    ...domain,
    passed: domain.ids.every((id) => passed.has(id)),
    missing: domain.ids.filter((id) => !passed.has(id)),
  }));
}
function configureEnvironment(database) {
  assert.match(database, databasePattern);
  require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DB_NAME: database,
    DISABLE_CRON: 'true',
    REDIS_ENABLED: 'false',
    ENABLE_RATE_LIMIT: 'false',
    LOG_CONSOLE: 'false',
    DINGTALK_APP_KEY: '',
    DINGTALK_APP_SECRET: '',
    DINGTALK_API_TOKEN: '',
    DINGTALK_API_BASE_URL: 'http://127.0.0.1:9',
  });
}
async function runBusinessControls(database) {
  configureEnvironment(database);
  const db = require('../src/config/db');
  const query = async (sql, values = []) => (await db.pool.query(sql, values))[0];
  const one = async (sql, values) => (await query(sql, values))[0];
  assert.equal(
    (await one('SELECT DATABASE() db')).db,
    database,
    'Verify target before any fixture write'
  );
  const cases = [],
    context = {};
  const capture = async (id, run) => {
    const item = { id, result: 'RUNNING', evidence: [] };
    try {
      await run(item.evidence);
      item.result = 'PASS';
    } catch (error) {
      item.result = 'FAIL';
      item.error = error.message;
    }
    cases.push(item);
    console.log(`[${item.result}] ${id}${item.error ? `: ${item.error}` : ''}`);
  };
  const { getAuditCalendar } = require('./lib/sales-audit-runtime');
  const calendar = getAuditCalendar();
  const prefix = `FC${Date.now()}_${process.pid}`;
  const password = await require('bcryptjs').hash(crypto.randomBytes(24).toString('hex'), 10);
  for (const role of ['maker', 'reviewer']) {
    const result = await query(
      "INSERT INTO users(username,password,real_name,role,status) VALUES(?,?,?,'admin',1)",
      [`${prefix}_${role}`, password, `隔离闭环 ${role}`]
    );
    context[role] = result.insertId;
  }
  if (
    !(await one('SELECT id FROM gl_periods WHERE start_date<=? AND end_date>=?', [
      calendar.today,
      calendar.today,
    ]))
  ) {
    await require('../src/models/finance/periods').createPeriod({
      period_name: calendar.today.slice(0, 7),
      start_date: calendar.periodStart,
      end_date: calendar.periodEnd,
      fiscal_year: calendar.fiscalYear,
    });
  }
  const Salary = require('../src/services/business/hr/salaryService');
  await capture('SALARY-CALCULATE', async (evidence) => {
    const department = await one('SELECT id FROM departments WHERE status=1 ORDER BY id LIMIT 1');
    assert.ok(department, 'Salary fixture requires a real active department');
    const employee = await query(
      `INSERT INTO hr_employees(employee_no,name,employment_status,base_salary,split_base_salary,insurance_type,
      position_allowance,housing_allowance,meal_allowance,overtime_rate,department_id) VALUES(?,?,'active',2175,1000,'无社无公',0,0,0,20,?)`,
      [prefix, `${prefix} 工资测试`, department.id]
    );
    context.employeeId = employee.insertId;
    await query(
      `INSERT INTO hr_attendance(employee_id,period,days_in_month,leave_days,vacation_days,overtime_hours,
      full_attendance,late_count,missing_punch_count,status) VALUES(?,?,21.75,1,0,0,0,0,0,'confirmed')`,
      [context.employeeId, calendar.today.slice(0, 7)]
    );
    assert.ok((await Salary.calculatePeriodSalary(calendar.today.slice(0, 7), context.maker)) >= 1);
    context.salary = await one('SELECT * FROM hr_salary_records WHERE employee_id=? AND period=?', [
      context.employeeId,
      calendar.today.slice(0, 7),
    ]);
    assert.equal(context.salary.status, 'draft');
    assert.equal(cents(context.salary.gross_salary), 207500, '2175 base less one day at 100');
    assert.equal(cents(context.salary.net_salary), 207500);
    assert.equal(Number(context.salary.calculated_by), context.maker);
    evidence.push({
      salaryId: context.salary.id,
      employeeId: context.employeeId,
      gross: context.salary.gross_salary,
      net: context.salary.net_salary,
    });
  });
  await capture('SALARY-SEPARATION', async () => {
    await assert.rejects(
      () => Salary.confirmAndPostSalary(context.salary.id, context.maker),
      /必须分离/
    );
    assert.equal(
      (await one('SELECT status FROM hr_salary_records WHERE id=?', [context.salary.id])).status,
      'draft'
    );
    assert.equal(
      (
        await query('SELECT id FROM gl_entries WHERE document_number=?', [
          `SAL-${context.salary.id}`,
        ])
      ).length,
      0
    );
  });
  await capture('SALARY-POST', async (evidence) => {
    const result = await Salary.confirmAndPostSalary(context.salary.id, context.reviewer);
    const salary = await one('SELECT * FROM hr_salary_records WHERE id=?', [context.salary.id]);
    const entry = await one('SELECT * FROM gl_entries WHERE id=?', [salary.gl_entry_id]);
    const items = await query('SELECT * FROM gl_entry_items WHERE entry_id=?', [
      salary.gl_entry_id,
    ]);
    assert.equal(salary.status, 'approved');
    assert.equal(Number(salary.approved_by), context.reviewer);
    assert.equal(Number(result.entryId), Number(salary.gl_entry_id));
    assert.equal(entry.document_number, `SAL-${salary.id}`);
    assert.equal(entry.document_type, 'adjustment');
    assert.equal(entry.transaction_type, 'salary');
    assert.equal(Number(entry.transaction_id), Number(salary.id));
    for (const item of items) {
      assert.equal(Number(item.employee_id), context.employeeId);
      assert.equal(item.employee_source, 'hr');
    }
    context.salaryEntryId = entry.id;
    evidence.push(assertBalancedVoucher(entry, items, salary.gross_salary));
  });
  await capture('SALARY-IDEMPOTENCY', async (evidence) => {
    const result = await Salary.confirmAndPostSalary(context.salary.id, context.reviewer);
    assert.equal(result.skipped, true);
    assert.equal(Number(result.entryId), Number(context.salaryEntryId));
    assert.equal(
      (
        await query(
          "SELECT id FROM gl_entries WHERE transaction_type='salary' AND transaction_id=?",
          [context.salary.id]
        )
      ).length,
      1
    );
    evidence.push({ salaryId: context.salary.id, entryId: result.entryId, reused: true });
  });
  await capture('CASH-SOURCE-AND-AMOUNT', async (evidence) => {
    const Cash = require('../src/models/cash/CashTransaction');
    const created = await Cash.createCashTransaction({
      transaction_type: 'income',
      transaction_date: calendar.today,
      amount: 888.88,
      category: 'other_income',
      description: prefix,
      project_name: `${prefix} 现金审计项目`,
      created_by: context.maker,
    });
    const cashId = created.transactionId;
    await Cash.submitForAudit(cashId, context.maker);
    await assert.rejects(() => Cash.approveTransaction(cashId, context.maker), /不能审核自己/);
    await Cash.approveTransaction(cashId, context.reviewer);
    const cash = await one('SELECT * FROM cash_transactions WHERE id=?', [cashId]);
    const entry = await one('SELECT * FROM gl_entries WHERE id=?', [cash.gl_entry_id]);
    const items = await query('SELECT * FROM gl_entry_items WHERE entry_id=?', [cash.gl_entry_id]);
    assert.equal(cash.status, 'approved');
    assert.equal(entry.document_number, cash.transaction_number);
    assert.equal(entry.document_type, 'receipt');
    assert.equal(Number(cash.approved_by), context.reviewer);
    const links = await query(
      "SELECT target_id FROM document_links WHERE source_type='cash_transaction' AND source_id=? AND target_type='finance_voucher'",
      [cashId]
    );
    assert.ok(
      links.some((link) => Number(link.target_id) === Number(entry.id)),
      'Cash must link its own voucher'
    );
    evidence.push({ cashId, ...assertBalancedVoucher(entry, items, cash.amount) });
    const result = await Cash.voidApprovedTransaction(
      cashId,
      context.reviewer,
      `${prefix} 现金冲销`
    );
    const original = await one('SELECT is_reversed,reversal_entry_id FROM gl_entries WHERE id=?', [
      entry.id,
    ]);
    assert.equal(Number(original.is_reversed), 1);
    assert.equal(Number(original.reversal_entry_id), Number(result.reversalEntryId));
    assert.equal(
      (await one('SELECT status FROM cash_transactions WHERE id=?', [cashId])).status,
      'void'
    );
    evidence.push(
      assertBalancedVoucher(
        await one('SELECT * FROM gl_entries WHERE id=?', [result.reversalEntryId]),
        await query('SELECT * FROM gl_entry_items WHERE entry_id=?', [result.reversalEntryId]),
        cash.amount
      )
    );
  });
  return cases;
}
async function verifyReports(database) {
  const db = require('../src/config/db');
  const query = async (sql, values = []) => (await db.pool.query(sql, values))[0];
  assert.equal((await query('SELECT DATABASE() db'))[0].db, database);
  const result = await require('../src/models/finance/trialBalance').getTrialBalance();
  const [raw] =
    await query(`SELECT COALESCE(SUM(i.debit_amount),0) debit, COALESCE(SUM(i.credit_amount),0) credit
    FROM gl_entry_items i JOIN gl_entries e ON e.id=i.entry_id WHERE e.is_posted=1`);
  assertTrialBalance(result, raw);
  return [
    {
      id: 'REPORT-TRIAL-BALANCE',
      result: 'PASS',
      evidence: [{ summary: result.summary, isBalanced: result.isBalanced, postedLedger: raw }],
    },
  ];
}
function runChild(database) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'audit-finance-full-flow.js'), '--database', database, '--write'],
      { cwd: path.join(__dirname, '..'), env: process.env, stdio: 'inherit', windowsHide: true }
    );
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}
async function runClosure(options, dependencies = {}) {
  assert.ok(options.write, 'Explicit write authorization required');
  assert.match(options.database, databasePattern);
  const directory = path.resolve(
    __dirname,
    '../logs',
    options.database.replace('erp_finance_audit_test_', 'finance-audit-')
  );
  const output = path.resolve(options.output || path.join(directory, 'closure-results.json'));
  const report = {
    database: options.database,
    mode: 'real-business-lifecycle',
    startedAt: new Date().toISOString(),
    cases: [],
    domains: [],
  };
  try {
    report.cases.push(
      ...(await (dependencies.runBusinessControls || runBusinessControls)(options.database))
    );
    const childStartedAt = new Date().toISOString();
    report.fullFlowProcess = await (dependencies.runChild || runChild)(options.database);
    assert.equal(report.fullFlowProcess.signal, null, 'Full flow was interrupted');
    const fullFlowPath = path.join(directory, 'functional-results.json');
    const fullFlow = await (
      dependencies.readReport || ((file) => JSON.parse(fs.readFileSync(file, 'utf8')))
    )(fullFlowPath);
    report.fullFlowReport = fullFlowPath;
    report.cases.push(...(fullFlow.cases || []));
    assert.equal(report.fullFlowProcess.code, 0, 'Real full flow exited unsuccessfully');
    validateFullFlow(fullFlow, options.database, childStartedAt);
    report.cases.push(...(await (dependencies.verifyReports || verifyReports)(options.database)));
    report.domains = summarizeDomains(report.cases);
    assert.deepEqual(
      report.cases.filter((item) => item.result !== 'PASS').map((item) => item.id),
      [],
      'Supplemental business controls failed'
    );
    assert.deepEqual(
      report.domains.filter((domain) => !domain.passed),
      [],
      'All 13 finance domains require real passing evidence'
    );
    report.passed = true;
  } catch (error) {
    report.passed = false;
    report.error = error.stack;
    report.domains = summarizeDomains(report.cases);
  }
  report.finishedAt = new Date().toISOString();
  (
    dependencies.writeReport ||
    ((file, value) => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(value, null, 2));
    })
  )(output, report);
  return { report, output, exitCode: report.passed ? 0 : 1 };
}
async function cli(args = process.argv.slice(2)) {
  try {
    const options = parseOptions(args);
    const result = await runClosure(options);
    console.log(
      JSON.stringify({
        database: options.database,
        passed: result.report.passed,
        domains: result.report.domains,
        output: result.output,
      })
    );
    if (result.report.error) console.error(result.report.error);
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    const poolPath = require.resolve('../src/database/ConnectionPoolFactory');
    if (require.cache[poolPath]) await require(poolPath).closeAll();
  }
}
module.exports = {
  parseOptions,
  runClosure,
  validateFullFlow,
  summarizeDomains,
  requiredDomains,
  assertBalancedVoucher,
  assertTrialBalance,
  cli,
};
if (require.main === module) cli();
