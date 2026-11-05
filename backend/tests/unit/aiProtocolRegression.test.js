jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn() } }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));
jest.mock('../../src/utils/httpClient', () => ({ httpPost: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
const settings = require('../../src/services/ai/AiSettingsService');
const { httpPost } = require('../../src/utils/httpClient');
const client = require('../../src/services/ai/UnifiedAIClient');
const Budget = require('../../src/services/business/BudgetAIService');
const EightD = require('../../src/services/business/EightDAIService');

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
