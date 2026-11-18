jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), execute: jest.fn() } }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/system/AuditLogService', () => ({ log: jest.fn() }));
jest.mock('../../src/services/ai/UnifiedAIClient', () => ({ createChatCompletion: jest.fn() }));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({
  execute: jest.fn(),
  prepare: jest.fn(),
}));
jest.mock('../../src/services/ai/AIMaterialCreationRouter', () => ({
  resolveMaterialCreationRoute: async (name, args) => ({ name, args }),
  markTrustedCloneContinuation() {},
}));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (value) => value),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const materials = require('../../src/controllers/common/basedata/materialController');
const {
  deriveCloneCandidateContinuation,
} = require('../../src/services/ai/aiCloneCandidateContinuation');
const referenceCode = '100801033';
const newSpecs = 'K25-17W 440VAC';
const prompt = `帮我加个编码，型号是${newSpecs}`;
const request = { user: { id: 7, username: 'reference-continuation-test' } };
const planning = (...toolCalls) => ({ content: '', toolCalls });
const call = (name, args) => ({
  id: name,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const history = (originalPrompt = prompt) => [
  { role: 'user', content: originalPrompt },
  { role: 'assistant', content: '存在两个参考候选，请提供参考编码' },
];
const continuation = (originalPrompt = prompt) => {
  const common = {
    userId: 7,
    generation: 1,
    clientMessageId: '11111111-1111-4111-8111-000000000001',
    requestState: 'completed',
    failed: false,
    pending: false,
    imported: false,
    restricted: false,
  };
  return deriveCloneCandidateContinuation(
    referenceCode,
    [
      { ...common, id: 1, role: 'user', content: originalPrompt },
      {
        ...common,
        id: 2,
        role: 'assistant',
        content: '请选择参考编码',
        toolUsed: 'clone_material_and_bom',
        toolArgs: { newSpecs },
        toolResult: {
          success: false,
          code: 'AMBIGUOUS_MATERIAL',
          transactionCommitted: false,
          candidates: [
            { id: 202, code: referenceCode, specs: 'K25-17W 220VAC' },
            { id: 203, code: '100801034', specs: 'K25-17W 380VAC' },
          ],
        },
      },
    ],
    { userId: 7, generation: 1 }
  );
};
const receipt = () => ({
  success: true,
  executed: true,
  transactionCommitted: true,
  type: 'material_cloned',
  operationId: '11111111-1111-4111-8111-000000000900',
  message: '物料编码与BOM草稿已创建，请审核后生效',
  targetRoute: '/basedata/boms',
  data: {
    newMaterial: { id: 17445, code: 'TEST-NEW-001', name: '指示灯', specs: newSpecs },
    sourceMaterial: { id: 202, code: referenceCode, specs: 'K25-17W 220VAC' },
    bomId: 5137,
    sourceBomId: 65,
    bomCloned: true,
    detailsCount: 17,
    version: 'V1',
    status: 'draft',
    approvalStatus: 'unapproved',
  },
});
const summary = {
  content: `已参照${referenceCode}创建新编码TEST-NEW-001（${newSpecs}），BOM5137保存为待审核草稿。`,
  toolCalls: [],
};
const run = (originalPrompt = prompt, extra = {}) =>
  Agent.run({
    userPrompt: referenceCode,
    history: history(originalPrompt),
    request,
    cloneCandidateContinuation: continuation(originalPrompt),
    ...extra,
  });

beforeEach(() => {
  jest.resetAllMocks();
  require('../../src/config/db').pool.query.mockResolvedValue([[]]);
  permissions.getUserPermissions.mockResolvedValue(['*']);
  mutations.prepare.mockResolvedValue(receipt());
  materials.getAllMaterials.mockImplementation(async (_req, res) => {
    res.json({
      success: true,
      data: [{ id: 202, code: referenceCode, specs: 'K25-17W 220VAC' }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    });
  });
});

test('a selected reference is planned by the model, written once and summarized from the draft receipt', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      planning(
        call('clone_material_and_bom', {
          newSpecs: 'K25-17W 220VAC',
          sourceProductKeyword: '100801034',
          newCode: 'FAKE-CODE',
          customQuantity: 9,
        })
      )
    )
    .mockResolvedValueOnce(summary);
  const response = await run();
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toEqual({
    newSpecs,
    sourceProductKeyword: referenceCode,
  });
  const options = client.createChatCompletion.mock.calls[0][0];
  expect(options.messages.at(-1)).toEqual({ role: 'user', content: referenceCode });
  expect(
    options.messages.some(
      (message) =>
        message.role === 'system' &&
        message.content.includes('最近未完成新增任务') &&
        message.content.includes(newSpecs)
    )
  ).toBe(true);
  expect(
    options.tools
      .filter(({ function: tool }) => Agent.TOOLS[tool.name].mutation)
      .map(({ function: tool }) => tool.name)
  ).toEqual(['clone_material_and_bom']);
  expect(client.createChatCompletion.mock.calls.at(-1)[0].serviceName).toBe('ERP Agent summary');
  expect(response.reply).toBe(summary.content);
  expect(response.toolResult.data.approvalStatus).toBe('unapproved');
});

test('reference clarification keeps the original user-specified new code and name', async () => {
  const originalPrompt = `${prompt}，指定编码：000801108001，物料名称：新指示灯A`;
  client.createChatCompletion
    .mockResolvedValueOnce(
      planning(call('clone_material_and_bom', { newSpecs, sourceProductKeyword: referenceCode }))
    )
    .mockResolvedValueOnce(summary);
  await run(originalPrompt);
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    newSpecs,
    sourceProductKeyword: referenceCode,
    newCode: '000801108001',
    newName: '新指示灯A',
  });
});

test('reference clarification preserves the original explicit component quantity', async () => {
  const originalPrompt = `${prompt}，BOM里编码200301217的单台用量为2`;
  client.createChatCompletion
    .mockResolvedValueOnce(
      planning(call('clone_material_and_bom', { newSpecs, sourceProductKeyword: referenceCode }))
    )
    .mockResolvedValueOnce(summary);
  await run(originalPrompt);
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    newSpecs,
    sourceProductKeyword: referenceCode,
    customMaterialKeyword: '200301217',
    customQuantity: 2,
  });
});

test('a reference read is followed by another real model plan before a clone executes', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planning(call('query_materials', { keyword: referenceCode })))
    .mockResolvedValueOnce(
      planning(call('clone_material_and_bom', { newSpecs, sourceProductKeyword: referenceCode }))
    )
    .mockResolvedValueOnce(summary);
  const response = await run();
  expect(client.createChatCompletion.mock.calls.map(([options]) => options.serviceName)).toEqual([
    'ERP Agent',
    'ERP Agent material creation',
    'ERP Agent summary',
  ]);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(response.reply).toContain('TEST-NEW-001');
});

test('a model without a tool plan cannot turn the candidate selection into local fallback creation', async () => {
  client.createChatCompletion.mockResolvedValue({ content: '已创建编码FAKE-CODE', toolCalls: [] });
  const response = await run();
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/未完成|尚未|未创建/u);
  expect(response.reply).not.toContain('FAKE-CODE');
});

test('a serialized or client-forged continuation does not provide any mutation tools', async () => {
  client.createChatCompletion.mockResolvedValue({ content: '查询该参考物料。', toolCalls: [] });
  await run(prompt, { cloneCandidateContinuation: { ...continuation() } });
  expect(
    client.createChatCompletion.mock.calls[0][0].tools.some(
      ({ function: tool }) => Agent.TOOLS[tool.name].mutation
    )
  ).toBe(false);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('an ordinary bare code without the trusted unresolved task remains read-only', async () => {
  client.createChatCompletion.mockResolvedValue({ content: '这是物料查询。', toolCalls: [] });
  await run(prompt, { cloneCandidateContinuation: null });
  expect(
    client.createChatCompletion.mock.calls[0][0].tools.some(
      ({ function: tool }) => Agent.TOOLS[tool.name].mutation
    )
  ).toBe(false);
  expect(mutations.prepare).not.toHaveBeenCalled();
});

test('a fresh permission revocation prevents execution after the model chooses the clone tool', async () => {
  permissions.getUserPermissions.mockResolvedValueOnce(['*']).mockResolvedValue([]);
  client.createChatCompletion
    .mockResolvedValueOnce(
      planning(call('clone_material_and_bom', { newSpecs, sourceProductKeyword: referenceCode }))
    )
    .mockResolvedValueOnce({ content: '权限已变化。', toolCalls: [] });
  const response = await run();
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/权限|未完成/u);
});
