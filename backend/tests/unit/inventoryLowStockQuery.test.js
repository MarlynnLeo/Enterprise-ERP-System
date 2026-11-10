jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() },
}));
jest.mock('../../src/utils/codeGenerator', () => ({ CodeGenerators: {} }));
jest.mock('../../src/services/InventoryService', () => ({}));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const {
  getLowStock,
} = require('../../src/controllers/business/inventory/inventoryStockController');

let fixture;

beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE materials (
      id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT, min_stock REAL,
      max_stock REAL, category_id INTEGER, unit_id INTEGER, location_id INTEGER,
      status INTEGER, deleted_at TEXT
    );
    CREATE TABLE inventory_ledger (material_id INTEGER, location_id INTEGER, quantity REAL);
    CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT);
    INSERT INTO categories VALUES (1, '原料');
    INSERT INTO units VALUES (1, '个');
    INSERT INTO locations VALUES (1, '原料仓'), (2, '装配仓');
  `);
  db.pool.execute.mockImplementation(async (sql, params = []) => [
    fixture.prepare(sql).all(...params),
  ]);
});

afterEach(() => fixture.close());

function material(id, locationId, status = 1, deletedAt = null, minStock = 10) {
  fixture
    .prepare('INSERT INTO materials VALUES (?, ?, ?, ?, ?, 100, 1, 1, ?, ?, ?)')
    .run(id, `RAW-${id}`, `物料${id}`, '标准', minStock, locationId, status, deletedAt);
}

function movement(materialId, locationId, quantity) {
  fixture
    .prepare('INSERT INTO inventory_ledger VALUES (?, ?, ?)')
    .run(materialId, locationId, quantity);
}

async function lowStock(query = {}) {
  const res = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await getLowStock({ query }, res);
  expect(res.status).toHaveBeenCalledWith(200);
  return res.json.mock.calls[0][0].data;
}

test('reports enabled materials with actual low quantities using the current numeric status', async () => {
  material(1, 1);
  movement(1, 1, 4);

  const result = await lowStock();

  expect(result.data).toEqual([
    expect.objectContaining({
      id: 1,
      currentQuantity: 4,
      status: '低库存',
      locationName: '原料仓',
    }),
  ]);
  expect(result.pagination.total).toBe(1);
});

test('sums all eligible locations once when a material has no default location', async () => {
  material(1, null);
  material(2, null);
  movement(1, 1, 3);
  movement(1, 2, 2);
  movement(2, 1, 6);
  movement(2, 2, 8);

  const result = await lowStock();

  expect(result.data).toEqual([expect.objectContaining({ id: 1, currentQuantity: 5 })]);
  expect(result.pagination.total).toBe(1);
});

test('respects an assigned location and preserves negative ledger quantities for investigation', async () => {
  material(1, 1);
  movement(1, 1, -3);
  movement(1, 2, 100);

  const result = await lowStock();

  expect(result.data).toEqual([
    expect.objectContaining({ id: 1, currentQuantity: -3, status: '缺货' }),
  ]);
  expect(result.pagination.total).toBe(1);
});

test('excludes disabled, deleted, and threshold-equal materials while including zero stock', async () => {
  material(1, 1, 0);
  material(2, 1, 1, '2026-11-10 09:00:00');
  material(3, 1);
  movement(3, 1, 10);
  material(4, 1);
  material(5, 1, 1, null, 0);

  const result = await lowStock();

  expect(result.data).toEqual([
    expect.objectContaining({ id: 4, currentQuantity: 0, status: '缺货' }),
  ]);
  expect(result.pagination.total).toBe(1);
});

test('uses matching stable page and total queries across low-stock materials', async () => {
  for (let id = 1; id <= 5; id++) material(id, null);

  const first = await lowStock({ page: 1, limit: 2 });
  const second = await lowStock({ page: 2, limit: 2 });
  const beyond = await lowStock({ page: 9, limit: 2 });

  expect(first.data.map((row) => row.id)).toEqual([1, 2]);
  expect(second.data.map((row) => row.id)).toEqual([3, 4]);
  expect(beyond.data).toEqual([]);
  for (const result of [first, second, beyond]) {
    expect(result.pagination).toEqual(expect.objectContaining({ total: 5, pages: 3, limit: 2 }));
  }
});
