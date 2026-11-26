jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
  query: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const fs = require('node:fs');
const path = require('node:path');
const DLQService = require('../../src/services/business/DLQService');
const CostAccountingService = require('../../src/services/business/CostAccountingService');
const BankAccountModel = require('../../src/models/cash/Account');
const InventoryPostingReversalClosureService = require('../../src/services/business/InventoryPostingReversalClosureService');
const { inventoryOutboundMap } = require('../../src/utils/inventory/inventoryFieldMap');
const { productionTaskMap } = require('../../src/utils/production/productionFieldMap');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const BusinessError = require('../../src/utils/BusinessError');
const { safeParseId } = require('../../src/utils/safeParseId');

describe('Codebase Consolidation & Flow Audit Regressions', () => {
  test('ACTION_SEGMENTS is 100% aligned across backend, frontend (PC), and mobile', () => {
    const backendSrc = fs.readFileSync(
      path.join(__dirname, '../../src/services/PermissionRegistry.js'),
      'utf8'
    );
    const frontendSrc = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/utils/permissionActions.js'),
      'utf8'
    );
    const mobileSrc = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/utils/permissionActions.js'),
      'utf8'
    );

    const extractSet = (src) => {
      const m = src.match(/ACTION_SEGMENTS\s*=\s*new\s+Set\(\[([\s\S]*?)\]\)/);
      expect(m).not.toBeNull();
      return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
    };

    const backendSegments = extractSet(backendSrc);
    const frontendSegments = extractSet(frontendSrc);
    const mobileSegments = extractSet(mobileSrc);

    expect(backendSegments.length).toBe(23);
    expect(frontendSegments).toEqual(backendSegments);
    expect(mobileSegments).toEqual(backendSegments);
  });

  test('deprecated and unreferenced duplicate cost/bank methods and dead files are removed', () => {
    expect(CostAccountingService.calculateTaskActualCost).toBeUndefined();
    expect(CostAccountingService.generateMaterialVoucher).toBeUndefined();
    expect(CostAccountingService.generateSalesCostVoucher).toBeUndefined();
    expect(BankAccountModel.updateBankAccountBalance).toBeUndefined();

    expect(
      fs.existsSync(path.join(__dirname, '../../src/routes/swagger-definitions.js'))
    ).toBe(false);
    expect(
      fs.existsSync(
        path.join(__dirname, '../../src/controllers/business/finance/costCenterController.js')
      )
    ).toBe(false);
  });

  test('DLQService registers built-in handlers for BOM and outbound async side effects', () => {
    expect(DLQService.handlers.has('BOM:approvePostProcess')).toBe(true);
    expect(DLQService.handlers.has('BOM:unapprovePostProcess')).toBe(true);
    expect(DLQService.handlers.has('BOM:updatePostProcess')).toBe(true);
    expect(DLQService.handlers.has('InventoryOutbound:asyncSideEffects')).toBe(true);
  });

  test('inventoryFieldMap normalizes outbound_supplement to production', () => {
    expect(inventoryOutboundMap.toApi({ id: 1, outbound_type: 'outbound_supplement' }).outboundType).toBe('production');
  });

  test('InventoryPostingReversalClosureService accepts outsourced_receipt alias', async () => {
    const spy = jest
      .spyOn(InventoryPostingReversalClosureService, 'closeOutsourcedReceipt')
      .mockResolvedValueOnce({ closed: true });
    const conn = {};
    const res = await InventoryPostingReversalClosureService.close(conn, {
      original: { id: 10, source_type: 'outsourced_receipt', source_no: 'OPR-001', source_id: 5 },
      reversal: { id: 11 },
      actor: { id: 1 },
    });
    expect(res).toEqual({ closed: true });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
  });

  test('productionTaskMap.fromListQuery normalizes search alias to keyword', () => {
    const mapped = productionTaskMap.fromListQuery({ search: 'TASK-009', pageSize: 50 });
    expect(mapped.keyword).toBe('TASK-009');
  });

  test('ResponseHandler.error preserves 4xx status and code from BusinessError or safeParseId', () => {
    const mockRes = () => {
      const r = {};
      r.status = jest.fn().mockReturnValue(r);
      r.json = jest.fn().mockReturnValue(r);
      return r;
    };

    let thrownIdErr;
    try {
      safeParseId('abc', '资产ID');
    } catch (e) {
      thrownIdErr = e;
    }
    const res1 = mockRes();
    ResponseHandler.error(res1, '获取资产详情失败', 'SERVER_ERROR', 500, thrownIdErr);
    expect(res1.status).toHaveBeenCalledWith(400);
    expect(res1.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        errorCode: 'VALIDATION_ERROR',
      })
    );

    const bizErr = new BusinessError('配置名称不能为空', null, 'INVALID_CONFIG', 422);
    const res2 = mockRes();
    ResponseHandler.error(res2, '保存失败', 'SERVER_ERROR', 500, bizErr);
    expect(res2.status).toHaveBeenCalledWith(422);
    expect(res2.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        errorCode: 'INVALID_CONFIG',
        message: '配置名称不能为空',
      })
    );
  });

  test('Cross-client API modules expose unified method contracts and aliases', () => {
    const feEquipment = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/equipment.js'),
      'utf8'
    );
    const mobEquipment = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/api/modules/equipment.js'),
      'utf8'
    );
    for (const method of [
      'getList',
      'getEquipments',
      'getEquipmentList',
      'getById',
      'getEquipment',
      'getEquipmentById',
      'getMaintenances',
      'getMaintenanceRecords',
      'createMaintenance',
      'addMaintenance',
      'getFailures',
      'getFailureRecords',
      'createFailure',
      'addFailure',
      'getInspections',
      'getInspectionRecords',
      'createInspection',
      'addInspection',
      'getStats',
      'getStatistics',
      'getEquipmentStats',
    ]) {
      expect(feEquipment).toContain(method);
      expect(mobEquipment).toContain(method);
    }

    const mobFinance = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/api/modules/finance.js'),
      'utf8'
    );
    expect(mobFinance).toContain('getEntryItems');
    expect(mobFinance).toContain('postEntry');

    const feSystem = fs.readFileSync(
      path.join(__dirname, '../../../frontend/src/api/system.js'),
      'utf8'
    );
    expect(feSystem).toContain('reportClientError');
  });
});
