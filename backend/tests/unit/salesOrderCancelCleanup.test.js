/* global beforeEach, describe, expect, jest, test */
'use strict';

const mockConnection = {
  beginTransaction: jest.fn(),
  query: jest.fn(),
  execute: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
  release: jest.fn(),
};

jest.mock('../../src/config/db', () => ({
  query: jest.fn(),
  pool: {
    getConnection: jest.fn(async () => mockConnection),
    query: jest.fn(),
    execute: jest.fn(),
  },
}));

jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(async () => true),
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
}));

jest.mock('../../src/services/InventoryReservationService', () => ({
  getAvailableStock: jest.fn(async () => 0),
  reserveInventoryForOrder: jest.fn(),
  releaseInventoryReservation: jest.fn(async () => ({ releasedCount: 0 })),
}));

jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));

jest.mock('../../src/utils/softDelete', () => ({
  softDelete: jest.fn(async () => 1),
}));

jest.mock('../../src/services/business/PackingListService', () => ({}));
jest.mock('../../src/services/business/DocumentLinkService', () => ({ createLink: jest.fn() }));
jest.mock('../../src/repositories/TaskRepository', () => ({
  resolveProductionGroup: jest.fn(async () => ({ departmentId: 1 })),
}));
jest.mock('../../src/utils/codeGenerator', () => ({
  CodeGenerators: {
    generatePlanCode: jest.fn(),
    generatePurchaseRequisitionCode: jest.fn(),
  },
}));
jest.mock('../../src/services/business/SalesReturnEligibilityService', () => ({
  validationError: (message) => new Error(message),
}));
jest.mock('../../src/services/business/SalesOutboundValuationService', () => ({}));

const InventoryReservationService = require('../../src/services/InventoryReservationService');
const salesOrderController = require('../../src/controllers/business/sales/salesOrderController');
const {
  generateProductionAndPurchasePlans,
} = require('../../src/controllers/business/sales/salesPackingController');
const {
  containsExactOrderNo,
  revokeGeneratedDocumentsForSalesOrder,
} = require('../../src/utils/sales/salesOrderFollowUpCleanup');

function createRes() {
  const res = {
    statusCode: 200,
    payload: null,
    status: jest.fn((code) => {
      res.statusCode = code;
      return res;
    }),
    json: jest.fn((body) => {
      res.payload = body;
      return res;
    }),
  };
  return res;
}

function createMockStore(initial = {}) {
  const state = {
    order: initial.order || {
      id: 14536,
      order_no: 'SO261201003',
      status: 'in_production',
      created_by: 24,
      deleted_at: null,
      is_locked: 0,
    },
    links: initial.links || [],
    plans: initial.plans || [],
    tasks: initial.tasks || [],
    requisitions: initial.requisitions || [],
    planLogs: [],
    outbounds: initial.outbounds || [],
    arInvoices: initial.arInvoices || [],
  };

  const execute = jest.fn(async (sql, params = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();

    if (normalized.startsWith('SELECT status, order_no, created_by FROM sales_orders')) {
      return state.order && !state.order.deleted_at ? [[state.order]] : [[]];
    }
    if (normalized.startsWith('SELECT order_no, contract_code, status FROM sales_orders')) {
      return state.order && !state.order.deleted_at ? [[state.order]] : [[]];
    }
    if (normalized.startsWith('UPDATE sales_orders SET status = ?')) {
      state.order.status = params[0];
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('UPDATE sales_orders SET is_locked = FALSE')) {
      state.order.is_locked = 0;
      return [{ affectedRows: 1 }];
    }
    if (normalized.includes('FROM sales_orders WHERE id = ? AND deleted_at IS NULL')) {
      return [[state.order]];
    }
    if (normalized.includes('FROM sales_outbound sob')) {
      return [[{ cnt: state.outbounds.length }]];
    }
    if (normalized.includes('FROM ar_invoices')) {
      return [[{ cnt: state.arInvoices.length }]];
    }
    if (normalized.includes('FROM document_links')) {
      return [
        state.links
          .filter(
            (l) =>
              l.source_type === params[0] &&
              Number(l.source_id) === Number(params[1]) &&
              [params[2], params[3]].includes(l.target_type)
          )
          .map((l) => ({ target_type: l.target_type, target_id: l.target_id })),
      ];
    }
    if (normalized.includes('AS target_id, remark')) {
      const needle = String(params[0] || '').replace(/%/g, '');
      return [
        state.plans
          .filter(
            (p) => !p.deleted_at && p.status !== 'cancelled' && String(p.remark || '').includes(needle)
          )
          .map((p) => ({ target_id: p.id, remark: p.remark, target_type: 'production_plan' })),
      ];
    }
    if (normalized.includes('AS target_id, remarks')) {
      const needle = String(params[0] || '').replace(/%/g, '');
      return [
        state.requisitions
          .filter(
            (r) =>
              !r.deleted_at && r.status !== 'cancelled' && String(r.remarks || '').includes(needle)
          )
          .map((r) => ({
            target_id: r.id,
            remarks: r.remarks,
            target_type: 'purchase_requisition',
          })),
      ];
    }
    if (normalized.startsWith('SELECT id, code, status, version, deleted_at FROM production_plans')) {
      const match = state.plans.find((p) => Number(p.id) === Number(params[0]));
      return [match ? [{ ...match }] : []];
    }
    if (normalized.includes('FROM production_tasks')) {
      const cnt = state.tasks.filter(
        (t) => Number(t.plan_id) === Number(params[0]) && !t.deleted_at && t.status !== 'cancelled'
      ).length;
      return [[{ count: cnt }]];
    }
    if (normalized.startsWith("UPDATE production_plans SET status = 'cancelled'")) {
      const plan = state.plans.find((p) => Number(p.id) === Number(params[0]));
      if (plan && plan.status === 'draft' && !plan.deleted_at) {
        plan.status = 'cancelled';
        plan.version = (plan.version || 1) + 1;
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 0 }];
    }
    if (normalized.startsWith('INSERT INTO production_plan_logs')) {
      state.planLogs.push({
        plan_id: params[0],
        operator: params[1],
        remark: params[2],
      });
      return [{ insertId: state.planLogs.length }];
    }
    if (
      normalized.startsWith(
        'SELECT id, requisition_number, status, deleted_at FROM purchase_requisitions'
      )
    ) {
      const match = state.requisitions.find((r) => Number(r.id) === Number(params[0]));
      return [match ? [{ ...match }] : []];
    }
    if (normalized.startsWith("UPDATE purchase_requisitions SET status = 'cancelled'")) {
      const req = state.requisitions.find((r) => Number(r.id) === Number(params[0]));
      if (req && req.status === 'draft' && !req.deleted_at) {
        req.status = 'cancelled';
        return [{ affectedRows: 1 }];
      }
      return [{ affectedRows: 0 }];
    }
    if (normalized.startsWith('DELETE FROM document_links')) {
      state.links = state.links.filter(
        (l) =>
          !(
            l.source_type === params[0] &&
            Number(l.source_id) === Number(params[1]) &&
            l.target_type === params[2] &&
            Number(l.target_id) === Number(params[3])
          )
      );
      return [{ affectedRows: 1 }];
    }
    if (normalized.startsWith('SAVEPOINT') || normalized.startsWith('ROLLBACK TO SAVEPOINT') || normalized.startsWith('RELEASE SAVEPOINT')) {
      return [[]];
    }

    throw new Error(`Unexpected SQL: ${normalized}`);
  });

  mockConnection.execute.mockImplementation(execute);
  mockConnection.query.mockImplementation(execute);
  return { state, execute };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('sales order cancellation & downstream follow-up cleanup', () => {
  test('containsExactOrderNo avoids prefix collisions like SO2612010 vs SO261201001', () => {
    expect(containsExactOrderNo('由销售订单SO261201001（合同：A）自动生成', 'SO261201001')).toBe(
      true
    );
    expect(containsExactOrderNo('由销售订单SO261201001（合同：A）自动生成', 'SO2612010')).toBe(
      false
    );
  });

  test('cancelling a sales order automatically cancels linked draft production plans & purchase requisitions and skips already-cancelled plans', async () => {
    const store = createMockStore({
      order: {
        id: 14536,
        order_no: 'SO261201003',
        status: 'in_production',
        created_by: 24,
        deleted_at: null,
        is_locked: 0,
      },
      links: [
        { source_type: 'sales_order', source_id: 14536, target_type: 'production_plan', target_id: 2478 },
        { source_type: 'sales_order', source_id: 14536, target_type: 'production_plan', target_id: 2480 },
        { source_type: 'sales_order', source_id: 14536, target_type: 'purchase_requisition', target_id: 98 },
      ],
      plans: [
        { id: 2478, code: 'PP2612007', status: 'draft', version: 1, deleted_at: null },
        { id: 2480, code: 'PP2612009', status: 'cancelled', version: 2, deleted_at: null },
      ],
      requisitions: [
        { id: 98, requisition_number: 'PR261201006', status: 'draft', deleted_at: null },
      ],
    });

    const res = createRes();
    await salesOrderController.updateOrderStatus(
      {
        params: { id: '14536' },
        body: { newStatus: 'cancelled' },
        user: { id: 24, username: 'XAP', realName: '谢爱萍' },
      },
      res
    );

    expect(res.statusCode).toBe(200);
    expect(store.state.order.status).toBe('cancelled');
    expect(store.state.plans.find((p) => p.id === 2478)).toMatchObject({
      status: 'cancelled',
      version: 2,
    });
    expect(store.state.plans.find((p) => p.id === 2480)).toMatchObject({
      status: 'cancelled',
      version: 2,
    });
    expect(store.state.requisitions.find((r) => r.id === 98).status).toBe('cancelled');
    expect(store.state.planLogs).toHaveLength(1);
    expect(store.state.planLogs[0]).toMatchObject({
      plan_id: 2478,
      operator: '谢爱萍',
    });
    expect(store.state.planLogs[0].remark).toContain('SO261201003');
    expect(InventoryReservationService.releaseInventoryReservation).toHaveBeenCalledTimes(1);
    expect(mockConnection.commit).toHaveBeenCalledTimes(1);
  });

  test('cancelling a sales order is blocked cleanly (HTTP 400 + rollback) if a linked production plan already started production or tasks exist', async () => {
    createMockStore({
      order: {
        id: 14504,
        order_no: 'SO202608250001',
        status: 'in_production',
        created_by: 24,
        deleted_at: null,
        is_locked: 0,
      },
      links: [
        { source_type: 'sales_order', source_id: 14504, target_type: 'production_plan', target_id: 2105 },
        { source_type: 'sales_order', source_id: 14504, target_type: 'production_plan', target_id: 2111 },
      ],
      plans: [
        { id: 2105, code: 'PP2026080050', status: 'draft', version: 1, deleted_at: null },
        { id: 2111, code: 'PP2026080056', status: 'preparing', version: 1, deleted_at: null },
      ],
      tasks: [{ id: 901, plan_id: 2111, status: 'pending', deleted_at: null }],
    });

    const res = createRes();
    await salesOrderController.updateOrderStatus(
      {
        params: { id: '14504' },
        body: { newStatus: 'cancelled' },
        user: { id: 24, username: 'XAP' },
      },
      res
    );

    expect(res.statusCode).toBe(400);
    expect(res.payload.message).toContain('PP2026080056');
    expect(mockConnection.rollback).toHaveBeenCalledTimes(1);
    expect(mockConnection.commit).not.toHaveBeenCalled();
  });

  test('cancelling a sales order is blocked cleanly (HTTP 400 + rollback) if a linked purchase requisition left draft', async () => {
    createMockStore({
      order: {
        id: 14540,
        order_no: 'SO261201009',
        status: 'in_procurement',
        created_by: 24,
        deleted_at: null,
        is_locked: 0,
      },
      links: [
        { source_type: 'sales_order', source_id: 14540, target_type: 'purchase_requisition', target_id: 99 },
      ],
      requisitions: [
        { id: 99, requisition_number: 'PR261201099', status: 'approved', deleted_at: null },
      ],
    });

    const res = createRes();
    await salesOrderController.updateOrderStatus(
      {
        params: { id: '14540' },
        body: { newStatus: 'cancelled' },
        user: { id: 24, username: 'XAP' },
      },
      res
    );

    expect(res.statusCode).toBe(400);
    expect(res.payload.message).toContain('采购申请');
    expect(res.payload.message).toContain('已批准');
    expect(res.payload.message).toContain('无法取消销售订单');
    expect(mockConnection.rollback).toHaveBeenCalledTimes(1);
    expect(mockConnection.commit).not.toHaveBeenCalled();
  });

  test('revokeGeneratedDocumentsForSalesOrder handles unlinked legacy documents by exact order_no boundary match without touching other orders', async () => {
    const store = createMockStore({
      plans: [
        {
          id: 301,
          code: 'PP-A',
          status: 'draft',
          version: 1,
          deleted_at: null,
          remark: '由销售订单SO2612010（合同编码：H1）自动生成',
        },
        {
          id: 302,
          code: 'PP-B',
          status: 'draft',
          version: 1,
          deleted_at: null,
          remark: '由销售订单SO261201001（合同编码：H2）自动生成',
        },
      ],
    });

    const result = await revokeGeneratedDocumentsForSalesOrder(mockConnection, {
      salesOrderId: 777,
      salesOrderNo: 'SO2612010',
      operator: '谢爱萍',
      actionLabel: '取消销售订单',
    });

    expect(result.cancelledPlanIds).toEqual([301]);
    expect(store.state.plans.find((p) => p.id === 301).status).toBe('cancelled');
    expect(store.state.plans.find((p) => p.id === 302).status).toBe('draft');
  });

  test('generateProductionAndPurchasePlans refuses creating follow-up plans for an already-cancelled sales order', async () => {
    createMockStore({
      order: {
        id: 14536,
        order_no: 'SO261201003',
        contract_code: 'KT26K301ZK',
        status: 'cancelled',
        deleted_at: null,
      },
    });

    await expect(
      generateProductionAndPurchasePlans(mockConnection, 14536, [], { id: 24, username: 'XAP' })
    ).rejects.toThrow('销售订单已取消');
  });
});
