/* global beforeEach, describe, expect, jest, test */

const { DatabaseSync } = require('node:sqlite');

let mockSqliteDb;

function createSqliteDb() {
  const db = new DatabaseSync(':memory:');
  db.function('NOW', () => new Date().toISOString());
  db.function('JSON_OBJECT', (k, v) => JSON.stringify({ [k]: v }));
  db.function('JSON_QUOTE', (v) => JSON.stringify(v));
  db.function('JSON_CONTAINS', (haystack, needle) => {
    try {
      const arr = JSON.parse(haystack);
      const target = JSON.parse(needle);
      return Array.isArray(arr) &&
        arr.some((item) => JSON.stringify(item) === JSON.stringify(target))
        ? 1
        : 0;
    } catch {
      return 0;
    }
  });
  db.exec(`
    CREATE TABLE materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      specs TEXT,
      drawing_no TEXT,
      unit_id INTEGER,
      status INTEGER DEFAULT 1,
      deleted_at TEXT,
      price REAL,
      cost_price REAL
    );
    CREATE TABLE work_stations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT,
      is_active INTEGER DEFAULT 1
    );
    CREATE TABLE process_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      name TEXT NOT NULL,
      product_id INTEGER NOT NULL,
      version TEXT NOT NULL,
      description TEXT,
      status INTEGER DEFAULT 0,
      source_template_id INTEGER,
      published_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      deleted_at TEXT
    );
    CREATE TABLE process_template_details (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      template_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      order_num INTEGER NOT NULL,
      description TEXT,
      standard_hours REAL NOT NULL,
      department TEXT,
      remark TEXT,
      instruction_docs TEXT,
      step_code TEXT,
      station_id INTEGER,
      sop_content TEXT,
      sop_images TEXT,
      materials TEXT
    );
    CREATE TABLE file_access_records (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_url TEXT,
      business_type TEXT,
      business_id INTEGER,
      uploaded_by INTEGER,
      deleted_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE production_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      process_template_id INTEGER
    );
  `);
  return db;
}

function mockMakeConnection(db) {
  const expandInParams = (sql, params) => {
    let idx = 0;
    const flat = [];
    const expandedSql = sql.replace(/\?/g, () => {
      const value = params[idx++];
      if (Array.isArray(value)) {
        flat.push(...value);
        return value.map(() => '?').join(', ');
      }
      flat.push(value);
      return '?';
    });
    return { sql: expandedSql, params: flat };
  };
  const runQuery = async (sql, params = []) => {
    const cleaned = sql.replace(/\s+FOR\s+UPDATE/gi, '').trim();
    const expanded = expandInParams(cleaned, params);
    const stmt = db.prepare(expanded.sql);
    if (/^SELECT\b/i.test(expanded.sql)) {
      return [stmt.all(...expanded.params)];
    }
    const result = stmt.run(...expanded.params);
    return [{ insertId: Number(result.lastInsertRowid), affectedRows: result.changes }];
  };
  return {
    beginTransaction: async () => db.exec('BEGIN'),
    commit: async () => db.exec('COMMIT'),
    rollback: async () => {
      if (db.isTransaction) db.exec('ROLLBACK');
    },
    release: () => {},
    query: runQuery,
    execute: runQuery,
  };
}

jest.mock('../../src/config/db', () => ({
  pool: {
    query: (...args) => mockMakeConnection(mockSqliteDb).query(...args),
    execute: (...args) => mockMakeConnection(mockSqliteDb).execute(...args),
    getConnection: async () => mockMakeConnection(mockSqliteDb),
  },
}));

const service = require('../../src/services/ProductProcessRouteService');

describe('ProductProcessRouteService material & route specs search', () => {
  beforeEach(() => {
    mockSqliteDb = createSqliteDb();
    const insertMaterial = mockSqliteDb.prepare(
      'INSERT INTO materials (id, code, name, specs, drawing_no, unit_id, status, deleted_at, price, cost_price) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    insertMaterial.run(6223, '105201001', '脚踏开关', 'HRF-M1C', 'DWG-001', 2, 1, null, 99, 55);
    insertMaterial.run(
      6905,
      '105209100',
      '脚踏开关',
      'HRF-MD212Y-3M',
      'DWG-MD212',
      2,
      1,
      null,
      88,
      44
    );
    insertMaterial.run(
      6906,
      '105209101',
      '护罩',
      'PART-HRF-MD212Y-3M-X',
      'DWG-X',
      2,
      1,
      null,
      10,
      5
    );
    insertMaterial.run(
      6907,
      '105209102',
      '停用开关',
      'HRF-MD212Y-3M',
      'DWG-OFF',
      2,
      0,
      null,
      10,
      5
    );
    insertMaterial.run(
      6908,
      '105209103',
      '已删开关',
      'HRF-MD212Y-3M',
      'DWG-DEL',
      2,
      1,
      '2026-11-01',
      10,
      5
    );
    insertMaterial.run(7001, '200100001', '微动开关', 'V-15', 'DWG-7001', 2, 1, null, 12, 6);
  });

  test('getMaterialOptions searches by specs, code, name and drawing_no without leaking price fields', async () => {
    const bySpecs = await service.getMaterialOptions({ keyword: 'HRF-MD212Y-3M' });
    expect(bySpecs.map((row) => row.id)).toEqual([6905, 6906]);
    expect(bySpecs[0]).toEqual({
      id: 6905,
      code: '105209100',
      name: '脚踏开关',
      specs: 'HRF-MD212Y-3M',
      unit_id: 2,
    });
    expect(bySpecs[0].price).toBeUndefined();
    expect(bySpecs[0].cost_price).toBeUndefined();

    const exactTop = await service.getMaterialOptions({ keyword: 'hrf-md212y-3m', pageSize: 1 });
    expect(exactTop.map((row) => row.id)).toEqual([6905]);

    const byDrawing = await service.getMaterialOptions({ keyword: 'DWG-MD212' });
    expect(byDrawing.map((row) => row.id)).toEqual([6905]);

    const byCode = await service.getMaterialOptions({ keyword: '105201001' });
    expect(byCode.map((row) => row.id)).toEqual([6223]);

    const byName = await service.getMaterialOptions({ keyword: '微动' });
    expect(byName.map((row) => row.id)).toEqual([7001]);

    const blank = await service.getMaterialOptions({ keyword: null, pageSize: 10 });
    expect(blank.map((row) => row.id)).toEqual([6223, 6905, 6906, 7001]);
  });

  test('getAll matches product specs and create stores material_specs on step materials', async () => {
    const created = await service.create({
      name: '脚踏开关装配工艺',
      product_id: 6905,
      version: 'V1.0',
      status: 0,
      details: [
        {
          order_num: 1,
          name: '装配',
          standard_hours: 0.25,
          materials: [{ material_id: 7001, quantity: 2, is_scan_required: false }],
        },
      ],
    });

    expect(created.product_specs).toBe('HRF-MD212Y-3M');
    expect(created.details[0].materials[0]).toMatchObject({
      material_id: 7001,
      material_code: '200100001',
      material_name: '微动开关',
      material_specs: 'V-15',
    });

    const filtered = await service.getAll(1, 10, { name: 'HRF-MD212Y-3M' });
    expect(filtered.total).toBe(1);
    expect(filtered.list[0]).toMatchObject({
      product_id: 6905,
      product_code: '105209100',
      product_name: '脚踏开关',
      product_specs: 'HRF-MD212Y-3M',
    });
  });
});
