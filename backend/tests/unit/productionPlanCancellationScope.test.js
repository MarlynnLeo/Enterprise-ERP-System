/* global beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/userHelper', () => ({
  getCurrentUserName: jest.fn().mockResolvedValue('operator'),
}));
jest.mock('../../src/services/PermissionService', () => ({}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  denyUnlessAllAccess: jest.fn(),
}));
const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const {
  updateProductionPlanStatus,
} = require('../../src/controllers/business/production/planController');
let connection;
const request = () => ({
  params: { id: '1' },
  body: { status: 'cancelled' },
  user: { id: 7 },
  userPermissions: ['production:plans:cancel'],
});
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
beforeEach(() => {
  jest.clearAllMocks();
  ScopeGuard.assertAccess.mockResolvedValue(true);
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(true);
  connection = {
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    query: jest.fn(async (sql) => {
      if (/SELECT id, status, version FROM production_plans/.test(sql))
        return [[{ id: 1, status: 'draft', version: 1 }]];
      if (/SELECT id FROM production_tasks/.test(sql)) return [[{ id: 8 }, { id: 99 }]];
      if (/^\s*(UPDATE|INSERT)\b/.test(sql)) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
});

test('a shared plan cannot cancel even one task from another workshop', async () => {
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(false);
  const req = request();
  const res = response();
  await updateProductionPlanStatus(req, res);
  expect(ScopeGuard.denyUnlessAllAccess).toHaveBeenCalledWith(
    res,
    connection,
    req,
    'production_task',
    [8, 99],
    expect.any(String),
    { lock: true }
  );
  expect(
    connection.query.mock.calls.some(([sql]) => /^\s*(UPDATE|INSERT|DELETE)\b/.test(sql))
  ).toBe(false);
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
});

test('authorized plan cancellation still cancels its tasks in the same transaction', async () => {
  const res = response();
  await updateProductionPlanStatus(request(), res);
  expect(connection.query.mock.calls.some(([sql]) => /UPDATE production_tasks/.test(sql))).toBe(
    true
  );
  expect(connection.commit).toHaveBeenCalled();
  expect(res.status).toHaveBeenCalledWith(200);
});
