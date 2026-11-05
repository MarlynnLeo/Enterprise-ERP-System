/**
 * aiAgent.js
 * @description 移动端 AI 智能体 (Kopilot) API 客户端模块
 */

import api from '../client'
import { AI_CHAT_CONFIG, AI_OPERATION_ID_PATTERN, AI_CONFIRMATION_TOKEN_PATTERN } from '@/constants/aiConstants'

function requireOperationId(id) {
  if (typeof id !== 'string' || !AI_OPERATION_ID_PATTERN.test(id)) throw new Error('操作记录标识无效')
  return id
}

export const aiAgentApi = {
  /**
   * 发送自然语言对话给 AI Agent
   * @param {Object} data - { message: string, clientMessageId: UUID }
   * @param {Object} options - Axios request options, including AbortSignal
   */
  chat(data, options = {}) {
    return api.post('/ai-agent/chat', data, { ...options, timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS })
  },

  getHistory(params = {}, options = {}) {
    return api.get('/ai-agent/history', {
      ...options,
      params,
      timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS
    })
  },

  clearHistory(options = {}) {
    return api.delete('/ai-agent/history', { ...options, timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS })
  },

  importHistory(data, options = {}) {
    return api.post('/ai-agent/history/import', data, {
      ...options,
      idempotent: true,
      timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS
    })
  },

  confirmOperation(id, confirmationToken, options = {}) {
    requireOperationId(id)
    if (typeof confirmationToken !== 'string' || !AI_CONFIRMATION_TOKEN_PATTERN.test(confirmationToken)) {
      throw new Error('操作确认凭据无效，请重新核对')
    }
    return api.post(`/ai-agent/operations/${id}/confirm`, { confirmationToken }, {
      ...options,
      idempotent: true,
      timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS
    })
  },

  getOperation(id, options = {}) {
    return api.get(`/ai-agent/operations/${requireOperationId(id)}`, {
      ...options,
      timeout: AI_CHAT_CONFIG.REQUEST_TIMEOUT_MS
    })
  },

  /**
   * 获取当前 AI 引擎与 API 基础配置
   */
  getConfig() {
    return api.get('/ai-agent/config')
  }
}

export default aiAgentApi
