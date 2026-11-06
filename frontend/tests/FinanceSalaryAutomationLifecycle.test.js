import { reactive } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Salary from '@/views/hr/Salary.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import Automation from '@/views/finance/settings/AutomationTab.vue'
import ExchangeRates from '@/views/finance/settings/ExchangeRates.vue'
import BudgetAI from '@/views/finance/budget/BudgetAI.vue'
import BudgetEdit from '@/views/finance/budget/BudgetEdit.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return {
    hr: methods(['getSalaryRecords', 'calculateSalary', 'confirmSalary', 'batchConfirmSalary', 'exportSalary']),
    finance: {
      automation: methods(['getTaskStatus', 'startScheduledTasks', 'stopScheduledTasks', 'getFailedJobs', 'getHistory', 'retryFailedJobs', 'resolveFailedJob', 'executeDepreciation', 'executeProductionCost', 'getFinanceYearEndStatus', 'executeFinanceYearEnd']),
      budgets: methods(['getList', 'getDetail', 'create', 'update', 'getAiUsageStats', 'getAiRecommendation', 'createFromAi', 'getAiAnomalies', 'getAiOptimization', 'getAiYearComparison', 'getAiComprehensiveReport']),
      accounts: methods(['getList']),
      integration: methods(['generateAPInvoiceFromPurchaseReceipt', 'generateARInvoiceFromSalesOutbound', 'generateAPInvoiceFromPurchaseOrder', 'generateARInvoiceFromSalesOrder']),
    },
    inventory: methods(['getYearEndStatus', 'previewYearEnd', 'executeYearEnd', 'freezeYearEnd']),
    production: methods(['getProductionTasks']), rates: methods(['getList', 'create', 'delete']),
    message: methods(['success', 'error', 'warning', 'info']), box: methods(['confirm']),
    permissions: ['*'], route: null, push: vi.fn(),
  }
})
vi.mock('@/api/hr', () => ({ hrApi: state.hr }))
vi.mock('@/api/finance', () => ({ financeApi: state.finance }))
vi.mock('@/api/inventory', () => ({ inventoryApi: state.inventory }))
vi.mock('@/api/production', () => ({ productionApi: state.production }))
vi.mock('@/api/enhanced', () => ({ exchangeRateApi: state.rates }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: code => state.permissions.includes('*') || state.permissions.includes(code) }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [] }))
vi.mock('@/utils/echartsCore', () => ({ echarts: { getInstanceByDom: () => null, init: () => ({ setOption() {}, dispose() {}, resize() {} }) } }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ push: state.push, back: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: state.box }))

let wrapper
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const reset = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: {} })
  else if (value && typeof value === 'object') reset(value)
})
const salary = () => ({ id: 11, employeeNo: 'EMP-11', employeeName: '财务员工', status: 'draft', netSalary: 6000 })
beforeEach(() => {
  reset(state)
  state.permissions = ['*']
  state.route = reactive({ name: 'budget-create', query: {}, params: {} })
  state.push.mockResolvedValue(undefined)
  state.box.confirm.mockResolvedValue('confirm')
  state.hr.getSalaryRecords.mockImplementation(async () => ({ data: [salary()] }))
  state.finance.automation.getTaskStatus.mockResolvedValue({ data: { monthlyDepreciation: { running: true } } })
  state.finance.automation.getFailedJobs.mockResolvedValue({ data: { list: [], total: 0 } })
  state.finance.automation.getHistory.mockResolvedValue({ data: { items: [] } })
  state.finance.automation.getFinanceYearEndStatus.mockImplementation(async year => ({ data: { year, allPeriodsClosed: true, isTransferred: false, netProfit: '120.50' } }))
  state.inventory.getYearEndStatus.mockImplementation(async year => ({ data: { year, hasRecords: true, isFrozen: false } }))
  state.inventory.previewYearEnd.mockResolvedValue({ data: { canExecute: true } })
  state.rates.getList.mockResolvedValue({ data: { list: [{ id: 1, fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.1, effectiveDate: '2026-09-01' }], total: 51 } })
  state.finance.budgets.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  state.finance.budgets.getAiRecommendation.mockResolvedValue({ data: { recommendations: [{ accountCode: '6602', accountName: '办公费', recommendedBudget: 1200 }] } })
  state.finance.budgets.createFromAi.mockResolvedValue({ data: { id: 31, budgetNo: 'BG-AI-31' } })
  state.finance.accounts.getList.mockResolvedValue({ data: [{ id: 3, accountCode: '6602', accountName: '办公费' }] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia()], components: { BusinessTable }, stubs: financeStubs, directives: financeDirectives } })
  await flushPromises(); return wrapper
}
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const clickMatching = async label => { const found = wrapper.findAll('button').find(item => item.text().includes(label)); expect(found).toBeDefined(); await found.trigger('click'); await flushPromises() }

describe('工资核算与确认', () => {
  test('单条确认不能连点重复计提，并刷新审核人和时间', async () => {
    const pending = deferred(); state.hr.confirmSalary.mockReturnValueOnce(pending.promise)
    await open(Salary)
    await wrapper.get('[data-column="工号"] span').trigger('click'); await flushPromises()
    const confirm = button(wrapper, '确认'); expect(confirm).toBeDefined()
    await confirm.trigger('click'); await confirm.trigger('click'); await flushPromises()
    expect(state.hr.confirmSalary).toHaveBeenCalledExactlyOnceWith(11)
    state.hr.getSalaryRecords.mockResolvedValue({ data: [{ ...salary(), status: 'approved', approvedByName: '财务主管', approvedAt: '2026-10-24 12:00:00' }] })
    pending.resolve({ data: {} }); await flushPromises()
    expect(wrapper.text()).toContain('财务主管')
    expect(wrapper.text()).toContain('2026-10-24 12:00:00')
    expect(wrapper.text()).toContain('已确认')
  })
  test('确认失败保留草稿可重试，成功后读取失败清除旧操作状态', async () => {
    state.hr.confirmSalary.mockRejectedValueOnce(new Error('期间已关闭'))
    await open(Salary); await wrapper.get('[data-column="工号"] span').trigger('click'); await flushPromises()
    await clickButton(wrapper, '确认')
    expect(button(wrapper, '确认').element.disabled).toBe(false)
    state.hr.getSalaryRecords.mockRejectedValueOnce(new Error('网络异常'))
    await clickButton(wrapper, '确认')
    expect(button(wrapper, '确认')).toBeUndefined()
    expect(state.hr.confirmSalary).toHaveBeenCalledTimes(2)
    expect(button(wrapper, '全部确认').element.disabled).toBe(true)
  })
  test.each([['一键自动核算', 'calculateSalary'], ['全部确认', 'batchConfirmSalary']])('%s 从确认框起锁，冻结月份并静默取消', async (label, method) => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    await open(Salary)
    await clickMatching(label); await clickMatching(label)
    expect(state.box.confirm).toHaveBeenCalledOnce()
    expect(wrapper.get('[data-field="计薪月份"] input').element.disabled).toBe(true)
    confirmation.reject('close'); await flushPromises()
    expect(state.hr[method]).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
    await clickMatching(label)
    expect(state.hr[method]).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^\d{4}-\d{2}$/))
  })
  test('跨月较晚响应不能覆盖当前月工资', async () => {
    const previous = deferred(); state.hr.getSalaryRecords.mockReturnValueOnce(previous.promise)
    await open(Salary)
    state.hr.getSalaryRecords.mockResolvedValue({ data: [{ ...salary(), employeeNo: 'CURRENT-09' }] })
    await fillField(wrapper, '计薪月份', '2026-09'); await clickButton(wrapper, '查询')
    previous.resolve({ data: [{ ...salary(), employeeNo: 'STALE-08' }] }); await flushPromises()
    expect(wrapper.text()).toContain('CURRENT-09')
    expect(wrapper.text()).not.toContain('STALE-08')
  })
  test('批量确认部分成功后失败会刷新实际状态并提示核对已确认项目', async () => {
    const first = salary(), second = { ...salary(), id: 12, employeeNo: 'EMP-12' }
    state.hr.getSalaryRecords
      .mockResolvedValueOnce({ data: [first, second] })
      .mockResolvedValueOnce({ data: [{ ...first, status: 'approved', approvedByName: '财务主管' }, second] })
    state.hr.batchConfirmSalary.mockRejectedValueOnce(new Error('应发工资为0，不能生成计提凭证'))
    await open(Salary)
    await clickButton(wrapper, '全部确认')
    expect(state.hr.batchConfirmSalary).toHaveBeenCalledOnce()
    expect(state.hr.getSalaryRecords).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.tableData.map(row => [row.id, row.status])).toEqual([[11, 'approved'], [12, 'draft']])
    expect(state.message.error).toHaveBeenCalledWith(expect.stringContaining('批量确认未全部完成'))
    expect(state.message.error).toHaveBeenCalledWith(expect.stringContaining('核对已确认项目'))
    expect(state.message.success).not.toHaveBeenCalled()
    expect(wrapper.vm.confirmLoading).toBe(false)
  })
  test('批量确认失败后刷新也失败时清除过期操作状态并保留核对提醒', async () => {
    state.hr.getSalaryRecords
      .mockResolvedValueOnce({ data: [salary()] })
      .mockRejectedValueOnce(new Error('列表读取失败'))
    state.hr.batchConfirmSalary.mockRejectedValueOnce(new Error('期间已关闭'))
    await open(Salary)
    await clickButton(wrapper, '全部确认')
    expect(wrapper.vm.tableData).toEqual([])
    expect(button(wrapper, '全部确认').element.disabled).toBe(true)
    expect(state.message.error).toHaveBeenCalledWith(expect.stringContaining('核对已确认项目'))
    expect(wrapper.vm.confirmLoading).toBe(false)
  })
})

describe('自动化任务与年度操作', () => {
  test('只有自动化执行权限时不显示需要价权的折旧和成本操作', async () => {
    state.permissions = ['finance:automation:execute']
    await open(Automation)
    expect(button(wrapper, '执行')).toBeUndefined()
    expect(button(wrapper, '生成成本分录')).toBeUndefined()
    expect(button(wrapper, '启动全部')).toBeDefined()
  })
  test.each(['finance:cost:update', 'inventory:value:update'])('自动化执行与 %s 组合允许折旧', async pricePermission => {
    state.permissions = ['finance:automation:execute', pricePermission]
    await open(Automation)
    expect(button(wrapper, '执行')).toBeDefined()
    await fillField(wrapper, '月份', '2026-09'); await clickButton(wrapper, '执行')
    expect(state.finance.automation.executeDepreciation).toHaveBeenCalledExactlyOnceWith('2026-09')
  })
  test('停止任务确认期间互斥，取消不执行且恢复按钮', async () => {
    const pending = deferred(); state.box.confirm.mockReturnValueOnce(pending.promise)
    await open(Automation)
    await clickButton(wrapper, '停止全部'); await clickButton(wrapper, '停止全部'); await clickButton(wrapper, '启动全部')
    expect(state.box.confirm).toHaveBeenCalledOnce()
    expect(state.finance.automation.startScheduledTasks).not.toHaveBeenCalled()
    pending.reject('close'); await flushPromises()
    expect(state.finance.automation.stopScheduledTasks).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
    expect(button(wrapper, '启动全部').element.disabled).toBe(false)
  })
  test('折旧成功支持数据库decimal字符串并只记录一次正确金额', async () => {
    state.finance.automation.executeDepreciation.mockResolvedValue({ data: { assetCount: 2, totalDepreciation: '123.45' } })
    await open(Automation)
    await fillField(wrapper, '月份', '2026-09')
    const pending = deferred(); state.box.confirm.mockReturnValueOnce(pending.promise)
    await clickButton(wrapper, '执行'); await clickButton(wrapper, '执行')
    pending.resolve('confirm'); await flushPromises()
    expect(state.finance.automation.executeDepreciation).toHaveBeenCalledExactlyOnceWith('2026-09')
    expect(wrapper.text()).toContain('123.45')
    expect(state.message.error).not.toHaveBeenCalled()
  })
  test('财务年度状态按当前年度隔离，不能用晚到的旧年度状态结转', async () => {
    const previous = deferred(); state.finance.automation.getFinanceYearEndStatus.mockReturnValueOnce(previous.promise)
    await open(Automation)
    const selects = wrapper.findAll('[data-field="会计年度"] select')
    await selects[0].setValue('2025'); await flushPromises()
    await selects[0].setValue('2026'); await flushPromises()
    previous.resolve({ data: { year: 2025, allPeriodsClosed: false, isTransferred: true } }); await flushPromises()
    expect(button(wrapper, '执行年度结转').element.disabled).toBe(false)
    await clickButton(wrapper, '执行年度结转')
    expect(state.finance.automation.executeFinanceYearEnd).toHaveBeenCalledExactlyOnceWith(2026)
  })
  test('年度状态读取失败禁止执行，重新选择年度可以重试', async () => {
    state.finance.automation.getFinanceYearEndStatus.mockRejectedValueOnce(new Error('暂时离线'))
    await open(Automation)
    const year = wrapper.findAll('[data-field="会计年度"] select')[0]
    await year.setValue('2026'); await flushPromises()
    expect(button(wrapper, '执行年度结转').element.disabled).toBe(true)
    await year.setValue('2025'); await flushPromises()
    expect(button(wrapper, '执行年度结转').element.disabled).toBe(false)
  })
  test('库存冻结必须有当前年度结存记录，确认期间不重复', async () => {
    await open(Automation)
    const year = wrapper.findAll('[data-field="会计年度"] select')[1]
    expect(button(wrapper, '冻结').element.disabled).toBe(true)
    await year.setValue('2025'); await flushPromises()
    const pending = deferred(); state.box.confirm.mockReturnValueOnce(pending.promise)
    await clickButton(wrapper, '冻结'); await clickButton(wrapper, '冻结')
    expect(state.box.confirm).toHaveBeenCalledOnce()
    state.inventory.getYearEndStatus.mockResolvedValue({ data: { year: 2025, hasRecords: true, isFrozen: true } })
    pending.resolve('confirm'); await flushPromises()
    expect(state.inventory.freezeYearEnd).toHaveBeenCalledExactlyOnceWith({ year: 2025 })
    expect(button(wrapper, '冻结').element.disabled).toBe(true)
  })
})

describe('汇率表单', () => {
  test.each([-1, 0, Infinity])('阻止无效汇率 %s 保存', async rate => {
    await open(ExchangeRates); await clickButton(wrapper, '新增汇率')
    const dialog = wrapper.get('[data-dialog="新增汇率"]')
    await fillField(dialog, '汇率', rate); await fillField(dialog, '生效日期', '2026-10-24')
    await clickButton(dialog, '保存')
    expect(state.rates.create).not.toHaveBeenCalled()
  })
  test('汇率保存防重、失败保留表单、重试完成后刷新且分页大小一致', async () => {
    await open(ExchangeRates); await clickButton(wrapper, '新增汇率')
    expect(state.rates.getList).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 50 })
    const dialog = wrapper.get('[data-dialog="新增汇率"]')
    await fillField(dialog, '汇率', '7.12'); await fillField(dialog, '生效日期', '2026-10-24')
    const pending = deferred(); state.rates.create.mockReturnValueOnce(pending.promise)
    await clickButton(dialog, '保存'); await clickButton(dialog, '保存')
    expect(state.rates.create).toHaveBeenCalledOnce()
    expect(button(dialog, '取消').element.disabled).toBe(true)
    pending.reject(new Error('当日已存在')); await flushPromises()
    expect(dialog.get('[data-field="汇率"] input').element.value).toBe('7.12')
    await clickButton(dialog, '保存')
    expect(state.rates.create).toHaveBeenLastCalledWith({ fromCurrency: 'USD', toCurrency: 'CNY', rate: 7.12, effectiveDate: '2026-10-24' })
    expect(wrapper.find('[data-dialog="新增汇率"]').exists()).toBe(false)
  })
})

describe('预算创建完整性', () => {
  test('AI推荐换年立即清空旧建议，迟到的失败不干扰新年度', async () => {
    await open(BudgetAI); await clickMatching('生成预算建议')
    expect(wrapper.text()).toContain('办公费')
    const previous = deferred(); state.finance.budgets.getAiRecommendation.mockReturnValueOnce(previous.promise)
    await clickMatching('生成预算建议')
    await fillField(wrapper, '目标年度', '2028'); await flushPromises()
    expect(wrapper.text()).not.toContain('办公费')
    previous.reject(new Error('旧年度失败')); await flushPromises()
    expect(state.message.error).not.toHaveBeenCalled()
    await clickMatching('生成预算建议')
    expect(state.finance.budgets.getAiRecommendation).toHaveBeenLastCalledWith({ year: '2028' }, expect.any(Object))
    expect(wrapper.text()).toContain('办公费')
  })
  test.each([
    ['AI 异常检测', 'getAiAnomalies', 0], ['AI 优化分析', 'getAiOptimization', 1], ['一键生成综合报告', 'getAiComprehensiveReport', 2],
  ])('%s换预算丢弃旧响应并可再次查询', async (label, method, index) => {
    state.finance.budgets.getList.mockResolvedValue({ data: { list: [{ id: 1, budgetName: '预算甲' }, { id: 2, budgetName: '预算乙' }], total: 2 } })
    await open(BudgetAI)
    await clickButton(wrapper, ['异常检测', '优化建议', '综合报告'][index])
    const select = wrapper.get('[data-field="选择预算"] select')
    expect(select.text()).toContain('预算乙')
    const previous = deferred(); state.finance.budgets[method].mockReturnValueOnce(previous.promise)
    await select.setValue('1'); await flushPromises(); await clickMatching(label)
    await select.setValue('2'); await flushPromises(); await clickMatching(label)
    const messages = state.message.success.mock.calls.length
    previous.resolve({ data: {} }); await flushPromises()
    expect(state.message.success).toHaveBeenCalledTimes(messages)
    expect(state.finance.budgets[method]).toHaveBeenCalledTimes(2)
    expect(state.finance.budgets[method]).toHaveBeenLastCalledWith(2, expect.any(Object))
  })
  test('AI年度对比切年清旧结果，旧失败不覆盖新查询状态', async () => {
    await open(BudgetAI)
    await clickButton(wrapper, '年度对比')
    const previous = deferred(); state.finance.budgets.getAiYearComparison.mockReturnValueOnce(previous.promise)
    await clickMatching('AI 对比分析')
    await wrapper.get('input[placeholder="第二年"]').setValue('2028'); await flushPromises()
    await clickMatching('AI 对比分析')
    previous.reject(new Error('旧查询失败')); await flushPromises()
    expect(state.message.error).not.toHaveBeenCalled()
    expect(state.finance.budgets.getAiYearComparison).toHaveBeenLastCalledWith({ year1: expect.any(String), year2: '2028' }, expect.any(Object))
  })
  test('AI建议创建预算确认期间冻结来源，成功后清空选择防止重复创建', async () => {
    await open(BudgetAI); await clickMatching('生成预算建议')
    const checkbox = wrapper.get('[data-column="selection"] input')
    await checkbox.setValue(true); await flushPromises()
    const create = wrapper.findAll('button').find(item => item.text().includes('一键生成预算'))
    const pending = deferred(); state.box.confirm.mockReturnValueOnce(pending.promise).mockRejectedValueOnce('cancel')
    await create.trigger('click'); await create.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    pending.resolve('confirm'); await flushPromises()
    expect(state.finance.budgets.createFromAi).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ recommendations: [{ accountCode: '6602', accountName: '办公费', recommendedBudget: 1200, confidence: undefined }] }), expect.any(Object))
    expect(create.element.disabled).toBe(true)
    expect(checkbox.element.checked).toBe(false)
  })
  test('新预算保存成功但导航失败，不能再次创建，并提供返回已保存预算入口', async () => {
    state.push.mockRejectedValueOnce(new Error('导航失败'))
    await open(BudgetEdit)
    await fillField(wrapper, 'budgetName', '测试预算'); await fillField(wrapper, 'startDate', '2026-01-01'); await fillField(wrapper, 'endDate', '2026-12-31')
    await clickButton(wrapper, '添加明细')
    const account = wrapper.get('[data-column="会计科目"] select'); await account.setValue('3')
    await wrapper.get('[data-column="预算金额"] input').setValue('1200')
    await clickButton(wrapper, '保存')
    expect(state.finance.budgets.create).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('预算已保存')
    expect(button(wrapper, '保存').element.disabled).toBe(true)
    await clickButton(wrapper, '保存'); expect(state.finance.budgets.create).toHaveBeenCalledOnce()
    await clickButton(wrapper, '查看已保存预算')
    expect(state.push).toHaveBeenLastCalledWith('/finance/budget/list')
  })
})
