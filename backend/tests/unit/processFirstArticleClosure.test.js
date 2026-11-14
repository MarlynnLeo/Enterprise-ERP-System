jest.mock('../../src/config/db', () => ({
  pool: { getConnection: jest.fn() },
  query: jest.fn(),
  execute: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const db = require('../../src/config/db');
const {
  resolveAutoSamplingConfig,
} = require('../../src/services/business/ProductionQualityInspectionService');
const ProductionQualityHoldService = require('../../src/services/business/ProductionQualityHoldService');
const TaskLifecycleService = require('../../src/services/business/TaskLifecycleService');
const ProductProcessExecutionService = require('../../src/services/business/ProductProcessExecutionService');
const ProductionProcessService = require('../../src/services/business/ProductionProcessService');
const QualityInspection = require('../../src/models/qualityInspection');
const InspectionClosureService = require('../../src/services/quality/InspectionClosureService');
const InspectionSamplingService = require('../../src/services/quality/InspectionSamplingService');
const firstArticleController = require('../../src/controllers/business/quality/firstArticleController');
const outboundStatusController = require('../../src/controllers/business/inventory/outbound/outboundStatusController');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const InspectionLockService = require('../../src/services/quality/InspectionLockService');

describe('production -> process -> intermediate inspection -> final promotion closure', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('resolveAutoSamplingConfig defaults non-AQL inspections to full inspection', async () => {
    const connection = { query: jest.fn() };
    const result = await resolveAutoSamplingConfig(connection, 5, { is_aql: 0 });
    expect(result).toEqual({
      is_full_inspection: true,
      is_aql: false,
    });
    expect(connection.query).not.toHaveBeenCalled();
  });

  test('resolveAutoSamplingConfig pre-populates unique matching AQL standard', async () => {
    const connection = {
      query: jest.fn().mockResolvedValueOnce([[{ id: 99 }], []]),
    };
    const result = await resolveAutoSamplingConfig(connection, 50, {
      is_aql: 1,
      aql_level: 1.5,
    });
    expect(result).toEqual({
      is_full_inspection: false,
      is_aql: true,
      aql_level: 1.5,
      aql_standard_id: 99,
    });
  });

  test('TaskLifecycleService.promoteTaskToInspection sets progress=100 when completed_quantity reaches plan quantity', async () => {
    const queries = [];
    const connection = {
      query: jest.fn(async (sql, params) => {
        queries.push({ sql, params });
        if (/FROM production_tasks\s+WHERE id = \?/i.test(sql)) {
          return [[{
            id: 101,
            code: 'SC2026001',
            plan_id: 11,
            product_id: 22,
            status: 'in_progress',
            quantity: 10,
            completed_quantity: 10,
          }]];
        }
        if (/SELECT batch_no FROM quality_inspections/i.test(sql)) {
          return [[]];
        }
        if (/FROM information_schema\.columns/i.test(sql)) {
          return [[{ count: 1 }]];
        }
        if (/SELECT id, status, inspection_no\s+FROM quality_inspections/i.test(sql)) {
          return [[{ id: 500, inspection_no: 'FI-500', status: 'pending' }]];
        }
        if (/SUM\(CASE WHEN status/i.test(sql)) {
          return [[{
            total: 1,
            in_progress_count: 0,
            inspection_count: 1,
            warehousing_count: 0,
            completed_count: 0,
            cancelled_count: 0,
          }]];
        }
        if (/SELECT status FROM production_plans/i.test(sql)) {
          return [[{ status: 'in_progress' }]];
        }
        return [{ affectedRows: 1 }];
      }),
    };

    const result = await TaskLifecycleService.promoteTaskToInspection(connection, 101, {
      requireOpenInspectionClear: false,
      setCompletedQuantityToPlan: false,
    });

    expect(result.promoted).toBe(true);
    const updateCall = queries.find((q) => /UPDATE production_tasks SET/i.test(q.sql));
    expect(updateCall).toBeDefined();
    expect(updateCall.sql).toContain('progress = 100');
  });

  test('ProductionQualityHoldService.findOpenTaskInspectionsMap returns unclosed inspections and omits passed/conditional-released', async () => {
    const connection = {
      query: jest.fn(async (sql) => {
        if (/FROM quality_inspections/i.test(sql)) {
          return [[
            {
              id: 1,
              task_id: 70,
              reference_id: 70,
              inspection_no: 'FA-1',
              inspection_type: 'first_article',
              status: 'partial',
              first_article_result: 'conditional',
              production_can_continue: 1,
              inspector_id: 5,
              actual_date: '2026-11-14',
              note: '条件放行',
              quantity: 1,
              unqualified_quantity: 0,
            },
            {
              id: 2,
              task_id: 70,
              reference_id: 70,
              inspection_no: 'PI-2',
              inspection_type: 'process',
              status: 'pending',
              first_article_result: null,
              production_can_continue: null,
              inspector_id: null,
              actual_date: null,
              note: null,
              quantity: 5,
              unqualified_quantity: 0,
            },
            {
              id: 3,
              task_id: 71,
              reference_id: 71,
              inspection_no: 'FA-3',
              inspection_type: 'first_article',
              status: 'pending',
              first_article_result: 'pending',
              production_can_continue: null,
              inspector_id: null,
              actual_date: null,
              note: null,
              quantity: 1,
              unqualified_quantity: 0,
            },
          ]];
        }
        if (/FROM nonconforming_products/i.test(sql)) {
          return [[]];
        }
        return [[]];
      }),
    };

    const map = await ProductionQualityHoldService.findOpenTaskInspectionsMap(connection, [70, 71]);
    expect(map.get(70).map((item) => item.id)).toEqual([2]);
    expect(map.get(71).map((item) => item.id)).toEqual([3]);
  });

  test('firstArticleController.updateFirstArticleResult triggers ProductProcessExecutionService.finishIfReady on pass and conditional release', async () => {
    const queryFn = jest.fn(async (sql) => {
      if (/FROM production_tasks/i.test(sql)) {
        return [[{ id: 42, status: 'in_progress', pause_reason: null, code: 'SC-42' }]];
      }
      if (/FROM quality_inspections/i.test(sql)) {
        return [[{
          id: 9,
          inspection_no: 'FA-9',
          inspection_type: 'first_article',
          task_id: 42,
          reference_id: 42,
          status: 'pending',
          quantity: 1,
        }]];
      }
      if (/FROM nonconforming_products/i.test(sql)) {
        return [[]];
      }
      return [{ affectedRows: 1 }];
    });
    const mockConnection = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      query: queryFn,
      execute: queryFn,
    };

    jest.spyOn(db.pool, 'getConnection').mockResolvedValue(mockConnection);
    jest.spyOn(ScopeGuard, 'denyUnlessAccess').mockResolvedValue(true);
    jest.spyOn(QualityInspection, '_getStoredInspectionItems').mockResolvedValue([]);
    jest.spyOn(QualityInspection, '_validateTerminalStatusAgainstItems').mockImplementation(() => {});
    jest.spyOn(InspectionClosureService, 'closeIfTerminal').mockResolvedValue({});
    jest.spyOn(InspectionSamplingService, 'shouldRefresh').mockReturnValue(false);
    jest.spyOn(InspectionSamplingService, 'assertReadyForCompletion').mockImplementation(() => {});
    const finishSpy = jest
      .spyOn(ProductProcessExecutionService, 'finishIfReady')
      .mockResolvedValueOnce({ promoted: true, taskStatus: 'inspection' })
      .mockResolvedValueOnce({ promoted: false, taskStatus: 'in_progress' });

    const resPass = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    await firstArticleController.updateFirstArticleResult(
      {
        params: { id: 9 },
        user: { id: 8, realName: '检验员' },
        body: { firstArticleResult: 'passed', qualifiedQuantity: 1, unqualifiedQuantity: 0 },
      },
      resPass
    );
    expect(resPass.status).toHaveBeenCalledWith(200);
    expect(finishSpy).toHaveBeenCalledTimes(1);
    expect(resPass.json.mock.calls[0][0].data).toMatchObject({
      promoted: true,
      taskStatus: 'inspection',
    });

    const resCond = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    await firstArticleController.updateFirstArticleResult(
      {
        params: { id: 9 },
        user: { id: 8, realName: '检验员' },
        body: {
          firstArticleResult: 'conditional',
          productionCanContinue: true,
          qualifiedQuantity: 1,
          unqualifiedQuantity: 0,
          note: '临时让步放行',
        },
      },
      resCond
    );
    expect(resCond.status).toHaveBeenCalledWith(200);
    expect(finishSpy).toHaveBeenCalledTimes(2);
  });

  test('qualityInspection.updateInspection calls finishIfReady for partial+production_can_continue first_article and passed process inspection', async () => {
    const finishSpy = jest
      .spyOn(ProductProcessExecutionService, 'finishIfReady')
      .mockResolvedValue({ promoted: true });
    jest.spyOn(InspectionSamplingService, 'shouldRefresh').mockReturnValue(false);
    jest.spyOn(InspectionSamplingService, 'assertReadyForCompletion').mockImplementation(() => {});
    jest.spyOn(InspectionClosureService, 'isTerminalStatus').mockReturnValue(false);
    jest.spyOn(QualityInspection, '_validateTerminalStatusAgainstItems').mockImplementation(() => {});

    const buildConnection = (row) => {
      const fn = jest.fn(async (sql) => {
        if (/SELECT qi\.\* FROM quality_inspections qi/i.test(sql)) {
          return [[row]];
        }
        if (/FROM quality_inspection_items/i.test(sql)) return [[]];
        return [{ affectedRows: 1 }];
      });
      return {
        beginTransaction: jest.fn(),
        commit: jest.fn(),
        rollback: jest.fn(),
        release: jest.fn(),
        execute: fn,
        query: fn,
      };
    };

    const conn1 = buildConnection({
      id: 21,
      inspection_type: 'first_article',
      task_id: 300,
      reference_id: 300,
      status: 'pending',
      production_can_continue: 0,
      quantity: 1,
    });
    const conn2 = buildConnection({
      id: 22,
      inspection_type: 'process',
      task_id: 301,
      reference_id: 301,
      status: 'in_progress',
      quantity: 5,
    });
    jest.spyOn(db.pool, 'getConnection').mockResolvedValueOnce(conn1).mockResolvedValueOnce(conn2);
    jest.spyOn(InspectionLockService, 'getForUpdate')
      .mockResolvedValueOnce({
        id: 21,
        inspection_type: 'first_article',
        task_id: 300,
        reference_id: 300,
        status: 'pending',
        production_can_continue: 0,
        quantity: 1,
      })
      .mockResolvedValueOnce({
        id: 22,
        inspection_type: 'process',
        task_id: 301,
        reference_id: 301,
        status: 'in_progress',
        quantity: 5,
      });
    jest.spyOn(QualityInspection, 'getInspectionById').mockResolvedValue({ id: 21, status: 'partial' });

    await QualityInspection.updateInspection(21, {
      status: 'passed',
      qualified_quantity: 1,
      unqualified_quantity: 0,
    });
    expect(finishSpy).toHaveBeenCalledWith(conn1, 300);

    await QualityInspection.updateInspection(22, {
      status: 'passed',
      qualified_quantity: 5,
      unqualified_quantity: 0,
    });
    expect(finishSpy).toHaveBeenCalledWith(conn2, 301);
  });

  test('outboundStatusController.updateOutboundStatus picks up allocated plan tasks and initializes production processes', async () => {
    const executedSql = [];
    const fn = jest.fn(async (sql) => {
      executedSql.push(sql);
      if (/SELECT outbound_no, status, reference_id, reference_type/i.test(sql)) {
        return [[{
          outbound_no: 'OUT-88',
          status: 'confirmed',
          reference_id: 55,
          reference_type: 'production_plan',
          production_task_id: null,
          source_task_ids: null,
          issue_reason: null,
          is_excess: 0,
        }]];
      }
      if (/FROM production_plans WHERE id = \?/i.test(sql)) {
        return [[{ id: 55, status: 'preparing', created_by: 1, department_id: 1 }]];
      }
      if (/SELECT id FROM production_tasks WHERE plan_id = \?/i.test(sql)) {
        return [[{ id: 901 }]];
      }
      if (/SELECT id, status FROM production_tasks WHERE plan_id = \?/i.test(sql)) {
        return [[{ id: 901, status: 'allocated' }]];
      }
      if (/SELECT COUNT\(\*\) as count FROM outbound_order_items/i.test(sql)) {
        return [[{ count: 1 }]];
      }
      if (/SELECT id, warehouse_id, outbound_no, status/i.test(sql)) {
        return [[{ id: 88, warehouse_id: 1, outbound_no: 'OUT-88', status: 'confirmed', reference_id: 55, reference_type: 'production_plan' }]];
      }
      if (/SELECT id, material_id, quantity, actual_quantity, location_id, unit_price, batch_no/i.test(sql)) {
        return [[{ id: 1, material_id: 201, quantity: 2, actual_quantity: 2, location_id: 3, unit_price: 10, batch_no: 'B1' }]];
      }
      if (/FROM materials WHERE id IN/i.test(sql)) {
        return [[{ id: 201, name: '原料A', unit: '个' }]];
      }
      if (/FROM inventory WHERE material_id IN/i.test(sql)) {
        return [[{ id: 10, material_id: 201, warehouse_id: 1, location_id: 3, quantity: 100, available_quantity: 100, batch_no: 'B1', updated_at: null }]];
      }
      if (/FROM outbound_order_items ooi/i.test(sql)) {
        return [[{ material_id: 201, quantity: 2, actual_quantity: 2, unit_price: 10, unit_cost: 10 }]];
      }
      if (/FROM stock_records WHERE reference_id/i.test(sql)) {
        return [[]];
      }
      if (/SELECT COUNT\(\*\) as count FROM finance_journal_entries/i.test(sql)) {
        return [[{ count: 0 }]];
      }
      return [{ affectedRows: 1 }];
    });
    const mockConnection = {
      beginTransaction: jest.fn(),
      commit: jest.fn(),
      rollback: jest.fn(),
      release: jest.fn(),
      execute: fn,
      query: fn,
    };

    jest.spyOn(db.pool, 'getConnection').mockResolvedValue(mockConnection);
    jest.spyOn(ScopeGuard, 'denyUnlessAccess').mockResolvedValue(true);
    jest.spyOn(ScopeGuard, 'assertAccess').mockResolvedValue(true);
    jest.spyOn(ScopeGuard, 'assertAllAccess').mockResolvedValue(true);
    const createProcSpy = jest
      .spyOn(ProductionProcessService, 'createProductionProcessIfNeeded')
      .mockResolvedValue({ created: true, processCount: 2 });

    const res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    await outboundStatusController.updateOutboundStatus(
      {
        params: { id: 88 },
        user: { id: 1, username: 'admin' },
        body: { newStatus: 'completed' },
      },
      res
    );

    const planTaskQuery = executedSql.find((sql) =>
      /SELECT id, status FROM production_tasks WHERE plan_id = \?/i.test(sql)
    );
    expect(planTaskQuery).toBeDefined();
    expect(planTaskQuery).toContain("status IN ('pending', 'allocated', 'preparing')");
    expect(planTaskQuery).toContain('deleted_at IS NULL');
    expect(createProcSpy).toHaveBeenCalledWith(
      mockConnection,
      901,
      expect.any(String),
      expect.any(String)
    );
  });
});
