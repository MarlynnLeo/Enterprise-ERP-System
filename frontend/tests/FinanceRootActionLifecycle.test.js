import { defineComponent, h, KeepAlive, reactive, ref } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Accounts from '@/views/finance/gl/Accounts.vue'
import OpeningBalances from '@/views/finance/gl/OpeningBalances.vue'
import Periods from '@/views/finance/gl/Periods.vue'
import PeriodClosing from '@/views/finance/gl/PeriodClosing.vue'
import Entries from '@/views/finance/gl/Entries.vue'
import BudgetList from '@/views/finance/budget/BudgetList.vue'
import BudgetDetail from '@/views/finance/budget/BudgetDetail.vue'
import CostClosing from '@/views/finance/cost/CostClosing.vue'
import CostVersions from '@/views/finance/cost/CostVersionManage.vue'
import permissionPlugin from '@/directives/permission'
import { clickButton, fillField, financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return { permissions: ['*'], route: null, push: vi.fn(),
    api: {
      accounts: methods(['getOptions', 'create', 'update', 'updateStatus']),
      openingBalances: methods(['preview', 'initialize']),
      periods: methods(['getList', 'create', 'update', 'reopen']),
      glClosing: methods(['preview', 'execute', 'history', 'getUnpostedEntries']),
      budgets: methods(['getList', 'getDetail', 'submit', 'approve', 'start', 'close', 'delete']),
      cost: methods(['getPeriods', 'getClosingStatus', 'executeClosingWorkbench', 'getCostVersions', 'createCostVersion', 'generateCostVersion', 'submitCostVersion', 'approveCostVersion']),
      ...methods(['getEntries', 'getEntryItems', 'batchPostEntries', 'batchApproveEntries', 'postEntry']),
    }, message: methods(['success', 'error', 'warning', 'info']), box: methods(['confirm', 'alert']),
  }
})
vi.mock('@/api', () => ({ financeApi: state.api }))
vi.mock('@/api/finance', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissionsLoaded: true, permissions: state.permissions,
  hasPermission: code => state.permissions.includes('*') || state.permissions.includes(code),
  hasChildPermission: () => false,
}) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({ glConfig: ref({ documentTypes: [], entryStatuses: [] }), loadSettings: vi.fn() }) }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ push: state.push, back: vi.fn(), replace: vi.fn() }) }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('@/views/finance/gl/entries/EntryFormDialog.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/views/finance/gl/entries/VoucherDetailModal.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: state.box }))

let wrapper
const period = { id: 9, periodName: '2026-09', startDate: '2026-09-01', endDate: '2026-09-30', isClosed: false }
const preview = { canClose: true, period, summary: {}, closingItems: [] }
const bankRows = () => [
  { id: 1, accountCode: '1001', accountName: '现金', isDebit: true, manualAllowed: true, sourceType: 'manual', openingAmount: 0, openingDirection: 'debit' },
  { id: 2, accountCode: '4001', accountName: '实收资本', isDebit: false, manualAllowed: true, sourceType: 'manual', openingAmount: 0, openingDirection: 'credit' },
]
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
const reset = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: {} })
  else if (value && typeof value === 'object') reset(value)
})
beforeEach(() => {
  reset(state.api); reset(state.message); reset(state.box)
  state.permissions = ['*']; state.route = reactive({ query: {}, params: {}, name: '' })
  state.push.mockReset().mockResolvedValue(undefined)
  state.box.confirm.mockResolvedValue('confirm')
  state.api.accounts.getOptions.mockResolvedValue({ data: [] })
  state.api.openingBalances.preview.mockImplementation(async () => ({ data: { rows: bankRows(), warnings: [] } }))
  state.api.periods.getList.mockResolvedValue({ data: { periods: [period] } })
  state.api.glClosing.preview.mockResolvedValue({ data: preview })
  state.api.glClosing.history.mockResolvedValue({ data: { entries: [] } })
  state.api.budgets.getList.mockResolvedValue({ data: { list: [{ id: 3, budgetNo: 'BG-3', budgetName: '经营预算', status: 'pending_approval' }], total: 1 } })
  state.api.cost.getPeriods.mockResolvedValue({ data: [period] })
  state.api.cost.getClosingStatus.mockResolvedValue({ data: { canExecute: true, status: 'action_required', checks: [], summary: {} } })
  state.api.cost.getCostVersions.mockResolvedValue({ data: { list: [{ id: 4, versionName: '新标准', status: 'draft' }], total: 1 } })
  state.api.getEntries.mockResolvedValue({ data: { entries: [{ id: 7, entryNumber: 'GL-7', isPosted: false, isReversed: false, isApproved: false, items: [] }], pagination: { total: 1 } } })
  state.api.getEntryItems.mockResolvedValue({ data: [] })
  state.api.batchPostEntries.mockResolvedValue({ data: { failedCount: 0, successCount: 1 } })
  state.api.batchApproveEntries.mockResolvedValue({ data: { failedCount: 0, successCount: 1 } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia(), permissionPlugin], stubs: { ...financeStubs, EmptyState: { props: ['description'], template: '<p>{{ description }}</p>' } }, directives: { loading() {} } } })
  await flushPromises(); return wrapper
}
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const selectRow = async () => {
  const table = wrapper.get('.journal-card').findComponent(financeStubs.ElTable)
  table.vm.$emit('row-click', table.props('data')[0], {}, { target: { closest: () => null } })
  await flushPromises()
}

describe('列表汇总与期间身份', () => {
  test('跨页预算卡片使用完整筛选汇总，页尾仍只合计本页', async () => {
    state.api.budgets.getList.mockResolvedValue({ data: { list: [{ id: 3, totalAmount: 100, usedAmount: 20 }], total: 21,
      summary: { totalCount: 21, executingCount: 7, totalAmount: 2100, usedAmount: 420 } } })
    await open(BudgetList)
    expect(wrapper.findAll('.statistics-row .stat-value').map(item => item.text())).toEqual(['21', '7', '2,100.00', '420.00'])
    expect(wrapper.get('.journal-totals').text()).toContain('100.00')
    expect(wrapper.text()).toContain('筛选预算总额汇总')
  })
  test('未返回全量汇总时明确显示本页，不能混用全部份数', async () => {
    state.api.budgets.getList.mockResolvedValue({ data: { list: [{ id: 3, totalAmount: 100 }], total: 21 } })
    await open(BudgetList)
    expect(wrapper.findAll('.statistics-row .stat-value')[0].text()).toBe('1')
    expect(wrapper.text()).toContain('本页预算总额')
    expect(wrapper.text()).toContain('共 21 个预算方案')
  })
  test('会计期间年度晚响应不能覆盖当前查询', async () => {
    await open(Periods)
    const previous = deferred(); state.api.periods.getList.mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ data: { periods: [{ ...period, periodName: 'CURRENT-2026' }] } })
    const year = wrapper.get('[data-field="财政年度"] select')
    await year.setValue('2025'); await clickButton(wrapper, '查询')
    await year.setValue('2026'); await clickButton(wrapper, '查询')
    previous.resolve({ data: { periods: [{ ...period, periodName: 'STALE-2025' }] } }); await flushPromises()
    expect(wrapper.text()).toContain('CURRENT-2026')
    expect(wrapper.text()).not.toContain('STALE-2025')
  })
  test('状态未知的期间显示未知且不计入开放数', async () => {
    state.api.periods.getList.mockResolvedValue({ data: { periods: [{ ...period, isClosed: null }] } })
    await open(Periods); await selectRow()
    expect(wrapper.text()).toContain('状态未知')
    expect(wrapper.findAll('.statistics-row .stat-value')[1].text()).toBe('0')
    expect(button(wrapper, '编辑期间')).toBeUndefined()
    expect(button(wrapper, '关闭期间')).toBeUndefined()
  })
  test('从关账页面返回缓存的期间列表会重读关闭状态', async () => {
    const visible = ref(true)
    const host = defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => visible.value ? h(Periods) : h('div', '关账向导') }) })
    await open(host)
    visible.value = false; await flushPromises()
    state.api.periods.getList.mockResolvedValue({ data: { periods: [{ ...period, isClosed: true }] } })
    visible.value = true; await flushPromises(); await selectRow()
    expect(state.api.periods.getList).toHaveBeenCalledTimes(2)
    expect(button(wrapper, '重新开启')).toBeDefined()
    expect(button(wrapper, '关闭期间')).toBeUndefined()
  })
  test('结转历史快速换期间及清空选择都使旧请求失效', async () => {
    state.api.periods.getList.mockResolvedValue({ data: { periods: [period, { ...period, id: 10, periodName: '2026-10' }] } })
    await open(PeriodClosing)
    const previous = deferred(); state.api.glClosing.history.mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ data: { entries: [{ entryNumber: 'CURRENT-09' }] } })
    const select = wrapper.findAll('select').at(-1)
    await select.setValue('10'); await flushPromises()
    await select.setValue('9'); await flushPromises()
    previous.resolve({ data: { entries: [{ entryNumber: 'STALE-10' }] } }); await flushPromises()
    expect(wrapper.text()).toContain('CURRENT-09'); expect(wrapper.text()).not.toContain('STALE-10')
    const cleared = deferred(); state.api.glClosing.history.mockReturnValueOnce(cleared.promise)
    await select.setValue('10'); await flushPromises(); await select.setValue(''); await flushPromises()
    cleared.resolve({ data: { entries: [{ entryNumber: 'CLEARED-10' }] } }); await flushPromises()
    expect(wrapper.text()).not.toContain('CLEARED-10'); expect(wrapper.text()).not.toContain('CURRENT-09')
  })
  test('结转历史读取失败清空旧历史，刷新按钮可恢复', async () => {
    await open(PeriodClosing)
    state.api.glClosing.history.mockRejectedValueOnce(new Error('读取失败'))
    await clickButton(wrapper, '刷新历史')
    expect(state.message.error).toHaveBeenCalledWith('读取失败')
    expect(wrapper.findAllComponents(financeStubs.ElTable).at(-1).props('data')).toEqual([])
    state.api.glClosing.history.mockResolvedValueOnce({ data: { entries: [{ entryNumber: 'RECOVERED' }] } })
    await clickButton(wrapper, '刷新历史'); expect(wrapper.text()).toContain('RECOVERED')
  })
  test('未过账凭证刷新失败清空旧操作，再次读取后才允许过账', async () => {
    state.api.glClosing.preview.mockResolvedValue({ data: { ...preview, canClose: false, checks: [{ key: 'unposted_entries', name: '无未过账凭证', passed: false }] } })
    state.api.glClosing.getUnpostedEntries.mockResolvedValue({ data: { entries: [{ id: 101, entryNumber: 'JE-101', dateValid: true, postingReady: true }] } })
    await open(PeriodClosing); await clickButton(wrapper, '下一步'); await clickButton(wrapper, '查看并过账')
    const dialog = wrapper.get('[data-dialog="本期未过账凭证"]')
    expect(dialog.text()).toContain('JE-101')
    state.api.glClosing.getUnpostedEntries.mockRejectedValueOnce(new Error('读取失败'))
    await clickButton(dialog, '刷新凭证')
    expect(dialog.text()).not.toContain('JE-101')
    expect(button(dialog, '一键过账').element.disabled).toBe(true)
    await clickButton(dialog, '一键过账'); expect(state.api.postEntry).not.toHaveBeenCalled()
    await clickButton(dialog, '刷新凭证')
    expect(button(dialog, '一键过账').element.disabled).toBe(false)
    state.api.glClosing.getUnpostedEntries.mockResolvedValueOnce({ data: { entries: [] } })
    await clickButton(dialog, '一键过账'); expect(state.api.postEntry).toHaveBeenCalledExactlyOnceWith(101)
  })
})

describe('期初余额实际编辑与提交', () => {
  test('录入金额参与借贷合计，并保存同一组人工金额', async () => {
    await open(OpeningBalances)
    const fields = wrapper.findAll('input[type=number]')
    await fields[0].setValue('125.5'); await fields[1].setValue('125.5')
    expect(wrapper.text()).toContain('125.50')
    await clickButton(wrapper, '完成初始化')
    expect(state.api.openingBalances.initialize).toHaveBeenCalledExactlyOnceWith({ balanceDate: expect.any(String), manualBalances: [{ accountId: 1, amount: 125.5 }, { accountId: 2, amount: 125.5 }] })
  })
  test('系统来源不可手改，已导入期初阻止初始化，并将导入说明与预警收敛至页头提示图标', async () => {
    state.api.openingBalances.preview.mockResolvedValue({
      data: {
        rows: [{ ...bankRows()[0], openingSourceType: 'import', manualAllowed: false, sourceDetails: { amount: 120 }, openingAmount: 120 }],
        warnings: ['没有可用的库存年度冻结结存，库存期初需要先完成库存年结或人工补录'],
      },
    })
    await open(OpeningBalances)
    expect(wrapper.find('input[type=number]').exists()).toBe(false)
    expect(button(wrapper, '完成初始化').element.disabled).toBe(true)
    expect(wrapper.find('.warning-list').exists()).toBe(false)
    expect(wrapper.find('.opening-notice-trigger').exists()).toBe(true)
    expect(wrapper.get('[data-badge]').attributes('data-badge-value')).toBe('2')
    expect(wrapper.get('.opening-notices-popover').text()).toContain('总账期初已从老系统导入（2026-08-01）')
    expect(wrapper.get('.opening-notices-popover').text()).toContain('没有可用的库存年度冻结结存，库存期初需要先完成库存年结或人工补录')
    await clickButton(wrapper, '完成初始化')
    expect(state.api.openingBalances.initialize).not.toHaveBeenCalled()
  })
  test('失败保留录入值，重试只发送一次新请求', async () => {
    state.api.openingBalances.initialize.mockRejectedValueOnce(new Error('期间已关闭'))
    await open(OpeningBalances)
    const fields = wrapper.findAll('input[type=number]')
    await fields[0].setValue('88'); await fields[1].setValue('88')
    await clickButton(wrapper, '完成初始化')
    expect(fields[0].element.value).toBe('88')
    expect(state.message.error).toHaveBeenCalled()
    await clickButton(wrapper, '完成初始化')
    expect(state.api.openingBalances.initialize).toHaveBeenCalledTimes(2)
    expect(state.api.openingBalances.initialize.mock.calls[1][0].manualBalances[0].amount).toBe(88)
  })
  test('预览失败不允许用旧数据初始化，刷新可恢复', async () => {
    await open(OpeningBalances)
    state.api.openingBalances.preview.mockRejectedValueOnce(new Error('读取失败'))
    await clickButton(wrapper, '重新读取业务数据')
    expect(button(wrapper, '完成初始化').element.disabled).toBe(true)
    expect(wrapper.findAll('input[type=number]')).toHaveLength(0)
    await clickButton(wrapper, '重新读取业务数据')
    expect(button(wrapper, '完成初始化').element.disabled).toBe(false)
  })
})

describe('总账与期间操作', () => {
  test('关账从确认框开始防重，完成后关闭当前期间且保留完成页', async () => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    await open(PeriodClosing); await clickButton(wrapper, '下一步')
    const execute = button(wrapper, '确认并执行结转')
    await execute.trigger('click'); await execute.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    expect(state.api.glClosing.execute).not.toHaveBeenCalled()
    state.api.periods.getList.mockResolvedValue({ data: { periods: [{ ...period, isClosed: true }] } })
    confirmation.resolve('confirm'); await flushPromises()
    expect(state.api.glClosing.execute).toHaveBeenCalledExactlyOnceWith(9)
    expect(wrapper.text()).toContain('期末结转完成')
  })
  test.each(['cancel', 'close'])('取消结转 %s 静默释放按钮，可再次预览执行', async action => {
    state.box.confirm.mockRejectedValueOnce(action)
    await open(PeriodClosing); await clickButton(wrapper, '下一步'); await clickButton(wrapper, '确认并执行结转')
    expect(state.api.glClosing.execute).not.toHaveBeenCalled()
    expect(state.message.error).not.toHaveBeenCalled()
    expect(button(wrapper, '确认并执行结转').element.disabled).toBe(false)
  })
  test('关账失败必须重做预览，不能复用已失效的通过结果', async () => {
    state.api.glClosing.execute.mockRejectedValueOnce(new Error('存在未过账凭证'))
    await open(PeriodClosing); await clickButton(wrapper, '下一步'); await clickButton(wrapper, '确认并执行结转')
    expect(wrapper.text()).not.toContain('期末结转完成')
    expect(button(wrapper, '下一步')).toBeDefined()
    await clickButton(wrapper, '下一步'); await clickButton(wrapper, '确认并执行结转')
    expect(state.api.glClosing.preview).toHaveBeenCalledTimes(2)
    expect(state.api.glClosing.execute).toHaveBeenCalledTimes(2)
  })
  test('缺失关闭状态的期间不能被选作开放期间', async () => {
    state.api.periods.getList.mockResolvedValue({ data: { periods: [{ id: 1, periodName: '未知状态' }, { id: 2, periodName: '已关闭', isClosed: 'true' }, period] } })
    await open(PeriodClosing)
    expect(wrapper.get('[data-field="待结转期间"] select').text()).toContain('2026-09')
    expect(wrapper.get('[data-field="待结转期间"] select').text()).not.toContain('未知状态')
    expect(wrapper.get('[data-field="待结转期间"] select').text()).not.toContain('已关闭')
  })
  test('重新开启期间确认中不重复请求，后端拒绝后保留关闭状态可重试', async () => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    state.api.periods.getList.mockResolvedValue({ data: { periods: [{ ...period, isClosed: 'true' }] } })
    state.api.periods.reopen.mockRejectedValueOnce(new Error('后续期间已关闭'))
    await open(Periods); await selectRow()
    const reopen = button(wrapper, '重新开启'); await reopen.trigger('click'); await reopen.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    confirmation.resolve('confirm'); await flushPromises()
    expect(state.api.periods.reopen).toHaveBeenCalledExactlyOnceWith(9)
    expect(button(wrapper, '重新开启').element.disabled).toBe(false)
    await clickButton(wrapper, '重新开启')
    expect(state.api.periods.reopen).toHaveBeenCalledTimes(2)
  })
  test.each([['批量记账 (1)', 'batchPostEntries'], ['批量审核 (1)', 'batchApproveEntries']])('%s 确认中冻结凭证范围并阻止重复弹窗', async (label, method) => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    await open(Entries)
    const action = button(wrapper, label)
    expect(action).toBeDefined()
    await action.trigger('click'); await action.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    expect(state.api[method]).not.toHaveBeenCalled()
    confirmation.resolve('confirm'); await flushPromises()
    expect(state.api[method]).toHaveBeenCalledExactlyOnceWith([7])
  })
  test('批量记账按钮与后端使用相同审核权限', async () => {
    state.permissions = ['finance:entries:view', 'finance:entries:approve']
    await open(Entries)
    expect(button(wrapper, '批量记账 (1)').attributes('data-permission-denied')).toBeUndefined()
  })
  test('只读凭证权限不能看到批量记账操作', async () => {
    state.permissions = ['finance:entries:view']; await open(Entries)
    expect(button(wrapper, '批量记账 (1)').attributes('data-permission-denied')).toBe('true')
  })
  test('科目创建从异步校验前上锁，失败保留表单后可重试', async () => {
    await open(Accounts); await clickButton(wrapper, '新增科目')
    const dialog = wrapper.get('[data-dialog="新增会计科目"]')
    await fillField(dialog, 'accountCode', '100101'); await fillField(dialog, 'accountName', '备用现金')
    const pending = deferred(); state.api.accounts.create.mockReturnValueOnce(pending.promise)
    const confirm = button(dialog, '确认'); await confirm.trigger('click'); await confirm.trigger('click'); await flushPromises()
    expect(state.api.accounts.create).toHaveBeenCalledOnce()
    expect(button(dialog, '取消').element.disabled).toBe(true)
    pending.reject(new Error('科目编码重复')); await flushPromises()
    expect(dialog.get('[data-field="accountName"] input').element.value).toBe('备用现金')
    await clickButton(dialog, '确认')
    expect(state.api.accounts.create).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[data-dialog="新增会计科目"]').exists()).toBe(false)
  })
})

describe('预算与成本状态流转', () => {
  test.each([['close', null], ['cancel', false], ['confirm', true]])('预算审批 %s 只提交对应决策', async (action, approved) => {
    if (action !== 'confirm') state.box.confirm.mockRejectedValueOnce(action)
    await open(BudgetList); await selectRow(); await clickButton(wrapper, '审批')
    if (approved === null) expect(state.api.budgets.approve).not.toHaveBeenCalled()
    else expect(state.api.budgets.approve).toHaveBeenCalledExactlyOnceWith(3, { approved })
    expect(state.box.confirm.mock.calls[0][2]).toMatchObject({ distinguishCancelAndClose: true, closeOnClickModal: false, closeOnPressEscape: false })
  })
  test('预算审批确认框期间不重复，错误后保留待审批单可重试', async () => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    state.api.budgets.approve.mockRejectedValueOnce(new Error('不能审批自己创建的预算'))
    await open(BudgetList); await selectRow()
    const approve = button(wrapper, '审批'); await approve.trigger('click'); await approve.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    confirmation.resolve('confirm'); await flushPromises()
    expect(button(wrapper, '审批').element.disabled).toBe(false)
    await clickButton(wrapper, '审批')
    expect(state.api.budgets.approve).toHaveBeenCalledTimes(2)
  })
  test('预算详情换单不保留旧单且可重试，分析按钮带当前单号', async () => {
    state.route.params.id = '3'
    state.api.budgets.getDetail.mockResolvedValueOnce({ data: { id: 3, budgetNo: 'BG-3', details: [] } })
      .mockRejectedValueOnce(new Error('加载失败')).mockResolvedValue({ data: { id: 4, budgetNo: 'BG-4', details: [] } })
    await open(BudgetDetail)
    expect(wrapper.text()).toContain('BG-3')
    state.route.params.id = '4'; await flushPromises()
    expect(wrapper.text()).not.toContain('BG-3')
    expect(button(wrapper, '查看执行分析').element.disabled).toBe(true)
    await clickButton(wrapper, '重新加载'); await clickButton(wrapper, '查看执行分析')
    expect(wrapper.text()).toContain('BG-4')
    expect(state.push).toHaveBeenCalledExactlyOnceWith('/finance/budget/analysis/4')
  })
  test('成本闭环确认期间防重，失败重新取检查状态', async () => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    state.api.cost.executeClosingWorkbench.mockRejectedValueOnce(new Error('存在未处理差异'))
    await open(CostClosing)
    const action = wrapper.findAll('button').find(item => item.text().includes('执行闭环'))
    expect(action.element.disabled).toBe(false)
    await action.trigger('click'); await action.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    confirmation.resolve('confirm'); await flushPromises()
    expect(state.api.cost.executeClosingWorkbench).toHaveBeenCalledExactlyOnceWith(9)
    expect(state.api.cost.getClosingStatus).toHaveBeenCalledTimes(2)
  })
  test('检查失败显示未检查并禁用执行，刷新可以恢复', async () => {
    state.api.cost.getClosingStatus.mockRejectedValueOnce(new Error('读取失败'))
    await open(CostClosing)
    expect(wrapper.text()).toContain('读取失败')
    expect(wrapper.findAll('button').find(item => item.text().includes('执行闭环')).element.disabled).toBe(true)
    const refresh = wrapper.findAll('button').find(item => item.text().includes('刷新'))
    await refresh.trigger('click'); await flushPromises()
    expect(wrapper.findAll('button').find(item => item.text().includes('执行闭环')).element.disabled).toBe(false)
  })
  test.each([['智能取价', 'generateCostVersion'], ['提交审核', 'submitCostVersion']])('成本版本%s确认期间不重复，取消后可继续操作', async (label, method) => {
    const confirmation = deferred(); state.box.confirm.mockReturnValueOnce(confirmation.promise)
    await open(CostVersions); await selectRow()
    const action = button(wrapper, label); await action.trigger('click'); await action.trigger('click'); await flushPromises()
    expect(state.box.confirm).toHaveBeenCalledOnce()
    confirmation.reject('close'); await flushPromises()
    expect(state.api.cost[method]).not.toHaveBeenCalled()
    await clickButton(wrapper, label)
    expect(state.api.cost[method]).toHaveBeenCalledExactlyOnceWith(4)
  })
})
