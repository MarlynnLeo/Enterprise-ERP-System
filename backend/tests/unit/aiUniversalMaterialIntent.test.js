const {
  getMaterialCreationConstraints,
  getMaterialCreationIntent,
  isMaterialCreateCommand,
  isExplicitMutationRequest,
  preserveMaterialCreationArguments,
} = require('../../src/services/ai/aiMaterialCreateIntent');

test.each([
  ['成品', 'finished_goods'],
  ['半成品', 'semi_finished'],
  ['零部件', 'component'],
  ['子物料', 'component'],
  ['原材料', 'raw_material'],
  ['包装物', 'packaging'],
])('a %s code request retains the model even without a space after the command', (kind, type) => {
  const prompt = '帮我新增' + kind + '编码PART-42';
  expect(isMaterialCreateCommand(prompt)).toBe(true);
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs: 'PART-42', materialType: type }]);
  const args = preserveMaterialCreationArguments('create_material', {
    specs: 'MODEL-FAKE',
    code: 'MODEL-FAKE-CODE',
    materialType: 'MODEL-FAKE-TYPE',
  }, prompt);
  expect(args).toEqual({ specs: 'PART-42', materialType: type });
});

test.each(
  ['UNIT', 'NAME', 'MODEL', 'CODE', 'SPECS', 'unitName', 'materialType', 'categoryKeyword']
    .flatMap((word) => ['-', '/', '.', '+', '_'].map((separator) => ({ word, separator })))
)('field-like $word inside a model separated by $separator remains part of the specification', ({ word, separator }) => {
  const specs = 'SUB' + separator + word + ' BF75';
  const prompt = '帮我新增半成品编码，型号是 ' + specs;
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs, materialType: 'semi_finished' }]);
});

test('literal user type, category, reference and manager fields survive a wrongly typed model plan', () => {
  const prompt = '新增成品编码，型号 FIN-UNIT BF07，物料类型 成品，分类 FIN-CAT，参考编码 100302001，负责人 张三';
  expect(preserveMaterialCreationArguments('clone_material_and_bom', {
    newSpecs: 'MODEL-FAKE',
    newCode: 'MODEL-FAKE-CODE',
    sourceProductKeyword: 'MODEL-FAKE-REF',
    materialType: 'component',
    categoryKeyword: 'MODEL-FAKE-CATEGORY',
    managerKeyword: 'MODEL-FAKE-MANAGER',
  }, prompt)).toEqual({
    newSpecs: 'FIN-UNIT BF07',
    sourceProductKeyword: '100302001',
    materialType: 'finished_goods',
    categoryKeyword: 'FIN-CAT',
    managerKeyword: '张三',
  });
});

test('an explicit component correction carries the original model without borrowing BOM creation', () => {
  const history = [{ role: 'user', content: '帮我加个编码 PVC-CAP BF71' }];
  const prompt = '这个是零部件';
  expect(getMaterialCreationConstraints(prompt, history)).toEqual([{
    specs: 'PVC-CAP BF71', materialType: 'component',
  }]);
  expect(getMaterialCreationIntent(prompt, history)).toMatchObject({
    bomAction: 'archive', materialType: 'component',
  });
  expect(isExplicitMutationRequest(prompt, 'create_material', history)).toBe(true);
});

test.each([
  '向成品BOM添加零件300100001',
  '把零件300100001加到BOM',
  '帮我添加零件300100001到BOM',
])('an existing BOM addition does not authorize a new archive: %s', (prompt) => {
  expect(isMaterialCreateCommand(prompt)).toBe(false);
  expect(isExplicitMutationRequest(prompt, 'add_bom_material')).toBe(true);
  expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(false);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
});

test.each([
  '查询半成品SUB-UNIT BF75',
  '如何新增零件编码PART-42',
  '不要新增零部件编码PART-42',
  '之前回答“新增零件编码PART-42”有问题',
  '为什么新增半成品编码失败？',
])('queries, negations and reported examples remain read-only: %s', (prompt) => {
  expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(false);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
});
