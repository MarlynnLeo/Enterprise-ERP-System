'use strict';

const Decimal = require('decimal.js').clone({ precision: 40 });
const {
  outboundReconciliationValue,
  postedBatchValuation,
} = require('./inventoryReconciliationValuation');

/** Only the uniquely proved legacy quantity-reconciliation error is repairable. */
function buildLegacyNgValuationPlan(facts) {
  const ledger = facts.tables.inventory_ledger || [];
  const documents = new Map(
    (facts.documents?.inventory_posting_documents || []).map((r) => [String(r.id), r])
  );
  const lines = new Map(
    (facts.documents?.inventory_posting_lines || []).map((r) => [String(r.id), r])
  );
  const adjustments = facts.tables.inventory_valuation_adjustments || [];
  const repairs = [],
    unresolved = [];
  if ((facts.documents?.gl_entries || []).length) {
    throw new Error('历史对账已有总账凭证，需要同时核对总账更正方案');
  }
  const negativeKeys = new Set(
    (facts.storedAnomalies || []).map((r) => `${r.material_id}:${r.location_id}`)
  );
  const materialCodes = new Map((facts.tables.materials || []).map((r) => [Number(r.id), r.code]));
  const zeroValueStocks = (facts.tables.inventory_year_end_balances || []).filter(
    (r) =>
      Number(r.year) === 2026 &&
      Number(r.closing_quantity) > 0 &&
      Number(r.closing_value) === 0 &&
      !negativeKeys.has(`${r.material_id}:${r.location_id}`) &&
      (facts.tables.inventory_stock_balances || []).some(
        (s) =>
          s.material_id === r.material_id &&
          s.location_id === r.location_id &&
          Number(s.total_value) < 0
      )
  );
  for (const closing of [...(facts.storedAnomalies || []), ...zeroValueStocks]) {
    const key = `${closing.material_id}:${closing.location_id}`;
    try {
      if (Number(closing.is_frozen)) throw new Error('结存已冻结');
      const rows = ledger.filter((r) => `${r.material_id}:${r.location_id}` === key);
      const originals = rows.filter(
        (r) => r.transaction_type === 'initial_import' && r.reference_type === 'import_adjustment'
      );
      const reconciliations = rows.filter(
        (r) =>
          r.transaction_type === 'adjustment' && r.reference_type === 'inventory_reconciliation'
      );
      if (originals.length !== 1 || reconciliations.length !== 1)
        throw new Error('导入或对账来源不唯一');
      const original = originals[0],
        reconciliation = reconciliations[0];
      if (
        original.reference_no !== `NG-STK-${key.replace(':', '-')}` ||
        reconciliation.reference_no !== `NG-RECON-${key.replace(':', '-')}`
      )
        throw new Error('历史来源编号不匹配');
      if (original.batch_number !== reconciliation.batch_number) throw new Error('来源批次不一致');
      if (rows.some((r) => Number(r.id) < Number(reconciliation.id) && r.id !== original.id))
        throw new Error('对账前存在其他批次变动');
      if (adjustments.some((r) => rows.some((l) => String(l.id) === String(r.ledger_id))))
        throw new Error('已存在估值调整，不能覆盖');
      for (const row of [original, reconciliation]) {
        const document = documents.get(String(row.posting_document_id));
        const line = lines.get(String(row.posting_line_id));
        if (
          !document ||
          !line ||
          !Number(document.is_legacy) ||
          !Number(document.locked) ||
          document.finance_status !== 'approved'
        )
          throw new Error('缺少锁定的历史归档过账证据');
        if (
          document.source_no !== row.reference_no ||
          document.source_type !== row.reference_type ||
          document.posting_kind !== 'movement'
        )
          throw new Error('历史归档来源身份不匹配');
        if (
          !new Decimal(document.total_quantity).equals(new Decimal(row.quantity).abs()) ||
          !new Decimal(document.total_value).equals(row.total_value)
        )
          throw new Error('归档单据总量或金额不匹配');
        if (
          String(line.posting_document_id) !== String(document.id) ||
          line.reference_no !== row.reference_no ||
          !new Decimal(line.posted_quantity).equals(row.quantity) ||
          !new Decimal(line.posted_value).equals(row.total_value)
        )
          throw new Error('冻结过账快照与台账不一致');
      }
      if (
        !new Decimal(reconciliation.before_quantity).equals(original.quantity) ||
        !new Decimal(original.after_quantity).equals(original.quantity)
      )
        throw new Error('对账前数量与唯一导入不一致');
      const target = outboundReconciliationValue({
        quantity: original.quantity,
        totalValue: original.total_value,
        changeQuantity: reconciliation.quantity,
      });
      if (!new Decimal(reconciliation.after_quantity).equals(target.remainingQuantity))
        throw new Error('对账后数量证据不一致');
      const oldValue = new Decimal(reconciliation.total_value).abs();
      const delta = oldValue.sub(target.totalValue).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
      if (!delta.greaterThan(0)) throw new Error('不能证明存在多扣的对账金额');
      const ledgerQuantity = rows.reduce((q, r) => q.add(r.quantity), new Decimal(0));
      const stock = (facts.tables.inventory_stock_balances || []).filter(
        (r) => `${r.material_id}:${r.location_id}` === key && r.batch_number !== '__LOCATION_LOCK__'
      );
      if (!ledgerQuantity.equals(stock.reduce((q, r) => q.add(r.quantity), new Decimal(0))))
        throw new Error('现存库存数量与台账不一致');
      repairs.push({
        materialId: Number(closing.material_id),
        locationId: Number(closing.location_id),
        materialCode: closing.material_code || materialCodes.get(Number(closing.material_id)),
        yearEndId: Number(closing.id),
        ledgerId: Number(reconciliation.id),
        sourceLedgerId: Number(original.id),
        postingDocumentId: Number(reconciliation.posting_document_id),
        postingLineId: Number(reconciliation.posting_line_id),
        referenceNo: reconciliation.reference_no,
        batchNumber: reconciliation.batch_number,
        sourceQuantity: String(original.quantity),
        sourcePostedValue: String(original.total_value),
        reconciledQuantity: String(reconciliation.quantity),
        oldUnitCost: String(reconciliation.unit_cost),
        oldPostedValue: oldValue.toFixed(2),
        newUnitCost: new Decimal(target.totalValue)
          .div(new Decimal(reconciliation.quantity).abs())
          .toFixed(6),
        newPostedValue: new Decimal(target.totalValue).toFixed(2),
        valueDelta: delta.toFixed(6),
        currentQuantity: ledgerQuantity.toFixed(6),
        oldClosingValue: String(closing.closing_value),
        expectedClosingValue: new Decimal(closing.closing_value).add(delta).toFixed(2),
      });
    } catch (error) {
      unresolved.push({ key, reason: error.message });
    }
  }
  const candidateKeys = new Set(
    [...(facts.storedAnomalies || []), ...zeroValueStocks].map(
      (r) => `${r.material_id}:${r.location_id}`
    )
  );
  const cacheRepairs = [];
  for (const stock of facts.tables.inventory_stock_balances || []) {
    if (
      !(Number(stock.total_value) < -0.000001) ||
      candidateKeys.has(`${stock.material_id}:${stock.location_id}`)
    )
      continue;
    const rows = ledger.filter(
      (r) =>
        r.material_id === stock.material_id &&
        r.location_id === stock.location_id &&
        r.batch_number === stock.batch_number
    );
    const rowIds = new Set(rows.map((r) => String(r.id)));
    try {
      const expected = postedBatchValuation(
        rows,
        adjustments.filter((r) => rowIds.has(String(r.ledger_id)))
      );
      if (
        !new Decimal(expected.quantity).equals(stock.quantity) ||
        expected.totalValue < 0 ||
        new Decimal(expected.totalValue).sub(stock.total_value).abs().greaterThan(0.005)
      )
        throw new Error('余额差异不能证明为舍入缓存差异');
      cacheRepairs.push({
        materialId: Number(stock.material_id),
        locationId: Number(stock.location_id),
        stockId: Number(stock.id),
        batchNumber: stock.batch_number,
        quantity: String(stock.quantity),
        oldValue: String(stock.total_value),
        expectedValue: new Decimal(expected.totalValue).toFixed(6),
      });
    } catch (error) {
      unresolved.push({ key: `${stock.material_id}:${stock.location_id}`, reason: error.message });
    }
  }
  return {
    year: facts.year,
    repairs,
    cacheRepairs,
    unresolved,
    totalValueDelta: repairs.reduce((v, r) => v.add(r.valueDelta), new Decimal(0)).toFixed(6),
    originalNegativeRows: (facts.storedAnomalies || []).length,
  };
}

module.exports = { buildLegacyNgValuationPlan };
