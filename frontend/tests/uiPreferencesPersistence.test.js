import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { ref } from 'vue'
import { userApi } from '@/api/user'
import { useUiPreferenceStore } from '@/stores/uiPreferences'

const mockUserRef = ref({ id: 1, username: 'alice' })

vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    get user() {
      return mockUserRef.value
    }
  })
}))

vi.mock('@/api/user', () => ({
  userApi: {
    getUiPreferences: vi.fn(),
    saveUiPreference: vi.fn(),
    resetUiPreference: vi.fn()
  }
}))

describe('useUiPreferenceStore per-user isolation and persistence', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    localStorage.clear()
    mockUserRef.value = { id: 1, username: 'alice' }
    userApi.getUiPreferences.mockReset().mockResolvedValue({ data: { preferences: {} } })
    userApi.saveUiPreference.mockReset().mockImplementation(async ({ scopeKey, config }) => ({
      data: { scopeKey, config }
    }))
    userApi.resetUiPreference.mockReset().mockImplementation(async (scopeKey) => ({
      data: { scopeKey, config: null }
    }))
  })

  test('keeps user preferences isolated per user and switches cleanly without cross-user leakage', async () => {
    const scope = 'table:/production/plan:生产计划管理'
    const aliceConfig = {
      version: 1,
      sections: { columns: [{ key: 'deliveryDate', visible: true, order: 0 }] }
    }
    const bobConfig = {
      version: 1,
      sections: { columns: [{ key: 'productName', visible: true, order: 0 }] }
    }

    userApi.getUiPreferences
      .mockResolvedValueOnce({ data: { preferences: { [scope]: aliceConfig } } })
      .mockResolvedValueOnce({ data: { preferences: { [scope]: bobConfig } } })

    const store = useUiPreferenceStore()
    await store.loadForUser({ force: true })
    expect(store.getScopeConfig(scope)).toEqual(aliceConfig)

    // 登出后立即清空内存状态
    mockUserRef.value = null
    expect(store.getScopeConfig(scope)).toBeNull()

    // 其他用户登录后仅看到该用户自己的配置
    mockUserRef.value = { id: 2, username: 'bob' }
    await store.loadForUser({ force: true })
    expect(store.getScopeConfig(scope)).toEqual(bobConfig)
    expect(localStorage.getItem('ui_preferences_v1_1')).toContain('deliveryDate')
    expect(localStorage.getItem('ui_preferences_v1_2')).toContain('productName')
  })

  test('queues failed save locally per user and flushes on next load', async () => {
    const scope = 'dialog:/production/plan:form:生产计划'
    const config = {
      version: 1,
      sections: { form: [{ key: 'deliveryDate', visible: true, order: 0 }] }
    }

    const store = useUiPreferenceStore()
    await store.loadForUser()

    userApi.saveUiPreference.mockRejectedValueOnce(new Error('network down'))
    await expect(store.saveScopeConfig(scope, config)).rejects.toThrow('network down')
    expect(store.getScopeConfig(scope)).toEqual(config)
    expect(localStorage.getItem('ui_preferences_pending_v1_1')).toContain('deliveryDate')

    userApi.saveUiPreference.mockResolvedValueOnce({ data: { scopeKey: scope, config } })
    userApi.getUiPreferences.mockResolvedValueOnce({ data: { preferences: { [scope]: config } } })
    await store.loadForUser({ force: true })

    expect(userApi.saveUiPreference).toHaveBeenCalledWith({ scopeKey: scope, config })
    expect(localStorage.getItem('ui_preferences_pending_v1_1')).toBeNull()
  })
})
