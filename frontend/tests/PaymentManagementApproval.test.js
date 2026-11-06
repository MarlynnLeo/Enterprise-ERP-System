import { createPinia } from 'pinia'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Payments from '@/views/finance/ap/Payments.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: {
    ...Object.fromEntries([
      'getPayments', 'getPayment', 'getBankAccounts', 'getUnpaidAPInvoices', 'getAPInvoice', 'createPayment', 'voidPayment',
    ].map(name => [name, vi.fn()])),
    paymentApprovals: Object.fromEntries(['getList', 'getDetail', 'create', 'approve', 'reject'].map(name => [name, vi.fn()])),
  },
  message: Object.fromEntries(['success', 'error', 'warning', 'info'].map(name => [name, vi.fn()])),
}))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 77 }, hasPermission: () => true }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message/style/css', () => ({}))
vi.mock('@/components/common/PrintDialog.vue', () => ({ default: { template: '<div />' } }))

// Shared components test authoritative matching and independent review.
// Parent wiring tests only emit an explicit approved selection or open the center.
const PaymentApprovalField = defineComponent({
  name: 'PaymentApprovalField',
  props: ['modelValue', 'invoiceId', 'amount', 'currencyCode', 'exchangeRate', 'active', 'disabled'],
  emits: ['update:modelValue'],
  template: '<div data-payment-approval><button type="button" :disabled="disabled" @click="$emit(\'update:modelValue\', 41)">选择已批准申请</button></div>',
})
const PaymentApprovalCenter = defineComponent({
  name: 'PaymentApprovalCenter',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: '<section v-if="modelValue" data-payment-approval-center><button type="button" @click="$emit(\'update:modelValue\', false)">关闭审批中心</button></section>',
})
const invoices = [
  { id: 7, invoiceNumber: 'AP-CNY', supplierName: '人民币供应商', currencyCode: 'CNY', exchangeRate: 1,
    totalAmount: 80000, paidAmount: 10000, balanceAmount: 70000 },
  { id: 8, invoiceNumber: 'AP-USD', supplierName: '美元供应商', currencyCode: 'USD', exchangeRate: '7.18',
    totalAmount: 20000, paidAmount: 2000, balanceAmount: 18000 },
]
const cases = [
  { currency: 'CNY', invoiceId: 7, amount: 60000, bankAccountId: 3, exchangeRate: 1 },
  { currency: 'USD', invoiceId: 8, amount: 12500, bankAccountId: 4, exchangeRate: '7.18' },
]
const expectedPayment = selected => ({
  id: null, paymentNumber: '', invoiceId: selected.invoiceId, paymentDate: '2026-11-06',
  amount: selected.amount, currencyCode: selected.currency, exchangeRate: selected.exchangeRate,
  paymentMethod: 'bank_transfer', notes: '本次供应商付款', bankAccountId: selected.bankAccountId, referenceNumber: 'BANK-7711',
})
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const assertNoApprovalWrites = () => {
  for (const name of ['create', 'approve', 'reject']) expect(mocks.api.paymentApprovals[name]).not.toHaveBeenCalled()
}
let wrapper
const openPage = async () => {
  wrapper = mount(Payments, { global: {
    plugins: [createPinia()], directives: financeDirectives,
    stubs: { ...financeStubs, PaymentApprovalField, PaymentApprovalCenter, PrintDialog: true, ElSwitch: true },
  } })
  await flushPromises()
}
const openPayment = async () => {
  await clickButton(wrapper, '例外付款录入')
  return wrapper.get('[data-dialog="例外付款录入"]')
}
const fillPayment = async (form, selected) => {
  await fillField(form, 'invoiceId', selected.invoiceId)
  await fillField(form, 'amount', selected.amount)
  await fillField(form, 'paymentDate', '2026-11-06')
  await fillField(form, 'bankAccountId', selected.bankAccountId)
  await fillField(form, 'referenceNumber', 'BANK-7711')
  await fillField(form, 'notes', '本次供应商付款')
}

beforeEach(() => {
  window.__erpUserId = 77
  sessionStorage.clear()
  for (const mock of [...Object.values(mocks.api).filter(vi.isMockFunction), ...Object.values(mocks.api.paymentApprovals)]) {
    mock.mockReset().mockResolvedValue({ data: {} })
  }
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.api.getPayments.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.getUnpaidAPInvoices.mockResolvedValue({ data: invoices })
  mocks.api.getAPInvoice.mockImplementation(async id => ({ data: invoices.find(invoice => invoice.id === id) }))
  mocks.api.getBankAccounts.mockResolvedValue({ data: [
    { id: 3, accountName: '人民币户', currencyCode: 'CNY' },
    { id: 4, accountName: '美元户', currencyCode: 'USD' },
  ] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks(); delete window.__erpUserId; sessionStorage.clear() })

describe('付款管理审批接线', () => {
  test.each(cases)('$currency批准ID保留完整结算内容，同步双击只发送一次幂等付款', async selected => {
    let finish
    mocks.api.createPayment.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await openPage()
    const form = await openPayment()
    await fillPayment(form, selected)
    const approval = form.getComponent(PaymentApprovalField)
    expect(approval.props()).toMatchObject({
      modelValue: null, invoiceId: selected.invoiceId, amount: selected.amount, currencyCode: selected.currency,
      exchangeRate: selected.exchangeRate, active: true, disabled: false,
    })
    await clickButton(approval, '选择已批准申请')
    expect(approval.props('modelValue')).toBe(41)
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    button(form, '确认').element.click()
    button(form, '确认').element.click()
    await flushPromises()
    expect(mocks.api.createPayment).toHaveBeenCalledExactlyOnceWith(
      { ...expectedPayment(selected), approvalId: 41 }, { headers: { 'Idempotency-Key': expect.any(String) } },
    )
    expect(approval.props('disabled')).toBe(true)
    expect(button(form, '取消').element.disabled).toBe(true)
    assertNoApprovalWrites()
    finish({ data: {} })
    await flushPromises()
    expect(wrapper.find('[data-dialog="例外付款录入"]').exists()).toBe(false)
    expect(sessionStorage.length).toBe(0)
  })

  test('没有批准ID时400审批拒绝保留表单，选择已批准申请后显式重试使用新键', async () => {
    mocks.api.createPayment.mockRejectedValueOnce({ response: { status: 400, data: { message: '大额付款需要审批' } } })
    await openPage()
    const form = await openPayment()
    await fillPayment(form, cases[0])
    await clickButton(form, '确认')
    const first = mocks.api.createPayment.mock.calls[0]
    expect(first).toEqual([expectedPayment(cases[0]), { headers: { 'Idempotency-Key': expect.any(String) } }])
    expect(first[0]).not.toHaveProperty('skipApproval')
    expect(first[0]).not.toHaveProperty('approvalId')
    expect(mocks.message.error).toHaveBeenCalledWith('大额付款需要审批')
    expect(mocks.message.success).not.toHaveBeenCalled()
    expect(wrapper.find('[data-dialog="例外付款录入"]').exists()).toBe(true)
    expect(form.get('[data-field="amount"] input').element.value).toBe('60000')
    expect(form.get('[data-field="bankAccountId"] select').element.value).toBe('3')
    expect(form.get('[data-field="referenceNumber"] input').element.value).toBe('BANK-7711')
    expect(button(form, '取消').element.disabled).toBe(false)
    expect(sessionStorage.length).toBe(0)
    await clickButton(form.getComponent(PaymentApprovalField), '选择已批准申请')
    expect(mocks.api.createPayment).toHaveBeenCalledOnce()
    await clickButton(form, '确认')
    expect(mocks.api.createPayment).toHaveBeenCalledTimes(2)
    expect(mocks.api.createPayment.mock.calls[1][0]).toEqual({ ...expectedPayment(cases[0]), approvalId: 41 })
    expect(mocks.api.createPayment.mock.calls[1][1]).not.toEqual(first[1])
    assertNoApprovalWrites()
  })

  test('取消后重新录入清空旧批准ID与原关联发票', async () => {
    await openPage()
    const form = await openPayment()
    await fillPayment(form, cases[0])
    await clickButton(form.getComponent(PaymentApprovalField), '选择已批准申请')
    await clickButton(form, '取消')
    const fresh = await openPayment()
    expect(fresh.getComponent(PaymentApprovalField).props()).toMatchObject({
      modelValue: null, invoiceId: null, amount: 0, currencyCode: 'CNY', exchangeRate: 1, active: true,
    })
    expect(fresh.get('[data-field="invoiceId"] select').element.value).toBe('')
    await fillField(fresh, 'invoiceId', 8)
    expect(fresh.getComponent(PaymentApprovalField).props()).toMatchObject({ modelValue: null, invoiceId: 8, currencyCode: 'USD' })
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    assertNoApprovalWrites()
  })

  test('更换发票向审批字段同步新原币金额和确认汇率，清空旧币种账户', async () => {
    await openPage()
    const form = await openPayment()
    await fillPayment(form, cases[0])
    await fillField(form, 'invoiceId', 8)
    expect(form.getComponent(PaymentApprovalField).props()).toMatchObject({
      invoiceId: 8, amount: 18000, currencyCode: 'USD', exchangeRate: '7.18', active: true,
    })
    expect(form.get('[data-field="bankAccountId"] select').element.value).toBe('')
    expect(form.get('[data-field="发票金额"] input').element.value).toBe('US$20,000.00')
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    assertNoApprovalWrites()
  })

  test('页头显式打开独立审批中心，打开或关闭不会申请、审批或付款', async () => {
    await openPage()
    expect(wrapper.find('[data-payment-approval-center]').exists()).toBe(false)
    await clickButton(wrapper, '付款审批')
    expect(wrapper.getComponent(PaymentApprovalCenter).props('modelValue')).toBe(true)
    await clickButton(wrapper.get('[data-payment-approval-center]'), '关闭审批中心')
    expect(wrapper.find('[data-payment-approval-center]').exists()).toBe(false)
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    assertNoApprovalWrites()
  })
})
