/* global beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/services/finance/EntryOptionsService', () => ({ getEntryOptions: jest.fn() }));
jest.mock('../../src/config/accountingConfig', () => ({ accountingConfig: { loadFromDatabase: jest.fn(), getAccountCode: key => `CONFIG-${key}` } }));

const { getEntryOptions } = require('../../src/services/finance/EntryOptionsService');
const { getCashEntryOptions } = require('../../src/services/finance/CashEntryOptionsService');

beforeEach(() => jest.clearAllMocks());

test('cash entry options reflect configured accounts and required auxiliaries for all supported categories', async () => {
  const keys = ['CASH', 'SALES_REVENUE', 'OTHER_REVENUE', 'PURCHASE_COST', 'FINANCE_EXPENSE', 'ADMIN_EXPENSE'];
  const accounts = keys.map((key, index) => ({ id: index + 1, accountCode: `CONFIG-${key}`, hasProject: key === 'CASH', hasDepartment: key === 'ADMIN_EXPENSE' }));
  getEntryOptions.mockResolvedValue({ accounts, employees: [{ id: 8, realName: '业务经办', employeeSource: 'user' }], departments: [{ id: 21, name: '业务部门' }], customers: [], suppliers: [], costCenters: [] });
  const options = await getCashEntryOptions();
  expect(options.accounts.cash).toMatchObject({ id: 1, hasProject: true });
  expect(options.accounts.income.sales.accountCode).toBe('CONFIG-SALES_REVENUE');
  expect(options.accounts.income.otherIncome.accountCode).toBe('CONFIG-OTHER_REVENUE');
  expect(options.accounts.expense.purchaseExpense.accountCode).toBe('CONFIG-PURCHASE_COST');
  expect(options.accounts.expense.financeFee.accountCode).toBe('CONFIG-FINANCE_EXPENSE');
  expect(options.accounts.expense.default).toMatchObject({ accountCode: 'CONFIG-ADMIN_EXPENSE', hasDepartment: true });
  expect(options.employees[0].employeeSource).toBe('user');
  expect(options.departments).toEqual([{ id: 21, name: '业务部门' }]);
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
  require('../../src/utils/responseHandler').ResponseHandler.success(res, options);
  const http = res.json.mock.calls[0][0].data;
  expect(http.accounts.income.otherIncome.accountCode).toBe('CONFIG-OTHER_REVENUE');
  expect(http.accounts.expense.purchaseExpense.accountCode).toBe('CONFIG-PURCHASE_COST');
  expect(http.accounts.expense.financeFee.accountCode).toBe('CONFIG-FINANCE_EXPENSE');
  expect(http.accounts.income).not.toHaveProperty('other_income');
});

test('missing configured accounts stay unavailable instead of falling back to an unrelated account', async () => {
  getEntryOptions.mockResolvedValue({ accounts: [{ id: 1001, accountCode: 'UNRELATED' }] });
  const options = await getCashEntryOptions();
  expect(options.accounts.cash).toBeNull();
  expect(options.accounts.expense.default).toBeNull();
});
