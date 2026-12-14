'use strict';

jest.mock('../../src/config/db', () => ({
  getConnection: jest.fn(),
  pool: {
    getConnection: jest.fn(),
    execute: jest.fn(),
    query: jest.fn(),
  },
}));
jest.mock('../../src/services/InventoryReservationService', () => ({
  reserveInventoryForOrder: jest.fn(),
  consumeReservation: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const ProductSalesTraceabilityService = require('../../src/services/business/ProductSalesTraceabilityService');
const SalesOrderStatusService = require('../../src/services/business/SalesOrderStatusService');
const {
  fixedMeasurements,
  assertMeasurementVerdict,
} = require('../../src/utils/quality/inspectionEvidence');
const apMatchMigration = require('../../migrations/20261118000200_seed_ap_match_coding_rule_and_fix_ecn_template_name');

describe('E2E live workflow closure regressions', () => {
  test('allocateProductBatchesFIFO throws 400 INSUFFICIENT_STOCK when operational batch stock is zero', async () => {
    const connection = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[]]) // locationRows (operational stock)
        .mockResolvedValueOnce([[]]), // availableBatches (v_batch_stock already includes pending postings)
    };

    await expect(
      ProductSalesTraceabilityService.allocateProductBatchesFIFO(connection, 501, 2, '105206024')
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INSUFFICIENT_STOCK',
      message: expect.stringContaining('可用库存不足，缺少数量: 2'),
    });
  });

  test('SalesOrderStatusService counts only completed outbounds as shipped, excluding processing outbounds', async () => {
    const connection = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[{ status: 'in_production' }]])
        .mockResolvedValueOnce([[{ material_id: 501, ordered_quantity: 2 }]])
        .mockResolvedValueOnce([[]]) // 0 completed outbounds
        .mockResolvedValueOnce([[]]) // 0 returns
        .mockResolvedValueOnce([{ affectedRows: 1 }]),
    };

    const res = await SalesOrderStatusService.updateOrderStatus(14531, connection);
    expect(res).toMatchObject({
      status: 'in_production',
      totalShipped: 0,
    });
    const shippedSql = connection.query.mock.calls[2][0];
    const shippedArgs = connection.query.mock.calls[2][1];
    expect(shippedSql).toContain('AND sob.status = ?');
    expect(shippedArgs).toEqual([14531, 'completed']);
  });

  test('inspectionEvidence skips decimal conversion on qualitative √/× items and accepts multi-sample range summary', () => {
    const qualitativeItem = {
      item_name: '材质',
      standard: '符合图纸要求（材料质保书）',
      type: 'other',
      measure_1: '√',
      measure1: '√',
      actual_value: '√1 / ×0',
      result: 'passed',
    };
    expect(fixedMeasurements(qualitativeItem)).toEqual([null, null, null, null, null, null]);
    expect(() => assertMeasurementVerdict(qualitativeItem, false)).not.toThrow();

    const numericMultiSampleItem = {
      item_name: '螺纹止规',
      standard: '止规旋入不超过2扣（螺纹止规）',
      type: 'function',
      measure_1: '1',
      measure_2: '1.5',
      actual_value: '1-1.5',
      result: 'passed',
    };
    expect(fixedMeasurements(numericMultiSampleItem)).toEqual([1, 1.5, null, null, null, null]);
    expect(() => assertMeasurementVerdict(numericMultiSampleItem, false)).not.toThrow();

    const summaryOnlyNumericItem = {
      item_name: '螺纹止规',
      standard: '止规旋入不超过2扣（螺纹止规）',
      type: 'function',
      actual_value: '1-1.5',
      result: 'passed',
    };
    expect(() => assertMeasurementVerdict(summaryOnlyNumericItem, false)).not.toThrow();

    const { qualityInspectionItemMap } = require('../../src/utils/quality/qualityFieldMap');
    const mappedFromFrontend = qualityInspectionItemMap.fromApi({
      id: 216,
      item_name: '螺纹止规',
      standard: '止规旋入不超过2扣（螺纹止规）',
      type: 'function',
      result: 'passed',
      actual_value: '1',
      measure_1: '1',
      measure_2: null,
      measurements: [
        { sample_no: 1, measured_value: '1' },
        { sample_no: 2, measured_value: null },
        { sample_no: 3, measured_value: null },
      ],
    });
    expect(mappedFromFrontend.measurements[1].measured_value).toBeNull();
    expect(() => assertMeasurementVerdict(mappedFromFrontend, false)).not.toThrow();
  });

  test('20261118000200 migration seeds ap_match, fixes ECN_DEFAULT_APPROVAL, and heals processing-only shipped orders', async () => {
    const executedSql = [];
    const knexMock = {
      schema: {
        hasTable: jest.fn(async () => true),
      },
      raw: jest.fn(async (sql) => {
        executedSql.push(sql);
        return [[]];
      }),
    };

    await apMatchMigration.up(knexMock);
    expect(executedSql).toHaveLength(3);
    expect(executedSql[0]).toContain("'ap_match'");
    expect(executedSql[1]).toContain("'ECN默认审批流'");
    expect(executedSql[2]).toContain('UPDATE sales_orders so');
  });
});
