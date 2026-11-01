import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import ThemeSelector from '@/components/common/ThemeSelector.vue'
import { prefetchThemeCss } from '@/utils/themeLoader'

let store, wrapper, auth
vi.mock('@/stores/theme', () => ({ useThemeStore: () => store }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => auth }))
vi.mock('@/utils/themeLoader', () => ({ prefetchThemeCss: vi.fn() }))

beforeEach(() => {
  vi.clearAllMocks()
  auth = reactive({ isAuthenticated: true, user: { id: 1 } })
  store = reactive({ appearance: { preset: 'dark' }, applyPreset: vi.fn() })
  wrapper = mount(ThemeSelector, {
    global: { stubs: { 'el-icon': { template: '<span><slot /></span>' } } }
  })
})

afterEach(() => wrapper.unmount())

describe('classic theme status', () => {
  test('announces the fixed classic theme without a switch or palette menu', () => {
    const status = wrapper.get('[role="status"]')
    expect(status.attributes('aria-label')).toBe('当前主题：经典主题')
    expect(status.attributes('title')).toBe('经典主题')
    expect(status.text()).toBe('经典主题')
    expect(wrapper.find('button, [role="button"], [role="menu"], [role="menuitem"], [aria-haspopup]').exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'ElDropdown' }).exists()).toBe(false)
  })

  test('does not switch or prefetch themes after pointer or keyboard interaction', async () => {
    const status = wrapper.get('[role="status"]')
    await status.trigger('mouseenter')
    await status.trigger('click')
    await status.trigger('keydown', { key: 'Enter' })
    await status.trigger('keydown', { key: ' ' })
    expect(store.applyPreset).not.toHaveBeenCalled()
    expect(prefetchThemeCss).not.toHaveBeenCalled()
  })

  test('keeps the fixed status when legacy settings or account state change', async () => {
    store.appearance.preset = 'premium'
    auth.isAuthenticated = false
    auth.user = null
    await flushPromises()
    expect(wrapper.get('[role="status"]').text()).toBe('经典主题')
    expect(wrapper.find('button, [role="menu"]').exists()).toBe(false)
    expect(store.applyPreset).not.toHaveBeenCalled()
    expect(prefetchThemeCss).not.toHaveBeenCalled()
  })
})
