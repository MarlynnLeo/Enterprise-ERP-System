/**
 * 发货统计控制器
 * @description 处理销售订单产品发货状态统计相关的API请求
 * @author ERP系统开发团队
 * @date 2025-01-23
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { parsePagination } = require('../../../utils/safePagination');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
const {
  executeWithOperationalFallback,
  operationalMaterialStockSubquery,
} = require('../../../utils/operationalStockSql');

const { getConnection, pool } = require('../../../config/db');

// 按 (order_id, material_id) 精确汇总净已发货数量（出库扣减已完成退货）：
// 1. 不与未聚合的 sales_order_items 内连接，消除同订单同物料多行明细造成的 JOIN 翻倍；
// 2. related_orders 仅使用严格 JSON_CONTAINS 精确匹配订单ID，彻底消除 LIKE '%1%' 误匹配 10/11/21；
// 3. 扣减同一订单同一物料已完成的销售退货数量。
const SHIPPED_SUMMARY_SUBQUERY = `
  SELECT
    matched.order_id,
    matched.material_id,
    GREATEST(0, SUM(matched.quantity)) as shipped_quantity
  FROM (
    SELECT
      CASE
        WHEN COALESCE(sob.is_multi_order, 0) = 0 THEN sob.order_id
        WHEN sobi.source_order_id IS NOT NULL THEN sobi.source_order_id
        ELSE rel_ord.order_id
      END as order_id,
      sobi.product_id as material_id,
      sobi.quantity
    FROM sales_outbound_items sobi
    INNER JOIN sales_outbound sob ON sob.id = sobi.outbound_id
    LEFT JOIN (
      SELECT DISTINCT order_id, material_id
      FROM sales_order_items
    ) rel_ord
      ON sob.is_multi_order = 1
     AND sobi.source_order_id IS NULL
     AND rel_ord.material_id = sobi.product_id
     AND JSON_VALID(sob.related_orders)
     AND (
       JSON_CONTAINS(sob.related_orders, CAST(rel_ord.order_id AS JSON))
       OR JSON_CONTAINS(sob.related_orders, JSON_QUOTE(CAST(rel_ord.order_id AS CHAR)))
     )
    WHERE sob.deleted_at IS NULL
      AND sob.status IN ('completed', 'processing')
    UNION ALL
    SELECT
      sr.order_id,
      sri.product_id as material_id,
      -sri.quantity as quantity
    FROM sales_return_items sri
    INNER JOIN sales_returns sr ON sr.id = sri.return_id
    WHERE sr.deleted_at IS NULL
      AND sr.status = 'completed'
  ) matched
  WHERE matched.order_id IS NOT NULL
  GROUP BY matched.order_id, matched.material_id
`;

/**
 * 获取发货统计数据
 * @description 查询销售订单中产品的发货状态，包括已发货和未发货的产品明细
 */
exports.getDeliveryStats = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize = 20,
      search = '',
      status = '', // 发货状态筛选：all, shipped, unshipped, partial
      startDate = '',
      endDate = '',
      customerId = '',
      orderId = '',
    } = req.query;

    const pagination = parsePagination(page, pageSize, { defaultPageSize: 20, maxPageSize: 100 });

    const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'delivery_stats_order_owner_scope',
      accessMode: 'read',
    });

    // 构建查询条件
    let whereClause = '';
    const params = [];

    // 基础条件：只查询已确认的订单（包含生产中的订单）
    whereClause +=
      " AND so.deleted_at IS NULL AND so.status IN ('confirmed', 'processing', 'shipped', 'ready_to_ship', 'in_production', 'partial_shipped', 'completed')";

    // 搜索条件
    if (search) {
      whereClause += ` AND (
        so.order_no LIKE ? OR
        c.name LIKE ? OR
        m.code LIKE ? OR
        m.name LIKE ? OR
        so.contract_code LIKE ?
      )`;
      const searchParam = `%${search}%`;
      params.push(searchParam, searchParam, searchParam, searchParam, searchParam);
    }

    // 客户筛选
    if (customerId) {
      whereClause += ' AND so.customer_id = ?';
      params.push(customerId);
    }

    // 订单筛选
    if (orderId) {
      whereClause += ' AND so.id = ?';
      params.push(orderId);
    }

    // 日期范围筛选（支持单边与闭合区间，保持索引友好）
    const dateRange = buildDateRangeSql('so.created_at', startDate, endDate, { isDateTime: true });
    whereClause += dateRange.sql;
    params.push(...dateRange.params);

    whereClause += scopeClause.where;
    params.push(...scopeClause.params);

    // 主查询：按订单+物料聚合订购量再关联已发货汇总，避免同物料多行明细重复统计发货量（含待财务过账业务可用库存）
    const buildMainQuery = (includePending) => `
      SELECT
        so.id as order_id,
        so.order_no,
        so.created_at as order_date,
        so.delivery_date,
        so.status as order_status,
        so.contract_code,
        c.id as customer_id,
        c.name as customer_name,
        soi.order_item_id,
        soi.material_id,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        m.unit_id,
        u.name as unit_name,
        soi.ordered_quantity,
        soi.unit_price,
        soi.amount,
        COALESCE(shipped_summary.shipped_quantity, 0) as shipped_quantity,
        GREATEST(0, soi.ordered_quantity - COALESCE(shipped_summary.shipped_quantity, 0)) as unshipped_quantity,
        ROUND(COALESCE(inv.quantity, 0), 1) as stock_quantity,
        CASE
          WHEN COALESCE(shipped_summary.shipped_quantity, 0) = 0 THEN 'unshipped'
          WHEN COALESCE(shipped_summary.shipped_quantity, 0) >= soi.ordered_quantity THEN 'shipped'
          ELSE 'partial'
        END as delivery_status,
        CASE
          WHEN COALESCE(shipped_summary.shipped_quantity, 0) = 0 OR soi.ordered_quantity <= 0 THEN 0
          ELSE ROUND((COALESCE(shipped_summary.shipped_quantity, 0) / soi.ordered_quantity) * 100, 2)
        END as delivery_progress,
        CASE
          WHEN pending_outbound.outbound_count > 0 THEN 1
          ELSE 0
        END as has_pending_outbound
      FROM sales_orders so
      INNER JOIN customers c ON so.customer_id = c.id
      INNER JOIN (
        SELECT
          MIN(id) as order_item_id,
          order_id,
          material_id,
          SUM(quantity) as ordered_quantity,
          CASE WHEN SUM(quantity) > 0 THEN ROUND(SUM(amount) / SUM(quantity), 4) ELSE MAX(unit_price) END as unit_price,
          SUM(amount) as amount
        FROM sales_order_items
        GROUP BY order_id, material_id
      ) soi ON so.id = soi.order_id
      INNER JOIN materials m ON soi.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN ${operationalMaterialStockSubquery({
        includePending,
        respectMaterialLocation: true,
      })} inv ON m.id = inv.material_id
      LEFT JOIN (
        ${SHIPPED_SUMMARY_SUBQUERY}
      ) shipped_summary ON soi.order_id = shipped_summary.order_id
        AND soi.material_id = shipped_summary.material_id
      LEFT JOIN (
        SELECT
          COALESCE(sobi.source_order_id, sob.order_id) as order_id,
          sobi.product_id,
          COUNT(*) as outbound_count
        FROM sales_outbound sob
        INNER JOIN sales_outbound_items sobi ON sob.id = sobi.outbound_id
        WHERE sob.deleted_at IS NULL AND sob.status = 'draft'
        GROUP BY COALESCE(sobi.source_order_id, sob.order_id), sobi.product_id
      ) pending_outbound ON soi.order_id = pending_outbound.order_id
        AND soi.material_id = pending_outbound.product_id
      ${scopeClause.join}
      WHERE 1=1 ${whereClause}
    `;

    // 根据发货状态筛选
    let statusFilter = '';
    if (status === 'shipped') {
      statusFilter = ' HAVING delivery_status = "shipped"';
    } else if (status === 'unshipped') {
      statusFilter = ' HAVING delivery_status = "unshipped"';
    } else if (status === 'partial') {
      statusFilter = ' HAVING delivery_status = "partial"';
    }

    // 计算总数、分页明细与状态统计并行执行（走 pool 并发连接，并在无 status 筛选时跳过 countQuery 里的重聚合 JOIN）
    const lightweightCountSql = `
      SELECT COUNT(*) as total
      FROM sales_orders so
      INNER JOIN customers c ON so.customer_id = c.id
      INNER JOIN (
        SELECT order_id, material_id
        FROM sales_order_items
        GROUP BY order_id, material_id
      ) soi ON so.id = soi.order_id
      INNER JOIN materials m ON soi.material_id = m.id
      ${scopeClause.join}
      WHERE 1=1 ${whereClause}
    `;
    const buildCountQuery = (includePending) => ({
      sql: statusFilter
        ? `
          SELECT COUNT(*) as total
          FROM (
            ${buildMainQuery(includePending)}
            ${statusFilter}
          ) as count_table
        `
        : lightweightCountSql,
      params,
    });

    // 分页查询
    const buildDataQuery = (includePending) => ({
      sql: `
        ${buildMainQuery(includePending)}
        ${statusFilter}
        ORDER BY so.created_at DESC, so.order_no, m.code
        LIMIT ${pagination.limit} OFFSET ${pagination.offset}
      `,
      params,
    });

    // 统计各状态数量（仅依赖 shipped_summary，不需要关联 inv 与 pending_outbound）
    const statsQuery = `
      SELECT
        delivery_status,
        COUNT(*) as count
      FROM (
        SELECT
          CASE
            WHEN COALESCE(shipped_summary.shipped_quantity, 0) = 0 THEN 'unshipped'
            WHEN COALESCE(shipped_summary.shipped_quantity, 0) >= soi.ordered_quantity THEN 'shipped'
            ELSE 'partial'
          END as delivery_status
        FROM sales_orders so
        INNER JOIN customers c ON so.customer_id = c.id
        INNER JOIN (
          SELECT order_id, material_id, SUM(quantity) as ordered_quantity
          FROM sales_order_items
          GROUP BY order_id, material_id
        ) soi ON so.id = soi.order_id
        INNER JOIN materials m ON soi.material_id = m.id
        LEFT JOIN (
          ${SHIPPED_SUMMARY_SUBQUERY}
        ) shipped_summary ON soi.order_id = shipped_summary.order_id
          AND soi.material_id = shipped_summary.material_id
        ${scopeClause.join}
        WHERE 1=1 ${whereClause}
      ) as stats_table
      GROUP BY delivery_status
    `;

    const [[countResult], [results], [statsResult]] = await Promise.all([
      executeWithOperationalFallback(pool, buildCountQuery, 'query'),
      executeWithOperationalFallback(pool, buildDataQuery, 'query'),
      pool.query(statsQuery, params),
    ]);
    const total = countResult[0].total;

    const stats = {
      total: 0,
      shipped: 0,
      unshipped: 0,
      partial: 0,
    };

    statsResult.forEach((stat) => {
      stats[stat.delivery_status] = parseInt(stat.count);
      stats.total += parseInt(stat.count);
    });

    return ResponseHandler.paginated(
      res,
      results,
      total,
      pagination.page,
      pagination.pageSize,
      undefined,
      {
        items: results,
        stats,
      }
    );
  } catch (error) {
    logger.error('获取发货统计数据失败:', error);
    ResponseHandler.error(res, '获取发货统计数据失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取订单发货明细
 * @description 获取特定订单的详细发货记录
 */
exports.getOrderDeliveryDetails = async (req, res) => {
  let connection;

  try {
    const { orderId } = req.params;

    connection = await getConnection();

    // 查询订单基本信息
    const [orderInfo] = await connection.query(
      `
      SELECT
        so.id,
        so.order_no,
        so.created_at as order_date,
        so.delivery_date,
        so.status,
        so.contract_code,
        c.name as customer_name
      FROM sales_orders so
      INNER JOIN customers c ON so.customer_id = c.id
      WHERE so.id = ? AND so.deleted_at IS NULL
    `,
      [orderId]
    );

    if (orderInfo.length === 0) {
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'sales_order',
        orderId,
        '无权查看该销售订单发货明细',
        { accessMode: 'read' }
      ))
    ) {
      return;
    }

    const numericOrderId = Number(orderId);

    // 查询订单产品及发货明细（支持单订单出库与合并出库精确匹配）
    const [details] = await connection.query(
      `
      SELECT
        soi.id as order_item_id,
        soi.material_id,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        u.name as unit_name,
        soi.quantity as ordered_quantity,
        soi.unit_price,
        soi.amount,
        sob.id as outbound_id,
        sob.outbound_no,
        sob.delivery_date as shipped_date,
        sob.status as outbound_status,
        sobi.quantity as shipped_quantity
      FROM sales_order_items soi
      INNER JOIN materials m ON soi.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN sales_outbound_items sobi ON soi.material_id = sobi.product_id
      LEFT JOIN sales_outbound sob
        ON sob.id = sobi.outbound_id
       AND sob.deleted_at IS NULL
       AND (
         (COALESCE(sob.is_multi_order, 0) = 0 AND sob.order_id = soi.order_id)
         OR (sob.is_multi_order = 1 AND sobi.source_order_id = soi.order_id)
         OR (
           sob.is_multi_order = 1
           AND sobi.source_order_id IS NULL
           AND JSON_VALID(sob.related_orders)
           AND (
             JSON_CONTAINS(sob.related_orders, CAST(? AS JSON))
             OR JSON_CONTAINS(sob.related_orders, JSON_QUOTE(?))
           )
         )
       )
      WHERE soi.order_id = ?
        AND (sobi.id IS NULL OR sob.id IS NOT NULL)
      ORDER BY m.code, sob.created_at
    `,
      [String(numericOrderId), String(numericOrderId), orderId]
    );

    return ResponseHandler.success(res, {
      orderInfo: orderInfo[0],
      details: details,
    });
  } catch (error) {
    logger.error('获取订单发货明细失败:', error);
    ResponseHandler.error(res, '获取订单发货明细失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

/**
 * 获取发货统计概览
 * @description 获取发货统计的概览数据，用于仪表板显示
 */
exports.getDeliveryOverview = async (req, res) => {
  let connection;

  try {
    connection = await getConnection();

    const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'delivery_overview_order_owner_scope',
      accessMode: 'read',
    });

    // 获取总体统计（订购量与已发货量均按 order_id + material_id 预聚合，消除多行 JOIN 翻倍）
    const [overviewResult] = await connection.query(
      `
      SELECT
        COUNT(DISTINCT so.id) as total_orders,
        COUNT(soi.order_item_id) as total_items,
        SUM(CASE WHEN COALESCE(shipped_summary.shipped_quantity, 0) >= soi.ordered_quantity THEN 1 ELSE 0 END) as fully_shipped_items,
        SUM(CASE WHEN COALESCE(shipped_summary.shipped_quantity, 0) = 0 THEN 1 ELSE 0 END) as unshipped_items,
        SUM(CASE WHEN COALESCE(shipped_summary.shipped_quantity, 0) > 0 AND COALESCE(shipped_summary.shipped_quantity, 0) < soi.ordered_quantity THEN 1 ELSE 0 END) as partial_shipped_items
      FROM sales_orders so
      INNER JOIN (
        SELECT
          MIN(id) as order_item_id,
          order_id,
          material_id,
          SUM(quantity) as ordered_quantity
        FROM sales_order_items
        GROUP BY order_id, material_id
      ) soi ON so.id = soi.order_id
      LEFT JOIN (
        ${SHIPPED_SUMMARY_SUBQUERY}
      ) shipped_summary ON soi.order_id = shipped_summary.order_id
        AND soi.material_id = shipped_summary.material_id
      ${scopeClause.join}
      WHERE so.deleted_at IS NULL
        AND so.status IN ('confirmed', 'processing', 'shipped', 'ready_to_ship', 'in_production', 'partial_shipped', 'completed')
        ${scopeClause.where}
    `,
      scopeClause.params
    );

    ResponseHandler.success(res, overviewResult[0], '操作成功');
  } catch (error) {
    logger.error('获取发货统计概览失败:', error);
    ResponseHandler.error(res, '获取发货统计概览失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};
