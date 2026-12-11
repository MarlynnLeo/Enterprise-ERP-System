import { api } from '../services/axiosInstance';

const AI_CHAT_TIMEOUT = 125000;
const AI_CONFIG_TIMEOUT = 60000;
const AI_HISTORY_TIMEOUT = 30000;

export const aiAgentApi = {
  chat: (data, options = {}) =>
    api.post('/ai-agent/chat', data, { ...options, timeout: AI_CHAT_TIMEOUT }),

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
