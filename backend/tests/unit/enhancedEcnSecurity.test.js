/* global beforeEach, describe, expect, jest, test */

const mockHasPricePermission = jest.fn();
const mockTryStartWorkflow = jest.fn();
const mockDetectCircularReference = jest.fn();
const mockInvalidateCache = jest.fn();

jest.mock('../../src/config/db', () => ({
  pool: {
    query: jest.fn(),
    getConnection: jest.fn(),
  },
}));
jest.mock('../../src/services/business/CodeGeneratorService', () => ({
  nextCode: jest.fn(async () => 'ECN-2026-0001'),
}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({
  createLink: jest.fn(async () => {}),
  getViewPermissionsForType: jest.fn(() => []),
}));
jest.mock('../../src/services/FileAccessService', () => ({
  authorize: jest.fn(),
  assertBusinessObjectAccess: jest.fn(),
  canViewBusinessType: jest.fn(),
  validateBusinessBinding: jest.fn(),
  normalizePublicFlag: jest.fn(),
  normalizeUploadUrl: jest.fn(),
  bindExistingUploadInTransaction: jest.fn(),
}));
jest.mock('../../src/utils/desensitizer', () => ({
  hasPricePermission: (...args) => mockHasPricePermission(...args),
}));
jest.mock('../../src/services/business/WorkflowService', () => ({
  tryStartWorkflow: (...args) => mockTryStartWorkflow(...args),
}));
jest.mock('../../src/services/BomExplosionService', () => ({
  detectCircularReference: (...args) => mockDetectCircularReference(...args),
  invalidateCache: (...args) => mockInvalidateCache(...args),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));

const { pool } = require('../../src/config/db');
const { ecn } = require('../../src/controllers/business/enhancedModulesController');

function responseDouble() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

function responseBody(res) {
  return res.json.mock.calls.at(-1)?.[0];
}

function createConnMock() {
  return {
    beginTransaction: jest.fn().mockResolvedValue(undefined),
    query: jest.fn(),
    commit: jest.fn().mockResolvedValue(undefined),
    rollback: jest.fn().mockResolvedValue(undefined),
    release: jest.fn(),
  };
}

describe('ECN security & authorization hardening', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockHasPricePermission.mockResolvedValue(true);
    mockDetectCircularReference.mockResolvedValue({ hasCircle: false, path: '' });
    mockInvalidateCache.mockResolvedValue(undefined);
  });

  test('无活跃工作流模板时提交审批停留在 pending_approval，禁止自动自审', async () => {
    const conn = createConnMock();
    pool.getConnection.mockResolvedValue(conn);
    conn.query
      .mockResolvedValueOnce([
        [
          {
            id: 10,
            code: 'ECN-0010',
            title: '替换端子材料',
            reason: '降本提效',
            status: 'draft',
            requested_by: 7,
            department_id: 1,
          },
        ],
      ])
      .mockResolvedValueOnce([
        [
          {
            id: 101,
            ecn_id: 10,
            change_type: 'material_modify',
            material_id: 5,
            field_name: 'specs',
            old_value: 'A1',
            new_value: 'A2',
          },
        ],
      ])
      .mockResolvedValueOnce([{}])
      .mockResolvedValueOnce([{}]);
    mockTryStartWorkflow.mockRejectedValueOnce(new Error('未配置启用的审批流程'));

    const req = {
      params: { id: '10' },
      body: { status: 'pending_approval' },
      user: { id: 7 },
      userPermissions: ['basedata:ecn:update'],
    };
    const res = responseDouble();

    await ecn.updateStatus(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    const finalStatusUpdateCall = conn.query.mock.calls.at(-1);
    expect(finalStatusUpdateCall[0]).toMatch(/UPDATE ecn_orders SET status = \?/);
    expect(finalStatusUpdateCall[1][0]).toBe('pending_approval');
    expect(conn.commit).toHaveBeenCalledTimes(1);
  });

  test('pending_approval 审批要求 basedata:ecn:approve 且禁止发起人自审（超管除外）', async () => {
    const conn1 = createConnMock();
    pool.getConnection.mockResolvedValueOnce(conn1);
    conn1.query.mockResolvedValueOnce([
      [
        {
          id: 10,
          code: 'ECN-0010',
          title: '变更测试',
          reason: '升级',
          status: 'pending_approval',
          requested_by: 7,
          department_id: 1,
        },
      ],
    ]);

    const selfApproveReq = {
      params: { id: '10' },
      body: { status: 'approved' },
      user: { id: 7 },
      userPermissions: ['basedata:ecn:approve'],
    };
    const selfRes = responseDouble();
    await ecn.updateStatus(selfApproveReq, selfRes);
    expect(selfRes.status).toHaveBeenCalledWith(403);
    expect(responseBody(selfRes).message).toMatch(/自审/);
    expect(conn1.rollback).toHaveBeenCalledTimes(1);

    const conn2 = createConnMock();
    pool.getConnection.mockResolvedValueOnce(conn2);
    conn2.query
      .mockResolvedValueOnce([
        [
          {
            id: 10,
            code: 'ECN-0010',
            title: '变更测试',
            reason: '升级',
            status: 'pending_approval',
            requested_by: 7,
            department_id: 1,
          },
        ],
      ])
      .mockResolvedValueOnce([[]])
      .mockResolvedValueOnce([{}]);

    const otherApproverReq = {
      params: { id: '10' },
      body: { status: 'approved' },
      user: { id: 88 },
      userPermissions: ['basedata:ecn:approve'],
    };
    const okRes = responseDouble();
    await ecn.updateStatus(otherApproverReq, okRes);
    expect(okRes.status).toHaveBeenCalledWith(200);
    expect(conn2.commit).toHaveBeenCalledTimes(1);
  });

  test('创建/实施涉及BOM或物料价格变更的ECN时强制校验对应细分权限与价格权限', async () => {
    const resNoBomPerm = responseDouble();
    await ecn.create(
      {
        body: {
          title: 'BOM新增',
          reason: '工艺调整',
          items: [{ change_type: 'bom_add', bom_id: 10, material_id: 2, new_value: 1 }],
        },
        user: { id: 7 },
        userPermissions: ['basedata:ecn:create'],
      },
      resNoBomPerm
    );
    expect(resNoBomPerm.status).toHaveBeenCalledWith(403);
    expect(responseBody(resNoBomPerm).message).toMatch(/basedata:boms:update/);

    mockHasPricePermission.mockResolvedValueOnce(false);
    const resNoPricePerm = responseDouble();
    await ecn.create(
      {
        body: {
          title: '物料调价',
          reason: '铜价变动',
          items: [
            {
              change_type: 'material_modify',
              material_id: 5,
              field_name: 'price',
              old_value: '10',
              new_value: '12.5',
            },
          ],
        },
        user: { id: 7 },
        userPermissions: ['basedata:ecn:create', 'basedata:materials:update'],
      },
      resNoPricePerm
    );
    expect(resNoPricePerm.status).toHaveBeenCalledWith(403);
    expect(responseBody(resNoPricePerm).message).toMatch(/价格维护权限/);
  });

  test('material_modify 拦截负数/非法数值及不存在的计量单位，并在BOM变更时拦截跨BOM循环引用', async () => {
    const resNegPrice = responseDouble();
    await ecn.create(
      {
        body: {
          title: '非法负数价格',
          reason: '测试',
          items: [
            {
              change_type: 'material_modify',
              material_id: 5,
              field_name: 'price',
              new_value: '-3.5',
            },
          ],
        },
        user: { id: 7 },
        userPermissions: ['*'],
      },
      resNegPrice
    );
    expect(resNegPrice.status).toHaveBeenCalledWith(400);

    const connUnit = createConnMock();
    pool.getConnection.mockResolvedValueOnce(connUnit);
    connUnit.query.mockResolvedValueOnce([[]]);
    const resBadUnit = responseDouble();
    await ecn.create(
      {
        body: {
          title: '无效单位',
          reason: '测试',
          items: [
            {
              change_type: 'material_modify',
              material_id: 5,
              field_name: 'unit_id',
              new_value: '999',
            },
          ],
        },
        user: { id: 7 },
        userPermissions: ['*'],
      },
      resBadUnit
    );
    expect(resBadUnit.status).toHaveBeenCalledWith(400);
    expect(connUnit.rollback).toHaveBeenCalledTimes(1);

    const connCycle = createConnMock();
    pool.getConnection.mockResolvedValueOnce(connCycle);
    connCycle.query.mockResolvedValueOnce([[{ id: 10, product_id: 100 }]]);
    mockDetectCircularReference.mockResolvedValueOnce({ hasCircle: true, path: '200 -> 100' });
    const resCycle = responseDouble();
    await ecn.create(
      {
        body: {
          title: '循环BOM',
          reason: '测试',
          items: [{ change_type: 'bom_add', bom_id: 10, material_id: 200, new_value: '1' }],
        },
        user: { id: 7 },
        userPermissions: ['*'],
      },
      resCycle
    );
    expect(mockDetectCircularReference).toHaveBeenCalledWith(100, 200, connCycle);
    expect(resCycle.status).toHaveBeenCalledWith(400);
    expect(responseBody(resCycle).message).toMatch(/循环引用/);
    expect(connCycle.rollback).toHaveBeenCalledTimes(1);
  });
});
