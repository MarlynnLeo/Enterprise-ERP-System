import { afterEach, expect, test, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import SalesDashboard from '@/views/dataoverview/SalesDashboard.vue'

const getOrders = vi.hoisted(() => vi.fn())
vi.mock('@/api', () => ({ salesApi: {
  getOrders,
  getSalesStatistics: vi.fn(async () => ({ data: {} })),
  getSalesTrend: vi.fn(async () => ({ data: [] }))
} }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/utils/chartCore', () => ({ default: class { destroy() {} } }))

const passthrough = { template: '<div><slot/><slot name="header"/></div>' }
const Table = defineComponent({ name: 'ElTable', props: ['data'], setup: () => () => h('div') })
const Pagination = defineComponent({
  name: 'ElPagination', props: ['total', 'pageSize', 'currentPage'],
  emits: ['update:currentPage', 'current-change'], setup: () => () => h('div')
})
let wrapper
afterEach(() => {
  wrapper?.unmount()
  vi.restoreAllMocks()
})

test('searching from a later page shows matching orders and their actual total', async () => {
  getOrders.mockResolvedValue({ data: Array.from({ length: 15 }, (_, index) => ({
    id: index + 1, orderNo: `SO-${index + 1}`, customerName: index === 14 ? '目标客户' : '普通客户', totalAmount: 100
  })) })
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  wrapper = mount(SalesDashboard, { global: {
    directives: { loading: {} },
    stubs: { PageHeader: true, ElRow: passthrough, ElCol: passthrough, ElCard: passthrough,
      ElTable: Table, ElPagination: Pagination, ElInput: true, ElTableColumn: true,
      ElTag: true, ElRadioGroup: true, ElRadioButton: true }
  } })
  await flushPromises()
  wrapper.vm.handleSizeChange(5)
  wrapper.vm.handleCurrentChange(3)
  await flushPromises()
  expect(wrapper.getComponent(Table).props('data').map(order => order.id)).toEqual([11, 12, 13, 14, 15])

  wrapper.vm.search = '目标客户'
  await flushPromises()
  expect(wrapper.getComponent(Pagination).props()).toMatchObject({ currentPage: 1, total: 1 })
  expect(wrapper.getComponent(Table).props('data').map(order => order.id)).toEqual([15])

  wrapper.vm.search = '不存在'
  await flushPromises()
  expect(wrapper.getComponent(Pagination).props()).toMatchObject({ currentPage: 1, total: 0 })
  expect(wrapper.getComponent(Table).props('data')).toEqual([])
})
