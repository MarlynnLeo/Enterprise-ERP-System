jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const BomExplosionService = require('../../src/services/BomExplosionService');
const { loadWriteDependencies } = require('../../src/services/ai/AIMutationBomDependencies');
const { payloadHash } = require('../../src/utils/operationIdentity');
let database;
let connection;
const rootLine = (changes = {}) => ({
  id: 100,
  material_id: 20,
  quantity: 1,
  base_quantity: 1,
  unit_id: 1,
  level: 1,
  parent_id: 0,
  has_sub_bom: 1,
  ref_bom_id: 2,
  ...changes,
});

async function query(sql, parameters = []) {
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
  return [database.prepare(adapted).all(...values)];
}

beforeEach(() => {
  jest.resetAllMocks();
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, code TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY, product_id INTEGER, version TEXT,
      status INTEGER, remark TEXT, created_at TEXT, created_by TEXT, updated_at TEXT,
      updated_by TEXT, attachment TEXT, approved_by TEXT, approved_at TEXT, deleted_at TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY, bom_id INTEGER, material_id INTEGER,
      quantity REAL, base_quantity REAL, unit_id INTEGER, level INTEGER, parent_id INTEGER,
      has_sub_bom INTEGER, ref_bom_id INTEGER);
    INSERT INTO units VALUES (1,'个','PCS',1,NULL),(2,'米','M',1,NULL),(3,'停用单位','OFF',0,NULL);
    INSERT INTO materials VALUES
      (20,'SUB','组件','SUB-S1',1,1,NULL),
      (30,'NESTED','下级组件','NESTED-S1',1,1,NULL),
      (40,'UNRELATED','其他成品','UNRELATED-S1',1,1,NULL),
      (301,'INLINE','内联追加零件','INLINE-S1',1,1,NULL),
      (302,'EXTERNAL','原外部零件','EXTERNAL-S1',1,1,NULL),
      (303,'NEW','新版外部零件','NEW-S1',1,1,NULL),
      (304,'LEAF','无子BOM零件','LEAF-S1',1,1,NULL);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at) VALUES
      (2,20,'V2',1,'reviewer','2026-11-01'),
      (3,20,'V3',2,'reviewer','2026-11-03'),
      (4,20,'V4',1,NULL,NULL),
      (5,30,'V1',2,'reviewer','2026-11-01'),
      (6,30,'V2',1,'reviewer','2026-11-02');
    INSERT INTO bom_details VALUES
      (200,2,304,1,1,1,1,0,0,NULL),
      (300,3,30,1,1,1,1,0,1,5),
      (301,3,301,2,1,1,2,300,0,NULL),
      (400,4,304,8,1,1,1,0,0,NULL),
      (500,5,302,3,1,1,1,0,0,NULL),
      (600,6,303,4,1,1,1,0,0,NULL);
  `);
  connection = { query: jest.fn(query) };
  pool.query.mockImplementation(() => {
    throw new Error('A BOM write dependency escaped its transaction');
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  database.close();
});

test('root selection invokes the approved-version SSOT with locking reads and ignores newer drafts', async () => {
  const ssot = jest.spyOn(BomExplosionService, 'getLatestApprovedBomMap');
  const result = await loadWriteDependencies([rootLine()], connection, { lock: true });
  expect(ssot).toHaveBeenCalledTimes(1);
  expect(result.subBomMap.get(20)).toMatchObject({
    id: 3,
    version: 'V3',
    status: 2,
    approved_by: 'reviewer',
  });
  expect(result.snapshot.selections).toEqual([
    expect.objectContaining({
      materialId: 20,
      source: 'explicit',
      previousBomId: 2,
      previousVersion: 'V2',
      selectedBomId: 3,
      selectedVersion: 'V3',
    }),
  ]);
  expect(result.referenceChanges).toEqual([
    expect.objectContaining({
      materialCode: 'SUB',
      previousBomId: 2,
      nextBomId: 3,
      nextVersion: 'V3',
    }),
  ]);
  expect(result.referenceChanges[0].message).toContain('V2（#2） → V3（#3，已审核）');
  expect(connection.query.mock.calls.every(([sql]) => /FOR UPDATE\s*$/.test(sql))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('the snapshot includes both inline details and the actual explicitly pinned descendant', async () => {
  const result = await loadWriteDependencies([rootLine()], connection);
  expect(result.snapshot.structures.map((structure) => structure.bom.id)).toEqual([3, 5]);
  expect(result.snapshot.structures[0]).toMatchObject({
    details: [{ id: 300 }, { id: 301 }],
    references: [{ detailId: 300, source: 'explicit', selectedBomId: 5, selectedVersion: 'V1' }],
  });
  expect(result.snapshot.materials.map((material) => material.id)).toEqual([20, 30, 301, 302]);
  expect(result.snapshot.units.map((unit) => unit.id)).toEqual([1]);
  expect(result.subBomMap.has(30)).toBe(false);
  expect(connection.query.mock.calls.every(([sql]) => !/FOR UPDATE/.test(sql))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('implicit descendants select the latest approved version and record their source', async () => {
  database.exec('UPDATE bom_details SET ref_bom_id=NULL WHERE id=300');
  const result = await loadWriteDependencies([rootLine()], connection, { lock: true });
  expect(result.snapshot.structures.map((structure) => structure.bom.id)).toEqual([3, 6]);
  expect(result.snapshot.structures[0].references).toEqual([
    { detailId: 300, materialId: 30, source: 'implicit', selectedBomId: 6, selectedVersion: 'V2' },
  ]);
  expect(result.snapshot.materials.map((material) => material.id)).toEqual([20, 30, 301, 303]);
});

test('unchanged fixed references have no preview change while implicit and new references are explained', async () => {
  expect(
    (await loadWriteDependencies([rootLine({ ref_bom_id: 3 })], connection)).referenceChanges
  ).toEqual([]);
  for (const hasSubBom of [0, 1]) {
    const result = await loadWriteDependencies(
      [rootLine({ ref_bom_id: null, has_sub_bom: hasSubBom })],
      connection
    );
    expect(result.referenceChanges[0]).toMatchObject({
      source: hasSubBom ? 'implicit' : 'none',
      previousBomId: null,
      nextBomId: 3,
    });
  }
});

test('an approved child revision after preview changes the write snapshot even when root lines stay identical', async () => {
  const before = await loadWriteDependencies([rootLine()], connection, { lock: true });
  database.exec(`
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at)
      VALUES(7,20,'V5',1,'reviewer','2026-11-04');
    INSERT INTO bom_details VALUES(700,7,303,9,1,1,1,0,0,NULL);
  `);
  const after = await loadWriteDependencies([rootLine()], connection, { lock: true });
  expect(payloadHash(after.snapshot)).not.toBe(payloadHash(before.snapshot));
  expect(after.subBomMap.get(20).id).toBe(7);
  expect(after.referenceChanges[0].nextVersion).toBe('V5');
});

test.each([
  'UPDATE bom_details SET quantity=9 WHERE id=500',
  "UPDATE materials SET specs='CHANGED' WHERE id=302",
  "UPDATE units SET name='件' WHERE id=1",
])('a recursive detail or master-data change alters the confirmation snapshot: %s', async (sql) => {
  const before = await loadWriteDependencies([rootLine()], connection);
  database.exec(sql);
  const after = await loadWriteDependencies([rootLine()], connection);
  expect(payloadHash(after.snapshot)).not.toBe(payloadHash(before.snapshot));
});

test.each([
  ['UPDATE materials SET status=0 WHERE id=20', '物料'],
  ['UPDATE materials SET deleted_at=CURRENT_TIMESTAMP WHERE id=302', '物料'],
  ['UPDATE units SET status=0 WHERE id=1', '单位'],
  ['UPDATE bom_details SET ref_bom_id=999 WHERE id=300', '子BOM'],
  ['UPDATE bom_details SET ref_bom_id=-1 WHERE id=300', '子BOM'],
  ['UPDATE bom_masters SET deleted_at=CURRENT_TIMESTAMP WHERE id=5', '子BOM'],
  ['UPDATE bom_masters SET product_id=40 WHERE id=5', '不一致'],
])('invalid write dependencies fail closed: %s', async (sql, message) => {
  database.exec(sql);
  await expect(
    loadWriteDependencies([rootLine()], connection, { lock: true })
  ).rejects.toMatchObject({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
    message: expect.stringContaining(message),
  });
});

test('new root zero quantities are rejected while existing referenced zero rows remain readable', async () => {
  await expect(
    loadWriteDependencies([rootLine({ quantity: 0 })], connection)
  ).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
    message: expect.stringContaining('正数'),
  });
  database.exec('UPDATE bom_details SET quantity=0 WHERE id=500');
  const result = await loadWriteDependencies([rootLine()], connection);
  expect(
    result.snapshot.structures.find((structure) => structure.bom.id === 5).details[0].quantity
  ).toBe(0);
  expect(result.zeroQuantityCount).toBe(1);
});

test('only trusted original zero detail IDs may retain a root zero quantity', async () => {
  const options = { zeroQuantityDetailIds: new Set([100]) };
  expect(
    (await loadWriteDependencies([rootLine({ quantity: 0 })], connection, options))
      .zeroQuantityCount
  ).toBe(1);
  await expect(
    loadWriteDependencies([rootLine({ id: 101, quantity: 0 })], connection, options)
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('正数') });
});

test.each([null, '', 'bad-quantity', -1, 100000000000])(
  'clone compatibility still rejects malformed recursive quantities %p',
  async (quantity) => {
    database.prepare('UPDATE bom_details SET quantity=? WHERE id=500').run(quantity);
    await expect(
      loadWriteDependencies([rootLine()], connection, { allowZeroQuantity: true })
    ).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('EXTERNAL'),
    });
  }
);

test('recursive references and inline parent cycles are rejected', async () => {
  database.exec('INSERT INTO bom_details VALUES(501,5,20,1,1,1,1,0,1,3)');
  await expect(loadWriteDependencies([rootLine()], connection)).rejects.toMatchObject({
    message: '参考BOM存在循环引用',
  });
  database.exec(
    'DELETE FROM bom_details WHERE id=501; UPDATE bom_details SET parent_id=301 WHERE id=300'
  );
  await expect(loadWriteDependencies([rootLine()], connection)).rejects.toMatchObject({
    message: '参考BOM存在循环引用',
  });
});

test('the 20-level limit includes both inline nesting and external child structures', async () => {
  const chain = Array.from({ length: 20 }, (_, index) =>
    rootLine({
      id: index + 1,
      material_id: 304,
      parent_id: index,
      has_sub_bom: 0,
      ref_bom_id: null,
    })
  );
  expect((await loadWriteDependencies(chain, connection)).subBomMap.size).toBe(0);
  await expect(
    loadWriteDependencies([...chain, rootLine({ id: 21, parent_id: 20 })], connection)
  ).rejects.toMatchObject({ message: '参考BOM层级超过20层' });
  await expect(
    loadWriteDependencies([...chain.slice(0, 19), rootLine({ id: 20, parent_id: 19 })], connection)
  ).rejects.toMatchObject({ message: '参考BOM层级超过20层' });
});

test('unit resolution follows explicit unit, material unit, then the active preferred default', async () => {
  const explicit = await loadWriteDependencies([rootLine({ unit_id: 2 })], connection);
  expect(explicit.snapshot.selections[0].unitId).toBe(2);
  expect(explicit.snapshot.units.map((unit) => unit.id)).toEqual([1, 2]);
  const materialDefault = await loadWriteDependencies([rootLine({ unit_id: null })], connection);
  expect(materialDefault.snapshot.selections[0].unitId).toBe(1);
  expect(materialDefault.snapshot.defaultUnit).toBeNull();
  database.exec('UPDATE materials SET unit_id=NULL WHERE id=304');
  const fallback = rootLine({ material_id: 304, unit_id: null, has_sub_bom: 0, ref_bom_id: null });
  const first = await loadWriteDependencies([fallback], connection);
  expect(first.snapshot.defaultUnit).toMatchObject({ id: 1, code: 'PCS' });
  database.exec('UPDATE units SET status=0 WHERE id=1');
  const second = await loadWriteDependencies([fallback], connection);
  expect(second.snapshot.defaultUnit.id).toBe(2);
  expect(payloadHash(second.snapshot)).not.toBe(payloadHash(first.snapshot));
});

test('loss of an approved child produces an explicit cancellation of its old reference', async () => {
  database.exec('UPDATE bom_masters SET approved_by=NULL WHERE product_id=20');
  const result = await loadWriteDependencies([rootLine()], connection);
  expect(result.subBomMap.size).toBe(0);
  expect(result.referenceChanges[0]).toMatchObject({ previousBomId: 2, nextBomId: null });
  expect(result.referenceChanges[0].message).toContain('无子BOM引用');
});

test('SQL errors are preserved and cannot be reported as a verified write snapshot', async () => {
  const error = Object.assign(new Error('connection lost'), { code: 'ECONNRESET' });
  connection.query.mockRejectedValueOnce(error);
  await expect(loadWriteDependencies([rootLine()], connection)).rejects.toBe(error);
});
