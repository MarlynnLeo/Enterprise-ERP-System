import { createIdempotencyKey } from './idempotency'
import { clearSessionStorageNamespace } from './sessionStorageCleanup'

const SESSION_KEY = 'material-request:session'
const PENDING_PREFIX = 'material-request:pending:'

export function clearMaterialRequestSession() {
  clearSessionStorageNamespace(SESSION_KEY, PENDING_PREFIX)
}

function pendingKey(userId, taskId) {
  if (userId == null || !Number.isSafeInteger(Number(taskId)) || Number(taskId) <= 0) {
    throw new Error('请先确认当前账户和生产任务')
  }
  const raw = sessionStorage.getItem(SESSION_KEY)
  let session
  try {
    session = JSON.parse(raw || 'null')
  } catch {
    session = null
  }
  if (session?.userId !== String(userId) || typeof session?.nonce !== 'string') {
    clearMaterialRequestSession()
    session = { userId: String(userId), nonce: createIdempotencyKey('session') }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify(session))
  }
  return `${PENDING_PREFIX}${session.userId}:${session.nonce}:${Number(taskId)}`
}

export function readPendingMaterialRequest(userId, taskId) {
  const key = pendingKey(userId, taskId)
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  let pending
  try {
    pending = JSON.parse(raw)
  } catch {
    throw new Error('申请恢复记录损坏，请联系管理员核对申请结果')
  }
  if (
    typeof pending?.idempotencyKey !== 'string' ||
    !pending.idempotencyKey ||
    !['supplement', 'exchange'].includes(pending?.payload?.requestType)
  ) {
    throw new Error('申请恢复记录无效，请联系管理员核对申请结果')
  }
  return pending
}

export function savePendingMaterialRequest(userId, taskId, pending) {
  sessionStorage.setItem(pendingKey(userId, taskId), JSON.stringify(pending))
}

export function clearPendingMaterialRequest(userId, taskId) {
  sessionStorage.removeItem(pendingKey(userId, taskId))
}
