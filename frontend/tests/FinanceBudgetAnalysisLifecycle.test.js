import { defineComponent, reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BudgetExecution from '@/views/finance/budget/BudgetExecution.vue'
import BudgetAnalysis from '@/views/finance/budget/BudgetAnalysis.vue'
import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { clickButton, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  getList: vi.fn(), getAnalysis: vi.fn(), getExecutionAnalysis: vi.fn(), route: null, back: vi.fn(),
  message: { error: vi.fn() },
  chart: vi.fn(function () { return { destroy: vi.fn() } }),
}))
vi.mock('@/api/finance', () => ({ financeApi: { budgets: {
  getList: mocks.getList, getAnalysis: mocks.getAnalysis, getExecutionAnalysis: mocks.getExecutionAnalysis,
} } }))
vi.mock('vue-router', () => ({ useRoute: () => mocks.route, useRouter: () => ({ back: mocks.back }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('@/utils/chartCore', () => ({ default: mocks.chart }))

const Progress = defineComponent({
  props: ['percentage', 'format', 'color', 'status'],
  template: '<div data-progress><slot>{{ format ? format(percentage) : percentage }}</slot></div>',
})
const pending = () => { let resolve, reject; const promise = new Promise((done, fail) => { resolve = done; reject = fail }); return { promise, resolve, reject } }
const options = (count, offset = 0) => Array.from({ length: count }, (_, index) => ({ id: index + offset + 1, budgetName: `预算${index + offset + 1}` }))
const execution = (id, amount = 100) => ({ data: {
  budget: { id, budgetName: `预算${id}` },
  summary: { totalBudget: String(amount), totalActual: '25', totalVariance: String(amount - 25), totalExecutionRate: String(2500 / amount) },
  details: [{ accountName: `科目${id}`, budgetAmount: String(amount), actualAmount: '25', variance: String(amount - 25), executionRate: String(2500 / amount), status: 'normal' }],
} })
const analysis = (id, amount = 100) => ({ data: {
  budget: { id, budgetName: `预算${id}` },
  totalBudgetAmount: String(amount), totalUsedAmount: '25', totalRemainingAmount: String(amount - 25), overallExecutionRate: String(2500 / amount),
  details: [{ accountName: `科目${id}`, budgetAmount: String(amount), usedAmount: '25', remainingAmount: String(amount - 25), executionRate: String(2500 / amount) }],
  statistics: { overBudget: 0, nearBudget: 0, normalBudget: 1 },
} })

let wrapper
const open = async (component) => {
  wrapper = mount(component, { attachTo: document.body, global: {
    components: { FinanceQueryCard, EmptyState },
    directives: financeDirectives,
    stubs: {
      ...financeStubs, FinanceQueryCard: false, EmptyState: false,
      ElProgress: Progress,
      ElEmpty: { props: ['description'], template: '<section data-empty>{{ description }}<slot/></section>' },
      ElAlert: { props: ['title'], template: '<section role="alert">{{ title }}<slot/></section>' },
      ElStatistic: { props: ['title', 'value'], template: '<div data-statistic>{{ title }}:{{ value }}</div>' },
      ElForm: { template: '<form @submit.prevent><slot/></form>' },
    },
  } })
  await flushPromises()
}
const queryButton = () => wrapper.findAll('button').find(item => item.text().trim() === '查询')
const headerButton = label => wrapper.findAll('button').find(item => item.text().trim() === label)
beforeEach(() => {
  mocks.route = reactive({ params: { id: '1' } })
  mocks.getList.mockReset().mockResolvedValue({ data: { list: options(2), total: 2, pageSize: 100 } })
  mocks.getAnalysis.mockReset().mockImplementation(async id => execution(id))
  mocks.getExecutionAnalysis.mockReset().mockImplementation(async id => analysis(id))
  mocks.message.error.mockReset(); mocks.back.mockReset(); mocks.chart.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.restoreAllMocks() })

describe('预算执行查询、选择与分页闭环', () => {
  test('逐页加载超过100条预算，最后一条可以实际选择并查询', async () => {
    mocks.route.params.id = undefined
    mocks.getList.mockImplementation(async ({ page }) => ({ data: { list: page === 1 ? options(100) : options(2, 100), total: 102, pageSize: 100 } }))
    await open(BudgetExecution)
    expect(mocks.getList.mock.calls.map(([params]) => params)).toEqual([{ page: 1, pageSize: 100 }, { page: 2, pageSize: 100 }])
    expect(wrapper.findAll('select option')).toHaveLength(103)
    await wrapper.get('select').setValue('102')
    expect(wrapper.find('.analysis-body').exists()).toBe(false)
    await clickButton(wrapper, '查询')
    expect(mocks.getAnalysis).toHaveBeenLastCalledWith(102)
    expect(wrapper.get('.analysis-body').text()).toContain('预算102')
  })

  test('服务端下调每页数量后按真实pageSize继续读取，不提前截断', async () => {
    mocks.getList.mockImplementation(async ({ page }) => ({ data: { list: page === 3 ? options(1, 40) : options(20, (page - 1) * 20), total: 41, pageSize: 20 } }))
    await open(BudgetExecution)
    expect(mocks.getList.mock.calls.map(([params]) => params)).toEqual([{ page: 1, pageSize: 100 }, { page: 2, pageSize: 20 }, { page: 3, pageSize: 20 }])
    expect(wrapper.findAll('select option')).toHaveLength(42)
  })

  test('中途分页失败明确提示未加载完整，可点击重新加载恢复', async () => {
    mocks.getList.mockResolvedValueOnce({ data: { list: options(100), total: 102, pageSize: 100 } }).mockRejectedValueOnce(new Error('第二页断线'))
    await open(BudgetExecution)
    expect(wrapper.text()).toContain('预算列表未完整加载')
    await clickButton(wrapper, '重新加载预算')
    expect(wrapper.text()).not.toContain('预算列表未完整加载')
    expect(wrapper.findAll('select option')).toHaveLength(3)
  })

  test('后端重复返回同一页会停止并提示失败，不把截断列表当完整', async () => {
    mocks.getList.mockResolvedValue({ data: { list: options(100), total: 102, pageSize: 100 } })
    await open(BudgetExecution)
    expect(mocks.getList).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('预算列表未完整加载')
  })

  test('慢列表返回前重置，默认选择不会覆盖用户重置', async () => {
    mocks.route.params.id = undefined
    const list = pending(); mocks.getList.mockReturnValueOnce(list.promise)
    await open(BudgetExecution)
    await clickButton(wrapper, '重置')
    list.resolve({ data: { list: options(2), total: 2, pageSize: 100 } }); await flushPromises()
    expect(wrapper.get('select').element.value).toBe('')
    expect(mocks.getAnalysis).not.toHaveBeenCalled()
  })

  test('A慢B快时切换即清旧结果，晚到A不能覆盖B', async () => {
    const first = pending(), second = pending()
    mocks.getAnalysis.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await open(BudgetExecution)
    expect(queryButton().element.disabled).toBe(true)
    await wrapper.get('select').setValue('2')
    expect(queryButton().element.disabled).toBe(false)
    await clickButton(wrapper, '查询')
    second.resolve(execution(2, 200)); await flushPromises()
    first.resolve(execution(1, 100)); await flushPromises()
    expect(wrapper.findAll('.stat-value').map(item => item.text())).toEqual(['¥200.00', '¥25.00', '¥175.00'])
    expect(wrapper.vm.analysisData.budget.id).toBe(2)
    expect(mocks.chart).toHaveBeenCalledOnce()
  })

  test('真实查询按钮锁住重复请求，失败清旧图表与结果，重试后恢复', async () => {
    await open(BudgetExecution)
    const destroy = mocks.chart.mock.results[0].value.destroy
    const request = pending(); mocks.getAnalysis.mockReturnValueOnce(request.promise)
    await clickButton(wrapper, '查询')
    expect(queryButton().element.disabled).toBe(true)
    await clickButton(wrapper, '查询'); await wrapper.vm.fetchAnalysis()
    expect(mocks.getAnalysis).toHaveBeenCalledTimes(2)
    expect(destroy).toHaveBeenCalledOnce()
    expect(wrapper.find('.analysis-body').exists()).toBe(false)
    request.reject(new Error('查询断线')); await flushPromises()
    expect(wrapper.text()).toContain('获取预算执行分析失败')
    await clickButton(wrapper, '重试')
    expect(mocks.getAnalysis).toHaveBeenCalledTimes(3)
    expect(wrapper.find('.analysis-body').exists()).toBe(true)
    expect(queryButton().element.disabled).toBe(false)
  })

  test('85%执行率的进度预警与服务端行状态一致，数字字符串可以渲染', async () => {
    const response = execution(1)
    response.data.summary.totalExecutionRate = '85'
    response.data.details[0].executionRate = '85'
    response.data.details[0].status = 'warning'
    mocks.getAnalysis.mockResolvedValueOnce(response)
    await open(BudgetExecution)
    expect(wrapper.findAllComponents(Progress).map(item => item.props('status'))).toEqual(['warning', 'warning'])
    expect(wrapper.get('.percentage-value').text()).toBe('85.0%')
    expect(wrapper.get('[data-column="状态"]').text()).toBe('预警')
  })

  test('请求中重置清除选择，迟到成功不会恢复报表', async () => {
    const request = pending(); mocks.getAnalysis.mockReturnValueOnce(request.promise)
    await open(BudgetExecution); await clickButton(wrapper, '重置')
    request.resolve(execution(1)); await flushPromises()
    expect(wrapper.vm.analysisData).toBeNull()
    expect(wrapper.get('select').element.value).toBe('')
    expect(mocks.chart).not.toHaveBeenCalled()
  })

  test('路由复用自动读取新的预算，旧请求失败不能关闭新请求加载状态', async () => {
    const first = pending(), second = pending()
    mocks.getAnalysis.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await open(BudgetExecution)
    mocks.route.params.id = '2'; await flushPromises()
    first.reject(new Error('旧预算断线')); await flushPromises()
    expect(queryButton().element.disabled).toBe(true)
    expect(wrapper.text()).not.toContain('获取预算执行分析失败')
    second.resolve(execution(2)); await flushPromises()
    expect(wrapper.vm.analysisData.budget.id).toBe(2)
  })

  test.each(['mismatch', 'missing'])('响应%s不能生成错误来源或伪零报表', async kind => {
    const response = execution(kind === 'mismatch' ? 2 : 1)
    if (kind === 'missing') delete response.data.summary.totalActual
    mocks.getAnalysis.mockResolvedValueOnce(response)
    await open(BudgetExecution)
    expect(wrapper.find('.analysis-body').exists()).toBe(false)
    expect(wrapper.text()).toContain('获取预算执行分析失败')
  })

  test('非法路由不调用分析接口，可重新选择有效预算查询', async () => {
    mocks.route.params.id = '1bad'
    await open(BudgetExecution)
    expect(mocks.getAnalysis).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('预算编号无效')
    await wrapper.get('select').setValue('2'); await clickButton(wrapper, '查询')
    expect(mocks.getAnalysis).toHaveBeenCalledExactlyOnceWith(2)
  })

  test('卸载后晚到请求不创建图表', async () => {
    const request = pending(); mocks.getAnalysis.mockReturnValueOnce(request.promise)
    await open(BudgetExecution)
    wrapper.unmount(); wrapper = null
    request.resolve(execution(1)); await flushPromises()
    expect(mocks.chart).not.toHaveBeenCalled()
  })
})

describe('预算执行分析报告与路由身份', () => {
  test('加载中不展示未经读取的全零报表，成功后使用数值化的真实金额', async () => {
    const request = pending(); mocks.getExecutionAnalysis.mockReturnValueOnce(request.promise)
    await open(BudgetAnalysis)
    expect(wrapper.text()).toContain('正在加载预算执行分析')
    expect(wrapper.find('[data-statistic]').exists()).toBe(false)
    request.resolve(analysis(1)); await flushPromises()
    expect(wrapper.text()).toContain('预算1')
    expect(wrapper.findAll('[data-statistic]').map(item => item.text())).toContain('预算总额:100')
    expect(wrapper.vm.analysis.totalBudgetAmount).toBe(100)
  })

  test('预算路由A慢B快隔离响应，A结束不会关闭B的加载状态', async () => {
    const first = pending(), second = pending()
    mocks.getExecutionAnalysis.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await open(BudgetAnalysis)
    mocks.route.params.id = '2'; await flushPromises()
    first.resolve(analysis(1)); await flushPromises()
    expect(headerButton('刷新').element.disabled).toBe(true)
    expect(wrapper.find('[data-statistic]').exists()).toBe(false)
    second.resolve(analysis(2, 200)); await flushPromises()
    expect(wrapper.vm.analysis.budget.id).toBe(2)
    expect(wrapper.text()).toContain('预算总额:200')
  })

  test('B先完成后A晚到失败不影响B，也不显示错误提示', async () => {
    const first = pending(), second = pending()
    mocks.getExecutionAnalysis.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await open(BudgetAnalysis)
    mocks.route.params.id = '2'; await flushPromises()
    second.resolve(analysis(2)); await flushPromises()
    first.reject(new Error('A已失效')); await flushPromises()
    expect(wrapper.vm.analysis.budget.id).toBe(2)
    expect(mocks.message.error).not.toHaveBeenCalled()
  })

  test('刷新按钮防重，失败清掉旧报告，重试按钮可重新读取，返回按钮可用', async () => {
    await open(BudgetAnalysis)
    const request = pending(); mocks.getExecutionAnalysis.mockReturnValueOnce(request.promise)
    await clickButton(wrapper, '刷新'); await clickButton(wrapper, '刷新'); await wrapper.vm.fetchAnalysis()
    expect(mocks.getExecutionAnalysis).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-statistic]').exists()).toBe(false)
    request.reject(new Error('断线')); await flushPromises()
    expect(wrapper.text()).toContain('获取预算执行分析失败')
    expect(wrapper.find('[data-statistic]').exists()).toBe(false)
    await clickButton(wrapper, '重试')
    expect(mocks.getExecutionAnalysis).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).toContain('预算总额:100')
    await clickButton(wrapper, '返回'); expect(mocks.back).toHaveBeenCalledOnce()
  })

  test.each(['mismatch', 'missing'])('新预算响应%s不能保留上个预算明细或补零', async kind => {
    await open(BudgetAnalysis)
    const response = analysis(kind === 'mismatch' ? 1 : 2)
    if (kind === 'missing') delete response.data.statistics
    mocks.getExecutionAnalysis.mockResolvedValueOnce(response)
    mocks.route.params.id = '2'; await flushPromises()
    expect(wrapper.vm.analysis).toBeNull()
    expect(wrapper.text()).not.toContain('科目1')
    expect(wrapper.text()).toContain('获取预算执行分析失败')
  })

  test.each(['abc', '1bad', '0', '-1', undefined])('非法预算编号%s不读取接口，不展示金额，刷新不可点', async id => {
    mocks.route.params.id = id
    await open(BudgetAnalysis)
    expect(mocks.getExecutionAnalysis).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('预算编号无效')
    expect(wrapper.find('[data-statistic]').exists()).toBe(false)
    expect(headerButton('刷新').element.disabled).toBe(true)
  })

  test('100%状态与后端统计一致，超额与负数正确显示，进度图限制0到100', async () => {
    const response = analysis(1)
    response.data.details = [100, 125, -10, null].map((rate, index) => ({ accountName: `科目${index}`, budgetAmount: rate === null ? '0' : '100', usedAmount: '25', remainingAmount: '-25', executionRate: rate }))
    mocks.getExecutionAnalysis.mockResolvedValueOnce(response)
    await open(BudgetAnalysis)
    expect(wrapper.findAllComponents(Progress).map(item => item.props('percentage'))).toEqual([100, 100, 0, 0])
    expect(wrapper.get('[data-column="状态"]').text()).toBe('接近超支正常无预算支出')
    const labels = wrapper.findAll('[data-progress]').map(item => item.text())
    expect(labels).toEqual(['100.00%', '125.00%', '-10.00%', '—'])
  })

  test('已加载报告切换到非法路由时立即清空并拒绝错误请求', async () => {
    await open(BudgetAnalysis)
    mocks.route.params.id = 'bad'; await flushPromises()
    expect(wrapper.vm.analysis).toBeNull()
    expect(mocks.getExecutionAnalysis).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('预算编号无效')
  })

  test('卸载后晚到响应不更新报告或产生错误提示', async () => {
    const request = pending(); mocks.getExecutionAnalysis.mockReturnValueOnce(request.promise)
    await open(BudgetAnalysis)
    const vm = wrapper.vm; wrapper.unmount(); wrapper = null
    request.resolve(analysis(1)); await flushPromises()
    expect(vm.analysis).toBeNull()
    expect(mocks.message.error).not.toHaveBeenCalled()
  })
})
