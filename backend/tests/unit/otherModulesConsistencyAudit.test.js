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
const HrService = require('../../src/services/business/HrService');
const HrController = require('../../src/controllers/business/hr/hrController');
const EquipmentMonitoringService = require('../../src/services/business/EquipmentMonitoringService');
const workStationController = require('../../src/controllers/business/production/workStationController');
const WorkStationService = require('../../src/services/business/WorkStationService');
const exportController = require('../../src/controllers/business/production/exportController');
const businessTypeController = require('../../src/controllers/system/businessTypeController');
const BusinessTypeService = require('../../src/services/BusinessTypeService');
const systemModel = require('../../src/models/system');
const systemController = require('../../src/controllers/system/systemController');
const printModel = require('../../src/models/printModel');
const workflowController = require('../../src/controllers/business/workflowController');
const WorkflowService = require('../../src/services/business/WorkflowService');
const inventoryManualController = require('../../src/controllers/business/inventory/inventoryManualController');

const createMockRes = () => {
  const res = {};
  res.status = jest.fn().mockReturnValue(res);
  res.json = jest.fn().mockReturnValue(res);
  return res;
};

describe('Other Business Modules Audit & Consistency Regressions', () => {
  beforeEach(() => {
    jest.resetAllMocks();
  });

  test('HrService.assertAttendancePeriodWritable blocks both approved and paid payroll periods', async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([[]]) // gl_periods open
        .mockResolvedValueOnce([[{ approved_count: 1 }]]), // paid/approved salary exists
    };
    await expect(
      HrService.assertAttendancePeriodWritable('2026-10', conn)
    ).rejects.toThrow('已存在已审核确认的工资单');

    const [salarySql] = conn.query.mock.calls[1];
    expect(salarySql).toMatch(/status\s+IN\s*\(\s*'approved'\s*,\s*'paid'\s*\)/i);
  });

  test('HrController.updateEmployee strips salary fields when user lacks salary permission', async () => {
    const accessSpy = jest.spyOn(HrService, 'assertEmployeeAccess').mockResolvedValueOnce(true);
    const permSpy = jest.spyOn(HrService, 'hasSalaryPermission').mockResolvedValueOnce(false);
    db.pool.query.mockResolvedValueOnce([{ affectedRows: 1 }]);

    const req = {
      params: { id: '9' },
      user: { id: 2, role_id: 5 },
      body: {
        name: '张三',
        baseSalary: 0,
        splitBaseSalary: 0,
        positionAllowance: 0,
        mealAllowance: 0,
        housingAllowance: 0,
        overtimeRate: 0,
      },
    };
    const res = createMockRes();
    await HrController.updateEmployee(req, res);

    expect(db.pool.query).toHaveBeenCalledTimes(1);
    const [sql, params] = db.pool.query.mock.calls[0];
    expect(sql).toBe('UPDATE hr_employees SET ? WHERE id = ?');
    const [updateData, id] = params;
    expect(id).toBe('9');
    expect(updateData).toEqual({ name: '张三' });

    accessSpy.mockRestore();
    permSpy.mockRestore();
  });

  test('EquipmentMonitoringService.recordEquipmentData reuses outer connection and handles null upper threshold', async () => {
    const conn = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([
          [
            {
              id: 7,
              equipment_id: 3,
              parameter_name: '温度',
              parameter_code: 'TEMP',
              parameter_type: 'number',
              alarm_min: 10,
              alarm_max: null,
              warning_min: 20,
              warning_max: null,
              unit: 'C',
            },
          ],
        ])
        .mockResolvedValueOnce([{ insertId: 101 }]) // INSERT equipment_data
        .mockResolvedValueOnce([{ insertId: 202 }]) // INSERT equipment_alarms via reused connection
        .mockResolvedValueOnce([{ affectedRows: 1 }]), // UPDATE equipment status via reused connection
      release: jest.fn(),
    };
    db.getConnection.mockResolvedValueOnce(conn);

    const result = await EquipmentMonitoringService.recordEquipmentData(3, 'TEMP', 5, null);

    expect(result).toEqual({ success: true, status: 'alarm' });
    // Crucial: getConnection was called only once (no nested pool acquire deadlock)
    expect(db.getConnection).toHaveBeenCalledTimes(1);
    expect(conn.execute).toHaveBeenCalledTimes(4);
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  test('workflowController.deleteTemplate returns 404 when template is not found', async () => {
    const delSpy = jest.spyOn(WorkflowService, 'deleteTemplate').mockResolvedValueOnce(false);
    const req = { params: { id: '999' }, user: { id: 1 } };
    const res = createMockRes();

    await workflowController.deleteTemplate(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, message: '模板不存在' })
    );
    delSpy.mockRestore();
  });

  test('systemModel.getAllUsers applies camelCase departmentId filter', async () => {
    db.pool.execute
      .mockResolvedValueOnce([[{ total: 1 }]])
      .mockResolvedValueOnce([[{ id: 1, username: 'u1' }]])
      .mockResolvedValueOnce([[]]);

    await systemModel.getAllUsers(1, 10, { departmentId: 12 });

    const [countSql, countParams] = db.pool.execute.mock.calls[0];
    expect(countSql).toContain('u.department_id = ?');
    expect(countParams).toContain(12);
  });

  test('systemController.updateSettings rejects undefined value with 400', async () => {
    const req = { body: { key: 'site_name' } };
    const res = createMockRes();

    await systemController.updateSettings(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.pool.execute).not.toHaveBeenCalled();
  });

  test('printModel preserves 0 margin values instead of replacing with default 10', async () => {
    db.pool.execute.mockResolvedValueOnce([{ insertId: 5 }]);

    await printModel.createPrintSetting({
      name: '零边距设置',
      default_margin_top: 0,
      default_margin_right: 0,
      default_margin_bottom: 0,
      default_margin_left: 0,
      status: 1,
    });

    const [, params] = db.pool.execute.mock.calls[0];
    // Margins at indices 3..6 must remain exact 0s, not fallback 10s
    expect(params.slice(3, 7)).toEqual([0, 0, 0, 0]);
    expect(params).not.toContain(10);
  });

  test('businessTypeController.updateSortOrder accepts camelCase sortOrder and rejects invalid items with 400', async () => {
    const conn = {
      beginTransaction: jest.fn().mockResolvedValue(undefined),
      execute: jest.fn().mockResolvedValue([{}]),
      commit: jest.fn().mockResolvedValue(undefined),
      rollback: jest.fn().mockResolvedValue(undefined),
      release: jest.fn(),
    };
    const clearSpy = jest.spyOn(BusinessTypeService, 'clearCache').mockImplementation(() => {});
    db.pool.getConnection.mockResolvedValueOnce(conn);

    const resOk = createMockRes();
    await businessTypeController.updateSortOrder(
      { body: { items: [{ id: 1, sortOrder: 5 }] } },
      resOk
    );
    expect(conn.execute).toHaveBeenCalledWith(
      'UPDATE business_types SET sort_order = ? WHERE id = ?',
      [5, 1]
    );
    expect(conn.commit).toHaveBeenCalledTimes(1);

    db.pool.getConnection.mockResolvedValueOnce(conn);
    const resBad = createMockRes();
    await businessTypeController.updateSortOrder(
      { body: { items: [{ id: 1 }] } },
      resBad
    );
    expect(resBad.status).toHaveBeenCalledWith(400);
    expect(conn.rollback).toHaveBeenCalledTimes(1);
    clearSpy.mockRestore();
  });

  test('workStationController.getStationStatus forwards req to WorkStationService', async () => {
    const spy = jest.spyOn(WorkStationService, 'getStationStatus').mockResolvedValueOnce([]);
    const req = { user: { id: 1 }, query: {} };
    const res = createMockRes();

    await workStationController.getStationStatus(req, res);

    expect(spy).toHaveBeenCalledWith(req);
    spy.mockRestore();
  });

  test('exportController.exportProductionData rejects unsupported export type with 400', async () => {
    const req = { query: { type: 'invalid_type' }, user: { id: 1 } };
    const res = createMockRes();

    await exportController.exportProductionData(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(db.pool.query).not.toHaveBeenCalled();
  });

  test('inventoryManualController.getManualTransactions normalizes camelCase query filters', async () => {
    const conn = {
      execute: jest
        .fn()
        .mockResolvedValueOnce([[{ total: 0 }]])
        .mockResolvedValueOnce([[]]),
      release: jest.fn(),
    };
    db.getConnection.mockResolvedValueOnce(conn);

    const req = {
      query: {
        transactionNo: 'MT-001',
        transactionType: 'inbound',
        locationId: '3',
        startDate: '2026-11-01',
        endDate: '2026-11-30',
        approvalStatus: 'approved',
        materialName: '钢板',
        page: '1',
        pageSize: '20',
      },
    };
    const res = createMockRes();

    await inventoryManualController.getManualTransactions(req, res);

    const [countSql, countParams] = conn.execute.mock.calls[0];
    expect(countSql).toContain('mt.transaction_no LIKE ?');
    expect(countSql).toContain('mt.business_type_code = ?');
    expect(countSql).toContain('mt.location_id = ?');
    expect(countSql).toContain('mt.approval_status = ?');
    expect(countParams).toContain('%MT-001%');
    expect(countParams).toContain('inbound');
    expect(countParams).toContain('3');
    expect(countParams).toContain('approved');
    expect(conn.release).toHaveBeenCalledTimes(1);
  });

  test('ENUM & SQL safety contracts in NCP, ProcessInspection, ProductionDashboard, MaterialController, ECN, and Mobile System', () => {
    const ncpSrc = fs.readFileSync(
      path.join(__dirname, '../../src/models/nonconformingProduct.js'),
      'utf8'
    );
    expect(ncpSrc).not.toMatch(/VALUES\s*\(\?,\s*'delete',/);
    expect(ncpSrc).toMatch(/VALUES\s*\(\?,\s*'close',/);

    const piSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/business/quality/processInspectionController.js'),
      'utf8'
    );
    expect(piSrc).not.toContain("'visit'");
    expect(piSrc).toContain("NOW(), 'patrol', ?");

    const dashSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/business/production/dashboardController.js'),
      'utf8'
    );
    expect(dashSrc).toContain('SUM(CASE WHEN pp.status =');
    expect(dashSrc).not.toMatch(/SUM\(CASE WHEN status\s*=/);

    const matSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/common/basedata/materialController.js'),
      'utf8'
    );
    expect(matSrc).toContain('AND m.deleted_at IS NULL');

    const ecnSrc = fs.readFileSync(
      path.join(__dirname, '../../src/controllers/business/enhancedModulesController.js'),
      'utf8'
    );
    expect(ecnSrc).toContain('const d = _toSnake(req.body || {});');
    expect(ecnSrc).not.toMatch(/ResponseHandler\.error\(res,\s*e\.message\);/);

    const mobileSysSrc = fs.readFileSync(
      path.join(__dirname, '../../../mobile/src/api/modules/system.js'),
      'utf8'
    );
    expect(mobileSysSrc).toMatch(/0:\s*'directory',\s*1:\s*'menu',\s*2:\s*'button'/);
  });
});
