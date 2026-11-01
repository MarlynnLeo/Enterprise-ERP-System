/* global beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn() } }));
jest.mock('../../src/utils/userUtils', () => ({ resolveActorUserId: jest.fn().mockResolvedValue(2) }));
jest.mock('../../src/services/external/FinanceIntegrationService', () => ({ resolveAccountIds: jest.fn().mockResolvedValue({ ADMIN_EXPENSE: 6602, EMPLOYEE_PAYABLE: 2211 }) }));
jest.mock('../../src/services/finance/GLService', () => ({ getPeriodIdByDate: jest.fn().mockResolvedValue(1) }));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const Salary = require('../../src/services/business/hr/salaryService');
const { normalizeEntryItems, assertEntryAuxiliaries } = require('../../src/utils/finance/entryDataIntegrity');

beforeEach(() => jest.clearAllMocks());

test.each([21, null])('salary department %s comes from the employee record and respects account requirements', async department => {
  const connection = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    query: jest.fn(async (_sql, values) => [values.map(id => ({ id }))]),
    execute: jest.fn(async sql => {
      if (sql.includes('FROM hr_salary_records')) {
        expect(sql).toContain('e.department_id AS employee_department_id');
        return [[{ id: 7, employee_id: 9, employee_department_id: department, gross_salary: 2075, period: '2026-10', calculated_by: 1, status: 'draft' }]];
      }
      if (sql.includes('FROM gl_entries')) return [[]];
      return [{ affectedRows: 1 }];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockImplementation(async (_header, items, conn) => {
    await assertEntryAuxiliaries(conn, normalizeEntryItems(items), [{ id: 6602, has_department: 1 }, { id: 2211, has_employee: 1 }]);
    return 70;
  });
  const result = Salary.confirmAndPostSalary(7, 2);
  if (!department) {
    await expect(result).rejects.toThrow('部门');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.execute.mock.calls.some(([sql]) => sql.includes('UPDATE hr_salary_records'))).toBe(false);
  } else {
    await expect(result).resolves.toMatchObject({ entryId: 70, amount: 2075 });
    const [, lines] = finance.createEntry.mock.calls[0];
    expect(lines.every(item => item.department_id === 21 && item.employee_id === 9 && item.employee_source === 'hr')).toBe(true);
    expect(connection.commit).toHaveBeenCalledTimes(1);
  }
});

test('a persisted salary voucher link is reused on a second confirmation', async () => {
  const salary = { id: 7, employee_id: 9, employee_department_id: 21, gross_salary: 2075, period: '2026-10', calculated_by: 1, status: 'draft' };
  let voucher;
  let items;
  const connection = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    execute: jest.fn(async (sql, values) => {
      if (sql.includes('FROM hr_salary_records')) return [[{ ...salary }]];
      if (sql.includes('FROM gl_entries')) return [voucher ? [voucher] : []];
      if (sql.includes('FROM gl_entry_items')) return [items];
      if (sql.includes('UPDATE hr_salary_records')) { salary.status = 'approved'; salary.gl_entry_id = values[0]; }
      return [{ affectedRows: 1 }];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockImplementation(async (header, lines) => {
    voucher = { id: 70, entry_number: 'GL70', ...header, is_reversed: 0 };
    items = lines;
    return 70;
  });
  await expect(Salary.confirmAndPostSalary(7, 2)).resolves.toMatchObject({ entryId: 70 });
  expect(salary.gl_entry_id).toBe(70);
  await expect(Salary.confirmAndPostSalary(7, 2)).resolves.toMatchObject({ entryId: 70, skipped: true });
  expect(finance.createEntry).toHaveBeenCalledTimes(1);
});

test('a missing salary link column aborts confirmation instead of silently approving without its voucher link', async () => {
  const error = Object.assign(new Error("Unknown column 'gl_entry_id'"), { code: 'ER_BAD_FIELD_ERROR' });
  const connection = {
    beginTransaction: jest.fn(), commit: jest.fn(), rollback: jest.fn(), release: jest.fn(),
    execute: jest.fn(async sql => {
      if (sql.includes('FROM hr_salary_records')) return [[{ id: 7, employee_id: 9, employee_department_id: 21, gross_salary: 2075, period: '2026-10', calculated_by: 1, status: 'draft' }]];
      if (sql.includes('FROM gl_entries')) return [[]];
      if (sql.includes('UPDATE hr_salary_records')) throw error;
      return [{ affectedRows: 1 }];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  finance.createEntry.mockResolvedValue(70);
  await expect(Salary.confirmAndPostSalary(7, 2)).rejects.toBe(error);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.execute.mock.calls.filter(([sql]) => sql.includes('UPDATE hr_salary_records'))).toHaveLength(1);
});
