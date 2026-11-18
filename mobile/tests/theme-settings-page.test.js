import { beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import api from '@/api'

vi.mock('@/api', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: vi.fn() }) }))

describe('mobile appearance and theme settings page', () => {
  let themeModule
  let ThemeSettings

  beforeEach(async () => {
    vi.resetModules()
    vi.resetAllMocks()
    localStorage.clear()
    document.documentElement.removeAttribute('style')
    document.documentElement.removeAttribute('data-theme')
    api.get.mockResolvedValue({ data: { preset: 'workspace', fontSize: 16 } })
    api.post.mockResolvedValue({})
    themeModule = await import('@/composables/useTheme')
    themeModule.initTheme()
    ThemeSettings = (await import('@/views/profile/Theme.vue')).default
  })

  test('reuses preferences loaded by navigation when reopening and supports switching theme and font size', async () => {
    expect(await themeModule.loadThemeForUser(7)).toBe(true)

    for (let visit = 0; visit < 2; visit++) {
      const wrapper = mount(ThemeSettings, { global: { stubs: { VanIcon: true } } })
      try {
        await flushPromises()
        expect(wrapper.text()).toContain('经典主题')
        expect(wrapper.text()).toContain('KACON品牌')
        expect(wrapper.text()).toContain('深色主题')
        expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('16px')
      } finally {
        wrapper.unmount()
      }
    }

    expect(api.get).toHaveBeenCalledTimes(1)
    expect(api.post).not.toHaveBeenCalled()

    const wrapper = mount(ThemeSettings, { global: { stubs: { VanIcon: true } } })
    try {
      await wrapper.get('[data-theme-option="dark"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.theme).toBe('dark')
      expect(document.documentElement.classList.contains('van-theme-dark')).toBe(true)

      await wrapper.get('[data-font-size="14"]').trigger('click')
      await flushPromises()
      expect(document.documentElement.style.getPropertyValue('--font-size-base')).toBe('14px')

      await wrapper.get('.reset-btn').trigger('click')
      await flushPromises()
      expect(document.documentElement.dataset.theme).toBe('workspace')
      expect(api.post).toHaveBeenCalledTimes(3)
    } finally {
      wrapper.unmount()
    }
  })
})
