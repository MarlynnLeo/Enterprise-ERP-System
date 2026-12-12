jest.mock('../../src/middleware/authEnhanced', () => ({
  authenticateToken: (req, res, next) => {
    const testHeader = req.headers['x-test-user'];
    if (!testHeader) return res.status(401).json({ success: false, message: '未提供认证令牌' });
    if (testHeader === 'user-id-only') {
      req.user = { userId: 9 };
      return next();
    }
    req.user = { id: 7 };
    next();
  },
}));
jest.mock('../../src/middleware/rateLimiter', () => ({
  aiLimiter: jest.fn((_req, _res, next) => next()),
}));
jest.mock('../../src/services/PermissionService', () => ({ getUserPermissions: jest.fn() }));
jest.mock('../../src/services/DataScopeService', () => ({ attachRequestScope: jest.fn() }));
jest.mock('../../src/services/ai/AiSettingsService', () => ({
  getConfig: jest.fn(),
  saveConfig: jest.fn(),
  testConnection: jest.fn(),
  fetchModels: jest.fn(),
}));
jest.mock('../../src/services/ai/AIChatHistoryService', () => ({
  chat: jest.fn(),
  get: jest.fn(),
  clear: jest.fn(),
  listSessions: jest.fn(),
  createSession: jest.fn(),
  deleteSession: jest.fn(),
}));
jest.mock('../../src/services/ai/KaconErpTools', () => ({
  confirmWriteSqlOperation: jest.fn(),
  cancelWriteSqlOperation: jest.fn(),
  getWriteSqlOperation: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));

const express = require('express');
const request = require('supertest');
const permissions = require('../../src/services/PermissionService');
const settings = require('../../src/services/ai/AiSettingsService');
const history = require('../../src/services/ai/AIChatHistoryService');
const tools = require('../../src/services/ai/KaconErpTools');
const { aiLimiter } = require('../../src/middleware/rateLimiter');

const app = express();
app.use(express.json());
app.use('/ai-agent', require('../../src/routes/aiAgentRoutes'));

beforeEach(() => {
  jest.resetAllMocks();
  permissions.getUserPermissions.mockResolvedValue([]);
  settings.getConfig.mockResolvedValue({ hasApiKey: true, maskedApiKey: '********' });
  settings.saveConfig.mockResolvedValue({ data: {}, message: 'saved' });
  settings.testConnection.mockResolvedValue({ connected: true });
  settings.fetchModels.mockResolvedValue({
    connected: true,
    availableModels: ['deepseek-v4.1-flash-1017'],
    message: '模型列表已获取',
  });
  aiLimiter.mockImplementation((_req, _res, next) => next());
});

test.each(['get', 'post'])('configuration %s requires authenticated permission', async (method) => {
  expect((await request(app)[method]('/ai-agent/config')).status).toBe(401);
  expect((await request(app)[method]('/ai-agent/config').set('x-test-user', '7')).status).toBe(403);
  expect(settings.getConfig).not.toHaveBeenCalled();
  expect(settings.saveConfig).not.toHaveBeenCalled();
});

test('read permission cannot save, test, or fetch models', async () => {
  permissions.getUserPermissions.mockResolvedValue(['system:settings:read']);
  expect((await request(app).get('/ai-agent/config').set('x-test-user', '7')).status).toBe(200);
  for (const path of ['/config', '/config/test', '/config/models']) {
    expect(
      (
        await request(app)
          .post(`/ai-agent${path}`)
          .set('x-test-user', '7')
          .send({ baseUrl: 'https://other.example' })
      ).status
    ).toBe(403);
  }
});

test('write permission can save, test, and fetch models', async () => {
  permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
  expect(
    (await request(app).post('/ai-agent/config').set('x-test-user', '7').send({ model: 'test' }))
      .status
  ).toBe(200);
  expect(
    (
      await request(app)
        .post('/ai-agent/config/test')
        .set('x-test-user', '7')
        .send({ model: 'test' })
    ).status
  ).toBe(200);
  expect(
    (await request(app).post('/ai-agent/config/models').set('x-test-user', '7').send({})).status
  ).toBe(200);
});

test('chat and history require authentication and set Cache-Control: no-store', async () => {
  expect((await request(app).post('/ai-agent/chat').send({ message: 'hi' })).status).toBe(401);
  expect((await request(app).get('/ai-agent/history')).status).toBe(401);
  expect((await request(app).delete('/ai-agent/history')).status).toBe(401);

  history.chat.mockResolvedValue({ reply: 'ok', toolSteps: [], pendingOperations: [] });
  const chatRes = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', '7')
    .send({ message: '查销售' });
  expect(chatRes.status).toBe(200);
  expect(chatRes.headers['cache-control']).toBe('no-store');
  expect(chatRes.body.data.reply).toBe('ok');

  history.get.mockResolvedValue({ messages: [], hasMore: false, generation: 1, total: 0 });
  const histRes = await request(app).get('/ai-agent/history').set('x-test-user', '7');
  expect(histRes.status).toBe(200);
  expect(histRes.headers['cache-control']).toBe('no-store');

  history.clear.mockResolvedValue({ generation: 2 });
  const clearRes = await request(app).delete('/ai-agent/history').set('x-test-user', '7');
  expect(clearRes.status).toBe(200);
  expect(clearRes.body.data).toEqual({ generation: 2 });
});

test('write-SQL operation confirm, cancel, and get routes require auth and delegate cleanly', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  expect((await request(app).post(`/ai-agent/operations/${id}/confirm`).send({})).status).toBe(401);
  expect((await request(app).post(`/ai-agent/operations/${id}/cancel`)).status).toBe(401);
  expect((await request(app).get(`/ai-agent/operations/${id}`)).status).toBe(401);

  tools.confirmWriteSqlOperation.mockResolvedValue({
    operationId: id,
    status: 'completed',
    affectedRows: 1,
  });
  const confirmed = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'tok' });
  expect(confirmed.status).toBe(200);
  expect(confirmed.body.data).toMatchObject({ operationId: id, status: 'completed' });

  tools.cancelWriteSqlOperation.mockResolvedValue({ operationId: id, status: 'cancelled' });
  const cancelled = await request(app)
    .post(`/ai-agent/operations/${id}/cancel`)
    .set('x-test-user', '7');
  expect(cancelled.status).toBe(200);
  expect(cancelled.body.data).toMatchObject({ operationId: id, status: 'cancelled' });

  tools.getWriteSqlOperation.mockResolvedValue({ operationId: id, status: 'completed' });
  const fetched = await request(app).get(`/ai-agent/operations/${id}`).set('x-test-user', '7');
  expect(fetched.status).toBe(200);
});

test('production 503 responses preserve sanitized AI guidance without leaking raw internal details', async () => {
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  try {
    history.chat.mockRejectedValueOnce(
      Object.assign(new Error('connect ETIMEDOUT 54.254.6.175:443'), {
        code: 'ETIMEDOUT',
        statusCode: 503,
      })
    );
    const timedOut = await request(app)
      .post('/ai-agent/chat')
      .set('x-test-user', '7')
      .send({ message: '查销售' });
    expect(timedOut.status).toBe(503);
    expect(timedOut.body).toMatchObject({
      success: false,
      code: 'ETIMEDOUT',
      errorCode: 'ETIMEDOUT',
      message: 'AI 服务上游网络连接异常或被对端重置，已自动重试未果，请稍后重新发送。',
    });
    expect(timedOut.text).not.toContain('54.254.6.175');

    history.chat.mockRejectedValueOnce(
      Object.assign(new Error('AI provider API error: HTTP 404 - secret-upstream-body'), {
        status: 404,
        data: { error: { code: 'model_not_found', message: 'model missing secret-upstream-body' } },
      })
    );
    const missingModel = await request(app)
      .post('/ai-agent/chat')
      .set('x-test-user', '7')
      .send({ message: '查销售' });
    expect(missingModel.status).toBe(503);
    expect(missingModel.body).toMatchObject({
      success: false,
      message: '当前配置的 AI 模型不存在，请在 AI 设置中点击「获取模型」重新选择可用模型。',
    });
    expect(missingModel.text).not.toContain('secret-upstream-body');

    history.chat.mockRejectedValueOnce(new Error('SELECT * FROM secret_table WHERE key=1'));
    const internalErr = await request(app)
      .post('/ai-agent/chat')
      .set('x-test-user', '7')
      .send({ message: '查销售' });
    expect(internalErr.status).toBe(503);
    expect(internalErr.body).toMatchObject({
      success: false,
      message: 'AI 服务暂时不可用，请稍后重试',
    });
    expect(internalErr.text).not.toContain('secret_table');
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('POST /ai-agent/chat rejects empty message with 400 and supports SSE streaming mode', async () => {
  const badRes = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', '7')
    .send({ message: '   ', stream: true });
  expect(badRes.status).toBe(400);

  history.chat.mockImplementationOnce(async (_userId, _msg, _opts, hooks) => {
    hooks.onEvent({ type: 'tool_start', step: { id: 's1', title: '执行只读 SQL 查询', status: 'running' } });
    hooks.onEvent({ type: 'tool_end', step: { id: 's1', ok: true, status: 'completed', durationMs: 12 } });
    hooks.onEvent({ type: 'reply_chunk', delta: '当前排产正常', content: '当前排产正常' });
    return {
      reply: '当前排产正常',
      model: 'deepseek-v4.1-flash-1017',
      toolSteps: [{ id: 's1', ok: true, durationMs: 12 }],
      pendingOperations: [],
    };
  });

  const sseRes = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', '7')
    .send({ message: '查排产', stream: true });

  expect(sseRes.status).toBe(200);
  expect(sseRes.headers['content-type']).toContain('text/event-stream');
  expect(sseRes.headers['x-accel-buffering']).toBe('no');
  expect(sseRes.text).toContain('"type":"tool_start"');
  expect(sseRes.text).toContain('"type":"reply_chunk"');
  expect(sseRes.text).toContain('"type":"done"');
});

test('GET and POST /ai-agent/sessions require auth, disable cache, and manage conversation sessions', async () => {
  expect((await request(app).get('/ai-agent/sessions')).status).toBe(401);
  expect((await request(app).post('/ai-agent/sessions')).status).toBe(401);

  history.listSessions.mockResolvedValueOnce({
    currentGeneration: 3,
    activeGeneration: 3,
    sessions: [{ generation: 3, title: '查排产', messageCount: 4, isDraft: false }],
  });
  const listRes = await request(app).get('/ai-agent/sessions').set('x-test-user', '7');
  expect(listRes.status).toBe(200);
  expect(listRes.headers['cache-control']).toBe('no-store');
  expect(listRes.body.data.sessions).toHaveLength(1);

  history.createSession.mockResolvedValueOnce({
    generation: 4,
    title: '新对话',
    messageCount: 0,
    isDraft: true,
    reusedEmpty: false,
  });
  const createRes = await request(app).post('/ai-agent/sessions').set('x-test-user', '7');
  expect(createRes.status).toBe(200);
  expect(createRes.body.data).toMatchObject({ generation: 4, title: '新对话', isDraft: true });

  expect((await request(app).delete('/ai-agent/sessions/4')).status).toBe(401);
  history.deleteSession.mockResolvedValueOnce({
    deletedGeneration: 4,
    deletedMessages: 2,
    currentGeneration: 3,
    activeGeneration: 3,
  });
  const delRes = await request(app).delete('/ai-agent/sessions/4').set('x-test-user', '7');
  expect(delRes.status).toBe(200);
  expect(delRes.body.data).toMatchObject({ deletedGeneration: 4, activeGeneration: 3 });
});
