import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import EightDReport from '@/views/quality/EightDReport.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { backendApiResponse } from './helpers/backendResponseFixture'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => ({
  api: Object.fromEntries(['getReports', 'getReportById', 'getStatistics', 'createReport', 'updateReport', 'aiAnalyze', 'reviewReport'].map(name => [name, vi.fn()])),
  confirm: vi.fn(), message: Object.fromEntries(['success', 'error', 'warning'].map(name => [name, vi.fn()])),
}))
vi.mock('@/api/quality', () => ({ eightDReportApi: state.api }))
vi.mock('@/api/nonconformingProductApi', () => ({ default: { getList: async () => ({ data: { list: [] } }) } }))
vi.mock('@/api/common', () => ({ commonApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadUserListOptions: async () => [
  { id: 1, realName: '张三', status: 1 }, { id: 2, realName: '李四', status: 1 },
] }))
vi.mock('@/utils/lazyVendors', () => ({ loadHtml2Pdf: vi.fn() }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('@/components/common/BatchActionBar.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: state.confirm } }))

const reportFields = () => ({
  title: '外壳尺寸偏差纠正预防报告', d1_team_leader: '张三', d1_team_members: ['李四', '王五'],
  d2_problem_description: '来料检验发现12件外壳尺寸超差，需隔离并复核', d2_defect_type: '尺寸超差', d2_occurrence_date: '2026-11-05',
  d3_containment_actions: ['隔离批次', '暂停使用'], d4_root_cause: '检具校准流程缺少复核', d4_analysis_method: '5why',
  d4_contributing_factors: ['检具磨损', '校准记录遗漏'], d5_corrective_actions: ['修订校准流程', '增加复核'], d5_target_date_days: 14,
  d6_verification_method: '抽样复检后评估，待实施验证', d6_implementation_results: '', d6_verification_result: 'pending',
  d7_preventive_actions: ['其他产线排查', '修订控制计划'], d7_standardization: '更新检具点检指导书',
  d8_summary: '跟踪整改措施与后续验证', d8_lessons_learned: '定期复核校准记录',
})
const aiResponse = (fields = reportFields()) => backendApiResponse({
  success: true, data: fields, usage: { total_tokens: 800 }, model: 'configured-model',
})
const Input = {
  props: ['modelValue', 'disabled', 'placeholder', 'type'], emits: ['update:modelValue'],
  template: '<textarea v-if="type === \'textarea\'" :disabled="disabled" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/><input v-else :disabled="disabled" :placeholder="placeholder" :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>',
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
beforeEach(() => {
  for (const mock of Object.values(state.api)) mock.mockReset()
  for (const mock of Object.values(state.message)) mock.mockReset()
  state.confirm.mockReset().mockResolvedValue('confirm')
  state.api.getReports.mockResolvedValue(backendApiResponse({ list: [], total: 0 }))
  state.api.getStatistics.mockResolvedValue(backendApiResponse({ total: 9, in_progress_count: 3, review_count: 2, completed_count: 4, critical_count: 1 }))
  state.api.aiAnalyze.mockResolvedValue(aiResponse())
  state.api.createReport.mockResolvedValue(backendApiResponse({ id: 81 }))
})
afterEach(() => wrapper?.unmount())
const open = async () => {
  wrapper = mount(EightDReport, { global: {
    components: { BusinessTable },
    stubs: { ...financeStubs, ElInput: Input, ElTimeline: { template: '<div><slot/></div>' }, ElTimelineItem: { template: '<div><slot/></div>' } },
    directives: financeDirectives,
  } })
  await flushPromises()
  await clickButton(wrapper, '新增8D报告')
}
const form = () => wrapper.get('[data-dialog="创建8D报告"]')
const aiDialog = () => wrapper.get('[data-dialog="AI智能分析生成"]')
const openAi = async () => {
  await clickButton(form(), 'AI辅助生成')
  await fillField(aiDialog(), '问题描述', '来料外壳尺寸超差，需要追踪整改')
}
const fieldValue = (scope, label) => scope.get(`[data-field="${label}"]`).get('input, textarea, select').element.value

describe('8D AI 的实际 HTTP 字段契约', () => {
  test('fills D1–D8 and submits camelCase arrays while D6 evidence remains pending', async () => {
    await open()
    await clickButton(form(), 'D2 问题描述')
    await fillField(form(), '影响数量', 12)
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(state.api.aiAnalyze).toHaveBeenCalledWith(expect.objectContaining({ problemDescription: '来料外壳尺寸超差，需要追踪整改', quantityAffected: 12 }), expect.objectContaining({ signal: expect.any(AbortSignal) }))
    expect(wrapper.find('[data-dialog="AI智能分析生成"]').exists()).toBe(false)
    const fields = [
      ['D1 团队', '团队组长', '张三'], ['D1 团队', '团队成员', '李四\n王五'],
      ['D2 问题描述', '问题描述', reportFields().d2_problem_description],
      ['D3 遏制措施', '遏制措施', '隔离批次\n暂停使用'],
      ['D4 根因分析', '根本原因', '检具校准流程缺少复核'], ['D4 根因分析', '促成因素', '检具磨损\n校准记录遗漏'],
      ['D5 纠正措施', '纠正措施', '修订校准流程\n增加复核'],
      ['D6 实施验证', '验证方法', '抽样复检后评估，待实施验证'], ['D6 实施验证', '实施结果', ''], ['D6 实施验证', '验证结果', 'pending'],
      ['D7 预防措施', '预防措施', '其他产线排查\n修订控制计划'], ['D7 预防措施', '标准化内容', '更新检具点检指导书'],
      ['D8 总结关闭', '总结', '跟踪整改措施与后续验证'], ['D8 总结关闭', '经验教训', '定期复核校准记录'],
    ]
    for (const [tab, label, value] of fields) {
      await clickButton(form(), tab)
      expect(fieldValue(form(), label)).toBe(value)
    }
    await clickButton(form(), '基本信息')
    expect(fieldValue(form(), 'title')).toBe('外壳尺寸偏差纠正预防报告')
    await fillField(form(), 'initiatedBy', '李四')
    await fillField(form(), 'owner', '张三')
    await clickButton(form(), '创建')
    expect(state.api.createReport).toHaveBeenCalledOnce()
    const payload = state.api.createReport.mock.calls[0][0]
    expect(payload).toMatchObject({ d1TeamLeader: '张三', d1TeamMembers: ['李四', '王五'], d2QuantityAffected: 12,
      d2ProblemDescription: reportFields().d2_problem_description, d3ContainmentActions: ['隔离批次', '暂停使用'],
      d4ContributingFactors: ['检具磨损', '校准记录遗漏'], d5CorrectiveActions: ['修订校准流程', '增加复核'],
      d6ImplementationResults: '', d6VerificationResult: 'pending', d7PreventiveActions: ['其他产线排查', '修订控制计划'],
      d8Summary: '跟踪整改措施与后续验证',
    })
    expect(Object.keys(payload).some(key => key.includes('_') || key.endsWith('Str'))).toBe(false)
    expect(payload).not.toHaveProperty('d6CompletedAt')
    expect(state.message.success).toHaveBeenCalledWith('AI已生成8D报告初稿，请检查并完善')
  })

  test('mapped detail and statistics render, and editing restores D-step arrays', async () => {
    await open()
    const raw = { id: 81, report_no: '8D-81', ...reportFields(), status: 'draft', current_phase: 'd1_d3',
      initiated_by: '李四', owner: '张三', d1_completed_at: '2026-11-05 10:00:00', d2_completed_at: '2026-11-05 10:00:00' }
    state.api.getReportById.mockResolvedValue(backendApiResponse(raw))
    await clickButton(form(), '取消')
    await wrapper.vm.handleView({ id: 81, status: 'draft' })
    await flushPromises()
    const detail = wrapper.get('[data-dialog="8D报告详情"]')
    expect(detail.text()).toContain('来料检验发现12件外壳尺寸超差')
    expect(detail.text()).toContain('隔离批次；暂停使用')
    expect(detail.text()).toContain('检具校准流程缺少复核')
    expect(wrapper.findAll('.statistics-row .stat-value').map(item => item.text())).toEqual(['9', '3', '2', '4', '1'])
    await wrapper.vm.handleEdit({ id: 81, status: 'draft' })
    await flushPromises()
    const edit = wrapper.get('[data-dialog="编辑8D报告"]')
    await clickButton(edit, 'D1 团队')
    expect(fieldValue(edit, '团队成员')).toBe('李四\n王五')
    await clickButton(edit, 'D3 遏制措施')
    expect(fieldValue(edit, '遏制措施')).toBe('隔离批次\n暂停使用')
    await clickButton(edit, '取消')
    await clickButton(wrapper, '新增8D报告')
    expect(wrapper.vm.formData.currentPhase).toBe('draft')
    await clickButton(form(), 'D3 遏制措施')
    expect(fieldValue(form(), '遏制措施')).toBe('')
  })
})

describe('8D AI 生成生命周期', () => {
  test('existing D3 content requires confirmation, locks duplicate clicks and survives cancellation', async () => {
    await open()
    await clickButton(form(), 'D3 遏制措施')
    await fillField(form(), '遏制措施', '人工填写的隔离步骤')
    await openAi()
    const confirmation = deferred()
    state.confirm.mockReturnValueOnce(confirmation.promise)
    const start = aiDialog().findAll('button').find(button => button.text() === '开始生成')
    await start.trigger('click')
    await start.trigger('click')
    expect(state.confirm).toHaveBeenCalledOnce()
    expect(state.api.aiAnalyze).not.toHaveBeenCalled()
    confirmation.reject('cancel')
    await flushPromises()
    expect(fieldValue(form(), '遏制措施')).toBe('人工填写的隔离步骤')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
    expect(start.element.disabled).toBe(false)
  })

  test.each([null, {}, { d2_problem_description: '   ' }, { d4_root_cause: '缺少问题描述' }])('invalid AI report %j preserves the form and reports failure', async fields => {
    state.api.aiAnalyze.mockResolvedValue(aiResponse(fields))
    await open()
    await fillField(form(), 'title', '人工录入标题')
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(fieldValue(form(), 'title')).toBe('人工录入标题')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).toHaveBeenCalledWith('AI未返回有效的8D报告内容，请重试')
    expect(wrapper.find('[data-dialog="AI智能分析生成"]').exists()).toBe(true)
  })

  test('late results after closing and reopening the form cannot overwrite a new draft', async () => {
    await open()
    await openAi()
    const pending = deferred()
    state.api.aiAnalyze.mockReturnValueOnce(pending.promise)
    const start = aiDialog().findAll('button').find(button => button.text() === '开始生成')
    await start.trigger('click')
    await start.trigger('click')
    expect(state.api.aiAnalyze).toHaveBeenCalledOnce()
    const signal = state.api.aiAnalyze.mock.calls[0][1].signal
    await clickButton(form(), '取消')
    expect(signal.aborted).toBe(true)
    expect(wrapper.find('[data-dialog="AI智能分析生成"]').exists()).toBe(false)
    await clickButton(wrapper, '新增8D报告')
    await fillField(form(), 'title', '新会话标题')
    pending.resolve(aiResponse())
    await flushPromises()
    expect(fieldValue(form(), 'title')).toBe('新会话标题')
    expect(wrapper.vm.formData.d2ProblemDescription).toBe('')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
  })
})

describe('8D AI 功能复审回归 F5–F7', () => {
  test.each([
    { ...reportFields(), d3_containment_actions: [], d4_root_cause: '', d5_corrective_actions: [] },
    { ...reportFields(), d5_corrective_actions: ['   '] },
    { ...reportFields(), d7_preventive_actions: ['有效措施', 42] },
    { ...reportFields(), d6_verification_method: '' },
    { ...reportFields(), d8_summary: '' },
  ])('F5 incomplete report with a valid D2 preserves all previously filled fields', async fields => {
    state.api.aiAnalyze.mockResolvedValueOnce(aiResponse(fields))
    await open()
    Object.assign(wrapper.vm.formData, { title: '人工标题', d3ContainmentActionsStr: '人工隔离措施',
      d4RootCause: '人工根因调查', d5CorrectiveActionsStr: '人工整改方案',
      d6ImplementationResults: '人工记录的验证证据', d6VerificationResult: 'passed' })
    const before = { ...wrapper.vm.formData }
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect({ ...wrapper.vm.formData }).toEqual(before)
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).toHaveBeenCalledWith('AI未返回有效的8D报告内容，请重试')
  })

  test('F5 optional blank fields from a valid draft preserve existing text and arrays', async () => {
    state.api.aiAnalyze.mockResolvedValueOnce(aiResponse({ ...reportFields(), title: '', d1_team_leader: '',
      d1_team_members: [], d2_defect_type: '', d4_contributing_factors: [] }))
    await open()
    Object.assign(wrapper.vm.formData, { title: '人工标题', d1TeamLeader: '张三', d1TeamMembersStr: '李四',
      d2DefectType: '已核实缺陷', d4ContributingFactorsStr: '已核实促成因素' })
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(wrapper.vm.formData).toMatchObject({ title: '人工标题', d1TeamLeader: '张三', d1TeamMembersStr: '李四',
      d2DefectType: '已核实缺陷', d4ContributingFactorsStr: '已核实促成因素', d4RootCause: reportFields().d4_root_cause })
    expect(state.message.success).toHaveBeenCalledOnce()
  })

  test('F6 the entered occurrence date is transmitted and survives a conflicting generated date', async () => {
    await open()
    wrapper.vm.formData.d2OccurrenceDate = '2026-10-20'
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(state.api.aiAnalyze.mock.calls[0][0].occurrenceDate).toBe('2026-10-20')
    expect(wrapper.vm.formData.d2OccurrenceDate).toBe('2026-10-20')
    expect(state.message.success).toHaveBeenCalledOnce()
  })

  test('F6 unknown occurrence dates remain blank after a valid draft', async () => {
    state.api.aiAnalyze.mockResolvedValueOnce(aiResponse({ ...reportFields(), d2_occurrence_date: '' }))
    await open()
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(state.api.aiAnalyze.mock.calls[0][0].occurrenceDate).toBe('')
    expect(wrapper.vm.formData.d2OccurrenceDate).toBe('')
  })

  test.each(['', '2026-10-20'])('F6 AI dialog date facts replace %j and take precedence over a conflicting generated date', async previousDate => {
    await open()
    wrapper.vm.formData.d2OccurrenceDate = previousDate
    await openAi()
    await fillField(aiDialog(), '发生日期', '2026-10-21')
    await clickButton(aiDialog(), '开始生成')
    expect(state.api.aiAnalyze.mock.calls[0][0].occurrenceDate).toBe('2026-10-21')
    expect(wrapper.vm.formData.d2OccurrenceDate).toBe('2026-10-21')
  })

  test.each([undefined, ''])('F6 print preview keeps unknown occurrence date %j blank', async occurrenceDate => {
    await open()
    await wrapper.vm._printCustomerReport({ reportNo: '8D-81', d2OccurrenceDate: occurrenceDate })
    await flushPromises()
    const date = wrapper.get('#printable-8d-report .print-meta-row').findAll('span')[1]
    expect(date.text()).toBe('发生日期:')
  })

  test.each([
    ['problemDescription', '另一批次外壳尺寸超差，需要重新调查'],
    ['occurrenceDate', '2026-10-21'],
  ])('F7 editing %s cancels generation for the obsolete business facts', async (field, value) => {
    const pending = deferred()
    state.api.aiAnalyze.mockReturnValueOnce(pending.promise)
    await open()
    wrapper.vm.formData.title = '原有标题'
    await openAi()
    await aiDialog().findAll('button').find(button => button.text() === '开始生成').trigger('click')
    await flushPromises()
    const signal = state.api.aiAnalyze.mock.calls[0][1].signal
    wrapper.vm.aiForm[field] = value
    await flushPromises()
    expect(signal.aborted).toBe(true)
    expect(wrapper.vm.aiLoading).toBe(false)
    pending.resolve(aiResponse())
    await flushPromises()
    expect(wrapper.vm.formData.title).toBe('原有标题')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
  })

  test('F7 cancelling a running generation aborts the request and blocks a late draft', async () => {
    const pending = deferred()
    state.api.aiAnalyze.mockReturnValueOnce(pending.promise)
    await open()
    wrapper.vm.formData.title = '原有标题'
    await openAi()
    await aiDialog().findAll('button').find(button => button.text() === '开始生成').trigger('click')
    await flushPromises()
    const signal = state.api.aiAnalyze.mock.calls[0][1].signal
    expect(signal.aborted).toBe(false)
    await clickButton(aiDialog(), '取消生成')
    expect(signal.aborted).toBe(true)
    expect(wrapper.vm.aiLoading).toBe(false)
    pending.resolve(aiResponse())
    await flushPromises()
    expect(wrapper.vm.formData.title).toBe('原有标题')
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
  })

  test('F7 unmount aborts an active generation and suppresses late notifications', async () => {
    const pending = deferred()
    state.api.aiAnalyze.mockReturnValueOnce(pending.promise)
    await open()
    await openAi()
    await aiDialog().findAll('button').find(button => button.text() === '开始生成').trigger('click')
    await flushPromises()
    const signal = state.api.aiAnalyze.mock.calls[0][1].signal
    wrapper.unmount()
    wrapper = null
    expect(signal.aborted).toBe(true)
    pending.resolve(aiResponse())
    await flushPromises()
    expect(state.message.success).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
  })
})

describe('8D 编辑身份与人员告警', () => {
  const editResponse = (id, extra = {}) => backendApiResponse({ id, report_no: `8D-${id}`, ...reportFields(),
    title: `报告-${id}`, status: 'in_progress', current_phase: 'd1_d3', initiated_by: '李四', owner: '张三', ...extra })
  test('A then B late detail responses cannot fill A content into B', async () => {
    await open()
    const first = deferred(), second = deferred()
    state.api.getReportById.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const loadA = wrapper.vm.handleEdit({ id: 81 })
    const loadB = wrapper.vm.handleEdit({ id: 82 })
    second.resolve(editResponse(82))
    await loadB
    first.resolve(editResponse(81))
    await loadA
    await flushPromises()
    expect(wrapper.vm.formData.title).toBe('报告-82')
    expect(wrapper.vm.editingReportId).toBe(82)
    expect(state.api.getReportById.mock.calls[0][1].signal.aborted).toBe(true)
  })

  test('closing an edit load and creating a new draft suppresses its late data', async () => {
    await open()
    const pending = deferred()
    state.api.getReportById.mockReturnValueOnce(pending.promise)
    const load = wrapper.vm.handleEdit({ id: 81 })
    await flushPromises()
    wrapper.vm.formDialogVisible = false
    await flushPromises()
    await wrapper.vm.handleCreate()
    wrapper.vm.formData.title = '新的质量问题'
    pending.resolve(editResponse(81))
    await load
    expect(wrapper.vm.formData.title).toBe('新的质量问题')
    expect(wrapper.vm.isEdit).toBe(false)
    expect(wrapper.vm.editingReportId).toBeNull()
  })

  test('newly loaded records reset missing optional chapter values', async () => {
    await open()
    state.api.getReportById.mockResolvedValueOnce(editResponse(81))
    await wrapper.vm.handleEdit({ id: 81 })
    state.api.getReportById.mockResolvedValueOnce(backendApiResponse({ id: 82, title: '另一项质量问题', status: 'draft', current_phase: 'draft' }))
    await wrapper.vm.handleEdit({ id: 82 })
    expect(wrapper.vm.formData.d4RootCause).toBe('')
    expect(wrapper.vm.formData.d1TeamMembersStr).toBe('')
    expect(wrapper.vm.formData.d6VerificationResult).toBe('pending')
  })

  test('duplicate saves during form validation keep one captured report identity', async () => {
    await open()
    state.api.getReportById.mockResolvedValueOnce(editResponse(81))
    await wrapper.vm.handleEdit({ id: 81 })
    await flushPromises()
    const validation = deferred()
    vi.spyOn(wrapper.vm.formRef, 'validate').mockReturnValue(validation.promise)
    const firstSave = wrapper.vm.submitForm()
    const secondSave = wrapper.vm.submitForm()
    await wrapper.vm.handleEdit({ id: 82 })
    validation.resolve(true)
    await Promise.all([firstSave, secondSave])
    expect(state.api.updateReport).toHaveBeenCalledOnce()
    expect(state.api.updateReport).toHaveBeenCalledWith(81, expect.objectContaining({ title: '报告-81' }))
  })

  test('same approved chapters preserve their completion dates in a whole-form save', async () => {
    await open()
    state.api.getReportById.mockResolvedValueOnce(editResponse(81, { current_phase: 'd8', d1_completed_at: '2026-10-20 10:00:00',
      d4_completed_at: '2026-10-28 10:00:00', d6_verification_result: 'pass', d6_implementation_results: '实际复检记录' }))
    await wrapper.vm.handleEdit({ id: 81 })
    await wrapper.vm.submitForm()
    const payload = state.api.updateReport.mock.calls[0][1]
    expect(payload.d1CompletedAt).toBe('2026-10-20 10:00:00')
    expect(payload.d4CompletedAt).toBe('2026-10-28 10:00:00')
    expect(payload.d6VerificationResult).toBe('pass')
  })

  test('empty-roster warnings remain visible after the AI dialog closes', async () => {
    state.api.aiAnalyze.mockResolvedValueOnce(backendApiResponse({ success: true,
      data: { ...reportFields(), d1_team_leader: '', d1_team_members: [] },
      warnings: ['当前没有可用的部门负责人名单，D1团队请按实际人员补齐。'] }))
    await open()
    await openAi()
    await clickButton(aiDialog(), '开始生成')
    expect(wrapper.text()).toContain('当前没有可用的部门负责人名单，D1团队请按实际人员补齐。')
    expect(wrapper.vm.formData.d1TeamLeader).toBe('')
    expect(wrapper.find('[data-dialog="AI智能分析生成"]').exists()).toBe(false)
  })

  test('AI updates editable corrective chapters without overwriting approved D1-D3 facts', async () => {
    await open()
    state.api.getReportById.mockResolvedValueOnce(editResponse(81, { current_phase: 'd4_d7', d2_problem_description: '已初审确认的原始问题事实' }))
    await wrapper.vm.handleEdit({ id: 81 })
    await wrapper.vm.openAiDialog()
    await flushPromises()
    await fillField(aiDialog(), '问题描述', '重新分析整改方法，同时保留已审核问题事实。')
    await clickButton(aiDialog(), '开始生成')
    expect(wrapper.vm.formData.d2ProblemDescription).toBe('已初审确认的原始问题事实')
    expect(wrapper.vm.formData.d4RootCause).toBe(reportFields().d4_root_cause)
    expect(wrapper.vm.formData.d6VerificationResult).toBe('pending')
  })

  test('unmount cancels an active edit load and suppresses its late notifications', async () => {
    await open()
    const pending = deferred()
    state.api.getReportById.mockReturnValueOnce(pending.promise)
    const loading = wrapper.vm.handleEdit({ id: 81 })
    const signal = state.api.getReportById.mock.calls[0][1].signal
    wrapper.unmount(); wrapper = null
    expect(signal.aborted).toBe(true)
    pending.resolve(editResponse(81))
    await loading
    expect(state.message.error).not.toHaveBeenCalled()
    expect(state.message.success).not.toHaveBeenCalled()
  })

  test('saving A blocks an edit switch and keeps the request bound to A', async () => {
    await open()
    state.api.getReportById.mockResolvedValueOnce(editResponse(81))
    await wrapper.vm.handleEdit({ id: 81 })
    await flushPromises()
    const pending = deferred()
    state.api.updateReport.mockReturnValueOnce(pending.promise)
    const saving = wrapper.vm.submitForm()
    await flushPromises()
    expect(state.api.updateReport).toHaveBeenCalledWith(81, expect.objectContaining({ title: '报告-81' }))
    await wrapper.vm.handleEdit({ id: 82 })
    expect(state.api.getReportById).toHaveBeenCalledOnce()
    expect(wrapper.vm.editingReportId).toBe(81)
    pending.resolve(backendApiResponse(null))
    await saving
    expect(state.message.success).toHaveBeenCalledWith('更新成功')
  })

  test('manual review snapshots its decision and prevents switching to another report while submitting', async () => {
    await open()
    await clickButton(form(), '取消')
    wrapper.vm.handleReview({ id: 81, status: 'review', currentPhase: 'd1_d3' })
    wrapper.vm.reviewForm.approved = false
    wrapper.vm.reviewForm.comments = '请补齐检验依据'
    const pending = deferred()
    state.api.reviewReport.mockReturnValueOnce(pending.promise)
    const review = wrapper.vm.submitReview()
    wrapper.vm.handleReview({ id: 82, status: 'review', currentPhase: 'd4_d7' })
    wrapper.vm.reviewForm.approved = true
    expect(state.api.reviewReport).toHaveBeenCalledWith(81, { approved: false, comments: '请补齐检验依据' })
    expect(wrapper.vm.currentRow.id).toBe(81)
    pending.resolve(backendApiResponse(null))
    await review
    expect(state.message.success).toHaveBeenCalledWith('已驳回')
  })
})
