const db = require('../../../config/db');
const { logger } = require('../../../utils/logger');
const { ResponseHandler } = require('../../../utils/responseHandler');
const appCache = require('../../../utils/appCache');
const {
  executeWithOperationalFallback,
  operationalMaterialStockSubquery,
} = require('../../../utils/operationalStockSql');

const getDashboardSummary = async (req, res) => {
  try {
    const cacheKey = `dashboard:inv_summary:v2:${appCache.getRequestDataYear(req)}`;
    const cachedSummary = await appCache.get(cacheKey);
    if (cachedSummary) {
      return ResponseHandler.success(res, cachedSummary);
    }
    const stockLedgerFilter = { sql: '', params: [] };

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, '0');
    const monthStart = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-01`;
    const nextMonth = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    const nextMonthStart = `${nextMonth.getFullYear()}-${pad2(nextMonth.getMonth() + 1)}-01`;
    const twelveMonthsAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    const twelveMonthsAgoDate = `${twelveMonthsAgo.getFullYear()}-${pad2(twelveMonthsAgo.getMonth() + 1)}-${pad2(twelveMonthsAgo.getDate())}`;

    // 1. 获取基础统计数据(总库存种类和总金额 — 含待财务过账业务可用库存)
    const buildStockQuery = (includePending) => ({
      sql: `
        SELECT
          COUNT(DISTINCT current_stock.material_id) as totalItems,
          COALESCE(SUM(current_stock.quantity * COALESCE(m.cost_price, 0)), 0) as totalValue
        FROM ${operationalMaterialStockSubquery({
          includePending,
          respectMaterialLocation: false,
          havingClause: 'HAVING SUM(op_mat_loc.quantity) > 0',
        })} current_stock
        LEFT JOIN materials m ON current_stock.material_id = m.id
      `,
      params: stockLedgerFilter.params,
    });

    // 2. 本月入库与出库单据数、物料数量（基于真实入库单与出库单表，可走日期索引）
    const thisMonthInboundQuery = `
      SELECT
        COUNT(DISTINCT ii.id) as inbound_count,
        COALESCE(SUM(iii.quantity), 0) as inbound_items_qty
      FROM inventory_inbound ii
      LEFT JOIN inventory_inbound_items iii ON ii.id = iii.inbound_id
      WHERE (
        (ii.inbound_date >= ? AND ii.inbound_date < ?)
        OR (ii.inbound_date IS NULL AND ii.created_at >= ? AND ii.created_at < ?)
      )
        AND (ii.status IS NULL OR ii.status != 'cancelled')
    `;

    const thisMonthOutboundQuery = `
      SELECT
        COUNT(DISTINCT io.id) as outbound_count,
        COALESCE(SUM(ioi.quantity), 0) as outbound_items_qty
      FROM inventory_outbound io
      LEFT JOIN inventory_outbound_items ioi ON io.id = ioi.outbound_id
      WHERE (
        (io.outbound_date >= ? AND io.outbound_date < ?)
        OR (io.outbound_date IS NULL AND io.created_at >= ? AND io.created_at < ?)
      )
        AND (io.status IS NULL OR io.status != 'cancelled')
    `;

    // 3. 物料分类分布
    const categoryQuery = `
      SELECT
        COALESCE(c.name, '未分类') as category_name,
        COUNT(m.id) as item_count
      FROM materials m
      LEFT JOIN categories c ON m.category_id = c.id
      GROUP BY category_name
      ORDER BY item_count DESC
    `;

    // 4. 最近12个月的出入库趋势（聚合 inventory_inbound 与 inventory_outbound）
    const inboundTrendQuery = `
      SELECT
        DATE_FORMAT(COALESCE(ii.inbound_date, ii.created_at), '%Y-%m') as month,
        COALESCE(SUM(iii.quantity), 0) as inbound_qty
      FROM inventory_inbound ii
      LEFT JOIN inventory_inbound_items iii ON ii.id = iii.inbound_id
      WHERE (
        ii.inbound_date >= ?
        OR (ii.inbound_date IS NULL AND ii.created_at >= ?)
      )
        AND (ii.status IS NULL OR ii.status != 'cancelled')
      GROUP BY month
    `;

    const outboundTrendQuery = `
      SELECT
        DATE_FORMAT(COALESCE(io.outbound_date, io.created_at), '%Y-%m') as month,
        COALESCE(SUM(ioi.quantity), 0) as outbound_qty
      FROM inventory_outbound io
      LEFT JOIN inventory_outbound_items ioi ON io.id = ioi.outbound_id
      WHERE (
        io.outbound_date >= ?
        OR (io.outbound_date IS NULL AND io.created_at >= ?)
      )
        AND (io.status IS NULL OR io.status != 'cancelled')
      GROUP BY month
    `;

    // 5. 预警统计（仅统计启用且已配置最小/最大库存上下限的物料，排除未设上下限的废弃/非常规物料）
    const buildAlertSubquery = (includePending) => `
      FROM materials m
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN locations l ON m.location_id = l.id
      LEFT JOIN ${operationalMaterialStockSubquery({
        includePending,
        respectMaterialLocation: false,
      })} s ON m.id = s.material_id
      WHERE m.deleted_at IS NULL
        AND m.status = 1
        AND (m.min_stock > 0 OR m.max_stock > 0)
        AND (
          (m.min_stock > 0 AND COALESCE(s.quantity, 0) < m.min_stock)
          OR (m.max_stock > 0 AND COALESCE(s.quantity, 0) > m.max_stock)
        )
    `;

    const buildAlertCountQuery = (includePending) => ({
      sql: `
        SELECT
          COALESCE(
            SUM(
              CASE
                WHEN m.min_stock > 0 AND COALESCE(s.quantity, 0) < m.min_stock
                THEN 1 ELSE 0
              END
            ),
            0
          ) AS low_count,
          COALESCE(
            SUM(
              CASE
                WHEN NOT (m.min_stock > 0 AND COALESCE(s.quantity, 0) < m.min_stock)
                  AND m.max_stock > 0
                  AND COALESCE(s.quantity, 0) > m.max_stock
                THEN 1 ELSE 0
              END
            ),
            0
          ) AS overstock_count
        ${buildAlertSubquery(includePending)}
      `,
      params: stockLedgerFilter.params,
    });

    const buildAlertQuery = (includePending) => ({
      sql: `
        SELECT
          m.id,
          m.code,
          m.name,
          m.specs as specification,
          u.name as unit,
          COALESCE(m.min_stock, 0) as safetyStock,
          COALESCE(m.max_stock, 0) as maxStock,
          COALESCE(s.quantity, 0) as quantity,
          COALESCE(l.name, '未分配库位') as location
        ${buildAlertSubquery(includePending)}
        ORDER BY
          CASE
            WHEN m.min_stock > 0 AND COALESCE(s.quantity, 0) <= 0 THEN 0
            WHEN m.min_stock > 0 AND COALESCE(s.quantity, 0) < m.min_stock THEN 1
            ELSE 2
          END ASC,
          m.id ASC
        LIMIT 200
      `,
      params: stockLedgerFilter.params,
    });

    const monthParams = [monthStart, nextMonthStart, monthStart, nextMonthStart];
    const trendParams = [twelveMonthsAgoDate, twelveMonthsAgoDate];
    const [
      [stockRes],
      [thisMonthInboundRes],
      [thisMonthOutboundRes],
      [categoryRes],
      [inboundTrendRes],
      [outboundTrendRes],
      [alertCountRes],
      [alertRes],
    ] = await Promise.all([
      executeWithOperationalFallback(db.pool, buildStockQuery),
      db.pool.execute(thisMonthInboundQuery, monthParams),
      db.pool.execute(thisMonthOutboundQuery, monthParams),
      db.pool.execute(categoryQuery),
      db.pool.execute(inboundTrendQuery, trendParams),
      db.pool.execute(outboundTrendQuery, trendParams),
      executeWithOperationalFallback(db.pool, buildAlertCountQuery),
      executeWithOperationalFallback(db.pool, buildAlertQuery),
    ]);

    const totalItems = stockRes[0]?.totalItems || 0;
    const totalValue = stockRes[0]?.totalValue || 0;

    const inboundCount = Number(thisMonthInboundRes[0]?.inbound_count) || 0;
    const inboundItemsQty = Number(thisMonthInboundRes[0]?.inbound_items_qty) || 0;
    const outboundCount = Number(thisMonthOutboundRes[0]?.outbound_count) || 0;
    const outboundItemsQty = Number(thisMonthOutboundRes[0]?.outbound_items_qty) || 0;

    const trendMap = new Map();
    for (const row of inboundTrendRes) {
      if (row.month) {
        if (!trendMap.has(row.month))
          trendMap.set(row.month, { month: row.month, inbound_qty: 0, outbound_qty: 0 });
        trendMap.get(row.month).inbound_qty = Number(row.inbound_qty) || 0;
      }
    }
    for (const row of outboundTrendRes) {
      if (row.month) {
        if (!trendMap.has(row.month))
          trendMap.set(row.month, { month: row.month, inbound_qty: 0, outbound_qty: 0 });
        trendMap.get(row.month).outbound_qty = Number(row.outbound_qty) || 0;
      }
    }

    const monthlyTrend = Array.from(trendMap.values())
      .sort((a, b) => a.month.localeCompare(b.month))
      .map((item) => ({
        month: item.month,
        inbound_qty: item.inbound_qty,
        outbound_qty: item.outbound_qty,
        inbound: item.inbound_qty,
        outbound: item.outbound_qty,
        inboundQty: item.inbound_qty,
        outboundQty: item.outbound_qty,
      }));

    // 数据编排结构化
    const alertsList = alertRes.map((item) => {
      let type = 'normal';
      let status = '正常';
      const qty = parseFloat(item.quantity);
      const safe = parseFloat(item.safetyStock);
      const max = parseFloat(item.maxStock);

      if (safe > 0 && qty <= 0) {
        type = 'critical';
        status = '零库存';
      } else if (safe > 0 && qty < safe) {
        type = 'low';
        status = '低库存';
      } else if (max > 0 && qty > max) {
        type = 'overstock';
        status = '超额库存';
      }

      return {
        ...item,
        type,
        status,
        quantity: qty,
      };
    });

    const summaryData = {
      statistics: {
        totalStock: totalItems,
        totalValue: parseFloat(totalValue),
        inbound: { count: inboundCount, items: inboundItemsQty },
        outbound: { count: outboundCount, items: outboundItemsQty },
        alerts: {
          low: Number(alertCountRes[0]?.low_count) || 0,
          overstock: Number(alertCountRes[0]?.overstock_count) || 0,
        },
      },
      categoryDistribution: {
        labels: categoryRes.map((c) => c.category_name),
        values: categoryRes.map((c) => Number(c.item_count)),
      },
      monthlyTrend,
      alertItems: alertsList,
    };

    await appCache.set(cacheKey, summaryData, 30);
    ResponseHandler.success(res, summaryData);
  } catch (error) {
    logger.error('获取库存看板汇总数据失败:', error);
    ResponseHandler.error(res, '获取库存看板汇总数据失败', 'SERVER_ERROR', 500, error);
  }
};

module.exports = {
  getDashboardSummary,
};
