import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import InventoryReport from '@/views/inventory/InventoryReport.vue'

const mocks = vi.hoisted(() => ({ get: vi.fn(), categories: vi.fn(), error: vi.fn() }))
vi.mock('@/services/axiosInstance', () => ({ api: { get: mocks.get } }))
vi.mock('@/api', () => ({ baseDataApi: { getCategories: mocks.categories } }))
vi.mock('@/api/baseData', () => ({ baseDataApi: {} }))
vi.mock('@/api/production', () => ({ productionApi: {} }))
vi.mock('@/api/purchase', () => ({ purchaseApi: {} }))
vi.mock('@/api/quality', () => ({ qualityApi: {} }))
vi.mock('@/api/system', () => ({ systemApi: {} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error } }))

const slot = { template: '<div><slot /><slot name="actions" /></div>' }
const global = {
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: slot, ElCard: slot,
    FinanceQueryCard: { template: '<div><slot name="basic" /><slot name="advanced" /></div>' },
    ElFormItem: { props: ['label'], template: '<label :data-label="label"><slot /></label>' },
    ElSelect: { template: '<select><slot /></select>' },
    ElOption: { props: ['label', 'value'], template: '<option :value="value">{{ label }}</option>' },
    ElButton: true, ElInput: true, ElTable: true, ElTableColumn: true, ElPagination: true,
    ElTag: true, ElProgress: true, ElDatePicker: true, ElButtonGroup: true
  }
}
const locations = Array.from({ length: 115 }, (_, index) => ({ id: index + 1, name: `库位-${index + 1}` }))
const locationCalls = () => mocks.get.mock.calls.filter(([url]) => url === '/inventory/locations')
let wrapper

beforeEach(() => {
  vi.resetAllMocks()
  delete window.__erpUserId
  mocks.categories.mockResolvedValue({ data: [{ id: 9, name: '成品' }] })
  mocks.get.mockImplementation(async (url, { params } = {}) => {
    if (url === '/inventory/report') return { data: { items: [], total: 0 } }
    if (url !== '/inventory/locations') throw new Error(`Unexpected API: ${url}`)
    const pageSize = Math.min(params.pageSize, 50)
    return { data: {
      list: locations.slice((params.page - 1) * pageSize, params.page * pageSize),
      total: locations.length, page: params.page, pageSize
    } }
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.__erpUserId })

test('renders locations beyond the first fifty and honors the server page size', async () => {
  wrapper = mount(InventoryReport, { global })
  await flushPromises()
  const options = wrapper.find('[data-label="仓库位置"]').findAll('option')
  expect(options).toHaveLength(115)
  expect(options.at(-1).text()).toBe('库位-115')
  expect(options.at(-1).attributes('value')).toBe('115')
  expect(locationCalls().map(([, { params }]) => params)).toEqual([
    { page: 1, pageSize: 100 }, { page: 2, pageSize: 50 }, { page: 3, pageSize: 50 }
  ])
})

test('loads locations when the independent category request fails', async () => {
  mocks.categories.mockRejectedValueOnce(new Error('分类查询失败'))
  wrapper = mount(InventoryReport, { global })
  await flushPromises()
  expect(wrapper.find('[data-label="仓库位置"]').findAll('option')).toHaveLength(115)
  expect(wrapper.find('[data-label="物料类别"]').findAll('option')).toHaveLength(0)
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith('物料类别加载失败，请重新进入页面重试')
})

test('reports a later page failure and keeps the category selector usable', async () => {
  const get = mocks.get.getMockImplementation()
  mocks.get.mockImplementation((url, config) => {
    if (url === '/inventory/locations' && config.params.page === 2) return Promise.reject(new Error('库位查询失败'))
    return get(url, config)
  })
  wrapper = mount(InventoryReport, { global })
  await flushPromises()
  expect(wrapper.find('[data-label="仓库位置"]').findAll('option')).toHaveLength(0)
  expect(wrapper.find('[data-label="物料类别"]').findAll('option').map(option => option.text())).toEqual(['成品'])
  expect(mocks.error).toHaveBeenCalledExactlyOnceWith('库位选项加载失败，请重新进入页面重试')
})

test.each(['leave', 'session'])('does not schedule more pages or show errors after %s changes', async change => {
  let finish
  const get = mocks.get.getMockImplementation()
  mocks.get.mockImplementation((url, config) => url === '/inventory/locations' && config.params.page === 1
    ? new Promise(resolve => { finish = resolve }) : get(url, config))
  wrapper = mount(InventoryReport, { global })
  await flushPromises()
  const vm = wrapper.vm
  if (change === 'leave') { wrapper.unmount(); wrapper = null }
  else window.__erpUserId = 'different-user'
  finish({ data: { list: locations.slice(0, 50), total: 115, page: 1, pageSize: 50 } })
  await flushPromises()
  expect(locationCalls()).toHaveLength(1)
  expect(vm.locationOptions).toEqual([])
  expect(mocks.error).not.toHaveBeenCalled()
  expect(console.error).not.toHaveBeenCalled()
})

test('renders all four quick-date buttons in a single non-wrapping button group', async () => {
  wrapper = mount(InventoryReport, {
    global: {
      ...global,
      stubs: {
        ...global.stubs,
        ElButtonGroup: { template: '<div class="el-button-group"><slot /></div>' },
        ElButton: { template: '<button type="button" @click="$emit(\'click\')"><slot /></button>' }
      }
    }
  })
  await flushPromises()
  wrapper.vm.searchForm.reportType = 'ledger'
  await flushPromises()

  const group = wrapper.find('.date-quick-range-item .date-quick-range-buttons')
  expect(group.exists()).toBe(true)
  expect(group.findAll('button').map(btn => btn.text())).toEqual(['本月', '上月', '本年', '去年'])
})
