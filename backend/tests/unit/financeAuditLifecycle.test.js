/* global describe, test, expect */
'use strict';

const path = require('node:path');
const { spawnSync } = require('node:child_process');
const audit = require('../../scripts/test-finance-e2e-closure');
const database = 'erp_finance_audit_test_20261023_lifecycle';
const supplementalIds = [
  'SALARY-CALCULATE',
  'SALARY-SEPARATION',
  'SALARY-POST',
  'SALARY-IDEMPOTENCY',
  'CASH-SOURCE-AND-AMOUNT',
  'REPORT-TRIAL-BALANCE',
];
const allCases = () =>
  [...new Set(audit.requiredDomains.flatMap((domain) => domain.ids))].map((id) => ({
    id,
    result: 'PASS',
  }));
const fullFlow = () => ({
  database,
  startedAt: new Date(Date.now() + 1000).toISOString(),
  finishedAt: new Date(Date.now() + 2000).toISOString(),
  execution: { selectedCases: null },
  cases: allCases().filter((item) => !supplementalIds.includes(item.id)),
});

test('loading audit entry points performs no database connection or application bootstrap', () => {
  expect(require('../../scripts/audit-13-finance-modules')).toBe(audit);
  expect(require.cache[require.resolve('../../src/config/db')]).toBeUndefined();
  expect(require.cache[require.resolve('../../src/app')]).toBeUndefined();
});
describe('explicit isolated write scope', () => {
  test.each(
    [
      [],
      ['--database', database],
      ['--write'],
      ['--write', '--database', 'mes'],
      ['--write', '--database', 'erp_test'],
      ['--write', '--database', `${database};DROP DATABASE mes`],
      ['--write', '--database'],
      ['--write', '--database', database, '--only', 'AR-CREATE'],
      ['--write', '--database', database, '--resume'],
      ['--write', '--database', database, '--serve'],
    ].map((args) => [args])
  )('rejects unsafe or incomplete arguments %j', (args) => {
    expect(() => audit.parseOptions(args)).toThrow();
  });
  test('accepts an explicit disposable target and writes switch', () => {
    expect(
      audit.parseOptions(['--database', database, '--write', '--output', 'report.json'])
    ).toEqual({ database, write: true, output: 'report.json' });
  });
  test.each(['test-finance-e2e-closure.js', 'audit-13-finance-modules.js'])(
    '%s fails before importing app code without explicit scope',
    (script) => {
      const child = spawnSync(
        process.execPath,
        [path.resolve(__dirname, '../../scripts', script)],
        { encoding: 'utf8', timeout: 5000, windowsHide: true }
      );
      expect(child.status).toBe(1);
      expect(child.stderr).toContain('Explicit --write is required');
      expect(child.stdout).toBe('');
    }
  );
});
describe('report completion and process failure are enforced', () => {
  const run = async (changes) => {
    let written;
    const report = fullFlow();
    const dependencies = {
      runBusinessControls: async () =>
        allCases().filter(
          (item) => supplementalIds.includes(item.id) && item.id !== 'REPORT-TRIAL-BALANCE'
        ),
      runChild: async () => ({ code: 0, signal: null }),
      readReport: async () => report,
      verifyReports: async () => [{ id: 'REPORT-TRIAL-BALANCE', result: 'PASS' }],
      writeReport: (_file, value) => {
        written = value;
      },
    };
    if (changes) changes(report, dependencies);
    const result = await audit.runClosure({ database, write: true }, dependencies);
    expect(written).toBe(result.report);
    expect(result.report.finishedAt).toBeTruthy();
    return result;
  };
  test('successful real lifecycle evidence covers all 13 domains', async () => {
    const result = await run();
    expect(result.exitCode).toBe(0);
    expect(result.report.domains).toHaveLength(13);
    expect(result.report.domains.every((domain) => domain.passed)).toBe(true);
  });
  test.each(['FAIL', 'BLOCKED', 'SKIP', 'RUNNING'])(
    '%s full-flow cases cannot produce successful closure',
    async (status) => {
      expect(
        (
          await run((report) => {
            report.cases[0].result = status;
          })
        ).exitCode
      ).toBe(1);
    }
  );
  test('a nonzero child exit cannot be hidden by an otherwise passing report', async () => {
    const result = await run((_report, dependencies) => {
      dependencies.runChild = async () => ({ code: 1, signal: null });
    });
    expect(result.exitCode).toBe(1);
    expect(result.report.error).toContain('exited unsuccessfully');
  });
  test('a killed child cannot be hidden by an old report', async () => {
    expect(
      (
        await run((_report, dependencies) => {
          dependencies.runChild = async () => ({ code: null, signal: 'SIGTERM' });
        })
      ).exitCode
    ).toBe(1);
  });
  test('a stale report from an earlier run fails', async () => {
    expect(
      (
        await run((report) => {
          report.startedAt = '2020-01-01T00:00:00Z';
        })
      ).exitCode
    ).toBe(1);
  });
  test('a report for another database fails', async () => {
    expect(
      (
        await run((report) => {
          report.database = 'mes';
        })
      ).exitCode
    ).toBe(1);
  });
  test('missing salary posting or other domain proof fails instead of counting methods', async () => {
    const result = await run((_report, dependencies) => {
      dependencies.runBusinessControls = async () => [];
    });
    expect(result.exitCode).toBe(1);
    expect(result.report.domains.find((domain) => domain.name === '工资审核').passed).toBe(false);
  });
  test('missing source cancellation coverage fails', async () => {
    const result = await run((report) => {
      report.cases = report.cases.filter((item) => item.id !== 'AP-VOID');
    });
    expect(result.exitCode).toBe(1);
    expect(result.report.domains.find((domain) => domain.name === '采购发票').missing).toContain(
      'AP-VOID'
    );
  });
  test('even a passing report with selectedCases is incomplete', async () => {
    expect(
      (
        await run((report) => {
          report.execution.selectedCases = ['AR-CREATE'];
        })
      ).exitCode
    ).toBe(1);
  });
  test('a report reader or actual business assertion error produces nonzero and a saved failure', async () => {
    expect(
      (
        await run((_report, dependencies) => {
          dependencies.verifyReports = async () => {
            throw new Error('trial balance mismatch');
          };
        })
      ).exitCode
    ).toBe(1);
    expect(
      (
        await run((_report, dependencies) => {
          dependencies.readReport = async () => {
            throw new Error('no actual report');
          };
        })
      ).exitCode
    ).toBe(1);
  });
});
describe('monetary assertions check actual outcomes', () => {
  const header = { id: 77, is_posted: 1, status: 'posted', is_reversed: 0 };
  const lines = [
    { debit_amount: '888.88', credit_amount: '0' },
    { debit_amount: '0', credit_amount: '888.88' },
  ];
  test('cash 888.88 linked to an unrelated 500 voucher fails', () => {
    expect(() =>
      audit.assertBalancedVoucher(
        header,
        [
          { debit_amount: 500, credit_amount: 0 },
          { debit_amount: 0, credit_amount: 500 },
        ],
        '888.88'
      )
    ).toThrow('actual business source amount');
  });
  test('a real matching posted voucher succeeds', () => {
    expect(audit.assertBalancedVoucher(header, lines, '888.88').debit).toBe(888.88);
  });
  test.each([
    [{ ...header, is_posted: 0 }, lines],
    [{ ...header, is_reversed: 1 }, lines],
    [header, []],
    [
      header,
      [
        { debit_amount: 1, credit_amount: 1 },
        { debit_amount: 1, credit_amount: 1 },
      ],
    ],
    [
      header,
      [
        { debit_amount: 0, credit_amount: 0 },
        { debit_amount: 0, credit_amount: 0 },
      ],
    ],
  ])('invalid accounting evidence cannot pass', (entry, items) => {
    expect(() => audit.assertBalancedVoucher(entry, items, 888.88)).toThrow();
  });
  const trial = () => ({
    isBalanced: true,
    trialBalance: [{ id: 1 }],
    summary: {
      total_debit: 100,
      total_credit: 100,
      total_debit_balance: 100,
      total_credit_balance: 100,
    },
  });
  test('isBalanced:false cannot pass a property-presence assertion', () => {
    const report = trial();
    report.isBalanced = false;
    expect(() => audit.assertTrialBalance(report, { debit: 100, credit: 100 })).toThrow(
      'actually be balanced'
    );
  });
  test('balanced-looking report must match actual posted ledger totals', () => {
    expect(() => audit.assertTrialBalance(trial(), { debit: 500, credit: 500 })).toThrow(
      'match posted ledger'
    );
  });
  test('one cent of report balance corruption fails', () => {
    const report = trial();
    report.summary.total_credit_balance = 99.99;
    expect(() => audit.assertTrialBalance(report, { debit: 100, credit: 100 })).toThrow();
  });
});
