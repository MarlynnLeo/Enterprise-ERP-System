import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BusinessTable from '@/components/common/BusinessTable.vue'
import WorkStations from '@/views/production/WorkStations.vue'
import ProductionTask from '@/views/production/ProductionTask.vue'
import ProductionProcess from '@/views/production/ProductionProcess.vue'
import ProductionReport from '@/views/production/ProductionReport.vue'
import AnomalyReport from '@/views/production/AnomalyReport.vue'
import EquipmentMonitoring from '@/views/production/EquipmentMonitoring.vue'
import AssemblyBoard from '@/views/production/AssemblyBoard.vue'
import { financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  stations: vi.fn(), stationStatus: vi.fn(), removeStation: vi.fn(),
  tasks: vi.fn(), removeTask: vi.fn(), startTask: vi.fn(),
  reports: vi.fn(), reportStats: vi.fn(), removeReport: vi.fn(),
  anomalies: vi.fn(), anomalyStats: vi.fn(), assign: vi.fn(), resolve: vi.fn(), close: vi.fn(),
  equipment: vi.fn(), equipmentStats: vi.fn(), equipmentStatus: vi.fn(),
  board: vi.fn(), steps: vi.fn(), startStep: vi.fn(), completeStep: vi.fn(), skipStep: vi.fn(),
  prompt: vi.fn(), confirm: vi.fn(), error: vi.fn(), denied: new Set()
}))
vi.mock('@/api/production', () => ({ productionApi: {
  getProductionTasks: mocks.tasks, getProductionPlans: async () => ({ data: { list: [], total: 0 } }),
  getTaskManagers: async () => ({ data: [] }), deleteProductionTask: mocks.removeTask,
  updateProductionTaskStatus: mocks.startTask,
  getProductionReportDetail: mocks.reports, getProductionReportSummary: async () => ({ data: [] }),
  getProductionReportStatistics: mocks.reportStats, deleteProductionReport: mocks.removeReport
} }))
vi.mock('@/api', async () => ({
  ...await import('@/api/production'),
  baseDataApi: { getMaterials: async () => ({ data: [] }), getLocations: async () => ({ data: [] }) },
  financeApi: { cost: { getSupplementReasons: async () => ({ data: [] }) } },
  inventoryApi: {}, commonApi: {}, systemApi: {}, purchaseApi: {}
}))
vi.mock('@/api/assembly', () => ({
  workStationApi: { getList: mocks.stations, getStatus: mocks.stationStatus, getLines: async () => ({ data: [] }), delete: mocks.removeStation },
  assemblyExecutionApi: { getBoard: mocks.board, getTaskSteps: mocks.steps, startStep: mocks.startStep, completeStep: mocks.completeStep, skipStep: mocks.skipStep }
}))
vi.mock('@/api/productionAssist', () => ({
  anomalyReportApi: { getList: mocks.anomalies, getStats: mocks.anomalyStats, assign: mocks.assign, resolve: mocks.resolve, close: mocks.close },
  productionAssistApi: {}
}))
vi.mock('@/api/modules/business/equipmentMonitoring', () => ({ equipmentMonitoringAPI: {
  getEquipmentList: mocks.equipment, getStatistics: mocks.equipmentStats, updateEquipmentStatus: mocks.equipmentStatus
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  permissionsLoaded: true, user: { id: 7, realName: '操作人' },
  hasPermission: permission => !mocks.denied.has(permission)
}) }))
vi.mock('pinia', async () => ({ ...await vi.importActual('pinia'), getActivePinia: () => ({}) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [] }))
vi.mock('@/composables/useFormKeyboardNav', () => ({ useFormKeyboardNav: () => ({}) }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn(), info: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { prompt: mocks.prompt, confirm: mocks.confirm } }))

const Button = defineComponent({
  name: 'ElButton', props: ['loading', 'disabled'], emits: ['click'],
  setup: (props, { emit, slots }) => () => h('button', {
    type: 'button', disabled: props.loading || props.disabled, onClick: event => emit('click', event)
  }, slots.default?.())
})
const wrappers = []
const open = async Component => {
  const wrapper = mount(Component, { global: {
    components: { BusinessTable },
    stubs: { ...financeStubs, ElButton: Button, BusinessTable: false,
      AnomalyImages: true, EquipmentDetail: true, EquipmentRealTimeData: true,
      ProcessTemplatePreviewDialog: true, TableRowActions: { template: '<div><slot/></div>' },
      ElTimePicker: true, ElSlider: true, ElSwitch: true, ElCheckbox: true, ElCheckboxGroup: true },
    directives: { loading() {}, permission() {} }
  } })
  wrappers.push(wrapper)
  await flushPromises()
  return wrapper
}
const tableFor = (page, title) => page.findAllComponents(BusinessTable).find(table => !title || table.props('title') === title)
const click = async (scope, label) => {
  const button = scope.findAll('button').find(node => node.text().startsWith(label))
  expect(button, label).toBeDefined()
  await button.trigger('click')
  await flushPromises()
}
const select = async (table, indices) => {
  const checks = table.findAll('[data-column="selection"] input[type="checkbox"]')
  for (const index of indices) await checks[index].setValue(true)
  await flushPromises()
}
const task = (id, status = 'pending', extra = {}) => ({ id, code: `TASK-${id}`, productName: `产品${id}`, quantity: 10, status, hasOutboundDocument: 0, ...extra })
const list = rows => ({ data: { list: rows, total: rows.length } })
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }

beforeEach(() => {
  Object.values(mocks).forEach(mock => { if (typeof mock?.mockReset === 'function') mock.mockReset() })
  mocks.denied.clear()
  mocks.stations.mockResolvedValue(list([{ id: 1, code: 'WS-1', name: '工位1' }, { id: 2, code: 'WS-2', name: '工位2' }, { id: 3, code: 'WS-3', name: '工位3' }]))
  mocks.stationStatus.mockResolvedValue({ data: [] })
  mocks.tasks.mockResolvedValue(list([task(1), task(2), task(3)]))
  mocks.reports.mockResolvedValue(list([1, 2].map(id => ({ id, taskId: id, taskCode: `TASK-${id}`, reportTime: '2026-10-30', completedQuantity: 2, qualifiedQuantity: 2 }))))
  mocks.reportStats.mockResolvedValue({ data: {} })
  mocks.anomalies.mockResolvedValue(list([]))
  mocks.anomalyStats.mockResolvedValue({ data: {} })
  mocks.equipment.mockResolvedValue(list([1, 2].map(id => ({ id, equipmentCode: `EQ-${id}`, equipmentName: `设备${id}`, status: 'normal' }))))
  mocks.equipmentStats.mockResolvedValue({ data: {} })
  mocks.board.mockResolvedValue({ data: { stations: [], taskProgress: [] } })
  mocks.steps.mockResolvedValue({ data: { steps: [] } })
  for (const name of ['removeStation', 'removeTask', 'startTask', 'removeReport', 'assign', 'resolve', 'close', 'equipmentStatus', 'startStep', 'completeStep', 'skipStep']) {
    mocks[name].mockResolvedValue({ data: {} })
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrappers.splice(0).forEach(wrapper => wrapper.unmount()))

describe('production lists process the checked records', () => {
  test('station deletion processes the checked snapshot once, continues after failure, and retries only that failure', async () => {
    const page = await open(WorkStations)
    const table = tableFor(page)
    table.vm.setCurrentRow(table.props('data')[2])
    await select(table, [0, 1])
    expect(table.findAll('button').some(node => node.text().trim() === '删除')).toBe(false)
    await click(table, '批量删除')
    expect(mocks.removeStation).not.toHaveBeenCalled()
    mocks.removeStation.mockRejectedValueOnce(new Error('工位正在使用'))
    await click(table, '确认删除')
    expect(mocks.removeStation.mock.calls).toEqual([[1], [2]])
    expect(mocks.stations).toHaveBeenCalledTimes(2)
    expect(mocks.stationStatus).toHaveBeenCalledTimes(2)
    expect(table.text()).toContain('成功 1 条，失败 1 条')
    await click(table, '重试失败项')
    await click(table, '确认删除')
    expect(mocks.removeStation.mock.calls).toEqual([[1], [2], [1]])
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  test('task deletion skips preparing or issued tasks and preserves the existing batch scheduling selection', async () => {
    mocks.tasks.mockResolvedValue(list([task(1), task(2, 'allocated'), task(3, 'preparing'), task(4, 'pending', { hasOutboundDocument: 1 })]))
    const page = await open(ProductionTask)
    const table = tableFor(page)
    await select(table, [0, 1, 2, 3])
    expect(page.vm.selectedTasks.map(row => row.id)).toEqual([1, 2, 3])
    await click(table, '批量删除')
    await click(table, '确认删除')
    expect(mocks.removeTask.mock.calls).toEqual([[1], [2]])
    expect(table.text()).toContain('跳过 2 条')
    expect(mocks.tasks).toHaveBeenCalledTimes(2)
  })

  test('process start uses every eligible checked task, keeps warnings, and refreshes once', async () => {
    mocks.tasks.mockResolvedValue(list([task(1, 'material_issued'), task(2, 'material_partial_issued'), task(3, 'in_progress')]))
    mocks.startTask.mockResolvedValueOnce({ data: { warnings: ['部分物料尚未补齐'] } })
    const page = await open(ProductionProcess)
    const table = tableFor(page, '生产过程管理')
    await select(table, [0, 1, 2])
    await click(table, '批量开始')
    await click(table, '确认开始')
    expect(mocks.startTask.mock.calls).toEqual([[1, { status: 'in_progress' }], [2, { status: 'in_progress' }]])
    expect(mocks.tasks).toHaveBeenCalledTimes(2)
    expect(table.text()).toContain('部分物料尚未补齐')
    expect(table.text()).toContain('跳过 1 条')
  })

  test('process update permission alone cannot expose a task status batch command', async () => {
    mocks.denied.add('production:tasks:update')
    mocks.tasks.mockResolvedValue(list([task(1, 'material_issued'), task(2, 'material_issued')]))
    const page = await open(ProductionProcess)
    const table = tableFor(page, '生产过程管理')
    await select(table, [0, 1])
    expect(table.findAll('button').some(node => node.text().startsWith('批量开始'))).toBe(false)
    expect(mocks.startTask).not.toHaveBeenCalled()
  })

  test('report deletion has one batch confirmation and never invokes the single-record confirm handler', async () => {
    const page = await open(ProductionReport)
    page.vm.activeTab = 'detail'
    await page.vm.fetchDetailData()
    await flushPromises()
    const table = tableFor(page, '生产报工管理')
    const reads = mocks.reports.mock.calls.length
    const statisticsReads = mocks.reportStats.mock.calls.length
    await select(table, [0, 1])
    await click(table, '批量删除')
    await click(table, '确认删除')
    expect(mocks.removeReport.mock.calls).toEqual([[1], [2]])
    expect(mocks.reports).toHaveBeenCalledTimes(reads + 1)
    expect(mocks.reportStats).toHaveBeenCalledTimes(statisticsReads + 1)
    expect(mocks.confirm).not.toHaveBeenCalled()
  })
})

describe('production batch commands collect shared parameters', () => {
  test.each([
    ['指派', 'open', 'assignedTo', '7', 'assign', { assigned_to: 7 }],
    ['解决', 'processing', 'resolution', ' 更换故障零件 ', 'resolve', { resolution: '更换故障零件' }],
    ['关闭', 'resolved', null, null, 'close', null]
  ])('anomaly %s applies shared input to both eligible records and skips the other status', async (label, status, field, value, method, payload) => {
    mocks.anomalies.mockResolvedValue(list([1, 2, 3].map(id => ({ id, code: `ANDON-${id}`, status: id === 3 ? 'closed' : status }))))
    const page = await open(AnomalyReport)
    const table = tableFor(page)
    await select(table, [0, 1, 2])
    await click(table, `批量${label}`)
    if (field) {
      const input = table.get('.batch-action-bar__field input, .batch-action-bar__field textarea')
      if (field === 'assignedTo') {
        await input.setValue('7.5')
        await click(table, `确认${label}`)
        expect(mocks[method]).not.toHaveBeenCalled()
      }
      await input.setValue(value)
    }
    await click(table, `确认${label}`)
    expect(mocks[method].mock.calls).toEqual(payload ? [[1, payload], [2, payload]] : [[1], [2]])
    expect(mocks.anomalies).toHaveBeenCalledTimes(2)
    expect(mocks.anomalyStats).toHaveBeenCalledTimes(2)
    expect(table.text()).toContain('跳过 1 条')
    expect(mocks.prompt).not.toHaveBeenCalled()
  })

  test('equipment status input and reason are shared once and invalid statuses prevent every write', async () => {
    const page = await open(EquipmentMonitoring)
    const table = tableFor(page)
    await select(table, [0, 1])
    await click(table, '批量修改状态')
    const confirm = table.findAll('button').find(node => node.text().startsWith('确认修改状态'))
    expect(confirm.element.disabled).toBe(true)
    await table.get('.batch-action-bar__field select').setValue('maintenance')
    await table.get('.batch-action-bar__field textarea').setValue(' 定期保养 ')
    await click(table, '确认修改状态')
    expect(mocks.equipmentStatus.mock.calls).toEqual([[1, { status: 'maintenance', reason: '定期保养' }], [2, { status: 'maintenance', reason: '定期保养' }]])
    expect(mocks.equipment).toHaveBeenCalledTimes(2)
    expect(mocks.equipmentStats).toHaveBeenCalledTimes(2)
    expect(mocks.prompt).not.toHaveBeenCalled()
  })

  test.each([
    ['开始', 'pending', 'startStep', {}],
    ['完成', 'in_progress', 'completeStep', {}],
    ['跳过', 'pending', 'skipStep', { reason: '工艺调整' }]
  ])('assembly %s writes the checked steps, preserves warnings, and refreshes steps and board once', async (label, status, method, payload) => {
    const steps = [1, 2, 3].map(id => ({ id, taskId: 11, stepName: `工序${id}`, status: id === 3 ? 'completed' : status }))
    mocks.steps.mockResolvedValue({ data: { steps } })
    mocks[method].mockResolvedValueOnce({ data: { warnings: ['后续工序需要确认'] } })
    const page = await open(AssemblyBoard)
    await page.vm.viewTaskSteps(11)
    await flushPromises()
    const table = tableFor(page, '任务工序')
    await select(table, [0, 1, 2])
    await click(table, `批量${label}`)
    if (label === '跳过') {
      const confirm = table.findAll('button').find(node => node.text().startsWith('确认跳过'))
      expect(confirm.element.disabled).toBe(true)
      await table.get('.batch-action-bar__field textarea').setValue(' 工艺调整 ')
    }
    const pending = deferred()
    mocks[method].mockReturnValueOnce(pending.promise)
    const confirming = click(table, `确认${label}`)
    await flushPromises()
    await click(table, `确认${label}`)
    expect(mocks[method].mock.calls).toEqual([[1, payload], [2, payload]])
    pending.resolve({ data: {} })
    await confirming
    await flushPromises()
    expect(mocks[method]).toHaveBeenCalledTimes(2)
    expect(mocks.steps).toHaveBeenCalledTimes(2)
    expect(mocks.board).toHaveBeenCalledTimes(2)
    expect(table.text()).toContain('后续工序需要确认')
    expect(table.text()).toContain('跳过 1 条')
    expect(mocks.prompt).not.toHaveBeenCalled()
  })
})
