/**
 * Data consistency rules for ERP closure audits.
 *
 * The rules are intentionally declarative: tests can validate that every
 * professional closure has a rule, and operators can execute them against a
 * real database to find residual data problems.
 */

const { batchWeightedUnitCostSql } = require('../../utils/batchWeightedCostSql');
const {
  INCOMING_INSPECTION_COUNTED_STATUSES,
  PURCHASE_RECEIPT_COUNTED_STATUSES,
  sqlStringList,
} = require('../../constants/qualityReceipt');
const DEFAULT_RULE_TIMEOUT_MS = Number(process.env.DATA_CONSISTENCY_RULE_TIMEOUT_MS || 30000);

// Inventory finance posting became the required movement path in migration
// 20260831000001. Pre-cutover A3/import rows intentionally have no posting
// document and should not be reported as current-chain defects.
const INVENTORY_POSTING_CUTOVER_AT =
  process.env.INVENTORY_POSTING_CUTOVER_AT || '2026-08-31 00:00:00';

const sqlLiteral = (value) => `'${String(value).replace(/'/g, "''")}'`;
const sqlList = (values) => values.map(sqlLiteral).join(', ');

const financeInvoicePostedStatuses = [
  '已确认',
  '部分付款',
  '已付款',
  '已逾期',
  'confirmed',
  'partial_paid',
  'paid',
  'overdue',
];

const bankInflowTypes = [
  '存款',
  '转入',
  '利息',
  '收入',
  'income',
  'deposit',
  'transfer_in',
  'interest',
];

const bankOutflowTypes = [
  '取款',
  '转出',
  '费用',
  '支出',
  'expense',
  'withdrawal',
  'transfer_out',
  'fee',
];

// All GL amounts are CNY. Invoice/settlement amounts remain original currency;
// never compare their USD amounts directly with a CNY voucher total.
const voucherTotalsSql = `
  SELECT entry_id, COUNT(*) AS item_count,
         ROUND(SUM(COALESCE(debit_amount, 0)), 2) AS debit_total,
         ROUND(SUM(COALESCE(credit_amount, 0)), 2) AS credit_total,
         SUM(CASE WHEN debit_amount IS NULL OR credit_amount IS NULL
           OR debit_amount < 0 OR credit_amount < 0
           OR (debit_amount > 0 AND credit_amount > 0)
           OR (debit_amount = 0 AND credit_amount = 0)
           THEN 1 ELSE 0 END) AS invalid_items
  FROM gl_entry_items GROUP BY entry_id`;
const validPostedVouchersSql = `
  SELECT e.id FROM gl_entries e
  JOIN (${voucherTotalsSql}) totals ON totals.entry_id = e.id
  WHERE e.is_posted = 1 AND e.status = 'posted' AND COALESCE(e.is_reversed, 0) = 0
    AND totals.item_count >= 2 AND totals.invalid_items = 0
    AND totals.debit_total > 0 AND totals.debit_total = totals.credit_total`;
const inactiveFinanceStatuses = ['void', 'cancelled', '已取消', '作废', '已作废'];

function invoiceSettlementBalanceSql(kind) {
  const settlement = kind === 'ar' ? 'receipt' : 'payment';
  return `
    SELECT i.id, i.invoice_number, i.currency_code, i.total_amount, i.paid_amount,
           i.balance_amount, COALESCE(settled.original_amount, 0) AS settled_original_amount,
           COALESCE(settled.base_amount, 0) AS settled_base_amount
    FROM ${kind}_invoices i
    LEFT JOIN (
      SELECT si.invoice_id,
             ROUND(SUM(COALESCE(si.amount, 0) + COALESCE(si.discount_amount, 0)), 2) AS original_amount,
             ROUND(SUM(COALESCE(si.base_settlement_amount, 0)), 2) AS base_amount,
             SUM(CASE
               WHEN COALESCE(s.currency_code, 'CNY') <> COALESCE(inv.currency_code, 'CNY')
                 OR COALESCE(inv.currency_code, 'CNY') NOT IN ('CNY', 'USD')
                 OR (COALESCE(inv.currency_code, 'CNY') = 'CNY'
                   AND (COALESCE(inv.exchange_rate, 1) <> 1 OR COALESCE(s.exchange_rate, 1) <> 1
                     OR (si.base_settlement_amount IS NOT NULL AND
                       ROUND(si.base_settlement_amount, 2) <> ROUND(si.amount + COALESCE(si.discount_amount, 0), 2))))
                 OR (inv.currency_code = 'USD' AND (inv.exchange_rate IS NULL OR inv.exchange_rate <= 0
                   OR s.exchange_rate IS NULL OR s.exchange_rate <> inv.exchange_rate
                   OR si.base_settlement_amount IS NULL OR si.base_settlement_amount <= 0
                   OR COALESCE(si.discount_amount, 0) <> 0 OR si.amount <= 0))
               THEN 1 ELSE 0 END) AS invalid_currency_count
      FROM ${kind}_${settlement}_items si
      JOIN ${kind}_${settlement}s s ON s.id = si.${settlement}_id
      JOIN ${kind}_invoices inv ON inv.id = si.invoice_id
      WHERE COALESCE(s.status, 'normal') NOT IN (${sqlList(inactiveFinanceStatuses)})
      GROUP BY si.invoice_id
    ) settled ON settled.invoice_id = i.id
    WHERE i.status NOT IN (${sqlList(inactiveFinanceStatuses)})
      AND (ROUND(COALESCE(i.paid_amount, 0), 2) <> COALESCE(settled.original_amount, 0)
        OR ROUND(COALESCE(i.balance_amount, 0), 2) <>
          ROUND(COALESCE(i.total_amount, 0) - COALESCE(settled.original_amount, 0), 2)
        OR COALESCE(settled.invalid_currency_count, 0) > 0
        OR (i.currency_code = 'USD' AND (i.exchange_rate IS NULL OR i.exchange_rate <= 0
          OR COALESCE(settled.base_amount, 0) <>
            ROUND(COALESCE(settled.original_amount, 0) * i.exchange_rate, 2))))`;
}

function settlementCurrencyEvidenceSql(kind) {
  const settlement = kind === 'ar' ? 'receipt' : 'payment';
  return `
    SELECT evidence.* FROM (
      SELECT s.id, s.${settlement}_number AS settlement_number, s.currency_code, s.exchange_rate,
             s.total_amount, s.base_amount, COUNT(si.id) AS item_count,
             ROUND(SUM(COALESCE(si.amount, 0)), 2) AS original_cash_amount,
             ROUND(SUM(COALESCE(si.base_settlement_amount, 0)), 2) AS allocated_base_amount,
             SUM(CASE WHEN COALESCE(s.currency_code, 'CNY') <> COALESCE(i.currency_code, 'CNY')
               OR (COALESCE(s.currency_code, 'CNY') = 'USD' AND
                 (si.base_settlement_amount IS NULL OR i.exchange_rate IS NULL
                  OR s.exchange_rate <> i.exchange_rate)) THEN 1 ELSE 0 END) AS invalid_currency_count
      FROM ${kind}_${settlement}s s
      LEFT JOIN ${kind}_${settlement}_items si ON si.${settlement}_id = s.id
      LEFT JOIN ${kind}_invoices i ON i.id = si.invoice_id
      WHERE COALESCE(s.status, 'normal') NOT IN (${sqlList(inactiveFinanceStatuses)})
      GROUP BY s.id, s.${settlement}_number, s.currency_code, s.exchange_rate, s.total_amount, s.base_amount
    ) evidence
    WHERE item_count = 0 OR invalid_currency_count > 0
      OR ROUND(total_amount, 2) <> original_cash_amount
      OR COALESCE(currency_code, 'CNY') NOT IN ('CNY', 'USD')
      OR (COALESCE(currency_code, 'CNY') = 'CNY' AND (COALESCE(exchange_rate, 1) <> 1
        OR (base_amount IS NOT NULL AND ROUND(base_amount, 2) <> original_cash_amount)))
      OR (currency_code = 'USD' AND (exchange_rate IS NULL OR exchange_rate <= 0
        OR base_amount IS NULL OR ROUND(base_amount, 2) <> allocated_base_amount))`;
}

// Settlement voids keep both approved journal rows. The original voucher is
// reversed, so require a unique, explicitly linked, equal and opposite journal
// plus the exact posted reversal. A reversed header alone is never sufficient.
// HEX compares document identifiers exactly across legacy table collations.
function archivedReversedJournalSql(kind) {
  const isBank = kind === 'bank';
  const table = isBank ? 'bank_transactions' : 'cash_transactions';
  const source = isBank ? 'bank_transaction' : 'cash_transaction';
  const inflow = isBank ? bankInflowTypes : ['income'];
  const outflow = isBank ? bankOutflowTypes : ['expense'];
  return `
    SELECT original.id
    FROM ${table} original
    JOIN gl_entries e ON e.id = original.gl_entry_id
    JOIN (${voucherTotalsSql}) original_totals ON original_totals.entry_id = e.id
    JOIN (${validPostedVouchersSql}) reversal ON reversal.id = e.reversal_entry_id
    JOIN (${voucherTotalsSql}) reversal_totals ON reversal_totals.entry_id = reversal.id
    JOIN document_links pair_link ON pair_link.source_type = '${source}'
      AND pair_link.source_id = original.id AND pair_link.target_type = '${source}'
    JOIN ${table} opposite ON opposite.id = pair_link.target_id
      AND opposite.gl_entry_id = reversal.id AND opposite.status = 'approved'
      AND opposite.transaction_number = CONCAT(original.transaction_number, '-VOID')
      AND HEX(opposite.reference_number) = HEX(e.document_number)
      AND opposite.amount = original.amount AND original.amount > 0
      ${isBank ? 'AND opposite.bank_account_id = original.bank_account_id' : "AND opposite.category = original.category AND original.category IN ('ar_settlement', 'ap_settlement')"}
      AND ((original.transaction_type IN (${sqlList(inflow)}) AND opposite.transaction_type IN (${sqlList(outflow)}))
        OR (original.transaction_type IN (${sqlList(outflow)}) AND opposite.transaction_type IN (${sqlList(inflow)})))
    WHERE e.is_posted = 1 AND e.is_reversed = 1 AND e.status IN ('posted', 'reversed')
      AND (HEX(e.document_number) = HEX(original.transaction_number) OR HEX(e.document_number) = HEX(original.reference_number))
      AND original_totals.item_count >= 2 AND original_totals.invalid_items = 0
      AND original_totals.debit_total > 0 AND original_totals.debit_total = original_totals.credit_total
      AND reversal_totals.debit_total = original_totals.debit_total
      AND NOT EXISTS (
        SELECT 1 FROM gl_entry_items original_line WHERE original_line.entry_id = e.id
          AND (COALESCE((SELECT SUM(reverse_line.credit_amount) FROM gl_entry_items reverse_line
              WHERE reverse_line.entry_id = reversal.id AND reverse_line.account_id = original_line.account_id), 0)
            <> (SELECT SUM(same_account.debit_amount) FROM gl_entry_items same_account
              WHERE same_account.entry_id = e.id AND same_account.account_id = original_line.account_id)
          OR COALESCE((SELECT SUM(reverse_line.debit_amount) FROM gl_entry_items reverse_line
              WHERE reverse_line.entry_id = reversal.id AND reverse_line.account_id = original_line.account_id), 0)
            <> (SELECT SUM(same_account.credit_amount) FROM gl_entry_items same_account
              WHERE same_account.entry_id = e.id AND same_account.account_id = original_line.account_id)))
      AND (SELECT COUNT(DISTINCT extra.target_id) FROM document_links extra
        WHERE extra.source_type = '${source}' AND extra.source_id = original.id
          AND extra.target_type = '${source}') = 1
    GROUP BY original.id HAVING COUNT(DISTINCT opposite.id) = 1`;
}

const consistencyRules = [
  {
    id: 'gl.posted_entries_balanced',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Posted GL entries must balance debit and credit.',
    sql: `
      SELECT e.id, e.entry_number,
             ROUND(SUM(COALESCE(i.debit_amount, 0)), 2) AS debit_total,
             ROUND(SUM(COALESCE(i.credit_amount, 0)), 2) AS credit_total
      FROM gl_entries e
      JOIN gl_entry_items i ON i.entry_id = e.id
      WHERE e.status IN ('posted', 'reversed') OR COALESCE(e.is_posted, 0) = 1
      GROUP BY e.id, e.entry_number
      HAVING debit_total <> credit_total
    `,
  },
  {
    id: 'gl.posted_entry_items_valid',
    severity: 'critical',
    closure: 'recordToReport',
    description:
      'Posted GL line items must contain one positive side and no negative or missing amounts.',
    sql: `
      SELECT e.id, e.entry_number, totals.item_count, totals.invalid_items
      FROM gl_entries e JOIN (${voucherTotalsSql}) totals ON totals.entry_id = e.id
      WHERE (e.status IN ('posted', 'reversed') OR COALESCE(e.is_posted, 0) = 1)
        AND totals.invalid_items > 0
    `,
  },
  {
    id: 'gl.posted_entries_have_items',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Posted GL entries must have at least two line items.',
    sql: `
      SELECT e.id, e.entry_number, COUNT(i.id) AS item_count
      FROM gl_entries e
      LEFT JOIN gl_entry_items i ON i.entry_id = e.id
      WHERE e.status IN ('posted', 'reversed') OR COALESCE(e.is_posted, 0) = 1
      GROUP BY e.id, e.entry_number
      HAVING item_count < 2
    `,
  },
  {
    id: 'gl.reversed_entries_have_reversal',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Reversed GL entries must point to an existing balanced reversal entry.',
    sql: `
      SELECT e.id, e.entry_number, e.reversal_entry_id
      FROM gl_entries e
      LEFT JOIN (${validPostedVouchersSql}) r ON r.id = e.reversal_entry_id
      WHERE COALESCE(e.is_reversed, 0) = 1
        AND (
          e.reversal_entry_id IS NULL
          OR r.id IS NULL
        )
    `,
  },
  {
    id: 'inventory.completed_inbound_has_ledger',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Post-cutover completed inbound documents must have ledger entries or a staged finance posting.',
    sql: `
      SELECT i.id, i.inbound_no
      FROM inventory_inbound i
      LEFT JOIN inventory_ledger l
        ON l.reference_no COLLATE utf8mb4_unicode_ci = i.inbound_no COLLATE utf8mb4_unicode_ci
       AND l.reference_type IN ('inbound', 'purchase_receipt', 'purchase_inbound')
      LEFT JOIN inventory_posting_documents pd
        ON pd.source_no COLLATE utf8mb4_unicode_ci = i.inbound_no COLLATE utf8mb4_unicode_ci
       AND pd.posting_kind = 'movement'
      LEFT JOIN inventory_posting_lines pl ON pl.posting_document_id = pd.id
      WHERE i.status = 'completed'
        AND COALESCE(i.is_deleted, 0) = 0
        AND i.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
      GROUP BY i.id, i.inbound_no
      HAVING COUNT(l.id) = 0
         AND COUNT(CASE WHEN pd.finance_status IN ('pending', 'approved', 'rejected') THEN pl.id END) = 0
    `,
  },
  {
    id: 'inventory.completed_outbound_has_ledger',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Post-cutover completed outbound documents with actual issue qty must have ledger entries or a staged finance posting.',
    sql: `
      SELECT o.id, o.outbound_no
      FROM inventory_outbound o
      INNER JOIN (
        SELECT outbound_id,
               SUM(COALESCE(NULLIF(actual_quantity, 0), quantity, 0)) AS issued_qty
          FROM inventory_outbound_items
         GROUP BY outbound_id
      ) oi ON oi.outbound_id = o.id
      LEFT JOIN inventory_ledger l
        ON l.reference_no COLLATE utf8mb4_unicode_ci = o.outbound_no COLLATE utf8mb4_unicode_ci
       AND l.reference_type IN ('outbound', 'sales_outbound', 'production_issue')
      LEFT JOIN inventory_posting_documents pd
        ON pd.source_no COLLATE utf8mb4_unicode_ci = o.outbound_no COLLATE utf8mb4_unicode_ci
       AND pd.posting_kind = 'movement'
      LEFT JOIN inventory_posting_lines pl ON pl.posting_document_id = pd.id
      WHERE o.status IN ('completed', 'partial_completed')
        AND o.deleted_at IS NULL
        AND o.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
        AND COALESCE(oi.issued_qty, 0) > 0.000001
      GROUP BY o.id, o.outbound_no
      HAVING COUNT(l.id) = 0
         AND COUNT(CASE WHEN pd.finance_status IN ('pending', 'approved', 'rejected') THEN pl.id END) = 0
    `,
  },
  {
    id: 'inventory.inbound_ledger_has_cost_value',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Inbound inventory ledger rows with quantity must carry a positive unit cost and total value.',
    sql: `
      SELECT l.id, l.transaction_no, l.reference_no, l.material_id, l.quantity, l.unit_cost, l.total_value
      FROM inventory_ledger l
      WHERE COALESCE(l.quantity, 0) > 0.000001
        AND (COALESCE(l.unit_cost, 0) <= 0 OR COALESCE(l.total_value, 0) <= 0)
    `,
  },
  {
    id: 'inventory.outbound_ledger_has_cost_value',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Outbound inventory ledger rows with quantity must carry a positive unit cost and total value.',
    sql: `
      SELECT l.id, l.transaction_no, l.reference_no, l.material_id, l.quantity, l.unit_cost, l.total_value
      FROM inventory_ledger l
      WHERE COALESCE(l.quantity, 0) < -0.000001
        AND l.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
        AND (COALESCE(l.unit_cost, 0) <= 0 OR COALESCE(l.total_value, 0) <= 0)
    `,
  },
  {
    id: 'inventory.outbound_cost_matches_source_batch',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Outbound inventory cost must match the proven cost of the source batch, never a sales price.',
    sql: `
      SELECT l.id, l.transaction_no, l.reference_no, l.material_id, l.batch_number,
             l.unit_cost AS outbound_unit_cost,
             (
               SELECT ${batchWeightedUnitCostSql('source')}
                 FROM inventory_ledger source
                WHERE source.material_id = l.material_id
                  AND source.location_id = l.location_id
                  AND source.batch_number = l.batch_number
                  AND source.quantity > 0
                  AND source.id < l.id
             ) AS source_unit_cost
        FROM inventory_ledger l
       WHERE l.quantity < -0.000001
         AND l.reversal_of_ledger_id IS NULL
         AND l.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
         AND l.batch_number IS NOT NULL
         AND l.batch_number <> ''
         AND EXISTS (
           SELECT 1 FROM inventory_ledger source
            WHERE source.material_id = l.material_id
              AND source.location_id = l.location_id
              AND source.batch_number = l.batch_number
              AND source.quantity > 0
              AND source.id < l.id
         )
         AND (
           COALESCE((
             SELECT ${batchWeightedUnitCostSql('source')}
               FROM inventory_ledger source
              WHERE source.material_id = l.material_id
                AND source.location_id = l.location_id
                AND source.batch_number = l.batch_number
                AND source.quantity > 0
                AND source.id < l.id
           ), 0) <= 0
           OR ABS(COALESCE(l.unit_cost, 0) - COALESCE((
             SELECT ${batchWeightedUnitCostSql('source')}
               FROM inventory_ledger source
              WHERE source.material_id = l.material_id
                AND source.location_id = l.location_id
                AND source.batch_number = l.batch_number
                AND source.quantity > 0
                AND source.id < l.id
           ), 0)) > 0.000001
         )
    `,
  },
  {
    id: 'inventory.stock_balances_match_ledger',
    severity: 'critical',
    closure: 'inventoryControl',
    description:
      'Inventory stock balances must match signed ledger quantity and value by material/location/batch.',
    sql: `
      SELECT material_id, location_id, batch_number,
             ROUND(balance_quantity, 6) AS balance_quantity,
             ROUND(ledger_quantity, 6) AS ledger_quantity,
             ROUND(balance_value, 2) AS balance_value,
             ROUND(ledger_value, 2) AS ledger_value
      FROM (
        SELECT b.material_id,
               b.location_id,
               b.batch_number,
               COALESCE(b.quantity, 0) AS balance_quantity,
               COALESCE(l.ledger_quantity, 0) AS ledger_quantity,
               COALESCE(b.total_value, 0) AS balance_value,
               COALESCE(l.ledger_value, 0) AS ledger_value
        FROM inventory_stock_balances b
        LEFT JOIN (
          SELECT material_id,
                 location_id,
                 batch_key,
                 SUM(COALESCE(quantity, 0)) AS ledger_quantity,
                 SUM(signed_total_value) AS ledger_value
          FROM (
            SELECT il.material_id,
                   il.location_id,
                   COALESCE(NULLIF(il.batch_number, ''), '') COLLATE utf8mb4_unicode_ci AS batch_key,
                   il.quantity,
                   CASE
                     WHEN COALESCE(il.quantity, 0) < 0 THEN -ABS(COALESCE(il.total_value, 0))
                     ELSE ABS(COALESCE(il.total_value, 0))
                   END + COALESCE(va.value_delta, 0) AS signed_total_value
            FROM inventory_ledger il
            LEFT JOIN (
              SELECT ledger_id, SUM(value_delta) AS value_delta
                FROM inventory_valuation_adjustments
               GROUP BY ledger_id
            ) va ON va.ledger_id = il.id
            WHERE il.material_id IS NOT NULL AND il.location_id IS NOT NULL
          ) ledger_source
          GROUP BY material_id, location_id, batch_key
        ) l
          ON l.material_id = b.material_id
         AND l.location_id = b.location_id
         AND l.batch_key = b.batch_number COLLATE utf8mb4_unicode_ci
        UNION ALL
        SELECT l.material_id,
               l.location_id,
               l.batch_key AS batch_number,
               0 AS balance_quantity,
               l.ledger_quantity,
               0 AS balance_value,
               l.ledger_value
        FROM (
          SELECT material_id,
                 location_id,
                 batch_key,
                 SUM(COALESCE(quantity, 0)) AS ledger_quantity,
                 SUM(signed_total_value) AS ledger_value
          FROM (
            SELECT il.material_id,
                   il.location_id,
                   COALESCE(NULLIF(il.batch_number, ''), '') COLLATE utf8mb4_unicode_ci AS batch_key,
                   il.quantity,
                   CASE
                     WHEN COALESCE(il.quantity, 0) < 0 THEN -ABS(COALESCE(il.total_value, 0))
                     ELSE ABS(COALESCE(il.total_value, 0))
                   END + COALESCE(va.value_delta, 0) AS signed_total_value
            FROM inventory_ledger il
            LEFT JOIN (
              SELECT ledger_id, SUM(value_delta) AS value_delta
                FROM inventory_valuation_adjustments
               GROUP BY ledger_id
            ) va ON va.ledger_id = il.id
            WHERE il.material_id IS NOT NULL AND il.location_id IS NOT NULL
          ) ledger_source
          GROUP BY material_id, location_id, batch_key
        ) l
        LEFT JOIN inventory_stock_balances b
          ON b.material_id = l.material_id
         AND b.location_id = l.location_id
         AND b.batch_number COLLATE utf8mb4_unicode_ci = l.batch_key
        WHERE b.id IS NULL
      ) stock_reconciliation
      WHERE ABS(ROUND(balance_quantity - ledger_quantity, 6)) > 0.000001
         OR ABS(ROUND(balance_value - ledger_value, 2)) > 0.05
    `,
  },
  {
    id: 'purchase.completed_orders_not_over_received',
    severity: 'high',
    closure: 'procureToPay',
    description: 'Purchase order received quantities must not exceed ordered quantities.',
    sql: `
      SELECT poi.order_id, poi.material_id, poi.quantity, poi.received_quantity
      FROM purchase_order_items poi
      JOIN purchase_orders po ON po.id = poi.order_id
      WHERE po.deleted_at IS NULL
        AND COALESCE(poi.received_quantity, 0) - COALESCE(poi.quantity, 0) > 0.000001
    `,
  },
  {
    id: 'purchase.receipt_items_link_order_items',
    severity: 'high',
    closure: 'procureToPay',
    description: 'Purchase receipt items must link to the matching purchase order item.',
    sql: `
      SELECT pri.id AS receipt_item_id, pr.id AS receipt_id, pr.receipt_no,
             pr.order_id, pri.order_item_id, pri.material_id
      FROM purchase_receipt_items pri
      JOIN purchase_receipts pr ON pr.id = pri.receipt_id
      LEFT JOIN purchase_order_items poi ON poi.id = pri.order_item_id
      WHERE pr.deleted_at IS NULL
        AND pr.order_id IS NOT NULL
        AND (
          pri.order_item_id IS NULL
          OR poi.id IS NULL
          OR poi.order_id <> pr.order_id
          OR poi.material_id <> pri.material_id
        )
    `,
  },
  {
    id: 'purchase.order_received_quantity_matches_receipts',
    severity: 'high',
    closure: 'procureToPay',
    description:
      'Purchase order line received quantities match arrivals and accepted receipts, net of completed returns.',
    sql: `
      SELECT poi.id AS order_item_id, po.order_no, poi.material_id, poi.received_quantity,
        GREATEST(0, COALESCE(source.quantity, 0)) AS source_quantity
      FROM purchase_order_items poi JOIN purchase_orders po ON po.id = poi.order_id
      LEFT JOIN (
        SELECT deliveries.order_item_id, SUM(deliveries.quantity) AS quantity FROM (
          SELECT COALESCE(qi.purchase_order_item_id, unique_line.id) AS order_item_id,
            CASE WHEN qi.status IN (${sqlStringList(INCOMING_INSPECTION_COUNTED_STATUSES)})
              THEN COALESCE(qi.qualified_quantity, 0) ELSE qi.quantity END AS quantity
          FROM quality_inspections qi
          LEFT JOIN (SELECT order_id, material_id, MIN(id) id FROM purchase_order_items
            GROUP BY order_id, material_id HAVING COUNT(*) = 1) unique_line
            ON unique_line.order_id = qi.reference_id AND unique_line.material_id = qi.material_id
          WHERE qi.inspection_type = 'incoming' AND qi.deleted_at IS NULL
            AND COALESCE(qi.source_type, 'purchase_order') IN ('', 'purchase_order')
          UNION ALL
          SELECT COALESCE(ri.order_item_id, unique_line.id), COALESCE(ri.qualified_quantity, ri.received_quantity, 0)
          FROM purchase_receipt_items ri JOIN purchase_receipts r ON r.id = ri.receipt_id
          LEFT JOIN (SELECT order_id, material_id, MIN(id) id FROM purchase_order_items
            GROUP BY order_id, material_id HAVING COUNT(*) = 1) unique_line
            ON unique_line.order_id = r.order_id AND unique_line.material_id = ri.material_id
          WHERE r.deleted_at IS NULL AND r.status IN (${sqlStringList(PURCHASE_RECEIPT_COUNTED_STATUSES)})
            AND (
              EXISTS (SELECT 1 FROM document_links dl WHERE dl.source_type = 'nonconforming_product'
                AND dl.target_type = 'purchase_receipt' AND dl.target_id = r.id AND dl.link_type = 'generate')
              OR NOT EXISTS (SELECT 1 FROM quality_inspections qi WHERE qi.id = r.inspection_id
                AND qi.reference_id = r.order_id AND qi.inspection_type = 'incoming' AND qi.deleted_at IS NULL
                AND COALESCE(qi.source_type, 'purchase_order') IN ('', 'purchase_order'))
            )
          UNION ALL
          SELECT COALESCE(ri.order_item_id, unique_line.id), -rti.return_quantity
          FROM purchase_return_items rti JOIN purchase_returns rt ON rt.id = rti.return_id
          JOIN purchase_receipt_items ri ON ri.id = rti.receipt_item_id
          JOIN purchase_receipts r ON r.id = ri.receipt_id
          LEFT JOIN (SELECT order_id, material_id, MIN(id) id FROM purchase_order_items
            GROUP BY order_id, material_id HAVING COUNT(*) = 1) unique_line
            ON unique_line.order_id = r.order_id AND unique_line.material_id = ri.material_id
          WHERE r.deleted_at IS NULL AND rt.deleted_at IS NULL AND rt.status = 'completed'
        ) deliveries GROUP BY deliveries.order_item_id
      ) source ON source.order_item_id = poi.id
      WHERE po.deleted_at IS NULL AND po.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
        AND ABS(COALESCE(poi.received_quantity, 0) - GREATEST(0, COALESCE(source.quantity, 0))) > 0.000001
    `,
  },
  {
    id: 'sales.shipped_orders_not_over_shipped',
    severity: 'high',
    closure: 'orderToCash',
    description: 'Sales order shipped quantities must not exceed ordered quantities.',
    sql: `
      SELECT soi.order_id, soi.material_id, soi.quantity,
             COALESCE(SUM(CASE WHEN sob.id IS NOT NULL THEN sobi.quantity ELSE 0 END), 0) AS shipped_quantity
      FROM sales_order_items soi
      JOIN sales_orders so ON so.id = soi.order_id
      LEFT JOIN sales_outbound_items sobi ON sobi.source_order_id = soi.order_id
        AND sobi.product_id = soi.material_id
      LEFT JOIN sales_outbound sob ON sob.id = sobi.outbound_id
        AND sob.status IN ('processing', 'completed')
      WHERE so.deleted_at IS NULL
      GROUP BY soi.order_id, soi.material_id, soi.quantity
      HAVING shipped_quantity - COALESCE(soi.quantity, 0) > 0.000001
    `,
  },
  {
    id: 'production.reports_not_over_task_quantity',
    severity: 'high',
    closure: 'planToProduce',
    description: 'Production report quantities per process (or task) must not exceed planned quantity.',
    sql: `
      SELECT t.id AS task_id,
             r.process_id,
             COALESCE(pp.quantity, t.quantity) AS planned_quantity,
             COALESCE(SUM(r.completed_quantity), 0) AS reported_quantity
      FROM production_tasks t
      JOIN production_reports r ON r.task_id = t.id
      LEFT JOIN production_processes pp ON pp.id = r.process_id
      WHERE t.deleted_at IS NULL
      GROUP BY t.id, r.process_id, pp.quantity, t.quantity
      HAVING reported_quantity - COALESCE(planned_quantity, 0) > 0.000001
    `,
  },
  {
    id: 'production.completed_task_has_production_inbound',
    severity: 'high',
    closure: 'planToProduce',
    description:
      'Completed production tasks must have a completed production inbound linked via final inspection.',
    sql: `
      SELECT t.id AS task_id, t.code, t.status
      FROM production_tasks t
      WHERE t.deleted_at IS NULL
        AND t.status = 'completed'
        AND NOT EXISTS (
          SELECT 1
          FROM quality_inspections qi
          JOIN inventory_inbound ii ON ii.inspection_id = qi.id
            AND ii.inbound_type = 'production'
            AND ii.status IN ('completed', 'confirmed')
            AND COALESCE(ii.is_deleted, 0) = 0
          WHERE qi.inspection_type = 'final'
            AND qi.deleted_at IS NULL
            AND (qi.reference_id = t.id OR qi.task_id = t.id)
        )
        AND NOT EXISTS (
          SELECT 1
          FROM inventory_inbound ii
          WHERE ii.inbound_type = 'production'
            AND ii.reference_type = 'production_task'
            AND ii.reference_id = t.id
            AND ii.status IN ('completed', 'confirmed')
            AND COALESCE(ii.is_deleted, 0) = 0
        )
    `,
  },
  {
    id: 'production.material_issued_has_outbound_ledger',
    severity: 'medium',
    closure: 'planToProduce',
    description: 'Tasks at material_issued or later should have production outbound evidence.',
    sql: `
      SELECT t.id AS task_id, t.code, t.status
      FROM production_tasks t
      WHERE t.deleted_at IS NULL
        AND t.created_at >= ${sqlLiteral(INVENTORY_POSTING_CUTOVER_AT)}
        AND t.status IN ('material_issued', 'in_progress', 'inspection', 'warehousing', 'completed')
        AND NOT EXISTS (
          SELECT 1
          FROM inventory_outbound o
          WHERE o.deleted_at IS NULL
            AND o.status IN ('completed', 'partial_completed', 'confirmed')
            AND (
              o.production_task_id = t.id
              OR (o.reference_type = 'production_task' AND o.reference_id = t.id)
              OR (
                o.reference_type = 'batch_production_tasks'
                AND o.source_task_ids IS NOT NULL
                AND JSON_CONTAINS(o.source_task_ids, CAST(t.id AS JSON), '$')
              )
            )
        )
    `,
  },
  {
    id: 'finance.ap_confirmed_invoice_has_gl_entry',
    severity: 'critical',
    closure: 'procureToPay',
    description:
      'Confirmed or paid AP invoices must link to a posted, active, valid balanced CNY GL voucher.',
    sql: `
      SELECT i.id, i.invoice_number, i.status, i.total_amount
      FROM ap_invoices i
      LEFT JOIN document_links dl
        ON dl.source_type = 'ap_invoice'
       AND dl.source_id = i.id
       AND dl.target_type = 'finance_voucher'
       LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = dl.target_id
      WHERE i.status IN (${sqlList(financeInvoicePostedStatuses)})
      GROUP BY i.id, i.invoice_number, i.status, i.total_amount
      HAVING COUNT(ge.id) = 0
    `,
  },
  {
    id: 'finance.ap_invoice_balance_matches_payments',
    severity: 'critical',
    closure: 'procureToPay',
    description:
      'AP original-currency paid/balance amounts include valid payment discounts; USD base allocations reconcile separately.',
    sql: invoiceSettlementBalanceSql('ap'),
  },
  {
    id: 'finance.ap_payment_currency_evidence',
    severity: 'critical',
    closure: 'procureToPay',
    description:
      'AP payment headers reconcile original cash and CNY base evidence without mixing currencies.',
    sql: settlementCurrencyEvidenceSql('ap'),
  },
  {
    id: 'finance.ar_confirmed_invoice_has_gl_entry',
    severity: 'critical',
    closure: 'orderToCash',
    description:
      'Confirmed or paid AR invoices must link to a posted, active, valid balanced CNY GL voucher.',
    sql: `
      SELECT i.id, i.invoice_number, i.status, i.total_amount
      FROM ar_invoices i
      LEFT JOIN document_links dl
        ON dl.source_type = 'ar_invoice'
       AND dl.source_id = i.id
       AND dl.target_type = 'finance_voucher'
       LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = dl.target_id
      WHERE i.status IN (${sqlList(financeInvoicePostedStatuses)})
      GROUP BY i.id, i.invoice_number, i.status, i.total_amount
      HAVING COUNT(ge.id) = 0
    `,
  },
  {
    id: 'finance.ar_invoice_balance_matches_receipts',
    severity: 'critical',
    closure: 'orderToCash',
    description:
      'AR original-currency paid/balance amounts include valid receipt discounts; USD base allocations reconcile separately.',
    sql: invoiceSettlementBalanceSql('ar'),
  },
  {
    id: 'finance.ar_receipt_currency_evidence',
    severity: 'critical',
    closure: 'orderToCash',
    description:
      'AR receipt headers reconcile original cash and CNY base evidence without mixing currencies.',
    sql: settlementCurrencyEvidenceSql('ar'),
  },
  {
    id: 'finance.bank_account_balance_matches_approved_transactions',
    severity: 'critical',
    closure: 'recordToReport',
    description:
      'Bank account balance must equal opening balance plus approved or legacy posted bank movement.',
    sql: `
      SELECT a.id, a.account_number, a.account_name,
             ROUND(COALESCE(a.current_balance, 0), 2) AS current_balance,
             ROUND(COALESCE(a.opening_balance, 0) + COALESCE(SUM(CASE
               WHEN bt.transaction_type IN (${sqlList(bankInflowTypes)}) THEN COALESCE(bt.amount, 0)
               WHEN bt.transaction_type IN (${sqlList(bankOutflowTypes)}) THEN -COALESCE(bt.amount, 0)
               ELSE 0
             END), 0), 2) AS expected_balance
      FROM bank_accounts a
      LEFT JOIN bank_transactions bt
        ON bt.bank_account_id = a.id
       AND (bt.status IS NULL OR bt.status = 'approved')
      WHERE COALESCE(a.is_active, 1) = 1
      GROUP BY a.id, a.account_number, a.account_name, a.current_balance, a.opening_balance
      HAVING ABS(current_balance - expected_balance) > 0.01
    `,
  },
  {
    id: 'finance.approved_bank_transactions_have_balanced_gl_entry',
    severity: 'critical',
    closure: 'recordToReport',
    description:
      'Approved or legacy posted bank transactions must link to an existing balanced GL entry.',
    sql: `
      SELECT bt.id, bt.transaction_number, bt.gl_entry_id
      FROM bank_transactions bt
      LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = bt.gl_entry_id
      LEFT JOIN (${archivedReversedJournalSql('bank')}) archived ON archived.id = bt.id
      WHERE (bt.status IS NULL OR bt.status = 'approved')
        AND (
          bt.gl_entry_id IS NULL
          OR (ge.id IS NULL AND archived.id IS NULL)
        )
    `,
  },
  {
    id: 'finance.reconciled_bank_transactions_have_statement_match',
    severity: 'high',
    closure: 'recordToReport',
    description: 'Reconciled approved bank transactions must have a bank statement match record.',
    sql: `
      SELECT bt.id, bt.transaction_number, bt.reconciliation_date
      FROM bank_transactions bt
      WHERE bt.status = 'approved'
        AND COALESCE(bt.is_reconciled, 0) = 1
        AND NOT EXISTS (
          SELECT 1
          FROM bank_reconciliation_matches m
          WHERE m.bank_transaction_id = bt.id
        )
    `,
  },
  {
    id: 'finance.approved_cash_transactions_have_balanced_gl_entry',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Approved cash transactions must link to an existing balanced GL entry.',
    sql: `
      SELECT ct.id, ct.transaction_number, ct.gl_entry_id
      FROM cash_transactions ct
      LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = ct.gl_entry_id
      LEFT JOIN (${archivedReversedJournalSql('cash')}) archived ON archived.id = ct.id
      WHERE ct.status = 'approved'
        AND (
          ct.gl_entry_id IS NULL
          OR (ge.id IS NULL AND archived.id IS NULL)
        )
    `,
  },
  {
    id: 'finance.tax_invoices_have_gl_entry_after_certification',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Certified or deducted tax invoices must link to an active GL entry.',
    sql: `
      SELECT ti.id, ti.invoice_number, ti.status, ti.gl_entry_id
      FROM tax_invoices ti
      LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = ti.gl_entry_id
      WHERE ti.status IN ('已认证', '已抵扣')
        AND (ti.gl_entry_id IS NULL OR ge.id IS NULL)
    `,
  },
  {
    id: 'finance.paid_tax_returns_have_gl_entry',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Paid tax returns with a payable amount must link to an active GL entry.',
    sql: `
      SELECT tr.id, tr.return_period, tr.return_type, tr.tax_payable, tr.income_tax_payable, tr.gl_entry_id
      FROM tax_returns tr
      LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = tr.gl_entry_id
      WHERE tr.status = '已缴纳'
        AND COALESCE(NULLIF(tr.income_tax_payable, 0), tr.tax_payable, 0) > 0
        AND (tr.gl_entry_id IS NULL OR ge.id IS NULL)
    `,
  },
  {
    id: 'finance.asset_depreciation_details_have_gl_entry',
    severity: 'critical',
    closure: 'recordToReport',
    description: 'Fixed asset depreciation details must link to an active GL entry.',
    sql: `
      SELECT d.id, d.asset_id, d.depreciation_date, d.depreciation_amount, d.entry_id
      FROM fixed_asset_depreciation_details d
      LEFT JOIN (${validPostedVouchersSql}) ge ON ge.id = d.entry_id
      WHERE COALESCE(d.depreciation_amount, 0) > 0
        AND (d.entry_id IS NULL OR ge.id IS NULL)
    `,
  },
  {
    id: 'quality.closed_8d_has_closed_phase',
    severity: 'high',
    closure: 'qualityClosedLoop',
    description: 'Closed 8D reports must have a closed phase.',
    sql: `
      SELECT id, report_no, status, current_phase
      FROM eight_d_reports
      WHERE status = 'closed'
        AND current_phase <> 'closed'
        AND deleted_at IS NULL
    `,
  },
];

async function executeRuleQuery(connection, rule, timeoutMs) {
  if (typeof connection.query === 'function') {
    const [rows] = await connection.query({ sql: rule.sql, timeout: timeoutMs });
    return rows;
  }

  const [rows] = await connection.execute(rule.sql);
  return rows;
}

async function runDataConsistencyAudit(connection, rules = consistencyRules, options = {}) {
  const results = [];
  const timeoutMs = Number(options.timeoutMs || DEFAULT_RULE_TIMEOUT_MS);
  for (const rule of rules) {
    const startedAt = Date.now();
    options.onRuleStart?.(rule);
    try {
      const rows = await executeRuleQuery(connection, rule, timeoutMs);
      const result = {
        ...rule,
        count: rows.length,
        rows,
        passed: rows.length === 0,
        durationMs: Date.now() - startedAt,
      };
      results.push(result);
      options.onRuleEnd?.(result);
    } catch (error) {
      const result = {
        ...rule,
        count: null,
        rows: [],
        error: error.message,
        passed: false,
        durationMs: Date.now() - startedAt,
      };
      results.push(result);
      options.onRuleEnd?.(result);
    }
  }
  return {
    passed: results.every((result) => result.passed),
    results,
  };
}

module.exports = {
  consistencyRules,
  runDataConsistencyAudit,
};
