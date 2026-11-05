import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))

describe('mobile classic theme settings page', () => {
  let themeModule
  let ThemeSettings

  beforeEach(async () => {
    vi.resetModules()
    vi.resetAllMocks()
    localStorage.clear()
    document.documentElement.removeAttribute('style')
    document.documentElement.removeAttribute('data-theme')
    api.get.mockResolvedValue({ data: { preset: 'workspace', fontSize: 16 } })
    themeModule = await import('@/composables/useTheme')
    themeModule.initTheme()
    ThemeSettings = (await import('@/views/profile/Theme.vue')).default
  })

  test('reuses the preferences loaded by navigation when reopening the page', async () => {
    expect(await themeModule.loadThemeForUser(7)).toBe(true)

    for (let visit = 0; visit < 2; visit++) {
      const wrapper = mount(ThemeSettings, { global: { stubs: { VanIcon: true } } })
      try {
        await flushPromises()
        expect(wrapper.text()).toContain('经典主题')
        expect(wrapper.text()).toContain('当前统一使用经典主题。')
        expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px')
      } finally {
        wrapper.unmount()
      }
    }

    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()
  })
})
