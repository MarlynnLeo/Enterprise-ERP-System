/* global jest, beforeEach, afterEach, describe, test, expect */
jest.mock('../../src/config/db', () => ({ pool: { getConnection: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({ logger: { error: jest.fn(), info: jest.fn() } }));
jest.mock('../../src/services/business/QualityIntegrationService', () => ({ createReplacementReceipt: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const db = require('../../src/config/db');
const integration = require('../../src/services/business/QualityIntegrationService');
const controller = require('../../src/controllers/business/quality/replacementOrderController');
let fixture, connection;
const response = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() });
const readOrder = () => fixture.prepare('SELECT received_quantity, status, note FROM replacement_orders WHERE id = 10').get();
const countReceipts = () => fixture.prepare('SELECT COUNT(*) AS count FROM purchase_receipts').get().count;
const receive = async (body = {}) => {
  const res = response();
  await controller.confirmReceipt({ params: { id: '10' }, user: { id: 7 }, body: {
    receivedQuantity: '0.2', expectedReceivedQuantity: '0.1', actualDate: '2026-09-20', note: '本次到货', ...body,
  } }, res);
  return res;
};

beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.exec(`CREATE TABLE replacement_orders (
    id INTEGER PRIMARY KEY, replacement_no TEXT, ncp_id INTEGER, ncp_no TEXT, return_no TEXT,
    purchase_order_no TEXT, supplier_id INTEGER, supplier_name TEXT, material_id INTEGER,
    material_code TEXT, material_name TEXT, quantity NUMERIC, received_quantity NUMERIC,
    replacement_reason TEXT, expected_date TEXT, actual_date TEXT, status TEXT, note TEXT,
    created_by INTEGER, created_at TEXT, updated_at TEXT);
    CREATE TABLE purchase_receipts (id INTEGER PRIMARY KEY, quantity NUMERIC, status TEXT);
    INSERT INTO replacement_orders (id, quantity, received_quantity, status, note)
    VALUES (10, 0.3, 0.1, 'partial', '原备注');`);
  connection = {
    beginTransaction: jest.fn(async () => fixture.exec('BEGIN')),
    commit: jest.fn(async () => fixture.exec('COMMIT')),
    rollback: jest.fn(async () => fixture.exec('ROLLBACK')),
    release: jest.fn(),
    query: jest.fn(async (sql, params = []) => {
      const statement = fixture.prepare(sql.replace(/\s+FOR UPDATE\b/g, ''));
      return /^\s*SELECT/i.test(sql) ? [statement.all(...params)] : [statement.run(...params.map(value => value ?? null))];
    }),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  integration.createReplacementReceipt.mockImplementation(async ({ receivedQuantity }, tx) => {
    await tx.query('INSERT INTO purchase_receipts (quantity, status) VALUES (?, ?)', [receivedQuantity, 'draft']);
    return { id: 1, status: 'draft' };
  });
});
afterEach(() => fixture.close());

describe('replacement receipt transaction integrity', () => {
  test('decimal partial receipt finishes exactly and creates one unreleased receipt', async () => {
    const res = await receive();
    expect(res.status).toHaveBeenCalledWith(200);
    expect(readOrder()).toMatchObject({ received_quantity: 0.3, status: 'completed', note: '本次到货' });
    expect(countReceipts()).toBe(1);
    expect(fixture.prepare('SELECT status FROM purchase_receipts').get().status).toBe('draft');
    expect(connection.commit).toHaveBeenCalledTimes(1);
  });

  test('the same partial request cannot create a second receipt after a response is lost', async () => {
    fixture.exec('UPDATE replacement_orders SET quantity = 1');
    expect((await receive()).status).toHaveBeenCalledWith(200);
    const retry = await receive();
    expect(retry.status).toHaveBeenCalledWith(409);
    expect(readOrder().received_quantity).toBe(0.3);
    expect(countReceipts()).toBe(1);
    expect(integration.createReplacementReceipt).toHaveBeenCalledTimes(1);
  });

  test.each([
    { receivedQuantity: '0.2001' }, { receivedQuantity: '2abc' }, { receivedQuantity: true },
    { receivedQuantity: 0 }, { receivedQuantity: -1 }, { receivedQuantity: 2 },
    { expectedReceivedQuantity: undefined }, { actualDate: '2026-02-30' },
    { actualDate: '2026-9-20' }, { actualDate: undefined }, { actualDate: '2099-01-01' },
  ])('invalid receipt input does not change order or generate a receipt: %j', async body => {
    const res = await receive(body);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(readOrder()).toMatchObject({ received_quantity: 0.1, status: 'partial', note: '原备注' });
    expect(countReceipts()).toBe(0);
  });

  test('receipt generation and order update roll back together', async () => {
    integration.createReplacementReceipt.mockImplementation(async (_, tx) => {
      await tx.query("INSERT INTO purchase_receipts (quantity, status) VALUES (0.2, 'draft')");
      throw new Error('receipt link failed');
    });
    expect((await receive()).status).toHaveBeenCalledWith(500);
    expect(countReceipts()).toBe(0);
    expect(readOrder().received_quantity).toBe(0.1);
    expect(connection.commit).not.toHaveBeenCalled();
  });

  test('invalid expected delivery date cannot overwrite a valid order', async () => {
    const res = response();
    await controller.updateReplacementOrder({ params: { id: 10 }, body: { expectedDate: '2026-02-30', note: '错误' } }, res);
    expect(res.status).toHaveBeenCalledWith(400);
    expect(readOrder().note).toBe('原备注');
  });
});
