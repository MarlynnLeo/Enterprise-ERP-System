import { shallowMount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ProductionProcess from '@/views/production/ProductionProcess.vue'
import EquipmentMonitoring from '@/views/production/EquipmentMonitoring.vue'
import { financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  process: vi.fn(), processes: vi.fn(), bom: vi.fn(), locations: vi.fn(), materials: vi.fn(),
  detail: vi.fn(), health: vi.fn(), realtime: vi.fn(), error: vi.fn(),
}))
vi.mock('@/api', () => ({
  productionApi: {
    getProductionTasks: async () => ({ data: { list: [], total: 0 } }),
    getTaskManagers: async () => ({ data: [] }),
    getProductionProcess: mocks.process, getProductionProcesses: mocks.processes, getTaskBom: mocks.bom,
  },
  baseDataApi: { getLocations: mocks.locations, getMaterials: mocks.materials }, commonApi: {}, inventoryApi: {},
  financeApi: { cost: { getSupplementReasons: async () => ({ data: [] }) } },
}))
vi.mock('@/api/modules/business/equipmentMonitoring', () => ({ equipmentMonitoringAPI: {
  getEquipmentList: async () => ({ data: { list: [], total: 0 } }),
  getStatistics: async () => ({ data: {} }), getEquipmentDetail: mocks.detail,
  getEquipmentHealth: mocks.health, getEquipmentRealTimeData: mocks.realtime,
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, hasPermission: () => true }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error, info: vi.fn(), warning: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: {} }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
let wrapper
const open = async (component = ProductionProcess) => {
  wrapper = shallowMount(component, { global: {
    directives: { loading() {}, permission() {} },
    stubs: { ...Object.fromEntries(Object.keys(financeStubs).map(name => [name, true])), BusinessTable: true, ElSlider: true, ElSwitch: true, ElCheckbox: true },
  } })
  await flushPromises()
  return wrapper.vm
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.bom.mockReset().mockResolvedValue({ data: [{ materialId: 1 }] })
  mocks.locations.mockReset().mockResolvedValue({ data: [{ id: 9, type: 'quarantine' }] })
  mocks.materials.mockReset().mockResolvedValue({ data: [] })
  mocks.process.mockReset()
  mocks.processes.mockReset()
  mocks.detail.mockReset().mockResolvedValue({ data: { id: 1, equipmentName: '设备1' } })
  mocks.health.mockReset().mockResolvedValue({ data: { score: 90 } })
  mocks.realtime.mockReset().mockResolvedValue({ data: {} })
})
afterEach(() => wrapper?.unmount())

describe('production dialogs load complete records before presenting them', () => {
  test('instruction requests retain content and only the latest request can update the title and SOP', async () => {
    const vm = await open()
    mocks.process.mockResolvedValueOnce({ data: { processSnapshot: { sopContent: '要求1', instructionDocs: [] } } })
    await vm.viewInstructionDocs({ id: 1, processName: '工序1' })
    const old = deferred()
    mocks.process.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { processSnapshot: { sopContent: '要求3' } } })
    const pending = vm.viewInstructionDocs({ id: 2, processName: '工序2' })
    expect(vm.instructionDocsLoading).toBe(true)
    expect(vm.currentProcessName).toBe('工序1')
    expect(vm.currentSopContent).toBe('要求1')
    await vm.viewInstructionDocs({ id: 3, processName: '工序3' })
    old.resolve({ data: { processSnapshot: { sopContent: '过期要求' } } }); await pending
    expect(vm.currentProcessName).toBe('工序3')
    expect(vm.currentSopContent).toBe('要求3')
  })

  test.each(['viewInstructionDocs', 'viewTaskInstructionDocs'])('%s cannot reopen after a pending load is cancelled', async method => {
    const vm = await open()
    const old = deferred()
    const single = method === 'viewInstructionDocs'
    ;(single ? mocks.process : mocks.processes).mockReturnValueOnce(old.promise)
    const pending = vm[method]({ id: 1, processName: '工序1' })
    vm[single ? 'instructionDocsVisible' : 'allInstructionDocsVisible'] = false
    old.resolve({ data: single ? { processSnapshot: { sopContent: '过期' } } : [{ processSnapshot: { instructionDocs: [{ url: '/sop.pdf' }] } }] })
    await pending
    expect(vm[single ? 'instructionDocsVisible' : 'allInstructionDocsVisible']).toBe(false)
    expect(vm[single ? 'instructionDocsLoading' : 'allInstructionDocsLoading']).toBe(false)
    expect(vm.currentSopContent).toBe('')
    expect(vm.allProcessInstructionDocs).toEqual([])
  })

  test.each([
    ['handleApplyParts', 'applyPartsForm', 'applyPartsLoading', 'applyPartsVisible'],
    ['handleApplyExchange', 'applyExchangeForm', 'applyExchangeLoading', 'applyExchangeVisible'],
  ])('%s commits the BOM, locations and form together and ignores a cancelled request', async (method, form, loading, visible) => {
    const vm = await open()
    await vm[method]({ id: 1, code: '任务1' })
    const bom = deferred(), locations = deferred()
    mocks.bom.mockReturnValueOnce(bom.promise)
    mocks.locations.mockReturnValueOnce(locations.promise)
    const pending = vm[method]({ id: 2, code: '任务2' })
    bom.resolve({ data: [{ materialId: 2 }] }); await flushPromises()
    expect(vm[loading]).toBe(true)
    expect(vm[form].taskId).toBe(1)
    expect(vm.bomList[0].materialId).toBe(1)
    vm[visible] = false
    await vm[method]({ id: 3, code: '任务3' })
    locations.resolve({ data: [{ id: 99, type: 'quarantine' }] }); await pending
    expect(vm[form].taskId).toBe(3)
    expect(vm[form].returnLocationId).toBe(9)
    expect(vm.warehouseList[0].id).toBe(9)
    expect(vm[loading]).toBe(false)
  })

  test('return materials retain their source task and a failed initial load stays closed', async () => {
    const vm = await open()
    mocks.bom.mockRejectedValueOnce(new Error('offline'))
    await vm.handleReturnMaterial({ id: 1 })
    expect(vm.returnMaterialVisible).toBe(false)
    await vm.handleReturnMaterial({ id: 2 })
    const old = deferred(); mocks.bom.mockReturnValueOnce(old.promise)
    const pending = vm.handleReturnMaterial({ id: 3 })
    expect(vm.returnMaterialForm.taskId).toBe(2)
    vm.returnMaterialVisible = false
    old.resolve({ data: [{ materialId: 3 }] }); await pending
    expect(vm.returnMaterialForm.taskId).toBe(2)
    expect(vm.returnBomList[0].materialId).toBe(1)
  })

  test('opening exchange cancels pending supplement data before either can overwrite shared options', async () => {
    const vm = await open()
    const old = deferred(); mocks.bom.mockReturnValueOnce(old.promise)
    const pending = vm.handleApplyParts({ id: 1 })
    mocks.bom.mockResolvedValueOnce({ data: [{ materialId: 2 }] })
    await vm.handleApplyExchange({ id: 2 })
    expect(vm.applyPartsVisible).toBe(false)
    expect(vm.applyExchangeForm.taskId).toBe(2)
    old.resolve({ data: [{ materialId: 99 }] }); await pending
    expect(vm.bomList[0].materialId).toBe(2)
    expect(vm.applyPartsLoading).toBe(false)
  })

  test('a material search from a closed form cannot change options or finish a newer search', async () => {
    const vm = await open()
    await vm.handleApplyParts({ id: 1 })
    const old = deferred(), current = deferred()
    mocks.materials.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const searching = vm.searchMaterials('旧物料')
    await vm.handleApplyExchange({ id: 2 })
    const currentSearch = vm.searchMaterials('新物料')
    old.resolve({ data: [{ id: 99, code: '旧物料' }] }); await searching
    expect(vm.materialLoading).toBe(true)
    expect(vm.materialOptions).toEqual([])
    current.resolve({ data: [{ id: 2, code: '新物料' }] }); await currentSearch
    expect(vm.materialOptions[0].id).toBe(2)
    expect(vm.materialLoading).toBe(false)
  })

  test('equipment detail waits for health data and never replaces a newer selection with a late response', async () => {
    const vm = await open(EquipmentMonitoring)
    const oldHealth = deferred(); mocks.health.mockReturnValueOnce(oldHealth.promise)
    const pending = vm.viewDetail({ id: 1 })
    await flushPromises()
    expect(vm.detailLoading).toBe(true)
    expect(vm.selectedEquipment).toBeNull()
    mocks.detail.mockResolvedValueOnce({ data: { id: 2 } })
    await vm.viewDetail({ id: 2 })
    oldHealth.resolve({ data: { score: 1 } }); await pending
    expect(vm.selectedEquipment.id).toBe(2)
    expect(vm.detailSnapshot.equipment.id).toBe(2)
    expect(vm.detailSnapshot.health.score).toBe(90)
  })

  test('equipment realtime cancellation and unmount prevent late data from being presented', async () => {
    const vm = await open(EquipmentMonitoring)
    const old = deferred(); mocks.realtime.mockReturnValueOnce(old.promise)
    const pending = vm.viewRealTimeData({ id: 1 })
    vm.realTimeDialogVisible = false
    old.resolve({ data: { stale: true } }); await pending
    expect(vm.realTimeEquipment).toBeNull()
    expect(vm.realTimeDialogVisible).toBe(false)
    const detail = deferred(); mocks.detail.mockReturnValueOnce(detail.promise)
    const pendingDetail = vm.viewDetail({ id: 2 })
    wrapper.unmount()
    detail.resolve({ data: { id: 2 } }); await pendingDetail
    expect(vm.selectedEquipment).toBeNull()
  })
})
