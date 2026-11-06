const {
  parseMaterialCreateIntent,
  parseMaterialCloneIntent,
  isMaterialCreateCommand,
  isStandaloneMaterialRequest,
  isExplicitMutationRequest,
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

test.each([
  ['帮我加个编码 型号是KTC-50 BF01', { newSpecs: 'KTC-50 BF01' }],
  ['幫我加個編碼，型號是 KTC-50 BF01', { newSpecs: 'KTC-50 BF01' }],
  [
    '新增物料，型号：KTC-50 BF01，名称：温度控制器，指定编码：CUSTOM-1，参考编码：100302001',
    {
      newSpecs: 'KTC-50 BF01',
      newName: '温度控制器',
      newCode: 'CUSTOM-1',
      sourceProductKeyword: '100302001',
    },
  ],
  [
    '新增物料 型号 KTC-50 BF01 参考型号 KTC-50',
    { newSpecs: 'KTC-50 BF01', sourceProductKeyword: 'KTC-50' },
  ],
])('direct new model commands keep the original clone arguments: %s', (prompt, expected) => {
  expect(parseMaterialCloneIntent(prompt)).toEqual(expected);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(true);
});

test.each([
  '新增物料 型号 X-1 单位 台',
  '帮我加个编码 型号 KTC-50 BF01 参考编码100302001 复制BOM',
  '帮我加个编码 型号 KTC-50 BF01 线长 2米',
  '帮我加个编码 型号 KTC-50 BF01 负责人张三',
  '只新增编码 型号 KTC-50 BF01，不需要BOM',
  '查询KTC-50 BF01编码',
  '不要新增物料 型号 X-1',
])('complex or standalone requests stay with the planner: %s', (prompt) => {
  expect(parseMaterialCloneIntent(prompt)).toBeNull();
});

test.each([
  '新增编码 KTC-50 BF01，不需要 BOM',
  '新增编码 KTC-50 BF01 但不复制BOM',
  '新增物料 KTC-50 BF01，不创建BOM',
  '新增物料 KTC-50 BF01，但不要新增BOM',
  '新增物料 KTC-50 BF01，BOM先不建',
  '只建物料主档 型号 KTC-50 BF01',
  '只要新增编码 型号 KTC-50 BF01',
  '仅新增物料档案 型号 KTC-50 BF01',
  '僅建立物料主檔，型號 KTC-50 BF01，無需BOM',
])('an explicit master-only request selects the standalone tool: %s', (prompt) => {
  expect(isStandaloneMaterialRequest(prompt)).toBe(true);
  expect(isExplicitMutationRequest(prompt, 'create_material')).toBe(true);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
});

test.each([
  '帮我加个编码 型号是KTC-50 BF01',
  '只新增编码和BOM草稿 型号 KTC-50 BF01',
  '帮我建编码和完整BOM，不要审核',
  '生成 KTC-50 BF01 的编码与 BOM 草稿',
])('BOM creation remains the default for new models: %s', (prompt) => {
  expect(isStandaloneMaterialRequest(prompt)).toBe(false);
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(true);
});

test.each([
  ['clone_material_and_bom', '帮我新增型号 KTC-50 BF01 并复制完整 BOM'],
  ['clone_material_and_bom', '以 KTC-50 为母件生成型号 KTC-50 BF01'],
  ['clone_material_and_bom', '复制 KTC-50 的完整 BOM 到型号 KTC-50 BF01'],
  ['clone_material_and_bom', '克隆 KTC-50 到 KTC-50 BF01'],
  ['clone_material_and_bom', '帮我加个编码 型号是“KTC-50 BF01”'],
  ['create_material', '新增物料 型号 X-1，但不要更新库存'],
  ['create_material', '给我新增别的物料编码 型号 X-1'],
  ['add_bom_material', '给 KTC-50 BOM 加两个垫片'],
  ['add_bom_material', '帮我在 KTC-50 BF01 里面加两个垫片'],
  ['replace_bom_material', '把 KTC-50 的踏板换成嫩黄'],
  ['replace_bom_material', '刚才换好的灰色踏板，所有位置都换回嫩蓝踏板，其他用量不变'],
  ['replace_bom_material', '把BOM的灰色踏板换回嫩蓝'],
  ['replace_bom_material', '全部灰色踏板改回嫩蓝踏板'],
  ['replace_bom_material', '將BOM的灰色踏板換回嫩藍踏板'],
  ['delete_bom_material', '从 KTC-50 BOM 中删除标示条'],
  ['update_bom_material_quantity', '把 KTC-50 的电缆用量改成 2 米'],
  ['update_bom_material_quantity', '调整电缆用量为 2，不要删除子件'],
  ['create_purchase_requisition', '给物料3001023022创建采购申请，数量100'],
  ['create_purchase_requisition', '帮我申购100个微动开关'],
  ['delete_purchase_requisition', '删除草稿采购申请 PR202611030001'],
])('a direct business command authorizes its tool: %s / %s', (tool, prompt) => {
  expect(isExplicitMutationRequest(prompt, tool)).toBe(true);
});

test.each([
  ['clone_material_and_bom', '查询 KTC-50 的新增编码记录'],
  ['clone_material_and_bom', '帮我检查新增物料的代码'],
  ['clone_material_and_bom', '我想知道如何新增编码'],
  ['clone_material_and_bom', '之前回答“帮我新增编码 型号KTC-50 BF01”有问题'],
  ['clone_material_and_bom', '“帮我新增编码 型号KTC-50 BF01”'],
  ['clone_material_and_bom', '不要新增型号 KTC-50 BF01'],
  ['clone_material_and_bom', '帮我新增编码 X-1，但先不要创建'],
  ['create_material', '别再创建物料 X-1'],
  ['create_material', '帮我新增物料 X-1，但先不要创建'],
  ['create_material', '新增物料 X-1？'],
  ['add_bom_material', '查询新增了哪些 BOM 子件'],
  ['add_bom_material', 'BOM 子件增加了多少'],
  ['add_bom_material', '帮我新增编码 型号是KTC-50 BF01'],
  ['replace_bom_material', '查看上次替换的 BOM 子件'],
  ['replace_bom_material', '不要把踏板换成嫩黄'],
  ['replace_bom_material', '别再换回嫩蓝踏板'],
  ['replace_bom_material', '踏板不换回嫩蓝'],
  ['replace_bom_material', '把灰色踏板换回嫩蓝，但先不要换回'],
  ['replace_bom_material', '查看上次换回嫩蓝踏板的结果'],
  ['delete_bom_material', '解释删除 BOM 子件的规则'],
  ['delete_bom_material', '删除草稿采购申请 PR202611030001'],
  ['update_bom_material_quantity', '告诉我电缆用量修改了多少'],
  ['update_bom_material_quantity', '用量先不修改'],
  ['create_purchase_requisition', '查询采购申请创建记录'],
  ['create_purchase_requisition', '帮我新增物料 型号 X-1'],
  ['delete_purchase_requisition', '查询作废采购申请记录'],
  ['delete_purchase_requisition', '不要删除采购申请 PR202611030001'],
  ['delete_purchase_requisition', '删除采购申请 PR202611030001，但先不要删除'],
])('read requests and denied changes do not authorize a mutation: %s / %s', (tool, prompt) => {
  expect(isExplicitMutationRequest(prompt, tool)).toBe(false);
});

test.each(['继续', '继续处理', '就按刚才那个创建', '按前面的要求生成'])(
  'a short follow-up retains the latest user command: %s',
  (prompt) => {
    expect(
      isExplicitMutationRequest(prompt, 'clone_material_and_bom', [
        { role: 'user', content: '帮我新增型号 KTC-50 BF01 并复制完整 BOM' },
        { role: 'assistant', content: '请补充新型号后缀。' },
      ])
    ).toBe(true);
  }
);

test.each([
  ['clone_material_and_bom', '参考就用100302001', '帮我新增型号 KTC-50 BF01 并复制完整 BOM'],
  ['clone_material_and_bom', '型号是“KTC-50 BF01”', '帮我新增型号 KTC-50 并复制完整 BOM'],
  ['create_material', '单位：台', '帮我新增物料 X-1，不要BOM'],
  ['replace_bom_material', '参考型号是 HRF-M5Y', '把 KTC-50 的踏板换成嫩黄'],
  ['update_bom_material_quantity', '用量是 2 米', '把 KTC-50 的电缆用量改成 2 米'],
  ['create_purchase_requisition', '数量是100', '给微动开关创建采购申请'],
])(
  'a parameter answer continues an authorized business request: %s / %s',
  (tool, prompt, previous) => {
    expect(isExplicitMutationRequest(prompt, tool, [{ role: 'user', content: previous }])).toBe(
      true
    );
  }
);

test.each([
  ['继续', []],
  ['继续', [{ role: 'assistant', content: '创建物料 X-1 并复制BOM' }]],
  ['继续', [{ role: 'user', content: '查询新增了哪些 BOM 子件' }]],
  ['继续', [{ role: 'user', content: '不要新增型号 X-1' }]],
  [
    '继续',
    [
      { role: 'user', content: '帮我新增型号 X-1' },
      { role: 'user', content: '查询 X-1' },
    ],
  ],
  [
    '继续',
    [
      { role: 'user', content: '帮我新增型号 X-1' },
      { role: 'user', content: '继续' },
    ],
  ],
  ['继续查询', [{ role: 'user', content: '帮我新增型号 X-1' }]],
  ['不要继续', [{ role: 'user', content: '帮我新增型号 X-1' }]],
  ['查询编码', [{ role: 'user', content: '帮我新增型号 X-1' }]],
  ['参考编码是多少', [{ role: 'user', content: '帮我新增型号 X-1' }]],
  ['参考不用100302001', [{ role: 'user', content: '帮我新增型号 X-1' }]],
  ['参考就用100302001', [{ role: 'user', content: '查询KTC-50的编码' }]],
  ['继续', [{ role: 'user', content: '帮我申购100个微动开关' }]],
])(
  'history cannot add write intent to a query or an unrelated follow-up: %s',
  (prompt, history) => {
    expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom', history)).toBe(false);
  }
);

test.each([null, '', {}, '查询物料'])('invalid inputs never authorize a mutation: %p', (prompt) => {
  expect(isExplicitMutationRequest(prompt, 'clone_material_and_bom')).toBe(false);
  expect(isStandaloneMaterialRequest(prompt)).toBe(false);
});

test('unknown tools are never authorized by a matching phrase', () => {
  expect(isExplicitMutationRequest('帮我新增物料 X-1', 'not_a_tool')).toBe(false);
  expect(isExplicitMutationRequest('帮我新增物料 X-1', 'constructor')).toBe(false);
});
