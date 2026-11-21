import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { getSocket, disconnectSocket, useSocket } from '@/composables/useSocket'
import api from '@/api'
import { io } from 'socket.io-client'

const navigation = vi.hoisted(() => ({ replace: vi.fn(async () => {}) }))
vi.mock('@/router', () => ({ default: navigation }))
vi.mock('socket.io-client', () => ({ io: vi.fn() }))
vi.mock('@/api', () => ({ default: {
  defaults: { headers: { common: {} } }, get: vi.fn(), post: vi.fn(), put: vi.fn()
} }))
vi.mock('@/api/client', () => ({ resetCsrfToken: vi.fn() }))
let client
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  sessionStorage.setItem('user', JSON.stringify({ id: 1, username: 'operator' }))
  setActivePinia(createPinia())
  const listeners = new Map()
  client = { connected: false, disconnect: vi.fn(),
    removeAllListeners: vi.fn(() => listeners.clear()),
    on: vi.fn((event, callback) => { listeners.set(event, callback) }),
    emit: (event, data) => listeners.get(event)?.(data)
  }
  io.mockReturnValue(client)
})
afterEach(disconnectSocket)

test('cookie authentication does not send a duplicate cached user identity', () => {
  getSocket()
  expect(io.mock.calls[0][1].withCredentials).toBe(true)
  expect(io.mock.calls[0][1].auth).toBeUndefined()
})

test('machine-readable authentication failures stop reconnecting and attempt one silent refresh', async () => {
  const clientMod = await import('@/api/client')
  const refreshMock = vi.fn().mockResolvedValue(true)
  clientMod.refreshSessionOnce = refreshMock
  client.connect = vi.fn()

  getSocket()
  expect(io.mock.calls[0][1].reconnectionAttempts).toBe(Infinity)
  client.emit('connect_error', { message: '认证失败', data: { code: 'AUTHENTICATION_ERROR' } })
  expect(client.disconnect).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(refreshMock).toHaveBeenCalledTimes(1))
  await vi.waitFor(() => expect(client.connect).toHaveBeenCalledTimes(1))
  delete clientMod.refreshSessionOnce
})

test('old connection callbacks cannot change the new session state', () => {
  const state = useSocket()
  const oldDisconnect = client.on.mock.calls.find(([event]) => event === 'disconnect')[1]
  const oldError = client.on.mock.calls.find(([event]) => event === 'connect_error')[1]
  const auth = useAuthStore()
  auth.clearClientSession()
  auth.user = { id: 2, username: 'new-operator' }
  getSocket()
  client.emit('connect')
  oldDisconnect()
  oldError({ message: '旧连接错误' })
  expect(state.isConnected.value).toBe(true)
  expect(state.connectionError.value).toBeNull()
})

test('server revocation clears local authority synchronously and sends the user to login', async () => {
  const auth = useAuthStore()
  api.get.mockResolvedValueOnce({ data: ['*'] })
  await auth.fetchUserPermissions()
  getSocket()
  client.emit('auth:revoked', { reason: 'role_menus_changed' })
  expect(auth.isAuthenticated).toBe(false)
  expect(auth.hasPermission('finance:ap:pay')).toBe(false)
  expect(sessionStorage.getItem('user_permissions')).toBeNull()
  expect(client.disconnect).toHaveBeenCalledOnce()
  await vi.waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/login'))
})

test('old socket revocation cannot log out a new account', async () => {
  const auth = useAuthStore()
  getSocket()
  auth.clearClientSession()
  auth.user = { id: 2, username: 'new-operator' }
  api.get.mockResolvedValueOnce({ data: ['sales:orders:view'] })
  await auth.fetchUserPermissions()
  client.emit('auth:revoked', { reason: 'old_login' })
  expect(auth.user.id).toBe(2)
  expect(auth.hasPermission('sales:orders:view')).toBe(true)
  expect(navigation.replace).not.toHaveBeenCalled()
})

test('multiple consumers share a connecting or retrying socket instead of orphaning its listeners', () => {
  expect(getSocket()).toBe(getSocket())
  expect(io).toHaveBeenCalledOnce()
})

test('the next login replaces the previous socket so its revocation applies to the new session', () => {
  const auth = useAuthStore()
  getSocket()
  auth.clearClientSession()
  auth.user = { id: 2, username: 'new-operator' }
  getSocket()
  expect(io).toHaveBeenCalledTimes(2)
  expect(client.removeAllListeners).toHaveBeenCalledOnce()
  client.emit('auth:revoked', { reason: 'current_login' })
  expect(auth.isAuthenticated).toBe(false)
})
