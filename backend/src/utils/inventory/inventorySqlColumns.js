'use strict';

/**
 * 库存过账及入库相关表显式 SQL 查询列清单（SSOT）。
 * 严禁在生产 SQL 中使用 SELECT *，并与历史 SQLite 测试夹具及 MySQL 8.x 表结构保持兼容。
 */

const INVENTORY_POSTING_DOCUMENT_COLUMNS =
  'id, posting_no, source_type, source_id, source_no, posting_sequence, posting_kind, original_posting_document_id, movement_direction, transaction_date, finance_status, business_approved_by_id, business_approved_by, business_approved_at, finance_approved_by, finance_approved_label, finance_approved_at, rejected_by, rejected_label, rejected_at, reversed_by, reversed_label, reversed_at, snapshot_hash, snapshot_version, locked, is_legacy, total_quantity, total_value, remark, created_at, updated_at';

const INVENTORY_POSTING_LINE_COLUMNS =
  'id, posting_document_id, line_no, source_line_key, material_id, location_id, transaction_type, reference_type, reference_no, signed_quantity, unit_id, batch_number, unit_cost, total_value, transaction_date, operator, payload_json, snapshot_hash, posted_quantity, posted_value';

const INVENTORY_INBOUND_COLUMNS =
  'id, inbound_no, inbound_date, inbound_type, reference_type, reference_id, reference_no, location_id, status, total_amount, total_amount_unit, operator, inspection_id, inspection_no, remark, created_by, updated_by, is_deleted, created_at, updated_at, deleted_at';

const INVENTORY_INBOUND_ITEM_COLUMNS =
  'id, inbound_id, material_id, quantity, unit_id, location_id, batch_number, remark';

module.exports = {
  INVENTORY_POSTING_DOCUMENT_COLUMNS,
  INVENTORY_POSTING_LINE_COLUMNS,
  INVENTORY_INBOUND_COLUMNS,
  INVENTORY_INBOUND_ITEM_COLUMNS,
};
