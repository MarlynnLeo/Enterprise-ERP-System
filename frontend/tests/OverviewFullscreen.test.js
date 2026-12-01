import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { h, reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import { createPinia, disposePinia } from 'pinia'
import Layout from '@/views/Layout.vue'
import { resetOverviewFallbackFullscreen } from '@/composables/useOverviewFullscreen'
import { prepareMenuTree } from '@/utils/menuTree'

const stores = vi.hoisted(() => ({ auth: null, theme: null, permissions: null }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => stores.auth }))
vi.mock('@/stores/theme', () => ({ useThemeStore: () => stores.theme }))
vi.mock('@/stores/permissionStore', () => ({ usePermissionStore: () => stores.permissions }))
vi.mock('@/stores/language', () => ({ useLanguageStore: () => ({ supportedLanguages: [], currentLanguage: 'zhCN' }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock('@/api/user', () => ({
  userApi: {
    getCustomNav: async () => ({ data: null }),
    getUserMenus: async () => ({
      data: [
        { id: 1, path: '/', name: 'Home' },
        { id: 2, path: '/dataoverview', name: 'DataOverview', children: [{ id: 3, path: '/dataoverview/production', name: 'ProductionBoard' }] },
        { id: 4, path: '/purchase', name: 'Purchase', children: [{ id: 5, path: '/purchase/orders', name: 'Orders' }] }
      ]
    })
  }
}))
vi.mock('@/components/common/ThemeSelector.vue', () => ({ default: { template: '<button>Theme</button>' } }))
vi.mock('@/components/NotificationCenter.vue', () => ({ default: { template: '<button>Notifications</button>' } }))
vi.mock('@/components/common/MenuSearch.vue', () => ({ default: { template: '<button>Search</button>' } }))
vi.mock('@/components/layout/Breadcrumb.vue', () => ({ default: { template: '<span>Breadcrumb</span>' } }))
vi.mock('@/views/auth/components/DecorativeAvatarFrame.vue', () => ({ default: { template: '<span>Avatar</span>' } }))

let wrapper
let pinia
const originalMatchMedia = window.matchMedia

beforeEach(() => {
  resetOverviewFallbackFullscreen()
  stores.auth = reactive({
    user: { id: 1, realName: 'Tester' },
    isAuthenticated: true,
    permissionsLoaded: true,
    permissions: ['*'],
    getSessionGeneration: () => 1,
    hasPermission: () => true,
    hasChildPermission: () => false
  })
  stores.theme = reactive({ appearance: { preset: 'workspace' } })
  stores.permissions = reactive({
    menuTree: [],
    get preparedMenuTree() { return prepareMenuTree(this.menuTree) },
    setMenuTree(menus) { this.menuTree = menus }
  })
})

afterEach(() => {
  resetOverviewFallbackFullscreen()
  wrapper?.unmount()
  if (pinia) disposePinia(pinia)
  window.matchMedia = originalMatchMedia
})

const mountOverviewApp = async (initialPath = '/dataoverview/production') => {
  pinia = createPinia()
  const overviewPage = { render: () => h('div', { class: 'overview-board-content' }, 'Overview Board') }
  const regularPage = { render: () => h('h1', 'Orders page') }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/',
        component: Layout,
        children: [
          {
            path: 'dataoverview',
            name: 'dataoverview',
            children: [
              { path: 'production', name: 'production-dashboard', component: overviewPage }
            ]
          },
          { path: 'purchase/orders', name: 'purchase-orders', component: regularPage }
        ]
      }
    ]
  })
  await router.push(initialPath)
  await router.isReady()
  wrapper = mount(RouterView, {
    attachTo: document.body,
    global: {
      plugins: [pinia, router],
      mocks: { $t: (key) => key },
      stubs: {
        ElContainer: { template: '<section><slot /></section>' },
        ElAside: { template: '<aside><slot /></aside>' },
        ElHeader: { template: '<header><slot /></header>' },
        ElMain: { template: '<main><slot /></main>' },
        ElIcon: { template: '<span><slot /></span>' },
        ElDropdown: { template: '<div><slot /></div>' },
        ElDropdownItem: true,
        ElDropdownMenu: true,
        GlobalAIAgentDrawer: {
          props: ['hideTrigger'],
          template: '<div class="ai-drawer-stub" :data-hide-trigger="String(Boolean(hideTrigger))"></div>'
        }
      }
    }
  })
  await flushPromises()
  return router
}

describe('data overview fullscreen board mode', () => {
  test('toggles fullscreen via F11 only on dataoverview routes, hides navigation/header/AI trigger, and restores on Escape or route change', async () => {
    const router = await mountOverviewApp('/dataoverview/production')
    const shell = wrapper.get('.app-shell')
    const nav = wrapper.get('#app-navigation')
    const header = wrapper.get('.app-header')

    expect(shell.classes()).toContain('is-dataoverview-route')
    expect(shell.classes()).not.toContain('is-overview-fullscreen')
    expect(nav.element.style.display).not.toBe('none')
    expect(header.element.style.display).not.toBe('none')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', cancelable: true }))
    await flushPromises()

    expect(shell.classes()).toContain('is-overview-fullscreen')
    expect(nav.element.style.display).toBe('none')
    expect(header.element.style.display).toBe('none')
    expect(wrapper.get('.ai-drawer-stub').attributes('data-hide-trigger')).toBe('true')

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }))
    await flushPromises()
    expect(shell.classes()).not.toContain('is-overview-fullscreen')

    // Re-enter fullscreen then navigate away to verify automatic restoration
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', cancelable: true }))
    await flushPromises()
    expect(shell.classes()).toContain('is-overview-fullscreen')

    await router.push('/purchase/orders')
    await flushPromises()

    expect(shell.classes()).not.toContain('is-dataoverview-route')
    expect(shell.classes()).not.toContain('is-overview-fullscreen')
    expect(nav.element.style.display).not.toBe('none')
    expect(header.element.style.display).not.toBe('none')
    expect(wrapper.get('.ai-drawer-stub').attributes('data-hide-trigger')).toBe('false')

    // F11 on non-overview routes must not activate overview board fullscreen
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F11', cancelable: true }))
    await flushPromises()
    expect(shell.classes()).not.toContain('is-overview-fullscreen')
  })

  test('activates board fullscreen automatically when browser display-mode is fullscreen on dataoverview', async () => {
    let changeHandler = null
    window.matchMedia = vi.fn().mockImplementation(() => ({
      matches: true,
      addEventListener: (_event, cb) => { changeHandler = cb },
      removeEventListener: vi.fn()
    }))

    await mountOverviewApp('/dataoverview/production')
    const shell = wrapper.get('.app-shell')
    expect(shell.classes()).toContain('is-overview-fullscreen')
    expect(wrapper.get('#app-navigation').element.style.display).toBe('none')
    expect(wrapper.get('.app-header').element.style.display).toBe('none')
    expect(typeof changeHandler).toBe('function')
  })
})
