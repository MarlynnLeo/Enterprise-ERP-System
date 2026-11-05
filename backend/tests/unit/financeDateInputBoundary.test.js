const { spawnSync } = require('node:child_process');
const path = require('node:path');

jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));

const db = require('../../src/config/db');
const { normalizeDateInput } = require('../../src/models/finance/helpers');
const Transfer = require('../../src/models/cash/Transfer');
const finance = require('../../src/models/finance');

describe('financial business dates', () => {
  test.each([
    ['2026-11-04', '2026-11-04'],
    [' 2026-11-04 ', '2026-11-04'],
    ['2026-11-04T23:59:59.999Z', '2026-11-04'],
    ['2026-11-04T00:00:00+08:00', '2026-11-04'],
    ['2026-11-04 12:30:59', '2026-11-04'],
    [new Date(2026, 10, 4), '2026-11-04'],
    ['2024-02-29', '2024-02-29'],
  ])('keeps the selected calendar date in %p', (input, expected) => {
    expect(normalizeDateInput(input, '日期')).toBe(expected);
  });

  test.each([
    '2026-11-04junk',
    '2026-11-04T00:00:00Zjunk',
    '2026-11-04T24:00:00Z',
    '2026-11-04T12:60:00Z',
    '2026-11-04T12:30:60Z',
    '2026-11-04T12:30:00+24:00',
    '2026-02-29',
    '2026-11-31',
    ['2026-11-04'],
    { toString: () => '2026-11-04' },
    true,
    0,
    null,
    undefined,
    '',
    new Date(NaN),
  ])('rejects an incomplete or coerced date %p with a typed input error', (input) => {
    expect(() => normalizeDateInput(input, '日期')).toThrow(
      expect.objectContaining({ httpStatus: 400, errorCode: 'VALIDATION_ERROR' })
    );
  });
});

describe('fund transfer date persistence', () => {
  let connection;
  const transfer = {
    from_account_id: 1,
    to_account_id: 2,
    created_by: 7,
    amount: '0.014999999999999999999',
    transaction_number: 'FT-DATE-BOUNDARY',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    connection = {
      beginTransaction: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM bank_accounts')) {
          return [
            [
              { id: 1, currency_code: 'CNY', is_active: 1 },
              { id: 2, currency_code: 'CNY', is_active: 1 },
            ],
          ];
        }
        return [{ insertId: 9 }];
      }),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);
  });

  test.each(['2026-11-04junk', ['2026-11-04'], '2026-02-30', '', undefined])(
    'rejects date %p before storing a request or moving funds',
    async (transactionDate) => {
      const data = { ...transfer, transaction_date: transactionDate };
      await expect(Transfer.transferFunds(data)).rejects.toMatchObject({ httpStatus: 400 });
      expect(connection.execute).not.toHaveBeenCalled();
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);

      jest.clearAllMocks();
      await expect(Transfer._executeTransfer(data, connection)).rejects.toMatchObject({
        httpStatus: 400,
      });
      expect(connection.execute).not.toHaveBeenCalled();
      expect(connection.rollback).not.toHaveBeenCalled();
      expect(connection.release).not.toHaveBeenCalled();
      expect(finance.createEntry).not.toHaveBeenCalled();
    }
  );

  test('persists a real calendar date and the original decimal amount as a pending request', async () => {
    await expect(
      Transfer.transferFunds({
        ...transfer,
        transaction_date: '2026-11-04T00:00:00.000Z',
      })
    ).resolves.toMatchObject({ id: 9, status: 'pending' });
    const insert = connection.execute.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO fund_transfer_requests')
    );
    expect(insert[1].slice(1, 5)).toEqual([1, 2, 0.01, '2026-11-04']);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(finance.createEntry).not.toHaveBeenCalled();
  });
});

test.each(['Asia/Shanghai', 'America/Los_Angeles'])(
  'bank monthly statistics include both calendar boundaries in %s',
  (timezone) => {
    const source = `
      const { DatabaseSync } = require('node:sqlite');
      const fixture = new DatabaseSync(':memory:');
      fixture.exec(\`
        CREATE TABLE bank_accounts (id INTEGER, current_balance NUMERIC,
          is_active INTEGER, currency_code TEXT, bank_name TEXT);
        CREATE TABLE bank_transactions (transaction_date TEXT, transaction_type TEXT,
          amount NUMERIC, status TEXT);
        INSERT INTO bank_accounts VALUES (1, 0.3, 1, 'CNY', 'Test bank');
        INSERT INTO bank_transactions VALUES
          ('2026-10-31', 'income', 100, 'approved'),
          ('2026-11-01', 'income', 0.1, 'approved'),
          ('2026-11-30', 'income', 0.2, 'approved'),
          ('2026-12-01', 'income', 100, 'approved'),
          ('2026-11-15', 'expense', 0.05, 'approved'),
          ('2026-11-30', 'income', 1000, 'pending'),
          ('2026-11-01', 'deposit', 0.3, NULL);
      \`);
      const dbPath = require.resolve('./src/config/db');
      require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: {
        pool: { execute: async (sql, values = []) => [fixture.prepare(sql).all(...values)] }
      } };
      const NativeDate = Date;
      global.Date = class extends NativeDate {
        constructor(...values) {
          super(...(values.length ? values : ['2026-11-05T12:00:00']));
        }
      };
      require('./src/models/cash/Reports').getBankAccountsStats().then(result => {
        process.stdout.write(JSON.stringify(result.summary));
        fixture.close();
      }).catch(error => { process.stderr.write(error.stack); process.exitCode = 1; });
    `;
    const result = spawnSync(process.execPath, ['-e', source], {
      cwd: path.resolve(__dirname, '../..'),
      env: { ...process.env, TZ: timezone },
      encoding: 'utf8',
      timeout: 10000,
    });
    expect(result.status).toBe(0);
    const summary = JSON.parse(result.stdout);
    expect(summary.total_in_last_month).toBeCloseTo(0.6, 12);
    expect(summary.total_out_last_month).toBe(0.05);
  }
);
