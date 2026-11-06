import { createPinia } from 'pinia'
import { defineComponent, h, KeepAlive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import APInvoices from '@/views/finance/ap/Invoices.vue'
import APInvoiceFormDialog from '@/views/finance/ap/components/InvoiceFormDialog.vue'
import CreditNoteActions from '@/views/finance/components/CreditNoteActions.vue'
import Expenses from '@/views/finance/expenses/Expenses.vue'
import EntryFormDialog from '@/views/finance/gl/entries/EntryFormDialog.vue'
import BankTransactions from '@/views/finance/cash/Transactions.vue'
import Reconciliation from '@/views/finance/cash/Reconciliation.vue'
import CashTransactions from '@/views/finance/cash/CashTransactions.vue'
import TaxInvoices from '@/views/finance/tax/TaxInvoices.vue'
import TaxReturns from '@/views/finance/tax/TaxReturns.vue'
import BudgetList from '@/views/finance/budget/BudgetList.vue'
import PeriodClosing from '@/views/finance/gl/PeriodClosing.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return {
    api: {
      ...methods(['getAPInvoices', 'getAPInvoice', 'getAPInvoicePayments', 'generateAPInvoiceNumber', 'createAPInvoice', 'updateAPInvoice', 'getBankAccounts', 'createPayment', 'createCreditNoteRefund', 'getExpenses', 'getExpense', 'getExpenseCategories', 'getExpenseStats', 'generateExpenseNumber', 'createExpense', 'updateExpense', 'submitExpense', 'payExpense', 'createEntry', 'getEntryOptions', 'getCashFlowStatistics']),
      settings: methods(['getOptions']), cost: methods(['getCostCenterOptions']),
      tax: methods(['getRedLetterOriginals', 'createRedLetter', 'getInvoices', 'getReturns', 'payReturn']), accounts: methods(['getOptions']),
      budgets: methods(['getList']),
      integration: methods(['getEligiblePurchaseReceipts', 'getEligibleSalesOutbounds', 'batchPreviewFromOrders', 'batchGenerateFromOrders']),
      bankTransactions: methods(['getList', 'getDetail', 'getTransferRequests', 'getPrintData', 'update', 'create', 'createTransfer']),
      reconciliation: methods(['getStatementItems', 'getPossibleMatches', 'getMatchedTransaction', 'confirmMatch']),
      periods: methods(['getList']),
      glClosing: methods(['preview', 'execute', 'history', 'getUnpostedEntries', 'updateUnpostedEntryDates']),
      postEntry: vi.fn(), getEntryItems: vi.fn(),
      getBankReconciliationBalanceSheet: vi.fn(),
      cashTransactions: methods(['getList', 'getStats', 'getOptions', 'update', 'create', 'void']),
    },
    suppliers: vi.fn(), materials: vi.fn(), customers: vi.fn(),
    message: methods(['success', 'error', 'warning', 'info']), box: methods(['confirm', 'prompt']),
    print: methods(['generateByDefaultTemplate', 'previewDocument']), push: vi.fn(),
  }
})
vi.mock('@/api', () => ({ financeApi: mocks.api, salesApi: { getCustomers: mocks.customers }, purchaseApi: { getSuppliers: mocks.suppliers } }))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true, user: { id: 8 } }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/utils/optionLoaders', () => ({ searchSupplierOptions: mocks.suppliers, searchMaterialPageOptions: mocks.materials, loadDepartmentOptions: async () => [], loadUserListOptions: async () => [] }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }), useRoute: () => ({ query: {} }) }))
vi.mock('@/services/printService', () => ({ default: mocks.print }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message/style/css', () => ({}))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: mocks.box }))

let wrapper
const settlementRequestOptions = { headers: { 'Idempotency-Key': expect.any(String) } }
const open = async (component, props = {}) => {
  wrapper = mount(component, { props, global: { plugins: [createPinia()], stubs: financeStubs, directives: financeDirectives } })
  await flushPromises()
  return wrapper
}
const selectJournalRow = async (table = wrapper.get('.journal-card').findComponent(financeStubs.ElTable)) => {
  const row = table.props('data')[0]
  expect(row).toBeDefined()
  table.vm.$emit('row-click', row, {}, { target: { closest: () => null } })
  await flushPromises()
}
const journalAction = async label => {
  await selectJournalRow()
  await clickButton(wrapper.get('.journal-card').get('.journal-actions'), label)
}
const bankConfig = {
  transactionTypes: [{ label: '收入', value: 'income' }, { label: '支出', value: 'expense' }, { label: '转账', value: 'transfer' }],
  paymentMethods: [{ label: '银行转账', value: 'bank_transfer' }, { label: '电子支付', value: 'electronic_payment' }],
  transactionCategories: { income: [{ label: '其他收入', value: 'other_income' }], expense: [{ label: '办公费用', value: 'office_expense' }], transfer: [{ label: '资金调拨', value: 'fund_allocation' }] },
}
const apInvoice = () => ({ id: 7, invoiceNumber: 'AP-7', supplierId: 9, supplierName: '测试供应商', invoiceDate: '2026-09-16', dueDate: '2026-09-30', status: '草稿', taxRate: 0.13, taxAmount: 39, totalAmount: 339, paidAmount: 0, balanceAmount: 339, items: [{ id: 71, materialId: 501, materialName: '办公产品', quantity: 3, unitPrice: 100, amount: 300 }] })
const expense = () => ({ id: 12, expenseNumber: 'EXP-12', categoryId: 4, title: '办公报销', amount: 88, expenseDate: '2026-09-16', invoiceNumber: 'TAX-88', status: 'draft', payee: '测试收款方' })
const cashOptions = () => ({
  accounts: { cash: { id: 101, accountCode: '1001' }, income: { sales: { id: 501, accountCode: '5001' }, otherIncome: { id: 505, accountCode: '5051' } }, expense: { default: { id: 560, accountCode: '5602' } } },
  departments: [{ id: 8, name: '财务部' }], costCenters: [{ id: 7, name: '总经办' }],
  customers: [{ id: 9, name: '客户甲' }], suppliers: [{ id: 10, name: '供应商乙' }],
  employees: [{ id: 7, realName: '用户员工', employeeSource: 'user' }],
})
const resetMocks = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: {} })
  else if (value && typeof value === 'object') resetMocks(value)
})
beforeEach(() => {
  window.__erpUserId = 8
  sessionStorage.clear()
  resetMocks(mocks)
  mocks.api.settings.getOptions.mockResolvedValue({ data: { bank: bankConfig } })
  mocks.box.confirm.mockResolvedValue('confirm')
  mocks.api.getAPInvoices.mockResolvedValue({ data: { list: [apInvoice()], total: 1 } })
  mocks.api.getAPInvoice.mockImplementation(async () => ({ data: apInvoice() }))
  mocks.api.getAPInvoicePayments.mockResolvedValue({ data: [] })
  mocks.api.generateAPInvoiceNumber.mockResolvedValue({ data: { invoiceNumber: 'AP-8' } })
  mocks.api.createAPInvoice.mockResolvedValue({ data: { id: 8 } })
  mocks.suppliers.mockResolvedValue([{ id: 9, name: '测试供应商', code: 'SUP-9' }])
  mocks.materials.mockResolvedValue([{ id: 501, name: '办公产品', code: 'M501', price: 100 }])
  mocks.customers.mockResolvedValue({ data: [] })
  mocks.api.getBankAccounts.mockResolvedValue({ data: [{ id: 3, accountName: '银行A', bankName: '测试银行', balance: 1000 }, { id: 4, accountName: '银行B', balance: 10 }] })
  mocks.api.getExpensePaymentAccounts = (...args) => mocks.api.getBankAccounts(...args)
  mocks.api.tax.getPaymentAccounts = (...args) => mocks.api.getBankAccounts(...args)
  mocks.api.getExpenses.mockResolvedValue({ data: { list: [expense()], total: 1 } })
  mocks.api.getExpense.mockImplementation(async () => ({ data: expense() }))
  mocks.api.getExpenseCategories.mockResolvedValue({ data: [{ id: 4, name: '办公费用' }] })
  mocks.api.getExpenseStats.mockResolvedValue({ data: { overview: { totalCount: 1, pendingCount: 0, approvedCount: 0, paidAmount: 0 } } })
  mocks.api.cost.getCostCenterOptions.mockResolvedValue({ data: [{ id: 7, name: '总经办' }] })
  mocks.api.createExpense.mockResolvedValue({ data: { id: 13, expenseNumber: 'EXP-13' } })
  mocks.api.accounts.getOptions.mockResolvedValue({ data: [
    { id: 11, accountCode: '560202', accountName: '办公费', isActive: true },
    { id: 12, accountCode: '2241', accountName: '其他应付款', isActive: true },
    { id: 99, accountCode: '6602', accountName: '停用科目', isActive: false },
  ] })
  mocks.api.getEntryOptions.mockImplementation(async () => ({ data: {
    accounts: (await mocks.api.accounts.getOptions()).data,
    customers: [], suppliers: [], departments: [], costCenters: [], employees: [],
  } }))
  mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.bankTransactions.getTransferRequests.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.getCashFlowStatistics.mockResolvedValue({ data: { summary: { totalCount: 0 } } })
  mocks.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: [], total: 0 } })
  mocks.api.cashTransactions.getStats.mockResolvedValue({ data: {} })
  mocks.api.cashTransactions.getOptions.mockImplementation(async () => ({ data: cashOptions() }))
})
afterEach(() => { wrapper?.unmount(); delete window.__erpUserId; sessionStorage.clear() })

const deferred = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

describe('应付发票按需加载及请求隔离', () => {
  test('列表首屏不加载只有弹窗使用的供应商、物料或银行账户', async () => {
    await open(APInvoices)
    expect(mocks.api.getAPInvoices).toHaveBeenCalledOnce()
    expect(mocks.suppliers).not.toHaveBeenCalled()
    expect(mocks.materials).not.toHaveBeenCalled()
    expect(mocks.api.getBankAccounts).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('339.00')
  })

  test('录入打开后取一页物料，失败后重新打开可重试', async () => {
    mocks.materials.mockRejectedValueOnce(new Error('offline'))
    await open(APInvoices)
    await clickButton(wrapper, '期初/例外录入')
    expect(mocks.materials).toHaveBeenCalledExactlyOnceWith('', { pageSize: 50 })
    expect(mocks.api.getBankAccounts).not.toHaveBeenCalled()
    await clickButton(wrapper.get('[data-dialog]'), '取消')
    await clickButton(wrapper, '期初/例外录入')
    expect(mocks.materials).toHaveBeenCalledTimes(2)
    expect(wrapper.getComponent(APInvoiceFormDialog).props('materials')).toEqual(expect.arrayContaining([expect.objectContaining({ id: 501 })]))
  })

  test('历史选中物料不在搜索首页仍显示，搜索返回新价格不能替换原单据价格', async () => {
    mocks.materials.mockResolvedValueOnce([{ id: 600, name: '其他物料', price: 99 }])
    await open(APInvoices)
    await journalAction('编辑')
    const dialog = wrapper.getComponent(APInvoiceFormDialog)
    expect(dialog.props('materials')).toEqual(expect.arrayContaining([expect.objectContaining({ id: 501, name: '办公产品', price: 100, purchasePrice: 100 })]))
    expect(dialog.props('form').items[0].unitPrice).toBe(100)
    mocks.materials.mockResolvedValueOnce([{ id: 501, name: '现价物料', price: 999, purchasePrice: 999 }])
    dialog.vm.$emit('material-search', '501')
    await flushPromises()
    expect(dialog.props('materials').find(item => item.id === 501).purchasePrice).toBe(100)
    expect(dialog.props('form').items[0].unitPrice).toBe(100)
    expect(wrapper.get('[data-dialog]').text()).toContain('339.00')
  })

  test('快速搜索的旧响应不能覆盖较新结果', async () => {
    await open(APInvoices); await clickButton(wrapper, '期初/例外录入')
    const old = deferred()
    const dialog = wrapper.getComponent(APInvoiceFormDialog)
    mocks.materials.mockReturnValueOnce(old.promise).mockResolvedValueOnce([{ id: 700, name: '最新结果' }])
    dialog.vm.$emit('material-search', 'old')
    dialog.vm.$emit('material-search', 'new')
    await flushPromises()
    old.resolve([{ id: 600, name: '过期结果' }])
    await flushPromises()
    expect(dialog.props('materials').map(item => item.id)).toEqual([700])
  })

  test('关闭再打开录入时，前一次请求晚到不会污染新窗口', async () => {
    const old = deferred()
    mocks.materials.mockReturnValueOnce(old.promise).mockResolvedValueOnce([{ id: 700, name: '新窗口结果' }])
    await open(APInvoices); await clickButton(wrapper, '期初/例外录入')
    await clickButton(wrapper.get('[data-dialog]'), '取消')
    await clickButton(wrapper, '期初/例外录入')
    old.resolve([{ id: 600, name: '前窗口结果' }])
    await flushPromises()
    expect(wrapper.getComponent(APInvoiceFormDialog).props('materials').map(item => item.id)).toEqual([700])
  })

  test('付款弹窗按次读取账户，前一次关闭窗口的账户响应不能覆盖新结果', async () => {
    const old = deferred()
    mocks.api.getAPInvoices.mockResolvedValue({ data: { list: [{ ...apInvoice(), status: '已确认' }], total: 1 } })
    mocks.api.getBankAccounts.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [{ id: 8, bankName: '新银行', accountName: '新账户', balance: 888 }] })
    await open(APInvoices); await journalAction('付款')
    await clickButton(wrapper.get('[data-dialog]'), '取消')
    await journalAction('付款')
    old.resolve({ data: [{ id: 9, bankName: '旧银行', accountName: '旧账户', balance: 999 }] })
    await flushPromises()
    expect(mocks.api.getBankAccounts).toHaveBeenCalledTimes(2)
    const options = wrapper.get('[data-field="bankAccountId"]').findAll('option').map(option => option.text())
    expect(options.join()).toContain('新银行')
    expect(options.join()).not.toContain('旧银行')
  })

  test('较慢的旧编辑请求不会把另一个发票覆盖回来', async () => {
    const old = deferred()
    mocks.api.getAPInvoice.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { ...apInvoice(), id: 8, invoiceNumber: 'AP-8' } })
    await open(APInvoices)
    await journalAction('编辑')
    await journalAction('编辑')
    old.resolve({ data: apInvoice() }); await flushPromises()
    expect(wrapper.getComponent(APInvoiceFormDialog).props('form').id).toBe(8)
  })

  test('切换账号会清除当前金额列表并拒收旧账号的编辑响应', async () => {
    window.__erpUserId = 1
    const old = deferred()
    mocks.api.getAPInvoice.mockReturnValueOnce(old.promise)
    await open(APInvoices); await journalAction('编辑')
    window.__erpUserId = 2
    window.dispatchEvent(new Event('erp:session-changed'))
    old.resolve({ data: apInvoice() }); await flushPromises()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('339.00')
    expect(mocks.materials).not.toHaveBeenCalled()
  })

  test('列表查询乱序时只显示最新查询的发票金额', async () => {
    const old = deferred()
    mocks.api.getAPInvoices.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: {
      list: [{ ...apInvoice(), invoiceNumber: 'AP-LATEST', totalAmount: 900, balanceAmount: 900 }], total: 1,
    } })
    await open(APInvoices); await clickButton(wrapper, '查询')
    old.resolve({ data: { list: [apInvoice()], total: 1 } }); await flushPromises()
    expect(wrapper.text()).toContain('AP-LATEST')
    expect(wrapper.text()).toContain('900.00')
    expect(wrapper.text()).not.toContain('339.00')
  })

  test('切换账号后迟到的详情不能重新打开金额弹窗或继续加载付款记录', async () => {
    window.__erpUserId = 1
    const old = deferred()
    mocks.api.getAPInvoice.mockReturnValueOnce(old.promise)
    await open(APInvoices); await journalAction('查看发票')
    window.__erpUserId = 2
    window.dispatchEvent(new Event('erp:session-changed'))
    old.resolve({ data: apInvoice() }); await flushPromises()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    expect(mocks.api.getAPInvoicePayments).not.toHaveBeenCalled()
  })

  test('卸载后晚到的选项失败不会产生错误提示或新请求', async () => {
    const old = deferred()
    mocks.materials.mockReturnValueOnce(old.promise)
    await open(APInvoices); await clickButton(wrapper, '期初/例外录入')
    wrapper.unmount()
    mocks.message.error.mockClear()
    old.reject(new Error('late offline')); await flushPromises()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(mocks.materials).toHaveBeenCalledOnce()
  })
})

describe('采购发票父子表单', () => {
  test('缺物料阻止保存，选择物料后按明细计算339元并提交', async () => {
    await open(APInvoices)
    await clickButton(wrapper, '期初/例外录入')
    const form = wrapper.get('[data-dialog="期初/例外录入采购发票"]')
    await fillField(form, 'supplierId', 9)
    await fillField(form, 'invoiceDate', '2026-09-16')
    await fillField(form, 'dueDate', '2026-09-30')
    await form.get('[data-column="数量"] input').setValue('3')
    await form.get('[data-column="单价"] input').setValue('100')
    await clickButton(form, '保存')
    expect(mocks.api.createAPInvoice).not.toHaveBeenCalled()
    expect(mocks.api.generateAPInvoiceNumber).not.toHaveBeenCalled()
    await form.get('[data-column="物料/服务"] select').setValue('501')
    await clickButton(form, '保存')
    expect(mocks.api.createAPInvoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      totalAmount: 339, items: [expect.objectContaining({ materialId: 501, quantity: 3, unitPrice: 100, amount: 300 })],
    }))
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
  })
  test('编辑保留物料并把3件改为2件，提交226元', async () => {
    await open(APInvoices); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑采购发票"]')
    expect(form.get('[data-column="物料/服务"] select').element.value).toBe('501')
    await form.get('[data-column="数量"] input').setValue('2')
    await clickButton(form, '保存')
    expect(mocks.api.updateAPInvoice).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ totalAmount: 226, taxRate: 0.13, items: [expect.objectContaining({ id: 71, materialId: 501, quantity: 2, amount: 200 })] }))
  })
  test('美元采购草稿编辑保留币种与确认前汇率，切换币种要求重填', async () => {
    mocks.api.getAPInvoice.mockResolvedValue({ data: { ...apInvoice(), currencyCode: 'USD', exchangeRate: '7.12345678' } })
    await open(APInvoices); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑采购发票"]')
    expect(form.get('[data-field="currencyCode"] select').element.value).toBe('USD')
    expect(form.get('[data-field="exchangeRate"] input').element.value).toBe('7.12345678')
    await clickButton(form, '保存')
    expect(mocks.api.updateAPInvoice).toHaveBeenCalledExactlyOnceWith(7, expect.objectContaining({ currencyCode: 'USD', exchangeRate: '7.12345678', totalAmount: 339 }))
    await clickButton(wrapper, '期初/例外录入')
    const fresh = wrapper.get('[data-dialog="期初/例外录入采购发票"]')
    await fillField(fresh, 'supplierId', 9)
    await fillField(fresh, 'invoiceDate', '2026-10-17')
    await fillField(fresh, 'dueDate', '2026-10-31')
    await fillField(fresh, 'currencyCode', 'USD')
    expect(fresh.get('[data-field="exchangeRate"] input').element.value).toBe('')
    await fresh.get('[data-column="物料/服务"] select').setValue('501')
    expect(fresh.get('[data-column="单价"] input').element.value).toBe('0')
    await fresh.get('[data-column="单价"] input').setValue('100')
    await clickButton(fresh, '保存')
    expect(mocks.api.createAPInvoice).not.toHaveBeenCalled()
    await fillField(fresh, 'exchangeRate', '7.12')
    await clickButton(fresh, '保存')
    expect(mocks.api.createAPInvoice).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ currencyCode: 'USD', exchangeRate: '7.12', totalAmount: 113 }))
  })
  test('付款需要账户，填写后提交剩余339元', async () => {
    mocks.api.getAPInvoices.mockResolvedValue({ data: { list: [{ ...apInvoice(), status: '已确认' }], total: 1 } })
    await open(APInvoices); await journalAction('付款')
    const form = wrapper.findAll('[data-dialog]')[0]
    await clickButton(form, '确认')
    expect(mocks.api.createPayment).not.toHaveBeenCalled()
    await fillField(form, 'bankAccountId', 3)
    await clickButton(form, '确认')
    expect(mocks.api.createPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceId: 7, amount: 339, bankAccountId: 3 }), settlementRequestOptions)
  })
  test('美元采购发票付款保留原币余额和确认汇率', async () => {
    mocks.api.getAPInvoices.mockResolvedValue({ data: { list: [{
      ...apInvoice(), status: '已确认', currencyCode: 'USD', exchangeRate: '7.18'
    }], total: 1 } })
    mocks.api.getBankAccounts.mockResolvedValue({ data: [
      { id: 3, accountName: '人民币户', currencyCode: 'CNY' },
      { id: 4, accountName: '美元户', currencyCode: 'USD', currentBalance: 1000 }
    ] })
    await open(APInvoices); await journalAction('付款')
    const form = wrapper.get('[data-dialog="记录付款"]')
    expect(form.get('[data-field="发票金额"] input').element.value).toBe('US$339.00')
    expect(form.text()).toContain('1 USD = 7.18 CNY')
    expect(form.text()).toContain('¥2,434.02 CNY')
    expect(form.find('[data-field="bankAccountId"] option[value="3"]').exists()).toBe(false)
    expect(form.find('[data-field="paymentMethod"] option[value="cash"]').exists()).toBe(false)
    await fillField(form, 'bankAccountId', 4)
    await clickButton(form, '确认')
    expect(mocks.api.createPayment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      invoiceId: 7, amount: 339, currencyCode: 'USD', exchangeRate: '7.18', bankAccountId: 4
    }), settlementRequestOptions)
  })
  test('详情打印使用百分数税率和分摊后行税额', async () => {
    await open(APInvoices); await journalAction('查看发票'); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('finance', 'ap_invoice', expect.objectContaining({
      tax_rate: '13%', tax_amount: '¥39.00', total_amount: '¥339.00',
      items: [expect.objectContaining({ material_name: '办公产品', quantity: '3', unit_price: '¥100.00', tax_amount: '¥39.00', amount: '¥300.00' })],
    }))
    expect(mocks.print.previewDocument).toHaveBeenCalledOnce()
  })
})

describe('红字退款和税票按钮', () => {
  const props = { kind: 'ar', invoice: { id: 21, invoiceNumber: 'AR-RED-21', status: '已确认', totalAmount: -226, taxAmount: -26, balanceAmount: -226 } }
  test('退款失败保留输入，重试使用相同幂等号', async () => {
    mocks.api.createCreditNoteRefund.mockRejectedValueOnce({ response: { data: { message: '账户余额不足' } } }).mockResolvedValue({ data: {} })
    await open(CreditNoteActions, props); await clickButton(wrapper, '客户退款')
    const form = wrapper.get('[data-dialog="登记客户退款"]')
    await clickButton(form, '确认退款')
    expect(mocks.api.createCreditNoteRefund).not.toHaveBeenCalled()
    await fillField(form, 'bankAccountId', 3); await fillField(form, 'amount', 100)
    await clickButton(form, '确认退款')
    expect(form.exists()).toBe(true)
    expect(mocks.message.error).toHaveBeenCalledWith('账户余额不足')
    const requestId = mocks.api.createCreditNoteRefund.mock.calls[0][1].requestId
    await clickButton(form, '确认退款')
    expect(mocks.api.createCreditNoteRefund.mock.calls[1]).toEqual(['ar', expect.objectContaining({ invoiceId: 21, amount: 100, bankAccountId: 3, requestId })])
    expect(wrapper.emitted('changed')).toHaveLength(1)
  })
  test('红票自动关联唯一原票，但空税票号码不能保存', async () => {
    mocks.api.tax.getRedLetterOriginals.mockResolvedValue({ data: [{ id: 90, invoiceNumber: 'ORIGINAL', totalAmount: 339 }] })
    await open(CreditNoteActions, props); await clickButton(wrapper, '红字税票')
    const form = wrapper.get('[data-dialog="开具红字税票"]')
    await clickButton(form, '保存红字税票'); expect(mocks.api.tax.createRedLetter).not.toHaveBeenCalled()
    await fillField(form, 'invoiceNumber', 'RED-NEW')
    await clickButton(form, '保存红字税票')
    expect(mocks.api.tax.createRedLetter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'ar', invoiceId: 21, originalTaxInvoiceId: 90, invoiceNumber: 'RED-NEW' }))
  })
  test('更换发票后旧原票查询不能覆盖新发票的红字录入', async () => {
    const old = deferred()
    mocks.api.tax.getRedLetterOriginals.mockReturnValueOnce(old.promise).mockResolvedValue({ data: [{ id: 91, invoiceNumber: 'ORIGINAL-22' }] })
    await open(CreditNoteActions, props)
    await clickButton(wrapper, '红字税票')
    expect(wrapper.vm.originalsLoading).toBe(true)
    await wrapper.setProps({ invoice: { ...props.invoice, id: 22 } })
    expect(wrapper.find('[data-dialog="开具红字税票"]').exists()).toBe(false)
    await clickButton(wrapper, '红字税票')
    await fillField(wrapper.get('[data-dialog]'), 'invoiceNumber', 'RED-22')
    old.resolve({ data: [{ id: 90, invoiceNumber: 'ORIGINAL-21' }] }); await flushPromises()
    expect(wrapper.vm.redForm.originalTaxInvoiceId).toBe(91)
    expect(wrapper.vm.redForm.invoiceNumber).toBe('RED-22')
    await clickButton(wrapper.get('[data-dialog]'), '保存红字税票')
    expect(mocks.api.tax.createRedLetter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ invoiceId: 22, originalTaxInvoiceId: 91, invoiceNumber: 'RED-22' }))
  })
  test('退款校验期间更换发票，不会把旧填写提交到新发票', async () => {
    await open(CreditNoteActions, props); await clickButton(wrapper, '客户退款')
    const form = wrapper.get('[data-dialog="登记客户退款"]')
    await fillField(form, 'bankAccountId', 3); await fillField(form, 'amount', 100)
    const validation = deferred()
    vi.spyOn(wrapper.vm.refundRef, 'validate').mockReturnValueOnce(validation.promise)
    const save = wrapper.vm.saveRefund()
    await wrapper.setProps({ invoice: { ...props.invoice, id: 22 } })
    validation.resolve(true); await save
    expect(mocks.api.createCreditNoteRefund).not.toHaveBeenCalled()
    expect(wrapper.vm.savingRefund).toBe(false)
  })
})

describe('费用表单与付款', () => {
  test('编辑显示日期和票号并提交camelCase字段', async () => {
    await open(Expenses); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑费用"]')
    expect(form.get('[data-field="expenseDate"] input').element.value).toBe('2026-09-16')
    expect(form.get('[data-field="发票号码"] input').element.value).toBe('TAX-88')
    await fillField(form, '发票号码', 'TAX-NEW'); await clickButton(form, '保存')
    expect(mocks.api.updateExpense).toHaveBeenCalledExactlyOnceWith(12, expect.objectContaining({ expenseDate: '2026-09-16', invoiceNumber: 'TAX-NEW', amount: 88 }))
  })
  test('保存并提交的审批请求失败后重试不会重复新建费用', async () => {
    mocks.api.submitExpense.mockRejectedValueOnce(new Error('临时失败')).mockResolvedValue({ data: {} })
    await open(Expenses); await clickButton(wrapper, '新增费用')
    let form = wrapper.get('[data-dialog="新增费用"]')
    await fillField(form, 'categoryId', 4); await fillField(form, 'title', '重试费用'); await fillField(form, 'amount', 88)
    await clickButton(form, '保存并提交')
    expect(mocks.api.createExpense).toHaveBeenCalledOnce()
    expect(mocks.api.generateExpenseNumber).not.toHaveBeenCalled()
    form = wrapper.get('[data-dialog="编辑费用"]')
    await clickButton(form, '保存并提交')
    expect(mocks.api.createExpense).toHaveBeenCalledOnce()
    expect(mocks.api.updateExpense).toHaveBeenCalledWith(13, expect.objectContaining({ amount: 88 }))
    expect(mocks.api.submitExpense.mock.calls).toEqual([[13], [13]])
  })
  test('付款携带所选成本中心，超预算错误保留付款表单', async () => {
    mocks.api.getExpenses.mockResolvedValue({ data: { list: [{ ...expense(), status: 'approved' }], total: 1 } })
    mocks.api.payExpense.mockRejectedValue({ response: { data: { message: '预算余额不足' } } })
    await open(Expenses); await journalAction('付款')
    const form = wrapper.get('[data-dialog="费用付款"]')
    await clickButton(form, '确认付款'); expect(mocks.api.payExpense).not.toHaveBeenCalled()
    await fillField(form, 'bankAccountId', 3); await fillField(form, 'costCenterId', 7)
    await clickButton(form, '确认付款')
    expect(mocks.api.payExpense).toHaveBeenCalledExactlyOnceWith(12, expect.objectContaining({ bankAccountId: 3, costCenterId: 7 }))
    expect(wrapper.find('[data-dialog="费用付款"]').exists()).toBe(true)
    expect(mocks.message.error).toHaveBeenCalledWith('付款失败：预算余额不足')
  })
})

describe('凭证表单实际字段交互', () => {
  test('手工借贷不平不提交，平衡后正确传递科目与借贷金额', async () => {
    await open(EntryFormDialog, { modelValue: false, defaultMode: 'manual' })
    await wrapper.setProps({ modelValue: true }); await flushPromises()
    const form = wrapper.get('[data-dialog="手工录入凭证"]')
    expect(form.text()).not.toContain('停用科目')
    const accounts = form.findAll('[data-column="会计科目"] select')
    await accounts[0].setValue('11'); await accounts[1].setValue('12')
    await form.findAll('[data-column="借方"] input')[0].setValue('55')
    await clickButton(form, '保存凭证'); expect(mocks.api.createEntry).not.toHaveBeenCalled()
    await form.findAll('[data-column="贷方"] input')[1].setValue('55')
    await clickButton(form, '保存凭证')
    expect(mocks.api.createEntry).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: [
      expect.objectContaining({ accountId: 11, debitAmount: 55, creditAmount: 0 }),
      expect.objectContaining({ accountId: 12, debitAmount: 0, creditAmount: 55 }),
    ] }))
  })
  test('业务预览修改数量后重算税额并保留后端覆盖字段', async () => {
    mocks.api.integration.getEligiblePurchaseReceipts.mockResolvedValue({ data: { list: [{ id: 30, docNo: 'GR-30', totalAmount: 113, status: 'completed' }], total: 1 } })
    mocks.api.integration.batchPreviewFromOrders.mockResolvedValue({ data: { vouchers: [{
      id: 30, sourceIds: [30], taxRate: 0.13, taxAmount: 13, subtotal: 100, totalAmount: 113, entryDate: '2026-09-16',
      items: [{ sourceId: 30, sourceDocNo: 'GR-30', materialId: 501, materialName: '办公产品', quantity: 1, unitPrice: 100, amount: 100 }],
      entryLines: [{ role: 'cost', accountId: 11, debitAmount: 100, creditAmount: 0 }, { role: 'tax', accountId: 11, debitAmount: 13, creditAmount: 0 }, { role: 'payable', accountId: 12, debitAmount: 0, creditAmount: 113 }],
    }] } })
    mocks.api.integration.batchGenerateFromOrders.mockResolvedValue({ data: { successCount: 1 } })
    await open(EntryFormDialog, { modelValue: false }); await wrapper.setProps({ modelValue: true }); await flushPromises()
    await wrapper.get('[data-column="selection"] input').setValue(true)
    await clickButton(wrapper, '预览凭证（1）')
    const preview = wrapper.get('[data-dialog="应付凭证预览（1 张）"]')
    await preview.get('[data-column="数量"] input').setValue('2'); await flushPromises()
    expect(preview.text()).toContain('226.00')
    await clickButton(preview, '确认生成凭证')
    const data = mocks.api.integration.batchGenerateFromOrders.mock.calls[0][0]
    expect(data.overrides[0]).toMatchObject({ subtotal: 200, taxAmount: 26, totalAmount: 226,
      items: [expect.objectContaining({ material_id: 501, source_id: 30, unit_price: 100, quantity: 2, amount: 200 })],
      entryLines: [expect.objectContaining({ account_id: 11, debit_amount: 200 }), expect.objectContaining({ debit_amount: 26 }), expect.objectContaining({ account_id: 12, credit_amount: 226 })],
    })
  })
})

describe('银行和现金交易编辑', () => {
  test('银行编辑从详情保留真实分类/支付方式，并显示中文类型', async () => {
    const tx = { id: 1, transactionNumber: 'TX-1', transactionDate: '2026-09-16', bankAccountId: 3, accountName: '银行A', transactionType: '取款', amount: 19, transactionCategory: 'office_expense', paymentMethod: 'electronic_payment', relatedParty: '办公采购', description: '纸张', status: 'draft' }
    mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [tx], total: 1 } })
    mocks.api.bankTransactions.getDetail.mockResolvedValue({ data: tx })
    await open(BankTransactions)
    expect(wrapper.text()).toContain('办公费用'); expect(wrapper.text()).toContain('电子支付'); expect(wrapper.text()).not.toContain('Expense')
    await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑交易"]')
    expect(form.get('input[value="transfer"]').element.disabled).toBe(true)
    expect(form.get('[data-field="category"] select').element.value).toBe('office_expense')
    await fillField(form, 'amount', 20); await clickButton(form, '确认')
    expect(mocks.api.bankTransactions.update).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ amount: 20, category: 'office_expense', paymentMethod: 'electronic_payment', transactionNumber: 'TX-1' }))
  })
  test.each([
    ['转入', '转入'], ['transfer_in', '转入'], ['转出', '转出'], ['transfer_out', '转出'],
    ['利息', '利息'], ['interest', '利息'], ['费用', '费用'], ['fee', '费用'],
  ])('银行编辑说明保留 %s 的业务类型为 %s', async (original, canonical) => {
    const category = ['转出', '费用'].includes(canonical) ? 'office_expense' : 'other_income'
    const tx = { id: 1, transactionNumber: 'TX-1', transactionDate: '2026-09-16', bankAccountId: 3, transactionType: original, amount: 19, transactionCategory: category, paymentMethod: 'electronic_payment', relatedParty: '业务对方', description: '原说明', status: 'draft' }
    mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [tx], total: 1 } })
    mocks.api.bankTransactions.getDetail.mockResolvedValue({ data: tx })
    await open(BankTransactions); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑交易"]')
    await fillField(form, 'description', '补充说明'); await clickButton(form, '确认')
    expect(mocks.api.bankTransactions.update).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({
      transactionType: canonical, amount: 19, category, description: '补充说明'
    }))
  })
  test('未知银行类型不会默认改成收入，明确选择收支后才能保存', async () => {
    const tx = { id: 1, transactionNumber: 'TX-1', transactionDate: '2026-09-16', bankAccountId: 3, transactionType: '其他', amount: 19, transactionCategory: 'office_expense', paymentMethod: 'electronic_payment', relatedParty: '业务对方', description: '原说明', status: 'draft' }
    mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [tx], total: 1 } })
    mocks.api.bankTransactions.getDetail.mockResolvedValue({ data: tx })
    await open(BankTransactions); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑交易"]')
    expect(form.get('input[value="income"]').element.checked).toBe(false)
    await clickButton(form, '确认')
    expect(mocks.api.bankTransactions.update).not.toHaveBeenCalled()
    expect(mocks.message.warning).toHaveBeenCalledWith('请选择明确的银行收支类型')
    await form.get('input[value="expense"]').setValue(true)
    await fillField(form, 'category', 'office_expense'); await clickButton(form, '确认')
    expect(mocks.api.bankTransactions.update).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ transactionType: '取款' }))
  })
  test('资金调拨仍使用双账户草稿审核接口', async () => {
    await open(BankTransactions)
    await clickButton(wrapper.get('.journal-card .journal-actions'), '新增交易')
    const form = wrapper.get('[data-dialog="新增交易"]')
    await form.get('input[value="transfer"]').setValue(true)
    await fillField(form, 'accountId', 3); await fillField(form, 'targetAccountId', 4)
    await fillField(form, 'amount', 20); await fillField(form, 'category', 'fund_allocation')
    await fillField(form, 'counterparty', '内部资金调拨'); await clickButton(form, '确认')
    expect(mocks.api.bankTransactions.createTransfer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fromAccountId: 3, toAccountId: 4, amount: 20
    }))
    expect(mocks.api.bankTransactions.create).not.toHaveBeenCalled()
    expect(mocks.message.success).toHaveBeenCalledWith('资金调拨已提交，待独立审核')
  })
  test.each([
    ['中文类型', ['存款', '利息', '转入', '费用', '转出', '取款']],
    ['英文别名', ['deposit', 'interest', 'transfer_in', 'fee', 'transfer_out', 'withdrawal']],
  ])('银行日记账打印按%s展示服务端非零期初、逐笔余额和汇总', async (_label, types) => {
    const amounts = [100, 8, 30, 11, 4, 20]
    const balances = [1100, 1108, 1138, 1127, 1123, 1103]
    const list = types.map((transactionType, index) => ({
      id: index + 1, transactionType, amount: amounts[index],
      transactionDate: `2026-09-${String(index + 1).padStart(2, '0')}`,
      relatedParty: '业务对方', description: `流水${index + 1}`,
      currencyCode: 'CNY', direction: index < 3 ? 'income' : 'expense',
      incomeAmount: index < 3 ? amounts[index] : 0,
      expenseAmount: index >= 3 ? amounts[index] : 0,
      balance: balances[index],
    }))
    mocks.api.bankTransactions.getPrintData.mockResolvedValue({ data: {
      list, balanceMode: 'account_balance',
      account: { id: 3, accountName: '银行A', accountNumber: '62220001', currencyCode: 'CNY' },
      summary: {
        startDate: '2026-09-01', endDate: '2026-09-30', status: 'approved', recordCount: 6,
        currencyCode: 'CNY', openingBalance: 1000, closingBalance: 1103,
        totalIncome: 138, totalExpense: 35, selectedNetAmount: 103,
        totalsByCurrency: [{ currencyCode: 'CNY', recordCount: 6, totalIncome: 138, totalExpense: 35, selectedNetAmount: 103, unknownDirectionCount: 0 }],
      },
    } })
    mocks.print.generateByDefaultTemplate.mockResolvedValue('<html>银行日记账</html>')
    await open(BankTransactions); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('finance', 'bank_statement', expect.objectContaining({
      accountName: expect.stringContaining('期初余额：1,000.00'), accountNumber: '62220001',
      totalIncome: 'CNY 138.00', totalExpense: 'CNY 35.00', finalBalance: '1,103.00', openingBalance: '1,000.00',
      startDate: '2026-09-01', endDate: '2026-09-30',
      items: [
        expect.objectContaining({ incomeAmount: '100.00', expenseAmount: '-', balance: '1,100.00' }),
        expect.objectContaining({ incomeAmount: '8.00', expenseAmount: '-', balance: '1,108.00' }),
        expect.objectContaining({ incomeAmount: '30.00', expenseAmount: '-', balance: '1,138.00' }),
        expect.objectContaining({ incomeAmount: '-', expenseAmount: '11.00', balance: '1,127.00' }),
        expect.objectContaining({ incomeAmount: '-', expenseAmount: '4.00', balance: '1,123.00' }),
        expect.objectContaining({ incomeAmount: '-', expenseAmount: '20.00', balance: '1,103.00' }),
      ],
    }))
    expect(mocks.print.previewDocument).toHaveBeenCalledExactlyOnceWith('<html>银行日记账</html>')
  })
  test('未知银行流水类型保留未分类说明，金额不会默认减为支出', async () => {
    mocks.api.bankTransactions.getPrintData.mockResolvedValue({ data: {
      list: [{ id: 1, transactionType: '其他', direction: 'unknown', amount: 10, currencyCode: 'CNY', transactionDate: '2026-09-01', incomeAmount: null, expenseAmount: null, balance: null }],
      balanceMode: 'selected_net', account: null,
      summary: { currencyCode: 'CNY', openingBalance: null, closingBalance: null, totalsByCurrency: [
        { currencyCode: 'CNY', recordCount: 1, totalIncome: 0, totalExpense: 0, selectedNetAmount: 0, unknownDirectionCount: 1 },
      ] },
    } })
    mocks.print.generateByDefaultTemplate.mockResolvedValue('<html>未分类流水</html>')
    await open(BankTransactions); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('finance', 'bank_statement', expect.objectContaining({
      accountName: expect.stringContaining('含1笔未识别收支'),
      totalExpense: 'CNY 0.00', finalBalance: '—（筛选净额：CNY 0.00）',
      items: [expect.objectContaining({ incomeAmount: '-', expenseAmount: '-', balance: '—', description: expect.stringContaining('未识别收支：其他；原金额：CNY 10.00') })],
    }))
    expect(mocks.print.previewDocument).toHaveBeenCalledExactlyOnceWith('<html>未分类流水</html>')
  })
  test('筛选净额不显示为账户期末余额，也不接收行上的残留余额', async () => {
    mocks.api.bankTransactions.getPrintData.mockResolvedValue({ data: {
      list: [{ id: 1, transactionType: '利息', direction: 'income', amount: 8, currencyCode: 'CNY', transactionDate: '2026-09-01', incomeAmount: 8, expenseAmount: 0, balance: 999 }],
      balanceMode: 'selected_net', account: null,
      summary: { currencyCode: 'CNY', openingBalance: 900, closingBalance: 999, totalsByCurrency: [
        { currencyCode: 'CNY', recordCount: 1, totalIncome: 8, totalExpense: 0, selectedNetAmount: 8, unknownDirectionCount: 0 },
      ] },
    } })
    await open(BankTransactions); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('finance', 'bank_statement', expect.objectContaining({
      accountName: expect.stringContaining('当前筛选流水；账户余额暂不可用'),
      totalIncome: 'CNY 8.00', finalBalance: '—（筛选净额：CNY 8.00）', openingBalance: '—',
      items: [expect.objectContaining({ incomeAmount: '8.00', expenseAmount: '-', balance: '—' })],
    }))
  })
  test('不同币种的打印金额分别列出，不生成跨币种合计或账户余额', async () => {
    mocks.api.bankTransactions.getPrintData.mockResolvedValue({ data: {
      list: ['CNY', 'USD'].map((currencyCode, index) => ({ id: index + 1, transactionType: '存款', direction: 'income', amount: index ? 20 : 100, currencyCode, transactionDate: '2026-09-01', incomeAmount: index ? 20 : 100, expenseAmount: 0, balance: null })),
      balanceMode: 'selected_net', account: null,
      summary: { currencyCode: null, openingBalance: null, closingBalance: null, totalIncome: null, totalExpense: null, selectedNetAmount: null, totalsByCurrency: [
        { currencyCode: 'CNY', recordCount: 1, totalIncome: 100, totalExpense: 0, selectedNetAmount: 100, unknownDirectionCount: 0 },
        { currencyCode: 'USD', recordCount: 1, totalIncome: 20, totalExpense: 0, selectedNetAmount: 20, unknownDirectionCount: 0 },
      ] },
    } })
    await open(BankTransactions); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).toHaveBeenCalledExactlyOnceWith('finance', 'bank_statement', expect.objectContaining({
      totalIncome: 'CNY 100.00；USD 20.00', totalExpense: 'CNY 0.00；USD 0.00',
      finalBalance: '—（筛选净额：CNY 100.00；USD 20.00）',
      items: [expect.objectContaining({ incomeAmount: 'CNY 100.00', balance: '—' }), expect.objectContaining({ incomeAmount: 'USD 20.00', balance: '—' })],
    }))
  })
  test('打印接口没有汇总契约时显示明确失败，不再从零推算账户余额', async () => {
    mocks.api.bankTransactions.getPrintData.mockResolvedValue({ data: { list: [{ id: 1, transactionType: '存款', amount: 10, transactionDate: '2026-09-01' }] } })
    await open(BankTransactions); await clickButton(wrapper, '打印')
    expect(mocks.print.generateByDefaultTemplate).not.toHaveBeenCalled()
    expect(mocks.print.previewDocument).not.toHaveBeenCalled()
    expect(mocks.message.error).toHaveBeenCalledWith(expect.stringContaining('银行打印数据未提供有效汇总'))
  })
  test('现金支出编辑不清空分类且输入0时不发送更新', async () => {
    mocks.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: [{ id: 1, transactionNumber: 'CASH1', transactionDate: '2026-09-16', type: 'expense', category: 'office', amount: 19, description: '纸张', status: 'draft' }], total: 1 } })
    await open(CashTransactions); await journalAction('编辑')
    const form = wrapper.get('[data-dialog="编辑现金交易"]')
    expect(form.get('[data-field="category"] select').element.value).toBe('office')
    await fillField(form, 'amount', 0); await clickButton(form, '确定'); expect(mocks.api.cashTransactions.update).not.toHaveBeenCalled()
    await fillField(form, 'amount', 20); await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.update).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ category: 'office', type: 'expense', amount: 20 }))
  })
  test('现金作废填写原因后刷新状态并移除作废按钮', async () => {
    const tx = { id: 1, transactionNumber: 'CASH1', transactionDate: '2026-09-16', type: 'income', category: 'other', amount: 42, description: '现金收入', status: 'approved' }
    mocks.api.cashTransactions.getList.mockResolvedValueOnce({ data: { transactions: [tx], total: 1 } }).mockResolvedValue({ data: { transactions: [{ ...tx, status: 'void' }], total: 1 } })
    mocks.box.prompt.mockResolvedValue({ value: '  退回现金  ' })
    await open(CashTransactions); await journalAction('作废冲销')
    expect(mocks.box.prompt.mock.calls[0][2].inputValidator('')).toBe('请填写作废原因')
    expect(mocks.api.cashTransactions.void).toHaveBeenCalledExactlyOnceWith(1, { reason: '退回现金' })
    expect(wrapper.text()).toContain('已作废')
    expect(wrapper.text()).not.toContain('作废冲销')
  })
})

describe('现金辅助核算录入', () => {
  test('HTTP camel otherIncome mapping enables other income and preserves its category value', async () => {
    mocks.api.cashTransactions.getOptions.mockResolvedValue({ data: cashOptions() })
    await open(CashTransactions)
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const form = wrapper.get('[data-dialog]')
    await fillField(form, 'category', 'other_income')
    await fillField(form, 'amount', 12.5)
    await fillField(form, 'description', '其他业务收入')
    expect(form.text()).not.toContain('科目未配置')
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ category: 'other_income', amount: 12.5 }))
  })

  const fillCashBasics = async () => {
    const form = wrapper.get('[data-dialog]')
    await fillField(form, 'category', 'sales')
    await fillField(form, 'amount', 25)
    await fillField(form, 'description', '项目现金收入')
    return form
  }

  test('打开录入时才加载实际科目要求，项目与对方科目客户均完整才允许保存', async () => {
    const options = cashOptions()
    options.accounts.cash = { id: 180, accountCode: '1010', hasProject: '1' }
    options.accounts.income.sales = { id: 580, accountCode: '5100', hasCustomer: true }
    mocks.api.cashTransactions.getOptions.mockResolvedValue({ data: options })
    await open(CashTransactions)
    expect(mocks.api.cashTransactions.getOptions).not.toHaveBeenCalled()
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const form = await fillCashBasics()
    expect(form.text()).toContain('客户、项目名称')
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).not.toHaveBeenCalled()
    await fillField(form, 'projectName', '  二期项目  ')
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).not.toHaveBeenCalled()
    await fillField(form, 'customerId', 9)
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: 25, customerId: 9, projectName: '二期项目' }))
  })

  test('支出取对方科目的部门要求，切换交易类型后重新校验', async () => {
    const options = cashOptions()
    options.accounts.expense.default.hasDepartment = true
    mocks.api.cashTransactions.getOptions.mockResolvedValue({ data: options })
    await open(CashTransactions)
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const form = await fillCashBasics()
    await form.get('input[type="radio"][value="expense"]').setValue(true)
    await fillField(form, 'category', 'office')
    expect(form.text()).toContain('要求填写：部门')
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).not.toHaveBeenCalled()
    await fillField(form, 'departmentId', 8)
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'expense', category: 'office', departmentId: 8 }))
  })

  test('编辑保留所有辅助及hr员工来源，新增下一笔不继承上一笔辅助项', async () => {
    const tx = { id: 1, transactionNumber: 'CASH-AUX', transactionDate: '2026-10-23', type: 'income', category: 'sales', amount: 25, description: '现场收款', status: 'draft', departmentId: 8, costCenterId: 7, customerId: 9, supplierId: 10, employeeId: 7, employeeSource: 'hr', projectId: 19, projectName: '现场项目', invoiceNumber: 'INV-AUX', settlementMethod: 'cash' }
    mocks.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: [tx], total: 1 } })
    await open(CashTransactions)
    await journalAction('编辑')
    const form = wrapper.get('[data-dialog]')
    expect(form.get('[data-field="employeeId"] select').element.value).toBe('hr:7')
    expect(form.get('[data-field="employeeId"] select').text()).toContain('原员工 #7 (hr)')
    await fillField(form, 'amount', 26)
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.update).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ ...tx, amount: 26 }))
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const next = await fillCashBasics()
    expect(next.get('[data-field="projectName"] input').element.value).toBe('')
    expect(next.get('[data-field="employeeId"] select').element.value).toBe('')
    await clickButton(next, '确定')
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ departmentId: null, employeeId: null, employeeSource: null, projectId: null, projectName: null, invoiceNumber: null, settlementMethod: null }))
  })

  test('辅助项加载失败或映射缺失时不能保存，重试恢复录入', async () => {
    const missing = cashOptions()
    missing.accounts.cash = null
    mocks.api.cashTransactions.getOptions.mockRejectedValueOnce(new Error('选项暂时不可用')).mockResolvedValueOnce({ data: missing }).mockResolvedValueOnce({ data: cashOptions() })
    await open(CashTransactions)
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const form = wrapper.get('[data-dialog]')
    expect(form.text()).toContain('选项暂时不可用')
    expect(form.findAll('button').find(button => button.text() === '确定').element.disabled).toBe(true)
    await clickButton(form, '重新加载')
    expect(form.text()).toContain('科目未配置')
    expect(form.findAll('button').find(button => button.text() === '确定').element.disabled).toBe(true)
    await clickButton(form, '取消')
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const ready = await fillCashBasics()
    await clickButton(ready, '确定')
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledOnce()
  })

  test('前次窗口迟到的辅助选项不会覆盖重新打开后的要求', async () => {
    const old = deferred()
    const latest = cashOptions()
    latest.accounts.cash.hasProject = true
    mocks.api.cashTransactions.getOptions.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: latest })
    await open(CashTransactions)
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    await clickButton(wrapper.get('[data-dialog]'), '取消')
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    old.resolve({ data: cashOptions() })
    await flushPromises()
    const form = await fillCashBasics()
    expect(form.text()).toContain('要求填写：项目名称')
    await clickButton(form, '确定')
    expect(mocks.api.cashTransactions.create).not.toHaveBeenCalled()
  })

  test('异步表单校验期间重复保存仍只创建一笔现金单', async () => {
    const pending = deferred()
    mocks.api.cashTransactions.create.mockReturnValueOnce(pending.promise)
    await open(CashTransactions)
    await clickButton(wrapper.get('.journal-actions'), '新增交易')
    const form = await fillCashBasics()
    const save = form.findAllComponents(financeStubs.ElButton).find(button => button.text() === '确定')
    save.vm.$emit('click')
    save.vm.$emit('click')
    await flushPromises()
    expect(mocks.api.cashTransactions.create).toHaveBeenCalledOnce()
    pending.resolve({ data: { id: 11 } })
    await flushPromises()
  })
})

describe('银行对账匹配操作', () => {
  test('按交易单号区分同金额流水，确认后查看匹配不再允许重复提交', async () => {
    const statement = { id: 40, referenceNumber: 'BANK-25', transactionDate: '2026-09-16', type: 'income', amount: 25, status: 'unmatched' }
    const transactions = [
      { id: 10, transactionNumber: 'PAY-25', transactionDate: '2026-09-16', type: '转入', amount: 25 },
      { id: 11, transactionNumber: 'RC-25-VOID', transactionDate: '2026-09-16', type: '转入', amount: 25 },
    ]
    mocks.api.getBankAccounts.mockResolvedValue({ data: { list: [{ id: 3, accountName: '银行A' }] } })
    mocks.api.getBankReconciliationBalanceSheet.mockResolvedValue({ data: { bookBalance: 1000, statementBalance: 1000, difference: 0 } })
    mocks.api.reconciliation.getStatementItems.mockResolvedValueOnce({ data: { list: [statement], total: 1 } })
      .mockResolvedValue({ data: { list: [{ ...statement, status: 'matched' }], total: 1 } })
    mocks.api.reconciliation.getPossibleMatches.mockResolvedValue({ data: transactions })
    mocks.api.reconciliation.getMatchedTransaction.mockResolvedValue({ data: [transactions[1]] })
    await open(Reconciliation)
    await fillField(wrapper, '选择账户', 3)
    await clickButton(wrapper, '开始对账'); await clickButton(wrapper, '导入对账单')
    const statementTable = wrapper.findAllComponents(financeStubs.ElTable).find(table => table.props('data')?.some(row => row.referenceNumber === 'BANK-25'))
    await selectJournalRow(statementTable)
    await clickButton(wrapper.get('[data-tab="bank_statement"] .journal-actions'), '手动匹配')
    const dialog = wrapper.get('[data-dialog="匹配交易记录"]')
    expect(dialog.text()).toContain('BANK-25')
    expect(dialog.get('[data-column="交易单号"]').text()).toContain('PAY-25')
    expect(dialog.get('[data-column="交易单号"]').text()).toContain('RC-25-VOID')
    expect(dialog.findAll('button').find(button => button.text() === '确认匹配').element.disabled).toBe(true)
    await dialog.findAll('[data-column="selection"] input')[1].setValue(true)
    await clickButton(dialog, '确认匹配')
    expect(mocks.api.reconciliation.confirmMatch).toHaveBeenCalledExactlyOnceWith({ statementItemId: 40, transactionIds: [11], accountId: 3 })
    await selectJournalRow(statementTable)
    await clickButton(wrapper.get('[data-tab="bank_statement"] .journal-actions'), '查看匹配')
    const matched = wrapper.get('[data-dialog="匹配交易记录"]')
    expect(matched.text()).toContain('已匹配的账面交易')
    expect(matched.text()).toContain('RC-25-VOID')
    expect(matched.text()).not.toContain('确认匹配')
    expect(matched.find('[data-column="selection"]').exists()).toBe(false)
    await clickButton(matched, '关闭')
    expect(wrapper.find('[data-dialog="匹配交易记录"]').exists()).toBe(false)
  })
})

describe('结转向导返回与凭证处理', () => {
  const openPeriod = { id: 9, periodName: '2026-09', startDate: '2026-09-01', endDate: '2026-09-30', isClosed: false }
  const preview = { canClose: true, period: openPeriod, summary: { totalIncome: 1458, totalExpense: 1040.33, netProfit: 417.67 }, closingItems: [] }
  test('关闭期间不出现在待选项，反关账后返回缓存页面刷新向导和历史', async () => {
    mocks.api.periods.getList.mockResolvedValueOnce({ data: { list: [{ id: 8, periodName: '2026-08', isClosed: true }, openPeriod] } })
      .mockResolvedValueOnce({ data: { list: [{ ...openPeriod, isClosed: true }] } })
      .mockResolvedValue({ data: { list: [openPeriod] } })
    mocks.api.glClosing.preview.mockResolvedValue({ data: preview })
    mocks.api.glClosing.history.mockResolvedValueOnce({ data: { list: [] } }).mockResolvedValue({ data: { list: [{ id: 1, entryNumber: 'PL-REOPEN', description: '期间重新开启冲销' }] } })
    const Host = defineComponent({ setup() { const visible = ref(true); return () => h('main', [h('button', { onClick: () => { visible.value = !visible.value } }, '切换页面'), h(KeepAlive, null, { default: () => visible.value ? h(PeriodClosing) : null })]) } })
    await open(Host)
    expect(wrapper.get('[data-field="待结转期间"] select').text()).not.toContain('2026-08')
    await clickButton(wrapper, '下一步'); await clickButton(wrapper, '确认并执行结转')
    expect(wrapper.text()).toContain('期末结转完成')
    expect(mocks.api.glClosing.execute).toHaveBeenCalledExactlyOnceWith(9)
    await clickButton(wrapper, '切换页面'); await clickButton(wrapper, '切换页面')
    expect(mocks.api.periods.getList).toHaveBeenCalledTimes(3)
    expect(wrapper.text()).not.toContain('期末结转完成')
    expect(wrapper.text()).toContain('PL-REOPEN')
    await clickButton(wrapper, '下一步')
    expect(wrapper.text()).toContain('417.67')
  })
  test('批量过账先修正异常日期，期间末日按钮回填两日期后继续过账所有正常凭证', async () => {
    const entry = { id: 101, entryNumber: 'JE-101', entryDate: '2026-08-31', postingDate: '2026-08-31', periodId: 9, periodName: '2026-09', periodStartDate: '2026-09-01', periodEndDate: '2026-09-30', dateValid: false, postingReady: false, totalDebit: 7, totalCredit: 7 }
    const valid = { ...entry, id: 102, entryNumber: 'JE-102', entryDate: '2026-09-17', postingDate: '2026-09-17', dateValid: true, postingReady: true }
    mocks.api.periods.getList.mockResolvedValue({ data: { list: [openPeriod] } })
    mocks.api.glClosing.history.mockResolvedValue({ data: { list: [] } })
    mocks.api.glClosing.preview.mockResolvedValue({ data: { ...preview, canClose: false, checks: [{ key: 'unposted_entries', name: '无未过账凭证', passed: false }] } })
    mocks.api.glClosing.getUnpostedEntries.mockResolvedValueOnce({ data: { entries: [entry, valid] } })
      .mockResolvedValueOnce({ data: { entries: [{ ...entry, dateValid: true, postingReady: true }, valid] } })
      .mockResolvedValue({ data: { entries: [] } })
    await open(PeriodClosing)
    await clickButton(wrapper, '下一步'); await clickButton(wrapper, '查看并过账'); await clickButton(wrapper, '一键过账')
    const dates = wrapper.get('[data-dialog="修正日期：JE-101"]')
    expect(dates.text()).toContain('2026-09-01')
    expect(dates.text()).toContain('2026-09-30')
    await clickButton(dates, '使用期间末日')
    expect(dates.get('[data-field="凭证日期"] input').element.value).toBe('2026-09-30')
    expect(dates.get('[data-field="过账日期"] input').element.value).toBe('2026-09-30')
    await clickButton(dates, '修正并继续一键过账')
    expect(mocks.api.glClosing.updateUnpostedEntryDates).toHaveBeenCalledExactlyOnceWith(101, { entry_date: '2026-09-30', posting_date: '2026-09-30', period_id: 9 })
    expect(mocks.api.postEntry.mock.calls.map(([id]) => id)).toEqual([101, 102])
    expect(wrapper.find('[data-dialog="修正日期：JE-101"]').exists()).toBe(false)
  })
})

describe('税务列表分页与返回刷新', () => {
  const taxPage = { list: [{ id: 1, invoiceNumber: 'TAX-PAGE-1', invoiceType: '进项', taxAmount: 13, totalAmount: 113, status: '未认证' }], total: 53, stats: { total: 53, pending: 4, inputTax: 117, outputTax: 130 } }
  test('分页采用后端总数，汇总金额不随当前页缩小，查询重置页码', async () => {
    mocks.api.tax.getInvoices.mockResolvedValue({ data: taxPage })
    await open(TaxInvoices)
    expect(wrapper.get('[data-pagination]').text()).toContain('53')
    expect(wrapper.text()).toContain('¥117.00'); expect(wrapper.text()).toContain('¥130.00')
    await clickButton(wrapper, '下一页')
    expect(mocks.api.tax.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 25, limit: 25 }))
    await clickButton(wrapper, '查询')
    expect(mocks.api.tax.getInvoices).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 0, limit: 25 }))
  })
  test.each([['tax', TaxInvoices], ['budget', BudgetList]])('返回缓存列表会取回最新业务状态：%s', async (kind, component) => {
    const fetch = kind === 'tax' ? mocks.api.tax.getInvoices : mocks.api.budgets.getList
    fetch.mockResolvedValueOnce({ data: kind === 'tax' ? taxPage : { list: [{ id: 1, budgetNo: 'BG-1', budgetName: '预算', status: 'draft' }], total: 1 } })
      .mockResolvedValue({ data: kind === 'tax' ? { ...taxPage, list: [{ ...taxPage.list[0], invoiceNumber: 'RED-REISSUED' }] } : { list: [{ id: 1, budgetNo: 'BG-1', budgetName: '预算', status: 'executing' }], total: 1 } })
    const Host = defineComponent({ setup() { const visible = ref(true); return () => h('main', [h('button', { onClick: () => { visible.value = !visible.value } }, '切换页面'), h(KeepAlive, null, { default: () => visible.value ? h(component) : null })]) } })
    await open(Host)
    expect(fetch).toHaveBeenCalledOnce()
    if (kind === 'budget') {
      await selectJournalRow()
    }
    await clickButton(wrapper, '切换页面'); await clickButton(wrapper, '切换页面')
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain(kind === 'tax' ? 'RED-REISSUED' : '关闭')
  })
  test('纳税申报保留分页总数且缴税账户显示实际余额', async () => {
    mocks.api.tax.getReturns.mockResolvedValue({ data: { list: [{ id: 1, returnPeriod: '2026-09', returnType: '增值税', status: '已申报', taxPayable: 13 }], total: 12 } })
    await open(TaxReturns)
    expect(wrapper.get('[data-pagination]').text()).toContain('12')
    await journalAction('缴纳税款')
    const dialog = wrapper.get('[data-dialog="缴纳税款"]')
    expect(dialog.text()).toContain('银行A（余额 1,000.00）')
    expect(dialog.get('[data-field="付款账户"] select').element.value).toBe('3')
    await clickButton(dialog, '确认缴纳')
    expect(mocks.api.tax.payReturn).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ bank_account_id: 3 }))
  })
})
