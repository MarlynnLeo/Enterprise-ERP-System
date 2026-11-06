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
const tlsFailure = () =>
  Object.assign(new Error('synthetic TLS record failure'), {
    code: 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC',
  });
beforeEach(() => {
  jest.resetAllMocks();
  settings.getRuntimeConfig.mockResolvedValue({
    enabled: true,
    model: 'saved-model',
    provider: 'openai',
    apiKey: 'synthetic-key',
    apiUrl: 'https://model.example.test/v1/chat/completions',
    timeoutMs: 90000,
    maxTokens: 8192,
    temperature: 0.3,
    topP: 0.95,
  });
});

test('an observed transient TLS record failure has a readable retryable 503 without exposing request configuration', async () => {
  httpPost.mockRejectedValueOnce(tlsFailure());
  const error = await client
    .createChatCompletion({ messages: [{ role: 'user', content: '合成分析' }], retries: 0 })
    .catch((value) => value);
  expect(error).toMatchObject({
    code: 'ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC',
    status: 503,
    statusCode: 503,
  });
  expect(error.message).toContain('AI 服务网络连接异常');
  expect(error.message).not.toMatch(/synthetic-key|model\.example\.test/);
  expect(httpPost).toHaveBeenCalledTimes(1);
});

test.each([Budget, EightD])(
  'analysis retries a transient TLS error within the same deadline and model configuration',
  async (Service) => {
    jest.spyOn(Service, '_throttle').mockResolvedValue();
    jest.spyOn(Service, '_sleep').mockResolvedValue();
    httpPost.mockRejectedValueOnce(tlsFailure()).mockResolvedValueOnce({
      status: 200,
      data: { model: 'saved-model', choices: [{ message: { content: '{}' } }] },
    });
    const result = await Service.callAI('合成系统提示', '合成业务数据', { timeoutMs: 1000 });
    expect(result.content).toBe('{}');
    expect(httpPost).toHaveBeenCalledTimes(2);
    const first = httpPost.mock.calls[0];
    const second = httpPost.mock.calls[1];
    expect(first[1].model).toBe('saved-model');
    expect(second[1].model).toBe('saved-model');
    expect(second[2].deadline).toBe(first[2].deadline);
    expect(second[2].signal).toBe(first[2].signal);
    expect(first[2].retries).toBe(0);
    expect(second[2].retries).toBe(0);
    expect(second[2]).not.toHaveProperty('rejectUnauthorized', false);
  }
);

test.each(['ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT'])(
  'certificate failure %s is neither bypassed nor retried',
  async (code) => {
    jest.spyOn(EightD, '_throttle').mockResolvedValue();
    jest.spyOn(EightD, '_sleep').mockResolvedValue();
    const certificateError = Object.assign(new Error('synthetic certificate failure'), { code });
    httpPost.mockRejectedValueOnce(certificateError);
    await expect(EightD.callAI('合成系统提示', '合成业务数据', { timeoutMs: 1000 })).rejects.toBe(
      certificateError
    );
    expect(httpPost).toHaveBeenCalledTimes(1);
    expect(EightD._sleep).not.toHaveBeenCalled();
    expect(httpPost.mock.calls[0][2]).not.toHaveProperty('rejectUnauthorized', false);
  }
);
