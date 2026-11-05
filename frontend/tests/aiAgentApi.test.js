import { beforeEach, expect, test, vi } from 'vitest';
import { aiAgentApi } from '@/api/aiAgent';
import { api } from '@/services/axiosInstance';
vi.mock('@/services/axiosInstance', () => ({ api: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }));
beforeEach(() => vi.resetAllMocks());
test('propagates missing configuration routes without invoking the chat command channel', async () => {
  const missing = { response: { status: 404 } };
  api.get.mockRejectedValue(missing);
  await expect(aiAgentApi.getConfig()).rejects.toBe(missing);
  expect(api.post).not.toHaveBeenCalled();
});
test('sends configuration updates only to the authorized endpoint', async () => {
  const missing = { response: { status: 404 } };
  api.post.mockRejectedValue(missing);
  const settings = { baseUrl: 'https://example.com/v1', model: 'example-model' };
  await expect(aiAgentApi.saveConfig(settings)).rejects.toBe(missing);
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith('/ai-agent/config', settings, expect.any(Object));
});

test('discovers models independently of chat and connection testing', async () => {
  const settings = { baseUrl: 'https://example.com/v1', model: '', apiKey: 'fixture' };
  await aiAgentApi.fetchModels(settings);
  expect(api.post).toHaveBeenCalledExactlyOnceWith('/ai-agent/config/models', settings, { timeout: 60000 });
  expect(api.get).not.toHaveBeenCalled();
});

test('keeps the full AI deadline and caller cancellation options', async () => {
  const signal = new AbortController().signal;
  const options = { signal, headers: { 'X-Request-Id': 'test' }, timeout: 1000 };
  await aiAgentApi.chat({ message: '查询' }, options);
  expect(api.post).toHaveBeenCalledWith(
    '/ai-agent/chat',
    { message: '查询' },
    {
      signal,
      headers: options.headers,
      timeout: 120000,
    }
  );
});

test('confirms and recovers the same identifier without using the chat channel', async () => {
  const signal = new AbortController().signal;
  const operationId = '00000000-0000-4000-8000-000000000001';
  const confirmationToken = 'a'.repeat(64);
  await aiAgentApi.confirmOperation(operationId, confirmationToken, { signal, timeout: 1000 });
  await aiAgentApi.getOperation(operationId, { signal, timeout: 1000 });
  expect(api.post).toHaveBeenCalledExactlyOnceWith(
    `/ai-agent/operations/${operationId}/confirm`,
    {
      confirmationToken,
    },
    { signal, timeout: 120000, idempotent: true }
  );
  expect(api.get).toHaveBeenCalledExactlyOnceWith(`/ai-agent/operations/${operationId}`, {
    signal,
    timeout: 120000,
    skipCache: true,
    skipDedupe: true,
  });
});

test('rejects malformed operation identifiers and credentials before transport', async () => {
  const operationId = '00000000-0000-4000-8000-000000000001';
  await expect(aiAgentApi.getOperation('op/id')).rejects.toThrow('操作编号无效');
  await expect(aiAgentApi.confirmOperation('op/id', 'a'.repeat(64))).rejects.toThrow(
    '操作编号无效'
  );
  await expect(aiAgentApi.confirmOperation(operationId, 'g'.repeat(64))).rejects.toThrow(
    '确认凭据无效'
  );
  expect(api.get).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});

test('uses the shared history endpoint without cached or deduplicated cross-account data', async () => {
  const signal = new AbortController().signal;
  await aiAgentApi.getHistory({ beforeId: '91', limit: 60 }, { signal });
  expect(api.get).toHaveBeenCalledWith('/ai-agent/history', {
    signal, params: { beforeId: '91', limit: 60 }, timeout: 30000, skipCache: true, skipDedupe: true,
  });
  await aiAgentApi.clearHistory({ signal });
  expect(api.delete).toHaveBeenCalledWith('/ai-agent/history', { signal, timeout: 30000 });
  expect(api.post).not.toHaveBeenCalled();
});
