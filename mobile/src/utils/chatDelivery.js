const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function normalizeChatId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const id = Number(value)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export function createClientMessageId(cryptoProvider = globalThis.crypto) {
  if (cryptoProvider?.randomUUID) return cryptoProvider.randomUUID()
  const bytes = new Uint8Array(16)
  cryptoProvider.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function normalizeChatMessage(message) {
  if (!message || typeof message !== 'object') return null
  const id = normalizeChatId(message.id)
  const conversationId = normalizeChatId(message.conversationId ?? message.conversation_id)
  const senderId = normalizeChatId(message.senderId ?? message.sender_id)
  if (!id || !conversationId || !senderId || typeof message.content !== 'string') return null
  return {
    ...message,
    id,
    conversationId,
    senderId,
    senderName: message.senderName ?? message.sender_name,
    senderRealName: message.senderRealName ?? message.sender_real_name,
    senderAvatar: message.senderAvatar ?? message.sender_avatar,
    clientMessageId: message.clientMessageId ?? message.client_message_id ?? null,
    createdAt: message.createdAt ?? message.created_at
  }
}

export function createChatDelivery({
  socket,
  senderId: rawSenderId,
  onMessage,
  onPendingChange,
  onError,
  storage = globalThis.sessionStorage,
  timeoutMs = 10000
}) {
  const senderId = normalizeChatId(rawSenderId)
  if (!senderId) throw new Error('聊天用户无效')
  const pending = new Map()
  const storageKey = `erp:chat:pending:${senderId}`
  let disposed = false

  const publish = () => {
    const messages = Array.from(pending.values(), (entry) => ({ ...entry.message }))
    try {
      if (messages.length) storage?.setItem(storageKey, JSON.stringify(messages))
      else storage?.removeItem(storageKey)
    } catch {
      /* Retry keys remain in memory when browser storage is unavailable. */
    }
    onPendingChange?.(messages)
  }

  try {
    const restored = JSON.parse(storage?.getItem(storageKey) || '[]')
    if (Array.isArray(restored)) {
      for (const message of restored) {
        if (
          !UUID_PATTERN.test(message?.clientMessageId || '') ||
          normalizeChatId(message.conversationId) === null ||
          normalizeChatId(message.senderId) !== senderId ||
          message.type !== 'text' ||
          typeof message.content !== 'string' ||
          !message.content.trim() ||
          message.content.length > 2000
        )
          continue
        const clientMessageId = message.clientMessageId.toLowerCase()
        pending.set(clientMessageId, {
          message: {
            ...message,
            id: `pending:${clientMessageId}`,
            clientMessageId,
            conversationId: normalizeChatId(message.conversationId),
            senderId,
            deliveryStatus: 'failed'
          },
          timer: null,
          attempt: 0
        })
      }
    }
  } catch {
    /* Ignore malformed local drafts. */
  }
  publish()

  function confirm(rawMessage, expectedKey) {
    const message = normalizeChatMessage(rawMessage)
    if (!message) return null
    if (expectedKey && message.clientMessageId && message.clientMessageId !== expectedKey)
      return null
    const key = expectedKey || message.clientMessageId
    const entry = pending.get(key)
    if (entry) {
      const original = entry.message
      if (
        message.conversationId !== original.conversationId ||
        message.senderId !== senderId ||
        message.content !== original.content ||
        message.type !== original.type
      )
        return null
      clearTimeout(entry.timer)
      pending.delete(key)
      publish()
      message.clientMessageId = key
    }
    return message
  }

  function attempt(entry) {
    if (disposed) return
    clearTimeout(entry.timer)
    const attemptNumber = ++entry.attempt
    entry.message.deliveryStatus = 'sending'
    publish()
    const fail = (error) => {
      if (
        disposed ||
        !pending.has(entry.message.clientMessageId) ||
        entry.attempt !== attemptNumber
      )
        return
      clearTimeout(entry.timer)
      entry.message.deliveryStatus = 'failed'
      publish()
      onError?.(error)
    }
    entry.timer = setTimeout(() => fail('消息发送未确认，请点击重试'), timeoutMs)
    try {
      if (!socket) throw new Error('实时连接不可用')
      const { conversationId, content, type, clientMessageId } = entry.message
      socket.emit('chat:send', { conversationId, content, type, clientMessageId }, (response) => {
        if (disposed || !pending.has(clientMessageId)) return
        if (response?.success && response.message) {
          const message = confirm(response.message, clientMessageId)
          if (message) onMessage?.(message)
          else fail('消息发送确认无效，请点击重试')
        } else {
          fail(response?.error || '消息发送失败，请点击重试')
        }
      })
    } catch (error) {
      fail(error.message)
    }
  }

  return {
    send({ conversationId: rawConversationId, content: rawContent }) {
      if (disposed) throw new Error('聊天页面已关闭')
      const conversationId = normalizeChatId(rawConversationId)
      const content = typeof rawContent === 'string' ? rawContent.trim() : ''
      if (!conversationId || !content || content.length > 2000) throw new Error('消息参数无效')
      const clientMessageId = createClientMessageId()
      const entry = {
        message: {
          id: `pending:${clientMessageId}`,
          clientMessageId,
          conversationId,
          senderId,
          content,
          type: 'text',
          createdAt: new Date().toISOString(),
          deliveryStatus: 'sending'
        },
        timer: null,
        attempt: 0
      }
      pending.set(clientMessageId, entry)
      attempt(entry)
      return clientMessageId
    },
    retry(clientMessageId) {
      const entry = pending.get(clientMessageId)
      if (entry && entry.message.deliveryStatus === 'failed') attempt(entry)
    },
    confirm,
    dispose({ clearPending = false } = {}) {
      disposed = true
      pending.forEach((entry) => clearTimeout(entry.timer))
      if (clearPending) {
        pending.clear()
        publish()
      }
    }
  }
}
