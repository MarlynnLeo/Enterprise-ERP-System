/**
 * inventoryController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { INVENTORY_INBOUND_TRANSITIONS } = require('../../../constants/statusRegistry');

const db = require('../../../config/db');
const InventoryService = require('../../../services/InventoryService');
const businessConfig = require('../../../config/businessConfig');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { softDelete, softDeleteBatch } = require('../../../utils/softDelete');

const MAX_BATCH_INBOUND_IDS = 100;
const VALID_FINANCE_STATUSES = new Set(['pending', 'approved', 'rejected', 'reversed']);
const INBOUND_FINANCE_STATUS_SUBQUERY = `SELECT posting.finance_status FROM inventory_posting_documents posting
  WHERE posting.source_type = 'inbound' AND posting.posting_kind = 'movement'
    AND (posting.source_id = i.id OR (posting.source_id IS NULL AND posting.source_no = i.inbound_no COLLATE utf8mb4_unicode_ci))
  ORDER BY posting.posting_sequence DESC, posting.id DESC LIMIT 1`;

// 统一实时业务库存查询子查询（正式库存余额 + 待财务过账净变动，单测缺表自动回退）
const {
  isMissingPostingTableError,
  isMissingBalanceTableError,
  operationalLocationStockSubquery,
} = require('../../../utils/operationalStockSql');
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

// 引入重构后的入库处理服务
const InboundTransactionService = require('../../../services/business/InboundTransactionService');
const ProductionReturnService = require('../../../services/business/ProductionReturnService');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const { inventoryInboundMap } = require('../../../utils/inventory/inventoryFieldMap');
const BusinessError = require('../../../utils/BusinessError');

const STATUS = {
  OUTBOUND: businessConfig.status.outbound,
  INBOUND: businessConfig.status.inbound,
  PRODUCTION_TASK: businessConfig.status.productionTask,
  PRODUCTION_PLAN: businessConfig.status.productionPlan,
  APPROVAL: businessConfig.status.approval,
  TRANSFER: businessConfig.status.transfer,
};

/** 入库单状态文本映射 */
const INBOUND_STATUS_TEXT = {
  draft: '草稿',
  confirmed: '已确认',
  completed: '已完成',
  reversed: '已冲销',
  cancelled: '已取消',
};
const getStatusText = (status) => INBOUND_STATUS_TEXT[status] || status || '未知';

const toNullableInteger = (value) => {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) ? parsed : null;
};

const toRequiredInteger = (value) => {
  const parsed = toNullableInteger(value);
  return parsed && parsed > 0 ? parsed : null;
};

const toRequiredQuantity = (value) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
};

/**
 * 获取物料的批次号（FIFO原则）
 * @param {object} connection - 数据库连接
 * @param {number} materialId - 物料ID
 * @param {number} locationId - 库位ID（可选）
 * @param {string} fallbackBatchNo - 调用方显式传入的候选批次号
 * @returns {Promise<string>} 批次号
 */

const buildInboundFilters = (query = {}, scopeClause = { where: '', params: [] }) => {
  const { inboundNo, startDate, endDate, locationId, inboundType, materialName, status, financeStatus } =
    query || {};
  const search = String(query?.search || query?.keyword || '').trim();
  let whereClause = 'WHERE i.is_deleted = 0 AND i.deleted_at IS NULL';
  const params = [];

  if (inboundNo) {
    whereClause += ' AND i.inbound_no LIKE ?';
    params.push(`%${inboundNo}%`);
  }
  if (startDate) {
    whereClause += ' AND i.inbound_date >= ?';
    params.push(startDate);
  }
  if (endDate) {
    whereClause += ' AND i.inbound_date <= ?';
    params.push(endDate);
  }
  if (locationId) {
    whereClause += ' AND i.location_id = ?';
    params.push(parseInt(locationId, 10));
  }
  if (inboundType) {
    whereClause += ' AND i.inbound_type = ?';
    params.push(inboundType);
  }
  if (status) {
    whereClause += ' AND i.status = ?';
    params.push(status);
  }
  const normalizedFinanceStatus = String(financeStatus || '').trim();
  if (VALID_FINANCE_STATUSES.has(normalizedFinanceStatus)) {
    whereClause += ` AND i.status = 'completed' AND (${INBOUND_FINANCE_STATUS_SUBQUERY}) = ?`;
    params.push(normalizedFinanceStatus);
  }
  if (materialName) {
    whereClause += ` AND EXISTS (
        SELECT 1
        FROM inventory_inbound_items ii_search
        LEFT JOIN materials m_search ON ii_search.material_id = m_search.id
        WHERE ii_search.inbound_id = i.id
          AND (m_search.name LIKE ? OR m_search.code LIKE ? OR m_search.specs LIKE ?)
      )`;
    params.push(`%${materialName}%`, `%${materialName}%`, `%${materialName}%`);
  }
  if (search) {
    whereClause += ` AND (i.inbound_no LIKE ? OR EXISTS (
        SELECT 1
        FROM inventory_inbound_items ii_kw
        LEFT JOIN materials m_kw ON ii_kw.material_id = m_kw.id
        WHERE ii_kw.inbound_id = i.id
          AND (m_kw.name LIKE ? OR m_kw.code LIKE ? OR m_kw.specs LIKE ?)
      ))`;
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }

  whereClause += scopeClause.where || '';
  params.push(...(scopeClause.params || []));
  return { whereClause, params };
};

const getInboundList = async (req, res) => {
  const startTime = Date.now();
  const connection = await db.pool.getConnection();
  try {
    const { page = 1, pageSize, limit } = req.query;

    // 开始查询入库单列表
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const scopeClause = await ScopeGuard.applyListScope(req, 'inventory_inbound', {
      tableAlias: 'i',
      ownerAlias: 'inbound_owner_scope',
    });

    const { whereClause, params } = buildInboundFilters(req.query, scopeClause);

    // 计算分页
    const pagination = parsePagination(page, pageSize ?? limit ?? 10, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });
    const pageNum = pagination.page;
    const pageSizeNum = pagination.pageSize;
    const offset = pagination.offset;

    // 获取总记录数
    const [totalResult] = await connection.execute(
      `SELECT COUNT(*) as total FROM inventory_inbound i ${scopeClause.join} ${whereClause}`,
      params
    );

    // 先筛选并分页主单，明细汇总只读取本页单据，避免扫描全部历史明细。
    const pageQuery = appendPaginationSQL(
      `SELECT i.* FROM inventory_inbound i
       ${scopeClause.join} ${whereClause}
       ORDER BY i.created_at DESC, i.id DESC`,
      pageSizeNum,
      offset
    );
    const query = `
      SELECT
        i.id,
        i.inbound_no,
        DATE_FORMAT(i.inbound_date, '%Y-%m-%d') as inbound_date,
        i.inbound_type,
        i.reference_type,
        i.reference_id,
        i.reference_no,
        i.location_id,
        l.name as location_name,
        i.status,
        (${INBOUND_FINANCE_STATUS_SUBQUERY}) AS finance_status,
        i.operator,
        CASE
          WHEN i.operator = 'system' THEN '系统'
          ELSE COALESCE(
            (SELECT u.real_name FROM users u WHERE BINARY u.username = BINARY i.operator LIMIT 1),
            (SELECT u.username FROM users u WHERE BINARY u.username = BINARY i.operator LIMIT 1),
            i.operator
          )
        END as operator_name,
        i.remark,
        DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i:%s') as created_at,
        DATE_FORMAT(i.updated_at, '%Y-%m-%d %H:%i:%s') as updated_at,
        COUNT(ii.id) as items_count,
        COALESCE(SUM(ii.quantity), 0) as total_quantity,
        first_material.code as material_code,
        first_material.name as material_name,
        first_material.specs as material_specs,
        first_item.quantity as first_item_quantity
       FROM (${pageQuery}) i
       LEFT JOIN locations l ON i.location_id = l.id
       LEFT JOIN inventory_inbound_items ii ON ii.inbound_id = i.id
       LEFT JOIN inventory_inbound_items first_item ON first_item.id = (
         SELECT MIN(ii_first.id) FROM inventory_inbound_items ii_first WHERE ii_first.inbound_id = i.id
       )
       LEFT JOIN materials first_material ON first_item.material_id = first_material.id
       GROUP BY i.id, i.inbound_no, i.inbound_date, i.inbound_type, i.reference_type,
         i.reference_id, i.reference_no, i.location_id, l.name, i.status, i.operator,
         i.remark, i.created_at, i.updated_at, first_material.code, first_material.name,
         first_material.specs, first_item.quantity
       ORDER BY i.created_at DESC, i.id DESC
    `;

    const [rows] = await connection.execute(query, params);

    // 出参仅 camel（inventoryInboundMap）
    const items = rows.map((item) => {
      const api = inventoryInboundMap.toApi({
        ...item,
        remarks: item.remark,
      });
      api.operatorName = item.operator_name ?? null;
      api.itemsCount = Number(item.items_count) || 0;
      api.totalQuantity = Number(item.total_quantity) || 0;
      api.materialCode = item.material_code ?? null;
      api.materialName = item.material_name ?? null;
      api.materialSpecs = item.material_specs ?? null;
      api.firstItemQuantity =
        item.first_item_quantity != null ? Number(item.first_item_quantity) : null;
      api.statusText = getStatusText(item.status);
      return api;
    });

    const endTime = Date.now();
    const _queryTime = endTime - startTime;

    ResponseHandler.paginated(
      res,
      items,
      totalResult[0].total,
      pageNum,
      pageSizeNum,
      '获取入库单列表成功'
    );
  } catch (error) {
    logger.error('获取入库单列表失败:', error);
    ResponseHandler.error(res, '获取入库单列表失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

const getInboundStatistics = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const scopeClause = await ScopeGuard.applyListScope(req, 'inventory_inbound', {
      tableAlias: 'i',
      ownerAlias: 'inbound_stats_owner_scope',
    });
    const { whereClause, params } = buildInboundFilters(req.query, scopeClause);

    const [rows] = await connection.execute(
      `SELECT
        COUNT(*) as total,
        SUM(CASE WHEN i.status = 'draft' THEN 1 ELSE 0 END) as draftCount,
        SUM(CASE WHEN i.status = 'confirmed' THEN 1 ELSE 0 END) as confirmedCount,
        SUM(CASE WHEN i.status = 'completed' THEN 1 ELSE 0 END) as completedCount,
        SUM(CASE WHEN i.status = 'reversed' THEN 1 ELSE 0 END) as reversedCount,
        SUM(CASE WHEN i.status = 'cancelled' THEN 1 ELSE 0 END) as cancelledCount
       FROM inventory_inbound i
       ${scopeClause.join || ''}
       ${whereClause}`,
      params
    );

    const stats = rows[0] || {};
    Object.keys(stats).forEach((key) => {
      stats[key] = Number(stats[key]) || 0;
    });

    ResponseHandler.success(res, stats, 'OK');
  } catch (error) {
    logger.error('获取入库单统计失败:', error);
    ResponseHandler.error(res, '获取入库单统计失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取入库单详情 - 优化版本

const getInboundDetail = async (req, res) => {
  const startTime = Date.now();
  const connection = await db.pool.getConnection();
  try {
    const { id } = req.params;

    // 查询入库单详情
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_inbound',
        id,
        '无权访问该入库单'
      ))
    ) {
      return;
    }

    // 获取入库单主表信息
    const [inboundResult] = await connection.execute(
      `SELECT
        i.*,
        (${INBOUND_FINANCE_STATUS_SUBQUERY}) AS finance_status,
        l.name as location_name,
        DATE_FORMAT(i.inbound_date, '%Y-%m-%d') as inbound_date,
        DATE_FORMAT(i.created_at, '%Y-%m-%d %H:%i:%s') as created_at,
        DATE_FORMAT(i.updated_at, '%Y-%m-%d %H:%i:%s') as updated_at
       FROM inventory_inbound i
       LEFT JOIN locations l ON i.location_id = l.id
       WHERE i.id = ?`,
      [id]
    );

    if (inboundResult.length === 0) {
      return ResponseHandler.error(res, '入库单不存在', 'NOT_FOUND', 404);
    }

    // 获取入库单明细（优先实时业务库存口径，沙箱缺表时自动回退）
    const buildInboundItemsSql = (stockSubquery) => `SELECT
        ii.*,
        m.code as material_code,
        m.name as material_name,
        m.specs as specification,
        u.name as unit_name,
        COALESCE(s.quantity, 0) as stock_quantity
       FROM inventory_inbound_items ii
       LEFT JOIN materials m ON ii.material_id = m.id
       LEFT JOIN units u ON ii.unit_id = u.id
       LEFT JOIN ${stockSubquery} s ON m.id = s.material_id AND s.location_id = ?
       WHERE ii.inbound_id = ?`;
    const inboundItemsParams = [inboundResult[0].location_id, id];
    let itemsResult;
    try {
      [itemsResult] = await connection.execute(
        buildInboundItemsSql(STOCK_SUBQUERY),
        inboundItemsParams
      );
    } catch (stockErr) {
      if (isMissingPostingTableError(stockErr)) {
        try {
          [itemsResult] = await connection.execute(
            buildInboundItemsSql(FORMAL_BALANCE_STOCK_SUBQUERY),
            inboundItemsParams
          );
        } catch (innerErr) {
          if (!isMissingBalanceTableError(innerErr)) throw innerErr;
          [itemsResult] = await connection.execute(
            buildInboundItemsSql(LEDGER_FALLBACK_STOCK_SUBQUERY),
            inboundItemsParams
          );
        }
      } else if (isMissingBalanceTableError(stockErr)) {
        [itemsResult] = await connection.execute(
          buildInboundItemsSql(LEDGER_FALLBACK_STOCK_SUBQUERY),
          inboundItemsParams
        );
      } else {
        throw stockErr;
      }
    }

    const inboundDetail = inventoryInboundMap.toApi({
      ...inboundResult[0],
      remark: inboundResult[0].remark,
      status_text: getStatusText(inboundResult[0].status),
      items: itemsResult,
    });

    const endTime = Date.now();
    const _queryTime = endTime - startTime;

    ResponseHandler.success(res, inboundDetail, '获取入库单详情成功');
  } catch (error) {
    logger.error('获取入库单详情失败:', error);
    ResponseHandler.error(res, '获取入库单详情失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 创建入库单

const createInbound = async (req, res) => {
  try {
    const result = await require('../../../services/business/InventoryInboundCreateService').create(
      req,
      req.body || {}
    );
    ResponseHandler.success(
      res,
      {
        message: '入库单创建成功',
        data: result,
      },
      '创建成功',
      result.replayed ? 200 : 201
    );
  } catch (error) {
    logger.error('创建入库单失败:', error);
    return require('../../../services/business/InventoryCreateRequestService').handleError(
      req,
      res,
      error,
      '创建入库单失败'
    );
  }
};

const updateInbound = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const id = toRequiredInteger(req.params.id);
    if (!id) {
      return ResponseHandler.error(res, '无效的入库单ID', 'VALIDATION_ERROR', 400);
    }

    const ScopeGuard = require('../../../authorization/ScopeGuard');
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_inbound',
        id,
        '无权修改该入库单'
      ))
    ) {
      return;
    }

    await connection.beginTransaction();

    const [inboundRows] = await connection.execute(
      `SELECT id, inbound_no, inbound_date, inbound_type, reference_type, reference_id, reference_no, location_id, status, total_amount, total_amount_unit, operator, inspection_id, inspection_no, remark, created_at, updated_at, created_by, updated_by, is_deleted
       FROM inventory_inbound
       WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );

    if (inboundRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '入库单不存在');
    }

    const currentInbound = inboundRows[0];
    const editableStatuses = [STATUS.INBOUND.DRAFT, STATUS.INBOUND.CONFIRMED];
    if (!editableStatuses.includes(currentInbound.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '已完成或已取消的入库单不允许编辑',
        'VALIDATION_ERROR',
        400
      );
    }

    InboundTransactionService.assertGenericInboundSource(currentInbound);
    const body = inventoryInboundMap.fromApi(req.body || {});
    const {
      inbound_date = currentInbound.inbound_date,
      location_id,
      status = currentInbound.status,
      operator = currentInbound.operator,
      remark = currentInbound.remark,
      items,
      inbound_type = currentInbound.inbound_type || 'other',
      reference_type = currentInbound.reference_type,
      reference_id = currentInbound.reference_id,
      reference_no = currentInbound.reference_no,
    } = body;

    InboundTransactionService.assertGenericInboundSource({ inbound_type, reference_type });

    if (
      currentInbound.inspection_id &&
      (inbound_type !== currentInbound.inbound_type ||
        reference_type !== currentInbound.reference_type ||
        Number(reference_id) !== Number(currentInbound.reference_id))
    ) {
      throw new BusinessError(
        '质检生成的入库单不能更改入库类型或关联任务',
        null,
        'VALIDATION_ERROR',
        400
      );
    }

    const locationId = toRequiredInteger(location_id || currentInbound.location_id);
    const requestedStatus = status || currentInbound.status;
    const nextStatus = currentInbound.status;

    if (!editableStatuses.includes(requestedStatus)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '编辑接口只允许保存未完成单据，完成入库请使用状态流转',
        'VALIDATION_ERROR',
        400
      );
    }

    if (!inbound_date || !locationId || !operator || !Array.isArray(items) || items.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '缺少必填字段：入库日期、仓库、操作人、物料明细不能为空',
        'VALIDATION_ERROR',
        400
      );
    }

    const PeriodValidationService = require('../../../services/business/PeriodValidationService');
    const inventoryCheck = await PeriodValidationService.validateInventoryTransaction(inbound_date);
    if (!inventoryCheck.allowed) {
      await connection.rollback();
      return ResponseHandler.error(res, inventoryCheck.message, 'VALIDATION_ERROR', 400);
    }

    const nextInbound = {
      ...currentInbound,
      inspection_id: currentInbound.inspection_id || body.inspection_id || null,
      inbound_type,
      reference_type,
      reference_id,
      reference_no,
      location_id: locationId,
    };
    await InboundTransactionService.validateProductionSource(connection, nextInbound, items, req);
    await require('../../../services/business/FinalInspectionReleaseService').validate(
      connection,
      nextInbound,
      items
    );
    if (nextStatus === STATUS.INBOUND.CONFIRMED) {
      await ProductionReturnService.validate(connection, nextInbound, items);
    }

    const materialIds = [];
    for (const item of items) {
      const materialId = toRequiredInteger(item.material_id);
      const quantity = toRequiredQuantity(item.quantity);
      if (!materialId || !quantity) {
        await connection.rollback();
        return ResponseHandler.error(res, '物料信息不完整或数量无效', 'VALIDATION_ERROR', 400);
      }
      materialIds.push(materialId);
    }

    const materialInfoMap = await InventoryService.getBatchMaterialInfo(materialIds, connection);

    await connection.execute(
      `UPDATE inventory_inbound
       SET inbound_date = ?,
           inbound_type = ?,
           reference_type = ?,
           reference_id = ?,
           reference_no = ?,
           location_id = ?,
           status = ?,
           operator = ?,
           remark = ?,
           inspection_id = ?, inspection_no = ?,
           updated_at = NOW()
       WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL`,
      [
        inbound_date,
        inbound_type || 'other',
        reference_type || null,
        toNullableInteger(reference_id),
        reference_no || null,
        locationId,
        nextStatus,
        operator,
        remark || null,
        nextInbound.inspection_id || null,
        nextInbound.inspection_no || null,
        id,
      ]
    );

    await connection.execute('DELETE FROM inventory_inbound_items WHERE inbound_id = ?', [id]);

    for (const item of items) {
      const materialId = toRequiredInteger(item.material_id);
      const quantity = toRequiredQuantity(item.quantity);
      const materialInfo = materialInfoMap.get(materialId);
      const unitId = toRequiredInteger(item.unit_id || materialInfo.unitId);
      const itemLocationId = toRequiredInteger(
        item.location_id || locationId || materialInfo.locationId
      );

      if (!unitId) {
        await connection.rollback();
        return ResponseHandler.error(res, '物料单位不能为空', 'VALIDATION_ERROR', 400);
      }

      if (!itemLocationId) {
        await connection.rollback();
        return ResponseHandler.error(res, '物料仓库不能为空', 'VALIDATION_ERROR', 400);
      }

      await connection.execute(
        `INSERT INTO inventory_inbound_items
         (inbound_id, material_id, material_code, material_name, specification, quantity, unit_id, location_id, batch_number, remark)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          materialId,
          item.material_code || materialInfo.code || null,
          item.material_name || materialInfo.name || null,
          item.specification || item.materialSpecs || item.specs || null,
          quantity,
          unitId,
          itemLocationId,
          // 明细批次：仅认 batch_number（FieldMap/API snake 入库列）；空则草稿可空，完成时 InboundTransactionService 强制
          item.batch_number != null && String(item.batch_number).trim() !== ''
            ? String(item.batch_number).trim()
            : null,
          item.remark || null,
        ]
      );
    }

    await connection.commit();
    return ResponseHandler.success(res, { id }, '入库单更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新入库单失败:', error);
    return BusinessError.handleError(res, error, '更新入库单失败', ResponseHandler);
  } finally {
    connection.release();
  }
};

// 从质检单创建入库单

const createInboundFromQuality = async (req, res) => {
  const connection = await db.pool.getConnection();
  const ScopeGuard = require('../../../authorization/ScopeGuard');
  try {
    await connection.beginTransaction();

    const { inbound_date, location_id, operator, remark, items, inspection_id, inspection_no } =
      mapKeysToSnake(req.body || {});

    // 验证必填字段
    if (!inbound_date || !location_id || !operator || !items || items.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '缺少必填字段', 'VALIDATION_ERROR', 400);
    }

    // ===== 年度结存校验 =====
    const PeriodValidationService = require('../../../services/business/PeriodValidationService');
    const inventoryCheck = await PeriodValidationService.validateInventoryTransaction(inbound_date);
    if (!inventoryCheck.allowed) {
      await connection.rollback();
      return ResponseHandler.error(res, inventoryCheck.message, 'VALIDATION_ERROR', 400);
    }
    // ===== 年度结存校验结束 =====

    // 检查质检单状态是否合格；入库类型/引用由 documentReferences SSOT 解析
    let inspectionContext = null;
    const {
      resolveInboundFromInspection,
      INBOUND_TYPE_KEYS,
    } = require('../../../constants/documentReferences');
    let inboundType = INBOUND_TYPE_KEYS.OTHER;
    let referenceType = null;
    let referenceId = null;
    if (inspection_id) {
      const [inspectionResult] = await connection.execute(
        `SELECT id, status, inspection_no, inspection_type, product_id, product_name,
                product_code, quantity, qualified_quantity, unit,
                reference_id, reference_no, task_id, batch_no
         FROM quality_inspections
         WHERE id = ?
         FOR UPDATE`,
        [inspection_id]
      );

      if (inspectionResult.length === 0) {
        await connection.rollback();
        return ResponseHandler.notFound(res, '质检单不存在');
      }

      inspectionContext = inspectionResult[0];
      InboundTransactionService.assertGenericInboundSource(inspectionContext);
      const inspectionTaskId = inspectionContext.task_id || inspectionContext.reference_id;
      if (
        inspectionContext.inspection_type === 'final' &&
        inspectionTaskId &&
        !(await ScopeGuard.denyUnlessAccess(
          res,
          connection,
          req,
          'production_task',
          inspectionTaskId,
          '无权为该生产任务创建入库单',
          { lock: true }
        ))
      ) {
        await connection.rollback();
        return;
      }
      if (!['passed', 'partial', 'completed'].includes(inspectionContext.status)) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '只有质检合格、部分合格或已完成的单据才能生成入库单',
          'VALIDATION_ERROR',
          400
        );
      }

      if ((parseFloat(inspectionContext.qualified_quantity) || 0) <= 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '质检单合格数量必须大于0，不能生成入库单',
          'VALIDATION_ERROR',
          400
        );
      }

      const [existingInbounds] = await connection.execute(
        "SELECT id, inbound_no FROM inventory_inbound WHERE inspection_id = ? AND status NOT IN ('cancelled', 'reversed') AND COALESCE(is_deleted, 0) = 0 AND deleted_at IS NULL LIMIT 1",
        [inspection_id]
      );
      if (existingInbounds.length > 0) {
        await connection.rollback();
        return ResponseHandler.success(
          res,
          {
            id: existingInbounds[0].id,
            inbound_no: existingInbounds[0].inbound_no,
            existed: true,
          },
          '该质检单已创建过入库单'
        );
      }

      const inboundMeta = resolveInboundFromInspection(inspectionContext);
      inboundType = inboundMeta.inboundType;
      referenceType = inboundMeta.referenceType;
      referenceId = inboundMeta.referenceId;
      InboundTransactionService.assertGenericInboundSource({
        inbound_type: inboundType,
        reference_type: referenceType,
      });

      if (inboundType === INBOUND_TYPE_KEYS.PRODUCTION && !referenceId) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '成品终检未关联生产任务，不能创建生产入库单',
          'VALIDATION_ERROR',
          400
        );
      }
    }

    // ✅ 使用统一编码规则引擎生成入库单号
    const inbound_no = await CodeGenerators.generateInboundCode(connection);

    await require('../../../services/business/FinalInspectionReleaseService').validate(
      connection,
      {
        inbound_type: inboundType,
        inspection_id,
        reference_id: referenceId,
      },
      items.map((item) => ({
        ...item,
        material_id: item.material_id || inspectionContext?.product_id,
        batch_number: item.batch_number || item.batch_no || inspectionContext?.batch_no,
      }))
    );
    // 创建入库单（写入审计创建人 + 业务类型/来源，保证生产闭环）
    const ownerStamp = ScopeGuard.tryStampOwner(req, 'inventory_inbound');
    const [inboundResult] = await connection.execute(
      `INSERT INTO inventory_inbound (
         inbound_no, inbound_date, inbound_type, reference_type, reference_id,
         location_id, operator, status, remark, inspection_id, inspection_no,
         created_by, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        inbound_no,
        inbound_date,
        inboundType,
        referenceType,
        referenceId,
        location_id,
        operator,
        'draft',
        remark || null,
        inspection_id || null,
        inspection_no || inspectionContext?.inspection_no || null,
        ownerStamp.created_by,
      ]
    );

    const inbound_id = inboundResult.insertId;

    // 生产入库草稿创建时推进任务至入库中（状态机路径，非裸 UPDATE）
    if (inboundType === INBOUND_TYPE_KEYS.PRODUCTION && referenceId) {
      const { promoteTaskToward } = require('../../../services/business/TaskLifecycleService');
      const promoteResult = await promoteTaskToward(connection, referenceId, 'warehousing', {
        requireOpenInspectionClear: true,
        strict: false,
      });
      if (!promoteResult.promoted && promoteResult.reason !== 'already') {
        logger.warn(
          `[from-quality] 任务 ${referenceId} 未推进至 warehousing: ${promoteResult.reason || promoteResult.status}`
        );
      }
    }

    // 从质检单获取产品信息
    let productId = null;
    let productCode = null;
    let productName = null;

    if (inspection_id) {
      const inspectionInfo = inspectionContext ? [inspectionContext] : [];

      if (inspectionInfo.length > 0) {
        const inspectionType = inspectionInfo[0].inspection_type;
        productId = inspectionInfo[0].product_id || null;
        productCode = inspectionInfo[0].product_code || '';
        productName = inspectionInfo[0].product_name || '';
        // ✅ 使用合格数量而不是检验数量
        const inspectionQuantity =
          inspectionInfo[0].qualified_quantity || inspectionInfo[0].quantity || 0;
        const _inspectionUnit = inspectionInfo[0].unit || '';

        // 如果是成品检验，直接使用product_id作为物料ID
        if (inspectionType === 'final' && productId) {
          // 检查物料表中是否存在该产品ID的记录，同时获取物料的location_id
          const [materialInfo] = await connection.execute(
            'SELECT id, location_id, unit_id FROM materials WHERE id = ? AND deleted_at IS NULL',
            [productId]
          );

          // 如果物料存在，使用items中传入的物料信息创建入库单明细
          if (materialInfo.length > 0) {
            // 成品入库应该使用物料表中定义的库位，而不是请求中的库位
            const materialLocationId = materialInfo[0].location_id;
            const materialUnitId = materialInfo[0].unit_id;

            // 如果物料有指定库位，使用物料的库位；否则使用请求中的库位
            const useLocationId = materialLocationId || location_id;

            // 更新入库单的库位，与物料保持一致
            if (materialLocationId && materialLocationId !== location_id) {
              await connection.execute(
                'UPDATE inventory_inbound SET location_id = ? WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL',
                [materialLocationId, inbound_id]
              );
            }

            // 获取合适的单位ID
            let unitId = materialUnitId;

            // 验证传入的明细数量
            const totalItemsQuantity = items.reduce(
              (sum, item) => sum + parseFloat(item.quantity || 0),
              0
            );

            // 如果items中的数量与质检单数量相差太大，使用质检单的数量
            if (
              Math.abs(totalItemsQuantity - inspectionQuantity) > 0.01 ||
              totalItemsQuantity <= 0
            ) {
              // 根据请求项取第一个项目的单位ID
              unitId = items.length > 0 && items[0].unit_id ? items[0].unit_id : materialUnitId;

              // 创建一个入库明细，使用质检单的数量
              await connection.execute(
                'INSERT INTO inventory_inbound_items (inbound_id, material_id, unit_id, quantity, batch_number, remark, location_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [
                  inbound_id,
                  productId,
                  unitId,
                  inspectionQuantity,
                  inspectionContext.batch_no,
                  null,
                  useLocationId,
                ]
              );
            } else {
              // 使用items中的信息创建入库明细
              for (const item of items) {
                const { unit_id, quantity, batch_no, batch_number, remark: itemRemark } = item;
                const sourceBatch = inspectionContext.batch_no;
                const requestedBatch = batch_no || batch_number || sourceBatch;
                if (!sourceBatch || String(requestedBatch).trim() !== String(sourceBatch).trim()) {
                  await connection.rollback();
                  return ResponseHandler.error(
                    res,
                    '生产入库批次必须与成品终检一致',
                    'VALIDATION_ERROR',
                    400
                  );
                }

                // 确保必填字段都存在
                if (!unit_id || !quantity || quantity <= 0) {
                  await connection.rollback();
                  return ResponseHandler.error(
                    res,
                    '物料明细字段不完整或无效',
                    'VALIDATION_ERROR',
                    400
                  );
                }

                await connection.execute(
                  'INSERT INTO inventory_inbound_items (inbound_id, material_id, unit_id, quantity, batch_number, remark, location_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
                  [
                    inbound_id,
                    productId,
                    unit_id,
                    quantity,
                    sourceBatch,
                    itemRemark || null,
                    useLocationId,
                  ]
                );
              }
            }

            await connection.commit();

            return ResponseHandler.success(
              res,
              {
                success: true,
                message: '入库单创建成功',
                data: {
                  id: inbound_id,
                  inbound_no,
                },
              },
              '创建成功',
              201
            );
          }
        }
      }
    }

    // 如果无法直接使用产品ID或者不是成品检验，按照原来的逻辑处理
    // 插入入库物料明细
    for (const item of items) {
      const { material_id, unit_id, quantity, batch_no, remark: itemRemark } = item;

      // 确保所有必填字段都存在
      if (!material_id || !unit_id || !quantity || quantity <= 0) {
        await connection.rollback();
        return ResponseHandler.error(res, '物料明细字段不完整或无效', 'VALIDATION_ERROR', 400);
      }

      // 检查material_id是否存在于materials表中
      const [materialCheck] = await connection.execute(
        'SELECT id, code FROM materials WHERE id = ? AND deleted_at IS NULL',
        [material_id]
      );

      // 每个物料项都有自己的物料ID，默认使用请求中的material_id
      let validMaterialId = material_id;
      let foundMaterial = false;

      // 如果物料ID不存在，尝试查找对应的产品物料关联
      if (materialCheck.length === 0) {
        // 尝试用质检单的product_code查找物料
        if (productCode) {
          // 先尝试使用产品代码查找物料code字段
          const [materialByCode] = await connection.execute(
            'SELECT id FROM materials WHERE code = ?',
            [productCode]
          );

          if (materialByCode.length > 0) {
            validMaterialId = materialByCode[0].id;

            foundMaterial = true;
          } else if (productCode || productName) {
            // 如果在code字段中找不到，尝试在specs字段中查找
            const [materialBySpecs] = await connection.execute(
              'SELECT id FROM materials WHERE specs = ? OR name = ?',
              [productCode, productName]
            );

            if (materialBySpecs.length > 0) {
              validMaterialId = materialBySpecs[0].id;

              foundMaterial = true;
            }
          }
        }

        if (!foundMaterial) {
          await connection.rollback();
          return ResponseHandler.error(
            res,
            `物料“${productCode || materialCheck[0]?.code || '所选物料'}”不存在，不能用其他物料替代入库。请先维护质检单产品与物料主数据的对应关系`,
            'VALIDATION_ERROR',
            400
          );
        }
      }

      await connection.execute(
        'INSERT INTO inventory_inbound_items (inbound_id, material_id, unit_id, quantity, batch_number, remark, location_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [
          inbound_id,
          validMaterialId,
          unit_id,
          quantity,
          batch_no || null,
          itemRemark || null,
          item.location_id || location_id, // 优先使用前台明确传来的明细级存放仓位（例如退回死料区的仓位）
        ]
      );
    }

    await connection.commit();

    return ResponseHandler.success(
      res,
      {
        success: true,
        message: '入库单创建成功',
        data: {
          id: inbound_id,
          inbound_no,
        },
      },
      '创建成功',
      201
    );
  } catch (err) {
    await connection.rollback();
    logger.error('创建入库单错误:', err);
    return BusinessError.handleError(res, err, '服务器错误', ResponseHandler);
  } finally {
    connection.release();
  }
};

// 更新入库单状态（死锁时整事务重试）

const updateInboundStatus = async (req, res) => {
  const { id } = req.params;
  // 兼容 newStatus / status / new_status（与出库状态接口对齐）
  const newStatus = req.body?.newStatus ?? req.body?.status ?? req.body?.new_status;

  if (!id || isNaN(parseInt(id, 10))) {
    return ResponseHandler.error(res, '无效的入库单ID', 'VALIDATION_ERROR', 400);
  }

  if (!newStatus) {
    return ResponseHandler.error(res, '缺少目标状态 newStatus', 'VALIDATION_ERROR', 400);
  }

  const validStatuses = ['draft', 'confirmed', 'completed', 'reversed', 'cancelled'];
  if (!validStatuses.includes(newStatus)) {
    return ResponseHandler.error(res, `无效的状态值: ${newStatus}`, 'VALIDATION_ERROR', 400);
  }

  const isDeadlockError = (err) =>
    err && (err.code === 'ER_LOCK_DEADLOCK' || /Deadlock/i.test(err.message || ''));

  // 状态变更前统一校验对象存在性（与列表/详情同一入口）
  {
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const preConn = await db.pool.getConnection();
    try {
      if (
        !(await ScopeGuard.denyUnlessAccess(
          res,
          preConn,
          req,
          'inventory_inbound',
          id,
          '无权变更该入库单状态'
        ))
      ) {
        return;
      }
    } finally {
      preConn.release();
    }
  }

  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const [inboundData] = await connection.execute(
        `SELECT id, inbound_no, inbound_date, inbound_type, reference_type, reference_id, reference_no, location_id, status, total_amount, total_amount_unit, operator, inspection_id, inspection_no, remark, created_at, updated_at, created_by, updated_by, is_deleted
         FROM inventory_inbound
         WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL
         FOR UPDATE`,
        [id]
      );

      if (inboundData.length === 0) {
        await connection.rollback();
        return ResponseHandler.error(res, '入库单不存在或已被删除', 'NOT_FOUND', 404);
      }

      const currentStatus = inboundData[0].status;
      if ([STATUS.INBOUND.CONFIRMED, STATUS.INBOUND.COMPLETED].includes(newStatus)) {
        InboundTransactionService.assertGenericInboundSource(inboundData[0]);
        InboundTransactionService.assertStandaloneInboundAccountingSource(inboundData[0]);
        if (['production', 'production_return'].includes(inboundData[0].inbound_type)) {
          const [items] = await connection.execute(
            'SELECT * FROM inventory_inbound_items WHERE inbound_id = ?',
            [id]
          );
          await InboundTransactionService.validateProductionSource(
            connection,
            inboundData[0],
            items,
            req
          );
          await require('../../../services/business/FinalInspectionReleaseService').validate(
            connection,
            inboundData[0],
            items
          );
          if (newStatus === STATUS.INBOUND.CONFIRMED) {
            await ProductionReturnService.validate(connection, inboundData[0], items);
          }
        }
      }
      const validTransitions = INVENTORY_INBOUND_TRANSITIONS;
      let canRetryRejectedPosting = false;
      if (newStatus === STATUS.INBOUND.COMPLETED && currentStatus === newStatus) {
        const [latestPostingRows] = await connection.execute(
          `SELECT finance_status
             FROM inventory_posting_documents
            WHERE source_type = 'inbound'
              AND (source_id = ? OR source_no = ?)
              AND posting_kind = 'movement'
            ORDER BY posting_sequence DESC, id DESC
            LIMIT 1`,
          [Number(id), inboundData[0].inbound_no]
        );
        canRetryRejectedPosting = latestPostingRows[0]?.finance_status === 'rejected';
      }

      if (
        !validTransitions[currentStatus] ||
        (!validTransitions[currentStatus].includes(newStatus) && !canRetryRejectedPosting)
      ) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `无法从 "${currentStatus}" 状态转换为 "${newStatus}" 状态`,
          'VALIDATION_ERROR',
          400
        );
      }

      if (newStatus === STATUS.INBOUND.COMPLETED) {
        await InboundTransactionService.confirmInbound(
          connection,
          id,
          getRequestActorLabel(req),
          inboundData[0],
          toRequiredInteger(req.user?.id),
          { skipSideEffects: Boolean(canRetryRejectedPosting) }
        );
      }

      if (newStatus === STATUS.INBOUND.REVERSED) {
        const InventoryPostingService = require('../../../services/InventoryPostingService');
        const posting = await InventoryPostingService.requireApprovedForTransaction(connection, {
          reference_no: inboundData[0].inbound_no,
          reference_type: 'inbound',
        });
        const reversal = await InventoryPostingService.requestReversal(
          posting.id,
          InventoryPostingService.actorFromRequest(req),
          `冲销入库单 ${inboundData[0].inbound_no}`,
          {
            sourceType: 'inbound',
            sourceId: Number(id),
            sourceNo: inboundData[0].inbound_no,
            referenceType: inboundData[0].reference_type,
            referenceId: inboundData[0].reference_id,
            productionTaskId: inboundData[0].reference_id,
          },
          connection
        );
        await connection.commit();
        return ResponseHandler.success(
          res,
          {
            id: Number(id),
            status: currentStatus,
            reversalDocumentId: reversal.reversalDocumentId,
            financeStatus: reversal.financeStatus,
          },
          '入库反审核申请已提交，待财务审批后正式冲销'
        );
      }

      if (!(currentStatus === newStatus && canRetryRejectedPosting)) {
        const [statusUpdate] = await connection.execute(
          'UPDATE inventory_inbound SET status = ?, updated_by = ?, updated_at = NOW() WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL AND status = ?',
          [newStatus, toRequiredInteger(req.user?.id), id, currentStatus]
        );
        if (!statusUpdate.affectedRows) {
          await connection.rollback();
          return ResponseHandler.error(
            res,
            '入库单状态已变更，请刷新后重试',
            'VALIDATION_ERROR',
            400
          );
        }
      }

      await connection.commit();
      if (newStatus === STATUS.INBOUND.COMPLETED) {
        const SalesOrderStatusService = require('../../../services/business/SalesOrderStatusService');
        await SalesOrderStatusService.checkAndReleasePendingOrders();
      }
      return ResponseHandler.success(res, null, '入库单状态更新成功');
    } catch (error) {
      try {
        await connection.rollback();
      } catch {
        // ignore
      }
      lastError = error;
      if (isDeadlockError(error) && attempt < 3) {
        logger.warn(`更新入库单状态死锁，整事务重试 ${attempt}/3: inboundId=${id}`);
        await new Promise((r) => setTimeout(r, 40 * attempt));
        continue;
      }
      logger.error('更新入库单状态失败:', error);
      const businessStatus = Number(error?.httpStatus || error?.statusCode);
      const responseStatus =
        Number.isInteger(businessStatus) && businessStatus >= 400 && businessStatus < 500
          ? businessStatus
          : 500;
      const responseCode = error?.errorCode || error?.code || 'SERVER_ERROR';
      return ResponseHandler.error(
        res,
        error.message || '更新入库单状态失败',
        responseCode,
        responseStatus,
        error
      );
    } finally {
      connection.release();
    }
  }

  logger.error('更新入库单状态失败(重试用尽):', lastError);
  const businessStatus = Number(lastError?.httpStatus || lastError?.statusCode);
  const responseStatus =
    Number.isInteger(businessStatus) && businessStatus >= 400 && businessStatus < 500
      ? businessStatus
      : 500;
  return ResponseHandler.error(
    res,
    lastError?.message || '更新入库单状态失败',
    lastError?.errorCode || lastError?.code || 'SERVER_ERROR',
    responseStatus,
    lastError
  );
};

const assertInboundDeletable = async (connection, res, req, inbounds, isBatch = false) => {
  const ScopeGuard = require('../../../authorization/ScopeGuard');
  const taskIds = Array.from(
    new Set(
      inbounds
        .filter((row) => row.reference_type === 'production_task' && toRequiredInteger(row.reference_id))
        .map((row) => toRequiredInteger(row.reference_id))
    )
  );
  if (
    taskIds.length > 0 &&
    !(await ScopeGuard.denyUnlessAllAccess(
      res,
      connection,
      req,
      'production_task',
      taskIds,
      isBatch ? '批量删除包含无权访问的生产任务入库单' : '无权删除该生产任务关联的入库单'
    ))
  ) {
    return false;
  }

  const nonDrafts = inbounds.filter((row) => row.status !== STATUS.INBOUND.DRAFT);
  if (nonDrafts.length > 0) {
    ResponseHandler.error(
      res,
      isBatch
        ? `以下入库单不是草稿状态，无法删除: ${nonDrafts.map((row) => row.inbound_no).join(', ')}`
        : '只能删除草稿状态的入库单',
      'VALIDATION_ERROR',
      400
    );
    return false;
  }
  return true;
};

const deleteInbound = async (req, res) => {
  const id = toRequiredInteger(req.params.id);
  if (!id) {
    return ResponseHandler.error(res, '无效的入库单ID', 'VALIDATION_ERROR', 400);
  }

  const connection = await db.pool.getConnection();
  try {
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_inbound',
        id,
        '无权删除该入库单'
      ))
    ) {
      return;
    }

    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT id, inbound_no, status, reference_type, reference_id
         FROM inventory_inbound
        WHERE id = ? AND is_deleted = 0 AND deleted_at IS NULL
        FOR UPDATE`,
      [id]
    );
    if (rows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '入库单不存在', 'NOT_FOUND', 404);
    }
    if (!(await assertInboundDeletable(connection, res, req, rows, false))) {
      await connection.rollback();
      return;
    }

    await connection.execute('DELETE FROM inventory_inbound_items WHERE inbound_id = ?', [id]);
    await softDelete(connection, 'inventory_inbound', 'id', id);
    await connection.commit();
    return ResponseHandler.success(res, null, '入库单删除成功');
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // ignore
    }
    logger.error('删除入库单失败:', error);
    return ResponseHandler.error(res, '删除入库单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

const batchDeleteInbound = async (req, res) => {
  const { ids } = req.body || {};
  const normalizedIds = Array.isArray(ids) ? [...new Set(ids.map((id) => Number(id)))] : [];
  if (
    normalizedIds.length === 0 ||
    (Array.isArray(ids) && ids.length > MAX_BATCH_INBOUND_IDS) ||
    normalizedIds.length !== (Array.isArray(ids) ? ids.length : 0) ||
    normalizedIds.some((id) => !Number.isInteger(id) || id <= 0)
  ) {
    return ResponseHandler.error(res, '请选择至少一个有效入库单', 'VALIDATION_ERROR', 400);
  }

  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    if (
      !(await ScopeGuard.denyUnlessAllAccess(
        res,
        connection,
        req,
        'inventory_inbound',
        normalizedIds,
        '批量删除包含无权访问的入库单'
      ))
    ) {
      await connection.rollback();
      return;
    }

    const placeholders = normalizedIds.map(() => '?').join(',');
    const [inbounds] = await connection.execute(
      `SELECT id, inbound_no, status, reference_type, reference_id
         FROM inventory_inbound
        WHERE id IN (${placeholders}) AND is_deleted = 0 AND deleted_at IS NULL
        FOR UPDATE`,
      normalizedIds
    );
    if (inbounds.length !== normalizedIds.length) {
      await connection.rollback();
      return ResponseHandler.error(res, '部分入库单不存在或已删除', 'NOT_FOUND', 404);
    }
    if (!(await assertInboundDeletable(connection, res, req, inbounds, true))) {
      await connection.rollback();
      return;
    }

    await connection.execute(
      `DELETE FROM inventory_inbound_items WHERE inbound_id IN (${placeholders})`,
      normalizedIds
    );
    await softDeleteBatch(connection, 'inventory_inbound', 'id', normalizedIds);
    await connection.commit();
    return ResponseHandler.success(
      res,
      { affectedRows: inbounds.length },
      `成功删除 ${inbounds.length} 个入库单`
    );
  } catch (error) {
    try {
      await connection.rollback();
    } catch {
      // ignore
    }
    logger.error('批量删除入库单失败:', error);
    return ResponseHandler.error(res, '批量删除入库单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 获取物料列表 - 从baseData获取

module.exports = {
  getInboundList,
  getInboundStatistics,
  getInboundDetail,
  createInbound,
  updateInbound,
  createInboundFromQuality,
  updateInboundStatus,
  deleteInbound,
  batchDeleteInbound,
};
