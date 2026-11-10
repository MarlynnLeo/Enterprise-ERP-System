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

test('save locks and reads within the transaction, persists atomically and keeps an omitted key', async () => {
  const result = await Settings.saveConfig({ temperature: 0.2 });
  expect(pool.query).not.toHaveBeenCalled();
  expect(connection.query.mock.calls[0][0]).toContain('FOR UPDATE');
  expect(connection.beginTransaction.mock.invocationCallOrder[0]).toBeLessThan(
    connection.query.mock.invocationCallOrder[0]
  );
  expect(connection.query.mock.calls[1][1]).toContain('test-secret-key');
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
