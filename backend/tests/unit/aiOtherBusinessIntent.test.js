const { isExplicitMutationRequest } = require('../../src/services/ai/aiMaterialCreateIntent');
const { isBusinessMutationCommand } = require('../../src/services/ai/aiBusinessExecutionFacts');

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

test.each([
  '列出已取消的销售订单',
  '請列出已取消的銷售訂單',
  '统计已取消销售订单数量',
  '統計已取消銷售訂單數量',
  '显示已关闭的采购订单',
  '幫我顯示已關閉的採購訂單',
  '汇总已关闭的采购订单',
  '彙總已關閉的採購訂單',
  '匯總已取消的銷售訂單',
  '列出已撤销的销售订单',
  'Please list cancelled sales orders',
  'Show canceled sales orders',
  'Count closed purchase orders',
  'Display closed purchase orders',
  'Summarize cancelled sales orders',
  'List voided sales orders',
  '改查全部供应商2026年10月下单、已审核的采购订单，第一页每页3条',
  '改为查询已审核的采购订单',
  '查询采购订单，已审核的，第一页每页3条',
  '查詢採購訂單，已審核的採購訂單，第一頁',
])('a status list or count remains a read request: %s', (prompt) => {
  expect(isBusinessMutationCommand(prompt)).toBe(false);
});

test.each([
  '帮我取消销售订单SO-001',
  '关闭采购订单PO-001',
  '撤销销售订单SO-001',
  '幫我關閉銷售訂單SO-001',
  '撤銷採購訂單PO-001',
  'Cancel sales order SO-001',
  'Cancel sales order SO-IF-001',
  'Close purchase order PO-001',
  'Close purchase order PO-WHY-001',
  'Void sales order SO-001',
  '列出销售订单SO-001，然后取消该销售订单',
  '显示销售订单SO-001，然后关闭该销售订单',
  '把已审核的采购订单PO-001取消',
  '先查询已审核的采购订单PO-001，然后取消它',
])('an explicit state change still requires a business handoff: %s', (prompt) => {
  expect(isBusinessMutationCommand(prompt)).toBe(true);
});

test.each([
  '先查询销售订单SO-001，然后取消它',
  '先查询销售订单SO-001，再关闭该单据',
  '先查銷售訂單SO-001，然後撤銷它',
  '查看销售订单SO-001，然后把它关闭',
  '先查询销售订单SO-001，然后取消这张单',
  '先查采购订单PO-001，再取消上述单据',
  'Show sales order SO-001, then cancel it',
  'Show sales order SO-IF-001, then cancel it',
  'List sales order SO-001 then close it',
])('a state change can refer to the immediately preceding business document: %s', (prompt) => {
  expect(isBusinessMutationCommand(prompt)).toBe(true);
});

test.each([
  '不要取消销售订单SO-001',
  '请别关闭销售订单SO-001',
  '不撤销销售订单SO-001',
  'Do not cancel sales order SO-001',
  "Don't close purchase order PO-001",
  '销售订单如何取消？',
  '销售订单有哪些已关闭',
  '先查询销售订单SO-001，然后不要取消它',
  '先查询销售订单SO-001，再不关闭该单据',
  '先查询销售订单SO-001，然后取消它吗',
  '先查询销售订单SO-001，然后能否取消它',
  '先查询销售订单SO-001，然后查看它的取消记录',
  '先查銷售訂單SO-001，然後顯示它的關閉狀態',
  '先查销售订单SO-001，然后它已经取消',
  '先查销售订单SO-001，然后关闭它的提示窗口',
  '先查销售订单SO-001，打开弹窗，然后关闭它',
  '显示销售订单页面，然后关闭它',
  'Show the sales order page, then close it',
  '如果找到销售订单SO-001，然后取消它',
  '如何查询销售订单SO-001，然后关闭它',
  'If a sales order exists, then cancel it',
  'How do I view sales order SO-001 then close it',
  '查看待办提醒，然后取消它',
  '查看会议安排，然后取消它',
  'Show my reminder, then cancel it',
  'List sales orders, then show canceled ones',
  '“销售订单SO-001”，然后取消它',
  '“取消销售订单SO-001”是什么意思',
])(
  'a negation, question, status or non-business reference does not initiate a handoff: %s',
  (prompt) => {
    expect(isBusinessMutationCommand(prompt)).toBe(false);
  }
);
