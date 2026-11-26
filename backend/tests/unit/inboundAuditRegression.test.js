/* global jest, beforeEach, test, expect */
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
}));
jest.mock('../../src/models/nonconformingProduct', () => ({}));
jest.mock('../../src/services/business/CostAccountingService', () => ({}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({
  validateTaskTransition: jest.fn(),
}));
jest.mock('../../src/services/business/DLQService', () => ({
  runWithRetry: jest.fn(),
  registerHandler: jest.fn(),
}));
jest.mock('../../src/services/business/AsyncTaskService', () => ({}));
jest.mock('../../src/services/business/DocumentChainService', () => ({
  afterInventoryInboundConfirmed: jest.fn(),
}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn(),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  denyUnlessAccess: jest.fn(),
  denyUnlessAllAccess: jest.fn(),
  tryStampOwner: jest.fn(),
  assertAccess: jest.fn(),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
  applyListScope: jest.fn(),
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
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const PeriodValidationService = require('../../src/services/business/PeriodValidationService');
const InboundTransactionService = require('../../src/services/business/InboundTransactionService');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const {
  createInbound,
  updateInbound,
  updateInboundStatus,
  getInboundDetail,
  getInboundList,
  getInboundStatistics,
  deleteInbound,
  batchDeleteInbound,
} = require('../../src/controllers/business/inventory/inventoryInboundController');

const header = (changes = {}) => ({
  id: 10,
  inbound_no: 'IN-10',
  inbound_date: '2026-09-30',
  inbound_type: 'other',
  status: 'draft',
  location_id: 2,
  operator: '仓管',
  remark: '保持备注',
  ...changes,
});
const body = (changes = {}) => ({
  inboundDate: '2026-09-30',
  inboundType: 'other',
  status: 'draft',
  locationId: 2,
  operator: '仓管',
  items: [{ materialId: 3, unitId: 1, quantity: 5, batchNo: 'B1' }],
  ...changes,
});
const req = (value = {}) => ({
  params: { id: '10' },
  query: {},
  body: value,
  user: { id: 1, username: '仓管', tokenVersion: 0 },
  userPermissions: ['inventory:inbound:create', 'inventory:inbound:update'],
});
const res = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const connect = (handler) => {
  const execute = async (sql, parameters) =>
    /FROM users WHERE.*FOR UPDATE/.test(sql)
      ? [[{ id: 1, username: '仓管', real_name: '仓管', status: 1, token_version: 0 }]]
      : handler(sql, parameters);
  const conn = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(execute),
    query: jest.fn(handler),
  };
  db.pool.getConnection.mockResolvedValue(conn);
  return conn;
};

beforeEach(() => {
  jest.clearAllMocks();
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockResolvedValue([
    'inventory:inbound:create',
    'inventory:inbound:update',
  ]);
  DataScopeService.loadUserDataScope.mockResolvedValue({ type: 1 });
  DataScopeService.canAccessLocation.mockResolvedValue(true);
  ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(true);
  ScopeGuard.assertAccess.mockResolvedValue(true);
  ScopeGuard.tryStampOwner.mockReturnValue({ created_by: 1 });
  ScopeGuard.applyListScope.mockResolvedValue({ join: '', where: '', params: [] });
  PeriodValidationService.validateInventoryTransaction.mockResolvedValue({ allowed: true });
  InventoryService.getBatchMaterialInfo.mockResolvedValue(
    new Map([[3, { unitId: 1, locationId: 2 }]])
  );
});

test.each(['defective_return', 'exchange_return'])(
  '%s shop-floor drafts reject a task outside the caller workshop before inserting',
  async (type) => {
    ScopeGuard.assertAccess.mockResolvedValue(false);
    const conn = connect(async () => {
      throw new Error('must not query or mutate an unauthorized source');
    });
    const result = res();
    const request = req(
      body({ inboundType: type, referenceType: 'production_task', referenceId: 99 })
    );
    request.userPermissions = ['production:supplement:create'];
    PermissionService.getUserRolePermissions.mockResolvedValue(request.userPermissions);
    await createInbound(request, result);
    expect(result.status).toHaveBeenCalledWith(403);
    expect(ScopeGuard.assertAccess).toHaveBeenCalledWith(
      conn,
      expect.objectContaining({
        user: expect.objectContaining({ id: 1, tokenVersion: 0 }),
        userPermissions: ['production:supplement:create'],
        authzScope: { type: 1 },
      }),
      'production_task',
      99,
      {
        lock: true,
      }
    );
    expect(conn.execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(
      false
    );
    expect(conn.commit).not.toHaveBeenCalled();
    expect(conn.rollback).toHaveBeenCalled();
  }
);

test.each(['defective_return', 'exchange_return'])(
  '%s shop-floor drafts retain an authorized task and force draft status',
  async (type) => {
    const conn = connect(async (sql) => {
      if (/INSERT INTO inventory_inbound\b/.test(sql)) return [{ insertId: 10 }];
      if (/INSERT INTO inventory_inbound_items\b/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    const result = res();
    const request = req(
      body({
        inboundType: type,
        referenceType: 'production_task',
        referenceId: 8,
        status: 'confirmed',
      })
    );
    request.userPermissions = ['production:supplement:create'];
    PermissionService.getUserRolePermissions.mockResolvedValue(request.userPermissions);
    await createInbound(request, result);
    expect(result.status).toHaveBeenCalledWith(201);
    const insert = conn.execute.mock.calls.find(([sql]) =>
      /INSERT INTO inventory_inbound\b/.test(sql)
    );
    expect(insert[1][4]).toBe(8);
    expect(insert[1][7]).toBe('draft');
    expect(conn.commit).toHaveBeenCalled();
  }
);

test('manual production inbound must reference an accessible task and its product', async () => {
  const conn = connect(async () => [[{ id: 7, product_id: 9, quantity: 10 }]]);
  const missing = res();
  await createInbound(req(body({ inboundType: 'production' })), missing);
  expect(missing.status).toHaveBeenCalledWith(400);
  expect(conn.execute.mock.calls.some(([sql]) => /^\s*(INSERT|UPDATE|DELETE)\b/i.test(sql))).toBe(
    false
  );
  const mismatch = res();
  await createInbound(
    req(body({ inboundType: 'production', referenceType: 'production_task', referenceId: 7 })),
    mismatch
  );
  expect(mismatch.status).toHaveBeenCalledWith(400);
  expect(mismatch.json).toHaveBeenCalledWith(
    expect.objectContaining({ message: expect.stringContaining('关联任务的产品') })
  );
  expect(ScopeGuard.assertAccess).toHaveBeenCalledWith(
    conn,
    expect.anything(),
    'production_task',
    7,
    { lock: true }
  );
  expect(conn.commit).not.toHaveBeenCalled();
});

test('shop-floor return draft can await warehouse batch selection without reserving capacity', async () => {
  const conn = connect(async (sql) => {
    if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
    if (/FROM production_tasks(?! guard_task)/.test(sql)) return [[{ id: 7, product_id: 9 }]];
    if (/INSERT INTO inventory_inbound\b/.test(sql)) return [{ insertId: 10 }];
    if (/INSERT INTO inventory_inbound_items/.test(sql)) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected SQL ${sql}`);
  });
  const response = res();
  const request = req(
    body({
      inboundType: 'production_return',
      referenceType: 'production_task',
      referenceId: 7,
      items: [{ materialId: 3, unitId: 1, quantity: 5 }],
    })
  );
  request.userPermissions = ['production:process:update'];
  PermissionService.getUserRolePermissions.mockResolvedValue(request.userPermissions);
  await createInbound(request, response);
  expect(response.status).toHaveBeenCalledWith(201);
  expect(conn.commit).toHaveBeenCalledTimes(1);
  expect(InventoryService.updateStock).not.toHaveBeenCalled();
});

test('new confirmed return cannot exclude a prior return by supplying a body id', async () => {
  const conn = connect(async (sql, params) => {
    if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
    if (/FROM production_tasks(?! guard_task)/.test(sql)) return [[{ id: 7, product_id: 9 }]];
    if (/FROM \(/.test(sql))
      return [[{ material_id: 3, location_id: 2, batch_number: 'B1', issued_quantity: 10 }]];
    if (/FROM inventory_inbound i JOIN/.test(sql)) {
      expect(params[0]).toBe(0);
      return [[{ material_id: 3, location_id: 2, batch_number: 'B1', returned_quantity: 10 }]];
    }
    throw new Error(`Unexpected SQL ${sql}`);
  });
  const response = res();
  await createInbound(
    req(
      body({
        id: 99,
        status: 'confirmed',
        inboundType: 'production_return',
        referenceType: 'production_task',
        referenceId: 7,
      })
    ),
    response
  );
  expect(response.status).toHaveBeenCalledWith(400);
  expect(conn.commit).not.toHaveBeenCalled();
});

test('changing a draft production task persists source and details together', async () => {
  const conn = connect(async (sql) => {
    if (sql.includes('SELECT ii.quantity')) return [[]];
    if (
      sql.includes('FROM nonconforming_products') ||
      sql.includes('FROM production_processes') ||
      sql.includes("inspection_type IN ('first_article'")
    )
      return [[]];
    if (sql.includes('FROM quality_inspections'))
      return [
        [
          {
            id: 9,
            inspection_no: 'FQC-9',
            inspection_type: 'final',
            status: 'passed',
            task_id: 7,
            quantity: 10,
            qualified_quantity: 10,
            unqualified_quantity: 0,
            product_id: 3,
            batch_no: 'B1',
          },
        ],
      ];
    if (/FROM inventory_inbound\b/.test(sql))
      return [
        [
          header({
            inbound_type: 'production',
            reference_type: 'production_task',
            reference_id: 6,
          }),
        ],
      ];
    if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
    if (/FROM production_tasks(?! guard_task)/.test(sql))
      return [
        [{ id: 7, product_id: 3, quantity: 10, status: 'inspection', completed_quantity: 10 }],
      ];
    return [{ affectedRows: 1 }];
  });
  const response = res();
  await updateInbound(
    req(
      body({
        inboundType: 'production',
        inspectionId: 9,
        referenceType: 'production_task',
        referenceId: 7,
      })
    ),
    response
  );
  expect(response.status).toHaveBeenCalledWith(200);
  const update = conn.execute.mock.calls.find(([sql]) => /UPDATE inventory_inbound\b/.test(sql));
  expect(update[1]).toEqual([
    '2026-09-30',
    'production',
    'production_task',
    7,
    null,
    2,
    'draft',
    '仓管',
    '保持备注',
    9,
    'FQC-9',
    10,
  ]);
  expect(conn.commit).toHaveBeenCalled();
  expect(InventoryService.updateStock).not.toHaveBeenCalled();
});

test('quality-generated documents preserve their inspection and source association', async () => {
  const conn = connect(async () => [
    [
      header({
        inbound_type: 'production',
        reference_type: 'production_task',
        reference_id: 6,
        inspection_id: 8,
      }),
    ],
  ]);
  const response = res();
  await updateInbound(
    req(body({ inboundType: 'production', referenceType: 'production_task', referenceId: 7 })),
    response
  );
  expect(response.status).toHaveBeenCalledWith(400);
  expect(conn.execute).toHaveBeenCalledTimes(1);
});

test.each(['confirmed', 'completed'])(
  'return %s enforces cumulative quantity before inventory mutation',
  async (status) => {
    const current = header({
      inbound_type: 'production_return',
      reference_type: 'production_task',
      reference_id: 7,
      status: status === 'confirmed' ? 'draft' : 'confirmed',
    });
    const conn = connect(async (sql) => {
      if (/FROM inventory_inbound_items/.test(sql))
        return [[{ id: 30, material_id: 3, location_id: 2, quantity: 6, batch_number: 'B1' }]];
      if (/FROM inventory_inbound i JOIN/.test(sql))
        return [[{ material_id: 3, location_id: 2, batch_number: 'B1', returned_quantity: 15 }]];
      if (/FROM inventory_inbound\b/.test(sql)) return [[current]];
      if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
      if (/FROM production_tasks(?! guard_task)/.test(sql)) return [[{ id: 7, product_id: 9 }]];
      if (/FROM \(/.test(sql))
        return [
          [
            {
              material_id: 3,
              location_id: 2,
              batch_number: 'B1',
              issued_quantity: 20,
              unit_cost: 5,
            },
          ],
        ];
      throw new Error(`Unexpected SQL ${sql}`);
    });
    const response = res();
    await updateInboundStatus(req({ newStatus: status }), response);
    expect(response.status).toHaveBeenCalledWith(400);
    expect(response.json).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('可退上限 5') })
    );
    expect(conn.rollback).toHaveBeenCalled();
    expect(conn.commit).not.toHaveBeenCalled();
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  }
);

test('production completion checks authoritative product even for direct service callers', async () => {
  const conn = connect(async (sql) => {
    if (/FROM inventory_inbound_items/.test(sql)) return [[{ material_id: 3, quantity: 1 }]];
    if (/FROM inventory_inbound\b/.test(sql))
      return [
        [
          header({
            inbound_type: 'production',
            reference_type: 'production_task',
            reference_id: 7,
          }),
        ],
      ];
    if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
    if (/FROM production_tasks(?! guard_task)/.test(sql)) return [[{ id: 7, product_id: 9 }]];
    throw new Error(`Unexpected SQL ${sql}`);
  });
  await expect(
    InboundTransactionService.confirmInbound(conn, 10, '仓管', { inbound_type: 'other' }, 1)
  ).rejects.toMatchObject({ httpStatus: 400, message: expect.stringContaining('关联任务的产品') });
  expect(InventoryService.updateStock).not.toHaveBeenCalled();
});

test('valid return stages its source batch, warehouse and proven issue cost', async () => {
  const current = header({
    inbound_type: 'production_return',
    reference_type: 'production_task',
    reference_id: 7,
    status: 'confirmed',
  });
  const conn = connect(async (sql) => {
    if (/FROM inventory_inbound_items/.test(sql))
      return [
        [{ id: 30, material_id: 3, location_id: 2, unit_id: 1, quantity: 5, batch_number: 'B1' }],
      ];
    if (/FROM inventory_inbound i JOIN/.test(sql))
      return [[{ material_id: 3, location_id: 2, batch_number: 'B1', returned_quantity: 15 }]];
    if (/FROM inventory_inbound\b/.test(sql)) return [[current]];
    if (/FROM inventory_posting_documents reversal/.test(sql)) return [[]];
    if (/FROM production_tasks(?! guard_task)/.test(sql)) return [[{ id: 7, product_id: 9 }]];
    if (/FROM \(/.test(sql))
      return [
        [{ material_id: 3, location_id: 2, batch_number: 'B1', issued_quantity: 20, unit_cost: 8 }],
      ];
    if (/UPDATE inventory_inbound SET status/.test(sql)) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected SQL ${sql}`);
  });
  InventoryService.getMaterialInfo.mockResolvedValue({ unitId: 1, locationId: 99, costPrice: 1 });
  InventoryService.getCurrentStock.mockResolvedValue(10);
  const response = res();
  await updateInboundStatus(req({ newStatus: 'completed' }), response);
  expect(response.status).toHaveBeenCalledWith(200);
  expect(InventoryService.updateStock).toHaveBeenCalledWith(
    expect.objectContaining({
      materialId: 3,
      locationId: 2,
      batchNumber: 'B1',
      quantity: 5,
      unitCost: 8,
      transactionType: 'production_return',
      idempotencyKey: 'inbound_confirm:IN-10:item:30',
    }),
    conn
  );
  expect(conn.commit).toHaveBeenCalledTimes(1);
});

test('list and statistics apply the same status filter', async () => {
  const conn = connect(async (sql) => (/COUNT\(\*\)/.test(sql) ? [[{ total: 0 }]] : [[]]));
  const request = { ...req(), query: { status: 'confirmed', inboundType: 'other' } };
  await getInboundList(request, res());
  await getInboundStatistics(request, res());
  for (const [sql, values] of conn.execute.mock.calls) {
    expect(sql).toContain('AND i.status = ?');
    expect(values).toEqual(['other', 'confirmed']);
  }
});

test('business detail includes latest finance status without exposing posting amounts', async () => {
  const conn = connect(async (sql) =>
    /FROM inventory_inbound_items/.test(sql)
      ? [[]]
      : [[header({ finance_status: 'rejected', inspection_id: 8 })]]
  );
  const response = res();
  await getInboundDetail(req(), response);
  expect(response.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ financeStatus: 'rejected', inspectionId: 8 }),
    })
  );
  expect(conn.execute.mock.calls[0][0]).toContain("posting.posting_kind = 'movement'");
  expect(conn.execute.mock.calls[0][0]).toContain(
    'ORDER BY posting.posting_sequence DESC, posting.id DESC'
  );
});

test('list returns financeStatus, supports financeStatus filter, and statistics includes reversedCount', async () => {
  const conn = connect(async (sql) => {
    if (/SELECT COUNT\(\*\) as total FROM inventory_inbound/i.test(sql)) return [[{ total: 1 }]];
    if (/SUM\(CASE WHEN i\.status = 'reversed'/i.test(sql)) {
      return [[{ total: 1, draftCount: 0, confirmedCount: 0, completedCount: 1, reversedCount: 2, cancelledCount: 0 }]];
    }
    return [[header({ status: 'completed', finance_status: 'approved' })]];
  });
  const request = { ...req(), query: { financeStatus: 'approved' } };
  const listRes = res();
  const statsRes = res();
  await getInboundList(request, listRes);
  await getInboundStatistics(request, statsRes);

  expect(listRes.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({
        list: [expect.objectContaining({ status: 'completed', financeStatus: 'approved' })],
      }),
    })
  );
  expect(statsRes.json).toHaveBeenCalledWith(
    expect.objectContaining({
      data: expect.objectContaining({ reversedCount: 2 }),
    })
  );
  for (const [sql, values] of conn.execute.mock.calls) {
    expect(sql).toContain("i.status = 'completed'");
    expect(values).toEqual(['approved']);
  }
});

test('deleteInbound soft-deletes draft documents with is_deleted and rejects non-draft status', async () => {
  const draftConn = connect(async (sql) => {
    if (/FROM inventory_inbound\b/i.test(sql)) return [[header({ status: 'draft' })]];
    if (/DELETE FROM inventory_inbound_items/i.test(sql)) return [{ affectedRows: 1 }];
    if (/UPDATE `inventory_inbound`[\s\S]*SET is_deleted = 1/i.test(sql)) return [{ affectedRows: 1 }];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const okRes = res();
  await deleteInbound(req(), okRes);
  expect(okRes.status).toHaveBeenCalledWith(200);
  expect(draftConn.commit).toHaveBeenCalledTimes(1);
  expect(
    draftConn.execute.mock.calls.some(([sql]) => /SET is_deleted = 1[\s\S]*deleted_at/i.test(sql))
  ).toBe(true);

  const confirmedConn = connect(async (sql) => {
    if (/FROM inventory_inbound\b/i.test(sql)) return [[header({ status: 'confirmed' })]];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const blockedRes = res();
  await deleteInbound(req(), blockedRes);
  expect(blockedRes.status).toHaveBeenCalledWith(400);
  expect(confirmedConn.commit).not.toHaveBeenCalled();
  expect(confirmedConn.rollback).toHaveBeenCalledTimes(1);
});

test('batchDeleteInbound validates draft status and soft-deletes with is_deleted', async () => {
  const conn = connect(async (sql) => {
    if (/FROM inventory_inbound\b/i.test(sql)) {
      return [[header({ id: 10, status: 'draft' }), header({ id: 11, inbound_no: 'IN-11', status: 'draft' })]];
    }
    if (/DELETE FROM inventory_inbound_items/i.test(sql)) return [{ affectedRows: 2 }];
    if (/UPDATE `inventory_inbound`[\s\S]*SET is_deleted = 1/i.test(sql)) return [{ affectedRows: 2 }];
    throw new Error(`Unexpected SQL: ${sql}`);
  });
  const response = res();
  await batchDeleteInbound(req({ ids: [10, 11] }), response);
  expect(response.status).toHaveBeenCalledWith(200);
  expect(response.json).toHaveBeenCalledWith(
    expect.objectContaining({ data: { affectedRows: 2 } })
  );
  expect(conn.commit).toHaveBeenCalledTimes(1);
});
