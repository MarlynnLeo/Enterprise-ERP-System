import { reactive, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, showToast } from 'vant'
import Report from '@/views/production/Report.vue'
import Tasks from '@/views/production/Tasks.vue'
import { permission } from '@/directives/permission'
const state = vi.hoisted(() => ({ auth: null, route: null, list: vi.fn(), detail: vi.fn(), processes: vi.fn(), quota: vi.fn(), save: vi.fn(), refresh: vi.fn(), go: vi.fn() }))
const tasks = [{ id: 1, code: 'PT-1', productName: '零件甲', quantity: 100, status: 'in_progress' }, { id: 2, code: 'PT-2', productName: '零件乙', quantity: 100, status: 'in_progress' }]
vi.mock('@/api', () => ({ productionApi: { getProductionTasks: state.list, getProductionTask: state.detail,
  getTaskReportProcesses: state.processes, getTaskReportStats: state.quota, reportProductionProgress: state.save } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ go: state.go }), useRoute: () => state.route }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn() }))
vi.mock('@/composables/usePagination', () => ({ usePagination: () => ({ list: ref(tasks), payload: ref({}), total: ref(2), loading: ref(false), finished: ref(true), refreshing: ref(false), error: ref(''), onLoad: vi.fn(), onRefresh: state.refresh }) }))
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
let wrapper
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const input = async (label, value) => { await field(label).get('input,textarea').setValue(value); await flushPromises() }
const submit = () => wrapper.findAll('button').find(item => item.text() === '提交报工')
const clickSubmit = async () => { await submit().trigger('click'); await flushPromises() }
const open = async page => {
  wrapper = mount(page, { attachTo: document.body, global: { directives: { permission }, stubs: { SvgIcon: true } } }); await flushPromises()
  if (page === Tasks) { await wrapper.get('.action-btn.report').trigger('click'); await flushPromises() }
}
beforeEach(() => {
  state.route = { params: {}, query: { taskId: 1 } }
  state.auth = reactive({ permissionsLoaded: true, permissions: ['production:reports:create'],
    hasPermission(value) { return this.permissions.includes(value) }, hasChildPermission: () => false })
  state.list.mockReset().mockResolvedValue({ data: { list: tasks } })
  state.detail.mockReset().mockResolvedValue({ data: tasks[0] })
  state.processes.mockReset().mockResolvedValue({ data: [{ id: 11, processName: '加工', sequence: 1, status: 'in_progress' }] })
  state.quota.mockReset().mockResolvedValue({ data: { reportingMode: 'process', reportCount: 1, remainingQuantity: 80, reportedQuantity: 20 } })
  state.save.mockReset().mockResolvedValue({ data: { id: 99 } })
  state.refresh.mockReset().mockResolvedValue(undefined)
  state.go.mockReset(); showToast.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = '' })
describe.each([{ name: 'standalone', page: Report }, { name: 'task-list popup', page: Tasks }])('$name real Vant reporting', ({ page }) => {
  test('submits actual fields with process identity, defect quantity and current reported snapshot', async () => {
    await open(page); await input('完成数量', 10); await input('不良数量', 2)
    await clickSubmit()
    expect(state.save).toHaveBeenCalledWith(expect.objectContaining({ taskId: 1, processId: 11, expectedReportedQuantity: 20, completedQuantity: 10, defectiveQuantity: 2 }))
  })
  test('pending submit cannot double-write, switch tasks or close its form', async () => {
    await open(page); await input('完成数量', 10)
    const pending = deferred(); state.save.mockReturnValueOnce(pending.promise)
    const button = submit(); await button.trigger('click'); await button.trigger('click')
    if (page === Report) await wrapper.vm.selectTask(tasks[1])
    else await wrapper.vm.reportProgress(tasks[1])
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(state.save.mock.calls[0][0].taskId).toBe(1)
    pending.resolve({ data: { id: 99 } }); await flushPromises()
    await wrapper.vm.submitReport()
    expect(state.save).toHaveBeenCalledTimes(1)
  })
  test.each([['完成数量', '81'], ['完成数量', '-1'], ['不良数量', '11']])('invalid %s=%s is blocked before write', async (label, value) => {
    await open(page); await input('完成数量', 10); await input(label, value); await clickSubmit()
    expect(state.save).not.toHaveBeenCalled()
  })
  test('a conflict preserves values, blocks another write and exposes a real quota reload action', async () => {
    await open(page); await input('完成数量', 10)
    state.save.mockRejectedValueOnce({ response: { status: 409, data: { message: '已报工数量已变化' } } })
    await clickSubmit()
    expect(field('完成数量').get('input').element.value).toBe('10')
    expect(submit().element.disabled).toBe(true)
    const reload = wrapper.findAll('button').find(item => item.text() === '重新加载报工额度')
    expect(reload).toBeDefined()
    state.quota.mockResolvedValue({ data: { reportingMode: 'process', reportCount: 2, remainingQuantity: 70, reportedQuantity: 30 } })
    await reload.trigger('click'); await flushPromises()
    await clickSubmit()
    expect(state.save).toHaveBeenLastCalledWith(expect.objectContaining({ expectedReportedQuantity: 30 }))
  })
  test('revoked reporting permission hides submit and blocks its handler', async () => {
    await open(page); await input('完成数量', 10)
    state.auth.permissions = []; await flushPromises()
    expect(submit().isVisible()).toBe(false)
    await wrapper.vm.submitReport()
    expect(state.save).not.toHaveBeenCalled()
  })
})
