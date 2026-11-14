/* global afterEach, beforeEach, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
const { DatabaseSync } = require('node:sqlite');
const { resolveMaterialCreation } = require('../../src/services/ai/AIMaterialCreationResolver');
const {
  isPurchasedSource,
  isVerifiedPurchasedMaterialCreation,
  resolveMaterialSourceSelection,
} = require('../../src/services/ai/AIMaterialProcurementPolicy');

let database, connection, queries;
beforeEach(() => {
  database = new DatabaseSync(':memory:');
  queries = [];
  connection = {
    query: jest.fn(async (sql, values = []) => {
      queries.push(sql);
      const statement = database.prepare(sql.replace(/\s+FOR\s+(?:UPDATE|SHARE)\b/gi, ''));
      return [statement.all(...values)];
    }),
  };
  database.exec(`
    CREATE TABLE coding_rules(id INTEGER PRIMARY KEY,business_type TEXT);
    CREATE TABLE material_sources(id INTEGER PRIMARY KEY,name TEXT,code TEXT,type TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE materials(id INTEGER PRIMARY KEY,code TEXT,name TEXT,specs TEXT,status INTEGER,deleted_at TEXT,material_source_id INTEGER,unit_id INTEGER,category_id INTEGER,product_category_id INTEGER,location_id INTEGER,material_type TEXT);
    CREATE TABLE units(id INTEGER PRIMARY KEY,name TEXT,status INTEGER,deleted_at TEXT);
    CREATE TABLE categories(id INTEGER PRIMARY KEY,name TEXT,code TEXT,parent_id INTEGER,level INTEGER,status INTEGER,deleted_at TEXT);
    CREATE TABLE locations(id INTEGER PRIMARY KEY,name TEXT,status INTEGER,deleted_at TEXT);
    INSERT INTO coding_rules VALUES(1,'material');
    INSERT INTO material_sources VALUES(1,'采购','PURCHASE','external',1,NULL),(2,'自制','MAKE','internal',1,NULL),(3,'外协','OUTSOURCE','outsourced',1,NULL);
    INSERT INTO units VALUES(2,'个',1,NULL);
    INSERT INTO categories VALUES(20,'按钮开关','1028',NULL,1,1,NULL),(254,'带灯自复按钮开关','102804',20,2,1,NULL);
    INSERT INTO locations VALUES(4,'成品库',1,NULL);
    INSERT INTO materials VALUES(3268,'102804052','带灯自复按钮开关','T16-371HCPY 3.3VDC',1,NULL,1,2,254,20,4,'finished_goods');
    ALTER TABLE materials ADD COLUMN remark TEXT;
    ALTER TABLE materials ADD COLUMN inspection_method_id INTEGER;
    ALTER TABLE materials ADD COLUMN supplier_id INTEGER;
    ALTER TABLE materials ADD COLUMN production_group_id INTEGER;
    ALTER TABLE materials ADD COLUMN manager_id INTEGER;
    ALTER TABLE materials ADD COLUMN safety_stock REAL DEFAULT 0;
    ALTER TABLE materials ADD COLUMN min_stock REAL;
    ALTER TABLE materials ADD COLUMN max_stock REAL;
    ALTER TABLE materials ADD COLUMN material TEXT;
    ALTER TABLE materials ADD COLUMN drawing_no TEXT;
    ALTER TABLE materials ADD COLUMN color_code TEXT;
    ALTER TABLE materials ADD COLUMN location_detail TEXT;
    ALTER TABLE materials ADD COLUMN price REAL;
    ALTER TABLE materials ADD COLUMN cost_price REAL;
    ALTER TABLE materials ADD COLUMN tax_rate REAL;
    ALTER TABLE materials ADD COLUMN location_name TEXT;
  `);
});
afterEach(() => database.close());

test('the reported purchased T16 model resolves a real catalogue reference without a BOM', async () => {
  const context = { connection, requirePurchasedCreation: true };
  expect(await isVerifiedPurchasedMaterialCreation({ newSpecs: 'T16-371HCPY/D4' }, context)).toBe(
    true
  );
  const plan = await resolveMaterialCreation({ specs: 'T16-371HCPY/D4' }, connection, {
    lock: true,
    context,
  });
  expect(plan.args).toMatchObject({
    specs: 'T16-371HCPY/D4',
    name: '带灯自复按钮开关',
    referenceMaterialKeyword: '102804052',
    unitName: '个',
  });
  expect(plan.materialDefinition).toMatchObject({
    categoryId: 254,
    codePrefix: '102804',
    materialSourceId: 1,
    referenceAttributes: { material_source_id: 1, material_type: 'finished_goods' },
  });
  expect(plan.snapshot.materialSource).toMatchObject({ id: 1, type: 'external' });
  expect(plan.data).toMatchObject({
    materialSource: '采购',
    bomAction: '创建采购物料档案，无需BOM',
  });
  expect(queries.every((sql) => !/\bbom_(?:masters|details)\b/i.test(sql))).toBe(true);
});

test('an explicit purchased first archive validates and persists a dictionary source without any reference', async () => {
  const plan = await resolveMaterialCreation(
    { specs: 'PURCHASE-NEW', name: '采购按钮', unitName: '个', materialSourceType: 'external' },
    connection
  );
  expect(plan.snapshot).not.toHaveProperty('referenceMaterial');
  expect(plan.materialDefinition).toMatchObject({
    materialSourceId: 1,
    referenceAttributes: { material_source_id: 1 },
  });
  expect(plan.data.materialSource).toBe('采购');
});

test.each(['102804052', 'T16-371HCPY 3.3VDC'])(
  'an unrelated model-selected purchase reference %s cannot bypass engineering creation',
  async (referenceMaterialKeyword) => {
    expect(
      await isVerifiedPurchasedMaterialCreation(
        {
          specs: 'HRF-M3K-3M',
          referenceMaterialKeyword,
        },
        { connection }
      )
    ).toBe(false);
    await expect(
      resolveMaterialCreation(
        {
          specs: 'HRF-M3K-3M',
          referenceMaterialKeyword,
        },
        connection,
        { context: { requirePurchasedCreation: true } }
      )
    ).rejects.toMatchObject({
      code: 'OPERATION_TARGET_CHANGED',
    });
  }
);

test('an explicit name does not discard the verified purchase reference and its source', async () => {
  const plan = await resolveMaterialCreation(
    {
      specs: 'T16-371HCPY/D4',
      name: '采购按钮新名称',
    },
    connection,
    { context: { requirePurchasedCreation: true } }
  );
  expect(plan.args.name).toBe('采购按钮新名称');
  expect(plan.snapshot.referenceMaterial.code).toBe('102804052');
  expect(plan.materialDefinition.materialSourceId).toBe(1);
  expect(plan.data.bomAction).toBe('创建采购物料档案，无需BOM');
});

test('explicit procurement can inherit an unrelated reference without an automatic-source exemption', async () => {
  const plan = await resolveMaterialCreation(
    {
      specs: 'HRF-M3K-3M',
      referenceMaterialKeyword: '102804052',
      materialSourceType: 'external',
    },
    connection
  );
  expect(plan.materialDefinition.materialSourceId).toBe(1);
  expect(plan.data.bomAction).toBe('创建采购物料档案，无需BOM');
});

test('explicit procurement can replace an internal reference source while keeping category and unit', async () => {
  database.exec('UPDATE materials SET material_source_id=2 WHERE id=3268');
  const plan = await resolveMaterialCreation(
    {
      specs: 'PURCHASE-NEW',
      referenceMaterialKeyword: '102804052',
      materialSourceType: 'external',
    },
    connection
  );
  expect(plan.snapshot.referenceMaterial.material_source_id).toBe(2);
  expect(plan.materialDefinition.referenceAttributes.material_source_id).toBe(1);
  expect(plan.materialDefinition).toMatchObject({
    materialSourceId: 1,
    categoryId: 254,
    unitId: 2,
  });
  expect(
    await isVerifiedPurchasedMaterialCreation(
      { specs: 'PURCHASE-NEW', referenceMaterialKeyword: '102804052' },
      { connection }
    )
  ).toBe(false);
});

test.each([
  ['UPDATE materials SET material_source_id=2 WHERE id=3268', 'internal'],
  ['UPDATE materials SET material_source_id=3 WHERE id=3268', 'outsourced'],
  ['UPDATE material_sources SET status=0 WHERE id=1', 'disabled'],
  ["UPDATE material_sources SET deleted_at='2026-11-01' WHERE id=1", 'deleted'],
  ['UPDATE materials SET material_source_id=NULL WHERE id=3268', 'missing'],
])('a %s source cannot prove a purchased creation (%s)', async (sql) => {
  database.exec(sql);
  expect(
    await isVerifiedPurchasedMaterialCreation(
      { specs: 'T16-371HCPY/D4', referenceMaterialKeyword: '102804052' },
      { connection }
    )
  ).toBe(false);
});

test('a no-BOM internal reference still supports explicitly requested standalone archive creation', async () => {
  database.exec('UPDATE materials SET material_source_id=2 WHERE id=3268');
  const plan = await resolveMaterialCreation(
    { specs: 'INTERNAL-NEW', referenceMaterialKeyword: '102804052' },
    connection
  );
  expect(plan.materialDefinition.materialSourceId).toBe(2);
  expect(plan.data.bomAction).toBe('创建产成品档案，本次不复制BOM');
  expect(plan.data.materialType).toBe('finished_goods');
  await expect(
    resolveMaterialCreation(
      { specs: 'INTERNAL-OTHER', referenceMaterialKeyword: '102804052' },
      connection,
      { context: { requirePurchasedCreation: true } }
    )
  ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
});

test('same-rank purchase and manufacturing references never imply purchase by absence of a BOM', async () => {
  database.exec(`UPDATE materials SET specs='T16-371HCPY' WHERE id=3268;
    INSERT INTO materials (id,code,name,specs,status,deleted_at,material_source_id,unit_id,category_id,product_category_id,location_id,material_type)
      VALUES(4000,'MAKE-001','带灯自复按钮开关','T16-371HCPY',1,NULL,2,2,254,20,4,'finished_goods');`);
  expect(await isVerifiedPurchasedMaterialCreation({ specs: 'T16-371HCPY' }, { connection })).toBe(
    false
  );
});

test('purchased reference ties return actual candidates instead of picking the first', async () => {
  database.exec(
    `INSERT INTO materials (id,code,name,specs,status,deleted_at,material_source_id,unit_id,category_id,product_category_id,location_id,material_type)
       VALUES(4000,'BUY-SECOND','带灯自复按钮开关','T16-371HCPY 12VDC',1,NULL,1,2,254,20,4,'finished_goods');`
  );
  expect(
    await isVerifiedPurchasedMaterialCreation({ specs: 'T16-371HCPY/D4' }, { connection })
  ).toBe(true);
  await expect(
    resolveMaterialCreation({ specs: 'T16-371HCPY/D4' }, connection)
  ).rejects.toMatchObject({
    code: 'AMBIGUOUS_MATERIAL',
    extra: {
      candidates: expect.arrayContaining([
        expect.objectContaining({ code: '102804052' }),
        expect.objectContaining({ code: 'BUY-SECOND' }),
      ]),
    },
  });
});

test('CUSTOM warehouse reference scope is enforced during proof and transaction resolution', async () => {
  const context = { connection, authzScope: { type: 5, locationIds: [99] } };
  expect(
    await isVerifiedPurchasedMaterialCreation(
      { specs: 'T16-371HCPY/D4', referenceMaterialKeyword: '102804052' },
      context
    )
  ).toBe(false);
  await expect(
    resolveMaterialCreation(
      { specs: 'PURCHASE-NEW', referenceMaterialKeyword: '102804052' },
      connection,
      { context }
    )
  ).rejects.toThrow('参考物料不存在');
});

test('multiple procurement dictionaries require a selected real source', async () => {
  database.exec("INSERT INTO material_sources VALUES(4,'采购乙','PURCHASE_B','external',1,NULL)");
  await expect(
    resolveMaterialSourceSelection({ materialSourceType: 'external' }, null, connection)
  ).rejects.toMatchObject({ code: 'AMBIGUOUS_MATERIAL_SOURCE' });
  expect(
    await resolveMaterialSourceSelection(
      { materialSourceType: 'external', materialSource: 'PURCHASE_B' },
      null,
      connection
    )
  ).toMatchObject({ id: 4 });
  const reference = database.prepare('SELECT * FROM materials WHERE id=3268').get();
  expect(
    await resolveMaterialSourceSelection({ materialSourceType: 'external' }, reference, connection)
  ).toMatchObject({ id: 1 });
});

test('disabled and contradictory explicit source selections stop archive creation', async () => {
  await expect(
    resolveMaterialSourceSelection(
      { materialSourceType: 'external', materialSource: 'MAKE' },
      null,
      connection
    )
  ).rejects.toThrow('不一致');
  database.exec('UPDATE material_sources SET status=0 WHERE id=1');
  await expect(
    resolveMaterialSourceSelection({ materialSourceType: 'external' }, null, connection)
  ).rejects.toThrow('已停用');
});

test('legacy subcontracting marked external is excluded from ordinary procurement inference', () => {
  expect(
    isPurchasedSource({
      type: 'external',
      code: 'EXTERNAL_02',
      name: '委外加工',
      status: 1,
      deleted_at: null,
    })
  ).toBe(false);
  expect(
    isPurchasedSource({
      type: 'internal',
      code: 'PURCHASE',
      name: '采购',
      status: 1,
      deleted_at: null,
    })
  ).toBe(false);
});
