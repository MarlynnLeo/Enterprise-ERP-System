jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorUserId: jest.fn().mockResolvedValue(2),
}));
jest.mock('../../src/services/external/FinanceIntegrationService', () => ({
  resolveAccountIds: jest.fn().mockResolvedValue({ ADMIN_EXPENSE: 1, EMPLOYEE_PAYABLE: 2 }),
}));
jest.mock('../../src/services/finance/GLService', () => ({
  getPeriodIdByDate: jest.fn().mockResolvedValue(1),
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
const { pool } = require('../../src/config/db');
const finance = require('../../src/models/finance');
const SalaryService = require('../../src/services/business/hr/salaryService');

describe('salary batch financial confirmation is one atomic transaction', () => {
  let state, snapshot, connection;
  beforeEach(() => {
    jest.clearAllMocks();
    state = {
      salaries: [7, 8].map((id) => ({
        id,
        employee_id: id + 10,
        employee_department_id: 3,
        period: '2026-11',
        status: 'draft',
        gross_salary: '100.00',
        calculated_by: 1,
        gl_entry_id: null,
      })),
      entries: [],
    };
    connection = {
      beginTransaction: jest.fn(async () => {
        snapshot = structuredClone(state);
      }),
      commit: jest.fn(),
      rollback: jest.fn(async () => {
        state = structuredClone(snapshot);
      }),
      release: jest.fn(),
      execute: jest.fn(async (sql, values) => {
        if (sql.startsWith('SELECT id FROM hr_salary_records')) {
          expect(sql).toContain('ORDER BY id FOR UPDATE');
          return [
            state.salaries
              .filter((salary) => salary.status === 'draft')
              .map((salary) => ({ id: salary.id })),
          ];
        }
        if (sql.includes('FROM hr_salary_records s')) {
          return [[{ ...state.salaries.find((salary) => salary.id === values[0]) }]];
        }
        if (sql.includes('FROM gl_entries')) return [[]];
        if (sql.includes('UPDATE hr_salary_records')) {
          const salary = state.salaries.find((record) => record.id === values[2]);
          Object.assign(salary, {
            status: 'approved',
            gl_entry_id: values[0],
            approved_by: values[1],
          });
          return [{ affectedRows: 1 }];
        }
        throw new Error('Unexpected salary query: ' + sql);
      }),
    };
    pool.getConnection.mockResolvedValue(connection);
    finance.createEntry.mockImplementation(async (header, items, executor) => {
      expect(executor).toBe(connection);
      const entry = { id: 70 + state.entries.length, ...header, items };
      state.entries.push(entry);
      return entry.id;
    });
  });

  test('second voucher failure rolls back the first approval, all vouchers and all salary links', async () => {
    const create = finance.createEntry.getMockImplementation();
    finance.createEntry.mockImplementation(async (...args) => {
      if (args[0].transaction_id === 8) throw new Error('second salary posting failed');
      return create(...args);
    });
    await expect(SalaryService.batchConfirmAndPost('2026-11', 2)).rejects.toThrow(
      'second salary posting failed'
    );
    expect(
      state.salaries.every((salary) => salary.status === 'draft' && salary.gl_entry_id === null)
    ).toBe(true);
    expect(state.entries).toEqual([]);
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(pool.execute).not.toHaveBeenCalled();
  });

  test('confirms both salaries and vouchers together, returns exact salary ids and safely handles repetition', async () => {
    const result = await SalaryService.batchConfirmAndPost('2026-11', 2);
    expect(result.count).toBe(2);
    expect(result.results.map((row) => row.salaryId)).toEqual([7, 8]);
    expect(
      state.salaries.every((salary) => salary.status === 'approved' && salary.approved_by === 2)
    ).toBe(true);
    expect(state.entries.map((entry) => entry.transaction_id)).toEqual([7, 8]);
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.release).toHaveBeenCalledTimes(1);
    const replay = await SalaryService.batchConfirmAndPost('2026-11', 2);
    expect(replay).toEqual({ count: 0, results: [] });
    expect(state.entries).toHaveLength(2);
  });

  test('second employee segregation-of-duties failure also rolls back the whole batch', async () => {
    state.salaries[1].calculated_by = 2;
    await expect(SalaryService.batchConfirmAndPost('2026-11', 2)).rejects.toThrow(
      '核算人与财务确认人必须分离'
    );
    expect(state.salaries.every((salary) => salary.status === 'draft')).toBe(true);
    expect(state.entries).toEqual([]);
    expect(connection.commit).not.toHaveBeenCalled();
  });

  test('a caller-owned transaction is left open for its caller to commit or roll back', async () => {
    await connection.beginTransaction();
    const result = await SalaryService.confirmAndPostSalary(7, 2, connection);
    expect(result.salaryId).toBe(7);
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
});
