/* global jest, beforeEach, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: { generateInboundCode: jest.fn().mockResolvedValue('IN-ACTOR') },
}));
jest.mock('../../src/services/InventoryService', () => ({ getBatchMaterialInfo: jest.fn() }));
jest.mock('../../src/services/business/InboundTransactionService', () => ({
  assertGenericInboundSource: jest.fn(),
  validateProductionSource: jest.fn(),
}));
jest.mock('../../src/services/business/ProductionReturnService', () => ({ validate: jest.fn() }));
jest.mock('../../src/services/business/FinalInspectionReleaseService', () => ({
  validate: jest.fn(),
}));
jest.mock('../../src/services/business/PeriodValidationService', () => ({
  validateInventoryTransaction: jest.fn().mockResolvedValue({ allowed: true }),
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  tryStampOwner: jest.fn((req) => ({ created_by: req.user.id })),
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
const InboundTransactionService = require('../../src/services/business/InboundTransactionService');
const PermissionService = require('../../src/services/PermissionService');
const DataScopeService = require('../../src/services/DataScopeService');
const {
  createInbound,
} = require('../../src/controllers/business/inventory/inventoryInboundController');

// The controller uses the real HTTP mapper, identity helper and ResponseHandler.
const body = () => ({
  inboundType: 'other',
  inboundDate: '2026-10-17',
  status: 'draft',
  locationId: 8,
  items: [{ materialId: 7, quantity: 2, unitId: 1, locationId: 8 }],
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
let connection;
beforeEach(() => {
  jest.clearAllMocks();
  PermissionService.isAdmin.mockResolvedValue(false);
  PermissionService.getUserRolePermissions.mockResolvedValue(['inventory:inbound:create']);
  DataScopeService.loadUserDataScope.mockResolvedValue({ type: 1 });
  DataScopeService.canAccessLocation.mockResolvedValue(true);
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql) => {
      if (/FROM users WHERE.*FOR UPDATE/.test(sql))
        return [
          [{ id: 42, username: 'warehouse', real_name: '真实库管', status: 1, token_version: 3 }],
        ];
      if (/INSERT INTO inventory_inbound\b/.test(sql)) return [{ insertId: 10 }];
      if (/INSERT INTO inventory_inbound_items\b/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  InventoryService.getBatchMaterialInfo.mockResolvedValue(
    new Map([[7, { unitId: 1, locationId: 8 }]])
  );
});

test.each([undefined, '', '伪造的操作人', '99'])(
  'records the authenticated creator even when the client operator is %s',
  async (operator) => {
    const payload = body();
    if (operator !== undefined) payload.operator = operator;
    const req = {
      body: payload,
      user: { id: 42, username: 'warehouse', realName: '旧显示名', tokenVersion: 3 },
      userPermissions: ['inventory:inbound:create'],
    };
    const res = response();
    await createInbound(req, res);
    expect(res.status).toHaveBeenCalledWith(201);
    const insert = connection.execute.mock.calls.find(([sql]) =>
      /INSERT INTO inventory_inbound\b/.test(sql)
    );
    expect(insert[1][8]).toBe('真实库管');
    expect(insert[1][10]).toBe(42);
    expect(InboundTransactionService.validateProductionSource).toHaveBeenCalledWith(
      connection,
      expect.objectContaining({ operator: '真实库管', location_id: 8 }),
      expect.any(Array),
      expect.objectContaining({
        user: expect.objectContaining({ id: 42, tokenVersion: 3, realName: '真实库管' }),
      })
    );
    expect(connection.commit).toHaveBeenCalledTimes(1);
  }
);

test('a versioned session loads the current operator without any client display fields', async () => {
  const res = response();
  await createInbound(
    {
      body: body(),
      user: { id: 42, tokenVersion: 3 },
      userPermissions: ['inventory:inbound:create'],
    },
    res
  );
  expect(res.status).toHaveBeenCalledWith(201);
  const insert = connection.execute.mock.calls.find(([sql]) =>
    /INSERT INTO inventory_inbound\b/.test(sql)
  );
  expect(insert[1][8]).toBe('真实库管');
});

test('a forged body operator cannot replace missing authenticated identity', async () => {
  const res = response();
  await createInbound(
    { body: { ...body(), operator: '仓管' }, userPermissions: ['inventory:inbound:create'] },
    res
  );
  expect(res.status).toHaveBeenCalledWith(401);
  expect(res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'UNAUTHORIZED' }));
  expect(connection.execute).not.toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
});

test('a stale authenticated version cannot create a document', async () => {
  const res = response();
  await createInbound(
    { body: body(), user: { id: 42, tokenVersion: 2 }, userPermissions: ['*'] },
    res
  );
  expect(res.status).toHaveBeenCalledWith(401);
  expect(connection.execute.mock.calls.some(([sql]) => /^\s*INSERT\b/.test(sql))).toBe(false);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('current permissions override a forged or stale create permission on the request', async () => {
  PermissionService.getUserRolePermissions.mockResolvedValue([]);
  const res = response();
  await createInbound(
    { body: body(), user: { id: 42, tokenVersion: 3 }, userPermissions: ['*'] },
    res
  );
  expect(res.status).toHaveBeenCalledWith(403);
  expect(connection.execute.mock.calls.some(([sql]) => /^\s*INSERT\b/.test(sql))).toBe(false);
});

test('the transaction warehouse scope rejects an otherwise authorized creator', async () => {
  DataScopeService.canAccessLocation.mockResolvedValue(false);
  const res = response();
  await createInbound(
    { body: body(), user: { id: 42, tokenVersion: 3 }, userPermissions: ['*'] },
    res
  );
  expect(res.status).toHaveBeenCalledWith(403);
  expect(connection.execute.mock.calls.some(([sql]) => /^\s*INSERT\b/.test(sql))).toBe(false);
});
