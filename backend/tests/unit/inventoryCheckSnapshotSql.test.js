/* global jest, beforeEach, afterEach, test, expect */
const { DatabaseSync } = require('node:sqlite');
jest.mock('../../src/config/db', () => ({ pool: { execute: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { info: jest.fn(), error: jest.fn(), debug: jest.fn(), warn: jest.fn() } }));
jest.mock('../../src/services/InventoryService', () => ({}));
jest.mock('../../src/utils/codeGenerator', () => ({ CodeGenerators: { generateCheckCode: jest.fn(async () => 'CK-TEST') } }));
jest.mock('../../src/utils/userHelper', () => ({ getCurrentUserName: jest.fn(async () => '仓管') }));
jest.mock('../../src/authorization/ScopeGuard', () => ({ assertAccess: jest.fn(async () => true) }));
jest.mock('../../src/controllers/business/inventory/inventoryLedgerController', () => ({ _insertInventoryLedgerLocal: jest.fn() }));
jest.mock('../../src/services/business/PeriodValidationService', () => ({ validateInventoryTransaction: jest.fn(async () => ({ allowed: true })) }));
const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const controller = require('../../src/controllers/business/inventory/inventoryCheckController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const request = body => ({ params: { id: '9' }, body, user: { id: 7 } });

beforeEach(() => {
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`
    CREATE TABLE inventory_checks (
      id INTEGER PRIMARY KEY, check_no TEXT, location_id INTEGER, check_type TEXT, check_date TEXT,
      status TEXT, remark TEXT, created_by INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE inventory_check_items (
      id INTEGER PRIMARY KEY, check_id INTEGER, material_id INTEGER, system_quantity NUMERIC,
      actual_quantity NUMERIC, unit_id INTEGER, difference NUMERIC, remark TEXT
    );
    CREATE TABLE inventory_ledger (
      id INTEGER PRIMARY KEY, material_id INTEGER, location_id INTEGER, quantity NUMERIC,
      after_quantity NUMERIC, created_at TEXT
    );
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT, cost_price NUMERIC, unit_id INTEGER, deleted_at TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, real_name TEXT, username TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT, deleted_at TEXT);
    INSERT INTO locations VALUES (1, '仓库一', NULL), (2, '仓库二', NULL);
    INSERT INTO materials (id, code, name, specs, cost_price, unit_id, deleted_at) VALUES (1, 'M1', '物料甲', '', 0, 1, NULL), (2, 'M2', '物料乙', '', 0, 1, NULL);
    INSERT INTO inventory_ledger VALUES
      (1, 1, 1, 10, 10, '2026-10-20 09:00:00'),
      (2, 1, 1, -2, 8, '2026-10-20 10:00:00'),
      (3, 1, 1, -3, 5, '2026-10-20 10:00:00'),
      (4, 1, 2, 99, 99, '2026-10-20 11:00:00'),
      (5, 2, 1, 7, NULL, '2026-10-20 10:00:00');
    INSERT INTO inventory_checks (id, check_no, location_id, status, created_by) VALUES (9, 'CK9', 1, 'in_progress', 7);
    INSERT INTO inventory_check_items VALUES (90, 9, 1, 5, NULL, 1, NULL, NULL);
  `);
  const query = async (rawSql, params = []) => {
    const sql = rawSql.replace(/ FOR UPDATE/g, '');
    const statement = fixture.prepare(sql);
    if (/^\s*SELECT/i.test(sql)) return [statement.all(...params)];
    const result = statement.run(...params);
    return [{ affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }];
  };
  connection = {
    execute: jest.fn(query),
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')), release: jest.fn(),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.execute.mockImplementation(query);
});
afterEach(() => fixture.close());

test.each(['full', undefined])('new %s count snapshots the ledger sum per warehouse despite tied or missing running balances', async checkType => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-25', checkType }), res);
  expect(res.status).toHaveBeenCalledWith(201);
  const checkId = res.json.mock.calls[0][0].data.id;
  expect(fixture.prepare('SELECT material_id, system_quantity FROM inventory_check_items WHERE check_id=? ORDER BY material_id').all(checkId))
    .toEqual([{ material_id: 1, system_quantity: 5 }, { material_id: 2, system_quantity: 7 }]);
  expect(fixture.prepare('SELECT check_type FROM inventory_checks WHERE id=?').get(checkId).check_type).toBe(checkType || 'warehouse');
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('an uncounted detail remains null through the API and is rejected on submission instead of being converted to zero', async () => {
  const res = response();
  await controller.getCheckDetail(request({}), res);
  expect(res.status).toHaveBeenCalledWith(200);
  const item = res.json.mock.calls[0][0].data.items[0];
  expect(item).toMatchObject({ id: 90, bookQuantity: 5, actualQuantity: null, difference: null });
  const submitted = response();
  await controller.submitCheckResult(request({ items: [item] }), submitted);
  expect(submitted.status).toHaveBeenCalledWith(400);
  expect(fixture.prepare('SELECT actual_quantity FROM inventory_check_items WHERE id=90').get().actual_quantity).toBeNull();
  expect(fixture.prepare('SELECT status FROM inventory_checks WHERE id=9').get().status).toBe('in_progress');
});

test('explicit zero is preserved and accepted as a physical count', async () => {
  fixture.exec('UPDATE inventory_check_items SET actual_quantity=0, difference=-5 WHERE id=90');
  const res = response();
  await controller.getCheckDetail(request({}), res);
  const item = res.json.mock.calls[0][0].data.items[0];
  expect(item).toMatchObject({ actualQuantity: 0, difference: -5 });
  const submitted = response();
  await controller.submitCheckResult(request({ items: [item] }), submitted);
  expect(submitted.status).toHaveBeenCalledWith(200);
  expect(fixture.prepare('SELECT status FROM inventory_checks WHERE id=9').get().status).toBe('pending');
});

test.each(['random', 'special', 'cycle'])('explicit %s document lines and zero counts are saved against the server warehouse snapshot', async checkType => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', checkType,
    items: [{ materialId: 1, bookQuantity: 5, actualQuantity: 0, remarks: '实盘为空' }] }), res);
  expect(res.status).toHaveBeenCalledWith(201);
  const checkId = res.json.mock.calls[0][0].data.id;
  expect(fixture.prepare('SELECT material_id, system_quantity, actual_quantity, difference, remark FROM inventory_check_items WHERE check_id=?').all(checkId))
    .toEqual([{ material_id: 1, system_quantity: 5, actual_quantity: 0, difference: -5, remark: '实盘为空' }]);
});

test('a changed warehouse snapshot rejects creation instead of recording a false loss', async () => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', checkType: 'random',
    items: [{ materialId: 1, bookQuantity: 3, actualQuantity: 3 }] }), res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(res.json.mock.calls[0][0].code).toBe('INVENTORY_CHECK_SNAPSHOT_CHANGED');
  expect(fixture.prepare('SELECT COUNT(*) as total FROM inventory_checks').get().total).toBe(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('an explicit full count cannot silently omit another warehouse material', async () => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', checkType: 'full',
    items: [{ materialId: 1, bookQuantity: 5, actualQuantity: 5 }] }), res);
  expect(res.status).toHaveBeenCalledWith(409);
  expect(fixture.prepare('SELECT COUNT(*) as total FROM inventory_checks').get().total).toBe(1);
});

test.each([null, '', ' ', -1, Infinity, 'bad', true])('invalid new actual quantity %s rolls back the entire document', async actualQuantity => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', checkType: 'random',
    items: [{ materialId: 1, actualQuantity }] }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(fixture.prepare('SELECT COUNT(*) as total FROM inventory_checks').get().total).toBe(1);
});

test.each([
  [], {}, [{ materialId: 1, actualQuantity: 0 }, { materialId: 1, actualQuantity: 2 }],
  [{ materialId: 999, actualQuantity: 2 }], [{ materialId: 0, actualQuantity: 2 }]
])('empty, malformed, duplicate or missing material lines do not create a partial document: %j', async items => {
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', items }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(fixture.prepare('SELECT COUNT(*) as total FROM inventory_checks').get().total).toBe(1);
});

test.each(['location', 'material'])('soft deleted %s cannot be used in a new count', async target => {
  fixture.exec(target === 'location' ? "UPDATE locations SET deleted_at='2026-10-31' WHERE id=1" : "UPDATE materials SET deleted_at='2026-10-31' WHERE id=1");
  const res = response();
  await controller.createCheck(request({ locationId: 1, checkDate: '2026-10-31', items: [{ materialId: 1, actualQuantity: 0 }] }), res);
  expect(res.status).toHaveBeenCalledWith(400);
  expect(fixture.prepare('SELECT COUNT(*) as total FROM inventory_checks').get().total).toBe(1);
});

test('soft deleted counts are not returned by the detail query', async () => {
  fixture.exec("UPDATE inventory_checks SET deleted_at='2026-10-25' WHERE id=9");
  const res = response();
  await controller.getCheckDetail(request({}), res);
  expect(res.status).toHaveBeenCalledWith(404);
});

test('includes pending finance-unapproved movements in warehouse book snapshot when operational tables exist', async () => {
  fixture.exec(`
    CREATE TABLE inventory_stock_balances (
      id INTEGER PRIMARY KEY, material_id INTEGER, location_id INTEGER, batch_number TEXT, quantity NUMERIC
    );
    CREATE TABLE inventory_posting_documents (
      id INTEGER PRIMARY KEY, finance_status TEXT, posting_kind TEXT
    );
    CREATE TABLE inventory_posting_lines (
      id INTEGER PRIMARY KEY, posting_document_id INTEGER, material_id INTEGER, location_id INTEGER,
      signed_quantity NUMERIC, posted_quantity NUMERIC
    );
    INSERT INTO inventory_stock_balances VALUES (1, 1, 1, 'B1', 5), (2, 2, 1, 'B2', 7);
    INSERT INTO inventory_posting_documents VALUES (101, 'pending', 'movement');
    INSERT INTO inventory_posting_lines VALUES (201, 101, 1, 1, 12, NULL);
  `);
  const res = response();
  await controller.createCheck(
    request({
      locationId: 1,
      checkDate: '2026-10-31',
      checkType: 'random',
      items: [{ materialId: 1, bookQuantity: 17, actualQuantity: 17 }],
    }),
    res
  );
  expect(res.status).toHaveBeenCalledWith(201);
  const checkId = res.json.mock.calls[0][0].data.id;
  expect(
    fixture
      .prepare('SELECT system_quantity, actual_quantity, difference FROM inventory_check_items WHERE check_id=?')
      .get(checkId)
  ).toEqual({ system_quantity: 17, actual_quantity: 17, difference: 0 });
});

test.each(['addCheckItem', 'submitCheckResult', 'adjustInventory'])('%s denies an inaccessible count before any query or movement', async action => {
  ScopeGuard.assertAccess.mockResolvedValueOnce(false);
  const res = response();
  await controller[action](request({ materialId: 1, items: [{ id: 90, actualQuantity: 0 }] }), res);
  expect(res.status).toHaveBeenCalledWith(403);
  expect(connection.execute).not.toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(fixture.prepare('SELECT actual_quantity FROM inventory_check_items WHERE id=90').get().actual_quantity).toBeNull();
});
