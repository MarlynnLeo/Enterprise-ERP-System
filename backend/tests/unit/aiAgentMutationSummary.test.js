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
jest.mock('../../src/services/ai/AIMaterialCreationRouter', () => ({
  resolveMaterialCreationRoute: async (name, args) => ({ name, args }),
  markTrustedCloneContinuation() {},
}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));

const { EventEmitter } = require('node:events');
const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const { logger } = require('../../src/utils/logger');
const actor = { user: { id: 7, username: 'summary-test' } };
const prompt = '帮我加个编码，型号是 hrf-hd62yb2w';
const call = (name, args = {}, id = name) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const cloneCall = () => call('clone_material_and_bom', { newSpecs: 'hrf-hd62yb2w' });
const selected = (...toolCalls) => ({ content: '', toolCalls });
const receipt = () => ({
  success: true,
  executed: true,
  type: 'material_cloned',
  operationId: '11111111-1111-4111-8111-111111111111',
  requiresUserAction: true,
  message: '物料编码与BOM草稿已创建，请审核后生效',
  targetRoute: '/basedata/boms',
  data: {
    newMaterial: { id: 17430, code: '105224368', name: '脚踏开关', specs: 'hrf-hd62yb2w' },
    sourceMaterial: { id: 16000, code: '105224001', name: '脚踏开关', specs: 'HRF-HD62YB2' },
    referenceMother: { code: '105224001', specs: 'HRF-HD62YB2', autoMatched: true },
    sourceBomId: 4642,
    bomId: 5124,
    version: 'V1.1',
    bomCloned: true,
    detailsCount: 45,
    status: 'draft',
    approvalStatus: 'unapproved',
    items: [{ materialCode: 'TEST-WIRE', quantity: 0.24, baseQuantity: 1, unit: '米' }],
  },
});
const natural =
  '已参照母件 105224001 创建新编码 105224368（hrf-hd62yb2w），并复制完整 BOM 草稿。新 BOM 编号 5124，仍未审核，请按业务流程审核后生效。';
const drain = async () => {
  for (let index = 0; index < 30; index++) await Promise.resolve();
};

beforeEach(() => {
  jest.resetAllMocks();
  require('../../src/config/db').pool.query.mockResolvedValue([[]]);
  permissions.getUserPermissions.mockResolvedValue(['*']);
  mutations.prepare.mockResolvedValue(receipt());
});

afterEach(() => jest.useRealTimers());

test('a direct committed clone follows model planning, one write and a tool-free natural summary', async () => {
  const events = [];
  client.createChatCompletion
    .mockImplementationOnce(async () => {
      events.push('model-plan');
      return selected(cloneCall());
    })
    .mockImplementationOnce(async () => {
      events.push('model-summary');
      return { content: natural, toolCalls: [] };
    });
  mutations.prepare.mockImplementation(async () => {
    events.push('write');
    return receipt();
  });

  const response = await Agent.run({
    userPrompt: prompt,
    request: actor,
    requestId: 'test-request',
  });

  expect(events).toEqual(['model-plan', 'write', 'model-summary']);
  expect(response.reply).toBe(natural);
  expect(response.toolResult).toEqual(receipt());
  expect(response.toolUsed).toBe('clone_material_and_bom');
  const [planning, summary] = client.createChatCompletion.mock.calls.map(([options]) => options);
  expect(summary.serviceName).toBe('ERP Agent summary');
  expect(summary).not.toHaveProperty('tools');
  expect(summary.requestId).toBe(planning.requestId);
  expect(summary.deadline).toBe(planning.deadline);
  expect(summary.signal).toBe(planning.signal);
  expect(summary.messages.filter(({ role }) => role === 'tool')).toEqual([
    expect.objectContaining({ content: JSON.stringify(receipt()) }),
  ]);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
});

test('a model summary that changes the executed 4M target to 10M falls back without repeating the write', async () => {
  const actual = receipt();
  actual.data.newMaterial.specs = 'HRF-HD62YB2-4M YYW';
  mutations.prepare.mockResolvedValue(actual);
  client.createChatCompletion
    .mockResolvedValueOnce(
      selected(call('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2-4M YYW' }))
    )
    .mockResolvedValueOnce({
      content:
        '新编码 105224368 已创建，规格型号为 HRF-HD62YB2-10M YYW，新 BOM 编号 5124 是未审核草稿。',
      toolCalls: [],
    });

  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 HRF-HD62YB2-4M YYW',
    request: actor,
  });

  expect(response.reply).toBe(
    Agent.renderBusinessResultFallback([{ tool: 'clone_material_and_bom', result: actual }])
  );
  expect(response.toolResult.data.newMaterial.specs).toBe('HRF-HD62YB2-4M YYW');
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
});

test('read-then-clone planning also reaches a natural summary without repeating the write', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(selected(call('query_materials', { keyword: '105224001' })))
    .mockResolvedValueOnce(selected(cloneCall()))
    .mockResolvedValueOnce({ content: natural, toolCalls: [] });
  const read = { success: true, data: [{ code: '105224001', specs: 'HRF-HD62YB2' }] };
  const spy = jest.spyOn(Agent, 'executeTool').mockResolvedValueOnce(read);
  try {
    const response = await Agent.run({
      userPrompt: '先查询参考编码 105224001，再帮我加个编码，型号是 hrf-hd62yb2w',
      request: actor,
    });

    expect(response.reply).toBe(natural);
    expect(response.toolResult[1].result).toEqual(receipt());
    expect(client.createChatCompletion).toHaveBeenCalledTimes(3);
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
    const [planning, continuation, summary] = client.createChatCompletion.mock.calls.map(
      ([options]) => options
    );
    expect(summary).not.toHaveProperty('tools');
    expect(summary.deadline).toBe(planning.deadline);
    expect(summary.signal).toBe(continuation.signal);
    expect(summary.messages.filter(({ role }) => role === 'tool')).toHaveLength(2);
  } finally {
    spy.mockRestore();
  }
});

test.each(['ETIMEDOUT', 'AI_SERVICE_UNAVAILABLE', 'AI_INVALID_RESPONSE'])(
  'a summary error %s returns the original committed receipt and never retries the write',
  async (code) => {
    client.createChatCompletion
      .mockResolvedValueOnce(selected(cloneCall()))
      .mockRejectedValueOnce(Object.assign(new Error('synthetic summary failure'), { code }));

    const response = await Agent.run({ userPrompt: prompt, request: actor });

    expect(response.toolResult).toEqual(receipt());
    expect(response.reply).toBe(
      Agent.renderBusinessResultFallback([{ tool: 'clone_material_and_bom', result: receipt() }])
    );
    expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
  }
);

test.each([
  ['', []],
  [null, []],
  ['已处理。<|DSML|invoke name="clone_material_and_bom">协议</|DSML|invoke>', []],
  ['<tool_call>{"name":"clone_material_and_bom"}</tool_call>', []],
  ['{"tool":"clone_material_and_bom","args":{"newSpecs":"OTHER"}}', []],
  [natural, [cloneCall()]],
  ['已创建新编码 FAKE-999，BOM 草稿待审核。', []],
  ['已创建新编码 105224368，新 BOM 编号 99999，尚未审核。', []],
  ['新编码 105224368 和新 BOM 5124 已审核生效，可以直接投产。', []],
])(
  'invalid or conflicting summary %s falls back to the committed facts',
  async (content, toolCalls) => {
    client.createChatCompletion
      .mockResolvedValueOnce(selected(cloneCall()))
      .mockResolvedValueOnce({ content, toolCalls });

    const response = await Agent.run({ userPrompt: prompt, request: actor });

    expect(response.toolResult).toEqual(receipt());
    expect(response.reply).toBe(
      Agent.renderBusinessResultFallback([{ tool: 'clone_material_and_bom', result: receipt() }])
    );
    expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
  }
);

test('source approval and historical receipts do not invalidate an accurate new draft summary', async () => {
  const content =
    '来源母件 105224001 的 BOM 已审核，历史 BOM 编号 4642 已审核。新编码 105224368 已创建，新 BOM 编号 5124 已保存为未审核草稿。';
  client.createChatCompletion
    .mockResolvedValueOnce(selected(cloneCall()))
    .mockResolvedValueOnce({ content, toolCalls: [] });

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.reply).toBe(content);
  expect(response.toolResult.data.approvalStatus).toBe('unapproved');
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
});

test.each([
  { success: false, executed: false, code: 'VALIDATION_ERROR', message: '数量校验失败' },
  { success: true, executed: false, type: 'mutation_preview', message: '预览尚未执行' },
  { success: false, executed: false, transactionCommitted: null, message: '提交结果待核对' },
])('an uncommitted outcome is shown directly without a success summary: %j', async (outcome) => {
  const result = { ...outcome, operationId: receipt().operationId };
  mutations.prepare.mockResolvedValue(result);
  client.createChatCompletion.mockResolvedValueOnce(selected(cloneCall()));

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult).toEqual(result);
  expect(response.reply).toContain(result.message);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
});

test('a summary logging failure cannot hide the already committed result', async () => {
  logger.warn.mockImplementation(() => {
    throw new Error('synthetic logging failure');
  });
  client.createChatCompletion
    .mockResolvedValueOnce(selected(cloneCall()))
    .mockRejectedValueOnce(new Error('synthetic summary failure'));

  const response = await Agent.run({ userPrompt: prompt, request: actor });

  expect(response.toolResult).toEqual(receipt());
  expect(response.reply).toContain('105224368');
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
});

test('deadline expiry during the summary preserves the committed result and operation ID', async () => {
  jest.useFakeTimers({ now: 1000 });
  client.createChatCompletion.mockResolvedValueOnce(selected(cloneCall())).mockImplementationOnce(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })
  );
  const observed = Agent.run({ userPrompt: prompt, request: actor });
  await drain();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);

  await jest.advanceTimersByTimeAsync(100000);
  const response = await observed;

  expect(response.toolResult).toEqual(receipt());
  expect(response.reply).toContain('105224368');
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(jest.getTimerCount()).toBe(0);
});

test('disconnecting during summary returns committed facts and removes event handlers', async () => {
  const request = new EventEmitter();
  request.user = actor.user;
  request.res = new EventEmitter();
  request.res.writableEnded = false;
  client.createChatCompletion.mockResolvedValueOnce(selected(cloneCall())).mockImplementationOnce(
    ({ signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      })
  );
  const observed = Agent.run({ userPrompt: prompt, request });
  await drain();
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);

  request.res.emit('close');
  const response = await observed;

  expect(response.toolResult).toEqual(receipt());
  expect(response.reply).toContain('105224368');
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(request.listenerCount('aborted')).toBe(0);
  expect(request.res.listenerCount('close')).toBe(0);
});
