import { AI_OPERATION_ID_PATTERN, isMobileAiOperationNotExecuted, normalizeMobileAiReceipts } from '@/constants/aiConstants'
import { formatDate } from './format'

export function createAiMessageId() {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid && AI_OPERATION_ID_PATTERN.test(uuid)) return uuid
  const bytes = new Uint8Array(16)
  if (typeof globalThis.crypto?.getRandomValues !== 'function') throw new Error('无法生成消息标识，请刷新后重试')
  globalThis.crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function normalizeMobileAiHistoryMessage(row) {
  if (!row || !['user', 'assistant'].includes(row.role) || typeof row.content !== 'string' ||
    !['string', 'number'].includes(typeof row.id) || !String(row.id).trim()) return null
  return {
    ...row,
    id: row.id == null ? '' : String(row.id),
    clientMessageId: typeof row.clientMessageId === 'string' ? row.clientMessageId : '',
    content: row.content,
    receipts: row.role === 'assistant' && !row.restricted ? normalizeMobileAiReceipts(row) : [],
    isError: row.failed === true,
    time: row.time || (row.createdAt ? formatDate(row.createdAt, 'MM-DD HH:mm') : '')
  }
}

export function normalizeMobileAiHistoryMessages(rows) {
  if (!Array.isArray(rows)) throw new Error('服务未返回有效的对话历史')
  const messages = rows.map(normalizeMobileAiHistoryMessage)
  if (messages.some(message => !message)) throw new Error('保存的对话记录格式无效，请重试读取')
  return messages
}

const identity = message => message.clientMessageId
  ? `${message.clientMessageId}:${message.role}`
  : message.id ? `row:${message.id}` : message

export function mergeMobileAiHistoryMessages(current, incoming, prepend = false) {
  const incomingByKey = new Map(incoming.map(message => [identity(message), message]))
  const merged = current.map(message => {
    const replacement = incomingByKey.get(identity(message))
    if (!replacement || (message.receipts?.some(receipt => receipt.busy) && !replacement.restricted)) return message
    if (!replacement.restricted) {
      if (message.role === 'assistant' && message.pending !== true && replacement.pending === true) return message
      const currentUpdated = Date.parse(message.updatedAt || '')
      const nextUpdated = Date.parse(replacement.updatedAt || '')
      if (Number.isFinite(currentUpdated) && Number.isFinite(nextUpdated) && nextUpdated < currentUpdated) return message
      const confirmed = message.receipts?.some(receipt => receipt.operationId && receipt.result?.executed === true &&
        replacement.receipts?.some(item => item.operationId === receipt.operationId && item.result?.executed !== true))
      if (confirmed) return message
      const retired = message.receipts?.some(receipt => isMobileAiOperationNotExecuted(receipt.result) &&
        replacement.receipts?.some(item => item.operationId === receipt.operationId && !isMobileAiOperationNotExecuted(item.result)))
      if (retired) return message
    }
    for (const receipt of replacement.receipts || []) {
      const previous = message.receipts?.find(item => item.operationId && item.operationId === receipt.operationId)
      // A durable unexecuted receipt ends the original operation. A previous
      // network failure must not restore its unknown state or credentials.
      if (isMobileAiOperationNotExecuted(receipt.result)) continue
      if (previous?.outcomeUnknown) {
        // A saved preview cannot resolve a confirmation whose outcome was
        // never verified. Only a fresh operation receipt can release it.
        Object.assign(receipt, { outcomeUnknown: true, state: previous.state,
          error: previous.error, confirmationToken: '' })
      } else if (receipt.result?.type === 'mutation_preview' && !receipt.confirmationToken && previous?.confirmationToken) {
        receipt.confirmationToken = previous.confirmationToken
      }
    }
    return replacement
  })
  const currentKeys = new Set(current.map(identity))
  const added = [...incomingByKey.values()].filter(message => !currentKeys.has(identity(message)))
  const result = prepend ? [...added, ...merged] : [...merged, ...added]
  return result.sort((left, right) => {
    const leftCreated = Date.parse(left.createdAt || '')
    const rightCreated = Date.parse(right.createdAt || '')
    if (Number.isFinite(leftCreated) && Number.isFinite(rightCreated) && leftCreated !== rightCreated) return leftCreated - rightCreated
    const leftNumeric = /^\d+$/.test(left.id || '')
    const rightNumeric = /^\d+$/.test(right.id || '')
    if (leftNumeric && rightNumeric) {
      const leftId = left.id.replace(/^0+(?=\d)/, '')
      const rightId = right.id.replace(/^0+(?=\d)/, '')
      return leftId.length !== rightId.length ? leftId.length - rightId.length : leftId < rightId ? -1 : leftId > rightId ? 1 : 0
    }
    if (leftNumeric && right.id?.includes(':')) return -1
    if (rightNumeric && left.id?.includes(':')) return 1
    return 0
  })
}
