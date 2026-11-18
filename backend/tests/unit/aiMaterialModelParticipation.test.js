// Model participation and target preservation are integration contracts. Business
// controllers and durable writes are isolated; no runtime settings are loaded.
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
const routing = require('../../src/services/ai/AIMaterialCreationRouter');
const materials = require('../../src/controllers/common/basedata/materialController');
const request = { user: { id: 7, username: '模型参与测试员' } };
const canonical = (value) => value.trim().normalize('NFKC').replace(/\s+/gu, ' ').toUpperCase();
const toolCall = (name, args, id = name) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const planned = (...toolCalls) => ({
  content: '',
  toolCalls,
  model: 'configured-test-model',
  provider: 'openai',
  usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
});
const entries = (response) =>
  Array.isArray(response?.toolResult)
    ? response.toolResult
    : response?.toolResult
      ? [{ tool: response.toolUsed, args: response.toolArgs, result: response.toolResult }]
      : [];
const summarized = ({ messages }) => {
  events.push('summary');
  return {
    content: messages
      .filter(({ role }) => role === 'tool')
      .map(({ content }) => JSON.parse(content))
      .filter((result) => result.success && result.executed)
      .map(
        ({ data }) =>
          `物料编码 ${data.newMaterial.code} 已创建。${data.bomId ? `BOM 编号 ${data.bomId} 已保存为未审核草稿。` : ''}`
      )
      .join('\n\n'),
    toolCalls: [],
  };
};
let events;
let sequence;

beforeEach(() => {
  jest.resetAllMocks();
  routing.resolveMaterialCreationRoute.mockImplementation(async (name, args) => ({ name, args }));
  require('../../src/config/db').pool.query.mockResolvedValue([[]]);
  events = [];
  sequence = 0;
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
  require('../../src/services/DataScopeService').attachRequestScope.mockImplementation(
    async (context) => {
      context.authzScope = { type: 1 };
    }
  );
  materials.getAllMaterials.mockImplementation(async (_request, response) => {
    events.push('read');
    response.json({
      success: true,
      data: [{ code: 'REF-HRF', name: '合成脚踏开关', specs: 'HRF-HD62YB', unitName: '个' }],
      pagination: { total: 1, page: 1, pageSize: 8 },
    });
  });
  mutations.prepare.mockImplementation(async (name, args) => {
    events.push('write');
    sequence += 1;
    const code = `TEST-MODEL-${String(sequence).padStart(3, '0')}`;
    return {
      success: true,
      executed: true,
      operationId: `model-test-operation-${sequence}`,
      type: name === 'create_material' ? 'material_created' : 'material_cloned',
      requiresUserAction: true,
      data: {
        newMaterial: { code, name: '合成测试物料', specs: args.newSpecs || args.specs },
        ...(name === 'create_material'
          ? { status: 1, bomCloned: false }
          : {
              status: 'draft',
              approvalStatus: 'unapproved',
              bomCloned: true,
              bomId: sequence,
              version: 'V1',
              items: [{ materialCode: 'TEST-PART', quantity: 1, baseQuantity: 1, unit: '个' }],
            }),
      },
      message: name === 'create_material' ? '物料档案已创建' : '物料编码与BOM草稿已创建',
      targetRoute: name === 'create_material' ? '/basedata/materials' : '/basedata/boms',
    };
  });
});

test.each([
  'KTC-50 BF06',
  'HRF-M5B BF04',
  'HRF-HD6 BF02',
  'hrf-hd62yb2w',
  'TEST-SW200 BF01',
  'HRF-M5Y BF01',
  'KTC-55 BF02',
])(
  'complete model %s is planned by the configured model before any automatic write',
  async (specs) => {
    client.createChatCompletion.mockImplementation(async (options) => {
      if (options.serviceName === 'ERP Agent summary') return summarized(options);
      events.push('model');
      return planned(toolCall('clone_material_and_bom', { newSpecs: specs }));
    });
    const response = await Agent.run({ userPrompt: `帮我加个编码，型号是 ${specs}`, request });
    expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
    expect(events).toEqual(['model', 'write', 'summary']);
    expect(mutations.prepare).toHaveBeenCalledTimes(1);
    expect(canonical(mutations.prepare.mock.calls[0][1].newSpecs)).toBe(canonical(specs));
    expect(entries(response)[0].result).toMatchObject({
      success: true,
      executed: true,
      type: 'material_cloned',
      data: { status: 'draft', approvalStatus: 'unapproved', bomCloned: true },
    });
    expect(response.reply).toContain('TEST-MODEL-001');
    expect(response.reply).not.toMatch(/确认执行|点击.{0,5}确认|已审核|已投产/u);
  }
);

test('a model can query a reference then plan creation without losing the full compact target', async () => {
  client.createChatCompletion
    .mockImplementationOnce(async () => {
      events.push('model');
      return planned(toolCall('query_materials', { keyword: 'HRF-HD62YB' }, 'reference-query'));
    })
    .mockImplementationOnce(async () => {
      events.push('model');
      return planned(
        toolCall(
          'clone_material_and_bom',
          {
            newSpecs: 'hrf-hd62yb2w',
            sourceProductKeyword: 'REF-HRF',
          },
          'model-clone'
        )
      );
    })
    .mockImplementationOnce(summarized);
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(events).toEqual(['model', 'read', 'model', 'write', 'summary']);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toMatchObject({
    newSpecs: 'hrf-hd62yb2w',
    sourceProductKeyword: 'REF-HRF',
  });
  const [initial, continuation] = client.createChatCompletion.mock.calls.map(
    ([options]) => options
  );
  expect(continuation.deadline).toBe(initial.deadline);
  expect(continuation.signal).toBe(initial.signal);
  expect(entries(response)).toHaveLength(2);
  expect(response.reply).not.toMatch(/确认执行|点击.{0,5}确认|已审核/u);
});

test('multiple complete product models remain separate writes from one model plan', async () => {
  const specs = ['KTC-50 BF09', 'HRF-HD62YB2W', 'HRF-M5B BF09'];
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') return summarized(options);
    events.push('model');
    return planned(
      ...specs.map((newSpecs, index) =>
        toolCall('clone_material_and_bom', { newSpecs }, `clone-${index}`)
      )
    );
  });
  const response = await Agent.run({
    userPrompt: `分别新增三个成品编码，型号是 ${specs.join('、')}`,
    request,
  });
  expect(events).toEqual(['model', 'write', 'write', 'write', 'summary']);
  expect(mutations.prepare).toHaveBeenCalledTimes(3);
  expect(mutations.prepare.mock.calls.map(([, args]) => args.newSpecs)).toEqual(specs);
  expect(entries(response)).toHaveLength(3);
});

test('text claiming success without a model tool plan cannot trigger a local creation shortcut', async () => {
  client.createChatCompletion.mockResolvedValue({
    content: '已创建编码 FAKE-MODEL-999，BOM 已审核。',
    toolCalls: [],
    model: 'configured-test-model',
  });
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalled();
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).not.toContain('FAKE-MODEL-999');
  expect(response.reply).toMatch(/未完成|尚未|未创建/u);
});

test('an unavailable model cannot silently fall back to creating a complete model locally', async () => {
  client.createChatCompletion.mockRejectedValue(
    Object.assign(new Error('合成模型接口暂不可用'), {
      code: 'AI_SERVICE_UNAVAILABLE',
      statusCode: 503,
    })
  );
  let response;
  let thrown;
  try {
    response = await Agent.run({ userPrompt: '帮我加个编码，型号是 KTC-50 BF09', request });
  } catch (error) {
    thrown = error;
  }
  expect(client.createChatCompletion).toHaveBeenCalled();
  expect(mutations.prepare).not.toHaveBeenCalled();
  if (thrown) expect(thrown.code).toBe('AI_SERVICE_UNAVAILABLE');
  else {
    expect(response.reply).toMatch(/未完成|尚未|失败|不可用/u);
    expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
  }
});

test.each(['HRF-HD62YB', 'HRF-HD62YB3W', 'HRF-HD6', 'HRF-HD72YB2W'])(
  'a model-proposed changed target %s cannot be persisted in place of the requested full model',
  async (changedSpecs) => {
    client.createChatCompletion.mockResolvedValue(
      planned(toolCall('clone_material_and_bom', { newSpecs: changedSpecs }))
    );
    const response = await Agent.run({
      userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w，并复制完整BOM草稿',
      request,
    });
    expect(client.createChatCompletion).toHaveBeenCalled();
    for (const [name, args] of mutations.prepare.mock.calls) {
      expect(name).toBe('clone_material_and_bom');
      expect(canonical(args.newSpecs)).toBe('HRF-HD62YB2W');
    }
    const successful = entries(response).filter(({ result }) => result.executed === true);
    for (const { result } of successful) {
      expect(canonical(result.data.newMaterial.specs)).toBe('HRF-HD62YB2W');
      expect(result.data.status).toBe('draft');
    }
    if (!successful.length) expect(response.reply).toMatch(/未完成|尚未|不一致|不符|未创建/u);
  }
);

test('a standalone model plan is corrected to the explicitly requested BOM operation', async () => {
  routing.resolveMaterialCreationRoute.mockImplementation(
    jest.requireActual('../../src/services/ai/AIMaterialCreationRouter')
      .resolveMaterialCreationRoute
  );
  client.createChatCompletion.mockResolvedValue(
    planned(toolCall('create_material', { specs: 'HRF-HD62YB2W' }))
  );
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w，并复制完整BOM草稿',
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalled();
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0].slice(0, 2)).toEqual([
    'clone_material_and_bom',
    { newSpecs: 'hrf-hd62yb2w' },
  ]);
  expect(entries(response).at(-1).result).toMatchObject({
    success: true,
    executed: true,
    data: { bomCloned: true, approvalStatus: 'unapproved' },
  });
  expect(response.reply).toContain('BOM');
});

test('missing creation permissions never allow a model-requested creation', async () => {
  permissions.getUserPermissions.mockResolvedValue(['basedata:materials:view']);
  client.createChatCompletion.mockResolvedValue(
    planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2W' }))
  );
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/权限|无权/u);
});

test('permission revocation while the model is planning prevents the automatic write', async () => {
  client.createChatCompletion.mockImplementation(async () => {
    permissions.getUserPermissions.mockResolvedValue(['basedata:materials:view']);
    return planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2W' }));
  });
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalled();
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/权限|无权/u);
});

test('cancelled reference planning does not continue with a local automatic clone', async () => {
  const controller = new AbortController();
  client.createChatCompletion
    .mockResolvedValueOnce(planned(toolCall('query_materials', { keyword: 'HRF-HD62YB' })))
    .mockImplementationOnce(async () => {
      controller.abort();
      return planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2W' }));
    });
  let response;
  let thrown;
  try {
    response = await Agent.run({
      userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
      request,
      signal: controller.signal,
    });
  } catch (error) {
    thrown = error;
  }
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(mutations.prepare).not.toHaveBeenCalled();
  if (thrown) expect(thrown.code).toBe('ABORT_ERR');
  else expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
});

test('standalone component creation remains model-planned without adding a BOM or confirmation', async () => {
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') return summarized(options);
    events.push('model');
    return planned(
      toolCall('create_material', {
        specs: 'PVC-CAP BF05',
        referenceMaterialKeyword: 'REF-CAP',
      })
    );
  });
  const response = await Agent.run({
    userPrompt: '帮我新增零件编码，型号是 PVC-CAP BF05',
    request,
  });
  expect(events).toEqual(['model', 'write', 'summary']);
  expect(mutations.prepare.mock.calls[0][0]).toBe('create_material');
  expect(entries(response)[0].result.data.bomCloned).toBe(false);
  expect(response.reply).not.toMatch(/确认执行|点击.{0,5}确认/u);
});

test('a model-generated target code is discarded and only the business receipt code is displayed', async () => {
  client.createChatCompletion
    .mockResolvedValueOnce(
      planned(
        toolCall('clone_material_and_bom', {
          newSpecs: 'HRF-HD62YB2W',
          newCode: 'FAKE-MODEL-999',
        })
      )
    )
    .mockImplementationOnce(summarized);
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).not.toHaveProperty('newCode');
  expect(response.toolArgs).not.toHaveProperty('newCode');
  expect(response.reply).toContain('TEST-MODEL-001');
  expect(response.reply).not.toContain('FAKE-MODEL-999');
});

test('complex clone plans cannot alter an explicit model, name, code or reference', async () => {
  client.createChatCompletion.mockResolvedValue(
    planned(
      toolCall('clone_material_and_bom', {
        newSpecs: 'HRF-HD6',
        newName: '错误物料名称',
        newCode: 'FAKE-001',
        sourceProductKeyword: '105224002',
      })
    )
  );
  await Agent.run({
    userPrompt:
      '帮我新增物料，型号 HRF-HD62YB2W，名称 脚踏开关，指定编码 CUSTOM-01，参考编码 105224001，并复制完整BOM',
    request,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][1]).toEqual({
    newSpecs: 'HRF-HD62YB2W',
    newName: '脚踏开关',
    newCode: 'CUSTOM-01',
    sourceProductKeyword: '105224001',
  });
});

test('an out-of-list model plan cannot add an unrequested product in a multiple-model request', async () => {
  client.createChatCompletion.mockResolvedValue(
    planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD72YB2W' }))
  );
  const response = await Agent.run({
    userPrompt: '分别新增两个成品编码，型号 HRF-HD62YB2W、KTC-50 BF09',
    request,
  });
  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).toMatch(/不一致|未完成/u);
});

test('a natural shorthand creation is model-planned and retains the complete compact model', async () => {
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') return summarized(options);
    events.push('model');
    return planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2W' }));
  });
  const response = await Agent.run({ userPrompt: '帮我再加一个hrf-hd62yb2w', request });
  expect(events).toEqual(['model', 'write', 'summary']);
  expect(mutations.prepare.mock.calls[0][1].newSpecs).toBe('hrf-hd62yb2w');
  expect(entries(response)[0].result.data).toMatchObject({ status: 'draft', bomCloned: true });
});

test('a logging failure cannot turn a created BOM draft into a failed retry request', async () => {
  client.createChatCompletion.mockResolvedValue(
    planned(toolCall('clone_material_and_bom', { newSpecs: 'HRF-HD62YB2W' }))
  );
  require('../../src/utils/logger').logger.info.mockImplementation(() => {
    throw new Error('合成日志故障');
  });
  const response = await Agent.run({
    userPrompt: '帮我加个编码，型号是 hrf-hd62yb2w',
    request,
  });
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(entries(response)[0].result).toMatchObject({ success: true, executed: true });
  expect(response.reply).toContain('TEST-MODEL-001');
  expect(response.reply).not.toContain('业务操作失败');
});
