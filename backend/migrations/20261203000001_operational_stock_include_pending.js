'use strict';

const V_BATCH_STOCK_OPERATIONAL_SQL = `
  CREATE OR REPLACE VIEW v_batch_stock AS
  SELECT
    material_id,
    location_id,
    batch_number,
    SUM(quantity) AS current_quantity,
    MIN(receipt_date) AS receipt_date,
    MAX(expiry_date) AS expiry_date,
    AVG(NULLIF(unit_cost, 0)) AS unit_cost,
    ANY_VALUE(supplier_name) AS supplier_name,
    ANY_VALUE(warehouse_name) AS warehouse_name,
    MAX(purchase_order_id) AS purchase_order_id,
    MAX(purchase_order_no) AS purchase_order_no,
    MAX(receipt_id) AS receipt_id,
    MAX(receipt_no) AS receipt_no
  FROM (
    SELECT
      material_id,
      location_id,
      CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_number,
      quantity,
      created_at AS receipt_date,
      expiry_date,
      unit_cost,
      CONVERT(supplier_name USING utf8mb4) COLLATE utf8mb4_unicode_ci AS supplier_name,
      CONVERT(warehouse_name USING utf8mb4) COLLATE utf8mb4_unicode_ci AS warehouse_name,
      purchase_order_id,
      CONVERT(purchase_order_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS purchase_order_no,
      receipt_id,
      CONVERT(receipt_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS receipt_no
    FROM inventory_ledger
    UNION ALL
    SELECT
      l.material_id,
      l.location_id,
      CONVERT(COALESCE(l.batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_number,
      l.signed_quantity AS quantity,
      l.created_at AS receipt_date,
      CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.expiryDate')), 'null') AS DATE) AS expiry_date,
      l.unit_cost,
      CONVERT(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.supplierName')), 'null') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS supplier_name,
      CONVERT(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.warehouseName')), 'null') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS warehouse_name,
      CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.purchaseOrderId')), 'null') AS UNSIGNED) AS purchase_order_id,
      CONVERT(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.purchaseOrderNo')), 'null') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS purchase_order_no,
      CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.receiptId')), 'null') AS UNSIGNED) AS receipt_id,
      CONVERT(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.receiptNo')), 'null') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS receipt_no
    FROM inventory_posting_lines l
    JOIN inventory_posting_documents d ON d.id = l.posting_document_id
    WHERE d.finance_status = 'pending'
      AND d.posting_kind = 'movement'
      AND l.posted_quantity IS NULL
  ) batch_movements
  GROUP BY material_id, location_id, batch_number
  HAVING SUM(quantity) > 0
`;

const V_BATCH_STOCK_LEDGER_ONLY_SQL = `
  CREATE OR REPLACE VIEW v_batch_stock AS
  SELECT
    material_id,
    location_id,
    COALESCE(batch_number, '') AS batch_number,
    SUM(quantity) AS current_quantity,
    MIN(created_at) AS receipt_date,
    MAX(expiry_date) AS expiry_date,
    AVG(NULLIF(unit_cost, 0)) AS unit_cost,
    ANY_VALUE(supplier_name) AS supplier_name,
    ANY_VALUE(warehouse_name) AS warehouse_name,
    MAX(purchase_order_id) AS purchase_order_id,
    MAX(purchase_order_no) AS purchase_order_no,
    MAX(receipt_id) AS receipt_id,
    MAX(receipt_no) AS receipt_no
  FROM inventory_ledger
  GROUP BY material_id, location_id, COALESCE(batch_number, '')
  HAVING SUM(quantity) > 0
`;

exports.up = async function up(knex) {
  const hasLedger = await knex.schema.hasTable('inventory_ledger');
  const hasPostingDocs = await knex.schema.hasTable('inventory_posting_documents');
  const hasPostingLines = await knex.schema.hasTable('inventory_posting_lines');
  if (hasLedger && hasPostingDocs && hasPostingLines) {
    await knex.raw(V_BATCH_STOCK_OPERATIONAL_SQL);
  }
};

exports.down = async function down(knex) {
  if (await knex.schema.hasTable('inventory_ledger')) {
    await knex.raw(V_BATCH_STOCK_LEDGER_ONLY_SQL);
  }
};
