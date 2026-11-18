/* global afterEach, beforeEach, describe, expect, jest, test */
jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));

const { pool } = require('../../src/config/db');
const {
  createAiMaterialSandbox,
  finishedFamilies,
  componentFamilies,
} = require('../helpers/aiMaterialSandbox');
const {
  findBestMotherProduct,
  resolveCloneReference,
  nextCloneCode,
  scoreMotherProduct,
} = require('../../src/services/ai/AIMaterialCloneResolver');
const { resolveMaterialCreation } = require('../../src/services/ai/AIMaterialCreationResolver');
const {
  parseMaterialCreateIntent,
  parseMaterialCloneIntent,
  isMaterialCreateCommand,
  isStandaloneMaterialRequest,
  isExplicitMutationRequest,
} = require('../../src/services/ai/aiMaterialCreateIntent');

let sandbox;
let connection;
let context;

const inheritedFields = [
  'category_id',
  'product_category_id',
  'unit_id',
  'material_source_id',
  'inspection_method_id',
  'supplier_id',
  'location_id',
  'production_group_id',
  'manager_id',
  'safety_stock',
  'min_stock',
  'max_stock',
  'material_type',
  'material',
  'drawing_no',
  'color_code',
  'location_detail',
  'tax_rate',
  'location_name',
  'status',
];

beforeEach(async () => {
  jest.clearAllMocks();
  sandbox = createAiMaterialSandbox();
  connection = await sandbox.pool.getConnection();
  await connection.beginTransaction();
  context = { connection, authzScope: { type: 1 }, user: sandbox.actor.user };
});

afterEach(async () => {
  expect(pool.query).not.toHaveBeenCalled();
  await sandbox.close();
});

function material(code) {
  return sandbox.database.prepare('SELECT * FROM materials WHERE code = ?').get(code);
}

function addApprovedFamily(specs, { id = 600, code = `TEST-FAMILY-${id}` } = {}) {
  const source = material(finishedFamilies[0].code);
  sandbox.insertMaterial({ ...source, id, code, specs, name: '测试成品' });
  sandbox.database
    .prepare(
      'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at) VALUES (?,?,?,2,?,?)'
    )
    .run(id + 1000, id, 'V1.0', '测试审核员', '2026-11-03');
  return material(code);
}

function addNumericComponent() {
  sandbox.database
    .prepare('INSERT INTO categories VALUES (?,2,?,?,2,1,NULL)')
    .run(24, '测试PC-CAP-10分类', '300101100125');
  sandbox.insertMaterial({
    ...material(componentFamilies[0].code),
    id: 350,
    code: '300101100125001',
    specs: 'PC-CAP-10',
    category_id: 24,
  });
  return material('300101100125001');
}

describe('real SQL finished-product family matrix', () => {
  test.each(
    finishedFamilies.flatMap((family) =>
      family.variants.map((specs) => [family.model, specs, family])
    )
  )('%s variant %s resolves to its own approved mother', async (_model, specs, family) => {
    const result = await resolveCloneReference({ newSpecs: specs }, context, { lock: true });
    expect(result).toMatchObject({
      autoMatched: true,
      source: { id: family.id, code: family.code, specs: family.model },
      bomId: 100 + family.id,
      args: { newSpecs: specs, sourceProductKeyword: family.code },
    });
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each([
    ['HRF-HD6-BF03', 'HRF-HD6'],
    ['HRF-HD6-5M', 'HRF-HD6'],
    ['HRF-HD6(HQ)', 'HRF-HD6'],
    ['KTC-50-HD800-5M', 'KTC-50'],
    ['KTC-50-JH10', 'KTC-50'],
    ['TEST-SW200-BF03', 'TEST-SW200'],
  ])('%s retains the numeric identity %s', async (specs, expected) => {
    addApprovedFamily('HRF-HD7');
    const reference = await findBestMotherProduct(specs, context);
    expect(reference.specs).toBe(expected);
  });

  test.each(['HRF-HD7', 'KTC-51', 'KTC-500'])(
    '%s is never mistaken for a neighbouring base model',
    async (specs) => {
      const source = material(specs.startsWith('HRF') ? '100202001' : '100302001');
      expect(scoreMotherProduct(`${specs} BF03`, source)).toBe(-1);
      await expect(
        resolveCloneReference({ newSpecs: `${specs} BF03` }, context)
      ).rejects.toMatchObject({ code: 'CLONE_REFERENCE_REQUIRED' });
      const exactMother = addApprovedFamily(specs);
      const reference = await resolveCloneReference({ newSpecs: `${specs} BF03` }, context);
      expect(reference.source.id).toBe(exactMother.id);
    }
  );

  test('same numeric mother variants cannot turn a real tie into a first-row selection', async () => {
    addApprovedFamily('HRF-HD6', { id: 600, code: 'TEST-HRF-DUPLICATE' });
    await expect(findBestMotherProduct('HRF-HD6 BF03', context)).rejects.toMatchObject({
      code: 'AMBIGUOUS_MATERIAL',
      extra: {
        candidates: expect.arrayContaining([
          expect.objectContaining({ code: '100202001' }),
          expect.objectContaining({ code: 'TEST-HRF-DUPLICATE' }),
        ]),
      },
    });
  });

  test.each(finishedFamilies)(
    '$model still uses its approved status-2 BOM when the next revision is a draft',
    async (family) => {
      sandbox.database
        .prepare('UPDATE bom_masters SET status = 2 WHERE id = ?')
        .run(100 + family.id);
      sandbox.database
        .prepare('INSERT INTO bom_masters (id,product_id,version,status) VALUES (?,?,?,1)')
        .run(900, family.id, 'V2.0');
      const result = await resolveCloneReference({ newSpecs: family.variants[0] }, context);
      expect(result.bomId).toBe(100 + family.id);
      expect(result.bom).toMatchObject({ status: 2, approved_by: '测试审核员' });
    }
  );

  test('approval date, followed by ID, selects the same BOM in discovery and resolution', async () => {
    const insert = sandbox.database.prepare(
      'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at,deleted_at) VALUES (?,1,?,?,?,?,?)'
    );
    insert.run(900, 'LATEST-APPROVED', 2, '测试审核员', '2026-11-04', null);
    insert.run(901, 'LATER-ID-OLDER-APPROVAL', 1, '测试审核员', '2026-11-03', null);
    insert.run(902, 'LATEST-DRAFT', 1, null, null, null);
    insert.run(903, 'DELETED-APPROVED', 2, '测试审核员', '2026-11-05', '2026-11-05');
    expect((await findBestMotherProduct('KTC-50 BF06', context)).bom_id).toBe(900);
    expect((await resolveCloneReference({ newSpecs: 'KTC-50 BF06' }, context)).bomId).toBe(900);
    insert.run(904, 'SAME-DATE-LATER-ID', 2, '测试审核员', '2026-11-04', null);
    expect((await findBestMotherProduct('KTC-50 BF06', context)).bom_id).toBe(904);
    expect((await resolveCloneReference({ newSpecs: 'KTC-50 BF06' }, context)).bomId).toBe(904);
  });

  test('an explicitly selected mother keeps its active draft compatibility', async () => {
    sandbox.database
      .prepare('INSERT INTO bom_masters (id,product_id,version,status) VALUES (900,1,?,1)')
      .run('V2.0-DRAFT');
    const result = await resolveCloneReference(
      { newSpecs: 'KTC-50 BF06', sourceProductKeyword: '100302001' },
      context
    );
    expect(result).toMatchObject({ autoMatched: false, bom: { id: 900, approved_by: null } });
  });

  test('an explicit mother can use its undeleted historical approved BOM when no active version exists', async () => {
    sandbox.database.prepare('UPDATE bom_masters SET status = 2 WHERE product_id = 1').run();
    const result = await resolveCloneReference(
      { newSpecs: 'KTC-50 BF06', sourceProductKeyword: '100302001' },
      context
    );
    expect(result).toMatchObject({ autoMatched: false, bom: { id: 101, status: 2 } });
  });

  test('recovered operations keep the original approved BOM ID across a newer approved revision', async () => {
    sandbox.database.prepare('UPDATE bom_masters SET status = 2 WHERE id = 101').run();
    sandbox.database
      .prepare(
        'INSERT INTO bom_masters (id,product_id,version,status,approved_by,approved_at) VALUES (900,1,?,1,?,?)'
      )
      .run('V2.0', '新审核员', '2026-11-05');
    context.cloneReferenceHint = { sourceId: 1, bomId: 101, autoMatched: true };
    const result = await resolveCloneReference(
      { newSpecs: 'KTC-50 BF06', sourceProductKeyword: '100302001' },
      context,
      { lock: true }
    );
    expect(result.bomId).toBe(101);
    sandbox.database.prepare('UPDATE bom_masters SET approved_by = NULL WHERE id = 101').run();
    await expect(
      resolveCloneReference({ newSpecs: 'KTC-50 BF06', sourceProductKeyword: '100302001' }, context)
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
  });
});

describe('component and raw-material language matrix', () => {
  test.each([
    ['新增零部件编码，型号 PVC-CAP BF01', 'PVC-CAP BF01'],
    ['帮我添加一个零件，型号 RVV-4C 2M', 'RVV-4C 2M'],
    ['新建部件档案 型号 TEST-SCREW-M4 SS', 'TEST-SCREW-M4 SS'],
    ['新增组件 型号 ASSEMBLY-1 BF01', 'ASSEMBLY-1 BF01'],
    ['增加原材料编码 型号 PC-CAP-10-BF01', 'PC-CAP-10-BF01'],
    ['帮我加个原料 型号 POWDER-1 BF01', 'POWDER-1 BF01'],
    ['新增零部件，型号 PVC-CAP BF02', 'PVC-CAP BF02'],
    ['添加零件编码 型号 RVV-4C 5M', 'RVV-4C 5M'],
    ['建立部件料号 型号 TEST-SCREW-M4 ZINC', 'TEST-SCREW-M4 ZINC'],
    ['幫我新建組件編碼 型號 ASSEMBLY-1 BF02', 'ASSEMBLY-1 BF02'],
    ['建立原材料档案 型号 POWDER-1 BF02', 'POWDER-1 BF02'],
    ['新增原料编码 型号 POWDER-1 BF03', 'POWDER-1 BF03'],
  ])('%s creates an independent archive without attempting a BOM write', (prompt, specs) => {
    expect(parseMaterialCreateIntent(prompt)).toEqual(
      specs.startsWith('PVC-CAP') ? null : { specs }
    );
    expect(isStandaloneMaterialRequest(prompt)).toBe(true);
    expect(parseMaterialCloneIntent(prompt)).toBeNull();
    expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
    expect(isExplicitMutationRequest(prompt, 'add_bom_material')).toBe(false);
  });

  test.each([
    '在 KTC-50 BOM 里新增零部件',
    '帮我往成品里面加两个零件',
    '添加 BOM 子件编码 TEST-SCREW-M4',
    '新增零件编码 型号 RVV-4C BF03，并复制完整 BOM',
    '新增组件 型号 ASSEMBLY-1 BF03 同时建立BOM',
  ])('%s remains a BOM request rather than standalone archive routing', (prompt) => {
    expect(isStandaloneMaterialRequest(prompt)).toBe(false);
  });

  test.each([
    '查询新增零件编码的记录',
    '如何新增原材料编码 型号 POWDER-1 BF01',
    '不要新增零部件编码 型号 PVC-CAP BF01',
    '新增零件编码 型号 RVV-4C BF03？',
    '之前回答“新增零件编码 型号 PVC-CAP BF01”有问题',
    '如果新增原料编码 型号 POWDER-1 BF01',
  ])('%s never grants automatic material creation', (prompt) => {
    expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(false);
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
  });

  test.each([
    '新增成品 型号 KTC-50 BF06',
    '新增产品编码 型号 TEST-SW200 BF03',
    '建立產品檔案 型號 HRF-HD6 BF03',
  ])('%s keeps automatic code and BOM draft creation', (prompt) => {
    expect(isStandaloneMaterialRequest(prompt)).toBe(false);
    expect(parseMaterialCloneIntent(prompt)).toMatchObject({ newSpecs: expect.any(String) });
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(true);
  });

  test.each([
    '帮我添加一个零件的编码，型号是 TEST-SCREW-M4 BRASS，自动找类似基础型号，继承档案属性。',
    '帮我新增原材料的编码，型号 RVV-4C BF06',
    '创建组件的档案 型号 ASSEMBLY-1 BF03',
  ])('%s retains a direct standalone creation intent', (prompt) => {
    expect(isMaterialCreateCommand(prompt)).toBe(true);
    expect(isStandaloneMaterialRequest(prompt)).toBe(true);
    expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
  });

  test.each([
    '分别新增零部件编码 型号 RVV-4C BF01、RVV-4C BF02',
    '帮我新增三个零件的编码 型号 TEST-SCREW-M4 BF01',
    '新增2种原材料档案 型号 POWDER-1 BF01、POWDER-1 BF02',
    '幫我分別新建組件編碼 型號 ASSEMBLY-1 BF01、ASSEMBLY-1 BF02',
    '帮我批量新增物料编码 型号 KTC-50 BF01、KTC-50 BF02',
  ])(
    '%s is recognised for planning without reducing a multiple-item request to one model',
    (prompt) => {
      expect(isMaterialCreateCommand(prompt)).toBe(true);
      expect(parseMaterialCreateIntent(prompt)).toBeNull();
      expect(parseMaterialCloneIntent(prompt)).toBeNull();
      expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
    }
  );

  test.each([
    '如何分别新增零部件编码 型号 RVV-4C BF01',
    '不要新增三个零件编码 型号 TEST-SCREW-M4 BF01',
    '之前回答“帮我新增三个零件编码 型号 TEST-SCREW-M4 BF01”有问题',
  ])('%s never turns a multiple-item example or denied instruction into a write', (prompt) => {
    expect(isMaterialCreateCommand(prompt)).toBe(false);
    expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(false);
  });
});

describe('real SQL standalone component attributes and reference selection', () => {
  test.each(
    componentFamilies.flatMap((family) =>
      family.variants.map((specs) => [family.model, specs, family])
    )
  )(
    '%s component %s inherits its archive fields without requiring a BOM',
    async (_model, specs, family) => {
      const source = material(family.code);
      const result = await resolveMaterialCreation({ specs }, connection, { lock: true });
      expect(result.args).toMatchObject({
        specs,
        name: family.name,
        referenceMaterialKeyword: family.code,
      });
      expect(result.materialDefinition.referenceAttributes).toEqual(
        Object.fromEntries(
          inheritedFields.map((field) => [field, source[field]]).concat([['remark', source.remark]])
        )
      );
      expect(result.data).toMatchObject({
        safetyStock: source.safety_stock,
        bomAction:
          Number(source.material_source_id) === 2 ? '创建采购物料档案，无需BOM' : '创建物料档案',
        referenceMaterial: { code: family.code, specs: family.model },
        inspectionMethod: '测试全检',
        supplier: '测试供应商',
        productionGroup: '测试生产组',
        manager: '测试员',
      });
      expect(result.data.codeRule).not.toContain('确认');
      expect(sandbox.businessWrites()).toEqual([]);
    }
  );

  test.each(['PC-CAP-10-BF01', 'PC-CAP-10_HQ', 'PC-CAP-10-5M'])(
    '%s can inherit the unique numeric component family without any BOM',
    async (specs) => {
      const source = addNumericComponent();
      const result = await resolveMaterialCreation({ specs }, connection, { lock: true });
      expect(result.args.referenceMaterialKeyword).toBe(source.code);
      expect(result.materialDefinition).toMatchObject({
        categoryId: 24,
        codePrefix: '300101100125',
      });
      const catalogue = sandbox.sqlExecutions.find(({ sql }) =>
        /FROM materials WHERE status = 1/.test(sql)
      );
      expect(catalogue.sql).not.toContain('FOR UPDATE');
      expect(sandbox.businessWrites()).toEqual([]);
    }
  );

  test('a similar numeric component in another family is excluded', async () => {
    const source = addNumericComponent();
    sandbox.insertMaterial({ ...source, id: 351, code: 'TEST-NEARBY-CAP', specs: 'PC-CAP-11' });
    const result = await resolveMaterialCreation({ specs: 'PC-CAP-10-BF01' }, connection);
    expect(result.args.referenceMaterialKeyword).toBe(source.code);
  });

  test('equally good component references require a unique material code', async () => {
    const source = addNumericComponent();
    sandbox.insertMaterial({ ...source, id: 351, code: 'TEST-DUPLICATE-CAP' });
    await expect(
      resolveMaterialCreation({ specs: 'PC-CAP-10-BF01' }, connection)
    ).rejects.toMatchObject({
      code: 'AMBIGUOUS_MATERIAL',
    });
    const explicit = await resolveMaterialCreation(
      { specs: 'PC-CAP-10-BF01', referenceMaterialKeyword: source.code },
      connection
    );
    expect(explicit.args.referenceMaterialKeyword).toBe(source.code);
  });

  test('a model-only component without a real family requests the required archive name', async () => {
    await expect(
      resolveMaterialCreation({ specs: 'UNKNOWN-90-BF01' }, connection)
    ).rejects.toMatchObject({ code: 'MATERIAL_NAME_REQUIRED' });
  });

  test('an explicit new name can create an unrelated archive without inferred reference properties', async () => {
    const result = await resolveMaterialCreation(
      { specs: 'NEW-90', name: '测试新物料' },
      connection
    );
    expect(result.args).toMatchObject({ specs: 'NEW-90', name: '测试新物料', unitName: '个' });
    expect(result.materialDefinition.referenceAttributes).toBeUndefined();
    expect(result.data.safetyStock).toBe(0);
  });

  test('user-supplied name, unit and zero safety stock remain explicit overrides of reference values', async () => {
    const source = material(componentFamilies[0].code);
    const result = await resolveMaterialCreation(
      {
        specs: 'PVC-CAP BF01',
        referenceMaterialKeyword: source.code,
        name: '测试新上盖',
        unitName: 'kg',
        safetyStock: 0,
      },
      connection
    );
    expect(result.args).toMatchObject({ name: '测试新上盖', unitName: 'kg', safetyStock: 0 });
    expect(result.materialDefinition.unitId).toBe(3);
    expect(result.materialDefinition.referenceAttributes.safety_stock).toBe(5);
    expect(result.data.safetyStock).toBe(0);
  });

  test('a reference whose family changes before its row lock cannot be silently copied', async () => {
    addNumericComponent();
    sandbox.faults.query = (sql) => {
      if (/SELECT \* FROM materials WHERE id = \?/.test(sql))
        sandbox.database.prepare('UPDATE materials SET specs = ? WHERE id = 350').run('PC-CAP-11');
      return null;
    };
    await expect(
      resolveMaterialCreation({ specs: 'PC-CAP-10-BF01' }, connection, { lock: true })
    ).rejects.toMatchObject({ code: 'OPERATION_TARGET_CHANGED' });
  });

  test.each([
    ['categories', 21, '分类'],
    ['material_sources', 2, '物料来源'],
    ['locations', 2, '仓库'],
    ['units', 1, '计量单位'],
    ['suppliers', 1, '供应商'],
    ['departments', 1, '生产组'],
    ['users', 7, '负责人'],
  ])('a disabled %s reference prevents component creation', async (table, id, label) => {
    sandbox.database.prepare(`UPDATE ${table} SET status = 0 WHERE id = ?`).run(id);
    await expect(resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection)).rejects.toThrow(
      label
    );
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each([
    'categories',
    'material_sources',
    'locations',
    'inspection_methods',
    'suppliers',
    'departments',
  ])('a soft-deleted %s reference is not inherited', async (table) => {
    const id = ['categories'].includes(table)
      ? 21
      : ['material_sources', 'locations'].includes(table)
        ? 2
        : 1;
    sandbox.database.prepare(`UPDATE ${table} SET deleted_at = '2026-11-06' WHERE id = ?`).run(id);
    await expect(
      resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('an existing nondeleted historical inspection method is inherited with its original identity and explanation', async () => {
    sandbox.database.prepare('UPDATE inspection_methods SET status = 0 WHERE id = 1').run();
    const result = await resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection);
    expect(result.materialDefinition.referenceAttributes.inspection_method_id).toBe(1);
    expect(result.materialDefinition.inspectionMethodId).toBe(1);
    expect(result.snapshot.inspectionMethod).toMatchObject({ id: 1, status: 0, deleted_at: null });
    expect(result.data.inspectionMethodWarning).toContain('沿用');
    expect(result.data.inspectionMethodWarning).toContain('停用');
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each(['inspectionMethodId', 'inspection_method_id'])(
    'an explicitly requested inactive inspection field %s is not treated as inherited history',
    async (field) => {
      sandbox.database.prepare('UPDATE inspection_methods SET status = 0 WHERE id = 1').run();
      await expect(
        resolveMaterialCreation({ specs: 'PVC-CAP BF01', [field]: 1 }, connection)
      ).rejects.toThrow('检验方式');
    }
  );

  test('a missing historical inspection method cannot be silently copied or cleared', async () => {
    sandbox.database
      .prepare('UPDATE materials SET inspection_method_id = 404 WHERE id = 101')
      .run();
    await expect(resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection)).rejects.toThrow(
      '检验方式'
    );
    expect(sandbox.businessWrites()).toEqual([]);
  });

  test.each([
    ['safety_stock', -1],
    ['tax_rate', 13],
  ])('invalid inherited %s value %s is rejected rather than saved', async (field, value) => {
    sandbox.database.prepare(`UPDATE materials SET ${field} = ? WHERE id = 101`).run(value);
    await expect(
      resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection)
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  test('never silently copies price or cost_price on spec-change creation or without price update permission, and rejects unauthorized explicit price input', async () => {
    sandbox.database
      .prepare('UPDATE materials SET price = 88.5, cost_price = 42.3 WHERE id = 101')
      .run();
    const specChanged = await resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection, {
      context: { user: { id: 7 }, userPermissions: ['*'] },
    });
    expect(specChanged.materialDefinition.referenceAttributes).not.toHaveProperty('price');
    expect(specChanged.materialDefinition.referenceAttributes).not.toHaveProperty('cost_price');

    await expect(
      resolveMaterialCreation({ specs: 'PVC-CAP BF02', price: 99 }, connection, {
        context: { user: { id: 7 }, userPermissions: ['basedata:materials:create'] },
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'PRICE_PERMISSION_REQUIRED' });
  });

  test('unknown material columns and sensitive user fields are excluded from inherited definitions', async () => {
    sandbox.database.exec(
      'ALTER TABLE materials ADD private_notes TEXT; ALTER TABLE users ADD password TEXT;'
    );
    sandbox.database
      .prepare('UPDATE materials SET private_notes = ? WHERE id = 101')
      .run('TEST-INTERNAL-ONLY');
    sandbox.database
      .prepare('UPDATE users SET password = ? WHERE id = 7')
      .run('TEST-NOT-A-CREDENTIAL');
    const result = await resolveMaterialCreation({ specs: 'PVC-CAP BF01' }, connection);
    expect(result.materialDefinition.referenceAttributes).not.toHaveProperty('private_notes');
    for (const field of ['id', 'code', 'name', 'specs', 'deleted_at'])
      expect(result.materialDefinition.referenceAttributes).not.toHaveProperty(field);
    expect(result.snapshot.manager).not.toHaveProperty('password');
  });
});

describe('real SQL code namespaces', () => {
  test.each(['300101100125', '30010110012580', 'TEST-COMPONENT-'])(
    'category %s keeps a three-digit sequence including deleted codes',
    async (prefix) => {
      const source = material(componentFamilies[0].code);
      sandbox.database
        .prepare('INSERT INTO categories VALUES (?,2,?,?,2,1,NULL)')
        .run(24, '测试长编码分类', prefix);
      sandbox.insertMaterial({ ...source, id: 350, code: `${prefix}001`, category_id: 24 });
      sandbox.insertMaterial({
        ...source,
        id: 351,
        code: `${prefix}009`,
        category_id: 24,
        status: 0,
        deleted_at: '2026-11-06',
      });
      const reference = material(`${prefix}001`);
      if (prefix === '300101100125')
        sandbox.insertMaterial({ ...source, id: 352, code: '300101100126001', category_id: 21 });
      expect(await nextCloneCode(reference, connection)).toBe(`${prefix}010`);
      expect(sandbox.businessWrites()).toEqual([]);
    }
  );
});
