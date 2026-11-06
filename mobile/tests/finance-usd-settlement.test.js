import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { ActionSheet, Cell, Checkbox, Field, Form } from 'vant'
import ARReceipt from '@/views/finance/CreateARReceipt.vue'
import APPayment from '@/views/finance/CreateAPPayment.vue'
import ARInvoices from '@/views/finance/ARInvoices.vue'
import APInvoices from '@/views/finance/APInvoices.vue'
import ARReceipts from '@/views/finance/ARReceipts.vue'
import APPayments from '@/views/finance/APPayments.vue'
import ARInvoiceDetail from '@/views/finance/ARInvoiceDetail.vue'
import APInvoiceDetail from '@/views/finance/APInvoiceDetail.vue'
import ARReceiptDetail from '@/views/finance/ARReceiptDetail.vue'
import APPaymentDetail from '@/views/finance/APPaymentDetail.vue'
import { apApprovalContextResponse } from './helpers/apPaymentApprovalFixture'

const mocks = vi.hoisted(() => ({ toast: vi.fn(), replace: vi.fn(), api: Object.fromEntries([
  'getARUnpaidInvoices', 'getAPInvoices', 'getARReceiptAccounts', 'getAPPaymentAccounts',
  'createARReceipt', 'createAPPayment', 'getARInvoices', 'getARReceipts', 'getAPPayments',
  'getARInvoiceById', 'getAPInvoiceById', 'getARReceiptById', 'getAPPaymentById',
  'getAPPaymentApprovals',
].map(name => [name, vi.fn()])) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/api', () => ({ financeApi: mocks.api }))
vi.mock('vant', async original => ({ ...await original(), showToast: mocks.toast }))
vi.mock('vue-router', () => ({
  useRouter: () => ({ back: vi.fn(), replace: mocks.replace, push: vi.fn() }),
  useRoute: () => ({ params: { id: 1 }, query: {} }),
  onBeforeRouteLeave: vi.fn(), onBeforeRouteUpdate: vi.fn(),
}))
const invoice = { id: 1, invoiceNumber: 'USD-001', customerName: '美元客户', supplierId: 9, supplierName: '美元供应商',
  currencyCode: 'USD', exchangeRate: '7.12500000', totalAmount: 100, paidAmount: 0, balanceAmount: 100, status: '已确认' }
const bank = { id: 9, accountName: '美元账户', currencyCode: 'USD', isActive: true }
let wrapper
beforeEach(() => {
  Object.values(mocks.api).forEach(mock => mock.mockReset())
  mocks.toast.mockReset(); mocks.replace.mockReset()
  for (const method of ['getARUnpaidInvoices', 'getAPInvoices', 'getARInvoices']) {
    mocks.api[method].mockResolvedValue({ data: { list: [invoice], total: 1 } })
  }
  for (const method of ['getARReceiptAccounts', 'getAPPaymentAccounts']) {
    mocks.api[method].mockResolvedValue({ data: { list: [bank], total: 1 } })
  }
  mocks.api.createARReceipt.mockResolvedValue({ data: { id: 20 } })
  mocks.api.createAPPayment.mockResolvedValue({ data: { id: 20 } })
  mocks.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input))
})
afterEach(() => wrapper?.unmount())
const open = async component => {
  wrapper = shallowMount(component, { global: { renderStubDefaultSlot: true,
    stubs: { UniversalListPage: false }, directives: { permission() {} } } })
  await flushPromises()
}
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const chooseInvoice = async () => {
  await wrapper.vm.openInvoiceSheet()
  await flushPromises()
  wrapper.findAllComponents(Cell).find(cell => cell.props('title') === invoice.invoiceNumber).vm.$emit('click')
  await flushPromises()
}

describe.each([
  ['AR', ARReceipt, 'getARReceiptAccounts', 'createARReceipt', '收款'],
  ['AP', APPayment, 'getAPPaymentAccounts', 'createAPPayment', '付款'],
])('%s USD settlement', (kind, component, accountMethod, createMethod, action) => {
  test('shows original currency, confirmed rate and base reference, then sends an explicitly confirmed settlement', async () => {
    await open(component)
    await chooseInvoice()
    expect(field('结算币种').props('modelValue')).toBe('USD')
    expect(field('支付方式').props('modelValue')).toBe('银行转账')
    expect(wrapper.findComponent(ActionSheet).props('actions').some(item => item.value === 'cash')).toBe(false)
    expect(wrapper.findAllComponents(Cell).find(cell => cell.props('title') === invoice.invoiceNumber).props('value')).toBe('US$100.00')
    expect(field('发票确认汇率').props('modelValue')).toBe('1 USD = 7.125 CNY')
    field(`${action}金额`).vm.$emit('update:modelValue', '12.34')
    await flushPromises()
    expect(field('本位币参考金额').props('modelValue')).toBe('¥87.92')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(mocks.api[createMethod]).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenLastCalledWith('请核对并确认发票汇率')
    wrapper.findComponent(Checkbox).vm.$emit('update:modelValue', true)
    await wrapper.vm.openAccountSheet()
    await flushPromises()
    expect(mocks.api[accountMethod]).toHaveBeenCalledWith(expect.objectContaining({ currencyCode: 'USD', page: 1 }))
    wrapper.findAllComponents(Cell).find(cell => cell.props('title') === bank.accountName).vm.$emit('click')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(mocks.api[createMethod]).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      invoiceId: 1, amount: 12.34, currencyCode: 'USD', exchangeRate: 7.125, paymentMethod: 'bank_transfer', bankAccountId: 9,
    }))
  })

  test('loads later account pages without offering wrong currency or disabled accounts', async () => {
    mocks.api[accountMethod].mockResolvedValueOnce({ data: { list: [
      { id: 3, accountName: '人民币账户', currencyCode: 'CNY' },
      { id: 4, accountName: '停用美元账户', currencyCode: 'USD', isActive: 0 },
    ], total: 3 } }).mockResolvedValueOnce({ data: { list: [bank], total: 3 } })
    await open(component)
    await chooseInvoice()
    await wrapper.vm.openAccountSheet()
    await flushPromises()
    expect(wrapper.vm.availableAccounts).toEqual([])
    expect(wrapper.vm.accountsFinished).toBe(false)
    await wrapper.vm.loadMoreAccounts()
    await flushPromises()
    expect(wrapper.vm.availableAccounts.map(account => account.id)).toEqual([9])
    expect(mocks.api[accountMethod]).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, currencyCode: 'USD' }))
    wrapper.vm.selectAccount({ id: 3, currencyCode: 'CNY' })
    expect(wrapper.vm.form.bankAccountId).toBe('')
    wrapper.vm.selectAccount({ ...bank, isActive: false })
    expect(wrapper.vm.form.bankAccountId).toBe('')
    wrapper.vm.selectAccount(bank)
    expect(wrapper.vm.form.bankAccountId).toBe(9)
  })

  test('switching invoices resets rate confirmation and discards an account with the old currency', async () => {
    await open(component)
    await chooseInvoice()
    wrapper.vm.selectAccount(bank)
    wrapper.vm.form.rateConfirmed = true
    wrapper.vm.selectInvoice({ ...invoice, id: 2, exchangeRate: 7.2 })
    expect(wrapper.vm.form.rateConfirmed).toBe(false)
    expect(wrapper.vm.form.exchangeRate).toBe(7.2)
    wrapper.vm.form.rateConfirmed = true
    wrapper.vm.selectInvoice({ ...invoice, id: 3, currencyCode: 'CNY' })
    expect(wrapper.vm.form).toMatchObject({ rateConfirmed: false, exchangeRate: 1, bankAccountId: '' })
    expect(wrapper.vm.selectedAccount).toBeNull()
  })

  test.each([null, '', 0, -1])('blocks a USD invoice without a valid confirmed exchange rate (%s)', async rate => {
    await open(component)
    wrapper.vm.selectInvoice({ ...invoice, exchangeRate: rate })
    wrapper.vm.selectAccount(bank)
    wrapper.vm.form.rateConfirmed = true
    await wrapper.vm.submitForm()
    expect(mocks.api[createMethod]).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenLastCalledWith('发票确认汇率无效，请先核对发票')
  })

  test('rejects fractional cents and prevents USD cash even if the form state is changed', async () => {
    await open(component)
    await chooseInvoice()
    wrapper.vm.form.amount = '0.001'
    await wrapper.vm.submitForm()
    expect(mocks.api[createMethod]).not.toHaveBeenCalled()
    wrapper.vm.form.amount = '10.00'
    wrapper.vm.form.rateConfirmed = true
    wrapper.vm.form.paymentMethod = 'cash'
    await wrapper.vm.submitForm()
    expect(mocks.api[createMethod]).not.toHaveBeenCalled()
    expect(mocks.toast).toHaveBeenLastCalledWith(`美元${action}须使用美元银行账户`)
  })

  test('a pending or successful USD request cannot be submitted twice', async () => {
    await open(component)
    await chooseInvoice()
    wrapper.vm.form.rateConfirmed = true
    wrapper.vm.selectAccount(bank)
    let finish
    mocks.api[createMethod].mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    const save = wrapper.vm.submitForm()
    await wrapper.vm.submitForm()
    await flushPromises()
    expect(mocks.api[createMethod]).toHaveBeenCalledTimes(1)
    finish({ data: { id: 20 } })
    await save
    await wrapper.vm.submitForm()
    expect(mocks.api[createMethod]).toHaveBeenCalledTimes(1)
  })
})

test.each([
  [ARInvoices, 'getARInvoices'], [APInvoices, 'getAPInvoices'],
  [ARReceipts, 'getARReceipts'], [APPayments, 'getAPPayments'],
])('USD list amounts use USD labels and preserve real zero amounts', async (component, method) => {
  mocks.api[method].mockResolvedValue({ data: { list: [{ ...invoice, amount: 100 }, { ...invoice, id: 2, amount: 0, totalAmount: 0 }], total: 2 } })
  await open(component)
  const cards = wrapper.findAll('.list-card')
  expect(cards[0].text()).toContain('US$100.00')
  expect(cards[1].text()).toContain('US$0.00')
  expect(wrapper.text()).not.toContain('¥')
})

test.each([
  [ARInvoiceDetail, 'getARInvoiceById'], [APInvoiceDetail, 'getAPInvoiceById'],
  [ARReceiptDetail, 'getARReceiptById'], [APPaymentDetail, 'getAPPaymentById'],
])('USD detail and settlement rows use original currency labels', async (component, method) => {
  mocks.api[method].mockResolvedValue({ data: { ...invoice, amount: 100, items: [{ id: 4, amount: 25 }],
    payments: [{ id: 5, amount: 25 }], receipts: [{ id: 5, amount: 25 }] } })
  await open(component)
  expect(wrapper.text()).toContain('US$100.00')
  expect(wrapper.text()).toContain('US$25.00')
  expect(wrapper.text()).not.toContain('¥')
})
