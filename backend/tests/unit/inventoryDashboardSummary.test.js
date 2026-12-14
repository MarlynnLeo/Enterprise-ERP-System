'use strict';

const db = require('../../src/config/db');
const appCache = require('../../src/utils/appCache');
const { getDashboardSummary } = require('../../src/controllers/business/inventory/inventoryDashboardController');

describe('inventoryDashboardController.getDashboardSummary alert thresholds', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('excludes materials without min_stock/max_stock limits and classifies configured alerts accurately', async () => {
    jest.spyOn(appCache, 'getRequestDataYear').mockReturnValue('all');
    jest.spyOn(appCache, 'get').mockResolvedValue(null);
    const setCacheSpy = jest.spyOn(appCache, 'set').mockResolvedValue(true);

    const executedSqls = [];
    jest.spyOn(db.pool, 'execute').mockImplementation(async (sql) => {
      executedSqls.push(sql);
      if (sql.includes('totalItems')) {
        return [[{ totalItems: 100, totalValue: 50000 }]];
      }
      if (sql.includes('inbound_count')) {
        return [[{ inbound_count: 5, inbound_items_qty: 200 }]];
      }
      if (sql.includes('outbound_count')) {
        return [[{ outbound_count: 3, outbound_items_qty: 120 }]];
      }
      if (sql.includes('category_name')) {
        return [[{ category_name: '原材料', item_count: 10 }]];
      }
      if (sql.includes('inbound_qty')) {
        return [[{ month: '2026-12', inbound_qty: 200 }]];
      }
      if (sql.includes('outbound_qty')) {
        return [[{ month: '2026-12', outbound_qty: 120 }]];
      }
      if (sql.includes('low_count') && sql.includes('overstock_count')) {
        return [[{ low_count: 2, overstock_count: 1 }]];
      }
      if (sql.includes('LIMIT 200')) {
        return [[
          { id: 1, code: 'M-ZERO', name: '零库存受控件', specification: 'A', unit: '个', safetyStock: 500, maxStock: 2000, quantity: 0, location: '原料仓' },
          { id: 2, code: 'M-LOW', name: '低库存受控件', specification: 'B', unit: '个', safetyStock: 500, maxStock: 2000, quantity: 120, location: '原料仓' },
          { id: 3, code: 'M-OVER', name: '超储受控件', specification: 'C', unit: '个', safetyStock: 0, maxStock: 1000, quantity: 1350, location: '成品仓' },
        ]];
      }
      return [[]];
    });

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };

    await getDashboardSummary({ query: {}, headers: {} }, res);

    const totalStockSql = executedSqls.find((s) => s.includes('totalItems'));
    const alertCountSql = executedSqls.find((s) => s.includes('low_count') && s.includes('overstock_count'));
    const alertListSql = executedSqls.find((s) => s.includes('LIMIT 200'));

    expect(totalStockSql).toContain('inventory_stock_balances');
    expect(totalStockSql).toContain('inventory_posting_lines');
    expect(totalStockSql).not.toContain('JOIN materials mat');
    expect(alertCountSql).not.toContain('JOIN materials mat');

    expect(alertCountSql).toContain('m.deleted_at IS NULL');
    expect(alertCountSql).toContain('m.status = 1');
    expect(alertCountSql).toContain('(m.min_stock > 0 OR m.max_stock > 0)');
    expect(alertCountSql).not.toMatch(/OR\s*\(\s*COALESCE\(s\.quantity,\s*0\)\s*<=\s*0\s*\)/i);
    expect(alertListSql).toContain('(m.min_stock > 0 OR m.max_stock > 0)');

    expect(setCacheSpy).toHaveBeenCalledTimes(1);
    const payload = res.json.mock.calls[0][0].data;
    expect(payload.statistics.alerts).toEqual({ low: 2, overstock: 1 });
    expect(payload.alertItems.map((item) => ({ code: item.code, type: item.type, status: item.status }))).toEqual([
      { code: 'M-ZERO', type: 'critical', status: '零库存' },
      { code: 'M-LOW', type: 'low', status: '低库存' },
      { code: 'M-OVER', type: 'overstock', status: '超额库存' },
    ]);
  });
});
