// Real Agent orchestration is exercised against isolated controllers and the
// durable mutation boundary. No runtime settings or business database are used.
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
  resolveMaterialCreationRoute: jest.fn(),
  markTrustedCloneContinuation() {},
}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const materials = require('../../src/controllers/common/basedata/materialController');
const routing = require('../../src/services/ai/AIMaterialCreationRouter');
const scope = require('../../src/services/DataScopeService');
const MODEL = 'HRF-HD6P2YBW-RW-0M DH';
const prompt = `帮我加个编码 ${MODEL}`;
const request = { user: { id: 7, username: '新增编排测试员' } };
const read = (keyword = 'HRF-HD6P2YBW', id = 'material-query') => ({
  id,
  type: 'function',
  function: { name: 'query_materials', arguments: JSON.stringify({ keyword }) },
});
const planned = (...toolCalls) => ({ content: '', toolCalls });
const entries = (response) =>
  Array.isArray(response.toolResult)
    ? response.toolResult
    : response.toolResult
      ? [{ tool: response.toolUsed, args: response.toolArgs, result: response.toolResult }]
      : [];
const candidates = [
  { code: 'REF-BASE', name: '脚踏开关', specs: 'HRF-HD6P2YBW' },
  { code: 'REF-ZERO', name: '脚踏开关', specs: 'HRF-HD6P2YBW-RW-0M' },
];

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue(['*']);
  routing.resolveMaterialCreationRoute.mockImplementation(async (name, args) => ({ name, args }));
  scope.attachRequestScope.mockImplementation(async (context) => {
    context.authzScope = { type: 1 };
  });
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
  materials.getAllMaterials.mockImplementation(async (_req, res) => {
    res.json({
      success: true,
      data: candidates,
      pagination: { total: 2, page: 1, pageSize: 8 },
    });
  });
  mutations.prepare.mockImplementation(async (name, args) => ({
    success: true,
    executed: true,
    transactionCommitted: true,
    operationId: 'bare-material-operation-1',
    type: name === 'create_material' ? 'material_created' : 'material_cloned',
    data: {
      newMaterial: {
        code: 'TEST-DATABASE-001',
        name: '脚踏开关',
        specs: args.newSpecs || args.specs,
      },
      ...(name === 'create_material'
        ? { status: 1, bomCloned: false }
        : {
            status: 'draft',
            approvalStatus: 'unapproved',
            bomId: 701,
            version: 'V1',
            bomCloned: true,
          }),
    },
    message: name === 'create_material' ? '物料档案已创建' : '物料编码与BOM草稿已创建',
  }));
});

test.each(['', '   ', '&#x20;', '&#32;', '&nbsp;'])(
  'empty target lookup, two references and text-only planning recover the complete bare model with suffix %s',
  async (suffix) => {
    materials.getAllMaterials.mockImplementationOnce(async (_req, res) => {
      res.json({ success: true, data: [], pagination: { total: 0, page: 1, pageSize: 8 } });
    });
    client.createChatCompletion
      .mockResolvedValueOnce(planned(read(MODEL, 'exact-target')))
      .mockResolvedValueOnce(planned(read('HRF-HD6P2YBW', 'reference-series')))
      .mockResolvedValueOnce({ content: '已查到两条参考资料。', toolCalls: [] })
      .mockRejectedValueOnce(new Error('合成总结故障'));

    const response = await Agent.run({ userPrompt: prompt + suffix, request });

    expect(mutations.prepare).toHaveBeenCalledTimes(1);
    expect(mutations.prepare.mock.calls[0][0]).toBe('clone_material_and_bom');
    expect(mutations.prepare.mock.calls[0][1]).toEqual({ newSpecs: MODEL });
    expect(mutations.prepare.mock.calls[0][2]).toMatchObject({
      user: { id: 7 },
      authzScope: { type: 1 },
      req: { userPrompt: (prompt + suffix).trim(), requestId: expect.any(String) },
    });
    expect(entries(response)).toHaveLength(3);
    expect(entries(response).at(-1)).toMatchObject({
      tool: 'clone_material_and_bom',
      args: { newSpecs: MODEL },
      result: { executed: true, operationId: 'bare-material-operation-1' },
    });
    expect(response.reply).toContain('TEST-DATABASE-001');
    expect(response.reply).toContain(MODEL);
    expect(response.reply).not.toMatch(/物料查询|未找到匹配物料|查到.*条|尚未完成|请重试/u);
    const [first, second, third] = client.createChatCompletion.mock.calls.map(
      ([options]) => options
    );
    expect(second.tools.some(({ function: tool }) => tool.name === 'query_materials')).toBe(true);
    expect(second.deadline).toBe(first.deadline);
    expect(third.signal).toBe(first.signal);
    expect(third.messages.filter(({ role }) => role === 'tool')).toHaveLength(2);
    expect(second.messages.some(({ content }) => content?.includes(MODEL))).toBe(true);
  }
);

test('repeated query-only model plans are bounded and never choose the first approximate reference', async () => {
  client.createChatCompletion.mockImplementation(async (options) =>
    options.serviceName === 'ERP Agent summary'
      ? { content: '', toolCalls: [] }
      : planned(read('HRF-HD6P2YBW', `query-${client.createChatCompletion.mock.calls.length}`))
  );

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(client.createChatCompletion).toHaveBeenCalledTimes(4);
  expect(materials.getAllMaterials).toHaveBeenCalledTimes(3);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toEqual({ newSpecs: MODEL });
  expect(response.reply).toContain('TEST-DATABASE-001');
  expect(entries(response).filter(({ result }) => result.executed === true)).toHaveLength(1);
});

test('a completed read reserves enough request time for the normal creation transaction', async () => {
  let clock;
  client.createChatCompletion
    .mockImplementationOnce(async (options) => {
      clock = jest.spyOn(Date, 'now').mockReturnValue(options.deadline - 5400);
      return planned(read());
    })
    .mockResolvedValue({ content: '', toolCalls: [] });

  try {
    const response = await Agent.run({ userPrompt: prompt, request });
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
    expect(mutations.prepare.mock.calls[0][1]).toEqual({ newSpecs: MODEL });
    expect(
      client.createChatCompletion.mock.calls.some(
        ([options]) => options.serviceName === 'ERP Agent material creation'
      )
    ).toBe(false);
    expect(response.reply).toContain('TEST-DATABASE-001');
  } finally {
    clock?.mockRestore();
  }
});

test('continuation timeout and retries leave the shared deadline available for the writer', async () => {
  let clock;
  client.createChatCompletion
    .mockImplementationOnce(async (options) => {
      clock = jest.spyOn(Date, 'now').mockReturnValue(options.deadline - 20000);
      return planned(read());
    })
    .mockResolvedValue({ content: '', toolCalls: [] });

  try {
    await Agent.run({ userPrompt: prompt, request });
    const first = client.createChatCompletion.mock.calls[0][0];
    const continuation = client.createChatCompletion.mock.calls[1][0];
    expect(continuation.serviceName).toBe('ERP Agent material creation');
    expect(continuation.deadline).toBe(first.deadline);
    expect(continuation.timeoutMs).toBeLessThanOrEqual(15000);
    expect(continuation.retries).toBe(0);
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
  } finally {
    clock?.mockRestore();
  }
});

test('a later model write cannot replace DH, 0M, the user reference or a user-specified code', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockResolvedValueOnce(
      planned({
        id: 'model-write',
        type: 'function',
        function: {
          name: 'clone_material_and_bom',
          arguments: JSON.stringify({
            newSpecs: 'HRF-HD6P2YBW-RW-10M',
            newCode: 'MODEL-FAKE',
            sourceProductKeyword: 'REF-BASE',
            materialSourceType: 'external',
            customQuantity: 10,
          }),
        },
      })
    )
    .mockResolvedValueOnce({ content: '', toolCalls: [] });

  const response = await Agent.run({
    userPrompt: `${prompt}，参考编码 REF-ZERO，指定编码 CUSTOM-001`,
    request,
  });

  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toEqual({
    newSpecs: MODEL,
    newCode: 'CUSTOM-001',
    sourceProductKeyword: 'REF-ZERO',
  });
  expect(entries(response).at(-1).args).toEqual(mutations.prepare.mock.calls[0][1]);
});

test('recovery uses the unified archive route without inventing external or a target code', async () => {
  routing.resolveMaterialCreationRoute.mockImplementation(async (_name, args) => ({
    name: 'create_material',
    args: { specs: args.newSpecs || args.specs },
  }));
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockResolvedValueOnce({ content: '已完成物料查询。', toolCalls: [] })
    .mockResolvedValueOnce({ content: '', toolCalls: [] });

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(routing.resolveMaterialCreationRoute).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][0]).toBe('create_material');
  expect(mutations.prepare.mock.calls[0][1]).toEqual({ specs: MODEL });
  expect(mutations.prepare.mock.calls[0][2]).not.toHaveProperty('requirePurchasedCreation');
  expect(entries(response).at(-1).tool).toBe('create_material');
  expect(entries(response).at(-1).result.data.bomCloned).toBe(false);
});

test('a missing or ambiguous business reference remains an actionable failed receipt and is not retried', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockResolvedValueOnce({ content: '已查到参考。', toolCalls: [] });
  mutations.prepare.mockRejectedValue(
    Object.assign(new Error('同系列参考存在同等候选，请提供参考物料编码'), {
      code: 'AMBIGUOUS_MATERIAL',
      statusCode: 409,
      transactionCommitted: false,
      extra: { candidates },
    })
  );

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(response.reply).toContain('同系列参考存在同等候选');
  expect(response.reply).not.toContain('请重试新增');
  expect(entries(response).at(-1).result).toMatchObject({
    success: false,
    code: 'AMBIGUOUS_MATERIAL',
    transactionCommitted: false,
    candidates,
  });
});

test('an unknown durable commit is returned for recovery without a second creation attempt', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockResolvedValueOnce({ content: '物料查询完成。', toolCalls: [] });
  mutations.prepare.mockResolvedValue({
    success: false,
    executed: false,
    operationId: 'pending-bare-material-operation',
    transactionCommitted: null,
    message: '提交结果尚未确认，请核对原操作结果',
  });

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(entries(response).at(-1).result.operationId).toBe('pending-bare-material-operation');
  expect(response.reply).toContain('核对原操作结果');
});

test('permission revocation during text-only continuation prevents a deterministic write', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockImplementationOnce(async () => {
      permissions.getUserPermissions.mockResolvedValue(['basedata:materials:view']);
      return { content: '查询已完成。', toolCalls: [] };
    });

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/权限|无权/u);
  expect(entries(response).at(-1).result.code).toBe('FORBIDDEN');
});

test('a failed material read stops continuation before any automatic mutation', async () => {
  materials.getAllMaterials.mockImplementationOnce(async (_req, res) => {
    res.json({ success: false, message: '合成物料查询失败' });
  });
  client.createChatCompletion.mockResolvedValueOnce(planned(read()));

  const response = await Agent.run({ userPrompt: prompt, request });

  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toContain('合成物料查询失败');
});

test.each([
  '帮我加个编码 105224336',
  `帮我加个编码 ${MODEL} KTC-50`,
  `帮我加个编码 ${MODEL} 和 KTC-50 BF01`,
])(
  'a numeric code, concatenated models or several targets cannot be reduced to one recovery write: %s',
  async (userPrompt) => {
    client.createChatCompletion
      .mockResolvedValueOnce(planned(read()))
      .mockResolvedValueOnce({ content: '物料查询已完成。', toolCalls: [] });

    const response = await Agent.run({ userPrompt, request });

    expect(mutations.prepare).not.toHaveBeenCalled();
    expect(response.reply).toMatch(/完整新型号|未创建/u);
  }
);

test('a cancelled material continuation never starts the recovery writer', async () => {
  const controller = new AbortController();
  client.createChatCompletion
    .mockResolvedValueOnce(planned(read()))
    .mockImplementationOnce(async () => {
      controller.abort();
      return { content: '查询已完成。', toolCalls: [] };
    });

  const response = await Agent.run({ userPrompt: prompt, request, signal: controller.signal });

  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
});

test.each([
  `有没有编码 ${MODEL}`,
  `怎么加编码 ${MODEL}`,
  `你之前回答“帮我加个编码 ${MODEL}”是什么意思`,
  `不要新增编码 ${MODEL}，只查询`,
  `暂停新增编码 ${MODEL}，只查询`,
])(
  'a question, quoted previous answer or refusal cannot gain recovery write authorization: %s',
  async (userPrompt) => {
    client.createChatCompletion
      .mockResolvedValueOnce(planned(read()))
      .mockResolvedValue({ content: '以上为查询结果。', toolCalls: [] });

    await Agent.run({ userPrompt, request });

    expect(mutations.prepare).not.toHaveBeenCalled();
  }
);
