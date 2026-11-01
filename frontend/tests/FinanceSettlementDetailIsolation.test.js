import { createPinia } from 'pinia'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import ARInvoices from '@/views/finance/ar/Invoices.vue'
import APInvoices from '@/views/finance/ap/Invoices.vue'
import Receipts from '@/views/finance/ar/Receipts.vue'
import Payments from '@/views/finance/ap/Payments.vue'
import ThreeWayMatch from '@/views/finance/ap/ThreeWayMatch.vue'
import BankAccounts from '@/views/finance/cash/BankAccounts.vue'
import Reconciliation from '@/views/finance/cash/Reconciliation.vue'
import CashTransactions from '@/views/finance/cash/CashTransactions.vue'
import BankTransactions from '@/views/finance/cash/Transactions.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return {
    api: {
      ...methods(['getARInvoices', 'getARInvoice', 'getARInvoicePayments', 'getAPInvoices', 'getAPInvoice', 'getAPInvoicePayments', 'getReceipts', 'getReceipt', 'getPayments', 'getPayment', 'getBankAccounts', 'getBankAccountsStats', 'listThreeWayMatches', 'getThreeWayMatch', 'confirmThreeWayMatch', 'getCashFlowStatistics']),
      settings: methods(['getOptions']),
      cashTransactions: methods(['getList', 'getStats', 'getOptions']),
      bankTransactions: methods(['getList', 'getTransferRequests']),
      reconciliation: methods(['getPossibleMatches', 'getMatchedTransaction']),
    },
    message: methods(['error', 'warning', 'success', 'info']),
    purchase: methods(['getOrder', 'getOrders']), sales: methods(['getOrder', 'getOrders']),
    print: vi.fn(), preview: vi.fn(), confirm: vi.fn(), push: vi.fn(),
  }
})
vi.mock('@/api', () => ({ financeApi: mocks.api, purchaseApi: mocks.purchase }))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/api/purchase', () => ({ purchaseApi: mocks.purchase }))
vi.mock('@/api/sales', () => ({ salesApi: mocks.sales }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, hasPermission: () => true }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/utils/optionLoaders', () => ({ searchSupplierOptions: async () => [], searchCustomerPageOptions: async () => [], searchMaterialPageOptions: async () => [] }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/services/printService', () => ({ default: { generateByDefaultTemplate: mocks.print, previewDocument: mocks.preview } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const global = {
  config: { warnHandler: () => {} }, components: { AppDialog }, directives: financeDirectives,
  stubs: { ...financeStubs, teleport: true, AppDialog, ElTableColumn: true,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot name="header"/><slot/><slot name="footer"/></section>' },
  },
}
const record = id => ({ id, invoiceNumber: `INV-${id}`, receiptNumber: `RC-${id}`, paymentNumber: `PM-${id}`, matchNo: `MATCH-${id}`, status: '草稿', items: [], totalAmount: 100, paidAmount: 0, balanceAmount: 100 })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const pages = [
  { Page: ARInvoices, get: 'getARInvoice', method: 'handleViewDetails', visible: 'detailsDialogVisible', data: 'invoiceDetails', loading: 'detailLoading', rows: 'invoiceList', title: '发票详情' },
  { Page: APInvoices, get: 'getAPInvoice', method: 'handleViewDetails', visible: 'detailsDialogVisible', data: 'invoiceDetail', loading: 'detailsLoading', rows: 'invoiceList', title: '发票详情查看' },
  { Page: Receipts, get: 'getReceipt', method: 'handleViewDetail', visible: 'detailDialogVisible', data: 'detailData', loading: 'detailLoading', rows: 'receiptList', title: '收款记录详情' },
  { Page: Payments, get: 'getPayment', method: 'handleViewDetail', visible: 'detailDialogVisible', data: 'detailData', loading: 'detailLoading', rows: 'paymentList', title: '付款记录详情' },
  { Page: ThreeWayMatch, get: 'getThreeWayMatch', method: 'openDetail', visible: 'detailVisible', data: 'detail', loading: 'detailLoading', rows: 'list', title: '匹配明细' },
]
let wrapper
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const open = async Page => {
  wrapper = mount(Page, { global: { ...global, plugins: [createPinia()] } })
  await flushPromises()
  return wrapper.vm
}
const reset = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: {} })
  else if (value && typeof value === 'object') reset(value)
})
beforeEach(() => {
  reset(mocks)
  window.__erpUserId = 1
  sessionStorage.clear()
  for (const page of pages) mocks.api[page.get].mockImplementation(async id => ({ data: record(id) }))
  for (const name of ['getARInvoices', 'getAPInvoices', 'getReceipts', 'getPayments', 'listThreeWayMatches']) mocks.api[name].mockResolvedValue({ data: { list: [], total: 0 } })
  for (const name of ['getARInvoicePayments', 'getAPInvoicePayments', 'getBankAccounts']) mocks.api[name].mockResolvedValue({ data: [] })
  mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.bankTransactions.getTransferRequests.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: [], total: 0 } })
  mocks.api.cashTransactions.getOptions.mockResolvedValue({ data: { accounts: { cash: { id: 1 }, income: { sales: { id: 2 } }, expense: { default: { id: 3 } } }, departments: [], customers: [], suppliers: [], employees: [] } })
  mocks.print.mockResolvedValue('<p>发票</p>')
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks(); delete window.__erpUserId; sessionStorage.clear() })

describe.each(pages)('$Page.__name pending details', page => {
  test.each(['resolve', 'reject'])('closing and reopening ignores an old %s', async settle => {
    const vm = await open(page.Page)
    vm[page.rows] = [record(1), record(2)]
    const pending = deferred()
    mocks.api[page.get].mockReturnValueOnce(pending.promise)
    const old = vm[page.method](record(1))
    await nextTick()
    expect(vm[page.visible]).toBe(true)
    expect(vm[page.loading]).toBe(true)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    await vm[page.method](record(2))
    pending[settle](settle === 'resolve' ? { data: record(1) } : new Error('旧详情失败'))
    await old
    expect(vm[page.data].id).toBe(2)
    expect(vm[page.visible]).toBe(true)
    expect(vm[page.loading]).toBe(false)
    expect(mocks.message.error).not.toHaveBeenCalled()
  })

  test('late data cannot reopen a closed window', async () => {
    const vm = await open(page.Page)
    const pending = deferred()
    mocks.api[page.get].mockReturnValueOnce(pending.promise)
    const request = vm[page.method](record(1))
    await nextTick()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    pending.resolve({ data: record(1) })
    await request
    expect(vm[page.visible]).toBe(false)
    expect(vm[page.data]?.id).not.toBe(1)
  })

  test('cached page departure invalidates its detail response', async () => {
    const shown = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => shown.value ? h(page.Page) : null }) }), { global: { ...global, plugins: [createPinia()] } })
    await flushPromises()
    const vm = wrapper.findComponent(page.Page).vm
    const pending = deferred()
    mocks.api[page.get].mockReturnValueOnce(pending.promise)
    const request = vm[page.method](record(1))
    shown.value = false
    await nextTick()
    pending.resolve({ data: record(1) })
    await request
    expect(vm[page.visible]).toBe(false)
    expect(vm[page.data]?.id).not.toBe(1)
  })
})

test.each([
  ...pages.slice(2),
  { ...pages[4], method: 'openEdit' },
])('$Page.__name $method keeps a failed reopening hidden and preserves a successful current session', async page => {
  const vm = await open(page.Page)
  await vm[page.method](record(1))
  await nextTick()
  vm[page.visible] = false
  await nextTick()
  mocks.api[page.get].mockRejectedValueOnce(new Error('重新加载失败'))
  await vm[page.method](record(2))
  await nextTick()
  expect(vm[page.visible]).toBe(false)
  expect(vm[page.data].id).toBe(1)
  expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  await vm[page.method](record(2))
  mocks.api[page.get].mockRejectedValueOnce(new Error('切换失败'))
  await vm[page.method](record(3))
  expect(vm[page.visible]).toBe(true)
  expect(vm[page.data].id).toBe(2)
})

describe.each([
  { Page: ARInvoices, method: 'openRelatedSalesOrderDialog', api: mocks.sales },
  { Page: APInvoices, method: 'openRelatedPurchaseOrderDialog', api: mocks.purchase },
])('$Page.__name related order reopening', page => {
  test.each(['reject', 'missing'])('a latest initial %s cannot expose an order from a closed session', async failure => {
    const vm = await open(page.Page)
    page.api.getOrder.mockImplementation(async id => ({ data: { id, orderNo: `ORDER-${id}` } }))
    await vm[page.method]({ ...record(1), relatedOrderId: 1 })
    await nextTick()
    vm.relatedOrderDialogVisible = false
    await nextTick()
    const pending = deferred()
    page.api.getOrder.mockReturnValueOnce(pending.promise)
    const old = vm[page.method]({ ...record(2), relatedOrderId: 2 })
    if (failure === 'reject') {
      page.api.getOrder.mockRejectedValueOnce(new Error('订单失败'))
      await vm[page.method]({ ...record(3), relatedOrderId: 3 })
    } else {
      page.api.getOrders.mockResolvedValueOnce({ data: [] })
      await vm[page.method]({ ...record(3), relatedOrderNo: 'MISSING' })
    }
    await nextTick()
    expect(vm.relatedOrderDialogVisible).toBe(false)
    expect(vm.relatedOrderLoading).toBe(false)
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    pending.resolve({ data: { id: 2 } })
    await old
    expect(vm.relatedOrderDetail.id).toBe(1)
    await vm[page.method]({ ...record(3), relatedOrderId: 3 })
    page.api.getOrder.mockRejectedValueOnce(new Error('切换失败'))
    await vm[page.method]({ ...record(4), relatedOrderId: 4 })
    expect(vm.relatedOrderDetail.id).toBe(3)
    expect(vm.relatedOrderDialogVisible).toBe(true)
  })
})

describe.each(pages.slice(0, 2))('$Page.__name invoice operations', page => {
  test('navigation hides the previous invoice actions while details load', async () => {
    const vm = await open(page.Page)
    vm.invoiceList = [record(1), record(2)]
    await vm.handleViewDetails(record(1))
    const pending = deferred()
    mocks.api[page.get].mockReturnValueOnce(pending.promise)
    const request = vm.invoiceDetailNavigation.next()
    await nextTick()
    const dialog = wrapper.get(`[data-dialog="${page.title}"]`)
    expect(button(dialog, '编辑').element.closest('[inert]')).not.toBeNull()
    expect(button(dialog, '打印').element.closest('[inert]')).not.toBeNull()
    expect(vm[page.data].id).toBe(1)
    await vm.invoiceDetailNavigation.next()
    expect(mocks.api[page.get]).toHaveBeenCalledTimes(2)
    pending.resolve({ data: record(2) })
    await request
    await nextTick()
    expect(button(dialog, '编辑')).toBeDefined()
    expect(vm[page.data].id).toBe(2)
  })

  test('closing invalidates a pending print preview', async () => {
    const vm = await open(page.Page)
    await vm.handleViewDetails(record(1))
    const pending = deferred()
    mocks.print.mockReturnValueOnce(pending.promise)
    const request = page.Page === ARInvoices ? vm.handlePrint() : vm.printInvoiceDetail()
    await nextTick()
    await button(wrapper.get(`[data-dialog="${page.title}"]`), '关闭').trigger('click')
    pending.resolve('<p>旧发票</p>')
    await request
    expect(mocks.preview).not.toHaveBeenCalled()
  })
})

test.each([pages[2], pages[3]])('$Page.__name closes and opens the correct invoice', async page => {
  const vm = await open(page.Page)
  await vm.handleViewDetail({ ...record(1), invoiceNumber: 'INV-1' })
  vm.jumpToInvoiceFromDetail()
  expect(vm[page.visible]).toBe(false)
  expect(mocks.push).toHaveBeenCalledWith({ path: page.Page === Receipts ? '/finance/ar/invoices' : '/finance/ap/invoices', query: { invoiceNumber: 'INV-1' } })
})

describe('bank account transaction ownership', () => {
  test('initial concurrency after closing cannot expose retained transactions when the latest request fails', async () => {
    const vm = await open(BankAccounts)
    await vm.showTransactions({ id: 1, accountName: '甲' })
    await nextTick()
    vm.transactionsDialogVisible = false
    await nextTick()
    const pending = deferred()
    mocks.api.bankTransactions.getList.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('最新账户失败'))
    const old = vm.showTransactions({ id: 2, accountName: '乙' })
    await vm.showTransactions({ id: 3, accountName: '丙' })
    await nextTick()
    expect(vm.transactionsDialogVisible).toBe(false)
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    pending.resolve({ data: { list: [{ id: 202 }], total: 1 } })
    await old
    expect(vm.transactionAccount.id).toBe(1)
    expect(vm.transactionsList).toEqual([])
    await vm.showTransactions({ id: 3, accountName: '丙' })
    mocks.api.bankTransactions.getList.mockRejectedValueOnce(new Error('切换失败'))
    await vm.showTransactions({ id: 4, accountName: '丁' })
    expect(vm.transactionsDialogVisible).toBe(true)
    expect(vm.transactionAccount.id).toBe(3)
  })

  test.each(['resolve', 'reject'])('late account transaction %s cannot replace the next account', async settle => {
    const vm = await open(BankAccounts)
    const pending = deferred()
    mocks.api.bankTransactions.getList.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ data: { list: [{ id: 202 }], total: 1 } })
    vm.showTransactions({ id: 1, accountName: '甲' })
    vm.showTransactions({ id: 2, accountName: '乙' })
    await flushPromises()
    pending[settle](settle === 'resolve' ? { data: { list: [{ id: 101 }], total: 1 } } : new Error('旧账户失败'))
    await flushPromises()
    expect(vm.selectedAccount.id).toBe(2)
    expect(vm.transactionsList).toEqual([{ id: 202 }])
    expect(mocks.message.error).not.toHaveBeenCalled()
  })
  test('closing discards pending account transactions', async () => {
    const vm = await open(BankAccounts)
    const pending = deferred()
    mocks.api.bankTransactions.getList.mockReturnValueOnce(pending.promise)
    vm.showTransactions({ id: 1, accountName: '甲' })
    await nextTick()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    pending.resolve({ data: { list: [{ id: 101 }], total: 1 } })
    await flushPromises()
    expect(vm.transactionsList).toEqual([])
    expect(vm.transactionsTotal).toBe(0)
  })
})

test('closed reconciliation candidates cannot be reselected by a late response', async () => {
  const vm = await open(Reconciliation)
  vm.selectedAccount = 3
  vm.selectedUnreconciled = [{ id: 99 }]
  const pending = deferred()
  mocks.api.reconciliation.getPossibleMatches.mockReturnValueOnce(pending.promise)
  const request = vm.matchTransaction({ id: 10, status: 'unmatched' })
  await nextTick()
  await wrapper.get('.app-dialog__cancel-pending').trigger('click')
  pending.resolve({ data: [{ id: 99 }] })
  await request
  expect(vm.matchDialogVisible).toBe(false)
  expect(vm.matchingTransactions).toEqual([])
  expect(vm.selectedTransactions).toEqual([])
})

test.each([
  { Page: CashTransactions, nav: 'cashTransactionViewNavigation' },
  { Page: BankTransactions, nav: 'transactionViewNavigation' },
])('$Page.__name locks detail navigation during a current transaction action', async ({ Page, nav }) => {
  const vm = await open(Page)
  vm.transactionList = [record(1), record(2)]
  vm.handleView(record(1))
  vm.actionPending = true
  await nextTick()
  expect(vm[nav].loading).toBe(true)
  vm[nav].next()
  expect(vm.currentTransaction.id).toBe(1)
  vm.actionPending = false
  vm[nav].next()
  expect(vm.currentTransaction.id).toBe(2)
})
