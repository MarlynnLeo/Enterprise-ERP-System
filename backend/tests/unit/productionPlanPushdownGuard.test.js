const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const constants = require('../../src/constants/systemConstants');
const businessConfig = require('../../src/config/businessConfig');
const productionFields = require('../../src/utils/production/productionFieldMap');

const response = {
  success(res, data, message, status = 200) {
    Object.assign(res, { status, data, message });
  },
  error(res, message, code, status = 500) {
    Object.assign(res, { status, message, code });
  },
  forbidden(res, message) {
    Object.assign(res, { status: 403, message, code: 'FORBIDDEN' });
  },
};

// Run the actual controller and repository while keeping every connection in
// this fixture. Unexercised services cannot initialize the application's DB.
function load(file, replacements = {}) {
  const module = { exports: {} };
  const source = fs.readFileSync(path.resolve(__dirname, '../../src', file), 'utf8');
  const requireDependency = (name) => {
    for (const [suffix, value] of Object.entries(replacements)) {
      if (name.endsWith(suffix)) return value;
    }
    if (name.endsWith('/responseHandler')) return { ResponseHandler: response };
    if (name.endsWith('/systemConstants')) return constants;
    if (name.endsWith('/businessConfig')) return businessConfig;
    if (name.endsWith('/productionFieldMap')) return productionFields;
    if (name.endsWith('/logger')) return { logger: { info() {}, error() {} } };
    if (name.endsWith('/errorHandler')) {
      return { handleError: (res, error) => response.error(res, error.message, 'UNEXPECTED', 500) };
    }
    if (name.endsWith('/db')) throw new Error('Unmocked database import');
    return {};
  };
  vm.runInNewContext(`(function(require,module,exports){${source}\n})`, { Date })(
    requireDependency,
    module,
    module.exports
  );
  return module.exports;
}

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

function fixture(status = 'draft', options = {}) {
  const plan = options.missing
    ? null
    : {
        id: 11,
        code: 'PLAN-11',
        product_id: 91,
        quantity: 10,
        pushed_quantity: 3,
        status,
      };
  const tasks = [];
  const lockReached = deferred();
  let savedPlan;
  let savedTaskCount;
  let planWritten = false;
  const connection = {
    beginTransaction: jest.fn(async () => {
      savedPlan = plan && { ...plan };
      savedTaskCount = tasks.length;
      planWritten = false;
    }),
    commit: jest.fn(async () => {}),
    rollback: jest.fn(async () => {
      if (plan && planWritten) Object.assign(plan, savedPlan);
      tasks.splice(savedTaskCount);
    }),
    release: jest.fn(),
    query: jest.fn(async (sql, params) => {
      if (/FROM production_plans[\s\S]*FOR UPDATE/.test(sql)) {
        expect(connection.beginTransaction).toHaveBeenCalled();
        expect(sql).toContain('status');
        expect(sql).toContain('deleted_at IS NULL');
        expect(params).toEqual([11]);
        lockReached.resolve();
        await options.waitForPlanLock;
        return [plan ? [{ ...plan }] : []];
      }
      if (/SELECT cost_center_id/.test(sql)) return [[{ cost_center_id: 18 }]];
      if (/INSERT INTO production_tasks/.test(sql)) {
        const task = {
          id: 101 + tasks.length,
          planId: params[1],
          productId: params[2],
          quantity: params[3],
        };
        tasks.push(task);
        return [{ insertId: task.id }];
      }
      if (/SET pushed_quantity = COALESCE\(pushed_quantity, 0\) \+ \?/.test(sql)) {
        planWritten = true;
        plan.pushed_quantity += params[0];
        return [{ affectedRows: 1 }];
      }
      if (/SELECT code FROM production_plans/.test(sql)) return [[{ code: plan.code }]];
      if (/SELECT status FROM production_plans/.test(sql)) return [[{ status: plan.status }]];
      if (/UPDATE production_plans SET status = "allocated"/.test(sql)) {
        planWritten = true;
        plan.status = 'allocated';
        return [{ affectedRows: 1 }];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    }),
  };
  const repository = load('repositories/TaskRepository.js', { '/db': { pool: {} } });
  const scope = {
    assertAccess: jest.fn(async () => options.authorized !== false),
    ensureAccess: jest.fn(async (_conn, _req, policyKey, resourceId) => {
      if (policyKey === 'production_task' && options.taskAuthorized === false) {
        const err = new Error('无权创建或归属到目标生产车间');
        err.httpStatus = 403;
        err.errorCode = 'FORBIDDEN';
        throw err;
      }
      return resourceId;
    }),
  };
  const initialize = jest.fn(async () => ({ templateId: null }));
  const chain = jest.fn(async () => {});
  const syncDates = jest.fn(async () => {});
  const controller = load('controllers/business/production/taskController.js', {
    '/db': { pool: { getConnection: async () => connection } },
    '/TaskRepository': repository,
    '/ScopeGuard': scope,
    '/codeGenerator': { CodeGenerators: { generateTaskCode: async () => 'TASK-101' } },
    '/authContext': { getAuthenticatedUserId: (req) => req.user.id },
    '/ProductProcessTaskService': { initializeTask: initialize },
    '/DocumentChainService': { linkProductionPlanToTask: chain },
    '/SchedulingService': { _syncScheduledPlanDates: syncDates },
  });
  const create = async (body = {}) => {
    const res = {};
    await controller.createProductionTask(
      {
        body: { planId: 11, productId: 91, quantity: 4, manager: '装配组', ...body },
        user: { id: 7 },
      },
      res
    );
    return res;
  };
  return { plan, tasks, connection, scope, initialize, chain, syncDates, create, lockReached };
}

describe('production task creation from a locked plan', () => {
  test.each([
    'completed',
    'cancelled',
    'inspection',
    'warehousing',
    'paused',
    'unknown',
    undefined,
    null,
  ])('rejects a %s plan without creating a task or changing pushed quantity', async (status) => {
    const f = fixture('draft');
    f.plan.status = status;
    const result = await f.create({ status: 'draft' });
    expect(result).toMatchObject({ status: 400, code: 'INVALID_STATE_TRANSITION' });
    expect(f.tasks).toEqual([]);
    expect(f.plan.pushed_quantity).toBe(3);
    expect(f.initialize).not.toHaveBeenCalled();
    expect(f.chain).not.toHaveBeenCalled();
    expect(f.connection.rollback).toHaveBeenCalledTimes(1);
    expect(f.connection.commit).not.toHaveBeenCalled();
    expect(f.connection.release).toHaveBeenCalledTimes(1);
  });

  test.each([
    'draft',
    'allocated',
    'material_issuing',
    'preparing',
    'material_issued',
    'in_progress',
  ])(
    'allows remaining quantity from a %s plan and commits the task and document chain',
    async (status) => {
      const f = fixture(status);
      expect(await f.create()).toMatchObject({
        status: 201,
        data: { id: 101, pushed_quantity: 7 },
      });
      expect(f.tasks).toEqual([{ id: 101, planId: 11, productId: 91, quantity: 4 }]);
      expect(f.plan.pushed_quantity).toBe(7);
      expect(f.plan.status).toBe(status === 'draft' ? 'allocated' : status);
      expect(f.chain).toHaveBeenCalledTimes(1);
      expect(f.syncDates).toHaveBeenCalledWith(f.connection, [101]);
      expect(f.connection.rollback).not.toHaveBeenCalled();
      expect(f.connection.commit).toHaveBeenCalledTimes(1);
      expect(f.connection.release).toHaveBeenCalledTimes(1);
    }
  );

  test('a cancellation committed while waiting for the plan lock blocks the pending push-down', async () => {
    const lock = deferred();
    const f = fixture('draft', { waitForPlanLock: lock.promise });
    const pending = f.create();
    await f.lockReached.promise;
    f.plan.status = 'cancelled';
    lock.resolve();
    expect(await pending).toMatchObject({ status: 400, code: 'INVALID_STATE_TRANSITION' });
    expect(f.tasks).toEqual([]);
    expect(f.plan.status).toBe('cancelled');
    expect(f.connection.commit).not.toHaveBeenCalled();
    expect(f.connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('an allowed plan still rejects a different product before any task or document-chain write', async () => {
    const f = fixture();
    expect(await f.create({ productId: 92 })).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(f.tasks).toEqual([]);
    expect(f.plan.pushed_quantity).toBe(3);
    expect(f.chain).not.toHaveBeenCalled();
  });

  test('an allowed plan still rejects quantities exceeding the current locked remainder', async () => {
    const f = fixture();
    expect(await f.create({ quantity: 8 })).toMatchObject({
      status: 400,
      code: 'EXCEEDED_QUANTITY',
    });
    expect(f.tasks).toEqual([]);
    expect(f.plan.pushed_quantity).toBe(3);
    expect(f.connection.commit).not.toHaveBeenCalled();
  });

  test('a second request cannot exceed quantity already pushed by a prior committed request', async () => {
    const f = fixture();
    expect(await f.create()).toMatchObject({ status: 201 });
    expect(await f.create()).toMatchObject({ status: 400, code: 'EXCEEDED_QUANTITY' });
    expect(f.tasks).toHaveLength(1);
    expect(f.plan.pushed_quantity).toBe(7);
    expect(f.connection.commit).toHaveBeenCalledTimes(1);
    expect(f.connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('scope denial and a missing plan cannot bypass the plan status guard', async () => {
    const denied = fixture('draft', { authorized: false });
    expect(await denied.create()).toMatchObject({ status: 403 });
    expect(denied.connection.query).not.toHaveBeenCalled();
    expect(denied.tasks).toEqual([]);
    const missing = fixture('draft', { missing: true });
    expect(await missing.create()).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect(missing.tasks).toEqual([]);
    expect(missing.connection.rollback).toHaveBeenCalledTimes(1);
  });

  test('manual task creation without a plan remains available', async () => {
    const f = fixture('cancelled');
    expect(await f.create({ planId: null })).toMatchObject({ status: 201 });
    expect(f.tasks).toEqual([{ id: 101, planId: null, productId: 91, quantity: 4 }]);
    expect(f.scope.assertAccess).not.toHaveBeenCalled();
    expect(f.plan.pushed_quantity).toBe(3);
    expect(f.chain).not.toHaveBeenCalled();
    expect(f.connection.commit).toHaveBeenCalledTimes(1);
  });
});
