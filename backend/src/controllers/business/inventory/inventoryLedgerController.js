/**
 * inventoryController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { parsePagination } = require('../../../utils/safePagination');

const db = require('../../../config/db');
const InventoryService = require('../../../services/InventoryService');
const BusinessTypeService = require('../../../services/BusinessTypeService');
const DataScopeService = require('../../../services/DataScopeService');
const Precision = require('../../../utils/precision');
const { toLocalDateString } = require('../../../utils/dateUtils');
const {
  isMissingPostingTableError,
  isMissingBalanceTableError,
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
  operationalMaterialStockSubquery,
  operationalLedgerUnionSubquery,
} = require('../../../utils/operationalStockSql');

async function resolveLedgerTransactionTypeFilter(transactionType, tableAlias = 'inventory_ledger') {
  const raw = String(transactionType || '').trim();
  if (!raw) return null;
  const rules = await BusinessTypeService.getTypesByGroup('inventory_transaction');
  const categoryAliases = {
    inbound: 'in',
    in: 'in',
    outbound: 'out',
    out: 'out',
    transfer: 'transfer',
  };
  const category = categoryAliases[raw.toLowerCase()];
  if (category) {
    const codes = rules.filter((item) => item.category === category).map((item) => item.code);
    const matchedCodes = codes.length > 0 ? codes : [raw];
    return {
      isValid: true,
      codes: matchedCodes,
      sql: `${tableAlias}.transaction_type IN (${matchedCodes.map(() => '?').join(', ')})`,
      params: matchedCodes,
    };
  }
  if (raw.toLowerCase() === 'check') {
    const checkCodes = [
      ...new Set([
        'check',
        '盘点',
        ...rules
          .filter((item) =>
            ['check', '盘点', 'inventory_check', 'check_adjust'].includes(
              String(item.code || '').toLowerCase()
            )
          )
          .map((item) => item.code),
      ]),
    ];
    return {
      isValid: true,
      codes: checkCodes,
      sql: `${tableAlias}.transaction_type IN (${checkCodes.map(() => '?').join(', ')})`,
      params: checkCodes,
    };
  }
  const isValid = await BusinessTypeService.isValidCode(raw);
  return {
    isValid,
    codes: [raw],
    sql: `${tableAlias}.transaction_type = ?`,
    params: [raw],
  };
}

// 统一实时业务库存查询子查询（正式库存余额 + 待财务过账净变动，单测沙箱缺表时自动回退）
const LEDGER_FALLBACK_STOCK_SUBQUERY = `(SELECT material_id, location_id, COALESCE(SUM(quantity), 0) as quantity, MAX(created_at) as updated_at FROM inventory_ledger GROUP BY material_id, location_id)`;
const FORMAL_BALANCE_STOCK_SUBQUERY = operationalLocationStockSubquery({
  includePending: false,
  withUpdatedAt: true,
  updatedAtAlias: 'updated_at',
});
const STOCK_SUBQUERY = operationalLocationStockSubquery({
  includePending: true,
  withUpdatedAt: true,
  updatedAtAlias: 'updated_at',
});
const SIMPLE_STOCK_SUBQUERY = STOCK_SUBQUERY;

async function runReportQueryWithStockFallback(connection, sqlText, params = []) {
  try {
    return await connection.query(sqlText, params);
  } catch (error) {
    if (isMissingPostingTableError(error)) {
      const formalSql = sqlText.split(STOCK_SUBQUERY).join(FORMAL_BALANCE_STOCK_SUBQUERY);
      try {
        return await connection.query(formalSql, params);
      } catch (innerError) {
        if (isMissingBalanceTableError(innerError)) {
          return await connection.query(
            sqlText.split(STOCK_SUBQUERY).join(LEDGER_FALLBACK_STOCK_SUBQUERY),
            params
          );
        }
        throw innerError;
      }
    }
    if (isMissingBalanceTableError(error)) {
      return await connection.query(
        sqlText.split(STOCK_SUBQUERY).join(LEDGER_FALLBACK_STOCK_SUBQUERY),
        params
      );
    }
    throw error;
  }
}

async function appendLedgerLocationScope(req, locationColumn, requestedLocationId, conditions, params) {
  const scope = await DataScopeService.getRequestScope(req);
  if (DataScopeService.isAllScope(scope)) return undefined;

  if (Number(scope?.type) === DataScopeService.DATA_SCOPE.CUSTOM) {
    const allowedIds = Array.isArray(scope.locationIds)
      ? scope.locationIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
      : [];
    if (!allowedIds.length) {
      conditions.push('1 = 0');
      return undefined;
    }
    if (requestedLocationId && !allowedIds.includes(Number(requestedLocationId))) {
      conditions.push('1 = 0');
      return undefined;
    }
    const placeholders = allowedIds.map(() => '?').join(', ');
    conditions.push(`${locationColumn} IN (${placeholders})`);
    params.push(...allowedIds);
  }
  return undefined;
}

const { getInventoryTransactionTypeText } = require('../../../constants/systemConstants');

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
    const materialScope = '';
    // 并行执行四组查询：基础统计、金额总计、分类金额 Top5、仓库金额（含待财务过账实时业务可用库存）
    const [statsResult, valueResult, categoryValueResult, locationValueResult] =
      await Promise.all([
        // 1. 基础数量统计
        executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
            SELECT
              (SELECT COUNT(id) FROM materials m WHERE 1 = 1${materialScope}) as total_items,
              (SELECT COUNT(DISTINCT location_id) FROM ${operationalLocationStockSubquery({
                includePending,
                havingClause: 'HAVING SUM(quantity) <> 0',
              })} loc_cnt) as total_locations,
              SUM(CASE WHEN max_qty < safety_stock OR max_qty IS NULL THEN 1 ELSE 0 END) as low_stock,
              SUM(CASE WHEN max_qty IS NULL OR max_qty <= 0 THEN 1 ELSE 0 END) as out_of_stock
            FROM (
              SELECT m.id, MAX(s.quantity) as max_qty, m.safety_stock
              FROM materials m
              LEFT JOIN ${operationalLocationStockSubquery({ includePending })} s ON m.id = s.material_id
              WHERE 1 = 1${materialScope}
              GROUP BY m.id, m.safety_stock
            ) AS stock_summary
          `,
        })),
        // 2. 库存总金额
        executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
            SELECT
              COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as totalValue
            FROM ${operationalMaterialStockSubquery({
              includePending,
              havingClause: 'HAVING SUM(op_mat_loc.quantity) > 0',
            })} current_stock
            LEFT JOIN materials m ON current_stock.material_id = m.id
          `,
        })),
        // 3. 按分类汇总金额 Top 5
        executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
            SELECT
              COALESCE(c.name, '未分类') as category_name,
              COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as total_value,
              COUNT(DISTINCT current_stock.material_id) as item_count
            FROM ${operationalMaterialStockSubquery({
              includePending,
              havingClause: 'HAVING SUM(op_mat_loc.quantity) > 0',
            })} current_stock
            LEFT JOIN materials m ON current_stock.material_id = m.id
            LEFT JOIN categories c ON m.category_id = c.id
            GROUP BY c.id, c.name
            ORDER BY total_value DESC
            LIMIT 5
          `,
        })),
        // 4. 按仓库汇总金额
        executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
            SELECT
              COALESCE(l.name, '未分配库位') as location_name,
              COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as total_value,
              COUNT(DISTINCT current_stock.material_id) as item_count
            FROM ${operationalLocationStockSubquery({
              includePending,
              havingClause: 'HAVING SUM(quantity) > 0',
            })} current_stock
            LEFT JOIN materials m ON current_stock.material_id = m.id
            LEFT JOIN locations l ON current_stock.location_id = l.id
            GROUP BY current_stock.location_id, l.name
            ORDER BY total_value DESC
          `,
        })),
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
  } catch (error) {
    logger.error('获取库存统计数据失败:', error);
    ResponseHandler.error(res, '获取库存统计数据失败', 'SERVER_ERROR', 500, error);
  }
};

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

    // 验证交易类型 - 支持分类别名（inbound/outbound/transfer/check）与细分业务类型
    const transactionTypeFilter = await resolveLedgerTransactionTypeFilter(
      transactionType,
      'inventory_ledger'
    );
    if (transactionTypeFilter && !transactionTypeFilter.isValid) {
      return ResponseHandler.error(res, '无效的交易类型', 'BAD_REQUEST', 400);
    }

    // 验证位置ID
    if (locationId && (isNaN(parseInt(locationId)) || parseInt(locationId) <= 0)) {
      return ResponseHandler.error(res, '无效的位置ID', 'BAD_REQUEST', 400);
    }

    // 构建查询条件 - 使用新的单表架构
    const conditions = [];
    const params = [];

    if (startDate) {
      conditions.push('inventory_ledger.transaction_date >= ?');
      params.push(startDate);
    }

    if (endDate) {
      conditions.push('inventory_ledger.transaction_date <= ?');
      params.push(endDate);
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

    if (transactionTypeFilter) {
      conditions.push(transactionTypeFilter.sql);
      params.push(...transactionTypeFilter.params);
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

    // 查询总记录数 - 含待财务过账业务流水
    const [countResult] = await executeWithOperationalFallback(
      connection,
      (includePending) => ({
        sql: `SELECT COUNT(*) as total
         FROM ${operationalLedgerUnionSubquery({ includePending })} inventory_ledger
         LEFT JOIN materials ON inventory_ledger.material_id = materials.id
         ${whereClause}`,
        params,
      }),
      'query'
    );

    const total = countResult[0].total;

    // 查询流水数据 - 含待财务过账业务流水
    const [transactions] = await executeWithOperationalFallback(
      connection,
      (includePending) => ({
        sql: `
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
            COALESCE(
              NULLIF(inventory_ledger.total_value, 0),
              ABS(COALESCE(inventory_ledger.quantity, 0)) *
                COALESCE(NULLIF(inventory_ledger.unit_cost, 0), materials.cost_price, 0),
              0
            ) as amount,
            DATE_FORMAT(COALESCE(inventory_ledger.transaction_date, DATE(inventory_ledger.created_at)), '%Y-%m-%d') as transactionDate,
            DATE_FORMAT(inventory_ledger.created_at, '%Y-%m-%d %H:%i:%s') as transactionTime,
            inventory_ledger.created_at as createdAt,
            ${includePending ? 'inventory_ledger.finance_status' : "'approved'"} as financeStatus,
            ${includePending ? 'inventory_ledger.source_table' : "'ledger'"} as source_table
          FROM
            ${operationalLedgerUnionSubquery({ includePending })} inventory_ledger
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
        `,
        params,
      }),
      'query'
    );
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
        amount: parseFloat(trans.amount || 0),
        transactionTypeText: transactionTypeName,
        transactionNo: trans.transactionNo || trans.referenceNo || '未知', // 优先使用transaction_no，其次使用reference_no
      };
    });

    // 性能优化：inventory_ledger 表已存储 before_quantity / after_quantity，
    // 直接使用 SQL 查询结果，不再逐物料查全量历史重算（消除 N+1 查询）。

    // 获取统计信息 - 重新计算正确的统计数据
    const statsConditions = [];
    const statsParams = [];

    if (startDate) {
      statsConditions.push('inventory_ledger.transaction_date >= ?');
      statsParams.push(startDate);
    }

    if (endDate) {
      statsConditions.push('inventory_ledger.transaction_date <= ?');
      statsParams.push(endDate);
    }

    if (materialName) {
      statsConditions.push(
        'inventory_ledger.material_id IN (SELECT id FROM materials WHERE name LIKE ? OR code LIKE ?)'
      );
      statsParams.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (transactionTypeFilter) {
      statsConditions.push(transactionTypeFilter.sql);
      statsParams.push(...transactionTypeFilter.params);
    }

    if (locationId) {
      statsConditions.push('inventory_ledger.location_id = ?');
      statsParams.push(locationId);
    }

    await appendLedgerLocationScope(
      req,
      'inventory_ledger.location_id',
      locationId,
      statsConditions,
      statsParams
    );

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

    // 查询所有统计数据 - 含待财务过账业务流水
    const [statsResult] = await executeWithOperationalFallback(
      connection,
      (includePending) => ({
        sql: `SELECT
           COUNT(*) as totalTransactions,
           SUM(CASE
             WHEN ${increasePlaceholders ? `inventory_ledger.transaction_type IN (${increasePlaceholders})` : '1=0'} THEN 1
             ELSE 0
           END) as inboundCount,
           SUM(CASE
             WHEN ${decreasePlaceholders ? `inventory_ledger.transaction_type IN (${decreasePlaceholders})` : '1=0'} THEN 1
             ELSE 0
           END) as outboundCount,
           SUM(CASE
             WHEN ${transferPlaceholders ? `inventory_ledger.transaction_type IN (${transferPlaceholders})` : '1=0'} THEN 1
             ELSE 0
           END) as transferCount,
           SUM(CASE
             WHEN LOWER(inventory_ledger.transaction_type) = 'check' OR LOWER(inventory_ledger.transaction_type) = '盘点' THEN 1
             ELSE 0
           END) as checkCount,
           SUM(ABS(inventory_ledger.quantity)) as totalQuantity,
           COALESCE(
             SUM(
               COALESCE(
                 NULLIF(inventory_ledger.total_value, 0),
                 ABS(COALESCE(inventory_ledger.quantity, 0)) *
                   COALESCE(NULLIF(inventory_ledger.unit_cost, 0), m_stats.cost_price, 0),
                 0
               )
             ),
             0
           ) as totalAmount,
           COUNT(DISTINCT inventory_ledger.operator) as uniqueOperators
         FROM ${operationalLedgerUnionSubquery({ includePending })} inventory_ledger
         LEFT JOIN materials m_stats ON inventory_ledger.material_id = m_stats.id
         ${whereClauseForStats}`,
        params: statsQueryParams,
      }),
      'query'
    );

    // 处理统计数据
    // 如果有交易类型筛选，在这里进行过滤
    let _filteredTransactions = formattedTransactions;
    if (transactionTypeFilter) {
      _filteredTransactions = formattedTransactions.filter((trans) =>
        transactionTypeFilter.codes.includes(trans.transactionType)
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
      totalAmount: Number(Number(statsResult[0].totalAmount || 0).toFixed(2)),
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

    if (startDate) {
      conditions.push('t.transaction_date >= ?');
      params.push(startDate);
    }

    if (endDate) {
      conditions.push('t.transaction_date <= ?');
      params.push(endDate);
    }

    if (materialName) {
      conditions.push('(m.name LIKE ? OR m.code LIKE ?)');
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    const statsTypeFilter = await resolveLedgerTransactionTypeFilter(transactionType, 't');
    if (statsTypeFilter) {
      conditions.push(statsTypeFilter.sql);
      params.push(...statsTypeFilter.params);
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
         DATE_FORMAT(t.transaction_date, '%Y-%m') as month,
         COALESCE(SUM(ABS(COALESCE(t.quantity, 0)) * COALESCE(t.unit_cost, 0)), 0) as amount
       FROM inventory_ledger t
       LEFT JOIN materials m ON t.material_id = m.id
       ${whereClause}
       GROUP BY DATE_FORMAT(t.transaction_date, '%Y-%m')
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
      dateRange.push(toLocalDateString(currentDate));
      currentDate.setDate(currentDate.getDate() + 1);
    }

    // 按日期查询各类型的交易数量 - 使用新的单表架构
    const [trendData] = await connection.query(
      `SELECT
         t.transaction_date as date,
         t.transaction_type,
         COUNT(*) as count
       FROM inventory_ledger t
       LEFT JOIN materials m ON t.material_id = m.id
       ${whereClause}
       GROUP BY t.transaction_date, t.transaction_type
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
        } else if (item.date instanceof Date || typeof item.date.toISOString === 'function') {
          dateStr = toLocalDateString(item.date);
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

// 使用统一的常量文件中的函数

// 导出库存报表

const exportInventoryReport = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      reportType = 'summary',
      materialName = '',
      categoryId = '',
      locationId = '',
      startDate = '',
      endDate = '',
    } = req.query;

    const allowedReportTypes = new Set(['summary', 'location', 'value', 'period', 'warning', 'aging']);
    const normalizedReportType = String(reportType || '').trim() || 'summary';
    if (!allowedReportTypes.has(normalizedReportType)) {
      return ResponseHandler.error(res, '不支持的库存报表类型', 'VALIDATION_ERROR', 400);
    }

    // 构建查询条件
    let whereClause = 'WHERE 1=1';
    const params = [];

    if (materialName) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)';
      params.push(`%${materialName}%`, `%${materialName}%`, `%${materialName}%`);
    }

    if (categoryId) {
      whereClause += ' AND m.category_id = ?';
      params.push(categoryId);
    }

    const baseMaterialWhereClause = whereClause;
    const baseMaterialParams = [...params];

    if (locationId && ['summary', 'location', 'value', 'aging'].includes(normalizedReportType)) {
      whereClause += ' AND s.location_id = ?';
      params.push(locationId);
    }

    let query = '';
    let reportData = [];

    if (normalizedReportType === 'summary') {
      // 库存汇总报表（按真实库位聚合，包含跨仓调拨库存）
      query = `
        SELECT
          m.code as 物料编码,
          m.name as 物料名称,
          m.specs as 规格,
          c.name as 类别,
          COALESCE(SUM(s.quantity), 0) as 库存数量,
          u.name as 单位,
          m.cost_price as 单价,
          COALESCE(SUM(s.quantity * m.cost_price), 0) as 总价值,
          COUNT(DISTINCT CASE WHEN s.quantity > 0 THEN s.location_id END) as 库位数量,
          m.min_stock as 安全库存
        FROM materials m
        LEFT JOIN (
          SELECT il.material_id, il.location_id, COALESCE(SUM(il.quantity), 0) as quantity
          FROM inventory_ledger il
          WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
          GROUP BY il.material_id, il.location_id
          HAVING SUM(il.quantity) > 0
        ) s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        GROUP BY m.id, m.code, m.name, m.specs, c.name, m.cost_price, u.name, m.min_stock
        HAVING COALESCE(SUM(s.quantity), 0) > 0
        ORDER BY m.code
      `;
    } else if (normalizedReportType === 'aging') {
      query = `
        SELECT
          m.code as 物料编码,
          m.name as 物料名称,
          m.specs as 规格,
          c.name as 类别,
          COALESCE(SUM(s.quantity), 0) as 库存数量,
          u.name as 单位,
          COALESCE(SUM(s.quantity) * IFNULL(m.cost_price, 0), 0) as 库存金额,
          DATE_FORMAT(MIN(first_in.date), '%Y-%m-%d') as 首次入库日期,
          COALESCE(DATEDIFF(NOW(), MIN(first_in.date)), 0) as 库龄天数
        FROM (
          SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
          FROM inventory_ledger il
          WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
          GROUP BY il.material_id, il.location_id
          HAVING SUM(il.quantity) > 0
        ) s
        LEFT JOIN materials m ON s.material_id = m.id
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
        ${whereClause}
        GROUP BY m.id, m.code, m.name, m.specs, c.name, m.cost_price, u.name
        HAVING COALESCE(SUM(s.quantity), 0) > 0
        ORDER BY 库龄天数 DESC, m.code
      `;
    } else if (normalizedReportType === 'location') {
      // 库存分布报表
      query = `
        SELECT
          m.code as 物料编码,
          m.name as 物料名称,
          m.specs as 规格,
          c.name as 类别,
          l.name as 仓库位置,
          COALESCE(s.quantity, 0) as 库存数量,
          u.name as 单位,
          m.cost_price as 单价,
          COALESCE(s.quantity * m.cost_price, 0) as 总价值,
          DATE_FORMAT(s.updated_at, '%Y-%m-%d %H:%i:%s') as 最后移动日期
        FROM materials m
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN locations l ON s.location_id = l.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code, l.name
      `;
    } else if (normalizedReportType === 'value') {
      // 库存价值报表
      query = `
        SELECT
          c.name as 物料类别,
          COUNT(DISTINCT m.id) as 物料数量,
          COALESCE(SUM(s.quantity), 0) as 总库存量,
          COALESCE(SUM(s.quantity * m.cost_price), 0) as 总价值,
          COALESCE(AVG(m.cost_price), 0) as 平均单价
        FROM categories c
        LEFT JOIN materials m ON c.id = m.category_id
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        ${whereClause}
        GROUP BY c.id, c.name
        ORDER BY 总价值 DESC
      `;
    } else if (normalizedReportType === 'period') {
      // 期间库存报表（不包含无别名 s 的 location 条件，由 calculatePeriodInventoryBatch 按库位计算）
      params.length = 0;
      params.push(...baseMaterialParams);
      query = `
        SELECT
          m.id,
          m.code as materialCode,
          m.name as materialName,
          m.specs as specification,
          c.name as categoryName,
          u.name as unitName,
          m.cost_price as unitPrice
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${baseMaterialWhereClause}
        ORDER BY m.code
      `;
    } else if (normalizedReportType === 'warning') {
      // 低库存预警报表
      const warningLocationSql = locationId ? 'WHERE current_stock.location_id = ?' : '';
      params.length = 0;
      if (locationId) params.push(locationId);
      params.push(...baseMaterialParams);
      query = `
        SELECT
          m.code as '物料编码',
          m.name as '物料名称',
          m.specs as '规格',
          c.name as '类别',
          COALESCE(stock_summary.total_quantity, 0) as '当前库存',
          m.min_stock as '安全库存',
          (COALESCE(stock_summary.total_quantity, 0) - m.min_stock) as '差额',
          (m.min_stock - COALESCE(stock_summary.total_quantity, 0)) as '建议采购',
          u.name as '单位',
          DATE_FORMAT(lp.last_purchase_date, '%Y-%m-%d') as '最后采购日期',
          CASE
            WHEN COALESCE(stock_summary.total_quantity, 0) = 0 THEN '紧急'
            WHEN COALESCE(stock_summary.total_quantity, 0) < m.min_stock * 0.5 THEN '警告'
            ELSE '关注'
          END as '预警等级'
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          ${warningLocationSql}
          GROUP BY material_id
        ) stock_summary ON m.id = stock_summary.material_id
        LEFT JOIN (
          SELECT material_id, MAX(COALESCE(transaction_date, DATE(created_at))) as last_purchase_date
          FROM inventory_ledger
          WHERE quantity > 0 AND transaction_type IN ('purchase_inbound', 'inbound', '采购入库')
          GROUP BY material_id
        ) lp ON m.id = lp.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${baseMaterialWhereClause}
          AND m.min_stock > 0
          AND (stock_summary.total_quantity < m.min_stock OR stock_summary.total_quantity IS NULL)
        ORDER BY 当前库存 ASC, m.code
      `;
    }

    const [rows] = await runReportQueryWithStockFallback(connection, query, params);
    reportData = rows;

    if (reportData.length === 0) {
      return ResponseHandler.error(res, '没有找到符合条件的数据', 'BAD_REQUEST', 400);
    }

    // 如果是期间库存报表，需要计算实际的期间数据
    if (normalizedReportType === 'period') {
      const periodMap = await calculatePeriodInventoryBatch(
        connection,
        reportData.map((row) => row.id),
        startDate,
        endDate,
        locationId
      );
      reportData = reportData.map((row) => {
        const { id, ...rest } = row;
        const periodData = periodMap.get(String(id)) || buildEmptyPeriodInventory();

        return {
          物料编码: rest.materialCode,
          物料名称: rest.materialName,
          规格: rest.specification,
          类别: rest.categoryName,
          单位: rest.unitName,
          单价: rest.unitPrice,
          期初数量: periodData.beginningQuantity,
          期初金额: periodData.beginningValue,
          本期收入数量: periodData.inboundQuantity,
          本期收入金额: periodData.inboundValue,
          本期发出数量: periodData.outboundQuantity,
          本期发出金额: periodData.outboundValue,
          期末数量: periodData.endingQuantity,
          期末金额: periodData.endingValue,
          库存周转率: periodData.turnoverRate,
          库存周转天数: periodData.turnoverDays,
        };
      });
    }

    // 创建工作簿和工作表
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();

    // 根据报表类型设置工作表名称
    let sheetName = '库存报表';
    switch (normalizedReportType) {
      case 'summary':
        sheetName = '库存汇总报表';
        break;
      case 'location':
        sheetName = '库存分布报表';
        break;
      case 'value':
        sheetName = '库存价值报表';
        break;
      case 'period':
        sheetName = '期间库存报表';
        break;
      case 'aging':
        sheetName = '库龄分析报表';
        break;
      case 'warning':
        sheetName = '低库存预警报表';
        break;
    }

    const worksheet = workbook.addWorksheet(sheetName);

    // 根据报表类型设置列
    const headers = Object.keys(reportData[0] || {});
    const colWidths =
      normalizedReportType === 'summary'
        ? [15, 30, 20, 15, 12, 8, 12, 15, 10, 12]
        : normalizedReportType === 'location'
          ? [15, 30, 20, 15, 15, 12, 8, 12, 15, 20]
          : normalizedReportType === 'value'
            ? [20, 12, 15, 18, 12]
            : normalizedReportType === 'aging'
              ? [15, 30, 20, 15, 12, 8, 15, 14, 12]
              : [15, 30, 20, 15, 12, 8, 12, 10];

    worksheet.columns = headers.map((header, index) => ({
      header,
      key: header,
      width: colWidths[index] || 15,
    }));

    // 添加数据
    reportData.forEach((row) => {
      worksheet.addRow(row);
    });

    // 将工作簿写入缓冲区
    const buf = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    // 使用英文文件名避免编码问题
    let fileName = 'inventory_report.xlsx';
    switch (normalizedReportType) {
      case 'summary':
        fileName = 'inventory_summary_report.xlsx';
        break;
      case 'location':
        fileName = 'inventory_location_report.xlsx';
        break;
      case 'value':
        fileName = 'inventory_value_report.xlsx';
        break;
      case 'period':
        fileName = 'inventory_period_report.xlsx';
        break;
      case 'aging':
        fileName = 'inventory_aging_report.xlsx';
        break;
      case 'warning':
        fileName = 'inventory_warning_report.xlsx';
        break;
    }

    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);

    // 发送响应
    res.send(buf);
  } catch (error) {
    logger.error('导出库存报表失败:', error);
    ResponseHandler.error(res, '导出库存报表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 导出库存流水报表

const exportTransactionReport = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const {
      startDate,
      endDate,
      materialName = '',
      transactionType = '',
      locationId = '',
    } = req.query;

    const transactionTypeFilter = await resolveLedgerTransactionTypeFilter(
      transactionType,
      'inventory_ledger'
    );
    if (transactionTypeFilter && !transactionTypeFilter.isValid) {
      return ResponseHandler.error(res, '无效的交易类型', 'BAD_REQUEST', 400);
    }

    // 构建查询条件
    const conditions = [];
    const params = [];

    if (startDate) {
      conditions.push('inventory_ledger.transaction_date >= ?');
      params.push(startDate);
    }

    if (endDate) {
      conditions.push('inventory_ledger.transaction_date <= ?');
      params.push(endDate);
    }

    if (materialName) {
      conditions.push('(materials.name LIKE ? OR materials.code LIKE ?)');
      params.push(`%${materialName}%`, `%${materialName}%`);
    }

    if (transactionTypeFilter) {
      conditions.push(transactionTypeFilter.sql);
      params.push(...transactionTypeFilter.params);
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

    // 查询流水数据，无分页限制
    const [rawTransactions] = await connection.query(
      `SELECT
         inventory_ledger.reference_no,
         inventory_ledger.created_at,
         inventory_ledger.transaction_date,
         inventory_ledger.material_id,
         inventory_ledger.location_id,
         materials.code as material_code,
         materials.name as material_name,
         materials.specs,
         inventory_ledger.transaction_type,
         inventory_ledger.quantity,
         units.name as unit_name,
         locations.name as location_name,
         inventory_ledger.reference_type,
         CASE
          WHEN inventory_ledger.operator = 'system' THEN '系统'
          ELSE COALESCE(users.real_name, users.username, inventory_ledger.operator)
        END as operator,
         inventory_ledger.remark,
         inventory_ledger.before_quantity,
         inventory_ledger.after_quantity,
         inventory_ledger.unit_cost,
         inventory_ledger.total_value,
         materials.cost_price as material_cost_price
       FROM inventory_ledger
       LEFT JOIN materials ON inventory_ledger.material_id = materials.id
       LEFT JOIN locations ON inventory_ledger.location_id = locations.id
       LEFT JOIN units ON inventory_ledger.unit_id = units.id
       LEFT JOIN users ON inventory_ledger.operator = users.username
       ${whereClause}
       ORDER BY inventory_ledger.transaction_date ASC, inventory_ledger.id ASC
       LIMIT 10000`,
      params
    );

    if (!rawTransactions || rawTransactions.length === 0) {
      return ResponseHandler.error(res, '未找到符合条件的流水记录', 'NOT_FOUND', 404);
    }

    // 按物料和位置分组，计算变动前后数量
    const materialLocationMap = {};
    for (const trans of rawTransactions) {
      const key = `${trans.material_id}_${trans.location_id}`;
      if (!materialLocationMap[key]) {
        materialLocationMap[key] = [];
      }
      materialLocationMap[key].push(trans);
    }

    // 计算每条记录的变动前后数量（使用高精度计算避免浮点误差）
    Object.values(materialLocationMap).forEach((records) => {
      let runningTotal = 0;
      for (const record of records) {
        // 设置变动前数量
        record.before_quantity = runningTotal;

        // 根据交易类型调整runningTotal
        if (record.transaction_type === 'inbound') {
          runningTotal = Precision.add(runningTotal, record.quantity);
        } else if (record.transaction_type === 'outbound') {
          runningTotal =
            Number(record.quantity) < 0
              ? Precision.add(runningTotal, record.quantity)
              : Precision.sub(runningTotal, record.quantity);
        } else {
          runningTotal = Precision.add(runningTotal, record.quantity);
        }

        // 设置变动后数量
        record.after_quantity = runningTotal;

        const unitCost =
          Number(record.unit_cost || 0) > 0
            ? Number(record.unit_cost)
            : Number(record.material_cost_price || 0);
        record.amount =
          Number(record.total_value || 0) > 0
            ? Number(record.total_value)
            : Number((Math.abs(Number(record.quantity || 0)) * unitCost).toFixed(2));
      }
    });

    // 按原始顺序重新排序
    rawTransactions.sort(
      (a, b) =>
        new Date(a.transaction_date || a.created_at) - new Date(b.transaction_date || b.created_at)
    );

    // 格式化数据，添加中文标题
    const inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');
    const transactions = rawTransactions.map((t) => ({
      流水编号: t.reference_no,
      交易时间: new Date(t.created_at).toLocaleString(),
      物料编码: t.material_code,
      物料名称: t.material_name,
      规格: t.specs,
      流水类型:
        inventoryTypeMap[t.transaction_type] || getInventoryTransactionTypeText(t.transaction_type),
      数量: t.quantity,
      变动前数量: t.before_quantity,
      变动后数量: t.after_quantity,
      金额: t.amount,
      单位: t.unit_name,
      仓库位置: t.location_name,
      关联单据类型: t.reference_type,
      操作人: t.operator,
      备注: t.remark,
    }));

    // 创建工作簿和工作表
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('库存流水');

    // 设置列
    worksheet.columns = [
      { header: '流水编号', key: '流水编号', width: 15 },
      { header: '交易时间', key: '交易时间', width: 20 },
      { header: '物料编码', key: '物料编码', width: 15 },
      { header: '物料名称', key: '物料名称', width: 30 },
      { header: '规格', key: '规格', width: 20 },
      { header: '流水类型', key: '流水类型', width: 10 },
      { header: '数量', key: '数量', width: 10 },
      { header: '变动前数量', key: '变动前数量', width: 12 },
      { header: '变动后数量', key: '变动后数量', width: 12 },
      { header: '金额', key: '金额', width: 12 },
      { header: '单位', key: '单位', width: 8 },
      { header: '仓库位置', key: '仓库位置', width: 15 },
      { header: '关联单据类型', key: '关联单据类型', width: 15 },
      { header: '操作人', key: '操作人', width: 10 },
      { header: '备注', key: '备注', width: 30 },
    ];

    // 添加数据
    transactions.forEach((row) => {
      worksheet.addRow(row);
    });

    // 将工作簿写入缓冲区
    const buf = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );

    // 使用最简单的固定文件名避免任何编码问题
    res.setHeader('Content-Disposition', 'attachment; filename="inventory_ledger.xlsx"');

    // 发送响应
    res.send(buf);
  } catch (error) {
    logger.error('导出库存流水报表失败:', error);
    ResponseHandler.error(res, '导出库存流水报表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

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

    const allowedReportTypes = new Set(['summary', 'aging', 'period', 'location', 'value', 'warning']);
    const normalizedReportType = String(reportType || '').trim() || 'summary';
    if (!allowedReportTypes.has(normalizedReportType)) {
      return ResponseHandler.error(res, '不支持的库存报表类型', 'VALIDATION_ERROR', 400);
    }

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

    const baseMaterialWhereClause = whereClause;
    const baseMaterialParams = [...params];

    if (locationId && ['location', 'value'].includes(normalizedReportType)) {
      whereClause += ' AND s.location_id = ?';
      params.push(locationId);
    }

    let query = '';
    let countQuery = '';
    let statisticsData = {};
    let periodAllMaterialsQuery = '';
    let periodAllMaterialsParams = [];

    // 根据报表类型构建不同的查询
    if (normalizedReportType === 'summary') {
      // 汇总报表 - 按物料汇总（不限制默认库位，完整统计跨仓调拨后的库存）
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
          SELECT current_stock.material_id
          FROM (
            SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
            GROUP BY il.material_id, il.location_id
            HAVING quantity > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
          LEFT JOIN categories c ON m.category_id = c.id
          ${reportWhereClause}
          GROUP BY current_stock.material_id
          HAVING SUM(current_stock.quantity) > 0
        ) stock_summary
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
          WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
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

      params.length = 0;
      params.push(...reportParams);
    } else if (normalizedReportType === 'aging') {
      // 库龄分析报表 - 按物料最早入库时间计算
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
          SELECT current_stock.material_id
          FROM (
            SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
            GROUP BY il.material_id, il.location_id
            HAVING quantity > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
          LEFT JOIN categories c ON m.category_id = c.id
          ${reportWhereClause}
          GROUP BY current_stock.material_id
          HAVING SUM(current_stock.quantity) > 0
        ) aging_summary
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
          WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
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

      params.length = 0;
      params.push(...reportParams);
    } else if (normalizedReportType === 'period') {
      params.length = 0;
      params.push(...baseMaterialParams);
      countQuery = `
        SELECT COUNT(DISTINCT m.id) as total
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        ${baseMaterialWhereClause}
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
        ${baseMaterialWhereClause}
        ORDER BY m.code
        LIMIT ${limit} OFFSET ${offset}
      `;
      periodAllMaterialsQuery = `
        SELECT m.id
        FROM materials m
        LEFT JOIN categories c ON m.category_id = c.id
        ${baseMaterialWhereClause}
      `;
      periodAllMaterialsParams = [...baseMaterialParams];
    } else if (normalizedReportType === 'location') {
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
    } else if (normalizedReportType === 'value') {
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
          COALESCE(SUM(s.quantity * m.cost_price) / NULLIF((SELECT SUM(s2.quantity * m2.cost_price) FROM ${SIMPLE_STOCK_SUBQUERY} as s2 JOIN materials m2 ON s2.material_id = m2.id), 0) * 100, 0) as valuePercent
        FROM categories c
        LEFT JOIN materials m ON c.id = m.category_id
        LEFT JOIN ${STOCK_SUBQUERY} s ON m.id = s.material_id
        ${whereClause}
        GROUP BY c.id, c.name
        ORDER BY totalValue DESC
        LIMIT ${limit} OFFSET ${offset}
      `;
    } else if (normalizedReportType === 'warning') {
      // 低库存预警报表
      const warningLocationSql = locationId ? 'WHERE current_stock.location_id = ?' : '';
      params.length = 0;
      if (locationId) params.push(locationId);
      params.push(...baseMaterialParams);

      countQuery = `
        SELECT COUNT(*) as total
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          ${warningLocationSql}
          GROUP BY material_id
        ) s ON m.id = s.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        ${baseMaterialWhereClause}
          AND m.min_stock > 0
          AND (s.total_quantity < m.min_stock OR s.total_quantity IS NULL)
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
          DATE_FORMAT(lp.last_purchase_date, '%Y-%m-%d') as lastPurchaseDate,
          CASE
            WHEN COALESCE(s.total_quantity, 0) = 0 THEN 'critical'
            WHEN COALESCE(s.total_quantity, 0) < m.min_stock * 0.5 THEN 'high'
            ELSE 'medium'
          END as warningLevel
        FROM materials m
        LEFT JOIN (
          SELECT material_id, SUM(quantity) as total_quantity
          FROM ${STOCK_SUBQUERY} as current_stock
          ${warningLocationSql}
          GROUP BY material_id
        ) s ON m.id = s.material_id
        LEFT JOIN (
          SELECT material_id, MAX(COALESCE(transaction_date, DATE(created_at))) as last_purchase_date
          FROM inventory_ledger
          WHERE quantity > 0 AND transaction_type IN ('purchase_inbound', 'inbound', '采购入库')
          GROUP BY material_id
        ) lp ON m.id = lp.material_id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${baseMaterialWhereClause}
          AND m.min_stock > 0
          AND (s.total_quantity < m.min_stock OR s.total_quantity IS NULL)
        ORDER BY gap ASC
        LIMIT ${limit} OFFSET ${offset}
      `;
    }

    // 执行查询 - 使用query而不是execute，并确保正确传递参数
    const [countResult] = await runReportQueryWithStockFallback(connection, countQuery, params); // params 不再包含 limit 和 offset
    const [items] = await runReportQueryWithStockFallback(connection, query, params);

    // 处理不同类型的报表数据
    let updatedItems = [];

    if (normalizedReportType === 'period') {
      const [allMaterialRows] = await connection.query(
        periodAllMaterialsQuery,
        periodAllMaterialsParams
      );
      const allMaterialIds = allMaterialRows.map((row) => row.id);
      const fullPeriodMap = await calculatePeriodInventoryBatch(
        connection,
        allMaterialIds,
        startDate,
        endDate,
        locationId
      );
      updatedItems = items.map((item) => ({
        ...item,
        ...(fullPeriodMap.get(String(item.id)) || buildEmptyPeriodInventory()),
      }));
      const allPeriodItems = allMaterialIds.map(
        (id) => fullPeriodMap.get(String(id)) || buildEmptyPeriodInventory()
      );
      statisticsData = calculatePeriodStatistics(allPeriodItems);
    } else {
      updatedItems = items;

      if (['summary', 'aging', 'location', 'value', 'warning'].includes(normalizedReportType)) {
        let statsWhere = 'WHERE 1=1';
        const statsQueryParams = [];
        if (materialName) {
          statsWhere += ' AND (m.name LIKE ? OR m.code LIKE ? OR m.specs LIKE ?)';
          statsQueryParams.push(`%${materialName}%`, `%${materialName}%`, `%${materialName}%`);
        }
        if (categoryId) {
          statsWhere += ' AND m.category_id = ?';
          statsQueryParams.push(categoryId);
        }
        if (locationId) {
          statsWhere += ' AND current_stock.location_id = ?';
          statsQueryParams.push(locationId);
        }

        const [statsResult] = await connection.query(
          `
          SELECT
            COUNT(DISTINCT m.id) as totalItems,
            COALESCE(SUM(current_stock.quantity * IFNULL(m.cost_price, 0)), 0) as totalValue,
            COUNT(DISTINCT current_stock.location_id) as totalLocations,
            SUM(CASE WHEN IFNULL(m.min_stock, 0) > 0 AND current_stock.quantity < m.min_stock THEN 1 ELSE 0 END) as lowStock
          FROM (
            SELECT il.material_id, il.location_id, SUM(il.quantity) as quantity
            FROM inventory_ledger il
            WHERE COALESCE(il.batch_number, '') <> '__LOCATION_LOCK__'
            GROUP BY il.material_id, il.location_id
            HAVING quantity > 0
          ) current_stock
          LEFT JOIN materials m ON current_stock.material_id = m.id
          ${statsWhere}
        `,
          statsQueryParams
        );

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
       AND transaction_date < ?
       ${locationCondition}
       ORDER BY transaction_date DESC, id DESC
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
       AND transaction_date >= ? AND transaction_date <= ?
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
       AND transaction_date >= ? AND transaction_date <= ?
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
          ROW_NUMBER() OVER (PARTITION BY il.material_id ORDER BY il.transaction_date DESC, il.id DESC) as row_num
        FROM inventory_ledger il
        LEFT JOIN materials m ON il.material_id = m.id
        WHERE il.material_id IN (?)
          AND il.transaction_date < ?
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
        AND il.transaction_date >= ?
        AND il.transaction_date <= ?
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
    let whereClause = 'WHERE t.transaction_date >= ? AND t.transaction_date <= ?';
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

    const ledgerTypeFilter = await resolveLedgerTransactionTypeFilter(transactionType, 't');
    if (ledgerTypeFilter) {
      whereClause += ` AND ${ledgerTypeFilter.sql}`;
      params.push(...ledgerTypeFilter.params);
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
      ORDER BY t.transaction_date DESC, t.id DESC, m.code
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

    // 计算全量筛选汇总统计（而非仅对当前分页切片求和）
    const [ledgerStatsRows] = await connection.query(
      `
      SELECT
        COALESCE(SUM(CASE WHEN t.quantity > 0 THEN t.quantity ELSE 0 END), 0) as totalInQuantity,
        COALESCE(SUM(CASE WHEN t.quantity > 0 THEN COALESCE(NULLIF(t.total_value, 0), t.quantity * COALESCE(NULLIF(t.unit_cost, 0), m.cost_price, 0)) ELSE 0 END), 0) as totalInValue,
        COALESCE(SUM(CASE WHEN t.quantity < 0 THEN ABS(t.quantity) ELSE 0 END), 0) as totalOutQuantity,
        COALESCE(SUM(CASE WHEN t.quantity < 0 THEN COALESCE(NULLIF(t.total_value, 0), ABS(t.quantity) * COALESCE(NULLIF(t.unit_cost, 0), m.cost_price, 0)) ELSE 0 END), 0) as totalOutValue
      FROM inventory_ledger t
      LEFT JOIN materials m ON t.material_id = m.id
      LEFT JOIN categories c ON m.category_id = c.id
      LEFT JOIN locations l ON t.location_id = l.id
      ${whereClause}
    `,
      params
    );
    const ledgerStatsRow = ledgerStatsRows[0] || {};
    const statistics = {
      totalTransactions: countResult[0].total,
      totalInQuantity: parseFloat(ledgerStatsRow.totalInQuantity || 0),
      totalInValue: parseFloat(ledgerStatsRow.totalInValue || 0),
      totalOutQuantity: parseFloat(ledgerStatsRow.totalOutQuantity || 0),
      totalOutValue: parseFloat(ledgerStatsRow.totalOutValue || 0),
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
      whereClause += ' AND l.transaction_date >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      whereClause += ' AND l.transaction_date <= ?';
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
      ORDER BY l.transaction_date DESC, l.id DESC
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
      limit,
      pageSize,
      materialId,
      locationId,
      transactionType,
      startDate,
      endDate,
    } = req.query;
    const materialSearch = String(
      req.query.materialName || req.query.search || req.query.keyword || ''
    ).trim();
    const pagination = parsePagination(page, limit ?? pageSize ?? 20, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });

    // 构建查询条件
    let whereClause = 'WHERE 1=1';
    const queryParams = [];

    if (materialId) {
      whereClause += ' AND l.material_id = ?';
      queryParams.push(materialId);
    }

    if (materialSearch) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ?)';
      queryParams.push(`%${materialSearch}%`, `%${materialSearch}%`);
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

    const detailExportTypeFilter = await resolveLedgerTransactionTypeFilter(transactionType, 'l');
    if (detailExportTypeFilter) {
      whereClause += ` AND ${detailExportTypeFilter.sql}`;
      queryParams.push(...detailExportTypeFilter.params);
    }

    if (startDate) {
      whereClause += ' AND l.transaction_date >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      whereClause += ' AND l.transaction_date <= ?';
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
      ORDER BY l.transaction_date DESC, l.id DESC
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
// 统一的库存充足性检查

module.exports = {
  _insertInventoryLedgerLocal,
  _getStockStatistics,
  getTransactionList,
  getTransactionStats,
  exportInventoryReport,
  exportTransactionReport,
  getInventoryReport,
  calculatePeriodInventory,
  getInventoryLedger,
  getMaterialLedger,
  getMovements,
};
