/**
 * outboundCrudController.js - 出库单CRUD操作
 * 从 inventoryOutboundController.js 拆分
 */

const { ResponseHandler } = require('../../../../utils/responseHandler');
const { logger } = require('../../../../utils/logger');
const { parsePagination, appendPaginationSQL } = require('../../../../utils/safePagination');
const { CodeGenerators } = require('../../../../utils/codeGenerator');
const db = require('../../../../config/db');
const { softDelete } = require('../../../../utils/softDelete');
const InventoryService = require('../../../../services/InventoryService');
const {
  checkAndUpdateTaskStatus,
  _syncProductionStatus,
} = require('../inventoryConsistencyController');
const ScopeGuard = require('../../../../authorization/ScopeGuard');

const {
  getMaterialInfoMap,
  normalizeOutboundItem,
  normalizeIssueQuantities,
  STATUS,
  getStatusText,
  assertOutboundSourceAccess,
} = require('./outboundHelpers');

const { fetchBomItemsForOutbound } = require('./outboundBomController');
const { resolveActorLabel, getRequestActorLabel } = require('../../../../utils/userUtils');
const { inventoryOutboundMap } = require('../../../../utils/inventory/inventoryFieldMap');
const InventoryCreateRequestService = require('../../../../services/business/InventoryCreateRequestService');
const DataScopeService = require('../../../../services/DataScopeService');
const BusinessError = require('../../../../utils/BusinessError');
const { assertShopFloorOutbound } = require('../../../../authorization/shopFloorMaterialRequest');
const { currentDateString, toLocalDateString } = require('../../../../utils/dateUtils');
const {
  executeWithOperationalAndLedgerFallback,
  operationalMaterialStockSubquery,
} = require('../../../../utils/operationalStockSql');

// Each source contributes only its latest movement. Pending or rejected
// supplements keep the whole outbound from being reported as fully approved.
const OUTBOUND_FINANCE_STATUS_JOIN = `
  LEFT JOIN inventory_posting_documents outbound_posting ON outbound_posting.id = (
    SELECT posting.id
    FROM inventory_posting_documents posting
    WHERE posting.posting_kind = 'movement'
      AND (
        (posting.source_type = 'outbound'
          AND (posting.source_id = o.id OR (posting.source_id IS NULL AND posting.source_no = o.outbound_no COLLATE utf8mb4_unicode_ci)))
        OR (posting.source_type = 'outbound_supplement'
          AND (posting.source_id = o.id OR (posting.source_id IS NULL AND posting.source_no = CONCAT(o.outbound_no, '-补发') COLLATE utf8mb4_unicode_ci)))
      )
      AND NOT EXISTS (
        SELECT 1 FROM inventory_posting_documents newer
        WHERE newer.source_type = posting.source_type
          AND newer.source_no = posting.source_no
          AND newer.posting_kind = 'movement'
          AND (newer.posting_sequence > posting.posting_sequence
            OR (newer.posting_sequence = posting.posting_sequence AND newer.id > posting.id))
      )
    ORDER BY CASE posting.finance_status
      WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 WHEN 'reversed' THEN 2
      WHEN 'approved' THEN 3 ELSE 4 END,
      posting.posting_sequence DESC, posting.id DESC
    LIMIT 1
  )
`;

// 历史迁移过账可能仍为 approved；已冲销/已取消的业务单据不计入当前已审核。
const APPROVED_OUTBOUND_BUSINESS_STATUS_SQL = "o.status IN ('completed', 'partial_completed')";
const OUTBOUND_DISPLAY_STATUS_SQL = `CASE
  WHEN ${APPROVED_OUTBOUND_BUSINESS_STATUS_SQL} AND outbound_posting.finance_status = 'approved' THEN 'approved'
  ELSE o.status
END`;

const OUTBOUND_FINANCE_STATUS_TEXT = Object.freeze({
  approved: '已审核',
  pending: '待财务审',
  rejected: '财务驳回',
});

const getOutboundDisplayStatusText = (outbound) => {
  if (
    ['completed', 'partial_completed'].includes(outbound.status) &&
    OUTBOUND_FINANCE_STATUS_TEXT[outbound.finance_status]
  ) {
    return OUTBOUND_FINANCE_STATUS_TEXT[outbound.finance_status];
  }

  return getStatusText(outbound.status);
};

const OUTBOUND_TYPE_SQL = `CASE
  WHEN o.outbound_type IS NOT NULL AND o.outbound_type != '' AND o.outbound_type NOT IN ('manual', 'other') THEN o.outbound_type
  WHEN o.production_task_id IS NOT NULL OR o.reference_type = 'production_task' THEN 'production'
  WHEN o.sales_order_id IS NOT NULL OR o.reference_type = 'sales_order' THEN 'sales'
  WHEN o.reference_type = 'outsourced' THEN 'outsourced'
  ELSE COALESCE(o.outbound_type, 'manual')
END`;

// The inventory page uses business states like inbound. Existing clients retain
// their approval-oriented status filter unless they explicitly select this mode.
const getOutboundStatusSql = (query) =>
  query.statusMode === 'business' ? 'o.status' : OUTBOUND_DISPLAY_STATUS_SQL;

const VALID_FINANCE_STATUSES = new Set(['pending', 'approved', 'rejected', 'reversed']);

const buildOutboundFilters = (query) => {
  const {
    search = '',
    outboundNo = '',
    materialName = '',
    locationId = '',
    outboundType = '',
    status = '',
    financeStatus = '',
    productionPlanId = '',
    productionGroupId = '',
    production_plan_id = productionPlanId,
    production_group_id = productionGroupId,
    startDate = '',
    endDate = '',
  } = query;
  let whereClause = 'WHERE o.deleted_at IS NULL';
  const params = [];

  if (search) {
    whereClause += ` AND o.id IN (
      SELECT DISTINCT o2.id
      FROM inventory_outbound o2
      LEFT JOIN production_tasks pt2 ON o2.reference_type = 'production_task' AND o2.reference_id = pt2.id
      LEFT JOIN materials p2 ON pt2.product_id = p2.id
      WHERE o2.outbound_no LIKE ? OR p2.name LIKE ? OR p2.code LIKE ? OR p2.specs LIKE ?
    )`;
    params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`);
  }
  if (outboundNo) {
    whereClause += ' AND o.outbound_no LIKE ?';
    params.push(`%${outboundNo}%`);
  }
  // EXISTS filters the document without dropping its other material rows from
  // the aggregates, so counts and quantities continue to describe the whole document.
  if (materialName) {
    const pattern = `%${materialName}%`;
    whereClause += ` AND (
      EXISTS (
        SELECT 1 FROM inventory_outbound_items oi_search
        LEFT JOIN materials m_search ON oi_search.material_id = m_search.id
        WHERE oi_search.outbound_id = o.id
          AND (m_search.name LIKE ? OR m_search.code LIKE ? OR m_search.specs LIKE ?)
      )
      OR (p.name LIKE ? OR p.code LIKE ? OR p.specs LIKE ?)
    )`;
    params.push(pattern, pattern, pattern, pattern, pattern, pattern);
  }
  if (locationId) {
    whereClause += ` AND EXISTS (
      SELECT 1 FROM inventory_outbound_items oi_location
      JOIN materials m_location ON oi_location.material_id = m_location.id
      WHERE oi_location.outbound_id = o.id AND m_location.location_id = ?
    )`;
    params.push(locationId);
  }
  if (outboundType) {
    whereClause += ` AND (${OUTBOUND_TYPE_SQL}) = ?`;
    params.push(outboundType);
  }
  if (status) {
    whereClause += ` AND (${getOutboundStatusSql(query)}) = ?`;
    params.push(status);
  }
  const normalizedFinanceStatus = String(financeStatus || '').trim();
  const hasFinanceStatusFilter = VALID_FINANCE_STATUSES.has(normalizedFinanceStatus);
  if (hasFinanceStatusFilter) {
    whereClause += " AND o.status IN ('completed', 'partial_completed') AND outbound_posting.finance_status = ?";
    params.push(normalizedFinanceStatus);
  }
  if (production_plan_id) {
    whereClause += ' AND o.reference_id = ? AND o.reference_type = "production_plan"';
    params.push(production_plan_id);
  }
  if (production_group_id) {
    whereClause += ' AND p.production_group_id = ?';
    params.push(production_group_id);
  }
  if (startDate) {
    whereClause += ' AND o.outbound_date >= ?';
    params.push(startDate);
  }
  if (endDate) {
    whereClause += ' AND o.outbound_date <= ?';
    params.push(endDate);
  }
  return {
    whereClause,
    params,
    requiresProductionJoin: Boolean(production_group_id || materialName),
    requiresFinanceJoin: hasFinanceStatusFilter,
  };
};

const getOutboundList = async (req, res) => {
  try {
    // 确保参数为数字类型
    const pagination = parsePagination(req.query.page, req.query.limit || req.query.pageSize, {
      defaultPageSize: 20,
      maxPageSize: 100,
    });
    const filters = buildOutboundFilters(req.query);
    let whereClause = filters.whereClause;
    const params = filters.params;
    const statusSql = getOutboundStatusSql(req.query);
    const scopeClause = await ScopeGuard.applyListScope(req, 'inventory_outbound', {
      tableAlias: 'o',
      ownerAlias: 'outbound_owner_scope',
    });

    whereClause += scopeClause.where;
    params.push(...scopeClause.params);

    // 筛选只连接实际使用的主表关系；物料/库位筛选已有 EXISTS，不需要扩展明细行。
    const productionFilterJoin = filters.requiresProductionJoin
      ? `LEFT JOIN production_tasks pt ON pt.id = COALESCE(o.production_task_id, CASE WHEN o.reference_type = 'production_task' THEN o.reference_id ELSE NULL END)
           LEFT JOIN materials p ON pt.product_id = p.id`
      : '';
    const financeFilterJoin =
      filters.requiresFinanceJoin || (req.query.status && req.query.statusMode !== 'business')
        ? OUTBOUND_FINANCE_STATUS_JOIN
        : '';
    const pageQuery = appendPaginationSQL(
      `SELECT o.* FROM inventory_outbound o
       ${financeFilterJoin}
       ${productionFilterJoin}
       ${scopeClause.join}
       ${whereClause}
       ORDER BY o.created_at DESC, o.id DESC`,
      pagination.limit,
      pagination.offset
    );

    // 主单分页后才读取完整明细及展示用财审状态，汇总规模随页大小而非历史总量增长。
    const listQuery = `
      SELECT
        o.id,
        o.outbound_no,
        DATE_FORMAT(o.outbound_date, '%Y-%m-%d') as outbound_date,
        GROUP_CONCAT(DISTINCT l.name) as location_names,
        GROUP_CONCAT(DISTINCT CASE WHEN pg.name IS NOT NULL THEN pg.name END) as production_group_names,
        p.code as product_code,
        p.name as product_name,
        p.specs as product_specs,
        pt.quantity as product_quantity,
        o.status,
        outbound_posting.finance_status,
        o.operator,
        CASE
          WHEN o.operator = 'system' THEN '系统'
          ELSE COALESCE(
            (SELECT u.real_name FROM users u WHERE u.username = o.operator LIMIT 1),
            (SELECT u.username FROM users u WHERE u.username = o.operator LIMIT 1),
            o.operator
          )
        END as operator_name,
        o.remark,
        o.created_at,
        DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') as created_at_formatted,
        DATE_FORMAT(o.updated_at, '%Y-%m-%d %H:%i:%s') as updated_at,
        COUNT(DISTINCT oi.id) as items_count,
        COALESCE(SUM(oi.quantity), 0) as total_quantity,
        MAX(first_material.code) as material_code,
        MAX(first_material.name) as material_name,
        MAX(first_material.specs) as material_specs,
        MAX(first_item.quantity) as first_item_quantity,
        CASE WHEN COUNT(DISTINCT mu.id) = 1 THEN MAX(mu.name) ELSE NULL END as item_unit_name,
        ${OUTBOUND_TYPE_SQL} as outbound_type,
        o.reference_id,
        o.reference_type
      FROM (${pageQuery}) o
      ${OUTBOUND_FINANCE_STATUS_JOIN}
      LEFT JOIN inventory_outbound_items oi ON o.id = oi.outbound_id
      LEFT JOIN inventory_outbound_items first_item ON first_item.id = (
        SELECT MIN(oi_first.id) FROM inventory_outbound_items oi_first WHERE oi_first.outbound_id = o.id
      )
      LEFT JOIN materials first_material ON first_item.material_id = first_material.id
      LEFT JOIN materials m ON oi.material_id = m.id
      LEFT JOIN units mu ON m.unit_id = mu.id
      LEFT JOIN locations l ON m.location_id = l.id
      LEFT JOIN production_tasks pt ON pt.id = COALESCE(o.production_task_id, CASE WHEN o.reference_type = 'production_task' THEN o.reference_id ELSE NULL END)
      LEFT JOIN materials p ON pt.product_id = p.id
      LEFT JOIN departments pg ON p.production_group_id = pg.id AND pg.status = 1
      GROUP BY o.id, o.outbound_no, o.outbound_date, o.status, outbound_posting.finance_status, o.operator, o.remark, o.created_at, o.updated_at, o.reference_id, o.reference_type, o.outbound_type, o.production_task_id, o.sales_order_id, p.code, p.name, p.specs, pt.quantity, pg.name
      ORDER BY o.created_at DESC, o.id DESC
    `;

    // 分页由安全分页工具生成；统计复用原始筛选及权限参数。
    const filterParams = [...params];
    const [outbounds] = await db.pool.query(listQuery, params);

    // 总数不依赖展示明细，也不在无财审状态筛选时读取过账历史。
    const countQuery = `
      SELECT COUNT(DISTINCT o.id) as total
      FROM inventory_outbound o
      ${financeFilterJoin}
      ${productionFilterJoin}
      ${scopeClause.join}
      ${whereClause}
    `;

    const [countResult] = await db.pool.query(countQuery, filterParams);
    const total = countResult[0].total;

    const statsQuery = `
      SELECT ${statusSql} as status, COUNT(DISTINCT o.id) as count
      FROM inventory_outbound o
      ${req.query.statusMode === 'business' && !filters.requiresFinanceJoin ? '' : OUTBOUND_FINANCE_STATUS_JOIN}
      ${productionFilterJoin}
      ${scopeClause.join}
      ${whereClause}
      GROUP BY ${statusSql}
    `;
    const [statsRows] = await db.pool.query(statsQuery, filterParams);
    const statistics = {
      total,
      draftCount: 0,
      confirmedCount: 0,
      partialCompletedCount: 0,
      completedCount: 0,
      reversedCount: 0,
      cancelledCount: 0,
      approvedCount: 0,
    };
    const statusStatsMap = {
      draft: 'draftCount',
      confirmed: 'confirmedCount',
      partial_completed: 'partialCompletedCount',
      completed: 'completedCount',
      approved: 'approvedCount',
      reversed: 'reversedCount',
      cancelled: 'cancelledCount',
    };
    for (const row of statsRows) {
      const key = statusStatsMap[row.status];
      if (key) {
        statistics[key] = Number(row.count) || 0;
      }
    }

    // 出参仅 camel（inventoryOutboundMap）
    const items = outbounds.map((item) => {
      const api = inventoryOutboundMap.toApi({
        ...item,
        remarks: item.remark,
      });
      api.operatorName = item.operator_name ?? null;
      api.locationNames = item.location_names ?? null;
      api.locationName = item.location_names ?? null;
      api.materialCode = item.material_code ?? null;
      api.materialName = item.material_name ?? null;
      api.materialSpecs = item.material_specs ?? null;
      api.firstItemQuantity =
        item.first_item_quantity != null ? Number(item.first_item_quantity) : null;
      api.productionGroupNames = item.production_group_names ?? null;
      api.productCode = item.product_code ?? null;
      api.productName = item.product_name ?? null;
      api.productSpecs = item.product_specs ?? null;
      api.productQuantity = item.product_quantity != null ? Number(item.product_quantity) : null;
      api.itemsCount = Number(item.items_count) || 0;
      api.totalQuantity = Number(item.total_quantity) || 0;
      api.itemUnitName = item.item_unit_name ?? null;
      api.createdAtFormatted = item.created_at_formatted ?? null;
      api.statusText =
        req.query.statusMode === 'business'
          ? getStatusText(item.status)
          : getOutboundDisplayStatusText(item);
      return api;
    });

    ResponseHandler.paginated(
      res,
      items,
      total,
      pagination.page,
      pagination.pageSize,
      '获取出库单列表成功',
      { statistics }
    );
  } catch (error) {
    logger.error('获取出库单列表失败:', error);
    ResponseHandler.error(res, '获取出库单列表失败', 'SERVER_ERROR', 500, error);
  }
};

const exportOutbound = async (req, res) => {
  try {
    const filters = buildOutboundFilters(req.query);
    let whereClause = filters.whereClause;
    const params = filters.params;
    const scopeClause = await ScopeGuard.applyListScope(req, 'inventory_outbound', {
      tableAlias: 'o',
      ownerAlias: 'outbound_export_owner_scope',
    });

    whereClause += scopeClause.where || '';
    params.push(...(scopeClause.params || []));

    const [rows] = await db.pool.query(
      `
      SELECT
        o.outbound_no,
        DATE_FORMAT(o.outbound_date, '%Y-%m-%d') as outbound_date,
        o.status,
        outbound_posting.finance_status,
        ${OUTBOUND_TYPE_SQL} as outbound_type,
        o.reference_type,
        o.reference_id,
        COALESCE(
          (SELECT u.real_name FROM users u WHERE u.username = o.operator LIMIT 1),
          o.operator
        ) as operator_name,
        COUNT(DISTINCT oi.id) as item_count,
        COALESCE(SUM(COALESCE(NULLIF(oi.actual_quantity, 0), oi.quantity)), 0) as actual_quantity,
        COALESCE(SUM(oi.shortage_quantity), 0) as shortage_quantity,
        GROUP_CONCAT(DISTINCT l.name ORDER BY l.name SEPARATOR ', ') as location_names,
        GROUP_CONCAT(DISTINCT pg.name ORDER BY pg.name SEPARATOR ', ') as production_group_names,
        o.remark,
        DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') as created_at
      FROM inventory_outbound o
      ${OUTBOUND_FINANCE_STATUS_JOIN}
      LEFT JOIN inventory_outbound_items oi ON o.id = oi.outbound_id
      LEFT JOIN materials m ON oi.material_id = m.id
      LEFT JOIN locations l ON m.location_id = l.id
      LEFT JOIN production_tasks pt ON pt.id = COALESCE(o.production_task_id, CASE WHEN o.reference_type = 'production_task' THEN o.reference_id ELSE NULL END)
      LEFT JOIN materials p ON pt.product_id = p.id
      LEFT JOIN departments pg ON p.production_group_id = pg.id AND pg.status = 1
      ${scopeClause.join || ''}
      ${whereClause}
      GROUP BY o.id, o.outbound_no, o.outbound_date, o.status, o.outbound_type, o.reference_type,
               o.reference_id, o.operator, o.remark, o.created_at, outbound_posting.finance_status
      ORDER BY o.created_at DESC
      `,
      params
    );

    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('出库单');
    worksheet.columns = [
      { header: '出库单号', key: 'outbound_no', width: 20 },
      { header: '出库日期', key: 'outbound_date', width: 14 },
      { header: '状态', key: 'status_text', width: 24 },
      { header: '类型', key: 'outbound_type', width: 16 },
      { header: '关联类型', key: 'reference_type', width: 18 },
      { header: '关联ID', key: 'reference_id', width: 12 },
      { header: '仓库', key: 'location_names', width: 24 },
      { header: '生产组', key: 'production_group_names', width: 20 },
      { header: '明细数', key: 'item_count', width: 10 },
      { header: '实发数量', key: 'actual_quantity', width: 14 },
      { header: '缺料数量', key: 'shortage_quantity', width: 14 },
      { header: '操作人', key: 'operator_name', width: 16 },
      { header: '创建时间', key: 'created_at', width: 20 },
      { header: '备注', key: 'remark', width: 30 },
    ];

    rows.forEach((row) => {
      worksheet.addRow({
        ...row,
        status_text:
          req.query.statusMode === 'business'
            ? getStatusText(row.status)
            : getOutboundDisplayStatusText(row),
      });
    });

    const buffer = await workbook.xlsx.writeBuffer();
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="inventory_outbound_${Date.now()}.xlsx"`
    );
    return res.send(buffer);
  } catch (error) {
    logger.error('导出出库单失败:', error);
    return ResponseHandler.error(res, '导出出库单失败', 'SERVER_ERROR', 500, error);
  }
};

// 获取状态文本（支持出库单状态和生产状态）

const getOutboundDetail = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction(); // 添加事务，确保INSERT操作能正确提交
    const { id } = req.params;

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_outbound',
        id,
        '无权访问该出库单'
      ))
    ) {
      await connection.rollback();
      return;
    }

    // 获取出库单主表信息 - 添加用户表和生产任务表关联查询
    const [outboundResult] = await connection.execute(
      `
      SELECT
        o.*,
        outbound_posting.finance_status,
        COALESCE(
          (SELECT u.real_name FROM users u WHERE u.username = o.operator LIMIT 1),
          o.operator
        ) as operator_name,
        pt.code as production_task_code,
        pt.quantity as production_task_quantity,
        m.code as product_code,
        m.name as production_task_product_name,
        m.specs as product_specs,
        DATE_FORMAT(o.outbound_date, '%Y-%m-%d') as outbound_date,
        DATE_FORMAT(o.created_at, '%Y-%m-%d %H:%i:%s') as created_at,
        DATE_FORMAT(o.updated_at, '%Y-%m-%d %H:%i:%s') as updated_at
      FROM inventory_outbound o
      ${OUTBOUND_FINANCE_STATUS_JOIN}
      LEFT JOIN production_tasks pt ON pt.id = COALESCE(o.production_task_id, CASE WHEN o.reference_type = 'production_task' THEN o.reference_id ELSE NULL END)
      LEFT JOIN materials m ON pt.product_id = m.id
      WHERE o.id = ?
    `,
      [id]
    );

    if (outboundResult.length === 0) {
      return ResponseHandler.error(res, '出库单不存在', 'NOT_FOUND', 404);
    }

    const outbound = outboundResult[0];
    if (!(await assertOutboundSourceAccess(connection, req, outbound))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权访问该出库单关联的来源单据');
    }

    // 获取出库单明细（原始需求，统一使用全仓实时业务库存口径）
    const runOutboundDetailItemsQuery = (selectCols, tableAlias, joinKeyword = 'LEFT JOIN') =>
      executeWithOperationalAndLedgerFallback(
        connection,
        (includePending) => ({
          sql: `
            SELECT
              ${selectCols},
              m.code as material_code,
              m.name as material_name,
              m.specs as specification,
              u.name as unit_name,
              m.location_id,
              l.name as location_name,
              COALESCE(s.quantity, 0) as stock_quantity
            FROM inventory_outbound_items ${tableAlias}
            ${joinKeyword} materials m ON ${tableAlias}.material_id = m.id
            LEFT JOIN units u ON ${tableAlias}.unit_id = u.id
            LEFT JOIN locations l ON m.location_id = l.id
            LEFT JOIN ${operationalMaterialStockSubquery({
              includePending,
              respectMaterialLocation: false,
            })} s ON m.id = s.material_id
            WHERE ${tableAlias}.outbound_id = ?
          `,
          params: [id],
        }),
        () => ({
          sql: `
            SELECT
              ${selectCols},
              m.code as material_code,
              m.name as material_name,
              m.specs as specification,
              u.name as unit_name,
              m.location_id,
              l.name as location_name,
              COALESCE(s.quantity, 0) as stock_quantity
            FROM inventory_outbound_items ${tableAlias}
            ${joinKeyword} materials m ON ${tableAlias}.material_id = m.id
            LEFT JOIN units u ON ${tableAlias}.unit_id = u.id
            LEFT JOIN locations l ON m.location_id = l.id
            LEFT JOIN (
              SELECT material_id, COALESCE(SUM(quantity), 0) as quantity
              FROM inventory_ledger
              GROUP BY material_id
            ) s ON m.id = s.material_id
            WHERE ${tableAlias}.outbound_id = ?
          `,
          params: [id],
        }),
        'execute'
      );

    const [itemsResult] = await runOutboundDetailItemsQuery('oi.*', 'oi', 'LEFT JOIN');

    // 如果是生产出库单且明细为空且状态为draft（撤销后的情况），从统一净需求重新生成并保存
    // 注意：completed状态只显示实际出库明细，不再临时展开BOM
    let finalItemsResult = itemsResult;
    if (
      itemsResult.length === 0 &&
      outbound.status === STATUS.OUTBOUND.DRAFT &&
      (outbound.reference_type === 'production_task' ||
        outbound.reference_type === 'production_plan') &&
      outbound.reference_id
    ) {
      logger.info(
        `出库单 ${id} (状态:${STATUS.OUTBOUND.DRAFT}) 明细为空，准备从统一净需求重新生成...`
      );

      // 使用统一净需求结果保存物料明细
      const bomResult = await fetchBomItemsForOutbound(
        connection,
        id,
        outbound.reference_type,
        outbound.reference_id
      );

      if (bomResult.success && bomResult.itemCount > 0) {
        // 重新查询已保存的明细（带完整信息）
        const [savedItems] = await runOutboundDetailItemsQuery(
          'ioi.id, ioi.outbound_id, ioi.material_id, ioi.quantity, ioi.planned_quantity, ioi.actual_quantity, ioi.unit_id',
          'ioi',
          'JOIN'
        );

        finalItemsResult = savedItems;
      } else if (!bomResult.success) {
        logger.warn(`出库单 ${id} 从统一净需求生成物料失败: ${bomResult.error}`);
      }
    }

    // 处理每个物料项，确保stock_quantity是数值
    const processedItems = finalItemsResult.map((item) => ({
      ...item,
      stock_quantity:
        item.stock_quantity !== null && item.stock_quantity !== undefined
          ? parseFloat(item.stock_quantity)
          : 0,
    }));

    const enhancedItems = processedItems;

    // 从明细项中获取location_id和location_name (如果有多个，使用第一个)
    let locationId = null;
    let locationName = null;

    if (enhancedItems.length > 0) {
      locationId = enhancedItems[0].location_id;
      locationName = enhancedItems[0].location_name;
    }

    // 处理生产任务ID
    const productionTaskId =
      outboundResult[0].reference_type === 'production_task'
        ? outboundResult[0].reference_id
        : null;

    const outboundDetail = inventoryOutboundMap.toApi({
      ...outboundResult[0],
      remark: outboundResult[0].remark,
      location_id: locationId,
      location_name: locationName,
      production_task_id: productionTaskId,
      production_task_code: outboundResult[0].production_task_code || null,
      production_task_product_name: outboundResult[0].production_task_product_name || null,
      production_task_quantity: outboundResult[0].production_task_quantity || null,
      status_text: getOutboundDisplayStatusText(outboundResult[0]),
      items: enhancedItems,
    });

    await connection.commit(); // 提交事务
    ResponseHandler.success(res, outboundDetail, '获取出库单详情成功');
  } catch (error) {
    await connection.rollback(); // 回滚事务
    logger.error('获取出库单详情失败:', error);
    ResponseHandler.error(res, '获取出库单详情失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 更新出库单

const updateOutbound = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { id } = req.params;
    const numericId = Number(id);
    if (!Number.isInteger(numericId) || numericId <= 0) {
      return ResponseHandler.error(res, '无效的出库单ID', 'VALIDATION_ERROR', 400);
    }
    const body = req.body || {};
    const { outbound_date, status, operator, remark, items } = inventoryOutboundMap.fromApi(body);
    const hasTaskChange =
      Object.prototype.hasOwnProperty.call(body, 'productionTaskId') ||
      Object.prototype.hasOwnProperty.call(body, 'production_task_id');
    const requestedTaskId = Object.prototype.hasOwnProperty.call(body, 'productionTaskId')
      ? body.productionTaskId
      : body.production_task_id;

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_outbound',
        id,
        '无权修改该出库单'
      ))
    ) {
      return;
    }

    await connection.beginTransaction();

    logger.info('更新主表参数:', [outbound_date, status, operator, remark, id]);

    // 验证必填字段 - 移除对location_id和production_plan_id的要求
    if (!outbound_date || !status || !operator) {
      throw new Error('缺少必填字段: 出库日期、状态或操作员');
    }

    // 检查出库单是否存在
    const [checkResult] = await connection.execute(
      `SELECT status, reference_id, reference_type, production_task_id, source_task_ids, outbound_type, remark
         FROM inventory_outbound
        WHERE id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '出库单不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(connection, req, 'inventory_outbound', id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权修改该出库单');
    }
    if (!(await assertOutboundSourceAccess(connection, req, checkResult[0]))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权修改该出库单关联的来源单据');
    }

    const currentStatus = checkResult[0].status;

    // CRUD 仅允许草稿/已确认改字段；完成/取消/冲销必须走 status/cancel API，禁止在此扣库存
    const editableStatuses = [STATUS.OUTBOUND.DRAFT, STATUS.OUTBOUND.CONFIRMED];
    if (!editableStatuses.includes(currentStatus)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `当前状态「${currentStatus}」不允许通过编辑接口修改，请使用状态变更或撤销接口`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 状态变更限制：编辑接口最多允许 draft→confirmed；禁止 completed/cancelled/reversed
    const forbiddenStatuses = [
      STATUS.OUTBOUND.COMPLETED,
      STATUS.OUTBOUND.PARTIAL_COMPLETED,
      STATUS.OUTBOUND.CANCELLED,
      STATUS.OUTBOUND.REVERSED,
    ];
    if (forbiddenStatuses.includes(status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '完成/部分完成/取消/冲销请使用出库状态接口或撤销接口，编辑接口不处理库存',
        'VALIDATION_ERROR',
        400
      );
    }
    let nextStatus = currentStatus;
    if (status && status !== currentStatus) {
      if (currentStatus === STATUS.OUTBOUND.DRAFT && status === STATUS.OUTBOUND.CONFIRMED) {
        nextStatus = STATUS.OUTBOUND.CONFIRMED;
      } else if (status !== currentStatus) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `编辑接口不允许从「${currentStatus}」改为「${status}」`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    const originalOutbound = checkResult[0];
    const nextSource = { ...originalOutbound };
    if (hasTaskChange) {
      const taskId = requestedTaskId == null ? null : Number(requestedTaskId);
      if (taskId !== null && (!Number.isInteger(taskId) || taskId <= 0)) {
        throw new Error('生产任务ID无效');
      }
      const hasOtherSource =
        originalOutbound.reference_type && originalOutbound.reference_type !== 'production_task';
      if (hasOtherSource && taskId !== null) {
        throw new Error('此出库单已有其他业务来源，不能改为生产任务出库');
      }
      // A null task from the shared editor must not clear a sales/plan/batch source.
      if (!hasOtherSource) {
        nextSource.production_task_id = taskId;
        nextSource.reference_id = taskId;
        nextSource.reference_type = taskId ? 'production_task' : null;
        nextSource.outbound_type = taskId ? 'bom_issue' : 'manual';
        if (!(await assertOutboundSourceAccess(connection, req, nextSource))) {
          await connection.rollback();
          return ResponseHandler.forbidden(res, '无权关联所选生产任务');
        }
      }
    }

    if (Object.prototype.hasOwnProperty.call(body, 'items') && (!items || !items.length)) {
      throw new Error('出库单至少需要一条合法物料明细');
    }

    // 格式化日期
    const formattedDate = outbound_date ? toLocalDateString(outbound_date) : currentDateString();

    // 更新出库单主表（不触发扣库）
    await connection.execute(
      `UPDATE inventory_outbound
       SET outbound_date = ?, status = ?, operator = ?, remark = ?,
           production_task_id = ?, reference_id = ?, reference_type = ?, outbound_type = ?,
           updated_at = NOW()
       WHERE id = ? AND deleted_at IS NULL`,
      [
        formattedDate,
        nextStatus,
        operator,
        remark === undefined ? (originalOutbound.remark ?? null) : remark,
        nextSource.production_task_id ?? null,
        nextSource.reference_id ?? null,
        nextSource.reference_type ?? null,
        nextSource.outbound_type ?? null,
        id,
      ]
    );

    // 统一使用状态常量替代硬编码字符串
    if (currentStatus !== STATUS.OUTBOUND.COMPLETED && items && items.length > 0) {
      // 删除原有明细
      await connection.execute('DELETE FROM inventory_outbound_items WHERE outbound_id = ?', [id]);

      // 批量预取物料信息（消除循环内 N+1 查询）
      const itemMaterialIds = items
        .map((i) => Number(i.material_id))
        .filter((id) => Number.isInteger(id) && id > 0);
      const itemMaterialInfoMap = await InventoryService.getBatchMaterialInfo(
        itemMaterialIds,
        connection
      );

      // 重新插入明细
      for (const item of items) {
        const materialId = Number(item.material_id);
        const quantity = Number(item.quantity);
        if (
          !Number.isInteger(materialId) ||
          materialId <= 0 ||
          !Number.isFinite(quantity) ||
          quantity <= 0
        ) {
          throw new Error('物料信息不完整或数量无效');
        }

        const matInfo = itemMaterialInfoMap.get(materialId);
        if (!matInfo) {
          throw new Error('所选物料不存在或已停用，请重新选择有效物料');
        }

        // 如果没有提供单位，使用物料的默认单位
        const unitId = item.unit_id ? Number(item.unit_id) : matInfo.unitId;

        // 直接使用物料表中的location_id
        const locationId = matInfo.locationId;

        if (!locationId) {
          throw new Error(
            `物料 ${matInfo.code || '所选物料'} 未配置默认仓库，请在【物料管理】中设置存放仓库后再操作`
          );
        }

        const itemRemark = item.remark ?? item.remarks ?? null;
        const { plannedQuantity, actualQuantity } = normalizeIssueQuantities({
          ...item,
          actual_quantity: item.actual_quantity ?? quantity,
        });
        if (plannedQuantity <= 0 || actualQuantity < 0) {
          throw new Error('计划数量必须大于0，实发数量不能小于0');
        }
        // Recalculate the remainder so stale client shortage fields cannot mark
        // a zero/partial issue as completed without a stock movement.
        const shortageQuantity = Math.max(plannedQuantity - actualQuantity, 0);

        await connection.execute(
          `INSERT INTO inventory_outbound_items
             (outbound_id, material_id, quantity, planned_quantity, actual_quantity,
              shortage_quantity, is_shortage, unit_id, remark)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            materialId,
            quantity,
            plannedQuantity,
            actualQuantity,
            shortageQuantity,
            shortageQuantity > 0 ? 1 : 0,
            unitId,
            itemRemark,
          ]
        );
      }
    } else {
      // 检查现有明细条数
      const [_itemsCount] = await connection.execute(
        'SELECT COUNT(*) AS count FROM inventory_outbound_items WHERE outbound_id = ?',
        [id]
      );
    }

    // 确认状态可联动生产任务（不扣库存；扣库只允许 status 完成接口）
    if (nextStatus === STATUS.OUTBOUND.CONFIRMED) {
      const [outboundBasicInfo] = await connection.execute(
        'SELECT reference_id, reference_type, production_task_id FROM inventory_outbound WHERE id = ? AND deleted_at IS NULL',
        [id]
      );
      let earlyReferenceId = outboundBasicInfo[0]?.reference_id || null;
      let earlyReferenceType = outboundBasicInfo[0]?.reference_type || null;
      const earlyProductionTaskId = outboundBasicInfo[0]?.production_task_id || null;
      if (!earlyReferenceId && earlyProductionTaskId) {
        earlyReferenceId = earlyProductionTaskId;
        earlyReferenceType = 'production_task';
      }
      if (earlyReferenceType === 'production_task' && earlyReferenceId) {
        await _syncProductionStatus(connection, 'confirmed', earlyReferenceId);
      }
    }

    await connection.commit();
    ResponseHandler.success(res, { id }, '出库单更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新出库单失败:', error);
    ResponseHandler.error(res, error.message || '更新出库单失败', 'UPDATE_FAILED', 400, error);
  } finally {
    connection.release();
  }
};

// 内部方法：创建出库单

async function assertOutboundLocationAccess(context, locationIds) {
  for (const locationId of new Set(locationIds.filter(Boolean))) {
    if (!(await DataScopeService.canAccessLocation(context, locationId)))
      throw new BusinessError('无权使用该出库仓库', null, 'FORBIDDEN', 403);
  }
}

const _createOutbound = async (outboundData, { connection: externalConnection } = {}) => {
  const connection = externalConnection || (await db.pool.getConnection());
  const ownsTransaction = !externalConnection;
  try {
    if (ownsTransaction) await connection.beginTransaction();

    // 确保outboundData是一个对象
    if (!outboundData || typeof outboundData !== 'object') {
      throw new Error('无效的出库单数据，必须是一个对象');
    }

    // ===== 年度结存校验 =====
    const outboundDateForCheck = outboundData.outboundDate
      ? toLocalDateString(outboundData.outboundDate)
      : currentDateString();
    const PeriodValidationService = require('../../../../services/business/PeriodValidationService');
    const inventoryCheck = await PeriodValidationService.validateInventoryTransaction(
      outboundDateForCheck,
      connection
    );
    if (!inventoryCheck.allowed) {
      throw new BusinessError(inventoryCheck.message, null, 'VALIDATION_ERROR');
    }
    // ===== 年度结存校验结束 =====

    // 生成出库单号
    const outboundNo = await CodeGenerators.generateInventoryOutboundCode(connection);

    // 获取操作人信息
    const operator =
      externalConnection && outboundData.request
        ? getRequestActorLabel(outboundData.request)
        : await resolveActorLabel(connection, outboundData.created_by, outboundData.operator);

    // 创建仅允许草稿/已确认；完成扣库必须走状态接口，避免 CRUD 与 status 双路径
    const requestedStatus = outboundData.status || STATUS.OUTBOUND.DRAFT;
    const allowedCreateStatuses = [STATUS.OUTBOUND.DRAFT, STATUS.OUTBOUND.CONFIRMED];
    if (!allowedCreateStatuses.includes(requestedStatus)) {
      throw new BusinessError(
        '创建出库单仅允许 draft/confirmed，完成/取消请使用出库状态接口或撤销接口',
        null,
        'VALIDATION_ERROR'
      );
    }
    const status = requestedStatus;

    // 检查outboundDate是否存在，如果不存在则使用当前日期
    const outboundDate = outboundData.outboundDate
      ? toLocalDateString(outboundData.outboundDate)
      : currentDateString();

    // 确保remark不是undefined，如果是undefined则设为null
    const remark = outboundData.remark !== undefined ? outboundData.remark : null;

    // 获取生产任务ID（HTTP 入参只认 camel）
    const productionTaskId = outboundData.productionTaskId || null;

    if (outboundData.request && productionTaskId) {
      if (
        !(await assertOutboundSourceAccess(connection, outboundData.request, {
          reference_type: 'production_task',
          reference_id: productionTaskId,
        }))
      ) {
        const sourceError = new Error('无权创建该生产任务的出库单');
        sourceError.statusCode = 403;
        sourceError.code = 'SOURCE_OBJECT_ACCESS_DENIED';
        throw sourceError;
      }
    }

    // referenceId 使用生产任务 ID，保持出库单与生产任务关联
    const referenceId = productionTaskId;
    let referenceType = null;

    if (productionTaskId) {
      referenceType = 'production_task';

      // 🔥 超额领料检查逻辑
      const ExcessIssueService = require('../../../../services/business/ExcessIssueService');

      // 提取物料明细用于检查（HTTP 入参只认 camel）
      const itemsToCheck = outboundData.items.map((item) => ({
        materialId: item.materialId,
        quantity: parseFloat(item.quantity),
      }));

      if (itemsToCheck.length > 0) {
        const excessResults = await ExcessIssueService.checkBatchExcess(
          productionTaskId,
          itemsToCheck
        );

        if (excessResults.length > 0) {
          // 存在超额项：补全物料名称便于前端展示
          const itemNameMap = new Map(
            (outboundData.items || []).map((item) => [
              Number(item.materialId),
              item.materialName || item.materialCode || '',
            ])
          );
          const enrichedExcess = excessResults.map((r) => ({
            ...r,
            materialName: r.materialName || itemNameMap.get(Number(r.materialId)) || '',
          }));
          const excessDetails = enrichedExcess
            .map(
              (r) =>
                r.message || `${r.materialName || r.materialCode || '所选物料'}超出 ${r.excessQty}`
            )
            .join('; ');

          logger.warn(`检测到超额领料: ${excessDetails}`);

          if (!outboundData.allowExcess && !outboundData.forceExcess) {
            const error = new Error('存在超额领料，请确认');
            error.code = 'EXCESS_ISSUE';
            error.statusCode = 409;
            error.details = enrichedExcess; // 将超额详情返回给前端
            throw error;
          }

          // 超额必须填写 issueReason（HTTP 只认 camel）
          if (!outboundData.issueReason) {
            const hasItemReason = outboundData.items.some((i) => i.issueReason);
            if (!hasItemReason) {
              const error = new Error('超额领料必须填写补发/超额原因');
              error.code = 'MISSING_ISSUE_REASON';
              error.statusCode = 400;
              throw error;
            }
          }

          // 标记超额状态，以便后续写入 inventory_ledger
          outboundData.isExcess = 1;
        }
      }

      // 草稿只记录申请。仓库确认后才推进任务与计划的发料状态。
      if (status === STATUS.OUTBOUND.CONFIRMED) {
        const { promoteTaskStatus } = require('../../../../services/business/TaskLifecycleService');
        const promoted = await promoteTaskStatus(
          connection,
          productionTaskId,
          STATUS.PRODUCTION_TASK.MATERIAL_ISSUING,
          {
            onlyFrom: [
              STATUS.PRODUCTION_TASK.PENDING,
              STATUS.PRODUCTION_TASK.ALLOCATED,
              STATUS.PRODUCTION_TASK.PREPARING,
            ],
          }
        );
        if (promoted.promoted) {
          await connection.execute(
            'UPDATE production_tasks SET actual_start_time = COALESCE(actual_start_time, ?) WHERE id = ? AND deleted_at IS NULL',
            [outboundDate, productionTaskId]
          );
          const [planCheck] = await connection.execute(
            'SELECT plan_id FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
            [productionTaskId]
          );
          if (planCheck.length > 0 && planCheck[0].plan_id) {
            await connection.execute(
              'UPDATE production_plans SET status = ? WHERE id = ? AND deleted_at IS NULL AND status IN (?, ?, ?)',
              ['material_issuing', planCheck[0].plan_id, 'draft', 'allocated', 'preparing']
            );
          }
          logger.debug(
            `生产任务 ${productionTaskId} 状态已更新为"发料中"，发料时间: ${outboundDate}`
          );
        }
      }
    }

    // 插入出库单主表（含出库类型标记；关联生产任务发料默认记为 bom_issue）
    const outboundType =
      outboundData.outboundType ||
      (productionTaskId || referenceType === 'production_task' ? 'bom_issue' : 'manual');
    const createdBy =
      outboundData.createdBy ?? outboundData.created_by ?? outboundData.userId ?? null;
    const [result] = await connection.execute(
      `INSERT INTO inventory_outbound
        (outbound_no, outbound_date, status, outbound_type, operator, remark, reference_id, reference_type, production_task_id, issue_reason, is_excess, created_by)
       VALUES
        (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        outboundNo,
        outboundDate,
        status,
        outboundType,
        operator,
        remark,
        referenceId,
        referenceType,
        productionTaskId || null,
        outboundData.issueReason || null,
        outboundData.isExcess ? 1 : 0,
        createdBy,
      ]
    );

    const outboundId = result.insertId;

    // 检查items是否存在且是数组
    if (!outboundData.items || !Array.isArray(outboundData.items)) {
      // 如果items不是数组，尝试将其转换为数组
      const items = outboundData.items ? [outboundData.items] : [];
      outboundData.items = items;
    }

    outboundData.items = outboundData.items.map(normalizeOutboundItem);

    // 如果没有items，直接提交并返回
    if (outboundData.items.length === 0) {
      if (referenceType === 'production_task' && productionTaskId) {
        const fillResult = await fetchBomItemsForOutbound(
          connection,
          outboundId,
          referenceType,
          productionTaskId
        );
        if (!fillResult.success) {
          throw new Error(fillResult.error);
        }
        if (ownsTransaction) await connection.commit();
        return {
          id: outboundId,
          outboundNo: outboundNo,
          status,
          generatedItems: fillResult.itemCount,
          warning: 'Production outbound items were generated from net material requirements',
        };
      }

      throw new BusinessError('出库单没有明细项，不能创建', null, 'VALIDATION_ERROR');
    }

    // 批量获取所有物料的仓库和单位信息（通过 InventoryService 统一入口）
    const materialIds = outboundData.items.map((item) => item.materialId);
    const materialInfoMap = await getMaterialInfoMap(connection, materialIds);

    // 构建兼容的 materialLocationMap（供后续逻辑使用）
    const materialLocationMap = {};
    for (const [id, info] of materialInfoMap) {
      materialLocationMap[id] = info.locationId;
    }

    // 记录不存在或没有默认库位的物料编码
    const missingMaterials = [];

    // 插入出库单明细
    for (const item of outboundData.items) {
      if (!item.materialId) {
        throw new BusinessError('每个出库项目必须选择物料并填写数量', null, 'VALIDATION_ERROR');
      }

      const matInfo = materialInfoMap.get(item.materialId);
      const { plannedQuantity, actualQuantity, shortageQuantity, isShortage } =
        normalizeIssueQuantities(item);
      if (plannedQuantity <= 0) {
        throw new BusinessError('Invalid outbound item quantity', null, 'VALIDATION_ERROR');
      }

      // 如果没有提供 unitId，使用批查询中获取的默认单位
      if (!item.unitId) {
        if (matInfo && matInfo.unitId) {
          item.unitId = matInfo.unitId;
        } else {
          logger.warn(`物料 ${item.materialId} 本身缺少单位ID`);
          item.unitId = null;
        }
      }

      // 获取物料对应的库位
      let locationId = materialLocationMap[item.materialId];
      if (outboundData.request)
        await assertOutboundLocationAccess(outboundData.request, [locationId]);
      if (!locationId && actualQuantity > 0) {
        if (status === STATUS.OUTBOUND.CONFIRMED) {
          throw new BusinessError(
            `物料“${matInfo?.code || '所选物料'}”不存在或没有设置默认库位，请先维护物料资料`
          );
        }
        // 草稿允许暂无库位
        locationId = null;
        missingMaterials.push(matInfo?.code || '所选物料');
      }

      // 确保remark不是undefined，如果是undefined则设为null
      const itemRemark = item.remark !== undefined ? item.remark : null;

      try {
        await connection.execute(
          `INSERT INTO inventory_outbound_items
            (outbound_id, material_id, quantity, planned_quantity, actual_quantity, shortage_quantity, is_shortage, unit_id, remark)
           VALUES
            (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            outboundId,
            item.materialId,
            plannedQuantity,
            plannedQuantity,
            actualQuantity,
            shortageQuantity,
            isShortage,
            item.unitId,
            itemRemark,
          ]
        );
      } catch (insertError) {
        logger.error('插入出库单明细项出错:', insertError);
        throw insertError;
      }

      // 创建路径不扣库存；扣库与缺料记录仅在 status 完成接口执行
    }

    // 确认态创建时，若关联生产任务则联动（不扣库存）
    if (status === STATUS.OUTBOUND.CONFIRMED && productionTaskId) {
      await _syncProductionStatus(connection, STATUS.OUTBOUND.CONFIRMED, productionTaskId);
    }

    // 检查并更新生产任务状态
    if (status === STATUS.OUTBOUND.CONFIRMED && productionTaskId) {
      await checkAndUpdateTaskStatus(connection, productionTaskId);
    }

    if (ownsTransaction) await connection.commit();

    // 添加警告信息
    let warning = null;
    if (missingMaterials.length > 0) {
      warning = `以下物料编码不存在或没有设置默认库位：${missingMaterials.join(', ')}。出库单已创建为草稿状态，请先维护物料资料或设置默认库位。`;
    }

    return {
      id: outboundId,
      outboundNo: outboundNo,
      status,
      hasShortage: false,
      warning: warning,
    };
  } catch (error) {
    if (ownsTransaction) await connection.rollback();
    logger.error('Error creating outbound:', error);
    throw error;
  } finally {
    if (ownsTransaction) connection.release();
  }
};

// HTTP 路由处理函数

const createOutbound = async (req, res) => {
  try {
    const payload = InventoryCreateRequestService.normalizePayload('outbound', req.body || {});
    const authorize = async (connection, context, data, checkSource = false) => {
      assertShopFloorOutbound(context, data);
      await assertOutboundLocationAccess(context, [
        data.locationId,
        ...data.items.map((item) => item.locationId),
      ]);
      if (
        checkSource &&
        data.productionTaskId &&
        !(await assertOutboundSourceAccess(connection, context, {
          reference_type: 'production_task',
          reference_id: data.productionTaskId,
        }))
      ) {
        throw new BusinessError('无权核对该生产任务的出库申请', null, 'FORBIDDEN', 403);
      }
    };
    const result = await InventoryCreateRequestService.execute(
      {
        request: req,
        scope: 'inventory.outbound.create',
        payload,
        authorizeReplay: async (connection, stored, context) => {
          const data = { ...payload, items: payload.items.map((item) => ({ ...item })) };
          await authorize(connection, context, data, true);
          const current = await InventoryCreateRequestService.readReceipt(
            connection,
            context,
            'inventory_outbound',
            stored
          );
          const [locations] = await connection.execute(
            `SELECT DISTINCT m.location_id
             FROM inventory_outbound_items i JOIN materials m ON m.id = i.material_id
             WHERE i.outbound_id = ? FOR UPDATE`,
            [stored.id]
          );
          await assertOutboundLocationAccess(
            context,
            locations.map((item) => item.location_id)
          );
          return current;
        },
      },
      async (connection, context) => {
        const data = {
          ...payload,
          items: payload.items.map((item) => ({ ...item })),
          operator: getRequestActorLabel(context),
          created_by: context.user.id,
          request: context,
        };
        await authorize(connection, context, data);
        return _createOutbound(data, { connection });
      }
    );

    // 返回成功响应
    ResponseHandler.success(
      res,
      {
        success: true,
        message: '出库单创建成功',
        data: result,
        warning: result.warning,
      },
      '创建成功',
      result.replayed ? 200 : 201
    );
  } catch (error) {
    logger.error('创建出库单失败:', error);
    logger.debug('Outbound create payload at failure', {
      outboundType: req.body?.outbound_type,
      referenceId: req.body?.reference_id,
      referenceNo: req.body?.reference_no,
      itemCount: Array.isArray(req.body?.materials)
        ? req.body.materials.length
        : Array.isArray(req.body?.items)
          ? req.body.items.length
          : 0,
      changedFields: Object.keys(req.body || {}),
    });

    return InventoryCreateRequestService.handleError(req, res, error, '创建出库单失败');
  }
};

// 获取带库存数量的物料列表

const deleteOutbound = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    const { id } = req.params;

    if (
      !(await ScopeGuard.denyUnlessAccess(
        res,
        connection,
        req,
        'inventory_outbound',
        id,
        '无权删除该出库单'
      ))
    ) {
      return;
    }

    await connection.beginTransaction();

    // 检查出库单是否存在,并获取关联信息
    const [checkResult] = await connection.execute(
      `SELECT status, reference_id, reference_type, production_task_id, source_task_ids
         FROM inventory_outbound
        WHERE id = ? AND deleted_at IS NULL
        FOR UPDATE`,
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '出库单不存在', 'NOT_FOUND', 404);
    }

    if (!(await ScopeGuard.assertAccess(connection, req, 'inventory_outbound', id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权删除该出库单');
    }
    if (!(await assertOutboundSourceAccess(connection, req, checkResult[0]))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, '无权删除该出库单关联的来源单据');
    }

    const { status, reference_id, reference_type } = checkResult[0];

    // 检查出库单状态，只允许删除草稿状态的出库单
    if (status !== 'draft') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能删除草稿状态的出库单', 'VALIDATION_ERROR', 400);
    }

    // 如果出库单关联了生产任务,回退任务状态
    if (reference_id && reference_type === 'production_task') {
      try {
        // 检查任务当前状态
        const [taskCheck] = await connection.execute(
          'SELECT status FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
          [reference_id]
        );

        if (taskCheck.length > 0) {
          const currentTaskStatus = taskCheck[0].status;

          // 只有在发料相关状态时才回退
          if (['material_issuing', 'preparing'].includes(currentTaskStatus)) {
            // 回退任务状态到pending,并清除发料时间
            await connection.execute(
              'UPDATE production_tasks SET status = ?, actual_start_time = NULL WHERE id = ? AND deleted_at IS NULL',
              ['pending', reference_id]
            );
            logger.info(`生产任务 ${reference_id} 状态已回退: ${currentTaskStatus} → pending`);

            // 同时回退关联的生产计划状态
            const [planCheck] = await connection.execute(
              'SELECT plan_id FROM production_tasks WHERE id = ? AND deleted_at IS NULL',
              [reference_id]
            );

            if (planCheck.length > 0 && planCheck[0].plan_id) {
              const planId = planCheck[0].plan_id;
              await connection.execute(
                'UPDATE production_plans SET status = ? WHERE id = ? AND deleted_at IS NULL AND status IN (?, ?)',
                ['draft', planId, 'material_issuing', 'preparing']
              );
              logger.info(`生产计划 ${planId} 状态已回退到 draft`);
            }
          }
        }
      } catch (taskError) {
        logger.error('回退生产任务状态失败:', taskError);
        throw taskError;
      }
    }

    // 如果出库单关联了生产计划(直接关联),也回退计划状态
    if (reference_id && reference_type === 'production_plan') {
      try {
        const [planCheck] = await connection.execute(
          'SELECT status FROM production_plans WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
          [reference_id]
        );

        if (planCheck.length > 0) {
          const currentPlanStatus = planCheck[0].status;

          if (['material_issuing', 'preparing'].includes(currentPlanStatus)) {
            await connection.execute(
              'UPDATE production_plans SET status = ? WHERE id = ? AND deleted_at IS NULL',
              ['draft', reference_id]
            );
            logger.info(`生产计划 ${reference_id} 状态已回退: ${currentPlanStatus} → draft`);
          }
        }
      } catch (planError) {
        logger.error('回退生产计划状态失败:', planError);
        throw planError;
      }
    }

    // 删除出库单明细
    await connection.execute('DELETE FROM inventory_outbound_items WHERE outbound_id = ?', [id]);

    // ✅ 软删除出库单主表
    await softDelete(connection, 'inventory_outbound', 'id', id);

    await connection.commit();
    logger.info(
      `出库单 ${id} 删除成功${reference_id ? `, 已回退关联的${reference_type === 'production_task' ? '生产任务' : '生产计划'} ${reference_id}` : ''}`
    );
    ResponseHandler.success(res, null, '出库单删除成功');
  } catch (error) {
    await connection.rollback();
    logger.error('删除出库单失败:', error);
    ResponseHandler.error(res, '删除出库单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  getOutboundList,
  exportOutbound,
  getOutboundDetail,
  updateOutbound,
  _createOutbound,
  createOutbound,
  deleteOutbound,
};
