const {
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
  isMaterialCreateCommand,
  isExplicitMutationRequest,
} = require('../../src/services/ai/aiMaterialCreateIntent');

test.each([
  [
    '新增零部件物料档案，参照物料30010110012501，名称沿用参考，规格为KTC-30 UAT09M12 COVER；不创建BOM。',
    { specs: 'KTC-30 UAT09M12 COVER', referenceMaterialKeyword: '30010110012501', materialType: 'component' },
  ],
  [
    '请新增原材料编码，参照3014001002，名称和全部档案属性沿用，规格是H62 0.8 UAT09M13，只建档，不需要BOM。',
    { specs: 'H62 0.8 UAT09M13', referenceMaterialKeyword: '3014001002', materialType: 'raw_material' },
  ],
  [
    '参照成品100302001新增物料档案，型号KTC-50 UAT09M14 ARCHIVE，名称沿用，明确只创建档案，不复制BOM。',
    { specs: 'KTC-50 UAT09M14 ARCHIVE', referenceMaterialKeyword: '100302001' },
  ],
  [
    '新增零部件编码，型号CAP-09，参考编码3001023026，名称保持原样，单位沿用母件，只建档',
    { specs: 'CAP-09', referenceMaterialKeyword: '3001023026', materialType: 'component' },
  ],
])('an inherited archive field is not a replacement literal in %s', (prompt, expected) => {
  expect(getMaterialCreationConstraints(prompt)).toEqual([expected]);
  expect(
    preserveMaterialCreationArguments(
      'create_material',
      { specs: 'WRONG', name: '沿用', referenceMaterialKeyword: 'WRONG' },
      prompt
    )
  ).toEqual(expected);
});

test.each(['沿用开关', '保持器', '参考名称牌', '继承者零件'])(
  'ordinary new name %s remains literal',
  (name) => {
    const prompt = `新增物料档案，型号NAME-09，名称：${name}，参考编码3001023026，只建档`;
    expect(getMaterialCreationConstraints(prompt)).toEqual([
      { specs: 'NAME-09', name, referenceMaterialKeyword: '3001023026' },
    ]);
  }
);

test('an explicitly quoted inheritance word is a requested literal name', () => {
  const prompt = '新增物料档案，型号NAME-09，名称：“沿用”，参考编码3001023026，只建档';
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    { specs: 'NAME-09', name: '沿用', referenceMaterialKeyword: '3001023026' },
  ]);
});

test.each([
  [
    '帮我新增一个零部件编码，型号是HRF-M3 UAT08 GRAY，参考编码3001023026，只建物料档案，不复制BOM',
    { specs: 'HRF-M3 UAT08 GRAY', referenceMaterialKeyword: '3001023026', materialType: 'component' },
  ],
  [
    '帮我增加一个原材料编码，型号是CABLE-UAT，参考编码3006001090，只建档，不要BOM',
    { specs: 'CABLE-UAT', referenceMaterialKeyword: '3006001090', materialType: 'raw_material' },
  ],
  [
    '帮我加一个零部件的编码，型号是CAP-UAT，参考编码3001023026，编码是000801108001，只建物料档案，不要复制BOM',
    { specs: 'CAP-UAT', referenceMaterialKeyword: '3001023026', code: '000801108001', materialType: 'component' },
  ],
])(
  'standalone archive clauses do not become malformed reference fields: %s',
  (prompt, expected) => {
    expect(getMaterialCreationConstraints(prompt)).toEqual([expected]);
    expect(
      preserveMaterialCreationArguments(
        'create_material',
        { specs: 'WRONG', code: 'WRONG' },
        prompt
      )
    ).toEqual(expected);
    expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
  }
);

test('standalone archive prose cannot hide an invalid explicit reference assignment', () => {
  expect(() =>
    preserveMaterialCreationArguments(
      'create_material',
      { specs: 'CAP-UAT' },
      '新增零部件编码，型号CAP-UAT，参考编码是***，只建物料档案，不要BOM'
    )
  ).toThrow('原请求的新增字段无法逐项核实');
});

test.each(['设为', '設為', '设成', '設成'])(
  'the actual zero-quantity BOM directive %s remains authorized for the model tool',
  (verb) => {
    const prompt = `把这个BOM里的3006001090黑色橡胶电缆线的单台用量${verb}0`;
    expect(isExplicitMutationRequest(prompt, 'update_bom_material_quantity')).toBe(true);
    expect(isExplicitMutationRequest(`不要${prompt}`, 'update_bom_material_quantity')).toBe(false);
    expect(isExplicitMutationRequest(`查询${prompt}`, 'update_bom_material_quantity')).toBe(false);
    expect(
      isExplicitMutationRequest(`这个BOM子件用量不${verb}0`, 'update_bom_material_quantity')
    ).toBe(false);
  }
);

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

test.each(['MODEL-NEW', 'CAP'])(
  'preserves an explicitly labelled alphabetic model %s and its requested code and reference',
  (specs) => {
    const prompt = `新增物料，型号 ${specs}，指定编码 CUSTOM-${specs}，参考编码 SOURCE，并复制完整BOM`;
    const expected = { specs, code: `CUSTOM-${specs}`, referenceMaterialKeyword: 'SOURCE' };
    expect(getMaterialCreationConstraints(prompt)).toEqual([expected]);
    expect(
      preserveMaterialCreationArguments(
        'clone_material_and_bom',
        {
          newSpecs: 'WRONG-MODEL',
          newCode: 'WRONG',
          sourceProductKeyword: 'WRONG-SOURCE',
        },
        prompt
      )
    ).toEqual({ newSpecs: specs, newCode: expected.code, sourceProductKeyword: 'SOURCE' });
  }
);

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
    ['KTC-50 BF09', 'HRF-HD62YB2W', 'HRF-M5B BF09'].map((specs) => ({ specs, materialType: 'finished_goods' }))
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
  ).toEqual({ specs: 'CAP-10 BF01', name: '上盖', unitName: '个', materialType: 'component' });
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
  ).toEqual({ specs: 'CAP-10 BF01', materialType: 'component' });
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
  ).toEqual({ specs: 'CAP-10 BF01', name: '上盖', unitName: '个', safetyStock: 0, materialType: 'component' });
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
