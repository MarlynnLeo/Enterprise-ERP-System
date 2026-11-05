/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn(), execute: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn().mockResolvedValue('CASH-11'),
}));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: { loadFromDatabase: jest.fn(), getAccountCode: (key) => key },
}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const Cash = require('../../src/models/cash/CashTransaction');
const Metadata = require('../../src/services/finance/cashVoucherMetadata');
const {
  normalizeEntryItems,
  assertEntryAuxiliaries,
} = require('../../src/utils/finance/entryDataIntegrity');

const base = {
  transaction_type: 'expense',
  transaction_date: '2026-10-23',
  amount: 888.88,
  category: 'office',
  description: '现金办公支出',
  created_by: 1,
};
const accounts = [
  { id: 1001, has_project: 1 },
  { id: 6602, has_department: 1 },
];

function fixture() {
  let row;
  const connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    query: jest.fn(async (_sql, values) => [values.map((id) => ({ id }))]),
    execute: jest.fn(async (sql, values = []) => {
      if (sql.includes('INSERT INTO cash_transactions')) {
        row = {
          id: 11,
          ...base,
          status: 'draft',
          transaction_number: 'CASH-11',
          voucher_metadata: values[10],
        };
        return [{ insertId: 11 }];
      }
      if (sql.includes('FROM cash_transactions')) return [[{ ...row }]];
      if (sql.startsWith('SELECT entry_number')) return [[{ entry_number: 'GL-11' }]];
      if (sql.includes('FROM gl_entries')) return [[]];
      if (sql.includes('FROM gl_periods')) return [[{ id: 1 }]];
      if (sql.includes('FROM gl_accounts')) return [[{ id: values[0] === 'CASH' ? 1001 : 6602 }]];
      if (sql.startsWith('UPDATE cash_transactions')) {
        if (sql.includes('voucher_metadata = ?')) row.voucher_metadata = values[7];
        if (sql.includes("SET status = 'pending'")) row.status = 'pending';
        if (sql.includes("SET status = 'approved'")) row.status = 'approved';
        if (sql.includes('gl_entry_id = ?')) row.gl_entry_id = values[0];
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected cash query: ${sql}`);
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.execute.mockImplementation(async () => [
    [{ id: 11, voucher_metadata: row.voucher_metadata }],
  ]);
  finance.createEntry.mockImplementation(async (_header, items, conn) => {
    await assertEntryAuxiliaries(conn, normalizeEntryItems(items), accounts);
    return 51;
  });
  return { connection, row: () => row };
}

beforeEach(() => jest.clearAllMocks());

describe('cash auxiliary metadata survives the actual model lifecycle', () => {
  test('create, edit, submit and approve retain business dimensions and exact amount', async () => {
    const state = fixture();
    await Cash.createCashTransaction({
      ...base,
      project_name: '办公设备维护',
      department_id: 21,
      cost_center_id: 31,
    });
    expect(JSON.parse(state.row().voucher_metadata)).toEqual({
      project_name: '办公设备维护',
      department_id: 21,
      cost_center_id: 31,
    });
    await Cash.updateCashTransaction(11, { ...base, description: '修订摘要' });
    const detail = await Cash.getCashTransactionById(11);
    expect(detail).toMatchObject({
      projectName: '办公设备维护',
      departmentId: 21,
      costCenterId: 31,
    });
    await Cash.submitForAudit(11, 1);
    await expect(Cash.approveTransaction(11, 1)).rejects.toThrow('不能审核自己');
    await Cash.approveTransaction(11, 2);
    expect(state.row().status).toBe('approved');
    const [, items] = finance.createEntry.mock.calls[0];
    expect(items).toHaveLength(2);
    for (const item of items)
      expect(item).toMatchObject({
        project_name: '办公设备维护',
        department_id: 21,
        cost_center_id: 31,
      });
    expect(items.reduce((sum, item) => sum + item.debit_amount, 0)).toBe(888.88);
    expect(items.reduce((sum, item) => sum + item.credit_amount, 0)).toBe(888.88);
  });

  test.each([
    [{ department_id: 21 }, '项目名称'],
    [{ project_name: '办公设备维护' }, '部门'],
  ])('missing true required metadata remains rejected at approval', async (metadata, label) => {
    const state = fixture();
    await Cash.createCashTransaction({ ...base, ...metadata });
    await Cash.submitForAudit(11, 1);
    await expect(Cash.approveTransaction(11, 2)).rejects.toThrow(label);
    expect(state.row().status).toBe('pending');
    expect(state.row().gl_entry_id).toBeUndefined();
    expect(state.connection.rollback).toHaveBeenCalled();
  });

  test('explicit edits can clear an auxiliary without dropping the other saved dimensions', async () => {
    const state = fixture();
    await Cash.createCashTransaction({ ...base, project_name: '办公设备维护', department_id: 21 });
    await Cash.updateCashTransaction(11, { ...base, project_name: null });
    expect(JSON.parse(state.row().voucher_metadata)).toEqual({
      project_name: null,
      department_id: 21,
    });
  });
});

describe('cash auxiliary input contract', () => {
  test('keeps only supported explicit dimensions and accepts camelCase', () => {
    expect(
      Metadata.normalizeCashVoucherMetadata({
        projectName: ' 实际项目 ',
        departmentId: '21',
        created_by: 88,
        account_id: 99,
        amount: 777,
      })
    ).toEqual({ project_name: '实际项目', department_id: 21 });
    expect(
      Metadata.exposeCashVoucherMetadata({
        id: 1,
        voucher_metadata: '{"project_name":"P","department_id":21}',
      })
    ).toMatchObject({ id: 1, projectName: 'P', departmentId: 21 });
  });

  test.each([0, -1, 1.5, '1trailing', 'NaN'])(
    'rejects malformed dimension identifier %s',
    (value) => {
      expect(() => Metadata.normalizeCashVoucherMetadata({ department_id: value })).toThrow(
        '正整数'
      );
    }
  );

  test('does not infer a project, department or employee from an operator', () => {
    expect(Metadata.normalizeCashVoucherMetadata({ created_by: 21, approved_by: 31 })).toEqual({});
    expect(() =>
      Metadata.normalizeCashVoucherMetadata({ employee_id: 1, employee_source: 'other' })
    ).toThrow('hr或user');
  });

  test('rejects invalid persisted metadata instead of silently removing required dimensions', () => {
    expect(() => Metadata.readCashVoucherMetadata('{')).toThrow('格式无效');
    expect(() => Metadata.readCashVoucherMetadata([])).toThrow('必须是对象');
  });
});
