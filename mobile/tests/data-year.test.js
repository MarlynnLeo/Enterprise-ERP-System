import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { mount } from '@vue/test-utils'

vi.mock('vant', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    showToast: vi.fn(),
  }
})

describe('mobile global dataYear state, API header, and DataYearPicker', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('defaults to current calendar year, persists to sessionStorage, and resets', async () => {
    const mod = await import('@/utils/dataYear')
    const currentYear = String(new Date().getFullYear())

    expect(mod.selectedDataYear.value).toBe(currentYear)
    expect(mod.isCurrentDataYear.value).toBe(true)
    expect(mod.dataYearLabel.value).toBe(`${currentYear}年`)

    mod.setDataYear('2024')
    expect(mod.selectedDataYear.value).toBe('2024')
    expect(mod.isCurrentDataYear.value).toBe(false)
    expect(sessionStorage.getItem(mod.DATA_YEAR_STORAGE_KEY)).toBe('2024')

    mod.setDataYear('all')
    expect(mod.isAllDataYears.value).toBe(true)
    expect(mod.dataYearLabel.value).toBe('全部年度')

    mod.resetDataYearToCurrent()
    expect(mod.selectedDataYear.value).toBe(currentYear)
  })

  test('mobile api client attaches X-Data-Year on GET requests and reflects year changes', async () => {
    const { setDataYear } = await import('@/utils/dataYear')
    const { default: api } = await import('@/api/client')
    api.defaults.adapter = vi.fn(async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { success: true, data: [] },
    }))

    setDataYear('2025')
    await api.get('/purchase/orders')
    expect(api.defaults.adapter.mock.calls[0][0].headers.get('X-Data-Year')).toBe('2025')

    setDataYear('all')
    await api.get('/purchase/orders')
    expect(api.defaults.adapter.mock.calls[1][0].headers.get('X-Data-Year')).toBe('all')

    await api.post('/auth/login', { username: 'u', password: 'p' })
    expect(api.defaults.adapter.mock.calls[2][0].headers.has('X-Data-Year')).toBe(false)
  })

  test('DataYearPicker renders selected label and marks non-current year', async () => {
    const { setDataYear } = await import('@/utils/dataYear')
    const { default: DataYearPicker } = await import('@/components/common/DataYearPicker.vue')
    const currentYear = String(new Date().getFullYear())

    const wrapper = mount(DataYearPicker, {
      props: { compact: true },
      global: {
        stubs: {
          ActionSheet: { template: '<div />' },
        },
      },
    })

    expect(wrapper.find('.data-year-pill__text').text()).toBe(`${currentYear}年`)
    expect(wrapper.find('.data-year-pill').classes()).not.toContain('is-non-current')

    setDataYear('2023')
    await wrapper.vm.$nextTick()
    expect(wrapper.find('.data-year-pill__text').text()).toBe('2023年')
    expect(wrapper.find('.data-year-pill').classes()).toContain('is-non-current')

    wrapper.unmount()
  })
})
