/* global beforeEach, describe, expect, jest, test */

const { DatabaseSync } = require('node:sqlite');

jest.mock('../../src/services/business/costAccounting/runtime', () => ({
  logger: { warn: jest.fn(), info: jest.fn(), error: jest.fn() },
  Precision: require('../../src/utils/precision'),
  BusinessError: require('../../src/utils/BusinessError'),
}));
jest.mock('../../src/services/InventoryValuationAdjustmentService', () => ({}));
jest.mock('../../src/services/InventoryPostingService', () => ({
  requireApprovedForTransaction: jest.fn(),
}));

const helpers = require('../../src/services/business/costAccounting/helpersMethods');
const actual = require('../../src/services/business/costAccounting/actualCostMethods');
const standard = require('../../src/services/business/costAccounting/standardCostMethods');

function createSqliteFixture() {
  const database = new DatabaseSync(':memory:');
  database.function('CONCAT', (...args) =>
    args.map((arg) => (arg == null ? '' : String(arg))).join('')
  );
  database.function('SUBSTRING_INDEX', (str, delim, count) => {
    if (str == null) return null;
    const text = String(str);
    const parts = text.split(String(delim));
    if (count > 0) return parts.slice(0, count).join(String(delim));
    if (count < 0) return parts.slice(count).join(String(delim));
    return '';
  });
  database.function('JSON_VALID', (value) => {
    try {
      JSON.parse(value);
      return 1;
    } catch {
      return 0;
    }
  });
  database.function('JSON_CONTAINS', (haystack, needle) => {
    try {
      const arr = JSON.parse(haystack);
      const target = JSON.parse(needle);
      return Array.isArray(arr) && arr.map(String).includes(String(target)) ? 1 : 0;
    } catch {
      return 0;
    }
  });
  database.function('CURDATE', () => '2026-11-17');

  database.exec(`
    CREATE TABLE production_tasks (id INTEGER PRIMARY KEY, plan_id INTEGER, quantity REAL, status TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, product_category_id INTEGER, cost_price REAL, deleted_at TEXT);
    CREATE TABLE standard_costs (id INTEGER PRIMARY KEY, material_id INTEGER, product_id INTEGER, standard_price REAL, status TEXT, effective_date TEXT, expiry_date TEXT);
    CREATE TABLE inventory_outbound (
      id INTEGER PRIMARY KEY, outbound_no TEXT, outbound_date TEXT, status TEXT,
      reference_type TEXT, reference_id INTEGER, production_task_id INTEGER,
      source_task_ids TEXT, created_at TEXT, deleted_at TEXT
    );
    CREATE TABLE inventory_outbound_items (
      id INTEGER PRIMARY KEY, outbound_id INTEGER, material_id INTEGER,
      quantity REAL, actual_quantity REAL, price REAL, total_amount REAL, source_tasks TEXT
    );
    CREATE TABLE inventory_inbound (
      id INTEGER PRIMARY KEY, inbound_no TEXT, inbound_date TEXT, inbound_type TEXT, status TEXT,
      reference_type TEXT, reference_id INTEGER, created_at TEXT, is_deleted INTEGER, deleted_at TEXT
    );
    CREATE TABLE inventory_inbound_items (
      id INTEGER PRIMARY KEY, inbound_id INTEGER, material_id INTEGER, quantity REAL
    );
    CREATE TABLE inventory_posting_documents (
      id INTEGER PRIMARY KEY, source_type TEXT, source_id INTEGER, source_no TEXT,
      posting_sequence INTEGER, posting_kind TEXT, finance_status TEXT
    );
    CREATE TABLE inventory_posting_lines (
      id INTEGER PRIMARY KEY, posting_document_id INTEGER, source_line_key TEXT,
      material_id INTEGER, signed_quantity REAL, unit_cost REAL, total_value REAL
    );
    CREATE TABLE inventory_ledger (
      id INTEGER PRIMARY KEY, posting_document_id INTEGER, posting_line_id INTEGER,
      material_id INTEGER, quantity REAL, unit_cost REAL, total_value REAL
    );
    CREATE TABLE inventory_valuation_adjustments (
      id INTEGER PRIMARY KEY, ledger_id INTEGER, value_delta REAL
    );
  `);

  const adaptSql = (sql) =>
    sql
      .replaceAll(
        'CONVERT(pl.source_line_key USING utf8mb4) COLLATE utf8mb4_unicode_ci',
        'pl.source_line_key'
      )
      .replaceAll('COLLATE utf8mb4_unicode_ci', 'COLLATE NOCASE')
      .replaceAll('CAST(ioi.id AS CHAR)', 'CAST(ioi.id AS TEXT)')
      .replaceAll('CAST(? AS JSON)', '?');

  const connection = {
    execute: async (sql, params = []) => [database.prepare(adaptSql(sql)).all(...params)],
  };

  return { database, connection };
}

function createCostContext() {
  return {
    ...helpers,
    ...actual,
    ...standard,
    COSTING_METHOD: { WEIGHTED_AVERAGE: 'weighted_average', STANDARD: 'standard' },
  };
}

describe('production outbound cost valuation from frozen postings and ledger', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('resolves pending outbound posting unit cost when material master cost_price is 0 and overrides stale cost_price with FIFO posting cost', async () => {
    const { database, connection } = createSqliteFixture();
    try {
      database.exec(`
        INSERT INTO production_tasks VALUES (13, NULL, 5, 'warehousing');
        INSERT INTO materials VALUES
          (9496, '200301232', '灯座 LED Trans', 87, 0.00, NULL),
          (15255, '3012007089', '白色灯珠', 99, 1.40, NULL);
        INSERT INTO inventory_outbound VALUES
          (5367, 'OUT261117001', '2026-11-17', 'completed', 'production_task', 13, 13, NULL, '2026-11-17 16:03:36', NULL);
        INSERT INTO inventory_outbound_items VALUES
          (32272, 5367, 9496, 5, 5, NULL, NULL, NULL),
          (32273, 5367, 15255, 5, 5, NULL, NULL, NULL);
        INSERT INTO inventory_posting_documents VALUES
          (8284, 'outbound', 5367, 'OUT261117001', 1, 'movement', 'pending');
        INSERT INTO inventory_posting_lines VALUES
          (8315, 8284, 'outbound:5367:item:32272:1:NG-OPEN-202608', 9496, -5, 0.01, 0.05),
          (8316, 8284, 'outbound:5367:item:32273:1:NG-OPEN-202608', 15255, -5, 3.325017, 16.625085);
      `);

      const context = createCostContext();
      const result = await context.calculateActualMaterialCost(connection, 13);

      expect(result.totalCost).toBeCloseTo(16.675085, 6);
      expect(result.details).toHaveLength(2);
      expect(result.details[0]).toMatchObject({
        materialCode: '200301232',
        quantity: 5,
        unitCost: 0.01,
        totalCost: 0.05,
      });
      expect(result.details[1]).toMatchObject({
        materialCode: '3012007089',
        quantity: 5,
        unitCost: 3.325017,
        totalCost: 16.625085,
      });
    } finally {
      database.close();
    }
  });

  test('combines FIFO splits and supplements while excluding rejected or reversed postings and honoring ledger valuation adjustments', async () => {
    const { database, connection } = createSqliteFixture();
    try {
      database.exec(`
        INSERT INTO production_tasks VALUES (20, NULL, 10, 'warehousing');
        INSERT INTO materials VALUES (101, 'M-101', '半成品A', 10, 0.00, NULL);
        INSERT INTO inventory_outbound VALUES
          (200, 'OUT-200', '2026-11-17', 'completed', 'production_task', 20, 20, NULL, '2026-11-17 10:00:00', NULL);
        INSERT INTO inventory_outbound_items VALUES
          (2001, 200, 101, 10, 10, NULL, NULL, NULL);

        -- Rejected first attempt must be ignored
        INSERT INTO inventory_posting_documents VALUES
          (301, 'outbound', 200, 'OUT-200', 1, 'movement', 'rejected'),
          (302, 'outbound', 200, 'OUT-200', 2, 'movement', 'approved'),
          (303, 'outbound_supplement', 200, 'OUT-200-S001', 1, 'movement', 'pending'),
          (304, 'outbound_supplement', 200, 'OUT-200-S002', 1, 'reversal', 'approved');

        INSERT INTO inventory_posting_lines VALUES
          (401, 301, 'outbound:200:item:2001:1:B0', 101, -6, 999, 5994),
          -- Approved initial issue split across two FIFO batches (3 @ 2.00 + 3 @ 3.00 = 15.00), later adjusted by +3.00 cost reduction (-3.00 -> +3.00 value_delta)
          (402, 302, 'outbound:200:item:2001:1:B1', 101, -3, 2.0, 6.0),
          (403, 302, 'outbound:200:item:2001:1:B2', 101, -3, 3.0, 9.0),
          -- Pending supplement of 4 @ 4.00 = 16.00
          (404, 303, 'outbound_supplement:deadbeef:2001:1:B3', 101, -4, 4.0, 16.0),
          -- Reversal line must never be counted
          (405, 304, 'reversal-of:402', 101, -3, 50, 150);

        INSERT INTO inventory_ledger VALUES
          (502, 302, 402, 101, -3, 2.0, 6.0),
          (503, 302, 403, 101, -3, 3.0, 9.0);
        -- Adjust ledger 502 from -6.00 to -9.00 (delta = -3.00 => abs value becomes 9.00)
        INSERT INTO inventory_valuation_adjustments VALUES (1, 502, -3.0);
      `);

      const context = createCostContext();
      const result = await context.calculateActualMaterialCost(connection, 20);

      // Total = 9.0 (adjusted B1) + 9.0 (B2) + 16.0 (supplement B3) = 34.0 across 10 units => 3.4/unit
      expect(result.totalCost).toBeCloseTo(34, 6);
      expect(result.details[0]).toMatchObject({
        materialCode: 'M-101',
        quantity: 10,
        unitCost: 3.4,
        totalCost: 34,
      });
    } finally {
      database.close();
    }
  });

  test('isolates item-keyed posting lines across duplicate materials in one outbound and supports legacy non-item keys', async () => {
    const { database, connection } = createSqliteFixture();
    try {
      database.exec(`
        INSERT INTO production_tasks VALUES (30, NULL, 10, 'warehousing'), (31, NULL, 5, 'warehousing');
        INSERT INTO materials VALUES
          (701, 'M-701', '物料甲', 10, 0.00, NULL),
          (702, 'M-702', '物料乙', 10, 0.00, NULL);
        INSERT INTO inventory_outbound VALUES
          (300, 'OUT-300', '2026-11-17', 'completed', 'production_task', 30, 30, NULL, '2026-11-17 10:00:00', NULL),
          (301, 'OUT-301', '2026-11-17', 'completed', 'production_task', 31, 31, NULL, '2026-11-17 10:00:00', NULL);
        INSERT INTO inventory_outbound_items VALUES
          (3001, 300, 701, 2, 2, NULL, NULL, NULL),
          (3002, 300, 701, 3, 3, NULL, NULL, NULL),
          (3003, 301, 702, 5, 5, NULL, NULL, NULL);
        INSERT INTO inventory_posting_documents VALUES
          (350, 'outbound', 300, 'OUT-300', 1, 'movement', 'pending'),
          (351, 'outbound', 301, 'OUT-301', 1, 'movement', 'approved');
        INSERT INTO inventory_posting_lines VALUES
          (360, 350, 'outbound:300:item:3001:1:B1', 701, -2, 1.5, 3.0),
          (361, 350, 'outbound:300:item:3002:1:B2', 701, -3, 2.5, 7.5),
          -- Legacy source_line_key without :item:<id>
          (362, 351, 'production_outbound:outbound:OUT-301:702:1:B1', 702, -5, 1.2, 6.0);
        INSERT INTO inventory_ledger VALUES
          (370, 351, 362, 702, -5, 1.2, 6.0);
      `);

      const context = createCostContext();
      const res30 = await context.calculateActualMaterialCost(connection, 30);
      expect(res30.totalCost).toBeCloseTo(10.5, 6);
      expect(res30.details[0]).toMatchObject({ quantity: 2, unitCost: 1.5, totalCost: 3 });
      expect(res30.details[1]).toMatchObject({ quantity: 3, unitCost: 2.5, totalCost: 7.5 });

      const res31 = await context.calculateActualMaterialCost(connection, 31);
      expect(res31.totalCost).toBeCloseTo(6, 6);
      expect(res31.details[0]).toMatchObject({ quantity: 5, unitCost: 1.2, totalCost: 6 });
    } finally {
      database.close();
    }
  });

  test('resolves production_return posting cost and batch_production_tasks shared allocation when material cost_price is 0', async () => {
    const { database, connection } = createSqliteFixture();
    try {
      database.exec(`
        INSERT INTO production_tasks VALUES (40, NULL, 6, 'warehousing'), (41, NULL, 4, 'warehousing');
        INSERT INTO materials VALUES (801, '200301232', '灯座', 87, 0.00, NULL);
        INSERT INTO inventory_outbound VALUES
          (400, 'OUT-400', '2026-11-17', 'completed', 'batch_production_tasks', NULL, NULL, '[40,41]', '2026-11-17 10:00:00', NULL);
        INSERT INTO inventory_outbound_items VALUES
          (4001, 400, 801, 10, 10, NULL, NULL, '[{"task_id":40,"actual_quantity":6},{"task_id":41,"actual_quantity":4}]');
        INSERT INTO inventory_inbound VALUES
          (410, 'RET-410', '2026-11-17', 'production_return', 'confirmed', 'production_task', 40, '2026-11-17 12:00:00', 0, NULL);
        INSERT INTO inventory_inbound_items VALUES
          (4101, 410, 801, 2);
        INSERT INTO inventory_posting_documents VALUES
          (450, 'outbound', 400, 'OUT-400', 1, 'movement', 'pending'),
          (451, 'inbound', 410, 'RET-410', 1, 'movement', 'pending');
        INSERT INTO inventory_posting_lines VALUES
          (460, 450, 'outbound:400:item:4001:1:B1', 801, -10, 0.25, 2.5),
          (461, 451, 'inbound:410:item:4101:1:B1', 801, 2, 0.25, 0.5);
      `);

      const context = createCostContext();
      const res40 = await context.calculateActualMaterialCost(connection, 40);
      // Task 40 issued 6 @ 0.25 = 1.50, returned 2 @ 0.25 = -0.50 => net 1.00
      expect(res40.totalCost).toBeCloseTo(1.0, 6);
      expect(res40.details).toHaveLength(2);
      expect(res40.details[0]).toMatchObject({ quantity: 6, unitCost: 0.25, totalCost: 1.5 });
      expect(res40.details[1]).toMatchObject({ quantity: -2, unitCost: 0.25, totalCost: -0.5 });

      const res41 = await context.calculateActualMaterialCost(connection, 41);
      expect(res41.totalCost).toBeCloseTo(1.0, 6);
    } finally {
      database.close();
    }
  });

  test('still throws BusinessError when neither posting/ledger cost nor master/standard cost exists', async () => {
    const { database, connection } = createSqliteFixture();
    try {
      database.exec(`
        INSERT INTO production_tasks VALUES (50, NULL, 5, 'warehousing');
        INSERT INTO materials VALUES (901, 'MISSING-01', '无成本物料', 10, 0.00, NULL);
        INSERT INTO inventory_outbound VALUES
          (500, 'OUT-500', '2026-11-17', 'completed', 'production_task', 50, 50, NULL, '2026-11-17 10:00:00', NULL);
        INSERT INTO inventory_outbound_items VALUES
          (5001, 500, 901, 5, 5, NULL, NULL, NULL);
      `);

      const context = createCostContext();
      await expect(context.calculateActualMaterialCost(connection, 50)).rejects.toThrow(
        '物料 MISSING-01 缺少有效出库成本，不能生成生产实际成本。请先维护物料标准成本或库存成本价。'
      );
    } finally {
      database.close();
    }
  });
});
