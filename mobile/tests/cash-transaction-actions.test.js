import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { showConfirmDialog, showToast } from 'vant'
import Detail from '@/views/finance/BankTransactionDetail.vue'

const state = vi.hoisted(() => ({ route: null, auth: null, api: Object.fromEntries([
  'getCashTransaction', 'getBankTransaction', 'submitCashTransaction', 'approveCashTransaction', 'rejectCashTransaction', 'voidCashTransaction'
].map(name => [name, vi.fn()])) }))
vi.mock('@/api', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ back: vi.fn() }) }))
vi.mock('vant', async original => ({ ...await original(), showConfirmDialog: vi.fn(), showToast: vi.fn() }))
let wrapper
let status
beforeEach(() => {
  status = 'draft'
  state.route = reactive({ path: '/finance/cash/cash-transactions/7', params: { id: '7' } })
  state.auth = reactive({ permissions: ['*'], hasPermission(code) { return this.permissions.includes('*') || this.permissions.includes(code) } })
  Object.values(state.api).forEach(fn => fn.mockReset().mockResolvedValue({}))
  state.api.getCashTransaction.mockImplementation(async id => ({ data: { id: Number(id), status, amount: 12.5, type: 'income' } }))
  state.api.getBankTransaction.mockImplementation(async id => ({ data: { id: Number(id), amount: 12.5 } }))
  showConfirmDialog.mockReset().mockResolvedValue(true)
  showToast.mockReset()
})
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = '' })
const open = async () => { wrapper = mount(Detail, { attachTo: document.body, global: { stubs: { teleport: true } } }); await flushPromises() }
const click = async text => { const b = wrapper.findAll('button').find(n => n.text().trim() === text); expect(b).toBeTruthy(); await b.trigger('click'); await flushPromises() }

test('draft submit reloads current record and changes available actions', async () => {
  await open()
  state.api.submitCashTransaction.mockImplementation(async () => { status = 'pending' })
  await click('提交审核')
  expect(state.api.submitCashTransaction).toHaveBeenCalledExactlyOnceWith(7)
  expect(wrapper.text()).toContain('待审核')
  expect(wrapper.text()).toContain('审核通过')
  expect(wrapper.text()).not.toContain('提交审核')
})

test('pending audit requires approval permission rather than update permission', async () => {
  status = 'pending'
  state.auth.permissions = ['finance:cash:update']
  await open()
  expect(wrapper.find('.cash-actions').exists()).toBe(false)
  await wrapper.vm.approveCash()
  expect(state.api.approveCashTransaction).not.toHaveBeenCalled()
  state.auth.permissions = ['finance:cash:approve']
  await flushPromises()
  state.api.approveCashTransaction.mockImplementation(async () => { status = 'approved' })
  await click('审核通过')
  expect(state.api.approveCashTransaction).toHaveBeenCalledExactlyOnceWith(7)
  expect(wrapper.text()).toContain('已批准')
})

test.each([['pending', 'reject', '驳回', '确认驳回', 'rejectCashTransaction', 'rejected'], ['approved', 'void', '作废交易', '确认作废', 'voidCashTransaction', 'void']])(
  '%s validates a reason, sends it and refreshes the result', async (initial, action, label, confirm, method, after) => {
    status = initial
    await open()
    await click(label)
    await click(confirm)
    expect(state.api[method]).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('请填写200字以内的原因')
    await wrapper.find('textarea').setValue(' 核对退回 ')
    state.api[method].mockImplementation(async () => { status = after })
    await click(confirm)
    expect(state.api[method]).toHaveBeenCalledExactlyOnceWith(7, '核对退回')
    expect(wrapper.vm.reasonVisible).toBe(false)
    if (after === 'void') expect(wrapper.find('.content > .cash-actions').exists()).toBe(false)
  })

test('submission holds its lock across confirmation and prevents duplicate writes', async () => {
  let confirm
  showConfirmDialog.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))
  await open()
  await click('提交审核')
  await wrapper.vm.submitCash()
  expect(showConfirmDialog).toHaveBeenCalledTimes(1)
  expect(state.api.submitCashTransaction).not.toHaveBeenCalled()
  confirm(true)
  await flushPromises()
  expect(state.api.submitCashTransaction).toHaveBeenCalledTimes(1)
})

test('route change during confirmation does not submit either record', async () => {
  let confirm
  showConfirmDialog.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))
  await open()
  await click('提交审核')
  state.route.params.id = '8'
  state.route.path = '/finance/cash/cash-transactions/8'
  await flushPromises()
  confirm(true)
  await flushPromises()
  expect(state.api.submitCashTransaction).not.toHaveBeenCalled()
})

test('revoked permission during confirmation blocks the pending write', async () => {
  let confirm
  showConfirmDialog.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))
  await open()
  await click('提交审核')
  state.auth.permissions = []
  confirm(true)
  await flushPromises()
  expect(state.api.submitCashTransaction).not.toHaveBeenCalled()
})

test('bank transaction details expose no cash lifecycle controls', async () => {
  state.route.path = '/finance/cash/bank-transactions/7'
  await open()
  expect(state.api.getBankTransaction).toHaveBeenCalledWith('7')
  expect(wrapper.find('.cash-actions').exists()).toBe(false)
})

test('failed mutation retains current record and permits a deliberate retry', async () => {
  state.api.submitCashTransaction.mockRejectedValueOnce(new Error('connection failed'))
  await open()
  await click('提交审核')
  expect(wrapper.vm.transaction.id).toBe(7)
  expect(showToast).toHaveBeenCalledWith('操作失败，请重试')
  await click('提交审核')
  expect(state.api.submitCashTransaction).toHaveBeenCalledTimes(2)
})
