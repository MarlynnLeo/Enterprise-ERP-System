const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/config/db', () => ({ pool: {} }));
const service = require('../../src/services/InventoryValuationAdjustmentService');
let database, connection;

beforeEach(() => {
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE inventory_ledger(id INTEGER PRIMARY KEY,posting_document_id INTEGER,quantity NUMERIC,unit_cost NUMERIC,total_value NUMERIC);
    CREATE TABLE inventory_valuation_adjustments(id INTEGER PRIMARY KEY,ledger_id INTEGER,posting_document_id INTEGER,
      adjustment_type TEXT,old_unit_cost NUMERIC,new_unit_cost NUMERIC,value_delta NUMERIC,reason TEXT,actor_id INTEGER,actor_label TEXT,created_at TEXT);
  `);
  connection = {
    execute: async (sql, values = []) => {
      const query = sql.replace(/ FOR UPDATE/g, '').replace(/NOW\(\)/g, 'CURRENT_TIMESTAMP');
      const statement = database.prepare(query);
      if (/^\s*SELECT/.test(query)) return [statement.all(...values)];
      const result = statement.run(...values);
      return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
    },
  };
});
afterEach(() => database.close());

test('exact amount corrects a cent residual even when the unit cost is unchanged', async () => {
  database.exec('INSERT INTO inventory_ledger VALUES(1,10,-181600,0.103906,18869.33)');
  const result = await service.record(connection, {
    ledgerId: 1,
    newUnitCost: 0.103906,
    newTotalValue: 18869.3,
  });
  expect(result).toMatchObject({ valueDelta: 0.03, newUnitCost: 0.103906 });
  expect(database.prepare('SELECT total_value FROM inventory_ledger').get().total_value).toBe(
    18869.33
  );
  expect(
    database.prepare('SELECT value_delta FROM inventory_valuation_adjustments').get().value_delta
  ).toBe(0.03);
});

test('large wrong deductions are corrected against frozen monetary value', async () => {
  database.exec('INSERT INTO inventory_ledger VALUES(1,10,-2660,620544.341024,1650647947.12)');
  const result = await service.record(connection, {
    ledgerId: 1,
    newUnitCost: 0.01,
    newTotalValue: 26.6,
  });
  expect(result.valueDelta).toBe(1650647920.52);
  const repeated = await service.record(connection, {
    ledgerId: 1,
    newUnitCost: 0.01,
    newTotalValue: 26.6,
  });
  expect(repeated.skipped).toBe(true);
  expect(database.prepare('SELECT COUNT(*) n FROM inventory_valuation_adjustments').get().n).toBe(
    1
  );
});

test('a later cost change subtracts prior effective adjustments exactly once', async () => {
  database.exec('INSERT INTO inventory_ledger VALUES(1,10,10,1,10)');
  expect((await service.record(connection, { ledgerId: 1, newUnitCost: 2 })).valueDelta).toBe(10);
  expect((await service.record(connection, { ledgerId: 1, newUnitCost: 3 })).valueDelta).toBe(10);
  expect((await service.record(connection, { ledgerId: 1, newUnitCost: 3 })).skipped).toBe(true);
});

test('one micro-unit cost change on a large quantity retains its actual monetary adjustment', async () => {
  database.exec('INSERT INTO inventory_ledger VALUES(1,10,100000,1,100000)');
  expect(
    (await service.record(connection, { ledgerId: 1, newUnitCost: 1.000001 })).valueDelta
  ).toBe(0.1);
});

test('one stored micro-unit monetary adjustment is not discarded by the noise threshold', async () => {
  database.exec('INSERT INTO inventory_ledger VALUES(1,10,1,1,1)');
  expect(
    (await service.record(connection, { ledgerId: 1, newUnitCost: 1.000001 })).valueDelta
  ).toBe(0.000001);
});

test.each([-1, Infinity, 'bad'])(
  'invalid explicit valuation amount is rejected: %p',
  async (newTotalValue) => {
    database.exec('INSERT INTO inventory_ledger VALUES(1,10,10,1,10)');
    await expect(
      service.record(connection, { ledgerId: 1, newUnitCost: 1, newTotalValue })
    ).rejects.toThrow();
    expect(database.prepare('SELECT COUNT(*) n FROM inventory_valuation_adjustments').get().n).toBe(
      0
    );
  }
);
