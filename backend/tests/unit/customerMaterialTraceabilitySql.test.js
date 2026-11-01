/* global jest, beforeEach, afterEach, test, expect */
const { DatabaseSync } = require('node:sqlite');
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn() } }));
jest.mock('../../src/utils/userUtils', () => ({}));
const db = require('../../src/config/db');
const Service = require('../../src/services/business/ProductSalesTraceabilityService');
let fixture, connection;

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE product_sales_traceability (
      id INTEGER PRIMARY KEY, customer_id INTEGER, customer_name TEXT, outbound_no TEXT,
      delivery_date TEXT, product_code TEXT, product_name TEXT, product_batch_number TEXT,
      allocated_quantity NUMERIC
    );
    CREATE TABLE batch_relationships (
      child_material_code TEXT, child_batch_number TEXT, parent_material_code TEXT,
      parent_batch_number TEXT, relationship_type TEXT, consumed_quantity NUMERIC
    );
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT);
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE inventory_ledger (
      id INTEGER PRIMARY KEY, material_id INTEGER, batch_number TEXT, location_id INTEGER,
      quantity NUMERIC, supplier_id INTEGER, supplier_name TEXT, created_at TEXT
    );
    INSERT INTO materials VALUES (1, 'R1', '原料一'), (2, 'R2', '原料二'), (3, 'R3', '异批原料');
    INSERT INTO suppliers VALUES (1, '供应商一'), (2, '供应商二');
    INSERT INTO product_sales_traceability VALUES
      (1, 9, '客户甲', 'OUT1', '2026-10-20', 'P1', '产品一', 'SAME', 3),
      (2, 9, '客户甲', 'OUT1', '2026-10-20', 'P2', '产品二', 'SAME', 5),
      (3, 9, '客户甲', 'OUT1', '2026-10-20', 'P1', '产品一', 'OTHER', 7),
      (4, 9, '客户甲', 'OUT1', '2026-10-20', 'P1', '产品一', 'SAME', 2),
      (5, 9, '客户甲', 'OUT2', '2026-10-19', 'P3', '外购成品', 'NO-RAW', 11),
      (6, 10, '客户乙', 'OUT3', '2026-10-21', 'P1', '产品一', 'SAME', 13);
    INSERT INTO batch_relationships VALUES
      ('P1', 'SAME', 'R1', 'RAW-SAME', 'consume', 10),
      ('P2', 'SAME', 'R2', 'RAW-SAME', 'consume', 20),
      ('P1', 'OTHER', 'R3', 'RAW-OTHER', 'consume', 30),
      ('P1', 'SAME', 'R2', 'RAW-SAME', 'split', 99);
    INSERT INTO inventory_ledger VALUES
      (1, 1, 'RAW-SAME', 1, 12, 1, '', '2026-01-01'),
      (2, 1, 'RAW-SAME', 2, 8, 2, '后续入库', '2026-01-02'),
      (3, 1, 'RAW-SAME', 1, -12, NULL, NULL, '2026-01-03'),
      (4, 1, 'RAW-SAME', 2, -8, NULL, NULL, '2026-01-03'),
      (5, 2, 'RAW-SAME', 1, 50, 2, '供应商快照', '2026-01-05'),
      (6, 3, 'RAW-OTHER', 1, 30, 1, '', '2026-01-04');
  `);
  connection = {
    execute: jest.fn(async (sql, params) => [fixture.prepare(sql).all(...params)]),
    release: jest.fn(),
  };
  db.pool.getConnection.mockResolvedValue(connection);
});

afterEach(() => fixture.close());

test('customer trace keeps each sale allocation, isolates product/batch pairs and retains exhausted raw material history', async () => {
  const result = await Service.getCustomerMaterialTraceability(9);
  expect(result.success).toBe(true);
  expect(result.data.map(row => [row.product_code, row.product_batch_number, row.allocated_quantity]))
    .toEqual([['P1', 'SAME', 3], ['P2', 'SAME', 5], ['P1', 'OTHER', 7], ['P1', 'SAME', 2], ['P3', 'NO-RAW', 11]]);
  expect(result.data[0].raw_materials).toEqual([{
    material_code: 'R1', material_name: '原料一', batch_number: 'RAW-SAME',
    supplier_name: '供应商一', receipt_date: '2026-01-01', consumed_quantity: 10,
  }]);
  expect(result.data[1].raw_materials).toEqual([expect.objectContaining({
    material_code: 'R2', supplier_name: '供应商快照', consumed_quantity: 20,
  })]);
  expect(result.data[2].raw_materials).toEqual([expect.objectContaining({ material_code: 'R3' })]);
  expect(result.data[3].raw_materials).toEqual(result.data[0].raw_materials);
  expect(result.data[4].raw_materials).toEqual([]);
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('bound customer and optional product filters do not mix other customers or treat input as SQL', async () => {
  const filtered = await Service.getCustomerMaterialTraceability(9, 'P2');
  expect(filtered.data).toHaveLength(1);
  expect(filtered.data[0]).toMatchObject({ product_code: 'P2', allocated_quantity: 5 });
  expect((await Service.getCustomerMaterialTraceability(10)).data.map(row => row.allocated_quantity)).toEqual([13]);
  expect(await Service.getCustomerMaterialTraceability(9, "P2' OR 1=1 --")).toEqual({ success: true, data: [] });
});

test('query failure returns a safe response and releases its connection', async () => {
  connection.execute.mockRejectedValueOnce(new Error('private database diagnostic'));
  expect(await Service.getCustomerMaterialTraceability(9)).toEqual({
    success: false, message: '获取客户原材料追溯失败，请稍后重试',
  });
  expect(connection.release).toHaveBeenCalledTimes(1);
});
