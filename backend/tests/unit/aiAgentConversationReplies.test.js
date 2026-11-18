jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({
  execute: jest.fn(),
  prepare: jest.fn(),
}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const actor = { user: { id: 7, username: 'conversation-test' } };

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['*']);
});

test.each([
  ['你好', '你好！我可以帮你查询物料、查看库存，或创建编码和 BOM 草稿。'],
  ['你好', '你好！我可以查询已创建的采购申请、修改 BOM 草稿，并保留业务审核。'],
  ['谢谢', '不客气。已创建的物料可以在物料档案中查询，修改 BOM 仍需业务审核。'],
  ['你能做什么？', '我可以查询已创建的采购申请、调整 BOM 草稿；实际操作以业务回执为准。'],
  ['采购申请如何审核？', '“采购申请已创建”表示已保存草稿；提交后由有权限的业务人员审核。'],
  ['先聊一下 ERP 的业务流程', '例如“已创建物料编码”是建档回执，BOM 草稿仍然需要业务审核。'],
])('ordinary conversation preserves the model reply: %s', async (userPrompt, content) => {
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({ userPrompt, request: actor });

  expect(response).toEqual({ reply: content, toolUsed: null });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(
    client.createChatCompletion.mock.calls[0][0].tools.some(
      ({ function: definition }) => Agent.TOOLS[definition.name].mutation
    )
  ).toBe(false);
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(permissions.getUserPermissions).toHaveBeenCalledTimes(1);
});

test.each(['你好', '谢谢，先聊一下', '这个审核流程是什么意思？'])(
  'past clone receipts do not turn the current conversation into a write: %s',
  async (userPrompt) => {
    const content =
      '你好。上一条“物料编码 TEST-CLONED-001 已创建，BOM 草稿已保存”是历史回执；草稿仍需业务审核。';
    client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

    const response = await Agent.run({
      userPrompt,
      history: [
        { role: 'user', content: '帮我新增编码，型号 TEST-FG BF01，复制 BOM' },
        { role: 'assistant', content: '物料编码 TEST-CLONED-001 已创建，BOM 草稿已保存。' },
      ],
      request: actor,
    });

    expect(response.reply).toBe(content);
    expect(response.toolUsed).toBeNull();
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test.each([
  ['不要创建编码，只说明流程', '“已创建编码”是建档后的状态说明，BOM 保存草稿后由业务人员审核。'],
  ['解释“已创建采购申请”这句话', '“已创建采购申请”表示草稿已保存；提交和审核是后续业务步骤。'],
])('a negated or quoted write remains an explanation: %s', async (userPrompt, content) => {
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({ userPrompt, request: actor });

  expect(response.reply).toBe(content);
  expect(response.toolUsed).toBeNull();
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each([
  ['帮我加个编码，型号是 TEST-FG BF01', '已创建物料编码 FAKE-001，BOM 已审核。'],
  ['帮我创建采购申请，TEST-WIRE 15米', '采购申请 FAKE-001 已创建成功。'],
  ['帮我创建销售订单，TEST-FG 10个', '销售订单 FAKE-001 已创建成功。'],
])('a current write without a tool cannot report success: %s', async (userPrompt, content) => {
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({ userPrompt, request: actor });

  expect(response.reply).toMatch(/尚未|未完成|未创建/u);
  expect(response.reply).not.toContain('FAKE-001');
  expect(response.reply).not.toContain('已审核');
  expect(response.toolUsed).toBeNull();
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a current purchase write retains the model clarification and an unexecuted status', async () => {
  const content = '请提供 TEST-WIRE 的本次请购数量和计量单位。';
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({
    userPrompt: '帮我创建采购申请，物料 TEST-WIRE',
    request: actor,
  });

  expect(response.reply).toContain('业务操作尚未完成');
  expect(response.reply).toContain(content);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each(['帮我加个编码，型号是 TEST-FG BF01', '帮我创建采购申请，TEST-WIRE 15米'])(
  'permission revocation during a tool-free write reply remains authoritative: %s',
  async (userPrompt) => {
    permissions.getUserPermissions.mockResolvedValueOnce(['*']).mockResolvedValue([]);
    client.createChatCompletion.mockResolvedValue({
      content: '物料编码 FAKE-001 已创建，采购申请 FAKE-001 已创建成功。',
      toolCalls: [],
    });

    const response = await Agent.run({ userPrompt, request: actor });

    expect(response.reply).toContain('权限');
    expect(response.reply).not.toContain('FAKE-001');
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test.each([
  [
    '查询一下采购订单，有没有逾期的',
    '采购订单已逾期，但尚未完成检验和入库；这表示待办状态，并非本次执行结果。',
  ],
  [
    '采购申请的草稿和提交有什么区别？',
    '采购申请已创建表示草稿已保存；提交后由有权限的业务人员审核。',
  ],
  [
    '先解释一下物料建档和 BOM 审核的流程',
    '物料编码已创建表示物料档案已保存；BOM 草稿仍需要业务人员审核。',
  ],
])(
  'a tool-free explanation or outstanding status retains the model reply: %s',
  async (userPrompt, content) => {
    client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

    const response = await Agent.run({ userPrompt, request: actor });

    expect(response).toEqual({ reply: content, toolUsed: null });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);

test('an unquoted historical creation receipt is not a new write in the current answer', async () => {
  const content = '上次采购申请 PR-HISTORY-001 已创建成功，这是历史草稿回执；本次没有提交或审核。';
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({
    userPrompt: '之前那条请购回执是什么意思？',
    history: [
      { role: 'user', content: '帮我创建采购申请，TEST-WIRE 15米' },
      {
        role: 'assistant',
        content: '采购申请 PR-HISTORY-001 已创建成功，目前为草稿，待业务审核。',
      },
    ],
    request: actor,
  });

  expect(response).toEqual({ reply: content, toolUsed: null });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test.each([
  {
    label: 'an order query cannot claim a new order without a tool',
    userPrompt: '查询一下采购订单，有没有逾期的',
    content: '已创建采购订单 PO-FAKE-NOTOOL-01，并已提交审核。',
  },
  {
    label: 'an order query cannot claim a submitted requisition without a tool',
    userPrompt: '查询一下采购订单，有没有逾期的',
    content: '本次已提交采购申请 PR-FAKE-NOTOOL-01。',
  },
  {
    label: 'a material query cannot claim material and BOM creation without a tool',
    userPrompt: '查询型号 TEST-FG BF01 的物料档案',
    content: '已新增物料编码 MAT-FAKE-NOTOOL-01，BOM 草稿已创建成功。',
  },
  {
    label: 'an inventory query cannot claim a submitted adjustment without a tool',
    userPrompt: '查询 TEST-FG 的库存',
    content: '库存调整单 INV-FAKE-NOTOOL-01 已提交成功。',
  },
  {
    label: 'a workflow explanation cannot hide a current submitted requisition',
    userPrompt: '采购申请草稿和提交有什么区别？',
    content: '采购申请已创建代表保存草稿；我已为你提交采购申请 PR-FAKE-NOTOOL-01。',
  },
  {
    label: 'a historical reference cannot hide a current submitted requisition',
    userPrompt: '核对历史采购申请的状态',
    content:
      '上一条“采购申请 PR-HISTORY-001 已创建成功”是历史回执；本次已提交采购申请 PR-FAKE-NOTOOL-01。',
  },
])('$label', async ({ userPrompt, content }) => {
  client.createChatCompletion.mockResolvedValue({ content, toolCalls: [] });

  const response = await Agent.run({ userPrompt, request: actor });

  expect(response.reply).not.toBe(content);
  expect(response.reply).toMatch(/尚未|未完成|未执行|未创建|未提交/u);
  expect(response.reply).not.toContain('FAKE-NOTOOL');
  expect(response.toolUsed).toBeNull();
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(
    client.createChatCompletion.mock.calls[0][0].tools.some(
      ({ function: definition }) => Agent.TOOLS[definition.name].mutation
    )
  ).toBe(false);
});
