/* global describe, test, expect, jest, beforeEach */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/models/finance', () => ({
  createEntry: jest.fn().mockResolvedValue(8801),
  reverseEntry: jest.fn().mockResolvedValue(8800),
}));

const db = require('../../src/config/db');
const financeModel = require('../../src/models/finance');
const CostAccountingService = require('../../src/services/business/CostAccountingService');

describe('CostAccountingService.allocateVariance clears 5101 overhead residual & posts FG/COGS split voucher', () => {
  let connection;

  beforeEach(() => {
    jest.clearAllMocks();
    connection = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: jest.fn(async (sql) => {
        if (sql.includes('FROM gl_periods WHERE id')) {
          return [[{ id: 12, period_name: '2026年12月', start_date: '2026-12-01', end_date: '2026-12-31', is_closed: 0, is_locked: 0 }]];
        }
        if (sql.includes('FROM production_tasks pt')) {
          return [[{ product_id: 101, product_name: '控制器', total_quantity: 100, actual_material: 4000, actual_labor: 1500, actual_overhead: 800, actual_total: 6300 }]];
        }
        if (sql.includes("transaction_type = 'sales_outbound'")) {
          // 当期完工 100 件，已销售出库 40 件 -> soldRatio = 0.40
          return [[{ sold_qty: 40 }]];
        }
        if (sql.includes("transaction_type = 'COST_VARIANCE_ALLOCATION'")) {
          return [[]];
        }
        if (sql.includes('HAVING ABS(ROUND(SUM(ei.debit_amount - ei.credit_amount)')) {
          // 510104 电费有未吸收借方残余 500.00 元
          return [[{ account_id: 5104, account_code: '510104', account_name: '电费', department_id: 5, net_debit: 500 }]];
        }
        if (sql.includes("a.account_code LIKE '5001%'")) {
          return [[{ net_debit: 0 }]];
        }
        if (sql.includes('FROM gl_accounts a') && sql.includes('1405')) {
          return [[{ id: 1405, account_code: '1405', account_name: '库存商品', currency_code: 'CNY', is_active: 1, active_children: 0 }]];
        }
        if (sql.includes('FROM gl_accounts a')) {
          return [[]];
        }
        return [{ affectedRows: 1 }];
      }),
    };
    // Match parameterized gl_accounts lookups
    connection.execute.mockImplementation(async (sql, params = []) => {
      if (sql.includes('FROM gl_periods') && sql.includes('WHERE id = ?')) {
        return [[{ id: 12, period_name: '2026年12月', start_date: '2026-12-01', end_date: '2026-12-31', is_closed: 0, is_locked: 0 }]];
      }
      if (sql.includes('FROM production_tasks pt')) {
        return [[{ product_id: 101, product_name: '控制器', total_quantity: 100, actual_material: 4000, actual_labor: 1500, actual_overhead: 800, actual_total: 6300 }]];
      }
      if (sql.includes("transaction_type = 'sales_outbound'")) {
        return [[{ sold_qty: 40 }]];
      }
      if (sql.includes("transaction_type = 'COST_VARIANCE_ALLOCATION'")) {
        return [[]];
      }
      if (sql.includes('HAVING ABS(ROUND(SUM(ei.debit_amount - ei.credit_amount)')) {
        return [[{ account_id: 5104, account_code: '510104', account_name: '电费', department_id: 5, net_debit: 500 }]];
      }
      if (sql.includes("a.account_code LIKE '5001%'")) {
        return [[{ net_debit: 0 }]];
      }
      if (sql.includes('FROM gl_accounts')) {
        const code = String(params[0] || '');
        const map = {
          '1405': { id: 1405, account_code: '1405', account_name: '库存商品', currency_code: 'CNY', is_active: 1, active_children: 0 },
          '6401': { id: 640101, account_code: '640101', account_name: '内销成本', currency_code: 'CNY', is_active: 1, active_children: 0 },
          '5001': { id: 500108, account_code: '500108', account_name: '基本生产成本', currency_code: 'CNY', is_active: 1, active_children: 0 },
        };
        return [map[code] ? [map[code]] : []];
      }
      return [{ affectedRows: 1 }];
    });
    db.pool.getConnection.mockResolvedValue(connection);
    db.pool.execute.mockResolvedValue([[]]);
    jest.spyOn(CostAccountingService, 'calculateStandardCost').mockResolvedValue({
      standardCost: { materialCost: 3800, laborCost: 1400, overheadCost: 800, totalCost: 6000 },
    });
  });

  test('clears 510104 residual 500.00 into 1405 FG (60% = 300) and 6401 COGS (40% = 200)', async () => {
    const res = await CostAccountingService.allocateVariance(12);
    expect(res).toMatchObject({
      periodId: 12,
      voucherEntryId: 8801,
      soldRatio: 0.4,
      overheadPoolResidual: 500,
    });
    expect(financeModel.createEntry).toHaveBeenCalledTimes(1);
    const [entryHeader, lines] = financeModel.createEntry.mock.calls[0];
    expect(entryHeader).toMatchObject({
      document_number: 'COSTVAR-2026年12月',
      transaction_type: 'COST_VARIANCE_ALLOCATION',
      is_posted: 1,
    });
    expect(lines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ account_id: 5104, debit_amount: 0, credit_amount: 500, department_id: 5 }),
        expect.objectContaining({ account_id: 1405, debit_amount: 300, credit_amount: 0 }),
        expect.objectContaining({ account_id: 640101, debit_amount: 200, credit_amount: 0 }),
      ])
    );
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });
});
