import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import { chatApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { useSocket } from '@/composables/useSocket'
import { createChatDelivery, normalizeChatId } from '@/utils/chatDelivery'

const CHAT_PERMISSIONS = ['chat:access', 'system:notifications']
const JOIN_TIMEOUT_MS = 10000

export function useChatConversations({ onError, onScroll } = {}) {
  const auth = useAuthStore()
  const { isConnected, getSocket, disconnectSocket } = useSocket()
  const currentUserId = computed(() => normalizeChatId(auth.user?.id))
  const conversations = ref([])
  const searchKeyword = ref('')
  const filteredConversations = computed(() => {
    const keyword = searchKeyword.value.toLowerCase()
    return conversations.value.filter((item) =>
      (item.displayName || item.name || '').toLowerCase().includes(keyword)
    )
  })
  const activeConversation = ref(null)
  const messages = ref([])
  const pendingMessages = ref([])
  const displayedMessages = computed(() => [
    ...messages.value,
    ...pendingMessages.value.filter(
      (message) => message.conversationId === activeConversation.value?.id
    )
  ])
  const inputText = ref('')
  const loadingMessages = ref(false)
  const messageLoadError = ref('')
  const typingUser = ref(null)
  const showContacts = ref(false)
  const contactSearch = ref('')
  const contacts = ref([])
  const owner = computed(() =>
    JSON.stringify([
      auth.user?.id,
      auth.isAuthenticated,
      auth.permissionsLoaded,
      [...auth.permissions].sort()
    ])
  )
  let session
  let mounted = false
  const canChat = () =>
    auth.isAuthenticated &&
    auth.permissionsLoaded &&
    currentUserId.value &&
    CHAT_PERMISSIONS.some((permission) => auth.hasPermission(permission))
  const isCurrent = (value) =>
    value === session &&
    !value.controller.signal.aborted &&
    value.generation === auth.getSessionGeneration() &&
    value.owner === owner.value
  const options = (value) => ({ signal: value.controller.signal })
  const reportError = (error, fallback) => onError?.(error, fallback)

  async function loadConversations() {
    const value = session
    if (!value || !isCurrent(value)) return
    const revision = ++value.listRevision
    try {
      const response = await chatApi.getConversations(options(value))
      if (!isCurrent(value) || revision !== value.listRevision) return
      if (!Array.isArray(response.data?.list)) throw new Error('会话列表响应格式错误')
      conversations.value = response.data.list
    } catch (error) {
      if (isCurrent(value) && revision === value.listRevision)
        reportError(error, '加载会话列表失败')
    }
  }

  async function loadContacts() {
    const value = session
    if (!value || !isCurrent(value)) return
    const revision = ++value.contactsRevision
    try {
      const response = await chatApi.getContacts({ search: contactSearch.value }, options(value))
      if (!isCurrent(value) || revision !== value.contactsRevision) return
      if (!Array.isArray(response.data?.list)) throw new Error('联系人响应格式错误')
      contacts.value = response.data.list
    } catch (error) {
      if (isCurrent(value) && revision === value.contactsRevision)
        reportError(error, '加载联系人失败')
    }
  }

  function applyRead(value, receipt) {
    if (!isCurrent(value)) return
    const conversationId = normalizeChatId(receipt?.conversationId)
    const messageId = normalizeChatId(receipt?.messageId)
    const latestMessageId = normalizeChatId(receipt?.latestMessageId)
    const unreadCount = receipt?.unreadCount
    if (
      !conversationId ||
      !messageId ||
      !latestMessageId ||
      !Number.isSafeInteger(unreadCount) ||
      unreadCount < 0
    )
      return
    if (messageId < (value.readTargets.get(conversationId) || 0)) return
    value.readTargets.set(conversationId, messageId)
    if (latestMessageId < (value.latestMessageIds.get(conversationId) || 0)) return
    const conversation = conversations.value.find((item) => item.id === conversationId)
    if (conversation) conversation.unreadCount = unreadCount
  }

  function requestRead(value) {
    if (
      !isCurrent(value) ||
      !value.roomReady ||
      !activeConversation.value ||
      !messages.value.length
    )
      return
    const conversationId = activeConversation.value.id
    const target = Math.max(...messages.value.map((message) => message.id))
    if (target <= (value.readTargets.get(conversationId) || 0)) return
    const entry = value.readQueue.get(conversationId) || { target: 0, confirmed: 0, running: false }
    entry.target = Math.max(entry.target, target)
    value.readQueue.set(conversationId, entry)
    if (entry.running) return
    entry.running = true
    void (async () => {
      try {
        while (isCurrent(value) && entry.target > entry.confirmed) {
          const messageId = entry.target
          const response = await chatApi.markRead(conversationId, messageId, options(value))
          if (!isCurrent(value)) return
          if (
            response.data?.conversationId !== conversationId ||
            response.data?.messageId !== messageId ||
            !normalizeChatId(response.data.latestMessageId) ||
            !Number.isSafeInteger(response.data.unreadCount) ||
            response.data.unreadCount < 0
          ) {
            throw new Error('已读确认响应格式错误')
          }
          applyRead(value, response.data)
          entry.confirmed = messageId
        }
      } catch (error) {
        if (isCurrent(value)) {
          if (activeConversation.value?.id === conversationId)
            messageLoadError.value = '未读状态同步失败，请重新加载消息'
          reportError(error, '未读状态同步失败，请重新加载消息')
        }
      } finally {
        entry.running = false
      }
    })()
  }

  function acceptMessages(value, rawMessages) {
    if (!isCurrent(value)) return
    const visible = new Map(messages.value.map((message) => [message.id, message]))
    for (const rawMessage of rawMessages) {
      const message = value.delivery.confirm(rawMessage)
      if (!message) continue
      const conversation = conversations.value.find((item) => item.id === message.conversationId)
      if (message.id >= (value.latestMessageIds.get(message.conversationId) || 0)) {
        value.latestMessageIds.set(message.conversationId, message.id)
        if (conversation) {
          conversation.lastMessagePreview = message.content.substring(0, 100)
          conversation.lastMessageAt = message.createdAt
        }
      }
      if (activeConversation.value?.id === message.conversationId) visible.set(message.id, message)
    }
    messages.value = [...visible.values()].sort((left, right) => left.id - right.id)
    onScroll?.()
    requestRead(value)
  }

  function joinRoom(value, conversationId, signal) {
    return new Promise((resolve, reject) => {
      let settled = false
      let timer
      const settle = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', abort)
        if (error) reject(error)
        else resolve()
      }
      const abort = () => settle(new DOMException('请求已取消', 'AbortError'))
      signal.addEventListener('abort', abort, { once: true })
      timer = setTimeout(() => settle(new Error('加入会话超时，请重试')), JOIN_TIMEOUT_MS)
      try {
        value.socket.emit('chat:join', conversationId, (response) => {
          if (!isCurrent(value) || activeConversation.value?.id !== conversationId) {
            if (response?.success) value.socket.emit('chat:leave', conversationId)
            settle(new DOMException('会话已变更', 'AbortError'))
            return
          }
          settle(response?.success ? null : new Error(response?.error || '加入会话失败'))
        })
      } catch (error) {
        settle(error)
      }
    })
  }

  async function synchronizeConversation(conversation, catchUp = false) {
    const value = session
    if (!value || !isCurrent(value) || activeConversation.value?.id !== conversation.id) return
    value.roomController?.abort()
    const controller = new AbortController()
    value.roomController = controller
    const abort = () => controller.abort()
    value.controller.signal.addEventListener('abort', abort, { once: true })
    const revision = ++value.roomRevision
    const ownsRoom = () =>
      isCurrent(value) &&
      !controller.signal.aborted &&
      revision === value.roomRevision &&
      activeConversation.value?.id === conversation.id
    let cursor =
      catchUp && messages.value.length
        ? Math.max(...messages.value.map((message) => message.id))
        : null
    let watermark
    loadingMessages.value = true
    messageLoadError.value = ''
    value.roomReady = false
    try {
      await joinRoom(value, conversation.id, controller.signal)
      if (!ownsRoom()) return
      do {
        const params = { page: 1, pageSize: cursor ? 100 : 50 }
        if (cursor) params.afterId = cursor
        if (watermark) params.untilId = watermark
        const response = await chatApi.getMessages(conversation.id, params, {
          signal: controller.signal
        })
        if (!ownsRoom()) return
        const payload = response.data
        if (!Array.isArray(payload?.list)) throw new Error('消息历史响应格式错误')
        acceptMessages(value, payload.list)
        if (!cursor || !payload.hasMore) break
        const nextCursor = Math.max(
          ...payload.list.map((message) => normalizeChatId(message.id) || 0)
        )
        if (nextCursor <= cursor) throw new Error('消息历史未返回有效的下一页')
        watermark ||= normalizeChatId(payload.latestMessageId)
        cursor = nextCursor
      } while (ownsRoom())
      if (!ownsRoom()) return
      value.roomReady = true
      await nextTick()
      requestRead(value)
      onScroll?.()
    } catch (error) {
      if (ownsRoom()) {
        messageLoadError.value = error.message || '加载消息失败'
        reportError(error, '加载消息失败')
      }
    } finally {
      value.controller.signal.removeEventListener('abort', abort)
      if (ownsRoom()) loadingMessages.value = false
    }
  }

  function openConversation(conversation) {
    if (!session || !isCurrent(session)) return
    const id = normalizeChatId(conversation.id)
    if (!id) return
    if (activeConversation.value?.id !== id) {
      if (activeConversation.value) session.socket.emit('chat:leave', activeConversation.value.id)
      messages.value = []
      inputText.value = ''
      typingUser.value = null
      activeConversation.value = { ...conversation, id }
    }
    return synchronizeConversation(activeConversation.value, false)
  }

  function closeConversation() {
    session?.roomController?.abort()
    if (activeConversation.value && session)
      session.socket.emit('chat:leave', activeConversation.value.id)
    if (session) session.roomReady = false
    activeConversation.value = null
    messages.value = []
    inputText.value = ''
    typingUser.value = null
    loadingMessages.value = false
    messageLoadError.value = ''
    return loadConversations()
  }
  const resyncActiveConversation = () =>
    activeConversation.value && synchronizeConversation(activeConversation.value, true)

  function sendMessage(event) {
    if (event?.isComposing || event?.keyCode === 229) return
    event?.preventDefault()
    if (!session || !isCurrent(session) || !activeConversation.value || !inputText.value.trim())
      return
    try {
      session.delivery.send({
        conversationId: activeConversation.value.id,
        content: inputText.value
      })
      inputText.value = ''
      onScroll?.()
    } catch (error) {
      reportError(error, '消息发送失败')
    }
  }
  const retryMessage = (id) => session && isCurrent(session) && session.delivery.retry(id)
  const handleTyping = () => {
    if (session && isCurrent(session) && activeConversation.value)
      session.socket.emit('chat:typing', activeConversation.value.id)
  }

  async function startChatWith(user) {
    const value = session
    if (!value || !isCurrent(value)) return
    showContacts.value = false
    try {
      const response = await chatApi.createPrivateConversation(user.id, options(value))
      if (!isCurrent(value)) return
      const id = normalizeChatId(response.data.conversationId)
      if (!id) throw new Error('创建会话未返回有效编号')
      await loadConversations()
      if (!isCurrent(value)) return
      return openConversation(
        conversations.value.find((item) => item.id === id) || {
          id,
          type: 'private',
          displayName: user.realName || user.username,
          displayAvatar: user.avatar,
          otherOnline: user.online,
          unreadCount: 0
        }
      )
    } catch (error) {
      if (isCurrent(value)) reportError(error, '创建会话失败')
    }
  }

  function bindSession(value) {
    const onNewMessage = (data) => {
      const messageId = normalizeChatId(data.messageId)
      if (
        messageId &&
        (messageId < (value.latestMessageIds.get(data.conversationId) || 0) ||
          value.notificationIds.has(messageId))
      )
        return
      if (messageId) {
        value.latestMessageIds.set(data.conversationId, messageId)
        value.notificationIds.add(messageId)
        if (value.notificationIds.size > 500)
          value.notificationIds.delete(value.notificationIds.values().next().value)
      }
      const conversation = conversations.value.find((item) => item.id === data.conversationId)
      if (conversation) {
        conversation.lastMessagePreview = data.preview
        conversation.lastMessageAt = data.createdAt || new Date().toISOString()
        conversation.unreadCount = Number.isSafeInteger(data.unreadCount)
          ? data.unreadCount
          : (conversation.unreadCount || 0) + 1
        requestRead(value)
      } else void loadConversations()
    }
    const onTyping = (data) => {
      if (
        !activeConversation.value ||
        data.conversationId !== activeConversation.value.id ||
        data.userId === currentUserId.value
      )
        return
      typingUser.value = data.userName
      clearTimeout(value.typingTimer)
      value.typingTimer = setTimeout(() => {
        if (isCurrent(value)) typingUser.value = null
      }, 3000)
    }
    const onOnline = (data) => {
      conversations.value.forEach((conversation) => {
        if (
          conversation.type === 'private' &&
          conversation.members?.some((member) => member.id === data.userId)
        )
          conversation.otherOnline = data.online
      })
    }
    value.listeners = new Map(
      [
        ['chat:message', (data) => acceptMessages(value, [data])],
        ['chat:new-message', onNewMessage],
        ['chat:typing', onTyping],
        ['user:online', onOnline],
        ['chat:read', (data) => applyRead(value, data)],
        [
          'connect',
          () => {
            void loadConversations()
            void resyncActiveConversation()
          }
        ],
        [
          'disconnect',
          () => {
            value.roomController?.abort()
            value.roomReady = false
            loadingMessages.value = false
          }
        ]
      ].map(([event, handler]) => [
        event,
        (data) => {
          if (isCurrent(value)) handler(data)
        }
      ])
    )
    value.listeners.forEach((handler, event) => value.socket.on(event, handler))
  }

  function disposeSession(clearPending = false) {
    const value = session
    if (value) {
      value.controller.abort()
      value.roomController?.abort()
      if (activeConversation.value) value.socket.emit('chat:leave', activeConversation.value.id)
      value.listeners.forEach((handler, event) => value.socket.off(event, handler))
      value.delivery.dispose({ clearPending })
      clearTimeout(value.typingTimer)
      if (
        value.generation !== auth.getSessionGeneration() ||
        value.userId !== currentUserId.value ||
        !auth.isAuthenticated
      )
        disconnectSocket()
      session = undefined
    }
    conversations.value = []
    contacts.value = []
    activeConversation.value = null
    messages.value = []
    pendingMessages.value = []
    inputText.value = ''
    searchKeyword.value = ''
    contactSearch.value = ''
    showContacts.value = false
    typingUser.value = null
    loadingMessages.value = false
    messageLoadError.value = ''
  }

  function startSession() {
    if (!mounted || !canChat()) return
    const value = {
      owner: owner.value,
      generation: auth.getSessionGeneration(),
      userId: currentUserId.value,
      controller: new AbortController(),
      socket: getSocket(),
      listeners: new Map(),
      latestMessageIds: new Map(),
      notificationIds: new Set(),
      readTargets: new Map(),
      readQueue: new Map(),
      listRevision: 0,
      contactsRevision: 0,
      roomRevision: 0,
      roomReady: false
    }
    session = value
    value.delivery = createChatDelivery({
      socket: value.socket,
      senderId: value.userId,
      onMessage: (message) => acceptMessages(value, [message]),
      onPendingChange: (pending) => {
        if (isCurrent(value)) pendingMessages.value = pending
      },
      onError: (error) => {
        if (isCurrent(value)) reportError(error, '消息发送未确认，请点击重试')
      }
    })
    bindSession(value)
    void loadConversations()
    void loadContacts()
  }

  watch(
    owner,
    () => {
      disposeSession(true)
      startSession()
    },
    { flush: 'sync' }
  )
  watch(contactSearch, () => {
    void loadContacts()
  })
  onMounted(() => {
    mounted = true
    startSession()
  })
  onScopeDispose(() => {
    mounted = false
    disposeSession()
  })

  return {
    isConnected,
    currentUserId,
    conversations,
    searchKeyword,
    filteredConversations,
    activeConversation,
    messages,
    pendingMessages,
    displayedMessages,
    inputText,
    loadingMessages,
    messageLoadError,
    typingUser,
    showContacts,
    contactSearch,
    contacts,
    openConversation,
    closeConversation,
    resyncActiveConversation,
    sendMessage,
    retryMessage,
    handleTyping,
    startChatWith
  }
}
