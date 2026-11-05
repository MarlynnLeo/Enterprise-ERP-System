import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive, ref } from 'vue'
import Chat from '@/views/Chat.vue'
import { chatApi } from '@/api'
import { showToast } from 'vant'

const connection = vi.hoisted(() => ({ socket: null }))
let auth
let generation = 0
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/composables/useSocket', () => ({
  useSocket: () => ({
    isConnected: ref(true),
    getSocket: () => connection.socket,
    disconnectSocket: vi.fn()
  })
}))
vi.mock('@/api', () => ({
  chatApi: {
    getConversations: vi.fn(),
    getMessages: vi.fn(),
    getContacts: vi.fn(),
    markRead: vi.fn(),
    createPrivateConversation: vi.fn()
  }
}))
vi.mock('vant', async () => ({ ...(await vi.importActual('vant')), showToast: vi.fn() }))

let wrapper
let listeners
const incoming = (event, data) => listeners.get(event)?.forEach((callback) => callback(data))
const sends = () => connection.socket.emit.mock.calls.filter((call) => call[0] === 'chat:send')
const message = (payload) => ({
  id: 501,
  conversation_id: 42,
  sender_id: 7,
  content: payload.content,
  type: 'text',
  client_message_id: payload.clientMessageId,
  sender_name: 'Sender',
  created_at: '2026-11-04 08:00:00'
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((accept, decline) => {
    resolve = accept
    reject = decline
  })
  return { promise, resolve, reject }
}
const historyMessage = (id, content = `message-${id}`) => ({
  ...message({ content, clientMessageId: null }),
  id,
  sender_id: 8
})
const history = (list, latestMessageId = list.at(-1)?.id || 0, hasMore = false) => ({
  data: { list, latestMessageId, hasMore }
})

beforeEach(() => {
  sessionStorage.clear()
  vi.clearAllMocks()
  generation = 0
  auth = reactive({
    user: { id: 7 },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['chat:access'],
    getSessionGeneration: () => generation,
    hasPermission: (permission) => auth.permissionsLoaded && auth.permissions.includes(permission)
  })
  listeners = new Map()
  connection.socket = {
    emit: vi.fn((event, _id, acknowledge) => {
      if (event === 'chat:join') acknowledge?.({ success: true })
    }),
    on: vi.fn((event, callback) => {
      if (!listeners.has(event)) listeners.set(event, new Set())
      listeners.get(event).add(callback)
    }),
    off: vi.fn((event, callback) => listeners.get(event)?.delete(callback))
  }
  chatApi.getConversations.mockResolvedValue({
    data: { list: [{ id: 42, type: 'private', displayName: 'Conversation', unreadCount: 0 }] }
  })
  chatApi.getMessages.mockReset().mockResolvedValue(history([]))
  chatApi.getContacts.mockResolvedValue({ data: { list: [] } })
  chatApi.markRead.mockReset().mockImplementation(async (conversationId, messageId) => ({
    data: { conversationId, messageId, latestMessageId: messageId, unreadCount: 0 }
  }))
})
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
})

async function open() {
  wrapper = mount(Chat)
  await flushPromises()
  await wrapper.get('.conversation-item').trigger('click')
  await flushPromises()
}
async function send(content) {
  await wrapper.get('.input-row input').setValue(content)
  await wrapper.get('.send-btn').trigger('click')
  return sends().at(-1)
}

test('failed send remains visible and clicking retry preserves the original UUID and text', async () => {
  await open()
  const [, payload, acknowledge] = await send('retained message')
  expect(wrapper.get('.input-row input').element.value).toBe('')
  acknowledge({ error: '发送失败' })
  await flushPromises()
  expect(wrapper.get('.message-row').text()).toContain('retained message')
  await wrapper.get('.input-row input').setValue('a different new message')
  await wrapper.get('.delivery-retry').trigger('click')
  expect(sends()[1][1]).toEqual(payload)
  sends()[1][2]({ success: true, message: message(payload) })
  await flushPromises()
  expect(wrapper.findAll('.message-row')).toHaveLength(1)
  expect(wrapper.find('.delivery-retry').exists()).toBe(false)
  expect(wrapper.get('.input-row input').element.value).toBe('a different new message')
})

test('matching snake-case broadcast and a late acknowledgement render one self message', async () => {
  await open()
  const [, payload, acknowledge] = await send('one rendered message')
  incoming('chat:message', message(payload))
  acknowledge({ success: true, message: message(payload) })
  incoming('chat:message', message(payload))
  await flushPromises()
  expect(wrapper.findAll('.message-row')).toHaveLength(1)
  expect(wrapper.get('.message-row').classes()).toContain('is-self')
  expect(wrapper.find('.delivery-status').exists()).toBe(false)
})

test('reopening the page keeps pending keys, and loaded committed history removes the retry draft', async () => {
  await open()
  const [, payload] = await send('previous page draft')
  wrapper.unmount()
  wrapper = null
  chatApi.getMessages.mockResolvedValue({ data: { list: [message(payload)] } })
  await open()
  expect(sends()).toHaveLength(1)
  expect(wrapper.findAll('.message-row')).toHaveLength(1)
  expect(wrapper.find('.delivery-retry').exists()).toBe(false)
  expect(sessionStorage.getItem('erp:chat:pending:7')).toBeNull()
})

test('repeated new-message notifications cannot inflate the unread badge', async () => {
  wrapper = mount(Chat)
  await flushPromises()
  const data = { conversationId: 42, messageId: 501, preview: 'new message', unreadCount: 1 }
  incoming('chat:new-message', data)
  incoming('chat:new-message', data)
  await flushPromises()
  expect(wrapper.get('.conv-bottom .van-badge').text()).toBe('1')
})

test('a later notification cannot be overwritten by an older message or acknowledgement', async () => {
  wrapper = mount(Chat)
  await flushPromises()
  incoming('chat:new-message', {
    conversationId: 42,
    messageId: 502,
    preview: 'newest',
    unreadCount: 2
  })
  incoming('chat:new-message', {
    conversationId: 42,
    messageId: 501,
    preview: 'older',
    unreadCount: 1
  })
  incoming('chat:message', message({ content: 'old acknowledged message', clientMessageId: null }))
  await flushPromises()
  expect(wrapper.get('.conv-preview').text()).toBe('newest')
  expect(wrapper.get('.conv-bottom .van-badge').text()).toBe('2')
})

test('page cleanup removes only its own listeners from the shared socket', async () => {
  const otherListener = vi.fn()
  connection.socket.on('chat:message', otherListener)
  await open()
  wrapper.unmount()
  wrapper = null
  expect(listeners.get('chat:message')).toEqual(new Set([otherListener]))
})

test('waits for the room acknowledgement and merges messages arriving during the history read', async () => {
  let acknowledgeJoin
  const pending = deferred()
  connection.socket.emit.mockImplementation((event, _id, acknowledge) => {
    if (event === 'chat:join') acknowledgeJoin = acknowledge
  })
  chatApi.getMessages.mockReturnValueOnce(pending.promise)
  wrapper = mount(Chat)
  await flushPromises()
  await wrapper.get('.conversation-item').trigger('click')
  expect(chatApi.getMessages).not.toHaveBeenCalled()
  acknowledgeJoin({ success: true })
  await flushPromises()
  incoming('chat:message', historyMessage(601, 'during history'))
  await flushPromises()
  expect(chatApi.markRead).not.toHaveBeenCalled()
  pending.resolve(
    history([historyMessage(600, 'stored history'), historyMessage(601, 'during history')])
  )
  await flushPromises()
  expect(wrapper.findAll('.message-row')).toHaveLength(2)
  expect(wrapper.text()).toContain('stored history')
  expect(wrapper.text()).toContain('during history')
  expect(chatApi.markRead).toHaveBeenCalledWith(42, 601, { signal: expect.any(AbortSignal) })
})

test('reconnect catches up multiple pages without skipping messages received during the fetch', async () => {
  chatApi.getMessages.mockResolvedValueOnce(history([historyMessage(100)]))
  await open()
  const pending = deferred()
  chatApi.getMessages.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(
    history(
      Array.from({ length: 50 }, (_, index) => historyMessage(index + 201)),
      250
    )
  )
  incoming('connect')
  await flushPromises()
  expect(chatApi.getMessages.mock.calls[1][1]).toEqual({ page: 1, pageSize: 100, afterId: 100 })
  incoming('chat:message', historyMessage(251, 'live after snapshot'))
  pending.resolve(
    history(
      Array.from({ length: 100 }, (_, index) => historyMessage(index + 101)),
      250,
      true
    )
  )
  await flushPromises()
  expect(chatApi.getMessages.mock.calls[2][1]).toEqual({
    page: 1,
    pageSize: 100,
    afterId: 200,
    untilId: 250
  })
  expect(wrapper.findAll('.message-row')).toHaveLength(152)
  expect(wrapper.findAll('.msg-bubble').at(-1).text()).toBe('live after snapshot')
  expect(chatApi.markRead.mock.calls.at(-1)[1]).toBe(251)
})

test('failed room join preserves unread state and offers a retry without fetching or marking read', async () => {
  connection.socket.emit.mockImplementation((event, _id, acknowledge) => {
    if (event === 'chat:join') acknowledge?.({ error: 'FORBIDDEN' })
  })
  chatApi.getConversations.mockResolvedValue({
    data: { list: [{ id: 42, type: 'private', displayName: 'Conversation', unreadCount: 3 }] }
  })
  await open()
  expect(chatApi.getMessages).not.toHaveBeenCalled()
  expect(chatApi.markRead).not.toHaveBeenCalled()
  expect(wrapper.get('[role="status"]').text()).toContain('重新加载')
  await wrapper.get('.chat-room-view .van-nav-bar__left .van-icon').trigger('click')
  await flushPromises()
  expect(wrapper.get('.conv-bottom .van-badge').text()).toBe('3')
})

test('a late read receipt cannot clear a newer unread notification or restore already read messages', async () => {
  const firstRead = deferred()
  const secondRead = deferred()
  chatApi.getMessages.mockResolvedValueOnce(history([historyMessage(501)]))
  chatApi.markRead.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(secondRead.promise)
  await open()
  incoming('chat:message', historyMessage(502))
  incoming('chat:new-message', {
    conversationId: 42,
    messageId: 502,
    preview: 'newer',
    unreadCount: 1
  })
  const pendingList = deferred()
  chatApi.getConversations.mockReturnValueOnce(pendingList.promise)
  await wrapper.get('.chat-room-view .van-nav-bar__left .van-icon').trigger('click')
  firstRead.resolve({
    data: { conversationId: 42, messageId: 501, latestMessageId: 501, unreadCount: 0 }
  })
  await flushPromises()
  expect(wrapper.get('.conv-bottom .van-badge').text()).toBe('1')
  secondRead.resolve({
    data: { conversationId: 42, messageId: 502, latestMessageId: 502, unreadCount: 0 }
  })
  await flushPromises()
  incoming('chat:read', {
    conversationId: 42,
    messageId: 501,
    latestMessageId: 502,
    unreadCount: 1
  })
  await flushPromises()
  expect(wrapper.find('.conv-bottom .van-badge').exists()).toBe(false)
  pendingList.resolve({ data: { list: [] } })
})

test.each(['logout', 'switch', 'revoke'])(
  'cancels history and drops stale messages after %s',
  async (reason) => {
    const pending = deferred()
    chatApi.getMessages.mockReturnValueOnce(pending.promise)
    await open()
    const signal = chatApi.getMessages.mock.calls[0][2].signal
    const oldMessageListener = connection.socket.on.mock.calls.find(
      ([event]) => event === 'chat:message'
    )[1]
    if (reason === 'logout') {
      generation++
      auth.isAuthenticated = false
    }
    if (reason === 'switch') {
      generation++
      auth.user = { id: 9 }
    }
    if (reason === 'revoke') auth.permissions = []
    expect(signal.aborted).toBe(true)
    pending.resolve(history([historyMessage(601, 'previous account history')]))
    oldMessageListener(historyMessage(602, 'previous socket data'))
    await flushPromises()
    expect(wrapper.find('.message-row').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('previous account')
    expect(wrapper.text()).not.toContain('previous socket data')
    expect(chatApi.markRead).not.toHaveBeenCalled()
    expect(showToast).not.toHaveBeenCalled()
  }
)

test('changing accounts removes old pending drafts and rejects a late successful acknowledgement', async () => {
  await open()
  const [, payload, acknowledge] = await send('private old account draft')
  expect(sessionStorage.getItem('erp:chat:pending:7')).toContain('private old account draft')
  generation++
  auth.user = { id: 9 }
  await flushPromises()
  acknowledge({ success: true, message: message(payload) })
  await flushPromises()
  expect(sessionStorage.getItem('erp:chat:pending:7')).toBeNull()
  expect(wrapper.text()).not.toContain('private old account draft')
})

test('a previous conversation response cannot replace the newly selected room', async () => {
  const oldHistory = deferred()
  chatApi.getConversations.mockResolvedValue({
    data: {
      list: [
        { id: 42, displayName: 'First' },
        { id: 43, displayName: 'Second' }
      ]
    }
  })
  chatApi.getMessages
    .mockReturnValueOnce(oldHistory.promise)
    .mockResolvedValueOnce(
      history([{ ...historyMessage(701, 'second room'), conversation_id: 43 }])
    )
  wrapper = mount(Chat)
  await flushPromises()
  await wrapper.findAll('.conversation-item')[0].trigger('click')
  await flushPromises()
  await wrapper.get('.chat-room-view .van-nav-bar__left .van-icon').trigger('click')
  await flushPromises()
  await wrapper.findAll('.conversation-item')[1].trigger('click')
  await flushPromises()
  oldHistory.resolve(history([historyMessage(601, 'old first room')]))
  await flushPromises()
  expect(wrapper.text()).toContain('second room')
  expect(wrapper.text()).not.toContain('old first room')
})

test('unmount cancels the pending history request and ignores its late rejection', async () => {
  const pending = deferred()
  chatApi.getMessages.mockReturnValueOnce(pending.promise)
  await open()
  const signal = chatApi.getMessages.mock.calls[0][2].signal
  wrapper.unmount()
  wrapper = null
  pending.reject(new Error('late network failure'))
  await flushPromises()
  expect(signal.aborted).toBe(true)
  expect(showToast).not.toHaveBeenCalled()
})

test('IME confirmation does not send until the user finishes composing', async () => {
  await open()
  const input = wrapper.get('.input-row input')
  await input.setValue('中文消息')
  await input.trigger('keydown', { key: 'Enter', isComposing: true })
  expect(sends()).toHaveLength(0)
  await input.trigger('keydown', { key: 'Enter', isComposing: false })
  expect(sends()).toHaveLength(1)
})
