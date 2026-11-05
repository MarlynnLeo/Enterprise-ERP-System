import { getExposedInstance } from './helpers/componentPublicInstance'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import ProductionBoard from '@/views/public/ProductionBoard.vue'
import { financeStubs, financeDirectives, clickButton } from './helpers/financeFormHarness'
const mocks = vi.hoisted(() => ({ read: vi.fn(), success: vi.fn(), error: vi.fn(), info: vi.fn() }))
vi.mock('@/api/production', () => ({ productionApi: { getPublicProductionBoard: mocks.read } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
const data = (id = 1) => ({ data: { updatedAt: '2026-10-25T02:00:00Z', flowStats: { plans: { inProgress: 2 }, tasks: { inProgress: 3 } },
  recentPlans: [{ id, code: `PP-${id}`, status: 'in_progress' }], inspectionStats: { passed: 1, total: 5, decided: 2, passRate: 50 } } })
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const Slider = { props: ['modelValue'], emits: ['update:modelValue'], template: '<input type="number" :value="modelValue" @input="$emit(\'update:modelValue\', Number($event.target.value))"/>' }
let wrapper
const open = async (nativeTable = false) => {
  wrapper = mount(ProductionBoard, { global: { directives: financeDirectives, components: { ElTable, ElTableColumn }, stubs: {
    ...financeStubs, ElSlider: Slider, ElCheckboxGroup: { template: '<div><slot/></div>' }, ElCheckbox: true, ElSwitch: true,
    ...(nativeTable ? { ElTable: false, ElTableColumn: false, ElCheckbox: false } : {}),
  } } })
  await flushPromises()
}
beforeEach(() => {
  localStorage.removeItem('production_board_config')
  mocks.read.mockReset().mockResolvedValue(data())
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.useRealTimers(); localStorage.removeItem('production_board_config') })
describe('production board fetch and settings lifecycle', () => {
  test('recent plans support multiple checks and select all, and a refreshed result clears the previous checks', async () => {
    mocks.read.mockResolvedValueOnce({ data: { ...data().data, recentPlans: [data().data.recentPlans[0], data(2).data.recentPlans[0]] } })
    await open(true)
    const table = wrapper.getComponent(ElTable)
    const checks = () => table.findAll('.el-table__body-wrapper input[type="checkbox"]')
    await checks()[0].setValue(true)
    await checks()[1].setValue(true)
    expect(getExposedInstance(table).getSelectionRows().map(plan => plan.id)).toEqual([1, 2])
    await table.get('.el-table__header-wrapper input[type="checkbox"]').setValue(false)
    await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows()).toEqual([]))
    await table.get('.el-table__header-wrapper input[type="checkbox"]').setValue(true)
    await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows().map(plan => plan.id)).toEqual([1, 2]))
    await clickButton(wrapper, '刷新看板')
    await vi.waitFor(() => expect(getExposedInstance(table).getSelectionRows()).toEqual([]))
    expect(checks()).toHaveLength(1)
    expect(table.text()).toContain('PP-1')
    expect(wrapper.vm.getStepCount('in_progress')).toBe(5)
  })
  test('first-load failure shows a retry and does not pretend production metrics are zero', async () => {
    mocks.read.mockRejectedValueOnce(new Error('offline'))
    await open()
    expect(wrapper.find('.board-content').exists()).toBe(false)
    expect(wrapper.text()).toContain('看板加载失败')
    await clickButton(wrapper, '重新加载看板')
    expect(wrapper.find('.board-content').exists()).toBe(true)
    expect(wrapper.vm.getStepCount('in_progress')).toBe(5)
    expect(wrapper.text()).toContain('1/2 已判定')
  })
  test('refresh failure labels the retained result and keeps its last successful timestamp', async () => {
    await open()
    const timestamp = wrapper.vm.updateTime
    mocks.read.mockRejectedValueOnce(new Error('offline'))
    await clickButton(wrapper, '刷新看板')
    expect(wrapper.vm.boardData.recentPlans[0].id).toBe(1)
    expect(wrapper.vm.updateTime).toBe(timestamp)
    expect(wrapper.text()).toContain('当前显示上次成功加载的数据')
  })
  test('settings reopen from saved values after cancellation and save the new limit while a prior read is pending', async () => {
    await open()
    await wrapper.get('button[title="看板设置"]').trigger('click')
    const settings = () => wrapper.get('[data-dialog="看板设置"]')
    await settings().get('.limit-setting input').setValue('20')
    await clickButton(settings(), '取消')
    await wrapper.get('button[title="看板设置"]').trigger('click')
    expect(settings().get('.limit-setting input').element.value).toBe('12')
    const stale = deferred()
    mocks.read.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(data(2))
    const refreshing = wrapper.vm.fetchBoardData()
    await settings().get('.limit-setting input').setValue('20')
    await clickButton(settings(), '保存设置')
    expect(mocks.read).toHaveBeenLastCalledWith({ limit: 20 })
    stale.resolve(data(99)); await refreshing; await flushPromises()
    expect(wrapper.vm.boardData.recentPlans[0].id).toBe(2)
  })
  test('same-limit refresh calls coalesce and late completions cannot update an unmounted board', async () => {
    const pending = deferred(); mocks.read.mockReturnValueOnce(pending.promise)
    await open()
    const duplicate = wrapper.vm.fetchBoardData()
    expect(mocks.read).toHaveBeenCalledTimes(1)
    wrapper.unmount()
    pending.resolve(data()); await duplicate
    expect(mocks.read).toHaveBeenCalledTimes(1)
  })
  test('unmount clears polling and a delayed auto-scroll restart', async () => {
    vi.useFakeTimers()
    localStorage.setItem('production_board_config', JSON.stringify({ autoScroll: true }))
    await open()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    wrapper.unmount()
    await vi.runOnlyPendingTimersAsync()
    expect(vi.getTimerCount()).toBe(0)
    expect(mocks.read).toHaveBeenCalledTimes(1)
  })
})
