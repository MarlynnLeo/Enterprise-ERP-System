const {
  parseMaterialCreateIntent,
  parseMaterialCloneIntent,
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
  isExplicitMutationRequest,
} = require('../../src/services/ai/aiMaterialCreateIntent');

const models = [
  'HRF-HD6P2YBW-RW-0M DH',
  'HRF-HD62YBW6 VVW',
  'HRF-HD62YB2W BF03',
  'KTC-50 BF01',
  'KTC-50BF09',
  'K25-17W 440VAC',
  'T16-371HCPY/D4',
  'A/B-10(+2) NEW',
];

test.each(
  models.flatMap((specs) =>
    ['帮我加个编码 ', '帮我加个编码，', '新增物料：', '幫我加個編碼 '].map((command) => [
      command + specs,
      specs,
    ])
  )
)('a direct archive command keeps its complete unlabelled model: %s', (prompt, specs) => {
  expect(parseMaterialCreateIntent(prompt)).toEqual({ specs });
  expect(parseMaterialCloneIntent(prompt)).toEqual({ newSpecs: specs });
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
  expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(true);
});

test.each(['&#x20;', '&#32;', '&#00032;', '&#xA0;', '&#160;', '&nbsp;', '&#x3000;', '\u00a0'])(
  'an encoded or nonbreaking trailing space does not erase the requested specification: %s',
  (space) => {
    const specs = 'HRF-HD6P2YBW-RW-0M DH';
    const prompt = '帮我加个编码 ' + specs + space;
    expect(parseMaterialCreateIntent(prompt)).toEqual({ specs });
    expect(parseMaterialCloneIntent(prompt)).toEqual({ newSpecs: specs });
    expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
    expect(
      preserveMaterialCreationArguments(
        'clone_material_and_bom',
        { newSpecs: 'HRF-HD6P2YBW', newCode: '105224336', customQuantity: 0 },
        prompt
      )
    ).toEqual({ newSpecs: specs });
    expect(
      preserveMaterialCreationArguments(
        'create_material',
        { specs: 'HRF-HD6P2YBW', code: '105224236' },
        prompt
      )
    ).toEqual({ specs });
  }
);

test.each(models)(
  'encoded spaces between the command, model and suffix share the labelled parsing rules: %s',
  (specs) => {
    const encoded = specs.replace(/ /g, '&#x20;');
    for (const prompt of ['帮我加个编码&#x20;' + encoded, '帮我加个编码，型号是&#32;' + encoded]) {
      expect(parseMaterialCreateIntent(prompt)).toEqual({ specs });
      expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
    }
  }
);

test.each(models)('an unlabelled %s keeps subsequent explicit archive fields', (specs) => {
  const prompt = `帮我加个编码 ${specs}，参考编码 REF-ZERO，指定编码 CUSTOM-001`;
  expect(parseMaterialCreateIntent(prompt)).toEqual({
    specs,
    referenceMaterialKeyword: 'REF-ZERO',
    code: 'CUSTOM-001',
  });
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    {
      specs,
      referenceMaterialKeyword: 'REF-ZERO',
      code: 'CUSTOM-001',
    },
  ]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'WRONG-10M',
        sourceProductKeyword: 'WRONG',
        newCode: 'WRONG',
      },
      prompt
    )
  ).toEqual({ newSpecs: specs, sourceProductKeyword: 'REF-ZERO', newCode: 'CUSTOM-001' });
});

test('a complex creation request preserves the suffix, explicit reference and zero quantity', () => {
  const prompt = '帮我加个编码 HRF-HD6P2YBW-RW-0M&#x20;DH，参考编码 105224336，线长&#32;0米';
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    { specs: 'HRF-HD6P2YBW-RW-0M DH', referenceMaterialKeyword: '105224336' },
  ]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      { newSpecs: 'HRF-HD6P2YBW', sourceProductKeyword: '105224236', customQuantity: 2 },
      prompt
    )
  ).toEqual({
    newSpecs: 'HRF-HD6P2YBW-RW-0M DH',
    sourceProductKeyword: '105224336',
    customQuantity: 0,
  });
});

test.each([
  '查询 HRF-HD6P2YBW-RW-0M DH 编码',
  'HRF-HD6P2YBW-RW-0M DH 有编码吗？',
  '如何帮我加个编码 HRF-HD6P2YBW-RW-0M DH',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH，但先不要创建',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH 可以吗',
  '如果新增编码 HRF-HD6P2YBW-RW-0M DH',
  '之前回答“帮我加个编码 HRF-HD6P2YBW-RW-0M DH”有问题',
  '不要&#x20;新增编码 HRF-HD6P2YBW-RW-0M DH',
])('query, reported examples and denied commands cannot create: %s', (prompt) => {
  expect(parseMaterialCreateIntent(prompt)).toBeNull();
  expect(getMaterialCreationConstraints(prompt)).toEqual([]);
  expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(false);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
});

test.each([
  '帮我加个编码 105224336',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH KTC-50',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH 和 KTC-50 BF01',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH 负责人张三',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH&#x22;',
  '帮我加个编码 HRF-HD6P2YBW-RW-0M DH&#10;',
  '帮我加个编码 ' + 'A1'.repeat(101),
])('ambiguous bare models and nonspace entities need planning: %s', (prompt) => {
  expect(parseMaterialCreateIntent(prompt)).toBeNull();
});

test('a follow-up keeps the normalized original model without retaining an invented code', () => {
  const history = [{ role: 'user', content: '帮我加个编码 HRF-HD6P2YBW-RW-0M DH&#x20;' }];
  expect(getMaterialCreationConstraints('继续', history)).toEqual([
    { specs: 'HRF-HD6P2YBW-RW-0M DH' },
  ]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'HRF-HD6P2YBW',
        newCode: '105224336',
      },
      '继续',
      history
    )
  ).toEqual({ newSpecs: 'HRF-HD6P2YBW-RW-0M DH' });
});
