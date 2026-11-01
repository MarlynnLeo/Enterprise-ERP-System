import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import CostDashboard from '@/views/finance/cost/CostDashboard.vue'
import CostClosing from '@/views/finance/cost/CostClosing.vue'
import TaxReturns from '@/views/finance/tax/TaxReturns.vue'
import AssetsList from '@/views/finance/assets/AssetsList.vue'
import { clickButton, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  cost: Object.fromEntries(['getPeriods', 'getClosingStatus', 'executeClosingWorkbench', 'calculateWIP', 'generateWIPVoucher',
    'executeCostClosing', 'getStatistics', 'getTrend', 'getComposition', 'getVariance', 'getAlerts', 'getAlertSettings',
    'saveAlertSettings', 'getYearlyComparison'].map(name => [name, vi.fn()])),
  banks: vi.fn(), payReturn: vi.fn(), getReturns: vi.fn(), dispose: vi.fn(), getAssets: vi.fn(),
  message: { warning: vi.fn(), error: vi.fn(), success: vi.fn() }, confirm: vi.fn(),
}))
vi.mock('@/api/finance', () => ({ financeApi: { cost: mocks.cost } }))
vi.mock('@/api', () => ({ financeApi: {
  getBankAccounts: mocks.banks, getExpensePaymentAccounts: mocks.banks,
  tax: { getReturns: mocks.getReturns, payReturn: mocks.payReturn, getPaymentAccounts: mocks.banks },
  getAssets: mocks.getAssets, disposeAsset: mocks.dispose,
  getAssetDisposalAccounts: mocks.banks,
  getAssetStats: vi.fn().mockResolvedValue({ data: {} }), getAssetCategories: vi.fn().mockResolvedValue({ data: [] }),
} }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({ isLoaded: true, taxConfig: { incomeTaxRate: 0.25 }, loadSettings: vi.fn() }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ isLoaded: false, getOptions: () => [] }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: vi.fn().mockResolvedValue([]) }))
vi.mock('@/utils/echartsCore', () => ({ echarts: { init: () => ({ setOption() {}, resize() {}, dispose() {} }) } }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const periods = [
  { id: 11, periodName: '2026年09月', isClosed: '1' },
  { id: 12, periodName: '2026年10月', isClosed: '0' },
  { id: 13, periodName: '2026年11月' },
]
const banks = [
  { id: 1, accountName: '美元账户', currencyCode: 'USD', isActive: true, balance: 10000 },
  { id: 2, accountName: '停用人民币账户', currencyCode: 'CNY', isActive: '0', balance: 10000 },
  { id: 3, accountName: '人民币账户', currencyCode: 'CNY', isActive: true, balance: 200 },
]
let wrapper
beforeEach(() => {
  for (const fn of Object.values(mocks.cost)) fn.mockReset().mockResolvedValue({ data: {} })
  mocks.cost.getPeriods.mockResolvedValue({ data: { periods } })
  mocks.cost.getClosingStatus.mockImplementation(async ({ periodId }) => ({ data: { canExecute: true,
    period: { id: periodId, periodName: periods.find(period => period.id === periodId)?.periodName }, checks: [],
    summary: { total: 1, passed: 1, blockers: 0, warnings: 0 } } }))
  mocks.banks.mockReset().mockResolvedValue({ data: { list: banks, total: banks.length } })
  mocks.payReturn.mockReset().mockResolvedValue({ data: {} })
  mocks.getReturns.mockReset().mockResolvedValue({ data: [] })
  mocks.dispose.mockReset().mockResolvedValue({ data: {} })
  mocks.getAssets.mockReset().mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  Object.values(mocks.message).forEach(fn => fn.mockReset())
})
afterEach(() => wrapper?.unmount())
const open = async component => {
  wrapper = mount(component, { global: {
    plugins: [createPinia()], stubs: { ...financeStubs, AssetCostSourcePicker: true }, directives: financeDirectives,
  } })
  await flushPromises()
}

describe('cost period DTO and closed-state handling', () => {
  test('cost closing selects an explicitly open camel period and labels closed periods correctly', async () => {
    await open(CostClosing)
    expect(wrapper.findAll('option').map(option => option.text())).toEqual(['', '2026年09月（已关闭）', '2026年10月', '2026年11月（状态未知）'])
    expect(wrapper.get('select').element.value).toBe('12')
    expect(mocks.cost.getClosingStatus).toHaveBeenCalledWith({ periodId: 12 })
    await clickButton(wrapper, '执行闭环')
    expect(mocks.cost.executeClosingWorkbench).toHaveBeenCalledWith(12)
  })

  test.each([11, 13])('cost closing blocks a closed or unknown period %s even when status says executable', async id => {
    await open(CostClosing)
    await wrapper.get('select').setValue(String(id))
    await flushPromises()
    expect(wrapper.findAll('button').find(button => button.text() === '执行闭环').element.disabled).toBe(true)
    await wrapper.vm.executeClosing()
    expect(mocks.cost.executeClosingWorkbench).not.toHaveBeenCalled()
  })

  test.each([false, 0, '0', 'false'])('dashboard recognizes open DTO flag %s and executes only that period', async flag => {
    mocks.cost.getPeriods.mockResolvedValueOnce({ data: { periods: [{ ...periods[0] }, { ...periods[1], isClosed: flag }] } })
    await open(CostDashboard)
    await clickButton(wrapper, '月末成本结转')
    const dialog = wrapper.get('[data-dialog="月末成本结转"]')
    expect(dialog.get('select').element.value).toBe('12')
    const options = dialog.findAll('option')
    expect(options.find(option => option.element.value === '11').text()).toBe('2026年09月（已关闭）')
    expect(options.find(option => option.element.value === '11').element.disabled).toBe(true)
    await clickButton(dialog, '计算 WIP')
    expect(mocks.cost.calculateWIP).toHaveBeenCalledWith({ periodId: 12 })
  })

  test('dashboard refuses all mutation methods for closed, missing and unknown periods', async () => {
    await open(CostDashboard)
    for (const id of [11, 13, 99]) {
      wrapper.vm.selectedPeriodId = id
      await wrapper.vm.calculateWIP()
      await wrapper.vm.generateWIPVoucher()
      await wrapper.vm.executeCostClosing()
    }
    expect(mocks.cost.calculateWIP).not.toHaveBeenCalled()
    expect(mocks.cost.generateWIPVoucher).not.toHaveBeenCalled()
    expect(mocks.cost.executeCostClosing).not.toHaveBeenCalled()
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  test('dashboard leaves no selected period if every period is closed', async () => {
    mocks.cost.getPeriods.mockResolvedValueOnce({ data: [{ ...periods[0] }] })
    await open(CostDashboard)
    expect(wrapper.vm.selectedPeriodId).toBeNull()
    await wrapper.vm.calculateWIP()
    expect(mocks.cost.calculateWIP).not.toHaveBeenCalled()
  })
})

describe('CNY-only bank operations', () => {
  test('tax payment reaches a CNY account on a later page and rejects an injected USD account', async () => {
    mocks.banks.mockResolvedValueOnce({ data: { list: banks.slice(0, 2), total: 3 } })
      .mockResolvedValueOnce({ data: { list: [banks[2]], total: 3 } })
    await open(TaxReturns)
    await wrapper.vm.handlePay({ id: 8, returnPeriod: '2026-10', returnType: '增值税', taxPayable: 50 })
    await flushPromises()
    expect(mocks.banks).toHaveBeenNthCalledWith(2, { page: 2, limit: 100 })
    expect(wrapper.vm.bankAccounts.map(account => account.id)).toEqual([3])
    expect(wrapper.vm.payForm.bankAccountId).toBe(3)
    const dialog = wrapper.get('[data-dialog="缴纳税款"]')
    expect(dialog.text()).toContain('人民币账户（余额 200.00） · CNY')
    expect(dialog.text()).not.toContain('美元账户')
    wrapper.vm.payForm.bankAccountId = 1
    await wrapper.vm.confirmPay()
    expect(mocks.payReturn).not.toHaveBeenCalled()
    expect(mocks.message.warning).toHaveBeenLastCalledWith('请选择可用的人民币银行账户')
    wrapper.vm.payForm.bankAccountId = 3
    await wrapper.vm.confirmPay()
    expect(mocks.payReturn).toHaveBeenCalledWith(8, expect.objectContaining({ bank_account_id: 3 }))
  })

  test('asset disposal offers only active CNY accounts and validates the selected account before posting', async () => {
    await open(AssetsList)
    wrapper.vm.handleDispose({ id: 7, assetCode: 'FA-7', assetName: '生产设备', netValue: 50, status: 'in_use', auditStatus: 'approved' })
    await flushPromises()
    wrapper.vm.disposeForm.disposeAmount = 100
    wrapper.vm.disposeForm.reason = '设备出售'
    wrapper.vm.disposeForm.bankAccountId = 1
    await flushPromises()
    expect(wrapper.vm.bankAccountOptions.map(account => account.id)).toEqual([3])
    await wrapper.vm.submitDispose()
    expect(mocks.dispose).not.toHaveBeenCalled()
    expect(mocks.message.warning).toHaveBeenLastCalledWith('请选择可用的人民币银行账户')
    wrapper.vm.disposeForm.bankAccountId = 3
    await wrapper.vm.submitDispose()
    expect(mocks.dispose).toHaveBeenCalledWith(7, expect.objectContaining({ disposalAmount: 100, bankAccountId: 3 }))
  })
})
