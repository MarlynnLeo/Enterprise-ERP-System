const mockPoolConnection = {
  beginTransaction: jest.fn(async () => {}),
  commit: jest.fn(async () => {}),
  rollback: jest.fn(async () => {}),
  release: jest.fn(() => {}),
  query: jest.fn(),
  execute: jest.fn(),
};

jest.mock('../../src/config/db', () => ({
  pool: {
    getConnection: jest.fn(async () => mockPoolConnection),
    query: jest.fn(),
  },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/InventoryService', () => ({
  getMaterialLocation: jest.fn(),
  updateStock: jest.fn(async () => ({ success: true })),
}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({
  tryAutoLink: jest.fn(async () => {}),
}));
jest.mock('../../src/services/business/DomainEventService', () => ({
  enqueue: jest.fn(async () => 999),
  dispatchSoon: jest.fn(),
}));
jest.mock('../../src/services/business/CostAccountingService', () => ({}));
jest.mock('../../src/services/business/ProductionLaborService', () => ({}));
jest.mock('../../src/services/business/ProductionBatchTraceabilityService', () => ({}));
jest.mock('../../src/services/business/ProductionReturnService', () => ({}));
jest.mock('../../src/services/business/DLQService', () => ({ registerHandler: jest.fn() }));
jest.mock('../../src/services/business/AsyncTaskService', () => ({}));
jest.mock('../../src/services/business/ProductProcessExecutionService', () => ({
  finishIfReady: jest.fn(async () => ({ finished: false })),
}));
jest.mock('../../src/services/business/TaskLifecycleService', () => ({
  validateTaskTransition: jest.requireActual('../../src/services/business/TaskLifecycleService').validateTaskTransition,
  syncPlanStatus: jest.fn(async () => {}),
  promoteTaskToInspection: jest.fn(async () => ({ status: 'inspection' })),
  generateBatchNo: jest.fn(async () => 'BATCH-FINAL-1'),
}));
jest.mock('../../src/models/qualityInspection', () => ({
  createInspection: jest.fn(async () => ({ id: 501, inspection_no: 'FI-501' })),
}));
jest.mock('../../src/services/business/ProductionQualityInspectionService', () => ({
  resolveTemplateData: jest.fn(async () => ({ template: null, items: [] })),
  resolveAutoSamplingConfig: jest.fn(async () => ({ isFullInspection: true, sampleQuantity: 198 })),
}));
jest.mock('../../src/utils/userUtils', () => ({
  normalizeUserId: jest.fn((value) => Number(value) || null),
  firstValidUserId: jest.fn(() => 1),
  resolveActorLabel: jest.fn(async (_conn, fallback) => fallback || 'tester'),
  getRequestActorLabel: jest.fn((req) => req?.user?.realName || 'tester'),
}));

const BusinessError = require('../../src/utils/BusinessError');
const InventoryService = require('../../src/services/InventoryService');
const DomainEventService = require('../../src/services/business/DomainEventService');
const ProductProcessExecutionService = require('../../src/services/business/ProductProcessExecutionService');
const TaskLifecycleService = require('../../src/services/business/TaskLifecycleService');
const QualityInspection = require('../../src/models/qualityInspection');
const QualityIntegrationService = require('../../src/services/business/QualityIntegrationService');
const InboundTransactionService = require('../../src/services/business/InboundTransactionService');
const ProductionQualityHoldService = require('../../src/services/business/ProductionQualityHoldService');
const FinalInspectionService = require('../../src/services/business/FinalInspectionService');
const scrapRecordController = require('../../src/controllers/business/quality/scrapRecordController');

function createRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('QualityIntegrationService scrap inventory policy', () => {
  test.each(['first_article', 'process', 'final', 'incoming'])(
    'skips warehouse stock deduction for un-warehoused %s inspection scrap',
    async (inspectionType) => {
      const taskId = inspectionType === 'incoming' ? null : 41;
      const connection = {
        query: jest.fn(async (sql) => {
          if (sql.includes('FROM nonconforming_products ncp')) {
            return [[{ id: 10, inspection_id: 20, inspection_no: 'QC-20', inspection_type: inspectionType, reference_id: taskId, task_id: taskId }]];
          }
          if (sql.includes('FROM inventory_inbound')) return [[]];
          throw new Error(`Unexpected query: ${sql}`);
        }),
      };

      const result = await QualityIntegrationService.handleScrapInventory(
        { id: 1, scrap_no: 'SC-1', ncp_id: 10, material_code: 'P-1', quantity: 2, created_by: 'tester' },
        connection
      );

      expect(result).toEqual(
        expect.objectContaining({
          stockAdjusted: false,
          reason: 'unwarehoused_inspection_scrap',
          inspectionId: 20,
          inspectionType,
          taskId,
        })
      );
      expect(InventoryService.updateStock).not.toHaveBeenCalled();
    }
  );

  test('deducts warehouse stock when a completed defective_return inbound exists', async () => {
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM nonconforming_products ncp')) {
          return [[{ id: 10, inspection_id: 20, inspection_no: 'QC-20', inspection_type: 'final', reference_id: 41, task_id: 41 }]];
        }
        if (sql.includes('FROM inventory_inbound')) return [[{ id: 70, location_id: 7 }]];
        if (sql.includes('FROM materials')) return [[{ id: 300, location_id: 5, unit_id: 1 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
    };

    const result = await QualityIntegrationService.handleScrapInventory(
      { id: 1, scrap_no: 'SC-2', ncp_id: 10, material_code: 'P-1', quantity: 2, scrap_reason: '损坏', created_by: 'tester' },
      connection
    );

    expect(result).toEqual(
      expect.objectContaining({
        stockAdjusted: true,
        reason: 'warehoused_defective_scrap',
        locationId: 7,
        taskId: 41,
      })
    );
    expect(InventoryService.updateStock).toHaveBeenCalledWith(
      expect.objectContaining({
        materialId: 300,
        locationId: 7,
        quantity: -2,
        transactionType: 'scrap',
        referenceNo: 'SC-2',
      }),
      connection
    );
  });

  test('throws explicit 400 BusinessError for manual warehouse scrap without configured location', async () => {
    InventoryService.getMaterialLocation.mockResolvedValue(null);
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM materials')) return [[{ id: 300, location_id: null, unit_id: 1 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
    };

    await expect(
      QualityIntegrationService.handleScrapInventory(
        { id: 1, scrap_no: 'SC-3', ncp_id: null, material_code: 'P-1', quantity: 2 },
        connection
      )
    ).rejects.toMatchObject({ httpStatus: 400, errorCode: 'VALIDATION_ERROR' });
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
  });
});

describe('InboundTransactionService.syncProductionCompletionFromScrap', () => {
  test('closes warehousing task and plan when 198 warehoused + 2 scrapped equals 200', async () => {
    const task = { id: 41, plan_id: 9, code: 'TASK-41', status: 'warehousing', quantity: 200, product_id: 99 };
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM production_tasks')) return [[task]];
        if (sql.includes('SUM(items.quantity)')) return [[{ total_qty: 198 }]];
        if (sql.includes('FROM scrap_records')) return [[{ scrap_quantity: 2 }]];
        if (sql.includes('SELECT ii.inbound_no')) return [[{ inbound_no: 'IN-198' }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
      execute: jest.fn(async () => [{ affectedRows: 1 }]),
    };

    const result = await InboundTransactionService.syncProductionCompletionFromScrap(connection, 41);

    expect(result).toEqual({ taskCompleted: true, eventId: 999 });
    expect(connection.execute).toHaveBeenCalledWith(expect.stringContaining("status = 'completed'"), [41]);
    expect(TaskLifecycleService.syncPlanStatus).toHaveBeenCalledWith(9, connection);
    expect(DomainEventService.enqueue).toHaveBeenCalledWith(
      'PRODUCTION_TASK_COMPLETED',
      expect.objectContaining({ taskId: 41, taskCode: 'TASK-41', isFullComplete: true, inboundNo: 'IN-198' }),
      expect.objectContaining({ connection, aggregateId: 41 })
    );
  });

  test('attempts auto-promotion via finishIfReady when task still has remaining quantity after process scrap', async () => {
    const task = { id: 41, plan_id: 9, code: 'TASK-41', status: 'in_progress', quantity: 200, product_id: 99 };
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM production_tasks')) return [[task]];
        if (sql.includes('SUM(items.quantity)')) return [[{ total_qty: 0 }]];
        if (sql.includes('FROM scrap_records')) return [[{ scrap_quantity: 2 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
      execute: jest.fn(),
    };

    const result = await InboundTransactionService.syncProductionCompletionFromScrap(connection, 41);

    expect(result).toEqual({ taskCompleted: false, eventId: null });
    expect(ProductProcessExecutionService.finishIfReady).toHaveBeenCalledWith(connection, 41);
    expect(connection.execute).not.toHaveBeenCalled();
  });

  test('closes all-scrap task via promoteTaskToInspection without emitting PRODUCTION_TASK_COMPLETED', async () => {
    const task = { id: 41, plan_id: 9, code: 'TASK-41', status: 'in_progress', quantity: 2, product_id: 99 };
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM production_tasks')) return [[task]];
        if (sql.includes('SUM(items.quantity)')) return [[{ total_qty: 0 }]];
        if (sql.includes('FROM scrap_records')) return [[{ scrap_quantity: 2 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
      execute: jest.fn(async () => [{ affectedRows: 1 }]),
    };

    const result = await InboundTransactionService.syncProductionCompletionFromScrap(connection, 41);

    expect(TaskLifecycleService.promoteTaskToInspection).toHaveBeenCalledWith(
      connection,
      41,
      expect.objectContaining({ setCompletedQuantityToPlan: false, requireOpenInspectionClear: true })
    );
    expect(connection.execute).toHaveBeenCalledWith(expect.stringContaining("status = 'completed'"), [41]);
    expect(TaskLifecycleService.syncPlanStatus).toHaveBeenCalledWith(9, connection);
    expect(DomainEventService.enqueue).not.toHaveBeenCalled();
    expect(result).toEqual({ taskCompleted: true, eventId: null });
  });
});

describe('ProductionQualityHoldService process inspection release rules', () => {
  const processPartial = {
    id: 11,
    inspection_type: 'process',
    status: 'partial',
    quantity: 200,
    unqualified_quantity: 2,
  };

  test('keeps partial process inspection blocked when NCP is still processing or scrap is incomplete', async () => {
    const connection = {
      query: jest.fn(async () => [[
        {
          ncp_id: 50,
          source_inspection_id: 11,
          ncp_quantity: 2,
          ncp_handled_quantity: 0,
          ncp_disposition: 'scrap',
          ncp_concession_status: 'none',
          ncp_status: 'processing',
          rework_id: null,
          rework_status: null,
          rework_quantity: null,
          reinspection_id: null,
          reinspection_status: null,
          reinspection_quantity: null,
          reinspection_unqualified_quantity: null,
          scrap_id: 71,
          scrap_status: 'approved',
          scrap_quantity: 2,
        },
      ]]),
    };

    const closedIds = await ProductionQualityHoldService.getClosedTaskProcessInspectionIds(connection, [processPartial]);
    expect(closedIds.has(11)).toBe(false);

    const remaining = await ProductionQualityHoldService.filterOpenTaskInspections(connection, 41, [processPartial]);
    expect(remaining).toHaveLength(1);
  });

  test.each([
    [
      'completed scrap',
      {
        ncp_id: 50,
        source_inspection_id: 11,
        ncp_quantity: 2,
        ncp_handled_quantity: 2,
        ncp_disposition: 'scrap',
        ncp_concession_status: 'none',
        ncp_status: 'completed',
        scrap_id: 71,
        scrap_status: 'completed',
        scrap_quantity: 2,
      },
    ],
    [
      'completed rework + passed reinspection',
      {
        ncp_id: 51,
        source_inspection_id: 11,
        ncp_quantity: 2,
        ncp_handled_quantity: 2,
        ncp_disposition: 'rework',
        ncp_concession_status: 'none',
        ncp_status: 'completed',
        rework_id: 81,
        rework_status: 'completed',
        rework_quantity: 2,
        reinspection_id: 91,
        reinspection_status: 'passed',
        reinspection_quantity: 2,
        reinspection_unqualified_quantity: 0,
      },
    ],
    [
      'approved use_as_is concession',
      {
        ncp_id: 52,
        source_inspection_id: 11,
        ncp_quantity: 2,
        ncp_handled_quantity: 2,
        ncp_disposition: 'use_as_is',
        ncp_concession_status: 'approved',
        ncp_status: 'completed',
      },
    ],
  ])('releases partial process inspection after %s closes full defective quantity', async (_label, row) => {
    const connection = { query: jest.fn(async () => [[row]]) };
    const remaining = await ProductionQualityHoldService.filterOpenTaskInspections(connection, 41, [
      processPartial,
      { id: 12, inspection_type: 'process', status: 'in_progress', quantity: 50, unqualified_quantity: 0 },
    ]);
    expect(remaining.map((r) => r.id)).toEqual([12]);
  });
});

describe('FinalInspectionService.ensureForTask', () => {
  test('reduces final inspection target quantity by completed task scrap (200 - 2 = 198)', async () => {
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM quality_inspections')) return [[]];
        if (sql.includes('FROM production_tasks pt')) {
          return [[{ id: 41, code: 'TASK-41', product_id: 99, quantity: 200, unit_id: 1, unit_name: '个' }]];
        }
        if (sql.includes('FROM scrap_records sr')) return [[{ scrap_quantity: 2 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
    };

    await FinalInspectionService.ensureForTask(connection, 41);

    expect(QualityInspection.createInspection).toHaveBeenCalledWith(
      expect.objectContaining({ reference_id: 41, quantity: 198 }),
      connection
    );
  });

  test('skips final inspection creation when entire task quantity has been scrapped', async () => {
    const connection = {
      query: jest.fn(async (sql) => {
        if (sql.includes('FROM quality_inspections')) return [[]];
        if (sql.includes('FROM production_tasks pt')) {
          return [[{ id: 41, code: 'TASK-41', product_id: 99, quantity: 200, unit_id: 1, unit_name: '个' }]];
        }
        if (sql.includes('FROM scrap_records sr')) return [[{ scrap_quantity: 200 }]];
        throw new Error(`Unexpected query: ${sql}`);
      }),
    };

    const result = await FinalInspectionService.ensureForTask(connection, 41);
    expect(result).toEqual({ created: false, inspectionId: null, reason: 'all_scrapped' });
    expect(QualityInspection.createInspection).not.toHaveBeenCalled();
  });
});

describe('scrapRecordController completion & status error propagation', () => {
  beforeEach(() => {
    mockPoolConnection.query.mockReset();
    mockPoolConnection.execute.mockReset();
    mockPoolConnection.beginTransaction.mockClear();
    mockPoolConnection.commit.mockClear();
    mockPoolConnection.rollback.mockClear();
    mockPoolConnection.release.mockClear();
  });

  test('completeScrap preserves existing scrap_cost, skips good-stock deduction for NCP, closes task, and dispatches event', async () => {
    const record = {
      id: 7,
      scrap_no: 'SC-7',
      ncp_id: 10,
      material_code: 'P-1',
      quantity: 2,
      scrap_cost: 128.5,
      status: 'approved',
      created_by: 'tester',
    };
    const task = { id: 41, plan_id: 9, code: 'TASK-41', status: 'warehousing', quantity: 200, product_id: 99 };
    mockPoolConnection.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM scrap_records WHERE id = ? FOR UPDATE')) return [[record]];
      if (sql.includes('FROM nonconforming_products ncp')) {
        return [[{ id: 10, inspection_id: 20, inspection_no: 'FI-20', inspection_type: 'final', reference_id: 41, task_id: 41 }]];
      }
      if (sql.includes('SUM(items.quantity)')) return [[{ total_qty: 198 }]];
      if (sql.includes('SELECT ii.inbound_no')) return [[{ inbound_no: 'IN-198' }]];
      if (sql.includes('FROM inventory_inbound')) return [[]];
      if (sql.includes('FROM production_tasks')) return [[task]];
      if (sql.includes('FROM scrap_records')) return [[{ scrap_quantity: 2 }]];
      if (sql.includes('UPDATE scrap_records') || sql.includes('INSERT INTO quality_costs')) return [{ affectedRows: 1 }];
      throw new Error(`Unexpected query: ${sql}`);
    });
    mockPoolConnection.execute.mockResolvedValue([{ affectedRows: 1 }]);

    const res = createRes();
    await scrapRecordController.completeScrap({ params: { id: '7' }, body: {} }, res);
    await new Promise((resolve) => setImmediate(resolve));

    expect(res.status).toHaveBeenCalledWith(200);
    expect(mockPoolConnection.query).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE scrap_records'),
      [128.5, 7]
    );
    expect(InventoryService.updateStock).not.toHaveBeenCalled();
    expect(mockPoolConnection.commit).toHaveBeenCalledTimes(1);
    expect(DomainEventService.dispatchSoon).toHaveBeenCalledWith(999);
  });

  test('updateStatus propagates BusinessError HTTP 400 cleanly on failed stock deduction', async () => {
    const record = {
      id: 8,
      scrap_no: 'SC-8',
      ncp_id: null,
      material_code: 'M-8',
      quantity: 2,
      scrap_cost: 10,
      status: 'approved',
      created_by: 'tester',
    };
    mockPoolConnection.query.mockImplementation(async (sql) => {
      if (sql.includes('FROM scrap_records WHERE id = ? FOR UPDATE')) return [[record]];
      if (sql.includes('UPDATE scrap_records')) return [{ affectedRows: 1 }];
      if (sql.includes('FROM materials')) return [[{ id: 301, location_id: 1, unit_id: 1 }]];
      throw new Error(`Unexpected query: ${sql}`);
    });
    InventoryService.getMaterialLocation.mockResolvedValueOnce(1);
    InventoryService.updateStock.mockRejectedValueOnce(
      new BusinessError('可用库存不足，当前仅剩 0', null, 'INSUFFICIENT_STOCK', 400)
    );

    const res = createRes();
    await scrapRecordController.updateStatus({ params: { id: '8' }, body: { status: 'completed' } }, res);

    expect(mockPoolConnection.rollback).toHaveBeenCalledTimes(1);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({ success: false, message: '可用库存不足，当前仅剩 0' })
    );
  });
});
