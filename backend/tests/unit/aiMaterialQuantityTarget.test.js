const {
  getMaterialCreationConstraints,
  preserveMaterialCreationArguments,
} = require('../../src/services/ai/aiMaterialCreateIntent');

const specs = 'HRF-HD62YB2W';
const createPrompt = `新增编码，型号 ${specs}`;
const preserve = (prompt, args = {}, history = []) =>
  preserveMaterialCreationArguments(
    'clone_material_and_bom',
    { newSpecs: specs, ...args },
    prompt,
    history
  );

test.each([
  ['电缆', '3006001090', '米'],
  ['开关盒黑色电线', '3006001083', '米'],
  ['十一字槽盘头螺钉', '3011001269', '个'],
])('an explicit %s quantity keeps the model-resolved component code', (name, code, unit) => {
  expect(
    preserve(`${createPrompt}，${name}单台用量改成4${unit}`, {
      customMaterialKeyword: code,
      customQuantity: 99,
    })
  ).toEqual({ newSpecs: specs, customMaterialKeyword: code, customQuantity: 4 });
});

test('a model-resolved component remains subject to real BOM existence checks', () => {
  expect(
    preserve(`${createPrompt}，电缆单台用量4米`, {
      customMaterialKeyword: 'NOT-IN-BOM',
      customQuantity: 4,
    })
  ).toEqual({ newSpecs: specs, customMaterialKeyword: 'NOT-IN-BOM', customQuantity: 4 });
});

test.each([
  ['子件编码3006001090的单台用量4米', '3006001090'],
  ['BOM中的子物料编码 3006001090，单台用量4米', '3006001090'],
  ['子件编码 WIRE-CUSTOM，单台用量4米', 'WIRE-CUSTOM'],
  ['把3006001090的单台用量改成4米', '3006001090'],
  ['物料编码3006001090单台用量4米', '3006001090'],
])('an explicitly supplied component code is preserved in %s', (requirement, code) => {
  const prompt = `${createPrompt}，${requirement}`;
  expect(getMaterialCreationConstraints(prompt)).toEqual([{ specs }]);
  expect(preserve(prompt, { customMaterialKeyword: '3999002005', customQuantity: 99 })).toEqual({
    newSpecs: specs,
    customMaterialKeyword: code,
    customQuantity: 4,
  });
});

test('component, reference and new material codes remain separate', () => {
  const prompt =
    `${createPrompt}，指定编码 NEW-CUSTOM，参考编码105224001，` + '子件编码3006001090的单台用量4米';
  expect(
    preserve(prompt, {
      newCode: 'WRONG-NEW',
      sourceProductKeyword: 'WRONG-SOURCE',
      customMaterialKeyword: '3999002005',
      customQuantity: 99,
    })
  ).toEqual({
    newSpecs: specs,
    newCode: 'NEW-CUSTOM',
    sourceProductKeyword: '105224001',
    customMaterialKeyword: '3006001090',
    customQuantity: 4,
  });
});

test.each([
  [
    '帮我加个编码，型号是HRF-HD62YB2-4M ABS01，参考编码105224014，电缆单台用量改为4米，其余BOM原样复制。',
    'HRF-HD62YB2-4M ABS01',
    '3006001090',
    4,
  ],
  [
    '帮我加个编码，型号是HRF-HD62YB2-4M INT01，参考编码105224014，把开关盒黑色电线的单台用量改为0.35米，其余BOM原样复制。',
    'HRF-HD62YB2-4M INT01',
    '3006001083',
    0.35,
  ],
])(
  'keeps a single reference and the resolved quantity target in %s',
  (prompt, newSpecs, code, quantity) => {
    expect(getMaterialCreationConstraints(prompt)).toEqual([
      { specs: newSpecs, referenceMaterialKeyword: '105224014' },
    ]);
    expect(
      preserve(prompt, {
        newSpecs,
        newCode: 'FAKE-NEW',
        sourceProductKeyword: '105224014',
        customMaterialKeyword: code,
        customQuantity: quantity,
      })
    ).toEqual({
      newSpecs,
      sourceProductKeyword: '105224014',
      customMaterialKeyword: code,
      customQuantity: quantity,
    });
  }
);

test('standalone component code declarations remain new material fields', () => {
  const prompt = '新增零件编码，型号 PART-1，零件编码 PART-CUSTOM，不需要BOM';
  expect(getMaterialCreationConstraints(prompt)).toEqual([
    { specs: 'PART-1', code: 'PART-CUSTOM', materialType: 'component' },
  ]);
  expect(
    preserveMaterialCreationArguments(
      'create_material',
      { specs: 'PART-1', code: 'WRONG-NEW' },
      prompt
    )
  ).toEqual({ specs: 'PART-1', code: 'PART-CUSTOM', materialType: 'component' });
});

test('an empty model target may use the concretely requested component name', () => {
  expect(
    preserve(`${createPrompt}，电缆单台用量4米`, {
      customMaterialKeyword: '',
      customQuantity: 4,
    })
  ).toEqual({ newSpecs: specs, customMaterialKeyword: '电缆', customQuantity: 4 });
});

test.each([undefined, '', '3006001090'])(
  'a generic quantity cannot guess a component from %p',
  (keyword) => {
    expect(() =>
      preserve(`${createPrompt}，单台用量4`, {
        customMaterialKeyword: keyword,
        customQuantity: 4,
      })
    ).toThrow('定制子件与原请求无法对应');
  }
);

test('a new material code alone is not a custom component target', () => {
  expect(() =>
    preserve(`${createPrompt}，指定编码 NEW-CUSTOM，单台用量4`, {
      customMaterialKeyword: 'NEW-CUSTOM',
      customQuantity: 4,
    })
  ).toThrow('定制子件与原请求无法对应');
});

test('an explicit wire length can leave target selection to the main-cable resolver', () => {
  expect(
    preserve(`${createPrompt}，线长4米`, {
      customMaterialKeyword: '3999002005',
      customQuantity: 99,
    })
  ).toEqual({ newSpecs: specs, customQuantity: 4 });
});

test('a continuation keeps the component explicitly supplied in its creation request', () => {
  const original = `${createPrompt}，子件编码3006001090单台用量4米`;
  expect(
    preserve('继续', { customMaterialKeyword: '3999002005', customQuantity: 99 }, [
      { role: 'user', content: original },
      { role: 'assistant', content: '继续按指定子件保存BOM草稿。' },
    ])
  ).toEqual({ newSpecs: specs, customMaterialKeyword: '3006001090', customQuantity: 4 });
});

test.each(['HRF-HD62YB2-4M YYW', 'HRF-HD62YB2W'])(
  'a pure model %s does not turn model-generated quantities into explicit overrides',
  (newSpecs) => {
    expect(
      preserve(`新增编码，型号 ${newSpecs}`, {
        newSpecs,
        customMaterialKeyword: '3006001090',
        customQuantity: 4,
      })
    ).toEqual({ newSpecs });
  }
);

test('multiple explicit quantities retain their existing ambiguity check', () => {
  expect(() =>
    preserve(`${createPrompt}，电缆单台用量4米，螺钉用量2个`, {
      customMaterialKeyword: '3006001090',
      customQuantity: 4,
    })
  ).toThrow('存在多个定制用量');
});
