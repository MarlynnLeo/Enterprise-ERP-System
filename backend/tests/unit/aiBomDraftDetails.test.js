/* global afterEach, beforeEach, describe, expect, jest, test */

jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/cache/CacheManager', () => ({ clear: jest.fn() }));
jest.mock('../../src/database/ConnectionPoolFactory', () => ({ closeAll: jest.fn() }));
jest.mock('../../src/config/redisClient', () => ({ closeRedis: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const BomExplosionService = require('../../src/services/BomExplosionService');
const analysis = require('../../src/services/ai/AIBomAnalysisService');

let database;
let connection;
let events;
let pendingWriter;
let blockWriter;
let failDetails;

function insertProduct(id, code, specs, status = 1) {
  database
    .prepare(
      'INSERT INTO materials (id, code, name, specs, unit_id, status) VALUES (?, ?, ?, ?, 1, ?)'
    )
    .run(id, code, '脚踏开关', specs, status);
}

function insertBom(
  id,
  productId = 371,
  status = 1,
  approvedBy = null,
  version = 'V1',
  deletedAt = null
) {
  database
    .prepare(
      'INSERT INTO bom_masters (id, product_id, status, approved_by, approved_at, version, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      id,
      productId,
      status === null ? null : String(status),
      approvedBy,
      approvedBy === null ? null : '2026-11-01',
      version,
      deletedAt
    );
}

function insertDetail(
  id,
  bomId = 5127,
  materialId = 301,
  quantity = 2,
  baseQuantity = 1,
  extra = {}
) {
  database
    .prepare(
      'INSERT INTO bom_details (id, bom_id, material_id, quantity, base_quantity, unit_id, parent_id, level, has_sub_bom, ref_bom_id, position, is_critical, remark) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      id,
      bomId,
      materialId,
      quantity,
      baseQuantity,
      extra.unitId ?? 1,
      extra.parentId ?? 0,
      extra.level ?? 1,
      extra.hasSubBom ?? 0,
      extra.refBomId ?? null,
      extra.position ?? '',
      extra.isCritical ?? 0,
      extra.remark ?? ''
    );
}

async function query(sql, parameters = []) {
  const text = sql.replace(/\s+/g, ' ').trim();
  if (!text.startsWith('SELECT')) throw new Error('The read-only test rejects mutations: ' + text);
  events.push(
    text.includes('FOR SHARE')
      ? text.includes('FROM bom_details')
        ? 'SHARE:details'
        : text.includes('FROM bom_masters bm')
          ? 'SHARE:bom'
          : 'SHARE:product'
      : 'READ'
  );
  if (failDetails && text.includes('FROM bom_details'))
    throw new Error('simulated detail read failure');
  const values = [];
  let index = 0;
  const adapted = sql.replace(/\s+FOR SHARE\b/g, '').replace(/\?/g, () => {
    const value = parameters[index++];
    if (Array.isArray(value)) {
      values.push(...value);
      return value.map(() => '?').join(',');
    }
    values.push(value);
    return '?';
  });
  const rows = database.prepare(adapted).all(...values);
  if (blockWriter && text.includes('FROM bom_masters bm') && text.includes('FOR SHARE')) {
    blockWriter = false;
    events.push('CONCURRENT:blocked');
    pendingWriter = () => {
      database.exec(
        "UPDATE bom_masters SET version='V2' WHERE id=5127; UPDATE bom_details SET quantity=9 WHERE id=71;"
      );
    };
  }
  return [rows];
}

beforeEach(() => {
  jest.clearAllMocks();
  events = [];
  pendingWriter = null;
  blockWriter = false;
  failDetails = false;
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, status INTEGER, cost_price REAL, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY, product_id INTEGER, version TEXT,
      status TEXT, remark TEXT, created_at TEXT, created_by TEXT, updated_at TEXT,
      updated_by TEXT, attachment TEXT, approved_by TEXT, approved_at TEXT, deleted_at TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY, bom_id INTEGER,
      material_id INTEGER, quantity TEXT, base_quantity TEXT, unit_id INTEGER, level INTEGER,
      parent_id INTEGER, has_sub_bom INTEGER, ref_bom_id INTEGER, position TEXT,
      is_critical INTEGER, remark TEXT);
    CREATE TABLE inventory_stock_balances (material_id INTEGER, quantity REAL, batch_number TEXT);
    CREATE TABLE inventory_reservations (material_id INTEGER, reserved_quantity REAL, status TEXT);
    INSERT INTO units VALUES (1,'个',1,NULL),(2,'米',1,NULL);
    INSERT INTO materials VALUES
      (301,'PART-YELLOW','踏板（嫩黄）','Yellow pedal',1,1,2,NULL),
      (302,'PART-BLUE','踏板（嫩蓝）','Blue pedal',1,1,2,NULL),
      (303,'PART-GREY','踏板（灰色）','Grey pedal',2,1,2,NULL);
  `);
  insertProduct(371, '105224371', 'HRF-HD62YBW6 VVW');
  insertProduct(372, '105224370', 'HRF-HD62YBW5 VVW');
  insertBom(5100, 371, 1, '审核人', 'Z99');
  insertBom(5125, 372);
  insertBom(5127);
  insertBom(5128, 371, 2);
  insertBom(5129, 371, 1, null, 'V3', '2026-11-06');
  insertDetail(60, 5100, 301, 1);
  insertDetail(70, 5125, 303, 99);
  insertDetail(71, 5127, 301, 6, 2, { position: 'P1', isCritical: 1, remark: '保留的原始属性' });
  insertDetail(72, 5127, 302, 4, 2, { parentId: 71, level: 2 });
  insertDetail(73, 5127, 301, 0, 2, { position: 'P2' });
  insertDetail(74, 5127, 303, 8, 2, { unitId: 2, hasSubBom: 1, refBomId: 5125 });
  insertDetail(80, 5128, 303, 999);
  insertDetail(90, 5129, 303, 999);
  connection = {
    query: jest.fn(query),
    beginTransaction: jest.fn(async () => {
      database.exec('BEGIN');
      events.push('BEGIN');
    }),
    commit: jest.fn(async () => {
      database.exec('COMMIT');
      events.push('COMMIT');
      if (pendingWriter) {
        pendingWriter();
        pendingWriter = null;
        events.push('CONCURRENT:committed');
      }
    }),
    rollback: jest.fn(async () => {
      database.exec('ROLLBACK');
      events.push('ROLLBACK');
    }),
    release: jest.fn(),
    destroy: jest.fn(),
  };
  pool.query.mockImplementation(query);
  pool.getConnection.mockResolvedValue(connection);
});

afterEach(() => {
  jest.restoreAllMocks();
  database.close();
});

const read = (args = {}) => analysis.queryBomDetails({ productKeyword: '105224371', ...args });

describe('AI editable BOM detail reads use the real current draft', () => {
  test('reads the latest active draft 5127 without mistaking old 5125 or an archived/deleted version for it', async () => {
    const explosion = jest.spyOn(BomExplosionService, 'explodeBom');
    const before = database.prepare('SELECT * FROM bom_masters ORDER BY id').all();
    const result = await read();
    expect(result).toMatchObject({
      success: true,
      type: 'bom_details',
      targetRoute: '/basedata/boms',
      data: {
        product: { id: 371, code: '105224371', specs: 'HRF-HD62YBW6 VVW' },
        bomId: 5127,
        version: 'V1',
        status: 1,
        bomStatus: 'draft',
        approvalStatus: 'unapproved',
        isDraft: true,
        totalItems: 4,
        page: 1,
        pageSize: 100,
        totalPages: 1,
        hasMore: false,
      },
    });
    expect(result.data.items.map((item) => item.id)).toEqual([71, 73, 74, 72]);
    expect(result.message).toContain('只读');
    expect(result.message).toContain('待审核BOM草稿');
    expect(result.note).toContain('草稿尚未审核');
    expect(result).not.toHaveProperty('executed');
    expect(explosion).not.toHaveBeenCalled();
    expect(database.prepare('SELECT * FROM bom_masters ORDER BY id').all()).toEqual(before);
    expect(pool.query).not.toHaveBeenCalled();
    expect(connection.beginTransaction).toHaveBeenCalledTimes(1);
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(events.indexOf('SHARE:bom')).toBeLessThan(events.indexOf('SHARE:details'));
    expect(events.indexOf('SHARE:details')).toBeLessThan(events.indexOf('COMMIT'));
  });

  test('preserves duplicate material positions, stored IDs, zero quantities, hierarchy and references without expanding external BOMs', async () => {
    const result = await read();
    expect(result.data.items[0]).toMatchObject({
      id: 71,
      bomId: 5127,
      materialId: 301,
      materialCode: 'PART-YELLOW',
      materialName: '踏板（嫩黄）',
      specs: 'Yellow pedal',
      quantity: 6,
      baseQuantity: 2,
      unitQuantity: 3,
      unitId: 1,
      unit: '个',
      parentId: 0,
      level: 1,
      hasSubBom: 0,
      refBomId: null,
      position: 'P1',
      isCritical: 1,
      remark: '保留的原始属性',
    });
    expect(result.data.items[1]).toMatchObject({
      id: 73,
      materialId: 301,
      quantity: 0,
      unitQuantity: 0,
      position: 'P2',
    });
    expect(result.data.items[2]).toMatchObject({
      id: 74,
      unitId: 2,
      unit: '米',
      hasSubBom: 1,
      refBomId: 5125,
    });
    expect(result.data.items[3]).toMatchObject({ id: 72, parentId: 71, level: 2 });
    expect(result.data.items.some((item) => item.id === 70)).toBe(false);
  });

  test('a strict complete model identifies the same new draft', async () => {
    expect(await read({ productKeyword: 'HRF-HD62YBW6 VVW' })).toMatchObject({
      success: true,
      data: { product: { id: 371 }, bomId: 5127 },
    });
  });

  test('an explicit active approved BOM retains its real approval state', async () => {
    expect(await read({ bomId: 5100 })).toMatchObject({
      success: true,
      data: {
        bomId: 5100,
        version: 'Z99',
        status: 1,
        bomStatus: 'approved',
        approvalStatus: 'approved',
        isDraft: false,
        items: [{ id: 60 }],
      },
    });
  });

  test('a BOM from another product never falls back to the current product draft', async () => {
    expect(await read({ bomId: 5125 })).toMatchObject({ success: false, code: 'BOM_NOT_FOUND' });
    expect(events).not.toContain('SHARE:details');
  });

  test.each([2, '2', 0, '0'])(
    'an explicitly selected inactive status %p is rejected even when it has newer IDs',
    async (statusValue) => {
      database.prepare('UPDATE bom_masters SET status=? WHERE id=5127').run(statusValue);
      expect(await read({ bomId: 5127 })).toMatchObject({ success: false, code: 'BOM_NOT_FOUND' });
      expect(events).not.toContain('SHARE:details');
    }
  );

  test('the typed archived status guard also rejects a malformed result from a shared SQL adapter', async () => {
    const actualQuery = connection.query.getMockImplementation();
    connection.query.mockImplementation(async (sql, parameters) => {
      const result = await actualQuery(sql, parameters);
      if (sql.includes('FROM bom_masters bm')) result[0][0].status = '2';
      return result;
    });
    expect(await read()).toMatchObject({ success: false, code: 'BOM_NOT_FOUND' });
    expect(events).not.toContain('SHARE:details');
  });

  test('a soft-deleted BOM cannot be explicitly read', async () => {
    expect(await read({ bomId: 5129 })).toMatchObject({ success: false, code: 'BOM_NOT_FOUND' });
  });

  test('a product without its own BOM is never replaced by a prefix model with an approved BOM', async () => {
    insertProduct(399, '105224399', 'NO-BOM');
    insertProduct(400, '105224399-X', 'NO-BOM-X');
    insertBom(5200, 400, 1, '审核人');
    insertDetail(520, 5200);
    expect(await read({ productKeyword: '105224399' })).toMatchObject({
      success: false,
      code: 'BOM_NOT_FOUND',
    });
  });

  test('a non-unique series keyword returns candidates before selecting any BOM', async () => {
    expect(await read({ productKeyword: 'HRF-HD62YBW' })).toMatchObject({
      success: false,
      code: 'AMBIGUOUS_MATERIAL',
    });
    expect(events).not.toContain('SHARE:bom');
  });
});

describe('AI draft detail filtering and pagination cover all owned rows', () => {
  test('filters material names before pagination without aggregating same-material positions', async () => {
    const result = await read({ targetMaterialKeyword: '嫩', page: 2, pageSize: 2 });
    expect(result.data).toMatchObject({
      totalItems: 3,
      page: 2,
      pageSize: 2,
      totalPages: 2,
      hasMore: false,
      pagination: { total: 3, page: 2, pageSize: 2, totalPages: 2, hasMore: false },
    });
    expect(result.data.items.map((item) => item.id)).toEqual([72]);
  });

  test.each([
    ['part-grey', [74]],
    ['blue PEDAL', [72]],
    ['not-a-component', []],
  ])('can filter codes and specifications with %s', async (keyword, ids) => {
    const result = await read({ targetMaterialKeyword: keyword });
    expect(result.success).toBe(true);
    expect(result.data.totalItems).toBe(ids.length);
    expect(result.data.items.map((item) => item.id)).toEqual(ids);
  });

  test('the default and upper page size are 100 and every later row remains reachable', async () => {
    for (let id = 1000; id < 1121; id++) insertDetail(id);
    const first = await read();
    const second = await read({ page: 2 });
    const capped = await read({ pageSize: 500 });
    const expected = database
      .prepare('SELECT id FROM bom_details WHERE bom_id=5127 ORDER BY level, id')
      .all()
      .map((row) => row.id);
    expect(first.data.items).toHaveLength(100);
    expect(first.data).toMatchObject({
      totalItems: 125,
      pageSize: 100,
      totalPages: 2,
      hasMore: true,
    });
    expect(second.data.items).toHaveLength(25);
    expect(second.data.hasMore).toBe(false);
    expect([...first.data.items, ...second.data.items].map((row) => row.id)).toEqual(expected);
    expect(capped.data.items).toEqual(first.data.items);
    expect(capped.data.pageSize).toBe(100);
  });

  test('an out-of-range page is empty while retaining truthful total and page information', async () => {
    expect((await read({ page: 4, pageSize: 2 })).data).toMatchObject({
      totalItems: 4,
      page: 4,
      pageSize: 2,
      totalPages: 2,
      hasMore: false,
      items: [],
    });
  });

  test('invalid stored quantities remain visible for correction rather than becoming guessed valid demand', async () => {
    database.exec(
      "UPDATE bom_details SET quantity='unknown' WHERE id=71; UPDATE bom_details SET base_quantity=0 WHERE id=72;"
    );
    const result = await read();
    expect(result.success).toBe(true);
    expect(result.data.items.find((item) => item.id === 71)).toMatchObject({
      quantity: 'unknown',
      unitQuantity: null,
    });
    expect(result.data.items.find((item) => item.id === 72)).toMatchObject({
      baseQuantity: '0',
      unitQuantity: null,
    });
  });
});

describe('AI editable detail snapshots remain read-only and approved analysis stays separate', () => {
  test('a concurrent writer between the head and detail reads cannot mix two BOM versions', async () => {
    blockWriter = true;
    const result = await read();
    expect(result.data.version).toBe('V1');
    expect(result.data.items.find((item) => item.id === 71).quantity).toBe(6);
    expect(events.indexOf('CONCURRENT:blocked')).toBeLessThan(events.indexOf('SHARE:details'));
    expect(events.indexOf('COMMIT')).toBeLessThan(events.indexOf('CONCURRENT:committed'));
    expect(database.prepare('SELECT version FROM bom_masters WHERE id=5127').get().version).toBe(
      'V2'
    );
    expect(database.prepare('SELECT quantity FROM bom_details WHERE id=71').get().quantity).toBe(
      '9'
    );
  });

  test('the existing cumulative demand query continues to use approved 5100 while detail reads select draft 5127', async () => {
    const demand = await analysis.queryBom({ productKeyword: '105224371' });
    const details = await read();
    expect(demand).toMatchObject({
      success: true,
      type: 'bom',
      data: { items: [{ materialId: 301, quantity: 1 }] },
    });
    expect(details.data).toMatchObject({ bomId: 5127, approvalStatus: 'unapproved' });
    expect(details.data.items.find((item) => item.id === 71).quantity).toBe(6);
  });

  test.each(['details', 'commit'])(
    'a %s failure returns no successful snapshot and releases its connection',
    async (stage) => {
      if (stage === 'details') failDetails = true;
      else connection.commit.mockRejectedValueOnce(new Error('simulated read commit failure'));
      expect(await read()).toMatchObject({ success: false, code: 'QUERY_FAILED' });
      expect(connection.rollback).toHaveBeenCalledTimes(1);
      expect(connection.release).toHaveBeenCalledTimes(1);
    }
  );

  test('a failed rollback discards the connection instead of returning its unfinished transaction to the pool', async () => {
    failDetails = true;
    connection.rollback.mockRejectedValueOnce(new Error('simulated rollback failure'));
    expect(await read()).toMatchObject({ success: false, code: 'QUERY_FAILED' });
    expect(connection.rollback).toHaveBeenCalledTimes(1);
    expect(connection.release).not.toHaveBeenCalled();
    expect(connection.destroy).toHaveBeenCalledTimes(1);
  });

  test('a release failure after a successful read commit preserves the successful draft snapshot', async () => {
    connection.release.mockImplementationOnce(() => {
      throw new Error('simulated pool release failure');
    });
    expect(await read()).toMatchObject({
      success: true,
      type: 'bom_details',
      data: { bomId: 5127, approvalStatus: 'unapproved', totalItems: 4 },
    });
    expect(connection.commit).toHaveBeenCalledTimes(1);
    expect(connection.rollback).not.toHaveBeenCalled();
    expect(connection.release).toHaveBeenCalledTimes(1);
    expect(connection.destroy).toHaveBeenCalledTimes(1);
    expect(connection.release.mock.invocationCallOrder[0]).toBeLessThan(
      connection.destroy.mock.invocationCallOrder[0]
    );
  });

  test.each([null, 0, -1, 1.5, '', 'invalid', false])(
    'invalid explicit BOM ID %p cannot silently select the latest draft',
    async (bomId) => {
      expect(await read({ bomId })).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
      expect(pool.getConnection).not.toHaveBeenCalled();
    }
  );

  test('an unavailable connection does not expose a partial detail response', async () => {
    pool.getConnection.mockRejectedValueOnce(new Error('simulated pool outage'));
    expect(await read()).toMatchObject({ success: false, code: 'QUERY_FAILED' });
  });

  test('missing product input is a validation error before starting a transaction', async () => {
    expect(await analysis.queryBomDetails({})).toMatchObject({
      success: false,
      code: 'VALIDATION_ERROR',
    });
    expect(pool.getConnection).not.toHaveBeenCalled();
  });
});
