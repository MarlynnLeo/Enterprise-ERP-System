import { createIdempotencyKey } from './idempotency'
import { clearSessionStorageNamespace } from './sessionStorageCleanup'

const SESSION_KEY = 'inventory-create:session'
const PENDING_PREFIX = 'inventory-create:pending:'
const DOCUMENT_TYPES = new Set(['inbound', 'outbound', 'transfer'])
const KEY_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
let generation = 0
let revoked = false

export function clearInventoryCreateSession() {
  generation += 1
  revoked = true
  clearSessionStorageNamespace(SESSION_KEY, PENDING_PREFIX)
}

function parseSession(raw) {
  let session
  try {
    session = JSON.parse(raw)
  } catch {
    throw new Error('创建恢复信息损坏，请先到单据列表核实提交结果')
  }
  if (
    session?.version !== 1 ||
    !Number.isSafeInteger(Number(session.userId)) ||
    Number(session.userId) <= 0 ||
    typeof session.nonce !== 'string' ||
    !KEY_PATTERN.test(session.nonce)
  ) {
    throw new Error('创建恢复信息无效，请先到单据列表核实提交结果')
  }
  return session
}

export function openInventoryCreateSession(userId) {
  if (
    !['number', 'string'].includes(typeof userId) ||
    !Number.isSafeInteger(Number(userId)) ||
    Number(userId) <= 0
  ) {
    throw new Error('请先确认当前登录账号')
  }
  const storage = globalThis.sessionStorage
  const raw = storage.getItem(SESSION_KEY)
  let session = raw && !revoked ? parseSession(raw) : null
  if (session && session.userId !== String(userId)) {
    clearInventoryCreateSession()
    session = null
  }
  if (!session) {
    if (!revoked) {
      for (let index = 0; index < storage.length; index++) {
        if (storage.key(index)?.startsWith(PENDING_PREFIX)) {
          throw new Error('创建恢复信息缺失，请先到单据列表核实提交结果')
        }
      }
    }
    session = { version: 1, userId: String(userId), nonce: createIdempotencyKey('session') }
    const serialized = JSON.stringify(session)
    storage.setItem(SESSION_KEY, serialized)
    if (storage.getItem(SESSION_KEY) !== serialized) {
      throw new Error('无法保存创建恢复信息，请恢复浏览器存储后重试')
    }
    revoked = false
  }
  return { userId: session.userId, nonce: session.nonce, generation }
}

export function isInventoryCreateSessionCurrent(owner) {
  if (!owner || revoked || owner.generation !== generation) return false
  try {
    const session = parseSession(globalThis.sessionStorage.getItem(SESSION_KEY))
    return session.userId === owner.userId && session.nonce === owner.nonce
  } catch {
    return false
  }
}

function pendingKey(owner, documentType) {
  if (!DOCUMENT_TYPES.has(documentType)) throw new Error('库存单据类型无效')
  if (!isInventoryCreateSessionCurrent(owner)) {
    throw new Error('登录或恢复会话已变化，请重新进入单据页面')
  }
  return `${PENDING_PREFIX}${owner.userId}:${owner.nonce}:${documentType}`
}

function validatePending(pending, documentType) {
  if (
    pending?.version !== 1 ||
    pending.documentType !== documentType ||
    typeof pending.idempotencyKey !== 'string' ||
    !KEY_PATTERN.test(pending.idempotencyKey) ||
    !pending.payload ||
    typeof pending.payload !== 'object' ||
    Array.isArray(pending.payload) ||
    !Array.isArray(pending.payload.items) ||
    !pending.form ||
    typeof pending.form !== 'object' ||
    !Array.isArray(pending.form.items) ||
    (pending.conflict !== undefined && typeof pending.conflict !== 'boolean')
  ) {
    throw new Error('待恢复的单据记录无效，请先到列表核实提交结果')
  }
  return pending
}

export function readPendingInventoryCreate(owner, documentType) {
  const raw = globalThis.sessionStorage.getItem(pendingKey(owner, documentType))
  if (!raw) return null
  let pending
  try {
    pending = JSON.parse(raw)
  } catch {
    throw new Error('待恢复的单据记录损坏，请先到列表核实提交结果')
  }
  return validatePending(pending, documentType)
}

export function savePendingInventoryCreate(owner, documentType, pending) {
  validatePending(pending, documentType)
  const key = pendingKey(owner, documentType)
  const storage = globalThis.sessionStorage
  const serialized = JSON.stringify(pending)
  storage.setItem(key, serialized)
  if (storage.getItem(key) !== serialized) {
    throw new Error('无法保存创建恢复信息，请恢复浏览器存储后重试')
  }
}

export function clearPendingInventoryCreate(owner, documentType, idempotencyKey) {
  const key = pendingKey(owner, documentType)
  const pending = readPendingInventoryCreate(owner, documentType)
  if (pending?.idempotencyKey === idempotencyKey) globalThis.sessionStorage.removeItem(key)
}
