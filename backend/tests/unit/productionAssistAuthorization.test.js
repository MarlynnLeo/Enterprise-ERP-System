/* global beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: {} }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/responseHandler', () => ({
  ResponseHandler: {
    success: jest.fn(),
    paginated: jest.fn(),
    error: jest.fn(),
    forbidden: jest.fn(),
  },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
  denyUnlessAccess: jest.fn(),
  denyUnlessAllAccess: jest.fn(),
  applyListScope: jest.fn(),
}));
jest.mock('../../src/services/business/MaterialReadinessService', () => ({
  checkByTask: jest.fn(),
  checkBatch: jest.fn(),
}));
jest.mock('../../src/services/business/AssemblyVerificationService', () => ({
  verify: jest.fn(),
  getLogs: jest.fn(),
}));
jest.mock('../../src/services/business/AssemblyExecutionService', () => ({
  getBoardData: jest.fn(),
}));

const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const readiness = require('../../src/services/business/MaterialReadinessService');
const verification = require('../../src/services/business/AssemblyVerificationService');
const assembly = require('../../src/services/business/AssemblyExecutionService');
const assistController = require('../../src/controllers/business/productionAssistController');
const assemblyController = require('../../src/controllers/business/production/assemblyExecutionController');
const scope = { join: '', where: ' AND t.department_id = ?', params: [25] };

beforeEach(() => {
  jest.resetAllMocks();
  ScopeGuard.denyUnlessAccess.mockResolvedValue(true);
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(true);
  ScopeGuard.applyListScope.mockResolvedValue(scope);
  verification.getLogs.mockResolvedValue({ list: [], total: 0, page: 1, pageSize: 20 });
});

test('single readiness cannot disclose another workshop BOM or stock requirements', async () => {
  ScopeGuard.denyUnlessAccess.mockResolvedValue(false);
  const req = { params: { taskId: '99' }, user: { id: 7 } };
  const res = {};
  await assistController.checkReadiness(req, res);
  expect(ScopeGuard.denyUnlessAccess).toHaveBeenCalledWith(
    res,
    pool,
    req,
    'production_task',
    '99',
    expect.any(String),
    { accessMode: 'read' }
  );
  expect(readiness.checkByTask).not.toHaveBeenCalled();
  expect(ResponseHandler.success).not.toHaveBeenCalled();
});

test('one forbidden task rejects the whole readiness batch before any calculation', async () => {
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(false);
  const req = { body: { taskIds: [8, 99] }, user: { id: 7 } };
  const res = {};
  await assistController.checkReadinessBatch(req, res);
  expect(ScopeGuard.denyUnlessAllAccess).toHaveBeenCalledWith(
    res,
    pool,
    req,
    'production_task',
    [8, 99],
    expect.any(String),
    { accessMode: 'read' }
  );
  expect(readiness.checkBatch).not.toHaveBeenCalled();
  expect(ResponseHandler.success).not.toHaveBeenCalled();
});

test('an explicit empty readiness batch returns no data without querying or broadening scope', async () => {
  ScopeGuard.denyUnlessAllAccess.mockResolvedValue(false);
  await assistController.checkReadinessBatch({ body: { taskIds: [] }, user: { id: 7 } }, {});
  expect(ResponseHandler.success).toHaveBeenCalledWith({}, []);
  expect(ScopeGuard.denyUnlessAllAccess).not.toHaveBeenCalled();
  expect(readiness.checkBatch).not.toHaveBeenCalled();
});

test.each([undefined, null, '', '8', {}])('non-array readiness input is not treated as an empty authorized batch: %p', async (taskIds) => {
  await assistController.checkReadinessBatch({ body: { taskIds }, user: { id: 7 } }, {});
  expect(ResponseHandler.error).toHaveBeenCalledWith({}, expect.any(String), 'VALIDATION_ERROR', 400);
  expect(ResponseHandler.success).not.toHaveBeenCalled();
  expect(readiness.checkBatch).not.toHaveBeenCalled();
});

test('permitted readiness keeps the existing result and input order', async () => {
  const results = [{ taskId: 8, ready: true }];
  readiness.checkBatch.mockResolvedValue(results);
  const req = { body: { taskIds: [8] }, user: { id: 7 } };
  await assistController.checkReadinessBatch(req, {});
  expect(readiness.checkBatch).toHaveBeenCalledWith([8]);
  expect(ResponseHandler.success).toHaveBeenCalledWith({}, results);
});

test('explicit log task filters cannot read another workshop', async () => {
  ScopeGuard.denyUnlessAccess.mockResolvedValue(false);
  const req = { query: { taskId: '99' }, user: { id: 7 } };
  await assistController.getVerificationLogs(req, {});
  expect(verification.getLogs).not.toHaveBeenCalled();
  expect(ResponseHandler.paginated).not.toHaveBeenCalled();
});

test('unfiltered verification logs always receive server-generated scope', async () => {
  const req = { query: {}, user: { id: 7 } };
  await assistController.getVerificationLogs(req, {});
  expect(ScopeGuard.applyListScope).toHaveBeenCalledWith(req, 'production_task', {
    tableAlias: 'pt',
    ownerAlias: 'verification_task_owner_scope',
    accessMode: 'read',
  });
  expect(verification.getLogs).toHaveBeenCalledWith(req.query, scope);
});

test('assembly board receives workshop scope even without a task filter', async () => {
  const req = { user: { id: 7 } };
  await assemblyController.getBoard(req, {});
  expect(ScopeGuard.applyListScope).toHaveBeenCalledWith(req, 'production_task', {
    tableAlias: 't',
    ownerAlias: 'assembly_board_task_owner_scope',
    accessMode: 'read',
  });
  expect(assembly.getBoardData).toHaveBeenCalledWith(scope);
});

test('scope lookup failure never falls through to unrestricted assembly or logs', async () => {
  ScopeGuard.applyListScope.mockRejectedValue(new Error('scope unavailable'));
  await assistController.getVerificationLogs({ query: {}, user: { id: 7 } }, {});
  await assemblyController.getBoard({ user: { id: 7 } }, {});
  expect(verification.getLogs).not.toHaveBeenCalled();
  expect(assembly.getBoardData).not.toHaveBeenCalled();
});
