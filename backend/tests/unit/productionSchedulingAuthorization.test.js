/* global beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/utils/responseHandler', () => ({
  ResponseHandler: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(),
  ensureAccess: jest.requireActual('../../src/authorization/ScopeGuard').ensureAccess,
  applyListScope: jest.fn(),
}));
jest.mock('../../src/services/business/SchedulingService', () => ({
  calculateSchedule: jest.fn(),
  checkConflicts: jest.fn(),
  getGanttData: jest.fn(),
  analyzeCalendarImpact: jest.fn(),
  rescheduleCalendarImpact: jest.fn(),
  batchSchedule: jest.fn(),
}));
const { pool } = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { ResponseHandler } = require('../../src/utils/responseHandler');
const SchedulingService = require('../../src/services/business/SchedulingService');
const controller = require('../../src/controllers/business/production/productionScheduleController');
const scope = { join: '', where: ' AND t.department_id = ?', params: [25] };

beforeEach(() => {
  jest.resetAllMocks();
  ScopeGuard.applyListScope.mockResolvedValue(scope);
  ScopeGuard.assertAccess.mockImplementation(async (_, __, ___, id) => Number(id) !== 99);
});

test('supplying another workshop task to the calculation endpoint rejects its snapshot', async () => {
  await controller.calculateSchedule(
    {
      body: { productId: 1, quantity: 1, startTime: '2026-11-03 08:00:00', taskId: 99 },
      user: { id: 7 },
    },
    {}
  );
  expect(SchedulingService.calculateSchedule).not.toHaveBeenCalled();
  expect(ResponseHandler.error).toHaveBeenCalledWith(
    {},
    expect.any(String),
    'ERROR',
    403,
    expect.objectContaining({ httpStatus: 403 })
  );
});

test.each(['getGanttData', 'analyzeCalendarImpact', 'checkConflicts'])(
  '%s always passes a server-controlled task scope to its read service',
  async (method) => {
    const req = { body: { manager: '其他车间' }, query: {}, user: { id: 7 } };
    await controller[method](req, {});
    expect(ScopeGuard.applyListScope).toHaveBeenCalledWith(
      req,
      'production_task',
      expect.objectContaining({ tableAlias: 't', accessMode: 'read' })
    );
    expect(SchedulingService[method]).toHaveBeenCalledWith(
      expect.any(Object),
      ...(method === 'getGanttData' ? [scope] : [null, scope])
    );
  }
);

test('calendar recalculation with omitted task IDs scopes generated candidates and checks locked tasks', async () => {
  const req = { body: { dates: ['2026-11-03'] }, user: { id: 7 } };
  await controller.recalculateCalendarImpact(req, {});
  expect(ScopeGuard.applyListScope).toHaveBeenCalledWith(
    req,
    'production_task',
    expect.objectContaining({ tableAlias: 't', accessMode: 'write' })
  );
  const options = SchedulingService.rescheduleCalendarImpact.mock.calls[0][2];
  expect(options.scope).toEqual(scope);
  await expect(options.assertTaskAccess(pool, 99)).rejects.toMatchObject({ httpStatus: 403 });
  expect(ScopeGuard.assertAccess).toHaveBeenCalledWith(pool, req, 'production_task', 99, {
    lock: true,
  });
});

test('top-level authorized IDs cannot hide another workshop in the effective group payload', async () => {
  const req = {
    body: {
      taskIds: [8],
      groups: [{ name: '其他车间', taskIds: [99] }],
      startTime: '2026-11-03 08:00:00',
    },
    user: { id: 7 },
  };
  await controller.batchSchedule(req, {});
  expect(SchedulingService.batchSchedule).not.toHaveBeenCalled();
  expect(ResponseHandler.error).toHaveBeenCalledWith(
    {},
    expect.any(String),
    'ERROR',
    403,
    expect.objectContaining({ httpStatus: 403 })
  );
});

test('the validated numeric ID is exactly the ID sent to the scheduling service', async () => {
  const req = { body: { taskIds: ['8e1'], startTime: '2026-11-03 08:00:00' }, user: { id: 7 } };
  await controller.batchSchedule(req, {});
  expect(ScopeGuard.assertAccess).toHaveBeenCalledWith(pool, req, 'production_task', 80, {});
  expect(SchedulingService.batchSchedule.mock.calls[0][0].taskIds).toEqual([80]);
});

test('scope resolution errors stop every scheduling read before the service runs', async () => {
  ScopeGuard.applyListScope.mockRejectedValue(new Error('scope unavailable'));
  for (const method of ['getGanttData', 'analyzeCalendarImpact', 'checkConflicts']) {
    await controller[method]({ body: {}, query: {}, user: { id: 7 } }, {});
    expect(SchedulingService[method]).not.toHaveBeenCalled();
  }
});
