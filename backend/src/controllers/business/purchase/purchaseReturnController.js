/**
 * purchaseReturnController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { logger } = require('../../../utils/logger');
const { parsePagination } = require('../../../utils/safePagination');

const db = require('../../../config/db');
const pool = db.pool; // 正确引用连接池
const purchaseModel = require('../../../models/purchase');
const DomainEventService = require('../../../services/business/DomainEventService');
const {
  lineAmount,
  sumMoney,
  taxAmount,
  normalizeTaxRate,
  roundMoney,
} = require('../../../utils/money');
const {
  purchaseQuantity,
  normalizePurchaseDate,
} = require('../../../utils/purchase/purchaseValidation');
const { softDelete } = require('../../../utils/softDelete');
const { PURCHASE_RETURN_TRANSITIONS } = require('../../../constants/statusRegistry');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const { purchaseReturnMap } = require('../../../utils/purchase/purchaseFieldMap');

// 状态常量
const STATUS = {
  PURCHASE_RETURN: {
    DRAFT: 'draft',
    CONFIRMED: 'confirmed',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
  },
};

const createValidationError = (message) => {
  const error = new Error(message);
  error.statusCode = 400;
  error.code = 'VALIDATION_ERROR';
  return error;
};

// HTTP 入参只认 camel；归一化为内部 snake 供后续 SQL 使用
const normalizeReturnItems = (items = []) => {
  if (!Array.isArray(items) || !items.length)
    throw createValidationError('退货单必须包含至少一条有效明细');
  const grouped = new Map();
  const reasons = new Map();
  for (const item of items) {
    const id = Number(item?.receiptItemId || item?.id || 0);
    if (!Number.isSafeInteger(id) || id <= 0)
      throw createValidationError('退货明细缺少有效的原入库单明细ID');
    const quantity = purchaseQuantity(item.returnQuantity, '退货数量', { scale: 3 });
    reasons.set(
      id,
      [...new Set([reasons.get(id), item.returnReason || item.remarks].filter(Boolean))].join('；')
    );
    grouped.set(id, Math.round(((grouped.get(id) || 0) + quantity) * 1000) / 1000);
  }
  return [...grouped]
    .sort(([a], [b]) => a - b)
    .map(([receipt_item_id, return_quantity]) => ({
      receipt_item_id,
      return_quantity,
      return_reason: reasons.get(receipt_item_id) || null,
    }));
};

const validateReturnItemsAgainstReceipt = async (
  connection,
  receiptId,
  items = [],
  currentReturnId = null
) => {
  const validItems = normalizeReturnItems(items);
  if (validItems.length === 0) {
    throw createValidationError('退货单必须包含至少一条有效明细');
  }

  const enrichedItems = [];

  for (const item of validItems) {
    const receiptItemId = item.receipt_item_id;
    const returnQuantity = item.return_quantity;

    if (!receiptItemId) {
      throw createValidationError('退货明细缺少原入库单明细ID，不能创建退货单');
    }

    const [receiptItems] = await connection.query(
      `SELECT pri.id, pri.receipt_id, pri.material_id, pri.material_code, pri.material_name,
              pri.specification, COALESCE(u.name, pri.unit) AS unit, pri.unit_id,
              pri.received_quantity, pri.qualified_quantity, pri.quantity, pri.price, pri.tax_rate
       FROM purchase_receipt_items pri
       LEFT JOIN units u ON pri.unit_id = u.id AND u.deleted_at IS NULL
       WHERE pri.id = ? AND pri.receipt_id = ?
       FOR UPDATE`,
      [receiptItemId, receiptId]
    );

    if (!receiptItems || receiptItems.length === 0) {
      throw createValidationError('原入库单明细不存在或不属于当前入库单');
    }

    const receiptItem = receiptItems[0];
    const maxReturnQuantity = Number(
      receiptItem.qualified_quantity ?? receiptItem.received_quantity ?? receiptItem.quantity ?? 0
    );

    const params = [receiptItemId];
    let excludeClause = '';
    if (currentReturnId) {
      excludeClause = ' AND pr.id <> ?';
      params.push(currentReturnId);
    }

    const [returnedRows] = await connection.query(
      `SELECT pri.return_quantity AS returned_quantity
       FROM purchase_return_items pri
       JOIN purchase_returns pr ON pr.id = pri.return_id
       WHERE pri.receipt_item_id = ?
         AND pr.deleted_at IS NULL
         AND pr.status != 'cancelled'
         ${excludeClause} FOR UPDATE`,
      params
    );

    const returnedQuantity = returnedRows.reduce(
      (sum, row) => sum + Number(row.returned_quantity || 0),
      0
    );
    if (returnedQuantity + returnQuantity > maxReturnQuantity + 0.0001) {
      throw createValidationError(
        `物料 ${receiptItem.material_name || receiptItemId} 退货数量超过可退数量: 可退=${maxReturnQuantity - returnedQuantity}, 本次=${returnQuantity}`
      );
    }

    enrichedItems.push({
      receipt_item_id: receiptItem.id,
      material_id: receiptItem.material_id,
      material_code: receiptItem.material_code,
      material_name: receiptItem.material_name,
      specification: receiptItem.specification || '',
      unit: receiptItem.unit || '',
      unit_id: receiptItem.unit_id || null,
      quantity: maxReturnQuantity,
      return_quantity: returnQuantity,
      return_reason: item.return_reason,
      price: parseFloat(receiptItem.price) || 0,
      tax_rate: normalizeTaxRate(receiptItem.tax_rate, 0),
    });
  }

  return enrichedItems;
};

// 获取采购退货列表
const calculatePurchaseReturnTotal = (items = []) => {
  const amounts = (Array.isArray(items) ? items : [])
    .filter((item) => parseFloat(item.return_quantity ?? item.returnQuantity) > 0)
    .map((item) => {
      const subtotal = lineAmount(item.return_quantity ?? item.returnQuantity, item.price || 0);
      return roundMoney(subtotal + taxAmount(subtotal, item.tax_rate ?? item.taxRate ?? 0));
    });

  return sumMoney(amounts);
};

const getReturns = async (req, res) => {
  try {
    const {
      page = 1,
      pageSize = 10,
      returnNo,
      receiptNo,
      keyword: rawKeyword,
      search,
      supplierId,
      startDate,
      endDate,
      status,
    } = req.query;
    const keyword = String(rawKeyword || search || '').trim();
    const pagination = parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });

    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_return', {
      tableAlias: 'r',
      ownerAlias: 'purchase_return_owner_scope',
      accessMode: 'read',
    });

    // 创建两个查询：一个用于获取分页数据，一个用于计算总数
    let dataQuery = `
      SELECT
        r.*,
        (SELECT d.finance_status = 'rejected' FROM inventory_posting_documents d
          WHERE d.source_type = 'purchase_return' AND d.source_no COLLATE utf8mb4_unicode_ci = r.return_no COLLATE utf8mb4_unicode_ci
            AND d.posting_kind = 'movement'
          ORDER BY d.posting_sequence DESC, d.id DESC LIMIT 1) AS can_resubmit_inventory,
        s.name as supplier_name,
        l.name as warehouse_name,
        (SELECT u.real_name FROM users u WHERE u.username = r.operator OR u.real_name = r.operator LIMIT 1) as real_name
      FROM purchase_returns r
      LEFT JOIN suppliers s ON r.supplier_id = s.id AND s.deleted_at IS NULL
      LEFT JOIN locations l ON r.warehouse_id = l.id
      ${scopeClause.join}
      WHERE r.deleted_at IS NULL
    `;

    let countQuery = `
      SELECT COUNT(*) AS total_count,
        COALESCE(SUM(r.status='draft'), 0) AS draftCount,
        COALESCE(SUM(r.status='confirmed'), 0) AS confirmedCount,
        COALESCE(SUM(r.status='completed'), 0) AS completedCount,
        COALESCE(SUM(r.status='cancelled'), 0) AS cancelledCount,
        COALESCE(SUM(CASE WHEN r.status <> 'cancelled' THEN r.total_amount ELSE 0 END), 0) AS totalAmount
      FROM purchase_returns r
      LEFT JOIN suppliers s ON r.supplier_id = s.id AND s.deleted_at IS NULL
      ${scopeClause.join}
      WHERE r.deleted_at IS NULL
    `;

    const queryParams = [];
    const countParams = [];

    if (keyword) {
      const condition = ' AND (r.return_no LIKE ? OR s.name LIKE ?)';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(`%${keyword}%`, `%${keyword}%`);
      countParams.push(`%${keyword}%`, `%${keyword}%`);
    }

    if (returnNo) {
      const condition = ' AND r.return_no LIKE ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(`%${returnNo}%`);
      countParams.push(`%${returnNo}%`);
    }

    if (receiptNo) {
      const condition = ' AND r.receipt_no LIKE ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(`%${receiptNo}%`);
      countParams.push(`%${receiptNo}%`);
    }

    if (supplierId) {
      const condition = ' AND r.supplier_id = ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(supplierId);
      countParams.push(supplierId);
    }

    if (startDate) {
      const condition = ' AND r.return_date >= ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(startDate);
      countParams.push(startDate);
    }

    if (endDate) {
      const condition = ' AND r.return_date <= ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(endDate);
      countParams.push(endDate);
    }

    if (status) {
      const condition = ' AND r.status = ?';
      dataQuery += condition;
      countQuery += condition;
      queryParams.push(status);
      countParams.push(status);
    }

    // 添加排序和分页
    dataQuery += scopeClause.where || '';
    countQuery += scopeClause.where || '';
    queryParams.push(...(scopeClause.params || []));
    countParams.push(...(scopeClause.params || []));
    dataQuery += ` ORDER BY r.created_at DESC, r.id DESC LIMIT ${pagination.limit} OFFSET ${pagination.offset}`;

    // 执行数据查询
    const [result] = await pool.query(dataQuery, queryParams);

    // 执行计数查询
    const [countResult] = await pool.query(countQuery, countParams);
    const totalCount = countResult[0].total_count;

    // 整合退货单数据 → camel API
    const returns = result.map((row) =>
      purchaseReturnMap.toApi({
        ...row,
        operator_name: row.real_name || row.operator || '',
      })
    );

    return ResponseHandler.success(res, {
      data: returns,
      statistics: { ...countResult[0], total: Number(totalCount) },
      pagination: {
        total: totalCount,
        current: pagination.page,
        pageSize: pagination.pageSize,
      },
    });
  } catch (error) {
    logger.error('获取采购退货列表失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 获取采购退货详情
const getReturn = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (
        !(await ScopeGuard.assertAccess(db.pool, req, 'purchase_return', id, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该采购退货单');
      }
    }
  }

  try {
    const { id } = req.params;

    // 获取退货单基本信息，关联供应商和仓库表获取名称，获取操作人真实姓名
    const query = `
      SELECT
        r.*,
        s.name as supplier_name,
        l.name as warehouse_name,
        (SELECT u.real_name FROM users u WHERE u.username = r.operator OR u.real_name = r.operator LIMIT 1) as real_name
      FROM purchase_returns r
      LEFT JOIN suppliers s ON r.supplier_id = s.id AND s.deleted_at IS NULL
      LEFT JOIN locations l ON r.warehouse_id = l.id
      WHERE r.id = ? AND r.deleted_at IS NULL
    `;
    const [result] = await pool.query(query, [id]);

    if (result.length === 0) {
      return ResponseHandler.notFound(res, '采购退货单不存在');
    }

    const returnData = result[0];

    // 处理操作人真实姓名
    returnData.operator_name = returnData.real_name || returnData.operator || '';

    // 获取退货单物料（JOIN 物料表获取规格和单位）
    const itemsQuery = `
      SELECT ri.*,
        m.name as material_name,
        m.code as material_code,
        m.specs as specification,
        COALESCE(ri.unit, u.name) as unit,
        source_item.tax_rate
      FROM purchase_return_items ri
      LEFT JOIN purchase_receipt_items source_item ON source_item.id = ri.receipt_item_id
      LEFT JOIN materials m ON ri.material_id = m.id
      LEFT JOIN units u ON m.unit_id = u.id
      WHERE ri.return_id = ? ORDER BY ri.id
    `;
    const [itemsResult] = await pool.query(itemsQuery, [id]);

    returnData.items = itemsResult;

    return ResponseHandler.success(
      res,
      purchaseReturnMap.toApi({
        ...returnData,
        operator_name: returnData.operator_name,
      })
    );
  } catch (error) {
    logger.error('获取采购退货详情失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 创建采购退货
const createReturn = async (req, res) => {
  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const {
      receiptId,
      returnDate: rawReturnDate,
      reason,
      remarks,
      items,
      operator: operatorFromBody, // ✅ 接收前端传来的operator
    } = req.body;
    const returnDate = normalizePurchaseDate(rawReturnDate, '退货日期');

    // 获取入库单信息
    const receiptQuery = `
      SELECT receipt_no, supplier_id, supplier_name, warehouse_id, warehouse_name
      FROM purchase_receipts
      WHERE id = ? AND deleted_at IS NULL AND status = '${STATUS.PURCHASE_RETURN.COMPLETED}' FOR UPDATE
    `;
    const [receiptResult] = await connection.query(receiptQuery, [receiptId]);

    if (receiptResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '完成状态的入库单不存在');
    }

    const {
      receipt_no: receiptNo,
      supplier_id: supplierId,
      supplier_name: supplierName,
      warehouse_id: warehouseId,
      warehouse_name: warehouseName,
    } = receiptResult[0];

    // 强制校验原采购收货单已通过财务库存过账审核
    const InventoryPostingService = require('../../../services/InventoryPostingService');
    await InventoryPostingService.requireApprovedForTransaction(connection, {
      reference_no: receiptNo,
      reference_type: 'purchase_receipt',
    });

    // 生成退货单号
    const returnNo = await purchaseModel.generateReturnNo(connection);

    // ✅ 优先使用前端传来的operator,否则使用当前登录用户
    const operator = operatorFromBody || getRequestActorLabel(req);

    logger.info('Creating purchase return', {
      operatorFromBody,
      userRealName: req.user?.real_name,
      username: req.user?.username,
      finalOperator: operator,
    });

    const validatedItems = await validateReturnItemsAgainstReceipt(connection, receiptId, items);
    const calculatedTotalAmount = calculatePurchaseReturnTotal(validatedItems);

    // 创建采购退货单
    const insertQuery = `
      INSERT INTO purchase_returns (
        return_no, receipt_id, receipt_no, source_type, supplier_id, supplier_name,
        warehouse_id, warehouse_name, return_date, reason,
        total_amount, operator, remarks, status, created_by
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    const [result] = await connection.query(insertQuery, [
      returnNo,
      receiptId,
      receiptNo,
      'manual',
      supplierId,
      supplierName,
      warehouseId,
      warehouseName,
      returnDate,
      reason,
      calculatedTotalAmount,
      operator,
      remarks,
      'draft',
      (() => {
        const ScopeGuard = require('../../../authorization/ScopeGuard');
        return ScopeGuard.tryStampOwner(req, 'purchase_return').created_by;
      })(),
    ]);

    const returnId = result.insertId;

    // 创建采购退货物料项目
    if (validatedItems.length > 0) {
      const insertItemsQuery = `
        INSERT INTO purchase_return_items
        (return_id, receipt_item_id, material_id, material_code, material_name,
         specification, unit, unit_id, quantity, return_quantity, price, return_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      for (const item of validatedItems) {
        await connection.query(insertItemsQuery, [
          returnId,
          item.receipt_item_id,
          item.material_id,
          item.material_code,
          item.material_name,
          item.specification,
          item.unit,
          item.unit_id,
          item.quantity,
          item.return_quantity,
          item.price,
          item.return_reason,
        ]);
      }
    }

    await connection.commit();

    // 获取完整的退货单信息
    const createdReturn = await getReturnById(returnId);

    ResponseHandler.success(res, createdReturn, '创建成功', 201);
  } catch (error) {
    await connection.rollback();
    logger.error('创建采购退货单失败:', error);
    const statusCode = error.statusCode || 500;
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    const message = statusCode < 500 && error.message ? error.message : '操作失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  } finally {
    connection.release();
  }
};

// 更新采购退货
const updateReturn = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (!(await ScopeGuard.assertAccess(db.pool, req, 'purchase_return', id))) {
        return ResponseHandler.forbidden(res, '无权修改该采购退货单');
      }
    }
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const {
      returnDate: rawReturnDate,
      reason,
      remarks,
      items,
      operator: operatorFromBody, // ✅ 接收前端传来的operator
    } = req.body;
    const returnDate = normalizePurchaseDate(rawReturnDate, '退货日期');

    // 检查退货单是否存在及其状态
    const checkQuery =
      'SELECT status, receipt_id FROM purchase_returns WHERE id = ? AND deleted_at IS NULL FOR UPDATE';
    const [checkResult] = await connection.query(checkQuery, [id]);

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '采购退货单不存在');
    }

    const currentStatus = checkResult[0].status;
    if (currentStatus !== 'draft' && currentStatus !== 'pending') {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '只能编辑草稿或待处理状态的退货单',
        'VALIDATION_ERROR',
        400
      );
    }

    // ✅ 优先使用前端传来的operator,否则使用当前登录用户
    const operator = operatorFromBody || getRequestActorLabel(req);

    const receiptId = checkResult[0].receipt_id;
    const validatedItems = await validateReturnItemsAgainstReceipt(
      connection,
      receiptId,
      items,
      id
    );
    const calculatedTotalAmount = calculatePurchaseReturnTotal(validatedItems);

    // 更新退货单基本信息
    const updateQuery = `
      UPDATE purchase_returns
      SET return_date = ?, reason = ?, remarks = ?,
          total_amount = ?, operator = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `;
    await connection.query(updateQuery, [
      returnDate,
      reason,
      remarks,
      calculatedTotalAmount,
      operator,
      id,
    ]);

    // 删除原有物料项目
    await connection.query('DELETE FROM purchase_return_items WHERE return_id = ?', [id]);

    // 添加新的物料项目
    if (validatedItems.length > 0) {
      const insertItemsQuery = `
        INSERT INTO purchase_return_items
        (return_id, receipt_item_id, material_id, material_code, material_name,
         specification, unit, unit_id, quantity, return_quantity, price, return_reason)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `;

      for (const item of validatedItems) {
        await connection.query(insertItemsQuery, [
          id,
          item.receipt_item_id,
          item.material_id,
          item.material_code,
          item.material_name,
          item.specification,
          item.unit,
          item.unit_id,
          item.quantity,
          item.return_quantity,
          item.price,
          item.return_reason,
        ]);
      }
    }

    await connection.commit();

    // 获取更新后的退货单信息
    const updatedReturn = await getReturnById(id);

    return ResponseHandler.success(res, updatedReturn);
  } catch (error) {
    await connection.rollback();
    logger.error('更新采购退货单失败:', error);
    const statusCode = error.statusCode || 500;
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    const message = statusCode === 400 ? error.message : '操作失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  } finally {
    connection.release();
  }
};

// 删除采购退货单（仅允许删除草稿，避免已确认/已完成单据影响库存链路）
const deleteReturn = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (!(await ScopeGuard.assertAccess(db.pool, req, 'purchase_return', id))) {
        return ResponseHandler.forbidden(res, '无权删除该采购退货单');
      }
    }
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const [rows] = await connection.query(
      'SELECT status FROM purchase_returns WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [id]
    );

    if (rows.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '采购退货单不存在');
    }

    if (rows[0].status !== 'draft') {
      await connection.rollback();
      return ResponseHandler.error(res, '仅草稿状态的采购退货单允许删除', 'VALIDATION_ERROR', 400);
    }

    await connection.query('DELETE FROM purchase_return_items WHERE return_id = ?', [id]);
    await softDelete(connection, 'purchase_returns', 'id', id);

    await connection.commit();
    return ResponseHandler.success(res, null, '删除成功');
  } catch (error) {
    await connection.rollback();
    logger.error('删除采购退货单失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

// 更新采购退货状态
const updateReturnStatus = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (!(await ScopeGuard.assertAccess(db.pool, req, 'purchase_return', id))) {
        return ResponseHandler.forbidden(res, '无权变更该采购退货单状态');
      }
    }
  }

  const connection = await pool.getConnection();

  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const newStatus = req.body?.newStatus ?? req.body?.status;

    // 检查状态值是否有效
    const validStatuses = ['draft', 'confirmed', 'completed', 'cancelled'];
    if (!validStatuses.includes(newStatus)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态值', 'VALIDATION_ERROR', 400);
    }

    // 检查退货单是否存在
    const checkQuery =
      'SELECT status, warehouse_id, return_no FROM purchase_returns WHERE id = ? AND deleted_at IS NULL FOR UPDATE';
    const [checkResult] = await connection.query(checkQuery, [id]);

    if (checkResult.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '采购退货单不存在');
    }

    const currentStatus = checkResult[0].status;

    if (currentStatus === 'completed' && newStatus === 'completed') {
      const InventoryPostingResubmissionService = require('../../../services/business/InventoryPostingResubmissionService');
      const InventoryPostingService = require('../../../services/InventoryPostingService');
      const retry = await InventoryPostingResubmissionService.resubmit(connection, {
        sourceType: 'purchase_return',
        sourceId: id,
        sourceNo: checkResult[0].return_no,
        actor: InventoryPostingService.actorFromRequest(req),
      });
      if (retry) {
        await connection.commit();
        return ResponseHandler.success(
          res,
          { id: Number(id), status: currentStatus, ...retry },
          '退货库存过账已重新提交，待财务审核'
        );
      }
    }

    // 检查状态变更是否有效
    if (currentStatus === newStatus) {
      await connection.rollback();
      return ResponseHandler.error(res, '当前已经是该状态', 'VALIDATION_ERROR', 400);
    }

    // 特定状态转换的验证（引用统一状态注册表）
    const validTransitions = PURCHASE_RETURN_TRANSITIONS;

    if (!validTransitions[currentStatus] || !validTransitions[currentStatus].includes(newStatus)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态变更', 'VALIDATION_ERROR', 400);
    }

    // 如果状态变为已完成，则需要更新库存
    if (newStatus === STATUS.PURCHASE_RETURN.COMPLETED) {
      // 获取退货单基本信息,包括关联的入库单ID
      const returnQuery =
        'SELECT return_no, return_date, warehouse_id, receipt_id, source_type, supplier_id, supplier_name FROM purchase_returns WHERE id = ? AND deleted_at IS NULL';
      const [returnResult] = await connection.query(returnQuery, [id]);

      if (returnResult.length === 0) {
        await connection.rollback();
        return ResponseHandler.notFound(res, '退货单不存在');
      }

      const returnNo = returnResult[0].return_no;
      const warehouseId = returnResult[0].warehouse_id;
      const receiptId = returnResult[0].receipt_id;

      if (!receiptId) {
        throw createValidationError('采购退货单缺少原入库单，不能完成退货');
      }
      if (!warehouseId) {
        throw createValidationError('采购退货单缺少出库仓库，不能完成退货');
      }

      // 通过入库单获取采购订单ID及单号，并加锁校验财务过账状态
      let orderId = null;
      let receiptNo = null;
      const receiptQuery =
        'SELECT order_id, receipt_no FROM purchase_receipts WHERE id = ? AND deleted_at IS NULL AND status = ? FOR UPDATE';
      const [receiptResult] = await connection.query(receiptQuery, [
        receiptId,
        STATUS.PURCHASE_RETURN.COMPLETED,
      ]);
      if (receiptResult.length > 0) {
        orderId = receiptResult[0].order_id;
        receiptNo = receiptResult[0].receipt_no;
        logger.info(`退货单 ${returnNo} 关联的采购订单ID: ${orderId}`);
      } else {
        throw createValidationError('完成状态的原入库单不存在，不能完成退货');
      }
      if (!orderId) {
        throw createValidationError('原入库单缺少采购订单，不能完成退货');
      }

      const InventoryPostingService = require('../../../services/InventoryPostingService');
      await InventoryPostingService.requireApprovedForTransaction(connection, {
        reference_no: receiptNo,
        reference_type: 'purchase_receipt',
      });

      // 获取退货单物料
      const itemsQuery = `SELECT ri.id, ri.return_id, ri.receipt_item_id, ri.material_id, ri.material_code, ri.material_name,
        ri.specification, ri.unit, ri.unit_id, ri.quantity, ri.return_quantity, ri.price, ri.return_reason,
        ri.price AS unit_price, source.batch_number, source.order_item_id
        FROM purchase_return_items ri
        JOIN purchase_receipt_items source ON source.id = ri.receipt_item_id
        WHERE ri.return_id = ?
        ORDER BY ri.id`;
      const [itemsResult] = await connection.query(itemsQuery, [id]);
      if (!itemsResult || itemsResult.length === 0) {
        throw createValidationError('退货单没有明细，不能完成退货');
      }
      await validateReturnItemsAgainstReceipt(
        connection,
        receiptId,
        itemsResult.map((item) => ({
          receiptItemId: item.receipt_item_id,
          returnQuantity: item.return_quantity,
        })),
        Number(id)
      );

      // 完成采购退货必须真实扣减库存；库存不足时直接回滚，不能标记为已完成。
      const {
        executeWithOperationalAndLedgerFallback,
      } = require('../../../utils/operationalStockSql');
      const InventoryService = require('../../../services/InventoryService');
      for (const item of itemsResult) {
        const normalizedBatchNumber =
          item.batch_number && String(item.batch_number).trim()
            ? String(item.batch_number).trim()
            : null;
        if (typeof InventoryService._lockStockLocation === 'function') {
          await InventoryService._lockStockLocation(item.material_id, warehouseId, connection);
        }
        // 获取当前实时业务库存（含待财务过账变动；优先按原收货批次校验）
        const [stockResult] = await executeWithOperationalAndLedgerFallback(
          connection,
          (includePending) => {
            const batchBalanceCond = normalizedBatchNumber
              ? 'AND batch_number = ?'
              : "AND batch_number <> '__LOCATION_LOCK__'";
            const batchPendingCond = normalizedBatchNumber ? 'AND l.batch_number = ?' : '';
            const baseParams = normalizedBatchNumber
              ? [item.material_id, warehouseId, normalizedBatchNumber]
              : [item.material_id, warehouseId];
            const pendingUnion = includePending
              ? `
                UNION ALL
                SELECT l.signed_quantity AS quantity
                FROM inventory_posting_lines l
                JOIN inventory_posting_documents d ON d.id = l.posting_document_id
                WHERE l.material_id = ?
                  AND l.location_id = ?
                  ${batchPendingCond}
                  AND d.finance_status = 'pending'
                  AND d.posting_kind = 'movement'
                  AND l.posted_quantity IS NULL
              `
              : '';
            return {
              sql: `
                SELECT COALESCE(SUM(quantity), 0) as current_quantity
                FROM (
                  SELECT quantity
                  FROM inventory_stock_balances
                  WHERE material_id = ? AND location_id = ? ${batchBalanceCond}
                  ${pendingUnion}
                ) op_return_stock
              `,
              params: includePending ? [...baseParams, ...baseParams] : baseParams,
            };
          },
          () => ({
            sql: normalizedBatchNumber
              ? `
                SELECT COALESCE(SUM(quantity), 0) as current_quantity
                FROM inventory_ledger
                WHERE material_id = ? AND location_id = ? AND batch_number = ?
              `
              : `
                SELECT COALESCE(SUM(quantity), 0) as current_quantity
                FROM inventory_ledger
                WHERE material_id = ? AND location_id = ?
              `,
            params: normalizedBatchNumber
              ? [item.material_id, warehouseId, normalizedBatchNumber]
              : [item.material_id, warehouseId],
          }),
          'query'
        );

        const currentQuantity = parseFloat(stockResult[0].current_quantity) || 0;
        const returnQuantity = parseFloat(item.return_quantity);

        // 确保库存不会变为负数
        if (currentQuantity < returnQuantity) {
          throw createValidationError(
            `物料 ${item.material_name}${normalizedBatchNumber ? `（批次 ${normalizedBatchNumber}）` : ''}库存不足，当前库存: ${currentQuantity}, 退货数量: ${returnQuantity}`
          );
        }

        // 获取物料的单位ID
        const unitQuery = 'SELECT unit_id FROM materials WHERE id = ? AND deleted_at IS NULL';
        const [unitResult] = await connection.query(unitQuery, [item.material_id]);
        const unitId = unitResult.length > 0 ? unitResult[0].unit_id : null;

        // 使用统一的 InventoryService 更新库存，存在原收货明细批次时精确透传 batchNumber
        await InventoryService.updateStock(
          {
            materialId: item.material_id,
            locationId: warehouseId,
            quantity: -returnQuantity, // 退货为负数
            transactionType: 'purchase_return',
            referenceNo: returnNo,
            referenceType: 'purchase_return',
            supplierId: returnResult[0].supplier_id,
            supplierName: returnResult[0].supplier_name,
            operator: getRequestActorLabel(req),
            remark: `采购退货：${returnNo}`,
            unitId,
            unitCost: item.unit_price, // 透传退货单价以保证存货账面精确相减
            ...(normalizedBatchNumber ? { batchNumber: normalizedBatchNumber } : {}),
            transactionDate: returnResult[0].return_date,
            sourceLineKey: `purchase_return:${id}:item:${item.id}`,
            idempotencyKey: `purchase_return:${returnNo}:${item.material_id}:${warehouseId}:${returnQuantity}:${item.id}`,
          },
          connection
        );
        logger.info(
          `✅ 库存扣减成功（统一服务）: 物料ID=${item.material_id}, 退货数量=${returnQuantity}`
        );
      }

      // ✅ 更新采购订单的收货数量和入库数量
      logger.info(`准备更新采购订单 ${orderId} 的收货和入库数量`);

      for (const item of itemsResult) {
        const returnQty = parseFloat(item.return_quantity) || 0;

        if (returnQty > 0) {
          logger.info(
            `扣减采购订单项目：订单ID=${orderId}, 物料ID=${item.material_id}, 退货数量=${returnQty}`
          );

          const [orderItemRows] = await connection.query(
            `SELECT received_quantity, warehoused_quantity
             FROM purchase_order_items
             WHERE order_id = ? AND id = ?
             FOR UPDATE`,
            [orderId, item.order_item_id]
          );

          if (!orderItemRows || orderItemRows.length === 0) {
            throw createValidationError('采购订单项目不存在，不能完成退货：请检查退货明细中的物料');
          }

          const currentReceived = parseFloat(orderItemRows[0].received_quantity) || 0;
          const currentWarehoused = parseFloat(orderItemRows[0].warehoused_quantity) || 0;
          if (currentReceived + 0.0001 < returnQty) {
            throw createValidationError(
              `采购订单已收货数量不足，不能完成退货: 当前已收=${currentReceived}, 退货=${returnQty}`
            );
          }
          if (currentWarehoused + 0.0001 < returnQty) {
            throw createValidationError(
              `采购订单已入库数量不足，不能完成退货: 当前已入库=${currentWarehoused}, 退货=${returnQty}`
            );
          }

          const updateOrderItemQuery = `
            UPDATE purchase_order_items
            SET
              received_quantity = received_quantity - ?,
              warehoused_quantity = warehoused_quantity - ?,
              updated_at = CURRENT_TIMESTAMP
            WHERE order_id = ? AND id = ?
          `;

          await connection.query(updateOrderItemQuery, [
            returnQty,
            returnQty,
            orderId,
            item.order_item_id,
          ]);

          logger.info(`采购订单项目更新成功：已收货和已入库各扣减 ${returnQty}`);
        }
      }

      // 更新采购订单状态
      const PurchaseOrderStatusService = require('../../../services/business/PurchaseOrderStatusService');
      await PurchaseOrderStatusService.updateOrderStatus(orderId, connection);

      logger.info(`采购订单 ${orderId} 状态更新完成`);
    }

    // 更新状态（条件更新防并发重复完成）
    const updateQuery = `
      UPDATE purchase_returns
      SET status = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL AND status = ?
    `;
    const [statusResult] = await connection.query(updateQuery, [newStatus, id, currentStatus]);
    if (!statusResult.affectedRows) {
      throw createValidationError('退货单状态已变更，请刷新后重试');
    }

    let domainEventId = null;
    if (newStatus === STATUS.PURCHASE_RETURN.COMPLETED) {
      domainEventId = await DomainEventService.enqueue(
        'PURCHASE_RETURN_COMPLETED',
        {
          returnId: id,
          currentUserId: req.user?.id || null,
        },
        {
          connection,
          aggregateType: 'purchase_return',
          aggregateId: id,
          dedupKey: `PURCHASE_RETURN_COMPLETED:${id}`,
        }
      );
    }

    await connection.commit();
    DomainEventService.dispatchSoon(domainEventId);

    // 获取更新后的数据（事务已提交，使用全局pool可以读到最新数据）
    const updatedReturn = await getReturnById(id);

    return ResponseHandler.success(res, updatedReturn);
  } catch (error) {
    await connection.rollback();
    logger.error('更新采购退货状态失败:', error);
    const statusCode = error.statusCode || 500;
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    const message = statusCode < 500 && error.message ? error.message : '操作失败';
    return ResponseHandler.error(res, message, errorCode, statusCode, error);
  } finally {
    connection.release();
  }
};

// 通过ID获取采购退货单（内部使用）
const getReturnById = async (id) => {
  // 获取退货单基本信息，关联供应商和仓库表获取名称，获取操作人真实姓名
  const query = `
    SELECT
      r.*,
      s.name as supplier_name,
      l.name as warehouse_name,
      (SELECT u.real_name FROM users u WHERE u.username = r.operator OR u.real_name = r.operator LIMIT 1) as real_name
    FROM purchase_returns r
    LEFT JOIN suppliers s ON r.supplier_id = s.id AND s.deleted_at IS NULL
    LEFT JOIN locations l ON r.warehouse_id = l.id
    WHERE r.id = ? AND r.deleted_at IS NULL
  `;
  const [result] = await pool.query(query, [id]);

  if (result.length === 0) {
    return null;
  }

  const returnData = result[0];

  // 处理操作人真实姓名
  returnData.operator_name = returnData.real_name || returnData.operator || '';

  // 获取退货单物料
  const itemsQuery =
    'SELECT ri.*, source_item.tax_rate FROM purchase_return_items ri LEFT JOIN purchase_receipt_items source_item ON source_item.id = ri.receipt_item_id WHERE ri.return_id = ? ORDER BY ri.id';
  const [itemsResult] = await pool.query(itemsQuery, [id]);

  returnData.items = itemsResult;

  return purchaseReturnMap.toApi(returnData);
};

// 获取采购退货统计信息
const getReturnStats = async (req, res) => {
  try {
    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_return', {
      tableAlias: 'pr',
      ownerAlias: 'purchase_return_stats_scope',
      accessMode: 'read',
    });
    const { buildDateRangeSql } = require('../../../middleware/dataYearScope');
    const dateRange = buildDateRangeSql('pr.return_date', req.query?.startDate, req.query?.endDate);
    const statsQuery = `
      SELECT
        COUNT(*) as total_count,
        COUNT(CASE WHEN pr.status = '${STATUS.PURCHASE_RETURN.DRAFT}' THEN 1 ELSE NULL END) as draft_count,
        COUNT(CASE WHEN pr.status = '${STATUS.PURCHASE_RETURN.CONFIRMED}' THEN 1 ELSE NULL END) as confirmed_count,
        COUNT(CASE WHEN pr.status = '${STATUS.PURCHASE_RETURN.COMPLETED}' THEN 1 ELSE NULL END) as completed_count,
        COUNT(CASE WHEN pr.status = '${STATUS.PURCHASE_RETURN.CANCELLED}' THEN 1 ELSE NULL END) as cancelled_count,
        IFNULL(SUM(CASE WHEN pr.status <> 'cancelled' THEN pr.total_amount ELSE 0 END), 0) as total_amount
      FROM purchase_returns pr
      ${scopeClause.join}
      WHERE pr.deleted_at IS NULL${scopeClause.where}${dateRange.sql}
    `;

    const [statsResult] = await pool.query(statsQuery, [
      ...scopeClause.params,
      ...dateRange.params,
    ]);

    // 计算本月和上月的退货总额
    const currentMonthQuery = `
      SELECT IFNULL(SUM(pr.total_amount), 0) as current_month_amount
      FROM purchase_returns pr
      ${scopeClause.join}
      WHERE pr.return_date >= DATE_FORMAT(CURRENT_DATE, '%Y-%m-01')
        AND pr.return_date < DATE_FORMAT(DATE_ADD(CURRENT_DATE, INTERVAL 1 MONTH), '%Y-%m-01')
        AND pr.status <> 'cancelled'
        AND pr.deleted_at IS NULL${scopeClause.where}
    `;

    const lastMonthQuery = `
      SELECT IFNULL(SUM(pr.total_amount), 0) as last_month_amount
      FROM purchase_returns pr
      ${scopeClause.join}
      WHERE pr.return_date >= DATE_FORMAT(DATE_SUB(CURRENT_DATE, INTERVAL 1 MONTH), '%Y-%m-01')
        AND pr.return_date < DATE_FORMAT(CURRENT_DATE, '%Y-%m-01')
        AND pr.status <> 'cancelled'
        AND pr.deleted_at IS NULL${scopeClause.where}
    `;

    const [currentMonthResult] = await pool.query(currentMonthQuery, scopeClause.params);
    const [lastMonthResult] = await pool.query(lastMonthQuery, scopeClause.params);

    const stats = {
      totalCount: parseInt(statsResult[0].total_count) || 0,
      draftCount: parseInt(statsResult[0].draft_count) || 0,
      confirmedCount: parseInt(statsResult[0].confirmed_count) || 0,
      completedCount: parseInt(statsResult[0].completed_count) || 0,
      cancelledCount: parseInt(statsResult[0].cancelled_count) || 0,
      totalAmount: parseFloat(statsResult[0].total_amount) || 0,
      currentMonthAmount: parseFloat(currentMonthResult[0].current_month_amount) || 0,
      lastMonthAmount: parseFloat(lastMonthResult[0].last_month_amount) || 0,
    };

    return ResponseHandler.success(res, stats);
  } catch (error) {
    logger.error('获取采购退货统计信息失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

module.exports = {
  getReturns,
  getReturn,
  createReturn,
  updateReturn,
  deleteReturn,
  updateReturnStatus,
  getReturnStats,
};
