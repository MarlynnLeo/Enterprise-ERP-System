/**
 * 总账 / 现金 / 预算 字段契约（SSOT）
 * - DB / SQL / 模型内部：snake_case
 * - HTTP API：camelCase
 * - 转换只在边界发生
 */

const { formatDate } = require('./invoiceFieldMap');
const { toNumber } = require('../money');
const { DOCUMENT_LINK_TYPE_LABELS } = require('../../constants/documentLinkTypes');
const { DOCUMENT_TYPE_LABELS } = require('../../constants/financeConstants');

/**
 * 统一业务单据类型中文标签映射（单一真相源 SSOT）
 * 汇聚单据关联常量与财务单据常量，彻底消除硬编码与多处维护
 */
const UNIFIED_DOCUMENT_TYPE_LABELS = Object.freeze({
  ...DOCUMENT_LINK_TYPE_LABELS,
  ...DOCUMENT_TYPE_LABELS,
  inventory_inbound: '入库单',
  inventory_outbound: '出库单',
  inbound: '入库单',
  outbound: '出库单',
  purchase_receipt: '采购收货单',
  purchase_inbound: '采购入库',
  purchase_return: '采购退货单',
  sales_outbound: '销售出库单',
  sales_return: '销售退货单',
  sales_delivery: '销售发货',
  outsourced_issue: '委外发料',
  outsourced_receipt: '委外入库',
  outsourced_processing: '委外加工',
  inventory_transfer: '调拨单',
  inventory_check: '盘点单',
  inventory_adjustment: '库存调整',
  production_inbound: '生产入库',
  production_outbound: '生产领料',
  production_issue: '生产发料',
  bom_issue: '生产领料',
  batch_issue: '批量发料',
  supplement: '补料出库',
  exchange: '换料出库',
  manual_in: '手工入库',
  manual_out: '手工出库',
  defective_return: '不良退回',
  production_return: '生产退料',
  ap_invoice: '应付发票',
  ar_invoice: '应收发票',
  purchase_invoice: '采购发票',
  sales_invoice: '销售发票',
  sales_collection: '销售收款',
  receipt: '收据',
  invoice: '发票',
  payment: '付款单',
  collection: '收款单',
  expense: '费用单',
  transfer: '转账单',
  adjustment: '调整单',
  profit_loss_transfer: '损益结转',
  year_end_transfer: '年度结转',
  production_cost_transfer: '生产成本结转',
  manual: '手工凭证',
  manual_entry: '手工凭证',
  general: '记账凭证',
  finance_voucher: '记账凭证',
  收款凭证: '收款凭证',
  付款凭证: '付款凭证',
  转账凭证: '转账凭证',
  记账凭证: '记账凭证',
});

function resolveDocumentTypeLabel(type) {
  if (type == null) return null;
  const raw = String(type).trim();
  if (!raw) return null;
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw;
  const lower = raw.toLowerCase();
  return UNIFIED_DOCUMENT_TYPE_LABELS[raw] || UNIFIED_DOCUMENT_TYPE_LABELS[lower] || raw;
}

const TRANSACTION_TYPE_LABELS = Object.freeze({
  manual: '手工录入',
  invoice: '发票结算',
  payment: '付款结算',
  collection: '收款结算',
  inventory_inbound: '库存入库',
  inventory_outbound: '库存出库',
  sales_outbound: '销售出库',
  outsourced_issue: '委外发料',
  outsourced_receipt: '委外入库',
  purchase_invoice: '采购发票',
  cost_transfer: '成本结转',
  profit_loss_transfer: '损益结转',
  year_end_transfer: '年度结转',
});

function resolveTransactionTypeLabel(type) {
  if (type == null) return null;
  const raw = String(type).trim();
  if (!raw) return null;
  if (/[\u4e00-\u9fa5]/.test(raw)) return raw;
  const lower = raw.toLowerCase();
  return (
    TRANSACTION_TYPE_LABELS[raw] ||
    TRANSACTION_TYPE_LABELS[lower] ||
    resolveDocumentTypeLabel(type) ||
    raw
  );
}

function toBool(v) {
  if (v === true || v === 1 || v === '1') return true;
  if (v === false || v === 0 || v === '0') return false;
  return Boolean(v);
}

// Audit instants are not accounting dates. Preserve the stored time and never
// infer a timezone for MySQL date strings or truncate them to YYYY-MM-DD.
function auditTimestamp(value) {
  if (value == null || value === '') return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  return String(value);
}

/** 会计科目 */
function toGlAccountApi(row) {
  if (row == null) return null;
  if (Array.isArray(row)) return row.map((r) => toGlAccountApi(r));
  return {
    id: row.id,
    accountCode: row.account_code ?? row.accountCode ?? null,
    accountName: row.account_name ?? row.accountName ?? null,
    accountType: row.account_type ?? row.accountType ?? null,
    parentId: row.parent_id ?? row.parentId ?? null,
    isDebit: row.is_debit != null ? toBool(row.is_debit) : (row.isDebit ?? null),
    isActive: row.is_active != null ? toBool(row.is_active) : (row.isActive ?? null),
    currencyCode: row.currency_code ?? row.currencyCode ?? null,
    description: row.description ?? null,
    type: row.type ?? null,
    openingDebit: row.opening_debit != null ? toNumber(row.opening_debit, 0) : null,
    openingCredit: row.opening_credit != null ? toNumber(row.opening_credit, 0) : null,
    openingBalanceDate: formatDate(row.opening_balance_date ?? row.openingBalanceDate),
    openingBalanceSet: row.opening_balance_set != null ? toBool(row.opening_balance_set) : null,
    hasCustomer: row.has_customer != null ? toBool(row.has_customer) : null,
    hasSupplier: row.has_supplier != null ? toBool(row.has_supplier) : null,
    hasEmployee: row.has_employee != null ? toBool(row.has_employee) : null,
    hasDepartment: row.has_department != null ? toBool(row.has_department) : null,
    hasProject: row.has_project != null ? toBool(row.has_project) : null,
    createdAt: formatDate(row.created_at ?? row.createdAt),
    updatedAt: formatDate(row.updated_at ?? row.updatedAt),
  };
}

function fromGlAccountApi(body = {}) {
  const row = {
    id: body.id,
    account_code: body.accountCode ?? body.account_code,
    account_name: body.accountName ?? body.account_name,
    account_type: body.accountType ?? body.account_type,
    parent_id: body.parentId !== undefined ? body.parentId : body.parent_id,
    is_debit: body.isDebit !== undefined ? body.isDebit : body.is_debit,
    is_active: body.isActive !== undefined ? body.isActive : body.is_active,
    currency_code: body.currencyCode ?? body.currency_code,
    description: body.description,
    type: body.type,
    has_customer: body.hasCustomer !== undefined ? body.hasCustomer : body.has_customer,
    has_supplier: body.hasSupplier !== undefined ? body.hasSupplier : body.has_supplier,
    has_employee: body.hasEmployee !== undefined ? body.hasEmployee : body.has_employee,
    has_department: body.hasDepartment !== undefined ? body.hasDepartment : body.has_department,
    has_project: body.hasProject !== undefined ? body.hasProject : body.has_project,
  };
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

function fromGlAccountListQuery(query = {}) {
  const filters = {};
  const keyword = query.keyword ?? query.search;
  if (typeof keyword === 'string' && keyword.trim()) {
    filters.keyword = keyword.trim();
  }
  if (query.accountCode) {
    filters.account_code = query.accountCode;
  }
  if (query.accountName) {
    filters.account_name = query.accountName;
  }
  if (query.accountType) {
    filters.account_type = query.accountType;
  }
  return filters;
}

/** 会计分录明细 */
function toGlEntryItemApi(item = {}) {
  if (item == null) return null;
  return {
    id: item.id ?? null,
    entryId: item.entry_id ?? item.entryId ?? null,
    lineNumber: item.line_number ?? item.lineNumber ?? null,
    accountId: item.account_id ?? item.accountId ?? null,
    accountCode: item.account_code ?? item.accountCode ?? null,
    accountName: item.account_name ?? item.accountName ?? null,
    accountIsActive:
      item.account_is_active != null
        ? toBool(item.account_is_active)
        : (item.accountIsActive ?? null),
    debitAmount: toNumber(item.debit_amount ?? item.debitAmount, 0),
    creditAmount: toNumber(item.credit_amount ?? item.creditAmount, 0),
    currencyCode: item.currency_code ?? item.currencyCode ?? null,
    exchangeRate: toNumber(item.exchange_rate ?? item.exchangeRate, null),
    foreignAmount: toNumber(item.foreign_amount ?? item.foreignAmount, null),
    baseRoundingAdjustment: toNumber(
      item.base_rounding_adjustment ?? item.baseRoundingAdjustment,
      0
    ),
    quantity: toNumber(item.quantity, null),
    unitName: item.unit_name ?? item.unitName ?? null,
    unitPrice: toNumber(item.unit_price ?? item.unitPrice, null),
    settlementMethod: item.settlement_method ?? item.settlementMethod ?? null,
    invoiceNumber: item.invoice_number ?? item.invoiceNumber ?? null,
    costCenterId: item.cost_center_id ?? item.costCenterId ?? null,
    costCenterName: item.cost_center_name ?? item.costCenterName ?? null,
    departmentId: item.department_id ?? item.departmentId ?? null,
    departmentName: item.department_name ?? item.departmentName ?? null,
    customerId: item.customer_id ?? item.customerId ?? null,
    customerName: item.customer_name ?? item.customerName ?? null,
    supplierId: item.supplier_id ?? item.supplierId ?? null,
    supplierName: item.supplier_name ?? item.supplierName ?? null,
    employeeId: item.employee_id ?? item.employeeId ?? null,
    employeeSource: item.employee_source ?? item.employeeSource ?? null,
    employeeName: item.employee_name ?? item.employeeName ?? null,
    projectId: item.project_id ?? item.projectId ?? null,
    projectName: item.project_name ?? item.projectName ?? null,
    description: item.description ?? null,
  };
}

/** 会计分录主表 */
function toGlEntryApi(row) {
  if (row == null) return null;
  if (Array.isArray(row)) return row.map((r) => toGlEntryApi(r));

  const voucherWord = row.voucher_word ?? row.voucherWord ?? null;
  const voucherNumber = row.voucher_number ?? row.voucherNumber ?? null;
  const entryNumberRaw = row.entry_number ?? row.entryNumber ?? null;
  const displayEntryNumber =
    voucherWord && voucherNumber ? `${voucherWord}-${voucherNumber}` : entryNumberRaw;

  const api = {
    id: row.id,
    entryNumber: displayEntryNumber,
    technicalId: entryNumberRaw,
    voucherWord,
    voucherNumber,
    entryDate: formatDate(row.entry_date ?? row.entryDate),
    postingDate: formatDate(row.posting_date ?? row.postingDate),
    documentType: row.document_type ?? row.documentType ?? null,
    documentTypeLabel: resolveDocumentTypeLabel(row.document_type ?? row.documentType ?? null),
    documentNumber: row.document_number ?? row.documentNumber ?? null,
    attachmentCount: toNumber(row.attachment_count ?? row.attachmentCount, null),
    approvalComment: row.approval_comment ?? row.approvalComment ?? null,
    transactionType: row.transaction_type ?? row.transactionType ?? null,
    transactionTypeLabel: resolveTransactionTypeLabel(
      row.transaction_type ?? row.transactionType ?? null
    ),
    transactionId: row.transaction_id ?? row.transactionId ?? null,
    hasBusinessLinks: toBool(row.has_business_links ?? row.hasBusinessLinks),
    periodId: row.period_id ?? row.periodId ?? null,
    periodName: row.period_name ?? row.periodName ?? null,
    fiscalYear: row.fiscal_year ?? row.fiscalYear ?? null,
    isPosted: toBool(row.is_posted ?? row.isPosted),
    isReversed: toBool(row.is_reversed ?? row.isReversed),
    isReversalEntry: toBool(row.is_reversal_entry ?? row.isReversalEntry),
    reversalOfEntryId: row.reversal_of_entry_id ?? row.reversalOfEntryId ?? null,
    reversalEntryId: row.reversal_entry_id ?? row.reversalEntryId ?? null,
    description: row.description ?? null,
    summary: row.description ?? row.summary ?? null,
    totalDebit: toNumber(row.total_debit ?? row.totalDebit, 0),
    totalCredit: toNumber(row.total_credit ?? row.totalCredit, 0),
    totalAmount: toNumber(
      row.total_amount ?? row.totalAmount ?? row.total_debit ?? row.totalDebit,
      0
    ),
    createdBy: row.created_by ?? row.createdBy ?? null,
    creatorName: row.creator_name || row.creator_username || row.creatorName || null,
    approvedBy: row.approved_by ?? row.approvedBy ?? null,
    approverName: row.approver_name || row.approver_username || row.approverName || null,
    approvedAt: auditTimestamp(row.approved_at ?? row.approvedAt),
    postedById: toNumber(row.posted_by ?? row.postedById, null),
    postedBy: row.poster_name || row.poster_username || row.postedBy || null,
    postedAt: auditTimestamp(row.posted_at ?? row.postedAt),
    postingMethod: row.posting_method ?? row.postingMethod ?? null,
    createdAt: formatDate(row.created_at ?? row.createdAt),
    updatedAt: formatDate(row.updated_at ?? row.updatedAt),
    status: row.status ?? (toBool(row.is_posted ?? row.isPosted) ? 'posted' : 'draft'),
  };

  if (Array.isArray(row.items)) {
    api.items = row.items.map((it) => toGlEntryItemApi(it));
  }
  return api;
}

function normalizeDocumentTypeQuery(type) {
  if (!type) return null;
  const raw = String(type).trim();
  const candidates = new Set([raw]);
  if (UNIFIED_DOCUMENT_TYPE_LABELS[raw]) {
    candidates.add(UNIFIED_DOCUMENT_TYPE_LABELS[raw]);
  }
  for (const [code, label] of Object.entries(UNIFIED_DOCUMENT_TYPE_LABELS)) {
    if (label === raw || code.toLowerCase() === raw.toLowerCase()) {
      candidates.add(code);
      candidates.add(label);
    }
  }
  const arr = Array.from(candidates);
  return arr.length === 1 ? arr[0] : arr;
}

function isTruthyFlagQuery(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

function fromGlEntryListQuery(query = {}) {
  const filters = {};
  const search = query.search ?? query.keyword;
  if (typeof search === 'string' && search.trim()) {
    filters.search = search.trim();
  }
  if (query.includeItems === true || query.includeItems === 'true') {
    filters.include_items = true;
  }
  if (query.entryNumber) {
    filters.entry_number = query.entryNumber;
  }
  if (query.startDate) {
    filters.start_date = query.startDate;
  }
  if (query.endDate) {
    filters.end_date = query.endDate;
  }
  if (query.documentType) {
    filters.document_type = normalizeDocumentTypeQuery(query.documentType);
  }
  if (query.voucherWord) {
    filters.voucher_word = query.voucherWord;
  }
  if (query.periodId) {
    filters.period_id = parseInt(query.periodId, 10);
  }
  if (query.isPosted !== undefined && query.isPosted !== '') {
    filters.is_posted = isTruthyFlagQuery(query.isPosted);
  } else if (query.is_posted !== undefined && query.is_posted !== '') {
    filters.is_posted = isTruthyFlagQuery(query.is_posted);
  }
  return filters;
}

/** 银行交易 */
function toBankTransactionApi(row) {
  if (row == null) return null;
  if (Array.isArray(row)) return row.map((r) => toBankTransactionApi(r));
  return {
    id: row.id,
    transactionNumber: row.transaction_number ?? row.transactionNumber ?? null,
    transactionDate: formatDate(row.transaction_date ?? row.transactionDate),
    transactionType: row.transaction_type ?? row.transactionType ?? null,
    transactionCategory:
      row.category ?? row.transaction_category ?? row.transactionCategory ?? null,
    paymentMethod: row.payment_method ?? row.paymentMethod ?? null,
    bankAccountId: row.bank_account_id ?? row.bankAccountId ?? null,
    accountName: row.account_name ?? row.accountName ?? null,
    bankName: row.bank_name ?? row.bankName ?? null,
    currencyCode: row.currency_code ?? row.currencyCode ?? 'CNY',
    amount: toNumber(row.amount, 0),
    relatedParty: row.related_party ?? row.relatedParty ?? null,
    description: row.description ?? null,
    referenceNumber: row.reference_number ?? row.referenceNumber ?? null,
    isReconciled: toBool(row.is_reconciled ?? row.isReconciled),
    reconciliationDate: formatDate(row.reconciliation_date ?? row.reconciliationDate),
    status: row.status ?? null,
    relatedInvoiceId: row.related_invoice_id ?? row.relatedInvoiceId ?? null,
    relatedInvoiceType: row.related_invoice_type ?? row.relatedInvoiceType ?? null,
    relatedInvoiceNumber: row.related_invoice_number ?? row.relatedInvoiceNumber ?? null,
    entryNumber: row.entry_number ?? row.entryNumber ?? null,
    glEntryId: row.gl_entry_id ?? row.glEntryId ?? null,
    createdAt: formatDate(row.created_at ?? row.createdAt),
    updatedAt: formatDate(row.updated_at ?? row.updatedAt),
  };
}

/** 预算主表 + 明细 */
function toBudgetDetailApi(row = {}) {
  if (row == null) return null;
  const budgetAmount = toNumber(row.budget_amount ?? row.budgetAmount, 0);
  const usedAmount = toNumber(row.used_amount ?? row.usedAmount, 0);
  return {
    id: row.id ?? null,
    budgetId: row.budget_id ?? row.budgetId ?? null,
    accountId: row.account_id ?? row.accountId ?? null,
    accountCode: row.account_code ?? row.accountCode ?? null,
    accountName: row.account_name ?? row.accountName ?? null,
    departmentId: row.department_id ?? row.departmentId ?? null,
    departmentName: row.department_name ?? row.departmentName ?? null,
    budgetAmount,
    usedAmount,
    remainingAmount: toNumber(
      row.remaining_amount ?? row.remainingAmount,
      budgetAmount - usedAmount
    ),
    actualAmount: toNumber(row.actual_amount ?? row.actualAmount, 0),
    executionRate:
      row.execution_rate != null
        ? toNumber(row.execution_rate, 0)
        : row.executionRate != null
          ? toNumber(row.executionRate, 0)
          : null,
    warningThreshold:
      row.warning_threshold != null
        ? toNumber(row.warning_threshold, 0)
        : row.warningThreshold != null
          ? toNumber(row.warningThreshold, 0)
          : null,
    description: row.description ?? null,
    remarks: row.remarks ?? null,
  };
}

function toBudgetApi(row) {
  if (row == null) return null;
  if (Array.isArray(row)) return row.map((r) => toBudgetApi(r));
  const totalAmount = toNumber(row.total_amount ?? row.totalAmount, 0);
  const usedAmount = toNumber(row.used_amount ?? row.usedAmount, 0);
  const api = {
    id: row.id,
    budgetNo: row.budget_no ?? row.budgetNo ?? null,
    budgetName: row.budget_name ?? row.budgetName ?? null,
    budgetYear: row.budget_year ?? row.budgetYear ?? null,
    budgetType: row.budget_type ?? row.budgetType ?? null,
    departmentId: row.department_id ?? row.departmentId ?? null,
    departmentName: row.department_name ?? row.departmentName ?? null,
    startDate: formatDate(row.start_date ?? row.startDate),
    endDate: formatDate(row.end_date ?? row.endDate),
    totalAmount,
    usedAmount,
    remainingAmount: toNumber(
      row.remaining_amount ?? row.remainingAmount,
      totalAmount - usedAmount
    ),
    status: row.status ?? null,
    creatorName: row.creator_name ?? row.creatorName ?? null,
    approverName: row.approver_name ?? row.approverName ?? null,
    createdBy: row.created_by ?? row.createdBy ?? null,
    createdAt: formatDate(row.created_at ?? row.createdAt),
    updatedAt: formatDate(row.updated_at ?? row.updatedAt),
    description: row.description ?? null,
    remarks: row.remarks ?? null,
  };
  const details = row.details || row.items;
  if (Array.isArray(details)) {
    api.details = details.map((d) => toBudgetDetailApi(d));
  }
  return api;
}

function fromBudgetApi(body = {}) {
  const row = {
    id: body.id,
    budget_name: body.budgetName ?? body.budget_name,
    budget_year: body.budgetYear ?? body.budget_year,
    budget_type: body.budgetType ?? body.budget_type,
    department_id: body.departmentId !== undefined ? body.departmentId : body.department_id,
    start_date: body.startDate ?? body.start_date,
    end_date: body.endDate ?? body.end_date,
    total_amount: body.totalAmount ?? body.total_amount,
    description: body.description,
    remarks: body.remarks,
    status: body.status,
  };
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

function fromBudgetDetailApi(body = {}) {
  const row = {
    id: body.id,
    account_id: body.accountId ?? body.account_id,
    department_id: body.departmentId !== undefined ? body.departmentId : body.department_id,
    budget_amount: body.budgetAmount ?? body.budget_amount,
    warning_threshold: body.warningThreshold ?? body.warning_threshold,
    description: body.description,
    remarks: body.remarks,
  };
  return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined));
}

module.exports = {
  resolveDocumentTypeLabel,
  resolveTransactionTypeLabel,
  UNIFIED_DOCUMENT_TYPE_LABELS,
  toGlAccountApi,
  fromGlAccountApi,
  fromGlAccountListQuery,
  toGlEntryApi,
  toGlEntryItemApi,
  fromGlEntryListQuery,
  toBankTransactionApi,
  toBudgetApi,
  toBudgetDetailApi,
  fromBudgetApi,
  fromBudgetDetailApi,
  formatDate,
  toNumber,
};
