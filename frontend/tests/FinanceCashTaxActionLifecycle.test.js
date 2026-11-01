import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BankAccounts from '@/views/finance/cash/BankAccounts.vue'
import CashTransactions from '@/views/finance/cash/CashTransactions.vue'
import BankTransactions from '@/views/finance/cash/Transactions.vue'
import Reconciliation from '@/views/finance/cash/Reconciliation.vue'
import Expenses from '@/views/finance/expenses/Expenses.vue'
import TaxInvoices from '@/views/finance/tax/TaxInvoices.vue'
import TaxReturns from '@/views/finance/tax/TaxReturns.vue'
import { clickButton, fillField, financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.map(name => [name, vi.fn()]))
  return {
    api: {
      ...methods(['getBankAccounts', 'getBankAccountsStats', 'createBankAccount', 'updateBankAccount', 'updateBankAccountStatus', 'getExpensePaymentAccounts', 'getExpenses', 'getExpense', 'getExpenseCategories', 'getExpenseStats', 'createExpense', 'updateExpense', 'submitExpense', 'approveExpense', 'payExpense', 'voidExpensePayment', 'cancelExpense', 'deleteExpense', 'getBankReconciliationBalanceSheet', 'getCashFlowStatistics']),
      settings: methods(['getOptions']), cost: methods(['getCostCenterOptions']),
      tax: methods(['getInvoices', 'createInvoice', 'certifyInvoice', 'deductInvoice', 'voidInvoice', 'getAvailableDocuments', 'linkInvoice', 'unlinkInvoice', 'updateInvoiceNumber', 'getReturns', 'getReturn', 'createReturn', 'submitReturn', 'reopenReturn', 'payReturn', 'voidReturnPayment', 'deleteReturn', 'getPaymentAccounts', 'getPartyOptions']),
      cashTransactions: methods(['getList', 'getStats', 'getOptions', 'create', 'update', 'submit', 'approve', 'reject', 'void', 'delete']),
      bankTransactions: methods(['getList', 'getTransferRequests', 'create', 'update', 'createTransfer', 'submit', 'audit', 'approveTransfer', 'rejectTransfer', 'delete']),
      reconciliation: methods(['getStatementItems', 'getPossibleMatches', 'getMatchedTransaction', 'confirmMatch', 'cancelReconciliation']),
    },
    message: methods(['success', 'warning', 'error', 'info']),
    box: methods(['confirm', 'prompt']), permissions: new Set(), push: vi.fn(),
  }
})
vi.mock('@/api', () => ({ financeApi: mocks.api }))
vi.mock('@/api/finance', () => ({ financeApi: mocks.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, hasPermission: permission => mocks.permissions.has(permission) }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: mocks.push }) }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: mocks.box }))

let wrapper
const pending = () => {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
const bank = { id: 3, accountName: '人民币账户', accountNumber: '123', bankName: '测试银行', currency: 'CNY', isActive: true }
const expense = () => ({ id: 12, categoryId: 4, expenseNumber: 'EXP-12', title: '办公报销', amount: 88, expenseDate: '2026-10-24', status: 'approved' })
const open = async (component, permission = true) => {
  wrapper = mount(component, { global: { plugins: [createPinia()], stubs: financeStubs,
    directives: { ...financeDirectives, ...(permission ? {} : { permission: (el, binding) => { if (!mocks.permissions.has(binding.value)) el.remove() } }) } } })
  await flushPromises()
  return wrapper
}
const button = (scope, text) => scope.findAll('button').find(item => item.text().trim() === text)
const reset = object => Object.values(object).forEach(value => {
  if (vi.isMockFunction(value)) value.mockReset().mockResolvedValue({ data: {} })
  else if (value && typeof value === 'object' && !(value instanceof Set)) reset(value)
})
beforeEach(() => {
  reset(mocks)
  mocks.permissions = new Set(['finance:cash:view', 'finance:cash:create', 'finance:cash:update', 'finance:cash:approve', 'finance:cash:delete', 'finance:cash:reconcile', 'finance:expenses:create', 'finance:expenses:update', 'finance:expenses:pay', 'finance:expenses:approve', 'finance:tax:create', 'finance:tax:update', 'finance:tax:pay'])
  mocks.box.confirm.mockResolvedValue('confirm')
  mocks.box.prompt.mockResolvedValue({ value: '原因' })
  mocks.api.settings.getOptions.mockResolvedValue({ data: {} })
  mocks.api.getBankAccounts.mockResolvedValue({ data: [bank] })
  mocks.api.getExpensePaymentAccounts.mockResolvedValue({ data: [bank] })
  mocks.api.tax.getPaymentAccounts.mockResolvedValue({ data: [bank] })
  mocks.api.getExpenses.mockResolvedValue({ data: { list: [expense()], total: 1 } })
  mocks.api.getExpense.mockImplementation(async () => ({ data: expense() }))
  mocks.api.getExpenseCategories.mockResolvedValue({ data: [{ id: 4, name: '办公费用' }] })
  mocks.api.getExpenseStats.mockResolvedValue({ data: {} })
  mocks.api.cost.getCostCenterOptions.mockResolvedValue({ data: [{ id: 7, name: '总经办' }] })
  mocks.api.tax.getInvoices.mockResolvedValue({ data: [] })
  mocks.api.tax.getPartyOptions.mockImplementation(async ({ invoiceType }) => ({ data: { list: [{ id: invoiceType === '进项' ? 6 : 8, name: invoiceType === '进项' ? '供应商甲' : '客户乙', taxNumber: null }] } }))
  mocks.api.tax.getReturns.mockResolvedValue({ data: [] })
  mocks.api.cashTransactions.getList.mockResolvedValue({ data: { transactions: [], total: 0 } })
  mocks.api.cashTransactions.getStats.mockResolvedValue({ data: {} })
  mocks.api.cashTransactions.getOptions.mockResolvedValue({ data: { accounts: { cash: { id: 1 }, income: { sales: { id: 2 }, otherIncome: { id: 2 } }, expense: { default: { id: 3 } } }, departments: [], customers: [], suppliers: [], employees: [] } })
  mocks.api.bankTransactions.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.bankTransactions.getTransferRequests.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.reconciliation.getStatementItems.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.api.getBankReconciliationBalanceSheet.mockResolvedValue({ data: { bookBalance: 0, statementBalance: 0, difference: 0 } })
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

describe('银行账户按钮与保存', () => {
  test('缺更新权限不能看到冻结/激活按钮', async () => {
    mocks.permissions.delete('finance:cash:update')
    await open(BankAccounts, false)
    wrapper.vm.selectedAccount = { ...bank, status: 'active' }
    await flushPromises()
    expect(wrapper.text()).not.toContain('冻结账户')
    expect(wrapper.text()).not.toContain('编辑账户')
  })

  test('表单在异步验证阶段就锁定，保存失败保留内容，可重试', async () => {
    await open(BankAccounts)
    await clickButton(wrapper, '新增账户')
    Object.assign(wrapper.vm.accountForm, { accountName: '新账户', accountNumber: '456', bankName: '开户行', openDate: '2026-10-24' })
    const validation = pending()
    wrapper.vm.accountFormRef.validate = vi.fn().mockReturnValue(validation.promise)
    mocks.api.createBankAccount.mockRejectedValueOnce(new Error('余额配置失败')).mockResolvedValueOnce({ data: { id: 5 } })
    const first = wrapper.vm.saveAccount()
    await wrapper.vm.saveAccount()
    expect(wrapper.vm.accountFormRef.validate).toHaveBeenCalledOnce()
    expect(wrapper.vm.saveLoading).toBe(true)
    validation.resolve(true); await first; await flushPromises()
    expect(mocks.api.createBankAccount).toHaveBeenCalledOnce()
    expect(wrapper.vm.dialogVisible).toBe(true)
    expect(wrapper.vm.accountForm.accountName).toBe('新账户')
    wrapper.vm.accountFormRef.validate = vi.fn().mockResolvedValue(true)
    await clickButton(wrapper.get('[data-dialog]'), '确认')
    expect(mocks.api.createBankAccount).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.dialogVisible).toBe(false)
  })

  test('银行编辑的建档日期只读，保存不携带旧余额或初始余额', async () => {
    await open(BankAccounts)
    wrapper.vm.handleEdit({ ...bank, status: 'active', balance: 500, initialBalance: 200, openDate: '2026-09-01' })
    await flushPromises()
    const dialog = wrapper.get('[data-dialog]')
    expect(dialog.get('[data-field="建档日期"] input').element.disabled).toBe(true)
    expect(dialog.get('[data-field="建档日期"] input').element.value).toBe('2026-09-01')
    await clickButton(dialog, '确认')
    expect(mocks.api.updateBankAccount).toHaveBeenCalledOnce()
    expect(mocks.api.updateBankAccount.mock.calls[0][1]).not.toHaveProperty('current_balance')
    expect(mocks.api.updateBankAccount.mock.calls[0][1]).not.toHaveProperty('initial_balance')
  })
})

describe('费用按钮与付款', () => {
  test('只用费用付款选项，过滤外币冻结账户，余额不展示仍能支付', async () => {
    mocks.api.getExpensePaymentAccounts.mockResolvedValue({ data: [bank, { ...bank, id: 4, currency: 'USD' }, { ...bank, id: 5, isActive: false }] })
    await open(Expenses)
    expect(mocks.api.getBankAccounts).not.toHaveBeenCalled()
    await wrapper.vm.handlePay(expense()); await flushPromises()
    expect(wrapper.vm.bankAccounts.map(item => item.id)).toEqual([3])
    Object.assign(wrapper.vm.payForm, { bankAccountId: 3, paymentDate: '2026-10-24', costCenterId: 7 })
    const confirmation = pending()
    mocks.box.confirm.mockReturnValue(confirmation.promise)
    const first = wrapper.vm.handlePayAction()
    await flushPromises()
    await wrapper.vm.handlePayAction()
    expect(mocks.box.confirm).toHaveBeenCalledOnce()
    expect(wrapper.vm.paying).toBe(true)
    confirmation.resolve('confirm'); await first; await flushPromises()
    expect(mocks.api.payExpense).toHaveBeenCalledExactlyOnceWith(12, { bankAccountId: 3, paymentDate: '2026-10-24', costCenterId: 7 })
    expect(wrapper.vm.payDialogVisible).toBe(false)
  })

  test('付款失败保留选择和详情状态，重新点击可完成', async () => {
    mocks.api.payExpense.mockRejectedValueOnce(new Error('当前余额不足'))
    await open(Expenses)
    const row = expense()
    await wrapper.vm.handlePay(row); await flushPromises()
    Object.assign(wrapper.vm.payForm, { bankAccountId: 3, paymentDate: '2026-10-24' })
    await clickButton(wrapper.get('[data-dialog="费用付款"]'), '确认付款')
    expect(wrapper.vm.payDialogVisible).toBe(true)
    expect(wrapper.vm.payForm.bankAccountId).toBe(3)
    expect(row.status).toBe('approved')
    await clickButton(wrapper.get('[data-dialog="费用付款"]'), '确认付款')
    expect(mocks.api.payExpense).toHaveBeenCalledTimes(2)
    expect(row.status).toBe('paid')
  })

  test('提交和审批成功立即更新打开的详情，列表刷新失败也不留过期按钮', async () => {
    const row = { ...expense(), status: 'draft' }
    mocks.api.getExpense.mockResolvedValue({ data: row })
    await open(Expenses)
    await wrapper.vm.handleView(row)
    mocks.api.getExpenses.mockRejectedValue(new Error('列表网络错误'))
    const confirmation = pending(); mocks.box.confirm.mockReturnValueOnce(confirmation.promise)
    const first = wrapper.vm.handleSubmit(wrapper.vm.expenseForm)
    await wrapper.vm.handleSubmit(wrapper.vm.expenseForm)
    confirmation.resolve('confirm'); await first; await flushPromises()
    expect(mocks.api.submitExpense).toHaveBeenCalledOnce()
    expect(wrapper.vm.expenseForm.status).toBe('pending')
    wrapper.vm.handleApprove(wrapper.vm.expenseForm)
    const approval = pending(); mocks.api.approveExpense.mockReturnValueOnce(approval.promise)
    const approve = wrapper.vm.handleApproveAction('approve')
    await wrapper.vm.handleApproveAction('reject')
    approval.resolve({ data: {} }); await approve; await flushPromises()
    expect(mocks.api.approveExpense).toHaveBeenCalledOnce()
    expect(wrapper.vm.expenseForm.status).toBe('approved')
  })
})

describe('税票和申报操作', () => {
  test('例外税票必须选真实往来方，提交供应商身份及税号，切换销项清除旧供应商', async () => {
    await open(TaxInvoices)
    await clickButton(wrapper.get('.journal-actions'), '例外发票录入')
    const dialog = wrapper.get('[data-dialog]')
    await fillField(dialog, 'invoiceNumber', 'TAX-NEW')
    await fillField(dialog, 'amountExcludingTax', 100)
    await clickButton(dialog, '确认')
    expect(mocks.api.tax.createInvoice).not.toHaveBeenCalled()
    await fillField(dialog, 'partyId', 6)
    await fillField(dialog, '税号', 'TAX-SUP-6')
    await clickButton(dialog, '确认')
    expect(mocks.api.tax.createInvoice).toHaveBeenCalledWith(expect.objectContaining({ supplierId: 6, customerId: null, supplierOrCustomerName: '供应商甲', supplierTaxNumber: 'TAX-SUP-6' }))
    expect(mocks.api.tax.createInvoice.mock.calls[0][0]).not.toHaveProperty('partyId')
    await clickButton(wrapper.get('.journal-actions'), '例外发票录入')
    const next = wrapper.get('[data-dialog]')
    await fillField(next, 'partyId', 6)
    await fillField(next, 'invoiceType', '销项')
    expect(wrapper.vm.createForm.supplierId).toBeNull()
    expect(wrapper.vm.createForm.partyId).toBeNull()
    await fillField(next, 'partyId', 8)
    expect(wrapper.vm.createForm.customerId).toBe(8)
    expect(wrapper.vm.createForm.supplierOrCustomerName).toBe('客户乙')
  })

  test('往来方请求按发票类型隔离，旧供应商响应不能成为销项客户', async () => {
    await open(TaxInvoices)
    const old = pending()
    mocks.api.tax.getPartyOptions.mockReturnValueOnce(old.promise)
    const first = wrapper.vm.handleCreate()
    wrapper.vm.createForm.invoiceType = '销项'
    wrapper.vm.handlePartyTypeChange(); await flushPromises()
    old.resolve({ data: [{ id: 6, name: '旧供应商' }] }); await first; await flushPromises()
    expect(wrapper.vm.partyOptions.map(item => item.id)).toEqual([8])
  })
  test('认证确认框期间重复点击只发一次，失败保留详情可重试', async () => {
    const row = { id: 5, invoiceNumber: 'TAX-5', invoiceType: '进项', status: '未认证', amountExcludingTax: 100, taxAmount: 13, totalAmount: 113 }
    mocks.api.tax.getInvoices.mockResolvedValue({ data: [row] })
    await open(TaxInvoices)
    await wrapper.vm.handleView(row)
    const confirmation = pending(); mocks.box.confirm.mockReturnValueOnce(confirmation.promise)
    mocks.api.tax.certifyInvoice.mockRejectedValueOnce(new Error('期间已关闭'))
    const first = wrapper.vm.handleCertify(row)
    await wrapper.vm.handleCertify(row)
    expect(mocks.box.confirm).toHaveBeenCalledOnce()
    confirmation.resolve('confirm'); await first; await flushPromises()
    expect(mocks.api.tax.certifyInvoice).toHaveBeenCalledOnce()
    expect(wrapper.vm.detailDialogVisible).toBe(true)
    expect(row.status).toBe('未认证')
    await clickButton(wrapper.get('[data-dialog]'), '认证发票')
    expect(mocks.api.tax.certifyInvoice).toHaveBeenCalledTimes(2)
    expect(row.status).toBe('已认证')
  })

  test('关联单据搜索的过期响应不能覆盖当前类型和选择', async () => {
    await open(TaxInvoices)
    const old = pending()
    mocks.api.tax.getAvailableDocuments.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { list: [{ id: 8, invoiceNumber: 'AR-8' }] } })
    wrapper.vm.handleLink({ id: 5, invoiceType: '进项' })
    wrapper.vm.linkForm.documentType = 'ar_invoice'
    wrapper.vm.handleLinkTypeChange(); await flushPromises()
    old.resolve({ data: [{ id: 7, invoiceNumber: 'AP-7' }] }); await flushPromises()
    expect(wrapper.vm.availableDocuments.map(item => item.id)).toEqual([8])
    expect(wrapper.vm.linkForm.selectedId).toBeNull()
  })

  test('缴税账户没有余额信息时仍可选，确认失败不关窗口且可重试', async () => {
    await open(TaxReturns)
    const row = { id: 9, status: '已申报', returnPeriod: '2026-10', returnType: '增值税', taxPayable: 30 }
    await wrapper.vm.handlePay(row); await flushPromises()
    expect(wrapper.vm.payForm.bankAccountId).toBe(3)
    const dialog = wrapper.get('[data-dialog="缴纳税款"]')
    expect(dialog.text()).toContain('余额未展示')
    expect(dialog.findAll('option').find(item => item.element.value === '3').element.disabled).toBe(false)
    mocks.api.tax.payReturn.mockRejectedValueOnce(new Error('当前余额不足'))
    const confirmation = pending(); mocks.box.confirm.mockReturnValueOnce(confirmation.promise)
    const first = wrapper.vm.confirmPay()
    await wrapper.vm.confirmPay()
    expect(mocks.box.confirm).toHaveBeenCalledOnce()
    confirmation.resolve('confirm'); await first; await flushPromises()
    expect(wrapper.vm.payDialogVisible).toBe(true)
    expect(row.status).toBe('已申报')
    await clickButton(dialog, '确认缴纳')
    expect(mocks.api.tax.payReturn).toHaveBeenCalledTimes(2)
    expect(row.status).toBe('已缴纳')
  })

  test.each([
    ['submit', '草稿', '已申报'],
    ['reopen', '已申报', '草稿'],
    ['pay', '已申报', '已缴纳'],
    ['void', '已缴纳', '已申报'],
  ])('申报详情 %s 成功后立即回读权威税额、流程日期和审计备注', async (action, initialStatus, nextStatus) => {
    const row = { id: 9, status: initialStatus, returnPeriod: '2026-10', returnType: '增值税', taxPayable: 30, taxPaid: initialStatus === '已缴纳' ? 30 : 0,
      declarationDate: null, paymentDate: null, remark: '原备注' }
    const restored = { ...row, status: nextStatus, taxPayable: 26, taxPaid: action === 'pay' ? 26 : 0,
      declarationDate: action === 'reopen' ? null : '2026-10-24', paymentDate: action === 'pay' ? '2026-10-24' : null, remark: '服务器审计备注' }
    mocks.api.tax.getReturn.mockResolvedValueOnce({ data: row }).mockResolvedValueOnce({ data: restored })
    await open(TaxReturns)
    await wrapper.vm.handleView(row)
    if (action === 'submit') await wrapper.vm.handleSubmit(wrapper.vm.viewData)
    else if (action === 'reopen') await wrapper.vm.handleReopen(wrapper.vm.viewData)
    else if (action === 'void') await wrapper.vm.handleVoidPayment(wrapper.vm.viewData)
    else {
      await wrapper.vm.handlePay(wrapper.vm.viewData)
      await wrapper.vm.confirmPay()
    }
    await flushPromises()
    expect(mocks.api.tax.getReturn).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.viewData).toMatchObject(restored)
    const dialog = wrapper.get('[data-dialog="纳税申报详情"]')
    expect(dialog.text()).toContain('服务器审计备注')
    expect(dialog.text()).toContain(action === 'reopen' ? '未申报' : '2026-10-24')
  })

  test('申报写入完成但详情重读失败时关闭旧详情，提示重新打开', async () => {
    const row = { id: 9, status: '草稿', returnPeriod: '2026-10', returnType: '增值税', taxPayable: 30, taxPaid: 0 }
    mocks.api.tax.getReturn.mockResolvedValueOnce({ data: row }).mockRejectedValueOnce(new Error('详情网络错误'))
    await open(TaxReturns)
    await wrapper.vm.handleView(row)
    await wrapper.vm.handleSubmit(wrapper.vm.viewData)
    expect(mocks.api.tax.submitReturn).toHaveBeenCalledOnce()
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(mocks.message.error).toHaveBeenCalledWith(expect.stringContaining('重新打开'))
  })

  test('申报操作后的详情响应晚到时，不能恢复用户已关闭的对话框', async () => {
    const row = { id: 9, status: '草稿', returnPeriod: '2026-10', returnType: '增值税', taxPayable: 30, taxPaid: 0 }
    const refresh = pending()
    mocks.api.tax.getReturn.mockResolvedValueOnce({ data: row }).mockReturnValueOnce(refresh.promise)
    await open(TaxReturns)
    await wrapper.vm.handleView(row)
    const operation = wrapper.vm.handleSubmit(wrapper.vm.viewData)
    await flushPromises()
    expect(mocks.api.tax.getReturn).toHaveBeenCalledTimes(2)
    wrapper.vm.viewDialogVisible = false
    await flushPromises()
    const closedData = { ...wrapper.vm.viewData }
    refresh.resolve({ data: { ...row, status: '已申报', declarationDate: '2026-10-24' } })
    await operation
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.viewData).toEqual(closedData)
    expect(wrapper.find('[data-dialog="纳税申报详情"]').exists()).toBe(false)
  })

  test('当前自动缴纳只支持增值税，正数所得税在列表和详情禁用并说明原因', async () => {
    const row = { id: 10, status: '已申报', returnPeriod: '2026-10', returnType: '企业所得税', incomeTaxPayable: 20, taxPayable: 0, taxPaid: 0 }
    mocks.api.tax.getReturns.mockResolvedValue({ data: [row] })
    mocks.api.tax.getReturn.mockResolvedValue({ data: row })
    await open(TaxReturns)
    wrapper.vm.selectedReturn = row
    await wrapper.vm.handleView(row)
    await flushPromises()
    expect(button(wrapper.get('.journal-actions'), '缴纳税款').element.disabled).toBe(true)
    const dialog = wrapper.get('[data-dialog="纳税申报详情"]')
    expect(button(dialog, '缴纳税款').element.disabled).toBe(true)
    expect(dialog.text()).toContain('当前自动缴纳仅支持增值税')
    await wrapper.vm.handlePay(row)
    expect(wrapper.vm.payDialogVisible).toBe(false)
    expect(mocks.api.tax.getPaymentAccounts).not.toHaveBeenCalled()
    wrapper.vm.currentPayRow = row
    await wrapper.vm.confirmPay()
    expect(mocks.api.tax.payReturn).not.toHaveBeenCalled()
    expect(mocks.message.warning).toHaveBeenCalledWith(expect.stringContaining('当前自动缴纳仅支持增值税'))
  })

  test.each([0, '0.00'])('零额所得税 %s 保持可办理，不强制银行账户', async amount => {
    const row = { id: 10, status: '已申报', returnPeriod: '2026-10', returnType: '企业所得税', incomeTaxPayable: amount, taxPayable: 0, taxPaid: 0 }
    mocks.api.tax.getReturn.mockResolvedValue({ data: row })
    mocks.api.tax.getPaymentAccounts.mockResolvedValue({ data: [] })
    await open(TaxReturns)
    wrapper.vm.selectedReturn = row
    await wrapper.vm.handleView(row)
    expect(button(wrapper.get('.journal-actions'), '缴纳税款').element.disabled).toBe(false)
    expect(button(wrapper.get('[data-dialog="纳税申报详情"]'), '缴纳税款').element.disabled).toBe(false)
    await wrapper.vm.handlePay(row)
    expect(wrapper.vm.payDialogVisible).toBe(true)
    await wrapper.vm.confirmPay()
    expect(mocks.api.tax.payReturn).toHaveBeenCalledWith(10, expect.objectContaining({ bank_account_id: null }))
  })
})

describe('银行对账来源和重复写入', () => {
  test('查询失败不保留上一对账单的候选选择，晚到响应也不能覆盖新单', async () => {
    await open(Reconciliation)
    wrapper.vm.selectedAccount = 3
    const old = pending()
    mocks.api.reconciliation.getPossibleMatches.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error('offline'))
    const first = wrapper.vm.matchTransaction({ id: 10, status: 'unmatched' })
    const second = wrapper.vm.matchTransaction({ id: 11, status: 'unmatched' })
    await second
    old.resolve({ data: [{ id: 99 }] }); await first; await flushPromises()
    expect(wrapper.vm.selectedStatementItem.id).toBe(11)
    expect(wrapper.vm.matchingTransactions).toEqual([])
    expect(wrapper.vm.selectedTransactions).toEqual([])
    expect(button(wrapper.get('[data-dialog]'), '确认匹配').element.disabled).toBe(true)
    await wrapper.vm.confirmMatch()
    expect(mocks.api.reconciliation.confirmMatch).not.toHaveBeenCalled()
  })

  test('确认匹配只写一次，失败保留来源和选择供重试，切换账户后旧选择失效', async () => {
    await open(Reconciliation)
    wrapper.vm.selectedAccount = 3
    mocks.api.reconciliation.getPossibleMatches.mockResolvedValue({ data: [{ id: 99 }] })
    await wrapper.vm.matchTransaction({ id: 10, status: 'unmatched' })
    wrapper.vm.selectedTransactions = [{ id: 99 }]
    const request = pending(); mocks.api.reconciliation.confirmMatch.mockReturnValueOnce(request.promise)
    const first = wrapper.vm.confirmMatch()
    await wrapper.vm.confirmMatch()
    expect(mocks.api.reconciliation.confirmMatch).toHaveBeenCalledExactlyOnceWith({ statementItemId: 10, transactionIds: [99], accountId: 3 })
    request.reject(new Error('匹配金额不符')); await first; await flushPromises()
    expect(wrapper.vm.matchDialogVisible).toBe(true)
    expect(wrapper.vm.selectedTransactions).toEqual([{ id: 99 }])
    wrapper.vm.selectedAccount = 4
    await wrapper.vm.confirmMatch()
    expect(mocks.api.reconciliation.confirmMatch).toHaveBeenCalledOnce()
    expect(wrapper.vm.matchDialogVisible).toBe(false)
  })

  test('选中账面流水按钮进入银行明细，只有本次候选中的相同ID会预选', async () => {
    await open(Reconciliation)
    wrapper.vm.selectedAccount = 3
    wrapper.vm.isReconciling = true
    wrapper.vm.selectedUnreconciled = [{ id: 99 }, { id: 100 }]
    await flushPromises()
    await clickButton(wrapper, '选择银行明细匹配 (2)')
    expect(wrapper.vm.activeTab).toBe('bank_statement')
    mocks.api.reconciliation.getPossibleMatches.mockResolvedValue({ data: [{ id: 99 }, { id: 101 }] })
    await wrapper.vm.matchTransaction({ id: 10, status: 'unmatched' })
    expect(wrapper.vm.selectedTransactions).toEqual([{ id: 99 }])
    await wrapper.vm.confirmMatch()
    expect(mocks.api.reconciliation.confirmMatch).toHaveBeenCalledWith({ statementItemId: 10, transactionIds: [99], accountId: 3 })
  })
})

describe('现金和银行审批', () => {
  test.each([CashTransactions, BankTransactions])('审核中重复确认/驳回不会再写接口，成功后当前状态立刻改变', async component => {
    const request = pending()
    const audit = component === CashTransactions ? mocks.api.cashTransactions.approve : mocks.api.bankTransactions.audit
    audit.mockReturnValueOnce(request.promise)
    await open(component)
    const row = { id: 7, status: 'pending' }
    const modal = pending(); mocks.box.prompt.mockReturnValueOnce(modal.promise)
    wrapper.vm.handleAudit(row)
    const options = mocks.box.prompt.mock.calls.at(-1)[2]
    const instance = { inputValue: '核对通过', confirmButtonLoading: false, cancelButtonLoading: false }
    const done = vi.fn()
    const first = options.beforeClose('confirm', instance, done)
    await options.beforeClose('cancel', instance, done)
    expect(audit).toHaveBeenCalledOnce()
    request.resolve({ data: {} }); await first; await flushPromises()
    expect(row.status).toBe('approved')
    expect(done).toHaveBeenCalledOnce()
    modal.resolve({ value: '核对通过' }); await flushPromises()
    expect(wrapper.vm.actionPending).toBe(false)
  })

  test('现金草稿列表提供删除按钮，取消确认不发送请求也不报错误', async () => {
    await open(CashTransactions)
    wrapper.vm.selectedTransaction = { id: 7, status: 'draft', description: '草稿' }
    await flushPromises()
    expect(button(wrapper.get('.journal-actions'), '删除')).toBeDefined()
    mocks.box.confirm.mockRejectedValueOnce('close')
    await clickButton(wrapper.get('.journal-actions'), '删除')
    expect(mocks.api.cashTransactions.delete).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(wrapper.vm.actionPending).toBe(false)
  })

  test('手工银行流水有作废入口，保留原状态直到接口成功且重复点击只写一次', async () => {
    await open(BankTransactions)
    const row = { id: 7, status: 'approved', transactionNumber: 'TX-7', type: 'income', transactionType: '存款', isReconciled: false }
    wrapper.vm.selectedTransaction = row
    await flushPromises()
    expect(button(wrapper.get('.journal-card .journal-actions'), '作废冲销')).toBeDefined()
    mocks.api.bankTransactions.audit.mockRejectedValueOnce(new Error('请通过原业务撤销'))
    await clickButton(wrapper.get('.journal-card .journal-actions'), '作废冲销')
    expect(row.status).toBe('approved')
    const modal = pending(); mocks.box.prompt.mockReturnValueOnce(modal.promise)
    const first = wrapper.vm.voidTransaction(row)
    await wrapper.vm.voidTransaction(row)
    expect(mocks.box.prompt).toHaveBeenCalledTimes(2)
    modal.resolve({ value: '手工录入错误' }); await first; await flushPromises()
    expect(mocks.api.bankTransactions.audit).toHaveBeenLastCalledWith(7, { status: 'void', remark: '手工录入错误' })
    expect(mocks.api.bankTransactions.audit).toHaveBeenCalledTimes(2)
    expect(row.status).toBe('void')
    expect(wrapper.vm.getAuditStatusText('void')).toBe('已作废')
  })

  test.each([
    { relatedInvoiceId: 1 }, { category: '税费' }, { category: '资产处置' }, { transactionType: '转出' },
    { transactionNumber: 'TX-7-VOID' }, { isReconciled: true },
  ])('已知来源或已对账流水隐藏单独作废按钮 %j', async overrides => {
    await open(BankTransactions)
    const row = { id: 7, status: 'approved', transactionNumber: 'TX-7', transactionType: '存款', ...overrides }
    wrapper.vm.selectedTransaction = row
    await flushPromises()
    expect(button(wrapper.get('.journal-card .journal-actions'), '作废冲销')).toBeUndefined()
    await wrapper.vm.voidTransaction(row)
    expect(mocks.api.bankTransactions.audit).not.toHaveBeenCalled()
  })
})
