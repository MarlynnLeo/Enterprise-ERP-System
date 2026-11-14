/**
 * purchaseRequisitionController.js
 * @description 控制器文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const { parsePagination } = require('../../../utils/safePagination');

const db = require('../../../config/db');
const PurchaseRequisitionService = require('../../../services/business/PurchaseRequisitionService');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const { purchaseRequisitionMap } = require('../../../utils/purchase/purchaseFieldMap');
const {
  buildWorkbenchRevision,
  assertWorkbenchRevision,
} = require('../../../utils/workbenchRevision');
const {
  normalizePurchaseDate,
  normalizeRequisitionMaterials,
} = require('../../../utils/purchase/purchaseValidation');
const {
  PURCHASE_REQUISITION_COLUMNS,
  PURCHASE_REQUISITION_ITEMS_COLUMNS,
} = require('../../../utils/purchase/purchaseSqlColumns');

const toNullableInteger = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : null;
};

/**
 * 明细物料字段：兼容 camel（HTTP）与 snake（mapKeysToSnake 后）
 * 历史 bug：mapKeysToSnake 后仍读 materialId → 全部写成 null
 */
const pickMaterialLineFields = (material = {}) => {
  const materialId = toNullableInteger(material.materialId ?? material.material_id ?? material.id);
  const materialCode = material.materialCode ?? material.material_code ?? material.code ?? '';
  const materialName = material.materialName ?? material.material_name ?? material.name ?? '';
  const specification = material.specification ?? material.specs ?? material.material_specs ?? '';
  const unit = material.unit ?? material.unit_name ?? '';
  const unitId = toNullableInteger(material.unitId ?? material.unit_id);
  const quantityRaw = material.quantity ?? material.qty ?? 0;
  const quantity = Number(quantityRaw);
  return {
    materialId,
    materialCode: materialCode ? String(materialCode).trim() : '',
    materialName: materialName ? String(materialName).trim() : '',
    specification: specification ? String(specification).trim() : '',
    unit: unit ? String(unit).trim() : '',
    unitId,
    quantity: Number.isFinite(quantity) ? quantity : 0,
  };
};

const attachOrderedQuantities = async (connection, items) => {
  const requisitionIds = [...new Set(items.map((item) => item.requisition_id))];
  if (!requisitionIds.length) return;
  const placeholders = requisitionIds.map(() => '?').join(',');
  const [orderedRows] = await connection.execute(
    `SELECT po.requisition_id, poi.material_id, SUM(poi.quantity) AS ordered_qty
     FROM purchase_order_items poi
     JOIN purchase_orders po ON poi.order_id = po.id
     WHERE po.requisition_id IN (${placeholders})
       AND po.deleted_at IS NULL AND po.status <> 'cancelled'
     GROUP BY po.requisition_id, poi.material_id`,
    requisitionIds
  );
  const remaining = new Map(
    orderedRows.map((row) => [`${row.requisition_id}:${row.material_id}`, Number(row.ordered_qty)])
  );
  // 同一物料拆成多行时，已采购量按明细顺序分配，不能每行重复计入。
  for (const item of items) {
    const key = `${item.requisition_id}:${item.material_id}`;
    const available = remaining.get(key) || 0;
    item.ordered_quantity = Math.min(Number(item.quantity), available);
    remaining.set(key, Math.max(0, available - item.ordered_quantity));
  }
};

const orderProgress = (items) => {
  const fullyOrdered =
    items.length > 0 &&
    items.every((item) => Number(item.ordered_quantity || 0) + 0.000001 >= Number(item.quantity));
  return {
    is_fully_ordered: fullyOrdered,
    is_partially_ordered: !fullyOrdered && items.some((item) => item.ordered_quantity > 0),
  };
};

// 获取采购申请列表
const getRequisitions = async (req, res) => {
  // DataScope list wired below
  try {
    const {
      page = 1,
      pageSize = 10,
      requisitionNo,
      contractCode,
      keyword,
      requester,
      startDate,
      endDate,
      status,
    } = req.query;
    const pagination = parsePagination(page, pageSize, { defaultPageSize: 10, maxPageSize: 100 });

    const ScopeGuard = require('../../../authorization/ScopeGuard');
    const scopeClause = await ScopeGuard.applyListScope(req, 'purchase_requisition', {
      tableAlias: 'r',
      ownerAlias: 'purchase_requisition_owner_scope',
      accessMode: 'read',
    });

    let query = `
      FROM purchase_requisitions r
      LEFT JOIN users u ON r.requester = u.username
      ${scopeClause.join}
      WHERE r.deleted_at IS NULL
    `;

    const queryParams = [];

    // 关键字同时匹配单号、合同和物料，物料多行只返回一个申请单。
    if (keyword) {
      query += ` AND (r.requisition_number LIKE ? OR r.contract_code LIKE ? OR EXISTS (
        SELECT 1 FROM purchase_requisition_items ri
        WHERE ri.requisition_id = r.id AND (ri.material_name LIKE ? OR ri.material_code LIKE ?)
      ))`;
      queryParams.push(...Array(4).fill(`%${keyword}%`));
    } else {
      // 兼容旧的独立参数
      if (requisitionNo) {
        query += ' AND r.requisition_number LIKE ?';
        queryParams.push(`%${requisitionNo}%`);
      }

      if (contractCode) {
        query += ' AND r.contract_code LIKE ?';
        queryParams.push(`%${contractCode}%`);
      }
    }

    if (requester) {
      query += ' AND r.requester = ?';
      queryParams.push(requester);
    }

    if (startDate) {
      query += ' AND r.request_date >= ?';
      queryParams.push(startDate);
    }

    if (endDate) {
      query += ' AND r.request_date <= ?';
      queryParams.push(endDate);
    }

    if (status || req.query['status[]']) {
      // 处理status[]形式的参数
      const statusArray = Array.isArray(status)
        ? status
        : typeof req.query['status[]'] !== 'undefined'
          ? Array.isArray(req.query['status[]'])
            ? req.query['status[]']
            : [req.query['status[]']]
          : status
            ? [status]
            : null;

      // 过滤掉值为'undefined'的状态
      const validStatusArray = statusArray
        ? [
            ...new Set(
              statusArray
                .filter((s) => s !== 'undefined')
                .flatMap((s) =>
                  s === 'submitted' ? ['submitted', 'pending', 'approved', 'rejected'] : [s]
                )
            ),
          ]
        : [];

      if (validStatusArray && validStatusArray.length > 0) {
        const placeholders = validStatusArray.map(() => '?').join(', ');
        query += ` AND r.status IN (${placeholders})`;
        validStatusArray.forEach((s) => queryParams.push(s));
      }
    }

    // 直接在查询字符串中嵌入LIMIT和OFFSET值
    const limitValue = pagination.limit;
    const offsetValue = pagination.offset;
    query += scopeClause.where || '';
    queryParams.push(...(scopeClause.params || []));
    const [statisticsRows] = await db.pool.execute(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(r.status = 'draft'), 0) AS draftCount,
        COALESCE(SUM(r.status IN ('submitted', 'pending', 'approved', 'rejected')), 0) AS submittedCount,
        COALESCE(SUM(r.status = 'completed'), 0) AS completedCount
       ${query}`,
      queryParams
    );
    const statistics = Object.fromEntries(
      Object.entries(statisticsRows[0]).map(([key, value]) => [key, Number(value)])
    );
    const [rows] = await db.pool.execute(
      `SELECT r.*, u.real_name AS user_real_name ${query}
       ORDER BY r.created_at DESC, r.id DESC LIMIT ${limitValue} OFFSET ${offsetValue}`,
      queryParams
    );

    // 获取申请单的物料详情
    const items = [];
    if (rows.length > 0) {
      const requisitionIds = rows.map((row) => row.id);

      // MySQL不支持ANY操作符，使用IN代替
      const placeholders = requisitionIds.map(() => '?').join(',');
      const itemsQuery = `
        SELECT ri.*, m.specs AS material_specs,
          m.supplier_id AS resolved_supplier_id, s.name AS resolved_supplier_name,
          u.name AS resolved_unit_name
        FROM purchase_requisition_items ri
        LEFT JOIN materials m ON ri.material_id = m.id
        LEFT JOIN suppliers s ON m.supplier_id = s.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE ri.requisition_id IN (${placeholders})
        ORDER BY ri.id
      `;

      const [itemsRows] = await db.pool.execute(itemsQuery, requisitionIds);
      // Use the same field sources and fallbacks as the normal requisition detail.
      items.push(
        ...itemsRows.map((item) => ({
          ...item,
          specification: item.material_specs || item.specification || '',
          supplier_id: item.resolved_supplier_id || null,
          supplier_name: item.resolved_supplier_name || '暂无设置供应商',
          unit: item.unit || item.resolved_unit_name || item.unit_name || '',
        }))
      );

      await attachOrderedQuantities(db.pool, items);
    }

    // 整合申请单及其物料，并确保real_name有值
    const requisitions = rows.map((row) => {
      const requisitionItems = items.filter((item) => item.requisition_id === row.id);

      // 优先使用数据库中的real_name，如果为空则使用关联users表的real_name
      if ((!row.real_name || row.real_name === '') && row.user_real_name) {
        row.real_name = row.user_real_name;
      }

      // 移除查询辅助字段
      delete row.user_real_name;

      // 计算物料数量和总金额
      const materials_count = requisitionItems.length;
      const total_amount = requisitionItems.reduce((sum, item) => {
        return sum + parseFloat(item.estimated_price || 0) * parseFloat(item.quantity || 0);
      }, 0);

      const processedReq = {
        ...row,
        materials: requisitionItems,
        materials_count,
        total_amount: total_amount.toFixed(2),
        ...orderProgress(requisitionItems),
      };

      return processedReq;
    });

    const totalCount = statistics.total;

    const responseData = {
      items: requisitions.map((r) => purchaseRequisitionMap.toApi(r)),
      total: totalCount,
      page: pagination.page,
      pageSize: pagination.pageSize,
      totalPages: Math.ceil(totalCount / pagination.pageSize),
      statistics,
    };

    return ResponseHandler.success(res, responseData);
  } catch (error) {
    logger.error('获取采购申请列表失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 获取采购申请详情
const getRequisition = async (req, res) => {
  let connection;
  let transactionStarted = false;
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (
        !(await ScopeGuard.assertAccess(db.pool, req, 'purchase_requisition', id, {
          accessMode: 'read',
        }))
      ) {
        return ResponseHandler.forbidden(res, '无权访问该采购申请');
      }
    }
  }

  try {
    const { id } = req.params;

    // 获取申请单基本信息
    connection = await db.pool.getConnection();
    await connection.beginTransaction();
    transactionStarted = true;
    const query = `SELECT ${PURCHASE_REQUISITION_COLUMNS} FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR SHARE`;
    const [rows] = await connection.execute(query, [id]);

    if (rows.length === 0) {
      return ResponseHandler.notFound(res, '采购申请不存在');
    }

    const requisition = rows[0];

    // 获取申请单物料，同时获取物料表中的specs字段和供应商信息
    const itemsQuery = `
      SELECT
        ri.*,
        m.specs as material_specs,
        m.supplier_id as resolved_supplier_id,
        s.name as resolved_supplier_name,
        u.name as resolved_unit_name
      FROM
        purchase_requisition_items ri
        LEFT JOIN materials m ON ri.material_id = m.id
        LEFT JOIN suppliers s ON m.supplier_id = s.id
        LEFT JOIN units u ON m.unit_id = u.id
      WHERE
        ri.requisition_id = ?
      ORDER BY
        ri.id
      FOR SHARE
    `;
    const [itemsRows] = await connection.execute(itemsQuery, [id]);
    const workbenchRevision = buildWorkbenchRevision(
      'purchase-requisition',
      requisition,
      itemsRows
    );
    await attachOrderedQuantities(connection, itemsRows);
    Object.assign(requisition, orderProgress(itemsRows));

    // 处理物料数据，优先使用物料表中的specs字段，并添加供应商信息；出参走 FieldMap camel
    requisition.materials = itemsRows.map((item) => ({
      ...item,
      specification: item.material_specs || item.specification || '',
      supplier_id:
        (Object.hasOwn(item, 'resolved_supplier_id')
          ? item.resolved_supplier_id
          : item.supplier_id) || null,
      supplier_name:
        (Object.hasOwn(item, 'resolved_supplier_name')
          ? item.resolved_supplier_name
          : item.supplier_name) || '暂无设置供应商',
      unit: item.unit || item.resolved_unit_name || item.unit_name || '',
    }));

    await connection.commit();
    transactionStarted = false;
    return ResponseHandler.success(res, {
      ...purchaseRequisitionMap.toApi(requisition),
      workbenchRevision,
    });
  } catch (error) {
    if (connection && transactionStarted) {
      await connection.rollback();
      transactionStarted = false;
    }
    logger.error('获取采购申请详情失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  } finally {
    if (connection) {
      if (transactionStarted) await connection.rollback();
      connection.release();
    }
  }
};

const getProductionPlanRequisitionStatus = async (req, res) => {
  try {
    const planId = toNullableInteger(req.query.planId || req.query.plan_id);
    if (!planId) {
      return ResponseHandler.error(res, '缺少生产计划ID', 'VALIDATION_ERROR', 400);
    }

    const materialIds = String(req.query.materialIds || req.query.material_ids || '')
      .split(',')
      .map((id) => toNullableInteger(id))
      .filter(Boolean);

    const queryParams = ['production_plan', planId];
    let materialFilter = '';
    if (materialIds.length > 0) {
      materialFilter = `AND r.source_material_id IN (${materialIds.map(() => '?').join(',')})`;
      queryParams.push(...materialIds);
    }

    const [rows] = await db.pool.execute(
      `SELECT
         r.id,
         r.requisition_number,
         r.status,
         r.source_material_id,
         r.created_at,
         po.id AS order_id,
         po.order_no,
         po.status AS order_status
       FROM purchase_requisitions r
       LEFT JOIN purchase_orders po
         ON po.requisition_id = r.id
        AND po.deleted_at IS NULL
       WHERE r.source_type = ?
         AND r.source_id = ?
         AND r.source_material_id IS NOT NULL
         AND r.status NOT IN ('cancelled', 'rejected')
         AND r.deleted_at IS NULL
         ${materialFilter}
       ORDER BY r.created_at DESC`,
      queryParams
    );

    const statusMap = {};
    for (const row of rows) {
      const key = String(row.source_material_id);
      if (statusMap[key]) continue;
      statusMap[key] = {
        requested: true,
        requisitionId: row.id,
        requestNumber: row.requisition_number,
        requisitionStatus: row.status,
        requestTime: row.created_at,
        orderId: row.order_id || null,
        orderNo: row.order_no || null,
        orderStatus: row.order_status || null,
      };
    }

    return ResponseHandler.success(res, statusMap);
  } catch (error) {
    logger.error('获取生产计划采购申请状态失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 创建采购申请
const createRequisition = async (req, res) => {
  try {
    const requisition = await PurchaseRequisitionService.create(req.body, req);
    return ResponseHandler.success(
      res,
      purchaseRequisitionMap.toApi(requisition),
      requisition.already_exists ? '采购申请已存在' : '创建成功',
      requisition.already_exists ? 200 : 201
    );
  } catch (error) {
    logger.error('创建采购申请失败:', error);
    const statusCode = error.statusCode || 500;
    return ResponseHandler.error(
      res,
      statusCode < 500 ? error.message : '操作失败',
      error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR'),
      statusCode,
      error
    );
  }
};

// 更新采购申请
const updateRequisition = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (!(await ScopeGuard.assertAccess(db.pool, req, 'purchase_requisition', id))) {
        return ResponseHandler.forbidden(res, '无权修改该采购申请');
      }
    }
  }

  let connection;

  try {
    connection = await db.pool.getConnection();
    await connection.beginTransaction();

    const { id } = req.params;
    const rawBody = req.body || {};
    const expectedRevision = Object.hasOwn(rawBody, 'workbenchRevision')
      ? rawBody.workbenchRevision
      : Object.hasOwn(rawBody, 'workbench_revision')
        ? rawBody.workbench_revision
        : undefined;
    const {
      request_date: rawRequestDate,
      contract_code,
      remarks,
      materials: rawMaterials,
      requester,
      real_name,
    } = mapKeysToSnake(rawBody);
    const materials = await normalizeRequisitionMaterials(connection, rawMaterials);
    const requestDate = normalizePurchaseDate(rawRequestDate, '请购日期');

    // 使用请求中提供的requester和real_name，或者从认证信息中获取
    const finalRequester = requester || getRequestActorLabel(req);

    // 获取真实姓名：优先使用前端提供的，其次使用当前认证用户的，最后尝试从数据库中查询
    let finalRealName = real_name || req.user?.real_name || '';

    // 如果没有提供真实姓名但有用户名，尝试从数据库中获取
    if (!finalRealName && finalRequester) {
      const [userRows] = await connection.execute(
        'SELECT real_name FROM users WHERE username = ?',
        [finalRequester]
      );
      if (userRows.length > 0) {
        finalRealName = userRows[0].real_name || '';
      }
    }

    // mapKeysToSnake 后 contractCode → contract_code
    const finalContractCode = contract_code || null;

    // 检查申请单是否存在及其状态
    const checkQuery =
      'SELECT status FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE';
    const [checkRows] = await connection.execute(checkQuery, [id]);

    if (expectedRevision !== undefined) {
      // Locking reads use the current committed content, even if earlier
      // validation established a repeatable-read snapshot in this transaction.
      const [currentRows] = await connection.execute(
        `SELECT ${PURCHASE_REQUISITION_COLUMNS} FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
        [id]
      );
      const [currentItems] = await connection.execute(
        `SELECT ${PURCHASE_REQUISITION_ITEMS_COLUMNS} FROM purchase_requisition_items WHERE requisition_id = ? ORDER BY id FOR UPDATE`,
        [id]
      );
      assertWorkbenchRevision(
        'purchase-requisition',
        expectedRevision,
        currentRows[0] ?? null,
        currentItems
      );
    }

    if (checkRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '采购申请不存在');
    }

    const currentStatus = checkRows[0].status;
    if (!['draft', 'pending', 'submitted', 'approved', 'rejected'].includes(currentStatus)) {
      await connection.rollback();
      return ResponseHandler.error(res, '只能编辑尚未生成采购订单的申请', 'VALIDATION_ERROR', 400);
    }
    // 历史待审核申请可以直接修正，但不能改动已经被有效订单占用的申请明细。
    const [linkedOrders] = await connection.execute(
      `SELECT id FROM purchase_orders WHERE requisition_id = ?
       AND deleted_at IS NULL AND status <> 'cancelled' LIMIT 1 FOR UPDATE`,
      [id]
    );
    if (linkedOrders.length) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '申请已生成采购订单，请在采购订单中修改',
        'VALIDATION_ERROR',
        400
      );
    }

    // 更新采购申请基本信息（添加合同编码字段）
    const updateQuery = `
      UPDATE purchase_requisitions
      SET request_date = ?, contract_code = ?, remarks = ?, real_name = ?, status = 'draft', updated_at = CURRENT_TIMESTAMP
      WHERE id = ? AND deleted_at IS NULL
    `;
    await connection.execute(updateQuery, [
      requestDate,
      finalContractCode,
      remarks !== undefined ? remarks : '',
      finalRealName,
      id,
    ]);

    // 删除原有物料项目
    await connection.execute('DELETE FROM purchase_requisition_items WHERE requisition_id = ?', [
      id,
    ]);

    // 添加新的物料项目
    if (materials && materials.length > 0) {
      const validatedMaterials = [];
      for (const material of materials) {
        const line = pickMaterialLineFields(material);
        if (!line.materialId || !line.materialCode || !line.materialName) {
          // 尝试按 ID 补全
          if (line.materialId) {
            const [rows] = await connection.query(
              'SELECT code, name, specs, unit_id FROM materials WHERE id = ? AND deleted_at IS NULL',
              [line.materialId]
            );
            if (rows[0]) {
              line.materialCode = line.materialCode || rows[0].code || '';
              line.materialName = line.materialName || rows[0].name || '';
              line.specification = line.specification || rows[0].specs || '';
              line.unitId = line.unitId || rows[0].unit_id || null;
            }
          }
        }
        if (!line.materialId || !line.materialCode || !line.materialName) {
          throw Object.assign(
            new Error(
              `请购物料“${line.materialCode || line.materialName || '所选物料'}”资料不完整，请编辑申请单后重新选择有效物料`
            ),
            { statusCode: 400, code: 'VALIDATION_ERROR' }
          );
        }
        if (!(line.quantity > 0)) {
          throw Object.assign(new Error(`物料 ${line.materialCode} 数量必须大于0`), {
            statusCode: 400,
            code: 'VALIDATION_ERROR',
          });
        }
        validatedMaterials.push(line);
      }

      const insertItemsQuery = `
        INSERT INTO purchase_requisition_items
        (requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `;

      for (const material of validatedMaterials) {
        const params = [
          id,
          material.materialId,
          material.materialCode || '',
          material.materialName || '',
          material.specification || '',
          material.unit || '',
          material.unitId,
          material.quantity || 0,
        ];

        // 检查参数，确保没有undefined值
        if (params.some((param) => param === undefined)) {
          logger.error('检测到undefined参数值:', params);
          throw new Error('物料项目参数包含undefined值');
        }

        await connection.execute(insertItemsQuery, params);
      }
    }

    await connection.commit();

    // 获取更新后的申请单信息
    const updatedRequisition = await getRequisitionById(id);

    return ResponseHandler.success(res, updatedRequisition);
  } catch (error) {
    if (connection) await connection.rollback();
    logger.error('更新采购申请失败:', error);
    return ResponseHandler.error(
      res,
      error.statusCode < 500 ? error.message : '操作失败',
      error.code || 'OPERATION_ERROR',
      error.statusCode || 500,
      error
    );
  } finally {
    if (connection) connection.release();
  }
};

// 删除采购申请
const deleteRequisition = async (req, res) => {
  try {
    await PurchaseRequisitionService.delete(req.params.id, req);
    return ResponseHandler.success(res, null, '采购申请删除成功');
  } catch (error) {
    logger.error('删除采购申请失败:', error);
    const statusCode = error.statusCode || 500;
    return ResponseHandler.error(
      res,
      statusCode < 500 ? error.message : '操作失败',
      error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR'),
      statusCode,
      error
    );
  }
};

// 更新采购申请状态
const updateRequisitionStatus = async (req, res) => {
  {
    const { id } = req.params;
    if (id !== null && id !== undefined && id !== '') {
      const ScopeGuard = require('../../../authorization/ScopeGuard');
      if (!(await ScopeGuard.assertAccess(db.pool, req, 'purchase_requisition', id))) {
        return ResponseHandler.forbidden(res, '无权变更该采购申请状态');
      }
    }
  }

  let connection;

  try {
    connection = await db.pool.getConnection();
    await connection.beginTransaction();

    const { id } = req.params;
    const { newStatus } = req.body;

    // 提交是唯一的状态操作，完成状态由实际生成的订单数量决定。
    if (newStatus !== 'submitted') {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '仅支持提交采购申请并生成采购订单',
        'VALIDATION_ERROR',
        400
      );
    }

    // 检查申请单是否存在
    const checkQuery =
      'SELECT status FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE';
    const [checkRows] = await connection.execute(checkQuery, [id]);

    if (checkRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.notFound(res, '采购申请不存在');
    }

    const currentStatus = checkRows[0].status;

    // 旧流程遗留的申请可以直接提交；completed 重试按剩余数量补单，不重复创建。
    if (
      !['draft', 'pending', 'submitted', 'approved', 'rejected', 'completed'].includes(
        currentStatus
      )
    ) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `当前状态 [${currentStatus}] 不允许提交采购申请`,
        'VALIDATION_ERROR',
        400
      );
    }

    const [submissionItems] = await connection.query(
      'SELECT material_id, quantity FROM purchase_requisition_items WHERE requisition_id = ? FOR UPDATE',
      [id]
    );
    await normalizeRequisitionMaterials(connection, submissionItems);
    await connection.execute(
      "UPDATE purchase_requisitions SET status = 'submitted', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
      [id]
    );
    const {
      generateOrdersFromRequisition,
    } = require('../../../services/business/RequisitionAutoOrderService');
    const generatedOrders = await generateOrdersFromRequisition(
      id,
      connection,
      req.user?.userId || req.user?.id
    );

    // 在同一事务中读取结果；生成、关联或状态同步失败时一并回滚。
    const [updatedRows] = await connection.execute(
      'SELECT id, requisition_number, request_date, requester, contract_code, real_name, remarks, status, source_type, source_id, source_material_id, created_at, updated_at, deleted_at FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL',
      [id]
    );
    await connection.commit();

    // 如果生成了采购订单，在响应中包含生成的订单信息
    const response = {
      ...updatedRows[0],
      generated_orders: generatedOrders,
    };

    return ResponseHandler.success(res, response, '提交成功，采购订单已生成');
  } catch (error) {
    if (connection) await connection.rollback();
    logger.error('更新采购申请状态失败:', error);
    const msg = error?.message || '操作失败';
    const status = error?.statusCode || (error?.code === 'VALIDATION_ERROR' ? 400 : 500);
    const code = error?.code || (status < 500 ? 'VALIDATION_ERROR' : 'OPERATION_ERROR');
    return ResponseHandler.error(res, msg, code, status, error);
  } finally {
    if (connection) connection.release();
  }
};

// 通过ID获取采购申请（内部使用）
const getRequisitionById = (id) => PurchaseRequisitionService.getById(id);

// 获取采购申请物料项目
const getRequisitionItems = async (req, res) => {
  try {
    const { id } = req.params;

    const query = `
      SELECT ri.*, m.specs as material_specs
      FROM purchase_requisition_items ri
      LEFT JOIN materials m ON ri.material_id = m.id
      WHERE ri.requisition_id = ?
      ORDER BY ri.id
    `;

    const [rows] = await db.pool.execute(query, [id]);

    const items = rows.map((item) => ({
      ...item,
      specification: item.material_specs || item.specification || '',
    }));

    return ResponseHandler.success(res, items);
  } catch (error) {
    logger.error('获取采购申请物料项目失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 创建采购申请物料项目
const createRequisitionItem = async (req, res) => {
  try {
    const { id } = req.params;
    const { material_id, material_code, material_name, specification, unit, unit_id, quantity } =
      mapKeysToSnake(req.body || {});

    const query = `
      INSERT INTO purchase_requisition_items
      (requisition_id, material_id, material_code, material_name, specification, unit, unit_id, quantity)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const [result] = await db.pool.execute(query, [
      id,
      material_id,
      material_code,
      material_name,
      specification,
      unit,
      unit_id,
      quantity,
    ]);

    ResponseHandler.success(
      res,
      { id: result.insertId, message: '物料项目创建成功' },
      '创建成功',
      201
    );
  } catch (error) {
    logger.error('创建采购申请物料项目失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 更新采购申请物料项目
const updateRequisitionItem = async (req, res) => {
  try {
    const { itemId } = req.params;
    const { material_id, material_code, material_name, specification, unit, unit_id, quantity } =
      mapKeysToSnake(req.body || {});

    const query = `
      UPDATE purchase_requisition_items
      SET material_id = ?, material_code = ?, material_name = ?, specification = ?, unit = ?, unit_id = ?, quantity = ?
      WHERE id = ?
    `;

    await db.pool.execute(query, [
      material_id,
      material_code,
      material_name,
      specification,
      unit,
      unit_id,
      quantity,
      itemId,
    ]);

    return ResponseHandler.success(res, null, '物料项目更新成功');
  } catch (error) {
    logger.error('更新采购申请物料项目失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

// 删除采购申请物料项目
const deleteRequisitionItem = async (req, res) => {
  try {
    const { itemId } = req.params;

    const query = 'DELETE FROM purchase_requisition_items WHERE id = ?';
    await db.pool.execute(query, [itemId]);

    return ResponseHandler.success(res, null, '物料项目删除成功');
  } catch (error) {
    logger.error('删除采购申请物料项目失败:', error);
    return ResponseHandler.error(res, '操作失败', 'OPERATION_ERROR', 500, error);
  }
};

module.exports = {
  getRequisitions,
  getRequisition,
  getProductionPlanRequisitionStatus,
  createRequisition,
  updateRequisition,
  deleteRequisition,
  updateRequisitionStatus,
  getRequisitionItems,
  createRequisitionItem,
  updateRequisitionItem,
  deleteRequisitionItem,
};
