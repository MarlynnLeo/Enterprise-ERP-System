/**
 * PendingPurchaseCoverageService
 * 统一「在途请购覆盖量」计算，供低库存预警 / 出库缺料自动请购去重共用。
 *
 * 未转订单及未实际过账的采购仍覆盖申请余量。completed 仅表示已转订单；
 * 按关联订单的实际采购入库、退货及冲销流水扣减已履行量，不以仓库状态或
 * 当前库存代替收货事实，避免历史已收完的请购永久阻止下一轮补货。
 */

const { logger } = require('../../utils/logger');
const Decimal = require('decimal.js').clone({ precision: 32 });
const BusinessError = require('../../utils/BusinessError');

/** 算作在途覆盖的请购状态 */
const COVERING_PR_STATUSES = ['draft', 'pending', 'submitted', 'approved', 'completed'];
const MAX_MATERIALS_PER_QUERY = 1000;

const invalidCoverage = () =>
  new BusinessError(
    '在途采购数量来源不完整，请核对请购、采购入库及退货过账',
    null,
    'PENDING_PURCHASE_INTEGRITY',
    409
  );

function quantity(value) {
  try {
    if (!['number', 'string'].includes(typeof value) || String(value).trim() === '')
      throw invalidCoverage();
    const amount = new Decimal(value);
    if (!amount.isFinite() || amount.isNegative()) throw invalidCoverage();
    return amount;
  } catch {
    throw invalidCoverage();
  }
}

const sourceKey = (row) => `${row.requisition_id}:${row.material_id}`;
const orderKey = (row) => `${row.order_id}:${row.material_id}`;
const hasFutureOrder = (row) =>
  row.order_deleted_at == null && !['cancelled', 'rejected'].includes(row.order_status);

function requestedMaterialsSQL(materialIds) {
  return `SELECT DISTINCT pri.requisition_id, pri.material_id
    FROM purchase_requisition_items pri
    JOIN purchase_requisitions pr ON pr.id = pri.requisition_id
    WHERE pr.deleted_at IS NULL
      AND pr.status IN (${COVERING_PR_STATUSES.map(() => '?').join(',')})
      AND pri.material_id IN (${materialIds.map(() => '?').join(',')})`;
}

async function readOrderQuantities(connection, materialIds) {
  const [rows] = await runQuery(
    connection,
    `
    WITH requested_materials AS (${requestedMaterialsSQL(materialIds)})
    SELECT po.id AS order_id, po.requisition_id, po.status AS order_status,
           po.deleted_at AS order_deleted_at, poi.material_id,
           SUM(poi.quantity) AS ordered_quantity,
           MAX(CASE WHEN poi.quantity IS NULL OR poi.quantity < 0 THEN 1 ELSE 0 END) AS invalid_quantity
    FROM purchase_order_items poi
    JOIN purchase_orders po ON po.id = poi.order_id
    JOIN requested_materials requested ON requested.requisition_id = po.requisition_id
      AND requested.material_id = poi.material_id
    WHERE poi.material_id IN (${materialIds.map(() => '?').join(',')})
    GROUP BY po.id, po.requisition_id, po.status, po.deleted_at, poi.material_id
  `,
    [...COVERING_PR_STATUSES, ...materialIds, ...materialIds]
  );
  const orders = new Map();
  for (const row of rows) {
    const active = hasFutureOrder(row);
    if (active && Number(row.invalid_quantity)) throw invalidCoverage();
    orders.set(orderKey(row), {
      ...row,
      ordered: active ? quantity(row.ordered_quantity) : new Decimal(0),
      posted: new Decimal(0),
    });
  }
  return orders;
}

async function readPostedPurchaseQuantities(connection, materialIds) {
  const materialPlaceholders = materialIds.map(() => '?').join(',');
  // inventory_ledger is written only for actual stock movements. A completed
  // receipt awaiting finance has no such rows. Legacy ledger source IDs/numbers
  // remain valid evidence; a later outbound consumption is not another receipt.
  const [rows] = await runQuery(
    connection,
    `
    WITH requested_materials AS (${requestedMaterialsSQL(materialIds)}), reversals AS (
      SELECT reversal_of_ledger_id, SUM(quantity) AS quantity
      FROM inventory_ledger
      WHERE reversal_of_ledger_id IS NOT NULL
        AND material_id IN (${materialPlaceholders})
      GROUP BY reversal_of_ledger_id
    ), posted_sources AS (
      SELECT po.id AS order_id, po.requisition_id, po.status AS order_status,
             po.deleted_at AS order_deleted_at, il.material_id,
             il.quantity + COALESCE(rev.quantity, 0) AS quantity, 1 AS direction,
             CASE WHEN il.quantity IS NULL OR (
               il.purchase_order_id IS NOT NULL AND receipt.order_id IS NOT NULL
               AND il.purchase_order_id <> receipt.order_id
             ) THEN 1 ELSE 0 END AS source_mismatch
      FROM inventory_ledger il
      LEFT JOIN purchase_receipts receipt ON (
        il.receipt_id = receipt.id OR (
          il.receipt_id IS NULL AND receipt.receipt_no = COALESCE(
            NULLIF(il.receipt_no, ''),
            CASE WHEN il.reference_type IN ('purchase_receipt', 'inbound', 'purchase_inbound', 'batch_create')
                 THEN il.reference_no ELSE NULL END
          )
        )
      )
      JOIN purchase_orders po ON po.id = COALESCE(il.purchase_order_id, receipt.order_id)
      JOIN requested_materials requested ON requested.requisition_id = po.requisition_id
        AND requested.material_id = il.material_id
      LEFT JOIN reversals rev ON rev.reversal_of_ledger_id = il.id
      WHERE il.transaction_type = 'purchase_inbound' AND il.reversal_of_ledger_id IS NULL
        AND il.material_id IN (${materialPlaceholders})
      UNION ALL
      SELECT po.id AS order_id, po.requisition_id, po.status AS order_status,
             po.deleted_at AS order_deleted_at, il.material_id,
             il.quantity + COALESCE(rev.quantity, 0) AS quantity, -1 AS direction,
             CASE WHEN il.quantity IS NULL OR (
               il.receipt_id IS NOT NULL AND il.receipt_id <> receipt.id
             ) OR (
               il.purchase_order_id IS NOT NULL AND il.purchase_order_id <> po.id
             ) THEN 1 ELSE 0 END AS source_mismatch
      FROM inventory_ledger il
      JOIN purchase_returns returned ON returned.return_no = il.reference_no
        AND il.reference_type = 'purchase_return'
      JOIN purchase_receipts receipt ON receipt.id = returned.receipt_id
      JOIN purchase_orders po ON po.id = receipt.order_id
      JOIN requested_materials requested ON requested.requisition_id = po.requisition_id
        AND requested.material_id = il.material_id
      LEFT JOIN reversals rev ON rev.reversal_of_ledger_id = il.id
      WHERE il.transaction_type = 'purchase_return' AND il.reversal_of_ledger_id IS NULL
        AND il.material_id IN (${materialPlaceholders})
    )
    SELECT order_id, requisition_id, order_status, order_deleted_at, material_id,
           SUM(quantity) AS posted_quantity,
           MAX(source_mismatch) AS source_mismatch,
           MAX(CASE WHEN direction * quantity < 0 THEN 1 ELSE 0 END) AS invalid_direction
    FROM posted_sources
    GROUP BY order_id, requisition_id, order_status, order_deleted_at, material_id
  `,
    [...COVERING_PR_STATUSES, ...materialIds, ...materialIds, ...materialIds, ...materialIds]
  );
  const posted = new Map();
  for (const row of rows) {
    if (Number(row.source_mismatch) || Number(row.invalid_direction)) throw invalidCoverage();
    posted.set(orderKey(row), { ...row, posted: quantity(row.posted_quantity) });
  }
  return posted;
}

/**
 * 兼容 mysql2 connection.execute 与 knex.raw
 */
async function runQuery(connection, sql, params = []) {
  if (!connection) throw new Error('connection required');
  if (typeof connection.execute === 'function') {
    return connection.execute(sql, params);
  }
  if (typeof connection.raw === 'function') {
    const result = await connection.raw(sql, params);
    // knex mysql: [rows, fields]
    return Array.isArray(result) ? result : [result];
  }
  if (typeof connection.query === 'function') {
    return connection.query(sql, params);
  }
  throw new Error('unsupported connection type');
}

/**
 * @param {import('mysql2/promise').PoolConnection|import('mysql2/promise').Pool|import('knex').Knex} connection
 * @param {number[]} materialIds
 * @returns {Promise<Map<number, number>>} materialId → pendingQty
 */
async function getPendingRequisitionQtyByMaterial(connection, materialIds = []) {
  const map = new Map();
  const ids = [
    ...new Set(
      (materialIds || []).map((id) => Number(id)).filter((id) => Number.isSafeInteger(id) && id > 0)
    ),
  ];
  if (!ids.length) return map;
  if (ids.length > MAX_MATERIALS_PER_QUERY) {
    // The number of historical PRs must not become a prepared-statement bind
    // count. Bound material batches also keep full-stock scans below MySQL's
    // 65,535 parameter limit; each material belongs to exactly one batch.
    for (let offset = 0; offset < ids.length; offset += MAX_MATERIALS_PER_QUERY) {
      const partial = await getPendingRequisitionQtyByMaterial(
        connection,
        ids.slice(offset, offset + MAX_MATERIALS_PER_QUERY)
      );
      for (const [materialId, remaining] of partial) map.set(materialId, remaining);
    }
    return map;
  }

  const placeholders = ids.map(() => '?').join(',');
  const statusPlaceholders = COVERING_PR_STATUSES.map(() => '?').join(',');

  try {
    const [rows] = await runQuery(
      connection,
      `SELECT pri.requisition_id, pri.material_id, SUM(pri.quantity) AS required_quantity,
              MAX(CASE WHEN pri.quantity IS NULL OR pri.quantity < 0 THEN 1 ELSE 0 END) AS invalid_quantity
       FROM purchase_requisition_items pri
       INNER JOIN purchase_requisitions pr ON pr.id = pri.requisition_id
       WHERE pr.deleted_at IS NULL
         AND pr.status IN (${statusPlaceholders})
         AND pri.material_id IN (${placeholders})
       GROUP BY pri.requisition_id, pri.material_id`,
      [...COVERING_PR_STATUSES, ...ids]
    );
    if (!rows.length) return map;
    if (
      rows.some(
        (row) =>
          !Number.isSafeInteger(Number(row.requisition_id)) || Number(row.requisition_id) <= 0
      )
    )
      throw invalidCoverage();
    const requests = rows.map((row) => {
      if (Number(row.invalid_quantity)) throw invalidCoverage();
      return { ...row, required: quantity(row.required_quantity) };
    });
    const orders = await readOrderQuantities(connection, ids);
    const posted = await readPostedPurchaseQuantities(connection, ids);
    for (const [key, source] of posted) {
      const order = orders.get(key);
      if (order && sourceKey(order) !== sourceKey(source)) throw invalidCoverage();
      orders.set(key, { ...source, ordered: order?.ordered || new Decimal(0) });
    }
    const allocations = new Map();
    for (const order of orders.values()) {
      const key = sourceKey(order);
      const allocation = allocations.get(key) || {
        assigned: new Decimal(0),
        pending: new Decimal(0),
      };
      const active = hasFutureOrder(order);
      // Open orders cover their true remaining quantity even if a historical
      // requisition was edited or over-converted. Cancelled/deleted orders have
      // no future deliveries; only their immutable net received stock fulfils PR.
      allocation.assigned = allocation.assigned.plus(
        active ? Decimal.max(order.ordered, order.posted) : order.posted
      );
      if (active)
        allocation.pending = allocation.pending.plus(
          Decimal.max(0, order.ordered.minus(order.posted))
        );
      allocations.set(key, allocation);
    }
    const pending = new Map();
    for (const row of requests) {
      const materialId = Number(row.material_id);
      const allocation = allocations.get(sourceKey(row));
      const remaining = Decimal.max(0, row.required.minus(allocation?.assigned || 0)).plus(
        allocation?.pending || 0
      );
      pending.set(materialId, (pending.get(materialId) || new Decimal(0)).plus(remaining));
    }
    for (const [materialId, remaining] of pending) map.set(materialId, remaining.toNumber());
  } catch (e) {
    logger.warn('[PendingPurchaseCoverage] 汇总请购覆盖失败:', e.message);
    // A failed lookup is not evidence that the material has no pending
    // requisition. Callers must stop before generating another purchase.
    throw e;
  }

  return map;
}

/**
 * 对缺口列表做精确覆盖扣减
 * @param {Array<{material_id:number, shortage_quantity:number}>} items
 * @param {Map<number, number>} pendingMap
 * @returns {{ covered: Array, uncovered: Array }}
 */
function splitByCoverage(items, pendingMap) {
  const covered = [];
  const uncovered = [];
  for (const item of items || []) {
    const mid = Number(item.material_id);
    const shortage = Number(item.shortage_quantity) || 0;
    const pending = pendingMap.get(mid) || 0;
    if (pending >= shortage) {
      covered.push({ ...item, pending_quantity: pending, adjusted_shortage: 0 });
    } else {
      const adjusted = Math.max(0, shortage - pending);
      uncovered.push({
        ...item,
        pending_quantity: pending,
        shortage_quantity: adjusted,
        original_shortage: shortage,
        adjusted_shortage: adjusted,
      });
    }
  }
  return { covered, uncovered };
}

module.exports = {
  COVERING_PR_STATUSES,
  getPendingRequisitionQtyByMaterial,
  splitByCoverage,
};
