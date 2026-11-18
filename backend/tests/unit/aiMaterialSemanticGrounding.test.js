jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({
  execute: jest.fn(),
  prepare: jest.fn(),
}));
jest.mock('../../src/services/ai/AIMaterialCreationRouter', () => ({
  resolveMaterialCreationRoute: jest.fn(),
  markTrustedCloneContinuation() {},
}));

const { pool } = require('../../src/config/db');
const planner = require('../../src/services/ai/AIMaterialRequestPlanner');
const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const routing = require('../../src/services/ai/AIMaterialCreationRouter');
const {
  deriveMaterialRequestContinuation,
} = require('../../src/services/ai/aiMaterialRequestContinuation');
const categories = [
  { id: 1, code: '1', name: '产成品', level: 1 },
  { id: 2, code: '10', name: '成品', level: 2, parent_id: 1 },
  { id: 22, code: '1012', name: 'K16按钮开关', level: 3, parent_id: 2 },
  { id: 266, code: '101299', name: '其它附件', level: 4, parent_id: 22 },
];
const selectedCategories = [
  { id: 1000, code: 'RAW', name: '零部件', level: 1 },
  { id: 1001, code: '3', name: '零件', level: 2, parent_id: 1000 },
  { id: 1002, code: '3001', name: '塑胶件', level: 3, parent_id: 1001 },
  { id: 1003, code: '3001003', name: '防护罩', level: 4, parent_id: 1002 },
];
const reference = {
  id: 1347,
  code: '101299058',
  name: '铝圈',
  specs: 'K16-C1(HQ)  FLUSH CAP',
  material_type: 'component',
  category_id: 266,
  category_code: '101299',
  category_name: '其它附件',
  unit_id: 2,
  unit_name: '个',
  material_source_id: 2,
  source_code: 'MAKE',
  source_name: '自制',
  source_type: 'internal',
};
const prompt =
  '铝圈 K16-C1(HQ) FLUSH CAP 后面加 BF75，给我开个新的零件料号，自己生产，名字叫铝圈，单位个';
const preparation = {
  instructionEvidence: prompt,
  specs: 'K16-C1(HQ) FLUSH CAP BF75',
  bomAction: 'archive',
  searchKeywords: ['K16-C1(HQ)', '铝圈'],
  specsBase: 'K16-C1(HQ) FLUSH CAP',
  specsSuffix: 'BF75',
  name: '铝圈',
  unitName: '个',
  materialType: 'component',
  materialSourceType: 'internal',
};
const requestFor = (userPrompt = prompt) => ({ user: { id: 7 }, userPrompt, history: [] });
const call = (name, args) => ({
  id: name + Math.random(),
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const planned = (...toolCalls) => ({ content: '', toolCalls });
function useCategoryCatalog(rows = [...categories, ...selectedCategories]) {
  const query = pool.query.getMockImplementation();
  pool.query.mockImplementation((sql, ...args) =>
    sql.includes('FROM categories') ? Promise.resolve([rows]) : query(sql, ...args)
  );
}

beforeEach(() => {
  jest.resetAllMocks();
  pool.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM materials m LEFT JOIN')) return [[reference]];
    if (sql.includes('FROM categories')) return [categories];
    if (sql.includes('FROM bom_masters')) return [[{ id: 22, product_id: 1347, approved_by: 7 }]];
    return [[]];
  });
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/services/DataScopeService').attachRequestScope.mockImplementation(
    async (context) => {
      context.authzScope = { type: 1 };
    }
  );
  routing.resolveMaterialCreationRoute.mockImplementation(async (name, args) => ({ name, args }));
  mutations.prepare.mockImplementation(async (name, args) => ({
    success: true,
    executed: true,
    operationId: 'semantic-committed',
    type: 'material_created',
    message: '物料档案已创建',
    data: {
      newMaterial: {
        code: '101299999',
        name: args.name,
        specs: args.specs || args.newSpecs,
        materialType: args.materialType,
      },
    },
  }));
});

test('serialized model intent and imported flags cannot open the semantic boundary or read the catalog', async () => {
  const request = { ...requestFor(), semanticIntent: preparation, trustedModel: true };
  await expect(
    planner.prepareMaterialCreation(preparation, { req: request })
  ).rejects.toMatchObject({ code: 'MATERIAL_MODEL_CONTEXT_REQUIRED' });
  expect(pool.query).not.toHaveBeenCalled();
});

test('a conversational variant preserves explicit fields and shows actual type, source and four-level category', async () => {
  const request = requestFor();
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(preparation, {
    req: request,
    authzScope: { type: 5, locationIds: [3] },
  });
  expect(result.executed).toBe(false);
  expect(result.data.requested).toMatchObject({
    specs: 'K16-C1(HQ) FLUSH CAP BF75',
    name: '铝圈',
    unitName: '个',
    materialType: 'component',
    materialSourceType: 'internal',
  });
  expect(result.data.candidates[0]).toMatchObject({
    code: '101299058',
    materialType: 'component',
    materialSourceType: 'internal',
    categoryPath: '产成品 / 成品 / K16按钮开关 / 其它附件',
    hasApprovedBom: true,
  });
  expect(pool.query.mock.calls[0][0]).toContain('m.location_id IN (?)');
  expect(pool.query.mock.calls[0][1][0]).toBe(3);
  expect(pool.query.mock.calls[0][0]).not.toContain('SELECT *');
  expect(pool.execute).not.toHaveBeenCalled();
  const args = planner.preserveSemanticMaterialArguments(
    'create_material',
    {
      specs: preparation.specs,
      referenceMaterialKeyword: '101299058',
      code: 'MODEL-INVENTED',
      name: '被模型改写',
      unitName: '套',
    },
    request
  );
  expect(args).toMatchObject({
    specs: preparation.specs,
    name: '铝圈',
    unitName: '个',
    materialType: 'component',
    materialSourceType: 'internal',
    referenceMaterialKeyword: '101299058',
  });
  expect(args).not.toHaveProperty('code');
});

test.each(['&#x20;', '&#x0020;', '&#32;', '&#160;', '&nbsp;'])(
  'encoded horizontal spaces %s preserve the complete target rather than the mother model',
  async (entity) => {
    const specs = 'HRF-HD6P2YBW-RW-0M DH';
    const request = requestFor('帮我加个编码 ' + specs + entity);
    planner.beginMaterialModelPlanning(request);
    await planner.prepareMaterialCreation(
      {
        instructionEvidence: request.userPrompt,
        specs,
        bomAction: 'auto',
        searchKeywords: ['HRF-HD6P2YBW-RW-0M'],
      },
      { req: request }
    );
    expect(planner.getSemanticMaterialTargets(request)[0].specs).toBe(specs);
    await expect(
      planner.prepareMaterialCreation(
        {
          instructionEvidence: request.userPrompt,
          specs: 'HRF-HD6P2YBW-RW-0M',
          bomAction: 'auto',
          searchKeywords: ['HRF-HD6P2YBW-RW-0M'],
        },
        { req: request }
      )
    ).rejects.toMatchObject({ code: 'MATERIAL_REQUEST_MISMATCH' });
  }
);

test.each([
  '不要新增物料 KTC-50 BF75，只查询参考资料',
  '我只是想了解如何建档 KTC-50 BF75',
  '之前的原话“帮我新增编码 KTC-50 BF75”为什么出错',
  '之前我说帮我新增编码 KTC-50 BF75，为什么失败？只解释，不要新增',
  '帮我新增编码 KTC-50 BF75。现在不要新增，只查资料',
  '查询新增编码 KTC-50 BF75 的结果',
])(
  'read-only or quoted requests cannot become writes even if a model proposes preparation: %s',
  async (userPrompt) => {
    const request = requestFor(userPrompt);
    planner.beginMaterialModelPlanning(request);
    const instructionEvidence =
      userPrompt.includes('原话') || userPrompt.includes('现在') || userPrompt.includes('之前我说')
        ? '帮我新增编码 KTC-50 BF75'
        : userPrompt;
    await expect(
      planner.prepareMaterialCreation(
        {
          instructionEvidence,
          specs: 'KTC-50 BF75',
          bomAction: 'auto',
          searchKeywords: ['KTC-50'],
        },
        { req: request }
      )
    ).rejects.toMatchObject({ code: 'MUTATION_INTENT_REQUIRED' });
    expect(pool.query).not.toHaveBeenCalled();
  }
);

test('literal type, source, complete model casing and BOM intent take precedence over incorrect model fields', async () => {
  const userPrompt = '帮我新增成品编码 HRF-HD6P2YBW-RW-0M DH，自制，BOM以后维护';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'hrf-hd6p2ybw-rw-0m dh',
      bomAction: 'copy',
      materialType: 'component',
      materialSourceType: 'external',
      searchKeywords: ['HRF-HD6P2YBW-RW-0M'],
    },
    { req: request }
  );
  expect(result.data.requested).toMatchObject({
    specs: 'HRF-HD6P2YBW-RW-0M DH',
    materialType: 'finished_goods',
    materialSourceType: 'internal',
    bomAction: 'archive',
  });
});

test('a spoken suffix transformation replaces the old prose span instead of leaving a phantom target', async () => {
  const userPrompt = '这个脚踏型号 HRF-HD6P2YBW-RW-0M 再做一个 DH 版本，帮我建新料号';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'HRF-HD6P2YBW-RW-0M DH',
      bomAction: 'auto',
      specsBase: 'HRF-HD6P2YBW-RW-0M',
      specsSuffix: 'DH',
      searchKeywords: ['HRF-HD6P2YBW-RW-0M'],
    },
    { req: request }
  );
  expect(planner.getUnpreparedSemanticSpecs(request)).toEqual([]);
  planner.completeSemanticMaterialTarget(request, { newSpecs: 'HRF-HD6P2YBW-RW-0M DH' });
  expect(planner.getSemanticMaterialTargets(request)).toEqual([]);
  expect(planner.getUnpreparedSemanticSpecs(request)).toEqual([]);
});

test('a new explicit clone retains the requested unit and safety stock in its arguments', async () => {
  const userPrompt = '帮我新增编码 KTC-50 BF75，复制BOM，单位套，安全库存8';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'KTC-50 BF75',
      bomAction: 'copy',
      unitName: '套',
      safetyStock: 8,
      searchKeywords: ['KTC-50'],
    },
    { req: request }
  );
  expect(
    planner.preserveSemanticMaterialArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'KTC-50 BF75',
        unitName: '个',
        safetyStock: 0,
      },
      request
    )
  ).toMatchObject({ newSpecs: 'KTC-50 BF75', unitName: '套', safetyStock: 8 });
  expect(
    Agent.validateArguments(Agent.TOOLS.clone_material_and_bom, {
      newSpecs: 'KTC-50 BF75',
      unitName: '套',
      safetyStock: 8,
    })
  ).toBe(true);
});

test('changed actor or changed original prompt invalidates an already prepared plan', async () => {
  const request = requestFor();
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(preparation, { req: request });
  request.user = { id: 8 };
  expect(planner.getSemanticMaterialTargets(request)).toEqual([]);
  request.user = { id: 7 };
  request.userPrompt = '只是查询，不建档';
  expect(planner.getSemanticMaterialTargets(request)).toEqual([]);
});

test('unrelated or invented references cannot be promoted from a model field to a catalog fact', async () => {
  const request = requestFor();
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(preparation, { req: request });
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      {
        specs: preparation.specs,
        referenceMaterialKeyword: 'UNRELATED-CODE',
      },
      request
    )
  ).toThrow('参考未由当前真实候选核验');
});

test('a catalog-verified code next to a Chinese BOM instruction is a reference, not part of the instruction', async () => {
  const userPrompt = '铝圈新型号 K16-C1(HQ) FLUSH CAP BF75，参考101299058连BOM一起复制';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'K16-C1(HQ) FLUSH CAP BF75',
      bomAction: 'copy',
      searchKeywords: ['101299058', '铝圈'],
      referenceMaterialKeyword: '101299058',
    },
    { req: request }
  );
  expect(planner.getSemanticMaterialTargets(request)[0]).toMatchObject({
    referenceMaterialKeyword: '101299058',
    bomAction: 'copy',
  });
  expect(
    planner.preserveSemanticMaterialArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'K16-C1(HQ) FLUSH CAP BF75',
      },
      request
    )
  ).toMatchObject({ sourceProductKeyword: '101299058' });
});

test('a unique full model returned in the real candidate context is normalized to its actual reference code', async () => {
  const request = requestFor();
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(preparation, { req: request });
  expect(
    planner.preserveSemanticMaterialArguments(
      'create_material',
      {
        specs: preparation.specs,
        referenceMaterialKeyword: 'K16-C1(HQ) FLUSH CAP',
      },
      request
    )
  ).toMatchObject({ referenceMaterialKeyword: '101299058' });
});

test('duplicate same-spec packaging cannot be arbitrarily selected by the model without a reference code', async () => {
  const userPrompt = '汇流排吸塑盒，KTB2-S1512 BF75，帮我加个包装物编码';
  const packages = [
    {
      ...reference,
      id: 20,
      code: '105699094',
      name: '汇流排吸塑盒',
      specs: 'KTB2-S1512',
      material_type: 'packaging',
      source_name: '采购',
      source_type: 'external',
    },
    {
      ...reference,
      id: 21,
      code: '4009001002',
      name: '汇流排吸塑盒',
      specs: 'KTB2-S1512',
      material_type: 'packaging',
      source_name: '采购',
      source_type: 'external',
    },
  ];
  pool.query.mockImplementation(async (sql) =>
    sql.includes('FROM materials m LEFT JOIN')
      ? [packages]
      : sql.includes('FROM categories')
        ? [categories]
        : [[]]
  );
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'KTB2-S1512 BF75',
      bomAction: 'archive',
      searchKeywords: ['KTB2-S1512', '汇流排吸塑盒'],
      materialType: 'packaging',
    },
    { req: request }
  );
  expect(result.data.requiresReferenceChoice).toBe(true);
  expect(result.data.referenceChoices.map((row) => row.code)).toEqual(['105699094', '4009001002']);
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      {
        specs: 'KTB2-S1512 BF75',
        referenceMaterialKeyword: '4009001002',
      },
      request
    )
  ).toThrow('对应多个真实物料档案');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each(['沿用参考', '保持原样', '不改'])(
  'a complete reference-inheritance instruction does not become a category name: %s',
  async (directive) => {
    const userPrompt =
      '新建采购零件，名称铝圈，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类' + directive;
    const request = requestFor(userPrompt);
    planner.beginMaterialModelPlanning(request);
    const result = await planner.prepareMaterialCreation(
      {
        instructionEvidence: userPrompt,
        specs: preparation.specs,
        bomAction: 'archive',
        name: '铝圈',
        materialType: 'component',
        materialSourceType: 'external',
        categoryKeyword: directive,
        searchKeywords: ['101299058'],
        referenceMaterialKeyword: '101299058',
      },
      { req: request }
    );
    expect(result.data.requested).not.toHaveProperty('categoryKeyword');
    expect(
      planner.preserveSemanticMaterialArguments(
        'create_material',
        { specs: preparation.specs },
        request
      )
    ).not.toHaveProperty('categoryKeyword');
  }
);

test.each([
  ['3001003', '3001003'],
  ['塑胶件', '塑胶件'],
  ['沿用3001003', '3001003'],
  ['沿用塑胶件', '塑胶件'],
  [undefined, '3001003'],
])(
  'a named category survives an inheritance verb and is verified before writing: %s',
  async (modelCategory, selectedCategory) => {
    useCategoryCatalog();
    const userPrompt =
      '新建采购零件，名称铝圈，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类沿用' +
      selectedCategory;
    const request = requestFor(userPrompt);
    planner.beginMaterialModelPlanning(request);
    const result = await planner.prepareMaterialCreation(
      {
        instructionEvidence: userPrompt,
        specs: preparation.specs,
        bomAction: 'archive',
        searchKeywords: ['101299058'],
        referenceMaterialKeyword: '101299058',
        ...(modelCategory === undefined ? {} : { categoryKeyword: modelCategory }),
      },
      { req: request }
    );
    expect(result.data.requested.categoryKeyword).toBe(selectedCategory);
    expect(result.data.categoryResolution).toMatchObject({
      keyword: selectedCategory,
      unique: true,
    });
    expect(result.data).not.toHaveProperty('requiresCategoryChoice');
    expect(
      planner.preserveSemanticMaterialArguments(
        'create_material',
        { specs: preparation.specs },
        request
      )
    ).toMatchObject({ categoryKeyword: selectedCategory, referenceMaterialKeyword: '101299058' });
    expect(pool.execute).not.toHaveBeenCalled();
  }
);

test('a quoted category name beginning with an action word remains a literal category', async () => {
  useCategoryCatalog([
    ...categories,
    { id: 900, code: '101298', name: '沿用塑胶件', level: 4, parent_id: 22 },
  ]);
  const userPrompt = '新增零件，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类：“沿用塑胶件”';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['101299058'],
      categoryKeyword: '沿用塑胶件',
    },
    { req: request }
  );
  expect(
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toMatchObject({ categoryKeyword: '沿用塑胶件' });
});

test('a category name absent from the actual dictionary remains pending instead of falling back to the reference', async () => {
  const userPrompt =
    '新建采购零件，名称铝圈，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类沿用塑胶件';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['101299058'],
      referenceMaterialKeyword: '101299058',
      categoryKeyword: '塑胶件',
    },
    { req: request }
  );
  expect(result.data).toMatchObject({
    requested: { categoryKeyword: '塑胶件' },
    requiresCategoryChoice: true,
    categoryResolution: { unique: false, matches: [] },
  });
  expect(planner.getSemanticMaterialTargets(request)[0]).toMatchObject({
    categoryKeyword: '塑胶件',
    requiresCategoryChoice: true,
  });
  expect(planner.pendingMaterialRequest(request).targets[0]).toMatchObject({
    categoryKeyword: '塑胶件',
  });
  expect(
    planner.semanticMaterialMutationRequested(request, 'create_material', {
      specs: preparation.specs,
    })
  ).toBe(false);
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toThrow(expect.objectContaining({ code: 'MATERIAL_CATEGORY_CHOICE_REQUIRED' }));
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(pool.execute).not.toHaveBeenCalled();
});

test('an ambiguous exact category name returns all real matching paths and cannot write', async () => {
  useCategoryCatalog([
    ...categories,
    ...selectedCategories,
    { id: 901, code: '101297', name: '塑胶件', level: 4, parent_id: 22 },
  ]);
  const userPrompt = '新增零件，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类塑胶件';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['101299058'],
      categoryKeyword: '塑胶件',
    },
    { req: request }
  );
  expect(result.data.requiresCategoryChoice).toBe(true);
  expect(result.data.categoryResolution.matches.map((row) => row.code)).toEqual(['3001', '101297']);
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toThrow(expect.objectContaining({ code: 'MATERIAL_CATEGORY_CHOICE_REQUIRED' }));
});

test('an exact category code takes precedence over another category with that literal name', async () => {
  useCategoryCatalog([
    ...categories,
    ...selectedCategories,
    { id: 902, code: '101296', name: '3001003', level: 4, parent_id: 22 },
  ]);
  const userPrompt = '新增零件，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类3001003';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['101299058'],
      categoryKeyword: '3001003',
    },
    { req: request }
  );
  expect(result.data.categoryResolution).toMatchObject({
    unique: true,
    matches: [{ code: '3001003' }],
  });
});

test.each(['零部件 / 零件 / 塑胶件 / 防护罩', '零件 > 塑胶件 > 防护罩'])(
  'a category path is verified against actual ancestors before writing: %s',
  async (path) => {
    useCategoryCatalog();
    const userPrompt = '新增零件，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类' + path;
    const request = requestFor(userPrompt);
    planner.beginMaterialModelPlanning(request);
    const result = await planner.prepareMaterialCreation(
      {
        instructionEvidence: userPrompt,
        specs: preparation.specs,
        bomAction: 'archive',
        searchKeywords: ['101299058'],
        categoryKeyword: path,
      },
      { req: request }
    );
    expect(result.data.categoryResolution).toMatchObject({
      unique: true,
      matches: [{ code: '3001003' }],
    });
    expect(
      planner.preserveSemanticMaterialArguments(
        'create_material',
        { specs: preparation.specs },
        request
      )
    ).toMatchObject({ categoryKeyword: path });
  }
);

test('a model cannot silently copy an unmentioned customer configuration from an implicit reference', async () => {
  const userPrompt = '帮我给 HRF-MD212(Y) BF75 建编码';
  pool.query.mockImplementation(async (sql) =>
    sql.includes('FROM materials m LEFT JOIN')
      ? [
          [
            {
              ...reference,
              id: 6884,
              code: '105209079',
              specs: 'HRF-MD212(Y) RADLINK(HQ)',
              material_type: 'finished_goods',
            },
          ],
        ]
      : sql.includes('FROM categories')
        ? [categories]
        : sql.includes('FROM bom_masters')
          ? [[{ id: 2007, product_id: 6884, approved_by: 7 }]]
          : [[]]
  );
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request);
  const result = await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: 'HRF-MD212(Y) BF75',
      bomAction: 'auto',
      searchKeywords: ['HRF-MD212(Y)'],
    },
    { req: request }
  );
  expect(result.data.requiresReferenceChoice).toBe(true);
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      {
        specs: 'HRF-MD212(Y) BF75',
        referenceMaterialKeyword: '105209079',
      },
      request
    )
  ).toThrow('未指定的附加配置');
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a completed semantic target cannot be prepared or written a second time in the same request', async () => {
  const request = requestFor();
  planner.beginMaterialModelPlanning(request);
  await planner.prepareMaterialCreation(preparation, { req: request });
  planner.completeSemanticMaterialTarget(request, { specs: preparation.specs });
  expect(planner.getSemanticMaterialTargets(request)).toEqual([]);
  await expect(
    planner.prepareMaterialCreation(preparation, { req: request })
  ).rejects.toMatchObject({ code: 'MATERIAL_TARGET_ALREADY_CREATED' });
  expect(() =>
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toThrow('该型号已完成新增');
});

test('the agent uses a model semantic plan, real catalog facts, actual mutation and committed receipt in order', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(call('prepare_material_creation', preparation)))
    .mockResolvedValueOnce(
      planned(
        call('create_material', {
          specs: preparation.specs,
          referenceMaterialKeyword: '101299058',
          name: 'MODEL-WRONG',
          code: 'MODEL-CODE',
        })
      )
    )
    .mockResolvedValueOnce({ content: '物料档案已创建，编码101299999。', toolCalls: [] });
  const result = await Agent.run({ userPrompt: prompt, request: { user: { id: 7 } } });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    specs: preparation.specs,
    name: '铝圈',
    unitName: '个',
    materialType: 'component',
    materialSourceType: 'internal',
    referenceMaterialKeyword: '101299058',
  });
  expect(mutations.prepare.mock.calls[0][1]).not.toHaveProperty('code');
  expect(result.toolUsed).toBe('create_material');
  expect(result.toolResult).toMatchObject({ executed: true, operationId: 'semantic-committed' });
  expect(result.reply).toContain('101299999');
  expect(
    client.createChatCompletion.mock.calls[1][0].messages.some(
      (message) =>
        message.role === 'tool' &&
        message.content.includes('产成品 / 成品 / K16按钮开关 / 其它附件')
    )
  ).toBe(true);
});

test('failed semantic understanding exposes no write tools and never falls back to a regex write', async () => {
  const userPrompt = '帮我新增编码 KTC-50 BF75';
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(
        call('prepare_material_creation', {
          instructionEvidence: userPrompt,
          specs: 'KTC-50 WRONG',
          bomAction: 'auto',
          searchKeywords: ['KTC-50'],
        })
      )
    )
    .mockResolvedValueOnce({ content: '需要核对完整型号。', toolCalls: [] });
  await Agent.run({ userPrompt, request: { user: { id: 7 } } });
  expect(
    client.createChatCompletion.mock.calls[1][0].tools.map((tool) => tool.function.name)
  ).not.toEqual(expect.arrayContaining(['create_material', 'clone_material_and_bom']));
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a batch is completed when the model prepares and creates one target at a time', async () => {
  const userPrompt = '分别新增两个成品编码，型号 KTC-50 BF75、KTC-50 BF76';
  const prepFor = (specs) => ({
    instructionEvidence: userPrompt,
    specs,
    bomAction: 'archive',
    searchKeywords: ['KTC-50'],
  });
  client.createChatCompletion
    .mockResolvedValueOnce(planned(call('prepare_material_creation', prepFor('KTC-50 BF75'))))
    .mockResolvedValueOnce(planned(call('create_material', { specs: 'KTC-50 BF75' })))
    .mockResolvedValueOnce(planned(call('prepare_material_creation', prepFor('KTC-50 BF76'))))
    .mockResolvedValueOnce(planned(call('create_material', { specs: 'KTC-50 BF76' })))
    .mockResolvedValueOnce({ content: '两个物料档案已创建。', toolCalls: [] });
  const result = await Agent.run({ userPrompt, request: { user: { id: 7 } } });
  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  expect(mutations.prepare.mock.calls.map(([, args]) => args.specs)).toEqual([
    'KTC-50 BF75',
    'KTC-50 BF76',
  ]);
  expect(result.toolResult).toHaveLength(2);
  expect(result.toolResult.every((entry) => entry.result.executed === true)).toBe(true);
  expect(client.createChatCompletion.mock.calls[2][0].messages.at(-1).content).toContain(
    'KTC-50 BF76'
  );
});

test('semantic preparation still requires live material-create permission before any catalog read', async () => {
  permissions.getUserPermissions.mockResolvedValue([]);
  client.createChatCompletion.mockResolvedValueOnce(
    planned(call('prepare_material_creation', preparation))
  );
  const result = await Agent.run({ userPrompt: prompt, request: { user: { id: 7 } } });
  expect(result.reply).toContain('没有物料建档权限');
  expect(pool.query).not.toHaveBeenCalled();
  expect(mutations.prepare).not.toHaveBeenCalled();
});

function pendingContinuation(currentPrompt, changes = {}) {
  const context = { userId: 7, generation: 3, authorizationHash: 'scope-3' };
  const pending = {
    version: 1,
    userId: 7,
    originalPrompt: prompt,
    targets: [
      { specs: preparation.specs, name: '铝圈', materialType: 'component', bomAction: 'archive' },
    ],
  };
  const common = {
    user_id: 7,
    generation: 3,
    authorization_hash: 'scope-3',
    request_state: 'completed',
    client_message_id: '37c916c0-15ec-41cf-b57e-3cb84a9aef6a',
    operation_ids_json: '[]',
  };
  return deriveMaterialRequestContinuation(
    currentPrompt,
    [
      {
        ...common,
        role: 'assistant',
        payload_json: JSON.stringify({
          reply: '尚未创建物料。请补充来源。',
          pendingMaterialRequest: pending,
        }),
        ...changes,
      },
      { ...common, role: 'user', content: prompt },
    ],
    context
  );
}

test('a server-owned unfinished request accepts an ordinary source answer without losing the original model', async () => {
  const userPrompt = '自己做的';
  const continuation = pendingContinuation(userPrompt);
  expect(continuation).not.toBeNull();
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(
        call('prepare_material_creation', {
          instructionEvidence: userPrompt,
          specs: preparation.specs,
          bomAction: 'archive',
          name: '铝圈',
          materialType: 'component',
          materialSourceType: 'internal',
          materialSourceEvidence: userPrompt,
          searchKeywords: ['K16-C1(HQ) FLUSH CAP'],
        })
      )
    )
    .mockResolvedValueOnce(
      planned(
        call('create_material', { specs: preparation.specs, referenceMaterialKeyword: '101299058' })
      )
    )
    .mockResolvedValueOnce({ content: '铝圈已建档，编码101299999。', toolCalls: [] });
  const result = await Agent.run({
    userPrompt,
    materialRequestContinuation: continuation,
    request: { user: { id: 7 } },
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    specs: preparation.specs,
    name: '铝圈',
    materialType: 'component',
    materialSourceType: 'internal',
  });
  expect(result).not.toHaveProperty('pendingMaterialRequest');
});

test.each([
  { request_state: 'imported' },
  { generation: 2 },
  { user_id: 8 },
  { authorization_hash: 'other-scope' },
  { source_hash: 'imported-content' },
  { operation_ids_json: '["37c916c0-15ec-41cf-b57e-3cb84a9aef6a"]' },
])(
  'imported, completed/unknown operation, changed owner, generation or scope cannot resume: %j',
  (changes) => {
    expect(pendingContinuation('自己做的', changes)).toBeNull();
  }
);

test('a serialized copy of pending data does not carry server continuation authority', async () => {
  const userPrompt = '自己做的';
  const request = requestFor(userPrompt);
  const fake = JSON.parse(JSON.stringify(pendingContinuation(userPrompt)));
  planner.beginMaterialModelPlanning(request, fake);
  await expect(
    planner.prepareMaterialCreation(
      {
        instructionEvidence: userPrompt,
        specs: preparation.specs,
        bomAction: 'archive',
        searchKeywords: ['K16-C1(HQ)'],
        materialSourceType: 'internal',
      },
      { req: request }
    )
  ).rejects.toMatchObject({ code: 'MATERIAL_REQUEST_MISMATCH' });
});

test.each(['谢谢', '查一下库存', '今天库存有多少', '不用了'])(
  'a pending request supplies context but cannot authorize a write for an unrelated/closed reply: %s',
  async (userPrompt) => {
    const request = requestFor(userPrompt);
    planner.beginMaterialModelPlanning(request, pendingContinuation(userPrompt));
    await expect(
      planner.prepareMaterialCreation(
        {
          instructionEvidence: userPrompt,
          specs: preparation.specs,
          bomAction: 'archive',
          searchKeywords: ['K16-C1(HQ)'],
        },
        { req: request }
      )
    ).rejects.toMatchObject({ code: 'MUTATION_INTENT_REQUIRED' });
    expect(pool.query).not.toHaveBeenCalled();
  }
);

test('a source-only reply cannot silently overwrite a verified unit or safety stock', async () => {
  const userPrompt = '自己做的';
  const cached = {
    version: 1,
    userId: 7,
    originalPrompt: prompt + '，安全库存5',
    targets: [
      {
        specs: preparation.specs,
        name: '铝圈',
        unitName: '个',
        safetyStock: 5,
        materialType: 'component',
        bomAction: 'archive',
      },
    ],
  };
  const request = requestFor(userPrompt);
  const continuation = pendingContinuation(userPrompt, {
    payload_json: JSON.stringify({ pendingMaterialRequest: cached }),
  });
  planner.beginMaterialModelPlanning(request, continuation);
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['K16-C1(HQ)'],
      materialSourceType: 'internal',
      materialSourceEvidence: userPrompt,
      safetyStock: 9,
      unitName: '个',
    },
    { req: request }
  );
  expect(
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toMatchObject({ unitName: '个', safetyStock: 5, materialSourceType: 'internal' });
});

test('a source-only continuation retains the already selected category', async () => {
  useCategoryCatalog();
  const userPrompt = '自己做的';
  const cached = {
    version: 1,
    userId: 7,
    originalPrompt: prompt + '，分类3001003',
    targets: [
      {
        specs: preparation.specs,
        name: '铝圈',
        categoryKeyword: '3001003',
        materialType: 'component',
        bomAction: 'archive',
      },
    ],
  };
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(
    request,
    pendingContinuation(userPrompt, {
      payload_json: JSON.stringify({ pendingMaterialRequest: cached }),
    })
  );
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: userPrompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['K16-C1(HQ)'],
      materialSourceType: 'internal',
      materialSourceEvidence: userPrompt,
    },
    { req: request }
  );
  expect(
    planner.preserveSemanticMaterialArguments(
      'create_material',
      { specs: preparation.specs },
      request
    )
  ).toMatchObject({ categoryKeyword: '3001003', materialSourceType: 'internal' });
});

test.each(['分类用3001003', '就用3001003'])(
  'a trusted current category answer overrides the old unresolved category and resumes writing: %s',
  async (userPrompt) => {
    useCategoryCatalog();
    const originalPrompt =
      '新建采购零件，名称铝圈，规格 K16-C1(HQ) FLUSH CAP BF75，参考101299058，分类沿用塑胶件';
    const cached = {
      version: 1,
      userId: 7,
      originalPrompt,
      targets: [
        {
          specs: preparation.specs,
          name: '铝圈',
          categoryKeyword: '塑胶件',
          materialType: 'component',
          bomAction: 'archive',
        },
      ],
    };
    const request = {
      ...requestFor(userPrompt),
      history: [{ role: 'user', content: originalPrompt }],
    };
    planner.beginMaterialModelPlanning(
      request,
      pendingContinuation(userPrompt, {
        payload_json: JSON.stringify({ pendingMaterialRequest: cached }),
      })
    );
    const result = await planner.prepareMaterialCreation(
      {
        instructionEvidence: userPrompt,
        specs: preparation.specs,
        bomAction: 'archive',
        searchKeywords: ['101299058'],
        categoryKeyword: '3001003',
      },
      { req: request }
    );
    expect(result.data.requested.categoryKeyword).toBe('3001003');
    expect(result.data.categoryResolution.unique).toBe(true);
    expect(
      planner.preserveSemanticMaterialArguments(
        'create_material',
        { specs: preparation.specs },
        request
      )
    ).toMatchObject({ categoryKeyword: '3001003' });
    expect(
      planner.semanticMaterialMutationRequested(request, 'create_material', {
        specs: preparation.specs,
      })
    ).toBe(true);
  }
);

test('current field evidence can correct a model quoting the old request during a trusted source answer', async () => {
  const userPrompt = '自己做的';
  const request = requestFor(userPrompt);
  planner.beginMaterialModelPlanning(request, pendingContinuation(userPrompt));
  await planner.prepareMaterialCreation(
    {
      instructionEvidence: prompt,
      specs: preparation.specs,
      bomAction: 'archive',
      searchKeywords: ['K16-C1(HQ)'],
      materialSourceType: 'internal',
      materialSourceEvidence: userPrompt,
    },
    { req: request }
  );
  expect(planner.getSemanticMaterialTargets(request)[0]).toMatchObject({
    specs: preparation.specs,
    materialSourceType: 'internal',
  });
});
