'use strict';

const BANK_INFLOW_TYPES = Object.freeze([
  '存款',
  '转入',
  '利息',
  '收入',
  'income',
  'deposit',
  'transfer_in',
  'interest',
]);
const BANK_OUTFLOW_TYPES = Object.freeze([
  '取款',
  '转出',
  '费用',
  '支出',
  'expense',
  'withdrawal',
  'transfer_out',
  'fee',
]);
const STORAGE_TYPES = new Set(['存款', '取款', '转入', '转出', '利息', '费用']);
const ALIASES = Object.freeze({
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
});

// Keep read-side aliases for historical schemas, and store new journals using
// the existing bank ENUM. In particular expense retains its withdrawal/expense
// contra-account behavior instead of becoming a finance-fee transaction.
function normalizeBankTransactionType(value) {
  const type = typeof value === 'string' ? value.trim() : '';
  const normalized = ALIASES[type.toLowerCase()] || type;
  if (!STORAGE_TYPES.has(normalized)) {
    throw Object.assign(new Error('银行交易类型无效，请选择存款、取款、转入、转出、利息或费用'), {
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  }
  return normalized;
}

module.exports = { BANK_INFLOW_TYPES, BANK_OUTFLOW_TYPES, normalizeBankTransactionType };
