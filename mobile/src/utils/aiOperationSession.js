import { clearSessionStorageNamespace } from './sessionStorageCleanup'
import { AI_OPERATION_ID_PATTERN } from '@/constants/aiConstants'

const SESSION_KEY = 'ai-operation:session'
const LEGACY_PREFIX = 'ai-operation:records:'

// The server owns AI history. These keys are only read for one-time migration
// and cleared during logout; new conversations never write this namespace.
export function clearAiOperationSession() {
  clearSessionStorageNamespace(SESSION_KEY, LEGACY_PREFIX)
}

export function readLegacyAiOperationRecords(userId) {
  if (userId == null) return []
  try {
    const storage = globalThis.sessionStorage
    const prefix = `${LEGACY_PREFIX}${String(userId)}:`
    const records = []
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index)
      if (!key?.startsWith(prefix)) continue
      const raw = storage.getItem(key)
      let ids
      try { ids = JSON.parse(raw || '[]') } catch { continue }
      const operationIds = Array.isArray(ids)
        ? [...new Set(ids.filter(id => typeof id === 'string' && AI_OPERATION_ID_PATTERN.test(id)))]
        : []
      if (operationIds.length) records.push({ key, raw, sourceKey: `mobile:${key}`, operationIds })
    }
    return records
  } catch {
    // Unavailable optional browser storage does not block server history.
    return []
  }
}

export function removeImportedAiOperationRecord(userId, record) {
  if (userId == null || !record?.key?.startsWith(`${LEGACY_PREFIX}${String(userId)}:`)) return false
  try {
    const storage = globalThis.sessionStorage
    if (storage.getItem(record.key) !== record.raw) return false
    storage.removeItem(record.key)
    const remaining = Array.from({ length: storage.length }, (_, index) => storage.key(index))
      .some(key => key?.startsWith(`${LEGACY_PREFIX}${String(userId)}:`))
    if (!remaining) {
      let session
      try { session = JSON.parse(storage.getItem(SESSION_KEY) || 'null') } catch { session = null }
      if (session?.userId === String(userId)) storage.removeItem(SESSION_KEY)
    }
    return true
  } catch {
    // Keep the source for an idempotent retry when cleanup cannot finish.
    return false
  }
}
