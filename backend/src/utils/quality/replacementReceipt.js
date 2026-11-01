const Decimal = require('decimal.js');
const dayjs = require('dayjs');
const BusinessError = require('../BusinessError');

const invalid = (message) => new BusinessError(message, null, 'VALIDATION_ERROR', 400);

function receiptQuantity(value, label, allowZero = false) {
  if (
    !['number', 'string'].includes(typeof value) ||
    !/^\d+(?:\.\d+)?$/.test(String(value).trim())
  ) {
    throw invalid(`${label}必须是有效数字`);
  }
  const quantity = new Decimal(value);
  if (
    !quantity.isFinite() ||
    quantity.lt(0) ||
    (!allowZero && quantity.eq(0)) ||
    quantity.gt('99999999.99') ||
    quantity.decimalPlaces() > 2
  ) {
    throw invalid(`${label}必须${allowZero ? '大于或等于' : '大于'}0，最多两位小数`);
  }
  return quantity;
}

function receiptDate(value, { optional = false, future = false } = {}) {
  if (optional && (value === undefined || value === null || value === '')) return null;
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !dayjs(value).isValid() ||
    dayjs(value).format('YYYY-MM-DD') !== value
  ) {
    throw invalid('到货日期必须是有效的年月日');
  }
  if (!future && value > dayjs().format('YYYY-MM-DD')) throw invalid('实际到货日期不能晚于今天');
  return value;
}

module.exports = { receiptQuantity, receiptDate };
