import { reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { ActionSheet, Button, Field, Form, showConfirmDialog, showToast } from 'vant'
import CreateCashTransaction from '@/views/finance/CreateCashTransaction.vue'
import ARInvoiceDetail from '@/views/finance/ARInvoiceDetail.vue'
import APInvoiceDetail from '@/views/finance/APInvoiceDetail.vue'
import ARReceiptDetail from '@/views/finance/ARReceiptDetail.vue'
import APPaymentDetail from '@/views/finance/APPaymentDetail.vue'
import { permission } from '@/directives/permission'

const state = vi.hoisted(() => ({ auth: null, api: Object.fromEntries([
  'createCashTransaction', 'getCashTransactionOptions', 'getARInvoiceById', 'getAPInvoiceById', 'getARReceiptById', 'getAPPaymentById',
  'updateARInvoiceStatus', 'updateAPInvoiceStatus', 'voidARReceipt', 'voidAPPayment'
].map(name => [name, vi.fn()])) }))
vi.mock('@/api', () => ({ financeApi: state.api }))
vi.mock('vue-router', () => ({ onBeforeRouteLeave: vi.fn(), onBeforeRouteUpdate: vi.fn(), useRoute: () => ({ params: { id: 1 } }), useRouter: () => ({ replace: vi.fn(), back: vi.fn() }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vant', async original => ({ ...await original(), showConfirmDialog: vi.fn().mockResolvedValue(true), showToast: vi.fn() }))
let wrapper
const open = async component => {
  wrapper = shallowMount(component, { global: { renderStubDefaultSlot: true, directives: { permission } } })
  await flushPromises()
}
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const cashOptions = () => ({
  accounts: { cash: { id: 101 }, income: { sales: { id: 501 }, otherIncome: { id: 505 } }, expense: { default: { id: 560 } } },
  departments: [{ id: 8, name: '财务部' }], costCenters: [{ id: 7, name: '总经办' }],
  customers: [{ id: 9, name: '客户甲' }], suppliers: [{ id: 10, name: '供应商乙' }],
  employees: [{ id: 7, realName: '用户员工', employeeSource: 'user' }]
})
beforeEach(() => {
  for (const fn of Object.values(state.api)) fn.mockReset().mockResolvedValue({ data: { id: 1, status: '草稿' } })
  showConfirmDialog.mockClear()
  showToast.mockClear()
  state.api.getARReceiptById.mockResolvedValue({ data: { id: 1, status: 'normal' } })
  state.api.getAPPaymentById.mockResolvedValue({ data: { id: 1, status: 'normal' } })
  state.api.getCashTransactionOptions.mockImplementation(async () => ({ data: cashOptions() }))
  state.auth = reactive({ permissionsLoaded: true, permissions: ['finance:cash:create', 'finance:cash:view'],
    hasPermission(code) { return this.permissions.includes(code) }, hasChildPermission: () => false })
})
afterEach(() => wrapper?.unmount())

describe('cash transaction writes', () => {
  test('other income consumes the HTTP camel option key and retains the category code', async () => {
    await open(CreateCashTransaction)
    const category = wrapper.findAllComponents(ActionSheet).find(item => item.props('actions')?.some(action => action.value === 'other_income'))
    category.vm.$emit('select', { value: 'other_income' })
    field('金额').vm.$emit('update:modelValue', '12.50')
    field('交易说明').vm.$emit('update:modelValue', '其他收入合同测试')
    await flushPromises()
    expect(wrapper.findAllComponents(Button).find(button => button.text() === '保存交易').props('disabled')).toBe(false)
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: 'other_income', amount: 12.5 }))
  })
  test.each(['NaN', 'Infinity', '-1', '0'])('rejects invalid amount %s before sending the request', async amount => {
    await open(CreateCashTransaction)
    field('金额').vm.$emit('update:modelValue', amount)
    field('交易说明').vm.$emit('update:modelValue', '现金支出')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
  })

  test('duplicate submit events send one financial transaction', async () => {
    const pending = deferred()
    state.api.createCashTransaction.mockReturnValueOnce(pending.promise)
    await open(CreateCashTransaction)
    field('金额').vm.$emit('update:modelValue', '25')
    field('交易说明').vm.$emit('update:modelValue', '现金支出')
    wrapper.findComponent(Form).vm.$emit('submit')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledOnce()
    pending.resolve({ data: { id: 9 } })
    await flushPromises()
  })

  test('uses both configured accounts to require real project and customer values', async () => {
    const options = cashOptions()
    options.accounts.cash = { id: 180, hasProject: '1' }
    options.accounts.income.sales.hasCustomer = true
    state.api.getCashTransactionOptions.mockResolvedValue({ data: options })
    await open(CreateCashTransaction)
    field('金额').vm.$emit('update:modelValue', '25')
    field('交易说明').vm.$emit('update:modelValue', '项目现金收入')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
    field('客户').vm.$emit('click')
    await flushPromises()
    let picker = wrapper.findAllComponents(ActionSheet).find(item => item.props('title') === '选择客户')
    picker.vm.$emit('select', picker.props('actions').find(item => item.value === 9))
    await flushPromises()
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(showToast).toHaveBeenLastCalledWith('请填写项目名称')
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
    field('项目名称').vm.$emit('update:modelValue', '  二期项目  ')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 25, customerId: 9, projectName: '二期项目' }))
  })

  test('expense department, cost center and employee are selected and persisted with the user source', async () => {
    const options = cashOptions()
    options.accounts.expense.default = { id: 560, hasDepartment: true, hasEmployee: true }
    state.api.getCashTransactionOptions.mockResolvedValue({ data: options })
    await open(CreateCashTransaction)
    const typePicker = wrapper.findAllComponents(ActionSheet).find(item => item.props('actions')?.some(action => action.value === 'expense'))
    typePicker.vm.$emit('select', { value: 'expense' })
    await flushPromises()
    field('金额').vm.$emit('update:modelValue', '25')
    field('交易说明').vm.$emit('update:modelValue', '现金支出')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
    for (const [label, id] of [['部门', 8], ['成本中心', 7], ['员工', 7]]) {
      field(label).vm.$emit('click')
      await flushPromises()
      const picker = wrapper.findAllComponents(ActionSheet).find(item => item.props('title') === `选择${label}`)
      picker.vm.$emit('select', picker.props('actions').find(item => item.value === id))
      await flushPromises()
    }
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'expense', category: 'office', departmentId: 8, costCenterId: 7, employeeId: 7, employeeSource: 'user' }))
  })

  test('missing options prevent writes and failed loads can be retried', async () => {
    state.api.getCashTransactionOptions.mockRejectedValueOnce(new Error('辅助选项暂时不可用')).mockResolvedValue({ data: cashOptions() })
    await open(CreateCashTransaction)
    const saveButton = wrapper.findAllComponents(Button).find(button => button.text() === '保存交易')
    expect(saveButton.props('disabled')).toBe(true)
    field('金额').vm.$emit('update:modelValue', '25')
    field('交易说明').vm.$emit('update:modelValue', '现金收款')
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
    wrapper.findAllComponents(Button).find(button => button.text() === '重新加载').vm.$emit('click')
    await flushPromises()
    expect(saveButton.props('disabled')).toBe(false)
    wrapper.findComponent(Form).vm.$emit('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledOnce()
  })
})

describe.each([
  [ARInvoiceDetail, 'finance:ar:approve', 'finance:ar:update'],
  [APInvoiceDetail, 'finance:ap:approve', 'finance:ap:update'],
  [ARReceiptDetail, 'finance:ar:receive', 'finance:ar:update'],
  [APPaymentDetail, 'finance:ap:pay', 'finance:ap:update']
])('finance action permissions', (component, required, unrelated) => {
  test(`requires ${required} and responds to its revocation`, async () => {
    state.auth.permissions = [unrelated]
    await open(component)
    expect(wrapper.find('.action-section').exists()).toBe(false)
    state.auth.permissions = [required]
    await flushPromises()
    expect(wrapper.find('.action-section').exists()).toBe(true)
    state.auth.permissions = []
    await flushPromises()
    expect(wrapper.find('.action-section').exists()).toBe(false)
  })
})

test('invoice confirmation is locked while the confirmation dialog is pending', async () => {
  state.auth.permissions = ['finance:ar:approve']
  const pending = deferred()
  showConfirmDialog.mockReturnValueOnce(pending.promise)
  await open(ARInvoiceDetail)
  const confirm = wrapper.findAllComponents(Button).find(button => button.text() === '确认发票')
  confirm.vm.$emit('click'); confirm.vm.$emit('click')
  await flushPromises()
  expect(showConfirmDialog).toHaveBeenCalledOnce()
  pending.resolve(true)
  await flushPromises()
  expect(state.api.updateARInvoiceStatus).toHaveBeenCalledExactlyOnceWith(1, '已确认')
})
