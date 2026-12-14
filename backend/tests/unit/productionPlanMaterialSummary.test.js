/* global beforeEach, describe, expect, jest, test */
'use strict';

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn() },
  query: jest.fn(),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../src/services/BomExplosionService', () => ({
  getPreferredBom: jest.fn(),
  explodeBom: jest.fn(),
}));

jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAllAccess: jest.fn(async () => true),
  assertAccess: jest.fn(async () => true),
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
}));

const { pool } = require('../../src/config/db');
const BomExplosionService = require('../../src/services/BomExplosionService');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const {
  summarizePlansMaterialRequirements,
} = require('../../src/services/business/MaterialCalculationService');
const planController = require('../../src/controllers/business/production/planController');

function createRes() {
  const res = {
    statusCode: 200,
    body: null,
    status: jest.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((payload) => {
      res.body = payload;
      return res;
    }),
  };
  return res;
}

beforeEach(() => {
  jest.clearAllMocks();
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(true);
});

describe('multi-plan material & shortage summary', () => {
  test('aggregates shared material demand across multiple plans against one stock pool without double-counting', async () => {
    const plans = [
      {
        id: 101,
        code: 'PP2612002',
        name: '产品A计划',
        status: 'draft',
        quantity: 80,
        product_id: 1001,
        bom_id: 501,
        contract_code: 'KT01',
        product_code: 'P-A',
        product_name: '产品A',
        specification: 'A型',
        unit: '只',
      },
      {
        id: 102,
        code: 'PP2612003',
        name: '产品B计划',
        status: 'preparing',
        quantity: 60,
        product_id: 1002,
        bom_id: 502,
        contract_code: 'KT01',
        product_code: 'P-B',
        product_name: '产品B',
        specification: 'B型',
        unit: '只',
      },
      {
        id: 103,
        code: 'PP2612004',
        name: '已取消计划',
        status: 'cancelled',
        quantity: 50,
        product_id: 1001,
        bom_id: 501,
        product_name: '产品A',
      },
    ];

    const rawBomExplosion = (bomId, qty) => {
      if (bomId === 501) {
        return [
          {
            material_id: 9001,
            material_code: 'M-SCREW',
            material_name: 'M3螺丝',
            material_specs: '3*10',
            unit_name: '颗',
            level: 1,
            is_leaf: true,
            bom_path: 'M-SCREW',
            quantity: qty,
          },
          {
            material_id: 9002,
            material_code: 'M-CASE',
            material_name: '外壳',
            material_specs: 'ABS',
            unit_name: '个',
            level: 1,
            is_leaf: true,
            bom_path: 'M-CASE',
            quantity: qty,
          },
        ];
      }
      return [
        {
          material_id: 9001,
          material_code: 'M-SCREW',
          material_name: 'M3螺丝',
          material_specs: '3*10',
          unit_name: '颗',
          level: 1,
          is_leaf: true,
          bom_path: 'M-SCREW',
          quantity: qty,
        },
      ];
    };

    BomExplosionService.explodeBom.mockImplementation(
      async (_productId, bomId, quantity, _useCache, options = {}) => {
        const rows = rawBomExplosion(bomId, quantity);
        if (options.netStockMap && options.netReqMap) {
          for (const item of rows) {
            const avail = Math.max(Number(options.netStockMap.get(item.material_id)) || 0, 0);
            const issue = Math.min(item.quantity, avail);
            const shortage = item.quantity - issue;
            options.netStockMap.set(item.material_id, avail - issue);
            options.netReqMap.set(item.material_id, {
              requiredQuantity: item.quantity,
              issueQuantity: issue,
              shortageQuantity: shortage,
              grossRequiredQuantity: item.quantity,
              level: item.level,
            });
          }
        }
        return rows;
      }
    );

    pool.query.mockImplementation(async (sql) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM production_plans pp')) return [plans];
      if (normalized.includes('FROM bom_masters')) return [[{ id: 501, version: 'V1' }]];
      if (normalized.includes('INFORMATION_SCHEMA.COLUMNS')) {
        return [[{ COLUMN_NAME: 'issue_quantity' }]];
      }
      if (normalized.includes('FROM materials m')) {
        return [
          [
            { material_id: 9001, stock_quantity: 120, available_quantity: 100 },
            { material_id: 9002, stock_quantity: 200, available_quantity: 200 },
          ],
        ];
      }
      if (normalized.includes('FROM purchase_order_items poi')) {
        expect(normalized).toContain("po.order_no NOT LIKE 'NG-%'");
        expect(normalized).toContain('poi.warehoused_quantity');
        return [[{ material_id: 9001, purchasing_quantity: 35 }]];
      }
      throw new Error(`Unexpected SQL: ${normalized}`);
    });

    const result = await summarizePlansMaterialRequirements([101, 102, 103]);

    expect(result.summary).toMatchObject({
      selectedPlanCount: 3,
      includedPlanCount: 2,
      skippedPlanCount: 1,
      materialCount: 2,
      shortageMaterialCount: 1,
      sufficientMaterialCount: 1,
      totalRequiredQuantity: 220, // 140 (9001) + 80 (9002)
      totalAvailableQuantity: 300, // 100 + 200
      totalAllocatedQuantity: 180, // 100 + 80
      totalShortageQuantity: 40, // 140 - 100 = 40
      totalPurchasingQuantity: 35,
    });
    expect(result.skippedPlans).toHaveLength(1);
    expect(result.skippedPlans[0]).toMatchObject({ id: 103, code: 'PP2612004' });

    const screw = result.materials.find((m) => m.materialId === 9001);
    expect(screw).toMatchObject({
      code: 'M-SCREW',
      requiredQuantity: 140,
      stockQuantity: 120,
      availableQuantity: 100,
      allocatedQuantity: 100,
      shortageQuantity: 40,
      purchasingQuantity: 35,
      stockStatus: 'shortage',
      planCount: 2,
    });
    expect(screw.planBreakdown).toEqual([
      {
        planId: 101,
        planCode: 'PP2612002',
        productName: '产品A',
        requiredQuantity: 80,
        issueQuantity: 80,
        shortageQuantity: 0,
      },
      {
        planId: 102,
        planCode: 'PP2612003',
        productName: '产品B',
        requiredQuantity: 60,
        issueQuantity: 20,
        shortageQuantity: 40,
      },
    ]);

    const housing = result.materials.find((m) => m.materialId === 9002);
    expect(housing).toMatchObject({
      requiredQuantity: 80,
      shortageQuantity: 0,
      purchasingQuantity: 0,
      stockStatus: 'sufficient',
    });
  });

  test('supports BOM-less legacy plans falling back to stored production_plan_materials', async () => {
    BomExplosionService.getPreferredBom.mockResolvedValue(null);
    pool.query.mockImplementation(async (sql) => {
      const normalized = sql.replace(/\s+/g, ' ').trim();
      if (normalized.includes('FROM production_plans pp')) {
        return [
          [
            {
              id: 201,
              code: 'PP-LEGACY',
              name: '无BOM计划',
              status: 'draft',
              quantity: 10,
              product_id: 2001,
              bom_id: null,
              product_name: '定制件',
            },
          ],
        ];
      }
      if (normalized.startsWith('SELECT ppm.material_id')) {
        return [
          [
            {
              material_id: 9010,
              level: 1,
              required_quantity: 25,
              material_code: 'M-PART',
              material_name: '零件X',
              material_specs: 'S1',
              unit_name: '件',
            },
          ],
        ];
      }
      if (normalized.includes('INFORMATION_SCHEMA.COLUMNS')) return [[]];
      if (normalized.startsWith('SELECT m.id as material_id')) {
        return [[{ material_id: 9010, stock_quantity: 10, available_quantity: 10 }]];
      }
      if (normalized.includes('FROM purchase_order_items poi')) {
        return [[{ material_id: 9010, purchasing_quantity: 20 }]];
      }
      throw new Error(`Unexpected SQL: ${normalized}`);
    });

    const result = await summarizePlansMaterialRequirements([201]);
    expect(result.summary).toMatchObject({
      includedPlanCount: 1,
      totalRequiredQuantity: 25,
      totalShortageQuantity: 15,
      totalPurchasingQuantity: 20,
    });
    expect(result.materials[0]).toMatchObject({
      materialId: 9010,
      requiredQuantity: 25,
      availableQuantity: 10,
      shortageQuantity: 15,
      purchasingQuantity: 20,
    });
  });

  test('controller validates empty input, batch limit, and scope permission before summarizing', async () => {
    const emptyRes = createRes();
    await planController.getPlansMaterialSummary({ body: { planIds: [] } }, emptyRes);
    expect(emptyRes.statusCode).toBe(400);

    const tooManyRes = createRes();
    await planController.getPlansMaterialSummary(
      { body: { planIds: Array.from({ length: 201 }, (_, idx) => idx + 1) } },
      tooManyRes
    );
    expect(tooManyRes.statusCode).toBe(400);

    ScopeGuard.denyUnlessAllAccess.mockImplementationOnce(async (res) => {
      res.status(403).json({ success: false, message: '无权' });
      return false;
    });
    const forbiddenRes = createRes();
    await planController.getPlansMaterialSummary({ body: { planIds: [1, 2] } }, forbiddenRes);
    expect(forbiddenRes.statusCode).toBe(403);
  });
});
