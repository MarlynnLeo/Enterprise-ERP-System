jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  },
}));

const { DatabaseSync } = require('node:sqlite');
const { pool } = require('../../src/config/db');
const BomExplosionService = require('../../src/services/BomExplosionService');
const { findMaterial } = require('../../src/services/ai/AIMaterialResolver');
const analysis = require('../../src/services/ai/AIBomAnalysisService');
let database;

async function query(sql, parameters = []) {
  const values = [];
  let index = 0;
  const adapted = sql.replace(/\?/g, () => {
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

function product(id, specs = `VAR-${id}`) {
  database
    .prepare('INSERT INTO materials (id,code,name,specs,unit_id,status) VALUES (?,?,?,?,1,1)')
    .run(id, `105-${id}`, `产品${id}`, specs);
}

function bom(id, productId, approvedAt = '2026-11-01', status = 1) {
  database
    .prepare(
      `INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at)
    VALUES (?,?,?,?,?,?)`
    )
    .run(id, productId, `V${id}`, status, approvedAt ? 'reviewer' : null, approvedAt);
}

function detail(bomId, materialId = 301, quantity = 1, unitId = 1, baseQuantity = 1) {
  database
    .prepare(
      `INSERT INTO bom_details (bom_id,material_id,quantity,base_quantity,unit_id,level,parent_id,has_sub_bom)
    VALUES (?,?,?,?,?,1,0,0)`
    )
    .run(bomId, materialId, quantity, baseQuantity, unitId);
}

function variants(count, quantity = () => 1) {
  for (let id = 1; id <= count; id++) {
    product(id);
    bom(id, id);
    detail(id, 301, quantity(id));
  }
}

beforeEach(() => {
  jest.clearAllMocks();
  database = new DatabaseSync(':memory:');
  database.exec(`
    CREATE TABLE units (id INTEGER PRIMARY KEY, name TEXT, status INTEGER, deleted_at TEXT);
    CREATE TABLE materials (id INTEGER PRIMARY KEY, code TEXT UNIQUE, name TEXT, specs TEXT,
      unit_id INTEGER, status INTEGER, cost_price REAL, deleted_at TEXT);
    CREATE TABLE bom_masters (id INTEGER PRIMARY KEY, product_id INTEGER, version TEXT,
      status INTEGER, remark TEXT, created_at TEXT, created_by TEXT, updated_at TEXT,
      updated_by TEXT, attachment TEXT, approved_by TEXT, approved_at TEXT, deleted_at TEXT);
    CREATE TABLE bom_details (id INTEGER PRIMARY KEY AUTOINCREMENT, bom_id INTEGER,
      material_id INTEGER, quantity REAL, base_quantity REAL, unit_id INTEGER, level INTEGER,
      parent_id INTEGER, has_sub_bom INTEGER, ref_bom_id INTEGER);
    CREATE TABLE inventory_stock_balances (material_id INTEGER, quantity REAL, batch_number TEXT);
    CREATE TABLE inventory_reservations (material_id INTEGER, reserved_quantity REAL, status TEXT);
    INSERT INTO units VALUES (1,'个',1,NULL),(2,'米',1,NULL);
    INSERT INTO materials VALUES (301,'PART','零件','PART-S1',1,1,2,NULL),(302,'OTHER','其他零件','OTHER-S1',1,1,NULL,NULL);
  `);
  pool.query.mockImplementation(query);
});

afterEach(() => {
  jest.restoreAllMocks();
  database.close();
});

test('an exact product code without an approved BOM never resolves to a prefix variant', async () => {
  product(1);
  product(2);
  database.exec("UPDATE materials SET code='105-1-X' WHERE id=2");
  bom(2, 2);
  detail(2);
  expect(await findMaterial('105-1', { requireBom: true })).toMatchObject({
    success: true,
    material: { id: 1, code: '105-1' },
    isAutoSelected: false,
  });
  expect(await analysis.queryBom({ productKeyword: '105-1' })).toMatchObject({
    success: false,
    code: 'NO_APPROVED_BOM',
  });
});

test('an unapproved draft does not count as an approved BOM candidate', async () => {
  product(1);
  bom(1, 1, null);
  detail(1);
  expect((await findMaterial('105-1', { requireBom: true })).material.bom_count).toBe(0);
  expect(await analysis.queryBom({ productKeyword: '105-1' })).toMatchObject({
    code: 'NO_APPROVED_BOM',
  });
});

test('material resolution can share the caller transaction connection', async () => {
  const connection = { query: jest.fn(query) };
  expect(await findMaterial('PART', { strict: true, connection })).toMatchObject({
    success: true,
    material: { id: 301, code: 'PART' },
  });
  expect(connection.query).toHaveBeenCalledTimes(1);
  expect(pool.query).not.toHaveBeenCalled();
});

test('complete candidates with the same material, unit and demand can form a consensus', async () => {
  variants(5, () => 3);
  const result = await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' });
  expect(result).toMatchObject({
    success: true,
    isConsensus: true,
    data: { items: [{ materialCode: 'PART', quantity: 3, unit: '个' }] },
  });
  expect(result.data.variants).toHaveLength(5);
  expect(result.data.consensusNote).toContain('全部 5 个候选');
});

test('the fifth differing candidate prevents the old four-candidate false consensus', async () => {
  variants(5, (id) => (id === 5 ? 9 : 1));
  const result = await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' });
  expect(result).toMatchObject({
    success: false,
    code: 'AMBIGUOUS_MATERIAL',
    candidatesComplete: true,
  });
  expect(result).not.toHaveProperty('isConsensus', true);
  expect(result.candidates).toHaveLength(5);
});

test('missing components in a candidate are not dropped from the consensus check', async () => {
  variants(3);
  database.exec('UPDATE bom_details SET material_id=302 WHERE bom_id=2');
  expect(
    await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' })
  ).toMatchObject({ success: false, code: 'AMBIGUOUS_MATERIAL' });
});

test('a candidate query failure remains unverified rather than a successful consensus', async () => {
  variants(3);
  const realExplosion = BomExplosionService.explodeBom.bind(BomExplosionService);
  jest.spyOn(BomExplosionService, 'explodeBom').mockImplementation((productId, ...args) => {
    if (productId === 2) throw new Error('simulated read failure');
    return realExplosion(productId, ...args);
  });
  expect(
    await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' })
  ).toMatchObject({ success: false, code: 'AMBIGUOUS_MATERIAL' });
});

test('identical quantities in different units do not form a consensus', async () => {
  variants(2, () => 3);
  database.exec('UPDATE bom_details SET unit_id=2 WHERE bom_id=2');
  expect(
    await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' })
  ).toMatchObject({ success: false, code: 'AMBIGUOUS_MATERIAL' });
});

test('a truncated candidate set cannot be described as a full consensus', async () => {
  variants(16);
  const explosion = jest.spyOn(BomExplosionService, 'explodeBom');
  const result = await analysis.queryBom({ productKeyword: 'VAR-', targetMaterialKeyword: 'PART' });
  expect(result).toMatchObject({
    success: false,
    code: 'AMBIGUOUS_MATERIAL',
    candidatesComplete: false,
    hasMoreCandidates: true,
  });
  expect(result.candidates).toHaveLength(15);
  expect(explosion).not.toHaveBeenCalled();
});

test('reverse usage selects the same effective approved version as BOM explosion and counts products separately from references', async () => {
  product(1);
  bom(11, 1, '2026-10-01', 2);
  detail(11, 301, 99);
  bom(12, 1, '2026-11-01');
  detail(12, 301, 6, 1, 2);
  detail(12, 301, 2);
  bom(13, 1, null);
  detail(13, 301, 200);
  product(2);
  bom(21, 2, '2026-10-01', 2);
  detail(21);
  bom(22, 2, '2026-11-01');
  detail(22, 302);
  product(3);
  bom(31, 3, '2026-11-01', 2);
  detail(31);
  bom(32, 3, null);
  detail(32, 302);
  const result = await analysis.whereUsed({ materialKeyword: 'PART' });
  expect(result).toMatchObject({
    success: true,
    data: {
      productCount: 2,
      bomCount: 2,
      totalCount: 2,
      referenceCount: 3,
      hasMore: false,
    },
  });
  expect(result.data.directParents.map((row) => row.bomId)).toEqual([12, 12, 31]);
  expect(result.data.directParents[0]).toMatchObject({ quantity: 3, baseQuantity: 2 });
});

test('reverse usage reports true totals when its displayed references are truncated', async () => {
  variants(60);
  const result = await analysis.whereUsed({ materialKeyword: 'PART' });
  expect(result.data).toMatchObject({
    productCount: 60,
    bomCount: 60,
    referenceCount: 60,
    totalCount: 60,
    hasMore: true,
  });
  expect(result.data.directParents).toHaveLength(50);
});

test('stock analysis still aggregates repeated leaves and subtracts active reservations', async () => {
  product(1);
  bom(1, 1);
  detail(1, 301, 2);
  detail(1, 301, 3);
  database.exec(
    "INSERT INTO inventory_stock_balances VALUES(301,20,'B1'),(301,900,'__LOCATION_LOCK__'); INSERT INTO inventory_reservations VALUES(301,8,'active'),(301,100,'cancelled');"
  );
  expect(await analysis.checkBomStock({ productKeyword: '105-1', planQuantity: 3 })).toMatchObject({
    success: true,
    data: {
      totalItems: 1,
      maxProducibleSets: 2,
      shortages: [{ quantity: 5, available: 12, required: 15, shortage: 3 }],
    },
  });
});

test.each([
  { stock: 0.3, reservation: 0, maxSets: 3, shortage: 0 },
  { stock: 0.4, reservation: 0.1, maxSets: 3, shortage: 0 },
  { stock: 0.299999, reservation: 0, maxSets: 2, shortage: 0.000001 },
  { stock: 0.3, reservation: 0.1, maxSets: 2, shortage: 0.1 },
  { stock: 0.1, reservation: 0.2, maxSets: 0, shortage: 0.3 },
])(
  'decimal stock $stock minus reservation $reservation has $maxSets whole sets and a $shortage shortage',
  async ({ stock, reservation, maxSets, shortage }) => {
    product(1);
    bom(1, 1);
    detail(1, 301, 0.1, 2);
    database.exec("UPDATE materials SET code='WIRE',name='电线',unit_id=2 WHERE id=301");
    database.prepare('INSERT INTO inventory_stock_balances VALUES(301,?,?)').run(stock, 'LOT-1');
    database
      .prepare('INSERT INTO inventory_reservations VALUES(301,?,?)')
      .run(reservation, 'active');

    const result = await analysis.checkBomStock({ productKeyword: '105-1', planQuantity: 3 });
    expect(result).toMatchObject({
      success: true,
      data: { maxProducibleSets: maxSets, shortageCount: shortage > 0 ? 1 : 0 },
    });
    if (shortage > 0) {
      expect(result.data.shortages).toEqual([
        expect.objectContaining({ required: 0.3, shortage, unit: '米' }),
      ]);
    } else {
      expect(result.data.shortages).toEqual([]);
    }
  }
);

test('repeated decimal leaves are summed before whole-set feasibility is checked', async () => {
  product(1);
  bom(1, 1);
  detail(1, 301, 0.1);
  detail(1, 301, 0.2);
  database.exec("INSERT INTO inventory_stock_balances VALUES(301,0.9,'LOT-1')");
  expect(await analysis.checkBomStock({ productKeyword: '105-1', planQuantity: 3 })).toMatchObject({
    success: true,
    data: { maxProducibleSets: 3, shortageCount: 0, shortages: [] },
  });
});

test.each([
  { stock: 1, maxSets: 3, shortage: 0 },
  { stock: 0.999999, maxSets: 2, shortage: 0.000001 },
])(
  'fractional BOM demand keeps intermediate precision with stock $stock',
  async ({ stock, maxSets, shortage }) => {
    product(1);
    bom(1, 1);
    detail(1, 301, 1, 1, 3);
    database.prepare('INSERT INTO inventory_stock_balances VALUES(301,?,?)').run(stock, 'LOT-1');
    const result = await analysis.checkBomStock({ productKeyword: '105-1', planQuantity: 3 });
    expect(result.data).toMatchObject({
      maxProducibleSets: maxSets,
      shortageCount: shortage > 0 ? 1 : 0,
    });
    if (shortage > 0) expect(result.data.shortages[0]).toMatchObject({ required: 1, shortage });
  }
);

test('cost analysis preserves known costs and explicitly leaves missing costs incomplete', async () => {
  product(1);
  bom(1, 1);
  detail(1, 301, 3);
  detail(1, 302, 2);
  const result = await analysis.productCost({ productKeyword: '105-1' });
  expect(result).toMatchObject({
    success: true,
    data: {
      knownMaterialCost: 6,
      missingPriceCount: 1,
      complete: false,
    },
  });
  expect(result.data.items.find((item) => item.materialId === 302)).toMatchObject({
    unitCost: null,
    subtotal: null,
  });
});

test('database failure is returned safely without exposing database error text', async () => {
  pool.query.mockRejectedValueOnce(new Error('private database host details'));
  const result = await analysis.whereUsed({ materialKeyword: 'PART' });
  expect(result).toMatchObject({ success: false, code: 'QUERY_FAILED' });
  expect(result.message).not.toContain('private');
});
