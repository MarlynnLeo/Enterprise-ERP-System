jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn().mockResolvedValue('CASH-003'),
}));
jest.mock('../../src/models/finance', () => ({}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({}));

const db = require('../../src/config/db');
const CashTransaction = require('../../src/models/cash/CashTransaction');
const { requirePositiveMoney } = require('../../src/utils/money');
const { normalizeOpeningAmount } = require('../../src/models/finance/helpers');

describe('financial amount input and persistence', () => {
  const connection = {
    beginTransaction: jest.fn(),
    execute: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
  };
  const transaction = {
    transaction_type: 'income',
    transaction_date: '2026-11-04',
    category: 'other_income',
    description: 'Cash receipt',
    created_by: 9,
  };

  beforeEach(() => {
    jest.clearAllMocks();
    db.pool.getConnection.mockResolvedValue(connection);
    connection.execute.mockResolvedValue([{ insertId: 3 }]);
  });

  test('cash persistence and posting both round decimal half cents to the same cent', async () => {
    expect(requirePositiveMoney('1.005')).toBe(1.01);
    await expect(
      CashTransaction.createCashTransaction({ ...transaction, amount: '1.005' })
    ).resolves.toMatchObject({ transactionId: 3 });
    const insert = connection.execute.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO cash_transactions')
    );
    expect(insert[1][2]).toBe(1.01);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['1.004999999999999999999999999', 1],
    ['1.005000000000000000000000001', 1.01],
    ['9999999999999.99499999999999999', 9999999999999.99],
    ['0.00499999999999999999999', 0],
  ])(
    'uses the original decimal %s for both receipts and opening balances',
    async (amount, expected) => {
      expect(normalizeOpeningAmount(amount, '期初金额')).toBe(expected);
      if (expected === 0) {
        expect(() => requirePositiveMoney(amount)).toThrow('必须大于0');
        return;
      }
      expect(requirePositiveMoney(amount)).toBe(expected);
      await CashTransaction.createCashTransaction({ ...transaction, amount });
      const insert = connection.execute.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO cash_transactions')
      );
      expect(insert[1][2]).toBe(expected);
    }
  );

  test.each(['0x10', '0b10', '9999999999999.995', '1e1000'])(
    'rejects nondecimal and overflowing inputs %s consistently',
    (amount) => {
      expect(() => requirePositiveMoney(amount)).toThrow();
      expect(() => normalizeOpeningAmount(amount, '期初金额')).toThrow();
    }
  );

  test.each(['5junk', '0.004', 0, -1, '', true, [5], Infinity, '10000000000000'])(
    'rejects invalid amount %p without storing a truncated or zero receipt',
    async (amount) => {
      await expect(
        CashTransaction.createCashTransaction({ ...transaction, amount })
      ).rejects.toMatchObject({ httpStatus: 400 });
      expect(connection.execute).not.toHaveBeenCalled();
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalledTimes(1);
    }
  );
});
