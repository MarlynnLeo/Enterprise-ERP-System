import { beforeEach, expect, test, vi } from 'vitest'
import { mount, shallowMount, flushPromises } from '@vue/test-utils'
import { reactive } from 'vue'
import UniversalListPage from '@/components/common/UniversalListPage.vue'
import Tasks from '@/views/production/Tasks.vue'
import Requisitions from '@/views/purchase/Requisitions.vue'
import Receipts from '@/views/purchase/Receipts.vue'
import Stock from '@/views/inventory/Stock.vue'
import ReportHistory from '@/views/production/ReportHistory.vue'
import { backendApiResponse } from './helpers/backendResponseFixture'

const mocks = vi.hoisted(() => ({
  query: {}, getTasks: vi.fn(), getRequisitions: vi.fn(), getReceipts: vi.fn(), getStock: vi.fn(),
  getLocations: vi.fn(), getReports: vi.fn(), push: vi.fn(), toast: vi.fn(),
}))
const routeState = reactive({ path: '/test', query: {} })
vi.mock('vue-router', () => ({ useRouter: () => ({ currentRoute: { value: routeState }, push: mocks.push, back: vi.fn() }) }))
vi.mock('@/api', () => ({
  productionApi: { getProductionTasks: mocks.getTasks, getProductionReportDetail: mocks.getReports },
  purchaseApi: { getRequisitions: mocks.getRequisitions, getReceipts: mocks.getReceipts },
  inventoryApi: { getInventoryStock: mocks.getStock, getLocations: mocks.getLocations },
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('vant', async original => ({ ...await original(), showToast: mocks.toast }))
const row = { id: 17, reportNo: 'REPORT-17', taskCode: 'TASK-8', productName: '隔离成品', completedQuantity: 12,
  qualifiedQuantity: 10, defectiveQuantity: 2, workHours: 1.5, reportTime: '2026-11-06T08:30:00Z', unit: '个' }
beforeEach(() => {
  Object.entries(mocks).filter(([, item]) => typeof item?.mockReset === 'function').forEach(([, item]) => item.mockReset())
  mocks.query = { keyword: 'TEST', page: '2', pageSize: '8', startDate: '2026-11-01', endDate: '2026-11-06' }
  routeState.query = mocks.query
  for (const key of ['getTasks', 'getRequisitions', 'getReceipts', 'getStock']) mocks[key].mockResolvedValue({ data: { items: [], list: [], total: 0 } })
  mocks.getLocations.mockResolvedValue({ data: [] })
  mocks.getReports.mockResolvedValue({ data: { items: [row], list: [{ ...row }], total: 17 } })
})
const shallow = component => shallowMount(component, { global: { renderStubDefaultSlot: true, directives: { permission: () => {} } } })

test('the shared sales/order/plan/equipment page initializes filters and the actual requested page', async () => {
  const fetcher = vi.fn().mockResolvedValue({ data: { items: [], total: 0 } })
  const wrapper = mount(UniversalListPage, { props: { config: { title: '隔离页面', searchPlaceholder: '搜索', fields: { title: 'name', id: 'id' } }, apiFunction: fetcher },
    global: { stubs: ['NavBar', 'Search', 'List', 'PullRefresh', 'SvgIcon', 'BackTop'], directives: { permission: () => {} } } })
  await flushPromises()
  expect(fetcher).toHaveBeenCalledWith(expect.objectContaining({ keyword: 'TEST', search: 'TEST', page: 2, pageSize: 8, startDate: '2026-11-01', endDate: '2026-11-06' }))
  wrapper.unmount()
})

test.each([[Tasks, 'getTasks'], [Requisitions, 'getRequisitions'], [Receipts, 'getReceipts']])('a business list consumes the AI filters (%#)', async (component, key) => {
  const wrapper = shallow(component)
  await flushPromises()
  expect(mocks[key]).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 8, startDate: '2026-11-01', endDate: '2026-11-06' }))
  const params = mocks[key].mock.calls[0][0]
  expect(params.keyword || params.search || params.requisitionNo || params.receiptNo).toBe('TEST')
  wrapper.unmount()
})

test('exact stock navigation keeps the code and allows a later manual search', async () => {
  routeState.path = '/inventory/stock'
  routeState.query = { materialCode: '03001023004', locationId: '3', page: '2', pageSize: '8' }
  const wrapper = shallow(Stock)
  await wrapper.vm.onLoad()
  expect(mocks.getStock.mock.calls.at(-1)[0]).toMatchObject({ materialCode: '03001023004', search: '03001023004', locationId: '3', page: 2 })
  wrapper.vm.searchValue = '踏板'
  wrapper.vm.onSearch()
  await flushPromises()
  expect(mocks.getStock.mock.calls.at(-1)[0]).toMatchObject({ search: '踏板', page: 1 })
  expect(mocks.getStock.mock.calls.at(-1)[0].materialCode).toBeUndefined()
  routeState.query = { materialCode: '300102300440', page: '1' }
  await flushPromises()
  expect(mocks.getStock.mock.calls.at(-1)[0]).toMatchObject({ materialCode: '300102300440', search: '300102300440' })
  routeState.query = {}
  await flushPromises()
  expect(mocks.getStock.mock.calls.at(-1)[0].materialCode).toBeUndefined()
  wrapper.unmount()
})

test('stock sends the same keyword, warehouse, date and page on its first load', async () => {
  mocks.query.locationId = '3'
  routeState.query = { ...mocks.query, stockStatus: 'low' }
  const wrapper = shallow(Stock)
  await wrapper.vm.onLoad()
  expect(mocks.getStock).toHaveBeenCalledWith(expect.objectContaining({ page: 2, limit: 8, search: 'TEST', locationId: '3', stock_status: 'low' }))
  wrapper.unmount()
})

test('report history uses camel fields, bounded server pagination and a real detail view', async () => {
  Object.assign(mocks.query, { taskId: '8', operator: '隔离操作员' })
  routeState.query = mocks.query
  const wrapper = shallow(ReportHistory)
  await flushPromises()
  expect(mocks.getReports).toHaveBeenCalledWith(expect.objectContaining({ page: 2, pageSize: 8, keyword: 'TEST', taskId: '8', operator: '隔离操作员' }))
  expect(wrapper.text()).toContain('1.5 小时')
  expect(wrapper.text()).toContain('2 个')
  expect(wrapper.text()).toContain('2026-11-06')
  expect(wrapper.text()).toContain('当前已展示')
  await wrapper.get('.list-card').trigger('click')
  expect(wrapper.vm.currentReport?.reportNo).toBe('REPORT-17')
  expect(mocks.toast).not.toHaveBeenCalledWith(expect.stringContaining('查看报工详情:'))
  await wrapper.vm.onLoad()
  expect(mocks.getReports).toHaveBeenLastCalledWith(expect.objectContaining({ page: 3, pageSize: 8, keyword: 'TEST' }))
  wrapper.unmount()
})

test.each([
  { qualifiedQuantity: '4', defectiveQuantity: '2', actualHours: '1.5' },
  { qualified_quantity: 4, defective_quantity: 2, actual_hours: 1.5 },
])('report history renders the actual report endpoint quantity and hours (%#)', async fields => {
  mocks.getReports.mockResolvedValue(backendApiResponse({ list: [{ id: 31, reportNo: 'REPORT-31', unit: '个', ...fields }], total: 1 }))
  const wrapper = shallow(ReportHistory)
  await flushPromises()
  expect(wrapper.vm.reports[0]).toMatchObject({ completedQuantity: 6, qualifiedQuantity: 4, defectiveQuantity: 2, workHours: 1.5 })
  expect(wrapper.text()).toContain('1.5 小时')
  await wrapper.get('.list-card').trigger('click')
  expect(wrapper.vm.reportDetailFields).toMatchObject({ 完成数量: '6 个', 工时: '1.5 小时' })
  wrapper.unmount()
})

test('report history keeps missing quantities unknown rather than fabricating a zero or partial total', async () => {
  mocks.getReports.mockResolvedValue({ data: { list: [{ id: 32, reportNo: 'REPORT-32', qualifiedQuantity: 4 }], total: 1 } })
  const wrapper = shallow(ReportHistory)
  await flushPromises()
  expect(wrapper.vm.reports[0]).toMatchObject({ completedQuantity: '—', qualifiedQuantity: 4, defectiveQuantity: '—', workHours: '—' })
  wrapper.unmount()
})

test.each([[Requisitions, 'getRequisitions', 'requisitionList'], [Receipts, 'getReceipts', 'receiptList'], [Stock, 'getStock', 'stockList']])('a delayed old mobile query cannot append into a newer AI filter (%#)', async (component, api, state) => {
  let finishOld
  mocks[api].mockImplementationOnce(() => new Promise(resolve => { finishOld = resolve }))
  const wrapper = shallow(component)
  if (component === Stock) void wrapper.vm.onLoad()
  await flushPromises()
  mocks[api].mockResolvedValueOnce({ data: { list: [{ id: 2, status: 'draft' }], total: 1 } })
  routeState.query = { keyword: 'NEW', page: '1', pageSize: '8' }
  await flushPromises()
  finishOld({ data: { list: [{ id: 1, status: 'draft' }], total: 1 } })
  await flushPromises()
  expect(wrapper.vm[state].map(item => item.id)).toEqual([2])
  wrapper.unmount()
})
