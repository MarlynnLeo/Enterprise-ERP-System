/* global jest, beforeEach, afterEach, describe, test, expect */
const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));
jest.mock('../../src/models/purchase', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (value) => value),
}));
jest.mock('../../src/utils/dateUtils', () => ({
  ...jest.requireActual('../../src/utils/dateUtils'),
  currentDateString: jest.fn(() => '2026-11-07'),
}));

const db = require('../../src/config/db');
const ScopeGuard = require('../../src/authorization/ScopeGuard');
const { getOrders } = require('../../src/controllers/business/purchase/purchaseOrderController');
const { desensitizeDataForUser } = require('../../src/utils/desensitizer');
const { currentDateString } = require('../../src/utils/dateUtils');
let fixture;
let queries;

beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  fixture.function('GREATEST', { varargs: true }, (...values) => Math.max(...values.map(Number)));
  fixture.exec(`
    CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT, code TEXT, contact_person TEXT, contact_phone TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT, unit_id INTEGER);
    CREATE TABLE purchase_orders (
      id INTEGER PRIMARY KEY, order_no TEXT, order_date TEXT, supplier_id INTEGER, supplier_name TEXT,
      contract_code TEXT, expected_delivery_date TEXT, status TEXT,
      total_amount NUMERIC, completion_percentage NUMERIC, contact_person TEXT, contact_phone TEXT,
      remarks TEXT, created_by INTEGER, created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE TABLE purchase_order_items (
      id INTEGER PRIMARY KEY, order_id INTEGER, material_id INTEGER, material_code TEXT, material_name TEXT,
      specification TEXT, unit_id INTEGER, quantity NUMERIC, price NUMERIC, amount NUMERIC,
      received_quantity NUMERIC, warehoused_quantity NUMERIC, unqualified_quantity NUMERIC, remarks TEXT
    );
    CREATE INDEX purchase_order_items_order_id ON purchase_order_items(order_id);
    INSERT INTO suppliers VALUES (1, '测试供应商甲', 'SUP-A', '联系甲', '10000'), (2, '测试供应商乙', 'SUP-B', '联系乙', '20000');
    INSERT INTO units VALUES (1, '个'), (2, '米');
    INSERT INTO materials VALUES (1, 'CMP-A', '合成零件', 'TEST', 1);
  `);
  queries = [];
  db.pool.query.mockImplementation(async (sql, values = []) => {
    queries.push({ sql, values });
    return [fixture.prepare(sql).all(...values)];
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  fixture.close();
});

function insert(table, row) {
  const columns = Object.keys(row);
  fixture
    .prepare(
      `INSERT INTO ${table} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`
    )
    .run(...Object.values(row));
}

function seedOrder(id, overrides = {}, items = [{ quantity: 10, received_quantity: 0 }]) {
  insert('purchase_orders', {
    id,
    order_no: `PO-${id}`,
    order_date: '2026-11-01',
    supplier_id: 1,
    supplier_name: '历史供应商甲',
    contract_code: 'TEST-CONTRACT',
    expected_delivery_date: '2026-11-05',
    status: 'approved',
    total_amount: 10,
    remarks: '合成采购订单',
    created_by: 7,
    created_at: `2026-11-01 00:${String(id % 60).padStart(2, '0')}:00`,
    updated_at: '2026-11-01 00:00:00',
    deleted_at: null,
    ...overrides,
  });
  items.forEach((item, index) =>
    insert('purchase_order_items', {
      id: id * 1000 + index,
      order_id: id,
      material_id: 1,
      material_code: `CMP-${id}-${index}`,
      material_name: '合成零件',
      specification: 'TEST-SPEC',
      unit_id: 1,
      price: 1,
      amount: 10,
      warehoused_quantity: 0,
      unqualified_quantity: 0,
      remarks: '',
      ...item,
    })
  );
}

function seedDeadlineFixture() {
  seedOrder(1, { order_no: 'PO-LATE', order_date: '2026-10-01' });
  seedOrder(
    2,
    { order_no: 'PO-RECEIVED', expected_delivery_date: '2026-11-04', status: 'received' },
    [{ quantity: 10, received_quantity: 10 }]
  );
  seedOrder(3, { expected_delivery_date: '2026-11-07' });
  seedOrder(4, { expected_delivery_date: '2026-11-08' });
  seedOrder(5, { status: 'completed', expected_delivery_date: '2026-11-03' });
  seedOrder(6, { status: 'cancelled', expected_delivery_date: '2026-11-02' });
  seedOrder(7, { expected_delivery_date: null });
  seedOrder(8, { status: 'confirmed', expected_delivery_date: '2026-11-01' });
  seedOrder(9, { expected_delivery_date: '2026-11-09' });
  seedOrder(10, { expected_delivery_date: '2026-11-02' }, []);
  seedOrder(11, { expected_delivery_date: '2026-11-06' }, [
    { quantity: 10, received_quantity: 100, unit_id: 1 },
    { quantity: 10, received_quantity: 0, unit_id: 2 },
  ]);
  seedOrder(12, { expected_delivery_date: '2026-10-01', deleted_at: '2026-11-02' });
  seedOrder(13, { supplier_id: 2, created_by: 8, expected_delivery_date: '2026-11-01' });
}

async function query(queryValues = {}) {
  const request = {
    query: queryValues,
    user: { id: 7 },
    userPermissions: ['purchase:orders:view'],
  };
  const response = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
  await getOrders(request, response);
  return { request, response, body: response.json.mock.calls[0]?.[0] };
}

describe('purchase overdue summary executes the scoped business SQL', () => {
  test('counts all filtered overdue orders, retains missing dates and distinguishes unreceived from received', async () => {
    seedDeadlineFixture();
    const { body } = await query({
      view: 'summary',
      overdue: true,
      asOfDate: '2026-11-07',
      pageSize: 100,
    });
    expect(body.success).toBe(true);
    expect(body.data).toMatchObject({
      total: 6,
      statistics: {
        total: 6,
        baseMatchCount: 12,
        overdueCount: 6,
        pendingDeliveryOverdueCount: 4,
        receivedButOpenOverdueCount: 1,
        unknownFulfillmentOverdueCount: 1,
        missingDeliveryDateCount: 1,
        openMissingDeliveryDateCount: 1,
      },
      overdueSummary: {
        asOfDate: '2026-11-07',
        filteredToOverdue: true,
        assessmentStatus: 'missing_delivery_dates',
      },
    });
    expect(body.data.list.map((row) => row.id)).toEqual([13, 8, 10, 2, 1, 11]);
    expect(body.data).not.toHaveProperty('items');
    expect(body.data.list[0]).not.toHaveProperty('items');
    expect(body.data.list.find((row) => row.id === 2)).toMatchObject({
      itemCount: 1,
      pendingDeliveryItemCount: 0,
      fulfillmentStage: 'received_but_open',
      overdueDays: 3,
    });
    expect(body.data.list.find((row) => row.id === 10)).toMatchObject({
      itemCount: 0,
      fulfillmentStage: 'no_items',
    });
    expect(queries).toHaveLength(2);
    expect(queries.every(({ sql }) => /^\s*SELECT/i.test(sql))).toBe(true);
    expect(queries.some(({ sql }) => /SELECT poi\.\*/.test(sql))).toBe(false);
  });

  test('each page shares totals and statistics without repeating or losing an overdue order', async () => {
    seedDeadlineFixture();
    const seen = [];
    for (const page of [1, 2, 3, 4]) {
      const { body } = await query({ view: 'summary', overdue: 'true', page, pageSize: 2 });
      expect(body.success).toBe(true);
      expect(body.data).toMatchObject({ total: 6, page, pageSize: 2, totalPages: 3 });
      expect(body.data.statistics.overdueCount).toBe(6);
      expect(body.data.statistics.missingDeliveryDateCount).toBe(1);
      if (page === 4) expect(body.data.list).toHaveLength(0);
      seen.push(...body.data.list.map((row) => row.id));
    }
    expect(seen).toEqual([13, 8, 10, 2, 1, 11]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test('uses the project local date by default and applies the supplied cutoff when querying history', async () => {
    seedOrder(1, { expected_delivery_date: '2026-11-07' });
    const today = await query({ view: 'summary', overdue: true });
    expect(currentDateString).toHaveBeenCalled();
    expect(today.body.data.total).toBe(0);
    const tomorrow = await query({ view: 'summary', overdue: true, asOfDate: '2026-11-08' });
    expect(tomorrow.body.data.list[0]).toMatchObject({ isOverdue: true, overdueDays: 1 });
  });

  test('unset and zero expected delivery dates stay unassessed instead of becoming overdue', async () => {
    seedOrder(1, { expected_delivery_date: '2026-11-09' });
    seedOrder(2, { expected_delivery_date: '2026-11-02' });
    seedOrder(3, { expected_delivery_date: '0000-00-00' });
    seedOrder(4, { expected_delivery_date: null });
    const { body } = await query({ view: 'summary', overdue: true });
    expect(body.data.list.map((row) => row.id)).toEqual([2]);
    expect(body.data.list.map((row) => row.expectedDeliveryDate)).toEqual(['2026-11-02']);
    expect(body.data.statistics.missingDeliveryDateCount).toBe(2);
    expect(body.data.overdueSummary.deliveryDatePolicy).toContain('未设置时无法判断逾期');
  });

  test('compares each outstanding line instead of adding quantities across units or offsetting another line', async () => {
    seedOrder(1, {}, [
      { quantity: 10, received_quantity: 100, unit_id: 1 },
      { quantity: 10, received_quantity: 0, unit_id: 2 },
    ]);
    const { body } = await query({ view: 'summary', overdue: true });
    expect(body.data.list[0]).toMatchObject({
      itemCount: 2,
      pendingDeliveryItemCount: 1,
      fulfillmentStage: 'pending_delivery',
    });
    expect(body.data.statistics).toMatchObject({
      pendingDeliveryOverdueCount: 1,
      receivedButOpenOverdueCount: 0,
    });
    expect(body.data.list[0]).not.toHaveProperty('pendingQuantity');
  });

  test('calculates calendar days correctly across leap day', async () => {
    seedOrder(1, { expected_delivery_date: '2024-02-28' });
    const { body } = await query({ view: 'summary', overdue: true, asOfDate: '2024-03-01' });
    expect(body.data.list[0].overdueDays).toBe(2);
  });

  test('combines status, keyword and order-date filters with the deadline filter', async () => {
    seedDeadlineFixture();
    const { body } = await query({
      view: 'summary',
      overdue: true,
      status: 'approved',
      keyword: 'PO',
      startDate: '2026-11-01',
      endDate: '2026-11-01',
    });
    expect(body.data.statistics).toMatchObject({
      baseMatchCount: 7,
      overdueCount: 3,
      missingDeliveryDateCount: 1,
    });
    expect(body.data.list.map((row) => row.id)).toEqual([13, 10, 11]);
  });

  test('keeps empty and missing-date assessments distinct from an all-on-time claim', async () => {
    const empty = await query({ view: 'summary', overdue: true });
    expect(empty.body.data).toMatchObject({
      total: 0,
      list: [],
      overdueSummary: { assessmentStatus: 'no_matching_orders' },
    });
    seedOrder(1, { expected_delivery_date: null });
    const missing = await query({ view: 'summary', overdue: true });
    expect(missing.body.data).toMatchObject({
      total: 0,
      list: [],
      statistics: {
        baseMatchCount: 1,
        overdueCount: 0,
        missingDeliveryDateCount: 1,
        openMissingDeliveryDateCount: 1,
      },
      overdueSummary: { assessmentStatus: 'missing_delivery_dates' },
    });
  });

  test('orders without valid quantities remain unknown rather than being classified as delivered', async () => {
    seedOrder(1, {}, [{ quantity: null, received_quantity: 0 }]);
    const { body } = await query({ view: 'summary', overdue: true });
    expect(body.data.list[0]).toMatchObject({
      invalidQuantityItemCount: 1,
      fulfillmentStage: 'invalid_items',
    });
    expect(body.data.statistics).toMatchObject({
      receivedButOpenOverdueCount: 0,
      unknownFulfillmentOverdueCount: 1,
    });
  });

  test('uses ScopeGuard read policy without adding a private owner filter', async () => {
    seedOrder(1, { created_by: 7 });
    seedOrder(2, { created_by: 8 });
    const applyScope = jest.spyOn(ScopeGuard, 'applyListScope');
    const { body, request } = await query({ view: 'summary', overdue: true });
    expect(body.data.total).toBe(2);
    expect(body.data.list.map((row) => row.id)).toEqual([2, 1]);
    expect(applyScope).toHaveBeenCalledWith(request, 'purchase_order', {
      tableAlias: 'o',
      ownerAlias: 'purchase_order_owner_scope',
      accessMode: 'read',
    });
    expect(queries.every(({ sql }) => !/o\.created_by\s*=/.test(sql))).toBe(true);
  });

  test('applies the returned scope joins, predicates and parameters to both aggregate and page SQL', async () => {
    seedDeadlineFixture();
    fixture.exec(
      'CREATE TABLE allowed_suppliers (id INTEGER PRIMARY KEY); INSERT INTO allowed_suppliers VALUES (1);'
    );
    jest.spyOn(ScopeGuard, 'applyListScope').mockResolvedValue({
      join: ' INNER JOIN allowed_suppliers scoped_supplier ON scoped_supplier.id = o.supplier_id ',
      where: ' AND scoped_supplier.id = ?',
      params: [1],
    });
    const { body } = await query({ view: 'summary', overdue: true, pageSize: 100 });
    expect(body.data.statistics).toMatchObject({
      baseMatchCount: 11,
      overdueCount: 5,
      missingDeliveryDateCount: 1,
    });
    expect(body.data.list.some((row) => row.id === 13)).toBe(false);
    expect(
      queries.every(
        ({ sql, values }) => sql.includes('INNER JOIN allowed_suppliers') && values.at(-1) === 1
      )
    ).toBe(true);
  });

  test('scope failure stops SQL and the summary still passes through existing field desensitization', async () => {
    jest.spyOn(ScopeGuard, 'applyListScope').mockRejectedValueOnce(new Error('scope unavailable'));
    const denied = await query({ view: 'summary', overdue: true });
    expect(denied.body.success).toBe(false);
    expect(queries).toHaveLength(0);
    seedOrder(1);
    const permitted = await query({ view: 'summary', overdue: true });
    expect(permitted.body.success).toBe(true);
    expect(desensitizeDataForUser).toHaveBeenCalledWith(
      permitted.body.data.list,
      { id: 7 },
      'view',
      ['purchase:orders:view']
    );
    expect(desensitizeDataForUser).toHaveBeenCalledWith(
      permitted.body.data.statistics,
      { id: 7 },
      'view',
      ['purchase:orders:view']
    );
  });

  test('a large source remains a bounded single summary list without loading item payloads', async () => {
    for (let id = 1; id <= 100; id++) {
      seedOrder(
        id,
        { remarks: '订单长备注'.repeat(10000) },
        Array.from({ length: 200 }, (_, index) => ({
          quantity: 10,
          received_quantity: index < 150 ? 10 : 0,
          remarks: '明细长备注'.repeat(100),
        }))
      );
    }
    const { body } = await query({ view: 'summary', overdue: true, pageSize: 100 });
    expect(body.success).toBe(true);
    expect(body.data.list).toHaveLength(100);
    expect(
      body.data.list.every((row) => row.itemCount === 200 && row.pendingDeliveryItemCount === 50)
    ).toBe(true);
    expect(body.data).not.toHaveProperty('items');
    expect(JSON.stringify(body.data).length).toBeLessThan(48000);
    expect(queries).toHaveLength(2);
    expect(queries.every(({ sql }) => !/SELECT\s+(?:o|poi)\.\*/.test(sql))).toBe(true);
  });
});

test('the original full list and material details remain available without summary parameters', async () => {
  seedOrder(1, {}, [{ quantity: 10, received_quantity: 2 }]);
  const { body } = await query({});
  expect(body.success).toBe(true);
  expect(body.data.items).toEqual(body.data.list);
  expect(body.data.list[0].items[0]).toMatchObject({
    materialCode: 'CMP-1-0',
    quantity: 10,
    receivedQuantity: 2,
  });
  expect(body.data).not.toHaveProperty('overdueSummary');
  expect(body.data.statistics).not.toHaveProperty('overdueCount');
  expect(queries.some(({ sql }) => /SELECT poi\.\*/.test(sql))).toBe(true);
});

test.each([false, 'false'])(
  'an explicit %j deadline flag keeps the complete filtered summary',
  async (overdue) => {
    seedDeadlineFixture();
    const { body } = await query({ view: 'summary', overdue, pageSize: 100 });
    expect(body.data.total).toBe(12);
    expect(body.data.statistics.overdueCount).toBe(6);
    expect(body.data.overdueSummary.filteredToOverdue).toBe(false);
  }
);

test.each([
  { overdue: '1 OR 1=1' },
  { overdue: ['true'] },
  { asOfDate: '2026-02-30' },
  { asOfDate: '2026-11-07T00:00:00Z' },
  { asOfDate: "2026-11-07' OR 1=1" },
  { view: 'raw' },
])('rejects invalid query parameters before SQL: %j', async (parameters) => {
  const { response, body } = await query({ view: 'summary', ...parameters });
  expect(response.status).toHaveBeenCalledWith(400);
  expect(body).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
  expect(queries).toHaveLength(0);
});

test('legacy NG-* imported orders are excluded from top KPI statistics unless explicitly searched, while keeping exact pagination total', async () => {
  seedOrder(1, { order_no: 'PO-20261201', status: 'completed', total_amount: 100 });
  seedOrder(2, { order_no: 'NG-PO-20260101', status: 'completed', total_amount: 9999999 });

  const { body } = await query({});
  expect(body.success).toBe(true);
  expect(body.data.total).toBe(2);
  expect(body.data.statistics).toMatchObject({
    total: 1,
    totalAmount: 100,
    completedCount: 1,
  });

  const { body: ngSearchBody } = await query({ keyword: 'NG-PO-' });
  expect(ngSearchBody.data.total).toBe(1);
  expect(ngSearchBody.data.statistics).toMatchObject({
    total: 1,
    totalAmount: 9999999,
    completedCount: 1,
  });
});
