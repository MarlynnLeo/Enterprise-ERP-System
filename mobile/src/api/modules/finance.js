import { getBusinessDate } from '@/utils/format'
/**
 * 财务管理 API 模块
 *
 * reverseEntry: 会计冲销（创建相反分录）
 * rejectEntry: 已废弃别名，请勿当作草稿驳回
 */
import api from '../client'

export const financeApi = {
  // 总账管理 — 后端路由: /api/finance/accounts
  getAccounts(params) {
    return api.get('/finance/accounts', { params })
  },

  getAccount(id) {
    return api.get(`/finance/accounts/${id}`)
  },

  createAccount(data) {
    return api.post('/finance/accounts', data)
  },

  updateAccount(id, data) {
    return api.put(`/finance/accounts/${id}`, data)
  },

  deleteAccount(id) {
    return api.patch(`/finance/accounts/${id}/deactivate`)
  },

  // 会计凭证 — 后端路由: /api/finance/entries
  getEntries(params) {
    return api.get('/finance/entries', { params })
  },

  getEntry(id) {
    return api.get(`/finance/entries/${id}`)
  },

  createEntry(data) {
    return api.post('/finance/entries', data)
  },

  deleteEntry(id) {
    return api.delete(`/finance/entries/${id}`)
  },

  getEntryItems(id) {
    return api.get(`/finance/entries/${id}/items`)
  },

  // 过账（后端实际为 post 操作，非 approve）
  approveEntry(id) {
    return api.patch(`/finance/entries/${id}/post`)
  },

  postEntry(id) {
    return api.patch(`/finance/entries/${id}/post`)
  },

  /**
   * 会计冲销 — 创建一笔方向相反的凭证来抵消原凭证
   * @param {number} id - 原凭证 ID
   * @param {Object} data - 冲销参数（entryDate, postingDate, description 等，HTTP camelCase）
   */
  reverseEntry(id, data) {
    return api.post(`/finance/entries/${id}/reverse`, data)
  },

  /**
   * @deprecated 请使用 reverseEntry。此方法保留兼容，强制走冲销语义并要求明确原因。
   */
  rejectEntry(id, reason) {
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[financeApi.rejectEntry] 已废弃，请改用 reverseEntry，避免误当作草稿驳回')
    }
    const today = getBusinessDate()
    const payload =
      typeof reason === 'object' && reason !== null
        ? reason
        : {
            entryDate: today,
            postingDate: today,
            description: reason || '移动端冲销凭证',
          }
    return this.reverseEntry(id, payload)
  },

  // 会计期间 — 后端路由: /api/finance/periods
  getPeriods(params) {
    return api.get('/finance/periods', { params })
  },

  getPeriodById(id) {
    return api.get(`/finance/periods/${id}`)
  },

  reopenPeriod(id) {
    return api.patch(`/finance/periods/${id}/reopen`)
  },

  // 应收管理
  getARInvoices(params) {
    return api.get('/finance/ar/invoices', { params })
  },

  /** 获取应收发票详情 */
  getARInvoice(id) {
    return api.get(`/finance/ar/invoices/${id}`)
  },

  createARInvoice(data) {
    return api.post('/finance/ar/invoices', data)
  },

  getARReceipts(params) {
    return api.get('/finance/ar/receipts', { params })
  },

  getARUnpaidInvoices(params) {
    return api.get('/finance/ar/receipts/unpaid-invoices', { params })
  },

  getARReceiptAccounts(params) {
    return api.get('/finance/ar/receipts/accounts', { params })
  },

  getARReceiptById(id) {
    return api.get(`/finance/ar/receipts/${id}`)
  },

  createARReceipt(data) {
    return api.post('/finance/ar/receipts', data)
  },

  getARAging(params) {
    return api.get('/finance/ar/aging', { params })
  },

  // 应付管理
  getAPInvoices(params) {
    return api.get('/finance/ap/invoices', { params })
  },

  /** 获取应付发票详情 */
  getAPInvoice(id) {
    return api.get(`/finance/ap/invoices/${id}`)
  },

  createAPInvoice(data) {
    return api.post('/finance/ap/invoices', data)
  },

  getAPPayments(params) {
    return api.get('/finance/ap/payments', { params })
  },

  getAPPaymentById(id) {
    return api.get(`/finance/ap/payments/${id}`)
  },

  getAPPaymentAccounts(params) {
    return api.get('/finance/ap/payments/accounts', { params })
  },

  createAPPayment(data) {
    return api.post('/finance/ap/payments', data)
  },

  getAPPaymentApprovals(params) {
    return api.get('/finance/ap/payment-approvals', { params })
  },

  getAPPaymentApprovalById(id) {
    return api.get(`/finance/ap/payment-approvals/${id}`)
  },

  createAPPaymentApproval(data) {
    return api.post('/finance/ap/payment-approvals', data)
  },

  approveAPPaymentApproval(id, data) {
    return api.post(`/finance/ap/payment-approvals/${id}/approve`, data)
  },

  rejectAPPaymentApproval(id, data) {
    return api.post(`/finance/ap/payment-approvals/${id}/reject`, data)
  },

  getAPAging(params) {
    return api.get('/finance/ap/aging', { params })
  },

  // 固定资产 — 后端路由: /api/finance/assets
  getAssets(params) {
    return api.get('/finance/assets', { params })
  },

  /** 获取固定资产详情 */
  getAsset(id) {
    return api.get(`/finance/assets/${id}`)
  },

  createAsset(data) {
    return api.post('/finance/assets', data)
  },

  updateAsset(id, data) {
    return api.put(`/finance/assets/${id}`, data)
  },

  getAssetCategories() {
    return api.get('/finance/assets/categories')
  },

  getDepreciation(params) {
    return api.get('/finance/assets/depreciation/records', { params })
  },

  calculateDepreciation(data) {
    return api.get('/finance/assets/depreciation/calculate', { params: data })
  },

  // 现金银行 — 后端路由: /api/finance/bank-accounts, /api/finance/cash-transactions
  getCashAccounts(params) {
    return api.get('/finance/bank-accounts', { params })
  },

  /** 获取银行账户详情 */
  getCashAccount(id) {
    return api.get(`/finance/bank-accounts/${id}`)
  },

  createCashAccount(data) {
    return api.post('/finance/bank-accounts', data)
  },

  getCashTransactions(params) {
    return api.get('/finance/cash-transactions', { params })
  },

  getCashTransactionOptions() {
    return api.get('/finance/cash-transactions/options')
  },

  getBankTransactions(params) {
    return api.get('/finance/bank-transactions', { params })
  },

  getBankTransaction(id) {
    return api.get(`/finance/bank-transactions/${id}`)
  },

  createBankTransaction(data) {
    return api.post('/finance/bank-transactions', data)
  },

  createCashTransaction(data) {
    return api.post('/finance/cash-transactions', data)
  },

  getCashTransaction(id) {
    return api.get(`/finance/cash-transactions/${id}`)
  },

  submitCashTransaction(id) {
    return api.put(`/finance/cash-transactions/${id}/submit`)
  },

  approveCashTransaction(id) {
    return api.put(`/finance/cash-transactions/${id}/approve`)
  },

  rejectCashTransaction(id, reason) {
    return api.put(`/finance/cash-transactions/${id}/reject`, { reason })
  },

  voidCashTransaction(id, reason) {
    return api.post(`/finance/cash-transactions/${id}/void`, { reason })
  },

  getReconciliation(params) {
    return api.get('/finance/cash/reconciliation/unreconciled', { params })
  },

  // 财务报表
  getBalanceSheet(params) {
    // 资产负债表需要 reportDate 参数
    const reportDate = params?.reportDate || getBusinessDate()
    return api.get('/finance/reports/balance-sheet', { params: { ...params, reportDate } })
  },

  getIncomeStatement(params) {
    // 利润表需要 startDate + endDate 参数
    const now = new Date()
    const startDate =
      params?.startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    const endDate = params?.endDate || getBusinessDate(now)
    return api.get('/finance/reports/income-statement', {
      params: { ...params, startDate, endDate }
    })
  },

  getCashFlowStatement(params) {
    // 报表端点需要日期参数，提供默认当月范围
    const now = new Date()
    const startDate =
      params?.startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    const endDate = params?.endDate || getBusinessDate(now)
    return api.get('/finance/reports/cash-flow', { params: { ...params, startDate, endDate } })
  },

  // 应付发票状态操作
  updateAPInvoiceStatus(id, status) {
    return api.put(`/finance/ap/invoices/${id}/status`, { status })
  },

  // 应付付款作废（HTTP camelCase；后端 mapKeysToSnake → void_reason）
  voidAPPayment(id, voidReason) {
    return api.post(`/finance/ap/payments/${id}/void`, { voidReason })
  },

  // 应收发票状态操作
  updateARInvoiceStatus(id, status) {
    return api.put(`/finance/ar/invoices/${id}/status`, { status })
  },

  // 应收收款作废（HTTP camelCase）
  voidARReceipt(id, voidReason) {
    return api.post(`/finance/ar/receipts/${id}/void`, { voidReason })
  },

  getSupplementReasons() {
    return api.get('/finance/cost/supplement-reasons')
  },

  // 费用报销管理
  getExpenseCategories(params) {
    return api.get('/finance/expenses/categories', { params })
  },

  getExpenses(params) {
    return api.get('/finance/expenses', { params })
  },

  getExpenseById(id) {
    return api.get(`/finance/expenses/${id}`)
  },

  createExpense(data) {
    return api.post('/finance/expenses', data)
  },

  submitExpense(id, data = {}) {
    return api.post(`/finance/expenses/${id}/submit`, { useDingtalk: false, ...data })
  },

  approveExpense(id, data) {
    return api.post(`/finance/expenses/${id}/approve`, data)
  }
}

// W-23: 保留别名以兼容旧调用，指向同一实现
financeApi.getARInvoiceById = financeApi.getARInvoice
financeApi.getAPInvoiceById = financeApi.getAPInvoice
financeApi.getAssetById = financeApi.getAsset
financeApi.getCashAccountById = financeApi.getCashAccount
