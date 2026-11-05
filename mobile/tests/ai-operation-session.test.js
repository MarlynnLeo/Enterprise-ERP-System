import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearAiOperationSession, readLegacyAiOperationRecords, removeImportedAiOperationRecord } from '@/utils/aiOperationSession'

const OPERATION_ID = '64708927-2a73-41d7-968b-d67e1632e16a'
const OTHER_OPERATION_ID = '64708927-2a73-41d7-968b-d67e1632e16b'

beforeEach(() => {
  vi.restoreAllMocks()
  sessionStorage.clear()
})
afterEach(() => vi.restoreAllMocks())

describe('one-time migration of legacy AI operation identifiers', () => {
  const seed = (userId, ids, nonce = 'legacy') => {
    const key = `ai-operation:records:${userId}:${nonce}`
    sessionStorage.setItem(key, JSON.stringify(ids))
    return key
  }

  it('reads only the current account, filters invalid identifiers, and never writes new recovery data', () => {
    seed(1, [OPERATION_ID, OPERATION_ID, 'operation-1', 'b'.repeat(64), { confirmationToken: 'secret' }])
    seed(2, [OTHER_OPERATION_ID])
    const set = vi.spyOn(Storage.prototype, 'setItem')
    const records = readLegacyAiOperationRecords(1)
    expect(records).toHaveLength(1)
    expect(records[0].operationIds).toEqual([OPERATION_ID])
    expect(readLegacyAiOperationRecords(2)[0].operationIds).toEqual([OTHER_OPERATION_ID])
    expect(set).not.toHaveBeenCalled()
  })

  it('keeps a changed source available rather than deleting records that were not imported', () => {
    const key = seed(1, [OPERATION_ID])
    const record = readLegacyAiOperationRecords(1)[0]
    sessionStorage.setItem(key, JSON.stringify([OPERATION_ID, OTHER_OPERATION_ID]))
    expect(removeImportedAiOperationRecord(1, record)).toBe(false)
    expect(readLegacyAiOperationRecords(1)[0].operationIds).toEqual([OPERATION_ID, OTHER_OPERATION_ID])
  })

  it('retains every valid identifier rather than silently truncating a large legacy source', () => {
    const ids = Array.from({ length: 66 }, (_, index) => `64708927-2a73-41d7-968b-${index.toString(16).padStart(12, '0')}`)
    seed(1, ids)
    expect(readLegacyAiOperationRecords(1)[0].operationIds).toEqual(ids)
  })

  it('cleans only the imported account source and its matching session metadata', () => {
    seed(1, [OPERATION_ID])
    const otherKey = seed(2, [OTHER_OPERATION_ID])
    sessionStorage.setItem('ai-operation:session', JSON.stringify({ userId: '1', nonce: 'legacy' }))
    sessionStorage.setItem('other-app:preference', 'keep')
    expect(removeImportedAiOperationRecord(2, readLegacyAiOperationRecords(1)[0])).toBe(false)
    expect(removeImportedAiOperationRecord(1, readLegacyAiOperationRecords(1)[0])).toBe(true)
    expect(readLegacyAiOperationRecords(1)).toEqual([])
    expect(sessionStorage.getItem('ai-operation:session')).toBeNull()
    expect(sessionStorage.getItem(otherKey)).not.toBeNull()
    expect(sessionStorage.getItem('other-app:preference')).toBe('keep')
  })

  it('does not block server history or logout when browser storage access is denied', () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
    Object.defineProperty(globalThis, 'sessionStorage', {
      configurable: true,
      get() { throw new DOMException('Storage access denied', 'SecurityError') }
    })
    try {
      expect(readLegacyAiOperationRecords(1)).toEqual([])
      expect(removeImportedAiOperationRecord(1, { key: 'ai-operation:records:1:legacy' })).toBe(false)
      expect(() => clearAiOperationSession()).not.toThrow()
    } finally {
      Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    }
  })

  it('preserves imported sources when deletion fails and keeps unrelated preferences during logout cleanup', () => {
    seed(1, [OPERATION_ID])
    const record = readLegacyAiOperationRecords(1)[0]
    sessionStorage.setItem('other-app:preference', 'keep')
    const original = Storage.prototype.removeItem
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (key) {
      if (String(key).startsWith('ai-operation:')) throw new DOMException('Storage access denied', 'SecurityError')
      return original.call(this, key)
    })
    expect(removeImportedAiOperationRecord(1, record)).toBe(false)
    expect(readLegacyAiOperationRecords(1)[0].operationIds).toEqual([OPERATION_ID])
    expect(() => clearAiOperationSession()).not.toThrow()
    remove.mockRestore()
    vi.spyOn(Storage.prototype, 'key').mockImplementation(() => {
      throw new DOMException('Storage access denied', 'SecurityError')
    })
    expect(() => clearAiOperationSession()).not.toThrow()
    expect(sessionStorage.getItem('other-app:preference')).toBe('keep')
  })

})
