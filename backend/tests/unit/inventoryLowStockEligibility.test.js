jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/services/NotificationService', () => ({ notifyByPermissions: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const InventoryAlertService = require('../../src/services/business/InventoryAlertService');

let fixture;
beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT,
      unit_id INTEGER, min_stock REAL, location_id INTEGER, supplier_id INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE inventory_ledger (material_id INTEGER, location_id INTEGER, quantity REAL);
    CREATE TABLE purchase_requisitions (id INTEGER PRIMARY KEY, status TEXT, deleted_at TEXT);
    CREATE TABLE purchase_requisition_items (requisition_id INTEGER, material_id INTEGER, quantity REAL);
    INSERT INTO units VALUES (1, '个');
    INSERT INTO materials VALUES
      (1, 'RAW-1', '低库存原料', '标准', 1, 10, NULL, NULL, 1, NULL),
      (2, 'RAW-2', '已删除原料', '标准', 1, 10, NULL, NULL, 1, '2026-11-10'),
      (3, 'RAW-3', '已停用原料', '标准', 1, 10, NULL, NULL, 0, NULL),
      (4, 'RAW-4', '无安全库存设置', '标准', 1, 0, NULL, NULL, 1, NULL),
      (5, 'RAW-5', '正常库存原料', '标准', 1, 10, NULL, NULL, 1, NULL);
    INSERT INTO inventory_ledger VALUES (1, 1, 2), (1, 2, 3), (5, 1, 12);
  `);
  pool.getConnection.mockResolvedValue({
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    execute: jest.fn(async (sql, params = []) => [fixture.prepare(sql).all(...params)]),
  });
});
afterEach(() => fixture.close());

test('automatic requisition candidates exclude deleted materials and share the eligible stock total', async () => {
  const result = await InventoryAlertService.checkLowStockAndCreateRequisition({
    autoCreate: false,
    operator: 'audit',
  });

  expect(result.lowStockCount).toBe(1);
  expect(result.newItems).toEqual([
    expect.objectContaining({ material_id: 1, current_quantity: 5, shortage_quantity: 5 }),
  ]);
});

test('does not request procurement when every remaining low-stock material is deleted or disabled', async () => {
  fixture.exec('UPDATE materials SET min_stock = 0 WHERE id = 1');

  const result = await InventoryAlertService.checkLowStockAndCreateRequisition({
    autoCreate: false,
    operator: 'audit',
  });

  expect(result).toEqual(expect.objectContaining({ lowStockCount: 0, requisitionCreated: false }));
  expect(result.newItems).toBeUndefined();
});
