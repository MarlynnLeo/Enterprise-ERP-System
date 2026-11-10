jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));
jest.mock('../../src/utils/httpClient', () => ({ httpPost: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/ai/AIBusinessMutationService', () => ({}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({}));
jest.mock('../../src/services/ai/AIBomAnalysisService', () => ({}));
const settings = require('../../src/services/ai/AiSettingsService');
const { httpPost } = require('../../src/utils/httpClient');
const client = require('../../src/services/ai/UnifiedAIClient');
const Budget = require('../../src/services/business/BudgetAIService');
const EightD = require('../../src/services/business/EightDAIService');
const Agent = require('../../src/services/ai/AIAgentService');

beforeEach(() => {
  jest.resetAllMocks();
  settings.getRuntimeConfig.mockResolvedValue({
    enabled: true,
    model: 'persisted-model',
    provider: 'openai',
    apiKey: 'test-key',
    apiUrl: 'https://example.com/v1/chat/completions',
    maxTokens: 1000,
    temperature: 0.2,
    timeoutMs: 90000,
    topP: 0.9,
  });
});

test('tool-only completions preserve structured calls without exposing reasoning text', async () => {
  const toolCalls = [
    { type: 'function', id: 'c1', function: { name: 'query_sales_orders', arguments: '{}' } },
  ];
  httpPost.mockResolvedValue({
    status: 200,
    data: {
      choices: [
        {
          message: { content: null, tool_calls: toolCalls, reasoning_content: 'private reasoning' },
        },
      ],
    },
  });
  const result = await client.createChatCompletion({
    messages: [{ role: 'user', content: 'hello' }],
    tools: [{ type: 'function' }],
    timeoutMs: 45000,
  });
  expect(result.content).toBe('');
  expect(result.toolCalls).toEqual(toolCalls);
  expect(httpPost.mock.calls[0][2].timeout).toBe(45000);
});

test('reasoning-only replies are errors instead of final user answers', async () => {
  httpPost.mockResolvedValue({
    status: 200,
    data: { choices: [{ message: { reasoning_content: 'private reasoning' } }] },
  });
  await expect(
    client.createChatCompletion({ messages: [{ role: 'user', content: 'hello' }] })
  ).rejects.toThrow('empty content');
});

test('malformed or duplicate tool call IDs are rejected', async () => {
  httpPost.mockResolvedValue({
    status: 200,
    data: {
      choices: [
        {
          message: {
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'x', arguments: {} } }],
          },
        },
      ],
    },
  });
  await expect(
    client.createChatCompletion({ messages: [{ role: 'user', content: 'hello' }], tools: [{}] })
  ).rejects.toThrow('malformed tool calls');
});

test('DSML completions are decoded through the shared provider protocol and validate tool names', async () => {
  const content = '<|DSML|invoke name="query_sales_orders"><|DSML|parameter name="keyword">ORDER-1</|DSML|parameter></|DSML|invoke>';
  httpPost.mockResolvedValue({ status: 200, data: { choices: [{ message: { content } }] } });
  const result = await client.createChatCompletion({ messages: [{ role: 'user', content: '查询订单' }],
    tools: [{ type: 'function', function: { name: 'query_sales_orders' } }] });
  expect(result.toolCalls).toHaveLength(1);
  expect(result.toolCalls[0].function).toMatchObject({ name: 'query_sales_orders', arguments: '{"keyword":"ORDER-1"}' });
  await expect(client.createChatCompletion({ messages: [{ role: 'user', content: '查询订单' }],
    tools: [{ type: 'function', function: { name: 'query_materials' } }] })).rejects.toThrow('malformed tool calls');
});

test('structured calls are authoritative when the provider also emits DSML text', async () => {
  const toolCalls = [{ type: 'function', id: 'once', function: { name: 'create_material', arguments: '{"name":"零件","specs":"S1"}' } }];
  httpPost.mockResolvedValue({ status: 200, data: { choices: [{ message: {
    content: '<|DSML|invoke name="create_material"><|DSML|parameter name="name">零件</|DSML|parameter></|DSML|invoke>', tool_calls: toolCalls,
  } }] } });
  const result = await client.createChatCompletion({ messages: [{ role: 'user', content: '创建零件' }],
    tools: [{ type: 'function', function: { name: 'create_material' } }] });
  expect(result.toolCalls).toEqual(toolCalls);
});

test('duplicate DSML parameters cannot silently replace a mutation target', async () => {
  const content = '<|DSML|invoke name="delete_purchase_requisition"><|DSML|parameter name="requisitionNumber">PR1</|DSML|parameter><|DSML|parameter name="requisitionNumber">PR2</|DSML|parameter></|DSML|invoke>';
  httpPost.mockResolvedValue({ status: 200, data: { choices: [{ message: { content } }] } });
  await expect(client.createChatCompletion({ messages: [{ role: 'user', content: '删除草稿' }],
    tools: [{ type: 'function', function: { name: 'delete_purchase_requisition' } }] })).rejects.toThrow('malformed tool calls');
});

const dsmlCompletion = async (name, parameters) => {
  const content = `<｜DSML｜invoke name="${name}">${parameters}</｜DSML｜invoke>`;
  httpPost.mockResolvedValue({ status: 200, data: { choices: [{ message: { content } }] } });
  return client.createChatCompletion({
    messages: [{ role: 'user', content: '工具参数类型回归' }],
    tools: [{ type: 'function', function: { name } }],
  });
};

const schemaDsmlCompletion = async (name, parameters) => {
  const content = `<|DSML|invoke name="${name}">${parameters}</|DSML|invoke>`;
  httpPost.mockResolvedValue({ status: 200, data: { choices: [{ message: { content } }] } });
  return client.createChatCompletion({
    messages: [{ role: 'user', content: '按物料编码查询并处理子件' }],
    tools: [{ type: 'function', function: {
      name, parameters: { type: 'object', properties: Agent.TOOLS[name].fields },
    } }],
  });
};

test.each(['105224368', '000123', 'true'])(
  'untyped DSML respects the advertised string schema for material targets: %s',
  async (code) => {
    const result = await schemaDsmlCompletion('query_product_bom_details',
      `<|DSML|parameter name="productKeyword">${code}</|DSML|parameter>`);
    const args = JSON.parse(result.toolCalls[0].function.arguments);
    expect(args).toEqual({ productKeyword: code });
    expect(Agent.validateArguments(Agent.TOOLS.query_product_bom_details, args)).toBe(true);
  }
);

test('untyped DSML respects the advertised array schema in a multi-component BOM replacement', async () => {
  const result = await schemaDsmlCompletion('replace_bom_material',
    '<|DSML|parameter name="productKeyword">105224368</|DSML|parameter>' +
    '<|DSML|parameter name="oldMaterialKeywords">["3001023002","3001023003"]</|DSML|parameter>' +
    '<|DSML|parameter name="newMaterialKeyword">3001023004</|DSML|parameter>');
  const args = JSON.parse(result.toolCalls[0].function.arguments);
  expect(args).toEqual({ productKeyword: '105224368', oldMaterialKeywords: ['3001023002', '3001023003'], newMaterialKeyword: '3001023004' });
  expect(Agent.validateArguments(Agent.TOOLS.replace_bom_material, args)).toBe(true);
});

test('explicit DSML type remains authoritative and malformed schema arrays do not become strings', async () => {
  const result = await schemaDsmlCompletion('query_product_bom_details',
    '<|DSML|parameter name="productKeyword" string="false">105224368</|DSML|parameter>');
  expect(JSON.parse(result.toolCalls[0].function.arguments).productKeyword).toBe(105224368);
  await expect(schemaDsmlCompletion('replace_bom_material',
    '<|DSML|parameter name="oldMaterialKeywords">["3001023002"</|DSML|parameter>')).rejects.toThrow('malformed tool calls');
});

test.each(['105224368', '000123', 'true'])(
  'DSML explicitly string material targets retain their exact value: %s',
  async (code) => {
    const result = await dsmlCompletion(
      'query_product_bom_details',
      `<｜DSML｜parameter name="productKeyword" string="true">${code}</｜DSML｜parameter>`
    );
    const args = JSON.parse(result.toolCalls[0].function.arguments);
    expect(args).toEqual({ productKeyword: code });
    expect(Agent.validateArguments(Agent.TOOLS.query_product_bom_details, args)).toBe(true);
  }
);

test('DSML batch BOM replacement reaches business validation with string codes and a real array', async () => {
  const result = await dsmlCompletion(
    'replace_bom_material',
    '<｜DSML｜parameter name="productKeyword" string="true">105224368</｜DSML｜parameter>' +
      '<｜DSML｜parameter name="oldMaterialKeywords" string="false">["3001023002","3001023003"]</｜DSML｜parameter>' +
      '<｜DSML｜parameter name="newMaterialKeyword" string="true">3001023004</｜DSML｜parameter>' +
      '<｜DSML｜parameter name="allOccurrences" string="false">true</｜DSML｜parameter>' +
      '<｜DSML｜parameter name="quantity" string="false">4.2</｜DSML｜parameter>'
  );
  const args = JSON.parse(result.toolCalls[0].function.arguments);
  expect(args).toEqual({
    productKeyword: '105224368',
    oldMaterialKeywords: ['3001023002', '3001023003'],
    newMaterialKeyword: '3001023004',
    allOccurrences: true,
    quantity: 4.2,
  });
  expect(Agent.validateArguments(Agent.TOOLS.replace_bom_material, args)).toBe(true);
});

test.each([
  ['false', false],
  ['1.2e-3', 0.0012],
  ['{"code":"000123","items":[{"quantity":2}]}', { code: '000123', items: [{ quantity: 2 }] }],
  ['null', null],
])('DSML explicitly non-string parameters decode valid JSON: %s', async (raw, expected) => {
  const result = await dsmlCompletion(
    'query_materials',
    `<｜DSML｜parameter name="keyword" string="false">${raw}</｜DSML｜parameter>`
  );
  expect(JSON.parse(result.toolCalls[0].function.arguments)).toEqual({ keyword: expected });
});

test.each([
  ['string="unknown"', '105224368'],
  ['string="false"', 'not-json'],
  ['string="false"', '"105224368"'],
  ['string="false"', '["3001023002",]'],
  ['string="false"', '1e400'],
  ['string="false"', '{"quantity":1e400}'],
  ['string=true', '105224368'],
  ['string="true" string="false"', '105224368'],
])('DSML invalid declared parameter types fail rather than changing the target: %s %s', async (attributes, raw) => {
  await expect(
    dsmlCompletion(
      'query_product_bom_details',
      `<｜DSML｜parameter name="productKeyword" ${attributes}>${raw}</｜DSML｜parameter>`
    )
  ).rejects.toThrow('malformed tool calls');
});

test.each([Budget, EightD])(
  'existing business AI uses persistent runtime config and reports the returned model',
  async (service) => {
    jest.spyOn(service, '_throttle').mockResolvedValue();
    httpPost.mockResolvedValue({
      status: 200,
      data: { model: 'provider-model', choices: [{ message: { content: '{}' } }] },
    });
    const result = await service.callAI('system', 'user');
    expect(httpPost.mock.calls[0][1].model).toBe('persisted-model');
    expect(result.model).toBe('provider-model');
  }
);

test('8D does not retry authorization failures or invent a fallback model', async () => {
  jest.spyOn(EightD, '_throttle').mockResolvedValue();
  httpPost.mockResolvedValue({ status: 401, data: {} });
  await expect(EightD.callAI('system', 'user')).rejects.toMatchObject({ status: 401 });
  expect(httpPost).toHaveBeenCalledTimes(1);
});
