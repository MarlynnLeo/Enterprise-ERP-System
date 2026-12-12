import { api } from '../services/axiosInstance';

const AI_CHAT_TIMEOUT = 125000;
const AI_CONFIG_TIMEOUT = 60000;
const AI_HISTORY_TIMEOUT = 30000;

function createSseConsumer(onEvent) {
  let consumed = 0;

  const consumeChunkText = (fullText, { final = false } = {}) => {
    if (typeof fullText !== 'string' || fullText.length <= consumed) return;
    const endIndex = final ? fullText.length : fullText.lastIndexOf('\n\n');
    if (endIndex < consumed) return;

    const slice = fullText.slice(consumed, final ? endIndex : endIndex + 2);
    consumed = final ? endIndex : endIndex + 2;

    const blocks = slice.split(/\r?\n\r?\n/);
    for (const block of blocks) {
      const trimmed = block.trim();
      if (!trimmed || trimmed.startsWith(':')) continue;
      for (const line of trimmed.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const parsed = JSON.parse(jsonStr);
          if (typeof onEvent === 'function') onEvent(parsed);
        } catch {
          // Ignore malformed partial frame
        }
      }
    }
  };

  return { consumeChunkText };
}

export const aiAgentApi = {
  chat: (data, options = {}) =>
    api.post('/ai-agent/chat', data, { ...options, timeout: AI_CHAT_TIMEOUT }),

  chatStream: async (data, { signal, onEvent } = {}) => {
    let finalPayload = null;
    let streamError = null;
    const consumer = createSseConsumer((evt) => {
      if (evt?.type === 'done') {
        finalPayload = evt.data;
      } else if (evt?.type === 'error') {
        streamError = evt;
      }
      if (typeof onEvent === 'function') onEvent(evt);
    });

    const response = await api.post(
      '/ai-agent/chat',
      { ...data, stream: true },
      {
        signal,
        timeout: AI_CHAT_TIMEOUT,
        responseType: 'text',
        headers: { Accept: 'text/event-stream' },
        onDownloadProgress: (progressEvent) => {
          const xhrText = progressEvent?.event?.target?.responseText;
          if (typeof xhrText === 'string') {
            consumer.consumeChunkText(xhrText, { final: false });
          }
        },
      }
    );

    const rawBody = response?.data;
    if (typeof rawBody === 'string') {
      consumer.consumeChunkText(rawBody, { final: true });
    } else if (rawBody && typeof rawBody === 'object' && !finalPayload) {
      // 兼容测试桩或非流式回退直接返回 JSON 对象
      finalPayload = rawBody.data ?? rawBody;
    }

    if (streamError) {
      const err = new Error(streamError.message || 'AI 服务暂时不可用，请稍后重试');
      err.code = streamError.code;
      throw err;
    }
    return finalPayload;
  },

  listSessions: (params = {}, options = {}) =>
    api.get('/ai-agent/sessions', {
      ...options,
      params,
      timeout: AI_HISTORY_TIMEOUT,
      skipCache: true,
      skipDedupe: true,
    }),

  createSession: (options = {}) =>
    api.post('/ai-agent/sessions', {}, { ...options, timeout: AI_HISTORY_TIMEOUT }),

  deleteSession: (generation, options = {}) =>
    api.delete(`/ai-agent/sessions/${encodeURIComponent(generation)}`, {
      ...options,
      timeout: AI_HISTORY_TIMEOUT,
    }),

  getHistory: (params = {}, options = {}) =>
    api.get('/ai-agent/history', {
      ...options,
      params,
      timeout: AI_HISTORY_TIMEOUT,
      skipCache: true,
      skipDedupe: true,
    }),

  clearHistory: (options = {}) =>
    api.delete('/ai-agent/history', { ...options, timeout: AI_HISTORY_TIMEOUT }),

  confirmOperation: (operationId, confirmationToken, options = {}) =>
    api.post(
      `/ai-agent/operations/${encodeURIComponent(operationId)}/confirm`,
      { confirmationToken },
      { ...options, timeout: AI_CHAT_TIMEOUT, idempotent: true }
    ),

  cancelOperation: (operationId, options = {}) =>
    api.post(
      `/ai-agent/operations/${encodeURIComponent(operationId)}/cancel`,
      {},
      { ...options, timeout: AI_HISTORY_TIMEOUT }
    ),

  getOperation: (operationId, options = {}) =>
    api.get(`/ai-agent/operations/${encodeURIComponent(operationId)}`, {
      ...options,
      timeout: AI_HISTORY_TIMEOUT,
      skipCache: true,
      skipDedupe: true,
    }),

  getConfig: () => api.get('/ai-agent/config', { timeout: AI_CONFIG_TIMEOUT }),
  saveConfig: (data) => api.post('/ai-agent/config', data, { timeout: AI_CONFIG_TIMEOUT }),
  testConfig: (data) => api.post('/ai-agent/config/test', data, { timeout: AI_CONFIG_TIMEOUT }),
  fetchModels: (data) => api.post('/ai-agent/config/models', data, { timeout: AI_CONFIG_TIMEOUT }),
};

export default aiAgentApi;
