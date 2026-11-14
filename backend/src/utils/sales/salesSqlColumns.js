/**
 * Shared explicit SQL column lists for sales order entities.
 * Ensures read endpoints and locked follow-up/update snapshots produce identical
 * payloads and workbench revision hashes.
 */

const SALES_ORDER_COLUMNS = [
  'id',
  'order_no',
  'customer_id',
  'quotation_id',
  'contract_code',
  'total_amount',
  'payment_terms',
  'delivery_date',
  'status',
  'invoice_status',
  'remarks',
  'created_by',
  'is_locked',
  'locked_at',
  'locked_by',
  'lock_reason',
  'tax_rate',
  'tax_amount',
  'subtotal',
  'created_at',
  'updated_at',
  'deleted_at',
].join(', ');

const SALES_ORDER_ITEMS_COLUMNS = [
  'id',
  'order_id',
  'material_id',
  'quantity',
  'unit_price',
  'discount_percent',
  'tax_percent',
  'total_price',
  'amount',
  'remark',
  'product_code',
  'product_specs',
].join(', ');

const SALES_EXCHANGE_COLUMNS = [
  'id',
  'exchange_no',
  'order_id',
  'order_no',
  'outbound_id',
  'customer_id',
  'customer_name',
  'contact_phone',
  'exchange_date',
  'exchange_reason',
  'status',
  'return_amount',
  'new_amount',
  'difference_amount',
  'remarks',
  'created_by',
  'created_at',
  'updated_at',
  'deleted_at',
].join(', ');

module.exports = {
  SALES_ORDER_COLUMNS,
  SALES_ORDER_ITEMS_COLUMNS,
  SALES_EXCHANGE_COLUMNS,
};
