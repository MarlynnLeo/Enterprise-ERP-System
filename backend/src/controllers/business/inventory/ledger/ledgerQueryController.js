const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const { parsePagination } = require('../../../../utils/safePagination');
const db = require('../../../../config/db');
const BusinessTypeService = require('../../../../services/BusinessTypeService');
const { getInventoryTransactionTypeText } = require('../../../../constants/systemConstants');
const { appendLedgerLocationScope } = require('./shared');

const getInventoryLedger = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      page = 1,
      pageSize = 20,
      materialId = '',
      materialName = '',
      categoryId = '',
      locationId = '',
      startDate = '',
      endDate = '',
      transactionType = '',
    } = req.query;

    const pagination = parsePagination(page, pageSize, { defaultPageSize: 20, maxPageSize: 100 });
    const offset = pagination.offset;
    const limit = pagination.limit;
    const pageNum = pagination.page;
    const pageSizeNum = pagination.pageSize;

    // 设置默认日期范围
    // 注意：使用 || 运算符时，空字符串会被视为 falsy，所以需要明确检查
    let defaultStartDate;
    let defaultEndDate;

    if (startDate && startDate !== '') {
      defaultStartDate = startDate;
    } else {
      // 默认最近3个月
      const now = new Date();
      const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 2, 1);
      defaultStartDate = `${threeMonthsAgo.getFullYear()}-${String(threeMonthsAgo.getMonth() + 1).padStart(2, '0')}-01`;
    }

    if (endDate && endDate !== '') {
      defaultEndDate = endDate;
    } else {
      // 默认到当月最后一天
      const now = new Date();
      defaultEndDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()}`;
    }

    // 构建查询条件
    let whereClause =
      'WHERE COALESCE(t.transaction_date, DATE(t.created_at)) >= ? AND COALESCE(t.transaction_date, DATE(t.created_at)) <= ?';
    const params = [defaultStartDate, defaultEndDate];

    if (materialId) {
      whereClause += ' AND t.material_id = ?';
      params.push(materialId);
    }

    if (materialName) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ?)';
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (categoryId) {
      whereClause += ' AND m.category_id = ?';
      params.push(categoryId);
    }

    if (locationId) {
      whereClause += ' AND t.location_id = ?';
      params.push(locationId);
    }

    const ledgerScopeConditions = [];
    const ledgerScopeParams = [];
    await appendLedgerLocationScope(
      req,
      't.location_id',
      locationId,
      ledgerScopeConditions,
      ledgerScopeParams
    );
    if (ledgerScopeConditions.length) {
      whereClause += ` AND ${ledgerScopeConditions.join(' AND ')}`;
      params.push(...ledgerScopeParams);
    }

    if (transactionType) {
      whereClause += ' AND t.transaction_type = ?';
      params.push(transactionType);
    }

    // 查询总数
    const countQuery = `
      SELECT COUNT(*) as total
      FROM inventory_ledger t
      LEFT JOIN materials m ON t.material_id = m.id
      LEFT JOIN categories c ON m.category_id = c.id
      LEFT JOIN locations l ON t.location_id = l.id
      ${whereClause}
    `;

    // 查询明细数据
    const detailQuery = `
      SELECT
        t.id,
        DATE_FORMAT(COALESCE(t.transaction_date, DATE(t.created_at)), '%Y-%m-%d') as date,
        m.code as materialCode,
        m.name as materialName,
        m.specs as specification,
        c.name as categoryName,
        l.name as locationName,
        t.transaction_type as transactionType,
        t.batch_number as batchNumber,
        t.reference_no as documentNo,
        t.quantity,
        COALESCE(t.before_quantity, 0) as before_quantity,
        COALESCE(t.after_quantity, 0) as after_quantity,
        m.cost_price as unitPrice,
        CASE
          WHEN t.quantity > 0 THEN t.quantity
          ELSE 0
        END as inQuantity,
        CASE
          WHEN t.quantity > 0 THEN COALESCE(NULLIF(t.total_value, 0), t.quantity * COALESCE(NULLIF(t.unit_cost, 0), m.cost_price, 0))
          ELSE 0
        END as inValue,
        CASE
          WHEN t.quantity < 0 THEN ABS(t.quantity)
          ELSE 0
        END as outQuantity,
        CASE
          WHEN t.quantity < 0 THEN COALESCE(NULLIF(t.total_value, 0), ABS(t.quantity) * COALESCE(NULLIF(t.unit_cost, 0), m.cost_price, 0))
          ELSE 0
        END as outValue,
        COALESCE(t.after_quantity, 0) as balanceQuantity,
        COALESCE(t.after_quantity * m.cost_price, 0) as balanceValue,
        t.operator,
        CASE
          WHEN t.operator = 'system' THEN '系统'
          ELSE COALESCE(
            (SELECT usr.real_name FROM users usr
              WHERE CONVERT(usr.username USING utf8mb4) = CONVERT(t.operator USING utf8mb4)
              LIMIT 1),
            t.operator
          )
        END as operatorName,
        t.remark,
        u.name as unitName
      FROM inventory_ledger t
      LEFT JOIN materials m ON t.material_id = m.id
      LEFT JOIN categories c ON m.category_id = c.id
      LEFT JOIN locations l ON t.location_id = l.id
      LEFT JOIN units u ON m.unit_id = u.id
      ${whereClause}
      ORDER BY COALESCE(t.transaction_date, DATE(t.created_at)) DESC, t.id DESC, m.code
      LIMIT ${limit} OFFSET ${offset}
    `;

    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const [countResult] = await connection.query(countQuery, params);
    const [items] = await connection.query(detailQuery, params);
    const inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');

    // 性能优化：inventory_ledger 表已存储 before_quantity / after_quantity，
    // 直接使用 SQL 查询结果，不再逐物料查全量历史重算（消除 N+1 查询）。
    const processedItems = items.map((item) => {
      const beforeQty = parseFloat(item.before_quantity || 0);
      const afterQty = parseFloat(item.after_quantity || 0);

      // 交易类型名称来自系统业务类型规则，固定常量仅作容灾兜底。
      const transactionTypeText =
        inventoryTypeMap[item.transactionType] ||
        getInventoryTransactionTypeText(item.transactionType);

      return {
        ...item,
        quantity: parseFloat(item.quantity || 0),
        beforeQuantity: beforeQty,
        afterQuantity: afterQty,
        inQuantity: parseFloat(item.inQuantity || 0),
        inValue: parseFloat(item.inValue || 0),
        outQuantity: parseFloat(item.outQuantity || 0),
        outValue: parseFloat(item.outValue || 0),
        balanceQuantity: afterQty,
        balanceValue: afterQty * parseFloat(item.unitPrice || 0),
        unitPrice: parseFloat(item.unitPrice || 0),
        transactionTypeText: transactionTypeText,
      };
    });

    // 计算汇总统计
    const statistics = {
      totalTransactions: countResult[0].total,
      totalInQuantity: processedItems.reduce((sum, item) => sum + item.inQuantity, 0),
      totalInValue: processedItems.reduce((sum, item) => sum + item.inValue, 0),
      totalOutQuantity: processedItems.reduce((sum, item) => sum + item.outQuantity, 0),
      totalOutValue: processedItems.reduce((sum, item) => sum + item.outValue, 0),
    };

    ResponseHandler.paginated(
      res,
      processedItems,
      countResult[0].total,
      pageNum,
      pageSizeNum,
      '获取库存收发结存明细成功',
      {
        items: processedItems,
        statistics,
      }
    );
  } catch (error) {
    logger.error('获取库存收发结存明细失败:', error);
    ResponseHandler.error(res, '获取库存收发结存明细失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 批量获取物料库存详情

const getMaterialLedger = async (req, res) => {
  try {
    const { materialId } = req.params;
    const { page = 1, limit = 20, startDate, endDate } = req.query;
    const pagination = parsePagination(page, limit, { defaultPageSize: 20, maxPageSize: 100 });

    // 构建查询条件
    let whereClause = 'WHERE l.material_id = ?';
    const queryParams = [materialId];

    if (startDate) {
      whereClause += ' AND COALESCE(l.transaction_date, DATE(l.created_at)) >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      whereClause += ' AND COALESCE(l.transaction_date, DATE(l.created_at)) <= ?';
      queryParams.push(endDate);
    }

    const ledgerScopeConditions = [];
    const ledgerScopeParams = [];
    await appendLedgerLocationScope(
      req,
      'l.location_id',
      '',
      ledgerScopeConditions,
      ledgerScopeParams
    );
    if (ledgerScopeConditions.length) {
      whereClause += ` AND ${ledgerScopeConditions.join(' AND ')}`;
      queryParams.push(...ledgerScopeParams);
    }

    // 获取物料库存台账记录
    const query = `
      SELECT
        l.id,
        l.transaction_type,
        l.quantity,
        l.unit_id,
        u.name as unit_name,
        l.reference_no,
        l.reference_type,
        l.operator,
        l.remark,
        l.before_quantity,
        l.after_quantity,
        l.transaction_date,
        l.created_at,
        loc.name as location_name,
        m.code as material_code,
        m.name as material_name
      FROM inventory_ledger l
      JOIN materials m ON l.material_id = m.id
      LEFT JOIN units u ON l.unit_id = u.id
      LEFT JOIN locations loc ON l.location_id = loc.id
      ${whereClause}
      ORDER BY COALESCE(l.transaction_date, DATE(l.created_at)) DESC, l.id DESC
      LIMIT ${pagination.limit} OFFSET ${pagination.offset}
    `;

    const [rows] = await db.pool.execute(query, queryParams);

    // 获取总数
    const countQuery = `
      SELECT COUNT(*) as total
      FROM inventory_ledger l
      ${whereClause}
    `;
    const [countResult] = await db.pool.execute(countQuery, queryParams);

    ResponseHandler.success(
      res,
      {
        data: rows,
        pagination: {
          page: pagination.page,
          limit: pagination.pageSize,
          total: countResult[0].total,
          pages: Math.ceil(countResult[0].total / pagination.pageSize),
        },
      },
      '获取物料库存台账成功'
    );
  } catch (error) {
    logger.error('获取物料库存台账失败:', error);
    ResponseHandler.error(res, '获取物料库存台账失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取低库存预警

const getMovements = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      materialId,
      locationId,
      transactionType,
      startDate,
      endDate,
    } = req.query;
    const pagination = parsePagination(page, limit, { defaultPageSize: 20, maxPageSize: 100 });

    // 构建查询条件
    let whereClause = 'WHERE 1=1';
    const queryParams = [];

    if (materialId) {
      whereClause += ' AND l.material_id = ?';
      queryParams.push(materialId);
    }

    if (locationId) {
      whereClause += ' AND l.location_id = ?';
      queryParams.push(locationId);
    }

    const ledgerScopeConditions = [];
    const ledgerScopeParams = [];
    await appendLedgerLocationScope(
      req,
      'l.location_id',
      locationId,
      ledgerScopeConditions,
      ledgerScopeParams
    );
    if (ledgerScopeConditions.length) {
      whereClause += ` AND ${ledgerScopeConditions.join(' AND ')}`;
      queryParams.push(...ledgerScopeParams);
    }

    if (transactionType) {
      whereClause += ' AND l.transaction_type = ?';
      queryParams.push(transactionType);
    }

    if (startDate) {
      whereClause += ' AND COALESCE(l.transaction_date, DATE(l.created_at)) >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      whereClause += ' AND COALESCE(l.transaction_date, DATE(l.created_at)) <= ?';
      queryParams.push(endDate);
    }

    // 获取库存变动记录
    const query = `
      SELECT
        l.id,
        l.material_id,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        l.location_id,
        loc.name as location_name,
        l.transaction_type,
        l.quantity,
        l.unit_id,
        u.name as unit_name,
        l.reference_no,
        l.reference_type,
        l.operator,
        l.remark,
        l.before_quantity,
        l.after_quantity,
        l.transaction_date,
        l.created_at,
        CASE
          WHEN l.quantity > 0 THEN '入库'
          WHEN l.quantity < 0 THEN '出库'
          ELSE '调整'
        END as movement_type
      FROM inventory_ledger l
      JOIN materials m ON l.material_id = m.id
      LEFT JOIN units u ON l.unit_id = u.id
      LEFT JOIN locations loc ON l.location_id = loc.id
      ${whereClause}
      ORDER BY COALESCE(l.transaction_date, DATE(l.created_at)) DESC, l.id DESC
      LIMIT ${pagination.limit} OFFSET ${pagination.offset}
    `;

    const [rows] = await db.pool.execute(query, queryParams);

    // 获取总数
    const countQuery = `
      SELECT COUNT(*) as total
      FROM inventory_ledger l
      JOIN materials m ON l.material_id = m.id
      ${whereClause}
    `;
    const [countResult] = await db.pool.execute(countQuery, queryParams);

    // 获取统计信息
    const statsQuery = `
      SELECT
        COUNT(*) as total_movements,
        SUM(CASE WHEN l.quantity > 0 THEN 1 ELSE 0 END) as inbound_count,
        SUM(CASE WHEN l.quantity < 0 THEN 1 ELSE 0 END) as outbound_count,
        SUM(CASE WHEN l.quantity > 0 THEN l.quantity ELSE 0 END) as total_inbound,
        SUM(CASE WHEN l.quantity < 0 THEN ABS(l.quantity) ELSE 0 END) as total_outbound
      FROM inventory_ledger l
      JOIN materials m ON l.material_id = m.id
      ${whereClause}
    `;
    const [statsResult] = await db.pool.execute(statsQuery, queryParams);

    ResponseHandler.success(
      res,
      {
        items: rows,
        total: countResult[0].total,
        page: pagination.page,
        limit: pagination.pageSize,
        statistics: statsResult[0],
      },
      '获取库存变动记录成功'
    );
  } catch (error) {
    logger.error('获取库存变动记录失败:', error);
    ResponseHandler.error(res, '获取库存变动记录失败', 'SERVER_ERROR', 500, error);
  }
};

module.exports = {
  getInventoryLedger,
  getMaterialLedger,
  getMovements,
};
