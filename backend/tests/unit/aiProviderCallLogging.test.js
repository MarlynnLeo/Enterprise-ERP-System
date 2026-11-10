jest.mock('../../src/services/ai/AiSettingsService', () => ({ getRuntimeConfig: jest.fn() }));
jest.mock('../../src/utils/httpClient', () => ({ httpPost: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({
  logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const client = require('../../src/services/ai/UnifiedAIClient');
const settings = require('../../src/services/ai/AiSettingsService');
const { httpPost } = require('../../src/utils/httpClient');
const { logger } = require('../../src/utils/logger');
const { getEventListeners } = require('events');
const config = {
  enabled: true,
  provider: 'openai',
  model: 'configured-model',
  apiKey: 'DO-NOT-LOG-API-KEY',
  apiUrl: 'https://do-not-log-provider.invalid/v1/chat/completions?secret=URL-SECRET',
  timeoutMs: 60000,
  maxTokens: 8192,
  temperature: 0.1,
  topP: 0.95,
};
const options = {
  serviceName: 'ERP Agent material creation',
  requestId: 'material-flow-request-1',
  messages: [{ role: 'user', content: 'DO-NOT-LOG-BUSINESS-PROMPT' }],
};
const tool = { type: 'function', function: { name: 'clone_material_and_bom' } };
const call = {
  id: 'provider-tool-1',
  type: 'function',
  function: {
    name: 'clone_material_and_bom',
    arguments: '{"newSpecs":"DO-NOT-LOG-BUSINESS-ARGUMENTS"}',
  },
};
const providerResponse = (data = {}) => ({
  status: 200,
  data: { model: 'provider-model-version', choices: [{ message: { content: 'ok' } }], ...data },
});
const logs = (method = 'info') => logger[method].mock.calls.map(([, meta]) => meta);
const allLogText = () =>
  JSON.stringify([
    ...logger.info.mock.calls,
    ...logger.warn.mock.calls,
    ...logger.error.mock.calls,
  ]);
const expectNoSensitiveLogs = () => {
  expect(allLogText()).not.toMatch(
    /DO-NOT-LOG|do-not-log-provider|URL-SECRET|UPSTREAM-SECRET|authorization|apiKey|headers|"raw"|"messages"|"arguments"/iu
  );
};

beforeEach(() => {
  jest.resetAllMocks();
  settings.getRuntimeConfig.mockResolvedValue({ ...config });
  httpPost.mockResolvedValue(providerResponse());
});

test('logs a correlated provider start and validated tool completion around the actual request', async () => {
  const events = [];
  logger.info.mockImplementation((_message, meta) => events.push(meta.event));
  httpPost.mockImplementation(async () => {
    events.push('httpPost');
    return providerResponse({
      choices: [{ message: { content: '', tool_calls: [call] } }],
      usage: { prompt_tokens: 100, completion_tokens: 30, reasoning_tokens: 10, total_tokens: 130 },
    });
  });
  const result = await client.createChatCompletion({
    ...options,
    model: 'requested-model',
    tools: [tool],
  });
  expect(events).toEqual(['ai_model_call_started', 'httpPost', 'ai_model_call_completed']);
  const [start, completion] = logs();
  expect(start).toMatchObject({
    event: 'ai_model_call_started',
    requestId: options.requestId,
    serviceName: options.serviceName,
    provider: 'openai',
    requestedModel: 'requested-model',
  });
  expect(completion).toMatchObject({
    event: 'ai_model_call_completed',
    requestId: options.requestId,
    callId: start.callId,
    serviceName: options.serviceName,
    provider: 'openai',
    requestedModel: 'requested-model',
    returnedModel: 'provider-model-version',
    status: 200,
    durationMs: expect.any(Number),
    toolNames: ['clone_material_and_bom'],
    usage: { prompt_tokens: 100, completion_tokens: 30, reasoning_tokens: 10, total_tokens: 130 },
  });
  expect(completion.durationMs).toBeGreaterThanOrEqual(0);
  expect(result).toMatchObject({
    model: 'provider-model-version',
    provider: 'openai',
    toolCalls: [call],
  });
  expect(logger.warn).not.toHaveBeenCalled();
  expectNoSensitiveLogs();
});

test('a missing provider model is logged as unknown while the existing result fallback stays compatible', async () => {
  const response = providerResponse();
  delete response.data.model;
  httpPost.mockResolvedValue(response);
  const result = await client.createChatCompletion(options);
  expect(result.model).toBe(config.model);
  expect(logs()[1]).toMatchObject({
    requestedModel: config.model,
    returnedModel: null,
    toolNames: [],
  });
  expectNoSensitiveLogs();
});

test('supplies a stable generated request ID and a distinct call ID when the caller supplies no ID', async () => {
  const result = await client.createChatCompletion({ messages: options.messages });
  const [start, completion] = logs();
  expect(start.requestId).toMatch(/^[a-f0-9-]{36}$/u);
  expect(start.callId).toMatch(/^[a-f0-9-]{36}$/u);
  expect(completion.requestId).toBe(start.requestId);
  expect(completion.callId).toBe(start.callId);
  expect(result.content).toBe('ok');
});

test('keeps one request ID across phases and assigns each provider call its own ID', async () => {
  await client.createChatCompletion(options);
  await client.createChatCompletion({ ...options, serviceName: 'ERP Agent summary' });
  const [firstStart, firstComplete, secondStart, secondComplete] = logs();
  expect(new Set(logs().map((entry) => entry.requestId))).toEqual(new Set([options.requestId]));
  expect(firstComplete.callId).toBe(firstStart.callId);
  expect(secondComplete.callId).toBe(secondStart.callId);
  expect(secondStart.callId).not.toBe(firstStart.callId);
  expect(secondComplete.serviceName).toBe('ERP Agent summary');
});

test('logs DSML tool names after parsing without logging the DSML text or business arguments', async () => {
  httpPost.mockResolvedValue(
    providerResponse({
      choices: [
        {
          message: {
            content:
              '<｜DSML｜function_calls><｜DSML｜invoke name="clone_material_and_bom">' +
              '<｜DSML｜parameter name="newSpecs">DO-NOT-LOG-DSML-MODEL</｜DSML｜parameter>' +
              '</｜DSML｜invoke></｜DSML｜function_calls>',
          },
        },
      ],
    })
  );
  const result = await client.createChatCompletion({ ...options, tools: [tool] });
  expect(result.toolCalls).toHaveLength(1);
  expect(logs()[1].toolNames).toEqual(['clone_material_and_bom']);
  expectNoSensitiveLogs();
});

test.each([
  [401, 'AI_PROVIDER_HTTP_ERROR'],
  [429, 'AI_PROVIDER_RATE_LIMIT'],
  [503, 'AI_PROVIDER_HTTP_ERROR'],
])('records HTTP %s failure safely and never records a completion', async (status, code) => {
  httpPost.mockResolvedValue({
    status,
    data: { error: { message: 'UPSTREAM-SECRET DO-NOT-LOG-API-KEY' } },
  });
  await expect(client.createChatCompletion(options)).rejects.toMatchObject({ status });
  expect(logs()).toHaveLength(1);
  expect(logs('warn')).toEqual([
    expect.objectContaining({
      event: 'ai_model_call_failed',
      requestId: options.requestId,
      callId: logs()[0].callId,
      code,
      status,
      requestedModel: config.model,
      provider: config.provider,
    }),
  ]);
  expectNoSensitiveLogs();
});

test.each([
  { choices: [{ message: { content: '', tool_calls: [{ ...call, id: '' }] } }] },
  { choices: [{ message: { content: '' } }] },
  {
    choices: [
      {
        message: {
          content:
            '<｜DSML｜invoke name="clone_material_and_bom">' +
            '<｜DSML｜parameter name="newSpecs">UPSTREAM-SECRET</｜DSML｜parameter>' +
            '<｜DSML｜parameter name="newSpecs">UPSTREAM-SECRET</｜DSML｜parameter>' +
            '</｜DSML｜invoke>',
        },
      },
    ],
  },
])('does not claim a successful call when provider tool/content validation fails', async (data) => {
  httpPost.mockResolvedValue(providerResponse(data));
  await expect(client.createChatCompletion({ ...options, tools: [tool] })).rejects.toBeInstanceOf(
    Error
  );
  expect(logs()).toHaveLength(1);
  expect(logs('warn')[0]).toMatchObject({
    event: 'ai_model_call_failed',
    code: 'AI_PROVIDER_INVALID_RESPONSE',
    status: 200,
    returnedModel: 'provider-model-version',
  });
  expectNoSensitiveLogs();
});

test('a transport error is propagated using its existing retryable code without its message or request configuration', async () => {
  const error = Object.assign(
    new Error('UPSTREAM-SECRET https://do-not-log-provider.invalid DO-NOT-LOG-API-KEY'),
    { code: 'ECONNRESET' }
  );
  httpPost.mockRejectedValue(error);
  await expect(client.createChatCompletion(options)).rejects.toMatchObject({
    code: 'ECONNRESET',
    statusCode: 503,
    originalError: error,
  });
  expect(logs('warn')[0]).toMatchObject({
    code: 'ECONNRESET',
    status: 503,
    event: 'ai_model_call_failed',
  });
  expect(logs()).toHaveLength(1);
  expectNoSensitiveLogs();
});

test('an untrusted error code cannot become a secret-bearing log value', async () => {
  const error = Object.assign(new Error('UPSTREAM-SECRET'), {
    code: 'https://do-not-log-provider.invalid?secret=UPSTREAM-SECRET',
  });
  httpPost.mockRejectedValue(error);
  await expect(client.createChatCompletion(options)).rejects.toBe(error);
  expect(logs('warn')[0]).toMatchObject({ code: 'AI_REQUEST_FAILED', status: null });
  expectNoSensitiveLogs();
});

test('a settings failure is logged as a failure before any provider request can start', async () => {
  const error = new Error('UPSTREAM-SECRET DO-NOT-LOG-API-KEY');
  settings.getRuntimeConfig.mockRejectedValue(error);
  await expect(client.createChatCompletion(options)).rejects.toBe(error);
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')[0]).toMatchObject({
    event: 'ai_model_call_failed',
    requestId: options.requestId,
    phase: 'configuration',
    status: null,
  });
  expectNoSensitiveLogs();
});

test('disabled model configuration cannot be mistaken for a provider call', async () => {
  settings.getRuntimeConfig.mockResolvedValue({ ...config, enabled: false });
  await expect(client.createChatCompletion(options)).rejects.toBeInstanceOf(Error);
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')[0]).toMatchObject({
    event: 'ai_model_call_failed',
    phase: 'configuration',
    code: 'AI_NOT_CONFIGURED',
  });
  expectNoSensitiveLogs();
});

test('cancelling a pending settings read removes its listener and never starts a late provider request', async () => {
  let finishSettings;
  settings.getRuntimeConfig.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSettings = resolve;
      })
  );
  const controller = new AbortController();
  const reason = Object.assign(new Error('UPSTREAM-SECRET'), { code: 'SESSION_CHANGED' });
  const pending = client.createChatCompletion({ ...options, signal: controller.signal });
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  finishSettings(config);
  await Promise.resolve();
  await Promise.resolve();
  expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')).toHaveLength(1);
  expect(logs('warn')[0]).toMatchObject({ code: 'SESSION_CHANGED', phase: 'configuration' });
  expectNoSensitiveLogs();
});

test('expired settings deadlines never turn into a provider start when settings settle late', async () => {
  let finishSettings;
  settings.getRuntimeConfig.mockImplementation(
    () =>
      new Promise((resolve) => {
        finishSettings = resolve;
      })
  );
  await expect(client.createChatCompletion({ ...options, timeoutMs: 20 })).rejects.toMatchObject({
    code: 'ETIMEDOUT',
  });
  finishSettings(config);
  await Promise.resolve();
  await Promise.resolve();
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')).toHaveLength(1);
  expect(logs('warn')[0]).toMatchObject({ code: 'ETIMEDOUT', phase: 'configuration' });
  expectNoSensitiveLogs();
});

test('an invalid message list is rejected before logging a provider start', async () => {
  await expect(client.createChatCompletion({ ...options, messages: [] })).rejects.toBeInstanceOf(
    Error
  );
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')[0]).toMatchObject({ code: 'AI_INVALID_REQUEST', phase: 'validation' });
});

test('pre-cancelled requests never log a provider start or issue an HTTP request', async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    client.createChatCompletion({ ...options, signal: controller.signal })
  ).rejects.toMatchObject({ code: 'ABORT_ERR' });
  expect(httpPost).not.toHaveBeenCalled();
  expect(logger.info).not.toHaveBeenCalled();
  expect(logs('warn')[0]).toMatchObject({
    event: 'ai_model_call_failed',
    code: 'ABORT_ERR',
    requestId: options.requestId,
  });
  expectNoSensitiveLogs();
});

test('a cancellation after an HTTP response cannot be logged as a completed provider call', async () => {
  const controller = new AbortController();
  httpPost.mockImplementation(async () => {
    controller.abort();
    return providerResponse();
  });
  await expect(
    client.createChatCompletion({ ...options, signal: controller.signal })
  ).rejects.toMatchObject({ code: 'ABORT_ERR' });
  expect(logs()).toHaveLength(1);
  expect(logs('warn')[0]).toMatchObject({
    event: 'ai_model_call_failed',
    code: 'ABORT_ERR',
    status: 200,
    returnedModel: 'provider-model-version',
  });
  expectNoSensitiveLogs();
});

test('logs only finite token counters and safe model identifiers from provider metadata', async () => {
  httpPost.mockResolvedValue(
    providerResponse({
      model: 'https://do-not-log-provider.invalid?secret=UPSTREAM-SECRET',
      usage: {
        prompt_tokens: 'UPSTREAM-SECRET',
        completion_tokens: -10,
        total_tokens: Infinity,
        reasoning_tokens: { secret: 'UPSTREAM-SECRET' },
      },
    })
  );
  await client.createChatCompletion(options);
  expect(logs()[1]).toMatchObject({
    returnedModel: null,
    usage: { prompt_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, total_tokens: 0 },
  });
  expectNoSensitiveLogs();
});

test('preserves nested reasoning usage in the reply and call evidence without logging other provider metadata', async () => {
  httpPost.mockResolvedValue(
    providerResponse({
      usage: {
        prompt_tokens: 100,
        completion_tokens: 30,
        total_tokens: 130,
        completion_tokens_details: { reasoning_tokens: 12, secret: 'UPSTREAM-SECRET' },
      },
      secret: 'UPSTREAM-SECRET',
    })
  );
  const result = await client.createChatCompletion(options);
  expect(result.usage).toEqual({
    prompt_tokens: 100,
    completion_tokens: 30,
    total_tokens: 130,
    reasoning_tokens: 12,
  });
  expect(logs()[1].usage).toEqual({
    prompt_tokens: 100,
    completion_tokens: 30,
    total_tokens: 130,
    reasoning_tokens: 12,
  });
  expectNoSensitiveLogs();
});

test('logger failures do not turn a valid provider response into a failed business request', async () => {
  logger.info.mockImplementation(() => {
    throw new Error('synthetic logger failure');
  });
  await expect(client.createChatCompletion(options)).resolves.toMatchObject({ content: 'ok' });
  expect(httpPost).toHaveBeenCalledTimes(1);
});

test('logger failures do not replace the original provider error', async () => {
  const error = Object.assign(new Error('synthetic provider failure'), {
    code: 'CERT_HAS_EXPIRED',
  });
  logger.info.mockImplementation(() => {
    throw new Error('synthetic logger failure');
  });
  logger.warn.mockImplementation(() => {
    throw new Error('synthetic logger failure');
  });
  httpPost.mockRejectedValue(error);
  await expect(client.createChatCompletion(options)).rejects.toBe(error);
  expect(httpPost).toHaveBeenCalledTimes(1);
});
