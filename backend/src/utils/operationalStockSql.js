'use strict';

/**
 * 判断错误是否为过账暂存表缺失（部分轻量单元测试仅建了库存余额/台账表）。
 * 仅在表不存在时降级，权限/字段/语法等真实故障必须继续抛出。
 */
function isMissingPostingTableError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.sqlMessage || error?.message || '');
  return (
    (code === 'ER_NO_SUCH_TABLE' || /no such table/i.test(message)) &&
    /(inventory_posting_lines|inventory_posting_documents)/i.test(message)
  );
}

/**
 * 判断错误是否为库存余额表缺失（部分轻量单元测试仅建了 inventory_ledger 表）。
 */
function isMissingBalanceTableError(error) {
  const code = String(error?.code || '').toUpperCase();
  const message = String(error?.sqlMessage || error?.message || '');
  return (
    (code === 'ER_NO_SUCH_TABLE' || /no such table/i.test(message)) &&
    /inventory_stock_balances/i.test(message)
  );
}

/**
 * 优先按“正式库存 + 待财务过账净变动”口径执行查询；
 * 若当前轻量沙箱环境未创建过账表，则自动回退到纯正式库存口径。
 */
async function executeWithOperationalFallback(executor, buildQuery, method = 'execute') {
  try {
    const { sql, params = [] } = buildQuery(true);
    return await executor[method](sql, params);
  } catch (error) {
    if (!isMissingPostingTableError(error)) {
      throw error;
    }
    const { sql, params = [] } = buildQuery(false);
    return await executor[method](sql, params);
  }
}

/**
 * 三级库存兼容执行器：
 * 1) 正式余额 + 待财务过账变动（生产环境实时业务口径）
 * 2) 纯正式余额（无过账暂存表的沙箱）
 * 3) 纯 inventory_ledger（仅建了台账表的极简 SQLite 单测）
 */
async function executeWithOperationalAndLedgerFallback(
  executor,
  buildOperationalQuery,
  buildLedgerFallbackQuery,
  method = 'execute'
) {
  try {
    return await executeWithOperationalFallback(executor, buildOperationalQuery, method);
  } catch (error) {
    if (!isMissingBalanceTableError(error) || typeof buildLedgerFallbackQuery !== 'function') {
      throw error;
    }
    const { sql, params = [] } = buildLedgerFallbackQuery();
    return await executor[method](sql, params);
  }
}

/**
 * 按 (material_id, location_id) 聚合业务可用库存子查询（正式余额 + 待财务过账变动）。
 * 业务层（库存列表、批号、出库校验、调拨、生产齐套、销售校验）统一复用此口径。
 */
function operationalLocationStockSubquery({
  includePending = true,
  withUpdatedAt = false,
  updatedAtAlias = 'last_updated',
  havingClause = '',
  balanceWhereSql = '',
  pendingWhereSql = '',
} = {}) {
  const updatedSelect = withUpdatedAt ? ', updated_at' : '';
  const updatedGroupSelect = withUpdatedAt ? `, MAX(updated_at) AS ${updatedAtAlias}` : '';
  const pendingSelect = includePending
    ? `
    UNION ALL
    SELECT l.material_id, l.location_id, l.signed_quantity AS quantity${withUpdatedAt ? ', COALESCE(l.updated_at, d.updated_at, l.created_at) AS updated_at' : ''}
    FROM inventory_posting_lines l
    JOIN inventory_posting_documents d ON d.id = l.posting_document_id
    WHERE d.finance_status = 'pending'
      AND d.posting_kind = 'movement'
      AND l.posted_quantity IS NULL${pendingWhereSql ? ` ${pendingWhereSql}` : ''}`
    : '';

  return `(
    SELECT material_id, location_id, COALESCE(SUM(quantity), 0) AS quantity${updatedGroupSelect}
    FROM (
      SELECT material_id, location_id, quantity${updatedSelect}
      FROM inventory_stock_balances
      WHERE batch_number <> '__LOCATION_LOCK__'${balanceWhereSql ? ` ${balanceWhereSql}` : ''}${pendingSelect}
    ) op_loc_movements
    GROUP BY material_id, location_id
    ${havingClause}
  )`;
}

/**
 * 按 material_id 聚合业务可用库存子查询（正式余额 + 待财务过账变动）。
 * respectMaterialLocation = true 时，与 InventoryService 一致：若物料指定了默认仓库，仅统计该仓库库存。
 */
function operationalMaterialStockSubquery({
  includePending = true,
  respectMaterialLocation = false,
  havingClause = '',
  balanceWhereSql = '',
  pendingWhereSql = '',
} = {}) {
  const locSubquery = operationalLocationStockSubquery({
    includePending,
    withUpdatedAt: false,
    balanceWhereSql,
    pendingWhereSql,
  });
  const locationJoinFilter = respectMaterialLocation
    ? `JOIN materials mat ON op_mat_loc.material_id = mat.id
       WHERE mat.location_id IS NULL OR op_mat_loc.location_id = mat.location_id`
    : '';

  return `(
    SELECT op_mat_loc.material_id, COALESCE(SUM(op_mat_loc.quantity), 0) AS quantity
    FROM ${locSubquery} op_mat_loc
    ${locationJoinFilter}
    GROUP BY op_mat_loc.material_id
    ${havingClause}
  )`;
}

/**
 * 生成包含正式流水与待财务过账业务流水的统一明细子查询。
 * 通过 is_pending / finance_status 标记区分是否已财务正式过账。
 */
function operationalLedgerUnionSubquery({ includePending = true } = {}) {
  if (!includePending) {
    return 'inventory_ledger';
  }
  return `(
    SELECT
      id,
      material_id,
      location_id,
      CONVERT(transaction_type USING utf8mb4) COLLATE utf8mb4_unicode_ci AS transaction_type,
      CONVERT(transaction_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS transaction_no,
      CONVERT(reference_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS reference_no,
      CONVERT(reference_type USING utf8mb4) COLLATE utf8mb4_unicode_ci AS reference_type,
      quantity,
      before_quantity,
      after_quantity,
      unit_id,
      CONVERT(batch_number USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_number,
      unit_cost,
      total_value,
      CONVERT(supplier_name USING utf8mb4) COLLATE utf8mb4_unicode_ci AS supplier_name,
      expiry_date,
      CONVERT(operator USING utf8mb4) COLLATE utf8mb4_unicode_ci AS operator,
      CONVERT(remark USING utf8mb4) COLLATE utf8mb4_unicode_ci AS remark,
      transaction_date,
      created_at,
      'approved' AS finance_status,
      'ledger' AS source_table
    FROM inventory_ledger
    UNION ALL
    SELECT
      -l.id AS id,
      l.material_id,
      l.location_id,
      CONVERT(l.transaction_type USING utf8mb4) COLLATE utf8mb4_unicode_ci AS transaction_type,
      CONVERT(l.reference_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS transaction_no,
      CONVERT(l.reference_no USING utf8mb4) COLLATE utf8mb4_unicode_ci AS reference_no,
      CONVERT(l.reference_type USING utf8mb4) COLLATE utf8mb4_unicode_ci AS reference_type,
      l.signed_quantity AS quantity,
      NULL AS before_quantity,
      NULL AS after_quantity,
      l.unit_id,
      CONVERT(l.batch_number USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_number,
      l.unit_cost,
      l.total_value,
      CONVERT(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.supplierName')), 'null') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS supplier_name,
      CAST(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.expiryDate')), 'null') AS DATE) AS expiry_date,
      CONVERT(l.operator USING utf8mb4) COLLATE utf8mb4_unicode_ci AS operator,
      CONVERT(
        CONCAT(
          COALESCE(
            NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.remark')), 'null'),
            NULLIF(d.remark, ''),
            ''
          ),
          CASE
            WHEN COALESCE(NULLIF(JSON_UNQUOTE(JSON_EXTRACT(l.payload_json, '$.remark')), 'null'), NULLIF(d.remark, ''), '') = ''
            THEN '[待财务过账]'
            ELSE ' [待财务过账]'
          END
        ) USING utf8mb4
      ) COLLATE utf8mb4_unicode_ci AS remark,
      COALESCE(l.transaction_date, d.transaction_date, DATE(l.created_at)) AS transaction_date,
      l.created_at,
      CONVERT(d.finance_status USING utf8mb4) COLLATE utf8mb4_unicode_ci AS finance_status,
      'pending_posting' AS source_table
    FROM inventory_posting_lines l
    JOIN inventory_posting_documents d ON d.id = l.posting_document_id
    WHERE d.finance_status = 'pending'
      AND d.posting_kind = 'movement'
      AND l.posted_quantity IS NULL
  )`;
}

module.exports = {
  isMissingPostingTableError,
  isMissingBalanceTableError,
  executeWithOperationalFallback,
  executeWithOperationalAndLedgerFallback,
  operationalLocationStockSubquery,
  operationalMaterialStockSubquery,
  operationalLedgerUnionSubquery,
};
