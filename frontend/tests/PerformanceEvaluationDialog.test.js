import { getExposedInstance } from './helpers/componentPublicInstance'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { ElForm, ElFormItem } from 'element-plus/es/components/form/index'
import Performance from '@/views/hr/Performance.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), score: vi.fn(), periods: vi.fn(), indicators: vi.fn(), employees: vi.fn(), create: vi.fn(), error: vi.fn(), warning: vi.fn(), success: vi.fn() }))
vi.mock('@/api/enhanced', () => ({ performanceApi: {
  getIndicators: mocks.indicators, getPeriods: mocks.periods, getEvaluations: mocks.list,
  getEvaluationById: mocks.detail, scoreEvaluation: mocks.score, createEvaluation: mocks.create
} }))
vi.mock('@/api/hr', () => ({ hrApi: { getEmployees: mocks.employees } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 77 } }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))

const slot = { template: '<div><slot name="header" /><slot /></div>' }
const button = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>' }
const table = defineComponent({ name: 'ElTable', props: ['data'], setup: () => () => h('div') })
const global = {
  components: { AppDialog, BusinessTable, ElForm, ElFormItem },
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: true, ElCard: slot, ElTabs: slot, ElTabPane: true, ElTable: table, ElTableColumn: true,
    ElPagination: true, ElDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot /><slot name="footer" /></section>' },
    ElButton: button, ElTag: slot, ElDescriptions: slot, ElDescriptionsItem: slot,
    ElForm: false, ElFormItem: false, ElRow: slot, ElCol: slot, ElSelect: true, ElOption: true,
    ElInputNumber: true, ElInput: true, ElDivider: true, ElIcon: true, ElPopconfirm: true, ElDatePicker: true, ElAlert: slot
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper, rows
const evaluation = id => ({ id, employeeName: `员工${id}`, periodName: '2026年第四季度', status: 'draft', totalScore: 0,
  items: [{ id: id * 10, indicatorName: '工作质量', weight: 100, targetValue: 100, actualValue: 95,
    selfScore: 95, managerScore: null, finalScore: null, remark: '' }] })
const dialog = () => wrapper.findAllComponents(AppDialog).find(item => ['绩效评分', '绩效评估详情'].includes(item.props('title')))
const clickButton = async text => {
  const target = dialog().findAll('button').find(item => item.text() === text)
  expect(target).toBeTruthy()
  await target.trigger('click')
  await flushPromises()
}
const open = async () => {
  wrapper = mount(Performance, { global })
  await flushPromises()
  wrapper.vm.activeTab = 'evaluations'
  await wrapper.vm.fetchData()
  await nextTick()
  await wrapper.vm.viewEval(rows[0])
  await nextTick()
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  rows = [evaluation(1), evaluation(2)]
  mocks.list.mockImplementation(async () => ({ data: { list: structuredClone(rows), total: rows.length } }))
  mocks.detail.mockImplementation(async id => ({ data: structuredClone(rows.find(row => row.id === id)) }))
  mocks.score.mockImplementation(async (id, data) => { Object.assign(rows.find(row => row.id === id), structuredClone(data)); return { data: null } })
  mocks.periods.mockResolvedValue({ data: [
    { id: 11, name: '第一期', status: 'in_progress' }, { id: 12, name: '第二期', status: 'in_progress' },
    { id: 13, name: '已完成周期', status: 'completed' }
  ] })
  mocks.indicators.mockResolvedValue({ data: { list: [
    { id: 7, code: 'QUALITY', name: '工作质量', isActive: 1, weight: 40, targetValue: 90 },
    { id: 8, code: 'OLD', name: '已停用指标', isActive: 0, weight: 60, targetValue: 80 }
  ], total: 2 } })
  mocks.employees.mockResolvedValue({ data: { list: [{ id: 101, employeeNo: 'E-101', name: '被考核员工', departmentId: 4, departmentName: '生产部' }], total: 1 } })
  mocks.create.mockResolvedValue({ data: { id: 99 } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

test('a failed new evaluation request does not reveal the previously closed record', async () => {
  await open()
  wrapper.vm.evaluationVisible = false
  const pending = deferred()
  mocks.detail.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
  const older = wrapper.vm.viewEval(rows[1])
  await wrapper.vm.viewEval({ id: 3 })
  expect(wrapper.vm.evaluationVisible).toBe(false)
  pending.resolve({ data: rows[1] })
  await older
  expect(wrapper.vm.evaluationVisible).toBe(false)
  expect(wrapper.vm.evaluationData.id).toBe(1)
})

test('uses one navigation group and scores the record displayed after navigation', async () => {
  await open()
  expect(dialog().findAll('.app-dialog__navigation')).toHaveLength(1)
  expect(dialog().text()).toContain('员工1')
  await clickButton('下一条')
  expect(dialog().text()).toContain('员工2')
  await clickButton('评分')
  expect(dialog().props('mode')).toBe('form')
  expect(dialog().find('.app-dialog__navigation').exists()).toBe(false)
  Object.assign(wrapper.vm.evaluationForm, { totalScore: 95, grade: 'A', evaluatorComment: '符合要求' })
  Object.assign(wrapper.vm.evaluationForm.items[0], { managerScore: 95, finalScore: 95 })
  await clickButton('保存评分')
  expect(mocks.score).toHaveBeenCalledExactlyOnceWith(2, expect.objectContaining({ totalScore: 95, grade: 'A', status: 'completed',
    items: [expect.objectContaining({ id: 20, finalScore: 95, managerScore: 95 })] }))
  expect(dialog().props('mode')).toBe('view')
  expect(wrapper.vm.evaluationData.status).toBe('completed')
  expect(dialog().findAll('button').some(item => item.text() === '评分')).toBe(false)
})

test('validates the overall score and grade, then rejects missing item scores', async () => {
  await open()
  await clickButton('评分')
  await clickButton('保存评分')
  expect(mocks.score).not.toHaveBeenCalled()
  expect(getExposedInstance(dialog().findComponent(ElForm)).getField('grade').validateMessage).toBe('请选择等级')
  Object.assign(wrapper.vm.evaluationForm, { totalScore: 80, grade: 'B' })
  await clickButton('保存评分')
  expect(mocks.score).not.toHaveBeenCalled()
  expect(mocks.warning).toHaveBeenCalledWith('请为每个考核指标填写 0 至 100 的最终评分')
})

test('keeps scores after a save failure and retries only once at a time', async () => {
  await open()
  await clickButton('评分')
  Object.assign(wrapper.vm.evaluationForm, { totalScore: 88, grade: 'A' })
  wrapper.vm.evaluationForm.items[0].finalScore = 88
  mocks.score.mockRejectedValueOnce(new Error('保存中断'))
  await clickButton('保存评分')
  expect(dialog().props('mode')).toBe('form')
  expect(wrapper.vm.evaluationForm.items[0].finalScore).toBe(88)
  expect(wrapper.vm.evaluationSaving).toBe(false)
  const pending = deferred()
  mocks.score.mockReturnValueOnce(pending.promise)
  const saving = wrapper.vm.saveEvaluation()
  await flushPromises()
  await wrapper.vm.saveEvaluation()
  expect(mocks.score).toHaveBeenCalledTimes(2)
  const done = vi.fn()
  wrapper.vm.closeEvaluationDialog(done)
  expect(done).not.toHaveBeenCalled()
  pending.resolve({ data: null })
  await saving
})

test('locks submission while asynchronous form validation is still pending', async () => {
  await open()
  await clickButton('评分')
  Object.assign(wrapper.vm.evaluationForm, { totalScore: 80, grade: 'B' })
  wrapper.vm.evaluationForm.items[0].finalScore = 80
  const pending = deferred()
  const validate = vi.fn().mockReturnValue(pending.promise)
  wrapper.vm.evaluationFormRef = { validate }
  const first = wrapper.vm.saveEvaluation()
  const second = wrapper.vm.saveEvaluation()
  expect(validate).toHaveBeenCalledTimes(1)
  pending.resolve(true)
  await Promise.all([first, second])
  expect(mocks.score).toHaveBeenCalledTimes(1)
})

test.each(['resolve', 'reject'])('ignores a stale detail %s after close and reopen', async settle => {
  await open()
  const old = deferred()
  mocks.detail.mockReturnValueOnce(old.promise)
  const request = wrapper.vm.viewEval(rows[0])
  wrapper.vm.evaluationVisible = false
  await wrapper.vm.viewEval(rows[1])
  old[settle](settle === 'resolve' ? { data: evaluation(1) } : new Error('旧请求失败'))
  await request
  expect(wrapper.vm.evaluationData.id).toBe(2)
  expect(wrapper.vm.evaluationLoading).toBe(false)
  expect(mocks.error).not.toHaveBeenCalled()
})

test('returns to unchanged details when cancelling and keeps completed records read only', async () => {
  await open()
  await clickButton('评分')
  wrapper.vm.evaluationForm.evaluatorComment = '尚未保存'
  await clickButton('取消评分')
  expect(dialog().props('mode')).toBe('view')
  expect(wrapper.vm.evaluationData.evaluatorComment).toBeUndefined()
  rows[1].status = 'completed'
  await wrapper.vm.viewEval(rows[1], true)
  await nextTick()
  expect(dialog().props('mode')).toBe('view')
  expect(dialog().findAll('button').some(item => item.text() === '保存评分')).toBe(false)
  expect(dialog().findAll('button').some(item => item.text() === '评分')).toBe(false)
})

const createDialog = () => wrapper.findAllComponents(AppDialog).find(item => item.props('title') === '发起员工评估')
const openCreate = async period => {
  wrapper = mount(Performance, { global })
  await flushPromises()
  await wrapper.vm.openEvalForm(period)
  await nextTick()
}
const fillCreate = async () => {
  Object.assign(wrapper.vm.newEvaluation, { periodId: 11, employeeId: 101, indicatorIds: [7] })
  await nextTick()
  wrapper.vm.newEvaluation.weights[7] = 100
}

test('starts an evaluation from the selected period with employee and indicator snapshots', async () => {
  wrapper = mount(Performance, { global })
  await flushPromises()
  wrapper.vm.activeTab = 'periods'
  await wrapper.vm.fetchData()
  await nextTick()
  wrapper.findComponent(BusinessTable).vm.setCurrentRow(wrapper.vm.tableData[1])
  await nextTick()
  await wrapper.findAll('button').find(button => button.text() === '发起评估').trigger('click')
  await flushPromises()
  expect(wrapper.vm.newEvaluation.periodId).toBe(12)
  expect(wrapper.vm.evaluationPeriods.map(row => row.id)).toEqual([11, 12])
  expect(wrapper.vm.evaluationIndicators.map(row => row.id)).toEqual([7])
  Object.assign(wrapper.vm.newEvaluation, { employeeId: 101, indicatorIds: [7] })
  await nextTick()
  wrapper.vm.newEvaluation.weights[7] = 100
  wrapper.vm.page = 3
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
    periodId: 12, employeeId: 101, employeeName: '被考核员工', departmentId: 4, evaluatorId: 77,
    items: [{ indicatorId: 7, indicatorName: '工作质量', weight: 100, targetValue: 90 }]
  })
  expect(wrapper.vm.createEvaluationVisible).toBe(false)
  expect(wrapper.vm.activeTab).toBe('evaluations')
  expect(wrapper.vm.page).toBe(1)
  expect(mocks.list).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 }))
})

test('validates required creation fields and rejects invalid indicator weights', async () => {
  await openCreate()
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).not.toHaveBeenCalled()
  const form = createDialog().findComponent(ElForm)
  expect(getExposedInstance(form).getField('periodId').validateMessage).toBe('请选择考核周期')
  expect(getExposedInstance(form).getField('employeeId').validateMessage).toBe('请选择被考核员工')
  expect(getExposedInstance(form).getField('indicatorIds').validateMessage).toBe('请至少选择一个考核指标')
  await fillCreate()
  wrapper.vm.newEvaluation.weights[7] = 101
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.warning).toHaveBeenLastCalledWith('指标权重须为0至100')
  expect(wrapper.vm.saving).toBe(false)
})

test('retains creation input after an API failure and retries using the same employee', async () => {
  await openCreate()
  await fillCreate()
  mocks.create.mockRejectedValueOnce(new Error('创建失败'))
  await wrapper.vm.createEmployeeEvaluation()
  expect(wrapper.vm.createEvaluationVisible).toBe(true)
  expect(wrapper.vm.newEvaluation).toMatchObject({ employeeId: 101, periodId: 11, indicatorIds: [7], weights: { 7: 100 } })
  expect(wrapper.vm.saving).toBe(false)
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).toHaveBeenCalledTimes(2)
  expect(wrapper.vm.createEvaluationVisible).toBe(false)
})

test('rejects a valid individual weight when the total would fail the server contract', async () => {
  await openCreate()
  await fillCreate()
  wrapper.vm.newEvaluation.weights[7] = 40
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).not.toHaveBeenCalled()
  expect(mocks.warning).toHaveBeenLastCalledWith('考核指标权重合计须为100%')
  expect(wrapper.vm.createEvaluationVisible).toBe(true)
})

test('locks evaluation creation during validation and API submission', async () => {
  await openCreate()
  await fillCreate()
  const pendingValidation = deferred()
  const pendingCreate = deferred()
  const validate = vi.fn().mockReturnValue(pendingValidation.promise)
  wrapper.vm.newEvaluationFormRef = { validate }
  mocks.create.mockReturnValue(pendingCreate.promise)
  const first = wrapper.vm.createEmployeeEvaluation()
  await wrapper.vm.createEmployeeEvaluation()
  expect(validate).toHaveBeenCalledTimes(1)
  pendingValidation.resolve(true)
  await flushPromises()
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).toHaveBeenCalledTimes(1)
  const done = vi.fn()
  createDialog().props('beforeClose')(done)
  expect(done).not.toHaveBeenCalled()
  pendingCreate.resolve({ data: { id: 99 } })
  await first
  expect(wrapper.vm.saving).toBe(false)
})

test('shows employee option failures and preserves input while retrying option loading', async () => {
  mocks.employees.mockRejectedValueOnce(new Error('无权读取员工'))
  await openCreate({ id: 12, status: 'in_progress' })
  expect(wrapper.vm.evaluationOptionsError).toBe('员工选项加载失败，请重新加载')
  expect(wrapper.vm.evaluationOptionsReady).toBe(false)
  await wrapper.vm.createEmployeeEvaluation()
  expect(mocks.create).not.toHaveBeenCalled()
  await wrapper.vm.loadEvaluationOptions()
  expect(wrapper.vm.evaluationOptionsReady).toBe(true)
  expect(wrapper.vm.newEvaluation.periodId).toBe(12)
  expect(mocks.employees).toHaveBeenLastCalledWith({ status: 'active', page: 1, pageSize: 100 })
})

test('discards old option loads after closing and reopening the create form', async () => {
  await openCreate({ id: 11, status: 'in_progress' })
  const old = deferred()
  mocks.periods.mockReturnValueOnce(old.promise)
  const first = wrapper.vm.loadEvaluationOptions()
  wrapper.vm.createEvaluationVisible = false
  await wrapper.vm.openEvalForm({ id: 12, status: 'in_progress' })
  old.resolve({ data: [{ id: 99, name: '旧周期', status: 'in_progress' }] })
  await first
  expect(wrapper.vm.newEvaluation.periodId).toBe(12)
  expect(wrapper.vm.evaluationPeriods.map(row => row.id)).toEqual([11, 12])
  expect(wrapper.vm.evaluationOptionsLoading).toBe(false)
})

test('loads enabled indicators beyond the first option page', async () => {
  mocks.indicators.mockImplementation(async query => ({ data: {
    list: query.page === 2 ? [{ id: 101, name: '第二页指标', isActive: 1, weight: 20 }]
      : Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: `指标${index + 1}`, isActive: 1, weight: 20 })),
    total: 101
  } }))
  await openCreate()
  expect(wrapper.vm.evaluationIndicators).toHaveLength(101)
  expect(wrapper.vm.evaluationIndicators.at(-1).id).toBe(101)
  expect(mocks.indicators).toHaveBeenCalledWith({ page: 2, pageSize: 100 })
})

test('keeps the selected employee during remote search and ignores older search responses', async () => {
  await openCreate()
  wrapper.vm.newEvaluation.employeeId = 101
  const old = deferred()
  mocks.employees.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { list: [{ id: 202, name: '新搜索员工' }], total: 1 } })
  const first = wrapper.vm.searchEvaluationEmployees('旧关键词')
  await wrapper.vm.searchEvaluationEmployees('新关键词')
  old.resolve({ data: { list: [{ id: 999, name: '旧搜索员工' }], total: 1 } })
  await first
  expect(wrapper.vm.evaluationEmployees.map(row => row.id)).toEqual([101, 202])
  expect(wrapper.vm.newEvaluation.employeeId).toBe(101)
  expect(wrapper.vm.employeesLoading).toBe(false)
})
