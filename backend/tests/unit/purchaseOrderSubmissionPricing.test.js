/* global jest, beforeEach, test, expect */

const mockConnection = {
  query: jest.fn(),
  beginTransaction: jest.fn(),
  commit: jest.fn(),
  rollback: jest.fn(),
  release: jest.fn(),
};

jest.mock('../../src/config/db', () => ({
  pool: {
    getConnection: jest.fn(async () => mockConnection),
    query: jest.fn(),
  },
}));

jest.mock('../../src/utils/dbManager', () => ({
  executeTransaction: jest.fn(async (fn) => fn(mockConnection)),
}));

jest.mock('../../src/authorization/ScopeGuard', () => ({
  assertAccess: jest.fn(async () => true),
  applyListScope: jest.fn(async () => ({ join: '', where: '', params: [] })),
}));

jest.mock('../../src/services/business/WorkflowService', () => ({
  tryStartWorkflow: jest.fn(async () => ({ auto_approved: false })),
}));

jest.mock('../../src/services/PurchaseOrderService', () => ({
  assertOrderCanCancel: jest.fn(async () => {}),
  syncRequisitionStatusFromOrders: jest.fn(async () => {}),
}));

jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  },
}));

const WorkflowService = require('../../src/services/business/WorkflowService');
const purchaseOrderController = require('../../src/controllers/business/purchase/purchaseOrderController');

function createRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  mockConnection.query.mockReset();
  WorkflowService.tryStartWorkflow.mockResolvedValue({ auto_approved: false });
});

test('single order submission rejects draft order with zero unit price before starting workflow', async () => {
  mockConnection.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM purchase_orders WHERE id = ?')) {
      return [
        [
          {
            id: 56216,
            order_no: 'PO261201001',
            supplier_id: 5,
            status: 'draft',
            total_amount: '0.00',
            requisition_id: null,
          },
        ],
      ];
    }
    if (sql.includes('FROM purchase_order_items WHERE order_id = ?')) {
      return [[{ id: 96016, material_id: 14586, quantity: '1000.0000', price: '0.00' }]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const req = {
    params: { id: '56216' },
    body: { newStatus: 'pending' },
    user: { id: 1, userId: 1 },
  };
  const res = createRes();

  await purchaseOrderController.updateOrderStatus(req, res);

  expect(res.statusCode).toBe(400);
  expect(res.body.message).toContain('提交审批前请先编辑订单并填写采购单价和金额');
  expect(WorkflowService.tryStartWorkflow).not.toHaveBeenCalled();
});

test('single order submission rejects draft order without items', async () => {
  mockConnection.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM purchase_orders WHERE id = ?')) {
      return [[{ id: 10, order_no: 'PO10', supplier_id: 5, status: 'draft', requisition_id: null }]];
    }
    if (sql.includes('FROM purchase_order_items WHERE order_id = ?')) {
      return [[]];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const req = {
    params: { id: '10' },
    body: { status: 'pending' },
    user: { id: 1, userId: 1 },
  };
  const res = createRes();

  await purchaseOrderController.updateOrderStatus(req, res);

  expect(res.statusCode).toBe(400);
  expect(res.body.message).toContain('至少添加一条采购明细并填写金额');
  expect(WorkflowService.tryStartWorkflow).not.toHaveBeenCalled();
});

test('batch order submission rejects zero-price orders while allowing priced orders to submit', async () => {
  mockConnection.query.mockImplementation(async (sql, params) => {
    if (sql.includes('FROM purchase_orders WHERE id IN (?)')) {
      return [
        [
          { id: 1, order_no: 'PO-ZERO', status: 'draft', requisition_id: null, supplier_id: 5 },
          { id: 2, order_no: 'PO-OK', status: 'draft', requisition_id: null, supplier_id: 5 },
        ],
      ];
    }
    if (sql.includes('FROM purchase_order_items WHERE order_id = ?')) {
      const orderId = params[0];
      if (orderId === 1) {
        return [[{ id: 101, material_id: 11, quantity: '10.00', price: '0.00' }]];
      }
      return [[{ id: 102, material_id: 12, quantity: '10.00', price: '12.50' }]];
    }
    if (sql.includes('UPDATE purchase_orders SET status')) {
      return [{ affectedRows: 1 }];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  const req = {
    body: { orderIds: [1, 2], status: 'pending' },
    user: { id: 1, userId: 1 },
  };
  const res = createRes();

  await purchaseOrderController.batchUpdateOrderStatus(req, res);

  expect(res.statusCode).toBe(200);
  expect(res.body.data.successCount).toBe(1);
  expect(res.body.data.failCount).toBe(1);
  expect(res.body.data.successes).toEqual([{ id: 2, orderNo: 'PO-OK', status: 'pending' }]);
  expect(res.body.data.failures[0]).toEqual(
    expect.objectContaining({
      id: 1,
      orderNo: 'PO-ZERO',
      message: expect.stringContaining('提交审批前请先编辑订单并填写采购单价和金额'),
    })
  );
  expect(WorkflowService.tryStartWorkflow).toHaveBeenCalledTimes(1);
  expect(WorkflowService.tryStartWorkflow).toHaveBeenCalledWith(
    'purchase_order',
    2,
    'PO-OK',
    '采购订单 PO-OK 审批',
    1,
    mockConnection
  );
});
