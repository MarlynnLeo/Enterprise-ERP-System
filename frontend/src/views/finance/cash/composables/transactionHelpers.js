export const formatCurrency = (value) => {
  if (value === null || value === undefined) return '¥0.00'
  const num = parseFloat(value)
  if (isNaN(num)) return '¥0.00'
  return num.toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' })
}

export const getTransactionTypeText = (type, bankConfig = {}) =>
  (bankConfig.transactionTypes || []).find((option) => option.value === type)?.label || type || '-'

export const getCategoryDisplayText = (category, bankConfig = {}) => {
  const categoryMap = {
    sales_income: '销售收入',
    investment_income: '投资收益',
    interest_income: '利息收入',
    other_income: '其他收入',
    purchase_expense: '采购支出',
    salary_expense: '工资支出',
    rent_expense: '租金支出',
    utility_expense: '水电费',
    office_expense: '办公费用',
    other_expense: '其他支出',
    internal_transfer: '内部转账',
    fund_allocation: '资金调拨',
  }
  const configured = Object.values(bankConfig.transactionCategories || {})
    .flat()
    .find((option) => option.value === category)
  return configured?.label || categoryMap[category] || category || '-'
}

export const getPaymentMethodDisplayText = (method, bankConfig = {}) => {
  const methodMap = {
    cash: '现金',
    bank_transfer: '银行转账',
    check: '支票',
    credit_card: '信用卡',
    electronic_payment: '电子支付',
    other: '其他',
  }
  return (
    (bankConfig.paymentMethods || []).find((option) => option.value === method)?.label ||
    methodMap[method] ||
    method ||
    '-'
  )
}

export const mapTransactionType = (type, originalType = '') => {
  const typeMap = {
    income: '存款',
    deposit: '存款',
    收入: '存款',
    expense: '取款',
    withdrawal: '取款',
    支出: '取款',
    transfer_in: '转入',
    transfer_out: '转出',
    interest: '利息',
    fee: '费用',
    transfer: '转账',
  };
  const original = typeof originalType === 'string' ? originalType.trim() : '';
  const canonicalOriginal = typeMap[original.toLowerCase()] || original;
  if (
    ['income', 'expense'].includes(type) &&
    ['存款', '取款', '转入', '转出', '利息', '费用'].includes(canonicalOriginal) &&
    mapTransactionTypeToFrontend(canonicalOriginal) === type
  ) return canonicalOriginal;
  const value = typeof type === 'string' ? type.trim() : '';
  return typeMap[value.toLowerCase()] || value;
};
// 映射后端交易类型到前端类型
export const mapTransactionTypeToFrontend = (backendType) => {
  const typeMap = {
    // 中文类型映射
    存款: 'income',
    转入: 'income',
    利息: 'income',
    收入: 'income',
    取款: 'expense',
    转出: 'expense',
    费用: 'expense',
    支出: 'expense',
    // 英文类型保持不变
    income: 'income',
    expense: 'expense',
    transfer: 'transfer',
    transfer_in: 'income',
    transfer_out: 'expense',
    deposit: 'income',
    withdrawal: 'expense',
    interest: 'income',
    fee: 'expense',
  };

  const value = typeof backendType === 'string' ? backendType.trim() : '';
  return typeMap[value.toLowerCase()] || value;
};
// 从描述中提取交易分类
// 从描述中提取支付方式
export const getPaymentMethodFromDescription = (description) => {
  // 支付方式映射
  const methodPatterns = [
    { pattern: /(现金|cash)/i, method: 'cash' },
    { pattern: /(银行转账|bank transfer)/i, method: 'bank_transfer' },
    { pattern: /(支票|check)/i, method: 'check' },
    { pattern: /(信用卡|credit card)/i, method: 'credit_card' },
    {
      pattern: /(电子支付|electronic payment|支付宝|微信|alipay|wechat)/i,
      method: 'electronic_payment',
    },
  ];

  // 查找匹配的支付方式
  for (const { pattern, method } of methodPatterns) {
    if (pattern.test(description)) {
      return method;
    }
  }

  return '';
};

export const getAuditStatusType = (status) => {
  const map = {
    draft: 'info',
    pending: 'warning',
    reviewed: 'primary',
    approved: 'success',
    rejected: 'danger',
    void: 'info',
  };
  return map[status] || 'info';
};
// 获取审核状态文本
export const getAuditStatusText = (status) => {
  const map = {
    draft: '草稿',
    pending: '待审核',
    reviewed: '已初审',
    approved: '已批准',
    rejected: '已驳回',
    void: '已作废',
  };
  return map[status] || '草稿';
};

export const canVoidTransaction = (row) =>
  Boolean(row?.id) &&
  row.status === 'approved' &&
  !row.isReconciled &&
  !row.relatedInvoiceId &&
  !['税费', '资产处置', 'ar_settlement', 'ap_settlement', 'fund_allocation'].includes(
    row.category
  ) &&
  !['转入', '转出', '转账', 'transfer', 'transfer_in', 'transfer_out'].includes(
    row.transactionType || row.type
  ) &&
  !String(row.transactionNumber || '').endsWith('-VOID');
