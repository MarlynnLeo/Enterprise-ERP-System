jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/authorization/ScopeGuard', () => ({ assertAccess: jest.fn() }));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const {
  findReferenceComponent,
  resolveTargets,
} = require('../../src/services/ai/AIMutationTargets');
const { payloadHash } = require('../../src/utils/operationIdentity');
let database;
let connection;

// The target resolver and every material/BOM query run against real SQL. Only
// MySQL locking syntax and array placeholders are adapted for the in-memory DB.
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
      status INTEGER, approved_by TEXT, approved_at TEXT, deleted_at TEXT, remark TEXT,
      created_at TEXT, created_by TEXT, updated_at TEXT, updated_by TEXT, attachment TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY, bom_id INTEGER, material_id INTEGER,
      quantity REAL, base_quantity REAL, unit_id INTEGER, level INTEGER, parent_id INTEGER,
      has_sub_bom INTEGER, ref_bom_id INTEGER);
    INSERT INTO units VALUES (1,'个','PCS',1,NULL);
    INSERT INTO materials VALUES
      (10,'PRODUCT','参考成品','MODEL',1,1,NULL),
      (20,'SUB','组件','ASSEMBLY',1,1,NULL),
      (40,'TARGET','目标成品','TARGET-MODEL',1,1,NULL),
      (301,'INLINE','内联追加零件','INLINE-S1',1,1,NULL),
      (302,'EXTERNAL','外部零件','EXTERNAL-S1',1,1,NULL),
      (303,'OLD','原零件','OLD-S1',1,1,NULL),
      (304,'OTHER','其他零件','OTHER-S1',1,1,NULL);
    INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,deleted_at) VALUES
      (1,10,'V1',1,'reviewer','2026-11-01',NULL),
      (2,20,'V1',1,'reviewer','2026-11-01',NULL),
      (3,20,'V2',1,NULL,NULL,NULL),
      (4,40,'V1',1,'reviewer','2026-11-01',NULL);
    INSERT INTO bom_details VALUES
      (100,1,20,1,1,1,1,0,1,2),
      (101,1,301,2,1,1,2,100,0,NULL),
      (200,2,302,3,1,1,1,0,0,NULL),
      (300,3,304,4,1,1,1,0,0,NULL),
      (400,4,303,1,1,1,1,0,0,NULL),
      (401,4,304,1,1,1,1,0,0,NULL);
  `);
  connection = { query: jest.fn(query) };
  pool.query.mockImplementation(() => {
    throw new Error('Reference selection must use the supplied transaction connection');
  });
});

afterEach(() => database.close());

test.each([
  ['INLINE', 301],
  ['EXTERNAL', 302],
])('a mixed external and inline reference finds %s on the caller connection', async (code, id) => {
  const reference = await findReferenceComponent('PRODUCT', code, connection, true);
  expect(reference.material).toMatchObject({ id, code });
  expect(reference.structures.map((structure) => structure.bom.id)).toEqual([1, 2]);
  expect(reference.structures[0].details.map((line) => line.id)).toEqual([100, 101]);
  expect(reference.structures[1].details.map((line) => line.id)).toEqual([200]);
  expect(connection.query.mock.calls.some(([sql]) => /FOR UPDATE/.test(sql))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('an implicit child reference selects the approved version instead of a newer draft', async () => {
  database.exec('UPDATE bom_details SET ref_bom_id=NULL WHERE id=100');
  const reference = await findReferenceComponent('PRODUCT', 'EXTERNAL', connection, true);
  expect(reference.material.id).toBe(302);
  expect(reference.structures.map((structure) => structure.bom.id)).toEqual([1, 2]);
  expect(pool.query).not.toHaveBeenCalled();
});

test('the replacement snapshot includes external and inline dependencies and canonical targets', async () => {
  const args = {
    productKeyword: 'TARGET-MODEL',
    oldMaterialKeyword: '原零件',
    newMaterialKeyword: '内联追加零件',
    referenceProductKeyword: 'MODEL',
  };
  const before = await resolveTargets('replace_bom_material', args, { connection }, { lock: true });
  expect(before.args).toEqual({
    productKeyword: 'TARGET',
    oldMaterialKeyword: 'OLD',
    newMaterialKeyword: 'INLINE',
    referenceProductKeyword: 'PRODUCT',
  });
  expect(before.targetId).toBe(4);
  expect(before.data).toMatchObject({
    oldMaterial: { materialId: 303, code: 'OLD' },
    newMaterial: { id: 301, code: 'INLINE', quantity: 1 },
    referenceProduct: { id: 10, code: 'PRODUCT' },
  });
  expect(before.snapshot.reference.structures.map((structure) => structure.bom.id)).toEqual([1, 2]);
  database.exec('UPDATE bom_details SET quantity=9 WHERE id=101');
  const after = await resolveTargets(
    'replace_bom_material',
    before.args,
    { connection },
    { lock: true }
  );
  expect(payloadHash(after.snapshot)).not.toBe(payloadHash(before.snapshot));
  expect(pool.query).not.toHaveBeenCalled();
});

test('a recursive external child cannot provide a mutation reference', async () => {
  database.exec('INSERT INTO bom_details VALUES (201,2,10,1,1,1,1,0,1,1)');
  await expect(findReferenceComponent('PRODUCT', 'INLINE', connection, true)).rejects.toMatchObject(
    {
      statusCode: 400,
      code: 'VALIDATION_ERROR',
      message: '参考BOM存在循环或层级过深',
    }
  );
  expect(pool.query).not.toHaveBeenCalled();
});

test('a missing referenced structure prevents selection even when the root has a matching line', async () => {
  database.exec('UPDATE bom_details SET ref_bom_id=999 WHERE id=100');
  await expect(findReferenceComponent('PRODUCT', 'INLINE', connection, true)).rejects.toMatchObject(
    {
      statusCode: 400,
      message: '参考子BOM不存在，不能据此替换物料',
    }
  );
});
