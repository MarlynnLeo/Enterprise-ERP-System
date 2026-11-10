import { defineComponent, h, provide, ref, toRef, watch } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import CashTransactions from '@/views/finance/cash/CashTransactions.vue'
import BankTransactions from '@/views/finance/cash/Transactions.vue'
import CostCenter from '@/views/finance/cost/CostCenter.vue'
import TaxAccountConfig from '@/views/finance/tax/TaxAccountConfig.vue'
import Expenses from '@/views/finance/expenses/Expenses.vue'
import StandardCost from '@/views/finance/cost/StandardCost.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import permissionPlugin from '@/directives/permission'
import { financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return {
    expenses: [],
    api: {
      ...methods(['getBankAccounts', 'getCashFlowStatistics', 'getExpenses', 'getExpenseCategories',
        'getExpenseStats', 'submitExpense', 'importDingtalkExpenses']),
      accounts: methods(['getList']),
      cost: methods(['getCostCenters', 'getCostCenterOptions', 'deleteCostCenter', 'getStandardCostList', 'calculateStandardCost']),
      tax: methods(['getAccountConfig', 'deleteAccountConfig']),
      cashTransactions: methods(['getList', 'getStats', 'getOptions', 'import', 'submit']),
      bankTransactions: methods(['getList', 'getTransferRequests', 'import', 'submit', 'approveTransfer']),
    },
    confirm: vi.fn(),
    message: methods(['success', 'warning', 'error', 'info']),
  }
})
vi.mock('@/api', () => ({ financeApi: state.api, salesApi: {} }))
vi.mock('@/api/finance', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, permissions: ['*'],
  permissionsLoaded: true, hasPermission: () => true, hasChildPermission: () => false }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({
  bankConfig: ref({ transactionTypes: [], transactionCategories: {}, paymentMethods: [] }), loadSettings() {},
}) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: state.confirm } }))

const NativeTable = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['selection-change', 'current-change'],
  setup(props, { emit, expose, slots }) {
    const selected = ref([])
    const select = (row, checked) => {
      selected.value = checked ? [...selected.value.filter(item => item !== row), row] : selected.value.filter(item => item !== row)
      emit('selection-change', selected.value)
    }
    const clear = () => { selected.value = []; emit('selection-change', []) }
    provide('financeTestTable', { rows: toRef(props, 'data'), selected, select,
      selectCurrent: row => emit('current-change', row), view() {} })
    expose({ clearSelection: clear, setCurrentRow: row => emit('current-change', row), toggleRowSelection: select })
    watch(() => props.data, clear)
    return () => h('div', { 'data-table': '' }, slots.default?.())
  },
})
const NativeUpload = defineComponent({
  name: 'ElUpload', props: ['onChange'],
  setup: props => () => h('button', { type: 'button', 'data-pick-file': '', onClick: () => {
    const raw = new File(['交易日期,交易金额\n2026-10-30,1'], 'transactions.csv', { type: 'text/csv' })
    const file = { name: raw.name, raw }
    props.onChange(file, [file])
  } }, '选择文件'),
})
const NativeButton = defineComponent({
  name: 'ElButton', props: ['disabled', 'loading'], emits: ['click'],
  setup: (props, { emit, slots }) => () => h('button', { type: 'button', disabled: props.disabled || props.loading,
    onClick: event => emit('click', event) }, slots.default?.()),
})
const pending = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
const reset = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: [] })
  else if (value && typeof value === 'object') reset(value)
})
const transactionRows = () => [1, 2].map(id => ({ id, transactionNumber: `TX-${id}`, status: 'draft',
  isReconciled: false, amount: 1, type: 'income' }))
let wrapper
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia(), permissionPlugin],
    stubs: { ...financeStubs, ElTable: NativeTable, ElUpload: NativeUpload, ElButton: NativeButton, ElSwitch: true },
    directives: { loading() {} } } })
  await flushPromises()
}
const button = (scope, label) => scope.findAll('button').find(node => node.text().trim().startsWith(label))
const click = async (scope, label) => {
  const target = button(scope, label)
  expect(target, label).toBeDefined()
  target.element.click()
  await flushPromises()
}
const checks = scope => scope.findAll('[data-column="selection"] input')
const selectAll = async scope => { for (const checkbox of checks(scope)) await checkbox.setValue(true) }
const expectBatchBlocked = async (bar, label, request) => {
  const action = button(bar, label)
  expect(action, label).toBeDefined()
  expect(action.element.disabled).toBe(true)
  action.element.click()
  await flushPromises()
  expect(request).not.toHaveBeenCalled()
  expect(bar.find('[data-dialog]').exists()).toBe(false)
}

beforeEach(() => {
  reset(state.api); reset(state.message)
  state.confirm.mockReset().mockResolvedValue('confirm')
  state.expenses = [1, 2].map(id => ({ id, expenseNumber: `EXP-${id}`, title: '报销', status: 'draft', amount: 1 }))
  state.api.getExpenses.mockImplementation(async () => ({ data: { list: state.expenses.map(row => ({ ...row })), total: 2 } }))
  state.api.getExpenseStats.mockResolvedValue({ data: {} })
  state.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: transactionRows(), total: 2 } })
  state.api.cashTransactions.getStats.mockResolvedValue({ data: {} })
  state.api.cashTransactions.getOptions.mockResolvedValue({ data: { accounts: {}, departments: [], customers: [], suppliers: [], employees: [] } })
  state.api.bankTransactions.getList.mockResolvedValue({ data: { list: transactionRows(), total: 2 } })
  state.api.bankTransactions.getTransferRequests.mockResolvedValue({ data: { list: [1, 2].map(id => ({ id,
    transactionNumber: `TR-${id}`, status: 'pending', amount: 1 })), total: 2 } })
  state.api.cost.getCostCenters.mockResolvedValue({ data: [1, 2].map(id => ({ id, code: `CC-${id}`, name: '成本中心', taskCount: 0 })) })
  state.api.cost.getStandardCostList.mockResolvedValue({ data: { items: [501, 502].map(productId => ({
    id: productId, productId, productCode: `P-${productId}`, productName: '产品', isActive: true,
  })), total: 2 } })
  state.api.tax.getAccountConfig.mockResolvedValue({ data: [1, 2].map(id => ({ id, configKey: `VAT-${id}`, configName: '税务配置' })) })
})
afterEach(() => wrapper?.unmount())

describe('财务原生列表单条请求与批量入口互斥', () => {
  test.each([
    ['现金', CashTransactions, 'cashTransactions', '导入'],
    ['银行', BankTransactions, 'bankTransactions', '开始导入'],
  ])('%s 导入中关闭弹层后，所选记录仍不能启动批量写入', async (_name, component, apiKey, importLabel) => {
    const importRequest = pending()
    state.api[apiKey].import.mockReturnValueOnce(importRequest.promise)
    await open(component)
    await click(wrapper, '导入数据')
    const dialog = wrapper.get('[data-dialog]')
    await dialog.get('[data-pick-file]').trigger('click')
    await click(dialog, importLabel)
    expect(state.api[apiKey].import).toHaveBeenCalledOnce()
    await click(dialog, '取消')
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    await selectAll(wrapper.get('.journal-card'))
    await expectBatchBlocked(wrapper.get('.journal-card').getComponent(BatchActionBar), '批量提交审核', state.api[apiKey].submit)
    importRequest.resolve({ data: {} })
    await flushPromises()
  })

  test('单条调拨审核尚未完成时，银行流水批量入口禁用', async () => {
    const approval = pending()
    state.api.bankTransactions.approveTransfer.mockReturnValueOnce(approval.promise)
    await open(BankTransactions)
    await click(wrapper.get('.transfer-approval-card'), '通过并过账')
    expect(state.api.bankTransactions.approveTransfer).toHaveBeenCalledExactlyOnceWith(1)
    await selectAll(wrapper.get('.journal-card'))
    await expectBatchBlocked(wrapper.get('.journal-card').getComponent(BatchActionBar), '批量提交审核', state.api.bankTransactions.submit)
    approval.resolve({ data: {} })
    await flushPromises()
  })

  test('银行流水单条提交尚未完成时，调拨批量入口禁用', async () => {
    const submission = pending()
    state.api.bankTransactions.submit.mockReturnValueOnce(submission.promise)
    await open(BankTransactions)
    await checks(wrapper.get('.journal-card'))[0].setValue(true)
    await click(wrapper.get('.journal-card').get('.journal-actions'), '提交审核')
    expect(state.api.bankTransactions.submit).toHaveBeenCalledOnce()
    await selectAll(wrapper.get('.transfer-approval-card'))
    await expectBatchBlocked(wrapper.get('.transfer-approval-card').getComponent(BatchActionBar), '批量通过并过账', state.api.bankTransactions.approveTransfer)
    submission.resolve({ data: {} })
    await flushPromises()
  })

  test('页面同步费用尚未完成时，批量提交入口禁用', async () => {
    const sync = pending()
    state.api.importDingtalkExpenses.mockReturnValueOnce(sync.promise)
    await open(Expenses)
    await click(wrapper, '同步钉钉审批')
    expect(state.api.importDingtalkExpenses).toHaveBeenCalledOnce()
    await selectAll(wrapper.get('.journal-card'))
    await expectBatchBlocked(wrapper.getComponent(BatchActionBar), '批量提交审批', state.api.submitExpense)
    sync.resolve({ data: { imported: 0, updated: 0, skipped: 0 } })
    await flushPromises()
  })

  test('标准成本批量互锁仍能执行全部所选产品并结束', async () => {
    const calculation = pending()
    state.api.cost.calculateStandardCost.mockReturnValueOnce(calculation.promise)
    await open(StandardCost)
    await selectAll(wrapper.get('.journal-card'))
    const bar = wrapper.get('.journal-card').getComponent(BatchActionBar)
    await click(bar, '批量重新计算')
    await click(bar, '确认重新计算')
    expect(state.api.cost.calculateStandardCost).toHaveBeenCalledExactlyOnceWith(501, { quantity: 1 })
    calculation.resolve({ data: {} })
    await flushPromises()
    expect(state.api.cost.calculateStandardCost.mock.calls).toEqual([[501, { quantity: 1 }], [502, { quantity: 1 }]])
    expect(bar.text()).toContain('成功 2 条，失败 0 条')
    await click(bar, '关闭')
    expect(wrapper.get('.journal-card').find('.journal-toolbar > .journal-actions > .journal-actions:not(.batch-action-bar)').exists()).toBe(true)
  })

  test.each([
    ['成本中心', CostCenter, () => state.api.cost.deleteCostCenter],
    ['税务配置', TaxAccountConfig, () => state.api.tax.deleteAccountConfig],
  ])('%s 单条删除确认后，请求期间不能再次批量删除', async (_name, component, requestFor) => {
    const deletion = pending()
    const request = requestFor()
    request.mockReturnValueOnce(deletion.promise)
    await open(component)
    await checks(wrapper.get('.journal-card'))[0].setValue(true)
    await click(wrapper.get('.journal-card').get('.journal-actions'), '删除')
    expect(request).toHaveBeenCalledExactlyOnceWith(1)
    await checks(wrapper.get('.journal-card'))[1].setValue(true)
    const bar = wrapper.getComponent(BatchActionBar)
    const action = button(bar, '批量删除')
    expect(action.element.disabled).toBe(true)
    action.element.click()
    await flushPromises()
    expect(request).toHaveBeenCalledOnce()
    expect(bar.find('[data-dialog]').exists()).toBe(false)
    deletion.resolve({ data: {} })
    await flushPromises()
  })

  test('批量写入后主列表先刷新、统计仍在读取时，单条工具栏保持隐藏', async () => {
    const stats = pending()
    state.api.getExpenseStats.mockResolvedValueOnce({ data: {} }).mockReturnValueOnce(stats.promise)
    state.api.submitExpense.mockImplementation(async id => {
      state.expenses.find(row => row.id === id).status = 'pending'
      return { data: {} }
    })
    await open(Expenses)
    await selectAll(wrapper.get('.journal-card'))
    const bar = wrapper.getComponent(BatchActionBar)
    await click(bar, '批量提交审批')
    await click(bar, '确认提交审批')
    expect(state.api.submitExpense.mock.calls).toEqual([[1], [2]])
    expect(bar.props('rows')).toEqual([])
    expect(wrapper.get('.journal-card').find('.journal-toolbar > .journal-actions > .journal-actions:not(.batch-action-bar)').exists()).toBe(false)
    stats.resolve({ data: {} })
    await flushPromises()
    expect(bar.text()).toContain('成功 2 条，失败 0 条')
    await click(bar, '关闭')
    expect(wrapper.get('.journal-card').find('.journal-toolbar > .journal-actions > .journal-actions:not(.batch-action-bar)').exists()).toBe(true)
  })
})
