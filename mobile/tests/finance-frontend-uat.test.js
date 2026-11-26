import { mkdirSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, showConfirmDialog, showToast } from 'vant'
import { permission } from '@/directives/permission'
import Accounts from '@/views/finance/Accounts.vue'
import AccountDetail from '@/views/finance/AccountDetail.vue'
import ARInvoiceDetail from '@/views/finance/ARInvoiceDetail.vue'
import APInvoiceDetail from '@/views/finance/APInvoiceDetail.vue'
import ARReceiptDetail from '@/views/finance/ARReceiptDetail.vue'
import APPaymentDetail from '@/views/finance/APPaymentDetail.vue'
import AssetDetail from '@/views/finance/AssetDetail.vue'
import CashAccountDetail from '@/views/finance/CashAccountDetail.vue'
import BankTransactionDetail from '@/views/finance/BankTransactionDetail.vue'
import CashFlowReport from '@/views/finance/CashFlowReport.vue'
import CreateCash from '@/views/finance/CreateCashTransaction.vue'
import CreateAR from '@/views/finance/CreateARReceipt.vue'
import CreateAP from '@/views/finance/CreateAPPayment.vue'
import ARInvoices from '@/views/finance/ARInvoices.vue'
import APInvoices from '@/views/finance/APInvoices.vue'
import ARReceipts from '@/views/finance/ARReceipts.vue'
import APPayments from '@/views/finance/APPayments.vue'
import ARAging from '@/views/finance/ARAging.vue'
import APAging from '@/views/finance/APAging.vue'
import Assets from '@/views/finance/Assets.vue'
import CashAccounts from '@/views/finance/CashAccounts.vue'
import CashTransactions from '@/views/finance/CashTransactionsPage.vue'
import BankTransactions from '@/views/finance/BankTransactions.vue'
import Reconciliation from '@/views/finance/Reconciliation.vue'
import Home from '@/views/finance/Index.vue'
import BalanceSheet from '@/views/finance/BalanceSheet.vue'
import IncomeStatement from '@/views/finance/IncomeStatement.vue'
import Entries from '@/views/finance/Entries.vue'
import EntryDetail from '@/views/finance/EntryDetail.vue'
import { apApprovalContextResponse } from './helpers/apPaymentApprovalFixture'

// All Vue/Vant children, fields, pickers and permission directives are real.
// Boundaries mocked: transport, the current session/router, toast/confirmation.
const state = vi.hoisted(() => ({ route: null, auth: null, leave: vi.fn(), update: vi.fn(), rawGet: vi.fn(),
  router: { back: vi.fn(), go: vi.fn(), push: vi.fn(), replace: vi.fn() },
  api: Object.fromEntries([
    'getAccounts', 'getAccount', 'createAccount', 'updateAccount', 'getEntries', 'getEntry', 'getEntryItems', 'approveEntry',
    'getARInvoices', 'getAPInvoices', 'getARInvoiceById', 'getAPInvoiceById', 'updateARInvoiceStatus', 'updateAPInvoiceStatus',
    'getARReceipts', 'getAPPayments', 'getARReceiptById', 'getAPPaymentById', 'voidARReceipt', 'voidAPPayment',
    'getARUnpaidInvoices', 'getAPUnpaidInvoices', 'getARReceiptAccounts', 'getAPPaymentAccounts', 'createARReceipt', 'createAPPayment',
    'getARAging', 'getAPAging', 'getAssets', 'getAssetById', 'getCashAccounts', 'getCashAccountById', 'getCashTransaction', 'getCashTransactions',
    'getBankTransaction', 'getBankTransactions', 'getReconciliation', 'getCashTransactionOptions', 'createCashTransaction',
    'getBalanceSheet', 'getIncomeStatement', 'getCashFlowStatement', 'getAPPaymentApprovals'
  ].map(name => [name, vi.fn()]))
}))
vi.mock('@/api', () => ({ financeApi: state.api, default: { get: state.rawGet } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => state.router,
  onBeforeRouteLeave: state.leave, onBeforeRouteUpdate: state.update }))
vi.mock('vant', async original => ({ ...await original(), showConfirmDialog: vi.fn(), showToast: vi.fn() }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const account = (id = 1, changes = {}) => ({ id: Number(id), accountCode: `100${id}`, accountName: `科目${id}`, accountType: '资产',
  isDebit: true, isActive: true, currencyCode: 'CNY', hasCustomer: true, parentId: 8, openingDebit: 0, openingCredit: 0, ...changes })
const invoice = (id = 1, changes = {}) => ({ id: Number(id), invoiceNumber: `INV-${id}`, customerId: 8, supplierId: 9,
  customerName: `客户${id}`, supplierName: `供应商${id}`, totalAmount: 100, paidAmount: 0, balanceAmount: 100,
  status: '草稿', currencyCode: 'CNY', exchangeRate: 1, invoiceDate: '2026-10-01', ...changes })
const settlement = (id = 1, changes = {}) => ({ id: Number(id), receiptNumber: `RC-${id}`, paymentNumber: `PM-${id}`,
  customerName: `客户${id}`, supplierName: `供应商${id}`, totalAmount: 25, amount: 25, status: 'normal', currencyCode: 'CNY', ...changes })
const cashOptions = () => ({ accounts: { cash: { id: 100 }, income: { sales: { id: 500 }, otherIncome: { id: 505 } }, expense: { default: { id: 560 } } },
  departments: [], costCenters: [], employees: [], customers: [], suppliers: [] })
const balanceReport = () => ({ summary: { assetsTotal: 1000, liabilitiesTotal: 200, equityTotal: 800, isBalanced: true, balanceDifference: 0 },
  assets: { title: '资产', totalAmount: 1000, items: [] }, liabilities: { title: '负债', totalAmount: 200, items: [] }, equity: { title: '权益', totalAmount: 800, items: [] } })
const incomeReport = () => [
  { code: 'INCOME', name: '营业收入', amount: 200, children: [] }, { code: 'COST', name: '营业成本', amount: -50, children: [] },
  { code: 'EXPENSE', name: '营业费用', amount: -30, children: [] }, { code: 'NET_INCOME', name: '净利润', amount: 120, isCalculated: true }
]
const cashReport = () => [{ id: 1, name: '验收银行账户', lastMonthBalance: 0, currentMonthIncome: 25, currentMonthExpense: 10, currentMonthBalance: 15 }]
const page = list => ({ data: { list, total: list.length } })
let wrapper
const observations = []
beforeEach(() => {
  state.route = reactive({ path: '', params: { id: '1' }, query: {}, meta: {} })
  state.auth = reactive({ permissionsLoaded: true, permissions: ['*'],
    hasPermission(code) { return this.permissions.includes('*') || this.permissions.includes(code) }, hasChildPermission: () => false })
  Object.values(state.api).forEach(fn => fn.mockReset().mockResolvedValue({ data: {} }))
  Object.values(state.router).forEach(fn => fn.mockReset().mockResolvedValue(undefined))
  state.leave.mockReset(); state.update.mockReset(); state.rawGet.mockReset().mockResolvedValue({ data: [] })
  showConfirmDialog.mockReset().mockResolvedValue(true); showToast.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  state.api.getAccounts.mockResolvedValue(page([account()]))
  state.api.getAccount.mockImplementation(async id => ({ data: { account: account(id) } }))
  state.api.getEntryItems.mockResolvedValue({ data: [] })
  for (const kind of ['AR', 'AP']) {
    state.api[`get${kind}InvoiceById`].mockImplementation(async id => ({ data: invoice(id) }))
    state.api[`get${kind}Invoices`].mockResolvedValue(page([invoice()]))
    state.api[`get${kind}UnpaidInvoices`].mockResolvedValue(page([invoice(1, { status: '已确认' })]))
  }
  state.api.getARReceiptById.mockImplementation(async id => ({ data: settlement(id) }))
  state.api.getAPPaymentById.mockImplementation(async id => ({ data: settlement(id) }))
  state.api.getARReceipts.mockResolvedValue(page([settlement()]))
  state.api.getAPPayments.mockResolvedValue(page([settlement()]))
  state.api.getAPPaymentApprovals.mockImplementation(async input => apApprovalContextResponse(input))
  for (const method of ['getARReceiptAccounts', 'getAPPaymentAccounts']) state.api[method].mockResolvedValue(page([{ id: 7, accountName: 'CNY银行', isActive: true, currency: 'CNY' }]))
  state.api.getCashTransactionOptions.mockResolvedValue({ data: cashOptions() })
  for (const method of ['createCashTransaction', 'createARReceipt', 'createAPPayment']) state.api[method].mockResolvedValue({ data: { id: 9 } })
  state.api.getAssetById.mockImplementation(async id => ({ data: { id: Number(id), assetName: `资产${id}`, originalValue: 100, netValue: 90, status: 'in_use' } }))
  state.api.getCashAccountById.mockImplementation(async id => ({ data: { id: Number(id), accountName: `银行${id}`, currency: 'USD', status: 'active', balance: 25 } }))
  state.api.getCashTransaction.mockImplementation(async id => ({ data: { id: Number(id), type: 'income', counterparty: `现金客户${id}`, amount: 25, voucherDisplayNumber: '收-0001', status: 'approved' } }))
  state.api.getBankTransaction.mockImplementation(async id => ({ data: { id: Number(id), transactionType: '转入', relatedParty: `银行客户${id}`, amount: 25, isReconciled: false } }))
  state.api.getCashFlowStatement.mockResolvedValue({ data: cashReport() })
  state.api.getBalanceSheet.mockResolvedValue({ data: balanceReport() })
  state.api.getIncomeStatement.mockResolvedValue({ data: incomeReport() })
})
afterEach(context => {
  observations.push({ name: context.task.name, result: context.task.result?.state || 'unknown', route: JSON.parse(JSON.stringify(state.route)),
    buttons: wrapper?.findAll('button').map(button => ({ text: button.text(), visible: button.isVisible(), disabled: button.attributes('disabled') !== undefined })),
    calls: Object.fromEntries(Object.entries(state.api).filter(([, fn]) => fn.mock.calls.length).map(([name, fn]) => [name, fn.mock.calls])),
    toasts: showToast.mock.calls, navigation: Object.fromEntries(Object.entries(state.router).filter(([, fn]) => fn.mock.calls.length).map(([name, fn]) => [name, fn.mock.calls])) })
  wrapper?.unmount(); wrapper = undefined
  document.body.innerHTML = ''
  vi.useRealTimers()
})
afterAll(() => {
  const directory = resolve(process.cwd(), '../output/finance-frontend-repair-2026-10-24')
  mkdirSync(directory, { recursive: true })
  writeFileSync(`${directory}/mobile-real-click-observations.json`, JSON.stringify({ scope: 'Real mounted Vue/Vant DOM clicks; mocked API, router/auth and confirmation/toast boundaries; no production data writes', observations }, null, 2))
})
const open = async (component, path = '') => {
  state.route.path = path
  wrapper = mount(component, { attachTo: document.body, global: { directives: { permission }, mocks: { $router: state.router, $route: state.route } } })
  await flushPromises()
}
const visibleButton = text => wrapper.findAll('button').find(button => button.text().trim() === text && button.isVisible())
const click = async text => {
  const button = visibleButton(text)
  expect(button, `visible button ${text}`).toBeDefined()
  expect(button.attributes('disabled')).toBeUndefined()
  button.element.click()
  await flushPromises()
}
const field = label => {
  const result = wrapper.findAllComponents(Field).find(item => item.props('label') === label && item.isVisible())
  expect(result, `field ${label}`).toBeDefined()
  return result
}
const input = async (label, value) => {
  await field(label).get('input,textarea').setValue(String(value))
  await flushPromises()
}
const submit = async text => { await click(text); await flushPromises() }
const changeRecord = async (path, id) => { state.route.path = path; state.route.params.id = String(id); await flushPromises() }

describe.each([
  ['AR', ARInvoiceDetail, '/finance/ar/invoices/1', 'finance:ar:approve'],
  ['AP', APInvoiceDetail, '/finance/ap/invoices/1', 'finance:ap:approve']
])('%s invoice controls', (kind, component, path, required) => {
  test('actual confirm cancel, retry and success remove draft controls', async () => {
    showConfirmDialog.mockRejectedValueOnce('cancel')
    await open(component, path)
    await click('确认发票')
    expect(state.api[`update${kind}InvoiceStatus`]).not.toHaveBeenCalled()
    state.api[`update${kind}InvoiceStatus`].mockRejectedValueOnce(new Error('期间暂时关闭'))
    await click('确认发票')
    expect(wrapper.text()).toContain('草稿')
    state.api[`get${kind}InvoiceById`].mockResolvedValueOnce({ data: invoice(1, { status: '已确认' }) })
    await click('确认发票')
    expect(state.api[`update${kind}InvoiceStatus`].mock.calls).toEqual([[1, '已确认'], [1, '已确认']])
    expect(visibleButton('确认发票')).toBeUndefined()
    wrapper.get('.van-nav-bar__left').element.click()
    expect(state.router.go).toHaveBeenCalledWith(-1)
  })
  test('actual void click locks duplicate clicks and a failed reload offers retry', async () => {
    const confirmation = deferred()
    showConfirmDialog.mockReturnValueOnce(confirmation.promise)
    await open(component, path)
    const button = visibleButton('作废发票').element
    button.click(); button.click()
    await flushPromises()
    expect(showConfirmDialog).toHaveBeenCalledOnce()
    state.api[`get${kind}InvoiceById`].mockRejectedValueOnce(new Error('网络断开'))
    confirmation.resolve(true)
    await flushPromises()
    expect(state.api[`update${kind}InvoiceStatus`]).toHaveBeenCalledExactlyOnceWith(1, '已取消')
    expect(visibleButton('作废发票')).toBeUndefined()
    state.api[`get${kind}InvoiceById`].mockResolvedValueOnce({ data: invoice(1, { status: '已取消' }) })
    await click('重新加载')
    expect(wrapper.text()).toContain('已取消')
    expect(visibleButton('作废发票')).toBeUndefined()
  })
  test('permission revoked while the confirmation is open prevents the write', async () => {
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    await open(component, path)
    await click('确认发票')
    state.auth.permissions = []
    pending.resolve(true)
    await flushPromises()
    expect(state.api[`update${kind}InvoiceStatus`]).not.toHaveBeenCalled()
    expect(visibleButton('确认发票')).toBeUndefined()
    state.auth.permissions = [required]
    await flushPromises()
    expect(visibleButton('确认发票')).toBeDefined()
  })
  test('changing document before confirming never operates on the old invoice', async () => {
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    await open(component, path)
    await click('作废发票')
    await changeRecord(path.replace('/1', '/2'), 2)
    pending.resolve(true)
    await flushPromises()
    expect(state.api[`update${kind}InvoiceStatus`]).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('INV-2')
  })
})

describe.each([
  ['AR', ARReceiptDetail, '/finance/ar/receipts/1', '收款', 'ARReceipt', 'finance:ar:receive'],
  ['AP', APPaymentDetail, '/finance/ap/payments/1', '付款', 'APPayment', 'finance:ap:pay']
])('%s settlement controls', (kind, component, path, label, api, required) => {
  test('actual popup cancel retains record; reason and final confirmation are required', async () => {
    await open(component, path)
    await click(`作废${label}`)
    await click('取消')
    expect(state.api[`void${api}`]).not.toHaveBeenCalled()
    await click(`作废${label}`)
    await click('确认作废')
    expect(showConfirmDialog).not.toHaveBeenCalled()
    const reason = wrapper.findAll('textarea').find(item => item.isVisible())
    await reason.setValue('录入错误')
    showConfirmDialog.mockRejectedValueOnce('cancel')
    await click('确认作废')
    expect(state.api[`void${api}`]).not.toHaveBeenCalled()
    expect(reason.element.value).toBe('录入错误')
    state.api[`void${api}`].mockRejectedValueOnce(new Error('已对账，请先取消对账'))
    await click('确认作废')
    expect(reason.element.value).toBe('录入错误')
    state.api[`get${api}ById`].mockResolvedValueOnce({ data: settlement(1, { status: 'void' }) })
    await click('确认作废')
    expect(state.api[`void${api}`].mock.calls).toEqual([[1, '录入错误'], [1, '录入错误']])
    expect(visibleButton(`作废${label}`)).toBeUndefined()
    expect(wrapper.text()).toContain('已作废')
  })
  test('double click plus failed reload cannot expose an already voided transaction', async () => {
    await open(component, path)
    await click(`作废${label}`)
    await wrapper.get('textarea').setValue('重复记录')
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    const button = visibleButton('确认作废').element
    button.click(); button.click()
    await flushPromises()
    expect(showConfirmDialog).toHaveBeenCalledOnce()
    state.api[`get${api}ById`].mockRejectedValueOnce(new Error('重新读取失败'))
    pending.resolve(true)
    await flushPromises()
    expect(state.api[`void${api}`]).toHaveBeenCalledExactlyOnceWith(1, '重复记录')
    expect(visibleButton(`作废${label}`)).toBeUndefined()
    state.api[`get${api}ById`].mockResolvedValueOnce({ data: settlement(1, { status: '已作废' }) })
    await click('重新加载')
    expect(wrapper.text()).toContain('已作废')
  })
  test('late confirmation is blocked by permission revocation or a different document', async () => {
    await open(component, path)
    await click(`作废${label}`)
    await wrapper.get('textarea').setValue('错误记录')
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    await click('确认作废')
    state.auth.permissions = []
    pending.resolve(true)
    await flushPromises()
    expect(state.api[`void${api}`]).not.toHaveBeenCalled()
    state.auth.permissions = [required]
    await flushPromises()
    const next = deferred()
    showConfirmDialog.mockReturnValueOnce(next.promise)
    await click('确认作废')
    await changeRecord(path.replace('/1', '/2'), 2)
    next.resolve(true)
    await flushPromises()
    expect(state.api[`void${api}`]).not.toHaveBeenCalled()
  })
  test.each(['void', '已作废', 'pending', 'unknown'])('status %s never offers void', async status => {
    state.api[`get${api}ById`].mockResolvedValueOnce({ data: settlement(1, { status }) })
    await open(component, path)
    expect(visibleButton(`作废${label}`)).toBeUndefined()
  })
})

const detailCases = [
  ['account', AccountDetail, '/finance/gl/accounts/1', 'getAccount', id => ({ data: { account: account(id) } }), '科目2'],
  ['AR invoice', ARInvoiceDetail, '/finance/ar/invoices/1', 'getARInvoiceById', id => ({ data: invoice(id) }), 'INV-2'],
  ['AP invoice', APInvoiceDetail, '/finance/ap/invoices/1', 'getAPInvoiceById', id => ({ data: invoice(id) }), 'INV-2'],
  ['receipt', ARReceiptDetail, '/finance/ar/receipts/1', 'getARReceiptById', id => ({ data: settlement(id) }), 'RC-2'],
  ['payment', APPaymentDetail, '/finance/ap/payments/1', 'getAPPaymentById', id => ({ data: settlement(id) }), 'PM-2'],
  ['asset', AssetDetail, '/finance/assets/1', 'getAssetById', id => ({ data: { id: Number(id), assetName: `资产${id}` } }), '资产2'],
  ['bank account', CashAccountDetail, '/finance/cash/accounts/1', 'getCashAccountById', id => ({ data: { id: Number(id), accountName: `银行${id}` } }), '银行2'],
  ['bank', BankTransactionDetail, '/finance/cash/bank-transactions/1', 'getBankTransaction', id => ({ data: { id: Number(id), relatedParty: `银行客户${id}` } }), '银行客户2'],
  ['cash', BankTransactionDetail, '/finance/cash/cash-transactions/1', 'getCashTransaction', id => ({ data: { id: Number(id), counterparty: `现金客户${id}` } }), '现金客户2']
]
describe.each(detailCases)('%s detail recovery', (label, component, path, method, response, title) => {
  test('failed load has an actual retry button and current data', async () => {
    state.api[method].mockRejectedValueOnce(new Error('离线'))
    await open(component, path)
    expect(wrapper.text()).toContain('离线')
    await click('重新加载')
    expect(state.api[method]).toHaveBeenCalledTimes(2)
    expect(visibleButton('重新加载')).toBeUndefined()
  })
  test('route changes reload and an older response never overwrites the new record', async () => {
    const older = deferred()
    state.api[method].mockReturnValueOnce(older.promise).mockImplementation(async id => response(id))
    await open(component, path)
    await changeRecord(path.replace('/1', '/2'), 2)
    expect(wrapper.text()).toContain(title)
    older.resolve(response(1))
    await flushPromises()
    expect(wrapper.text()).toContain(title)
    expect(state.api[method].mock.calls.map(args => String(args[0]))).toEqual(['1', '2'])
  })
})

describe('account create/edit controls', () => {
  test('actual account search matches either code or name and keeps the selected type filter', async () => {
    state.api.getAccounts.mockResolvedValue(page([
      account(1, { accountCode: '1001', accountName: '库存现金' }),
      account(2, { accountCode: '2001', accountName: '其他现金', accountType: '负债' })
    ]))
    await open(Accounts, '/finance/gl/accounts')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    await wrapper.get('.van-search input').setValue('现金')
    await vi.advanceTimersByTimeAsync(301)
    await flushPromises()
    expect(wrapper.findAll('.list-card')).toHaveLength(2)
    wrapper.findAll('.filter-chip').find(chip => chip.text().startsWith('资产')).element.click()
    await flushPromises()
    expect(wrapper.findAll('.list-card')).toHaveLength(1)
    expect(wrapper.get('.list-card').text()).toContain('1001')
    await wrapper.get('.van-search input').setValue('1001')
    await vi.advanceTimersByTimeAsync(301)
    await flushPromises()
    expect(wrapper.findAll('.list-card')).toHaveLength(1)
  })
  test('list add opens a real form, validates, resolves parent ID, saves once and refreshes', async () => {
    await open(Accounts, '/finance/gl/accounts')
    wrapper.get('button[aria-label="新建科目"]').element.click()
    await flushPromises()
    await submit('创建科目')
    expect(state.api.createAccount).not.toHaveBeenCalled()
    await input('科目代码', ' 1009 ')
    await input('科目名称', '备用金')
    field('科目类型').element.click()
    await flushPromises()
    await click('确认')
    expect(field('科目类型').get('input').element.value).toBe('资产')
    await input('上级科目', '1000')
    state.api.getAccounts.mockImplementation(async query => query?.accountCode ? page([account(8, { accountCode: '1000' })]) : page([account()]))
    const pending = deferred()
    state.api.createAccount.mockReturnValueOnce(pending.promise)
    const button = visibleButton('创建科目').element
    button.click(); button.click()
    await flushPromises()
    expect(state.api.createAccount).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ accountCode: '1009', accountName: '备用金', parentId: 8, isDebit: 1 }))
    const reads = state.api.getAccounts.mock.calls.length
    pending.resolve({ data: { accountId: 9 } })
    await flushPromises()
    expect(state.api.getAccounts.mock.calls.length).toBe(reads + 1)
    expect(visibleButton('创建科目')).toBeUndefined()
  })
  test('edit button opens actual edit, keeps metadata and parent on retry, then reloads the detail', async () => {
    await open(AccountDetail, '/finance/gl/accounts/1')
    expect(wrapper.get('.hero-code').text()).toBe('1001')
    await click('编辑科目')
    expect(field('科目代码').get('input').attributes('readonly')).toBeDefined()
    await input('科目名称', '备用现金')
    state.api.updateAccount.mockRejectedValueOnce(new Error('科目暂时锁定'))
    await submit('更新科目')
    expect(field('科目名称').get('input').element.value).toBe('备用现金')
    state.api.getAccount.mockResolvedValueOnce({ data: { account: account(1, { accountName: '备用现金' }) } })
    await submit('更新科目')
    expect(state.api.updateAccount).toHaveBeenLastCalledWith(1, expect.objectContaining({ accountName: '备用现金', parentId: 8, currencyCode: 'CNY', isDebit: 1, isActive: 1 }))
    expect(state.api.updateAccount.mock.lastCall[1]).not.toHaveProperty('hasCustomer')
    expect(wrapper.get('.hero-name').text()).toBe('备用现金')
    expect(visibleButton('更新科目')).toBeUndefined()
    expect(state.router.go).not.toHaveBeenCalled()
  })
  test('cancel asks to discard edits, rejection retains form and permission revocation stops save', async () => {
    await open(AccountDetail, '/finance/gl/accounts/1')
    await click('编辑科目')
    await input('科目名称', '尚未保存')
    showConfirmDialog.mockRejectedValueOnce('cancel')
    await click('取消')
    expect(field('科目名称').get('input').element.value).toBe('尚未保存')
    state.auth.permissions = ['finance:accounts:view']
    await submit('更新科目')
    expect(state.api.updateAccount).not.toHaveBeenCalled()
    await click('取消')
    expect(visibleButton('更新科目')).toBeUndefined()
  })
  test('unauthorized list and detail cannot open create or edit controls', async () => {
    state.auth.permissions = ['finance:accounts:view']
    await open(Accounts, '/finance/gl/accounts')
    expect(wrapper.get('button[aria-label="新建科目"]').isVisible()).toBe(false)
    wrapper.get('button[aria-label="新建科目"]').element.click()
    await flushPromises()
    expect(visibleButton('创建科目')).toBeUndefined()
    wrapper.unmount()
    await open(AccountDetail, '/finance/gl/accounts/1')
    expect(visibleButton('编辑科目')).toBeUndefined()
  })
})

describe('cash create controls', () => {
  const fill = async () => { await input('金额', '25.50'); await input('交易说明', '验收现金交易') }
  test('real type/category pickers, failed save retry and navigation failure keep one successful record', async () => {
    await open(CreateCash, '/finance/cash/cash-transactions/create')
    field('交易类型').element.click()
    await flushPromises()
    await click('支出')
    expect(field('交易分类').get('input').element.value).toBe('办公支出')
    field('交易分类').element.click()
    await flushPromises()
    await click('差旅支出')
    await fill()
    state.api.createCashTransaction.mockRejectedValueOnce(new Error('期间关闭'))
    await submit('保存交易')
    expect(field('金额').get('input').element.value).toBe('25.50')
    state.router.replace.mockRejectedValueOnce(new Error('导航中断'))
    await submit('保存交易')
    expect(state.api.createCashTransaction.mock.lastCall[0]).toMatchObject({ type: 'expense', category: 'travel', amount: 25.5 })
    expect(visibleButton('保存交易').attributes('disabled')).toBeDefined()
    visibleButton('保存交易').element.click()
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledTimes(2)
    expect(showToast).toHaveBeenLastCalledWith('现金交易已创建，页面跳转失败，请从现金交易列表查看')
    expect(await state.leave.mock.calls[0][0]()).toBe(true)
  })
  test('cash duplicate clicks lock synchronously; dirty and busy route guards protect the form', async () => {
    await open(CreateCash, '/finance/cash/cash-transactions/create')
    await fill()
    showConfirmDialog.mockRejectedValueOnce('cancel')
    expect(await state.leave.mock.calls[0][0]()).toBe(false)
    const pending = deferred()
    state.api.createCashTransaction.mockReturnValueOnce(pending.promise)
    const button = visibleButton('保存交易').element
    button.click(); button.click()
    await flushPromises()
    expect(state.api.createCashTransaction).toHaveBeenCalledOnce()
    expect(await state.leave.mock.calls[0][0]()).toBe(false)
    pending.resolve({ data: { id: 9 } })
    await flushPromises()
    expect(await state.leave.mock.calls[0][0]()).toBe(true)
  })
  test.each(['0', '-2', '1.234'])('amount %s is rejected without a write', async amount => {
    await open(CreateCash, '/finance/cash/cash-transactions/create')
    await input('金额', amount); await input('交易说明', '现金交易')
    await submit('保存交易')
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
  })
  test('action only user returns to finance home after success; revoked permission prevents write', async () => {
    state.auth.permissions = ['finance:cash:create']
    await open(CreateCash, '/finance/cash/cash-transactions/create')
    await fill()
    state.auth.permissions = []
    await flushPromises()
    expect(visibleButton('保存交易')).toBeUndefined()
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(state.api.createCashTransaction).not.toHaveBeenCalled()
    state.auth.permissions = ['finance:cash:create']
    await flushPromises()
    await submit('保存交易')
    expect(state.router.replace).toHaveBeenCalledExactlyOnceWith('/finance')
  })
})

const listCases = [
  ['accounts', Accounts, '/finance/gl/accounts', 'getAccounts', account(), '/finance/gl/accounts/1'],
  ['entries', Entries, '/finance/gl/entries', 'getEntries', { id: 1, entryNumber: 'GL-1', isPosted: false, status: 'draft', totalDebit: 25 }, '/finance/gl/entries/1'],
  ['AR invoices', ARInvoices, '/finance/ar/invoices', 'getARInvoices', invoice(), '/finance/ar/invoices/1'],
  ['AP invoices', APInvoices, '/finance/ap/invoices', 'getAPInvoices', invoice(), '/finance/ap/invoices/1'],
  ['receipts', ARReceipts, '/finance/ar/receipts', 'getARReceipts', settlement(), '/finance/ar/receipts/1'],
  ['payments', APPayments, '/finance/ap/payments', 'getAPPayments', settlement(), '/finance/ap/payments/1'],
  ['AR aging', ARAging, '/finance/ar/aging', 'getARAging', { customerId: 8, customerName: '客户甲', totalAmount: 25, within30Days: 10, currentAmount: 15 }, '/finance/ar/invoices?customerId=8'],
  ['AP aging', APAging, '/finance/ap/aging', 'getAPAging', { supplierId: 9, supplierName: '供应商乙', totalAmount: 25, within30Days: 10, over90Days: 15 }, '/finance/ap/invoices?supplierId=9'],
  ['assets', Assets, '/finance/assets/list', 'getAssets', { id: 1, assetName: '设备甲', assetCode: 'FA-1', originalValue: 100, netValue: 90, status: 'in_use' }, '/finance/assets/1'],
  ['cash accounts', CashAccounts, '/finance/cash/accounts', 'getCashAccounts', { id: 1, accountName: '美元银行', currency: 'USD', balance: 25 }, '/finance/cash/accounts/1'],
  ['cash transactions', CashTransactions, '/finance/cash/cash-transactions', 'getCashTransactions', { id: 1, description: '现金交易', type: 'income', amount: 25 }, '/finance/cash/cash-transactions/1'],
  ['bank transactions', BankTransactions, '/finance/cash/bank-transactions', 'getBankTransactions', { id: 1, relatedParty: '客户甲', transactionType: '转入', amount: 25, isReconciled: false }, '/finance/cash/bank-transactions/1'],
  ['reconciliation', Reconciliation, '/finance/cash/reconciliation', 'getReconciliation', { id: 1, relatedParty: '客户甲', transactionType: '转入', amount: 25 }, '/finance/cash/bank-transactions/1']
]
describe.each(listCases)('%s list navigation and recovery', (label, component, path, method, item, target) => {
  test('actual failed-list retry, card click and return reach the expected detail', async () => {
    state.api[method].mockRejectedValueOnce(new Error('离线')).mockResolvedValue(page([item]))
    await open(component, path)
    // jsdom has no layout; make Vant recognize the list as a visible scroll surface.
    wrapper.get('.van-list').element.style.position = 'fixed'
    wrapper.get('.van-list__error-text').element.click()
    await flushPromises()
    expect(state.api[method]).toHaveBeenCalledTimes(2)
    wrapper.get('.list-card').element.click()
    await flushPromises()
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith(target)
    wrapper.get('.van-nav-bar__left').element.click()
    expect(state.router.back).toHaveBeenCalledOnce()
    if (label === 'cash accounts') expect(wrapper.text()).toContain('US$25.00')
    if (label === 'cash transactions') expect(wrapper.text()).toContain('收入')
  })
})

describe.each([
  [ARReceipts, '/finance/ar/receipts', 'finance:ar:receive', '新建收款', '/finance/ar/receipts/create'],
  [APPayments, '/finance/ap/payments', 'finance:ap:pay', '新建付款', '/finance/ap/payments/create'],
  [CashTransactions, '/finance/cash/cash-transactions', 'finance:cash:create', '新建现金交易', '/finance/cash/cash-transactions/create']
])('create entry permissions', (component, path, required, label, target) => {
  test(`${label} opens only with its action permission`, async () => {
    await open(component, path)
    const button = wrapper.get(`button[aria-label="${label}"]`)
    button.element.click()
    expect(state.router.push).toHaveBeenCalledExactlyOnceWith(target)
    state.auth.permissions = ['finance:ar:view', 'finance:ap:view', 'finance:cash:view']
    await flushPromises()
    expect(button.isVisible()).toBe(false)
    button.element.click()
    expect(state.router.push).toHaveBeenCalledTimes(1)
    state.auth.permissions.push(required)
    await flushPromises()
    expect(button.isVisible()).toBe(true)
  })
})

test.each([
  [ARInvoices, '/finance/ar/invoices', 'customerId', 'getARInvoices', '8'],
  [APInvoices, '/finance/ap/invoices', 'supplierId', 'getAPInvoices', '9']
])('aging drilldown is loaded, and switching the party query resets the list', async (component, path, key, method, party) => {
  state.route.query = { [key]: party }
  await open(component, path)
  expect(state.api[method]).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: party }))
  state.route.query = { [key]: '18' }
  await flushPromises()
  expect(state.api[method]).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: '18', page: 1 }))
})

test.each([
  [ARReceipts, '/finance/ar/receipts', 'getARReceipts', 'keyword'],
  [APPayments, '/finance/ap/payments', 'getAPPayments', 'keyword'],
  [ARAging, '/finance/ar/aging', 'getARAging', 'customerName'],
  [APAging, '/finance/ap/aging', 'getAPAging', 'supplierName']
])('actual search input sends the backend query contract', async (component, path, method, key) => {
  state.api[method].mockResolvedValue(page([]))
  await open(component, path)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await wrapper.get('.van-search input').setValue('  验收客户  ')
  await vi.advanceTimersByTimeAsync(301)
  await flushPromises()
  expect(state.api[method]).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: '验收客户' }))
  expect(state.api[method].mock.lastCall[0]).not.toHaveProperty('search')
})

describe.each([
  ['AR', CreateAR, '/finance/ar/receipts/create', '应收发票', '收款', 'getARUnpaidInvoices', 'getARReceiptAccounts', 'createARReceipt', 'finance:ar:receive'],
  ['AP', CreateAP, '/finance/ap/payments/create', '应付发票', '付款', 'getAPInvoices', 'getAPPaymentAccounts', 'createAPPayment', 'finance:ap:pay']
])('%s create receipt/payment', (kind, component, path, invoiceLabel, label, invoiceMethod, accountsMethod, createMethod, required) => {
  const chooseInvoice = async () => {
    field(invoiceLabel).element.click()
    await flushPromises()
    const option = wrapper.findAll('.selection-options .van-cell').find(item => item.isVisible() && item.text().includes('INV-1'))
    expect(option).toBeDefined()
    option.element.click()
    await flushPromises()
  }
  const chooseBank = async () => {
    field('支付方式').element.click()
    await flushPromises()
    await click('银行转账')
    field(`${label}账户`).element.click()
    await flushPromises()
    const option = wrapper.findAll('.selection-options .van-cell').find(item => item.isVisible() && item.text().includes('CNY银行'))
    expect(option).toBeDefined()
    option.element.click()
    await flushPromises()
  }
  test('actual invoice and account clicks save a partial amount, retry errors and lock successful resubmission', async () => {
    await open(component, path)
    await chooseInvoice()
    expect(field(`${label}金额`).get('input').element.value).toBe('100')
    await input(`${label}金额`, '101')
    await submit(`保存${label}`)
    expect(state.api[createMethod]).not.toHaveBeenCalled()
    await input(`${label}金额`, '25')
    await chooseBank()
    state.api[createMethod].mockRejectedValueOnce(new Error('银行账户暂时锁定'))
    await submit(`保存${label}`)
    expect(field(`${label}金额`).get('input').element.value).toBe('25')
    const pending = deferred()
    state.api[createMethod].mockReturnValueOnce(pending.promise)
    state.router.replace.mockRejectedValueOnce(new Error('导航失败'))
    const save = visibleButton(`保存${label}`).element
    save.click(); save.click()
    await flushPromises()
    expect(state.api[createMethod]).toHaveBeenCalledTimes(2)
    expect(state.api[createMethod].mock.lastCall[0]).toMatchObject({ invoiceId: 1, amount: 25, paymentMethod: 'bank_transfer', bankAccountId: 7 })
    expect(await state.leave.mock.calls[0][0]()).toBe(false)
    pending.resolve({ data: { id: 9 } })
    await flushPromises()
    save.click()
    await flushPromises()
    expect(state.api[createMethod]).toHaveBeenCalledTimes(2)
    expect(showToast).toHaveBeenLastCalledWith(`${label}已创建，页面跳转失败，请从${label}列表查看`)
    expect(await state.leave.mock.calls[0][0]()).toBe(true)
  })
  test('actual failed picker retry, load more and close preserve the selected invoice', async () => {
    state.api[invoiceMethod].mockRejectedValueOnce(new Error('离线')).mockImplementation(async ({ page: number }) => ({ data: { list: [invoice(number, { status: '已确认' })], total: 2 } }))
    await open(component, path)
    field(invoiceLabel).element.click()
    await flushPromises()
    await click('加载失败，点击重试')
    await click('加载更多')
    expect(state.api[invoiceMethod]).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 }))
    const option = wrapper.findAll('.selection-options .van-cell').find(item => item.isVisible() && item.text().includes('INV-1'))
    option.element.click()
    await flushPromises()
    field(invoiceLabel).element.click()
    await flushPromises()
    const close = wrapper.findAll('.van-nav-bar__right').find(item => item.isVisible())
    close.element.click()
    await flushPromises()
    expect(field(invoiceLabel).get('input').element.value).toContain('INV-1')
    expect(state.api[createMethod]).not.toHaveBeenCalled()
  })
  test('revoked create permission blocks actual form submit and action-only success has an accessible destination', async () => {
    state.auth.permissions = [required]
    await open(component, path)
    await chooseInvoice()
    state.auth.permissions = []
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(state.api[createMethod]).not.toHaveBeenCalled()
    state.auth.permissions = [required]
    await flushPromises()
    await submit(`保存${label}`)
    expect(state.router.replace).toHaveBeenCalledExactlyOnceWith('/finance')
  })
})

describe('reports and home controls', () => {
  test.each([
    [BalanceSheet, '/finance/reports/balance-sheet', 'getBalanceSheet', '重新加载报表', balanceReport, '¥1,000.00'],
    [IncomeStatement, '/finance/reports/income-statement', 'getIncomeStatement', '重新加载报表', incomeReport, '¥200.00'],
    [CashFlowReport, '/finance/reports/cash-flow', 'getCashFlowStatement', '重新加载', cashReport, '¥15.00']
  ])('actual retry loads real amounts and return remains usable', async (component, path, method, retry, response, amount) => {
    state.api[method].mockRejectedValueOnce(new Error('报表离线')).mockResolvedValue({ data: response() })
    await open(component, path)
    await click(retry)
    expect(wrapper.text()).toContain(amount)
    expect(state.api[method]).toHaveBeenCalledTimes(2)
    wrapper.get('.van-nav-bar__left').element.click()
    expect(state.router.go).toHaveBeenCalledWith(-1)
  })
  test('balance sheet date cancel leaves query unchanged; confirm regenerates the report', async () => {
    await open(BalanceSheet, '/finance/reports/balance-sheet')
    wrapper.get('.date-value').element.click()
    await flushPromises()
    await click('取消')
    expect(state.api.getBalanceSheet).toHaveBeenCalledTimes(1)
    wrapper.get('.date-value').element.click()
    await flushPromises()
    await click('确认')
    expect(state.api.getBalanceSheet).toHaveBeenCalledTimes(2)
  })
  test('cash report malformed amounts show retry and never fabricate a zero', async () => {
    state.api.getCashFlowStatement.mockResolvedValueOnce({ data: [{ ...cashReport()[0], currentMonthBalance: null }] })
    await open(CashFlowReport, '/finance/reports/cash-flow')
    expect(wrapper.text()).toContain('报表数据不完整')
    expect(wrapper.find('.account-card').exists()).toBe(false)
    await click('重新加载')
    expect(wrapper.text()).toContain('¥15.00')
    expect(wrapper.text()).toContain('¥0.00')
  })
  test('home renders all module destinations, permitted create shortcuts and retries failed totals', async () => {
    state.api.getBalanceSheet.mockRejectedValueOnce(new Error('离线'))
    await open(Home, '/finance')
    await click('重试统计')
    expect(wrapper.text()).toContain('¥1,000')
    const assetCard = wrapper.findAll('.group-card').find(card => card.text().includes('固定资产'))
    expect(assetCard).toBeDefined()
    assetCard.element.click()
    expect(state.router.push).toHaveBeenLastCalledWith('/finance/assets/list')
    for (const [label, target] of [['新建收款', '/finance/ar/receipts/create'], ['新建付款', '/finance/ap/payments/create'], ['现金登记', '/finance/cash/cash-transactions/create']]) {
      wrapper.findAll('.quick-item').find(item => item.text().includes(label)).element.click()
      expect(state.router.push).toHaveBeenLastCalledWith(target)
    }
    state.auth.permissions = ['finance:assets:view']
    await flushPromises()
    expect(wrapper.findAll('.quick-item')).toHaveLength(0)
    expect(wrapper.findAll('.group-card')).toHaveLength(1)
  })
})

describe('voucher posting controls', () => {
  const voucher = posted => ({ id: 1, entryNumber: 'GL-1', isPosted: posted, isReversed: false, totalDebit: 25, totalCredit: 25 })
  test('actual post click cancels, retries, locks duplicate confirms and refreshes posted state', async () => {
    state.api.getEntry.mockResolvedValueOnce({ data: { entry: voucher(false) } }).mockResolvedValue({ data: { entry: voucher(true) } })
    await open(EntryDetail, '/finance/gl/entries/1')
    showConfirmDialog.mockRejectedValueOnce('cancel')
    wrapper.get('.post-btn').element.click()
    await flushPromises()
    expect(state.api.approveEntry).not.toHaveBeenCalled()
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    const post = wrapper.get('.post-btn').element
    post.click(); post.click()
    await flushPromises()
    expect(showConfirmDialog).toHaveBeenCalledTimes(2)
    pending.resolve(true)
    await flushPromises()
    expect(state.api.approveEntry).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.get('.entry-status').text()).toBe('已过账')
    expect(wrapper.find('.post-btn').exists()).toBe(false)
  })
  test('a permission revoked during confirmation prevents posting', async () => {
    state.api.getEntry.mockResolvedValue({ data: { entry: voucher(false) } })
    const pending = deferred()
    showConfirmDialog.mockReturnValueOnce(pending.promise)
    await open(EntryDetail, '/finance/gl/entries/1')
    wrapper.get('.post-btn').element.click()
    await flushPromises()
    state.auth.permissions = []
    pending.resolve(true)
    await flushPromises()
    expect(state.api.approveEntry).not.toHaveBeenCalled()
  })
})
