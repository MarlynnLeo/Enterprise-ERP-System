/* global jest, beforeEach, afterEach, test, expect */
const { DatabaseSync } = require('node:sqlite');
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/models/purchase', () => ({}));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() } }));
jest.mock('../../src/authorization/ScopeGuard', () => ({ assertAccess: jest.fn(async () => true) }));
jest.mock('../../src/utils/desensitizer', () => ({}));
jest.mock('../../src/services/PurchaseOrderService', () => ({ syncRequisitionStatusFromOrders: jest.fn() }));
jest.mock('../../src/services/business/PurchaseOrderStatusService', () => ({}));
jest.mock('../../src/services/business/PurchaseReceiveInspectionService', () => ({}));
jest.mock('../../src/services/business/PurchasePriceService', () => ({}));
jest.mock('../../src/services/business/SupplierMetalRangePriceService', () => ({}));
jest.mock('../../src/services/business/WorkflowService', () => ({ tryStartWorkflow: jest.fn() }));
const db = require('../../src/config/db');
const WorkflowService = require('../../src/services/business/WorkflowService');
const controller = require('../../src/controllers/business/purchase/purchaseOrderController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const request = body => ({ params: { id: '1' }, body, user: { id: 9 } });

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE purchase_orders (
    id INTEGER PRIMARY KEY, order_no TEXT, order_date TEXT, supplier_id INTEGER, supplier_name TEXT,
    contract_code TEXT, expected_delivery_date TEXT, contact_person TEXT, contact_phone TEXT,
    total_amount NUMERIC, remarks TEXT, status TEXT, completion_percentage NUMERIC, created_at TEXT,
    updated_at TEXT, requisition_id INTEGER, requisition_number TEXT, tax_rate NUMERIC,
    tax_amount NUMERIC, subtotal NUMERIC, deleted_at TEXT
  );
  INSERT INTO purchase_orders (id, order_no, status, supplier_id) VALUES (1, 'PO1', 'pending', 9), (2, 'PO2', 'draft', 9);`);
  const query = async (rawSql, values = []) => {
    const bound = [];
    let index = 0;
    const sql = rawSql.replace(/ FOR UPDATE/g, '').replace(/\?/g, () => {
      const value = values[index++];
      if (Array.isArray(value)) { bound.push(...value); return value.map(() => '?').join(','); }
      bound.push(value); return '?';
    });
    const statement = fixture.prepare(sql);
    return /^\s*SELECT/i.test(sql) ? [statement.all(...bound)] : [{ affectedRows: Number(statement.run(...bound).changes) }];
  };
  connection = {
    query: jest.fn(query), execute: jest.fn(query),
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')), release: jest.fn(),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  WorkflowService.tryStartWorkflow.mockReset().mockResolvedValue({ auto_approved: false });
});
afterEach(() => fixture.close());

test.each(['confirmed', 'draft', 'cancelled', 'approved'])('single pending order cannot transition to %s through the status API', async status => {
  const res = response();
  await controller.updateOrderStatus(request({ newStatus: status }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(fixture.prepare('SELECT status FROM purchase_orders WHERE id=1').get().status).toBe('pending');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(WorkflowService.tryStartWorkflow).not.toHaveBeenCalled();
});

test.each(['confirmed', 'draft', 'cancelled'])('batch pending order rejects %s without modifying the order', async status => {
  const res = response();
  await controller.batchUpdateOrderStatus(request({ orderIds: [1], status }), res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json.mock.calls[0][0].data).toMatchObject({ successCount: 0, failCount: 1 });
  expect(fixture.prepare('SELECT status FROM purchase_orders WHERE id=1').get().status).toBe('pending');
  expect(connection.query.mock.calls.some(([sql]) => /^\s*UPDATE/i.test(sql))).toBe(false);
});

test('batch submission uses the workflow and keeps an already pending order unchanged', async () => {
  const res = response();
  await controller.batchUpdateOrderStatus(request({ orderIds: [1, 2], status: 'pending' }), res);
  expect(res.status).toHaveBeenCalledWith(200);
  expect(res.json.mock.calls[0][0].data).toMatchObject({ successCount: 2, failCount: 0 });
  expect(WorkflowService.tryStartWorkflow).toHaveBeenCalledTimes(1);
  expect(WorkflowService.tryStartWorkflow).toHaveBeenCalledWith('purchase_order', 2, 'PO2', expect.any(String), 9, connection);
  expect(fixture.prepare('SELECT status FROM purchase_orders WHERE id=2').get().status).toBe('pending');
});

test('workflow failure rolls back the provisional pending status and returns the connection', async () => {
  WorkflowService.tryStartWorkflow.mockRejectedValueOnce(new Error('workflow failed'));
  const res = response();
  await controller.batchUpdateOrderStatus(request({ orderIds: [2], status: 'pending' }), res);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(fixture.prepare('SELECT status FROM purchase_orders WHERE id=2').get().status).toBe('draft');
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalledTimes(1);
});
