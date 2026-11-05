jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn(), query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/utils/responseHandler', () => ({
  ResponseHandler: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
}));
jest.mock('../../src/services/business/ProductProcessTaskService', () => ({
  initializeTask: jest.fn(),
}));
jest.mock('../../src/services/business/AssemblyVerificationService', () => ({ verify: jest.fn() }));
jest.mock('../../src/services/business/MaterialReadinessService', () => ({}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({}));
jest.mock('../../src/services/business/ProductionLaborService', () => ({}));
jest.mock('../../src/services/business/FinalInspectionService', () => ({}));
jest.mock('../../src/services/business/ProductionQualityInspectionService', () => ({}));
jest.mock('../../src/services/business/ProductionQualityHoldService', () => ({}));
jest.mock('../../src/services/business/ProductionReportQuantityService', () => ({}));

const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const taskService = require('../../src/services/business/ProductProcessTaskService');
const verification = require('../../src/services/business/AssemblyVerificationService');
const assemblyController = require('../../src/controllers/business/production/assemblyExecutionController');
const assistController = require('../../src/controllers/business/productionAssistController');
let connection;
let events;

beforeEach(() => {
  jest.resetAllMocks();
  events = [];
  connection = {
    beginTransaction: jest.fn(async () => events.push('begin')),
    commit: jest.fn(async () => events.push('commit')),
    rollback: jest.fn(async () => events.push('rollback')),
    release: jest.fn(),
    query: jest.fn(async (sql) => {
      if (sql.startsWith('SELECT task_id FROM production_processes')) return [[{ task_id: 10 }]];
      if (sql.startsWith('SELECT * FROM production_tasks')) {
        expect(sql).toContain('FOR UPDATE');
        events.push('task locked');
        return [[{ id: 10, status: 'in_progress' }]];
      }
      if (sql.includes('SELECT p.*')) return [[]];
      throw new Error('Unexpected query after denied authorization');
    }),
  };
  pool.getConnection.mockResolvedValue(connection);
  ScopeGuard.assertAccess.mockImplementation(async (conn, _req, _resource, _id, options) => {
    expect(conn).toBe(connection);
    expect(options).toEqual({ lock: true });
    expect(events).toContain('begin');
    events.push('authorization');
    return false;
  });
});

test.each(['startStep', 'completeStep', 'skipStep'])(
  '%s rejects a reassigned task within the mutation transaction before writing processes',
  async (operation) => {
    const req = { user: { id: 7 }, params: { stepId: '21' }, body: { reason: 'not needed' } };
    await assemblyController[operation](req, {});
    expect(ScopeGuard.assertAccess).toHaveBeenCalledWith(connection, req, 'production_task', 10, {
      lock: true,
    });
    expect(events).toEqual(['begin', 'task locked', 'authorization', 'rollback']);
    expect(ResponseHandler.error).toHaveBeenCalledWith(
      {},
      expect.any(String),
      expect.any(String),
      403,
      expect.any(Error)
    );
    expect(connection.commit).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(pool.query).not.toHaveBeenCalled();
  }
);

test('step generation cannot initialize a task outside the locked authorization scope', async () => {
  await assemblyController.generateSteps({ user: { id: 7 }, params: { taskId: '10' } }, {});
  expect(taskService.initializeTask).not.toHaveBeenCalled();
  expect(events).toEqual(['begin', 'authorization', 'rollback']);
});

test('authorized step generation initializes and commits using the authorization connection', async () => {
  ScopeGuard.assertAccess.mockResolvedValue(true);
  await assemblyController.generateSteps({ user: { id: 7 }, params: { taskId: '10' } }, {});
  expect(taskService.initializeTask).toHaveBeenCalledWith(connection, '10');
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(ResponseHandler.success).toHaveBeenCalled();
});

test('scan verification cannot write a pass log after the task leaves the actor scope', async () => {
  const req = { user: { id: 7 }, body: { taskId: 10, scannedBarcode: 'M-1' } };
  await assistController.scanVerify(req, {});
  expect(events).toEqual(['begin', 'authorization', 'rollback']);
  expect(verification.verify).not.toHaveBeenCalled();
  expect(ResponseHandler.error).toHaveBeenCalledWith(
    {},
    expect.any(String),
    expect.any(String),
    403,
    expect.any(Error)
  );
});

test('permitted scan verification stores and commits the log in the same transaction', async () => {
  ScopeGuard.assertAccess.mockResolvedValue(true);
  verification.verify.mockResolvedValue({ result: 'pass', log: { id: 1 } });
  const req = { user: { id: 7 }, body: { taskId: 10, scannedBarcode: 'M-1' } };
  await assistController.scanVerify(req, {});
  expect(verification.verify).toHaveBeenCalledWith(req.body, 7, connection);
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(ResponseHandler.success).toHaveBeenCalledWith({}, { result: 'pass', log: { id: 1 } });
});
