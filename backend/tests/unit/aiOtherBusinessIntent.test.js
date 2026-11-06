const { isExplicitMutationRequest } = require('../../src/services/ai/aiMaterialCreateIntent');

test.each([
  ['clone_material_and_bom', '给物料 TEST-WIRE 创建采购申请，数量15米', false],
  ['create_material', '给物料 TEST-WIRE 创建采购申请，数量15米', false],
  ['add_bom_material', '给零件 TEST-SHELL 新增采购申请，数量3个', false],
  ['clone_material_and_bom', '给零件 TEST-SHELL 新增采购申请，数量3个', false],
  ['create_purchase_requisition', '创建采购订单 PO-TEST，TEST-WIRE 15米', false],
  ['delete_purchase_requisition', '删除采购订单 PO-TEST', false],
  ['delete_purchase_requisition', '先查采购申请 PR-TEST-001，再删除这个草稿', true],
  ['delete_purchase_requisition', '先查采购申请 PR-TEST-001，再删除这个销售订单', false],
  ['delete_purchase_requisition', '先查采购申请 PR-TEST-001，再删除这个BOM子件', false],
  ['delete_purchase_requisition', '先查采购申请 PR-TEST-001，再不要删除这个草稿', false],
  ['create_purchase_requisition', '给物料 TEST-WIRE 创建采购申请，数量15米', true],
  ['create_purchase_requisition', '查 TEST-WIRE 库存，然后按需求缺口创建采购申请', true],
  ['create_purchase_requisition', '查询库存后按缺口创建采购申请', true],
  [
    'clone_material_and_bom',
    '帮我新增编码 型号TEST-FG BF01，然后创建采购申请 TEST-WIRE 15米',
    true,
  ],
  [
    'create_purchase_requisition',
    '帮我新增编码 型号TEST-FG BF01，然后创建采购申请 TEST-WIRE 15米',
    true,
  ],
  ['clone_material_and_bom', '复制TEST-FG的BOM并创建采购申请 TEST-WIRE 15米', true],
  ['create_purchase_requisition', '复制TEST-FG的BOM并创建采购申请 TEST-WIRE 15米', true],
])(
  'the action stays attached to its requested business object: %s / %s',
  (tool, prompt, expected) => {
    expect(isExplicitMutationRequest(prompt, tool)).toBe(expected);
  }
);
