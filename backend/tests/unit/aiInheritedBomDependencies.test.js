// Diagnose the complete inherited-BOM boundary using real SQLite records and
// shared dependency/writer code. Runtime settings and business data are isolated.
jest.mock('../../src/config/db', () => ({
  pool: { query: jest.fn(), execute: jest.fn(), getConnection: jest.fn() },
}));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/business/DLQService', () => ({ recordSideEffectFailure: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const { loadWriteDependencies } = require('../../src/services/ai/AIMutationBomDependencies');
const bomService = require('../../src/services/bomService');
const SOURCE_BOM_ID = 4877;
const TARGET_BOM_ID = 6000;
const BAD_MATERIAL_ID = 2052;
const BAD_MATERIAL_CODE = '3012001071';
let database;
let connection;
let statements;

async function execute(sql, parameters = []) {
  statements.push(sql);
  const values = [];
  let index = 0;
  const adapted = sql.replace(/\s+FOR\s+(UPDATE|SHARE)\b/gi, '').replace(/\?/g, () => {
    const value = parameters[index++];
    if (Array.isArray(value)) {
      values.push(...value);
      return value.map(() => '?').join(',');
    }
    values.push(value);
    return '?';
  });
  const statement = database.prepare(adapted);
  if (/^\s*SELECT/i.test(adapted)) return [statement.all(...values)];
  const result = statement.run(...values);
  return [{ insertId: Number(result.lastInsertRowid), affectedRows: Number(result.changes) }];
}

function sourceDetails() {
  return database
    .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
    .all(SOURCE_BOM_ID);
}

beforeEach(() => {
  jest.resetAllMocks();
  statements = [];
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, code TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY, product_id INTEGER, version TEXT, status INTEGER,
      remark TEXT, created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT,
      attachment TEXT, approved_by TEXT, approved_at TEXT, deleted_at TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY AUTOINCREMENT, bom_id INTEGER, material_id INTEGER,
      position TEXT, quantity REAL, base_quantity REAL, is_critical INTEGER DEFAULT 0,
      unit_id INTEGER, remark TEXT, level INTEGER, parent_id INTEGER,
      has_sub_bom INTEGER DEFAULT 0, ref_bom_id INTEGER);
    INSERT INTO units VALUES (1,'个','PCS',1,NULL);
    INSERT INTO materials VALUES
      (17224,'105224336','脚踏开关','HRF-HD6P2YBW-RW-0M',1,1,NULL),
      (17225,'TEST-1-PRODUCT','脚踏开关','HRF-HD6P2YBW-RW-0M DH',1,1,NULL);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at)
      VALUES (4877,17224,'V1.1',1,'原审核员','2026-11-01'),(6000,17225,'V1.1',1,NULL,NULL);
  `);
  const material = database.prepare('INSERT INTO materials VALUES (?,?,?,?,1,1,NULL)');
  const detail = database.prepare(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id) VALUES(?,?,?, ?,1,1,?,?)'
  );
  for (let index = 0; index < 53; index += 1) {
    const id = 2000 + index;
    material.run(
      id,
      index === 52 ? BAD_MATERIAL_CODE : `TEST-PART-${index}`,
      `零件${index}`,
      `S-${index}`
    );
    detail.run(
      10000 + index,
      SOURCE_BOM_ID,
      id,
      index === 51 ? 0 : 1,
      index === 52 ? 2 : 1,
      index === 52 ? 10000 : 0
    );
  }
  connection = { query: jest.fn(execute), execute: jest.fn(execute) };
  const escaped = () => {
    throw new Error('Inherited BOM validation escaped its transaction');
  };
  pool.query.mockImplementation(escaped);
  pool.execute.mockImplementation(escaped);
  pool.getConnection.mockImplementation(escaped);
});

afterEach(() => {
  jest.restoreAllMocks();
  database.close();
});

test('all 53 source rows and their original zero quantity enter the locked dependency snapshot', async () => {
  const before = sourceDetails();
  const result = await loadWriteDependencies(before, connection, {
    lock: true,
    allowZeroQuantity: true,
  });
  expect(result.snapshot.materials).toHaveLength(53);
  expect(result.snapshot.selections).toHaveLength(53);
  expect(result.snapshot.materials.at(-1).code).toBe(BAD_MATERIAL_CODE);
  expect(result.zeroQuantityCount).toBe(1);
  expect(sourceDetails()).toEqual(before);
  expect(statements.every((sql) => /^\s*SELECT/i.test(sql))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('the shared writer copies all active source rows, preserves zero and remaps the inherited tree', async () => {
  const before = sourceDetails();
  await bomService._insertBomDetails(connection, TARGET_BOM_ID, before, null, {
    subBomMap: new Map(),
    allowZeroQuantity: true,
  });
  const saved = database
    .prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY id')
    .all(TARGET_BOM_ID);
  expect(saved).toHaveLength(53);
  expect(saved.find((row) => row.material_id === 2051).quantity).toBe(0);
  expect(saved.find((row) => row.material_id === BAD_MATERIAL_ID).parent_id).toBe(
    saved.find((row) => row.material_id === 2000).id
  );
  expect(sourceDetails()).toEqual(before);
});

test.each([
  ['disabled', `UPDATE materials SET status=0 WHERE id=${BAD_MATERIAL_ID}`, BAD_MATERIAL_CODE],
  [
    'soft deleted',
    `UPDATE materials SET deleted_at='2026-11-01' WHERE id=${BAD_MATERIAL_ID}`,
    BAD_MATERIAL_CODE,
  ],
  [
    'physically missing',
    `DELETE FROM materials WHERE id=${BAD_MATERIAL_ID}`,
    String(BAD_MATERIAL_ID),
  ],
])(
  'source row 53 with a %s master is not authorized by inherited IDs or zero-quantity compatibility',
  async (_state, sql, label) => {
    database.exec(sql);
    const before = sourceDetails();
    await expect(
      loadWriteDependencies(before, connection, {
        lock: true,
        allowZeroQuantity: true,
        zeroQuantityDetailIds: new Set(before.map((row) => row.id)),
      })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      message: expect.stringContaining(label),
      extra: expect.objectContaining({
        dependencyRole: 'bom_component',
        materialState:
          _state === 'disabled' ? 'inactive' : _state === 'soft deleted' ? 'deleted' : 'missing',
      }),
    });
    expect(sourceDetails()).toEqual(before);
    expect(statements.every((statement) => /^\s*SELECT/i.test(statement))).toBe(true);
  }
);

test.each([
  `UPDATE materials SET status=0 WHERE id=${BAD_MATERIAL_ID}`,
  `UPDATE materials SET deleted_at='2026-11-01' WHERE id=${BAD_MATERIAL_ID}`,
  `DELETE FROM materials WHERE id=${BAD_MATERIAL_ID}`,
])(
  'the shared writer independently rejects the same unusable inherited master before inserting any detail: %s',
  async (sql) => {
    database.exec(sql);
    const before = sourceDetails();
    await expect(
      bomService._insertBomDetails(connection, TARGET_BOM_ID, before, null, {
        subBomMap: new Map(),
        allowZeroQuantity: true,
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400 });
    expect(
      database
        .prepare('SELECT COUNT(*) AS count FROM bom_details WHERE bom_id=?')
        .get(TARGET_BOM_ID).count
    ).toBe(0);
    expect(statements.some((statement) => /^\s*INSERT/i.test(statement))).toBe(false);
    expect(sourceDetails()).toEqual(before);
  }
);

test('new or substituted inactive material IDs cannot become historical rows by reusing a source detail ID', async () => {
  database.exec(`UPDATE materials SET status=0 WHERE id=${BAD_MATERIAL_ID}`);
  const source = sourceDetails()[0];
  const attempted = { ...source, material_id: BAD_MATERIAL_ID, quantity: 2 };
  await expect(
    loadWriteDependencies([attempted], connection, {
      lock: true,
      allowZeroQuantity: true,
      zeroQuantityDetailIds: new Set([source.id]),
    })
  ).rejects.toMatchObject({
    message: expect.stringContaining(BAD_MATERIAL_CODE),
    extra: expect.objectContaining({ dependencyRole: 'bom_component', materialState: 'inactive' }),
  });
  expect(sourceDetails()[0].material_id).toBe(2000);
  expect(statements.every((statement) => /^\s*SELECT/i.test(statement))).toBe(true);
});

test('stored descendants keep the same material-state boundary even when their quantity is historical', async () => {
  database.exec(`
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at)
      VALUES(5000,2000,'V1',1,'原审核员','2026-11-01');
    INSERT INTO bom_details(bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES(5000,${BAD_MATERIAL_ID},0,1,1,1,0);
    UPDATE materials SET status=0 WHERE id=${BAD_MATERIAL_ID};
  `);
  await expect(
    loadWriteDependencies([sourceDetails()[0]], connection, {
      lock: true,
      allowZeroQuantity: true,
    })
  ).rejects.toMatchObject({
    message: expect.stringContaining(BAD_MATERIAL_CODE),
    extra: expect.objectContaining({ dependencyRole: 'bom_component', materialState: 'inactive' }),
  });
  expect(statements.some((sql) => /SELECT\b[\s\S]*\bFROM bom_details WHERE bom_id/.test(sql))).toBe(true);
  expect(statements.every((sql) => /^\s*SELECT/i.test(sql))).toBe(true);
});
