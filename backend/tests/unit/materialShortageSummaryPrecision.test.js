/* global beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  applyListScope: jest.fn(),
}));
jest.mock('../../src/services/business/MaterialCalculationService', () => ({
  calculateMaterialRequirementsWithStock: jest.fn(),
}));
jest.mock('../../src/services/BomExplosionService', () => ({}));

const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const materialController = require('../../src/controllers/business/production/materialController');

describe('material shortage summary decimal precision', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
  });

  test('computes decimal shortages and stock allocations without floating-point tails', async () => {
    pool.query.mockResolvedValueOnce([
      [
        {
          plan_id: 2470,
          plan_code: 'PP2611002',
          plan_name: '脚踏开关 生产计划',
          contract_code: null,
          plan_status: 'draft',
          start_date: '2026-11-19',
          end_date: '2026-11-26',
          plan_quantity: '1998.00',
          product_id: 6658,
          product_code: 'P-6658',
          product_name: '脚踏开关',
          product_specs: '',
          product_unit: '只',
          material_id: 13238,
          material_code: '3006001018',
          material_name: '灰色电缆线',
          material_specs: '',
          material_unit: '米',
          required_quantity: '9390.60',
          current_stock_quantity: '6501.000',
          pending_receipt_quantity: '0',
          purchase_status: 'pending',
        },
        {
          plan_id: 2471,
          plan_code: 'PP2611003',
          plan_name: '脚踏开关 生产计划',
          contract_code: null,
          plan_status: 'draft',
          start_date: '2026-11-20',
          end_date: '2026-11-27',
          plan_quantity: '1998.00',
          product_id: 6658,
          product_code: 'P-6658',
          product_name: '脚踏开关',
          product_specs: '',
          product_unit: '只',
          material_id: 16209,
          material_code: '4001002002',
          material_name: '外箱（中文）',
          material_specs: '',
          material_unit: '个',
          required_quantity: '339.66',
          current_stock_quantity: '300.000',
          pending_receipt_quantity: '0',
          purchase_status: 'pending',
        },
      ],
    ]);

    const req = { query: { page: '1', pageSize: '20' }, user: { id: 1 } };
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

    await materialController.getMaterialShortageSummary(req, res);

    const executedSql = pool.query.mock.calls[0][0];
    expect(executedSql).toContain("po.order_no NOT LIKE 'NG-%'");
    expect(executedSql).toContain('poi.warehoused_quantity');
    expect(executedSql).toContain("pp.code NOT LIKE 'NG-%'");
    expect(executedSql).toContain('FROM document_links dl');

    expect(res.status).toHaveBeenCalledWith(200);
    const payload = res.json.mock.calls[0][0].data;
    expect(payload.list).toHaveLength(2);
    expect(payload.list[0].shortageQuantity).toBe(2889.6);
    expect(payload.list[1].shortageQuantity).toBe(39.66);
    expect(payload.statistics.totalShortage).toBe(2929.26);
  });
});
