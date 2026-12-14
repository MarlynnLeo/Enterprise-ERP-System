/**
 * purchaseOrderController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { toLocalDateString } = require('../../../utils/dateUtils');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');

const db = require('../../../config/db');
const pool = db.pool;
const { softDelete } = require('../../../utils/softDelete');
const purchaseModel = require('../../../models/purchase');
const {
  PURCHASE_STATUS,
  isValidStatusTransition,
  getStatusLabel,
} = require('../../../constants/purchaseConstants');
const PurchaseOrderService = require('../../../services/PurchaseOrderService');
const PurchaseOrderStatusService = require('../../../services/business/PurchaseOrderStatusService');
const PurchaseReceiveInspectionService = require('../../../services/business/PurchaseReceiveInspectionService');
const PurchasePriceService = require('../../../services/business/PurchasePriceService');
const SupplierMetalRangePriceService = require('../../../services/business/SupplierMetalRangePriceService');
const DBManager = require('../../../utils/dbManager');
const { desensitizeDataForUser } = require('../../../utils/desensitizer');
const { buildWorkbenchRevision } = require('../../../utils/workbenchRevision');
const { calculateLines, normalizeTaxRate } = require('../../../utils/money');
const { resolveUnitPrice, normalizeItemsUnitPrice } = require('../../../utils/unitPriceFields');
const { parsePagination } = require('../../../utils/safePagination');
const { financeConfig } = require('../../../config/financeConfig');
const ScopeGuard = require('../../../authorization/ScopeGuard');
const { getAuthenticatedUserId } = require('../../../utils/authContext');
const {
  purchaseValidationError,
  normalizePurchaseDate,
  purchaseQuantity,
  assertPurchaseLines,
} = require('../../../utils/purchase/purchaseValidation');
const {
  purchaseOrderMap,
  purchaseOrderItemMap,
  purchaseRequisitionMap,
  toNumber,
} = require('../../../utils/purchase/purchaseFieldMap');
const {
  EFFECTIVE_DELIVERY_DATE_SQL,
  OVERDUE_ORDER_SQL,
  normalizePurchaseOrderQuery,
  purchaseOrderDeadlineStatisticsSql,
  purchaseOrderSummaryColumnsSql,
  mapPurchaseOrderSummary,
  purchaseOrderOverdueSummary,
} = require('../../../utils/purchase/purchaseOrderQuery');

async function canAccessPurchaseOrder(connection, req, id, options = {}) {
  return ScopeGuard.assertAccess(connection, req, 'purchase_order', id, options);
}

function forbiddenError(message) {
  const error = new Error(message);
  error.statusCode = 403;
  error.code = 'FORBIDDEN';
  return error;
}

const getArrivalIdempotencyKey = (req) =>
  req.headers?.['x-idempotency-key'] ??
  req.headers?.['idempotency-key'] ??
  req.body?.idempotencyKey ??
  req.body?.idempotency_key;

function hasProvidedUnitPrice(item) {
  const keys = ['price', 'unit_price', 'unitPrice'];
  return keys.some((key) => item[key] !== null && item[key] !== undefined && item[key] !== '');
}

function assertPurchaseItemPrices(items = []) {
  assertPurchaseLines(items, '采购订单');
  const invalidRows = items
    .map((item, index) => ({ item, index }))
    .filter(({ item }) => {
      // 统一从 price / unit_price / unitPrice 解析
      if (!hasProvidedUnitPrice(item)) return true;
      const price = resolveUnitPrice(item, { fallback: Number.NaN });
      return !Number.isFinite(price) || price <= 0;
    })
    .map(({ index }) => index + 1);

  if (invalidRows.length > 0) {
    const error = new Error(`第 ${invalidRows.join(', ')} 行采购单价缺失或无效，请先维护采购价格`);
    error.statusCode = 400;
    throw error;
  }
  items.forEach((item, index) =>
    purchaseQuantity(resolveUnitPrice(item), `第${index + 1}行采购单价`)
  );
}

async function assertOrderPricedForSubmission(connection, orderId) {
  const [orderItems] = await connection.query(
    'SELECT id, material_id, quantity, price FROM purchase_order_items WHERE order_id = ? ORDER BY id FOR SHARE',
    [orderId]
  );
  if (!orderItems.length) {
    throw purchaseValidationError('提交审批前请至少添加一条采购明细并填写金额');
  }
  try {
    assertPurchaseItemPrices(orderItems);
  } catch (error) {
    if (error.statusCode === 400) {
      throw purchaseValidationError(
        `提交审批前请先编辑订单并填写采购单价和金额（${error.message}）`
      );
    }
    throw error;
  }
}

// 获取采购订单列表
const getOrders = async (req, res) => {
  try {
    const deadlineQuery = normalizePurchaseOrderQuery(req.query);
    const {
      page = 1,
      pageSize,
      limit,
      orderNo,
      contractCode,
      keyword: rawKeyword,
      search,
      supplierId,
      startDate,
      endDate,
      status,
    } = req.query;
    const keyword = rawKeyword || search;
    const pagination = parsePagination(page, pageSize ?? limit ?? 10, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_order', {
      tableAlias: 'o',
      ownerAlias: 'purchase_order_owner_scope',
      accessMode: 'read',
    });

    let query = `
      FROM purchase_orders o
      LEFT JOIN suppliers s ON o.supplier_id = s.id
      ${scopeClause.join}
      ${deadlineQuery.extended ? 'CROSS JOIN (SELECT ? AS as_of_date) purchase_order_query' : ''}
      WHERE o.deleted_at IS NULL
    `;

    const queryParams = deadlineQuery.extended ? [deadlineQuery.asOfDate] : [];

    // 支持keyword参数同时搜索物料编码、物料名称、物料规格、订单号、合同编码与供应商
    if (keyword) {
      query += ` AND (
        o.order_no LIKE ?
        OR o.contract_code LIKE ?
        OR s.name LIKE ?
        OR EXISTS (
          SELECT 1 FROM purchase_order_items poi
          LEFT JOIN materials m ON poi.material_id = m.id
          WHERE poi.order_id = o.id
            AND (
              m.code LIKE ?
              OR m.name LIKE ?
              OR m.specs LIKE ?
              OR poi.material_code LIKE ?
              OR poi.material_name LIKE ?
              OR poi.specification LIKE ?
            )
        )
      )`;
      queryParams.push(
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`,
        `%${keyword}%`
      );
    } else {
      // 兼容旧的独立参数
      if (orderNo) {
        query += ' AND o.order_no LIKE ?';
        queryParams.push(`%${orderNo}%`);
      }

      if (contractCode) {
        query += ' AND o.contract_code LIKE ?';
        queryParams.push(`%${contractCode}%`);
      }
    }

    // 注意: operator 字段在 purchase_orders 表中不存在，已移除相关过滤
    if (supplierId) {
      query += ' AND o.supplier_id = ?';
      queryParams.push(supplierId);
    }

    if (startDate) {
      query += ' AND o.order_date >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      query += ' AND o.order_date <= ?';
      queryParams.push(endDate);
    }

    if (status) {
      query += ' AND o.status = ?';
      queryParams.push(status);
    }

    query += scopeClause.where;
    queryParams.push(...scopeClause.params);

    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const actualPageSize = pagination.limit;
    const actualOffset = pagination.offset;
    const filteredQuery = deadlineQuery.overdue ? `${query} AND ${OVERDUE_ORDER_SQL}` : query;
    const columns = deadlineQuery.summary
      ? purchaseOrderSummaryColumnsSql()
      : `o.*, s.name AS supplier_name, s.code AS supplier_code,
        s.contact_person AS supplier_contact_person, s.contact_phone AS supplier_contact_phone,
        NULL AS operator_name${deadlineQuery.extended ? `, ${EFFECTIVE_DELIVERY_DATE_SQL} AS effective_delivery_date` : ''}`;
    const orderBy = deadlineQuery.overdue
      ? `${EFFECTIVE_DELIVERY_DATE_SQL} ASC, o.id DESC`
      : 'o.created_at DESC, o.id DESC';

    const includeLegacyNg = [keyword, orderNo].some((v) =>
      /^NG-/i.test(String(v || '').trim())
    );
    const nonLegacyPoCond = includeLegacyNg
      ? '1 = 1'
      : "(o.order_no IS NULL OR o.order_no NOT LIKE 'NG-%')";

    const [[statisticsRows], [rows]] = await Promise.all([
      pool.query(
        deadlineQuery.extended
          ? purchaseOrderDeadlineStatisticsSql(query, { ...deadlineQuery, includeLegacyNg })
          : `SELECT COUNT(*) AS matchedTableTotal,
          COALESCE(SUM(CASE WHEN ${nonLegacyPoCond} THEN 1 ELSE 0 END), 0) AS total,
          COALESCE(SUM(CASE WHEN (${nonLegacyPoCond}) AND o.status <> 'cancelled' THEN o.total_amount ELSE 0 END), 0) AS totalAmount,
          COALESCE(SUM(CASE WHEN (${nonLegacyPoCond}) AND o.status = 'pending' THEN 1 ELSE 0 END), 0) AS pendingCount,
          COALESCE(SUM(CASE WHEN (${nonLegacyPoCond}) AND o.status = 'approved' THEN 1 ELSE 0 END), 0) AS approvedCount,
          COALESCE(SUM(CASE WHEN (${nonLegacyPoCond}) AND o.status = 'completed' THEN 1 ELSE 0 END), 0) AS completedCount
         ${query}`,
        queryParams
      ),
      pool.query(
        `SELECT ${columns} ${filteredQuery}
         ORDER BY ${orderBy} LIMIT ${actualPageSize} OFFSET ${actualOffset}`,
        queryParams
      ),
    ]);
    const rawStats = Object.fromEntries(
      Object.entries(statisticsRows[0]).map(([key, value]) => [key, Number(value)])
    );
    const matchedTableTotal = deadlineQuery.overdue
      ? rawStats.total
      : (rawStats.matchedTableTotal ?? rawStats.total);
    delete rawStats.matchedTableTotal;
    const statistics = rawStats;
    const overdueSummary = deadlineQuery.extended
      ? purchaseOrderOverdueSummary(statistics, deadlineQuery)
      : null;
    if (overdueSummary)
      statistics.unknownFulfillmentOverdueCount = overdueSummary.unknownFulfillmentOverdueCount;

    const items = [];
    if (!deadlineQuery.summary && rows.length > 0) {
      const orderIds = rows.map((row) => row.id);
      if (orderIds.length > 0) {
        const placeholders = orderIds.map(() => '?').join(',');
        const itemsQuery = `
          SELECT poi.*,
                 COALESCE(u1.name, u2.name) as unit_name,
                 COALESCE(poi.unit_id, m.unit_id) as effective_unit_id,
                 COALESCE(poi.received_quantity, 0) as received_quantity,
                 COALESCE(poi.warehoused_quantity, 0) as warehoused_quantity,
                 CASE
                   WHEN poi.quantity > 0 THEN ROUND((COALESCE(poi.received_quantity, 0) / poi.quantity) * 100, 2)
                   ELSE 0
                 END as received_percentage,
                 CASE
                   WHEN poi.quantity > 0 THEN ROUND((COALESCE(poi.warehoused_quantity, 0) / poi.quantity) * 100, 2)
                   ELSE 0
                 END as warehoused_percentage
          FROM purchase_order_items poi
          LEFT JOIN units u1 ON poi.unit_id = u1.id
          LEFT JOIN materials m ON poi.material_id = m.id
          LEFT JOIN units u2 ON m.unit_id = u2.id
          WHERE poi.order_id IN (${placeholders})
          ORDER BY poi.id
        `;
        const [itemRows] = await pool.query(itemsQuery, orderIds);
        items.push(...itemRows);
      }
    }

    // 整合订单及其物料 → 统一 camel API
    const orders = rows.map((row) => {
      if (deadlineQuery.summary) return mapPurchaseOrderSummary(row, deadlineQuery);
      const orderItems = normalizeItemsUnitPrice(items.filter((item) => item.order_id === row.id));
      const api = purchaseOrderMap.toApi({
        ...row,
        ...(deadlineQuery.extended ? { expected_delivery_date: row.effective_delivery_date } : {}),
        items: orderItems,
      });
      // 明细再走 item map，保证 unitPrice
      api.items = (orderItems || []).map((it) => purchaseOrderItemMap.toApi(it));
      return api;
    });

    const totalCount = matchedTableTotal;
    await desensitizeDataForUser(orders, req.user, 'view', req.userPermissions);
    await desensitizeDataForUser(statistics, req.user, 'view', req.userPermissions);

    return ResponseHandler.paginated(
      res,
      orders,
      totalCount,
      pagination.page,
      pagination.pageSize,
      undefined,
      {
        ...(deadlineQuery.summary ? {} : { items: orders }),
        statistics,
        ...(overdueSummary ? { overdueSummary } : {}),
      }
    );
  } catch (error) {
    logger.error('获取采购订单列表失败:', error);
    return error.statusCode === 400
      ? ResponseHandler.error(res, error.message, error.code || 'VALIDATION_ERROR', 400, error)
      : ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 获取采购订单详情
const getOrder = async (req, res) => {
  try {
    const { id } = req.params;

    const isNumericId = /^\d+$/.test(id);
    let orderId;

    if (isNumericId) {
      // 如果是纯数字，直接使用ID
      orderId = parseInt(id);
    } else {
      // 如果不是纯数字，按订单号查询获取ID
      const query = 'SELECT id FROM purchase_orders WHERE order_no = ? AND deleted_at IS NULL';
      const [rows] = await pool.query(query, [id]);

      if (rows.length === 0) {
        return ResponseHandler.notFound(res, '采购订单不存在或已被删除');
      }

      orderId = rows[0].id;
    }

    if (!(await canAccessPurchaseOrder(pool, req, orderId, { accessMode: 'read' }))) {
      return ResponseHandler.forbidden(res, '您没有权限访问该采购订单');
    }

    const order = await getOrderById(orderId);

    if (!order) {
      return ResponseHandler.notFound(res, '采购订单不存在或已被删除');
    }

    await desensitizeDataForUser(order, req.user, 'view', req.userPermissions);
    return ResponseHandler.success(res, order);
  } catch (error) {
    logger.error('获取采购订单详情失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 创建采购订单
const createOrder = async (req, res) => {
  try {
    const bodyIn = mapKeysToSnake(req.body || {});
    if (bodyIn.status && bodyIn.status !== 'draft')
      throw purchaseValidationError('新建采购订单必须从草稿开始，请保存后提交审批');
    bodyIn.order_date = normalizePurchaseDate(bodyIn.order_date, '采购日期');
    bodyIn.expected_delivery_date = normalizePurchaseDate(
      bodyIn.expected_delivery_date,
      '预计交货日期',
      { optional: true }
    );
    const {
      order_date: orderDate,
      supplier_id: supplierId,
      expected_delivery_date: expectedDeliveryDate,
      contact_person: contactPerson,
      contact_phone: contactPhone,
      remarks,
      total_amount: _totalAmount,
      requisition_id: requisitionId,
      contract_code: contractCode,
      tax_rate: bodyTaxRate,
      items,
    } = bodyIn;
    const createdBy = getAuthenticatedUserId(req);

    const createdOrder = await DBManager.executeTransaction(async (connection) => {
      const supplierName = await PurchaseOrderService.validateSupplier(connection, supplierId);
      assertPurchaseItemPrices(items);
      const requisition = await PurchaseOrderService.validateRequisitionAllocation(
        connection,
        requisitionId,
        items
      );

      // Finance postings lock material rows before numbering. Acquire the same
      // locks first so an order's foreign-key check cannot deadlock with GL numbering.
      const materialIds = [...new Set(items.map((item) => Number(item.material_id)))].sort(
        (a, b) => a - b
      );
      await connection.query('SELECT id FROM materials WHERE id IN (?) ORDER BY id FOR SHARE', [
        materialIds,
      ]);

      // 生成订单号（传入连接确保事务一致性）
      const orderNo = await purchaseModel.generateOrderNo(connection);

      assertPurchaseItemPrices(items || []);
      const orderAmounts = calculateLines(items || [], {
        defaultTaxRate:
          bodyTaxRate !== undefined ? bodyTaxRate : financeConfig.get('tax.defaultVATRate', 0.13),
      });
      const taxRate = normalizeTaxRate(
        bodyTaxRate !== undefined ? bodyTaxRate : orderAmounts.taxRate,
        financeConfig.get('tax.defaultVATRate', 0.13)
      );
      const subtotal = orderAmounts.subtotal;
      const taxAmount = orderAmounts.taxAmount;
      const calculatedTotalAmount = orderAmounts.totalAmount;
      const metalSnapshot = await resolveOrderMetalSnapshot(
        connection,
        { ...bodyIn, order_date: orderDate },
        orderAmounts.items || items || []
      );

      const insertQuery = `
        INSERT INTO purchase_orders (
          order_no, order_date, supplier_id, supplier_name, contract_code,
          metal_symbol, metal_price, metal_price_source, metal_price_date, metal_price_scheme_id,
          expected_delivery_date, contact_person, contact_phone,
          total_amount, tax_rate, tax_amount, subtotal, remarks, status, requisition_id, requisition_number, created_by
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;
      const [result] = await connection.query(insertQuery, [
        orderNo,
        orderDate,
        supplierId,
        supplierName,
        contractCode || null,
        metalSnapshot.metal_symbol,
        metalSnapshot.metal_price,
        metalSnapshot.metal_price_source,
        metalSnapshot.metal_price_date,
        metalSnapshot.metal_price_scheme_id,
        expectedDeliveryDate && expectedDeliveryDate !== '-' ? expectedDeliveryDate : null,
        contactPerson,
        contactPhone,
        calculatedTotalAmount,
        taxRate,
        taxAmount,
        subtotal,
        remarks !== undefined ? remarks : bodyIn.notes !== undefined ? bodyIn.notes : null,
        'draft',
        requisitionId || null,
        requisition?.requisition_number || null,
        createdBy,
      ]);

      const orderId = result.insertId;

      // 插入订单物料项目
      await PurchaseOrderService.insertOrderItems(connection, orderId, orderAmounts.items);

      if (requisitionId) {
        await PurchaseOrderService.syncRequisitionStatusFromOrders(connection, requisitionId);
      }

      return orderId;
    });

    const orderDetails = await getOrderById(createdOrder);
    await desensitizeDataForUser(orderDetails, req.user, 'view', req.userPermissions);

    ResponseHandler.success(res, orderDetails, '创建成功', 201);
  } catch (error) {
    logger.error('创建采购订单失败:', error);
    return ResponseHandler.error(
      res,
      error.message || '操作失败',
      'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// 更新采购订单
const updateOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const rawBody = req.body || {};
    const expectedRevision = Object.hasOwn(rawBody, 'workbenchRevision')
      ? rawBody.workbenchRevision
      : Object.hasOwn(rawBody, 'workbench_revision')
        ? rawBody.workbench_revision
        : undefined;
    const bodyIn = mapKeysToSnake(rawBody);
    bodyIn.order_date = normalizePurchaseDate(bodyIn.order_date, '采购日期');
    bodyIn.expected_delivery_date = normalizePurchaseDate(
      bodyIn.expected_delivery_date,
      '预计交货日期',
      { optional: true }
    );
    const {
      order_date: orderDate,
      supplier_id: supplierId,
      expected_delivery_date: expectedDeliveryDate,
      contact_person: contactPerson,
      contact_phone: contactPhone,
      remarks,
      total_amount: _totalAmount,
      requisition_id: requisitionId,
      contract_code: contractCode,
      tax_rate: bodyTaxRate,
      items,
    } = bodyIn;

    const updatedOrder = await DBManager.executeTransaction(async (connection) => {
      if (!(await canAccessPurchaseOrder(connection, req, id))) {
        throw forbiddenError('您没有权限修改该采购订单');
      }
      const currentOrder =
        expectedRevision === undefined
          ? await PurchaseOrderService.validateOrderEditable(connection, id)
          : await PurchaseOrderService.validateOrderEditable(connection, id, expectedRevision);
      const previousRequisitionId = currentOrder.requisition_id;
      const supplierName = await PurchaseOrderService.validateSupplier(connection, supplierId);
      assertPurchaseItemPrices(items || []);
      if (requisitionId && Number(requisitionId) === Number(previousRequisitionId)) {
        await PurchaseOrderService.syncRequisitionQuantitiesForOrderEdit(
          connection,
          requisitionId,
          Number(id),
          items
        );
      }
      const requisition = await PurchaseOrderService.validateRequisitionAllocation(
        connection,
        requisitionId,
        items,
        Number(id)
      );
      const orderAmounts = calculateLines(items || [], {
        defaultTaxRate:
          bodyTaxRate !== undefined ? bodyTaxRate : financeConfig.get('tax.defaultVATRate', 0.13),
      });
      const taxRate = normalizeTaxRate(
        bodyTaxRate !== undefined ? bodyTaxRate : orderAmounts.taxRate,
        financeConfig.get('tax.defaultVATRate', 0.13)
      );
      const metalSnapshot = await resolveOrderMetalSnapshot(
        connection,
        { ...bodyIn, order_date: orderDate },
        orderAmounts.items || items || []
      );

      // 更新采购订单基本信息
      const updateQuery = `
        UPDATE purchase_orders
        SET order_date = ?, supplier_id = ?, supplier_name = ?, contract_code = ?,
            metal_symbol = ?, metal_price = ?, metal_price_source = ?, metal_price_date = ?, metal_price_scheme_id = ?,
            expected_delivery_date = ?, contact_person = ?, contact_phone = ?,
            total_amount = ?, tax_rate = ?, tax_amount = ?, subtotal = ?, remarks = ?, updated_at = CURRENT_TIMESTAMP,
            requisition_id = ?, requisition_number = ?
        WHERE id = ? AND deleted_at IS NULL
      `;
      await connection.query(updateQuery, [
        orderDate,
        supplierId,
        supplierName,
        contractCode || null,
        metalSnapshot.metal_symbol,
        metalSnapshot.metal_price,
        metalSnapshot.metal_price_source,
        metalSnapshot.metal_price_date,
        metalSnapshot.metal_price_scheme_id,
        expectedDeliveryDate && expectedDeliveryDate !== '-' ? expectedDeliveryDate : null,
        contactPerson,
        contactPhone,
        orderAmounts.totalAmount,
        taxRate,
        orderAmounts.taxAmount,
        orderAmounts.subtotal,
        remarks !== undefined ? remarks : bodyIn.notes !== undefined ? bodyIn.notes : null,
        requisitionId || null,
        requisition?.requisition_number || null,
        id,
      ]);

      // 删除原有物料项目
      await connection.query('DELETE FROM purchase_order_items WHERE order_id = ?', [id]);

      // 插入新的物料项目
      await PurchaseOrderService.insertOrderItems(connection, id, orderAmounts.items);

      const affectedRequisitionIds = [
        ...new Set(
          [previousRequisitionId, requisitionId]
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value) && value > 0)
        ),
      ];
      for (const affectedRequisitionId of affectedRequisitionIds) {
        await PurchaseOrderService.syncRequisitionStatusFromOrders(
          connection,
          affectedRequisitionId
        );
      }

      return id;
    });

    // 获取更新后的订单信息
    const orderDetails = await getOrderById(updatedOrder);
    await desensitizeDataForUser(orderDetails, req.user, 'view', req.userPermissions);

    return ResponseHandler.success(res, orderDetails);
  } catch (error) {
    logger.error('更新采购订单失败:', error);
    return ResponseHandler.error(
      res,
      error.message || '操作失败',
      error.code === 'WORKBENCH_EDIT_CONFLICT' ? error.code : 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  }
};

// 删除采购订单
const deleteOrder = async (req, res) => {
  try {
    const { id } = req.params;

    if (!(await canAccessPurchaseOrder(pool, req, id))) {
      return ResponseHandler.forbidden(res, '您没有权限删除该采购订单');
    }

    await DBManager.executeTransaction(async (connection) => {
      const [orders] = await connection.query(
        'SELECT id, status, requisition_id FROM purchase_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (orders.length === 0) {
        throw new Error('采购订单不存在或已被删除');
      }
      if (!(await canAccessPurchaseOrder(connection, req, id))) {
        throw forbiddenError('您没有权限删除该采购订单');
      }
      if (!['draft', 'rejected', 'cancelled'].includes(orders[0].status)) {
        const err = new Error('当前采购订单状态不允许删除');
        err.statusCode = 400;
        throw err;
      }

      // 软删除替代硬删除 (物料项目FK仍在，但主表不再物理删除)
      await softDelete(connection, 'purchase_orders', 'id', id);
      if (orders[0].requisition_id) {
        await PurchaseOrderService.syncRequisitionStatusFromOrders(
          connection,
          orders[0].requisition_id
        );
      }
    });

    return ResponseHandler.success(res, null, '采购订单删除成功');
  } catch (error) {
    logger.error('删除采购订单失败:', error);
    const statusCode =
      error.statusCode || (error.message === '采购订单不存在或已被删除' ? 404 : 500);
    const errorCode = error.code || (statusCode === 404 ? 'NOT_FOUND' : 'OPERATION_ERROR');
    const message = statusCode < 500 ? error.message : '操作失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  }
};

const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;

    // 从请求体中获取状态 - 支持多种格式
    let newStatus;
    if (req.body.newStatus) {
      newStatus = req.body.newStatus;
    } else if (req.body.status) {
      newStatus = req.body.status;
    } else if (typeof req.body === 'string') {
      newStatus = req.body;
    } else {
      return ResponseHandler.error(res, '状态参数格式无效', 'VALIDATION_ERROR', 400);
    }

    const validStatuses = Object.values(PURCHASE_STATUS);
    if (!validStatuses.includes(newStatus)) {
      return ResponseHandler.error(res, '状态参数无效', 'VALIDATION_ERROR', 400);
    }

    if (!(await canAccessPurchaseOrder(pool, req, id))) {
      return ResponseHandler.forbidden(res, '您没有权限修改该采购订单');
    }

    const updatedOrder = await DBManager.executeTransaction(async (connection) => {
      const [checkRows] = await connection.query(
        'SELECT id, order_no, order_date, supplier_id, supplier_name, contract_code, expected_delivery_date, contact_person, contact_phone, total_amount, remarks, status, completion_percentage, created_at, updated_at, requisition_id, requisition_number, tax_rate, tax_amount, subtotal, deleted_at FROM purchase_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
        [id]
      );

      if (checkRows.length === 0) {
        throw new Error('采购订单不存在或已被删除');
      }

      if (!(await canAccessPurchaseOrder(connection, req, id))) {
        throw forbiddenError('您没有权限修改该采购订单');
      }

      const currentOrder = checkRows[0];
      const currentStatus = currentOrder.status;

      // approved 状态保留给工作流回调专用，前端不可直接设置
      if (newStatus === 'approved') {
        throw purchaseValidationError(
          'approved 状态仅限工作流回调设置，请在订单列表中审批待审节点'
        );
      }

      // 如果状态没有变化，直接返回（允许保持相同状态）
      if (currentStatus === newStatus) {
        if (newStatus === PURCHASE_STATUS.COMPLETED) {
          const normalizedStatus = await PurchaseOrderStatusService.updateOrderStatus(
            id,
            connection
          );
          if (normalizedStatus?.status !== PURCHASE_STATUS.COMPLETED) {
            throw purchaseValidationError(
              `采购订单尚未全部入库，不能设置为已完成。订单数量=${normalizedStatus?.totalQuantity || 0}, 已入库=${normalizedStatus?.totalWarehoused || 0}`
            );
          }
        }
        logger.info(`订单状态保持不变: ${currentStatus}`);
        return id;
      }

      if (!isValidStatusTransition(currentStatus, newStatus)) {
        throw purchaseValidationError(
          `无效的状态变更：${getStatusLabel(currentStatus)} -> ${getStatusLabel(newStatus)}`
        );
      }

      // 已有收货/入库数量时禁止取消（须先退货清零）
      if (newStatus === PURCHASE_STATUS.CANCELLED || newStatus === 'cancelled') {
        await PurchaseOrderService.assertOrderCanCancel(connection, id);
      }

      // 提交审批前必须已设置供应商，否则审批通过后无法到货
      if (newStatus === 'pending' && !currentOrder.supplier_id) {
        throw new Error('提交审批前请先设置供应商');
      }

      // 提交审批前必须维护有效的明细采购单价与金额，防止 0 金额订单流转至入库环节受阻
      if (newStatus === 'pending') {
        await assertOrderPricedForSubmission(connection, id);
      }

      // 提交审批时尝试发起工作流
      let finalStatus = newStatus;
      if (newStatus === 'pending') {
        const WorkflowService = require('../../../services/business/WorkflowService');
        const userId = req.user?.userId || req.user?.id;
        await connection.query(
          "UPDATE purchase_orders SET status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
          [id]
        );
        const wfResult = await WorkflowService.tryStartWorkflow(
          'purchase_order',
          id,
          currentOrder.order_no,
          `采购订单 ${currentOrder.order_no} 审批`,
          userId,
          connection
        );
        if (wfResult.auto_approved) {
          finalStatus = 'approved';
        }
      }

      if (finalStatus === PURCHASE_STATUS.COMPLETED) {
        await PurchaseOrderStatusService.assertOrderCanComplete(id, connection);
      }

      const updateQuery = `
        UPDATE purchase_orders
        SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NULL
      `;
      await connection.query(updateQuery, [finalStatus, id]);

      if (finalStatus === PURCHASE_STATUS.COMPLETED) {
        await PurchaseOrderStatusService.updateOrderStatus(id, connection);
      }

      if (currentOrder.requisition_id) {
        await PurchaseOrderService.syncRequisitionStatusFromOrders(
          connection,
          currentOrder.requisition_id
        );
      }

      return id;
    });

    // 获取更新后的订单
    const orderDetails = await getOrderById(updatedOrder);

    return ResponseHandler.success(res, orderDetails);
  } catch (error) {
    logger.error('更新采购订单状态失败', error);
    const businessErrorMessages = [
      '采购订单不存在或已被删除',
      'approved status',
      '状态参数无效',
      'purchase order is not fully warehoused',
      '提交审批前请先设置供应商',
      '无效的状态变更',
    ];
    const isBusinessError =
      error.statusCode >= 400 && error.statusCode < 500
        ? true
        : businessErrorMessages.some((message) => error.message?.startsWith(message));
    const statusCode =
      error.statusCode ||
      (error.message === '采购订单不存在或已被删除' ? 404 : isBusinessError ? 400 : 500);
    const errorCode =
      statusCode === 404
        ? 'NOT_FOUND'
        : statusCode === 400
          ? 'VALIDATION_ERROR'
          : 'OPERATION_ERROR';
    const message = isBusinessError ? error.message : '操作失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  }
};

const batchUpdateOrderStatus = async (req, res) => {
  try {
    const body = mapKeysToSnake(req.body || {});
    const orderIds = Array.isArray(body.order_ids)
      ? body.order_ids.map((id) => parseInt(id, 10)).filter(Boolean)
      : Array.isArray(req.body?.orderIds)
        ? req.body.orderIds.map((id) => parseInt(id, 10)).filter(Boolean)
        : [];
    const newStatus = body.status || req.body?.newStatus || req.body?.status;
    const uniqueIds = [...new Set(orderIds)];

    if (uniqueIds.length === 0) {
      return ResponseHandler.error(res, '请选择采购订单', 'VALIDATION_ERROR', 400);
    }
    if (uniqueIds.length > 100) {
      return ResponseHandler.error(
        res,
        'too many purchase orders in one batch',
        'VALIDATION_ERROR',
        400
      );
    }

    const validStatuses = Object.values(PURCHASE_STATUS);
    if (!validStatuses.includes(newStatus) || newStatus === 'approved') {
      return ResponseHandler.error(res, '状态参数无效', 'VALIDATION_ERROR', 400);
    }

    const result = await DBManager.executeTransaction(async (connection) => {
      const [orders] = await connection.query(
        'SELECT id, order_no, status, requisition_id, supplier_id FROM purchase_orders WHERE id IN (?) AND deleted_at IS NULL FOR UPDATE',
        [uniqueIds]
      );
      const orderMap = new Map(orders.map((order) => [Number(order.id), order]));
      const successes = [];
      const failures = [];
      const updatesByStatus = {};

      for (const id of uniqueIds) {
        const order = orderMap.get(id);
        if (!order) {
          failures.push({ id, message: '采购订单不存在或已被删除' });
          continue;
        }

        if (!(await canAccessPurchaseOrder(connection, req, id))) {
          failures.push({
            id,
            order_no: order.order_no,
            message: '您没有权限修改该采购订单',
          });
          continue;
        }

        if (order.status === newStatus) {
          if (newStatus === PURCHASE_STATUS.COMPLETED) {
            try {
              await PurchaseOrderStatusService.assertOrderCanComplete(id, connection);
            } catch (completionError) {
              failures.push({ id, order_no: order.order_no, message: completionError.message });
              continue;
            }
          }
          successes.push({ id, order_no: order.order_no, status: order.status });
          continue;
        }

        if (!isValidStatusTransition(order.status, newStatus)) {
          failures.push({
            id,
            order_no: order.order_no,
            message: `无效的状态变更：${getStatusLabel(order.status)} -> ${getStatusLabel(newStatus)}`,
          });
          continue;
        }

        if (newStatus === 'pending' && !order.supplier_id) {
          failures.push({
            id,
            order_no: order.order_no,
            message: '提交审批前请先设置供应商',
          });
          continue;
        }

        if (newStatus === 'pending') {
          try {
            await assertOrderPricedForSubmission(connection, id);
          } catch (pricingError) {
            if (!pricingError.statusCode || pricingError.statusCode >= 500) throw pricingError;
            failures.push({ id, order_no: order.order_no, message: pricingError.message });
            continue;
          }
        }

        if (newStatus === 'cancelled') {
          try {
            await PurchaseOrderService.assertOrderCanCancel(connection, id);
          } catch (error) {
            if (!error.statusCode || error.statusCode >= 500) throw error;
            failures.push({ id, order_no: order.order_no, message: error.message });
            continue;
          }
        }

        let finalStatus = newStatus;
        if (newStatus === 'pending') {
          const WorkflowService = require('../../../services/business/WorkflowService');
          const userId = req.user?.userId || req.user?.id;
          await connection.query(
            "UPDATE purchase_orders SET status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
            [id]
          );
          const wfResult = await WorkflowService.tryStartWorkflow(
            'purchase_order',
            id,
            order.order_no,
            `采购订单 ${order.order_no} 审批`,
            userId,
            connection
          );
          if (wfResult.auto_approved) {
            finalStatus = 'approved';
          }
        }

        if (finalStatus === PURCHASE_STATUS.COMPLETED) {
          try {
            await PurchaseOrderStatusService.assertOrderCanComplete(id, connection);
          } catch (completionError) {
            failures.push({ id, order_no: order.order_no, message: completionError.message });
            continue;
          }
        }

        if (!updatesByStatus[finalStatus]) {
          updatesByStatus[finalStatus] = [];
        }
        updatesByStatus[finalStatus].push(id);
        successes.push({ id, order_no: order.order_no, status: finalStatus });
      }

      for (const [status, ids] of Object.entries(updatesByStatus)) {
        await connection.query(
          'UPDATE purchase_orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id IN (?) AND deleted_at IS NULL',
          [status, ids]
        );
        if (status === PURCHASE_STATUS.COMPLETED) {
          for (const orderId of ids) {
            await PurchaseOrderStatusService.updateOrderStatus(orderId, connection);
          }
        }
      }

      const affectedRequisitionIds = [
        ...new Set(
          successes
            .map((success) => orderMap.get(Number(success.id))?.requisition_id)
            .map((value) => Number(value))
            .filter((value) => Number.isInteger(value) && value > 0)
        ),
      ];
      for (const requisitionId of affectedRequisitionIds) {
        await PurchaseOrderService.syncRequisitionStatusFromOrders(connection, requisitionId);
      }

      return { successes, failures };
    });

    return ResponseHandler.success(res, {
      successCount: result.successes.length,
      failCount: result.failures.length,
      successes: result.successes,
      failures: result.failures,
    });
  } catch (error) {
    logger.error('批量更新采购订单状态失败', error);
    return ResponseHandler.error(
      res,
      '批量更新采购订单状态失败，请稍后重试',
      'OPERATION_ERROR',
      500,
      error
    );
  }
};

// 获取采购统计数据
const getStatistics = async (req, res) => {
  try {
    const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_order', {
      tableAlias: 'po',
      ownerAlias: 'purchase_order_stats_scope',
      accessMode: 'read',
    });
    const dateRange = buildDateRangeSql('po.order_date', req.query?.startDate, req.query?.endDate);
    // 获取订单数量统计
    const ordersCountQuery = `
      SELECT
        COUNT(*) as total_orders,
        COUNT(CASE WHEN po.status = '${PURCHASE_STATUS.DRAFT}' THEN 1 END) as draft_orders,
        COUNT(CASE WHEN po.status = '${PURCHASE_STATUS.PENDING}' THEN 1 END) as pending_orders,
        COUNT(CASE WHEN po.status = '${PURCHASE_STATUS.APPROVED}' THEN 1 END) as approved_orders,
        COUNT(CASE WHEN po.status = '${PURCHASE_STATUS.COMPLETED}' THEN 1 END) as completed_orders,
        COUNT(CASE WHEN po.status = '${PURCHASE_STATUS.CANCELLED}' THEN 1 END) as cancelled_orders
      FROM purchase_orders po
      ${scopeClause.join}
      WHERE po.deleted_at IS NULL
        AND (po.order_no IS NULL OR po.order_no NOT LIKE 'NG-%')${scopeClause.where}${dateRange.sql}
    `;
    const [countRows] = await pool.query(ordersCountQuery, [
      ...scopeClause.params,
      ...dateRange.params,
    ]);

    // 获取本月订单金额
    const currentDate = new Date();
    const firstDayOfMonth = new Date(currentDate.getFullYear(), currentDate.getMonth(), 1);
    const lastDayOfMonth = new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 0);

    const monthlyAmountQuery = `
      SELECT COALESCE(SUM(po.total_amount), 0) as monthly_amount
      FROM purchase_orders po
      ${scopeClause.join}
      WHERE po.deleted_at IS NULL
        AND (po.order_no IS NULL OR po.order_no NOT LIKE 'NG-%')${scopeClause.where}
        AND po.order_date BETWEEN ? AND ?
    `;
    const [amountRows] = await pool.query(monthlyAmountQuery, [
      ...scopeClause.params,
      toLocalDateString(firstDayOfMonth),
      toLocalDateString(lastDayOfMonth),
    ]);

    const topSuppliersQuery = `
      SELECT po.supplier_id, po.supplier_name, COUNT(*) as order_count, SUM(po.total_amount) as total_spent
      FROM purchase_orders po
      ${scopeClause.join}
      WHERE po.deleted_at IS NULL
        AND (po.order_no IS NULL OR po.order_no NOT LIKE 'NG-%')${scopeClause.where}
        AND po.status IN ('${PURCHASE_STATUS.APPROVED}', '${PURCHASE_STATUS.COMPLETED}')${dateRange.sql}
      GROUP BY po.supplier_id, po.supplier_name
      ORDER BY total_spent DESC
      LIMIT 5
    `;
    const [supplierRows] = await pool.query(topSuppliersQuery, [
      ...scopeClause.params,
      ...dateRange.params,
    ]);

    return ResponseHandler.success(res, {
      counts: countRows[0],
      monthlyAmount: amountRows[0].monthly_amount,
      topSuppliers: supplierRows,
    });
  } catch (error) {
    logger.error('获取采购统计数据失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 根据ID获取采购订单信息（内部使用）
const getOrderById = async (id) => {
  let connection;
  let transactionStarted = false;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const query = `
      SELECT o.*, s.code as supplier_code, s.name as supplier_master_name,
             creator.real_name AS sender_real_name, creator.username AS sender_username,
             COALESCE(approval_completion.actor_id, final_approval.approver_id) AS print_approver_id,
             CASE WHEN approval_completion.id IS NOT NULL THEN approval_completion.actor_name
                  ELSE final_approval.approver_name END AS print_approver_name,
             approver.real_name AS print_approver_real_name,
             approver.username AS print_approver_username,
             approver.signature_code AS print_approver_signature_code,
             COALESCE(approval_completion.created_at, final_approval.acted_at) AS print_approved_at
      FROM purchase_orders o
        LEFT JOIN suppliers s ON o.supplier_id = s.id
        LEFT JOIN users creator ON o.created_by = creator.id
        LEFT JOIN workflow_instances approval_workflow ON approval_workflow.id = (
          SELECT latest.id FROM workflow_instances latest
          WHERE latest.business_type = 'purchase_order' AND latest.business_id = o.id
            AND latest.deleted_at IS NULL
          ORDER BY latest.id DESC LIMIT 1
        )
          AND approval_workflow.status = 'approved'
          AND o.status IN ('approved', 'confirmed', 'received', 'inspecting', 'inspected',
                           'warehousing', 'partial_received', 'completed')
          AND (o.workflow_instance_id IS NULL OR o.workflow_instance_id = approval_workflow.id)
        LEFT JOIN workflow_action_logs approval_completion ON approval_completion.id = (
          SELECT completion.id FROM workflow_action_logs completion
          WHERE completion.instance_id = approval_workflow.id
            AND completion.action = 'complete' AND completion.to_status = 'approved'
            AND completion.actor_id > 0
          ORDER BY completion.created_at DESC, completion.id DESC LIMIT 1
        )
        LEFT JOIN workflow_instance_nodes final_approval ON final_approval.id = (
          SELECT final_node.id FROM workflow_instance_nodes final_node
          WHERE final_node.instance_id = approval_workflow.id AND final_node.node_type = 'approval'
          ORDER BY final_node.sequence DESC, final_node.id DESC LIMIT 1
        )
          AND final_approval.status = 'approved'
          AND final_approval.approver_id > 0 AND final_approval.acted_at IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM workflow_instance_nodes unfinished
            WHERE unfinished.instance_id = approval_workflow.id
              AND unfinished.node_type = 'approval' AND unfinished.status <> 'approved'
          )
        LEFT JOIN users approver
          ON approver.id = COALESCE(approval_completion.actor_id, final_approval.approver_id)
      WHERE o.id = ? AND o.deleted_at IS NULL
      FOR SHARE
    `;
    const [rows] = await connection.query(query, [id]);

    if (rows.length === 0) {
      return null;
    }

    const order = rows[0];

    const itemsQuery = `
      SELECT
        poi.*,
        MAX(m.code) AS resolved_material_code,
        MAX(m.name) AS resolved_material_name,
        MAX(m.specs) AS resolved_specification,
        po.order_no,
        COALESCE(u1.name, u2.name) as resolved_unit_name,
        COALESCE(poi.unit_id, m.unit_id) as effective_unit_id,
        COALESCE(SUM(qi.unqualified_quantity), 0) as computed_unqualified_quantity,
        CASE
          WHEN poi.quantity > 0 THEN ROUND((COALESCE(poi.received_quantity, 0) / poi.quantity) * 100, 2)
          ELSE 0
        END as computed_received_percentage,
        CASE
          WHEN poi.quantity > 0 THEN ROUND((COALESCE(poi.warehoused_quantity, 0) / poi.quantity) * 100, 2)
          ELSE 0
        END as computed_warehoused_percentage,
        (poi.quantity - COALESCE(poi.received_quantity, 0)) as computed_pending_quantity
      FROM
        purchase_order_items poi
        LEFT JOIN purchase_orders po ON poi.order_id = po.id
        LEFT JOIN units u1 ON poi.unit_id = u1.id
        LEFT JOIN materials m ON poi.material_id = m.id
        LEFT JOIN units u2 ON m.unit_id = u2.id
        LEFT JOIN quality_inspections qi ON (qi.reference_id = poi.order_id OR qi.reference_no = po.order_no)
          AND qi.material_id = poi.material_id
          AND qi.inspection_type = 'incoming'
          AND qi.deleted_at IS NULL
      WHERE
        poi.order_id = ?
      GROUP BY
        poi.id, po.order_no, u1.name, u2.name, poi.unit_id, m.unit_id, poi.received_quantity, poi.warehoused_quantity
      ORDER BY
        poi.id
      FOR SHARE
    `;
    const [itemRows] = await connection.query(itemsQuery, [id]);
    const workbenchRevision = buildWorkbenchRevision('purchase-order', order, itemRows);

    let totalQuantity = 0;
    let totalReceived = 0;
    let totalWarehoused = 0;

    itemRows.forEach((item) => {
      totalQuantity += parseFloat(item.quantity) || 0;
      totalReceived += parseFloat(item.received_quantity) || 0;
      totalWarehoused += parseFloat(item.warehoused_quantity) || 0;
    });

    // 明细规范化后走 purchaseOrderMap → 仅 camel 出参
    const normalizedItems = normalizeItemsUnitPrice(itemRows).map((item) => ({
      ...item,
      material_code: item.material_code || item.resolved_material_code || null,
      material_name: item.material_name || item.resolved_material_name || null,
      specification: item.specification || item.resolved_specification || null,
      unit_name: Object.hasOwn(item, 'resolved_unit_name')
        ? item.resolved_unit_name
        : item.unit_name,
    }));
    const api = purchaseOrderMap.toApi({
      ...order,
      supplier_name: order.supplier_name || order.supplier_master_name || null,
      items: normalizedItems,
    });
    api.workbenchRevision = workbenchRevision;
    api.items = (normalizedItems || []).map((it) => {
      const line = purchaseOrderItemMap.toApi(it);
      line.unitName = it.unit_name ?? null;
      line.receivedQuantity = toNumber(it.received_quantity, 0);
      line.warehousedQuantity = toNumber(it.warehoused_quantity, 0);
      line.unqualifiedQuantity = toNumber(
        it.computed_unqualified_quantity ?? it.unqualified_quantity,
        0
      );
      line.receivedPercentage = toNumber(
        it.computed_received_percentage ?? it.received_percentage,
        0
      );
      line.warehousedPercentage = toNumber(
        it.computed_warehoused_percentage ?? it.warehoused_percentage,
        0
      );
      line.pendingQuantity = toNumber(it.computed_pending_quantity ?? it.pending_quantity, 0);
      return line;
    });
    api.totalQuantity = totalQuantity;
    api.totalReceived = totalReceived;
    api.totalWarehoused = totalWarehoused;
    api.receivedPercentage =
      totalQuantity > 0 ? Math.round((totalReceived / totalQuantity) * 100 * 100) / 100 : 0;
    api.warehousedPercentage =
      totalQuantity > 0 ? Math.round((totalWarehoused / totalQuantity) * 100 * 100) / 100 : 0;
    api.pendingQuantity = totalQuantity - totalReceived;
    api.supplierCode = order.supplier_code ?? null;
    api.senderName = order.sender_real_name?.trim() || order.sender_username?.trim() || null;
    // Only completed approval evidence identifies a signer; assignments, creators and viewers do not.
    api.approverId = order.print_approver_id ?? null;
    api.approverName = api.approverId
      ? order.print_approver_name?.trim() ||
        order.print_approver_real_name?.trim() ||
        order.print_approver_username?.trim() ||
        null
      : null;
    api.approverSignatureCode = api.approverId
      ? (order.print_approver_signature_code ?? null)
      : null;
    api.approvedAt = api.approverId ? (order.print_approved_at ?? null) : null;

    await connection.commit();
    transactionStarted = false;
    return api;
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback();
      transactionStarted = false;
    }
    logger.error('获取采购订单详情失败:', error);
    throw error;
  } finally {
    if (connection) {
      if (transactionStarted) await connection.rollback();
      connection.release();
    }
  }
};

const getSuppliers = async (req, res) => {
  try {
    const { status, limit, keyword, search } = req.query;
    const searchKey = String(keyword || search || '').trim();
    let query =
      'SELECT id, code, name, contact_person, contact_phone, status FROM suppliers WHERE deleted_at IS NULL';
    const queryParams = [];

    if (status !== undefined && status !== '') {
      query += ' AND status = ?';
      queryParams.push(status);
    }

    if (searchKey) {
      query += ' AND (code LIKE ? OR name LIKE ? OR contact_person LIKE ?)';
      queryParams.push(`%${searchKey}%`, `%${searchKey}%`, `%${searchKey}%`);
    }

    query += ' ORDER BY name, code';

    if (limit) {
      const safeLimit = Math.max(1, Math.min(parseInt(limit, 10) || 1000, 1000));
      query += ` LIMIT ${safeLimit}`;
    } else {
      query += ' LIMIT 1000';
    }

    const [rows] = await pool.query(query, queryParams);

    return ResponseHandler.success(res, rows);
  } catch (error) {
    logger.error('获取供应商列表失败', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

const getRequisitions = async (req, res) => {
  try {
    const { page = 1, pageSize = 10, requisitionNo, status } = req.query;
    const pagination = parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });

    // Historical approved requisitions remain available alongside submitted ones.
    const requisitionStatuses = !status
      ? ['submitted', 'approved', 'completed']
      : ['submitted', 'approved'].includes(status)
        ? ['submitted', 'approved']
        : [status];
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_requisition', {
      tableAlias: 'r',
      ownerAlias: 'purchase_requisition_order_picker_scope',
      accessMode: 'read',
    });

    let query = `
      SELECT r.*, u.real_name as user_real_name, COUNT(*) OVER() as total_count
      FROM purchase_requisitions r
      LEFT JOIN users u ON r.requester = u.username
      ${scopeClause.join || ''}
      WHERE r.status IN (?)
        AND r.deleted_at IS NULL
        ${scopeClause.where || ''}
    `;

    const queryParams = [requisitionStatuses, ...(scopeClause.params || [])];

    if (requisitionNo) {
      query += ' AND r.requisition_number LIKE ?';
      queryParams.push(`%${requisitionNo}%`);
    }

    // 注意：LIMIT 和 OFFSET 不能使用参数绑定，必须直接嵌入 SQL
    const actualPageSize = pagination.limit;
    const actualOffset = pagination.offset;
    query += ` ORDER BY r.created_at DESC LIMIT ${actualPageSize} OFFSET ${actualOffset}`;

    const [rows] = await pool.query(query, queryParams);

    // 获取申请单的物料详情，并按申请单预先分组，避免在每一行申请单上
    // 重复 filter/find 导致列表数据量变大后出现 O(n²) 查询后处理。
    const itemsByRequisition = new Map();
    const buildRequisitionMaterialKey = (materialId, materialCode) => {
      const parsedId = Number(materialId);
      if (Number.isInteger(parsedId) && parsedId > 0) return `id:${parsedId}`;
      return `code:${String(materialCode || '').trim()}`;
    };
    const allocateOrderedQuantities = (items = [], orderedRowsForReq = []) => {
      const Precision = require('../../../utils/precision');
      const idToKey = new Map();
      const codeToKey = new Map();
      const countByKey = new Map();

      items.forEach((item) => {
        const key = buildRequisitionMaterialKey(item.material_id, item.material_code);
        const parsedId = Number(item.material_id);
        const trimmedCode = String(item.material_code || '').trim();
        if (Number.isInteger(parsedId) && parsedId > 0) idToKey.set(parsedId, key);
        if (trimmedCode) codeToKey.set(trimmedCode, key);
        countByKey.set(key, (countByKey.get(key) || 0) + 1);
      });

      const remainingPoolByKey = new Map();
      orderedRowsForReq.forEach((row) => {
        const parsedId = Number(row.material_id);
        const trimmedCode = String(row.material_code || '').trim();
        const resolvedKey =
          (Number.isInteger(parsedId) && parsedId > 0 ? idToKey.get(parsedId) : null) ||
          (trimmedCode ? codeToKey.get(trimmedCode) : null) ||
          buildRequisitionMaterialKey(row.material_id, row.material_code);
        remainingPoolByKey.set(
          resolvedKey,
          Precision.add(remainingPoolByKey.get(resolvedKey) || 0, parseFloat(row.ordered_qty) || 0)
        );
      });

      const seenByKey = new Map();
      items.forEach((item) => {
        const key = buildRequisitionMaterialKey(item.material_id, item.material_code);
        const totalRowsForKey = countByKey.get(key) || 1;
        const currentIndex = (seenByKey.get(key) || 0) + 1;
        seenByKey.set(key, currentIndex);

        const remainingPool = remainingPoolByKey.get(key) || 0;
        const reqQty = Math.max(0, parseFloat(item.quantity) || 0);
        const isLastRow = currentIndex >= totalRowsForKey;
        const allocated = isLastRow ? remainingPool : Math.min(reqQty, remainingPool);
        item.ordered_quantity = Precision.round(allocated, 6);
        remainingPoolByKey.set(key, Math.max(0, Precision.sub(remainingPool, allocated)));
      });
    };

    if (rows.length > 0) {
      const requisitionIds = rows.map((row) => row.id);
      const itemsQuery = `
        SELECT
          ri.id, ri.requisition_id, ri.material_id, ri.material_code, ri.material_name,
          ri.specification, ri.unit, ri.unit_id, ri.quantity, ri.created_at, ri.updated_at,
          m.cost_price AS estimated_price
        FROM purchase_requisition_items ri
        LEFT JOIN materials m ON m.id = ri.material_id AND m.deleted_at IS NULL
        WHERE ri.requisition_id IN (?)
        ORDER BY ri.id
      `;
      const [[itemRows], [orderedRows]] = await Promise.all([
        pool.query(itemsQuery, [requisitionIds]),
        pool.query(
          `
        SELECT po.requisition_id, poi.material_id, poi.material_code, SUM(poi.quantity) as ordered_qty
        FROM purchase_order_items poi
        JOIN purchase_orders po ON poi.order_id = po.id
        WHERE po.requisition_id IN (?)
        AND po.requisition_id IS NOT NULL
        AND po.deleted_at IS NULL
        AND po.status <> 'cancelled'
        GROUP BY po.requisition_id, poi.material_id, poi.material_code
      `,
          [requisitionIds]
        ),
      ]);
      itemRows.forEach((item) => {
        const grouped = itemsByRequisition.get(item.requisition_id) || [];
        grouped.push(item);
        itemsByRequisition.set(item.requisition_id, grouped);
      });

      // 获取已订购数量统计（按申请单+物料汇总后逐行扣减，避免重复物料行被全部误标为已下单）
      const orderedRowsByReq = new Map();
      orderedRows.forEach((row) => {
        const list = orderedRowsByReq.get(row.requisition_id) || [];
        list.push(row);
        orderedRowsByReq.set(row.requisition_id, list);
      });

      for (const [reqId, requisitionItems] of itemsByRequisition.entries()) {
        allocateOrderedQuantities(requisitionItems, orderedRowsByReq.get(reqId) || []);
      }
    }

    const requisitions = rows.map((row) => {
      const requisitionItems = itemsByRequisition.get(row.id) || [];

      // 优先使用数据库中的real_name，如果为空则使用user_real_name
      if ((!row.real_name || row.real_name === '') && row.user_real_name) {
        row.real_name = row.user_real_name;
      }

      // 移除查询辅助字段
      delete row.user_real_name;

      const processedReq = {
        ...row,
        materials: requisitionItems,
        materials_count: requisitionItems.length,
        total_amount: requisitionItems
          .reduce(
            (sum, item) =>
              sum + parseFloat(item.estimated_price || 0) * parseFloat(item.quantity || 0),
            0
          )
          .toFixed(2),
        // 判断是否全部生成订单（所有物料都有采购订单，不管数量）
        is_fully_ordered:
          requisitionItems.length > 0 &&
          requisitionItems.every((item) => item.ordered_quantity + 0.0001 >= Number(item.quantity)),
        // 判断是否部分生成订单（部分物料有订单，部分没有）
        is_partially_ordered: false, // 初始值，下面计算
      };

      // 计算部分订购状态：至少有一个物料有订单，且至少有一个物料没订单
      if (requisitionItems.length > 0 && !processedReq.is_fully_ordered) {
        const hasAnyOrdered = requisitionItems.some((item) => item.ordered_quantity > 0);
        processedReq.is_partially_ordered = hasAnyOrdered;
      }

      // Keep the HTTP contract independent from the database naming scheme.
      // The order picker and the detail dialog both consume camelCase fields.
      return purchaseRequisitionMap.toApi(processedReq);
    });

    const totalCount = rows.length > 0 ? parseInt(rows[0].total_count) : 0;

    return ResponseHandler.paginated(
      res,
      requisitions,
      totalCount,
      pagination.page,
      pagination.pageSize,
      undefined,
      {
        items: requisitions,
      }
    );
  } catch (error) {
    logger.error('获取采购申请列表失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

const getRequisition = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      SELECT
        r.id, r.requisition_number, r.request_date, r.requester, r.contract_code,
        r.real_name, r.remarks, r.status, r.source_type, r.source_id, r.source_material_id,
        r.created_by, r.created_at, r.updated_at, r.deleted_at,
        u.real_name as user_real_name
      FROM purchase_requisitions r
      LEFT JOIN users u ON r.requester = u.username
      WHERE r.id = ? AND r.status IN (?, ?, ?) AND r.deleted_at IS NULL
    `;
    const [rows] = await pool.query(query, [id, 'submitted', 'approved', 'completed']);

    if (rows.length === 0) {
      return ResponseHandler.notFound(res, '采购申请不存在或已被删除');
    }

    if (
      !(await ScopeGuard.assertAccess(pool, req, 'purchase_requisition', id, {
        accessMode: 'read',
      }))
    ) {
      return ResponseHandler.forbidden(res, '无权访问该采购申请');
    }

    const requisition = rows[0];

    // 如果real_name为空，使用user_real_name
    if ((!requisition.real_name || requisition.real_name === '') && requisition.user_real_name) {
      requisition.real_name = requisition.user_real_name;
    }

    // 移除查询辅助字段
    delete requisition.user_real_name;

    const itemsQuery =
      'SELECT id, requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity, created_at, updated_at FROM purchase_requisition_items WHERE requisition_id = ? ORDER BY id';
    const [itemRows] = await pool.query(itemsQuery, [id]);

    // 获取已订购数量统计（按物料池汇总后逐行扣减，防止同名重复物料行被全部误标为已下单）
    const orderedQuery = `
      SELECT poi.material_id, poi.material_code, SUM(poi.quantity) as ordered_qty
      FROM purchase_order_items poi
      JOIN purchase_orders po ON poi.order_id = po.id
      WHERE po.requisition_id = ?
      AND po.requisition_id IS NOT NULL
      AND po.deleted_at IS NULL
      AND po.status <> 'cancelled'
      GROUP BY poi.material_id, poi.material_code
    `;
    const [orderedRows] = await pool.query(orderedQuery, [id]);

    const Precision = require('../../../utils/precision');
    const buildMaterialKey = (materialId, materialCode) => {
      const parsedId = Number(materialId);
      if (Number.isInteger(parsedId) && parsedId > 0) return `id:${parsedId}`;
      return `code:${String(materialCode || '').trim()}`;
    };
    const idToKey = new Map();
    const codeToKey = new Map();
    const rowCountByKey = new Map();
    itemRows.forEach((item) => {
      const key = buildMaterialKey(item.material_id, item.material_code);
      const parsedId = Number(item.material_id);
      const trimmedCode = String(item.material_code || '').trim();
      if (Number.isInteger(parsedId) && parsedId > 0) idToKey.set(parsedId, key);
      if (trimmedCode) codeToKey.set(trimmedCode, key);
      rowCountByKey.set(key, (rowCountByKey.get(key) || 0) + 1);
    });
    const orderedPool = new Map();
    orderedRows.forEach((row) => {
      const parsedId = Number(row.material_id);
      const trimmedCode = String(row.material_code || '').trim();
      const key =
        (Number.isInteger(parsedId) && parsedId > 0 ? idToKey.get(parsedId) : null) ||
        (trimmedCode ? codeToKey.get(trimmedCode) : null) ||
        buildMaterialKey(row.material_id, row.material_code);
      orderedPool.set(
        key,
        Precision.add(orderedPool.get(key) || 0, parseFloat(row.ordered_qty) || 0)
      );
    });
    const seenCountByKey = new Map();
    itemRows.forEach((item) => {
      const key = buildMaterialKey(item.material_id, item.material_code);
      const totalForKey = rowCountByKey.get(key) || 1;
      const currentIdx = (seenCountByKey.get(key) || 0) + 1;
      seenCountByKey.set(key, currentIdx);

      const remaining = orderedPool.get(key) || 0;
      const reqQty = Math.max(0, parseFloat(item.quantity) || 0);
      const allocated = currentIdx >= totalForKey ? remaining : Math.min(reqQty, remaining);
      item.ordered_quantity = Precision.round(allocated, 6);
      orderedPool.set(key, Math.max(0, Precision.sub(remaining, allocated)));
    });

    // The purchase order page consumes the same camelCase contract as the
    // standalone requisition page.  Mapping at the controller boundary avoids
    // leaking snake_case columns and fixes empty “关联申请单” details.
    return ResponseHandler.success(
      res,
      purchaseRequisitionMap.toApi({ ...requisition, materials: itemRows })
    );
  } catch (error) {
    logger.error('获取采购申请详情失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 获取采购综合统计数据（用于数据概览）
const getPurchaseDashboardStats = async (req, res) => {
  try {
    const PurchaseDashboardService = require('../../../services/business/PurchaseDashboardService');
    const months = Number(req.query.months ?? 6);
    if (![6, 12].includes(months)) {
      return ResponseHandler.error(res, '统计范围仅支持6或12个月', 'VALIDATION_ERROR', 400);
    }
    const dashboardData = await PurchaseDashboardService.getDashboardData(req, { months });
    await desensitizeDataForUser(dashboardData, req.user, 'view', req.userPermissions);
    return ResponseHandler.success(res, dashboardData);
  } catch (error) {
    logger.error('获取采购综合统计数据失败:', error);
    ResponseHandler.error(res, '获取采购综合统计数据失败', 'SERVER_ERROR', 500, error);
  }
};

// 更新采购订单物料收货数量
const updateOrderItemsReceived = async (req, res) => {
  try {
    const { id } = req.params;
    const { items } = req.body;

    if (!items || !Array.isArray(items) || items.length === 0) {
      return ResponseHandler.error(res, '缺少物料收货信息', 'VALIDATION_ERROR', 400);
    }

    const result = await PurchaseReceiveInspectionService.receiveWithIncomingInspection(
      id,
      items,
      getArrivalIdempotencyKey(req)
    );

    return ResponseHandler.success(res, result, '收货并生成来料检验单成功');
  } catch (error) {
    logger.error('更新采购订单物料收货数量失败:', error);
    const statusCode = error.statusCode || 500;
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    const message = statusCode < 500 ? error.message : '收货并生成来料检验单失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  }
};

// 收货并自动生成来料检验单
const receiveWithIncomingInspection = async (req, res) => {
  try {
    const { id } = req.params;
    const { items } = req.body;

    const result = await PurchaseReceiveInspectionService.receiveWithIncomingInspection(
      id,
      items,
      getArrivalIdempotencyKey(req)
    );

    return ResponseHandler.success(res, result, '收货并生成来料检验单成功');
  } catch (error) {
    logger.error('收货并生成来料检验单失败:', error);
    const statusCode = error.statusCode || 500;
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    const message = statusCode < 500 ? error.message : '收货并生成来料检验单失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  }
};

/**
 * 获取物料的最新采购指导价 (Purchase Info Record)
 * 三级降级策略：供应商历史价 -> 全局历史价 -> 物料主数据预估价
 */
const resolveOrderMetalSnapshot = async (connection, payload = {}, items = []) => {
  // HTTP 入参只认 camel；明细 items 可能已是 FieldMap snake 行
  const explicitMetalPrice = payload.metalPrice ?? payload.metal_price;
  const metalSymbol =
    payload.metalSymbol || items.find((item) => item.metal_symbol)?.metal_symbol || 'ALUMINUM';
  const metal =
    explicitMetalPrice !== undefined && explicitMetalPrice !== null && explicitMetalPrice !== ''
      ? {
          symbol: metalSymbol,
          price: Number(explicitMetalPrice),
          source: payload.metalPriceSource || 'MANUAL',
          last_update_at: payload.orderDate || new Date(),
        }
      : await SupplierMetalRangePriceService.getCurrentMetalPrice(connection, metalSymbol);

  const itemMetal = items.find(
    (item) =>
      (item.metal_price !== null && item.metal_price !== undefined) || item.metal_price_scheme_id
  );
  return {
    metal_symbol: metal?.symbol || itemMetal?.metal_symbol || metalSymbol || null,
    metal_price: metal?.price ?? itemMetal?.metal_price ?? null,
    metal_price_source: metal?.source || itemMetal?.metal_price_source || null,
    metal_price_date:
      (metal?.last_update_at ? toLocalDateString(metal.last_update_at) : null) ||
      payload.orderDate ||
      null,
    metal_price_scheme_id: payload.metalPriceSchemeId || itemMetal?.metal_price_scheme_id || null,
  };
};

const getLatestPrice = async (req, res) => {
  try {
    // HTTP query 只认 camel；兼容历史 snake
    const q = req.query || {};
    const materialId = q.materialId ?? q.material_id;
    const materialCode = q.materialCode ?? q.material_code;
    const supplierId = q.supplierId ?? q.supplier_id;

    if (!materialId && !materialCode) {
      return ResponseHandler.error(res, '缺少必要参数（物料编码或物料）', 'VALIDATION_ERROR', 400);
    }

    const price = await PurchasePriceService.resolvePurchasePrice(pool, {
      materialId,
      materialCode,
      supplierId,
    });

    return ResponseHandler.success(res, price, 'latest purchase price loaded');
  } catch (error) {
    logger.error('获取最新指导价失败:', error);
    return ResponseHandler.error(
      res,
      '获取最新采购价格失败，请稍后重试',
      'SERVER_ERROR',
      500,
      error
    );
  }
};

const getLatestPrices = async (req, res) => {
  try {
    const { material_ids = [], supplier_id } = mapKeysToSnake(req.body || {});
    const materialIds = [
      ...new Set(
        (Array.isArray(material_ids) ? material_ids : [])
          .map((id) => Number(id))
          .filter(Number.isInteger)
      ),
    ];

    if (materialIds.length === 0) {
      return ResponseHandler.error(res, '缺少有效的物料列表', 'VALIDATION_ERROR', 400);
    }
    if (materialIds.length > 100) {
      return ResponseHandler.error(res, '物料批量查询一次最多支持100条', 'VALIDATION_ERROR', 400);
    }

    const prices = await PurchasePriceService.resolvePurchasePrices(
      pool,
      materialIds.map((id) => ({ materialId: id, supplierId: supplier_id }))
    );
    const resultMap = {};
    prices.forEach((price, index) => {
      resultMap[String(materialIds[index])] = price;
    });

    return ResponseHandler.success(res, resultMap, 'latest prices loaded');
  } catch (error) {
    logger.error('批量获取最新指导价失败:', error);
    return ResponseHandler.error(
      res,
      '获取最新采购价格失败，请稍后重试',
      'SERVER_ERROR',
      500,
      error
    );
  }
};

module.exports = {
  getOrders,
  getOrder,
  createOrder,
  updateOrder,
  deleteOrder,
  updateOrderStatus,
  batchUpdateOrderStatus,
  updateOrderItemsReceived,
  receiveWithIncomingInspection,
  getStatistics,
  getPurchaseDashboardStats,
  getSuppliers,
  getRequisitions,
  getRequisition,
  getLatestPrice,
  getLatestPrices,
};
