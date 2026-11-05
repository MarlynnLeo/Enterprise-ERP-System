import { api } from '../services/axiosInstance';
import { isAiOperationId, isAiConfirmationToken } from '@/utils/aiOperationProtocol';
const AI_CHAT_TIMEOUT = 120000;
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
  importHistory: (data, options = {}) =>
    api.post('/ai-agent/history/import', data, {
      ...options,
      timeout: AI_HISTORY_TIMEOUT,
      idempotent: true,
    }),
  clearHistory: (options = {}) =>
    api.delete('/ai-agent/history', { ...options, timeout: AI_HISTORY_TIMEOUT }),
  confirmOperation: (operationId, confirmationToken, options = {}) => {
    if (!isAiOperationId(operationId)) return Promise.reject(new Error('操作编号无效'));
    if (!isAiConfirmationToken(confirmationToken)) return Promise.reject(new Error('确认凭据无效'));
    return api.post(
      `/ai-agent/operations/${encodeURIComponent(operationId)}/confirm`,
      { confirmationToken },
      { ...options, timeout: AI_CHAT_TIMEOUT, idempotent: true }
    );
  },
  getOperation: (operationId, options = {}) => {
    if (!isAiOperationId(operationId)) return Promise.reject(new Error('操作编号无效'));
    return api.get(`/ai-agent/operations/${encodeURIComponent(operationId)}`, {
      ...options,
      timeout: AI_CHAT_TIMEOUT,
      skipCache: true,
      skipDedupe: true,
    });
  },
  getConfig: () => api.get('/ai-agent/config', { timeout: AI_CONFIG_TIMEOUT }),
  saveConfig: (data) => api.post('/ai-agent/config', data, { timeout: AI_CONFIG_TIMEOUT }),
  testConfig: (data) => api.post('/ai-agent/config/test', data, { timeout: AI_CONFIG_TIMEOUT }),
  fetchModels: (data) => api.post('/ai-agent/config/models', data, { timeout: AI_CONFIG_TIMEOUT }),
};

export default aiAgentApi;
