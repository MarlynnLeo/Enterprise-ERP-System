jest.mock('../../src/config/db', () => ({ pool: { query: jest.fn(), getConnection: jest.fn() } }));
jest.mock('../../src/utils/httpClient', () => ({ httpGet: jest.fn(), httpPost: jest.fn() }));
jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn() } }));
const { pool } = require('../../src/config/db');
const { httpGet, httpPost } = require('../../src/utils/httpClient');
const Settings = require('../../src/services/ai/AiSettingsService');
const env = { ...process.env };
let connection;
const rows = () => [
  { key: 'ai_provider', value: 'openai' },
  { key: 'ai_api_url', value: 'https://example.com/v1/chat/completions' },
  { key: 'ai_model', value: 'test-model' },
  { key: 'ai_api_key', value: 'test-secret-key' },
  { key: 'ai_allow_remote', value: 'true' },
];
beforeEach(() => {
  jest.resetAllMocks();
  for (const key of Object.keys(process.env))
    if (/^(AI_|NVIDIA_|OLLAMA_)/.test(key)) delete process.env[key];
  pool.query.mockResolvedValue([rows()]);
  connection = {
    query: jest.fn().mockResolvedValue([rows()]),
    beginTransaction: jest.fn(),
    commit: jest.fn(),
    rollback: jest.fn(),
    release: jest.fn(),
    destroy: jest.fn(),
  };
  pool.getConnection.mockResolvedValue(connection);
});
afterEach(() => {
  process.env = { ...env };
});

test('public configuration never returns a credential or embedded default credential', async () => {
  const config = await Settings.getConfig();
  expect(config).toMatchObject({ hasApiKey: true, maskedApiKey: '********' });
  expect(JSON.stringify(config)).not.toContain('test-secret-key');
  expect(config).not.toHaveProperty('apiKey');
  pool.query.mockResolvedValue([[]]);
  expect(await Settings.getConfig()).toMatchObject({ hasApiKey: false, allowRemote: false });
});

test('saved configuration overrides deployment defaults without changing process.env', async () => {
  process.env.AI_MODEL = 'deployment-model';
  expect(await Settings.getRuntimeConfig()).toMatchObject({
    model: 'test-model',
    apiKey: 'test-secret-key',
  });
  expect(process.env.AI_MODEL).toBe('deployment-model');
});

test('saved Top P is public and overrides each deployment environment', async () => {
  pool.query.mockResolvedValue([[...rows(), { key: 'ai_top_p', value: '0.65' }]]);
  for (const value of ['0.95', '1']) {
    process.env.AI_TOP_P = value;
    expect(await Settings.getRuntimeConfig()).toMatchObject({ topP: 0.65 });
    expect(await Settings.getConfig()).toMatchObject({ topP: 0.65 });
    expect(process.env.AI_TOP_P).toBe(value);
  }
  expect(pool.query.mock.calls[0][1]).toContain('ai_top_p');
});

test.each([0, 0.65, 1])(
  'Top P %s survives save and reload from a different deployment',
  async (topP) => {
    const result = await Settings.saveConfig({ topP });
    expect(result.data.topP).toBe(topP);
    const values = connection.query.mock.calls[1][1];
    const savedRows = [];
    for (let index = 0; index < values.length; index += 3) {
      savedRows.push({ key: values[index], value: values[index + 1] });
    }
    expect(savedRows).toContainEqual({ key: 'ai_top_p', value: String(topP) });
    process.env.AI_TOP_P = '0.9';
    pool.query.mockResolvedValue([savedRows]);
    expect(await Settings.getConfig()).toMatchObject({ topP });
  }
);

test('legacy settings use the environment default and persist it on the next save', async () => {
  process.env.AI_TOP_P = '0.85';
  expect(await Settings.getConfig()).toMatchObject({ topP: 0.85 });
  expect((await Settings.saveConfig({ temperature: 0.2 })).data.topP).toBe(0.85);
  const values = connection.query.mock.calls[1][1];
  expect(values.slice(values.indexOf('ai_top_p'), values.indexOf('ai_top_p') + 2)).toEqual([
    'ai_top_p',
    '0.85',
  ]);
});

test('a client omitting Top P retains the persisted value', async () => {
  process.env.AI_TOP_P = '1';
  connection.query.mockResolvedValue([[...rows(), { key: 'ai_top_p', value: '0.7' }]]);
  expect((await Settings.saveConfig({ model: 'updated-model' })).data.topP).toBe(0.7);
});

test('model requests from different deployments use the same saved Top P', async () => {
  const client = require('../../src/services/ai/UnifiedAIClient');
  pool.query.mockResolvedValue([[...rows(), { key: 'ai_top_p', value: '0.6' }]]);
  httpPost.mockResolvedValue({
    status: 200,
    data: { choices: [{ message: { content: 'ok' } }] },
  });
  for (const value of ['0.95', '1']) {
    process.env.AI_TOP_P = value;
    await client.createChatCompletion({ messages: [{ role: 'user', content: 'hello' }] });
    expect(httpPost.mock.lastCall[1]).toMatchObject({ model: 'test-model', top_p: 0.6 });
  }
});

test('save locks and reads within the transaction, encrypts api key at rest, and keeps an omitted key', async () => {
  const result = await Settings.saveConfig({ temperature: 0.2 });
  expect(pool.query).not.toHaveBeenCalled();
  expect(connection.query.mock.calls[0][0]).toContain('FOR UPDATE');
  expect(connection.beginTransaction.mock.invocationCallOrder[0]).toBeLessThan(
    connection.query.mock.invocationCallOrder[0]
  );
  const persistedParams = connection.query.mock.calls[1][1];
  const savedKeyValue = persistedParams[persistedParams.indexOf('ai_api_key') + 1];
  expect(savedKeyValue).toMatch(/^enc:v1:[a-f0-9]{24}:[a-f0-9]{32}:[a-f0-9]+$/);
  expect(savedKeyValue).not.toContain('test-secret-key');
  // Encrypted key round-trips back to plaintext in getRuntimeConfig
  pool.query.mockResolvedValueOnce([
    rows().map((row) => (row.key === 'ai_api_key' ? { ...row, value: savedKeyValue } : row)),
  ]);
  expect((await Settings.getRuntimeConfig()).apiKey).toBe('test-secret-key');
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.release).toHaveBeenCalledTimes(1);
  expect(result.data).not.toHaveProperty('apiKey');
});

test('persistence failure rolls back and never claims success', async () => {
  connection.query.mockResolvedValueOnce([rows()]).mockRejectedValueOnce(new Error('write failed'));
  await expect(Settings.saveConfig({ model: 'other-model' })).rejects.toThrow('write failed');
  expect(connection.rollback).toHaveBeenCalled();
  expect(connection.commit).not.toHaveBeenCalled();
  expect(connection.release).toHaveBeenCalled();
});

test('a failed rollback discards the connection and preserves the original save error', async () => {
  const original = new Error('write failed');
  connection.query.mockResolvedValueOnce([rows()]).mockRejectedValueOnce(original);
  connection.rollback.mockRejectedValueOnce(new Error('rollback disconnected'));
  await expect(Settings.saveConfig({ model: 'other-model' })).rejects.toBe(original);
  expect(connection.release).not.toHaveBeenCalled();
  expect(connection.destroy).toHaveBeenCalledTimes(1);
  expect(connection.commit).not.toHaveBeenCalled();
});

test('connection cleanup cannot report a committed configuration as unsaved', async () => {
  connection.release.mockImplementationOnce(() => {
    throw new Error('release failed');
  });
  const result = await Settings.saveConfig({ model: 'saved-model' });
  expect(result).toMatchObject({ success: true, data: { model: 'saved-model' } });
  expect(connection.commit).toHaveBeenCalledTimes(1);
  expect(connection.rollback).not.toHaveBeenCalled();
  expect(connection.destroy).toHaveBeenCalledTimes(1);
});

test('an unacknowledged commit remains an error even when rollback also fails', async () => {
  const original = new Error('commit response lost');
  connection.commit.mockRejectedValueOnce(original);
  connection.rollback.mockRejectedValueOnce(new Error('rollback disconnected'));
  await expect(Settings.saveConfig({ model: 'other-model' })).rejects.toBe(original);
  expect(connection.destroy).toHaveBeenCalledTimes(1);
  expect(connection.release).not.toHaveBeenCalled();
});

test.each([
  { temperature: -1 },
  { topP: -0.01 },
  { topP: 1.01 },
  { topP: '0.9' },
  { topP: Infinity },
  { topP: NaN },
  { maxTokens: Infinity },
  { timeoutMs: 0 },
  { allowRemote: 'true' },
  { apiKey: 'key\nAI_ALLOW_REMOTE=true' },
  { baseUrl: 'file:///secret' },
])('invalid settings are rejected: %j', async (payload) => {
  await expect(Settings.saveConfig(payload)).rejects.toMatchObject({ statusCode: 400 });
  expect(connection.commit).not.toHaveBeenCalled();
});

test('connection tests cannot forward the saved key to a changed origin', async () => {
  await expect(
    Settings.testConnection({ baseUrl: 'https://other.example/v1' })
  ).rejects.toMatchObject({ statusCode: 400 });
  expect(httpPost).not.toHaveBeenCalled();
});

test('explicit key replacement supports a new provider and bounded connection probes', async () => {
  httpPost.mockResolvedValue({
    status: 200,
    data: { choices: [{ message: { content: 'connected' } }] },
  });
  httpGet.mockResolvedValue({ status: 404, data: {} });
  expect(
    await Settings.testConnection({ baseUrl: 'https://other.example/v1', apiKey: 'other-key' })
  ).toMatchObject({ connected: true });
  expect(httpPost).toHaveBeenCalledWith(
    'https://other.example/v1/chat/completions',
    expect.any(Object),
    expect.objectContaining({
      timeout: 15000,
      retries: 0,
      maxResponseBytes: 1048576,
      headers: { Authorization: 'Bearer other-key' },
    })
  );
});

test('explicit key clearing does not revive an environment fallback credential', async () => {
  process.env.NVIDIA_API_KEY = 'deployment-key';
  const result = await Settings.saveConfig({ clearApiKey: true });
  expect(result.data.hasApiKey).toBe(false);
  expect(connection.query.mock.calls[1][1]).not.toContain('deployment-key');
});

test('remote calls remain disabled unless the administrator explicitly enables them', async () => {
  pool.query.mockResolvedValue([
    rows().map((row) => (row.key === 'ai_allow_remote' ? { ...row, value: 'false' } : row)),
  ]);
  await expect(Settings.testConnection({})).rejects.toThrow('AI_ALLOW_REMOTE=true');
  expect(httpPost).not.toHaveBeenCalled();
});

test('provider response errors cannot expose raw response bodies', async () => {
  httpPost.mockResolvedValue({ status: 401, data: { error: 'test-secret-key' } });
  const result = await Settings.testConnection({});
  expect(result.connected).toBe(false);
  expect(JSON.stringify(result)).not.toContain('test-secret-key');
});

test.each([undefined, '', 'not-yet-known', { invalidForChat: true }])(
  'model discovery directly requests /models without requiring model %j',
  async (model) => {
    httpGet.mockResolvedValue({
      status: 200,
      data: { data: [{ id: 'model-a' }, { id: 'model-b' }] },
    });
    const payload = { baseUrl: 'https://example.com/v1', model, temperature: null, maxTokens: 0 };
    expect(await Settings.fetchModels(payload)).toMatchObject({
      connected: true,
      availableModels: ['model-a', 'model-b'],
    });
    expect(httpGet).toHaveBeenCalledWith(
      'https://example.com/v1/models',
      expect.objectContaining({
        timeout: 15000,
        retries: 0,
        maxResponseBytes: 1048576,
        headers: { Authorization: 'Bearer test-secret-key' },
      })
    );
    expect(httpGet).toHaveBeenCalledTimes(1);
    expect(httpPost).not.toHaveBeenCalled();
    expect(pool.getConnection).not.toHaveBeenCalled();
  }
);

test('model discovery works for a local provider with no saved model or API key', async () => {
  process.env.OLLAMA_HOST = 'http://localhost:11434';
  pool.query.mockResolvedValue([
    [
      { key: 'ai_provider', value: 'ollama' },
      { key: 'ai_api_url', value: 'http://localhost:11434/v1/chat/completions' },
      { key: 'ai_model', value: '' },
      { key: 'ai_api_key', value: '' },
      { key: 'ai_allow_remote', value: 'false' },
    ],
  ]);
  expect(await Settings.getRuntimeConfig()).toMatchObject({ model: '', enabled: false });
  httpGet.mockResolvedValue({ status: 200, data: { data: [{ id: 'new-local-model' }] } });
  expect(await Settings.fetchModels({ model: '' })).toMatchObject({
    connected: true,
    availableModels: ['new-local-model'],
  });
  expect(httpGet).toHaveBeenCalledWith(
    'http://localhost:11434/v1/models',
    expect.objectContaining({ headers: {} })
  );
  expect(httpPost).not.toHaveBeenCalled();
});

test.each([
  { baseUrl: 'file:///secret' },
  { baseUrl: 'https://user:pass@example.com/v1' },
  { baseUrl: 'https://example.com/v1?apiKey=secret' },
  { apiKey: 'key\nInjected: value' },
  { apiKey: 'a'.repeat(4097) },
  { timeoutMs: 0 },
  { allowRemote: 'true' },
])('invalid connection settings stop model discovery: %j', async (payload) => {
  await expect(Settings.fetchModels(payload)).rejects.toMatchObject({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
  });
  expect(httpGet).not.toHaveBeenCalled();
  expect(httpPost).not.toHaveBeenCalled();
});

test('model discovery cannot send a saved key to a different origin', async () => {
  await expect(
    Settings.fetchModels({ baseUrl: 'https://other.example/v1', model: '' })
  ).rejects.toMatchObject({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
  });
  expect(httpGet).not.toHaveBeenCalled();
  httpGet.mockResolvedValue({ status: 200, data: { data: [{ id: 'other-model' }] } });
  expect(
    await Settings.fetchModels({
      baseUrl: 'https://other.example/v1',
      apiKey: 'other-key',
      model: '',
    })
  ).toMatchObject({
    connected: true,
    availableModels: ['other-model'],
  });
  expect(httpGet.mock.calls[0][1].headers).toEqual({ Authorization: 'Bearer other-key' });
});

test('model discovery checks remote opt-in and required credentials independently of the model', async () => {
  await expect(Settings.fetchModels({ allowRemote: false, model: '' })).rejects.toMatchObject({
    statusCode: 400,
  });
  await expect(Settings.fetchModels({ clearApiKey: true, model: '' })).rejects.toMatchObject({
    statusCode: 400,
  });
  expect(httpGet).not.toHaveBeenCalled();
});

test('model discovery bounds and deduplicates the returned model identities', async () => {
  httpGet.mockResolvedValue({
    status: 200,
    data: {
      data: [
        null,
        {},
        { id: 91 },
        { id: '' },
        { id: ' ' },
        { id: 'bad\nmodel' },
        { id: 'x'.repeat(201) },
        { id: ' model-a ' },
        { id: 'model-a' },
        ...Array.from({ length: 300 }, (_, i) => ({ id: `model-${i}` })),
      ],
    },
  });
  const result = await Settings.fetchModels({ timeoutMs: 1000 });
  expect(result.availableModels).toHaveLength(200);
  expect(result.availableModels[0]).toBe('model-a');
  expect(new Set(result.availableModels).size).toBe(200);
  expect(httpGet.mock.calls[0][1].timeout).toBe(1000);
  expect(JSON.stringify(result)).not.toContain('test-secret-key');
});

test.each([
  { status: 401, data: { error: 'test-secret-key' } },
  { status: 404, data: { error: 'private-provider-body' } },
  { status: 200, data: { data: 'invalid-list' } },
])('upstream model discovery errors use the safe error contract: %j', async (response) => {
  httpGet.mockResolvedValue(response);
  const error = await Settings.fetchModels({}).catch((failure) => failure);
  expect(error).toMatchObject({ statusCode: 503, code: 'AI_MODELS_DISCOVERY_FAILED' });
  expect(error.message).not.toMatch(/test-secret-key|private-provider-body/);
  expect(httpGet).toHaveBeenCalledTimes(1);
  expect(httpPost).not.toHaveBeenCalled();
});

test('failed model discovery hides provider error text and an empty valid list remains distinguishable', async () => {
  httpGet.mockRejectedValueOnce(new Error('test-secret-key private-provider-body'));
  await expect(Settings.fetchModels({})).rejects.toMatchObject({
    statusCode: 503,
    code: 'AI_MODELS_DISCOVERY_FAILED',
    message: '模型列表获取失败，请检查地址、网络和服务配置',
  });
  httpGet.mockResolvedValue({ status: 200, data: { data: [] } });
  expect(await Settings.fetchModels({})).toMatchObject({
    connected: true,
    availableModels: [],
    message: 'AI 服务已连接，但未返回可用模型',
  });
});

test('the selected model chat test is independent from model discovery', async () => {
  httpPost.mockResolvedValue({
    status: 200,
    data: { choices: [{ message: { content: 'connected' } }] },
  });
  expect(await Settings.testConnection({ model: 'test-model' })).toMatchObject({
    connected: true,
    availableModels: [],
  });
  expect(httpPost).toHaveBeenCalledTimes(1);
  expect(httpGet).not.toHaveBeenCalled();
});

test('connection testing uses the submitted Top P without persisting it', async () => {
  httpPost.mockResolvedValue({
    status: 200,
    data: { choices: [{ message: { content: 'connected' } }] },
  });
  expect(await Settings.testConnection({ topP: 0.75 })).toMatchObject({ connected: true });
  expect(httpPost.mock.lastCall[1]).toMatchObject({ top_p: 0.75 });
  expect(pool.getConnection).not.toHaveBeenCalled();
});

test.each([
  'http://127.0.0.1:8080/v1',
  'http://localhost:11434/v1',
  'http://[::1]:11434/v1',
  'http://0.0.0.0:8080/v1',
  'http://10.0.0.1/v1',
  'http://172.16.0.1/v1',
  'http://192.168.1.1/v1',
  'http://169.254.169.254/latest/meta-data',
  'http://[fe80::1]/v1',
  'http://[fc00::1]/v1',
  'http://redis:6379/v1',
  'http://mysql:3306/v1',
  'http://backend:3000/v1',
])(
  'rejects SSRF target %s unless matching server OLLAMA_HOST/OLLAMA_API_URL origin',
  async (baseUrl) => {
    await expect(Settings.saveConfig({ baseUrl, apiKey: 'new-key' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
    await expect(Settings.testConnection({ baseUrl, apiKey: 'new-key' })).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
    await expect(
      Settings.fetchAvailableModels({ baseUrl, apiKey: 'new-key' })
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'VALIDATION_ERROR',
    });
    expect(httpPost).not.toHaveBeenCalled();
    expect(httpGet).not.toHaveBeenCalled();
  }
);

test('converges non-JSON or raw internal HTTP responses in testConnection and fetchAvailableModels', async () => {
  httpPost.mockResolvedValueOnce({
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8' },
    data: '<html><body>Internal Admin Console SECRET_TOKEN</body></html>',
  });
  const htmlProbe = await Settings.testConnection({});
  expect(htmlProbe.connected).toBe(false);
  expect(htmlProbe.reply).toBe('');
  expect(JSON.stringify(htmlProbe)).not.toContain('SECRET_TOKEN');

  httpPost.mockResolvedValueOnce({
    status: 200,
    headers: { 'content-type': 'application/json' },
    data: { choices: [{ message: { content: '<html><body>Internal</body></html>' } }] },
  });
  const htmlContentProbe = await Settings.testConnection({});
  expect(htmlContentProbe.connected).toBe(false);
  expect(htmlContentProbe.reply).toBe('');

  httpGet.mockResolvedValueOnce({
    status: 200,
    headers: { 'content-type': 'text/plain' },
    data: '+PONG redis_version:7.2.0',
  });
  await expect(Settings.fetchAvailableModels({})).rejects.toMatchObject({
    statusCode: 503,
    code: 'AI_MODELS_DISCOVERY_FAILED',
  });

  const ssrfRebind = Object.assign(new Error('DNS rebinding blocked'), { code: 'SSRF_BLOCKED' });
  httpPost.mockRejectedValueOnce(ssrfRebind);
  await expect(Settings.testConnection({})).rejects.toMatchObject({
    statusCode: 400,
    code: 'VALIDATION_ERROR',
  });
});

test('testConnection maps model_not_found, auth, and rate-limit failures to safe actionable messages', async () => {
  httpPost.mockResolvedValueOnce({
    status: 404,
    data: {
      error: {
        code: 'model_not_found',
        message: "The model 'test-model' does not exist. raw-secret-marker",
      },
    },
  });
  const missingModel = await Settings.testConnection({});
  expect(missingModel).toMatchObject({
    connected: false,
    statusCode: 404,
    message: '模型「test-model」不存在，请点击「获取模型」重新选择可用模型（HTTP 404）',
  });
  expect(JSON.stringify(missingModel)).not.toContain('raw-secret-marker');

  httpPost.mockResolvedValueOnce({
    status: 401,
    data: { error: { message: 'invalid test-secret-key' } },
  });
  const unauthorized = await Settings.testConnection({});
  expect(unauthorized).toMatchObject({
    connected: false,
    statusCode: 401,
    message: 'AI 认证失败（HTTP 401），请检查 API 密钥或模型访问权限',
  });
  expect(JSON.stringify(unauthorized)).not.toContain('test-secret-key');

  httpPost.mockResolvedValueOnce({
    status: 429,
    data: { error: { message: 'quota exhausted secret-billing-id' } },
  });
  const throttled = await Settings.testConnection({});
  expect(throttled).toMatchObject({
    connected: false,
    statusCode: 429,
    message: 'AI 服务限流或额度不足（HTTP 429），请稍后重试',
  });
  expect(JSON.stringify(throttled)).not.toContain('secret-billing-id');
});
