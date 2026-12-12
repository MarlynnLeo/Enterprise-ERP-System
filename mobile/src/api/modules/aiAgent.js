/**
 * aiAgent.js
 * @description 移动端 Kacon ERP 智能助手 API（支持 SSE 实时流式推送与取消）
 */

import api from '../index'

const AI_CHAT_TIMEOUT = 125000
const AI_HISTORY_TIMEOUT = 30000

function createSseConsumer(onEvent) {
  let consumed = 0
  return (fullText, final = false) => {
    if (typeof fullText !== 'string' || fullText.length <= consumed) return
    const endIndex = final ? fullText.length : fullText.lastIndexOf('\n\n')
    if (endIndex < consumed) return

    const slice = fullText.slice(consumed, final ? endIndex : endIndex + 2)
    consumed = final ? endIndex : endIndex + 2

    for (const block of slice.split(/\r?\n\r?\n/)) {
      const trimmed = block.trim()
      if (!trimmed || trimmed.startsWith(':')) continue
      for (const line of trimmed.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue
        const jsonStr = line.slice(5).trim()
        if (!jsonStr) continue
        try {
          const parsed = JSON.parse(jsonStr)
          if (typeof onEvent === 'function') onEvent(parsed)
        } catch {
          // ignore partial chunk
        }
      }
    }
  }
}

export const aiAgentApi = {
  chat(data, options = {}) {
    return api.post('/ai-agent/chat', data, { ...options, timeout: AI_CHAT_TIMEOUT })
  },

  async chatStream(data, { signal, onEvent } = {}) {
    let finalPayload = null
    let streamError = null
    const consume = createSseConsumer((evt) => {
      if (evt?.type === 'done') finalPayload = evt.data
      else if (evt?.type === 'error') streamError = evt
      if (typeof onEvent === 'function') onEvent(evt)
    })

    const response = await api.post(
      '/ai-agent/chat',
      { ...data, stream: true },
      {
        signal,
        timeout: AI_CHAT_TIMEOUT,
        responseType: 'text',
        headers: { Accept: 'text/event-stream' },
        onDownloadProgress: (progressEvent) => {
          const xhrText = progressEvent?.event?.target?.responseText
          if (typeof xhrText === 'string') consume(xhrText, false)
        },
      }
    )

    const rawBody = response?.data
    if (typeof rawBody === 'string') {
      consume(rawBody, true)
    } else if (rawBody && typeof rawBody === 'object' && !finalPayload) {
      finalPayload = rawBody.data ?? rawBody
    }

    if (streamError) {
      const err = new Error(streamError.message || 'AI 服务暂时不可用，请稍后重试')
      err.code = streamError.code
      throw err
    }
    return finalPayload
  },

  listSessions(params = {}, options = {}) {
    return api.get('/ai-agent/sessions', {
      ...options,
      params,
      timeout: AI_HISTORY_TIMEOUT,
    })
  },

  createSession(options = {}) {
    return api.post('/ai-agent/sessions', {}, { ...options, timeout: AI_HISTORY_TIMEOUT })
  },

  deleteSession(generation, options = {}) {
    return api.delete(`/ai-agent/sessions/${encodeURIComponent(generation)}`, {
      ...options,
      timeout: AI_HISTORY_TIMEOUT,
    })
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
