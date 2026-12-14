jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
  query: jest.fn(),
  execute: jest.fn(),
  getConnection: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({
  get: jest.fn().mockResolvedValue(null),
  set: jest.fn().mockResolvedValue(true),
  del: jest.fn().mockResolvedValue(true),
  delete: jest.fn().mockResolvedValue(true),
  deleteByPrefix: jest.fn().mockResolvedValue(true),
}));

const fs = require('node:fs');
const path = require('node:path');
const db = require('../../src/config/db');
const QualityInspection = require('../../src/models/qualityInspection');
const SalesDao = require('../../src/database/salesDao');
const TraceabilityHandler = require('../../src/models/traceability/Handler');
const TraceabilityCore = require('../../src/models/traceability/Core');
const inventoryBatchController = require('../../src/controllers/business/inventory/inventoryBatchController');
const inventoryStockController = require('../../src/controllers/business/inventory/inventoryStockController');
const eightDReportController = require('../../src/controllers/business/quality/eightDReportController');
const gaugeController = require('../../src/controllers/business/quality/gaugeController');
const spcController = require('../../src/controllers/business/quality/spcController');
const supplierQualityController = require('../../src/controllers/business/quality/supplierQualityController');

const createMockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('Full-Module Full-Chain Deep Audit Regressions', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  test('QualityInspection.getStandards expands IN placeholders instead of passing nested array to db.query', async () => {
    db.query
      .mockResolvedValueOnce({ rows: [{ id: 11 }, { id: 22 }] })
      .mockResolvedValueOnce({
        rows: [
          { id: 1, standard_id: 11, item_name: '外观' },
          { id: 2, standard_id: 22, item_name: '尺寸' },
        ],
      });

    const standards = await QualityInspection.getStandards('incoming', 5);

    expect(standards).toHaveLength(2);
    expect(standards[0].items).toHaveLength(1);
    expect(standards[1].items).toHaveLength(1);

    const [itemsSql, itemsParams] = db.query.mock.calls[1];
    expect(itemsSql).toContain('WHERE standard_id IN (?,?)');
    expect(itemsParams).toEqual([11, 22]);
  });

  test('SalesDao.getSalesOrders expands IN placeholders for pool.execute and filters soft-deleted orders', async () => {
    db.pool.execute
      .mockResolvedValueOnce([[{ id: 101, order_no: 'SO-1' }, { id: 102, order_no: 'SO-2' }]])
      .mockResolvedValueOnce([
        [
          { id: 1, order_id: 101, material_id: 5 },
          { id: 2, order_id: 102, material_id: 6 },
        ],
      ]);

    const orders = await SalesDao.getSalesOrders();

    expect(orders).toHaveLength(2);
    expect(orders[0].items).toHaveLength(1);
    expect(orders[1].items).toHaveLength(1);

    const [ordersSql] = db.pool.execute.mock.calls[0];
    expect(ordersSql).toContain('WHERE so.deleted_at IS NULL');

    const [itemsSql, itemsParams] = db.pool.execute.mock.calls[1];
    expect(itemsSql).toContain('WHERE soi.order_id IN (?,?)');
    expect(itemsParams).toEqual([101, 102]);
  });

  test('TraceabilityHandler._handleProductionTraceability accepts snake_case payload keys', async () => {
    db.query.mockResolvedValueOnce({ rows: [] });
    const createSpy = jest
      .spyOn(TraceabilityCore, 'createTraceability')
      .mockResolvedValueOnce({ id: 77, batchNumber: 'B-20261124' });

    const res = await TraceabilityHandler.handleAutoTraceability('production', {
      product_code: 'P-001',
      product_name: '电机总成',
      batch_number: 'B-20261124',
      production_date: '2026-11-24',
    });

    expect(res).toEqual({ id: 77, batchNumber: 'B-20261124' });
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        productCode: 'P-001',
        productName: '电机总成',
        batchNumber: 'B-20261124',
        productionDate: '2026-11-24',
      })
    );
    createSpy.mockRestore();
  });

  test('Inventory & Quality controllers accept HTTP camelCase query parameters', async () => {
    // 1. inventoryBatchController.getBatchTransactionsDetail
    db.pool.execute.mockResolvedValueOnce([[]]);
    const resBatch = createMockRes();
    await inventoryBatchController.getBatchTransactionsDetail(
      { query: { materialId: '8', batchNumber: 'BN-01' } },
      resBatch
    );
    expect(db.pool.execute).toHaveBeenCalledWith(expect.any(String), ['8', 'BN-01', 'BN-01', 'BN-01']);
    expect(resBatch.status).not.toHaveBeenCalledWith(400);

    // 2. inventoryStockController.getStockByLocation (operational stock = formal + pending)
    db.pool.execute
      .mockResolvedValueOnce([[{ current_stock: 30 }]])
      .mockResolvedValueOnce([[{ pending_stock: 5 }]]);
    const resStock = createMockRes();
    await inventoryStockController.getStockByLocation(
      { query: { materialId: '8', locationId: '2' } },
      resStock
    );
    expect(db.pool.execute).toHaveBeenLastCalledWith(expect.any(String), [8, 2]);
    expect(resStock.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: true,
        data: { materialId: 8, locationId: 2, quantity: 35 },
      })
    );

    // 3. eightDReportController.getReports
    db.pool.query
      .mockResolvedValueOnce([[{ total: 0 }]])
      .mockResolvedValueOnce([[]]);
    await eightDReportController.getReports(
      { query: { ncpNo: 'NCP-09', currentPhase: 'd4_d7', page: '1', pageSize: '10' } },
      createMockRes()
    );
    const [edSql, edParams] = db.pool.query.mock.calls[0];
    expect(edSql).toContain('AND current_phase = ?');
    expect(edSql).toContain('AND ncp_no LIKE ?');
    expect(edParams).toEqual(['d4_d7', '%NCP-09%']);

    // 4. gaugeController.getCalibrationRecords
    db.query
      .mockResolvedValueOnce({ rows: [{ total: 0 }] })
      .mockResolvedValueOnce({ rows: [] });
    await gaugeController.getCalibrationRecords(
      { query: { gaugeId: '15', page: '1', pageSize: '20' } },
      createMockRes()
    );
    expect(db.query.mock.calls[0][0]).toContain('AND cr.gauge_id = ?');
    expect(db.query.mock.calls[0][1]).toContain('15');

    // 5. spcController.getControlPlans
    db.query
      .mockResolvedValueOnce({ rows: [{ total: 0 }] })
      .mockResolvedValueOnce({ rows: [] });
    await spcController.getControlPlans(
      { query: { isActive: 'true', page: '1', pageSize: '20' } },
      createMockRes()
    );
    expect(db.query.mock.calls[2][0]).toContain('AND sp.is_active = ?');
    expect(db.query.mock.calls[2][1]).toContain(1);

    // 6. supplierQualityController.getScores
    db.query
      .mockResolvedValueOnce({ rows: [{ total: 0 }] })
      .mockResolvedValueOnce({ rows: [] });
    await supplierQualityController.getScores(
      { query: { supplierId: '33', page: '1', pageSize: '20' } },
      createMockRes()
    );
    expect(db.query.mock.calls[4][0]).toContain('AND sqs.supplier_id = ?');
    expect(db.query.mock.calls[4][1]).toContain('33');
  });

  test('SQL schema, ENUM, coercion, and cross-client contracts are locked in across all 4 chains', () => {
    const ncpDispSrc = fs.readFileSync(
      path.join(__dirname, '../../src/services/business/nonconformingProduct/dispositionMethods.js'),
      'utf8'
    );
    expect(ncpDispSrc).toContain('COALESCE(pr.supplier_id, po.supplier_id) as supplier_id');
    expect(ncpDispSrc).toContain('FROM v_batch_stock vbs');

    const schedSrc = fs.readFileSync(
      path.join(__dirname, '../../src/services/business/ScheduledTaskService.js'),
      'utf8'
    );
    expect(schedSrc).not.toContain('u.role_id');
    expect(schedSrc).toContain('INNER JOIN user_roles ur ON ur.user_id = u.id');
    expect(schedSrc).toContain("status IN ('normal', 'idle')");
    expect(schedSrc).toContain("status IN ('active','executing')");
    expect(schedSrc).toContain("'partial_shipped'");

    const outsourcedSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/outsourced/processingController.js'),
      'utf8'
    );
    expect(outsourcedSrc).not.toContain("OR status = 'active'");

    const costClosingSrc = fs.readFileSync(
      path.join(__dirname, '../../src/services/business/CostClosingService.js'),
      'utf8'
    );
    expect(costClosingSrc).toContain("pt.status NOT IN ('completed', 'warehoused', 'warehousing')");

    const salesStatsSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/business/sales/salesStatsController.js'),
      'utf8'
    );
    expect(salesStatsSrc).toContain("status NOT IN ('已取消', '草稿')");
    expect(salesStatsSrc).toContain("CASE WHEN status != '已付款'");

    const traceQuerySrc = fs.readFileSync(
      path.join(__dirname, '../../src/models/traceability/Query.js'),
      'utf8'
    );
    expect(traceQuerySrc).not.toContain('production_task_materials');
    expect(traceQuerySrc).not.toContain('ioi.batch_number');
    expect(traceQuerySrc).not.toContain('qi.target_type');

    const mobileHrIndex = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/views/hr/Index.vue'),
      'utf8'
    );
    const mobileHrSched = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/views/hr/Schedule.vue'),
      'utf8'
    );
    expect(mobileHrIndex).not.toContain('hr:employees:view');
    expect(mobileHrSched).not.toContain('hr:employees:view');

    const gaugeVue = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/views/quality/GaugeManagement.vue'),
      'utf8'
    );
    expect(gaugeVue.match(/value="repaired"/g)?.length).toBeGreaterThanOrEqual(2);
  });
});
