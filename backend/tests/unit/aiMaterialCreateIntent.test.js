const {
  parseMaterialCreateIntent,
  isMaterialCreateCommand,
} = require('../../src/services/ai/aiMaterialCreateIntent');

test.each([
  ['帮我加个编码 型号是KTC-50 BF01', { specs: 'KTC-50 BF01' }],
  ['帮我加个编码 型号是 KTC-50 BF01', { specs: 'KTC-50 BF01' }],
  ['新增物料 型号 X-1 unitName pcs', { specs: 'X-1', unitName: 'pcs' }],
  ['新增物料 model X-1 name 螺丝 code SCREW-1', { specs: 'X-1', name: '螺丝', code: 'SCREW-1' }],
  ['新增一个物料，规格型号：HRF-M5B-5M HD01。', { specs: 'HRF-M5B-5M HD01' }],
  ['请创建物料 型号 A/B-10(+2) NEW', { specs: 'A/B-10(+2) NEW' }],
  ['幫我加個編碼，型號是 KTC-50 BF01', { specs: 'KTC-50 BF01' }],
  [
    '新建物料 型号 KTC-50 BF01 名称 温度控制器 单位 个',
    { specs: 'KTC-50 BF01', name: '温度控制器', unitName: '个' },
  ],
  [
    '建立物料编码，名称：温度控制器，型号：KTC-50 BF01，指定编码：CUSTOM-1，参考编码：100302001，单位：台',
    {
      name: '温度控制器',
      specs: 'KTC-50 BF01',
      code: 'CUSTOM-1',
      referenceMaterialKeyword: '100302001',
      unitName: '台',
    },
  ],
])('complete direct material creation command: %s', (prompt, expected) => {
  expect(parseMaterialCreateIntent(prompt)).toEqual(expected);
  expect(isMaterialCreateCommand(prompt)).toBe(true);
});

test.each([
  '查询KTC-50 BF01编码',
  'KTC-50 BF01是什么编码？',
  '不要新增物料 型号KTC-50 BF01',
  '帮我加个编码 型号KTC-50 BF01 但先不要创建',
  '如何加个编码 型号KTC-50 BF01',
  '如果要新增物料 型号KTC-50 BF01',
  '之前回答“帮我加个编码 型号KTC-50 BF01”有问题',
  '帮我加个编码 型号 KTC-50 BF01 和 KTC-50 BF02',
  '帮我加个编码 型号 KTC-50 BF01 HRF-M5',
  '帮我加个编码 型号 KTC-50 HRF-M5',
  '新增物料 型号 X-1 price 100',
  '新增物料 型号 X-1 nameplate',
  '新增物料 型号 X-1 unitNamepcs',
  '新增物料 model is X-1',
  '新增物料 型号 X-1 要是不存在才创建',
  '新增物料 型号 X-1 可以吗',
  '新增物料 型号 X-1 名称开关并删除旧物料',
  '新增物料 型号 X-1 名称开关并禁用旧物料',
  '帮我加个编码 型号 KTC-50 BF01、KTC-50 BF02',
  '帮我加个编码 型号 KTC-50 BF01，型号 KTC-50 BF02',
  '帮我加个编码 型号 KTC-50 BF01 名称温度控制器 颜色蓝',
  '帮我加个编码 型号 KTC-50 BF01 负责人张三',
  '帮我加个编码 型号 KTC-50 BF01 单位个 同时建立BOM',
  '帮我加个编码 型号 KTC-50 BF01 参考编码100302001 复制BOM',
  '帮我加个编码 型号 KTC-50 BF01 然后创建采购申请',
  '帮我加个编码 型号 KTC-50 BF01，unknown: value',
  '帮我加个编码 型号 KTC-50 BF01;库存=100',
  '创建物料',
  '新增物料 名称 螺丝',
  '新增物料 型号',
  '新增物料 型号 ' + 'A'.repeat(201),
  '新增物料 型号 X-1 指定编码 ' + 'A'.repeat(51),
  '',
  null,
  {},
])('non-simple or non-creation input stays with the planner: %p', (prompt) => {
  expect(parseMaterialCreateIntent(prompt)).toBeNull();
});

test('a complex direct command can continue planning without dropping its extra fields', () => {
  expect(isMaterialCreateCommand('创建物料 型号KTC-50 BF01 负责人张三')).toBe(true);
  expect(isMaterialCreateCommand('如何创建物料 型号KTC-50 BF01')).toBe(false);
  expect(isMaterialCreateCommand('回答说创建物料 型号KTC-50 BF01')).toBe(false);
  expect(isMaterialCreateCommand('新增物料 型号 X-1 要是不存在才创建')).toBe(false);
  expect(isMaterialCreateCommand('新增物料 型号 X-1 可以吗')).toBe(false);
});
