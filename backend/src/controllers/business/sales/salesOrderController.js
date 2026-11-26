/**
 * salesOrderController.js
 * @description 销售订单控制器
 * @version 1.1.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');

const db = require('../../../config/db');
const SalesDao = require('../../../database/salesDao');
const { SALES_STATUS } = require('../../../constants/systemConstants');
const { SALES_ORDER_TRANSITIONS } = require('../../../constants/statusRegistry');
const InventoryReservationService = require('../../../services/InventoryReservationService');
const ExcelJS = require('exceljs');
const { softDelete } = require('../../../utils/softDelete');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { currentDateString, toLocalDateString } = require('../../../utils/dateUtils');
const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
const { desensitizeDataForUser } = require('../../../utils/desensitizer');
const {
  buildWorkbenchRevision,
  assertWorkbenchRevision,
} = require('../../../utils/workbenchRevision');
const { calculateLines, normalizeTaxRate } = require('../../../utils/money');
const ScopeGuard = require('../../../authorization/ScopeGuard');

const { STATUS, getConnection, generateSalesOrderNo } = require('./salesShared');
const { autoGenerateFollowUpDocuments } = require('./salesExchangeController');
const { generateProductionAndPurchasePlans } = require('./salesPackingController');
const {
  INVENTORY_RECONCILE_SALES_ORDER_STATUSES,
  assertSalesOrderEditable,
} = require('../../../utils/sales/salesOrderEditPolicy');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const {
  assertSalesLineQuantities,
  assertActiveSalesMaterials,
} = require('../../../utils/sales/salesValidation');

async function canAccessSalesOrder(connection, req, id, options = {}) {
  return ScopeGuard.assertAccess(connection, req, 'sales_order', id, options);
}

function assertSalesOrderItemPrices(items = []) {
  const invalidRows = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      const rawPrice = item.unit_price ?? item.unitPrice ?? item.price;
      if (rawPrice === null || rawPrice === undefined) return true;
      if (typeof rawPrice === 'string' && rawPrice.trim() === '') return true;
      const price = Number(rawPrice);
      return !Number.isFinite(price) || price < 0;
    })
    .map(({ index }) => index + 1);

  if (invalidRows.length > 0) {
    const error = new Error(
      `第 ${invalidRows.join(', ')} 行销售单价缺失或无效，请输入有效的非负价格`
    );
    error.statusCode = 400;
    throw error;
  }
}

/**
 * Generated production/purchase documents are part of the order's fulfillment
 * state. During an order edit, only untouched draft documents may be replaced.
 * Anything already progressing must be handled in its own module first.
 */
async function prepareGeneratedDocumentsForSalesOrderEdit(connection, salesOrderId, salesOrderNo) {
  const [links] = await connection.execute(
    `SELECT target_type, target_id
     FROM document_links
     WHERE source_type = ? AND source_id = ?
       AND target_type IN (?, ?)`,
    [DocType.SALES_ORDER, salesOrderId, DocType.PRODUCTION_PLAN, DocType.PURCHASE_REQUISITION]
  );

  const targets = new Map(links.map((link) => [`${link.target_type}:${link.target_id}`, link]));

  // Document links are the primary relation. The remark lookup keeps older
  // generated documents safe when link creation was deferred or failed.
  if (salesOrderNo) {
    const [plans] = await connection.execute(
      `SELECT id AS target_id, '${DocType.PRODUCTION_PLAN}' AS target_type
       FROM production_plans
       WHERE status = 'draft' AND remark LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    plans.forEach((plan) => targets.set(`${plan.target_type}:${plan.target_id}`, plan));

    const [requisitions] = await connection.execute(
      `SELECT id AS target_id, '${DocType.PURCHASE_REQUISITION}' AS target_type
       FROM purchase_requisitions
       WHERE status = 'draft' AND remarks LIKE ?`,
      [`%${salesOrderNo}%`]
    );
    requisitions.forEach((requisition) =>
      targets.set(`${requisition.target_type}:${requisition.target_id}`, requisition)
    );
  }

  for (const link of targets.values()) {
    if (link.target_type === DocType.PRODUCTION_PLAN) {
      const [plans] = await connection.execute(
        'SELECT id, status FROM production_plans WHERE id = ? FOR UPDATE',
        [link.target_id]
      );
      if (plans.length === 0) continue;

      const plan = plans[0];
      if (plan.status !== 'draft') {
        const error = new Error(
          `生产计划 ${link.target_id} 已进入${plan.status}状态，无法通过销售订单修改明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      const [activeTasks] = await connection.execute(
        `SELECT COUNT(*) AS count
         FROM production_tasks
         WHERE plan_id = ? AND status <> 'cancelled'`,
        [plan.id]
      );
      if (Number(activeTasks[0]?.count || 0) > 0) {
        const error = new Error(
          `生产计划 ${link.target_id} 已生成生产任务，无法修改销售订单明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      await connection.execute(
        `UPDATE production_plans
         SET status = 'cancelled', updated_at = NOW()
         WHERE id = ? AND status = 'draft'`,
        [plan.id]
      );
    } else if (link.target_type === DocType.PURCHASE_REQUISITION) {
      const [requisitions] = await connection.execute(
        'SELECT id, status FROM purchase_requisitions WHERE id = ? FOR UPDATE',
        [link.target_id]
      );
      if (requisitions.length === 0) continue;

      const requisition = requisitions[0];
      if (requisition.status !== 'draft') {
        const error = new Error(
          `采购申请 ${link.target_id} 已进入${requisition.status}状态，无法通过销售订单修改明细。`
        );
        error.statusCode = 400;
        throw error;
      }

      await connection.execute(
        `UPDATE purchase_requisitions
         SET status = 'cancelled'
         WHERE id = ? AND status = 'draft'`,
        [requisition.id]
      );
    }

    await connection.execute(
      `DELETE FROM document_links
       WHERE source_type = ? AND source_id = ?
         AND target_type = ? AND target_id = ?`,
      [DocType.SALES_ORDER, salesOrderId, link.target_type, link.target_id]
    );
  }
}

const getAuthenticatedUserInfo = (req) => {
  const id = getAuthenticatedUserId(req);
  return {
    ...req.user,
    id,
    username: req.user?.username || '',
    real_name: req.user?.realName || req.user?.real_name || req.user?.name || '',
  };
};

exports.getSalesOrderOperators = async (req, res) => {
  try {
    const connection = await db.pool.getConnection();

    try {
      // 获取所有创建过销售订单的用户
      const [operators] = await connection.query(`
        SELECT DISTINCT
          u.id,
          u.username,
          u.real_name,
          COUNT(so.id) as order_count
        FROM users u
        INNER JOIN sales_orders so ON u.id = so.created_by AND so.deleted_at IS NULL
        GROUP BY u.id, u.username, u.real_name
        ORDER BY order_count DESC, u.real_name ASC
      `);

      ResponseHandler.success(res, operators, '获取操作人列表成功');
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('获取操作人列表失败:', error);
    ResponseHandler.error(res, '获取操作人列表失败', 'INTERNAL_ERROR', 500);
  }
};

// Sales Order Controllers - 优化版本

exports.getSalesOrders = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize,
      limit,
      search: rawSearch = '',
      keyword = '',
      status = '',
      startDate = '',
      endDate = '',
      operator = '',
    } = req.query;
    const search = rawSearch || keyword || '';

    const pagination = parsePagination(page, pageSize ?? limit ?? 10, {
      maxPageSize: 100,
      defaultPageSize: 10,
    });

    const connection = await db.pool.getConnection();

    try {
      // 构建查询条件
      let whereClause = '';
      const params = [];
      const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
        tableAlias: 'so',
        ownerAlias: 'sales_order_owner_scope',
        accessMode: 'read',
      });

      if (search) {
        whereClause += ' AND (so.order_no LIKE ? OR c.name LIKE ? OR so.contract_code LIKE ?)';
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
      }

      if (status) {
        whereClause += ' AND so.status = ?';
        params.push(status);
      }

      if (startDate) {
        whereClause += ' AND so.created_at >= ?';
        params.push(startDate);
      }

      if (endDate) {
        whereClause += ' AND so.created_at < DATE_ADD(?, INTERVAL 1 DAY)';
        params.push(endDate);
      }

      if (operator) {
        whereClause += ' AND so.created_by = ?';
        params.push(operator);
      }

      whereClause += scopeClause.where;
      params.push(...scopeClause.params);

      const ordersQuery = appendPaginationSQL(
        `
      SELECT
        so.id,
        so.order_no,
        so.created_at as order_date,
        so.delivery_date,
        so.status,
        so.total_amount,
        so.contract_code,
        so.remarks,
        so.created_at,
        so.updated_at,
        so.created_by,
        COALESCE(so.is_locked, 0) as is_locked,
        so.locked_at,
        so.locked_by,
        so.lock_reason,
        c.name as customer_name,
        c.contact_person,
        c.contact_phone,
        c.address as delivery_address,
        COALESCE(NULLIF(TRIM(u.real_name), ''), u.username) as locked_by_name,
        COALESCE(NULLIF(TRIM(creator.real_name), ''), creator.username) as created_by_name,
        creator.real_name as created_by_real_name,
        EXISTS (
          SELECT 1
          FROM sales_outbound sob
          WHERE sob.status = 'draft'
            AND sob.deleted_at IS NULL
            AND (
              sob.order_id = so.id
              OR (
                JSON_VALID(sob.related_orders)
                AND (
                  JSON_CONTAINS(sob.related_orders, CAST(so.id AS JSON))
                  OR JSON_CONTAINS(sob.related_orders, JSON_QUOTE(CAST(so.id AS CHAR)))
                )
              )
              OR EXISTS (
                SELECT 1
                FROM sales_outbound_items sobi
                WHERE sobi.outbound_id = sob.id
                  AND sobi.source_order_id = so.id
              )
            )
        ) as has_draft_outbound,
        COUNT(*) OVER() as total_count
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      LEFT JOIN users u ON so.locked_by = u.id
      LEFT JOIN users creator ON so.created_by = creator.id
      ${scopeClause.join}
      WHERE so.deleted_at IS NULL${whereClause}
      ORDER BY so.order_no DESC
    `,
        pagination.limit,
        pagination.offset
      );
      const [orders] = await connection.query(ordersQuery, params);

      // 如果需要订单明细，批量获取（可选）
      let orderItems = [];
      if (orders.length > 0) {
        const orderIds = orders.map((order) => order.id);
        const [items] = await connection.query(
          `
        SELECT
          soi.*,
          soi.product_code,
          soi.product_specs,
          m.code as material_code,
          m.name as material_name,
          m.specs as specification,
          u.name as unit_name,
          (soi.quantity * soi.unit_price) as total_price,
          soi.remark,
          COALESCE((
            SELECT SUM(quantity)
            FROM inventory_stock_balances
            WHERE material_id = soi.material_id
              AND batch_number <> '__LOCATION_LOCK__'
          ), 0) as stock_quantity
        FROM sales_order_items soi
        LEFT JOIN materials m ON soi.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE soi.order_id IN (${orderIds.map(() => '?').join(',')})
        ORDER BY soi.order_id, soi.id
      `,
          orderIds
        );

        orderItems = items;
      }

      // 出参仅 camel（salesOrderMap），保持持久化状态与实际预留一致
      const { salesOrderMap } = require('../../../utils/sales/salesFieldMap');

      const formattedOrders = orders.map((order) => {
        const items = orderItems.filter((item) => item.order_id === order.id);

        return salesOrderMap.toApi({
          ...order,
          items,
        });
      });

      // 返回分页格式
      let total = orders.length > 0 ? Number(orders[0].total_count) : 0;
      if (!orders.length) {
        const [counts] = await connection.query(
          `SELECT COUNT(*) AS total FROM sales_orders so
           LEFT JOIN customers c ON so.customer_id = c.id
           ${scopeClause.join}
           WHERE so.deleted_at IS NULL${whereClause}`,
          params
        );
        total = Number(counts[0]?.total || 0);
      }
      await desensitizeDataForUser(formattedOrders, req.user, 'view', req.userPermissions);

      ResponseHandler.paginated(
        res,
        formattedOrders,
        total,
        pagination.page,
        pagination.pageSize,
        '获取销售订单成功'
      );
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('Error getting sales orders:', error);
    ResponseHandler.error(res, 'Error getting sales orders', 'SERVER_ERROR', 500, error);
  }
};

exports.getSalesOrderStatistics = async (req, res) => {
  let connection;
  try {
    const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'sales_order_stats_scope',
      accessMode: 'read',
    });
    const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
    const dateRange = buildDateRangeSql('so.created_at', req.query?.startDate, req.query?.endDate, {
      isDateTime: true,
    });
    connection = await db.pool.getConnection();
    const [rows] = await connection.query(
      `
      SELECT
        COUNT(*) as total,
        SUM(CASE WHEN so.status IN ('pending', 'draft') THEN 1 ELSE 0 END) as pending,
        SUM(CASE WHEN so.status = 'confirmed' THEN 1 ELSE 0 END) as confirmed,
        SUM(CASE WHEN so.status IN ('in_production', 'processing') THEN 1 ELSE 0 END) as inProduction,
        SUM(CASE WHEN so.status = 'ready_to_ship' THEN 1 ELSE 0 END) as readyToShip,
        SUM(CASE WHEN so.status IN ('shipped', 'completed', 'delivered') THEN 1 ELSE 0 END) as shipped,
        SUM(CASE WHEN so.status = 'cancelled' THEN 1 ELSE 0 END) as cancelled
      FROM sales_orders so
      ${scopeClause.join}
      WHERE so.deleted_at IS NULL${scopeClause.where}${dateRange.sql}
    `,
      [...scopeClause.params, ...dateRange.params]
    );

    const stats = rows[0] || {};
    ResponseHandler.success(
      res,
      {
        total: Number(stats.total) || 0,
        pending: Number(stats.pending) || 0,
        confirmed: Number(stats.confirmed) || 0,
        inProduction: Number(stats.inProduction) || 0,
        readyToShip: Number(stats.readyToShip) || 0,
        shipped: Number(stats.shipped) || 0,
        cancelled: Number(stats.cancelled) || 0,
      },
      '获取销售订单统计成功'
    );
  } catch (error) {
    logger.error('获取销售订单统计失败:', error);
    ResponseHandler.error(res, '获取销售订单统计失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) connection.release();
  }
};

exports.getSalesOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await db.pool.getConnection();
    let transactionStarted = false;

    try {
      await connection.beginTransaction();
      transactionStarted = true;
      // 查询订单主信息
      const [orderResults] = await connection.query(
        `
        SELECT so.*, c.name as customer_name, c.contact_person, c.contact_phone,
               c.address AS delivery_address,
               COALESCE(NULLIF(TRIM(creator.real_name), ''), creator.username) AS created_by_name
        FROM sales_orders so
        LEFT JOIN customers c ON so.customer_id = c.id
        LEFT JOIN users creator ON creator.id = so.created_by
        WHERE so.deleted_at IS NULL AND (so.id = ? OR so.order_no = ?)
        FOR SHARE
      `,
        [id, id]
      );

      if (orderResults.length === 0) {
        return ResponseHandler.error(res, 'Sales order not found', 'NOT_FOUND', 404);
      }

      const order = orderResults[0];
      if (!(await canAccessSalesOrder(connection, req, order.id, { accessMode: 'read' }))) {
        return ResponseHandler.forbidden(res, 'No permission to access this sales order');
      }

      // 查询订单明细（包含库存数量）
      const [itemResults] = await connection.query(
        `
        SELECT
          soi.*,
          soi.product_code,
          soi.product_specs,
          m.code as resolved_material_code,
          m.name as resolved_material_name,
          m.specs as resolved_specification,
          u.name as resolved_unit_name,
          soi.remark,
          COALESCE((
            SELECT SUM(quantity)
            FROM inventory_stock_balances
            WHERE material_id = soi.material_id
              AND batch_number <> '__LOCATION_LOCK__'
          ), 0) as resolved_stock_quantity
        FROM sales_order_items soi
        LEFT JOIN materials m ON soi.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE soi.order_id = ?
        ORDER BY soi.id
        FOR SHARE
      `,
        [order.id]
      );

      // 详情出参：仅 camel（salesOrderMap）
      const { salesOrderMap } = require('../../../utils/sales/salesFieldMap');
      const payload = salesOrderMap.toApi({
        ...order,
        items: itemResults.map((item) => ({
          ...item,
          material_code: Object.hasOwn(item, 'resolved_material_code')
            ? item.resolved_material_code
            : item.material_code,
          material_name: Object.hasOwn(item, 'resolved_material_name')
            ? item.resolved_material_name
            : item.material_name,
          specification: Object.hasOwn(item, 'resolved_specification')
            ? item.resolved_specification
            : item.specification,
          unit_name: Object.hasOwn(item, 'resolved_unit_name')
            ? item.resolved_unit_name
            : item.unit_name,
          stock_quantity: item.resolved_stock_quantity ?? item.stock_quantity,
        })),
      });
      payload.workbenchRevision = buildWorkbenchRevision('sales-order', order, itemResults);
      await connection.commit();
      transactionStarted = false;
      await desensitizeDataForUser(payload, req.user, 'view', req.userPermissions);

      return ResponseHandler.success(res, payload);
    } finally {
      if (transactionStarted) await connection.rollback();
      connection.release();
    }
  } catch (error) {
    logger.error('Error getting sales order:', error);
    ResponseHandler.error(res, 'Error getting sales order', 'SERVER_ERROR', 500, error);
  }
};

// 更新订单状态

exports.updateOrderStatus = async (req, res) => {
  const connection = await db.pool.getConnection();
  let followUp;
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    let newStatus = req.body?.newStatus ?? req.body?.status; // 使用 let 而不是 const，因为可能需要根据库存情况调整状态

    // 验证状态值是否有效（使用统一常量）
    const validStatuses = Object.keys(SALES_STATUS);

    if (!validStatuses.includes(newStatus)) {
      await connection.rollback();
      logger.error(
        `❌ [订单状态更新] 无效的状态值: ${newStatus}, 有效状态: ${validStatuses.join(', ')}`
      );
      return ResponseHandler.error(res, `无效的状态值: ${newStatus}`, 'VALIDATION_ERROR', 400);
    }

    // 检查订单是否存在
    const [checkResult] = await connection.execute(
      'SELECT status, order_no, created_by FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to modify this sales order');
    }

    const currentStatus = checkResult[0].status;

    // 验证状态转换的合法性（引用统一状态注册表，消除双写）
    const validTransitions = SALES_ORDER_TRANSITIONS;

    if (!validTransitions[currentStatus]?.includes(newStatus)) {
      await connection.rollback();
      const currentStatusText = SALES_STATUS[currentStatus] || currentStatus;
      const newStatusText = SALES_STATUS[newStatus] || newStatus;
      return ResponseHandler.error(
        res,
        `无效的状态转换：订单当前状态为"${currentStatusText}"，不能直接转换为"${newStatusText}"`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 扩展库存检查触发条件：任何可能需要库存的状态转换都要检查
    const needsInventoryCheck =
      // 原有条件：从草稿/待确认转换到确认/生产状态
      ([STATUS.SALES_ORDER.DRAFT, STATUS.SALES_ORDER.PENDING].includes(currentStatus) &&
        [STATUS.SALES_ORDER.CONFIRMED, STATUS.SALES_ORDER.IN_PRODUCTION].includes(newStatus)) ||
      // 新增条件：任何转换到可发货状态的情况
      newStatus === STATUS.SALES_ORDER.READY_TO_SHIP ||
      // 新增条件：重新确认已有订单（用于修正错误状态）
      (newStatus === STATUS.SALES_ORDER.CONFIRMED &&
        [
          STATUS.SALES_ORDER.READY_TO_SHIP,
          STATUS.SALES_ORDER.IN_PRODUCTION,
          STATUS.SALES_ORDER.IN_PROCUREMENT,
        ].includes(currentStatus));

    if (needsInventoryCheck) {
      logger.info(
        `🔍 开始库存检查 - 订单ID: ${id}, 当前状态: ${currentStatus}, 目标状态: ${newStatus}`
      );

      // 获取订单明细
      const [orderItems] = await connection.execute(
        `SELECT soi.*, m.name as material_name, m.code as material_code, ms.type as source_type
         FROM sales_order_items soi
         LEFT JOIN materials m ON soi.material_id = m.id
         LEFT JOIN material_sources ms ON m.material_source_id = ms.id
         WHERE soi.order_id = ?`,
        [id]
      );

      logger.info(`📋 找到订单明细 ${orderItems.length} 项`);

      if (orderItems.length > 0) {
        // 检查库存并自动生成生产计划/采购申请
        const insufficientItems = [];
        const incompleteMaterials = []; // 收集信息不完整的物料

        // 批量查出所有物料信息（消除 N+1）
        const materialIds = orderItems.filter((i) => i.material_id).map((i) => i.material_id);
        const matPh = materialIds.map(() => '?').join(',');
        const [allMaterialInfo] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT id, code, category_id, unit_id, material_source_id FROM materials WHERE id IN (${matPh})`,
                materialIds
              )
            : [[]];
        const materialInfoMap = new Map(allMaterialInfo.map((m) => [m.id, m]));

        // 批量查出所有物料库存（消除 N+1，使用实时余额表）
        const [allStockInfo] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT material_id, COALESCE(SUM(quantity), 0) as current_quantity
               FROM inventory_stock_balances
               WHERE material_id IN (${matPh})
                 AND batch_number <> '__LOCATION_LOCK__'
               GROUP BY material_id`,
                materialIds
              )
            : [[]];
        const stockMap = new Map(
          allStockInfo.map((s) => [s.material_id, parseFloat(s.current_quantity) || 0])
        );

        // 批量 active 预留（扣除本单后的他人占用）
        const [allReserved] =
          materialIds.length > 0
            ? await connection.execute(
                `SELECT material_id, COALESCE(SUM(reserved_quantity), 0) AS reserved
               FROM inventory_reservations
               WHERE material_id IN (${matPh}) AND status = 'active' AND order_id <> ?
               GROUP BY material_id`,
                [...materialIds, id]
              )
            : [[]];
        const reservedMap = new Map(
          allReserved.map((r) => [r.material_id, parseFloat(r.reserved) || 0])
        );

        for (const item of orderItems) {
          if (item.material_id) {
            // 从批量结果中获取物料信息
            const material = materialInfoMap.get(item.material_id);

            if (material) {
              const isComplete =
                material.code &&
                material.category_id &&
                material.unit_id &&
                material.material_source_id;

              if (!isComplete) {
                const missingFields = [];
                if (!material.code) missingFields.push('物料编码');
                if (!material.category_id) missingFields.push('物料分类');
                if (!material.unit_id) missingFields.push('计量单位');
                if (!material.material_source_id) missingFields.push('物料来源');

                incompleteMaterials.push({
                  name: item.material_name || '未知物料',
                  missingFields: missingFields,
                });

                logger.warn(
                  `⚠️  物料信息不完整: ${item.material_name} - 缺少: ${missingFields.join('、')}`
                );
                continue;
              }
            }

            // 可用量 = 台账库存 - 其它订单 active 预留（本单预留在确认前通常尚无）
            const onHand = stockMap.get(item.material_id) || 0;
            const reservedOthers = reservedMap.get(item.material_id) || 0;
            const currentStock = Math.max(0, onHand - reservedOthers);
            const requiredQuantity = parseFloat(item.quantity);

            logger.info(
              `📦 物料 ${item.material_name} (${item.material_code}): 需要${requiredQuantity}, 在库${onHand}, 他单预留${reservedOthers}, 可用${currentStock}`
            );

            if (currentStock < requiredQuantity) {
              insufficientItems.push({
                material_id: item.material_id,
                material_name: item.material_name,
                material_code: item.material_code,
                source_type: item.source_type,
                required: requiredQuantity,
                available: currentStock,
                shortage: requiredQuantity - currentStock,
              });
              logger.info(
                `❌ 库存不足: ${item.material_name}, 缺少${requiredQuantity - currentStock}`
              );
            } else {
              logger.info(`✅ 库存充足: ${item.material_name}`);
            }
          }
        }

        // 如果有物料信息不完整，不允许确认订单
        if (incompleteMaterials.length > 0) {
          await connection.rollback();

          // 构建详细的错误信息
          const errorDetails = incompleteMaterials
            .map((m) => `【${m.name}】缺少: ${m.missingFields.join('、')}`)
            .join('\n');

          const errorMessage = `订单包含物料信息不完整的明细，请先补充以下信息：\n${errorDetails}`;

          logger.error(`❌ 订单确认失败 - 物料信息不完整:\n${errorDetails}`);
          return ResponseHandler.error(res, errorMessage, 'INCOMPLETE_MATERIAL', 400);
        }

        // 根据库存检查结果决定最终状态
        let finalStatus = newStatus;

        // 如果有库存不足的物料，自动生成生产计划或采购申请
        if (insufficientItems.length > 0) {
          logger.info(
            `⚠️  发现 ${insufficientItems.length} 个物料库存不足，开始生成生产计划/采购申请`
          );
          try {
            await generateProductionAndPurchasePlans(
              connection,
              id,
              insufficientItems,
              getAuthenticatedUserInfo(req)
            );

            // 如果生成了计划，状态应该是in_production或in_procurement
            if (newStatus === STATUS.SALES_ORDER.CONFIRMED) {
              // 根据物料来源类型决定状态
              const hasInternal = insufficientItems.some((item) => item.source_type === 'internal');
              const hasExternal = insufficientItems.some((item) => item.source_type === 'external');

              logger.info(`📊 物料来源分析: 自产物料=${hasInternal}, 外购物料=${hasExternal}`);

              if (hasInternal && hasExternal) {
                // 既有自产又有外购，优先标记为生产中（因为生产周期通常更长）
                finalStatus = STATUS.SALES_ORDER.IN_PRODUCTION;
                logger.info(
                  `🔄 状态调整为: ${finalStatus} (因同时有自产和外购物料库存不足，优先标记为生产中)`
                );
              } else if (hasInternal) {
                finalStatus = STATUS.SALES_ORDER.IN_PRODUCTION;
                logger.info(`🔄 状态调整为: ${finalStatus} (因有自产物料库存不足)`);
              } else if (hasExternal) {
                finalStatus = STATUS.SALES_ORDER.IN_PROCUREMENT;
                logger.info(`🔄 状态调整为: ${finalStatus} (因有外购物料库存不足)`);
              }
            }
          } catch (planError) {
            logger.error('自动生成生产计划/采购申请失败:', planError);
            finalStatus = STATUS.SALES_ORDER.SHORTAGE;
            followUp = {
              status: 'failed',
              code: 'FOLLOW_UP_GENERATION_FAILED',
              message: `备货处理失败：${planError.message}，请处理后重试`,
            };
          }
        } else {
          // 库存充足，可以直接发货
          if (
            [STATUS.SALES_ORDER.CONFIRMED, STATUS.SALES_ORDER.READY_TO_SHIP].includes(newStatus)
          ) {
            const reservationResult = await InventoryReservationService.reserveInventoryForOrder(
              id,
              checkResult[0].order_no,
              orderItems,
              getAuthenticatedUserId(req) || checkResult[0].created_by,
              connection
            );
            if (reservationResult.fullSuccess) {
              finalStatus = STATUS.SALES_ORDER.READY_TO_SHIP;
              logger.info(`🔄 状态调整为: ${finalStatus} (库存已完整预留)`);
            } else {
              finalStatus = STATUS.SALES_ORDER.SHORTAGE;
              logger.warn('库存充足但预留未完成，订单保持缺货', {
                orderId: id,
                insufficientItems: reservationResult.insufficientItems,
              });
            }
          }
        }

        // 使用最终状态
        newStatus = finalStatus;
      }
    }

    // 更新订单状态
    await connection.execute(
      'UPDATE sales_orders SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL',
      [newStatus, id]
    );
    if (newStatus === STATUS.SALES_ORDER.READY_TO_SHIP) {
      await connection.execute(
        `UPDATE sales_orders
         SET is_locked = TRUE,
              locked_at = COALESCE(locked_at, NOW()),
              locked_by = COALESCE(locked_by, ?),
              lock_reason = COALESCE(lock_reason, ?)
          WHERE id = ? AND deleted_at IS NULL`,
        [
          getAuthenticatedUserId(req) || checkResult[0].created_by,
          'Auto reserved by fulfillment flow',
          id,
        ]
      );
    }

    // P0：取消订单必须释放 active 预留并解锁，避免库存假占用
    // P1：已有完成/处理中出库或未结 AR 时禁止取消
    if (newStatus === STATUS.SALES_ORDER.CANCELLED) {
      const [shipCheck] = await connection.execute(
        `SELECT COUNT(*) AS cnt
         FROM sales_outbound sob
         WHERE sob.deleted_at IS NULL
           AND sob.status IN ('processing', 'completed')
           AND (
             sob.order_id = ?
             OR EXISTS (
               SELECT 1 FROM sales_outbound_items sobi
               WHERE sobi.outbound_id = sob.id AND sobi.source_order_id = ?
             )
           )`,
        [id, id]
      );
      if (Number(shipCheck[0]?.cnt || 0) > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '订单已有出库记录，请先冲销出库单后再取消订单',
          'VALIDATION_ERROR',
          400
        );
      }
      const [arCheck] = await connection.execute(
        `SELECT COUNT(*) AS cnt FROM ar_invoices
         WHERE (
           (source_type = 'sales_order' AND source_id = ?)
           OR (
             source_type = 'sales_outbound'
             AND source_id IN (
               SELECT id FROM sales_outbound WHERE order_id = ? AND deleted_at IS NULL
             )
           )
         )
         AND status NOT IN ('cancelled', '已取消', 'void', '作废')
         AND COALESCE(balance_amount, total_amount, 0) > 0.01`,
        [id, id]
      );
      if (Number(arCheck[0]?.cnt || 0) > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '订单存在未结清应收发票，禁止取消',
          'VALIDATION_ERROR',
          400
        );
      }

      const userId = getAuthenticatedUserId(req) || checkResult[0].created_by;
      await InventoryReservationService.releaseInventoryReservation(id, userId, connection);
      await connection.execute(
        `UPDATE sales_orders
         SET is_locked = FALSE, locked_at = NULL, locked_by = NULL, lock_reason = NULL, updated_at = NOW()
         WHERE id = ? AND deleted_at IS NULL`,
        [id]
      );
      logger.info(`订单 ${id} 已取消，库存预留已释放`);
    }

    // 获取更新后的订单
    const [updatedOrder] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL',
      [id]
    );

    await connection.commit();
    await desensitizeDataForUser(updatedOrder[0], req.user, 'view', req.userPermissions);
    const { salesOrderMap } = require('../../../utils/sales/salesFieldMap');
    const payload = salesOrderMap.toApi(updatedOrder[0]);
    if (followUp) payload.followUp = followUp;
    return ResponseHandler.success(res, payload);
  } catch (error) {
    await connection.rollback();
    logger.error('更新订单状态时出错:', error);
    ResponseHandler.error(res, '更新订单状态失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

exports.createSalesOrder = async (req, res) => {
  try {
    // HTTP camel → 内部结构（salesOrderMap）；DAO 仍用 camel order 对象
    const mapped = require('../../../utils/sales/salesFieldMap').salesOrderMap.fromApi(
      req.body || {}
    );
    const orderData = req.body || {};
    const itemsIn = mapped.items || orderData.items;

    if (mapped.quotation_id) {
      return ResponseHandler.error(
        res,
        '报价来源订单请使用报价单的转订单操作，避免重复生成',
        'VALIDATION_ERROR',
        400
      );
    }

    if (!itemsIn || !Array.isArray(itemsIn) || !itemsIn.length) {
      return ResponseHandler.error(res, '订单数据格式不正确', 'VALIDATION_ERROR', 400);
    }

    const customerId = mapped.customer_id ?? orderData.customerId ?? orderData.customer_id;
    if (!customerId) {
      return ResponseHandler.error(res, '客户ID不能为空', 'VALIDATION_ERROR', 400);
    }

    const createdBy = req.user?.id;
    if (!createdBy) {
      return ResponseHandler.error(res, '缺少当前用户信息，无法创建销售订单', 'UNAUTHORIZED', 401);
    }

    const { financeConfig } = require('../../../config/financeConfig');
    // 准备订单数据（DAO 约定 camel）
    const order = {
      orderNo: await generateSalesOrderNo(db.pool),
      customerId,
      quotationId: mapped.quotation_id ?? orderData.quotationId ?? null,
      contractCode: mapped.contract_code ?? orderData.contractCode ?? orderData.contract_code ?? '',
      totalAmount: mapped.total_amount ?? orderData.totalAmount ?? 0,
      taxRate: mapped.tax_rate ?? orderData.taxRate ?? financeConfig.get('tax.defaultVATRate', 0),
      taxAmount: mapped.tax_amount ?? orderData.taxAmount ?? 0,
      subtotal: mapped.subtotal ?? orderData.subtotal ?? 0,
      paymentTerms: mapped.payment_terms ?? orderData.paymentTerms ?? '',
      deliveryDate: mapped.delivery_date
        ? toLocalDateString(mapped.delivery_date)
        : orderData.deliveryDate
          ? toLocalDateString(orderData.deliveryDate)
          : currentDateString(),
      status: mapped.status || orderData.status || 'draft',
      remarks: mapped.remarks ?? orderData.remarks ?? '',
      createdBy,
    };

    // 明细统一为 snake 行后再取价（FieldMap 已规范化 unit_price / material_id）
    const normalizedItems = itemsIn.map((it) =>
      it.material_id != null || it.unit_price != null
        ? it
        : require('../../../utils/sales/salesFieldMap').salesOrderItemMap.fromApi(it)
    );
    assertSalesLineQuantities(normalizedItems);
    await assertActiveSalesMaterials(db.pool, normalizedItems);

    // 处理订单项 - 支持自动从物料获取销售价格
    // 批量预查所有缺少单价的物料价格（消除 N+1）
    const allMaterialIds = normalizedItems
      .filter((i) => i.material_id && (!parseFloat(i.unit_price) || parseFloat(i.unit_price) <= 0))
      .map((i) => parseInt(i.material_id, 10))
      .filter((id) => !isNaN(id) && id > 0);
    let priceMap = new Map();
    if (allMaterialIds.length > 0) {
      const pricePh = allMaterialIds.map(() => '?').join(',');
      const [priceRows] = await db.pool.execute(
        `SELECT id, price FROM materials WHERE id IN (${pricePh})`,
        allMaterialIds
      );
      priceMap = new Map(priceRows.map((r) => [r.id, parseFloat(r.price) || 0]));
    }

    const items = [];
    for (let index = 0; index < normalizedItems.length; index++) {
      const item = normalizedItems[index];
      const quantity = parseFloat(item.quantity) || 0;
      let unit_price = parseFloat(item.unit_price) || 0;

      if (!item.material_id || item.material_id === null || item.material_id === '') {
        logger.error(`订单项 ${index + 1} 缺少物料ID:`, item);
        throw new Error(`订单项 ${index + 1} 未选择物料，请先选择有效物料`);
      }

      const materialId = parseInt(item.material_id, 10);
      if (isNaN(materialId) || materialId <= 0) {
        logger.error(`订单项 ${index + 1} 物料ID无效:`, item.material_id);
        throw new Error(`订单项 ${index + 1} 所选物料无效，请重新选择`);
      }

      if (quantity <= 0) {
        throw new Error(`订单项 ${index + 1} 的数量必须大于0`);
      }

      if (unit_price <= 0) {
        const cachedPrice = priceMap.get(materialId);
        if (cachedPrice && cachedPrice > 0) {
          unit_price = cachedPrice;
          logger.info(`订单项 ${index + 1} 自动引用物料销售价格: ${unit_price}`);
        }
      }

      if (unit_price <= 0) {
        const error = new Error(`第 ${index + 1} 行销售单价缺失，请先维护销售价格`);
        error.statusCode = 400;
        throw error;
      }

      const amount = Math.round(quantity * unit_price * 100) / 100;

      items.push({
        material_id: materialId,
        quantity,
        unit_price,
        amount,
        tax_percent:
          item.tax_percent !== undefined
            ? item.tax_percent
            : financeConfig.get('tax.defaultVATRate', 0),
        remark: item.remarks || item.remark || '',
      });
    }

    // 计算金额：不含税金额、税额、价税合计（使用整数化精度控制）
    const orderAmounts = calculateLines(items, {
      defaultTaxRate: order.taxRate || financeConfig.get('tax.defaultVATRate', 0),
    });
    items.splice(0, items.length, ...orderAmounts.items);
    order.taxRate =
      orderAmounts.subtotal > 0
        ? normalizeTaxRate(
            orderAmounts.items.reduce((sum, item) => sum + item.amount * item.tax_percent, 0) /
              orderAmounts.subtotal
          )
        : 0;
    order.subtotal = orderAmounts.subtotal;
    order.taxAmount = orderAmounts.taxAmount;
    order.totalAmount = orderAmounts.totalAmount;

    try {
      // 创建销售订单
      const result = await SalesDao.createSalesOrder(order, items);

      // 根据物料来源自动生成后续单据，并获取建议的订单状态
      // 使用统一的生成函数，传入用户信息
      const userInfo = getAuthenticatedUserInfo(req);
      const followUp = {};
      const suggestedStatus = await autoGenerateFollowUpDocuments(
        result.id,
        items,
        userInfo,
        followUp
      );
      result.followUp = followUp;

      // 如果有建议的状态且与当前状态不同，则更新订单状态
      if (suggestedStatus && suggestedStatus !== result.status) {
        await SalesDao.updateSalesOrderStatus(result.id, suggestedStatus);
        result.status = suggestedStatus;
      }
      if (
        result.status === 'ready_to_ship' ||
        (['in_production', 'in_procurement'].includes(result.status) &&
          Number(followUp?.reservationCount || 0) > 0)
      ) {
        await db.pool.execute(
          `UPDATE sales_orders
           SET is_locked = TRUE,
               locked_at = COALESCE(locked_at, NOW()),
               locked_by = COALESCE(locked_by, ?),
               lock_reason = COALESCE(lock_reason, 'Auto reserved by fulfillment flow')
           WHERE id = ? AND deleted_at IS NULL`,
          [userInfo?.id || createdBy || null, result.id]
        );
        result.isLocked = 1;
      }

      await desensitizeDataForUser(result, req.user, 'view', req.userPermissions);
      ResponseHandler.success(
        res,
        result,
        followUp.status === 'failed' ? followUp.message : '创建成功',
        201
      );
    } catch (error) {
      logger.error('数据库操作错误:', error);
      ResponseHandler.error(
        res,
        error.message || '创建订单失败',
        error.code || 'SERVER_ERROR',
        error.statusCode || 500,
        error
      );
    }
  } catch (error) {
    logger.error('创建销售订单时出错:', error);
    ResponseHandler.error(
      res,
      error.message || '创建销售订单时出错',
      error.code || 'SERVER_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

exports.updateSalesOrder = async (req, res) => {
  let connection;
  let transactionStarted = false;
  try {
    const { id } = req.params;
    const rawBody = req.body || {};
    const revisionBody =
      Object.hasOwn(rawBody, 'workbenchRevision') || Object.hasOwn(rawBody, 'workbench_revision')
        ? rawBody
        : rawBody.order || {};
    const expectedRevision = Object.hasOwn(revisionBody, 'workbenchRevision')
      ? revisionBody.workbenchRevision
      : Object.hasOwn(revisionBody, 'workbench_revision')
        ? revisionBody.workbench_revision
        : undefined;
    const requestData = mapKeysToSnake(rawBody);

    // 兼容两种数据格式：
    // 1. { order, items } - 旧格式
    // 2. { customer_id, items, ... } - 新格式（前端直接发送整个对象）
    let order, items;

    if (requestData.order && requestData.items) {
      // 旧格式
      order = requestData.order;
      items = requestData.items;
    } else {
      // 新格式：从请求体中提取items和其他字段
      items = requestData.items || [];
      order = {
        customer_id: requestData.customer_id ?? requestData.customerId,
        contract_code: requestData.contract_code ?? requestData.contractCode ?? '',
        delivery_date: requestData.delivery_date ?? requestData.deliveryDate,
        order_date: requestData.order_date ?? requestData.orderDate,
        status: requestData.status,
        notes: requestData.notes ?? requestData.remarks ?? requestData.remark,
        remarks: requestData.remarks ?? requestData.remark ?? requestData.notes,
        payment_terms: requestData.payment_terms ?? requestData.paymentTerms,
      };
    }

    // 验证必需字段
    if (!order.customer_id) {
      return ResponseHandler.error(res, '客户ID不能为空', 'VALIDATION_ERROR', 400);
    }

    if (!items || items.length === 0) {
      return ResponseHandler.error(res, '订单明细不能为空', 'VALIDATION_ERROR', 400);
    }

    // 验证所有物料项都有material_id
    const invalidItems = items.filter((item) => !item.material_id);
    if (invalidItems.length > 0) {
      return ResponseHandler.error(
        res,
        `有 ${invalidItems.length} 个物料项未选择物料`,
        'VALIDATION_ERROR',
        400
      );
    }

    assertSalesOrderItemPrices(items);
    assertSalesLineQuantities(items);

    connection = await db.pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;

    const [orderRows] = await connection.execute(
      `SELECT id, order_no, status, is_locked, created_by
       FROM sales_orders
       WHERE id = ? AND deleted_at IS NULL
       FOR UPDATE`,
      [id]
    );
    if (orderRows.length === 0) {
      if (expectedRevision !== undefined) {
        assertWorkbenchRevision('sales-order', expectedRevision, null, []);
      }
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(res, '销售订单不存在', 'NOT_FOUND', 404);
    }

    const currentOrder = orderRows[0];
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.forbidden(res, 'No permission to modify this sales order');
    }

    if (expectedRevision !== undefined) {
      const [currentRows] = await connection.execute(
        'SELECT * FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      const [currentItems] = await connection.execute(
        'SELECT * FROM sales_order_items WHERE order_id = ? ORDER BY id FOR UPDATE',
        [id]
      );
      assertWorkbenchRevision(
        'sales-order',
        expectedRevision,
        currentRows[0] ?? null,
        currentItems
      );
    }

    assertSalesOrderEditable(currentOrder);
    await assertActiveSalesMaterials(connection, items);

    // Any active outbound document makes the order detail immutable. This
    // includes draft outbounds because their lines would otherwise go stale.
    const [outboundRows] = await connection.execute(
      `SELECT so.id, so.outbound_no, so.status
       FROM sales_outbound so
       WHERE so.deleted_at IS NULL
         AND so.status NOT IN ('cancelled', 'reversed')
         AND (
           so.order_id = ?
           OR EXISTS (
             SELECT 1
             FROM sales_outbound_items sobi
             WHERE sobi.outbound_id = so.id
               AND sobi.source_order_id = ?
           )
         )
       LIMIT 1`,
      [id, id]
    );
    if (outboundRows.length > 0) {
      await connection.rollback();
      transactionStarted = false;
      return ResponseHandler.error(
        res,
        `订单已有${outboundRows[0].status === 'draft' ? '草稿' : '有效'}出库单 ${outboundRows[0].outbound_no || ''}，请先处理出库单后再编辑订单明细。`,
        'VALIDATION_ERROR',
        400
      );
    }

    const needsInventoryReconciliation = INVENTORY_RECONCILE_SALES_ORDER_STATUSES.includes(
      currentOrder.status
    );

    if (needsInventoryReconciliation) {
      await prepareGeneratedDocumentsForSalesOrderEdit(connection, id, currentOrder.order_no);
      await InventoryReservationService.releaseInventoryReservation(
        id,
        getAuthenticatedUserId(req),
        connection
      );
    }

    // Status is controlled by the order workflow and inventory reconciliation,
    // not by arbitrary values submitted by the edit form.
    order.status = currentOrder.status;

    // Keep the order update and reservation release in one transaction.
    let updatedOrder = await SalesDao.updateSalesOrder(id, order, items, connection);
    await connection.commit();
    transactionStarted = false;
    connection.release();
    connection = null;

    // Re-evaluate inventory-backed orders after their old reservations/plans
    // have been removed. This also permits deleting a line from a newly created
    // ready-to-ship order without leaving reservations for the deleted line.
    if (needsInventoryReconciliation || requestData.should_generate_plans) {
      const followUp = {};
      const savedRevision = updatedOrder.workbenchRevision;
      const guardedFollowUp =
        !!updatedOrder.workbenchRevisionSnapshot &&
        typeof savedRevision === 'string' &&
        /^[0-9a-f]{64}$/.test(savedRevision);
      const useFollowUpSnapshot = () => {
        const snapshot = followUp.workbenchRevisionSnapshot;
        if (!snapshot?.record || !Array.isArray(snapshot.rows)) return false;
        const { salesOrderMap } = require('../../../utils/sales/salesFieldMap');
        updatedOrder = {
          ...salesOrderMap.toApi({ ...snapshot.record, items: snapshot.rows }),
          workbenchRevision: buildWorkbenchRevision('sales-order', snapshot.record, snapshot.rows),
          followUp,
        };
        Object.defineProperty(updatedOrder, 'workbenchRevisionSnapshot', { value: snapshot });
        return true;
      };
      try {
        logger.info(`编辑订单 ${id}，重新核对库存及后续单据`);
        const userInfo = getAuthenticatedUserInfo(req);

        const suggestedStatus = guardedFollowUp
          ? await autoGenerateFollowUpDocuments(id, items, userInfo, followUp, {
              workbenchRevision: savedRevision,
            })
          : await autoGenerateFollowUpDocuments(id, items, userInfo, followUp);
        updatedOrder.followUp = followUp;
        if (guardedFollowUp) {
          if (!useFollowUpSnapshot() && !['failed', 'superseded'].includes(followUp.status)) {
            Object.assign(followUp, {
              status: 'failed',
              code: 'FOLLOW_UP_GENERATION_FAILED',
              message: '订单已保存，但备货结果未返回完整单据，请重新读取最新明细核对。',
            });
          }
        } else if (suggestedStatus && suggestedStatus !== updatedOrder.status) {
          await SalesDao.updateSalesOrderStatus(id, suggestedStatus);
          updatedOrder.status = suggestedStatus;
        }
        if (
          !guardedFollowUp &&
          (updatedOrder.status === 'ready_to_ship' ||
            (['in_production', 'in_procurement'].includes(updatedOrder.status) &&
              Number(followUp?.reservationCount || 0) > 0))
        ) {
          await db.pool.execute(
            `UPDATE sales_orders
             SET is_locked = TRUE,
                 locked_at = COALESCE(locked_at, NOW()),
                 locked_by = COALESCE(locked_by, ?),
                 lock_reason = COALESCE(lock_reason, 'Auto reserved by fulfillment flow')
             WHERE id = ? AND deleted_at IS NULL`,
            [userInfo?.id || null, id]
          );
          updatedOrder.isLocked = 1;
        }

        logger.info(`订单 ${id} 的库存及生产/采购状态已重新计算: ${updatedOrder.status}`);
      } catch (planError) {
        logger.error('重新生成生产/采购计划失败:', planError);
        Object.assign(followUp, {
          status: 'failed',
          code: 'FOLLOW_UP_GENERATION_FAILED',
          message: `订单已保存，但备货处理失败：${planError.message}`,
        });
        updatedOrder.followUp = followUp;
        if (guardedFollowUp) {
          useFollowUpSnapshot();
        } else {
          updatedOrder.status = 'shortage';
          await SalesDao.updateSalesOrderStatus(id, 'shortage');
        }
      }
    }

    await desensitizeDataForUser(updatedOrder, req.user, 'view', req.userPermissions);
    ResponseHandler.success(
      res,
      updatedOrder,
      ['failed', 'superseded'].includes(updatedOrder.followUp?.status)
        ? updatedOrder.followUp.message
        : '订单更新成功'
    );
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback().catch(() => {});
    }
    logger.error('更新销售订单失败:', error);
    ResponseHandler.error(
      res,
      error.message || '更新销售订单失败',
      error.code || 'SERVER_ERROR',
      error.statusCode || 500,
      error
    );
  } finally {
    if (connection) connection.release();
  }
};

// 添加删除订单功能

exports.deleteSalesOrder = async (req, res) => {
  let connection;
  try {
    const { id } = req.params;

    connection = await getConnection();
    await connection.beginTransaction();

    // 1. 查询订单当前状态
    const [orderResult] = await connection.query(
      'SELECT id, order_no, status, quotation_id FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '销售订单不存在');
    }

    const order = orderResult[0];
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to delete this sales order');
    }

    // 2. 仅允许删除草稿(draft)和待审核(pending)状态的订单
    const deletableStatuses = ['draft', 'pending'];
    if (!deletableStatuses.includes(order.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `无法删除状态为"${order.status}"的订单。仅草稿和待审核状态的订单可以删除。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 3. 检查是否存在关联的出库单（含合并发货明细 source_order_id 与 related_orders JSON）
    const numericOrderId = Number(id);
    const [outboundCheck] = await connection.query(
      `SELECT COUNT(DISTINCT so.id) as count
         FROM sales_outbound so
         LEFT JOIN sales_outbound_items soi ON soi.outbound_id = so.id
        WHERE so.deleted_at IS NULL
          AND (
            so.order_id = ?
            OR soi.source_order_id = ?
            OR (
              JSON_VALID(so.related_orders)
              AND (
                JSON_CONTAINS(so.related_orders, CAST(? AS JSON))
                OR JSON_CONTAINS(so.related_orders, JSON_QUOTE(?))
              )
            )
          )`,
      [numericOrderId, numericOrderId, String(numericOrderId), String(numericOrderId)]
    );
    if (outboundCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${outboundCheck[0].count} 条关联出库单，无法删除。请先删除相关出库单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 4. 检查是否存在关联的退货单
    const [returnCheck] = await connection.query(
      'SELECT COUNT(*) as count FROM sales_returns WHERE order_id = ? AND deleted_at IS NULL',
      [id]
    );
    if (returnCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${returnCheck[0].count} 条关联退货单，无法删除。请先处理相关退货单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 5. 检查是否存在关联的换货单
    const [exchangeCheck] = await connection.query(
      'SELECT COUNT(*) as count FROM sales_exchanges WHERE order_id = ? AND deleted_at IS NULL',
      [id]
    );
    if (exchangeCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${exchangeCheck[0].count} 条关联换货单，无法删除。请先处理相关换货单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 5.5 检查是否存在有效的关联装箱单
    const [packingCheck] = await connection.query(
      `SELECT COUNT(*) as count
         FROM packing_lists
        WHERE sales_order_id = ?
          AND deleted_at IS NULL
          AND (status IS NULL OR status <> 'cancelled')`,
      [id]
    );
    if (packingCheck[0].count > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `此订单已有 ${packingCheck[0].count} 条关联装箱单，无法删除。请先处理相关装箱单。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 6. 删除前释放可能残留的 active 预留（draft/pending 通常无预留，防御性清理）
    await InventoryReservationService.releaseInventoryReservation(
      id,
      getAuthenticatedUserId(req),
      connection
    );

    // 7. 安全删除：先删除明细，再软删除主表
    await connection.query('DELETE FROM sales_order_items WHERE order_id = ?', [id]);
    // ✅ 软删除替代硬删除
    await softDelete(connection, 'sales_orders', 'id', id);

    // 8. 若该订单来源于销售报价单，当最后一张关联有效订单被删除时，将报价单状态从 converted 回退为 accepted
    if (order.quotation_id) {
      const [quotationRows] = await connection.query(
        'SELECT id, status FROM sales_quotations WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [order.quotation_id]
      );
      if (quotationRows.length > 0 && quotationRows[0].status === 'converted') {
        const [remainingOrders] = await connection.query(
          'SELECT COUNT(*) as count FROM sales_orders WHERE quotation_id = ? AND deleted_at IS NULL',
          [order.quotation_id]
        );
        if (Number(remainingOrders[0]?.count || 0) === 0) {
          await connection.query(
            "UPDATE sales_quotations SET status = 'accepted', updated_at = NOW() WHERE id = ? AND status = 'converted' AND deleted_at IS NULL",
            [order.quotation_id]
          );
        }
      }
    }

    await connection.commit();

    logger.info(`✅ 销售订单 ${order.order_no} (ID: ${id}) 已安全删除，原状态: ${order.status}`);

    return ResponseHandler.success(res, {
      message: '销售订单删除成功',
      id: parseInt(id),
    });
  } catch (error) {
    if (connection) {
      await connection.rollback();
    }
    logger.error('删除销售订单失败:', error);
    ResponseHandler.error(res, '删除销售订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

// 添加总体销售统计数据接口

exports.lockOrder = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { lock_reason } = mapKeysToSnake(req.body || {});
    const userId = getAuthenticatedUserId(req);

    // 检查订单是否存在
    const [orderResult] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 检查订单是否已经锁定
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to lock this sales order');
    }

    if (order.is_locked) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单已经锁定，无法重复锁定', 'VALIDATION_ERROR', 400);
    }

    // 检查订单状态是否允许锁定 - 只允许生产中和采购中的订单锁定
    const allowedStatuses = ['in_production', 'in_procurement'];

    if (!allowedStatuses.includes(order.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `订单状态为"${order.status}"，不允许锁定。只有"生产中"和"采购中"的订单才能锁定库存。`,
        'VALIDATION_ERROR',
        400
      );
    }

    // 获取订单物料项
    const [itemsResult] = await connection.execute(
      'SELECT id, order_id, material_id, quantity, unit_price, amount, tax_percent, remark, product_code, product_specs FROM sales_order_items WHERE order_id = ?',
      [id]
    );

    // 预留库存
    const reservationResult = await InventoryReservationService.reserveInventoryForOrder(
      id,
      order.order_no,
      itemsResult,
      userId,
      connection
    );

    if (!reservationResult.success) {
      await connection.rollback();
      logger.warn(
        '🔒 锁定订单失败 - 库存不足详情:',
        JSON.stringify({
          orderId: id,
          insufficientItems: reservationResult.insufficientItems,
          reservations: reservationResult.reservations,
        })
      );
      return ResponseHandler.error(res, '库存不足，无法锁定订单', 'VALIDATION_ERROR', 400);
    }

    // 更新订单锁定状态
    await connection.execute(
      `
      UPDATE sales_orders
      SET is_locked = TRUE, locked_at = NOW(), locked_by = ?, lock_reason = ?, updated_at = NOW()
      WHERE id = ? AND deleted_at IS NULL
        `,
      [userId, lock_reason || '手动锁定', id]
    );

    await connection.commit();

    // 返回详细的锁定结果
    return ResponseHandler.success(res, {
      success: reservationResult.success,
      message: reservationResult.fullSuccess ? '订单锁定成功' : '订单部分锁定成功',
      data: {
        orderId: id,
        fullSuccess: reservationResult.fullSuccess,
        partialSuccess: reservationResult.partialSuccess,
        reservations: reservationResult.reservations,
        insufficientItems: reservationResult.insufficientItems,
      },
    });
  } catch (error) {
    await connection.rollback();
    logger.error('锁定订单失败:', error);
    ResponseHandler.error(res, '锁定订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 解锁销售订单
 * @param {Object} req - 请求对象
 * @param {Object} res - 响应对象
 */

exports.unlockOrder = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const userId = getAuthenticatedUserId(req);

    // 检查订单是否存在
    const [orderResult] = await connection.execute(
      'SELECT id, order_no, customer_id, quotation_id, contract_code, total_amount, payment_terms, delivery_date, status, invoice_status, remarks, created_by, created_at, updated_at, is_locked, locked_at, locked_by, lock_reason, tax_rate, tax_amount, subtotal, deleted_at FROM sales_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (orderResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 检查订单是否已经锁定
    if (!(await canAccessSalesOrder(connection, req, id))) {
      await connection.rollback();
      return ResponseHandler.forbidden(res, 'No permission to unlock this sales order');
    }

    if (!order.is_locked) {
      await connection.rollback();
      return ResponseHandler.error(res, '订单未锁定，无需解锁', 'VALIDATION_ERROR', 400);
    }

    // 释放库存预留
    const releaseResult = await InventoryReservationService.releaseInventoryReservation(
      id,
      userId,
      connection
    );

    // 更新订单锁定状态
    await connection.execute(
      `
      UPDATE sales_orders
      SET is_locked = FALSE, locked_at = NULL, locked_by = NULL, lock_reason = NULL, updated_at = NOW()
      WHERE id = ? AND deleted_at IS NULL
        `,
      [id]
    );

    await connection.commit();

    return ResponseHandler.success(
      res,
      {
        orderId: id,
        releaseResult: releaseResult,
      },
      '订单解锁成功'
    );
  } catch (error) {
    await connection.rollback();
    logger.error('解锁订单失败:', error);
    ResponseHandler.error(res, '解锁订单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 获取订单锁定状态和预留信息
 * @param {Object} req - 请求对象
 * @param {Object} res - 响应对象
 */

exports.getOrderLockStatus = async (req, res) => {
  try {
    const { id } = req.params;

    // 获取订单锁定信息
    const [orderResult] = await db.pool.execute(
      `
      SELECT so.*, COALESCE(NULLIF(TRIM(u.real_name), ''), u.username) as locked_by_name
      FROM sales_orders so
      LEFT JOIN users u ON so.locked_by = u.id
      WHERE so.id = ? AND so.deleted_at IS NULL
        `,
      [id]
    );

    if (orderResult.length === 0) {
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResult[0];

    // 获取预留信息
    const reservations = await InventoryReservationService.getOrderReservations(id);

    return ResponseHandler.success(res, {
      orderId: id,
      isLocked: order.is_locked,
      lockedAt: order.locked_at,
      lockedBy: order.locked_by,
      lockedByName: order.locked_by_name,
      lockReason: order.lock_reason,
      reservations: reservations,
    });
  } catch (error) {
    logger.error('获取订单锁定状态失败:', error);
    ResponseHandler.error(res, '获取订单锁定状态失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取装箱单列表
 */

exports.exportOrders = async (req, res) => {
  try {
    const {
      search: rawSearch = '',
      keyword = '',
      status = '',
      operator = '',
      startDate = '',
      endDate = '',
    } = req.body || {};
    const search = rawSearch || keyword || '';

    const scopeClause = await ScopeGuard.applyListScope(req, 'sales_order', {
      tableAlias: 'so',
      ownerAlias: 'sales_order_owner_scope',
      accessMode: 'read',
    });

    // 构建查询条件
    let whereClause = 'WHERE so.deleted_at IS NULL';
    const params = [];

    if (search) {
      whereClause += ' AND (so.order_no LIKE ? OR c.name LIKE ? OR so.contract_code LIKE ?)';
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    if (status) {
      whereClause += ' AND so.status = ?';
      params.push(status);
    }

    if (operator) {
      whereClause += ' AND so.created_by = ?';
      params.push(operator);
    }

    const effectiveStartDate = startDate || (!endDate && req.dataYear ? req.dataYear.startDate : '');
    const effectiveEndDate = endDate || (!startDate && req.dataYear ? req.dataYear.endDate : '');
    const dateRange = buildDateRangeSql('so.created_at', effectiveStartDate, effectiveEndDate, {
      isDateTime: true,
    });
    whereClause += dateRange.sql;
    params.push(...dateRange.params);

    whereClause += scopeClause.where;
    params.push(...scopeClause.params);

    const connection = await db.pool.getConnection();

    try {
      // 获取订单数据（使用索引友好的日期范围及数据年份作用域）
      const [orders] = await connection.query(
        `
      SELECT
      so.order_no as '订单编号',
        c.name as '客户名称',
        DATE(so.created_at) as '订单日期',
        so.delivery_date as '交货日期',
        so.total_amount as '订单金额',
        CASE so.status
            WHEN 'draft' THEN '草稿'
            WHEN 'confirmed' THEN '已确认'
            WHEN 'ready_to_ship' THEN '待发货'
            WHEN 'shortage' THEN '缺货'
            WHEN 'in_production' THEN '生产中'
            WHEN 'in_procurement' THEN '采购中'
            WHEN 'partial_shipped' THEN '部分发货'
            WHEN 'completed' THEN '已完成'
            WHEN 'cancelled' THEN '已取消'
            ELSE so.status
      END as '订单状态',
        so.remarks as '备注',
        so.created_at as '创建时间'
        FROM sales_orders so
        LEFT JOIN customers c ON so.customer_id = c.id
        ${scopeClause.join}
        ${whereClause}
        ORDER BY so.created_at DESC
        LIMIT 50000
      `,
        params
      );

      // 使用 ExcelJS 创建Excel文件
      const ExcelJS = require('exceljs');
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('销售订单');

      // 设置列，注意 key 必须与 SQL 查询的 AS 别名完全一致
      worksheet.columns = [
        { header: '订单编号', key: '订单编号', width: 20 },
        { header: '客户名称', key: '客户名称', width: 25 },
        { header: '订单日期', key: '订单日期', width: 15 },
        { header: '交货日期', key: '交货日期', width: 15 },
        { header: '订单金额', key: '订单金额', width: 15 },
        { header: '订单状态', key: '订单状态', width: 15 },
        { header: '备注', key: '备注', width: 30 },
        { header: '创建时间', key: '创建时间', width: 20 },
      ];

      // 添加数据行
      orders.forEach((order) => {
        worksheet.addRow(order);
      });

      // 生成Excel文件
      const excelBuffer = await workbook.xlsx.writeBuffer();

      // 设置响应头（符合 RFC 5987 编码规范）
      const todayStr = currentDateString();
      res.setHeader(
        'Content-Type',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      );
      const filename = `sales_orders_${todayStr}.xlsx`;
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(`销售订单_${todayStr}.xlsx`)}`
      );

      res.send(excelBuffer);
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('导出销售订单失败:', error);
    ResponseHandler.error(res, '导出销售订单失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 导入销售订单
 */

exports.importOrders = async (req, res) => {
  try {
    // 记录当前用户信息
    logger.info('📥 导入订单 - 当前用户信息:', {
      id: req.user?.id,
      username: req.user?.username,
      real_name: req.user?.real_name,
    });

    if (!req.file) {
      return ResponseHandler.error(res, '请选择要导入的文件', 'VALIDATION_ERROR', 400);
    }

    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(req.file.buffer);

    const worksheet = workbook.worksheets[0];
    const data = [];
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
      data.push(rowData);
    });

    if (!data || data.length === 0) {
      return ResponseHandler.error(res, '导入文件为空或格式不正确', 'VALIDATION_ERROR', 400);
    }

    const connection = await db.pool.getConnection();
    let successCount = 0;
    let errorCount = 0;
    const errors = [];
    const warnings = [];

    try {
      await connection.beginTransaction();

      const formatLocalDate = (dateObj) => {
        const year = dateObj.getFullYear();
        const month = String(dateObj.getMonth() + 1).padStart(2, '0');
        const day = String(dateObj.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      };

      // 按客户+合同编码分组处理订单
      const ordersByCustomer = {};

      // 先验证所有数据并按客户+合同编码分组
      for (let i = 0; i < data.length; i++) {
        const row = data[i];
        const rowNum = i + 2;

        try {
          // 验证必填字段
          if (!row['客户编码']) {
            errors.push(`第${rowNum} 行: 客户编码为必填项`);
            errorCount++;
            continue;
          }

          // 验证产品信息（编码或规格至少填一个）
          if (!row['产品编码'] && !row['产品规格']) {
            errors.push(`第${rowNum} 行: 产品编码或产品规格至少填写一个`);
            errorCount++;
            continue;
          }

          // 验证数量
          const quantity = parseFloat(row['数量']) || 0;
          if (!Number.isSafeInteger(quantity) || quantity <= 0) {
            errors.push(`第${rowNum} 行: 数量必须为正整数`);
            errorCount++;
            continue;
          }

          // 单价可以为空，默认为0
          const unitPrice = parseFloat(row['单价']) || 0;

          // 按客户编码+合同编码分组（不同客户或不同合同的订单分开）
          const customerCode = String(row['客户编码']).trim();
          const contractCode = row['合同编码'] ? String(row['合同编码']).trim() : '';
          const groupKey = `${customerCode}_${contractCode} `;

          if (!ordersByCustomer[groupKey]) {
            // 处理交货日期（使用本地日期避免 UTC 跨日偏移）
            let deliveryDate;
            if (row['交货日期']) {
              const rawDate = row['交货日期'];
              if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
                deliveryDate = rawDate.trim();
              } else {
                const originalDate = rawDate instanceof Date ? rawDate : new Date(rawDate);
                if (Number.isNaN(originalDate.getTime())) {
                  throw new Error('交货日期格式无效');
                }
                deliveryDate = formatLocalDate(originalDate);
              }
            } else {
              // 如果Excel中没有填写交货日期，默认使用当前日期+21天（3周）
              const defaultDate = new Date();
              defaultDate.setDate(defaultDate.getDate() + 21);
              deliveryDate = formatLocalDate(defaultDate);
            }

            ordersByCustomer[groupKey] = {
              customerCode: customerCode,
              contractCode: contractCode,
              deliveryDate: deliveryDate,
              remarks: row['备注'] || '',
              items: [],
            };
          }

          // 添加订单明细
          ordersByCustomer[groupKey].items.push({
            productCode: row['产品编码'] ? String(row['产品编码']).trim() : '',
            productSpecs: row['产品规格'] ? String(row['产品规格']).trim() : '',
            quantity: quantity,
            unitPrice: unitPrice, // 可以为0
            amount: require('../../../utils/money').lineAmount(quantity, unitPrice),
            remark: row['备注'] || '', // 添加产品级别的备注
            rowNum: rowNum,
          });
        } catch (error) {
          logger.error(`验证第${rowNum} 行数据失败: `, error);
          errors.push(`第${rowNum} 行: ${error.message} `);
          errorCount++;
        }
      }

      const importUserId = getAuthenticatedUserId(req);
      let groupIndex = 0;

      // 处理每个分组的订单（按客户+合同编码分组，每组独立 SAVEPOINT 确保单组失败完整回滚）
      for (const [, orderData] of Object.entries(ordersByCustomer)) {
        groupIndex += 1;
        const savepointName = `sp_import_sales_order_${groupIndex}`;
        await connection.query(`SAVEPOINT ${savepointName}`);

        try {
          // 通过客户编码查找有效客户ID
          const [customers] = await connection.query(
            'SELECT id FROM customers WHERE code = ? AND deleted_at IS NULL',
            [orderData.customerCode]
          );

          if (customers.length === 0) {
            throw new Error(`找不到客户编码"${orderData.customerCode}"，请确认客户编码是否正确`);
          }

          // 先解析并严格校验该订单所有物料（严禁越权隐式自动新增物料主数据）
          const resolvedItems = [];
          for (const item of orderData.items) {
            let matchedMaterial = null;
            if (item.productCode) {
              const [materials] = await connection.query(
                'SELECT id, code, name, specs, category_id, unit_id, material_source_id FROM materials WHERE code = ? AND status = 1 AND deleted_at IS NULL',
                [item.productCode]
              );
              if (materials.length === 0) {
                throw new Error(
                  `第${item.rowNum}行产品编码"${item.productCode}"在物料主数据中不存在或已停用，请先维护物料档案`
                );
              }
              matchedMaterial = materials[0];
            } else if (item.productSpecs) {
              const [materials] = await connection.query(
                'SELECT id, code, name, specs, category_id, unit_id, material_source_id FROM materials WHERE specs = ? AND status = 1 AND deleted_at IS NULL',
                [item.productSpecs]
              );
              if (materials.length === 0) {
                throw new Error(
                  `第${item.rowNum}行产品规格"${item.productSpecs}"在物料主数据中不存在或已停用，请先维护物料档案`
                );
              }
              if (materials.length > 1) {
                throw new Error(
                  `第${item.rowNum}行产品规格"${item.productSpecs}"匹配到多个启用物料，请填写明确的产品编码`
                );
              }
              matchedMaterial = materials[0];
            }

            if (!matchedMaterial || !matchedMaterial.id) {
              throw new Error(`第${item.rowNum}行缺少有效的物料匹配信息`);
            }

            resolvedItems.push({
              ...item,
              materialId: matchedMaterial.id,
              productCodeForStorage: item.productCode || matchedMaterial.code || '',
              productSpecsForStorage: item.productSpecs || matchedMaterial.specs || '',
            });
          }

          // 计算订单总金额
          const totalAmount = require('../../../utils/money').sumMoney(
            resolvedItems.map((item) => item.amount)
          );

          // 生成订单编号
          const orderNo = await generateSalesOrderNo(connection);

          // 插入销售订单主记录
          const [orderResult] = await connection.query(
            `
            INSERT INTO sales_orders(
          order_no, customer_id, contract_code, delivery_date,
          total_amount, subtotal, tax_amount, tax_rate, status, remarks, created_by, created_at
        ) VALUES(?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, NOW())
          `,
            [
              orderNo,
              customers[0].id,
              orderData.contractCode,
              orderData.deliveryDate,
              totalAmount,
              totalAmount,
              'draft',
              orderData.remarks,
              importUserId,
            ]
          );

          const orderId = orderResult.insertId;

          // 插入订单明细
          for (const item of resolvedItems) {
            await connection.query(
              `
              INSERT INTO sales_order_items(
        order_id, material_id, quantity, unit_price, amount, remark, product_code, product_specs
      ) VALUES(?, ?, ?, ?, ?, ?, ?, ?)
            `,
              [
                orderId,
                item.materialId,
                item.quantity,
                item.unitPrice,
                item.amount,
                item.remark || '',
                item.productCodeForStorage,
                item.productSpecsForStorage,
              ]
            );
          }

          // 导入完成后进行物料完整性与库存预留检查
          logger.info(`🔍 导入订单后进行库存检查 - 订单ID: ${orderId}, 订单号: ${orderNo} `);

          const [orderItems] = await connection.execute(
            `SELECT
               soi.id,
               soi.order_id,
               soi.material_id,
               soi.quantity,
               soi.unit_price,
               soi.amount,
               soi.remark,
               soi.product_code,
               soi.product_specs,
               m.name as material_name,
               m.code as material_code,
               m.category_id,
               m.unit_id,
               m.material_source_id,
               ms.type as source_type
             FROM sales_order_items soi
             INNER JOIN materials m ON soi.material_id = m.id AND m.deleted_at IS NULL
             LEFT JOIN material_sources ms ON m.material_source_id = ms.id
             WHERE soi.order_id = ?`,
            [orderId]
          );

          if (orderItems.length === 0) {
            throw new Error(`订单 ${orderNo} 没有有效明细项`);
          }

          let hasIncompleteMaterial = false;
          for (const item of orderItems) {
            const isComplete =
              item.material_code && item.category_id && item.unit_id && item.material_source_id;
            if (!isComplete) {
              hasIncompleteMaterial = true;
              logger.warn(
                `⚠️  物料信息不完整: ${item.material_name} (编码: ${
                  item.material_code || '无'
                }, 分类:${item.category_id || '无'}, 单位:${item.unit_id || '无'}, 来源:${item.material_source_id || '无'})`
              );
            }
          }

          let finalStatus = 'draft';

          if (hasIncompleteMaterial) {
            finalStatus = 'draft';
            logger.warn(
              `⚠️  订单 ${orderNo} 包含物料信息不完整的明细，状态设置为: draft，请补充物料信息后再确认订单`
            );
            await connection.execute(
              'UPDATE sales_orders SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL',
              [finalStatus, orderId]
            );
          } else {
            // 统一通过 InventoryReservationService 原子预留锁库，仅在整单预留成功时置为 ready_to_ship
            const reservationResult = await InventoryReservationService.reserveInventoryForOrder(
              orderId,
              orderNo,
              orderItems,
              importUserId,
              connection
            );

            if (reservationResult.fullSuccess) {
              finalStatus = 'ready_to_ship';
              await connection.execute(
                `UPDATE sales_orders
                    SET status = ?,
                        is_locked = TRUE,
                        locked_at = NOW(),
                        locked_by = ?,
                        lock_reason = '导入订单自动预留库存',
                        updated_at = NOW()
                  WHERE id = ? AND deleted_at IS NULL`,
                [finalStatus, importUserId, orderId]
              );
            } else {
              const sourceTypeByMaterial = new Map(
                orderItems.map((row) => [Number(row.material_id), row.source_type || null])
              );
              const insufficientItems = (reservationResult.insufficientItems || []).map(
                (short) => ({
                  material_id: short.materialId,
                  material_name: short.materialName,
                  material_code: short.materialCode,
                  source_type: sourceTypeByMaterial.get(Number(short.materialId)) || null,
                  required: short.requiredQuantity,
                  available: short.availableStock,
                  shortage: short.shortage,
                })
              );

              try {
                await generateProductionAndPurchasePlans(
                  connection,
                  orderId,
                  insufficientItems,
                  getAuthenticatedUserInfo(req)
                );

                const hasInternal = insufficientItems.some(
                  (item) => item.source_type === 'internal'
                );
                const hasExternal = insufficientItems.some(
                  (item) => item.source_type === 'external'
                );

                if (hasInternal) {
                  finalStatus = 'in_production';
                } else if (hasExternal) {
                  finalStatus = 'in_procurement';
                }
              } catch (planError) {
                logger.error('自动生成生产计划/采购申请失败:', planError);
                finalStatus = 'shortage';
                warnings.push(`订单 ${orderNo} 已导入，但备货处理失败：${planError.message}`);
              }

              await connection.execute(
                'UPDATE sales_orders SET status = ?, updated_at = NOW() WHERE id = ? AND deleted_at IS NULL',
                [finalStatus, orderId]
              );
            }
          }

          logger.info(`✅ 订单 ${orderNo} 状态已设置为: ${finalStatus} `);
          await connection.query(`RELEASE SAVEPOINT ${savepointName}`);
          successCount += orderData.items.length;
        } catch (error) {
          try {
            await connection.query(`ROLLBACK TO SAVEPOINT ${savepointName}`);
            await connection.query(`RELEASE SAVEPOINT ${savepointName}`);
          } catch {
            // ignore savepoint cleanup failure
          }
          logger.error(
            `处理客户编码"${orderData.customerCode}"、合同编码"${orderData.contractCode}"的订单失败: `,
            error
          );
          // 标记该分组的所有行为错误
          orderData.items.forEach((item) => {
            errors.push(`第${item.rowNum} 行: ${error.message} `);
            errorCount++;
          });
        }
      }

      await connection.commit();

      return ResponseHandler.success(
        res,
        {
          successCount,
          errorCount,
          errors: errors.slice(0, 10), // 只返回前10个错误
          warnings,
        },
        `导入完成，成功${successCount} 条，失败${errorCount} 条`
      );
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  } catch (error) {
    logger.error('导入销售订单失败:', error);
    ResponseHandler.error(res, '导入销售订单失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 下载销售订单导入模板
 */

exports.downloadOrderTemplate = async (req, res) => {
  try {
    logger.info('收到销售订单导入模板下载请求');

    // 准备模板数据
    const templateData = [
      {
        客户编码: 'C001',
        合同编码: 'HT2025001',
        产品编码: 'PROD001',
        产品规格: '10*20*30mm',
        数量: 10,
        单价: 100,
        交货日期: '2025-09-15',
        订单金额: 1000,
        备注: '示例订单备注',
      },
      {
        客户编码: 'C001',
        合同编码: 'HT2025001',
        产品编码: '',
        产品规格: '不锈钢板材 厚度5mm',
        数量: 5,
        单价: 200,
        交货日期: '2025-09-15',
        订单金额: 1000,
        备注: '可以只填产品编码或产品规格',
      },
    ];

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('销售订单导入模板');

    worksheet.columns = [
      { header: '客户编码', key: '客户编码', width: 15 },
      { header: '合同编码', key: '合同编码', width: 15 },
      { header: '产品编码', key: '产品编码', width: 15 },
      { header: '产品规格', key: '产品规格', width: 25 },
      { header: '数量', key: '数量', width: 10 },
      { header: '单价', key: '单价', width: 12 },
      { header: '交货日期', key: '交货日期', width: 15 },
      { header: '订单金额', key: '订单金额', width: 15 },
      { header: '备注', key: '备注', width: 30 },
    ];
    worksheet.addRows(templateData);

    const excelBuffer = await workbook.xlsx.writeBuffer();

    // 设置响应头
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    );
    const filename = 'sales_order_import_template.xlsx';
    res.setHeader(
      'Content-Disposition',
      `attachment; filename = "${filename}"; filename *= UTF - 8''${encodeURIComponent('销售订单导入模板.xlsx')} `
    );

    logger.info('销售订单导入模板下载成功，文件大小:', excelBuffer.length);
    res.send(excelBuffer);
  } catch (error) {
    logger.error('下载销售订单导入模板失败:', error);
    ResponseHandler.error(res, '下载销售订单导入模板失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取装箱单统计信息
 */

exports.getOrderUnshippedItems = async (req, res) => {
  let connection;

  try {
    const { id } = req.params; // 订单ID

    connection = await getConnection();

    // 查询订单基本信息
    const [orderResults] = await connection.query(
      `
      SELECT so.*, c.name as customer_name, c.contact_person, c.contact_phone
      FROM sales_orders so
      LEFT JOIN customers c ON so.customer_id = c.id
      WHERE so.deleted_at IS NULL AND (so.id = ? OR so.order_no = ?)
    `,
      [id, id]
    );

    if (orderResults.length === 0) {
      return ResponseHandler.error(res, '订单不存在', 'NOT_FOUND', 404);
    }

    const order = orderResults[0];

    if (!(await canAccessSalesOrder(connection, req, order.id, { accessMode: 'read' }))) {
      return ResponseHandler.forbidden(res, 'No permission to access this sales order');
    }

    // 首先获取订单的所有物料项
    const [orderItems] = await connection.query(
      `
      SELECT
  MIN(soi.id) as order_item_id,
    soi.material_id,
    SUM(soi.quantity) as ordered_quantity,
    ROUND(SUM(soi.quantity * soi.unit_price) / NULLIF(SUM(soi.quantity), 0), 4) as unit_price,
    SUM(soi.amount) as amount,
    m.code as material_code,
    m.name as material_name,
    m.specs as specification,
    m.unit_id,
    u.name as unit_name
      FROM sales_order_items soi
      LEFT JOIN materials m ON soi.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      WHERE soi.order_id = ?
      GROUP BY soi.material_id, m.code, m.name, m.specs, m.unit_id, u.name
    ORDER BY m.code
      `,
      [order.id]
    );

    // 然后获取已发货数量（支持单订单和多订单出库，并扣减已完成销售退货数量）
    const [shippedItems] = await connection.query(
      `
  SELECT
    sobi.product_id as material_id,
    GREATEST(
      0,
      SUM(sobi.quantity) - COALESCE((
        SELECT SUM(sri.quantity)
          FROM sales_return_items sri
          INNER JOIN sales_returns sr ON sri.return_id = sr.id
         WHERE sr.order_id = ?
           AND sr.deleted_at IS NULL
           AND sr.status = 'completed'
           AND sri.product_id = sobi.product_id
      ), 0)
    ) as shipped_quantity
      FROM sales_outbound_items sobi
      INNER JOIN sales_outbound sob ON sobi.outbound_id = sob.id
      WHERE COALESCE(sobi.source_order_id, sob.order_id) = ?
    AND sob.deleted_at IS NULL
    AND sob.status IN('completed', 'processing')
      GROUP BY sobi.product_id
    `,
      [order.id, order.id]
    );

    // 创建已发货数量映射
    const shippedMap = {};
    shippedItems.forEach((item) => {
      shippedMap[item.material_id] = parseFloat(item.shipped_quantity) || 0;
    });

    // 筛选出未完全发货的物料
    const unshippedItems = orderItems
      .map((item) => {
        const orderedQty = parseFloat(item.ordered_quantity) || 0;
        const shippedQty = shippedMap[item.material_id] || 0;
        const remainingQty = orderedQty - shippedQty;

        let shippingStatus;
        if (shippedQty === 0) {
          shippingStatus = 'unshipped';
        } else if (shippedQty >= orderedQty) {
          shippingStatus = 'fully_shipped';
        } else {
          shippingStatus = 'partial_shipped';
        }

        return {
          id: item.order_item_id,
          material_id: item.material_id,
          material_code: item.material_code,
          material_name: item.material_name,
          specification: item.specification,
          unit_id: item.unit_id,
          unit_name: item.unit_name,
          ordered_quantity: orderedQty,
          shipped_quantity: shippedQty,
          remaining_quantity: remainingQty,
          quantity: remainingQty, // 默认出库数量为剩余数量
          unit_price: parseFloat(item.unit_price) || 0,
          amount: parseFloat(item.amount) || 0,
          shipping_status: shippingStatus,
        };
      })
      .filter((item) => item.shipping_status !== 'fully_shipped'); // 只返回未完全发货的物料

    // 组合结果
    const result = {
      ...order,
      items: unshippedItems,
      total_items: unshippedItems.length,
      unshipped_items_count: unshippedItems.filter((item) => item.shipping_status === 'unshipped')
        .length,
      partial_shipped_items_count: unshippedItems.filter(
        (item) => item.shipping_status === 'partial_shipped'
      ).length,
    };

    ResponseHandler.success(res, result, '操作成功');
  } catch (error) {
    logger.error('获取订单未发货物料失败:', error);
    ResponseHandler.error(res, '获取订单未发货物料失败', 'SERVER_ERROR', 500, error);
  } finally {
    if (connection) {
      connection.release();
    }
  }
};

// 获取客户所有订单的产品明细
