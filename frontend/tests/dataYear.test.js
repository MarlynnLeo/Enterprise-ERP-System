import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key) => key }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: vi.fn() } }))
vi.mock('element-plus/es/components/message/style/css', () => ({}))

describe('PC global dataYear state, axios header, cache key, and view remount', () => {
  beforeEach(() => {
    vi.resetModules()
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('defaults to current calendar year, switches cleanly, persists in sessionStorage, and resets', async () => {
    const mod = await import('@/utils/dataYear')
    const currentYear = String(new Date().getFullYear())

    expect(mod.selectedDataYear.value).toBe(currentYear)
    expect(mod.isCurrentDataYear.value).toBe(true)
    expect(mod.isAllDataYears.value).toBe(false)
    expect(mod.dataYearLabel.value).toBe(`${currentYear}年`)
    expect(mod.getAvailableDataYears()).toContain(currentYear)
    expect(mod.getAvailableDataYears()).toContain('2021')

    const events = []
    const onChanged = (e) => events.push(e.detail?.year)
    window.addEventListener('erp:data-year-changed', onChanged)

    mod.setDataYear('2025')
    expect(mod.selectedDataYear.value).toBe('2025')
    expect(mod.isCurrentDataYear.value).toBe(false)
    expect(mod.dataYearLabel.value).toBe('2025年')
    expect(sessionStorage.getItem(mod.DATA_YEAR_STORAGE_KEY)).toBe('2025')
    expect(events).toEqual(['2025'])

    mod.setDataYear('all')
    expect(mod.selectedDataYear.value).toBe('all')
    expect(mod.isAllDataYears.value).toBe(true)
    expect(mod.dataYearLabel.value).toBe('全部年度')

    expect(mod.normalizeDataYear('invalid')).toBe(currentYear)
    expect(mod.normalizeDataYear('1990')).toBe(currentYear)

    mod.resetDataYearToCurrent()
    expect(mod.selectedDataYear.value).toBe(currentYear)
    expect(mod.isCurrentDataYear.value).toBe(true)

    window.removeEventListener('erp:data-year-changed', onChanged)
  })

  test('attaches X-Data-Year on trusted GET requests only and never leaks to untrusted origins', async () => {
    const { setDataYear } = await import('@/utils/dataYear')
    const { api } = await import('@/services/axiosInstance')
    setDataYear('2025')

    const adapter = vi.fn(async (config) => ({ config, status: 200, headers: {}, data: { success: true, data: [] } }))

    await api.get('/purchase/orders', { adapter })
    expect(adapter.mock.calls[0][0].headers.get('X-Data-Year')).toBe('2025')

    await api.get('/purchase/orders', { adapter, headers: { 'X-Data-Year': 'all' } })
    expect(adapter.mock.calls[1][0].headers.get('X-Data-Year')).toBe('all')

    await api.get('/purchase/orders', { baseURL: 'https://outside.example/api', adapter })
    expect(adapter.mock.calls[2][0].headers.has('X-Data-Year')).toBe(false)
  })

  test('isolates request optimizer cache entries by X-Data-Year header', async () => {
    const axios = (await import('axios')).default
    const { applyRequestOptimizer } = await import('@/utils/requestOptimizer')
    const client = axios.create({ baseURL: '/api' })
    const adapter = vi.fn(async (config) => ({
      config,
      status: 200,
      statusText: 'OK',
      headers: {},
      data: { year: config.headers.get('X-Data-Year') },
    }))
    client.defaults.adapter = adapter
    applyRequestOptimizer(client, axios, { defaultCacheTtl: 60000 })

    const r1 = await client.get('/purchase/orders', { headers: { 'X-Data-Year': '2026' } })
    const r2 = await client.get('/purchase/orders', { headers: { 'X-Data-Year': '2026' } })
    const r3 = await client.get('/purchase/orders', { headers: { 'X-Data-Year': '2025' } })

    expect(r1.data.year).toBe('2026')
    expect(r2.data.year).toBe('2026')
    expect(r3.data.year).toBe('2025')
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  test('LayoutContent remounts active route component when selectedDataYear changes', async () => {
    const { setDataYear, selectedDataYear } = await import('@/utils/dataYear')
    const { default: LayoutContent } = await import('@/components/layout/LayoutContent.vue')

    let mountCount = 0
    const ListPage = defineComponent({
      setup() {
        mountCount += 1
        const yearSnapshot = selectedDataYear.value
        return () => h('div', { class: 'year-snapshot' }, yearSnapshot)
      }
    })

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          component: LayoutContent,
          children: [{ path: 'orders', component: ListPage }]
        }
      ]
    })

    await router.push('/orders')
    await router.isReady()

    const wrapper = mount(RouterView, {
      global: {
        plugins: [router],
        stubs: {
          'el-main': { template: '<main><slot /></main>' }
        }
      }
    })

    expect(mountCount).toBe(1)
    setDataYear('2024')
    await flushPromises()
    expect(mountCount).toBe(2)
    expect(wrapper.find('.year-snapshot').text()).toBe('2024')

    wrapper.unmount()
  })
})
