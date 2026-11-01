import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ProductionPlan from '@/views/production/ProductionPlan.vue'
import { financeStubs, clickButton } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), detail: vi.fn(), remove: vi.fn(), status: vi.fn(), createTask: vi.fn(),
  error: vi.fn(), warning: vi.fn(), applyResults: vi.fn(), denied: new Set(), material: vi.fn(), departments: vi.fn()
}))
vi.mock('@/api', () => ({
  productionApi: {
    getProductionPlans: mocks.list, getProductionPlan: mocks.detail,
    deleteProductionPlan: mocks.remove, updateProductionPlanStatus: mocks.status,
    createProductionTask: mocks.createTask
  },
  baseDataApi: { getMaterials: async () => ({ data: [] }), getMaterial: mocks.material }, purchaseApi: {},
  systemApi: { getDepartments: mocks.departments }
}))
vi.mock('@/api/bom', () => ({ bomApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: permission => !mocks.denied.has(permission) }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [] }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: {
  success: vi.fn(), error: mocks.error, warning: mocks.warning, info: vi.fn()
} }))

const plan = (id, extra = {}) => ({ id, code: `PLAN-${id}`, productId: id + 100, productName: `产品${id}`, status: 'draft', quantity: 10, pushedQuantity: 0, ...extra })
const BusinessTableStub = defineComponent({
  name: 'BusinessTable', props: ['data', 'loading'],
  setup(props, { slots, expose }) {
    expose({ applyBatchResults: mocks.applyResults })
    return () => h('div', { 'data-plan-toolbar': '' }, props.loading ? [] : slots['batch-actions']?.({ rows: props.data }))
  }
})
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
let wrapper
const openPage = async (rows = [plan(1), plan(2), plan(3)]) => {
  mocks.list.mockResolvedValue({ data: { list: rows, total: rows.length } })
  wrapper = mount(ProductionPlan, { global: {
    components: { BusinessTable: BusinessTableStub },
    stubs: { ...financeStubs, BusinessTable: false, ElCheckbox: true },
    directives: { loading() {}, permission() {} }
  } })
  await flushPromises()
  return wrapper.vm
}
const dialog = label => wrapper.get(`[data-dialog="批量${label}生产计划"]`)
beforeEach(() => {
  mocks.denied.clear()
  mocks.detail.mockReset().mockImplementation(id => Promise.resolve({ data: plan(id) }))
  mocks.list.mockReset()
  mocks.remove.mockReset().mockResolvedValue({ data: null })
  mocks.status.mockReset().mockResolvedValue({ data: null })
  mocks.createTask.mockReset().mockResolvedValue({ data: { id: 91, code: 'TASK-91' } })
  mocks.error.mockClear()
  mocks.warning.mockClear()
  mocks.applyResults.mockClear()
  mocks.material.mockReset().mockResolvedValue({ data: {} })
  mocks.departments.mockReset().mockResolvedValue({ data: [] })
})
afterEach(() => wrapper?.unmount())

describe('production plan batch actions', () => {
  test('batch and single push-down assign the product production group consistently', async () => {
    const vm = await openPage()
    mocks.material.mockResolvedValue({ data: { productionGroupId: '7' } })
    mocks.departments.mockResolvedValue({ data: [{ id: 7, name: '装配组' }] })
    await vm.openPlanBatch('pushdown', [plan(1), plan(2)])
    await vm.confirmPlanBatch()
    vm.planBatchDialogVisible = false
    await vm.handlePushDown(plan(3))
    await vm.confirmPushDown()
    expect(mocks.createTask.mock.calls.map(([payload]) => [payload.plan_id, payload.manager])).toEqual([
      [1, '装配组'], [2, '装配组'], [3, '装配组']
    ])
  })

  test.each(['ERR_NETWORK', 'ECONNABORTED'])('single push-down blocks a retry when %s leaves creation unconfirmed', async code => {
    const vm = await openPage()
    await vm.handlePushDown(plan(1))
    vm.pushDownType = 'partial'
    vm.pushDownQuantity = 2
    mocks.createTask.mockRejectedValueOnce(Object.assign(new Error('连接中断'), { code }))
    await vm.confirmPushDown()
    expect(vm.pushDownResultUnknown).toBe(true)
    await vm.confirmPushDown()
    expect(mocks.createTask).toHaveBeenCalledTimes(1)
    expect(mocks.error).toHaveBeenCalledWith(expect.stringContaining('下推结果未确认'))
  })

  test('single push-down rechecks revoked permission and changed plan status before creation', async () => {
    const vm = await openPage()
    await vm.handlePushDown(plan(1))
    mocks.denied.add('production:plans:pushdown')
    await vm.confirmPushDown()
    mocks.denied.clear()
    vm.pushDownPlan.status = 'cancelled'
    await vm.confirmPushDown()
    expect(mocks.createTask).not.toHaveBeenCalled()
  })

  test('one delete confirmation processes every unique checked plan and ignores the focused record', async () => {
    const vm = await openPage()
    vm.currentPlan = plan(3)
    await vm.openPlanBatch('delete', [plan(1), plan(2), plan(1)])
    await flushPromises()
    expect(mocks.detail.mock.calls).toEqual([[1], [2]])
    expect(dialog('删除').text()).toContain('本次删除 2 条')
    await clickButton(dialog('删除'), '确认删除 2 条')
    expect(mocks.remove.mock.calls).toEqual([[1], [2]])
    expect(vm.currentPlan.id).toBe(3)
    expect(mocks.list).toHaveBeenCalledTimes(2)
    expect(dialog('删除').text()).toContain('成功 2 条，失败 0 条')
  })

  test('fresh plan statuses determine skipped rows before the batch is confirmed', async () => {
    const vm = await openPage()
    mocks.detail.mockImplementation(id => Promise.resolve({ data: plan(id, { status: id === 2 ? 'cancelled' : 'draft' }) }))
    await vm.openPlanBatch('delete', [plan(1), plan(2)])
    await flushPromises()
    expect(dialog('删除').text()).toContain('跳过 1 条')
    expect(dialog('删除').text()).toContain('仅草稿计划可以删除')
    await clickButton(dialog('删除'), '确认删除 1 条')
    expect(mocks.remove.mock.calls).toEqual([[1]])
  })

  test('batch push-down captures all quantities once and repeated clicks cannot create duplicate tasks', async () => {
    const vm = await openPage()
    mocks.detail.mockImplementation(id => Promise.resolve({ data: plan(id, { pushedQuantity: id === 1 ? 4 : 3 }) }))
    await vm.openPlanBatch('pushdown', [plan(1), plan(2)])
    vm.planBatchEntries[0].quantity = 3
    const first = deferred()
    mocks.createTask.mockReturnValueOnce(first.promise)
    const submitting = vm.confirmPlanBatch()
    await flushPromises()
    await vm.confirmPlanBatch()
    vm.planBatchEntries[1].quantity = 1
    expect(mocks.createTask).toHaveBeenCalledTimes(1)
    first.resolve({ data: { code: 'TASK-1' } })
    await submitting
    expect(mocks.createTask.mock.calls.map(([data]) => [data.plan_id, data.product_id, data.quantity])).toEqual([[1, 101, 3], [2, 102, 7]])
    expect(vm.planBatchSummary).toMatchObject({ success: 2, failed: 0 })
    expect(mocks.list).toHaveBeenCalledTimes(2)
  })

  test('a partial failure retries only failed plans and never repeats successful push-down', async () => {
    const vm = await openPage()
    await vm.openPlanBatch('pushdown', [plan(1), plan(2)])
    mocks.createTask.mockResolvedValueOnce({ data: { code: 'TASK-1' } }).mockRejectedValueOnce(new Error('任务服务暂不可用'))
    await vm.confirmPlanBatch()
    await flushPromises()
    expect(dialog('下推').text()).toContain('成功 1 条，失败 1 条')
    expect(dialog('下推').text()).toContain('任务服务暂不可用')
    expect(mocks.applyResults).toHaveBeenCalledWith(expect.objectContaining({
      successes: [expect.objectContaining({ key: '1' })], failures: [expect.objectContaining({ key: '2' })]
    }))
    await clickButton(dialog('下推'), '重试失败 1 条')
    expect(mocks.createTask.mock.calls.map(([data]) => data.plan_id)).toEqual([1, 2, 2])
    expect(vm.planBatchSummary).toMatchObject({ success: 2, failed: 0 })
  })

  test('does not repeat a plan push whose server result is unknown after a network failure', async () => {
    const vm = await openPage()
    await vm.openPlanBatch('pushdown', [plan(1), plan(2)])
    mocks.createTask.mockRejectedValueOnce(Object.assign(new Error('连接中断'), { code: 'ERR_NETWORK' }))
    await vm.confirmPlanBatch()
    await flushPromises()
    expect(vm.planBatchSummary).toMatchObject({ success: 1, uncertain: 1, failed: 0 })
    expect(dialog('下推').text()).toContain('下推结果未确认，请关闭后刷新核对生产任务')
    expect(dialog('下推').text()).not.toContain('重试失败')
    await vm.confirmPlanBatch()
    expect(mocks.createTask.mock.calls.map(([data]) => data.plan_id)).toEqual([1, 2])
  })

  test('invalid quantities abort the entire submission before any task is created', async () => {
    const vm = await openPage()
    await vm.openPlanBatch('pushdown', [plan(1), plan(2)])
    vm.planBatchEntries[1].quantity = 11
    await vm.confirmPlanBatch()
    expect(mocks.createTask).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('PLAN-2'))
  })

  test('permission revocation prevents an already prepared batch from executing', async () => {
    const vm = await openPage()
    await vm.openPlanBatch('cancel', [plan(1), plan(2)])
    mocks.denied.add('production:plans:cancel')
    await vm.confirmPlanBatch()
    expect(mocks.status).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('无权执行此批量操作')
  })

  test('closing during batch loading discards late records and never reopens the dialog', async () => {
    const vm = await openPage()
    const details = deferred()
    mocks.detail.mockReturnValue(details.promise)
    const opening = vm.openPlanBatch('delete', [plan(1), plan(2)])
    vm.planBatchDialogVisible = false
    details.resolve({ data: plan(1) })
    await opening
    expect(vm.planBatchDialogVisible).toBe(false)
    expect(vm.planBatchEntries).toEqual([])
    expect(mocks.remove).not.toHaveBeenCalled()
  })
})
