import { beforeEach, describe, expect, test, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'

const systemApiMock = vi.hoisted(() => ({ getUnreadCount: vi.fn() }))
vi.mock('@/api', () => ({
  default: { defaults: { headers: { common: {} } }, get: vi.fn(), post: vi.fn() },
  systemApi: systemApiMock,
}))
vi.mock('@/api/client', () => ({ resetCsrfToken: vi.fn() }))

describe('mobile useNotificationSummary', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    setActivePinia(createPinia())
  })

  test('deduplicates concurrent requests, computes badges, and resets across sessions', async () => {
    const auth = useAuthStore()
    auth.user = { id: 10, username: 'alice' }

    let resolveFetch
    systemApiMock.getUnreadCount.mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve })
    )

    const { useNotificationSummary } = await import('@/composables/useNotificationSummary')
    const state = useNotificationSummary()

    const p1 = state.refreshNotificationSummary()
    const p2 = state.refreshNotificationSummary()
    expect(systemApiMock.getUnreadCount).toHaveBeenCalledTimes(1)

    resolveFetch({ data: { count: 120, pendingApprovals: 6 } })
    await Promise.all([p1, p2])

    expect(state.unreadCount.value).toBe(120)
    expect(state.pendingApprovals.value).toBe(6)
    expect(state.notificationTabBadge.value).toBe('99+')
    expect(state.pendingApprovalBadge.value).toBe('6')

    auth.clearClientSession()
    auth.user = { id: 11, username: 'bob' }
    systemApiMock.getUnreadCount.mockResolvedValueOnce({ data: { count: 0, pendingApprovals: 0 } })
    await state.refreshNotificationSummary({ force: true })

    expect(state.unreadCount.value).toBe(0)
    expect(state.notificationTabBadge.value).toBeUndefined()
    expect(state.pendingApprovalBadge.value).toBe('')
  })
})
