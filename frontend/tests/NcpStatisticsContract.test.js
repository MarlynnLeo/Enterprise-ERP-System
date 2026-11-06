import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { mount, flushPromises } from '@vue/test-utils'
import NonconformingProducts from '@/views/quality/NonconformingProducts.vue'
import { backendApiResponse } from './helpers/backendResponseFixture'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), stats: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}))
vi.mock('@/api/nonconformingProductApi', () => ({
  default: { getList: mocks.list, getStatistics: mocks.stats },
}))
vi.mock('@/utils/optionLoaders', () => ({ searchSupplierOptions: async () => [] }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ path: '/quality/nonconforming-products', query: {} }),
  useRouter: () => ({ push: vi.fn() }),
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))

let wrapper
beforeEach(() => {
  mocks.list.mockReset().mockResolvedValue(backendApiResponse({ items: [], total: 0 }))
  mocks.stats.mockReset()
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

async function openPage(statistics) {
  mocks.stats.mockResolvedValue(backendApiResponse(statistics))
  const source = readFileSync(resolve(process.cwd(), 'src/views/quality/NonconformingProducts.vue'), 'utf8')
  const leaf = { inheritAttrs: false, template: '<div />' }
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1], leaf]))
  stubs['el-card'] = { template: '<section><slot /></section>' }
  wrapper = mount(NonconformingProducts, { global: {
    stubs, config: { warnHandler: () => {} },
    directives: { permission() {}, loading() {} },
  } })
  await flushPromises()
}
const cardValues = () => wrapper.findAll('.statistics-row .stat-value').map(card => card.text())

test('actual ResponseHandler camelCase counts render in all five NCP statistics cards', async () => {
  const fixture = { total: 8, pending_count: 3, processing_count: 2, completed_count: 2, closed_count: 1 }
  expect(backendApiResponse(fixture).data).toEqual({
    total: 8, pendingCount: 3, processingCount: 2, completedCount: 2, closedCount: 1,
  })
  await openPage(fixture)
  expect(cardValues()).toEqual(['8', '3', '2', '2', '1'])
})

test('valid zero status counts remain zero while other nonzero statuses are displayed', async () => {
  await openPage({ total: 4, pending_count: 0, processing_count: 2, completed_count: 0, closed_count: 2 })
  expect(cardValues()).toEqual(['4', '0', '2', '0', '2'])
})

test('statistics refresh uses the existing unfiltered API and the latest actual response fields', async () => {
  await openPage({ total: 8, pending_count: 3, processing_count: 2, completed_count: 2, closed_count: 1 })
  wrapper.vm.dateRange = ['2026-11-05', '2026-11-06']
  mocks.stats.mockResolvedValueOnce(backendApiResponse({
    total: 10, pending_count: 4, processing_count: 3, completed_count: 2, closed_count: 1,
  }))
  await wrapper.vm.fetchStatistics()
  await flushPromises()
  expect(mocks.stats.mock.calls).toEqual([[], []])
  expect(cardValues()).toEqual(['10', '4', '3', '2', '1'])
});
