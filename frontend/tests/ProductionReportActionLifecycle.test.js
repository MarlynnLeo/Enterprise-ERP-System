import './helpers/registerBusinessTable'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ProductionReport from '@/views/production/ProductionReport.vue'
import { financeStubs, financeDirectives, clickButton, fillField } from './helpers/financeFormHarness'
const mocks = vi.hoisted(() => ({ tasks: vi.fn(), summary: vi.fn(), detail: vi.fn(), stats: vi.fn(), quota: vi.fn(), processes: vi.fn(),
  create: vi.fn(), update: vi.fn(), remove: vi.fn(), confirm: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), allowed: true }))
vi.mock('@/api/production', () => ({ productionApi: {
  getProductionTasks: mocks.tasks, getProductionReportSummary: mocks.summary, getProductionReportDetail: mocks.detail,
  getProductionReportStatistics: mocks.stats, getTaskReportStats: mocks.quota, getTaskProcesses: mocks.processes,
  createProductionReport: mocks.create, updateProductionReport: mocks.update, deleteProductionReport: mocks.remove,
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { realName: '报工人' }, hasPermission: () => mocks.allowed }) }))
vi.mock('@/composables/useFormKeyboardNav', () => ({ useFormKeyboardNav: () => ({}) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('@/services/printService', () => ({ default: {} }))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const quota = (remaining = 10) => ({ data: { reportingMode: 'task', planQuantity: 100, remainingQuantity: remaining, reportedQuantity: 100 - remaining } })
const record = { id: 9, taskId: 1, processId: null, reportDate: '2026-09-20', completedQuantity: 10, qualifiedQuantity: 10, reporter: '原报工人', workHours: 2 }
let wrapper
const dialog = () => wrapper.get('[data-dialog="新增生产报工"]')
const mountPage = async () => {
  wrapper = mount(ProductionReport, { global: { stubs: financeStubs, directives: financeDirectives } })
  await flushPromises()
}
const open = async () => {
  await mountPage()
  await clickButton(wrapper, '新增报工')
  await fillField(dialog(), 'taskId', 1)
}
beforeEach(() => {
  mocks.allowed = true
  mocks.tasks.mockReset().mockResolvedValue({ data: [{ id: 1, code: 'PT-1', quantity: 100 }, { id: 2, code: 'PT-2', quantity: 200 }] })
  mocks.summary.mockReset().mockResolvedValue({ data: [{ taskId: 1, productName: '成品', plannedQuantity: 100, totalQuantity: 40, totalQualified: 38, totalDefective: 2 }] })
  mocks.stats.mockReset().mockResolvedValue({ data: { total: 3, taskCount: 1, totalCompleted: 40, qualifiedRate: '95%' } })
  mocks.detail.mockReset().mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.quota.mockReset().mockResolvedValue(quota())
  mocks.processes.mockReset().mockResolvedValue({ data: [] })
  mocks.create.mockReset().mockResolvedValue({ data: { id: 99 } })
  mocks.update.mockReset().mockResolvedValue({ data: {} })
  mocks.remove.mockReset().mockResolvedValue({ data: {} })
  mocks.confirm.mockReset().mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
describe('production reporting source and action lifecycle', () => {
  test('summary renders the real plan and 40% output completion, rather than a fabricated 100%', async () => {
    await mountPage()
    expect(wrapper.vm.summaryData[0]).toMatchObject({ plannedQuantity: 100, actualQuantity: 40, completionRate: 0.4 })
    expect(wrapper.text()).toContain('40.00%')
  })
  test('switching tasks cannot let an older successful quota overwrite the newer task', async () => {
    await mountPage(); await clickButton(wrapper, '新增报工')
    const old = deferred()
    mocks.quota.mockReturnValueOnce(old.promise).mockResolvedValueOnce(quota(20))
    await fillField(dialog(), 'taskId', 1)
    await fillField(dialog(), 'taskId', 2)
    old.resolve(quota(99)); await flushPromises()
    expect(wrapper.vm.formData).toMatchObject({ taskId: 2, completedQuantity: 20, qualifiedQuantity: 20 })
  })
  test('older quota failure cannot clear a newer valid source or display an irrelevant error', async () => {
    await mountPage(); await clickButton(wrapper, '新增报工')
    const old = deferred()
    mocks.quota.mockReturnValueOnce(old.promise).mockResolvedValueOnce(quota(20))
    await fillField(dialog(), 'taskId', 1); await fillField(dialog(), 'taskId', 2)
    old.reject(new Error('older source failed')); await flushPromises()
    expect(wrapper.vm.formSourceReady).toBe(true)
    expect(wrapper.vm.formSourceError).toBe('')
  })
  test('source failure never fabricates a full remaining quota and offers a working retry button', async () => {
    mocks.quota.mockRejectedValueOnce(new Error('额度不可用'))
    await open()
    expect(wrapper.vm.formData.completedQuantity).toBe(0)
    expect(dialog().findAll('button').find(item => item.text() === '提 交').element.disabled).toBe(true)
    await clickButton(dialog(), '重新加载报工额度')
    expect(wrapper.vm.formData.completedQuantity).toBe(10)
    expect(wrapper.vm.formSourceReady).toBe(true)
  })
  test('two native submit clicks validate and write only once while pending', async () => {
    await open()
    const pending = deferred(); mocks.create.mockReturnValueOnce(pending.promise)
    const submit = dialog().findAll('button').find(item => item.text() === '提 交')
    await submit.trigger('click'); await submit.trigger('click'); await flushPromises()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ task_id: 1, completed_quantity: 10, operator_name: '报工人' }))
    pending.resolve({ data: { id: 99 } }); await flushPromises()
    expect(wrapper.find('[data-dialog="新增生产报工"]').exists()).toBe(false)
  })
  test.each([['completedQuantity', 11], ['completedQuantity', 0], ['qualifiedQuantity', 11], ['reportDate', '2099-01-01']])('invalid %s blocks the real submit button', async (field, value) => {
    await open(); await fillField(dialog(), field, value); await clickButton(dialog(), '提 交')
    expect(mocks.create).not.toHaveBeenCalled()
  })
  test('failed write preserves data and a successful write cannot reenter when list refresh fails', async () => {
    await open(); await fillField(dialog(), 'completedQuantity', 8)
    await fillField(dialog(), 'qualifiedQuantity', 8)
    mocks.create.mockRejectedValueOnce(new Error('保存失败'))
    await clickButton(dialog(), '提 交')
    expect(dialog().get('[data-field="completedQuantity"] input').element.value).toBe('8')
    await clickButton(dialog(), '重新加载报工额度')
    expect(wrapper.vm.formSourceReady).toBe(true)
    expect(wrapper.vm.formData).toMatchObject({ taskId: 1, plannedQuantity: 100, completedQuantity: 10, qualifiedQuantity: 10 })
    await fillField(dialog(), 'completedQuantity', 8)
    await fillField(dialog(), 'qualifiedQuantity', 8)
    mocks.summary.mockRejectedValueOnce(new Error('刷新失败'))
    await clickButton(dialog(), '提 交')
    await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2))
    await flushPromises()
    await wrapper.vm.handleReportSubmit()
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-dialog="新增生产报工"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('重新加载报工')
  })
  test('editing can use the remaining quota plus the original report, without being capped to its original 10 units', async () => {
    await mountPage()
    await wrapper.vm.handleEditReport(record); await flushPromises()
    const edit = wrapper.get('[data-dialog="编辑生产报工"]')
    await fillField(edit, 'completedQuantity', 20)
    await fillField(edit, 'qualifiedQuantity', 20)
    await clickButton(edit, '提 交')
    expect(mocks.update).toHaveBeenCalledWith(9, expect.objectContaining({ completed_quantity: 20 }))
  })
  test('delete confirmation and request coalesce and dialog close is treated as cancellation', async () => {
    await mountPage()
    const pending = deferred(); mocks.confirm.mockReturnValueOnce(pending.promise)
    const first = wrapper.vm.handleDeleteReport(record)
    await wrapper.vm.handleDeleteReport(record)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    pending.reject('close'); await first
    expect(mocks.remove).not.toHaveBeenCalled()
    expect(wrapper.vm.deleting).toBe(false)
  })
  test('Element Plus tab contexts resolve to tab names and statistics retain the task filter', async () => {
    await mountPage()
    wrapper.vm.searchForm.taskId = 2
    await wrapper.vm.handleTabChange({ props: { name: 'detail' } }); await flushPromises()
    expect(wrapper.vm.activeTab).toBe('detail')
    expect(mocks.stats).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: 2 }))
    await wrapper.vm.handleTabChange({ props: { name: 'summary' } }); await flushPromises()
    expect(wrapper.vm.activeTab).toBe('summary')
  })
})
