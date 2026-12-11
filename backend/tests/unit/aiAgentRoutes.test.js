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
  import: jest.fn(),
  updateOperation: jest.fn(),
}));
jest.mock('../../src/services/ai/AIMutationOperationService', () => ({
  confirm: jest.fn(),
  get: jest.fn(),
}));
jest.mock('../../src/utils/logger', () => ({ logger: { warn: jest.fn(), error: jest.fn() } }));
const express = require('express');
const request = require('supertest');
const permissions = require('../../src/services/PermissionService');
const settings = require('../../src/services/ai/AiSettingsService');
const history = require('../../src/services/ai/AIChatHistoryService');
const operations = require('../../src/services/ai/AIMutationOperationService');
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
    availableModels: ['model-a'],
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

test('read permission cannot save or test a new provider', async () => {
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
  expect(settings.saveConfig).not.toHaveBeenCalled();
  expect(settings.testConnection).not.toHaveBeenCalled();
  expect(settings.fetchModels).not.toHaveBeenCalled();
});

test('write permission can use the dedicated save and test routes', async () => {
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
  expect(settings.saveConfig).toHaveBeenCalledWith({ model: 'test' });
});

test('chat requires authentication from middleware', async () => {
  const response = await request(app).post('/ai-agent/chat').send({ message: 'hello' });
  expect(response.status).toBe(401);
  expect(history.chat).not.toHaveBeenCalled();
});

test('chat forwards authenticated request context and preserves validation errors', async () => {
  history.chat.mockRejectedValue(
    Object.assign(new Error('invalid history'), { statusCode: 400, code: 'VALIDATION_ERROR' })
  );
  const response = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', '7')
    .send({ message: 'x', history: [{ role: 'system', content: 'x' }] });
  expect(response.status).toBe(400);
  expect(history.chat).toHaveBeenCalledWith(
    { message: 'x', history: [{ role: 'system', content: 'x' }] },
    expect.objectContaining({ user: { id: 7 } })
  );
});

test('chat forwards user context with userId property', async () => {
  history.chat.mockResolvedValue({ reply: 'ok' });
  const response = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', 'user-id-only')
    .send({ message: 'hello' });
  expect(response.status).toBe(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(history.chat).toHaveBeenCalledWith(
    { message: 'hello' },
    expect.objectContaining({ user: { userId: 9 } })
  );
});

test('unexpected errors do not expose provider bodies or database SQL', async () => {
  settings.saveConfig.mockRejectedValue(new Error('sensitive-key UPDATE system_settings'));
  permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
  const response = await request(app).post('/ai-agent/config').set('x-test-user', '7').send({});
  expect(response.status).toBe(503);
  expect(response.text).not.toContain('sensitive-key');
});

test('model discovery requires authentication and write permission and preserves the list envelope', async () => {
  expect((await request(app).post('/ai-agent/config/models').send({ model: '' })).status).toBe(401);
  expect(settings.fetchModels).not.toHaveBeenCalled();
  permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
  const payload = { baseUrl: 'https://example.com/v1', model: '' };
  const response = await request(app)
    .post('/ai-agent/config/models')
    .set('x-test-user', '7')
    .send(payload);
  expect(response.status).toBe(200);
  expect(response.body).toMatchObject({
    success: true,
    data: { availableModels: ['model-a'], connected: true },
  });
  expect(settings.fetchModels).toHaveBeenCalledWith(payload);
  expect(settings.testConnection).not.toHaveBeenCalled();
  expect(aiLimiter).toHaveBeenCalledTimes(1);
});

test('model discovery rate limits stop the provider query', async () => {
  permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
  aiLimiter.mockImplementationOnce((_req, res) =>
    res.status(429).json({ success: false, code: 'RATE_LIMIT_EXCEEDED' })
  );
  const response = await request(app)
    .post('/ai-agent/config/models')
    .set('x-test-user', '7')
    .send({});
  expect(response.status).toBe(429);
  expect(settings.fetchModels).not.toHaveBeenCalled();
});

test.each([
  { statusCode: 400, code: 'VALIDATION_ERROR', message: '请填写 API 地址', status: 400 },
  { statusCode: 503, code: 'AI_MODELS_DISCOVERY_FAILED', message: '模型列表获取失败', status: 503 },
])(
  'model discovery preserves safe errors with status $status',
  async ({ statusCode, code, message, status }) => {
    permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
    settings.fetchModels.mockRejectedValue(Object.assign(new Error(message), { statusCode, code }));
    const response = await request(app)
      .post('/ai-agent/config/models')
      .set('x-test-user', '7')
      .send({});
    expect(response.status).toBe(status);
    expect(response.body).toMatchObject({ success: false, message, errorCode: code });
  }
);

test('model discovery hides unexpected database and provider failures', async () => {
  permissions.getUserPermissions.mockResolvedValue(['system:settings:write']);
  settings.fetchModels.mockRejectedValue(new Error('sensitive-key UPDATE system_settings'));
  const response = await request(app)
    .post('/ai-agent/config/models')
    .set('x-test-user', '7')
    .send({});
  expect(response.status).toBe(503);
  expect(response.text).not.toContain('sensitive-key');
});

test('confirm and receipt recovery require authentication and preserve the original operation envelope', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const envelope = {
    reply: '已保存草稿',
    toolUsed: 'add_bom_material',
    toolResult: {
      operationId: id,
      success: true,
      executed: true,
      data: { bomId: 8, status: 'draft' },
    },
  };
  operations.confirm.mockResolvedValue(envelope);
  operations.get.mockResolvedValue(envelope);
  expect(
    (
      await request(app)
        .post(`/ai-agent/operations/${id}/confirm`)
        .send({ confirmationToken: 'test' })
    ).status
  ).toBe(401);
  expect((await request(app).get(`/ai-agent/operations/${id}`)).status).toBe(401);
  expect(operations.confirm).not.toHaveBeenCalled();
  const confirmed = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'test' });
  expect(confirmed.body.data).toEqual(envelope);
  expect(operations.confirm).toHaveBeenCalledWith(
    id,
    'test',
    expect.objectContaining({ user: { id: 7 } })
  );
  const recovered = await request(app).get(`/ai-agent/operations/${id}`).set('x-test-user', '7');
  expect(recovered.body.data).toEqual(envelope);
  expect(history.chat).not.toHaveBeenCalled();
});

test.each(['confirm', 'recover'])(
  '%s returns the committed receipt with the safe full-message history projection',
  async (action) => {
    const id = '11111111-1111-4111-8111-111111111111';
    const envelope = {
      reply: '采购申请PR-91已创建为草稿',
      toolUsed: 'create_purchase_requisition',
      toolResult: { operationId: id, success: true, executed: true, data: { requisitionId: 91 } },
    };
    const historyUpdate = {
      generation: 4,
      messages: [
        {
          id: '12',
          clientMessageId: '11111111-1111-4111-8111-222222222222',
          role: 'assistant',
          content: 'PART库存42米。采购申请PR-91已创建为草稿。',
          pending: false,
        },
      ],
    };
    operations.confirm.mockResolvedValue(envelope);
    operations.get.mockResolvedValue(envelope);
    history.updateOperation.mockResolvedValue(historyUpdate);
    const response =
      action === 'confirm'
        ? await request(app)
            .post(`/ai-agent/operations/${id}/confirm`)
            .set('x-test-user', '7')
            .send({ confirmationToken: 'test' })
        : await request(app).get(`/ai-agent/operations/${id}`).set('x-test-user', '7');

    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body.data).toEqual({ ...envelope, historyUpdate });
    expect(history.updateOperation).toHaveBeenCalledWith(
      id,
      envelope,
      expect.objectContaining({ user: { id: 7 } })
    );
    expect(history.chat).not.toHaveBeenCalled();
  }
);

test.each(['confirm', 'recover'])(
  '%s preserves a successful business receipt when its history projection is unavailable',
  async (action) => {
    const id = '11111111-1111-4111-8111-111111111111';
    const envelope = {
      reply: '采购申请PR-91已创建为草稿',
      toolUsed: 'create_purchase_requisition',
      toolResult: { operationId: id, success: true, executed: true, data: { requisitionId: 91 } },
    };
    operations.confirm.mockResolvedValue(envelope);
    operations.get.mockResolvedValue(envelope);
    history.updateOperation.mockRejectedValue(new Error('sensitive SQL history UPDATE failure'));
    const response =
      action === 'confirm'
        ? await request(app)
            .post(`/ai-agent/operations/${id}/confirm`)
            .set('x-test-user', '7')
            .send({ confirmationToken: 'test' })
        : await request(app).get(`/ai-agent/operations/${id}`).set('x-test-user', '7');

    expect(response.status).toBe(200);
    expect(response.body.data).toEqual(envelope);
    expect(response.body.data.historyUpdate).toBeUndefined();
    expect(response.text).not.toContain('sensitive SQL');
    expect(history.chat).not.toHaveBeenCalled();
  }
);

test('confirmation cannot replace server-bound arguments and 409 preserves commit evidence', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const rejected = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'test', quantity: 999 });
  expect(rejected.status).toBe(400);
  expect(operations.confirm).not.toHaveBeenCalled();
  operations.confirm.mockRejectedValue(
    Object.assign(new Error('业务数据已变更'), {
      code: 'OPERATION_TARGET_CHANGED',
      statusCode: 409,
      operationId: id,
      transactionCommitted: false,
    })
  );
  const changed = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'test' });
  expect(changed.status).toBe(409);
  expect(changed.body).toMatchObject({
    code: 'OPERATION_TARGET_CHANGED',
    data: { operationId: id, transactionCommitted: false },
  });
});

test('a failed history projection after a committed write offers recovery without claiming an upstream model failure', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  history.chat.mockRejectedValue(
    Object.assign(new Error('private SQL connection state'), {
      code: 'ECONNRESET',
      statusCode: 503,
      historyProjectionFailed: true,
      historyOperationCheckpoint: true,
      operationId: id,
      transactionCommitted: true,
    })
  );
  const result = await request(app)
    .post('/ai-agent/chat')
    .set('x-test-user', '7')
    .send({ message: '加编码' });
  expect(result.status).toBe(503);
  expect(result.body.data).toEqual({ operationId: id, transactionCommitted: true });
  expect(result.body.message).toContain('重新打开聊天');
  expect(result.body.message).not.toMatch(/上游|重新发送|private SQL/);
});

test('an uncertain commit directs the client to recover the same operation', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  operations.confirm.mockRejectedValue(
    Object.assign(new Error('SQL secret'), {
      code: 'ECONNRESET',
      operationId: id,
      transactionCommitted: null,
    })
  );
  const result = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'test' });
  expect(result.status).toBe(503);
  expect(result.body.data).toEqual({ operationId: id, transactionCommitted: null });
  expect(result.body.message).toContain('重新打开聊天');
  expect(result.text).not.toContain('SQL secret');
});

test('history listing, clearing and import require authentication and use only the authenticated owner', async () => {
  history.get.mockResolvedValue({
    messages: [],
    hasMore: false,
    nextCursor: null,
    generation: 1,
    total: 0,
  });
  history.clear.mockResolvedValue({ generation: 2 });
  history.import.mockResolvedValue({ imported: 1, skipped: 0 });
  for (const [method, path] of [
    ['get', '/history'],
    ['delete', '/history'],
    ['post', '/history/import'],
  ]) {
    const unauthorized = await request(app)[method](`/ai-agent${path}`);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers['cache-control']).toBe('no-store');
  }
  expect(history.get).not.toHaveBeenCalled();
  expect(history.clear).not.toHaveBeenCalled();
  expect(history.import).not.toHaveBeenCalled();
  const listed = await request(app).get('/ai-agent/history?limit=60').set('x-test-user', '7');
  expect(listed.body.data.generation).toBe(1);
  expect(listed.body.data.total).toBe(0);
  expect(listed.headers['cache-control']).toBe('no-store');
  expect(history.get).toHaveBeenCalledWith(expect.objectContaining({ user: { id: 7 } }), {
    limit: '60',
  });
  const cleared = await request(app).delete('/ai-agent/history').set('x-test-user', '7');
  expect(cleared.body.data).toEqual({ generation: 2 });
  expect(cleared.headers['cache-control']).toBe('no-store');
  const imported = await request(app)
    .post('/ai-agent/history/import')
    .set('x-test-user', '7')
    .send({ sourceKey: 'legacy-7', userId: 8, messages: [{ role: 'user', content: '历史' }] });
  expect(imported.body.data).toEqual({ imported: 1, skipped: 0 });
  expect(imported.headers['cache-control']).toBe('no-store');
  expect(history.import.mock.calls[0][0].user.id).toBe(7);
  expect(aiLimiter).toHaveBeenCalledTimes(1);
  aiLimiter.mockImplementationOnce((_req, res) =>
    res.status(429).json({ success: false, code: 'RATE_LIMIT_EXCEEDED' })
  );
  const throttled = await request(app)
    .post('/ai-agent/history/import')
    .set('x-test-user', '7')
    .send({ sourceKey: 'legacy-7', messages: [] });
  expect(throttled.status).toBe(429);
  expect(history.import).toHaveBeenCalledTimes(1);
});

test('failed history synchronization never turns a committed business receipt into failure', async () => {
  const id = '11111111-1111-4111-8111-111111111111';
  const receipt = {
    reply: 'PR-91已保存',
    toolResult: { operationId: id, success: true, executed: true },
  };
  operations.confirm.mockResolvedValue(receipt);
  operations.get.mockResolvedValue(receipt);
  history.updateOperation.mockRejectedValue(new Error('temporary history database failure'));
  const confirmed = await request(app)
    .post(`/ai-agent/operations/${id}/confirm`)
    .set('x-test-user', '7')
    .send({ confirmationToken: 'current-token' });
  expect(confirmed.status).toBe(200);
  expect(confirmed.headers['cache-control']).toBe('no-store');
  expect(confirmed.body.data).toEqual(receipt);
  const recovered = await request(app).get(`/ai-agent/operations/${id}`).set('x-test-user', '7');
  expect(recovered.status).toBe(200);
  expect(recovered.headers['cache-control']).toBe('no-store');
  expect(recovered.body.data).toEqual(receipt);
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
