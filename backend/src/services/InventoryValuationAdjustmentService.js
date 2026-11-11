'use strict';

const db = require('../config/db');
const Decimal = require('decimal.js').clone({ precision: 40 });

/**
 * Immutable inventory valuation adjustments.
 *
 * The inventory ledger is the quantity and original-cost audit trail. Once a
 * finance posting is locked it must never be rewritten. Recalculation and
 * actual-cost corrections are therefore recorded as append-only adjustments.
 */
class InventoryValuationAdjustmentService {
  static async record(connection, input = {}) {
    if (!connection) throw new Error('库存估值调整必须在数据库事务中调用');
    const ledgerId = Number(input.ledgerId);
    const suppliedUnitCost = Number(input.newUnitCost);
    if (!Number.isInteger(ledgerId) || ledgerId <= 0) {
      throw new Error('库存估值调整缺少有效台账ID');
    }
    if (!Number.isFinite(suppliedUnitCost) || suppliedUnitCost < 0) {
      throw new Error('库存估值调整缺少有效新成本');
    }
    const newCost = new Decimal(suppliedUnitCost).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
    const newUnitCost = newCost.toNumber();

    const ledgerQueryResult = await connection.execute(
      `SELECT il.id, il.posting_document_id, il.quantity, il.unit_cost, il.total_value
         FROM inventory_ledger
         AS il
        WHERE il.id = ?
        FOR UPDATE`,
      [ledgerId]
    );
    const ledger = Array.isArray(ledgerQueryResult?.[0])
      ? ledgerQueryResult[0][0]
      : input.ledgerSnapshot;
    if (!ledger) throw new Error('库存台账不存在或已被删除');

    const [adjustments] = await connection.execute(
      `SELECT new_unit_cost, value_delta FROM inventory_valuation_adjustments
        WHERE ledger_id = ? ORDER BY id FOR UPDATE`,
      [ledgerId]
    );
    const oldUnitCost = Number(adjustments.at(-1)?.new_unit_cost ?? ledger.unit_cost ?? 0);
    const quantity = Number(ledger.quantity || 0);
    if (![oldUnitCost, quantity].every(Number.isFinite)) {
      throw new Error('库存台账缺少有效数量或成本');
    }
    const exactValueRequested = input.newTotalValue !== null && input.newTotalValue !== undefined;
    const sameCost = newCost.equals(
      new Decimal(oldUnitCost).toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
    );
    if (!exactValueRequested && sameCost) {
      return { skipped: true, ledgerId, oldUnitCost, newUnitCost, valueDelta: 0 };
    }
    const targetValue = exactValueRequested
      ? new Decimal(input.newTotalValue)
      : new Decimal(quantity).abs().mul(newUnitCost);
    if (!targetValue.isFinite() || targetValue.isNegative()) {
      throw new Error('库存估值调整缺少有效新金额');
    }
    const direction = quantity < 0 ? -1 : 1;
    const originalValue =
      ledger.total_value == null
        ? new Decimal(quantity).abs().mul(ledger.unit_cost ?? 0)
        : new Decimal(ledger.total_value).abs();
    const currentValue = adjustments.reduce(
      (value, row) => value.add(new Decimal(row.value_delta)),
      originalValue.mul(direction)
    );
    const delta = targetValue.mul(direction).sub(currentValue);
    if (!delta.isFinite()) throw new Error('库存估值调整原始金额无效');
    const valueDelta = delta.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
    if (valueDelta === 0 && sameCost) {
      return { skipped: true, ledgerId, oldUnitCost, newUnitCost, valueDelta: 0 };
    }

    const [result] = await connection.execute(
      `INSERT INTO inventory_valuation_adjustments (
         ledger_id, posting_document_id, adjustment_type,
         old_unit_cost, new_unit_cost, value_delta,
         reason, actor_id, actor_label, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        ledgerId,
        input.postingDocumentId ?? ledger.posting_document_id ?? null,
        input.adjustmentType || 'cost_recalculation',
        oldUnitCost,
        newUnitCost,
        valueDelta,
        String(input.reason || '库存估值调整'),
        input.actorId ?? null,
        input.actorLabel || 'system',
      ]
    );
    return {
      adjustmentId: result.insertId,
      ledgerId,
      oldUnitCost,
      newUnitCost,
      valueDelta,
    };
  }

  static async getEffectiveUnitCost(connection = db.pool, ledgerId) {
    const [[row]] = await connection.execute(
      `SELECT il.unit_cost,
              COALESCE((
                SELECT iva.new_unit_cost
                  FROM inventory_valuation_adjustments iva
                 WHERE iva.ledger_id = il.id
                 ORDER BY iva.id DESC
                 LIMIT 1
              ), il.unit_cost) AS effective_unit_cost
         FROM inventory_ledger il
        WHERE il.id = ?`,
      [ledgerId]
    );
    return row ? Number(row.effective_unit_cost || row.unit_cost || 0) : null;
  }
}

module.exports = InventoryValuationAdjustmentService;
