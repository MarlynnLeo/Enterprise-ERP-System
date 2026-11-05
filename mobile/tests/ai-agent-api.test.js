import { beforeEach, describe, expect, it, vi } from 'vitest'
import api from '@/api/client'
import { aiAgentApi } from '@/api/modules/aiAgent'

const operationId = '64708927-2a73-41d7-968b-d67e1632e16a'
const confirmationToken = 'a'.repeat(64)

vi.mock('@/api/client', () => ({ default: { post: vi.fn(), get: vi.fn(), delete: vi.fn() } }))

describe('mobile AI operation API contract', () => {
  beforeEach(() => vi.clearAllMocks())
  it('covers the backend execution budget while retaining cancellation and request options', () => {
    const signal = new AbortController().signal
    aiAgentApi.chat({ message: '库存', history: [] }, { signal, timeout: 100, headers: { 'X-Test': 'audit' } })
    expect(api.post).toHaveBeenCalledWith('/ai-agent/chat', { message: '库存', history: [] }, {
      signal, timeout: 120000, headers: { 'X-Test': 'audit' }
    })
  })
  it('confirms and recovers the same operation without invoking chat or sending the token in a URL', () => {
    const signal = new AbortController().signal
    aiAgentApi.confirmOperation(operationId, confirmationToken, { signal })
    expect(api.post).toHaveBeenCalledWith(`/ai-agent/operations/${operationId}/confirm`, { confirmationToken }, { signal, idempotent: true, timeout: 120000 })
    aiAgentApi.getOperation(operationId, { signal })
    expect(api.get).toHaveBeenCalledWith(`/ai-agent/operations/${operationId}`, { signal, timeout: 120000 })
  })

  it('uses one server history API for paging, clearing, and idempotent legacy migration', () => {
    const signal = new AbortController().signal
    aiAgentApi.getHistory({ limit: 60, beforeId: '81' }, { signal })
    expect(api.get).toHaveBeenCalledWith('/ai-agent/history', { params: { limit: 60, beforeId: '81' }, signal, timeout: 120000 })
    aiAgentApi.clearHistory({ signal })
    expect(api.delete).toHaveBeenCalledWith('/ai-agent/history', { signal, timeout: 120000 })
    const data = { sourceKey: 'mobile:legacy', messages: [], operationIds: [operationId] }
    aiAgentApi.importHistory(data, { signal })
    expect(api.post).toHaveBeenCalledWith('/ai-agent/history/import', data, { signal, idempotent: true, timeout: 120000 })
  })

  it.each(['../chat', '', true, [], 'operation-1'])('rejects invalid operation id %p before HTTP', id => {
    expect(() => aiAgentApi.getOperation(id)).toThrow('操作记录标识无效')
    expect(() => aiAgentApi.confirmOperation(id, confirmationToken)).toThrow('操作记录标识无效')
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  })

  it('rejects missing or malformed confirmation tokens before HTTP', () => {
    expect(() => aiAgentApi.confirmOperation(operationId, 'opaque-token')).toThrow('操作确认凭据无效')
    expect(api.post).not.toHaveBeenCalled()
  })
})
