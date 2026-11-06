import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BudgetAI from '@/views/finance/budget/BudgetAI.vue'
import { backendApiResponse } from './helpers/backendResponseFixture'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => ({
  budgets: Object.fromEntries(['getList', 'getAiUsageStats', 'getAiRecommendation', 'createFromAi',
    'getAiAnomalies', 'getAiOptimization', 'getAiYearComparison', 'getAiComprehensiveReport'].map(name => [name, vi.fn()])),
  auth: null, charts: [], confirm: vi.fn(), push: vi.fn(),
  message: Object.fromEntries(['success', 'error', 'warning'].map(name => [name, vi.fn()])),
}))
vi.mock('@/api/finance', () => ({ financeApi: { budgets: state.budgets } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: code => state.auth.permissions.includes(code) }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: state.push }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: state.confirm } }))
vi.mock('@/utils/echartsCore', () => ({ echarts: {
  getInstanceByDom: () => null,
  init: () => ({ setOption: option => state.charts.push(option), dispose() {}, resize() {} }),
} }))

const analysisPermissions = ['finance:budgets:view', 'finance:price:view']
const recommendation = () => backendApiResponse({
  total_recommended_budget: 1200.25, data_source: '已过账总账凭证', ai_model: 'configured-model',
  summary: { total_accounts: 1, high_confidence: 1 },
  overall_analysis: '建议根据有效凭证安排预算', trend_analysis: '办公支出较稳定',
  risk_warnings: ['保持费用审批'], optimization_tips: ['按季度复核'],
  usage: { total_tokens: 735, reasoning_tokens: 115 },
  recommendations: [{ account_code: '6602', account_name: '办公费用', recommended_budget: 1200.25,
    historical_avg: 1000.1, growth_rate: 20, confidence: '高', reasoning: '历史支出增加' }],
})
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
let wrapper
beforeEach(() => {
  state.auth = reactive({ permissions: [...analysisPermissions] })
  state.charts = []
  state.push.mockReset()
  for (const mock of Object.values(state.budgets)) mock.mockReset()
  for (const mock of Object.values(state.message)) mock.mockReset()
  state.confirm.mockReset().mockResolvedValue('confirm')
  state.budgets.getList.mockResolvedValue(backendApiResponse({ list: [{ id: 21, budget_name: '年度费用预算' }], total: 1 }))
  state.budgets.getAiUsageStats.mockResolvedValue(backendApiResponse({ call_count: 7, total_tokens: 735 }))
  state.budgets.getAiRecommendation.mockResolvedValue(recommendation())
})

describe('预算 AI 无数据说明与业务处理入口', () => {
  test('no history explains unavailable analysis instead of claiming zero recommendations were generated', async () => {
    state.budgets.getAiRecommendation.mockResolvedValue(backendApiResponse({ recommendations: [], ai_model: null,
      ai_summary: '没有找到历史支出数据，无法生成预算建议。', data_source: '无可用数据' }))
    await open()
    await generate('生成预算建议')
    expect(wrapper.text()).toContain('没有找到历史支出数据，无法生成预算建议。')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.warning).toHaveBeenCalledWith('没有找到历史支出数据，无法生成预算建议。')
    expect(state.charts).toEqual([])
  })

  test.each([
    ['异常检测', 'AI 异常检测', 'getAiAnomalies', { ai_summary: '该预算没有明细数据，无法进行异常检测。', anomalies: [], summary: { total: 0 } }],
    ['优化建议', 'AI 优化分析', 'getAiOptimization', { ai_analysis: '该预算没有明细数据，无法进行优化分析。', adjustments: [], health_level: '无数据' }],
    ['综合报告', '一键生成综合报告', 'getAiComprehensiveReport', { report: { summary: '该预算没有明细数据，无法生成综合报告。' } }],
  ])('%s shows the server explanation and suppresses a successful analysis toast', async (tab, button, method, result) => {
    const explanation = result.ai_summary || result.ai_analysis || result.report.summary
    state.budgets[method].mockResolvedValue(backendApiResponse({ ai_model: null, ...result }))
    await open()
    await selectBudget(tab)
    await generate(button)
    expect(wrapper.text()).toContain(explanation)
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.warning).toHaveBeenCalledWith(explanation)
    expect(state.charts).toEqual([])
  })

  test('unknown historical growth is displayed as inapplicable without a fabricated zero decline', async () => {
    const response = recommendation()
    response.data.recommendations[0].growthRate = null
    state.budgets.getAiRecommendation.mockResolvedValue(response)
    await open()
    await generate('生成预算建议')
    expect(wrapper.get('[data-column="增长率"]').text()).toContain('不适用')
    expect(wrapper.get('[data-column="增长率"]').text()).not.toContain('↓0%')
  })

  test('allocation review opens the existing budget detail and provides no inert row selection', async () => {
    state.budgets.getAiOptimization.mockResolvedValue(backendApiResponse({ health_score: 70, health_level: '良好',
      overall_analysis: '依据实际金额核对资金调配建议。', adjustments: [{ account_code: '6602', account_name: '办公费', suggested_amount: -10 }] }))
    await open()
    await selectBudget('优化建议')
    await generate('AI 优化分析')
    await clickButton(wrapper, '查看预算明细')
    expect(state.push).toHaveBeenCalledWith('/finance/budget/detail/21')
    expect(wrapper.find('[data-column="selection"]').exists()).toBe(false)
  })
})
afterEach(() => wrapper?.unmount())
const open = async () => {
  wrapper = mount(BudgetAI, { global: {
    stubs: { ...financeStubs, ElAlert: { props: ['title', 'description'], template: '<aside>{{ title }} {{ description }}</aside>' } },
    directives: financeDirectives,
  } })
  await flushPromises()
}
const generate = async label => {
  const button = wrapper.findAll('button').find(item => item.text().includes(label))
  expect(button).toBeDefined()
  await button.trigger('click')
  await flushPromises()
}
const selectBudget = async label => {
  await clickButton(wrapper, label)
  await fillField(wrapper, '选择预算', 21)
}

describe('预算 AI 的实际 HTTP 字段契约', () => {
  test('renders recommendation totals, prose, usage and chart values after ResponseHandler mapping', async () => {
    await open()
    await generate('生成预算建议')
    expect(wrapper.text()).toContain('调用 7 次')
    expect(wrapper.text()).toContain('消耗 735 Tokens')
    expect(wrapper.text()).toContain('Token: 735')
    expect(wrapper.text()).toContain('(推理:115)')
    expect(wrapper.text()).toContain('¥1,200.25')
    expect(wrapper.text()).toContain('已过账总账凭证')
    expect(wrapper.text()).toContain('建议根据有效凭证安排预算')
    expect(wrapper.text()).toContain('办公支出较稳定')
    expect(wrapper.text()).toContain('办公费用')
    const bar = state.charts.find(option => option.series[0].type === 'bar')
    expect(bar.xAxis.data).toEqual(['办公费用'])
    expect(bar.series.map(series => series.data)).toEqual([[1200.25], [1000.1]])
    expect(state.charts.find(option => option.series[0].type === 'pie').series[0].data).toEqual([{ name: '办公费用', value: 1200.25 }])
    expect(state.message.success).toHaveBeenCalledWith('AI 已生成1个科目的预算建议')
  })

  test('renders annual scope, aggregate summaries and all four comparison chart series', async () => {
    state.budgets.getAiYearComparison.mockResolvedValue(backendApiResponse({
      summary: { year1_total_budget: 3100.5, year2_total_budget: 4600.75, total_accounts: 1 },
      comparison_scope: { description: '仅纳入各部门最新已批准年度预算，实际支出按凭证去重' },
      comparison_data: [{ name: '办公费用', y1_budget: 3100.5, y1_used: 2800.1, y2_budget: 4600.75, y2_used: 3900.2 }],
      overall_comparison: '两年费用结构清晰', key_changes: [{ change_type: '大幅增长', account_name: '办公费用', description: '预算增加' }],
      trend_insights: ['实际支出低于预算'], usage: { total_tokens: 900, reasoning_tokens: 90 },
    }))
    await open()
    await clickButton(wrapper, '年度对比')
    await wrapper.get('input[placeholder="第一年"]').setValue('2025')
    await wrapper.get('input[placeholder="第二年"]').setValue('2026')
    await generate('AI 对比分析')
    expect(wrapper.text()).toContain('¥3,100.50')
    expect(wrapper.text()).toContain('¥4,600.75')
    expect(wrapper.text()).toContain('最新已批准年度预算')
    expect(wrapper.text()).toContain('两年费用结构清晰')
    expect(wrapper.text()).toContain('大幅增长办公费用: 预算增加')
    const bar = state.charts.find(option => option.series.length === 4)
    expect(bar.series.map(series => series.data)).toEqual([[3100.5], [2800.1], [4600.75], [3900.2]])
    expect(state.budgets.getAiYearComparison).toHaveBeenCalledWith({ year1: '2025', year2: '2026' }, expect.any(Object))
  })

  test('renders mapped anomaly statistics, amount rows and scatter data', async () => {
    state.budgets.getAiAnomalies.mockResolvedValue(backendApiResponse({
      statistics: { mean_execution_rate: 62.5 }, summary: { total: 1, critical: 1 }, risk_score: 81,
      overall_assessment: '发现办公费超支', management_advice: ['核实一次性费用'],
      scatter_data: [{ name: '办公费用', budget: 200, rate: 150, severity: '严重' }],
      anomalies: [{ account_code: '6602', account_name: '办公费用', budget_amount: 200, used_amount: 300,
        execution_rate: 150, severity: '严重', type: '超支', diagnosis: '费用超出', suggestion: '复核凭证' }],
    }))
    await open()
    await selectBudget('异常检测')
    await generate('AI 异常检测')
    expect(wrapper.text()).toContain('62.5%')
    expect(wrapper.text()).toContain('81/100')
    expect(wrapper.text()).toContain('预算: ¥200.00')
    expect(wrapper.text()).toContain('已用: ¥300.00')
    expect(wrapper.text()).toContain('发现办公费超支')
    expect(wrapper.text()).toContain('核实一次性费用')
    const scatter = state.charts.find(option => option.series[0].type === 'scatter')
    expect(scatter.series[0].data[0].slice(0, 2)).toEqual([200, 150])
  })

  test('renders mapped allocation analysis, health gauge and transfers', async () => {
    state.budgets.getAiOptimization.mockResolvedValue(backendApiResponse({
      health_score: 74, health_level: '良好', transferable_amount: 1800, shortfall_amount: 250,
      summary: { overall_rate: 48.25 }, overall_analysis: '可在审批后调整资金',
      sankey_data: { nodes: [{ name: '管理费' }, { name: '研发费' }], links: [{ source: '管理费', target: '研发费', value: 250 }] },
      adjustments: [{ account_code: '6602', account_name: '办公费用', current_budget: 1200,
        execution_rate: 45, suggested_amount: -250, priority: '高', direction: '调出', reason: '剩余额度充足' }],
    }))
    await open()
    await selectBudget('优化建议')
    await generate('AI 优化分析')
    expect(wrapper.text()).toContain('¥1,800.00')
    expect(wrapper.text()).toContain('¥250.00')
    expect(wrapper.text()).toContain('48.25%')
    expect(wrapper.text()).toContain('可在审批后调整资金')
    expect(wrapper.text()).toContain('¥-250.00')
    expect(state.charts.find(option => option.series[0].type === 'gauge').series[0].data).toEqual([{ value: 74 }])
    expect(state.charts.find(option => option.series[0].type === 'sankey').series[0].links[0].value).toBe(250)
    expect(state.message.success).toHaveBeenCalledWith('AI 评估完成: 健康度 74分 (良好)')
  })

  test('renders mapped comprehensive sections, metrics and action plans', async () => {
    state.budgets.getAiComprehensiveReport.mockResolvedValue(backendApiResponse({ report: {
      health_score: 86, health_level: '健康', executive_summary: '年度预算执行平稳',
      sections: [{ title: '执行情况', content: '费用均在授权范围', key_metrics: [{ label: '执行率', value: '65%', status: '正常' }] }],
      action_plan: [{ priority: '重要', action: '季度复核', expected_effect: '提前识别偏差', timeline: '下季度' }],
      outlook: '持续监测费用',
    } }))
    await open()
    await selectBudget('综合报告')
    await generate('一键生成综合报告')
    expect(wrapper.text()).toContain('健康度 86/100 · 健康')
    expect(wrapper.text()).toContain('年度预算执行平稳')
    expect(wrapper.text()).toContain('费用均在授权范围')
    expect(wrapper.text()).toContain('65%')
    expect(wrapper.text()).toContain('提前识别偏差')
    expect(wrapper.text()).toContain('持续监测费用')
  })
})

describe('预算 AI 金额授权和结果生命周期', () => {
  test('budget view alone exposes no financial analysis and blocks generation methods', async () => {
    state.auth.permissions = ['finance:budgets:view']
    await open()
    expect(wrapper.text()).toContain('AI预算分析需要金额查看权限')
    expect(wrapper.find('[data-tab]').exists()).toBe(false)
    wrapper.vm.anomalyBudgetId = wrapper.vm.optBudgetId = wrapper.vm.reportBudgetId = 21
    await wrapper.vm.fetchRecommendation()
    await wrapper.vm.fetchAnomalies()
    await wrapper.vm.fetchOptimization()
    await wrapper.vm.fetchComparison()
    await wrapper.vm.fetchReport()
    for (const method of ['getAiRecommendation', 'getAiAnomalies', 'getAiOptimization', 'getAiYearComparison', 'getAiComprehensiveReport']) {
      expect(state.budgets[method]).not.toHaveBeenCalled()
    }
  })

  test('revoking amount permission clears completed results and rejects responses after permission restoration', async () => {
    await open()
    await generate('生成预算建议')
    expect(wrapper.text()).toContain('¥1,200.25')
    state.auth.permissions = ['finance:budgets:view']
    await flushPromises()
    expect(wrapper.vm.recommendation).toBeNull()
    expect(wrapper.text()).not.toContain('¥1,200.25')
    state.auth.permissions = [...analysisPermissions]
    await flushPromises()
    const pending = deferred()
    state.budgets.getAiRecommendation.mockReturnValueOnce(pending.promise)
    await generate('生成预算建议')
    state.auth.permissions = ['finance:budgets:view']
    state.auth.permissions = [...analysisPermissions]
    await flushPromises()
    const successes = state.message.success.mock.calls.length
    pending.resolve(recommendation())
    await flushPromises()
    expect(wrapper.vm.recommendation).toBeNull()
    expect(wrapper.text()).not.toContain('¥1,200.25')
    expect(state.message.success).toHaveBeenCalledTimes(successes)
  })

  test('rechecks price maintenance permission after budget creation confirmation', async () => {
    state.auth.permissions = [...analysisPermissions, 'finance:budgets:create', 'finance:price:update']
    await open()
    await generate('生成预算建议')
    await wrapper.get('[data-column="selection"] input').setValue(true)
    const pending = deferred()
    state.confirm.mockReturnValueOnce(pending.promise)
    await generate('一键生成预算')
    state.auth.permissions = [...analysisPermissions, 'finance:budgets:create']
    pending.resolve('confirm')
    await flushPromises()
    expect(state.budgets.createFromAi).not.toHaveBeenCalled()
    expect(wrapper.findAll('button').some(button => button.text().includes('一键生成预算'))).toBe(false)
  })
})

describe('预算 AI 调用方取消 F7', () => {
  const cases = [
    ['recommendation', 'getAiRecommendation', '智能预算建议', '生成预算建议', 'recYear', '2028'],
    ['anomalies', 'getAiAnomalies', '异常检测', 'AI 异常检测', 'anomalyBudgetId', 22],
    ['optimization', 'getAiOptimization', '优化建议', 'AI 优化分析', 'optBudgetId', 22],
    ['comparison', 'getAiYearComparison', '年度对比', 'AI 对比分析', 'cmpYear2', '2028'],
    ['report', 'getAiComprehensiveReport', '综合报告', '一键生成综合报告', 'reportBudgetId', 22],
  ]
  const startPending = async (key, method, tab, button) => {
    const pending = deferred()
    state.budgets[method].mockReturnValueOnce(pending.promise)
    await open()
    if (['anomalies', 'optimization', 'report'].includes(key)) await selectBudget(tab)
    else if (key === 'comparison') await clickButton(wrapper, tab)
    await generate(button)
    expect(state.budgets[method]).toHaveBeenCalledOnce()
    const config = state.budgets[method].mock.calls[0].at(-1)
    expect(config.timeout).toBeGreaterThanOrEqual(90000)
    expect(config.signal).toBeInstanceOf(AbortSignal)
    return { pending, signal: config.signal }
  }

  test.each(cases)('%s exposes a working cancel button and discards the late result', async (key, method, tab, button) => {
    const { pending, signal } = await startPending(key, method, tab, button)
    expect(signal.aborted).toBe(false)
    await clickButton(wrapper, '取消分析')
    expect(signal.aborted).toBe(true)
    expect(wrapper.vm.loading[key]).toBe(false)
    pending.resolve(recommendation())
    await flushPromises()
    expect(wrapper.vm[key === 'recommendation' ? 'recommendation' : key]).toBeNull()
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
  })

  test.each(cases)('%s changing its business input cancels the active provider request', async (key, method, tab, button, field, nextValue) => {
    const { pending, signal } = await startPending(key, method, tab, button)
    wrapper.vm[field] = nextValue
    await flushPromises()
    expect(signal.aborted).toBe(true)
    pending.resolve(recommendation())
    await flushPromises()
    expect(wrapper.vm[key === 'recommendation' ? 'recommendation' : key]).toBeNull()
    expect(state.message.success).not.toHaveBeenCalled()
  })

  test('amount permission revocation aborts every active analysis', async () => {
    const { pending, signal } = await startPending(...cases[0])
    state.auth.permissions = ['finance:budgets:view']
    expect(signal.aborted).toBe(true)
    pending.resolve(recommendation())
    await flushPromises()
    expect(wrapper.vm.recommendation).toBeNull()
    expect(state.message.success).not.toHaveBeenCalled()
  })

  test.each(cases)('%s unmount aborts the request and suppresses late toasts and chart updates', async (key, method, tab, button) => {
    const { pending, signal } = await startPending(key, method, tab, button)
    wrapper.unmount()
    wrapper = null
    expect(signal.aborted).toBe(true)
    pending.resolve(recommendation())
    await flushPromises()
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
    expect(state.charts).toEqual([])
  })
})
