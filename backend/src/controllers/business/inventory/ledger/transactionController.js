const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const { parsePagination } = require('../../../../utils/safePagination');
const db = require('../../../../config/db');
const BusinessTypeService = require('../../../../services/BusinessTypeService');
const { getInventoryTransactionTypeText } = require('../../../../constants/systemConstants');
const { appendLedgerLocationScope } = require('./shared');

// 获取库存流水列表

const getTransactionList = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      page = 1,
      pageSize = 10,
      startDate,
      endDate,
      materialName = '',
      transactionType = '',
      locationId = '',
      sortField = 'inventory_ledger.created_at',
      sortOrder = 'DESC',
    } = req.query;

    // 安全性：验证排序字段和排序方向
    const allowedSortFields = [
      'inventory_ledger.created_at',
      'inventory_ledger.transaction_date',
      'inventory_ledger.transaction_type',
      'inventory_ledger.quantity',
      'materials.name',
      'materials.code',
      'locations.name',
    ];
    const allowedSortOrders = ['ASC', 'DESC'];

    const safeSortField = allowedSortFields.includes(sortField)
      ? sortField
      : 'inventory_ledger.created_at';
    const safeSortOrder = allowedSortOrders.includes(sortOrder.toUpperCase())
      ? sortOrder.toUpperCase()
      : 'DESC';

    // 处理库存流水查询请求

    // 安全性：验证和清理输入参数
    const pagination = parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });
    const pageNum = pagination.page;
    const pageSizeNum = pagination.pageSize;

    // 验证日期格式
    if (startDate && !/^\d{4}-\d{2}-\d{2}$/.test(startDate)) {
      return ResponseHandler.error(res, '开始日期格式无效', 'BAD_REQUEST', 400);
    }
    if (endDate && !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
      return ResponseHandler.error(res, '结束日期格式无效', 'BAD_REQUEST', 400);
    }

    // 验证物料名称长度
    if (materialName && materialName.length > 100) {
      return ResponseHandler.error(res, '物料名称过长', 'BAD_REQUEST', 400);
    }

    // 验证交易类型 - 动态从数据库获取
    if (transactionType) {
      const isValid = await BusinessTypeService.isValidCode(transactionType);
      if (!isValid) {
        return ResponseHandler.error(res, '无效的交易类型', 'BAD_REQUEST', 400);
      }
    }

    // 验证位置ID
    if (locationId && (isNaN(parseInt(locationId)) || parseInt(locationId) <= 0)) {
      return ResponseHandler.error(res, '无效的位置ID', 'BAD_REQUEST', 400);
    }

    // 构建查询条件 - 使用新的单表架构
    const conditions = [];
    const params = [];

    if (startDate && endDate) {
      conditions.push(
        'COALESCE(inventory_ledger.transaction_date, DATE(inventory_ledger.created_at)) BETWEEN ? AND ?'
      );
      params.push(startDate, endDate);
    }

    if (materialName) {
      // 如果输入的是纯数字或看起来像物料编码，优先进行精确匹配
      if (/^[0-9]+$/.test(materialName.trim())) {
        conditions.push('materials.code = ?');
        params.push(materialName.trim());
      } else {
        // 否则进行模糊匹配
        conditions.push('(materials.name LIKE ? OR materials.code LIKE ?)');
        params.push(`%${materialName}%`, `%${materialName}%`);
      }
    }

    if (transactionType) {
      conditions.push('inventory_ledger.transaction_type = ?');
      params.push(transactionType);
    }

    if (locationId) {
      conditions.push('inventory_ledger.location_id = ?');
      params.push(locationId);
    }

    await appendLedgerLocationScope(
      req,
      'inventory_ledger.location_id',
      locationId,
      conditions,
      params
    );

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    // 查询总记录数 - 使用新的单表架构
    const [countResult] = await connection.query(
      `SELECT COUNT(*) as total
       FROM inventory_ledger
       LEFT JOIN materials ON inventory_ledger.material_id = materials.id
       ${whereClause}`,
      params
    );

    const total = countResult[0].total;

    // 查询流水数据 - 使用新的单表架构
    const query = `
      SELECT
        inventory_ledger.id,
        inventory_ledger.material_id as materialId,
        materials.code as materialCode,
        materials.name as materialName,
        inventory_ledger.location_id as locationId,
        locations.name as locationName,
        inventory_ledger.transaction_type as transactionType,
        inventory_ledger.quantity,
        inventory_ledger.unit_id as unitId,
        units.name as unitName,
        inventory_ledger.reference_no as referenceNo,
        inventory_ledger.reference_type as referenceType,
        CASE
          WHEN inventory_ledger.operator = 'system' THEN '系统'
          ELSE COALESCE(users.real_name, users.username, inventory_ledger.operator)
        END as operator,
        inventory_ledger.remark as remarks,
        inventory_ledger.before_quantity as beforeQuantity,
        inventory_ledger.after_quantity as afterQuantity,
        inventory_ledger.transaction_no as transactionNo,
        DATE_FORMAT(COALESCE(inventory_ledger.transaction_date, DATE(inventory_ledger.created_at)), '%Y-%m-%d') as transactionDate,
        DATE_FORMAT(inventory_ledger.created_at, '%Y-%m-%d %H:%i:%s') as transactionTime,
        inventory_ledger.created_at as createdAt,
        'ledger' as source_table
      FROM
        inventory_ledger
      LEFT JOIN
        materials ON inventory_ledger.material_id = materials.id
      LEFT JOIN
        locations ON inventory_ledger.location_id = locations.id
      LEFT JOIN
        units ON inventory_ledger.unit_id = units.id
      LEFT JOIN
        users ON CONVERT(inventory_ledger.operator USING utf8mb4) = CONVERT(users.username USING utf8mb4)
      ${whereClause}
      ORDER BY ${safeSortField} ${safeSortOrder}
      LIMIT ${pagination.limit} OFFSET ${pagination.offset}
    `;

    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const [transactions] = await connection.query(query, params);
    const inventoryTypeRules = await BusinessTypeService.getTypesByGroup('inventory_transaction');
    const inventoryTypeMap = Object.fromEntries(
      inventoryTypeRules.map((item) => [item.code, item.name])
    );

    // 处理数据 - 添加交易类型名称
    const formattedTransactions = transactions.map((trans) => {
      // 根据交易类型添加交易类型名称，特殊处理采购退货
      const transactionTypeName =
        inventoryTypeMap[trans.transactionType] ||
        getInventoryTransactionTypeText(trans.transactionType);

      // 统一格式转换，确保数字字段是数字而不是字符串，但保留null和undefined
      const beforeQuantity =
        trans.beforeQuantity !== null && trans.beforeQuantity !== undefined
          ? parseFloat(trans.beforeQuantity)
          : trans.beforeQuantity;
      const afterQuantity =
        trans.afterQuantity !== null && trans.afterQuantity !== undefined
          ? parseFloat(trans.afterQuantity)
          : trans.afterQuantity;

      return {
        ...trans,
        quantity: parseFloat(trans.quantity || 0),
        beforeQuantity,
        afterQuantity,
        amount: 0,
        transactionTypeText: transactionTypeName,
        transactionNo: trans.transactionNo || trans.referenceNo || '未知', // 优先使用transaction_no，其次使用reference_no
      };
    });

    // 性能优化：inventory_ledger 表已存储 before_quantity / after_quantity，
    // 直接使用 SQL 查询结果，不再逐物料查全量历史重算（消除 N+1 查询）。

    // 获取统计信息 - 重新计算正确的统计数据
    // 修改统计查询条件，移除materials表的引用，只保留inventory_ledger表的条件
    const statsConditions = [];
    const statsParams = [];

    if (startDate && endDate) {
      statsConditions.push('COALESCE(transaction_date, DATE(created_at)) BETWEEN ? AND ?');
      statsParams.push(startDate, endDate);
    }

    if (materialName) {
      statsConditions.push(
        'material_id IN (SELECT id FROM materials WHERE name LIKE ? OR code LIKE ?)'
      );
      statsParams.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (transactionType) {
      statsConditions.push('transaction_type = ?');
      statsParams.push(transactionType);
    }

    if (locationId) {
      statsConditions.push('location_id = ?');
      statsParams.push(locationId);
    }

    const whereClauseForStats =
      statsConditions.length > 0 ? 'WHERE ' + statsConditions.join(' AND ') : '';

    const increaseTypes = inventoryTypeRules
      .filter((item) => item.category === 'in')
      .map((item) => item.code);
    const decreaseTypes = inventoryTypeRules
      .filter((item) => item.category === 'out')
      .map((item) => item.code);
    const transferTypes = inventoryTypeRules
      .filter((item) => item.category === 'transfer')
      .map((item) => item.code);
    const increasePlaceholders = increaseTypes.length
      ? increaseTypes.map(() => '?').join(', ')
      : null;
    const decreasePlaceholders = decreaseTypes.length
      ? decreaseTypes.map(() => '?').join(', ')
      : null;
    const transferPlaceholders = transferTypes.length
      ? transferTypes.map(() => '?').join(', ')
      : null;
    const statsQueryParams = [...increaseTypes, ...decreaseTypes, ...transferTypes, ...statsParams];

    // 查询所有统计数据 - 使用新的单表架构
    const [statsResult] = await connection.query(
      `SELECT
         COUNT(*) as totalTransactions,
         SUM(CASE
           WHEN ${increasePlaceholders ? `transaction_type IN (${increasePlaceholders})` : '1=0'} THEN 1
           ELSE 0
         END) as inboundCount,
         SUM(CASE
           WHEN ${decreasePlaceholders ? `transaction_type IN (${decreasePlaceholders})` : '1=0'} THEN 1
           ELSE 0
         END) as outboundCount,
         SUM(CASE
           WHEN ${transferPlaceholders ? `transaction_type IN (${transferPlaceholders})` : '1=0'} THEN 1
           ELSE 0
         END) as transferCount,
         SUM(CASE
           WHEN LOWER(transaction_type) = 'check' OR LOWER(transaction_type) = '盘点' THEN 1
           ELSE 0
         END) as checkCount,
         SUM(ABS(quantity)) as totalQuantity,
         COUNT(DISTINCT operator) as uniqueOperators
       FROM inventory_ledger
       ${whereClauseForStats}`,
      statsQueryParams
    );

    // 处理统计数据
    // 如果有交易类型筛选，在这里进行过滤
    let _filteredTransactions = formattedTransactions;
    if (transactionType) {
      _filteredTransactions = formattedTransactions.filter(
        (trans) => trans.transactionType === transactionType
      );
    }

    const statistics = {
      totalTransactions: parseInt(statsResult[0].totalTransactions || 0),
      inboundCount: parseInt(statsResult[0].inboundCount || 0),
      outboundCount: parseInt(statsResult[0].outboundCount || 0),
      transferCount: parseInt(statsResult[0].transferCount || 0),
      checkCount: parseInt(statsResult[0].checkCount || 0),
      totalQuantity: parseFloat(statsResult[0].totalQuantity || 0),
      uniqueOperators: parseInt(statsResult[0].uniqueOperators || 0),
      totalAmount: 0,
    };

    // 返回处理后的数据
    ResponseHandler.paginated(
      res,
      formattedTransactions,
      parseInt(total),
      pageNum,
      pageSizeNum,
      '获取库存流水列表成功',
      {
        items: formattedTransactions,
        statistics,
      }
    );
  } catch (error) {
    logger.error('获取库存流水列表失败:', error);

    // 根据错误类型返回不同的错误信息
    let errorMessage = '获取库存流水列表失败';
    let statusCode = 500;

    if (error.code === 'ER_BAD_FIELD_ERROR') {
      errorMessage = '查询字段错误';
      statusCode = 400;
    } else if (error.code === 'ER_NO_SUCH_TABLE') {
      errorMessage = '数据表不存在';
      statusCode = 500;
    } else if (error.code === 'ECONNREFUSED') {
      errorMessage = '数据库连接失败';
      statusCode = 503;
    }

    ResponseHandler.error(
      res,
      errorMessage,
      statusCode === 400 ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
      statusCode,
      error
    );
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

// 获取库存流水统计数据

const getTransactionStats = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      startDate,
      endDate,
      materialName = '',
      transactionType = '',
      locationId = '',
    } = req.query;
    const inventoryTypeRules = await BusinessTypeService.getTypesByGroup('inventory_transaction');
    const inventoryTypeMap = Object.fromEntries(
      inventoryTypeRules.map((item) => [item.code, item.name])
    );
    const inventoryCategoryMap = Object.fromEntries(
      inventoryTypeRules.map((item) => [item.code, item.category])
    );

    // 构建查询条件
    const conditions = [];
    const params = [];

    if (startDate && endDate) {
      conditions.push('COALESCE(t.transaction_date, DATE(t.created_at)) BETWEEN ? AND ?');
      params.push(startDate, endDate);
    }

    if (materialName) {
      conditions.push('(m.name LIKE ? OR m.code LIKE ?)');
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (transactionType) {
      conditions.push('t.transaction_type = ?');
      params.push(transactionType);
    }

    if (locationId) {
      conditions.push('t.location_id = ?');
      params.push(locationId);
    }

    await appendLedgerLocationScope(req, 't.location_id', locationId, conditions, params);

    const whereClause = conditions.length > 0 ? 'WHERE ' + conditions.join(' AND ') : '';

    // 1. 交易类型分布
    const [typeDistribution] = await connection.query(
      `SELECT
         t.transaction_type as type,
         COUNT(*) as count,
         SUM(t.quantity) as totalQuantity
       FROM inventory_ledger t
       LEFT JOIN materials m ON t.material_id = m.id
       ${whereClause}
       GROUP BY t.transaction_type`,
      params
    );

    // 2. 交易金额统计（按月分组）
    const [amountStats] = await connection.query(
      `SELECT
         DATE_FORMAT(COALESCE(t.transaction_date, DATE(t.created_at)), '%Y-%m') as month,
         COALESCE(SUM(ABS(COALESCE(t.quantity, 0)) * COALESCE(t.unit_cost, 0)), 0) as amount
       FROM inventory_ledger t
       LEFT JOIN materials m ON t.material_id = m.id
       ${whereClause}
       GROUP BY DATE_FORMAT(COALESCE(t.transaction_date, DATE(t.created_at)), '%Y-%m')
       ORDER BY month`,
      params
    );

    // 3. 交易趋势数据
    // 获取日期范围
    const startDateObj = startDate ? new Date(startDate) : new Date();
    const endDateObj = endDate ? new Date(endDate) : new Date();

    if (!startDate) {
      startDateObj.setDate(startDateObj.getDate() - 30); // 默认30天
    }

    const dateRange = [];
    const currentDate = new Date(startDateObj);

    while (currentDate <= endDateObj) {
      dateRange.push(new Date(currentDate).toISOString().split('T')[0]);
      currentDate.setDate(currentDate.getDate() + 1);
    }

    // 按日期查询各类型的交易数量 - 使用新的单表架构
    const [trendData] = await connection.query(
      `SELECT
         COALESCE(t.transaction_date, DATE(t.created_at)) as date,
         t.transaction_type,
         COUNT(*) as count
       FROM inventory_ledger t
       LEFT JOIN materials m ON t.material_id = m.id
       ${whereClause}
       GROUP BY COALESCE(t.transaction_date, DATE(t.created_at)), t.transaction_type
       ORDER BY date`,
      params
    );

    // 组织趋势数据 - 确保包含所有可能的交易类型
    const trend = {
      dates: dateRange,
      inbound: Array(dateRange.length).fill(0),
      outbound: Array(dateRange.length).fill(0),
      transfer: Array(dateRange.length).fill(0),
      check: Array(dateRange.length).fill(0),
      outsourced_inbound: Array(dateRange.length).fill(0),
      outsourced_outbound: Array(dateRange.length).fill(0),
      other: Array(dateRange.length).fill(0),
    };

    // 处理趋势数据
    for (const item of trendData) {
      // 处理日期 - 支持多种日期格式
      let dateStr;
      if (item.date) {
        if (typeof item.date === 'string') {
          // 如果已经是字符串，直接使用
          dateStr = item.date.split(' ')[0]; // 去除时间部分
        } else if (typeof item.date.toISOString === 'function') {
          // 如果是Date对象
          dateStr = item.date.toISOString().split('T')[0];
        } else if (item.date instanceof Date) {
          // 兼容处理
          dateStr = item.date.toISOString().split('T')[0];
        }

        if (dateStr) {
          const dateIndex = dateRange.indexOf(dateStr);

          if (dateIndex !== -1) {
            const transType = item.transaction_type || 'other';
            const count = parseInt(item.count || 0);

            // 将具体的交易类型映射到分类
            if (transType === 'outsourced_inbound') {
              trend.outsourced_inbound[dateIndex] += count;
            } else if (transType === 'outsourced_outbound') {
              trend.outsourced_outbound[dateIndex] += count;
            } else if (inventoryCategoryMap[transType] === 'in') {
              trend.inbound[dateIndex] += count;
            } else if (inventoryCategoryMap[transType] === 'out') {
              trend.outbound[dateIndex] += count;
            } else if (inventoryCategoryMap[transType] === 'transfer') {
              trend.transfer[dateIndex] += count;
            } else if (['check'].includes(transType)) {
              trend.check[dateIndex] += count;
            } else {
              trend.other[dateIndex] += count;
            }
          }
        }
      }
    }

    // 处理类型分布数据为饼图格式
    const typeDistributionData = Object.values(
      typeDistribution.reduce((result, item) => {
        const name = inventoryTypeMap[item.type] || getInventoryTransactionTypeText(item.type);
        if (!result[name]) result[name] = { name, value: 0 };
        result[name].value += Number(item.count || 0);
        return result;
      }, {})
    );

    // 处理统计数据为柱状图格式
    const amountStatsData = amountStats.map((item) => ({
      name: item.month,
      value: Number(item.amount || 0),
    }));

    ResponseHandler.success(
      res,
      {
        typeDistribution: typeDistributionData,
        amountStats: amountStatsData,
        trend,
      },
      '获取库存流水统计数据成功'
    );
  } catch (error) {
    logger.error('获取库存流水统计数据失败:', error);
    ResponseHandler.error(res, '获取库存流水统计数据失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  getTransactionList,
  getTransactionStats,
};
