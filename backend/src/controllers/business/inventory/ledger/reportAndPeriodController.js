const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const { parsePagination } = require('../../../../utils/safePagination');
const db = require('../../../../config/db');
const {
  STOCK_SUBQUERY,
  SIMPLE_STOCK_SUBQUERY,
  buildEmptyPeriodInventory,
  calculatePeriodInventoryBatch,
  calculatePeriodStatistics,
} = require('./shared');

// 使用统一的常量文件中的函数

// 获取库存报表

const getInventoryReport = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      page = 1,
      pageSize = 10,
      reportType = 'summary',
      materialName = '',
      categoryId = '',
      locationId = '',
      startDate = '',
      endDate = '',
    } = req.query;

    const pagination = parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });
    const offset = pagination.offset;
    const limit = pagination.limit;
    const pageNum = pagination.page;
    const pageSizeNum = pagination.pageSize;

    // 构建查询条件
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (materialName) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ?)';
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (categoryId) {
      whereClause += ' AND m.category_id = ?';
      params.push(categoryId);
    }

    if (locationId) {
      whereClause += ' AND s.location_id = ?';
      params.push(locationId);
    }

    let query = '';
    let countQuery = '';
    let statisticsData = {};

    // 根据报表类型构建不同的查询
    if (reportType === 'summary') {
      // 汇总报表 - 按物料汇总，使用与库存管理页面相同的逻辑
      // 修改WHERE条件以适应新的查询结构
      let reportWhereClause = 'WHERE 1=1';
      const reportParams = [];

      if (materialName) {
        reportWhereClause += ' AND (m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)';
        reportParams.push(`%${materialName}%`, `%${materialName}%`, `%${materialName}%`);
      }

      if (categoryId) {
        reportWhereClause += ' AND m.category_id = ?';
        reportParams.push(categoryId);
      }

      if (locationId) {
        reportWhereClause += ' AND current_stock.location_id = ?';
        reportParams.push(locationId);
      }

      countQuery = `
        SELECT COUNT(*) as total
        FROM (
          SELECT il.material_id, SUM(il.quantity) as total_quantity
          FROM inventory_ledger il
          JOIN materials mat ON il.material_id = mat.id
          GROUP BY il.material_id
          HAVING total_quantity > 0
        ) stock_summary
        LEFT JOIN materials m ON stock_summary.material_id = m.id
        LEFT JOIN categories c ON m.category_id = c.id
        ${reportWhereClause.replace('current_stock.location_id', 'stock_summary.material_id')}
      `;

      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          SUM(current_stock.quantity) as quantity,
          m.cost_price as unitPrice,
          SUM(current_stock.quantity) * IFNULL(m.cost_price, 0) as totalValue,
          COUNT(DISTINCT current_stock.location_id) as locationCount,
          u.name as unitName,
          m.min_stock as safetyStock
        FROM (
          SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
          FROM inventory_ledger il
          JOIN materials mat ON il.material_id = mat.id
          WHERE mat.location_id IS NULL OR il.location_id = mat.location_id
          GROUP BY il.material_id, il.location_id
          HAVING quantity > 0
        ) current_stock
        LEFT JOIN materials m ON current_stock.material_id = m.id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${reportWhereClause}
        GROUP BY m.id, m.code, m.name, m.specs, c.name, m.cost_price, u.name, m.min_stock
        HAVING SUM(current_stock.quantity) > 0
        ORDER BY m.code
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 更新参数数组
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
      params.length = 0;
      params.push(...reportParams);
    } else if (reportType === 'aging') {
      // 库龄分析报表 - 按物料最早入库时间计算

      // 构建WHERE条件
      let reportWhereClause = 'WHERE 1=1';
      const reportParams = [];

      if (materialName) {
        reportWhereClause += ' AND (m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)';
        reportParams.push(`%${materialName}%`, `%${materialName}%`, `%${materialName}%`);
      }

      if (categoryId) {
        reportWhereClause += ' AND m.category_id = ?';
        reportParams.push(categoryId);
      }

      if (locationId) {
        reportWhereClause += ' AND current_stock.location_id = ?';
        reportParams.push(locationId);
      }

      countQuery = `
        SELECT COUNT(*) as total
        FROM (
          SELECT il.material_id, SUM(il.quantity) as total_quantity
          FROM inventory_ledger il
          JOIN materials mat ON il.material_id = mat.id
          WHERE mat.location_id IS NULL OR il.location_id = mat.location_id
          GROUP BY il.material_id
          HAVING total_quantity > 0
        ) stock_summary
        LEFT JOIN materials m ON stock_summary.material_id = m.id
        LEFT JOIN categories c ON m.category_id = c.id
        ${reportWhereClause.replace('current_stock.location_id', 'stock_summary.material_id')}
      `;

      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          SUM(current_stock.quantity) as quantity,
          m.cost_price as unitPrice,
          SUM(current_stock.quantity) * IFNULL(m.cost_price, 0) as totalValue,
          u.name as unitName,
          MIN(first_in.date) as firstInboundDate,
          DATEDIFF(NOW(), MIN(first_in.date)) as agingDays
        FROM (
          SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
          FROM inventory_ledger il
          JOIN materials mat ON il.material_id = mat.id
          WHERE mat.location_id IS NULL OR il.location_id = mat.location_id
          GROUP BY il.material_id, il.location_id
          HAVING quantity > 0
        ) current_stock
        LEFT JOIN materials m ON current_stock.material_id = m.id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN (
          SELECT material_id, MIN(created_at) as date
          FROM inventory_ledger
          WHERE transaction_type IN (
            'inbound', 'purchase_inbound', 'production_inbound', 'outsourced_inbound',
            'in', 'return_in', 'other_in',
            '入库', '采购入库', '生产入库', '委外入库', '归还入库', '其他入库'
          )
          GROUP BY material_id
        ) first_in ON m.id = first_in.material_id
        ${reportWhereClause}
        GROUP BY m.id, m.code, m.name, m.specs, c.name, m.cost_price, u.name
        HAVING SUM(current_stock.quantity) > 0
        ORDER BY agingDays DESC
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 更新参数数组
      params.length = 0;
      params.push(...reportParams);
    } else if (reportType === 'period') {
      // 期间库存报表 - 新增的财务库存报表
      countQuery = `
        SELECT COUNT(DISTINCT m.id) as total
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        ${whereClause}
      `;

      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          u.name as unitName,
          m.cost_price as unitPrice,
          m.min_stock as safetyStock
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 为period报表添加参数
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    } else if (reportType === 'location') {
      // 库存分布报表 - 按物料和库位展开
      countQuery = `
        SELECT COUNT(*) as total
        FROM materials m
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN locations l ON s.location_id = l.id
        ${whereClause}
      `;

      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          l.name as locationName,
          COALESCE(s.quantity, 0) as quantity,
          m.cost_price as unitPrice,
          COALESCE(s.quantity * m.cost_price, 0) as totalValue,
          u.name as unitName,
          m.min_stock as minStock,
          m.max_stock as maxStock,
          DATE_FORMAT(s.updated_at, '%Y-%m-%d %H:%i:%s') as lastMoveDate
        FROM materials m
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN locations l ON s.location_id = l.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code, l.name
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 为location报表添加参数
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    } else if (reportType === 'value') {
      // 库存价值报表
      countQuery = `
        SELECT COUNT(DISTINCT c.id) as total
        FROM categories c
        LEFT JOIN materials m ON c.id = m.category_id
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        ${whereClause}
      `;

      query = `
        SELECT
          c.id,
          c.name as categoryName,
          COUNT(DISTINCT m.id) as materialCount,
          COALESCE(SUM(s.quantity), 0) as totalQuantity,
          COALESCE(SUM(s.quantity * m.cost_price), 0) as totalValue,
          COALESCE(AVG(m.cost_price), 0) as averagePrice,
          COALESCE(SUM(s.quantity * m.cost_price) / (SELECT SUM(s2.quantity * m2.cost_price) FROM ${SIMPLE_STOCK_SUBQUERY} as s2 JOIN materials m2 ON s2.material_id = m2.id) * 100, 0) as valuePercent
        FROM categories c
        LEFT JOIN materials m ON c.id = m.category_id
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        ${whereClause}
        GROUP BY c.id, c.name
        ORDER BY totalValue DESC
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 为value报表添加参数
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    } else if (reportType === 'warning') {
      // 低库存预警报表
      countQuery = `
        SELECT COUNT(*) as total
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          GROUP BY material_id
        ) s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        WHERE m.min_stock > 0 AND (s.total_quantity < m.min_stock OR s.total_quantity IS NULL)
        ${whereClause.replace('WHERE 1=1', '')}
      `;

      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          COALESCE(s.total_quantity, 0) as quantity,
          m.min_stock as safetyStock,
          (COALESCE(s.total_quantity, 0) - m.min_stock) as gap,
          (m.min_stock - COALESCE(s.total_quantity, 0)) as suggestedPurchase,
          u.name as unitName,
          CASE
            WHEN COALESCE(s.total_quantity, 0) = 0 THEN 'critical'
            WHEN COALESCE(s.total_quantity, 0) < m.min_stock * 0.5 THEN 'high'
            ELSE 'medium'
          END as warningLevel
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          GROUP BY material_id
        ) s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE m.min_stock > 0 AND (s.total_quantity < m.min_stock OR s.total_quantity IS NULL)
        ${whereClause.replace('WHERE 1=1', '')}
        ORDER BY gap ASC
        LIMIT ${limit} OFFSET ${offset}
      `;

      // 为warning报表添加参数
      // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    }

    // 执行查询 - 使用query而不是execute，并确保正确传递参数
    const [countResult] = await connection.query(countQuery, params); // params 不再包含 limit 和 offset
    const [items] = await connection.query(query, params);

    // 处理不同类型的报表数据
    let updatedItems = [];

    if (reportType === 'period') {
      // 期间库存报表 - 计算期初、期末、收入、发出
      const periodMap = await calculatePeriodInventoryBatch(
        connection,
        items.map((item) => item.id),
        startDate,
        endDate,
        locationId
      );
      updatedItems = items.map((item) => ({
        ...item,
        ...(periodMap.get(String(item.id)) || buildEmptyPeriodInventory()),
      }));

      // 计算统计数据
      statisticsData = calculatePeriodStatistics(updatedItems);
    } else {
      // 对于汇总报表，数据已经在查询中正确计算，无需额外处理
      updatedItems = items;

      // 计算汇总报表的统计数据 - 使用全量数据而非当前页
      if (['summary', 'aging', 'location', 'value', 'warning'].includes(reportType)) {
        // 执行全量统计查询
        const [statsResult] = await connection.query(`
          SELECT
            COUNT(DISTINCT m.id) as totalItems,
            COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as totalValue,
            COUNT(DISTINCT current_stock.location_id) as totalLocations,
            SUM(CASE WHEN current_stock.quantity < m.min_stock THEN 1 ELSE 0 END) as lowStock
          FROM (
            SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            JOIN materials mat ON il.material_id = mat.id
            WHERE mat.location_id IS NULL OR il.location_id = mat.location_id
            GROUP BY il.material_id, il.location_id
            HAVING quantity > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
        `);

        statisticsData = {
          totalItems: parseInt(statsResult[0].totalItems) || 0,
          totalValue: parseFloat(statsResult[0].totalValue) || 0,
          totalLocations: parseInt(statsResult[0].totalLocations) || 0,
          lowStock: parseInt(statsResult[0].lowStock) || 0,
        };
      }
    }

    // 返回结果
    ResponseHandler.paginated(
      res,
      updatedItems,
      countResult[0].total,
      pageNum,
      pageSizeNum,
      '获取库存报表成功',
      {
        items: updatedItems,
        statistics: statisticsData,
      }
    );
  } catch (error) {
    logger.error('获取库存报表失败:', error);
    ResponseHandler.error(res, '获取库存报表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 计算期间库存数据的辅助函数

const calculatePeriodInventory = async (
  connection,
  materialId,
  startDate,
  endDate,
  locationId = ''
) => {
  try {
    // 设置默认日期范围（当月）
    const now = new Date();
    const defaultStartDate =
      startDate || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const defaultEndDate =
      endDate ||
      `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`;

    // 构建位置条件
    const locationCondition = locationId ? 'AND location_id = ?' : '';
    const locationParams = locationId ? [locationId] : [];

    // 1. 计算期初结存（开始日期之前的最后库存状态）
    const [beginningResult] = await connection.query(
      `SELECT
        COALESCE(after_quantity, 0) as quantity,
        COALESCE(after_quantity * (SELECT COALESCE(cost_price, price, 0) FROM materials WHERE id = ?), 0) as value
       FROM inventory_ledger
       WHERE material_id = ?
       AND COALESCE(transaction_date, DATE(created_at)) < ?
       ${locationCondition}
       ORDER BY COALESCE(transaction_date, DATE(created_at)) DESC, id DESC
       LIMIT 1`,
      [materialId, materialId, defaultStartDate, ...locationParams]
    );

    const beginningQuantity =
      beginningResult.length > 0 ? parseFloat(beginningResult[0].quantity) : 0;
    const beginningValue = beginningResult.length > 0 ? parseFloat(beginningResult[0].value) : 0;

    // 2. 计算本期收入（入库）
    const [inboundResult] = await connection.query(
      `SELECT
        COALESCE(SUM(CASE WHEN quantity > 0 THEN quantity ELSE 0 END), 0) as quantity,
        COALESCE(SUM(CASE WHEN quantity > 0 THEN COALESCE(NULLIF(total_value, 0), quantity * COALESCE(NULLIF(unit_cost, 0), (SELECT COALESCE(cost_price, price, 0) FROM materials WHERE id = ?), 0)) ELSE 0 END), 0) as value
       FROM inventory_ledger
       WHERE material_id = ?
       AND COALESCE(transaction_date, DATE(created_at)) >= ? AND COALESCE(transaction_date, DATE(created_at)) <= ?
       AND transaction_type IN ('inbound', 'purchase_inbound', 'production_inbound', 'outsourced_inbound', 'in', '入库', '采购入库', '生产入库', '委外入库')
       ${locationCondition}`,
      [materialId, materialId, defaultStartDate, defaultEndDate, ...locationParams]
    );

    const inboundQuantity = parseFloat(inboundResult[0].quantity);
    const inboundValue = parseFloat(inboundResult[0].value);

    // 3. 计算本期发出（出库）
    const [outboundResult] = await connection.query(
      `SELECT
        COALESCE(SUM(CASE WHEN quantity < 0 THEN ABS(quantity) ELSE 0 END), 0) as quantity,
        COALESCE(SUM(CASE WHEN quantity < 0 THEN COALESCE(NULLIF(total_value, 0), ABS(quantity) * COALESCE(NULLIF(unit_cost, 0), (SELECT COALESCE(cost_price, price, 0) FROM materials WHERE id = ?), 0)) ELSE 0 END), 0) as value
       FROM inventory_ledger
       WHERE material_id = ?
       AND COALESCE(transaction_date, DATE(created_at)) >= ? AND COALESCE(transaction_date, DATE(created_at)) <= ?
       AND transaction_type IN ('outbound', 'production_outbound', 'sales_outbound', 'outsourced_outbound', 'out', '出库', '生产出库', '销售出库', '委外出库')
       ${locationCondition}`,
      [materialId, materialId, defaultStartDate, defaultEndDate, ...locationParams]
    );

    const outboundQuantity = parseFloat(outboundResult[0].quantity);
    const outboundValue = parseFloat(outboundResult[0].value);

    // 4. 计算期末结存
    const endingQuantity = beginningQuantity + inboundQuantity - outboundQuantity;
    const endingValue = beginningValue + inboundValue - outboundValue;

    // 5. 计算库存周转率和周转天数
    const avgInventory = (beginningValue + endingValue) / 2;
    const turnoverRate = avgInventory > 0 ? outboundValue / avgInventory : 0;
    const turnoverDays = turnoverRate > 0 ? 365 / turnoverRate : 0;

    return {
      beginningQuantity,
      beginningValue,
      inboundQuantity,
      inboundValue,
      outboundQuantity,
      outboundValue,
      endingQuantity,
      endingValue,
      turnoverRate: parseFloat(turnoverRate.toFixed(2)),
      turnoverDays: parseFloat(turnoverDays.toFixed(1)),
    };
  } catch (error) {
    logger.error('计算期间库存数据失败:', error);
    throw error;
  }
};

module.exports = {
  getInventoryReport,
  calculatePeriodInventory,
};
