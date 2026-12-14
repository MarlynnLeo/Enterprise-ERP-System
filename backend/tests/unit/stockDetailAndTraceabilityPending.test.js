'use strict';

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  pool: {
    execute: jest.fn(),
    query: jest.fn(),
    getConnection: jest.fn(),
  },
}));

jest.mock('../../src/services/BusinessTypeService', () => ({
  getGroupMap: jest.fn().mockResolvedValue({}),
}));

const db = require('../../src/config/db');
const inventoryStockController = require('../../src/controllers/business/inventory/inventoryStockController');
const inventoryBatchController = require('../../src/controllers/business/inventory/inventoryBatchController');
const batchTraceabilityController = require('../../src/controllers/business/traceability/batchTraceabilityController');
const ProductSalesTraceabilityService = require('../../src/services/business/ProductSalesTraceabilityService');

const createMockRes = () => {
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
};

describe('Stock detail & batch traceability operational pending parity', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('getMaterialRecords includes pending postings and computes running before/after balances', async () => {
    db.pool.execute.mockResolvedValueOnce([[{ id: 8067, code: '105224289', name: '脚踏开关' }]]);
    db.pool.query
      .mockResolvedValueOnce([[{ totalQuantity: 0 }]])
      .mockResolvedValueOnce([
        [
          {
            id: -12515,
            date: '2026-12-14 14:00:50',
            transactionType: 'sales_outbound',
            batchNumber: 'B-PT261210001',
            quantity: -100,
            beforeQuantity: null,
            afterQuantity: null,
            referenceNo: 'SOB261214002',
            referenceType: 'sales_outbound',
            financeStatus: 'pending',
            sourceTable: 'pending_posting',
            operator: '王晓敏',
            remark: '销售出库 [待财务过账]',
          },
          {
            id: -12506,
            date: '2026-12-10 13:50:26',
            transactionType: 'production_inbound',
            batchNumber: 'B-PT261210001',
            quantity: 100,
            beforeQuantity: null,
            afterQuantity: null,
            referenceNo: 'IN261210001',
            referenceType: 'inbound',
            financeStatus: 'pending',
            sourceTable: 'pending_posting',
            operator: '王晓敏',
            remark: '生产入库 [待财务过账]',
          },
        ],
      ]);

    const res = createMockRes();
    await inventoryStockController.getMaterialRecords(
      { params: { id: '8067' }, query: { locationId: '3' } },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(db.pool.query.mock.calls[1][0]).toContain('inventory_posting_lines');
    const list = res.body.data;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({
      referenceNo: 'SOB261214002',
      batchNumber: 'B-PT261210001',
      quantity: -100,
      beforeQuantity: 100,
      afterQuantity: 0,
    });
    expect(list[1]).toMatchObject({
      referenceNo: 'IN261210001',
      batchNumber: 'B-PT261210001',
      quantity: 100,
      beforeQuantity: 0,
      afterQuantity: 100,
    });
  });

  test('getBatchInventoryDetail retains zero-balance shipped batches when includeZero=true', async () => {
    db.pool.execute.mockResolvedValueOnce([
      [
        {
          material_id: 8067,
          material_code: '105224289',
          material_name: '脚踏开关',
          batch_number: 'B-PT261210001',
          location_id: 3,
          current_quantity: 0,
          inbound_quantity: 100,
          outbound_quantity: 100,
          original_quantity: 100,
          status: 'depleted',
        },
      ],
    ]);

    const res = createMockRes();
    await inventoryBatchController.getBatchInventoryDetail(
      { query: { materialId: '8067', locationId: '3', includeZero: 'true' } },
      res
    );

    expect(res.statusCode).toBe(200);
    const executedSql = db.pool.execute.mock.calls[0][0];
    expect(executedSql).toContain('HAVING COUNT(*) > 0');
    expect(executedSql).not.toContain('HAVING SUM(quantity) > 0');
    expect(res.body.data[0]).toMatchObject({
      batchNumber: 'B-PT261210001',
      inboundQuantity: 100,
      outboundQuantity: 100,
      currentQuantity: 0,
      status: 'depleted',
    });
  });

  test('getUnifiedTraceability traces pending finished_goods batch with full steps and customer sales', async () => {
    db.query
      .mockResolvedValueOnce({
        rows: [
          {
            material_id: 8067,
            batch_number: 'B-PT261210001',
            current_quantity: 0,
            original_quantity: 100,
            receipt_date: '2026-12-10 13:50:26',
            material_code: '105224289',
            material_name: '脚踏开关',
            specification: 'HRF-M3C-2.5M',
            material_type: 'finished_goods',
            unit: '只',
            status: 'active',
          },
        ],
      })
      .mockResolvedValueOnce({
        rows: [
          {
            id: -12506,
            transaction_type: 'production_inbound',
            reference_no: 'IN261210001',
            quantity: 100,
            location_name: '成品仓',
            operator: '王晓敏',
            remark: '生产入库 [待财务过账]',
            created_at: '2026-12-10 13:50:26',
          },
          {
            id: -12515,
            transaction_type: 'sales_outbound',
            reference_no: 'SOB261214002',
            quantity: -100,
            location_name: '成品仓',
            operator: '王晓敏',
            remark: '销售出库 [待财务过账]',
            created_at: '2026-12-14 14:00:50',
          },
        ],
      });

    db.pool.execute
      .mockResolvedValueOnce([
        [
          {
            material_type: 'finished_goods',
            has_sales_trace: 1,
            has_child_relation: 1,
            has_production_inbound: 1,
          },
        ],
      ])
      .mockResolvedValueOnce([[]]);

    jest
      .spyOn(ProductSalesTraceabilityService, 'getProductFullTraceability')
      .mockResolvedValueOnce({
        success: true,
        data: {
          raw_materials: [
            {
              raw_material_code: '3001009050',
              raw_material_name: '微动开关',
              raw_material_batch: 'NG-OPEN-202608',
              consumed_quantity: 100,
            },
          ],
          sales_records: [
            {
              outbound_no: 'SOB261214002',
              customer_name: 'KT浙江凯昆机电有限公司',
              allocated_quantity: 100,
              sales_created_at: '2026-12-14 14:00:50',
            },
          ],
          traceability_summary: {
            raw_material_batches: 1,
            total_sales: 100,
            customers_count: 1,
            remaining_quantity: 0,
          },
        },
      });

    const res = createMockRes();
    await batchTraceabilityController.getUnifiedTraceability(
      { query: { materialCode: '105224289', batchNumber: 'B-PT261210001' } },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(db.query.mock.calls[0][0]).toContain('inventory_posting_lines');
    expect(res.body.data.type).toBe('product');
    expect(res.body.data.steps.map((s) => [s.stepName, s.referenceNo])).toEqual([
      ['生产入库', 'IN261210001'],
      ['销售出库', 'SOB261214002'],
    ]);
  });
});
