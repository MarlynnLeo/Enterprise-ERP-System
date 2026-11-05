const REMARK = '历史发票凭证关联初始化';

exports.up = async function (knex) {
  // Printed numbers do not identify an invoice across AR/AP. Backfill only
  // when exactly one invoice and one active voucher share the same number.
  // Existing typed links remain authoritative, including renamed invoices.
  await knex.raw(
    `INSERT IGNORE INTO document_links
       (source_type, source_id, source_code, target_type, target_id, target_code,
        link_type, remark, created_by)
       SELECT i.source_type, i.source_id, i.invoice_number,
              'finance_voucher', e.id, e.entry_number, 'generate', ?, i.created_by
         FROM (
           SELECT MAX(source_type) AS source_type, MAX(source_id) AS source_id,
                  match_number AS invoice_number, MAX(created_by) AS created_by
             FROM (
               SELECT 'ar_invoice' AS source_type, id AS source_id,
                      BINARY invoice_number AS match_number, created_by
                 FROM ar_invoices WHERE invoice_number IS NOT NULL AND invoice_number <> ''
               UNION ALL
               SELECT 'ap_invoice', id, BINARY invoice_number, created_by
                 FROM ap_invoices WHERE invoice_number IS NOT NULL AND invoice_number <> ''
             ) invoices
            GROUP BY match_number HAVING COUNT(*) = 1
         ) i
         JOIN (
           SELECT BINARY document_number AS match_number, MIN(id) AS voucher_id
             FROM gl_entries
            WHERE document_type = 'invoice' AND COALESCE(is_reversed, 0) = 0
            GROUP BY BINARY document_number HAVING COUNT(*) = 1
         ) candidate ON candidate.match_number = i.invoice_number
         JOIN gl_entries e ON e.id = candidate.voucher_id
        WHERE NOT EXISTS (
          SELECT 1 FROM document_links dl
           JOIN gl_entries linked ON linked.id = dl.target_id
          WHERE BINARY dl.source_type = BINARY i.source_type AND dl.source_id = i.source_id
            AND dl.target_type = 'finance_voucher' AND COALESCE(linked.is_reversed, 0) = 0
         )
          AND NOT EXISTS (
          SELECT 1 FROM document_links dl
          WHERE dl.source_type IN ('ar_invoice', 'ap_invoice')
            AND dl.target_type = 'finance_voucher' AND dl.target_id = e.id
        )`,
    [REMARK]
  );
};

exports.down = async function (knex) {
  await knex('document_links')
    .whereIn('source_type', ['ar_invoice', 'ap_invoice'])
    .where({ target_type: 'finance_voucher', remark: REMARK })
    .delete();
};
