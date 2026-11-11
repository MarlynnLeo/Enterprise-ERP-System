'use strict';

const Decimal = require('decimal.js').clone({ precision: 40 });

function amount(value, label) {
  if (value === null || value === undefined || String(value).trim() === '') {
    throw new Error(`${label}缺少有效数值`);
  }
  const result = new Decimal(value);
  if (!result.isFinite()) throw new Error(`${label}缺少有效数值`);
  return result;
}

/** A quantity-only reconciliation consumes the existing posted batch value. */
function outboundReconciliationValue({ quantity, totalValue, changeQuantity }) {
  const available = amount(quantity, '对账前库存数量');
  const value = amount(totalValue, '对账前入账金额');
  const change = amount(changeQuantity, '对账调整数量');
  const consumed = change.negated();
  if (!available.greaterThan(0) || !value.greaterThan(0) || !change.isNegative()) {
    throw new Error('对账扣减必须有正数库存及有效入账金额，请先核对原始凭据');
  }
  if (consumed.greaterThan(available)) throw new Error('对账扣减超过现有批次库存');
  const movement = consumed.equals(available)
    ? value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : value.mul(consumed).div(available).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  return {
    unitCost: value.div(available).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(),
    totalValue: movement.toNumber(),
    remainingQuantity: available.add(change).toNumber(),
    remainingValue: value.sub(movement).toNumber(),
  };
}

function postedBatchValuation(ledgerRows, adjustments) {
  const ids = new Set(ledgerRows.map((row) => String(row.id)));
  let quantity = new Decimal(0);
  let value = new Decimal(0);
  for (const row of ledgerRows) {
    const movement = amount(row.quantity, '台账数量');
    const posted = amount(row.total_value, '台账入账金额').abs();
    quantity = quantity.add(movement);
    value = value.add(movement.isNegative() ? posted.negated() : posted);
  }
  for (const row of adjustments) {
    if (!ids.has(String(row.ledger_id))) throw new Error('估值调整不属于所选批次');
    value = value.add(amount(row.value_delta, '估值调整金额'));
  }
  return { quantity: quantity.toNumber(), totalValue: value.toNumber() };
}

module.exports = { outboundReconciliationValue, postedBatchValuation };
