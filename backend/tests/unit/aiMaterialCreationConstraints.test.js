const {
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
  isMaterialCreateCommand,
  isExplicitMutationRequest,
} = require('../../src/services/ai/aiMaterialCreateIntent');

test.each([
  ['帮我加个编码，型号是 hrf-hd62yb2w', 'hrf-hd62yb2w'],
  ['帮我加个编码，型号是 HRF-HD62YB2W，并复制完整BOM草稿', 'HRF-HD62YB2W'],
  ['帮我新增型号 KTC-50BF09 并复制完整BOM', 'KTC-50BF09'],
  ['新增物料，型号 HRF-M5B 10米 BF03，并复制BOM', 'HRF-M5B 10米 BF03'],
  ['新增编码，型号 HRF-M5B 3公尺 BF04', 'HRF-M5B 3公尺 BF04'],
  ['新增物料，型号 KTC-50 标准版', 'KTC-50 标准版'],
  ['新增物料，型号 A/B-10(+2) NEW', 'A/B-10(+2) NEW'],
  ['幫我新增編碼，型號是 HRF-HD62YB2W，複製BOM草稿', 'HRF-HD62YB2W'],
  ['帮我加个编码，型号是“HRF-HD62YB2W”，并复制完整BOM', 'HRF-HD62YB2W'],
  ['新增物料 model HRF-HD62YB2W，复制BOM', 'HRF-HD62YB2W'],
  ['帮我再加一个hrf-hd62yb2w', 'hrf-hd62yb2w'],
])('preserves the entire requested model in %s', (prompt, specs) => {
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
});

test('complex field protection keeps the requested reference, name and custom code', () => {
  const prompt =
    '新增物料，型号 HRF-HD62YB2W，名称 脚踏开关，指定编码 CUSTOM-01，参考编码 105224001，并复制完整BOM';
  const expected = {
    specs: 'HRF-HD62YB2W',
    name: '脚踏开关',
    code: 'CUSTOM-01',
    referenceMaterialKeyword: '105224001',
  };
  expect(getMaterialCreationConstraints(prompt)).toEqual([expected]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'HRF-HD6',
        newName: '错误名称',
        newCode: 'FAKE-01',
        sourceProductKeyword: '105224002',
      },
      prompt
    )
  ).toEqual({
    newSpecs: expected.specs,
    newName: expected.name,
    newCode: expected.code,
    sourceProductKeyword: expected.referenceMaterialKeyword,
  });
});

test.each([
  '分别新增三个成品编码，型号是 KTC-50 BF09、HRF-HD62YB2W、HRF-M5B BF09',
  '分别新增三个成品编码，型号是“KTC-50 BF09”、“HRF-HD62YB2W”、“HRF-M5B BF09”',
  '分别新增三个成品编码，型号是 KTC-50 BF09 和 HRF-HD62YB2W 和 HRF-M5B BF09',
])('keeps separate targets for %s', (prompt) => {
  expect(getMaterialCreationConstraints(prompt)).toEqual(
    ['KTC-50 BF09', 'HRF-HD62YB2W', 'HRF-M5B BF09'].map((specs) => ({ specs }))
  );
  expect(() =>
    preserveMaterialCreationArguments('clone_material_and_bom', { newSpecs: 'HRF-HD6' }, prompt)
  ).toThrow('新增型号与原请求不一致');
});

test('field groups for multiple targets retain their own name and code', () => {
  const prompt =
    '分别新增两个物料编码，型号 X-1，名称 开关，指定编码 CUSTOM-1；型号 X-2，名称 控制器，指定编码 CUSTOM-2';
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    { specs: 'X-1', name: '开关', code: 'CUSTOM-1' },
    { specs: 'X-2', name: '控制器', code: 'CUSTOM-2' },
  ]);
});

test.each([
  '查询 HRF-HD62YB2W 的新增记录',
  '不要新增编码，型号是 HRF-HD62YB2W',
  '之前回答“帮我加个编码，型号是 HRF-HD62YB2W”有问题',
  '如果新增 HRF-HD62YB2W 会怎么样？',
  '帮我再加一个hrf-hd62yb2w可以吗',
  null,
])('does not derive a creation constraint from %p', (prompt) => {
  expect(getMaterialCreationConstraints(prompt)).toEqual([]);
});

test('a short parameter reply updates only the authorized original fields', () => {
  const history = [
    {
      role: 'user',
      content: '新增物料，型号 HRF-HD62YB2W，参考编码 105224001，并复制BOM',
    },
    { role: 'assistant', content: '请提供准确参考编码。' },
  ];
  expect(getMaterialCreationConstraints('参考就用105224002', history)).toEqual([
    { specs: 'HRF-HD62YB2W', referenceMaterialKeyword: '105224002' },
  ]);
  expect(getMaterialCreationConstraints('型号是 HRF-HD62YB3W', history)).toEqual([
    { specs: 'HRF-HD62YB3W', referenceMaterialKeyword: '105224001' },
  ]);
  expect(getMaterialCreationConstraints('继续', history)).toEqual([
    { specs: 'HRF-HD62YB2W', referenceMaterialKeyword: '105224001' },
  ]);
});

test.each(['clone_material_and_bom', 'create_material'])(
  'a model cannot supply an unrequested target code via %s',
  (tool) => {
    const clone = tool === 'clone_material_and_bom';
    const result = preserveMaterialCreationArguments(
      tool,
      clone
        ? { newSpecs: 'HRF-HD6', newCode: 'FAKE-001', newName: '编造名称' }
        : { specs: 'HRF-HD6', code: 'FAKE-001', referenceMaterialKeyword: '105224001' },
      '新增编码，型号 HRF-HD62YB2W，并复制BOM'
    );
    expect(result[clone ? 'newSpecs' : 'specs']).toBe('HRF-HD62YB2W');
    expect(result).not.toHaveProperty(clone ? 'newCode' : 'code');
    if (clone) expect(result).not.toHaveProperty('newName');
  }
);

test('an independent component keeps its explicit unit and name', () => {
  const prompt = '新增零件编码，型号 CAP-10 BF01，名称 上盖，单位 个，不需要BOM';
  expect(
    preserveMaterialCreationArguments(
      'create_material',
      { specs: 'CAP-10', name: '下盖', unitName: '米', code: 'FAKE-99' },
      prompt
    )
  ).toEqual({ specs: 'CAP-10 BF01', name: '上盖', unitName: '个' });
});

test('a complete shorthand model is a creation command while a query is not', () => {
  expect(isMaterialCreateCommand('帮我再加一个hrf-hd62yb2w')).toBe(true);
  expect(isExplicitMutationRequest('帮我再加一个hrf-hd62yb2w', 'clone_material_and_bom')).toBe(
    true
  );
  expect(isExplicitMutationRequest('看看hrf-hd62yb2w', 'clone_material_and_bom')).toBe(false);
  expect(isExplicitMutationRequest('帮我再加一个hrf-hd62yb2w？', 'clone_material_and_bom')).toBe(
    false
  );
});

test.each(['CODE-12', 'HRF-model2', 'HRF-newCode2', 'SW-unit10'])(
  'English words inside model %s cannot turn into field assignments',
  (specs) => {
    const prompt = `新增物料，型号 ${specs}，复制BOM`;
    expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
    expect(
      preserveMaterialCreationArguments('clone_material_and_bom', { newSpecs: specs }, prompt)
    ).toEqual({ newSpecs: specs });
  }
);

test('a complete Chinese reference model is retained without ASCII truncation', () => {
  const prompt = '新增物料，型号 HRF-HD62YB2W，参考型号 HRF-M5B 10米 BF03，并复制完整BOM';
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    { specs: 'HRF-HD62YB2W', referenceMaterialKeyword: 'HRF-M5B 10米 BF03' },
  ]);
});

test('a reference material code before the creation command is not a target code', () => {
  const prompt =
    '参照物料编码 30010190772502，新增型号 KTC-50 1500/袋 BF901，复制原物料所有属性和完整 BOM，保存待审核草稿';
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'KTC-50 1500/袋 BF901',
        sourceProductKeyword: '30010190772502',
      },
      prompt
    )
  ).toEqual({ newSpecs: 'KTC-50 1500/袋 BF901', sourceProductKeyword: '30010190772502' });
});

test.each([
  ['参考', 'referenceMaterialKeyword', 'X-1', 'Y-2'],
  ['编码', 'code', 'C-1', 'C-2'],
])(
  'separate %s lists are paired with their requested target models',
  (label, field, first, second) => {
    const prompt = `新增两个物料，型号 A-1、B-2，分别${label} ${first}、${second}，并复制BOM`;
    expect(getMaterialCreationConstraints(prompt)).toEqual([
      { specs: 'A-1', [field]: first },
      { specs: 'B-2', [field]: second },
    ]);
    const args = preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'B-2',
        sourceProductKeyword: second,
        newCode: second,
      },
      prompt
    );
    expect(args[field === 'code' ? 'newCode' : 'sourceProductKeyword']).toBe(second);
  }
);

test('an incomplete separately specified reference list cannot silently apply one source to both models', () => {
  const prompt = '新增两个物料，型号 A-1、B-2，分别参考 X-1，并复制BOM';
  expect(() =>
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'B-2',
        sourceProductKeyword: 'X-1',
      },
      prompt
    )
  ).toThrow('无法逐项核实');
});

test('read-first creation ignores the query code and protects the explicit later new model', () => {
  const prompt = '先查询物料编码 105224001，然后为 HRF-HD62YB2W 生成编码';
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs: 'HRF-HD62YB2W' }]);
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'HRF-HD6',
        newCode: '105224001',
      },
      prompt
    )
  ).toEqual({ newSpecs: 'HRF-HD62YB2W' });
});

test('unrequested independent material fields cannot bypass reference inheritance', () => {
  expect(
    preserveMaterialCreationArguments(
      'create_material',
      {
        specs: 'CAP-10 BF01',
        name: '模型编造名称',
        unitName: '米',
        safetyStock: 99,
        code: 'FAKE-001',
      },
      '新增零件编码，型号 CAP-10 BF01，不需要BOM'
    )
  ).toEqual({ specs: 'CAP-10 BF01' });
});

test('explicit independent material fields, including zero safety stock, remain effective', () => {
  expect(
    preserveMaterialCreationArguments(
      'create_material',
      {
        specs: 'CAP-10',
        name: '错误名称',
        unitName: '米',
        safetyStock: 99,
        code: 'FAKE-001',
      },
      '新增零件编码，型号 CAP-10 BF01，名称 上盖，单位 个，安全库存 0，不需要BOM'
    )
  ).toEqual({ specs: 'CAP-10 BF01', name: '上盖', unitName: '个', safetyStock: 0 });
});

test('a compact W suffix cannot authorize a model-invented two-meter BOM override', () => {
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'hrf-hd62yb2w',
        customMaterialKeyword: '电缆',
        customQuantity: 2,
      },
      '帮我再加一个hrf-hd62yb2w'
    )
  ).toEqual({ newSpecs: 'hrf-hd62yb2w' });
});

test('an explicit BOM quantity is preserved while a different model-invented amount is corrected', () => {
  const prompt = '新增物料，型号 HRF-HD62YB2W，电缆用量改成 2 米，并复制BOM';
  expect(
    preserveMaterialCreationArguments(
      'clone_material_and_bom',
      {
        newSpecs: 'HRF-HD62YB2W',
        customMaterialKeyword: '电缆',
        customQuantity: 99,
      },
      prompt
    )
  ).toEqual({ newSpecs: 'HRF-HD62YB2W', customMaterialKeyword: '电缆', customQuantity: 2 });
});

test('a separate explicit wire length does not become part of the new model', () => {
  const prompt = '新增物料，型号 KTC-50 BF01 线长 2米，复制BOM';
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs: 'KTC-50 BF01' }]);
  expect(
    preserveMaterialCreationArguments('clone_material_and_bom', { newSpecs: 'KTC-50 BF01' }, prompt)
  ).toEqual({ newSpecs: 'KTC-50 BF01', customQuantity: 2 });
});
