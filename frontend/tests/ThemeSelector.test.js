import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import ThemeSelector from '@/components/common/ThemeSelector.vue'
import { THEME_PRESET_LIST } from '@/config/themePresets'
import { prefetchThemeCss } from '@/utils/themeLoader'

let store
let wrapper

vi.mock('@/stores/theme', () => ({ useThemeStore: () => store }))
vi.mock('@/utils/themeLoader', () => ({ prefetchThemeCss: vi.fn() }))

const PopoverStub = defineComponent({
  name: 'ElPopover',
  props: ['visible'],
  emits: ['update:visible'],
  template: `
    <div class="popover-stub">
      <div class="popover-ref" @click="$emit('update:visible', !visible)">
        <slot name="reference" />
      </div>
      <div v-if="visible" class="popover-body">
        <slot />
      </div>
    </div>
  `
})

beforeEach(() => {
  vi.clearAllMocks()
  store = reactive({
    appearance: { preset: 'workspace', fontSize: 14 },
    isDark: false,
    themePresetList: THEME_PRESET_LIST,
    applyPreset: vi.fn(async (id) => {
      store.appearance.preset = id
      store.isDark = id === 'dark'
      return true
    }),
    updateAppearance: vi.fn(async (patch) => {
      Object.assign(store.appearance, patch)
      return true
    }),
    resetTheme: vi.fn(async () => {
      store.appearance.preset = 'workspace'
      store.appearance.fontSize = 14
      store.isDark = false
      return true
    })
  })

  wrapper = mount(ThemeSelector, {
    global: {
      stubs: {
        'el-popover': PopoverStub,
        'el-icon': { template: '<span><slot /></span>' }
      }
    }
  })
})

afterEach(() => wrapper?.unmount())

describe('ThemeSelector appearance popover', () => {
  test('renders accessible header trigger button and prefetches alternate presets on hover', async () => {
    const trigger = wrapper.get('button.theme-selector')
    expect(trigger.attributes('aria-label')).toBe('外观设置（当前：经典主题 · 14px）')
    expect(trigger.attributes('aria-haspopup')).toBe('dialog')
    expect(trigger.attributes('aria-expanded')).toBe('false')

    await trigger.trigger('mouseenter')
    expect(prefetchThemeCss).toHaveBeenCalledWith('kacon')
    expect(prefetchThemeCss).toHaveBeenCalledWith('dark')
    expect(prefetchThemeCss).not.toHaveBeenCalledWith('workspace')
  })

  test('opens popover to switch curated presets and interface font sizes', async () => {
    await wrapper.get('button.theme-selector').trigger('click')
    expect(wrapper.get('button.theme-selector').attributes('aria-expanded')).toBe('true')

    const presetButtons = wrapper.findAll('[data-preset]')
    expect(presetButtons.map((btn) => btn.attributes('data-preset'))).toEqual(['workspace', 'kacon', 'dark'])
    expect(wrapper.get('[data-preset="workspace"]').attributes('aria-checked')).toBe('true')

    const resetBtn = wrapper.get('.theme-popover__reset')
    expect(resetBtn.attributes('disabled')).toBeDefined()

    await wrapper.get('[data-preset="dark"]').trigger('click')
    await flushPromises()
    expect(store.applyPreset).toHaveBeenCalledWith('dark')
    expect(wrapper.get('button.theme-selector').attributes('aria-label')).toBe('外观设置（当前：深色主题 · 14px）')

    await wrapper.get('[data-font-size="16"]').trigger('click')
    await flushPromises()
    expect(store.updateAppearance).toHaveBeenCalledWith({ fontSize: 16 })
    expect(wrapper.get('.theme-popover__value').text()).toBe('16px')
    expect(resetBtn.attributes('disabled')).toBeUndefined()

    await resetBtn.trigger('click')
    await flushPromises()
    expect(store.resetTheme).toHaveBeenCalledTimes(1)
    expect(wrapper.get('button.theme-selector').attributes('aria-label')).toBe('外观设置（当前：经典主题 · 14px）')
  })

  test('normalizes legacy preset names in appearance state to classic label', async () => {
    store.appearance.preset = 'premium'
    await flushPromises()
    expect(wrapper.get('button.theme-selector').text()).toBe('经典主题')
  })
})
