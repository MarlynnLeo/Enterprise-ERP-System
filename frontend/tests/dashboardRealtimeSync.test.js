import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { io } from 'socket.io-client'
import { useDashboardRealtimeSync } from '@/composables/useDashboardRealtimeSync'
import { useAuthStore } from '@/stores/auth'
import { tokenManager } from '@/utils/unifiedStorage'

vi.mock('@/router', () => ({ default: { replace: vi.fn(), push: vi.fn() } }))
vi.mock('@/api/user', () => ({ userApi: { getPermissions: vi.fn() } }))
vi.mock('@/services/axiosInstance', () => ({ resetCsrfToken: vi.fn() }))
vi.mock('socket.io-client', () => ({ io: vi.fn() }))
vi.mock('element-plus/es/components/notification/index', () => ({ ElNotification: vi.fn() }))

const clients = []
let wrapper

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  clients.length = 0
  io.mockImplementation(() => {
    const listeners = new Map()
    const client = {
      connected: false,
      on: vi.fn((event, callback) => listeners.set(event, callback)),
      connect: vi.fn(),
      disconnect: vi.fn(),
      removeAllListeners: vi.fn(() => listeners.clear()),
      emit(event, data) {
        if (event === 'connect') client.connected = true
        if (event === 'disconnect') client.connected = false
        listeners.get(event)?.(data)
      },
    }
    clients.push(client)
    return client
  })
})

afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  setActivePinia(undefined)
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('useDashboardRealtimeSync', () => {
  test('triggers silent refresh only for matching domain socket events and coalesces debounced bursts', async () => {
    tokenManager.setUser({ id: 7, username: 'kanban' })
    setActivePinia(createPinia())
    const auth = useAuthStore()
    auth.user = { id: 7, username: 'kanban' }

    const onRefresh = vi.fn().mockResolvedValue(undefined)
    wrapper = mount(
      defineComponent({
        setup() {
          useDashboardRealtimeSync('quality', onRefresh, {
            pollIntervalMs: 30_000,
            socketDebounceMs: 250,
          })
          return () => h('div')
        },
      })
    )

    clients[0].emit('connect')
    clients[0].emit('dataoverview:updated', { domains: ['finance'] })
    await vi.advanceTimersByTimeAsync(300)
    expect(onRefresh).not.toHaveBeenCalled()

    clients[0].emit('dataoverview:updated', { domains: ['quality', 'production'] })
    clients[0].emit('dataoverview:updated', { domains: ['quality'] })
    await vi.advanceTimersByTimeAsync(250)
    await flushPromises()
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  test('runs visibility-aware fallback polling and skips socket safely when Pinia is absent', async () => {
    setActivePinia(undefined)
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    wrapper = mount(
      defineComponent({
        setup() {
          useDashboardRealtimeSync('sales', onRefresh, {
            pollIntervalMs: 10_000,
          })
          return () => h('div')
        },
      })
    )

    expect(io).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    await flushPromises()
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})
