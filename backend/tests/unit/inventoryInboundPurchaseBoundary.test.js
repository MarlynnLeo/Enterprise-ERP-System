jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generateInboundCode: jest.fn().mockResolvedValue('IN-TEST') },
}));
jest.mock('../../src/services/InventoryService', () => ({
  getMaterialInfo: jest.fn(),
  getCurrentStock: jest.fn(),
  updateStock: jest.fn(),
  getBatchMaterialInfo: jest.fn(),
  getMaterialLocation: jest.fn(),
}));
jest.mock('../../src/models/nonconformingProduct', () => ({}));
jest.mock('../../src/services/business/CostAccountingService', () => ({}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({
  validateTaskTransition: jest.fn(),
  promoteTaskToward: jest.fn(async () => ({ promoted: true })),
}));
jest.mock('../../src/services/business/DLQService', () => ({
  runWithRetry: jest.fn(),
  registerHandler: jest.fn(),
}));
jest.mock('../../src/services/business/AsyncTaskService', () => ({}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn(),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAccess: jest.fn(),
  tryStampOwner: jest.fn(),
}));
jest.mock('../../src/services/PermissionService', () => ({
  isAdmin: jest.fn(),
  getUserRolePermissions: jest.fn(),
}));
jest.mock('../../src/services/DataScopeService', () => ({
  loadUserDataScope: jest.fn(),
  canAccessLocation: jest.fn(),
}));

const db = require('../../src/config/db');
const InventoryService = require('../../src/services/InventoryService');
const PeriodValidationService = require('../../src/services/business/PeriodValidationService');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const InboundTransactionService = require('../../src/services/business/InboundTransactionService');
const ProductionInboundService = require('../../src/services/business/ProductionInboundService');
const {
  createInbound,
  updateInbound,
  updateInboundStatus,
  createInboundFromQuality,
} = require('../../src/controllers/business/inventory/inventoryInboundController');

const legacyPurchase = () => ({
  id: 10,
  inbound_no: 'IN-LEGACY',
  inbound_date: '2026-09-20',
  inbound_type: 'purchase',
  reference_type: 'purchase_order',
  reference_id: 8,
  location_id: 2,
  status: 'confirmed',
  operator: '仓管',
  created_by: 1,
});
const request = (body) => ({
  params: { id: '10' },
  body,
  user: { id: 1, username: 'warehouse', real_name: '仓管', tokenVersion: 0 },
  userPermissions: ['inventory:inbound:create'],
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const createBody = () => ({
  inboundDate: '2026-09-20',
  locationId: 2,
  operator: '仓管',
  status: 'draft',
  items: [{ materialId: 3, unitId: 1, quantity: 5, batchNo: 'BATCH-1' }],
});
const mockConnection = (
  handler = async (sql) => {
    throw new Error(`Unexpected SQL: ${sql}`);
  }
) => {
  const execute = async (sql, parameters) =>
    /FROM users WHERE.*FOR UPDATE/.test(sql)
      ? [[{ id: 1, username: 'warehouse', real_name: '仓管', status: 1, token_version: 0 }]]
      : handler(sql, parameters);
  const connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(execute),
    query: jest.fn(handler),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  return connection;
};
const expectPurchaseRejected = (res, connection) => {
  expect(res.status).toHaveBeenCalledWith(400);
  expect(res.json).toHaveBeenCalledWith(
    expect.objectContaining({
      success: false,
      message: expect.stringContaining('采购收货单'),
    })
  );
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalled();
  expect(
    connection.execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))
  ).toBe(false);
  expect(InventoryService.updateStock).not.toHaveBeenCalled();
};

beforeEach(() => {
  jest.clearAllMocks();
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockResolvedValue(['inventory:inbound:create']);
  DataScopeService.loadUserDataScope.mockResolvedValue({ type: 1 });
  DataScopeService.canAccessLocation.mockResolvedValue(true);
  ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
  ScopeGuard.tryStampOwner.mockReturnValue({ created_by: 1 });
  PeriodValidationService.validateInventoryTransaction.mockResolvedValue({ allowed: true });
  InventoryService.getBatchMaterialInfo.mockResolvedValue(
    new Map([[3, { unitId: 1, locationId: 2 }]])
  );
});

describe('采购收货不可绕过检验流转至通用库存入库', () => {
  test.each([
    { inboundType: 'purchase' },
    { inbound_type: 'purchase' },
    { inboundType: ' Purchase ' },
    { inboundType: 'purchase_inbound' },
    { inboundType: 'other', referenceType: 'purchase_order', referenceId: 8 },
    { inboundType: 'other', referenceType: 'purchase_receipt', referenceId: 9 },
  ])('新建时拒绝采购类型和采购来源 %j', async (source) => {
    const connection = mockConnection();
    const res = response();
    await createInbound(request({ ...createBody(), ...source }), res);
    expectPurchaseRejected(res, connection);
  });

  test.each([
    ['other', { inboundType: 'purchase' }],
    ['other', { inbound_type: 'purchase' }],
    ['other', { referenceType: 'purchase_order', referenceId: 8 }],
    ['purchase', { inboundType: 'other', referenceType: null }],
  ])('编辑 %s 单据不能引入采购或把历史采购改名绕过校验', async (type, change) => {
    const existing = { ...legacyPurchase(), inbound_type: type, reference_type: null };
    const connection = mockConnection(async (sql) => {
      if (/FROM inventory_inbound\b/.test(sql)) return [[existing]];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const res = response();
    await updateInbound(request({ ...createBody(), ...change }), res);
    expectPurchaseRejected(res, connection);
  });

  test.each(['confirmed', 'completed'])('历史采购通用入库单不能流转为 %s', async (status) => {
    const connection = mockConnection(async () => [[{ ...legacyPurchase(), status: 'draft' }]]);
    const res = response();
    await updateInboundStatus(request({ newStatus: status }), res);
    expectPurchaseRejected(res, connection);
  });

  test('历史采购通用入库单仍允许取消', async () => {
    const connection = mockConnection(async (sql) => {
      if (/FROM inventory_inbound\b/.test(sql)) return [[legacyPurchase()]];
      if (/UPDATE inventory_inbound SET status/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const res = response();
    await updateInboundStatus(request({ newStatus: 'cancelled' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });

  test('来料检验单不能通过 from-quality 另建通用入库单', async () => {
    const connection = mockConnection(async (sql) => {
      if (/FROM quality_inspections/.test(sql))
        return [
          [
            {
              id: 7,
              inspection_type: 'incoming',
              status: 'passed',
              qualified_quantity: 5,
              reference_id: 8,
              inspection_no: 'IQC-7',
            },
          ],
        ];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const res = response();
    await createInboundFromQuality(request({ ...createBody(), inspectionId: 7 }), res);
    expectPurchaseRejected(res, connection);
  });

  test('领域完成入口检查数据库来源，不信任调用方把采购类型改成其他', async () => {
    const connection = mockConnection(async () => [[legacyPurchase()]]);
    await expect(
      InboundTransactionService.confirmInbound(connection, 10, '仓管', { inbound_type: 'other' }, 1)
    ).rejects.toMatchObject({ errorCode: 'PURCHASE_RECEIPT_REQUIRED', httpStatus: 400 });
    expect(connection.execute).toHaveBeenCalledTimes(1);
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });

  test('普通其他入库草稿仍可正常创建', async () => {
    const connection = mockConnection(async (sql) => {
      if (/INSERT INTO inventory_inbound\b/.test(sql)) return [{ insertId: 10 }];
      if (/INSERT INTO inventory_inbound_items/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const res = response();
    await createInbound(request({ ...createBody(), inboundType: 'other' }), res);
    expect(res.status).toHaveBeenCalledWith(201);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });

  test.each(['other', undefined])(
    '没有财务来源的 %s 入库不能直接创建已确认单据',
    async (inboundType) => {
      const connection = mockConnection();
      const res = response();
      await createInbound(request({ ...createBody(), inboundType, status: 'confirmed' }), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INBOUND_FINANCE_SOURCE_REQUIRED' })
      );
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalled();
      expect(
        connection.execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))
      ).toBe(false);
      expect(InventoryService.updateStock).not.toHaveBeenCalled();
    }
  );

  test.each(['confirmed', 'completed'])(
    '其他入库不能变更为 %s，且不更新库存或状态',
    async (status) => {
      const connection = mockConnection(async () => [
        [
          {
            ...legacyPurchase(),
            inbound_type: 'other',
            reference_type: null,
            reference_id: null,
            status: status === 'confirmed' ? 'draft' : 'confirmed',
          },
        ],
      ]);
      const res = response();
      await updateInboundStatus(request({ newStatus: status, inboundType: 'production' }), res);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'INBOUND_FINANCE_SOURCE_REQUIRED' })
      );
      expect(connection.commit).not.toHaveBeenCalled();
      expect(connection.rollback).toHaveBeenCalled();
      expect(connection.execute).toHaveBeenCalledTimes(1);
      expect(InventoryService.updateStock).not.toHaveBeenCalled();
    }
  );

  test('核心确认入口锁定数据库来源，不信任调用方伪造的生产类型', async () => {
    const connection = mockConnection(async () => [
      [
        {
          ...legacyPurchase(),
          inbound_type: 'other',
          reference_type: null,
          reference_id: null,
        },
      ],
    ]);
    await expect(
      InboundTransactionService.confirmInbound(
        connection,
        10,
        '仓管',
        { inbound_type: 'production' },
        1
      )
    ).rejects.toMatchObject({
      errorCode: 'INBOUND_FINANCE_SOURCE_REQUIRED',
      httpStatus: 400,
      action: { route: '/inventory/manual-transaction', buttonText: '前往手工库存事务' },
    });
    expect(connection.execute).toHaveBeenCalledTimes(1);
    expect(connection.execute.mock.calls[0][0]).toContain('FOR UPDATE');
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });

  test('其他入库草稿仍允许取消', async () => {
    const connection = mockConnection(async (sql) => {
      if (/FROM inventory_inbound\b/.test(sql))
        return [
          [
            {
              ...legacyPurchase(),
              inbound_type: 'other',
              reference_type: null,
              reference_id: null,
              status: 'draft',
            },
          ],
        ];
      if (/UPDATE inventory_inbound SET status/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const res = response();
    await updateInboundStatus(request({ newStatus: 'cancelled' }), res);
    expect(res.status).toHaveBeenCalledWith(200);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });
});

describe('生产终检仅生成生产任务的入库单', () => {
  test('a final inspection cannot create or return an existing inbound for another workshop task', async () => {
    ScopeGuard.denyUnlessAccess.mockResolvedValue(false);
    const connection = mockConnection(async (sql) => {
      if (sql.includes('FROM quality_inspections'))
        return [
          [
            {
              id: 7,
              inspection_type: 'final',
              task_id: 99,
              reference_id: 99,
              product_id: 3,
              qualified_quantity: 5,
              status: 'passed',
            },
          ],
        ];
      throw new Error(`Unexpected unauthorized query: ${sql}`);
    });
    const req = request({ ...createBody(), inspectionId: 7 });
    const res = response();
    await createInboundFromQuality(req, res);
    expect(ScopeGuard.denyUnlessAccess).toHaveBeenCalledWith(
      res,
      connection,
      req,
      'production_task',
      99,
      expect.any(String),
      { lock: true }
    );
    expect(connection.rollback).toHaveBeenCalled();
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.execute).toHaveBeenCalledTimes(1);
  });

  test('不存在的生产任务不能回退查找同编号采购订单', async () => {
    const connection = mockConnection(async (sql) => {
      if (
        sql.includes("inspection_type IN ('first_article'") ||
        sql.includes('FROM production_processes') ||
        sql.includes('FROM nonconforming_products')
      )
        return [[]];
      if (sql.includes('FROM quality_inspections'))
        return [[{ id: 7, inspection_type: 'final', reference_id: 8 }]];
      if (/FROM inventory_inbound\b|FROM production_tasks/.test(sql)) return [[]];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    await expect(
      ProductionInboundService.createDraftFromFinalInspection(connection, {
        inspection: { id: 7, inspection_type: 'final', reference_id: 8 },
      })
    ).rejects.toMatchObject({ httpStatus: 400, message: expect.stringContaining('有效生产任务') });
    expect(connection.query.mock.calls.some(([sql]) => /purchase_orders/.test(sql))).toBe(false);
    expect(connection.execute).not.toHaveBeenCalled();
  });

  test('明确采购来源即使恰有同编号生产任务也不能被当成生产入库', async () => {
    const connection = mockConnection();
    await expect(
      ProductionInboundService.createDraftFromFinalInspection(connection, {
        inspection: {
          id: 7,
          inspection_type: 'final',
          reference_type: 'purchase_order',
          reference_id: 8,
        },
      })
    ).rejects.toMatchObject({ httpStatus: 400, message: expect.stringContaining('采购收货单') });
    expect(connection.query).not.toHaveBeenCalled();
    expect(connection.execute).not.toHaveBeenCalled();
  });

  test('正常生产终检仍生成生产任务入库草稿', async () => {
    const connection = mockConnection(async (sql) => {
      if (
        sql.includes("inspection_type IN ('first_article'") ||
        sql.includes('FROM production_processes') ||
        sql.includes('FROM nonconforming_products')
      )
        return [[]];
      if (sql.includes('FROM quality_inspections'))
        return [
          [
            {
              id: 7,
              inspection_type: 'final',
              reference_id: 8,
              product_id: 3,
              quantity: 5,
              qualified_quantity: 5,
              unqualified_quantity: 0,
              status: 'passed',
              batch_no: 'BATCH-1',
            },
          ],
        ];
      if (/FROM inventory_inbound\b/.test(sql)) return [[]];
      if (/FROM production_tasks/.test(sql))
        return [
          [
            {
              id: 8,
              code: 'PT-8',
              product_id: 3,
              status: 'inspection',
              completed_quantity: 5,
              material_location_id: 2,
              material_unit_id: 1,
            },
          ],
        ];
      if (/FROM locations/.test(sql)) return [[{ id: 2 }]];
      if (/INSERT INTO inventory_inbound\b/.test(sql)) return [{ insertId: 10 }];
      if (/INSERT INTO inventory_inbound_items/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    await expect(
      ProductionInboundService.createDraftFromFinalInspection(connection, {
        inspection: {
          id: 7,
          inspection_no: 'FQC-7',
          inspection_type: 'final',
          reference_type: 'production_task',
          reference_id: 8,
          product_id: 3,
          qualified_quantity: 5,
          batch_no: 'BATCH-1',
          inspector_id: 1,
        },
      })
    ).resolves.toMatchObject({ created: true, id: 10, task_id: 8 });
    const header = connection.execute.mock.calls.find(([sql]) =>
      /INSERT INTO inventory_inbound\b/.test(sql)
    );
    expect(header[1].slice(1, 4)).toEqual(['production', 'production_task', 8]);
  });
});

test.each([{}, { batchNumber: 'B-FINAL-7' }, { batchNo: 'B-FINAL-7' }])(
  'regenerated final inbound preserves source batch with %j',
  async (batch) => {
    const connection = mockConnection(async (sql) => {
      if (sql.includes('FROM production_tasks'))
        return [[{ id: 8, status: 'inspection', product_id: 3, completed_quantity: 100 }]];
      if (
        sql.includes('FROM production_processes') ||
        sql.includes("inspection_type IN ('first_article'") ||
        sql.includes('FROM nonconforming_products') ||
        sql.includes('SELECT ii.quantity')
      )
        return [[]];
      if (sql.includes('FROM quality_inspections'))
        return [
          [
            {
              id: 7,
              inspection_type: 'final',
              status: 'partial',
              qualified_quantity: 90,
              unqualified_quantity: 10,
              quantity: 100,
              reference_id: 8,
              product_id: 3,
              batch_no: 'B-FINAL-7',
            },
          ],
        ];
      if (sql.includes('SELECT id, inbound_no FROM inventory_inbound')) {
        expect(sql).toContain("status NOT IN ('cancelled', 'reversed')");
        return [[]];
      }
      if (sql.includes('FROM materials')) return [[{ id: 3, unit_id: 1, location_id: 2 }]];
      if (sql.includes('INSERT INTO inventory_inbound ')) return [{ insertId: 21 }];
      if (sql.includes('INSERT INTO inventory_inbound_items')) return [{ affectedRows: 1 }];
      throw new Error('Unexpected SQL ' + sql);
    });
    const res = response();
    await createInboundFromQuality(
      request({
        ...createBody(),
        inspectionId: 7,
        items: [{ materialId: 3, unitId: 1, quantity: 90, ...batch }],
      }),
      res
    );
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.commit).toHaveBeenCalled();
    const insert = connection.execute.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO inventory_inbound_items')
    );
    expect(insert[1][4]).toBe('B-FINAL-7');
  }
);
