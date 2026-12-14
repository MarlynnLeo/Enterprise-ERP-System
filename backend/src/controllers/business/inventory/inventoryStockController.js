/**
 * inventoryController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const { validateRequiredFields } = require('../../../utils/validationHelper');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const dayjs = require('dayjs');

const db = require('../../../config/db');
const InventoryService = require('../../../services/InventoryService');
const BusinessTypeService = require('../../../services/BusinessTypeService');
const { getCurrentUserName } = require('../../../utils/userHelper');
const { createImportBatchNumber } = require('../../../utils/inventoryImportBatch');
const {
  executeWithOperationalFallback,
  operationalLocationStockSubquery,
  operationalMaterialStockSubquery,
  operationalLedgerUnionSubquery,
} = require('../../../utils/operationalStockSql');

const {
  getInventoryTransactionTypeText,
  generateStatusCaseSQL,
  INVENTORY_TRANSACTION_TYPES,
  INVENTORY_TRANSACTION_GROUPS,
} = require('../../../constants/systemConstants');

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

const getStockList = async (req, res) => {
  try {
    const q = mapKeysToSnake(req.query || {});
    const {
      page = 1,
      limit,
      page_size,
      search: rawSearch = '',
      keyword = '',
      material_code = '',
      in_stock = '',
      location_id = '',
      category_id = '',
      stock_status = '', // 库存状态: normal(正常), low(低库存), zero(零库存)
      min_quantity = '', // 最小库存数量
      max_quantity = '', // 最大库存数量
      start_date = '', // 更新时间开始
      end_date = '', // 更新时间结束
      sort_field = 'updated_at', // 排序字段
      sort_order = 'DESC', // 排序方向: ASC, DESC
    } = { ...req.query, ...q };
    const search = rawSearch || keyword || '';
    const pagination = parsePagination(page, limit ?? page_size ?? 20, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });
    if (typeof material_code !== 'string' || material_code.length > 200) {
      return ResponseHandler.error(res, '物料编码格式无效', 'VALIDATION_ERROR', 400);
    }
    if (!['', true, false, 'true', 'false'].includes(in_stock)) {
      return ResponseHandler.error(res, '库存状态格式无效', 'VALIDATION_ERROR', 400);
    }

    // 构建WHERE条件
    const whereConditions = [];
    const queryParams = [];
    if (material_code.trim()) {
      whereConditions.push('m.code = ?');
      queryParams.push(material_code.trim());
    }
    if (in_stock === true || in_stock === 'true') {
      whereConditions.push('current_stock.quantity > 0');
    } else if (in_stock === false || in_stock === 'false') {
      whereConditions.push('current_stock.quantity <= 0');
    }
    if (search && search.trim()) {
      whereConditions.push('(m.code LIKE ? OR m.name LIKE ? OR m.specs LIKE ?)');
      queryParams.push(`%${search.trim()}%`, `%${search.trim()}%`, `%${search.trim()}%`);
    }

    if (location_id && location_id !== '') {
      whereConditions.push('current_stock.location_id = ?');
      queryParams.push(location_id);
    }

    if (category_id && category_id !== '') {
      whereConditions.push('m.category_id = ?');
      queryParams.push(category_id);
    }

    // 库存数量范围筛选
    if (min_quantity && min_quantity !== '') {
      whereConditions.push('current_stock.quantity >= ?');
      queryParams.push(parseFloat(min_quantity));
    }

    if (max_quantity && max_quantity !== '') {
      whereConditions.push('current_stock.quantity <= ?');
      queryParams.push(parseFloat(max_quantity));
    }

    // 更新时间范围筛选
    if (start_date && start_date !== '') {
      whereConditions.push('current_stock.last_updated >= ?');
      queryParams.push(start_date);
    }

    if (end_date && end_date !== '') {
      whereConditions.push('current_stock.last_updated <= ?');
      queryParams.push(end_date + ' 23:59:59');
    }

    // 库存状态筛选
    if (stock_status && stock_status !== '') {
      // 允许查询零库存，如果是查询非零库存，子查询已经过滤了 <= 0 的情况
      // 但为了支持 'zero' 状态，我们需要调整子查询逻辑，或者在这里处理
      // 注意：当前子查询 `HAVING SUM(quantity) > 0` 已经排除了零库存
      // 如果要支持零库存，子查询条件必须放宽，或者我们需要更改架构
      // 鉴于现有架构，我们假设 'zero' 是指 "当前显示的项目中库存为0的" (虽然子查询过滤了)
      // 或者我们需要修改子查询。

      // 更好的做法：根据 stock_status 动态构建 WHERE 条件

      if (stock_status === 'zero') {
        // 零库存: 数量为0
        whereConditions.push('current_stock.quantity = 0');
      } else if (stock_status === 'low') {
        // 低库存: (0 < 数量 <= 最低库存) 且 最低库存 > 0
        whereConditions.push('current_stock.quantity > 0');
        whereConditions.push('current_stock.quantity <= IFNULL(m.min_stock, 0)');
        whereConditions.push('IFNULL(m.min_stock, 0) > 0');
      } else if (stock_status === 'normal') {
        whereConditions.push('current_stock.quantity > 0');
        // 正常: 数量 > 最低库存 或 最低库存为0
        whereConditions.push(
          '(current_stock.quantity > IFNULL(m.min_stock, 0) OR IFNULL(m.min_stock, 0) = 0)'
        );
      }
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // 构建排序子句
    const allowedSortFields = {
      material_code: 'm.code',
      materialCode: 'm.code',
      material_name: 'm.name',
      materialName: 'm.name',
      quantity: 'current_stock.quantity',
      updated_at: 'current_stock.last_updated',
      updatedAt: 'current_stock.last_updated',
      location_name: 'l.name',
      locationName: 'l.name',
      category_name: 'c.name',
      categoryName: 'c.name',
    };
    const sortColumn = allowedSortFields[sort_field] || 'current_stock.last_updated';
    const sortDirection = sort_order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
    const orderByClause = `ORDER BY ${sortColumn} ${sortDirection}`;

    // 动态调整子查询的 HAVING 条件
    // 当用户主动搜索或筛选时，不隐藏负库存（用户需要能找到负库存的物料来处理异常）
    // 仅在默认无筛选的列表首页隐藏零/负库存
    const hasActiveFilter =
      material_code.trim() ||
      in_stock !== '' ||
      (search && search.trim()) ||
      (location_id && location_id !== '') ||
      (category_id && category_id !== '') ||
      (start_date && start_date !== '') ||
      (end_date && end_date !== '') ||
      (min_quantity !== '' && min_quantity !== undefined) ||
      (max_quantity !== '' && max_quantity !== undefined);
    let subqueryHaving = hasActiveFilter ? '' : 'HAVING SUM(quantity) > 0';

    if (stock_status === 'zero') {
      subqueryHaving = 'HAVING SUM(quantity) = 0';
    } else if (stock_status === 'negative') {
      subqueryHaving = 'HAVING SUM(quantity) < 0';
    }

    // 使用统一业务可用库存（正式余额 + 待财务过账净变动）计算当前库存
    const buildListQuery = (includePending) => ({
      sql: `
        SELECT
          CONCAT(current_stock.material_id, '_', current_stock.location_id) as id,
          current_stock.material_id as material_id,
          m.name as material_name,
          m.code as material_code,
          m.specs as specification,
          u.name as unit_name,
          c.name as category_name,
          current_stock.location_id as location_id,
          l.name as location_name,
          current_stock.quantity as quantity,
          IFNULL(m.cost_price, 0) as unit_price,
          current_stock.quantity * IFNULL(m.cost_price, 0) as total_amount,
          current_stock.last_updated as updated_at,
          IFNULL(m.min_stock, 0) as min_stock,
          IFNULL(m.max_stock, 0) as max_stock
        FROM ${operationalLocationStockSubquery({
          includePending,
          withUpdatedAt: true,
          havingClause: subqueryHaving,
        })} current_stock
        LEFT JOIN materials m ON current_stock.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN locations l ON current_stock.location_id = l.id
        ${whereClause}
        ${orderByClause}
        LIMIT ${pagination.limit} OFFSET ${pagination.offset}
      `,
      params: queryParams,
    });

    const buildCountQuery = (includePending) => ({
      sql: `
        SELECT COUNT(*) as total
        FROM ${operationalLocationStockSubquery({
          includePending,
          withUpdatedAt: true,
          havingClause: subqueryHaving,
        })} current_stock
        LEFT JOIN materials m ON current_stock.material_id = m.id
        LEFT JOIN categories c ON m.category_id = c.id
        ${whereClause}
      `,
      params: queryParams,
    });

    const [[countResult], [stocks]] = await Promise.all([
      executeWithOperationalFallback(db.pool, buildCountQuery),
      executeWithOperationalFallback(db.pool, buildListQuery),
    ]);
    const total = countResult[0].total;

    // 移除之前的内存过滤逻辑

    // HTTP 边界出参 camelCase
    ResponseHandler.paginated(
      res,
      stocks,
      total,
      pagination.page,
      pagination.pageSize,
      '获取库存列表成功'
    );
  } catch (error) {
    logger.error('获取库存列表失败:', error);
    ResponseHandler.error(res, '获取库存列表失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取出库单列表

const getStockRecords = async (req, res) => {
  try {
    const { id } = req.params;
    let materialId, locationId;

    // 判断ID是否为复合ID（material_id_location_id格式）
    if (id.includes('_')) {
      // 如果是复合ID，分解出物料ID和仓库ID
      const [matId, locId] = id.split('_');
      materialId = matId;
      locationId = locId;

      // 验证物料和仓库是否存在
      const checkMaterialQuery =
        'SELECT id, location_id FROM materials WHERE id = ? AND deleted_at IS NULL';
      const [materialResult] = await db.pool.execute(checkMaterialQuery, [materialId]);

      if (materialResult.length === 0) {
        return ResponseHandler.error(res, '物料不存在', 'NOT_FOUND', 404);
      }

      // 如果获取的location_id与物料表中的默认位置不符，使用物料的默认位置
      if (String(materialResult[0].location_id) !== String(locationId)) {
        locationId = materialResult[0].location_id;
      }

      const checkLocationQuery = 'SELECT id FROM locations WHERE id = ? AND deleted_at IS NULL';
      const [locationResult] = await db.pool.execute(checkLocationQuery, [locationId]);

      if (locationResult.length === 0) {
        return ResponseHandler.error(res, '仓库不存在', 'NOT_FOUND', 404);
      }
    } else {
      // 在新架构中，直接使用物料ID
      // 检查是否为物料ID
      const checkMaterialQuery = `
        SELECT id, location_id FROM materials WHERE id = ? AND deleted_at IS NULL
      `;
      const [checkMaterialResult] = await db.pool.execute(checkMaterialQuery, [id]);

      if (checkMaterialResult.length > 0) {
        // 是物料ID
        materialId = id;
        locationId = checkMaterialResult[0].location_id;
      } else {
        return ResponseHandler.error(res, '库存记录或物料不存在', 'NOT_FOUND', 404);
      }
    }

    // 构建查询条件
    let whereClause = 'WHERE t.material_id = ?';
    const queryParams = [materialId];

    // 如果有仓库ID，增加仓库筛选条件
    if (locationId) {
      whereClause += ' AND t.location_id = ?';
      queryParams.push(locationId);
    }

    // 获取库存交易记录（含未财务过账的业务出入库记录）
    const [records] = await executeWithOperationalFallback(db.pool, (includePending) => ({
      sql: `
        SELECT
          t.id,
          t.transaction_type,
          DATE_FORMAT(t.created_at, '%Y-%m-%d %H:%i:%s') as date,
          ${generateStatusCaseSQL('t.transaction_type', INVENTORY_TRANSACTION_TYPES, 'type')},
          t.quantity,
          t.reference_no,
          t.reference_type,
          t.finance_status,
          CASE
            WHEN t.operator = 'system' THEN '系统'
            ELSE COALESCE(
              (SELECT u.real_name FROM users u WHERE u.username = t.operator LIMIT 1),
              (SELECT u.username FROM users u WHERE u.username = t.operator LIMIT 1),
              t.operator
            )
          END as operator,
          t.remark
        FROM ${operationalLedgerUnionSubquery({ includePending })} t
        ${whereClause}
        ORDER BY t.created_at ASC, t.source_table ASC, ABS(t.id) ASC
      `,
      params: queryParams,
    }));

    // 手动计算变动前后数量 - 正向计算，从开始累加
    let runningTotal = 0; // 起始库存为0

    for (const record of records) {
      // 设置变动前数量为当前累计值
      record.before_quantity = runningTotal;

      // 根据交易类型调整runningTotal
      // 使用系统常量判断库存增减，避免硬编码中文
      if (INVENTORY_TRANSACTION_GROUPS.INCREASE.includes(record.transaction_type)) {
        runningTotal += parseFloat(record.quantity);
      } else if (INVENTORY_TRANSACTION_GROUPS.DECREASE.includes(record.transaction_type)) {
        // 出库类型：减去绝对值
        runningTotal -= Math.abs(parseFloat(record.quantity));
      } else if (
        record.transaction_type === 'check' ||
        record.transaction_type === 'adjust' ||
        record.transaction_type === 'adjustment' ||
        record.transaction_type === 'manual_adjustment'
      ) {
        // 调整可能是正数或负数，直接累加
        runningTotal += parseFloat(record.quantity);
      } else {
        // 其他情况，根据数值正负累加
        runningTotal += parseFloat(record.quantity);
      }

      // 设置变动后数量
      record.after_quantity = runningTotal;
    }

    // 返回记录
    ResponseHandler.success(res, records, '获取库存记录成功');
  } catch (error) {
    logger.error('获取库存记录失败:', error);
    ResponseHandler.error(res, '获取库存记录失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取仓库列表

const getLocations = async (req, res) => {
  try {
    const pagination = parsePagination(req.query.page, req.query.pageSize || req.query.limit, {
      defaultPageSize: 50,
      maxPageSize: 100,
    });
    const keyword = String(req.query.keyword || req.query.search || '').trim();
    const code = String(req.query.code || '').trim();
    const name = String(req.query.name || '').trim();
    const status = req.query.status;
    const conditions = ['deleted_at IS NULL'];
    const params = [];

    if (code) {
      conditions.push('code = ?');
      params.push(code);
    } else if (keyword) {
      conditions.push('(code LIKE ? OR name LIKE ? OR warehouse_name LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }

    if (name) {
      conditions.push('name LIKE ?');
      params.push(`%${name}%`);
    }

    if (status !== undefined && status !== null && status !== '' && !Number.isNaN(Number(status))) {
      conditions.push('status = ?');
      params.push(Number(status));
    }

    const whereClause = conditions.join(' AND ');
    const query = appendPaginationSQL(
      `
      SELECT
        id,
        name,
        code,
        warehouse_name,
        status
      FROM locations
      WHERE ${whereClause}
      ORDER BY name
    `,
      pagination.limit,
      pagination.offset
    );

    const [locations] = await db.pool.execute(query, params);
    const [countRows] = await db.pool.execute(
      `SELECT COUNT(*) as total FROM locations WHERE ${whereClause}`,
      params
    );
    const total = countRows[0]?.total || 0;

    ResponseHandler.paginated(
      res,
      locations,
      total,
      pagination.page,
      pagination.pageSize,
      '获取库位列表成功'
    );
  } catch (error) {
    logger.error('获取仓库列表失败:', error);
    ResponseHandler.error(res, '获取仓库列表失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取出库单详情

const getMaterialsWithStock = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { keyword = '', codes = '' } = req.query;
    const materialCodes =
      typeof codes === 'string'
        ? [
            ...new Set(
              codes
                .split(',')
                .map((code) => code.trim())
                .filter(Boolean)
            ),
          ].slice(0, 100)
        : [];

    // 构建查询，获取物料及其默认库位的库存信息
    const params = [];
    if (materialCodes.length > 0) {
      params.push(...materialCodes);
    } else if (keyword) {
      params.push(`%${keyword}%`, `%${keyword}%`);
    }

    const [rows] = await executeWithOperationalFallback(connection, (includePending) => ({
      sql: `
        SELECT
          m.id,
          m.code,
          m.name,
          m.specs as specification,
          c.name as category_name,
          m.unit_id,
          u.name as unit_name,
          m.location_id,
          COALESCE(l.name, m.location_name, '默认库位') as location_name,
          COALESCE(s.quantity, 0) as stock_quantity,
          COALESCE(s.quantity, 0) as quantity,
          0 as stock_id
        FROM
          materials m
          JOIN categories c ON m.category_id = c.id
          JOIN units u ON m.unit_id = u.id
          LEFT JOIN locations l ON m.location_id = l.id
          LEFT JOIN ${operationalMaterialStockSubquery({
            includePending,
            respectMaterialLocation: true,
          })} s ON m.id = s.material_id
        WHERE
          m.status = 1 AND m.deleted_at IS NULL
          ${materialCodes.length > 0 ? `AND m.code IN (${materialCodes.map(() => '?').join(',')})` : keyword ? 'AND (m.code LIKE ? OR m.name LIKE ?)' : ''}
        ORDER BY
          m.code
        LIMIT ${materialCodes.length || 50}
      `,
      params,
    }));

    // SQL 子查询已计算准确的库存，直接使用，无需逐行重查
    const processedRows = rows.map((row) => ({
      ...row,
      material_id: row.id,
      quantity: parseFloat(row.quantity || 0),
      stock_quantity: parseFloat(row.stock_quantity || 0),
    }));

    ResponseHandler.success(res, processedRows, '获取库存物料列表成功');
  } catch (error) {
    logger.error('Error getting materials with stock:', error);
    ResponseHandler.error(res, '获取库存物料列表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 删除出库单

const getMaterialsList = async (req, res) => {
  try {
    // 从请求中获取参数（兼容 search/keyword 与 category_id/categoryId）
    const search = String(req.query.search || req.query.keyword || '').trim();
    const category_id = req.query.category_id || req.query.categoryId || '';

    let whereClause = 'WHERE 1=1';
    const params = [];

    if (search) {
      whereClause += ' AND (m.name LIKE ? OR m.code LIKE ?)';
      params.push(`%${search}%`, `%${search}%`);
    }

    if (category_id) {
      whereClause += ' AND m.category_id = ?';
      params.push(category_id);
    }

    // 查询物料列表
    const [materials] = await executeWithOperationalFallback(db.pool, (includePending) => ({
      sql: `
        SELECT
          m.id,
          m.code,
          m.name,
          m.specs as specification,
          m.category_id,
          c.name as category_name,
          m.unit_id,
          u.name as unit_name,
          m.cost_price as price,
          COALESCE(s.location_id, 1) as location_id,
          COALESCE(l.name, '默认仓库') as location_name
        FROM
          materials m
        LEFT JOIN
          categories c ON m.category_id = c.id
        LEFT JOIN
          units u ON m.unit_id = u.id
        LEFT JOIN ${operationalLocationStockSubquery({
          includePending,
          withUpdatedAt: true,
        })} s ON m.id = s.material_id
        LEFT JOIN
          locations l ON s.location_id = l.id
        ${whereClause}
        GROUP BY m.id
        ORDER BY m.code
        LIMIT 50
      `,
      params,
    }));

    // 直接返回数组，而不是包装在对象中
    ResponseHandler.success(res, materials, '获取物料列表成功');
  } catch (error) {
    logger.error('获取物料列表失败:', error);
    ResponseHandler.error(res, '获取物料列表失败', 'SERVER_ERROR', 500, error);
  }
};

// 调整库存

const adjustStock = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const body = mapKeysToSnake(req.body || {});
    const {
      material_id: materialId,
      location_id: locationId,
      quantity,
      type,
      remark,
      batch_number: batchNumber,
      unit_cost: unitCost,
    } = body;

    // 验证必填字段
    if (!materialId || !locationId || !quantity) {
      throw new Error('物料、仓库和数量为必填项');
    }

    // 根据调整类型计算实际数量变化
    let actualQuantity = parseFloat(quantity);

    if (type === 'out') {
      // 调整出库：确保数量为负数
      actualQuantity = -Math.abs(actualQuantity);
    } else {
      // 调整入库：确保数量为正数
      actualQuantity = Math.abs(actualQuantity);
    }

    const resolvedUnitCost = Number(unitCost);
    if (type !== 'out' && !(resolvedUnitCost > 0)) {
      throw new Error('调整入库必须填写大于0的单位成本');
    }

    // 使用新的库存服务获取当前库存
    const beforeQuantity = await InventoryService.getCurrentStock(
      materialId,
      locationId,
      connection,
      true
    );

    let changeQuantity;
    let afterQuantity;
    let adjustedTransactionType;

    // 计算变动数量和事务类型
    if (type === 'out') {
      // 调整出库：减少库存
      changeQuantity = -Math.abs(actualQuantity);
      afterQuantity = beforeQuantity + changeQuantity;
      adjustedTransactionType = 'adjustment_out';

      // 检查库存不足
      if (afterQuantity < 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `库存不足，当前库存: ${beforeQuantity}，需要: ${Math.abs(changeQuantity)}`,
          'VALIDATION_ERROR',
          400
        );
      }
    } else {
      // 调整入库：增加库存
      changeQuantity = Math.abs(actualQuantity);
      afterQuantity = beforeQuantity + changeQuantity;
      adjustedTransactionType = 'adjustment_in';
    }

    // 获取操作员信息
    const operator = await getCurrentUserName(req);

    // 生成调整单号
    const adjustmentNo = await CodeGenerators.generateAdjustmentCode(connection);

    // 入库必须有可追溯批次：优先用前端录入，否则用调整单号作为业务批次（可追溯到调整单）
    const explicitBatch = String(batchNumber || '').trim();
    const inboundBatchNumber =
      changeQuantity > 0 ? explicitBatch || adjustmentNo : explicitBatch || null;

    // 使用新的库存服务更新库存
    const result = await InventoryService.updateStock(
      {
        materialId,
        locationId,
        quantity: changeQuantity,
        transactionType: adjustedTransactionType,
        referenceNo: adjustmentNo,
        referenceType: 'manual_adjustment',
        operator,
        businessApprovedById: req.user?.id ?? null,
        businessApprovedBy: operator,
        remark: remark || '',
        batchNumber: inboundBatchNumber,
        unitCost: type === 'out' ? null : resolvedUnitCost,
      },
      connection
    );

    await connection.commit();

    ResponseHandler.success(
      res,
      {
        id: result.transactionId,
        adjustmentNo,
        postingDocumentId: result.postingDocumentId || null,
        postingStatus: result.staged ? 'pending' : 'posted',
        materialId,
        locationId,
        beforeQuantity: result.beforeQuantity,
        afterQuantity: result.afterQuantity,
        adjustQuantity: Math.abs(changeQuantity),
        adjustType: type,
      },
      '库存调整申请已提交，待财务过账审核后生效'
    );
  } catch (error) {
    await connection.rollback();
    logger.error('调整库存失败:', error);
    const message = error?.message || '调整库存失败';
    // 业务校验类错误返回 400，便于前端直接展示原因（批次/库存不足/期间锁定等）
    const isBusinessError =
      /批次|库存不足|必填|不存在|无效|期间|结账|不能|禁止|缺少/.test(message) ||
      error?.code === 'VALIDATION_ERROR' ||
      error?.statusCode === 400;
    ResponseHandler.error(
      res,
      message.startsWith('调整库存失败') ? message : `调整库存失败: ${message}`,
      isBusinessError ? 'VALIDATION_ERROR' : 'SERVER_ERROR',
      isBusinessError ? 400 : 500,
      error
    );
  } finally {
    connection.release();
  }
};

// 通过物料ID获取库存交易记录
const getMaterialRecords = async (req, res) => {
  try {
    const { id } = req.params;
    const materialId = Number.parseInt(id, 10);
    if (!Number.isInteger(materialId) || materialId <= 0) {
      return ResponseHandler.error(res, '所选物料无效，请重新选择', 'VALIDATION_ERROR', 400);
    }

    const [checkMaterialResult] = await db.pool.execute(
      `SELECT id, code, name FROM materials WHERE id = ? AND deleted_at IS NULL`,
      [materialId]
    );
    if (checkMaterialResult.length === 0) {
      return ResponseHandler.error(res, '物料不存在', 'NOT_FOUND', 404);
    }

    const locationId = Number.parseInt(req.query.locationId, 10);
    const pageSize = Math.min(
      Math.max(parseInt(req.query.pageSize || req.query.limit, 10) || 100, 1),
      200
    );

    const params = [materialId];
    let locationFilter = '';
    if (Number.isInteger(locationId) && locationId > 0) {
      locationFilter = ' AND t.location_id = ?';
      params.push(locationId);
    }

    const [[balanceRows], [rows]] = await Promise.all([
      executeWithOperationalFallback(
        db.pool,
        (includePending) => ({
          sql: `SELECT COALESCE(SUM(t.quantity), 0) AS totalQuantity
                FROM ${operationalLedgerUnionSubquery({ includePending })} t
                WHERE t.material_id = ?${locationFilter}`,
          params,
        }),
        'query'
      ),
      executeWithOperationalFallback(
        db.pool,
        (includePending) => ({
          sql: `SELECT
                  t.id,
                  DATE_FORMAT(COALESCE(t.created_at, t.transaction_date), '%Y-%m-%d %H:%i:%s') AS date,
                  t.transaction_type AS transactionType,
                  t.batch_number AS batchNumber,
                  t.quantity,
                  t.before_quantity AS beforeQuantity,
                  t.after_quantity AS afterQuantity,
                  t.reference_no AS referenceNo,
                  t.reference_type AS referenceType,
                  t.finance_status AS financeStatus,
                  t.source_table AS sourceTable,
                  CASE
                    WHEN t.operator = 'system' THEN '系统'
                    ELSE COALESCE(
                      (SELECT u.real_name FROM users u WHERE u.username = t.operator LIMIT 1),
                      (SELECT u.username FROM users u WHERE u.username = t.operator LIMIT 1),
                      t.operator
                    )
                  END AS operator,
                  t.remark
                FROM ${operationalLedgerUnionSubquery({ includePending })} t
                WHERE t.material_id = ?${locationFilter}
                ORDER BY t.created_at DESC,
                         CASE WHEN t.source_table = 'pending_posting' THEN 0 ELSE 1 END ASC,
                         ABS(t.id) DESC
                LIMIT ${pageSize}`,
          params,
        }),
        'query'
      ),
    ]);

    let inventoryTypeMap = {};
    try {
      inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');
    } catch (error) {
      logger.warn('物料流水加载业务类型失败，回退常量文案:', error.message);
    }

    let runningBalance = Number(balanceRows?.[0]?.totalQuantity || 0);
    const records = rows.map((item) => {
      const operator = item.operator === 'system' ? '系统' : item.operator || '系统';
      const qty = Number(item.quantity || 0);
      const afterQuantity = Number(runningBalance.toFixed(4));
      const beforeQuantity = Number((runningBalance - qty).toFixed(4));
      runningBalance = beforeQuantity;

      return {
        id: item.id,
        date: item.date,
        transactionType: item.transactionType,
        type:
          inventoryTypeMap[item.transactionType] ||
          getInventoryTransactionTypeText(item.transactionType),
        batchNumber: item.batchNumber || '',
        quantity: qty,
        beforeQuantity,
        afterQuantity,
        referenceNo: item.referenceNo || '',
        referenceType: item.referenceType || 'ledger',
        financeStatus: item.financeStatus || 'approved',
        operator,
        operatorName: operator,
        remark: item.remark || '',
        sourceTable: item.sourceTable || 'ledger',
      };
    });

    return ResponseHandler.success(res, records, '获取物料库存记录成功');
  } catch (error) {
    logger.error('获取物料库存记录失败:', error);
    ResponseHandler.error(res, '获取物料库存记录失败', 'SERVER_ERROR', 500, error);
  }
};

// 注：交易类型文本转换已统一使用 systemConstants.getInventoryTransactionTypeText()
// 本文件通过顶部 import 引入，不再维护重复的私有函数

const getMaterialStockDetail = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { materialId, locationId } = req.params;

    // 首先确认物料是否存在
    const [materialExists] = await connection.execute(
      `SELECT
        m.id,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        u.id as unit_id,
        u.name as unit_name
      FROM materials m
      LEFT JOIN units u ON u.id = m.unit_id
      WHERE m.id = ?`,
      [materialId]
    );

    if (materialExists.length === 0) {
      // 返回200状态码，但数量为0
      return ResponseHandler.error(res, '物料不存在', 'NOT_FOUND', 404, {
        material_id: parseInt(materialId),
        location_id: parseInt(locationId),
        quantity: 0,
        stock_quantity: 0,
      });
    }

    // 确认库位是否存在
    const [locationExists] = await connection.execute(
      'SELECT id, name as location_name FROM locations WHERE id = ? AND deleted_at IS NULL',
      [locationId]
    );

    if (locationExists.length === 0) {
      // 返回200状态码，但数量为0
      return ResponseHandler.error(res, '库位不存在', 'NOT_FOUND', 404, {
        material_id: parseInt(materialId),
        location_id: parseInt(locationId),
        material_code: materialExists[0].material_code,
        material_name: materialExists[0].material_name,
        specification: materialExists[0].specification,
        unit_id: materialExists[0].unit_id,
        unit_name: materialExists[0].unit_name,
        quantity: 0,
        stock_quantity: 0,
      });
    }

    // 查询库存记录
    const [stockResult] = await connection.execute(
      'SELECT 0 as stock_id, SUM(il.quantity) as quantity FROM inventory_ledger il JOIN materials mat ON il.material_id = mat.id WHERE il.material_id = ? AND il.location_id = ? AND (mat.location_id IS NULL OR il.location_id = mat.location_id)',
      [materialId, locationId]
    );

    // 使用统一的库存服务获取库存数量
    const quantity = await InventoryService.getCurrentStock(
      parseInt(materialId),
      parseInt(locationId),
      connection
    );

    // 组装结果
    const stockData = {
      success: true,
      material_id: parseInt(materialId),
      location_id: parseInt(locationId),
      material_code: materialExists[0].material_code,
      material_name: materialExists[0].material_name,
      specification: materialExists[0].specification,
      location_name: locationExists[0].location_name,
      unit_id: materialExists[0].unit_id,
      unit_name: materialExists[0].unit_name,
      stock_id: stockResult.length > 0 ? stockResult[0].stock_id : null,
      quantity: quantity,
      stock_quantity: quantity,
    };

    ResponseHandler.success(res, stockData, '获取物料库存详情成功');
  } catch (error) {
    logger.error('获取物料库存详情失败:', error);
    ResponseHandler.error(res, '获取物料库存详情失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取库存调拨单列表

const getLowStock = async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query;
    const pagination = parsePagination(page, limit, { defaultPageSize: 20, maxPageSize: 100 });

    // List and total share the same eligible material stock. Materials without
    // a default location use all locations, as in InventoryService.
    const buildLowStockFromSQL = (includePending) => `
      FROM materials m
      LEFT JOIN categories c ON m.category_id = c.id
      LEFT JOIN units u ON m.unit_id = u.id
      LEFT JOIN locations loc ON m.location_id = loc.id
      LEFT JOIN ${operationalMaterialStockSubquery({
        includePending,
        respectMaterialLocation: true,
      })} stock ON m.id = stock.material_id
      WHERE m.min_stock > 0
        AND COALESCE(stock.quantity, 0) < m.min_stock
        AND m.status = 1
        AND m.deleted_at IS NULL
    `;

    // 获取低库存物料（库存量小于最小库存量的物料）
    const [[rows], [countResult]] = await Promise.all([
      executeWithOperationalFallback(db.pool, (includePending) => ({
        sql: `
          SELECT
            m.id,
            m.code,
            m.name,
            m.specs as specification,
            m.min_stock,
            m.max_stock,
            c.name as category_name,
            u.name as unit_name,
            loc.name as location_name,
            COALESCE(stock.quantity, 0) as current_quantity,
            CASE
              WHEN COALESCE(stock.quantity, 0) <= 0 THEN '缺货'
              WHEN COALESCE(stock.quantity, 0) < m.min_stock THEN '低库存'
              ELSE '正常'
            END as status
          ${buildLowStockFromSQL(includePending)}
          ORDER BY
            CASE
              WHEN COALESCE(stock.quantity, 0) <= 0 THEN 1
              ELSE 2
            END,
            (m.min_stock - COALESCE(stock.quantity, 0)) DESC,
            m.id ASC
          LIMIT ${pagination.limit} OFFSET ${pagination.offset}
        `,
        params: [],
      })),
      executeWithOperationalFallback(db.pool, (includePending) => ({
        sql: `SELECT COUNT(*) as total ${buildLowStockFromSQL(includePending)}`,
        params: [],
      })),
    ]);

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
      '获取低库存预警成功'
    );
  } catch (error) {
    logger.error('获取低库存预警失败:', error);
    ResponseHandler.error(res, '获取低库存预警失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取库存变动记录

const checkStockSufficiency = async (req, res) => {
  try {
    const { requirements } = req.body;

    if (!requirements || !Array.isArray(requirements)) {
      return ResponseHandler.error(res, '无效的需求数据', 'BAD_REQUEST', 400);
    }

    // 使用已导入的InventoryService
    const insufficientItems = await InventoryService.checkStockSufficiency(requirements);

    ResponseHandler.success(
      res,
      insufficientItems,
      insufficientItems.length > 0
        ? `发现 ${insufficientItems.length} 个物料库存不足`
        : '所有物料库存充足'
    );
  } catch (error) {
    logger.error('库存充足性检查失败:', error);
    ResponseHandler.error(res, '库存充足性检查失败', 'SERVER_ERROR', 500, error);
  }
};

// 下载库存导入模板

const downloadStockTemplate = async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();

    // 创建说明页
    const instructionSheet = workbook.addWorksheet('导入说明');
    instructionSheet.columns = [
      { header: '字段名', key: 'field', width: 40 },
      { header: '说明', key: 'description', width: 40 },
      { header: '示例', key: 'example', width: 20 },
    ];
    instructionSheet.addRow({
      field: '物料编码',
      description: '必填，物料的唯一编码',
      example: 'M001',
    });
    instructionSheet.addRow({
      field: '库位编码',
      description: '必填，库位的唯一编码',
      example: 'RM-A01',
    });
    instructionSheet.addRow({
      field: '库存数量',
      description: '必填，要设置的库存数量',
      example: '100',
    });
    instructionSheet.addRow({
      field: '批次号',
      description: '可选；增加库存时留空，按导入时间自动生成批次号（北京时间）',
      example: 'IMP-20260912160233967-1-1',
    });
    instructionSheet.addRow({
      field: '备注',
      description: '可选，库存调整的备注信息',
      example: '期初库存导入',
    });
    instructionSheet.addRow({ field: '', description: '', example: '' });
    instructionSheet.addRow({ field: '注意事项：', description: '', example: '' });
    instructionSheet.addRow({
      field: '1. 物料编码、库位编码、库存数量为必填项',
      description: '',
      example: '',
    });
    instructionSheet.addRow({
      field: '2. 导入时会根据物料编码和库位编码更新对应的库存数量',
      description: '',
      example: '',
    });
    instructionSheet.addRow({ field: '3. 最多支持导入10000条记录', description: '', example: '' });
    instructionSheet.addRow({ field: '4. 请删除此说明页后再导入', description: '', example: '' });

    // 创建数据模板页
    const templateSheet = workbook.addWorksheet('库存数据');
    templateSheet.columns = [
      { header: '物料编码', key: 'material_code', width: 15 },
      { header: '库位编码', key: 'location_code', width: 15 },
      { header: '库存数量', key: 'quantity', width: 12 },
      { header: '批次号', key: 'batch_number', width: 38 },
      { header: '备注', key: 'remark', width: 20 },
    ];
    templateSheet.addRow({
      material_code: 'M001',
      location_code: 'RM-A01',
      quantity: '100',
      remark: '期初库存导入',
    });
    templateSheet.addRow({
      material_code: 'M002',
      location_code: 'RM-A02',
      quantity: '50',
      remark: '期初库存导入',
    });
    templateSheet.addRow({
      material_code: 'M003',
      location_code: 'WS-B01',
      quantity: '200',
      remark: '期初库存导入',
    });

    // 生成Excel文件
    const excelBuffer = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=stock_import_template.xlsx');

    res.send(excelBuffer);
  } catch (error) {
    logger.error('生成库存导入模板失败:', error);
    ResponseHandler.error(res, '生成模板失败', 'SERVER_ERROR', 500, error);
  }
};

// 导入库存数据

const importStock = async (req, res) => {
  const connection = await db.pool.getConnection();
  const importedAt = new Date();

  try {
    if (!req.file) {
      return ResponseHandler.error(res, '请选择要导入的Excel文件', 'BAD_REQUEST', 400);
    }

    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer);

    // 获取第一个工作表（通常是数据表）
    let worksheet = workbook.worksheets[0];

    // 如果第一个是说明页，使用第二个
    if (worksheet.name.includes('说明') && workbook.worksheets.length > 1) {
      worksheet = workbook.worksheets[1];
    }

    // 读取数据
    const jsonData = [];
    const headers = [];
    worksheet.getRow(1).eachCell((cell, colNumber) => {
      headers[colNumber - 1] = cell.value;
    });

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return; // 跳过表头
      const rowData = {};
      row.eachCell((cell, colNumber) => {
        rowData[headers[colNumber - 1]] = cell.value;
      });
      jsonData.push(rowData);
    });

    if (!jsonData || jsonData.length === 0) {
      return ResponseHandler.error(res, 'Excel文件中没有找到有效数据', 'BAD_REQUEST', 400);
    }

    if (jsonData.length > 10000) {
      return ResponseHandler.error(res, '导入数据不能超过10000条', 'BAD_REQUEST', 400);
    }

    // 转换数据格式
    const stockData = jsonData.map((row, index) => ({
      material_code: row['物料编码'] || row['material_code'] || '',
      location_code: row['库位编码'] || row['location_code'] || '',
      quantity: parseFloat(row['库存数量'] || row['quantity'] || 0),
      batchNumber: String(row['批次号'] || row['batch_number'] || row['batchNumber'] || '').trim(),
      remark: row['备注'] || row['remark'] || '库存导入',
      row: index + 2, // Excel行号（从第2行开始）
    }));

    logger.info(`开始导入 ${stockData.length} 条库存数据`);

    await connection.beginTransaction();

    const results = {
      success: [],
      errors: [],
    };

    const uniqueMaterialCodes = [
      ...new Set(
        stockData.map((stock) => String(stock.material_code || '').trim()).filter(Boolean)
      ),
    ];
    const uniqueLocationCodes = [
      ...new Set(
        stockData.map((stock) => String(stock.location_code || '').trim()).filter(Boolean)
      ),
    ];

    const materialMap = new Map();
    if (uniqueMaterialCodes.length > 0) {
      const materialPlaceholders = uniqueMaterialCodes.map(() => '?').join(',');
      const [materialRows] = await connection.query(
        `SELECT id, code, name, status, unit_id FROM materials WHERE code IN (${materialPlaceholders})`,
        uniqueMaterialCodes
      );
      for (const material of materialRows) {
        materialMap.set(String(material.code), material);
      }
    }

    const locationMap = new Map();
    if (uniqueLocationCodes.length > 0) {
      const locationPlaceholders = uniqueLocationCodes.map(() => '?').join(',');
      const [locationRows] = await connection.query(
        `SELECT id, code, name, status FROM locations WHERE code IN (${locationPlaceholders}) AND deleted_at IS NULL`,
        uniqueLocationCodes
      );
      for (const location of locationRows) {
        locationMap.set(String(location.code), location);
      }
    }

    const InventoryService = require('../../../services/InventoryService');
    const importOperator = await getCurrentUserName(req);
    const importBusinessApprovedById = req.user?.id ?? null;

    // 收集本次导入涉及的所有合法 (materialId, locationId) 并按升序加锁，防止并发重复导入
    const lockPairSeen = new Set();
    const lockPairs = [];
    for (const stock of stockData) {
      const mat = materialMap.get(String(stock?.material_code || '').trim());
      const loc = locationMap.get(String(stock?.location_code || '').trim());
      if (
        mat &&
        mat.status === 1 &&
        loc &&
        (loc.status === undefined || loc.status === 1) &&
        parseFloat(stock.quantity) >= 0
      ) {
        const pairKey = `${mat.id}_${loc.id}`;
        if (!lockPairSeen.has(pairKey)) {
          lockPairSeen.add(pairKey);
          lockPairs.push({ materialId: Number(mat.id), locationId: Number(loc.id) });
        }
      }
    }
    lockPairs.sort((a, b) => a.materialId - b.materialId || a.locationId - b.locationId);
    for (const pair of lockPairs) {
      if (typeof InventoryService._lockStockLocation === 'function') {
        await InventoryService._lockStockLocation(pair.materialId, pair.locationId, connection);
      }
    }

    const stockQuantityMap = new Map();
    const pendingPostingMap = new Map();
    const materialIds = [...new Set([...materialMap.values()].map((material) => material.id))];
    const locationIds = [...new Set([...locationMap.values()].map((location) => location.id))];
    if (materialIds.length > 0 && locationIds.length > 0) {
      const materialIdPlaceholders = materialIds.map(() => '?').join(',');
      const locationIdPlaceholders = locationIds.map(() => '?').join(',');
      const [stockRows] = await connection.query(
        `SELECT material_id, location_id, COALESCE(SUM(quantity), 0) as quantity
         FROM inventory_stock_balances
         WHERE material_id IN (${materialIdPlaceholders}) AND location_id IN (${locationIdPlaceholders})
           AND batch_number <> '__LOCATION_LOCK__'
         GROUP BY material_id, location_id
         FOR UPDATE`,
        [...materialIds, ...locationIds]
      );
      for (const stockRow of stockRows) {
        stockQuantityMap.set(
          `${stockRow.material_id}_${stockRow.location_id}`,
          parseFloat(stockRow.quantity || 0)
        );
      }

      if (lockPairs.length > 0) {
        try {
          const [pendingRows] = await connection.query(
            `SELECT DISTINCT l.material_id, l.location_id, d.posting_no
             FROM inventory_posting_lines l
             JOIN inventory_posting_documents d ON d.id = l.posting_document_id
             WHERE l.material_id IN (${materialIdPlaceholders})
               AND l.location_id IN (${locationIdPlaceholders})
               AND d.finance_status = 'pending'
             FOR UPDATE`,
            [...materialIds, ...locationIds]
          );
          for (const pendingRow of Array.isArray(pendingRows) ? pendingRows : []) {
            const pKey = `${pendingRow.material_id}_${pendingRow.location_id}`;
            if (!pendingPostingMap.has(pKey)) {
              pendingPostingMap.set(pKey, pendingRow.posting_no || '');
            }
          }
        } catch (pendingErr) {
          if (
            pendingErr?.code !== 'ER_NO_SUCH_TABLE' &&
            !/no such table|Unexpected (SELECT|query|SQL)/i.test(String(pendingErr?.message || ''))
          ) {
            throw pendingErr;
          }
        }
      }
    }

    for (let i = 0; i < stockData.length; i++) {
      const stock = stockData[i];
      logger.info(`处理第 ${i + 1} 条库存数据:`, stock);

      try {
        // 使用统一验证工具验证必填字段
        const requiredFieldsError = validateRequiredFields(
          stock,
          ['material_code', 'location_code', 'quantity'],
          {
            material_code: '物料编码',
            location_code: '库位编码',
            quantity: '库存数量',
          }
        );

        if (requiredFieldsError) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: requiredFieldsError.message,
          });
          continue;
        }

        // 验证数量不能为负
        const parsedQuantity = parseFloat(stock.quantity);

        if (parsedQuantity < 0) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: '库存数量不能为负数',
          });
          continue;
        }

        // ✅ 增强验证：查找物料ID并验证物料状态
        const material = materialMap.get(String(stock.material_code || '').trim());

        if (!material) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: `物料编码 ${stock.material_code} 不存在，请先在系统中创建该物料`,
          });
          continue;
        }

        // ✅ 增强验证：检查物料是否启用
        if (material.status !== 1) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: `物料 ${stock.material_code} 已停用，无法导入库存`,
          });
          continue;
        }

        // ✅ 增强验证：查找库位ID并验证库位状态
        const location = locationMap.get(String(stock.location_code || '').trim());

        if (!location) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: `库位编码 ${stock.location_code} 不存在，请先在系统中创建该库位`,
          });
          continue;
        }

        // ✅ 增强验证：检查库位是否启用
        if (location.status !== undefined && location.status !== 1) {
          results.errors.push({
            row: stock.row,
            data: stock,
            error: `库位 ${stock.location_code} 已停用，无法导入库存`,
          });
          continue;
        }

        const materialId = material.id;
        const locationId = location.id;
        const materialName = material.name;
        const locationName = location.name;

        const pairKey = `${materialId}_${locationId}`;
        if (pendingPostingMap.has(pairKey)) {
          const pendingDocNo = pendingPostingMap.get(pairKey);
          results.errors.push({
            row: stock.row,
            data: stock,
            error: `物料 ${stock.material_code} 在库位 ${stock.location_code} 存在待财务审核的过账单${pendingDocNo ? `(${pendingDocNo})` : ''}，请先完成财务审核后再导入库存`,
          });
          continue;
        }

        // 检查当前库存（从inventory_stock_balances加锁快照计算）
        const currentQuantity = stockQuantityMap.get(pairKey) || 0;
        const newQuantity = parsedQuantity; // ✅ 使用已验证的数量
        const adjustmentQuantity = newQuantity - currentQuantity;

        if (Math.abs(adjustmentQuantity) < 0.001) {
          // 数量没有变化，跳过
          results.success.push({
            material_code: stock.material_code,
            material_name: materialName,
            location_code: stock.location_code,
            location_name: locationName,
            quantity: newQuantity,
            action: 'skipped',
            message: '库存数量无变化',
          });
          continue;
        }

        // 生成调整单号
        const adjustmentNo = await CodeGenerators.generateAdjustmentCode(connection);
        // 没有原始批次的导入库存，以本次导入时间建立批次；减少库存仍按原批次/FIFO扣减。
        const importBatch =
          stock.batchNumber ||
          (adjustmentQuantity > 0
            ? createImportBatchNumber({ importedAt, materialId, locationId })
            : '');

        // 使用统一的 InventoryService 更新库存
        await InventoryService.updateStock(
          {
            materialId: materialId,
            locationId: locationId,
            quantity: adjustmentQuantity, // 可以是正数或负数
            transactionType: 'initial_import',
            referenceNo: adjustmentNo,
            referenceType: 'import_adjustment',
            operator: importOperator,
            businessApprovedById: importBusinessApprovedById,
            businessApprovedBy: importOperator,
            remark: stock.remark || '初始导入',
            unitId: material.unit_id || null,
            batchNumber: importBatch,
            idempotencyKey: `initial_import:${adjustmentNo}:${materialId}:${locationId}`,
          },
          connection
        );

        stockQuantityMap.set(`${materialId}_${locationId}`, newQuantity);

        results.success.push({
          material_code: stock.material_code,
          material_name: materialName,
          location_code: stock.location_code,
          location_name: locationName,
          quantity: newQuantity,
          adjustment: adjustmentQuantity,
          batch_number: importBatch || null,
          action: adjustmentQuantity > 0 ? 'increased' : 'decreased',
        });
      } catch (itemError) {
        logger.error(`处理第 ${i + 1} 条库存数据失败:`, itemError);
        results.errors.push({
          row: stock.row,
          data: stock,
          error: itemError.message,
        });
      }
    }

    await connection.commit();

    logger.info('库存导入完成:', {
      成功: results.success.length,
      失败: results.errors.length,
    });

    ResponseHandler.success(
      res,
      {
        successCount: results.success.length,
        errorCount: results.errors.length,
        successData: results.success,
        errors: results.errors,
      },
      `导入完成，成功 ${results.success.length} 条，失败 ${results.errors.length} 条`
    );
  } catch (error) {
    await connection.rollback();
    logger.error('库存导入失败:', error);
    ResponseHandler.error(res, '导入失败: ' + error.message, 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 导出库存数据 —— 复用 getStockList 同源 SQL 模式，确保导出与列表页完全一致

const exportStockData = async (req, res) => {
  try {
    const filters = req.body;
    const materialCode = filters.materialCode ?? filters.material_code ?? '';
    const stockPresence = filters.in_stock ?? filters.inStock ?? '';
    if (typeof materialCode !== 'string' || materialCode.length > 200) {
      return ResponseHandler.error(res, '物料编码格式无效', 'VALIDATION_ERROR', 400);
    }
    if (!['', true, false, 'true', 'false'].includes(stockPresence)) {
      return ResponseHandler.error(res, '库存状态格式无效', 'VALIDATION_ERROR', 400);
    }
    const inventoryTypeMap = await BusinessTypeService.getGroupMap('inventory_transaction');
    logger.info('开始导出库存数据，过滤条件:', filters);

    // ========== 1. 构建与 getStockList 完全一致的筛选条件 ==========
    const whereConditions = [];
    const queryParams = [];
    if (materialCode.trim()) {
      whereConditions.push('m.code = ?');
      queryParams.push(materialCode.trim());
    }
    if (stockPresence === true || stockPresence === 'true') {
      whereConditions.push('cs.quantity > 0');
    } else if (stockPresence === false || stockPresence === 'false') {
      whereConditions.push('cs.quantity <= 0');
    }
    // 批量导出：按指定物料ID筛选
    if (
      filters.material_ids &&
      Array.isArray(filters.material_ids) &&
      filters.material_ids.length > 0
    ) {
      whereConditions.push(`cs.material_id IN (${filters.material_ids.map(() => '?').join(',')})`);
      queryParams.push(...filters.material_ids);
    }

    // 关键字搜索
    if (filters.search && filters.search.trim()) {
      whereConditions.push('(m.code LIKE ? OR m.name LIKE ? OR m.specs LIKE ?)');
      queryParams.push(
        `%${filters.search.trim()}%`,
        `%${filters.search.trim()}%`,
        `%${filters.search.trim()}%`
      );
    }

    // 仓库筛选
    if (filters.location_id && filters.location_id !== '') {
      whereConditions.push('cs.location_id = ?');
      queryParams.push(filters.location_id);
    }

    // 类别筛选
    if (filters.category_id && filters.category_id !== '') {
      whereConditions.push('m.category_id = ?');
      queryParams.push(filters.category_id);
    }

    // 库存数量范围
    if (filters.min_quantity && filters.min_quantity !== '') {
      whereConditions.push('cs.quantity >= ?');
      queryParams.push(parseFloat(filters.min_quantity));
    }
    if (filters.max_quantity && filters.max_quantity !== '') {
      whereConditions.push('cs.quantity <= ?');
      queryParams.push(parseFloat(filters.max_quantity));
    }

    // 更新时间范围
    if (filters.start_date && filters.start_date !== '') {
      whereConditions.push('cs.last_updated >= ?');
      queryParams.push(filters.start_date);
    }
    if (filters.end_date && filters.end_date !== '') {
      whereConditions.push('cs.last_updated <= ?');
      queryParams.push(filters.end_date + ' 23:59:59');
    }

    // 库存状态
    if (filters.stock_status && filters.stock_status !== '') {
      if (filters.stock_status === 'zero') {
        whereConditions.push('cs.quantity = 0');
      } else if (filters.stock_status === 'low') {
        whereConditions.push('cs.quantity > 0');
        whereConditions.push('cs.quantity <= IFNULL(m.min_stock, 0)');
        whereConditions.push('IFNULL(m.min_stock, 0) > 0');
      } else if (filters.stock_status === 'normal') {
        whereConditions.push('cs.quantity > 0');
        whereConditions.push(
          '(cs.quantity > IFNULL(m.min_stock, 0) OR IFNULL(m.min_stock, 0) = 0)'
        );
      }
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // 默认过滤掉零/负库存（与列表页一致）
    const hasActiveFilter =
      materialCode.trim() ||
      stockPresence !== '' ||
      (filters.search && filters.search.trim()) ||
      (filters.location_id && filters.location_id !== '') ||
      (filters.category_id && filters.category_id !== '') ||
      (filters.start_date && filters.start_date !== '') ||
      (filters.end_date && filters.end_date !== '') ||
      (filters.min_quantity !== '' && filters.min_quantity !== undefined) ||
      (filters.max_quantity !== '' && filters.max_quantity !== undefined) ||
      (filters.material_ids && filters.material_ids.length > 0);
    let subqueryHaving = hasActiveFilter ? '' : 'HAVING SUM(quantity) > 0';
    if (filters.stock_status === 'zero') {
      subqueryHaving = 'HAVING SUM(quantity) = 0';
    } else if (filters.stock_status === 'negative') {
      subqueryHaving = 'HAVING SUM(quantity) < 0';
    }

    // ========== 2. 主查询 —— 与 getStockList 同源子查询 ==========
    const [rows] = await executeWithOperationalFallback(db.pool, (includePending) => ({
      sql: `
        SELECT
          cs.material_id,
          m.code       AS material_code,
          m.name       AS material_name,
          m.specs      AS specification,
          l.name       AS location_name,
          c.name       AS category_name,
          cs.quantity,
          u.name       AS unit_name,
          IFNULL(m.min_stock, 0) AS min_stock,
          cs.last_updated AS updated_at
        FROM ${operationalLocationStockSubquery({
          includePending,
          withUpdatedAt: true,
          havingClause: subqueryHaving,
        })} cs
        LEFT JOIN materials m ON cs.material_id = m.id
        LEFT JOIN locations l ON cs.location_id = l.id
        LEFT JOIN categories c ON m.category_id = c.id
        LEFT JOIN units u ON m.unit_id = u.id
        ${whereClause}
        ORDER BY m.code, l.name
      `,
      params: queryParams,
    }));
    logger.info(`导出查询到 ${rows.length} 条库存数据`);

    const ExcelHelper = require('../../../utils/excelHelper');
    const maxExportRows = ExcelHelper.getMaxExportRows();
    if (rows.length > maxExportRows) {
      return ResponseHandler.error(
        res,
        `导出数据超过最大限制 (${maxExportRows} 条)，请缩小筛选范围后重试`,
        'VALIDATION_ERROR',
        400
      );
    }

    // ========== 3. 批量流水查询（仅当 includeDetails=true）==========
    const recordsMap = {};
    if (filters.includeDetails && rows.length > 0) {
      const allMaterialIds = [...new Set(rows.map((r) => r.material_id))];
      const BATCH_SIZE = 1000;

      for (let i = 0; i < allMaterialIds.length; i += BATCH_SIZE) {
        const chunk = allMaterialIds.slice(i, i + BATCH_SIZE);
        const placeholders = chunk.map(() => '?').join(',');
        const [ledgerRows] = await executeWithOperationalFallback(db.pool, (includePending) => ({
          sql: `
            SELECT material_id, transaction_type, reference_no, batch_number,
                   quantity, before_quantity, after_quantity, created_at
            FROM ${operationalLedgerUnionSubquery({ includePending })} op_export_ledger
            WHERE material_id IN (${placeholders})
            ORDER BY created_at ASC
          `,
          params: chunk,
        }));
        ledgerRows.forEach((rec) => {
          if (!recordsMap[rec.material_id]) recordsMap[rec.material_id] = [];
          recordsMap[rec.material_id].push(rec);
        });
      }
      logger.info(`批量查询流水完成，涉及 ${Object.keys(recordsMap).length} 种物料`);
    }

    // ========== 4. ExcelJS WorkbookWriter 流式渲染 ==========
    const ExcelJS = require('exceljs');
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader('Content-Disposition', 'attachment; filename=stock_export.xlsx');

    const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
      stream: res,
      useStyles: true,
      useSharedStrings: true,
    });
    const worksheet = workbook.addWorksheet('库存明细及状态', {
      views: [{ state: 'frozen', xSplit: 0, ySplit: 1 }],
    });

    // 列定义
    worksheet.columns = [
      { header: '物料编码', key: 'material_code', width: 16 },
      { header: '物料名称', key: 'material_name', width: 25 },
      { header: '规格', key: 'specification', width: 28 },
      { header: '仓库', key: 'location_name', width: 15 },
      { header: '类别', key: 'category_name', width: 14 },
      { header: '库存数量', key: 'quantity', width: 14 },
      { header: '单位', key: 'unit_name', width: 8 },
      { header: '状态', key: 'status', width: 12 },
      { header: '最近更新时间', key: 'updated_at', width: 20 },
    ];

    // 表头样式
    const headerRow = worksheet.getRow(1);
    headerRow.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = { bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF5F7FA' } };
      cell.border = {
        top: { style: 'thin' },
        left: { style: 'thin' },
        bottom: { style: 'thin' },
        right: { style: 'thin' },
      };
    });
    headerRow.commit();

    // 遍历数据行并逐行提交流式写入
    rows.forEach((item) => {
      const qty = parseFloat(item.quantity) || 0;
      const minStock = parseFloat(item.min_stock) || 0;
      let statusText = '正常';
      if (qty <= 0) statusText = '缺货';
      else if (minStock > 0 && qty < minStock) statusText = '低库存';

      const row = worksheet.addRow(
        ExcelHelper.sanitizeRowForExport({
          material_code: item.material_code,
          material_name: item.material_name,
          specification: item.specification,
          location_name: item.location_name,
          category_name: item.category_name,
          quantity: qty,
          unit_name: item.unit_name,
          status: statusText,
          updated_at: item.updated_at ? dayjs(item.updated_at).format('YYYY-MM-DD HH:mm:ss') : '-',
        })
      );

      // 主行样式
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };
        cell.alignment = { vertical: 'middle' };
      });
      row.getCell('quantity').numFmt = '#,##0.00';

      // 低库存/缺货红色高亮
      if (statusText === '低库存' || statusText === '缺货') {
        row.getCell('quantity').font = { color: { argb: 'FFF56C6C' }, bold: true };
        row.getCell('status').font = { color: { argb: 'FFF56C6C' }, bold: true };
      }
      row.commit();

      // ---- 嵌入流水明细 ----
      const materialRecords = recordsMap[item.material_id];
      if (filters.includeDetails && materialRecords && materialRecords.length > 0) {
        // 子表头
        const subHeader = worksheet.addRow({
          material_code: '',
          material_name: '└─> [流水明细记录]',
          specification: '【单据编号】',
          location_name: '【业务类型】',
          category_name: '【关联批次号】',
          quantity: '【发生数量】',
          unit_name: '【变动前库存】',
          status: '【变动后库存】',
          updated_at: '【发生时间】',
        });
        subHeader.eachCell({ includeEmpty: true }, (cell) => {
          cell.font = { bold: true, color: { argb: 'FF909399' } };
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFDFDFD' } };
          cell.border = {
            top: { style: 'hair', color: { argb: 'FFEBEEF5' } },
            bottom: { style: 'hair', color: { argb: 'FFEBEEF5' } },
          };
          cell.alignment = { vertical: 'middle' };
        });
        subHeader.commit();

        // 流水数据行
        materialRecords.forEach((rec) => {
          const typeText =
            inventoryTypeMap[rec.transaction_type] ||
            getInventoryTransactionTypeText(rec.transaction_type);
          const recRow = worksheet.addRow(
            ExcelHelper.sanitizeRowForExport({
              material_code: '',
              material_name: '',
              specification: rec.reference_no || '-',
              location_name: typeText,
              category_name: rec.batch_number || '-',
              quantity: parseFloat(rec.quantity) || 0,
              unit_name: parseFloat(rec.before_quantity) || 0,
              status: parseFloat(rec.after_quantity) || 0,
              updated_at: rec.created_at ? dayjs(rec.created_at).format('YYYY-MM-DD HH:mm:ss') : '-',
            })
          );

          recRow.eachCell({ includeEmpty: true }, (cell) => {
            cell.font = { color: { argb: 'FF606266' } };
            cell.border = { bottom: { style: 'hair', color: { argb: 'FFEBEEF5' } } };
            cell.alignment = { vertical: 'middle' };
          });
          recRow.getCell('quantity').numFmt = '#,##0.00';
          recRow.getCell('unit_name').numFmt = '#,##0.00';
          recRow.getCell('status').numFmt = '#,##0.00';

          // 入库绿色、出库红色
          const rQty = parseFloat(rec.quantity) || 0;
          if (rQty > 0) {
            recRow.getCell('quantity').font = { color: { argb: 'FF67C23A' }, bold: true };
          } else if (rQty < 0) {
            recRow.getCell('quantity').font = { color: { argb: 'FFF56C6C' }, bold: true };
          }
          recRow.commit();
        });
      }
    });

    // ========== 6. 完成流式提交 ==========
    worksheet.commit();
    await workbook.commit();
    if (!res.writableEnded) {
      res.end();
    }
    logger.info(`库存流式导出完成，共 ${rows.length} 条主记录`);
  } catch (error) {
    logger.error('导出库存失败:', error);
    if (!res.headersSent) {
      ResponseHandler.error(res, '导出失败: ' + error.message, 'SERVER_ERROR', 500, error);
    } else if (typeof res.destroy === 'function') {
      res.destroy(error);
    }
  }
};

// ==================== 手工出入库管理 ====================

/**
 * 获取手工出入库列表
 */

const getStockByLocation = async (req, res) => {
  try {
    const q = req.query || {};
    const material_id = q.material_id ?? q.materialId;
    const location_id = q.location_id ?? q.locationId;

    if (!material_id || !location_id) {
      return ResponseHandler.error(
        res,
        '缺少必填参数：material_id 和 location_id',
        'VALIDATION_ERROR',
        400
      );
    }

    // 查询指定物料在指定仓库的业务可用库存（含待财务过账变动）
    const quantity = await InventoryService.getCurrentStock(
      parseInt(material_id, 10),
      parseInt(location_id, 10),
      null,
      false,
      false,
      true
    );

    ResponseHandler.success(res, {
      material_id: parseInt(material_id),
      location_id: parseInt(location_id),
      quantity: parseFloat(quantity) || 0,
    });
  } catch (error) {
    logger.error('获取仓库库存失败:', error);
    ResponseHandler.error(res, '获取仓库库存失败: ' + error.message, 'SERVER_ERROR', 500, error);
  }
};

/**
 * 内部方法：创建手工出入库单据（不提交事务）
 * @param {Connection} connection - 数据库连接
 * @param {Object} params - 参数
 * @returns {Promise<string>} 单据编号
 */

module.exports = {
  getStockList,
  getStockRecords,
  getLocations,
  getMaterialsWithStock,
  getMaterialsList,
  adjustStock,
  getMaterialRecords,
  getMaterialStockDetail,
  getLowStock,
  checkStockSufficiency,
  downloadStockTemplate,
  importStock,
  exportStockData,
  getStockByLocation,
};
