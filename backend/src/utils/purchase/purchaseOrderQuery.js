'use strict';

const { currentDateString } = require('../dateUtils');
const { formatDate } = require('../fieldMap');
const { normalizePurchaseDate, purchaseValidationError } = require('./purchaseValidation');

const QUANTITY_EPSILON = 0.0001;
const EFFECTIVE_DELIVERY_DATE_SQL = "NULLIF(CAST(o.expected_delivery_date AS CHAR), '0000-00-00')";
const OPEN_ORDER_SQL = "COALESCE(o.status, '') NOT IN ('completed', 'cancelled')";
const OVERDUE_ORDER_SQL = `(${OPEN_ORDER_SQL}
  AND ${EFFECTIVE_DELIVERY_DATE_SQL} IS NOT NULL
  AND ${EFFECTIVE_DELIVERY_DATE_SQL} < purchase_order_query.as_of_date)`;
const PENDING_DELIVERY_ITEM_SQL = `COALESCE(poi.quantity, 0)
  - GREATEST(COALESCE(poi.received_quantity, 0), 0) > ${QUANTITY_EPSILON}`;
const INVALID_QUANTITY_ITEM_SQL = `COALESCE(poi.quantity, 0) <= ${QUANTITY_EPSILON}`;
const HAS_PENDING_DELIVERY_SQL = `EXISTS (
  SELECT 1 FROM purchase_order_items poi
  WHERE poi.order_id = o.id AND ${PENDING_DELIVERY_ITEM_SQL}
)`;
const HAS_RECEIVED_ALL_SQL = `EXISTS (
  SELECT 1 FROM purchase_order_items poi WHERE poi.order_id = o.id
) AND NOT EXISTS (
  SELECT 1 FROM purchase_order_items poi
  WHERE poi.order_id = o.id
    AND (${PENDING_DELIVERY_ITEM_SQL} OR ${INVALID_QUANTITY_ITEM_SQL})
)`;

function normalizePurchaseOrderQuery(query = {}) {
  let overdue = false;
  if (query.overdue !== undefined && query.overdue !== null && query.overdue !== '') {
    if (query.overdue === true || query.overdue === 'true') overdue = true;
    else if (query.overdue !== false && query.overdue !== 'false')
      throw purchaseValidationError('逾期筛选参数必须为 true 或 false');
  }
  const view = query.view === undefined || query.view === '' ? 'full' : query.view;
  if (!['full', 'summary'].includes(view))
    throw purchaseValidationError('采购订单视图参数必须为 full 或 summary');
  let asOfDate = currentDateString();
  if (query.asOfDate !== undefined && query.asOfDate !== null && query.asOfDate !== '') {
    if (typeof query.asOfDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(query.asOfDate))
      throw purchaseValidationError('统计日期必须为 YYYY-MM-DD 格式');
    asOfDate = normalizePurchaseDate(query.asOfDate, '统计日期');
  }
  return {
    overdue,
    asOfDate,
    summary: view === 'summary',
    extended: view === 'summary' || query.overdue !== undefined || query.asOfDate !== undefined,
  };
}

function purchaseOrderDeadlineStatisticsSql(fromSql, { overdue, includeLegacyNg = false }) {
  const nonLegacyCond = includeLegacyNg ? '1 = 1' : "(o.order_no IS NULL OR o.order_no NOT LIKE 'NG-%')";
  const matches = overdue ? OVERDUE_ORDER_SQL : '1 = 1';
  const kpiMatches = `(${matches}) AND (${nonLegacyCond})`;
  const kpiOverdue = `(${OVERDUE_ORDER_SQL}) AND (${nonLegacyCond})`;
  return `SELECT
    COUNT(*) AS matchedTableTotal,
    COALESCE(SUM(CASE WHEN ${nonLegacyCond} THEN 1 ELSE 0 END), 0) AS baseMatchCount,
    COALESCE(SUM(CASE WHEN ${kpiMatches} THEN 1 ELSE 0 END), 0) AS total,
    COALESCE(SUM(CASE WHEN ${kpiMatches} AND o.status <> 'cancelled'
      THEN o.total_amount ELSE 0 END), 0) AS totalAmount,
    COALESCE(SUM(CASE WHEN ${kpiMatches} AND o.status = 'pending' THEN 1 ELSE 0 END), 0) AS pendingCount,
    COALESCE(SUM(CASE WHEN ${kpiMatches} AND o.status = 'approved' THEN 1 ELSE 0 END), 0) AS approvedCount,
    COALESCE(SUM(CASE WHEN ${kpiMatches} AND o.status = 'completed' THEN 1 ELSE 0 END), 0) AS completedCount,
    COALESCE(SUM(CASE WHEN ${kpiOverdue} THEN 1 ELSE 0 END), 0) AS overdueCount,
    COALESCE(SUM(CASE WHEN ${kpiOverdue} AND ${HAS_PENDING_DELIVERY_SQL}
      THEN 1 ELSE 0 END), 0) AS pendingDeliveryOverdueCount,
    COALESCE(SUM(CASE WHEN ${kpiOverdue} AND ${HAS_RECEIVED_ALL_SQL}
      THEN 1 ELSE 0 END), 0) AS receivedButOpenOverdueCount,
    COALESCE(SUM(CASE WHEN (${nonLegacyCond}) AND ${EFFECTIVE_DELIVERY_DATE_SQL} IS NULL
      THEN 1 ELSE 0 END), 0) AS missingDeliveryDateCount,
    COALESCE(SUM(CASE WHEN (${nonLegacyCond}) AND ${OPEN_ORDER_SQL} AND ${EFFECTIVE_DELIVERY_DATE_SQL} IS NULL
      THEN 1 ELSE 0 END), 0) AS openMissingDeliveryDateCount
    ${fromSql}`;
}

function purchaseOrderSummaryColumnsSql() {
  return `o.id, o.order_no, o.order_date, o.supplier_id, o.contract_code,
    COALESCE(s.name, o.supplier_name) AS supplier_name, o.status, o.total_amount,
    ${EFFECTIVE_DELIVERY_DATE_SQL} AS effective_delivery_date,
    CASE WHEN ${OVERDUE_ORDER_SQL} THEN 1 ELSE 0 END AS is_overdue,
    (SELECT COUNT(*) FROM purchase_order_items poi
      WHERE poi.order_id = o.id) AS item_count,
    (SELECT COUNT(*) FROM purchase_order_items poi
      WHERE poi.order_id = o.id AND ${PENDING_DELIVERY_ITEM_SQL}) AS pending_delivery_item_count,
    (SELECT COUNT(*) FROM purchase_order_items poi
      WHERE poi.order_id = o.id AND ${INVALID_QUANTITY_ITEM_SQL}) AS invalid_quantity_item_count`;
}

function overdueDays(asOfDate, deliveryDate, isOverdue) {
  if (!deliveryDate) return null;
  if (!isOverdue) return 0;
  const dateOrdinal = (value) => {
    const [year, month, day] = value.split('-').map(Number);
    return Date.UTC(year, month - 1, day);
  };
  return Math.max(0, Math.round((dateOrdinal(asOfDate) - dateOrdinal(deliveryDate)) / 86400000));
}

function mapPurchaseOrderSummary(row, { asOfDate }) {
  const itemCount = Number(row.item_count) || 0;
  const pendingDeliveryItemCount = Number(row.pending_delivery_item_count) || 0;
  const invalidQuantityItemCount = Number(row.invalid_quantity_item_count) || 0;
  const expectedDeliveryDate = formatDate(row.effective_delivery_date);
  const isOverdue = Number(row.is_overdue) === 1;
  let fulfillmentStage = 'received_but_open';
  if (['completed', 'cancelled'].includes(row.status)) fulfillmentStage = row.status;
  else if (itemCount === 0) fulfillmentStage = 'no_items';
  else if (invalidQuantityItemCount > 0) fulfillmentStage = 'invalid_items';
  else if (pendingDeliveryItemCount > 0) fulfillmentStage = 'pending_delivery';
  return {
    id: row.id,
    orderNo: row.order_no ?? null,
    orderDate: formatDate(row.order_date),
    supplierId: row.supplier_id ?? null,
    supplierName: row.supplier_name ?? null,
    contractCode: row.contract_code ?? null,
    status: row.status ?? null,
    totalAmount: row.total_amount == null ? null : Number(row.total_amount),
    expectedDeliveryDate,
    isOverdue,
    overdueDays: overdueDays(asOfDate, expectedDeliveryDate, isOverdue),
    itemCount,
    pendingDeliveryItemCount,
    invalidQuantityItemCount,
    fulfillmentStage,
  };
}

function purchaseOrderOverdueSummary(statistics, query) {
  const unknownFulfillmentOverdueCount = Math.max(
    0,
    statistics.overdueCount -
      statistics.pendingDeliveryOverdueCount -
      statistics.receivedButOpenOverdueCount
  );
  return {
    asOfDate: query.asOfDate,
    filteredToOverdue: query.overdue,
    baseMatchCount: statistics.baseMatchCount,
    matchedCount: statistics.total,
    overdueCount: statistics.overdueCount,
    pendingDeliveryOverdueCount: statistics.pendingDeliveryOverdueCount,
    receivedButOpenOverdueCount: statistics.receivedButOpenOverdueCount,
    unknownFulfillmentOverdueCount,
    missingDeliveryDateCount: statistics.missingDeliveryDateCount,
    openMissingDeliveryDateCount: statistics.openMissingDeliveryDateCount,
    assessmentStatus:
      statistics.baseMatchCount === 0
        ? 'no_matching_orders'
        : statistics.openMissingDeliveryDateCount > 0
          ? 'missing_delivery_dates'
          : 'evaluated',
    criteria: '预计到货日期早于统计日期，且订单未完成、未取消；今天到货不算逾期。',
    deliveryDatePolicy: '以订单维护的预计交期为准；未设置时无法判断逾期。',
    statisticsScope: '逾期及缺交期统计覆盖原筛选条件内的全部订单，不限于当前页。',
  };
}

module.exports = {
  EFFECTIVE_DELIVERY_DATE_SQL,
  OVERDUE_ORDER_SQL,
  normalizePurchaseOrderQuery,
  purchaseOrderDeadlineStatisticsSql,
  purchaseOrderSummaryColumnsSql,
  mapPurchaseOrderSummary,
  purchaseOrderOverdueSummary,
};
