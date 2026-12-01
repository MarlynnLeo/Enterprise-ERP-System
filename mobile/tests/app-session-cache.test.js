import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import App from '@/App.vue'
import Home from '@/views/Home.vue'
import api, { inventoryApi, productionApi, salesApi, systemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'

vi.mock('@/api', () => ({
  default: { defaults: { headers: { common: {} } }, get: vi.fn(), post: vi.fn(), put: vi.fn() },
  inventoryApi: { getInventoryStock: vi.fn() },
  productionApi: { getDashboardStatistics: vi.fn() },
  salesApi: { getSalesStatistics: vi.fn() },
  systemApi: { getUnreadCount: vi.fn() }
}))
vi.mock('@/api/client', () => ({ resetCsrfToken: vi.fn() }))
vi.mock('@/composables/useTheme', () => ({ resetThemeForSession: vi.fn() }))
vi.mock('@/composables/useKeyboardScroll', () => ({ useKeyboardScroll: vi.fn() }))
vi.mock('@/utils/pwaViewport', () => ({
  getPwaViewportState: () => ({ isStandalone: false }), onPwaViewportChange: () => () => {}
}))
vi.mock('@/components/AiChatDialog.vue', () => ({ default: { template: '<div />' } }))

const deferred = () => {
  let resolve
  const promise = new Promise(accept => { resolve = accept })
  return { promise, resolve }
}

describe('mobile cached pages belong to one authenticated session', () => {
  let pinia, auth, router, wrapper
  const mountApp = async () => {
    const Notifications = defineComponent({ name: 'Notifications', setup() {
      const name = useAuthStore().user.username
      return () => h('div', { class: 'cached-notification-owner' }, name)
    } })
    router = createRouter({ history: createMemoryHistory(), routes: [
      { path: '/', name: 'Home', component: Home },
      { path: '/profile', name: 'Profile', component: { template: '<div>profile</div>' } },
      { path: '/system/notifications', name: 'Notifications', component: Notifications }
    ] })
    await router.push('/')
    await router.isReady()
    wrapper = mount(App, { global: { plugins: [pinia, router], stubs: { ErrorBoundary: { template: '<div><slot /></div>' } } } })
    await flushPromises()
  }
  const stats = () => wrapper.findAll('.stat-cell-value').map(cell => cell.text())
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    auth = useAuthStore()
    auth.user = { id: 1, username: 'account-A' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    auth.profileLoaded = true
    api.get.mockImplementation(async () => ({ data: { ...auth.user } }))
    api.post.mockResolvedValue({})
    inventoryApi.getInventoryStock.mockResolvedValue({ data: { total: 111 } })
    productionApi.getDashboardStatistics.mockResolvedValue({ data: { tasks: { total: 222 } } })
    salesApi.getSalesStatistics.mockResolvedValue({ data: { pendingOrders: 333 } })
    systemApi.getUnreadCount.mockResolvedValue({ data: { count: 9 } })
  })
  afterEach(() => { wrapper?.unmount(); disposePinia(pinia) })

  it('destroys Home and Notifications from account A before adopting account B', async () => {
    await mountApp()
    const firstHome = wrapper.findComponent(Home).vm.$.uid
    expect(stats()).toEqual(['111', '222', '333'])
    await router.push('/system/notifications')
    await flushPromises()
    expect(wrapper.find('.cached-notification-owner').text()).toBe('account-A')
    await router.push('/profile')
    auth.clearClientSession()
    await flushPromises()
    auth.user = { id: 2, username: 'account-B' }
    auth.permissions = ['system:notifications:view']
    auth.permissionsLoaded = true
    await router.push('/')
    await flushPromises()
    expect(wrapper.findComponent(Home).vm.$.uid).not.toBe(firstHome)
    expect(stats()).toEqual(['--', '--', '--'])
    expect(wrapper.find('.header-badge').exists()).toBe(true)
    await router.push('/system/notifications')
    await flushPromises()
    expect(wrapper.find('.cached-notification-owner').text()).toBe('account-B')
  })

  it('refreshes Home when reactivated and replaces its cache when permissions change', async () => {
    await mountApp()
    const firstHome = wrapper.findComponent(Home).vm.$.uid
    await router.push('/profile')
    inventoryApi.getInventoryStock.mockResolvedValue({ data: { total: 444 } })
    await router.push('/')
    await flushPromises()
    expect(wrapper.findComponent(Home).vm.$.uid).toBe(firstHome)
    expect(stats()[0]).toBe('444')
    auth.permissions = ['production:tasks:view']
    await flushPromises()
    expect(wrapper.findComponent(Home).vm.$.uid).not.toBe(firstHome)
    expect(stats()).toEqual(['--', '222', '--'])
  })

  it('a new login by the same user cannot reuse cached values or a late response', async () => {
    const oldStock = deferred()
    inventoryApi.getInventoryStock.mockReturnValueOnce(oldStock.promise)
    await mountApp()
    const firstHome = wrapper.findComponent(Home).vm.$.uid
    auth.clearClientSession()
    auth.user = { id: 1, username: 'account-A' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    inventoryApi.getInventoryStock.mockResolvedValue({ data: { total: 444 } })
    await flushPromises()
    expect(wrapper.findComponent(Home).vm.$.uid).not.toBe(firstHome)
    expect(stats()).toEqual(['444', '222', '333'])
    oldStock.resolve({ data: { total: 999 } })
    await flushPromises()
    expect(stats()).toEqual(['444', '222', '333'])
  })

  it('keeps guest login route mounted while auth state transitions during login', async () => {
    let unmounted = false
    const GuestLogin = defineComponent({
      name: 'Login',
      setup() {
        return () => h('div', { class: 'guest-login-view' }, 'login')
      },
      beforeUnmount() {
        unmounted = true
      }
    })
    router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/login', name: 'Login', component: GuestLogin, meta: { allowGuest: true } },
        { path: '/', name: 'Home', component: Home }
      ]
    })
    auth.clearClientSession()
    await router.push('/login')
    await router.isReady()
    wrapper = mount(App, {
      global: { plugins: [pinia, router], stubs: { ErrorBoundary: { template: '<div><slot /></div>' } } }
    })
    await flushPromises()
    const loginUid = wrapper.findComponent(GuestLogin).vm.$.uid
    auth.user = { id: 2, username: 'account-B' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    await flushPromises()
    expect(unmounted).toBe(false)
    expect(wrapper.findComponent(GuestLogin).vm.$.uid).toBe(loginUid)
  })
})
