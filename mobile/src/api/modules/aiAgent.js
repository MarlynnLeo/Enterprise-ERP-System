/**
 * aiAgent.js
 * @description 移动端 Kacon ERP 智能助手 API
 */

import api from '../index'

const AI_CHAT_TIMEOUT = 125000
const AI_HISTORY_TIMEOUT = 30000

export const aiAgentApi = {
  chat(data, options = {}) {
    return api.post('/ai-agent/chat', data, { ...options, timeout: AI_CHAT_TIMEOUT })
  },

  getHistory(params = {}, options = {}) {
    return api.get('/ai-agent/history', {
      ...options,
      params,
      timeout: AI_HISTORY_TIMEOUT,
    })
  },

  clearHistory(options = {}) {
    return api.delete('/ai-agent/history', { ...options, timeout: AI_HISTORY_TIMEOUT })
  },

  confirmOperation(operationId, confirmationToken, options = {}) {
    return api.post(
      `/ai-agent/operations/${encodeURIComponent(operationId)}/confirm`,
      { confirmationToken },
      { ...options, timeout: AI_CHAT_TIMEOUT }
    )
  },

  cancelOperation(operationId, options = {}) {
    return api.post(
      `/ai-agent/operations/${encodeURIComponent(operationId)}/cancel`,
      {},
      { ...options, timeout: AI_HISTORY_TIMEOUT }
    )
  },

  getOperation(operationId, options = {}) {
    return api.get(`/ai-agent/operations/${encodeURIComponent(operationId)}`, {
      ...options,
      timeout: AI_HISTORY_TIMEOUT,
    })
  },

  getConfig() {
    return api.get('/ai-agent/config')
  },
}

export default aiAgentApi
