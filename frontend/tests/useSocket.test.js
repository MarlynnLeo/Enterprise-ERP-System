import { defineComponent } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { io } from 'socket.io-client'
import { ElNotification } from 'element-plus/es/components/notification/index'
import { useSocket } from '@/composables/useSocket'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { tokenManager } from '@/utils/unifiedStorage'
import { userApi } from '@/api/user'

const navigation = vi.hoisted(() => ({ replace: vi.fn(async () => {}), push: vi.fn(async () => {}) }))
vi.mock('@/router', () => ({ default: navigation }))
vi.mock('@/api/user', () => ({ userApi: { getPermissions: vi.fn() } }))
vi.mock('@/services/axiosInstance', () => ({ resetCsrfToken: vi.fn() }))

vi.mock('socket.io-client', () => ({ io: vi.fn() }))
vi.mock('element-plus/es/components/notification/index', () => ({ ElNotification: vi.fn() }))

const wrappers = []
const clients = []
const consumer = (options) => {
  let connection
  const wrapper = mount(defineComponent({
    setup() { connection = useSocket(options); return () => null }
  }))
  wrappers.push(wrapper)
  return { wrapper, connection }
}

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  tokenManager.setUser({ id: 1, username: 'operator' })
  setActivePinia(createPinia())
  clients.length = 0
  io.mockImplementation(() => {
    const listeners = new Map()
    const client = {
      connected: false,
      on: vi.fn((event, callback) => { listeners.set(event, callback) }),
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(() => listeners.clear()),
      emit(event, data) {
        if (event === 'connect') client.connected = true
        if (event === 'disconnect') client.connected = false
        listeners.get(event)?.(data)
      }
    }
    clients.push(client)
    return client
  })
})

afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
})

describe('shared notification socket lifecycle', () => {
  test('old session callbacks cannot show notifications or change a new connection state', () => {
    const first = consumer()
    first.connection.connect()
    const oldNotify = clients[0].on.mock.calls.find(([event]) => event === 'notification:new')[1]
    const oldDisconnect = clients[0].on.mock.calls.find(([event]) => event === 'disconnect')[1]
    const auth = useAuthStore()
    auth.clearClientSession()
    auth.user = { id: 2, username: 'new-operator' }
    const second = consumer()
    second.connection.connect()
    clients[1].emit('connect')
    oldNotify({ title: '旧账户通知', content: '旧账户数据' })
    oldDisconnect('transport close')
    expect(ElNotification).not.toHaveBeenCalled()
    expect(second.connection.connected.value).toBe(true)
    clients[1].emit('notification:new', { title: '当前账户通知' })
    expect(ElNotification).toHaveBeenCalledTimes(1)
  })

  test('a machine-readable authentication failure stops reconnecting and can silently refresh once', async () => {
    const axiosMod = await import('@/services/axiosInstance')
    const refreshMock = vi.fn().mockResolvedValue(undefined)
    axiosMod.refreshSessionOnce = refreshMock

    const session = consumer()
    session.connection.connect()
    expect(io.mock.calls[0][1].reconnectionAttempts).toBe(Infinity)

    clients[0].emit('connect_error', { message: '认证失败', data: { code: 'AUTHENTICATION_ERROR' } })
    expect(clients[0].disconnect).toHaveBeenCalledTimes(1)
    expect(session.connection.connected.value).toBe(false)

    await vi.waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(clients[0].connect).toHaveBeenCalledTimes(2))
    delete axiosMod.refreshSessionOnce
  })

  test('shares an in-flight connection and propagates connection state to every consumer', () => {
    const first = consumer()
    const second = consumer()
    first.connection.connect()
    second.connection.connect()
    expect(io).toHaveBeenCalledTimes(1)
    clients[0].emit('connect')
    expect(first.connection.connected.value).toBe(true)
    expect(second.connection.connected.value).toBe(true)
    clients[0].emit('disconnect', 'transport close')
    const third = consumer()
    third.connection.connect()
    expect(io).toHaveBeenCalledTimes(1)
    clients[0].emit('connect')
    expect(third.connection.connected.value).toBe(true)
  })

  test('connect and disconnect are idempotent without releasing another consumer', () => {
    const first = consumer()
    const second = consumer()
    first.connection.connect()
    first.connection.connect()
    second.connection.connect()
    first.connection.disconnect()
    first.connection.disconnect()
    first.wrapper.unmount()
    expect(clients[0].disconnect).not.toHaveBeenCalled()
    second.connection.disconnect()
    expect(clients[0].disconnect).toHaveBeenCalledTimes(1)
  })

  test('teardown closes an unfinished connection and removes callbacks before remount', () => {
    const oldCallback = vi.fn()
    const first = consumer({ onUnreadCountChange: oldCallback })
    first.connection.connect()
    first.wrapper.unmount()
    expect(clients[0].disconnect).toHaveBeenCalledTimes(1)
    clients[0].emit('notification:new', { title: 'late' })
    expect(ElNotification).not.toHaveBeenCalled()

    const callback = vi.fn()
    const second = consumer({ onUnreadCountChange: callback })
    second.connection.connect()
    expect(io).toHaveBeenCalledTimes(2)
    clients[1].emit('notification:new', { title: 'current' })
    expect(ElNotification).toHaveBeenCalledTimes(1)
    expect(oldCallback).not.toHaveBeenCalled()
    expect(callback).toHaveBeenCalledTimes(1)
  })

  test('server revocation immediately removes mounted-session authority and navigates to login', async () => {
    const auth = useAuthStore()
    userApi.getPermissions.mockResolvedValueOnce({ data: ['*'] })
    await auth.fetchUserPermissions()
    const first = consumer()
    first.connection.connect()
    clients[0].emit('connect')
    clients[0].emit('auth:revoked', { reason: 'role_menus_changed' })
    expect(auth.isAuthenticated).toBe(false)
    expect(auth.hasPermission('system:permissions:manage')).toBe(false)
    expect(first.connection.connected.value).toBe(false)
    expect(clients[0].disconnect).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/login'))
  })

  test('a previous-login socket revocation cannot clear a newer account', async () => {
    const auth = useAuthStore()
    const first = consumer()
    first.connection.connect()
    auth.clearClientSession()
    auth.user = { id: 2, username: 'new-operator' }
    userApi.getPermissions.mockResolvedValueOnce({ data: ['sales:orders:view'] })
    await auth.fetchUserPermissions()
    clients[0].emit('auth:revoked', { reason: 'old_login' })
    expect(auth.user.id).toBe(2)
    expect(auth.hasPermission('sales:orders:view')).toBe(true)
    expect(navigation.replace).not.toHaveBeenCalled()
  })

  test('a new login replaces the previous socket and binds revocation to the new session', async () => {
    const auth = useAuthStore()
    const first = consumer()
    first.connection.connect()
    auth.clearClientSession()
    auth.user = { id: 2, username: 'new-operator' }
    first.connection.connect()
    expect(io).toHaveBeenCalledTimes(2)
    expect(clients[0].disconnect).toHaveBeenCalledOnce()
    clients[1].emit('auth:revoked', { reason: 'current_login' })
    expect(auth.isAuthenticated).toBe(false)
  })

  test('notification click navigates via router.push for internal links and rejects external URLs', async () => {
    const first = consumer()
    first.connection.connect()
    clients[0].emit('connect')
    clients[0].emit('notification:new', { title: '订单提醒', link: '/sales/orders?id=8' })
    expect(ElNotification).toHaveBeenCalledTimes(1)
    const internalClick = ElNotification.mock.calls[0][0].onClick
    internalClick()
    await vi.waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith({
        path: '/sales/orders',
        query: { id: '8' },
        hash: '',
      })
    )

    navigation.push.mockClear()
    clients[0].emit('notification:new', { title: '外部钓鱼', link: 'https://evil.example/phish' })
    expect(ElNotification).toHaveBeenCalledTimes(2)
    const externalClick = ElNotification.mock.calls[1][0].onClick
    expect(externalClick).toBeUndefined()
    expect(navigation.push).not.toHaveBeenCalled()
  })

  test('dispatches dataoverview:updated only to active session listeners', () => {
    const onOverview = vi.fn()
    const consumerInstance = consumer({ onDataOverviewUpdate: onOverview })
    consumerInstance.connection.connect()
    clients[0].emit('connect')

    clients[0].emit('dataoverview:updated', { domains: ['inventory'], timestamp: 123 })
    expect(onOverview).toHaveBeenCalledTimes(1)
    expect(onOverview).toHaveBeenCalledWith({ domains: ['inventory'], timestamp: 123 })

    consumerInstance.wrapper.unmount()
    clients[0]?.emit?.('dataoverview:updated', { domains: ['inventory'], timestamp: 456 })
    expect(onOverview).toHaveBeenCalledTimes(1)
  })
})
