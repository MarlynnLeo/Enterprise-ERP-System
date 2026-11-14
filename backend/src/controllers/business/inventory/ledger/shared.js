const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const db = require('../../../../config/db');
const InventoryService = require('../../../../services/InventoryService');

// 统一库存查询子查询（基于 inventory_ledger 单表架构聚合计算当前库存）
const STOCK_SUBQUERY = `(SELECT material_id, location_id, COALESCE(SUM(quantity), 0) as quantity, MAX(created_at) as updated_at FROM inventory_ledger GROUP BY material_id, location_id)`;

// DRY: 两处引用相同子查询，统一使用 STOCK_SUBQUERY
const SIMPLE_STOCK_SUBQUERY = STOCK_SUBQUERY;

async function appendLedgerLocationScope() {
  return undefined;
}

// 引入库存一致性校验服务

// 引入成本凭证服务（用于生成领料凭证）

// 引入重构后的入库处理服务

// 引入状态映射工具和状态常量

/**
 * 获取物料的批次号（FIFO原则）
 * @param {object} connection - 数据库连接
 * @param {number} materialId - 物料ID
 * @param {number} locationId - 库位ID（可选）
 * @param {string} fallbackBatchNo - 调用方显式传入的候选批次号
 * @returns {Promise<string>} 批次号
 */

const _insertInventoryLedgerLocal = async (
  connection,
  {
    material_id,
    location_id,
    transaction_type,
    quantity,
    unit_id,
    batch_number = null, // 🔥 新增批次号参数
    reference_no,
    reference_type,
    operator,
    remark = null, // 是否校验库存充足性
    allowNegativeStock = false, // 默认不允许负库存，特殊场景必须由调用方显式开启
    issue_reason = null,
    is_excess = 0,
    bom_required_qty = null,
    total_issued_qty = null,
    transaction_date = null,
    transactionDate = null,
    unit_cost = null,
    idempotency_key = null,
    idempotencyKey = null,
    business_approved_by_id = null,
    businessApprovedById = null,
    business_approved_by = null,
    businessApprovedBy = null,
    sourceLineKey = null,
  }
) => {
  try {
    const refNo = reference_no || 'SYSTEM';
    const refType = reference_type || 'SYSTEM';
    const batchKey = batch_number || 'NOBATCH';
    const params = {
      materialId: material_id,
      locationId: location_id,
      quantity,
      transactionType: transaction_type,
      referenceNo: refNo,
      referenceType: refType,
      operator: operator || null,
      remark: remark || '',
      unitId: unit_id,
      batchNumber: batch_number,
      issue_reason,
      is_excess,
      bom_required_qty,
      total_issued_qty,
      allowNegativeStock,
      transactionDate: transactionDate || transaction_date,
      unitCost: unit_cost,
      businessApprovedById: businessApprovedById || business_approved_by_id,
      businessApprovedBy: businessApprovedBy || business_approved_by || operator,
      sourceLineKey,
      idempotencyKey:
        idempotencyKey ||
        idempotency_key ||
        `${transaction_type}:${refNo}:${material_id}:${location_id}:${batchKey}:${quantity}`,
    };

    return await InventoryService.updateStock(params, connection);
  } catch (error) {
    logger.error('插入库存事务记录失败:', error);
    throw error;
  }
};

// 获取库存列表 - 单表架构版本(支持排序和高级筛选)

const _getStockStatistics = async (req, res) => {
  try {
    const ledgerScope = '';
    const ledgerScopeNoAlias = '';
    const materialScope = '';
    const connection = await db.pool.getConnection();
    try {
      // 并行执行四组查询：基础统计、金额总计、分类金额 Top5、仓库金额
      const [statsResult, valueResult, categoryValueResult, locationValueResult] =
        await Promise.all([
          // 1. 原有基础数量统计
          connection.execute(`
          SELECT
            (SELECT COUNT(id) FROM materials m WHERE 1 = 1${materialScope}) as total_items,
            (SELECT COUNT(DISTINCT location_id) FROM inventory_ledger WHERE 1 = 1${ledgerScopeNoAlias}) as total_locations,
            SUM(CASE WHEN max_qty < safety_stock OR max_qty IS NULL THEN 1 ELSE 0 END) as low_stock,
            SUM(CASE WHEN max_qty IS NULL OR max_qty <= 0 THEN 1 ELSE 0 END) as out_of_stock
          FROM (
            SELECT m.id, MAX(s.quantity) as max_qty, m.safety_stock
            FROM materials m
            LEFT JOIN (
              SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
              FROM inventory_ledger il
              JOIN materials mat ON il.material_id = mat.id
              WHERE (mat.location_id IS NULL OR il.location_id = mat.location_id)${ledgerScope}
              GROUP BY il.material_id, il.location_id
            ) s ON m.id = s.material_id
            WHERE 1 = 1${materialScope}
            GROUP BY m.id, m.safety_stock
          ) AS stock_summary
        `),
          // 2. 库存总金额
          connection.execute(`
          SELECT
            COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as totalValue
          FROM (
            SELECT il.material_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            JOIN materials mat ON il.material_id = mat.id
            WHERE (mat.location_id IS NULL OR il.location_id = mat.location_id)${ledgerScope}
            GROUP BY il.material_id
            HAVING SUM(il.quantity) > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
        `),
          // 3. 按分类汇总金额 Top 5
          connection.execute(`
          SELECT
            COALESCE(c.name, '未分类') as category_name,
            COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as total_value,
            COUNT(DISTINCT current_stock.material_id) as item_count
          FROM (
            SELECT il.material_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            JOIN materials mat ON il.material_id = mat.id
            WHERE (mat.location_id IS NULL OR il.location_id = mat.location_id)${ledgerScope}
            GROUP BY il.material_id
            HAVING SUM(il.quantity) > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
          LEFT JOIN categories c ON m.category_id = c.id
          GROUP BY c.id, c.name
          ORDER BY total_value DESC
          LIMIT 5
        `),
          // 4. 按仓库汇总金额
          connection.execute(`
          SELECT
            COALESCE(l.name, '未分配库位') as location_name,
            COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as total_value,
            COUNT(DISTINCT current_stock.material_id) as item_count
          FROM (
            SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            WHERE 1 = 1${ledgerScope}
            GROUP BY il.material_id, il.location_id
            HAVING SUM(il.quantity) > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
          LEFT JOIN locations l ON current_stock.location_id = l.id
          GROUP BY current_stock.location_id, l.name
          ORDER BY total_value DESC
        `),
        ]);

      const statistics = {
        totalItems: statsResult[0][0].total_items || 0,
        totalLocations: statsResult[0][0].total_locations || 0,
        lowStock: statsResult[0][0].low_stock || 0,
        outOfStock: statsResult[0][0].out_of_stock || 0,
        // 金额统计
        totalValue: parseFloat(valueResult[0][0].totalValue) || 0,
        totalValueByCategory: categoryValueResult[0].map((row) => ({
          name: row.category_name,
          value: parseFloat(row.total_value) || 0,
          itemCount: parseInt(row.item_count) || 0,
        })),
        totalValueByLocation: locationValueResult[0].map((row) => ({
          name: row.location_name,
          value: parseFloat(row.total_value) || 0,
          itemCount: parseInt(row.item_count) || 0,
        })),
      };

      ResponseHandler.success(res, statistics, '获取库存统计成功');
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('获取库存统计数据失败:', error);
    ResponseHandler.error(res, '获取库存统计数据失败', 'SERVER_ERROR', 500, error);
  }
};

const buildEmptyPeriodInventory = () => ({
  beginningQuantity: 0,
  beginningValue: 0,
  inboundQuantity: 0,
  inboundValue: 0,
  outboundQuantity: 0,
  outboundValue: 0,
  endingQuantity: 0,
  endingValue: 0,
  turnoverRate: 0,
  turnoverDays: 0,
});

const getDefaultPeriodDates = (startDate, endDate) => {
  const now = new Date();
  return {
    startDate:
      startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`,
    endDate:
      endDate ||
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`,
  };
};

const calculatePeriodInventoryBatch = async (
  connection,
  materialIds,
  startDate,
  endDate,
  locationId = ''
) => {
  const ids = [...new Set((materialIds || []).map((id) => parseInt(id, 10)).filter(Boolean))];
  const periodMap = new Map();

  ids.forEach((id) => periodMap.set(String(id), buildEmptyPeriodInventory()));
  if (ids.length === 0) return periodMap;

  const { startDate: defaultStartDate, endDate: defaultEndDate } = getDefaultPeriodDates(
    startDate,
    endDate
  );
  const locationCondition = locationId ? 'AND il.location_id = ?' : '';
  const locationParams = locationId ? [locationId] : [];

  const [beginningRows] = await connection.query(
    `
      SELECT material_id, quantity, value
      FROM (
        SELECT
          il.material_id,
          COALESCE(il.after_quantity, 0) as quantity,
          COALESCE(il.after_quantity * COALESCE(m.cost_price, 0), 0) as value,
          ROW_NUMBER() OVER (PARTITION BY il.material_id ORDER BY COALESCE(il.transaction_date, DATE(il.created_at)) DESC, il.id DESC) as row_num
        FROM inventory_ledger il
        LEFT JOIN materials m ON il.material_id = m.id
        WHERE il.material_id IN (?)
          AND COALESCE(il.transaction_date, DATE(il.created_at)) < ?
          ${locationCondition}
      ) latest_stock
      WHERE row_num = 1
    `,
    [ids, defaultStartDate, ...locationParams]
  );

  beginningRows.forEach((row) => {
    periodMap.set(String(row.material_id), {
      ...periodMap.get(String(row.material_id)),
      beginningQuantity: parseFloat(row.quantity) || 0,
      beginningValue: parseFloat(row.value) || 0,
    });
  });

  const [movementRows] = await connection.query(
    `
      SELECT
        il.material_id,
        COALESCE(SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END), 0) as inboundQuantity,
        COALESCE(SUM(CASE WHEN il.quantity > 0 THEN COALESCE(NULLIF(il.total_value, 0), il.quantity * COALESCE(NULLIF(il.unit_cost, 0), m.cost_price, 0)) ELSE 0 END), 0) as inboundValue,
        COALESCE(SUM(CASE WHEN il.quantity < 0 THEN ABS(il.quantity) ELSE 0 END), 0) as outboundQuantity,
        COALESCE(SUM(CASE WHEN il.quantity < 0 THEN COALESCE(NULLIF(il.total_value, 0), ABS(il.quantity) * COALESCE(NULLIF(il.unit_cost, 0), m.cost_price, 0)) ELSE 0 END), 0) as outboundValue
      FROM inventory_ledger il
      LEFT JOIN materials m ON il.material_id = m.id
      WHERE il.material_id IN (?)
        AND COALESCE(il.transaction_date, DATE(il.created_at)) >= ?
        AND COALESCE(il.transaction_date, DATE(il.created_at)) <= ?
        ${locationCondition}
      GROUP BY il.material_id
    `,
    [ids, defaultStartDate, defaultEndDate, ...locationParams]
  );

  movementRows.forEach((row) => {
    const current = periodMap.get(String(row.material_id)) || buildEmptyPeriodInventory();
    const inboundQuantity = parseFloat(row.inboundQuantity) || 0;
    const inboundValue = parseFloat(row.inboundValue) || 0;
    const outboundQuantity = parseFloat(row.outboundQuantity) || 0;
    const outboundValue = parseFloat(row.outboundValue) || 0;
    const endingQuantity = current.beginningQuantity + inboundQuantity - outboundQuantity;
    const endingValue = current.beginningValue + inboundValue - outboundValue;
    const avgInventory = (current.beginningValue + endingValue) / 2;
    const turnoverRate = avgInventory > 0 ? outboundValue / avgInventory : 0;
    const turnoverDays = turnoverRate > 0 ? 365 / turnoverRate : 0;

    periodMap.set(String(row.material_id), {
      beginningQuantity: current.beginningQuantity,
      beginningValue: current.beginningValue,
      inboundQuantity,
      inboundValue,
      outboundQuantity,
      outboundValue,
      endingQuantity,
      endingValue,
      turnoverRate: parseFloat(turnoverRate.toFixed(2)),
      turnoverDays: parseFloat(turnoverDays.toFixed(1)),
    });
  });

  return periodMap;
};

// 计算期间统计数据
const calculatePeriodStatistics = (items = []) => {
  const sum = (field) => items.reduce((total, item) => total + (parseFloat(item[field]) || 0), 0);

  const totalItems = items.length;
  const totalBeginningValue = sum('beginningValue');
  const totalInboundValue = sum('inboundValue');
  const totalOutboundValue = sum('outboundValue');
  const totalEndingQuantity = sum('endingQuantity');
  const totalEndingValue = sum('endingValue');
  const turnoverRateTotal = sum('turnoverRate');

  return {
    totalItems,
    totalBeginningQuantity: sum('beginningQuantity'),
    totalBeginningValue,
    totalInboundQuantity: sum('inboundQuantity'),
    totalInboundValue,
    totalOutboundQuantity: sum('outboundQuantity'),
    totalOutboundValue,
    totalEndingQuantity,
    totalEndingValue,
    avgTurnoverRate: totalItems > 0 ? parseFloat((turnoverRateTotal / totalItems).toFixed(2)) : 0,
  };
};

module.exports = {
  STOCK_SUBQUERY,
  SIMPLE_STOCK_SUBQUERY,
  appendLedgerLocationScope,
  _insertInventoryLedgerLocal,
  _getStockStatistics,
  buildEmptyPeriodInventory,
  getDefaultPeriodDates,
  calculatePeriodInventoryBatch,
  calculatePeriodStatistics,
};
