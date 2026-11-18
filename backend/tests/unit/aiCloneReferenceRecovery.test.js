// Clone-reference recovery is a model-planning contract. All provider calls,
// controller reads and durable business writes use synthetic fixtures only.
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
// This suite exercises model/candidate recovery around an isolated business
// boundary. Real routing and writers are exercised by the universal SQL suite.
jest.mock('../../src/services/ai/AIMaterialCreationRouter', () => ({
  resolveMaterialCreationRoute: async (name, args) => ({ name, args }),
  markTrustedCloneContinuation() {},
}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
jest.mock('../../src/utils/desensitizer', () => ({
  desensitizeDataForUser: jest.fn(async (data) => data),
}));
jest.mock('../../src/controllers/common/basedata/materialController', () => ({
  getAllMaterials: jest.fn(),
}));
// Keep the shared Jest teardown from initializing unrelated service clients.
jest.mock('../../src/services/cache/CacheManager', () => ({ clear: jest.fn(async () => {}) }));
jest.mock('../../src/database/ConnectionPoolFactory', () => ({
  closeAll: jest.fn(async () => {}),
}));
jest.mock('../../src/config/redisClient', () => ({ closeRedis: jest.fn(async () => {}) }));

const Agent = require('../../src/services/ai/AIAgentService');
const client = require('../../src/services/ai/UnifiedAIClient');
const permissions = require('../../src/services/PermissionService');
const mutations = require('../../src/services/ai/AIMutationOperationService');
const materials = require('../../src/controllers/common/basedata/materialController');
const db = require('../../src/config/db');

const TOOL = 'clone_material_and_bom';
const SELECTION_SERVICE = 'ERP Agent clone reference selection';
const NEW_SPECS = 'K25-17W 440VAC';
const PROMPT = `帮我加个编码 型号是${NEW_SPECS}`;
const SOURCE_CODE = 'TEST-K25-380';
const REVIEW_MESSAGE = '参考母件电压为380VAC，目标440VAC尚未验证；BOM待业务审核。';
const request = { user: { id: 7, username: '克隆续办测试员' } };
const call = (name, args, id = name) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const plan = (...toolCalls) => ({
  content: '',
  toolCalls,
  model: 'configured-k25-test-model',
  provider: 'openai',
  usage: { prompt_tokens: 100, completion_tokens: 30, total_tokens: 130 },
});
const initialClone = (args = {}) => call(TOOL, { newSpecs: NEW_SPECS, ...args }, 'initial-clone');
const selectedClone = (args = {}) =>
  call(TOOL, { newSpecs: NEW_SPECS, sourceProductKeyword: SOURCE_CODE, ...args }, 'selected-clone');
const candidates = () =>
  [
    { id: 7001, code: 'TEST-K25-220', voltage: 220, lampId: 9481, bomId: 3776 },
    { id: 7002, code: SOURCE_CODE, voltage: 380, lampId: 9496, bomId: 3791 },
  ].map(({ id, code, voltage, lampId, bomId }) => ({
    id,
    code,
    name: '合成K25开关',
    specs: `K25-17W ${voltage}VAC`,
    bomId,
    version: 'V1',
    detailsCount: 17,
    voltageComponents: [
      {
        materialId: lampId,
        code: `TEST-LAMP-${voltage}`,
        name: '灯座',
        specs: `K22 PL ${voltage}VAC`,
        quantity: 1,
        baseQuantity: 1,
        unit: '个',
        refBomId: bomId,
      },
    ],
  }));
const ambiguity = (overrides = {}) =>
  Object.assign(
    new Error('参考型号存在同等候选，请提供参考物料编码'),
    {
      code: 'AMBIGUOUS_MATERIAL',
      statusCode: 400,
      transactionCommitted: false,
      extra: {
        candidates: candidates().map(({ id, code, name, specs }) => ({ id, code, name, specs })),
        referenceSelection: {
          type: 'voltage_variant_draft',
          targetSpecs: NEW_SPECS,
          candidates: candidates(),
        },
      },
    },
    overrides
  );
const receipt = (withReview = true) => ({
  success: true,
  executed: true,
  transactionCommitted: true,
  operationId: '11111111-1111-4111-8111-111111111111',
  type: 'material_cloned',
  requiresUserAction: true,
  message: '物料编码与BOM草稿已创建，请审核后生效',
  targetRoute: '/basedata/boms',
  data: {
    newMaterial: { id: 7800, code: 'TEST-K25-NEW-001', name: '合成K25开关', specs: NEW_SPECS },
    sourceMaterial: {
      id: 7002,
      code: SOURCE_CODE,
      name: '合成K25开关',
      specs: 'K25-17W 380VAC',
    },
    referenceMother: { id: 7002, code: SOURCE_CODE, specs: 'K25-17W 380VAC', autoMatched: true },
    sourceBomId: 3791,
    bomId: 7801,
    version: 'V1',
    bomCloned: true,
    detailsCount: 17,
    status: 'draft',
    approvalStatus: 'unapproved',
    items: [
      {
        materialCode: 'TEST-LAMP-380',
        materialName: '灯座',
        specs: 'K22 PL 380VAC',
        quantity: 1,
        baseQuantity: 1,
        unit: '个',
      },
    ],
    ...(withReview
      ? {
          specificationReview: {
            type: 'voltage_variant',
            required: true,
            message: REVIEW_MESSAGE,
          },
        }
      : {}),
  },
});
const entries = (response) =>
  Array.isArray(response?.toolResult)
    ? response.toolResult
    : response?.toolResult
      ? [{ tool: response.toolUsed, args: response.toolArgs, result: response.toolResult }]
      : [];
const selectionCalls = () =>
  client.createChatCompletion.mock.calls
    .map(([options]) => options)
    .filter(({ serviceName }) => serviceName === SELECTION_SERVICE);
const naturalSummary = (result, includeReview = true) => {
  const data = result.data;
  return (
    `已参照母件 ${data.sourceMaterial.code}（${data.sourceMaterial.specs}）创建新编码 ` +
    `${data.newMaterial.code}（${data.newMaterial.specs}）。` +
    `BOM编号 ${data.bomId} 已保存为未审核草稿，请按业务流程审核后生效。` +
    (includeReview ? data.specificationReview?.message || '' : '')
  );
};
const summarize = (options, includeReview = true) => {
  const result = options.messages
    .filter(({ role }) => role === 'tool')
    .map(({ content }) => JSON.parse(content))
    .find((item) => item.success && item.executed);
  return { content: naturalSummary(result, includeReview), toolCalls: [] };
};
const run = (userPrompt = PROMPT) =>
  Agent.run({ userPrompt, request, requestId: 'k25-reference-recovery-test' });
const expectNoWriteAfterFailure = (response) => {
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
  expect(response.reply).not.toContain('FAKE-NEW-999');
};
const expectSharedDeadline = () => {
  const [first, ...rest] = client.createChatCompletion.mock.calls.map(([options]) => options);
  for (const options of rest) {
    expect(options.deadline).toBe(first.deadline);
    expect(options.signal).toBe(first.signal);
    expect(options.requestId).toBe(first.requestId);
  }
};
let events;
let mutationAttempts;

beforeEach(() => {
  jest.resetAllMocks();
  db.pool.query.mockResolvedValue([[]]);
  events = [];
  mutationAttempts = 0;
  permissions.getUserPermissions.mockResolvedValue(['*']);
  require('../../src/services/DataScopeService').attachRequestScope.mockImplementation(
    async (context) => {
      context.authzScope = { type: 1 };
    }
  );
  require('../../src/utils/desensitizer').desensitizeDataForUser.mockImplementation(
    async (data) => data
  );
  materials.getAllMaterials.mockImplementation(async (_request, response) => {
    events.push('reference-read');
    response.json({
      success: true,
      data: candidates(),
      pagination: { total: 2, page: 1, pageSize: 8 },
    });
  });
  mutations.prepare.mockImplementation(async () => {
    mutationAttempts += 1;
    events.push(mutationAttempts === 1 ? 'initial-clone' : 'recovered-clone');
    if (mutationAttempts === 1) throw ambiguity();
    return receipt();
  });
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') {
      events.push('summary-model');
      return summarize(options);
    }
    if (options.serviceName === SELECTION_SERVICE) {
      events.push('selection-model');
      return plan(selectedClone());
    }
    events.push('initial-model');
    return plan(initialClone());
  });
});

afterEach(() => {
  // Procurement inference may read the synthetic catalogue; all durable
  // changes still go through the mocked mutation service.
  for (const [sql] of db.pool.query.mock.calls)
    expect(sql).toMatch(/^SELECT m\.\* FROM materials m WHERE /);
  expect(db.pool.execute).not.toHaveBeenCalled();
});

test('a direct rollback-safe voltage tie returns real BOM candidates to the configured model once', async () => {
  const response = await run();

  expect(events).toEqual([
    'initial-model',
    'initial-clone',
    'selection-model',
    'recovered-clone',
    'summary-model',
  ]);
  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  const [name, args, context] = mutations.prepare.mock.calls[1];
  expect(name).toBe(TOOL);
  expect(args).toEqual({ newSpecs: NEW_SPECS, sourceProductKeyword: SOURCE_CODE });
  expect(context.cloneReferenceHint).toEqual({
    sourceId: 7002,
    bomId: 3791,
    sourceSpecs: 'K25-17W 380VAC',
    autoMatched: true,
  });
  expect(entries(response)).toHaveLength(1);
  expect(entries(response)[0].result).toMatchObject({
    success: true,
    executed: true,
    data: {
      status: 'draft',
      approvalStatus: 'unapproved',
      referenceMother: { code: SOURCE_CODE, autoMatched: true },
      specificationReview: { type: 'voltage_variant', message: REVIEW_MESSAGE },
    },
  });
  const [selection] = selectionCalls();
  expect(selection.tools.map(({ function: definition }) => definition.name)).toEqual([TOOL]);
  const actualFailure = selection.messages
    .filter(({ role }) => role === 'tool')
    .map(({ content }) => JSON.parse(content))
    .find(({ code }) => code === 'AMBIGUOUS_MATERIAL');
  expect(actualFailure.referenceSelection.candidates).toEqual(candidates());
  expect(
    selection.messages.some(({ role, content }) => role === 'user' && content === PROMPT)
  ).toBe(true);
  expect(response.reply).toContain('TEST-K25-NEW-001');
  expect(response.reply).toContain(NEW_SPECS);
  expect(response.reply).toContain(REVIEW_MESSAGE);
  expect(response.reply).not.toMatch(/确认执行|点击.{0,5}确认|已投产/u);
  expectSharedDeadline();
});

test('a query-then-clone failure uses the same bounded recovery and replaces only the failed receipt', async () => {
  let planningTurns = 0;
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') {
      events.push('summary-model');
      return summarize(options);
    }
    if (options.serviceName === SELECTION_SERVICE) {
      events.push('selection-model');
      return plan(selectedClone());
    }
    planningTurns += 1;
    events.push('initial-model');
    return planningTurns === 1
      ? plan(call('query_materials', { keyword: 'K25-17W' }, 'reference-query'))
      : plan(initialClone());
  });
  const response = await run();

  expect(events).toEqual([
    'initial-model',
    'reference-read',
    'initial-model',
    'initial-clone',
    'selection-model',
    'recovered-clone',
    'summary-model',
  ]);
  expect(client.createChatCompletion).toHaveBeenCalledTimes(4);
  expect(selectionCalls()).toHaveLength(1);
  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  expect(mutations.prepare.mock.calls[1][2].cloneReferenceHint).toEqual({
    sourceId: 7002,
    bomId: 3791,
    sourceSpecs: 'K25-17W 380VAC',
    autoMatched: true,
  });
  expect(entries(response)).toHaveLength(2);
  expect(entries(response)[0]).toMatchObject({
    tool: 'query_materials',
    result: { success: true },
  });
  expect(entries(response)[1]).toMatchObject({
    tool: TOOL,
    result: { success: true, executed: true },
  });
  expect(response.reply).toContain(REVIEW_MESSAGE);
  expectSharedDeadline();
});

test.each([
  [
    'an invented reference code',
    () => plan(selectedClone({ sourceProductKeyword: 'FAKE-REF-999' })),
  ],
  ['a different target voltage', () => plan(selectedClone({ newSpecs: 'K25-17W 380VAC' }))],
  ['a truncated target model', () => plan(selectedClone({ newSpecs: 'K25-17W' }))],
  ['a model-allocated new code', () => plan(selectedClone({ newCode: 'FAKE-NEW-999' }))],
  ['an unrequested quantity', () => plan(selectedClone({ customQuantity: 3 }))],
  [
    'an unrequested component',
    () => plan(selectedClone({ customMaterialKeyword: 'TEST-LAMP-380' })),
  ],
  [
    'two clone tool calls',
    () => plan(selectedClone(), selectedClone({ sourceProductKeyword: 'TEST-K25-220' })),
  ],
  ['an unrelated query tool', () => plan(call('query_materials', { keyword: 'K25-17W' }))],
  [
    'an additional tool beside the clone',
    () => plan(selectedClone(), call('query_materials', { keyword: 'K25' })),
  ],
])('recovery rejects %s before any second business write', async (_label, invalidPlan) => {
  client.createChatCompletion.mockImplementation(async (options) =>
    options.serviceName === SELECTION_SERVICE ? invalidPlan() : plan(initialClone())
  );
  const response = await run();

  expect(selectionCalls()).toHaveLength(1);
  expectNoWriteAfterFailure(response);
  expect(response.reply).not.toContain('已创建新编码');
});

test('a selection response claiming success without a tool plan cannot create a local fallback', async () => {
  client.createChatCompletion.mockImplementation(async (options) =>
    options.serviceName === SELECTION_SERVICE
      ? { content: '已创建新编码 FAKE-NEW-999，目标440VAC已验证。', toolCalls: [] }
      : plan(initialClone())
  );
  const response = await run();

  expect(selectionCalls()).toHaveLength(1);
  expectNoWriteAfterFailure(response);
  expect(response.reply).not.toContain('已验证');
});

test('malformed model tool arguments cannot bypass the reference-selection schema', async () => {
  const malformed = selectedClone();
  malformed.function.arguments = '{"newSpecs":';
  client.createChatCompletion.mockImplementation(async (options) =>
    options.serviceName === SELECTION_SERVICE ? plan(malformed) : plan(initialClone())
  );
  const response = await run();

  expect(selectionCalls()).toHaveLength(1);
  expectNoWriteAfterFailure(response);
});

test.each([
  [
    'repeated real source codes',
    (rows) => {
      rows[1].code = rows[0].code;
    },
  ],
  [
    'repeated voltage variants',
    (rows) => {
      rows[1].specs = rows[0].specs;
    },
  ],
])(
  'a candidate list with %s remains ambiguous without another model call',
  async (_label, mutate) => {
    const rows = candidates();
    mutate(rows);
    mutations.prepare.mockRejectedValue(
      ambiguity({
        extra: {
          candidates: rows.map(({ id, code, name, specs }) => ({ id, code, name, specs })),
          referenceSelection: {
            type: 'voltage_variant_draft',
            targetSpecs: NEW_SPECS,
            candidates: rows,
          },
        },
      })
    );
    const response = await run();

    expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
    expect(selectionCalls()).toHaveLength(0);
    expectNoWriteAfterFailure(response);
  }
);

test('permission revocation during model selection prevents the second write', async () => {
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === SELECTION_SERVICE) {
      permissions.getUserPermissions.mockResolvedValue(['basedata:materials:view']);
      return plan(selectedClone());
    }
    return plan(initialClone());
  });
  const response = await run();

  expect(selectionCalls()).toHaveLength(1);
  expectNoWriteAfterFailure(response);
  expect(response.reply).toMatch(/权限|无权/u);
});

test.each([
  ['an unknown commit result', () => ambiguity({ transactionCommitted: null })],
  ['a committed result', () => ambiguity({ transactionCommitted: true })],
  [
    'an existing operation ID',
    () => ambiguity({ operationId: '22222222-2222-4222-8222-222222222222' }),
  ],
  [
    'a genuine duplicate without a voltage selection classification',
    () => ambiguity({ extra: { candidates: candidates() } }),
  ],
  [
    'a different selection classification',
    () =>
      ambiguity({
        extra: {
          candidates: candidates(),
          referenceSelection: { type: 'duplicate_model', candidates: candidates() },
        },
      }),
  ],
])('recovery does not replan %s', async (_label, createError) => {
  mutations.prepare.mockRejectedValue(createError());
  const response = await run();

  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(selectionCalls()).toHaveLength(0);
  expectNoWriteAfterFailure(response);
});

test('an explicit user reference remains authoritative and does not start candidate selection', async () => {
  const response = await run(`${PROMPT}，参考编码 TEST-K25-220`);

  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(selectionCalls()).toHaveLength(0);
  expect(mutations.prepare.mock.calls[0][1].sourceProductKeyword).toBe('TEST-K25-220');
  expectNoWriteAfterFailure(response);
});

test('an initially model-specified source is not retried as automatic mother selection', async () => {
  client.createChatCompletion.mockResolvedValue(
    plan(initialClone({ sourceProductKeyword: SOURCE_CODE }))
  );
  const response = await run();

  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(selectionCalls()).toHaveLength(0);
  expectNoWriteAfterFailure(response);
});

test('a missing initial model tool plan never triggers a local clone or recovery', async () => {
  client.createChatCompletion.mockResolvedValue({
    content: '已创建新编码 FAKE-NEW-999，BOM已经审核。',
    toolCalls: [],
  });
  const response = await run();

  expect(client.createChatCompletion).toHaveBeenCalledTimes(1);
  expect(selectionCalls()).toHaveLength(0);
  expect(mutations.prepare).not.toHaveBeenCalled();
  expect(response.reply).not.toContain('FAKE-NEW-999');
  expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
});

test('a normal successful clone keeps the original planning-write-summary call count', async () => {
  mutations.prepare.mockResolvedValue(receipt(false));
  const response = await run();

  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(selectionCalls()).toHaveLength(0);
  expect(mutations.prepare).toHaveBeenCalledTimes(1);
  expect(mutations.prepare.mock.calls[0][2].cloneReferenceHint).toBeUndefined();
  expect(entries(response)[0].result).toMatchObject({ success: true, executed: true });
  expectSharedDeadline();
});

test('a second ambiguity ends recovery instead of starting another model-selection loop', async () => {
  mutations.prepare.mockRejectedValue(ambiguity());
  const response = await run();

  expect(client.createChatCompletion).toHaveBeenCalledTimes(2);
  expect(selectionCalls()).toHaveLength(1);
  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  expect(entries(response).some(({ result }) => result.executed === true)).toBe(false);
  expectSharedDeadline();
});

test('a summary that omits the unverified voltage review falls back to the committed receipt', async () => {
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') return summarize(options, false);
    return options.serviceName === SELECTION_SERVICE ? plan(selectedClone()) : plan(initialClone());
  });
  const response = await run();

  expect(mutations.prepare).toHaveBeenCalledTimes(2);
  expect(response.reply).toContain(REVIEW_MESSAGE);
  expect(entries(response)[0].result.data.specificationReview.message).toBe(REVIEW_MESSAGE);
});

test('a summary that spaces and formats the voltage review does not repeat the same note', async () => {
  const formatted = REVIEW_MESSAGE.replace(/380VAC/g, ' 380VAC ')
    .replace(/440VAC/g, ' 440VAC ')
    .replace(/，/g, '、')
    .replace(/；/g, '； ');
  client.createChatCompletion.mockImplementation(async (options) => {
    if (options.serviceName === 'ERP Agent summary') {
      const result = options.messages
        .filter(({ role }) => role === 'tool')
        .map(({ content }) => JSON.parse(content))
        .find((item) => item.success && item.executed);
      return { content: `${naturalSummary(result, false)}\n\n**${formatted}**`, toolCalls: [] };
    }
    return options.serviceName === SELECTION_SERVICE ? plan(selectedClone()) : plan(initialClone());
  });
  const response = await run();

  expect(response.reply).toContain(formatted);
  expect(response.reply.match(/尚未验证/g)).toHaveLength(1);
  expect(entries(response)[0].result.data.specificationReview.message).toBe(REVIEW_MESSAGE);
});
