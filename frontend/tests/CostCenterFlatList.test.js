import { getExposedInstance } from './helpers/componentPublicInstance'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import CostCenter from '@/views/finance/cost/CostCenter.vue'
import { startTableSelectionGuard } from '@/utils/tableRowView'
import { financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), options: vi.fn(), update: vi.fn(), create: vi.fn(), remove: vi.fn(), report: vi.fn()
}))
vi.mock('@/api', () => ({ financeApi: { cost: {
  getCostCenters: mocks.list, getCostCenterOptions: mocks.options, updateCostCenter: mocks.update,
  createCostCenter: mocks.create, deleteCostCenter: mocks.remove, getCostCenterReport: mocks.report
} } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))

const centerTree = () => [
  { id: 1, code: 'CC-1', name: '总部', type: 'production', parentId: null, isActive: true, taskCount: 2, hasChildren: true, children: [
    { id: 2, code: 'CC-2', name: '生产支援', type: 'service', parentId: 1, isActive: true, taskCount: 3, children: [
      { id: 3, code: 'CC-3', name: '成本核算', type: 'administration', parentId: 2, isActive: false, taskCount: 4, children: [] }
    ] }
  ] },
  { id: 4, code: 'CC-4', name: '二厂', type: 'production', parentId: null, isActive: true, taskCount: 1, children: [] }
]
const centerOptions = () => [
  { id: 1, code: 'CC-1', name: '总部' }, { id: 2, code: 'CC-2', name: '生产支援' },
  { id: 3, code: 'CC-3', name: '成本核算' }, { id: 4, code: 'CC-4', name: '二厂' }
]
let wrapper
let stopGuard
let apiTree
beforeEach(() => {
  apiTree = centerTree()
  mocks.list.mockReset().mockImplementation(async () => ({ data: apiTree }))
  mocks.options.mockReset().mockImplementation(async () => ({ data: centerOptions() }))
  mocks.update.mockReset().mockResolvedValue({})
  mocks.create.mockReset().mockResolvedValue({})
  mocks.remove.mockReset().mockResolvedValue({})
  mocks.report.mockReset().mockResolvedValue({ data: [] })
})
afterEach(() => { stopGuard?.(); wrapper?.unmount(); stopGuard = undefined; wrapper = undefined })

const open = async () => {
  wrapper = mount(CostCenter, { attachTo: document.body, global: {
    components: { ElTable, ElTableColumn },
    directives: { loading() {}, permission() {} },
    stubs: { ...financeStubs, ElTable: false, ElTableColumn: false, ElSwitch: true }
  } })
  stopGuard = startTableSelectionGuard(document.body)
  await flushPromises()
  return wrapper.getComponent(ElTable)
}
const bodyRows = () => wrapper.findAll('.el-table__body-wrapper tbody tr')
const bodyChecks = () => wrapper.findAll('.el-table__body-wrapper input[type="checkbox"]')

describe('cost center flat ledger', () => {
  test('shows and counts every center without tree controls and preserves the child parent when editing', async () => {
    const table = await open()
    expect(table.props('data').map(row => row.id)).toEqual([1, 2, 3, 4])
    expect(bodyRows()).toHaveLength(4)
    expect(table.props('data').every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
    expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
    expect(wrapper.vm.centerStats).toEqual({ totalCount: 4, productionCount: 2, otherCount: 2, activeCount: 3 })
    expect(wrapper.vm.pageTotals).toEqual({ count: 4, taskCount: 10 })
    expect(wrapper.get('.journal-count').text()).toBe('共 4 个中心')
    expect(wrapper.vm.costCenters[2]).toMatchObject({ parentId: 2, parentName: '生产支援' })
    expect(bodyRows()[2].text()).toContain('生产支援')
    expect(apiTree[0].children[0].children[0].id).toBe(3)
    expect(wrapper.vm.centerOptions.map(row => row.id)).toEqual([1, 2, 3, 4])

    await bodyRows()[2].get('td:not(.el-table-column--selection)').trigger('dblclick')
    expect(wrapper.vm.centerForm).toMatchObject({ id: 3, parentId: 2 })
    expect(wrapper.get('[data-field="上级中心"] select').element.value).toBe('2')
    await wrapper.vm.saveCenter()
    await flushPromises()
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(3, expect.objectContaining({ parentId: 2 }))
  })

  test('a single checked center becomes current and multi-selection remains independent, then refresh clears checks', async () => {
    const table = await open()
    await bodyRows()[0].get('td:not(.el-table-column--selection)').trigger('click')
    expect(wrapper.vm.selectedCenter.id).toBe(1)
    await bodyChecks()[1].setValue(true)
    expect(wrapper.vm.selectedCenter.id).toBe(2)
    await bodyChecks()[2].setValue(true)
    expect(getExposedInstance(table).getSelectionRows().map(row => row.id)).toEqual([2, 3])
    expect(wrapper.vm.selectedCenter.id).toBe(2)
    await bodyRows()[2].get('.el-table-column--selection').trigger('dblclick')
    expect(wrapper.vm.centerDialogVisible).toBe(false)
    await wrapper.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows().map(row => row.id).sort()).toEqual([1, 2, 3, 4]))

    apiTree = centerTree()
    await wrapper.vm.loadCostCenters()
    await flushPromises()
    expect(getExposedInstance(table).getSelectionRows()).toEqual([])
    expect(bodyChecks().every(check => !check.element.checked)).toBe(true)
    expect(wrapper.find('.el-table__expand-icon').exists()).toBe(false)
  })
})
