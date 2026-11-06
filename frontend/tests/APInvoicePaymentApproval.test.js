import { createPinia } from 'pinia'
import { defineComponent } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import APInvoices from '@/views/finance/ap/Invoices.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: {
    ...Object.fromEntries([
      'getAPInvoices', 'getAPInvoice', 'getAPInvoicePayments', 'getBankAccounts', 'createPayment',
    ].map(name => [name, vi.fn()])),
    paymentApprovals: Object.fromEntries(['getList', 'getDetail', 'create', 'approve', 'reject'].map(name => [name, vi.fn()])),
  },
  message: Object.fromEntries(['success', 'error', 'warning', 'info'].map(name => [name, vi.fn()])),
}))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/api', () => ({
  financeApi: { settings: { getOptions: async () => ({ data: {} }) } },
  purchaseApi: {},
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 77 }, hasPermission: () => true }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/utils/optionLoaders', () => ({ searchSupplierOptions: async () => [], searchMaterialPageOptions: async () => [] }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message/style/css', () => ({}))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))

// Matching and threshold decisions belong to the shared field's own tests.
// This stub only lets a user select an already approved request through v-model.
const PaymentApprovalField = defineComponent({
  name: 'PaymentApprovalField',
  props: ['modelValue', 'invoiceId', 'amount', 'currencyCode', 'exchangeRate', 'active', 'disabled'],
  emits: ['update:modelValue'],
  template: '<div data-payment-approval><button type="button" :disabled="disabled" @click="$emit(\'update:modelValue\', 41)">选择已批准申请</button></div>',
})

const invoice = overrides => ({
  id: 7, invoiceNumber: 'AP-7', supplierId: 9, supplierName: '美元供应商', status: '已确认',
  invoiceDate: '2026-11-01', dueDate: '2026-11-30', totalAmount: 20000, paidAmount: 2000, balanceAmount: 18000,
  currencyCode: 'USD', exchangeRate: '7.18', items: [], ...overrides,
})
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
let wrapper
const openPage = async () => {
  wrapper = mount(APInvoices, { global: {
    plugins: [createPinia()], directives: financeDirectives,
    stubs: { ...financeStubs, PaymentApprovalField },
  } })
  await flushPromises()
}
const openPayment = async () => {
  const table = wrapper.findAllComponents(financeStubs.ElTable)[0]
  table.vm.$emit('row-click', table.props('data')[0], {}, { target: { closest: () => null } })
  await flushPromises()
  await clickButton(wrapper.get('.journal-actions'), '付款')
  return wrapper.get('[data-dialog="记录付款"]')
}
const fillPayment = async form => {
  await fillField(form, 'paymentDate', '2026-11-06')
  await fillField(form, 'amount', 12500)
  await fillField(form, 'bankAccountId', 4)
  await fillField(form, 'notes', '本次美元供应商付款')
}
const expectedPayment = {
  invoiceId: 7, paymentDate: '2026-11-06', amount: 12500, currencyCode: 'USD', exchangeRate: '7.18',
  paymentMethod: 'bank_transfer', bankAccountId: 4, notes: '本次美元供应商付款',
}
const assertNoApprovalWrites = () => {
  for (const name of ['create', 'approve', 'reject']) {
    expect(mocks.api.paymentApprovals[name]).not.toHaveBeenCalled()
  }
}

beforeEach(() => {
  window.__erpUserId = 77
  sessionStorage.clear()
  for (const mock of [...Object.values(mocks.api).filter(vi.isMockFunction), ...Object.values(mocks.api.paymentApprovals)]) {
    mock.mockReset().mockResolvedValue({ data: {} })
  }
  Object.values(mocks.message).forEach(mock => mock.mockReset())
  mocks.api.getAPInvoices.mockResolvedValue({ data: { list: [invoice()], total: 1 } })
  mocks.api.getAPInvoice.mockResolvedValue({ data: invoice() })
  mocks.api.getAPInvoicePayments.mockResolvedValue({ data: [] })
  mocks.api.getBankAccounts.mockResolvedValue({ data: [
    { id: 3, accountName: '人民币户', currencyCode: 'CNY' },
    { id: 4, bankName: '测试银行', accountName: '美元户', currencyCode: 'USD' },
  ] })
})
afterEach(() => { wrapper?.unmount(); delete window.__erpUserId; sessionStorage.clear() })

describe('应付发票付款审批接线', () => {
  test('仅用户选择的批准ID附带完整原币结算内容，提交期间禁用审批选择', async () => {
    let finish
    mocks.api.createPayment.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await openPage()
    const form = await openPayment()
    const approval = form.getComponent(PaymentApprovalField)
    expect(approval.props()).toMatchObject({
      modelValue: null, invoiceId: 7, amount: 18000, currencyCode: 'USD', exchangeRate: '7.18', active: true, disabled: false,
    })
    await fillPayment(form)
    expect(approval.props('amount')).toBe(12500)
    await clickButton(approval, '选择已批准申请')
    expect(approval.props('modelValue')).toBe(41)
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    button(form, '确认').element.click()
    button(form, '确认').element.click()
    await flushPromises()
    expect(mocks.api.createPayment).toHaveBeenCalledExactlyOnceWith(
      { ...expectedPayment, approvalId: 41 }, { headers: { 'Idempotency-Key': expect.any(String) } },
    )
    expect(approval.props('disabled')).toBe(true)
    assertNoApprovalWrites()
    finish({ data: {} })
    await flushPromises()
    expect(wrapper.find('[data-dialog="记录付款"]').exists()).toBe(false)
    expect(sessionStorage.length).toBe(0)
  })

  test('未知付款结果刷新后原样重放批准ID、结算内容与幂等键', async () => {
    mocks.api.createPayment.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue({ data: { id: 91, replayed: true } })
    await openPage()
    const form = await openPayment()
    await fillPayment(form)
    await clickButton(form.getComponent(PaymentApprovalField), '选择已批准申请')
    await clickButton(form, '确认')
    const original = mocks.api.createPayment.mock.calls[0]
    expect(original[0]).toEqual({ ...expectedPayment, approvalId: 41 })
    expect(form.text()).toContain('上次登记结果尚未确认')
    wrapper.unmount()
    mocks.api.getAPInvoices.mockResolvedValue({ data: {
      list: [invoice({ status: '已付款', paidAmount: 20000, balanceAmount: 0 })], total: 1,
    } })
    await openPage()
    const recovery = wrapper.get('[data-dialog="核对未确认的付款"]')
    expect(recovery.text()).toContain('US$12,500.00')
    await clickButton(recovery, '重试原登记')
    expect(mocks.api.createPayment).toHaveBeenCalledTimes(2)
    expect(mocks.api.createPayment.mock.calls[1]).toEqual(original)
    expect(sessionStorage.length).toBe(0)
    assertNoApprovalWrites()
  })

  test('未选批准ID时保留后端审批拒绝，不自动创建申请、审批或跳过规则', async () => {
    mocks.api.createPayment.mockRejectedValueOnce({ response: { status: 400, data: { message: '大额付款需要审批' } } })
    await openPage()
    const form = await openPayment()
    await fillPayment(form)
    await clickButton(form, '确认')
    expect(mocks.api.createPayment).toHaveBeenCalledExactlyOnceWith(
      expectedPayment, { headers: { 'Idempotency-Key': expect.any(String) } },
    )
    expect(mocks.message.error).toHaveBeenCalledWith(expect.stringContaining('大额付款需要审批'))
    expect(mocks.message.success).not.toHaveBeenCalled()
    expect(wrapper.find('[data-dialog="记录付款"]').exists()).toBe(true)
    expect(sessionStorage.length).toBe(0)
    assertNoApprovalWrites()
  })

  test('关闭后为另一张发票开启的新表单清空原批准ID', async () => {
    await openPage()
    const form = await openPayment()
    await clickButton(form.getComponent(PaymentApprovalField), '选择已批准申请')
    await clickButton(form, '取消')
    wrapper.vm.invoiceList = [invoice({ id: 8, invoiceNumber: 'AP-8' })]
    await flushPromises()
    const reopened = await openPayment()
    expect(reopened.getComponent(PaymentApprovalField).props()).toMatchObject({ modelValue: null, invoiceId: 8, active: true })
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    assertNoApprovalWrites()
  })
})
