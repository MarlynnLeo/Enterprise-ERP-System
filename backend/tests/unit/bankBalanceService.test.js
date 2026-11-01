jest.mock('../../src/utils/logger', () => ({ logger: { debug: jest.fn() } }));
const BankBalanceService = require('../../src/services/business/BankBalanceService');

describe('bank balance transaction invariant', () => {
  test('both account and aggregate use current locking reads after an existing RR snapshot', async () => {
    const connection = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[{ id: 1, opening_balance: '1000.00', account_name: 'Bank' }]])
        .mockResolvedValueOnce([[{ movement: '-300.00', last_transaction_date: '2026-10-23' }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };
    await expect(BankBalanceService.syncAccountBalance(connection, 1)).resolves.toMatchObject({
      balance: 700,
    });
    expect(connection.execute.mock.calls[0][0]).toMatch(/FOR UPDATE/);
    expect(connection.execute.mock.calls[1][0]).toMatch(/FOR UPDATE/);
    expect(connection.execute.mock.calls[1][0]).toMatch(/status IS NULL OR status = 'approved'/);
    expect(connection.execute.mock.calls[2][1]).toEqual([700, '2026-10-23', 1]);
  });

  test('opening plus movement rounds in decimal, including half-cent input', async () => {
    const connection = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[{ id: 1, opening_balance: '1.005', account_name: 'Bank' }]])
        .mockResolvedValueOnce([[{ movement: '0', last_transaction_date: null }]])
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };
    await expect(BankBalanceService.syncAccountBalance(connection, 1)).resolves.toMatchObject({
      balance: 1.01,
    });
  });

  test('failed reads propagate so the caller can roll back the financial transaction', async () => {
    const connection = { execute: jest.fn().mockRejectedValue(new Error('deadlock')) };
    await expect(BankBalanceService.syncAccountBalance(connection, 1)).rejects.toThrow('deadlock');
    expect(connection.execute).toHaveBeenCalledTimes(1);
  });
});
