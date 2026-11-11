/* global jest, beforeEach, afterEach, test, expect */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DatabaseSync } = require('node:sqlite');
const espree = require('espree');

jest.mock('../../src/config/db', () => ({
  pool: { execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), error: jest.fn(), warn: jest.fn() },
}));
jest.mock('../../src/utils/userUtils', () => ({
  resolveActorLabel: jest.fn(async (_, value) => value || '仓管'),
}));

const db = require('../../src/config/db');
const InventoryYearEndService = require('../../src/services/business/InventoryYearEndService');
const BusinessError = require('../../src/utils/BusinessError');
const { ResponseHandler } = require('../../src/utils/responseHandler');
let fixture;
let connection;
let transactionActive;
const params = { year: 2026, operator: '仓管' };

beforeEach(() => {
  jest.clearAllMocks();
  fixture = new DatabaseSync(':memory:');
  transactionActive = false;
  fixture.exec(`
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT, unit_id INTEGER, cost_price NUMERIC);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE locations (id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE inventory_ledger (id INTEGER PRIMARY KEY, material_id INTEGER, location_id INTEGER,
      quantity NUMERIC, total_value NUMERIC, unit_cost NUMERIC, transaction_date TEXT, created_at TEXT);
    CREATE TABLE inventory_valuation_adjustments (id INTEGER PRIMARY KEY, ledger_id INTEGER,
      value_delta NUMERIC, created_at TEXT);
    CREATE TABLE inventory_year_end_balances (id INTEGER PRIMARY KEY, year INTEGER, material_id INTEGER,
      location_id INTEGER, opening_quantity NUMERIC, opening_value NUMERIC, inbound_quantity NUMERIC,
      inbound_value NUMERIC, outbound_quantity NUMERIC, outbound_value NUMERIC,
      closing_quantity NUMERIC, closing_value NUMERIC, is_frozen INTEGER, frozen_by TEXT, frozen_at TEXT,
      UNIQUE(year, material_id, location_id));
    CREATE TABLE operation_logs (id INTEGER PRIMARY KEY, module TEXT, operation TEXT, username TEXT, request_data TEXT, created_at TEXT);
    INSERT INTO units VALUES (1, '件');
    INSERT INTO locations VALUES (1, '仓库一'), (2, '仓库二');
    INSERT INTO materials VALUES (1, 'M001', '原料甲', '', 1, 10), (2, 'M002', '原料乙', '', 1, 10);
  `);
  const query = async (rawSql, values = []) => {
    if (/^SET TRANSACTION ISOLATION LEVEL REPEATABLE READ/.test(rawSql)) return [{}];
    if (/FOR UPDATE/.test(rawSql) && !transactionActive)
      throw new Error('Locking validation must run inside a transaction');
    const sql = rawSql.replace(/ FOR UPDATE/g, '').replace(/NOW\(\)/g, 'CURRENT_TIMESTAMP');
    const statement = fixture.prepare(sql);
    if (/^\s*(SELECT|WITH)/i.test(sql)) return [statement.all(...values)];
    const result = statement.run(...values);
    return [{ affectedRows: Number(result.changes), insertId: Number(result.lastInsertRowid) }];
  };
  connection = {
    execute: jest.fn(query),
    beginTransaction: jest.fn(async () => {
      fixture.exec('BEGIN');
      transactionActive = true;
    }),
    commit: jest.fn(async () => {
      fixture.exec('COMMIT');
      transactionActive = false;
    }),
    rollback: jest.fn(async () => {
      if (transactionActive) fixture.exec('ROLLBACK');
      transactionActive = false;
    }),
    release: jest.fn(),
  };
  db.pool.getConnection.mockResolvedValue(connection);
  db.pool.execute.mockImplementation(query);
});

afterEach(() => fixture.close());

function ledger({
  materialId = 1,
  locationId = 1,
  quantity = 10,
  value = 100,
  unitCost = 0,
  date = '2026-06-01',
  createdAt = '2026-06-01 08:00:00',
} = {}) {
  fixture
    .prepare(
      `INSERT INTO inventory_ledger
    (material_id, location_id, quantity, total_value, unit_cost, transaction_date, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(materialId, locationId, quantity, value, unitCost, date, createdAt);
}

function balance({
  year = 2026,
  materialId = 1,
  locationId = 1,
  openingQuantity = 0,
  openingValue = 0,
  inboundQuantity = 10,
  inboundValue = 100,
  outboundQuantity = 0,
  outboundValue = 0,
  closingQuantity = 10,
  closingValue = 100,
  frozen = 0,
} = {}) {
  fixture
    .prepare(
      `INSERT INTO inventory_year_end_balances
    (year, material_id, location_id, opening_quantity, opening_value, inbound_quantity, inbound_value,
    outbound_quantity, outbound_value, closing_quantity, closing_value, is_frozen)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      year,
      materialId,
      locationId,
      openingQuantity,
      openingValue,
      inboundQuantity,
      inboundValue,
      outboundQuantity,
      outboundValue,
      closingQuantity,
      closingValue,
      frozen
    );
}

const snapshot = (table) => fixture.prepare(`SELECT * FROM ${table} ORDER BY id`).all();
const negativeValueMovements = () => {
  ledger({ quantity: 10, value: 50 });
  ledger({ quantity: -5, value: 75 });
};

function valuation(ledgerId, valueDelta, createdAt = '2026-11-11 10:00:00') {
  fixture
    .prepare(
      'INSERT INTO inventory_valuation_adjustments(ledger_id,value_delta,created_at) VALUES(?,?,?)'
    )
    .run(ledgerId, valueDelta, createdAt);
}

test('year-end incorporates an outbound valuation correction without inflating inbound value', async () => {
  negativeValueMovements();
  valuation(2, 50);
  const before = snapshot('inventory_ledger');
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.canExecute).toBe(true);
  expect(preview.summary).toMatchObject({
    inboundValue: 50,
    outboundValue: 25,
    closingQuantity: 5,
    closingValue: 25,
  });
  expect(snapshot('inventory_ledger')).toEqual(before);
});

test('a corrected full-batch cent residual can be generated and frozen', async () => {
  ledger({ quantity: 10, value: 100 });
  ledger({ quantity: -10, value: 100.03 });
  valuation(2, 0.03);
  await InventoryYearEndService.executeYearEndClosing(params);
  await InventoryYearEndService.freezeYearEndBalance(params);
  expect(
    fixture
      .prepare('SELECT closing_quantity,closing_value,is_frozen FROM inventory_year_end_balances')
      .get()
  ).toMatchObject({ closing_quantity: 0, closing_value: 0, is_frozen: 1 });
});

test('current-year revaluation of prior-year stock does not replace the frozen opening', async () => {
  ledger({ quantity: 10, value: 100, date: '2025-06-01' });
  balance({ year: 2025, closingQuantity: 10, closingValue: 100, frozen: 1 });
  valuation(1, -20);
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.summary).toMatchObject({
    openingQuantity: 10,
    openingValue: 100,
    outboundValue: 20,
    closingValue: 80,
  });
});

test('prior-year valuation enters an unfrozen ledger-based opening once', async () => {
  ledger({ quantity: 10, value: 100, date: '2025-06-01' });
  valuation(1, 20, '2025-10-01 10:00:00');
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.summary).toMatchObject({
    openingQuantity: 10,
    openingValue: 120,
    inboundValue: 0,
    closingValue: 120,
  });
});

test('future-year adjustments do not change the current closing', async () => {
  ledger({ quantity: 10, value: 100 });
  valuation(1, 20, '2027-01-01 10:00:00');
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).summary.closingValue).toBe(
    100
  );
});

test('zero-quantity negative opening value is retained as an explicit anomaly', async () => {
  ledger({ quantity: 10, value: 50, date: '2025-06-01' });
  ledger({ quantity: -10, value: 75, date: '2025-06-02' });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.integrity.negativeValueCount).toBe(1);
  expect(preview.summary).toMatchObject({
    openingQuantity: 0,
    openingValue: -25,
    closingValue: -25,
  });
});

test('multiple valuation adjustments do not multiply movement quantities or amounts', async () => {
  ledger({ quantity: 10, value: 100 });
  ledger({ quantity: -3, value: 45 });
  valuation(2, 10);
  valuation(2, 5);
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).summary).toMatchObject({
    inboundQuantity: 10,
    outboundQuantity: 3,
    inboundValue: 100,
    outboundValue: 30,
    closingValue: 70,
  });
});

test('same-year inbound valuation adjusts inbound value with unchanged quantity', async () => {
  ledger({ quantity: 10, value: 100 });
  valuation(1, -20);
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).summary).toMatchObject({
    inboundQuantity: 10,
    inboundValue: 80,
    closingQuantity: 10,
    closingValue: 80,
  });
});

test('an explicit posted zero value is not replaced by reference cost before valuation', async () => {
  ledger({ quantity: 10, value: 0, unitCost: 1 });
  valuation(1, 20);
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).summary).toMatchObject({
    inboundValue: 20,
    closingValue: 20,
  });
});

test('preview blocks positive quantity with negative value and reports the real amount', async () => {
  negativeValueMovements();
  const before = snapshot('inventory_ledger');
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.canExecute).toBe(false);
  expect(preview.summary).toMatchObject({ closingQuantity: 5, closingValue: -25 });
  expect(preview.checks.find((item) => item.key === 'negative_value')).toMatchObject({
    passed: false,
    count: 1,
  });
  expect(preview.integrity).toMatchObject({
    affectedRecords: 1,
    negativeQuantityCount: 0,
    negativeValueCount: 1,
  });
  expect(preview.integrity.samples[0]).toMatchObject({ closingQuantity: 5, closingValue: -25 });
  expect(preview.integrity.guidance).toContain('财务');
  expect(snapshot('inventory_ledger')).toEqual(before);
  expect(snapshot('inventory_year_end_balances')).toEqual([]);
});

test('zero quantity with a negative residual value also blocks closing', async () => {
  ledger({ quantity: 5, value: 50 });
  ledger({ quantity: -5, value: 75 });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.summary).toMatchObject({ closingQuantity: 0, closingValue: -25 });
  expect(preview.canExecute).toBe(false);
  await expect(InventoryYearEndService.executeYearEndClosing(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
    httpStatus: 409,
  });
});

test('an anomaly beyond the first 100 preview rows still blocks and remains identifiable', async () => {
  for (let id = 3; id <= 103; id++) {
    fixture
      .prepare('INSERT INTO materials VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, `N${String(id).padStart(3, '0')}`, '测试物料', '', 1, 10);
    ledger({ materialId: id, quantity: 10, value: 100 });
  }
  ledger({ materialId: 103, quantity: -5, value: 150 });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.rows).toHaveLength(100);
  expect(preview.rows.every((row) => row.closingValue >= 0)).toBe(true);
  expect(preview.canExecute).toBe(false);
  expect(preview.integrity.negativeValueCount).toBe(1);
  expect(preview.integrity.samples[0]).toMatchObject({ materialId: 103, closingValue: -50 });
});

test('execute rejects negative value before replacing an existing generated snapshot', async () => {
  negativeValueMovements();
  balance({ closingQuantity: 7, closingValue: 70 });
  const before = snapshot('inventory_year_end_balances');
  const ledgerBefore = snapshot('inventory_ledger');
  await expect(InventoryYearEndService.executeYearEndClosing(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
    details: { negativeValueCount: 1, source: '当前库存流水' },
  });
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
  expect(snapshot('inventory_ledger')).toEqual(ledgerBefore);
  expect(snapshot('operation_logs')).toEqual([]);
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.rollback).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
});

test('negative quantity remains blocked even when its closing value is positive', async () => {
  ledger({ quantity: 5, value: 100 });
  ledger({ quantity: -10, value: 50 });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.canExecute).toBe(false);
  await expect(InventoryYearEndService.executeYearEndClosing(params)).rejects.toMatchObject({
    details: { negativeQuantityCount: 1, negativeValueCount: 0 },
  });
  expect(snapshot('inventory_year_end_balances')).toEqual([]);
});

test('a previously healthy preview cannot authorize execute after a new costly outbound', async () => {
  ledger();
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).canExecute).toBe(true);
  ledger({ quantity: -5, value: 125 });
  await expect(InventoryYearEndService.executeYearEndClosing(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
  });
  expect(snapshot('inventory_year_end_balances')).toEqual([]);
});

test('healthy execute retains prior frozen opening, date fallback and material-only openings', async () => {
  balance({
    year: 2025,
    openingQuantity: 0,
    openingValue: 0,
    inboundQuantity: 0,
    inboundValue: 0,
    closingQuantity: 4,
    closingValue: 40,
    frozen: 1,
  });
  balance({
    year: 2025,
    materialId: 2,
    openingQuantity: 0,
    openingValue: 0,
    inboundQuantity: 0,
    inboundValue: 0,
    closingQuantity: 2,
    closingValue: 20,
    frozen: 1,
  });
  ledger({ quantity: 99, value: 999, date: '2025-12-01' });
  ledger({ quantity: 10, value: 100, date: '2026-01-02' });
  ledger({ quantity: -5, value: 50, date: null, createdAt: '2026-06-01 08:00:00' });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  const beforeLedger = snapshot('inventory_ledger');
  const result = await InventoryYearEndService.executeYearEndClosing(params);
  expect(result.recordCount).toBe(2);
  expect(
    fixture
      .prepare(
        'SELECT closing_quantity, closing_value FROM inventory_year_end_balances WHERE year=2026 AND material_id=1'
      )
      .get()
  ).toEqual({ closing_quantity: 9, closing_value: 90 });
  expect(
    fixture
      .prepare(
        'SELECT closing_quantity, closing_value FROM inventory_year_end_balances WHERE year=2026 AND material_id=2'
      )
      .get()
  ).toEqual({ closing_quantity: 2, closing_value: 20 });
  expect(preview.summary).toMatchObject({ closingQuantity: 11, closingValue: 110 });
  expect(snapshot('inventory_ledger')).toEqual(beforeLedger);
  expect(connection.commit).toHaveBeenCalledTimes(1);
});

test('a zero-value quantity remains a warning and can legitimately execute and freeze', async () => {
  fixture.exec('UPDATE materials SET cost_price=0 WHERE id=1');
  ledger({ quantity: 10, value: 0, unitCost: 0 });
  const preview = await InventoryYearEndService.previewYearEndClosing(2026);
  expect(preview.canExecute).toBe(true);
  expect(preview.checks.find((item) => item.key === 'zero_value').message).toContain('1 条');
  await InventoryYearEndService.executeYearEndClosing(params);
  await InventoryYearEndService.freezeYearEndBalance(params);
  expect(
    fixture
      .prepare('SELECT closing_quantity, closing_value, is_frozen FROM inventory_year_end_balances')
      .get()
  ).toEqual({ closing_quantity: 10, closing_value: 0, is_frozen: 1 });
});

test('freeze refuses existing negative stored value even when current movements are healthy', async () => {
  ledger();
  balance({ closingValue: -25 });
  const before = snapshot('inventory_year_end_balances');
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    httpStatus: 409,
    details: { negativeValueCount: 1, source: '已生成结存' },
  });
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
  expect(snapshot('operation_logs')).toEqual([]);
});

test('direct freeze cannot hide a new negative source behind an old healthy stored balance', async () => {
  ledger();
  balance();
  ledger({ quantity: -5, value: 125 });
  const before = snapshot('inventory_year_end_balances');
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
    details: { source: '当前库存流水', negativeValueCount: 1 },
  });
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('freeze requires a fresh generated snapshot after a healthy source amount changes', async () => {
  ledger();
  balance();
  ledger({ quantity: 1, value: 10 });
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_STALE',
    httpStatus: 409,
    action: { route: '/inventory/year-end' },
  });
  expect(fixture.prepare('SELECT is_frozen FROM inventory_year_end_balances').get().is_frozen).toBe(
    0
  );
  await InventoryYearEndService.executeYearEndClosing(params);
  await InventoryYearEndService.freezeYearEndBalance(params);
  expect(
    fixture
      .prepare('SELECT closing_quantity, closing_value, is_frozen FROM inventory_year_end_balances')
      .get()
  ).toEqual({ closing_quantity: 11, closing_value: 110, is_frozen: 1 });
});

test('negative rows in a partially frozen year cannot be frozen further or modified', async () => {
  ledger();
  balance({ frozen: 1 });
  balance({ materialId: 2, closingValue: -1 });
  const before = snapshot('inventory_year_end_balances');
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
  });
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
});

test('regeneration remains atomic if a later balance insert fails', async () => {
  ledger();
  ledger({ materialId: 2, quantity: 2, value: 20 });
  balance({ closingQuantity: 7, closingValue: 70 });
  const before = snapshot('inventory_year_end_balances');
  fixture.exec(`CREATE TRIGGER reject_second_closing BEFORE INSERT ON inventory_year_end_balances
    WHEN NEW.material_id=2 BEGIN SELECT RAISE(ABORT, 'fixture detail failure'); END;`);
  await expect(InventoryYearEndService.executeYearEndClosing(params)).rejects.toThrow(
    'fixture detail failure'
  );
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
  expect(snapshot('operation_logs')).toEqual([]);
});

test('the existing precision tolerance accepts floating noise without rewriting source values', async () => {
  ledger({ quantity: 2, value: 0.3 });
  ledger({ quantity: -1, value: 0.1 });
  ledger({ quantity: -1, value: 0.2 });
  const before = snapshot('inventory_ledger');
  expect((await InventoryYearEndService.previewYearEndClosing(2026)).canExecute).toBe(true);
  await InventoryYearEndService.executeYearEndClosing(params);
  expect(snapshot('inventory_ledger')).toEqual(before);
});

test.each([7.008, 7.005])(
  'freeze accepts the persisted decimal rounding of fallback cost %s',
  async (openingCost) => {
    ledger({ quantity: 1, value: null, unitCost: openingCost, date: '2025-06-01' });
    ledger({ quantity: 2, value: null, unitCost: 2.004 });
    ledger({ quantity: -1, value: null, unitCost: 2.003 });
    const beforeLedger = snapshot('inventory_ledger');
    const preview = await InventoryYearEndService.previewYearEndClosing(2026);
    expect(preview.canExecute).toBe(true);
    expect(preview.rows[0]).toMatchObject({
      openingValue: openingCost,
      inboundValue: 4.008,
      outboundValue: 2.003,
    });
    await InventoryYearEndService.executeYearEndClosing(params);
    // SQLite has no DECIMAL scale and different tie rounding; seed the expected MySQL persisted values.
    fixture.exec(`UPDATE inventory_year_end_balances SET
      opening_value=7.01, inbound_value=4.01, outbound_value=2, closing_value=9.01`);
    await InventoryYearEndService.freezeYearEndBalance(params);
    expect(
      fixture
        .prepare(
          `SELECT opening_value, inbound_value, outbound_value, closing_quantity, closing_value, is_frozen
           FROM inventory_year_end_balances`
        )
        .get()
    ).toEqual({
      opening_value: 7.01,
      inbound_value: 4.01,
      outbound_value: 2,
      closing_quantity: 2,
      closing_value: 9.01,
      is_frozen: 1,
    });
    expect(snapshot('inventory_ledger')).toEqual(beforeLedger);
  }
);

test('decimal rounding still rejects a genuine cent difference in the generated snapshot', async () => {
  ledger({ quantity: 1, value: 0, unitCost: 7.008 });
  balance({ inboundQuantity: 1, inboundValue: 7, closingQuantity: 1, closingValue: 7 });
  const before = snapshot('inventory_year_end_balances');
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    errorCode: 'INVENTORY_YEAR_END_STALE',
    httpStatus: 409,
  });
  expect(snapshot('inventory_year_end_balances')).toEqual(before);
  expect(snapshot('operation_logs')).toEqual([]);
});

function yearEndHandler(routePath) {
  const source = fs.readFileSync(path.join(__dirname, '../../src/routes/inventory.js'), 'utf8');
  const ast = espree.parse(source, { ecmaVersion: 'latest', sourceType: 'commonjs' });
  let found;
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      node.callee.object.name === 'router' &&
      node.arguments[0]?.value === routePath
    ) {
      const handler = node.arguments.at(-1);
      found = source.slice(handler.start, handler.end);
    }
    Object.values(node).forEach((value) =>
      Array.isArray(value) ? value.forEach(visit) : visit(value)
    );
  };
  visit(ast);
  if (!found) throw new Error(`Year-end handler not found: ${routePath}`);
  return vm.runInNewContext(`(${found})`, {
    InventoryYearEndService,
    BusinessError,
    ResponseHandler,
    getUserIdentifierFromRequest: () => '仓管',
    logger: { error: () => {} },
  });
}

const response = () => ({
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(body) {
    this.body = body;
    return this;
  },
});

test.each(['/year-end/execute', '/year-end/freeze'])(
  '%s returns actionable structured 409 in production without changing balances',
  async (routePath) => {
    negativeValueMovements();
    balance({ closingValue: -25 });
    const before = snapshot('inventory_year_end_balances');
    const res = response();
    const oldEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      await yearEndHandler(routePath)({ body: { year: 2026 } }, res);
    } finally {
      process.env.NODE_ENV = oldEnv;
    }
    expect(res.statusCode).toBe(409);
    expect(res.body).toMatchObject({
      success: false,
      errorCode: 'INVENTORY_YEAR_END_INTEGRITY',
      action: { route: '/inventory/transaction', buttonText: '核对库存流水' },
      details: { negativeValueCount: 1, negativeQuantityCount: 0 },
    });
    expect(res.body.message).toContain('负金额');
    expect(res.body.details.samples[0].materialLabel).toBe('物料“M001”');
    expect(res.body.error).toBeUndefined();
    expect(snapshot('inventory_year_end_balances')).toEqual(before);
  }
);

test('preview route preserves the real negative number and blocking check in the HTTP contract', async () => {
  negativeValueMovements();
  const res = response();
  await yearEndHandler('/year-end/preview/:year')({ params: { year: '2026' } }, res);
  expect(res.statusCode).toBe(200);
  expect(res.body.data).toMatchObject({
    canExecute: false,
    summary: { closingValue: -25 },
    integrity: { negativeValueCount: 1 },
  });
});

test('an invalid stored numeric value cannot be frozen as a zero balance', async () => {
  ledger();
  balance({ closingValue: 'invalid' });
  await expect(InventoryYearEndService.freezeYearEndBalance(params)).rejects.toMatchObject({
    details: { invalidRecordsCount: 1 },
  });
  expect(
    fixture.prepare('SELECT closing_value, is_frozen FROM inventory_year_end_balances').get()
  ).toEqual({ closing_value: 'invalid', is_frozen: 0 });
});
