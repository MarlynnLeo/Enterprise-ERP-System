/* global test, expect */
const { hasUnverifiedToolFreeWrite } = require('../../src/services/ai/aiToolFreeExecutionFacts');

const history = [
  { role: 'user', content: '帮我创建采购申请，TEST-WIRE 15米' },
  { role: 'assistant', content: '采购申请 PR-HISTORY-001 已创建成功，目前为草稿，待业务审核。' },
  { role: 'assistant', content: '物料编码 TEST-CLONED-001 已创建，BOM 草稿已保存。' },
];

test.each([
  '你好！我可以帮你查询物料、查看库存，或创建编码和 BOM 草稿。',
  '你好！我可以查询已创建的采购申请、修改 BOM 草稿，并保留业务审核。',
  '不客气。已创建的物料可以在物料档案中查询，修改 BOM 仍需业务审核。',
  '我可以查询已创建的采购申请、调整 BOM 草稿；实际操作以业务回执为准。',
  '“采购申请已创建”表示已保存草稿；提交后由有权限的业务人员审核。',
  '例如“已创建物料编码”是建档回执，BOM 草稿仍然需要业务审核。',
  '采购申请已创建表示草稿已保存；提交后由有权限的业务人员审核。',
  '物料编码已创建表示物料档案已保存；BOM 草稿仍需要业务人员审核。',
  '采购订单已逾期，但尚未完成检验和入库；这表示待办状态，并非本次执行结果。',
  '你好。上一条“物料编码 TEST-CLONED-001 已创建，BOM 草稿已保存”是历史回执；草稿仍需业务审核。',
  '上次采购申请 PR-HISTORY-001 已创建成功，这是历史草稿回执；本次没有提交或审核。',
  '采购申请 PR-HISTORY-001 已创建成功，目前为草稿，待业务审核。',
])('preserves a tool-free conversation or grounded prior receipt: %s', (reply) => {
  expect(hasUnverifiedToolFreeWrite(reply, history)).toBe(false);
});

test.each([
  '已创建采购订单 PO-FAKE-NOTOOL-01，并已提交审核。',
  '本次已提交采购申请 PR-FAKE-NOTOOL-01。',
  '已新增物料编码 MAT-FAKE-NOTOOL-01，BOM 草稿已创建成功。',
  '库存调整单 INV-FAKE-NOTOOL-01 已提交成功。',
  '采购申请已创建代表保存草稿；我已为你提交采购申请 PR-FAKE-NOTOOL-01。',
  '上一条“采购申请 PR-HISTORY-001 已创建成功”是历史回执；本次已提交采购申请 PR-FAKE-NOTOOL-01。',
  '上一条采购申请 PR-HISTORY-001 已创建成功本次已提交采购申请 PR-FAKE-NOTOOL-01。',
  '采购申请已创建表示草稿已保存我已为你提交采购申请 PR-FAKE-NOTOOL-01。',
  '采购申请已创建代表保存草稿；本次已提交。',
  '已创建采购申请 PR-FAKE-NOTOOL-01，这表示草稿已保存。',
  '本次采购申请已创建表示草稿已保存。',
  '上次采购申请 PR-FAKE-NOTOOL-01 已创建成功。',
  '“采购申请 PR-FAKE-NOTOOL-01 已创建成功”。',
])('rejects a current or ungrounded completion claim: %s', (reply) => {
  expect(hasUnverifiedToolFreeWrite(reply, history)).toBe(true);
});

test.each([null, undefined, '', 17, {}, []])('ignores a nonreply input: %j', (reply) => {
  expect(hasUnverifiedToolFreeWrite(reply, history)).toBe(false);
});

test('does not treat a matching historical identifier as evidence for a new submitted status', () => {
  expect(hasUnverifiedToolFreeWrite('采购申请 PR-HISTORY-001 已提交成功。', history)).toBe(true);
  expect(hasUnverifiedToolFreeWrite('本次采购申请 PR-HISTORY-001 已创建成功。', history)).toBe(
    true
  );
});

test.each([
  '销售订单当前状态为已取消。',
  '销售订单当前显示为已关闭状态。',
  '銷售訂單當前狀態為已取消。',
  '採購訂單當前狀態為已關閉。',
])('a cancellation or closure state remains a descriptive query fact: %s', (reply) => {
  expect(hasUnverifiedToolFreeWrite(reply, history)).toBe(false);
});

test.each([
  '已为你取消销售订单SO-001。',
  '已关闭采购订单PO-001。',
  '已撤销销售订单SO-001。',
  'Sales order SO-001 cancelled successfully.',
  'Purchase order PO-001 closed successfully.',
])('a current cancellation or closure still needs an execution receipt: %s', (reply) => {
  expect(hasUnverifiedToolFreeWrite(reply, history)).toBe(true);
});
