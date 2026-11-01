const {
  buildCostDocumentNumber,
  costDocumentValue,
} = require('../../../utils/inventoryCostDocumentIdentity');

// Legacy vouchers can lack line invoice numbers; the original document link
// and settlement items still identify their invoices without rewriting GL.
async function loadSettlementInvoiceLinks(connection, startDate, endDate) {
  const result = new Map();
  for (const [kind, documentType, header, items, headerId, group] of [
    ['ar', 'ar_receipt', 'ar_receipts', 'ar_receipt_items', 'receipt_id', 'receivables'],
    ['ap', 'ap_payment', 'ap_payments', 'ap_payment_items', 'payment_id', 'payables'],
  ]) {
    const [rows] = await connection.execute(
      `SELECT e.id AS entry_id, inv.invoice_number
       FROM gl_entries e JOIN document_links dl ON dl.target_type='finance_voucher'
        AND dl.target_id=e.id AND dl.source_type=?
       JOIN ${header} h ON h.id=dl.source_id
       JOIN ${items} si ON si.${headerId}=h.id
       JOIN ${kind}_invoices inv ON inv.id=si.invoice_id
       WHERE e.is_posted=1 AND e.entry_date BETWEEN ? AND ?`,
      [documentType, startDate, endDate]
    );
    for (const row of rows) {
      const entry = result.get(row.entry_id) || {};
      entry[group] ||= new Set();
      entry[group].add(row.invoice_number);
      result.set(row.entry_id, entry);
    }
  }
  return result;
}

// GR/IR invoice lines alone say nothing about the purchase purpose. Follow the
// approved receipt's exact material posting identity to its original cost GL.
async function loadReceiptCostSources(connection, endDate) {
  const [rows] = await connection.execute(
    `SELECT ap.invoice_number, pl.id AS posting_line_id, pl.material_id,
            pl.reference_no, pl.posted_quantity, pl.posted_value, pd.source_no
     FROM ap_invoices ap JOIN purchase_receipts pr ON pr.id=ap.source_id
      AND ap.source_type IN ('purchase_receipt','inbound') AND pr.supplier_id=ap.supplier_id
      AND pr.status='completed' AND pr.deleted_at IS NULL
     JOIN inventory_posting_documents pd ON pd.source_no=pr.receipt_no
      AND (pd.source_id=pr.id OR pd.source_id IS NULL)
      AND pd.source_type IN ('inbound','purchase_inbound','purchase_receipt','batch_create')
      AND pd.posting_kind='movement' AND pd.finance_status='approved' AND pd.locked=1
     JOIN inventory_posting_lines pl ON pl.posting_document_id=pd.id
      AND pl.transaction_type IN ('purchase_inbound','purchase_receipt') AND pl.signed_quantity>0
     WHERE ap.invoice_date<=?`,
    [endDate]
  );
  const result = new Map();
  for (const row of rows) {
    const transaction = { ...row, reference_no: row.reference_no || row.source_no };
    const numbers = [buildCostDocumentNumber(transaction, 'IN')];
    const legacy = costDocumentValue({ ...transaction, posting_line_id: null }, 'IN');
    if (legacy.length <= 50 && !numbers.includes(legacy)) numbers.push(legacy);
    const sources = result.get(row.invoice_number) || [];
    sources.push({
      numbers,
      expectedCents: Math.round(Number(row.posted_value) * 100),
      valid: Number(row.posted_quantity) > 0 && Number(row.posted_value) > 0,
    });
    result.set(row.invoice_number, sources);
  }
  return result;
}

module.exports = { loadSettlementInvoiceLinks, loadReceiptCostSources };
