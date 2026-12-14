/**
 * salesStatsController.js
 * @description 销售统计控制器
 * @date 2025-08-27
 * @version 1.1.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');

const { SALES_STATUS_KEYS } = require('../../../constants/systemConstants');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const appCache = require('../../../utils/appCache');

const { getConnection } = require('./salesShared');

exports.getSalesStatistics = async (req, res) => {
  const cacheKey = `dashboard:sales_stats:v3:${req.user?.id || 'anon'}:${appCache.getRequestDataYear(req)}:${req.query?.startDate || ''}:${req.query?.endDate || ''}`;
  const cached = await appCache.get(cacheKey);
  if (cached) {
    return ResponseHandler.success(res, cached);
  }
  const connection = await getConnection();
  try {
    const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
    const orderDateRange = buildDateRangeSql(
      'so.created_at',
      req.query?.startDate,
      req.query?.endDate,
      { isDateTime: true }
    );
    const returnDateRange = buildDateRangeSql(
      'sr.created_at',
      req.query?.startDate,
      req.query?.endDate,
      { isDateTime: true }
    );
    const arDateRange = buildDateRangeSql(
      'invoice_date',
      req.query?.startDate,
      req.query?.endDate
    );
    const orderScope = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'sales_stats_order_owner_scope',
      accessMode: 'read',
    });
    const returnScope = await ScopeGuard.applyListScope(req, 'sales_return', {
      tableAlias: 'sr',
      ownerAlias: 'sales_stats_return_owner_scope',
      accessMode: 'read',
    });

    // 1. 获取销售订单总体统计
    const [orderStats] = await connection.query(
      `
      SELECT
        COUNT(*) as total_orders,
        COUNT(CASE WHEN so.status IN ('${SALES_STATUS_KEYS.DRAFT}', '${SALES_STATUS_KEYS.PENDING}', 'confirmed', 'in_production', 'in_procurement', 'shortage') THEN 1 END) as pending_orders,
        COUNT(CASE WHEN so.status IN ('${SALES_STATUS_KEYS.COMPLETED}', 'shipped', 'delivered') THEN 1 END) as completed_orders,
        COALESCE(SUM(so.total_amount), 0) as total_sales_amount,
        COALESCE(AVG(so.total_amount), 0) as avg_order_amount
      FROM sales_orders so
      ${orderScope.join}
      WHERE so.deleted_at IS NULL
        AND (so.order_no IS NULL OR so.order_no NOT LIKE 'NG-%')
        AND (so.status IS NULL OR so.status != 'cancelled') ${orderScope.where}${orderDateRange.sql}
    `,
      [...orderScope.params, ...orderDateRange.params]
    );

    // 2. 获取当月销售统计（左闭右开时间范围命中 idx_so_deleted_created_id 索引）
    const statsNow = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const monthStartStr = `${statsNow.getFullYear()}-${pad2(statsNow.getMonth() + 1)}-01`;
    const nextMonthDate = new Date(statsNow.getFullYear(), statsNow.getMonth() + 1, 1);
    const nextMonthStartStr = `${nextMonthDate.getFullYear()}-${pad2(nextMonthDate.getMonth() + 1)}-01`;

    const [monthlyStats] = await connection.query(
      `
      SELECT
        COUNT(*) as monthly_orders,
        COALESCE(SUM(so.total_amount), 0) as monthly_sales,
        COUNT(CASE WHEN so.status IN ('${SALES_STATUS_KEYS.COMPLETED}', 'shipped', 'delivered') THEN 1 END) as monthly_completed
      FROM sales_orders so
      ${orderScope.join}
      WHERE so.deleted_at IS NULL
        AND (so.order_no IS NULL OR so.order_no NOT LIKE 'NG-%')
        AND (so.status IS NULL OR so.status != 'cancelled')
        AND so.created_at >= ?
        AND so.created_at < ?
        ${orderScope.where}
    `,
      [monthStartStr, nextMonthStartStr, ...orderScope.params]
    );

    // 3. 获取销售退货统计（订单明细按 order_id + material_id 预聚合，消除多行同物料 JOIN 金额翻倍）
    const [returnStats] = await connection.query(
      `
      SELECT
        COUNT(DISTINCT sr.id) as returns_count,
        COUNT(DISTINCT CASE WHEN sr.status = ? THEN sr.id END) as completed_returns,
        COALESCE(SUM(
          CASE WHEN sr.status = ?
            THEN sri.quantity * COALESCE(soi.unit_price, m.price, 0)
            ELSE 0
          END
        ), 0) as returns_amount
      FROM sales_returns sr
      LEFT JOIN sales_return_items sri ON sri.return_id = sr.id
      LEFT JOIN (
        SELECT
          order_id,
          material_id,
          CASE
            WHEN SUM(quantity) > 0 THEN SUM(COALESCE(amount, quantity * unit_price)) / SUM(quantity)
            ELSE MAX(unit_price)
          END AS unit_price
        FROM sales_order_items
        GROUP BY order_id, material_id
      ) soi ON soi.order_id = sr.order_id AND soi.material_id = sri.product_id
      LEFT JOIN materials m ON m.id = sri.product_id
      ${returnScope.join}
      WHERE sr.deleted_at IS NULL ${returnScope.where}${returnDateRange.sql}
    `,
      [
        SALES_STATUS_KEYS.COMPLETED,
        SALES_STATUS_KEYS.COMPLETED,
        ...returnScope.params,
        ...returnDateRange.params,
      ]
    );

    // 4. 获取应收账款统计（汇总有效发票 paid_amount 与未结清 balance_amount，排除草稿及已取消发票）
    const [receivableStats] = await connection.query(
      `
      SELECT
        COALESCE(SUM(paid_amount), 0) as collected_amount,
        COALESCE(SUM(CASE WHEN status != '已付款' THEN balance_amount ELSE 0 END), 0) as pending_amount
      FROM ar_invoices
      WHERE status NOT IN ('已取消', '草稿')${arDateRange.sql}
    `,
      arDateRange.params
    );

    // 5. 获取Top5客户销售排名
    const [topCustomers] = await connection.query(
      `
      SELECT
        COALESCE(c.name, CONCAT('客户#', so.customer_id), '未知客户') as name,
        COALESCE(SUM(so.total_amount), 0) as sales,
        COUNT(*) as order_count
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      ${orderScope.join}
      WHERE so.deleted_at IS NULL
        AND (so.order_no IS NULL OR so.order_no NOT LIKE 'NG-%')
        AND (so.status IS NULL OR so.status != 'cancelled') ${orderScope.where}${orderDateRange.sql}
      GROUP BY so.customer_id, c.name
      HAVING sales > 0
      ORDER BY sales DESC
      LIMIT 5
    `,
      [...orderScope.params, ...orderDateRange.params]
    );

    // 6. 获取Top5产品销售排名（通过订单明细）
    const [topProducts] = await connection.query(
      `
      SELECT
        COALESCE(m.name, soi.product_code, '未知产品') as name,
        COALESCE(SUM(COALESCE(soi.amount, soi.quantity * soi.unit_price, 0)), 0) as sales
      FROM sales_order_items soi
      LEFT JOIN materials m ON soi.material_id = m.id
      INNER JOIN sales_orders so ON soi.order_id = so.id
      ${orderScope.join}
      WHERE so.deleted_at IS NULL
        AND (so.order_no IS NULL OR so.order_no NOT LIKE 'NG-%')
        AND (so.status IS NULL OR so.status != 'cancelled') ${orderScope.where}${orderDateRange.sql}
      GROUP BY soi.material_id, m.name, soi.product_code
      HAVING sales > 0
      ORDER BY sales DESC
      LIMIT 5
    `,
      [...orderScope.params, ...orderDateRange.params]
    );

    // 格式化返回数据
    const stats = orderStats[0] || {};
    const monthly = monthlyStats[0] || {};
    const returns = returnStats[0] || {};
    const receivables = receivableStats[0] || {};

    logger.info('[销售统计] 统计数据获取完成:', {
      total_orders: stats.total_orders,
      monthly_orders: monthly.monthly_orders,
      returns_count: returns.returns_count,
    });

    const payload = {
      // 订单统计
      total_orders: parseInt(stats.total_orders || 0),
      total_sales: parseFloat(stats.total_sales_amount || 0),
      pending_orders: parseInt(stats.pending_orders || 0),
      completed_orders: parseInt(stats.completed_orders || 0),

      // 当月统计
      monthly_sales: parseFloat(monthly.monthly_sales || 0),
      monthly_orders: parseInt(monthly.monthly_orders || 0),
      monthly_completed: parseInt(monthly.monthly_completed || 0),

      // 退货统计
      returns_count: parseInt(returns.returns_count || 0),
      returns_amount: parseFloat(returns.returns_amount || 0),

      // 应收账款统计
      collected_amount: parseFloat(receivables.collected_amount || 0),
      pending_amount: parseFloat(receivables.pending_amount || 0),

      // Top排名
      top_customers: topCustomers.map((item) => ({
        name: item.name || '未知客户',
        sales: parseFloat(item.sales || 0),
        order_count: parseInt(item.order_count || 0),
      })),
      top_products: topProducts.map((item) => ({
        name: item.name || '未知产品',
        sales: parseFloat(item.sales || 0),
      })),
    };
    await appCache.set(cacheKey, payload, 30);
    return ResponseHandler.success(res, payload);
  } catch (error) {
    logger.error('Error getting sales statistics:', error);
    ResponseHandler.error(res, 'Error getting sales statistics', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取销售趋势数据（最近12个月）

exports.getSalesTrend = async (req, res) => {
  const connection = await getConnection();
  try {
    const orderScope = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'sales_trend_order_owner_scope',
      accessMode: 'read',
    });

    // 获取最近12个月的数据
    const [trendData] = await connection.query(
      `
      SELECT
        DATE_FORMAT(so.created_at, '%Y-%m') as month,
        COUNT(*) as order_count,
        COALESCE(SUM(so.total_amount), 0) as sales_amount
      FROM sales_orders so
      ${orderScope.join}
      WHERE so.deleted_at IS NULL
        AND (so.order_no IS NULL OR so.order_no NOT LIKE 'NG-%')
        AND (so.status IS NULL OR so.status != 'cancelled')
        AND so.created_at >= DATE_SUB(NOW(), INTERVAL 12 MONTH)
        ${orderScope.where}
      GROUP BY DATE_FORMAT(so.created_at, '%Y-%m')
      ORDER BY month ASC
    `,
      orderScope.params
    );

    // 生成最近12个月的月份列表（使用本地年月格式，避免 UTC 转换在月初产生跨月偏移）
    const months = [];
    const now = new Date();
    for (let i = 11; i >= 0; i--) {
      const date = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const monthStr = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
      months.push(monthStr);
    }

    // 填充缺失月份的数据
    const trendResult = months.map((month) => {
      const found = trendData.find((item) => item.month === month);
      return {
        month: month,
        order_count: found ? parseInt(found.order_count) : 0,
        sales_amount: found ? parseFloat(found.sales_amount) : 0,
      };
    });

    return ResponseHandler.success(res, {
      trend_data: trendResult,
    });
  } catch (error) {
    logger.error('Error getting sales trend:', error);
    ResponseHandler.error(res, 'Error getting sales trend', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// Sales Outbound Controllers
