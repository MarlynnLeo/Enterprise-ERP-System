jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const {
  captureBomDraftInheritance,
  matchInheritedInactiveMaterial,
  getBomDraftInheritanceSnapshot,
  validateBomDraftInheritance,
} = require('../../src/utils/bomDraftInheritance');
const SOURCE = 4877;
const INACTIVE = 15006;
const INACTIVE_DETAIL = 109823;
let database;
let connection;
let queries;

async function query(sql, parameters = []) {
  queries.push(sql);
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

const details = (bomId = SOURCE) =>
  database.prepare('SELECT * FROM bom_details WHERE bom_id=? ORDER BY level,id').all(bomId);
const material = (id = INACTIVE) => database.prepare('SELECT * FROM materials WHERE id=?').get(id);
const original = () => details().find((line) => line.id === INACTIVE_DETAIL);
const capture = (options) => captureBomDraftInheritance(SOURCE, connection, options);

function nestedReference(refBomId = 8100, approvedBy = '原审核员') {
  database.exec(`
    INSERT INTO materials VALUES (4000,'OLD-LEAF','旧停用下级','S-OLD',2,0,NULL),(4001,'NEW-LEAF','新停用下级','S-NEW',2,0,NULL);
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at) VALUES
      (8100,3000,'V1',2,${approvedBy === null ? 'NULL' : "'原审核员'"},'2026-11-01'),
      (8101,3000,'V2',1,'原审核员','2026-11-03');
    INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id,has_sub_bom)
      VALUES (28100,8100,4000,2,1,2,1,0,0),(28101,8101,4001,3,1,2,1,0,0);
    UPDATE bom_details SET has_sub_bom=1,ref_bom_id=${refBomId === null ? 'NULL' : refBomId} WHERE id=18000;
  `);
}

beforeEach(() => {
  jest.resetAllMocks();
  queries = [];
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT, name TEXT, specs TEXT,
      unit_id INTEGER, status INTEGER, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY, product_id INTEGER, version TEXT,
      status INTEGER, remark TEXT, created_at TEXT, created_by TEXT, updated_at TEXT,
      updated_by TEXT, attachment TEXT, approved_by TEXT, approved_at TEXT, deleted_at TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY, bom_id INTEGER, material_id INTEGER,
      position TEXT, quantity REAL, base_quantity REAL, is_critical INTEGER DEFAULT 0,
      unit_id INTEGER, remark TEXT, level INTEGER, parent_id INTEGER,
      has_sub_bom INTEGER DEFAULT 0, ref_bom_id INTEGER);
    INSERT INTO materials VALUES (17224,'105224336','合成脚踏开关','HRF-HD6P2YBW-RW-0M',2,1,NULL);
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at)
      VALUES (4877,17224,'V1.1',1,'原审核员','2026-11-01');
  `);
  const addMaterial = database.prepare('INSERT INTO materials VALUES (?,?,?,?,2,?,NULL)');
  const addDetail = database.prepare(
    'INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,is_critical,unit_id,level,parent_id) VALUES(?,?,?,?,1,?,2,1,0)'
  );
  for (let index = 0; index < 53; index += 1) {
    const id = index === 23 ? INACTIVE : 2000 + index;
    addMaterial.run(
      id,
      index === 23 ? '3012001071' : `TEST-PART-${index}`,
      index === 23 ? '防水微动开关' : `合成子件${index}`,
      `S-${index}`,
      index === 23 ? 0 : 1
    );
    addDetail.run(
      109800 + index,
      SOURCE,
      id,
      index === 23 ? 4 : index === 51 ? 0 : 1,
      index === 23 ? 1 : 0
    );
  }
  for (let index = 0; index < 7; index += 1) {
    addMaterial.run(3000 + index, `TEST-LEAF-${index}`, `合成下级${index}`, `L-${index}`, 1);
    database
      .prepare(
        'INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at) VALUES(?,?,?,1,?,?)'
      )
      .run(8000 + index, 2000 + index, 'V2', '原审核员', '2026-11-02');
    addDetail.run(18000 + index, 8000 + index, 3000 + index, 1, 0);
  }
  database.exec(`
    INSERT INTO materials VALUES (4999,'UNSELECTED-OLD','未选用旧停用零件','OLD',2,0,NULL);
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at)
      VALUES (7990,2000,'V1',2,'原审核员','2026-10-01');
    INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES (17990,7990,4999,1,1,2,1,0);
    UPDATE bom_details SET has_sub_bom=1,ref_bom_id=7990 WHERE id=109800;
  `);
  connection = { query: jest.fn(query) };
  pool.query.mockImplementation(() => {
    throw new Error('Inheritance source escaped its transaction');
  });
});

afterEach(() => {
  jest.restoreAllMocks();
  database.close();
});

test('the source proof signs all 53 root rows and the actual 60-row, eight-BOM write closure', async () => {
  const proof = await capture({ lock: true });
  const snapshot = getBomDraftInheritanceSnapshot(proof);
  expect(snapshot.sources).toHaveLength(8);
  expect(snapshot.sources.reduce((count, source) => count + source.details.length, 0)).toBe(60);
  expect(snapshot.sources.find((source) => source.bomId === SOURCE).details).toHaveLength(53);
  expect(snapshot.rootSelections.find((selection) => selection.detailId === 109800)).toMatchObject({
    selectedBomId: 8000,
    selection: 'latest_approved',
  });
  expect(snapshot.sources.some((source) => source.bomId === 7990)).toBe(false);
  expect(matchInheritedInactiveMaterial(proof, original(), material(), connection)).toMatchObject({
    sourceBomId: SOURCE,
    sourceDetailId: INACTIVE_DETAIL,
    materialId: INACTIVE,
    materialCode: '3012001071',
    materialName: '防水微动开关',
    quantity: 4,
    baseQuantity: 1,
    unitId: 2,
    isCritical: 1,
  });
  expect(
    matchInheritedInactiveMaterial(proof, details(7990)[0], material(4999), connection)
  ).toBeNull();
  expect(queries.every((sql) => /FOR UPDATE\s*$/.test(sql))).toBe(true);
  expect(pool.query).not.toHaveBeenCalled();
});

test('equivalent numeric SQL and JSON representations preserve exact source identity', async () => {
  const proof = await capture();
  const line = {
    ...original(),
    id: String(INACTIVE_DETAIL),
    bom_id: String(SOURCE),
    material_id: String(INACTIVE),
    unit_id: '2',
    quantity: '4.0000',
    base_quantity: '1.0000',
    level: '1',
    parent_id: '0',
    is_critical: true,
    has_sub_bom: '0',
    ref_bom_id: 0,
  };
  expect(
    matchInheritedInactiveMaterial(
      proof,
      line,
      { ...material(), status: '0', unit_id: '2' },
      connection
    )
  ).not.toBeNull();
});

test('JSON, copied shapes, another connection and an omitted connection cannot forge the proof', async () => {
  const proof = await capture();
  expect(Object.isFrozen(proof)).toBe(true);
  for (const fake of [
    JSON.parse(JSON.stringify(proof)),
    { ...proof },
    { sourceBomId: SOURCE, eligible: true },
    null,
  ]) {
    expect(matchInheritedInactiveMaterial(fake, original(), material(), connection)).toBeNull();
    await expect(validateBomDraftInheritance(fake, details(), connection)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  }
  const otherConnection = { query: jest.fn(query) };
  expect(matchInheritedInactiveMaterial(proof, original(), material(), otherConnection)).toBeNull();
  expect(matchInheritedInactiveMaterial(proof, original(), material())).toBeNull();
  await expect(
    validateBomDraftInheritance(proof, details(), otherConnection)
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  expect(otherConnection.query).not.toHaveBeenCalled();
});

test('snapshot callers cannot change eligibility, source rows or the captured material state', async () => {
  const proof = await capture();
  const snapshot = getBomDraftInheritanceSnapshot(proof);
  snapshot.sources.find((source) => source.bomId === SOURCE).eligible = false;
  snapshot.sources
    .find((source) => source.bomId === SOURCE)
    .details.find((line) => line.id === INACTIVE_DETAIL).quantity = 999;
  snapshot.materials.find(({ id }) => id === INACTIVE).material.status = 1;
  expect(matchInheritedInactiveMaterial(proof, original(), material(), connection)?.quantity).toBe(
    4
  );
  expect(
    getBomDraftInheritanceSnapshot(proof).materials.find(({ id }) => id === INACTIVE).material
      .status
  ).toBe(0);
  expect(() => getBomDraftInheritanceSnapshot(JSON.parse(JSON.stringify(proof)))).toThrow(
    expect.objectContaining({ code: 'VALIDATION_ERROR' })
  );
});

test.each([
  ['id', INACTIVE_DETAIL + 1],
  ['bom_id', 6000],
  ['material_id', 2000],
  ['unit_id', 1],
  ['quantity', 5],
  ['base_quantity', 2],
  ['level', 2],
  ['parent_id', 109800],
  ['position', 'NEW-POSITION'],
  ['remark', '新备注'],
  ['is_critical', 0],
  ['has_sub_bom', 1],
  ['ref_bom_id', 8000],
])(
  'a changed inactive source field %s cannot receive inheritance permission',
  async (field, value) => {
    const proof = await capture();
    const line = { ...original(), [field]: value };
    expect(matchInheritedInactiveMaterial(proof, line, material(), connection)).toBeNull();
  }
);

test.each([
  ['quantity', 5],
  ['base_quantity', 2],
  ['unit_id', 1],
  ['is_critical', 0],
  ['position', 'NEW'],
  ['remark', '新备注'],
  ['has_sub_bom', 1],
])(
  'write validation rejects a changed inactive %s while the database source is unchanged',
  async (field, value) => {
    const proof = await capture();
    const input = details().map((line) =>
      line.id === INACTIVE_DETAIL ? { ...line, [field]: value } : line
    );
    await expect(validateBomDraftInheritance(proof, input, connection)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  }
);

test('active wire quantities may change and only the unchanged inactive row receives permission', async () => {
  const proof = await capture();
  const before = details();
  const input = before.map((line) => (line.id === 109810 ? { ...line, quantity: 5.2 } : line));
  queries = [];
  await expect(validateBomDraftInheritance(proof, input, connection)).resolves.toBe(true);
  expect(details()).toEqual(before);
  expect(queries.every((sql) => /^\s*SELECT/i.test(sql) && /FOR UPDATE\s*$/.test(sql))).toBe(true);
});

test('duplicating an inherited source ID cannot authorize another inactive line', async () => {
  const proof = await capture();
  await expect(
    validateBomDraftInheritance(proof, [...details(), { ...original() }], connection)
  ).rejects.toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('重复') });
});

test.each(['new', 'replacement'])(
  '%s inactive lines cannot borrow a source material or detail identity',
  async (kind) => {
    const proof = await capture();
    const input = details();
    if (kind === 'new')
      input.push({
        material_id: INACTIVE,
        quantity: 4,
        base_quantity: 1,
        unit_id: 2,
        level: 1,
        parent_id: 0,
      });
    else input[10] = { ...input[10], material_id: INACTIVE, quantity: 4 };
    await expect(validateBomDraftInheritance(proof, input, connection)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: expect.stringContaining('停用子件'),
    });
  }
);

test.each([null, '', false, 1, 2])(
  'a material status %p cannot be substituted for the captured disabled state',
  async (status) => {
    const proof = await capture();
    expect(
      matchInheritedInactiveMaterial(proof, original(), { ...material(), status }, connection)
    ).toBeNull();
  }
);

test('unapproved source signatures grant no inactive exemption while fully active draft copies remain valid', async () => {
  database.exec(`UPDATE bom_masters SET approved_by=NULL,approved_at=NULL WHERE id=${SOURCE}`);
  let proof = await capture();
  expect(
    getBomDraftInheritanceSnapshot(proof).sources.find((source) => source.bomId === SOURCE).eligible
  ).toBe(false);
  expect(matchInheritedInactiveMaterial(proof, original(), material(), connection)).toBeNull();
  await expect(validateBomDraftInheritance(proof, details(), connection)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
  database.exec(`UPDATE materials SET status=1 WHERE id=${INACTIVE}`);
  proof = await capture();
  await expect(validateBomDraftInheritance(proof, details(), connection)).resolves.toBe(true);
});

test('an unapproved top-level source cannot borrow inactive eligibility from an approved child origin', async () => {
  database.exec(`
    UPDATE bom_masters SET approved_by=NULL,approved_at=NULL WHERE id=${SOURCE};
    UPDATE materials SET status=1 WHERE id=${INACTIVE};
    UPDATE materials SET status=0 WHERE id=3000;
  `);
  const proof = await capture();
  expect(
    getBomDraftInheritanceSnapshot(proof).sources.find((source) => source.bomId === 8000).eligible
  ).toBe(true);
  expect(
    matchInheritedInactiveMaterial(proof, details(8000)[0], material(3000), connection)
  ).toBeNull();
});

test('a genuine approved descendant row cannot be added as a new inactive root row', async () => {
  nestedReference();
  const proof = await capture();
  const descendant = details(8100)[0];
  expect(
    matchInheritedInactiveMaterial(proof, descendant, material(4000), connection)
  ).not.toBeNull();
  await expect(
    validateBomDraftInheritance(proof, [...details(), descendant], connection)
  ).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
    message: expect.stringContaining('停用子件'),
  });
});

test('stored explicit descendants retain the pinned approved origin instead of a newer approved sibling', async () => {
  nestedReference();
  const proof = await capture();
  const snapshot = getBomDraftInheritanceSnapshot(proof);
  expect(snapshot.sources.some((source) => source.bomId === 8100)).toBe(true);
  expect(snapshot.sources.some((source) => source.bomId === 8101)).toBe(false);
  expect(
    matchInheritedInactiveMaterial(proof, details(8100)[0], material(4000), connection)?.sourceBomId
  ).toBe(8100);
  expect(
    matchInheritedInactiveMaterial(proof, details(8101)[0], material(4001), connection)
  ).toBeNull();
});

test('stored implicit descendants select the latest approved origin', async () => {
  nestedReference(null);
  const proof = await capture();
  const snapshot = getBomDraftInheritanceSnapshot(proof);
  expect(snapshot.sources.some((source) => source.bomId === 8100)).toBe(false);
  expect(snapshot.sources.some((source) => source.bomId === 8101)).toBe(true);
  expect(
    matchInheritedInactiveMaterial(proof, details(8101)[0], material(4001), connection)?.sourceBomId
  ).toBe(8101);
});

test('an explicitly referenced unapproved descendant is signed but cannot authorize its inactive row', async () => {
  nestedReference(8100, null);
  const proof = await capture();
  expect(
    getBomDraftInheritanceSnapshot(proof).sources.find((source) => source.bomId === 8100)
  ).toMatchObject({ eligible: false, details: [{ id: 28100 }] });
  expect(
    matchInheritedInactiveMaterial(proof, details(8100)[0], material(4000), connection)
  ).toBeNull();
});

test.each([
  `UPDATE bom_masters SET approved_by=NULL WHERE id=${SOURCE}`,
  `UPDATE bom_masters SET deleted_at='2026-11-12' WHERE id=${SOURCE}`,
  `UPDATE bom_masters SET version='V9' WHERE id=${SOURCE}`,
  `UPDATE bom_details SET quantity=5 WHERE id=${INACTIVE_DETAIL}`,
  `UPDATE bom_details SET is_critical=0 WHERE id=${INACTIVE_DETAIL}`,
  `UPDATE materials SET status=1 WHERE id=${INACTIVE}`,
  `UPDATE materials SET name='改名' WHERE id=${INACTIVE}`,
])('a changed source or material snapshot cannot pass a prior proof: %s', async (sql) => {
  const proof = await capture();
  const input = details();
  database.exec(sql);
  await expect(validateBomDraftInheritance(proof, input, connection)).rejects.toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
    statusCode: 409,
  });
});

test('an approved child revision changes the source proof even when root rows are identical', async () => {
  const proof = await capture();
  database.exec(`
    INSERT INTO bom_masters(id,product_id,version,status,approved_by,approved_at)
      VALUES(8200,2000,'V3',1,'原审核员','2026-11-10');
    INSERT INTO bom_details(id,bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id)
      VALUES(28200,8200,3000,9,1,2,1,0);
  `);
  await expect(validateBomDraftInheritance(proof, details(), connection)).rejects.toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
  });
});

test.each([
  `UPDATE materials SET deleted_at='2026-11-01' WHERE id=${INACTIVE}`,
  `DELETE FROM materials WHERE id=${INACTIVE}`,
])('deleted or missing master records never gain inheritance permission: %s', async (sql) => {
  database.exec(sql);
  const proof = await capture();
  expect(matchInheritedInactiveMaterial(proof, original(), material(), connection)).toBeNull();
  await expect(validateBomDraftInheritance(proof, details(), connection)).rejects.toMatchObject({
    code: 'VALIDATION_ERROR',
  });
});

test('SQL failures remain failures rather than an accepted or supposedly changed source snapshot', async () => {
  const proof = await capture();
  const error = Object.assign(new Error('synthetic connection lost'), { code: 'ECONNRESET' });
  connection.query.mockRejectedValueOnce(error);
  await expect(validateBomDraftInheritance(proof, details(), connection)).rejects.toBe(error);
});
