/* global beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/finance', () => ({ createEntry: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn().mockResolvedValue('DEP-202610'),
}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({
  tryAutoLink: jest.fn().mockResolvedValue(),
}));
jest.mock('../../src/config/accountingConfig', () => ({
  accountingConfig: {
    loadFromDatabase: jest.fn().mockResolvedValue(),
    getAccountCode: key => key,
  },
}));

const db = require('../../src/config/db');
const finance = require('../../src/models/finance');
const assetsModel = require('../../src/models/assets');
const DocumentLinkService = require('../../src/services/business/DocumentLinkService');
const {
  normalizeEntryItems,
  assertEntryAuxiliaries,
} = require('../../src/utils/finance/entryDataIntegrity');

const makeAsset = (id, departmentId) => ({
  id,
  asset_code: `FA-${id}`,
  asset_name: `Machine ${id}`,
  acquisition_date: '2026-01-01',
  acquisition_cost: 60000,
  depreciation_method: 'straight_line',
  useful_life: 60,
  salvage_value: 0,
  accumulated_depreciation: 0,
  impairment_amount: 0,
  current_value: 60000,
  audit_status: 'approved',
  status: '在用',
  department_id: departmentId,
});

describe('asset depreciation retains source departments', () => {
  let assetRecords;
  let connection;

  beforeEach(() => {
    jest.clearAllMocks();
    assetRecords = [makeAsset(1, 21), makeAsset(2, 22), makeAsset(3, 21)];
    const query = jest.fn(async (sql, values) => {
      if (sql.includes('FROM gl_periods')) return [[{ id: 1 }]];
      if (sql.includes('FROM gl_accounts')) {
        return [[{ id: values[0] === 'DEPRECIATION_EXPENSE' ? 6602 : 1602 }]];
      }
      if (sql.includes('FROM fixed_assets WHERE id')) {
        return [assetRecords.filter(asset => asset.id === values[0])];
      }
      if (sql.includes('SELECT id FROM fixed_asset_depreciation_details')) return [[]];
      if (sql.includes('FROM departments')) return [values.map(id => ({ id }))];
      return [{ insertId: 100 + query.mock.calls.length, affectedRows: 1 }];
    });
    connection = {
      query,
      execute: query,
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
    };
    db.pool.getConnection.mockResolvedValue(connection);
    finance.createEntry.mockImplementation(async (_header, lines, conn) => {
      await assertEntryAuxiliaries(conn, normalizeEntryItems(lines), [
        { id: 6602, has_department: 1 },
        { id: 1602 },
      ]);
      return 501;
    });
  });

  test('a mixed batch balances each actual department without merging all expense into one department', async () => {
    const result = await assetsModel.submitDepreciation(
      '2026-10',
      assetRecords.map(({ id }) => ({ id })),
      { created_by: 5 }
    );
    expect(result).toMatchObject({ totalAmount: 3000, processedAssets: 3 });
    const [, lines, conn] = finance.createEntry.mock.calls[0];
    expect(conn).toBe(connection);
    expect(lines).toEqual([
      expect.objectContaining({ account_id: 6602, department_id: 21, debit_amount: 2000, credit_amount: 0 }),
      expect.objectContaining({ account_id: 1602, department_id: 21, debit_amount: 0, credit_amount: 2000 }),
      expect.objectContaining({ account_id: 6602, department_id: 22, debit_amount: 1000, credit_amount: 0 }),
      expect.objectContaining({ account_id: 1602, department_id: 22, debit_amount: 0, credit_amount: 1000 }),
    ]);
    expect(result.records.map(record => record.departmentId)).toEqual([21, 22, 21]);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
  });

  test('missing required source department rejects and rolls back the batch without linking an invalid voucher', async () => {
    assetRecords[1].department_id = null;
    await expect(
      assetsModel.submitDepreciation('2026-10', assetRecords.map(({ id }) => ({ id })), {
        created_by: 5,
      })
    ).rejects.toThrow('部门辅助核算');
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(DocumentLinkService.tryAutoLink).not.toHaveBeenCalled();
    expect(connection.query.mock.calls.some(([sql]) => sql.includes('SET voucher_no'))).toBe(false);
  });
});
