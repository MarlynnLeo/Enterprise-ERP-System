const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const db = require('../../../config/db');
const purchaseModel = require('../../../models/purchase');
const { CodeGenerators } = require('../../../utils/codeGenerator');
const FinanceIntegrationService = require('../../../services/external/FinanceIntegrationService');
const InventoryService = require('../../../services/InventoryService');
const { safeString, safeNumber } = require('../../../utils/typeHelper');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const {
  getProcessingValidationError,
  getValidSupplier,
  validateProcessingReferences,
  STATUS,
  PROCESSING_STATUS_TRANSITIONS,
  classifyStatusUpdateError,
  getMaterialWarehouseContext,
} = require('./shared');

const getOutsourcedSupplierOptions = async (req, res) => {
  try {
    const keyword = String(req.query.keyword || '').trim();
    const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
      defaultPageSize: 50,
      maxPageSize: 100,
    });
    const where = ['status = 1', 'deleted_at IS NULL'];
    const params = [];

    if (keyword) {
      where.push('(code LIKE ? OR name LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`);
    }

    const whereSql = where.join(' AND ');
    const [countRows] = await db.pool.execute(
      `SELECT COUNT(*) AS total FROM suppliers WHERE ${whereSql}`,
      params
    );
    const query = appendPaginationSQL(
      `SELECT id, code, name, contact_person, contact_phone
         FROM suppliers
        WHERE ${whereSql}
        ORDER BY name ASC, id ASC`,
      pagination.pageSize,
      pagination.offset
    );
    const [rows] = await db.pool.execute(query, params);

    return ResponseHandler.paginated(
      res,
      rows,
      Number(countRows[0]?.total || 0),
      pagination.page,
      pagination.pageSize,
      '获取委外加工厂选项成功'
    );
  } catch (error) {
    logger.error('获取委外加工厂选项失败:', error);
    return ResponseHandler.error(res, '获取委外加工厂选项失败', 'SERVER_ERROR', 500, error);
  }
};

const getOutsourcedMaterialOptions = async (req, res) => {
  try {
    const keyword = String(req.query.keyword || '').trim();
    const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
      defaultPageSize: 50,
      maxPageSize: 100,
    });
    const where = ['m.status = 1', 'm.deleted_at IS NULL'];
    const params = [];

    if (keyword) {
      where.push('(m.code LIKE ? OR m.name LIKE ? OR m.specs LIKE ? OR m.drawing_no LIKE ?)');
      const search = `%${keyword}%`;
      params.push(search, search, search, search);
    }

    const whereSql = where.join(' AND ');
    const [countRows] = await db.pool.execute(
      `SELECT COUNT(*) AS total FROM materials m WHERE ${whereSql}`,
      params
    );
    const query = appendPaginationSQL(
      `SELECT m.id, m.code, m.name, m.specs AS specification,
              m.unit_id, u.name AS unit_name, m.material_type
         FROM materials m
         LEFT JOIN units u ON u.id = m.unit_id
        WHERE ${whereSql}
        ORDER BY m.code ASC, m.id ASC`,
      pagination.pageSize,
      pagination.offset
    );
    const [rows] = await db.pool.execute(query, params);

    return ResponseHandler.paginated(
      res,
      rows,
      Number(countRows[0]?.total || 0),
      pagination.page,
      pagination.pageSize,
      '获取委外物料选项成功'
    );
  } catch (error) {
    logger.error('获取委外物料选项失败:', error);
    return ResponseHandler.error(res, '获取委外物料选项失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取委外加工单列表
 */
const getProcessings = async (req, res) => {
  try {
    const {
      page = 1,
      processing_no = req.query.processingNo || '',
      supplier_name = req.query.supplierName || '',
      keyword = '',
      status = '',
      start_date = req.query.startDate || '',
      end_date = req.query.endDate || '',
    } = req.query;

    // 统一使用pageSize，兼容limit参数
    const pagination = parsePagination(page, req.query.pageSize ?? req.query.limit, {
      defaultPageSize: 10,
      maxPageSize: 100,
    });
    const actualPageSize = pagination.pageSize;

    let query = `
      SELECT id, processing_no, processing_date, supplier_id, supplier_name, expected_delivery_date, contact_person, contact_phone, total_amount, remarks, status, created_at, updated_at, confirmed_at, location_id, warehouse_name FROM outsourced_processings
      WHERE 1=1
    `;

    const params = [];

    if (processing_no) {
      query += ' AND processing_no LIKE ?';
      params.push(`%${processing_no}%`);
    }

    if (supplier_name) {
      query += ' AND supplier_name LIKE ?';
      params.push(`%${supplier_name}%`);
    }

    if (keyword) {
      query += ` AND (
        processing_no LIKE ?
        OR EXISTS (
          SELECT 1 FROM outsourced_processing_materials opm
           WHERE opm.processing_id = outsourced_processings.id
             AND (opm.material_name LIKE ? OR opm.material_code LIKE ?)
        )
      )`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }

    if (start_date && end_date) {
      query += ' AND processing_date BETWEEN ? AND ?';
      params.push(start_date, end_date);
    }

    // 获取总数
    const [countResult] = await db.pool.execute(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(status='pending'), 0) AS pendingCount,
        COALESCE(SUM(status='confirmed'), 0) AS confirmedCount,
        COALESCE(SUM(status='in_progress'), 0) AS inProgressCount,
        COALESCE(SUM(status='completed'), 0) AS completedCount,
        COALESCE(SUM(status='cancelled'), 0) AS cancelledCount
       FROM (${query}) AS countTable`,
      params
    );

    const total = countResult[0].total;

    // 转换分页参数为整数
    const pageInt = pagination.page;
    const offset = pagination.offset;

    // 使用统一分页工具追加 LIMIT/OFFSET
    query = appendPaginationSQL(query + ' ORDER BY id DESC', actualPageSize, offset);

    // 使用原始参数数组，不添加分页参数
    const [rows] = await db.pool.execute(query, params);

    // 返回前端期望的格式
    return ResponseHandler.paginated(
      res,
      rows,
      total,
      pageInt,
      actualPageSize,
      '获取委外加工单列表成功',
      { statistics: countResult[0] }
    );
  } catch (error) {
    logger.error('获取委外加工单列表失败:', error);
    ResponseHandler.error(res, '获取委外加工单列表失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取单个委外加工单详情
 */
const getProcessing = async (req, res) => {
  try {
    const { id } = req.params;

    // 获取加工单主信息
    const [processing] = await db.pool.execute(
      `SELECT op.id, op.processing_no, op.processing_date, op.supplier_id, op.supplier_name,
              op.expected_delivery_date, op.contact_person, op.contact_phone, op.total_amount,
              op.remarks, op.status, op.created_at, op.updated_at, op.confirmed_at,
              op.location_id, op.warehouse_name,
              (SELECT d.finance_status FROM inventory_posting_documents d
                WHERE d.source_type = 'outsourced_processing_material' AND d.source_id = op.id
                  AND d.posting_kind = 'movement'
                ORDER BY d.posting_sequence DESC, d.id DESC LIMIT 1) AS finance_status
         FROM outsourced_processings op WHERE op.id = ?`,
      [id]
    );

    if (processing.length === 0) {
      return ResponseHandler.error(res, '委外加工单不存在', 'NOT_FOUND', 404);
    }

    // 获取发料信息
    const [materials] = await db.pool.execute(
      `SELECT opm.id, opm.processing_id, opm.material_id, opm.material_code, opm.material_name,
              COALESCE(NULLIF(opm.specification, ''), m.specs, '') AS specification,
              COALESCE(NULLIF(opm.unit, ''), u.name, '') AS unit,
              opm.unit_id, opm.quantity, opm.remark, opm.created_at, opm.updated_at
         FROM outsourced_processing_materials opm
         LEFT JOIN materials m ON m.id = opm.material_id
         LEFT JOIN units u ON u.id = COALESCE(NULLIF(opm.unit_id, 0), m.unit_id)
        WHERE opm.processing_id = ?`,
      [id]
    );

    // 获取成品信息
    const [products] = await db.pool.execute(
      `SELECT opp.id, opp.processing_id, opp.product_id, opp.product_code, opp.product_name,
              COALESCE(NULLIF(opp.specification, ''), m.specs, '') AS specification,
              COALESCE(NULLIF(opp.unit, ''), u.name, '') AS unit,
              opp.unit_id, opp.quantity, opp.unit_price, opp.total_price,
              opp.remark, opp.created_at, opp.updated_at
         FROM outsourced_processing_products opp
         LEFT JOIN materials m ON m.id = opp.product_id
         LEFT JOIN units u ON u.id = COALESCE(NULLIF(opp.unit_id, 0), m.unit_id)
        WHERE opp.processing_id = ?`,
      [id]
    );

    const [receivedRows] = await db.pool.execute(
      `SELECT opri.product_id,
              COALESCE(SUM(opri.actual_quantity), 0) AS received_quantity
         FROM outsourced_processing_receipt_items opri
         INNER JOIN outsourced_processing_receipts opr
           ON opr.id = opri.receipt_id
        WHERE opr.processing_id = ?
          AND opr.status <> 'cancelled'
        GROUP BY opri.product_id`,
      [id]
    );
    const receivedByProductId = new Map(
      receivedRows.map((row) => [Number(row.product_id), Number(row.received_quantity || 0)])
    );
    const productsWithReceivableQuantity = products.map((product) => {
      const quantity = Number(product.quantity || 0);
      const receivedQuantity = receivedByProductId.get(Number(product.product_id)) || 0;
      return {
        ...product,
        received_quantity: receivedQuantity,
        receivable_quantity: Math.max(quantity - receivedQuantity, 0),
      };
    });

    return ResponseHandler.success(res, {
      ...processing[0],
      materials,
      products: productsWithReceivableQuantity,
    });
  } catch (error) {
    logger.error('获取委外加工单详情失败:', error);
    ResponseHandler.error(res, '获取委外加工单详情失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 创建委外加工单
 */
const createProcessing = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const {
      processing_date,
      supplier_id,
      supplier_name,
      expected_delivery_date,
      contact_person,
      contact_phone,
      remarks,
      materials,
      products,
    } = mapKeysToSnake(req.body || {});

    const validationError = getProcessingValidationError({
      processing_date,
      supplier_id,
      supplier_name,
      expected_delivery_date,
      materials,
      products,
    });
    if (validationError) {
      await connection.rollback();
      return ResponseHandler.error(res, validationError, 'VALIDATION_ERROR', 400);
    }

    const supplier = await getValidSupplier(connection, supplier_id);
    if (!supplier) {
      await connection.rollback();
      return ResponseHandler.error(res, '加工厂不存在或已停用', 'VALIDATION_ERROR', 400);
    }

    let normalizedProcessing;
    try {
      normalizedProcessing = await validateProcessingReferences(connection, materials, products);
    } catch (error) {
      await connection.rollback();
      return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }

    // 生成加工单号
    const processing_no = await purchaseModel.generateProcessingNo();

    // 计算总金额，确保不会有NaN
    const total_amount = normalizedProcessing.products.reduce(
      (sum, product) => sum + Number(product.total_price || 0),
      0
    );

    // 插入加工单主表，确保所有值都是安全的
    const [result] = await connection.execute(
      `INSERT INTO outsourced_processings (
        processing_no, processing_date, supplier_id, supplier_name,
        expected_delivery_date, contact_person, contact_phone,
        total_amount, remarks, status
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
      [
        safeString(processing_no),
        safeString(processing_date),
        safeNumber(supplier.id),
        safeString(supplier.name),
        safeString(expected_delivery_date),
        safeString(contact_person),
        safeString(contact_phone),
        safeNumber(total_amount),
        safeString(remarks),
      ]
    );

    const processing_id = result.insertId;

    // 批量插入发料明细
    if (normalizedProcessing.materials.length > 0) {
      const matPlaceholders = normalizedProcessing.materials
        .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .join(', ');
      const matValues = normalizedProcessing.materials.flatMap((m) => [
        processing_id,
        safeNumber(m.material_id),
        safeString(m.material_code),
        safeString(m.material_name),
        safeString(m.specification),
        safeString(m.unit),
        safeNumber(m.unit_id),
        safeNumber(m.quantity || 0),
        safeString(m.remark),
      ]);
      await connection.execute(
        `INSERT INTO outsourced_processing_materials (
          processing_id, material_id, material_code, material_name,
          specification, unit, unit_id, quantity, remark
        ) VALUES ${matPlaceholders}`,
        matValues
      );
    }

    // 批量插入成品明细
    if (normalizedProcessing.products.length > 0) {
      const prodPlaceholders = normalizedProcessing.products
        .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .join(', ');
      const prodValues = normalizedProcessing.products.flatMap((p) => [
        processing_id,
        safeNumber(p.product_id),
        safeString(p.product_code),
        safeString(p.product_name),
        safeString(p.specification),
        safeString(p.unit),
        safeNumber(p.unit_id),
        safeNumber(p.quantity || 0),
        safeNumber(p.unit_price || 0),
        safeNumber(p.total_price || 0),
        safeString(p.remark),
      ]);
      await connection.execute(
        `INSERT INTO outsourced_processing_products (
          processing_id, product_id, product_code, product_name,
          specification, unit, unit_id, quantity, unit_price, total_price, remark
        ) VALUES ${prodPlaceholders}`,
        prodValues
      );
    }

    await connection.commit();

    ResponseHandler.success(res, { id: processing_id, processing_no }, '委外加工单创建成功', 201);
  } catch (error) {
    await connection.rollback();
    logger.error('创建委外加工单失败:', error);
    ResponseHandler.error(res, '创建委外加工单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新委外加工单
 */
const updateProcessing = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const {
      processing_date,
      supplier_id,
      supplier_name,
      expected_delivery_date,
      contact_person,
      contact_phone,
      remarks,
      location_id,
      warehouse_name,
      materials,
      products,
    } = mapKeysToSnake(req.body || {});

    const validationError = getProcessingValidationError({
      processing_date,
      supplier_id,
      supplier_name,
      expected_delivery_date,
      materials,
      products,
    });
    if (validationError) {
      await connection.rollback();
      return ResponseHandler.error(res, validationError, 'VALIDATION_ERROR', 400);
    }

    const supplier = await getValidSupplier(connection, supplier_id);
    if (!supplier) {
      await connection.rollback();
      return ResponseHandler.error(res, '加工厂不存在或已停用', 'VALIDATION_ERROR', 400);
    }

    let normalizedProcessing;
    try {
      normalizedProcessing = await validateProcessingReferences(connection, materials, products);
    } catch (error) {
      await connection.rollback();
      return ResponseHandler.error(res, error.message, 'VALIDATION_ERROR', 400);
    }

    // 检查加工单是否存在且状态为待出库(pending)
    const [existingProcessing] = await connection.execute(
      'SELECT status FROM outsourced_processings WHERE id = ?',
      [id]
    );

    if (existingProcessing.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外加工单不存在', 'NOT_FOUND', 404);
    }

    if (existingProcessing[0].status !== 'pending') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能修改待出库状态的加工单', 'VALIDATION_ERROR', 400);
    }

    // 计算总金额
    const total_amount = normalizedProcessing.products.reduce(
      (sum, product) => sum + Number(product.total_price || 0),
      0
    );

    // 更新加工单主表
    await connection.execute(
      `UPDATE outsourced_processings SET
        processing_date = ?, supplier_id = ?, supplier_name = ?,
        expected_delivery_date = ?, contact_person = ?, contact_phone = ?,
        location_id = ?, warehouse_name = ?, total_amount = ?, remarks = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        safeString(processing_date),
        safeNumber(supplier.id),
        safeString(supplier.name),
        safeString(expected_delivery_date),
        safeString(contact_person),
        safeString(contact_phone),
        safeNumber(location_id),
        safeString(warehouse_name),
        safeNumber(total_amount),
        safeString(remarks),
        id,
      ]
    );

    // 删除旧的发料明细
    await connection.execute(
      'DELETE FROM outsourced_processing_materials WHERE processing_id = ?',
      [id]
    );

    // 删除旧的成品明细
    await connection.execute('DELETE FROM outsourced_processing_products WHERE processing_id = ?', [
      id,
    ]);

    // 批量插入新的发料明细
    if (normalizedProcessing.materials.length > 0) {
      const matPlaceholders = normalizedProcessing.materials
        .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .join(', ');
      const matValues = normalizedProcessing.materials.flatMap((m) => [
        id,
        safeNumber(m.material_id),
        safeString(m.material_code),
        safeString(m.material_name),
        safeString(m.specification),
        safeString(m.unit),
        safeNumber(m.unit_id),
        safeNumber(m.quantity || 0),
        safeString(m.remark),
      ]);
      await connection.execute(
        `INSERT INTO outsourced_processing_materials (
          processing_id, material_id, material_code, material_name,
          specification, unit, unit_id, quantity, remark
        ) VALUES ${matPlaceholders}`,
        matValues
      );
    }

    // 批量插入新的成品明细
    if (normalizedProcessing.products.length > 0) {
      const prodPlaceholders = normalizedProcessing.products
        .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .join(', ');
      const prodValues = normalizedProcessing.products.flatMap((p) => [
        id,
        safeNumber(p.product_id),
        safeString(p.product_code),
        safeString(p.product_name),
        safeString(p.specification),
        safeString(p.unit),
        safeNumber(p.unit_id),
        safeNumber(p.quantity || 0),
        safeNumber(p.unit_price || 0),
        safeNumber(p.total_price || 0),
        safeString(p.remark),
      ]);
      await connection.execute(
        `INSERT INTO outsourced_processing_products (
          processing_id, product_id, product_code, product_name,
          specification, unit, unit_id, quantity, unit_price, total_price, remark
        ) VALUES ${prodPlaceholders}`,
        prodValues
      );
    }

    await connection.commit();

    ResponseHandler.success(res, null, '委外加工单更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新委外加工单失败:', error);
    ResponseHandler.error(res, '更新委外加工单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 删除委外加工单
 */
const deleteProcessing = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;

    // 检查加工单是否存在且状态为待确认
    const [existingProcessing] = await connection.execute(
      'SELECT status FROM outsourced_processings WHERE id = ?',
      [id]
    );

    if (existingProcessing.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外加工单不存在', 'NOT_FOUND', 404);
    }

    if (existingProcessing[0].status !== 'pending') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能删除待确认状态的加工单', 'VALIDATION_ERROR', 400);
    }

    // 删除相关明细记录
    await connection.execute(
      'DELETE FROM outsourced_processing_materials WHERE processing_id = ?',
      [id]
    );

    await connection.execute('DELETE FROM outsourced_processing_products WHERE processing_id = ?', [
      id,
    ]);

    // 删除主表记录
    await connection.execute('DELETE FROM outsourced_processings WHERE id = ?', [id]);

    await connection.commit();

    ResponseHandler.success(res, null, '委外加工单删除成功');
  } catch (error) {
    await connection.rollback();
    logger.error('删除委外加工单失败:', error);
    ResponseHandler.error(res, '删除委外加工单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新委外加工单状态
 */
const updateProcessingStatus = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { status } = req.body;

    // 初始化warnings数组
    const warnings = [];

    if (!Object.prototype.hasOwnProperty.call(PROCESSING_STATUS_TRANSITIONS, status)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态值', 'VALIDATION_ERROR', 400);
    }

    // 检查加工单是否存在
    const [existingProcessing] = await connection.execute(
      'SELECT id, processing_no, processing_date, supplier_id, supplier_name, expected_delivery_date, contact_person, contact_phone, total_amount, remarks, status, created_at, updated_at, confirmed_at, location_id, warehouse_name FROM outsourced_processings WHERE id = ? FOR UPDATE',
      [id]
    );

    if (existingProcessing.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外加工单不存在', 'NOT_FOUND', 404);
    }

    const currentStatus = existingProcessing[0].status;
    let canRetryRejectedPosting = false;
    if (['confirmed', 'in_progress'].includes(status) && currentStatus === status) {
      const [latestPostingRows] = await connection.execute(
        `SELECT finance_status
           FROM inventory_posting_documents
          WHERE source_type = 'outsourced_processing_material'
            AND (source_id = ? OR source_no = ?)
            AND posting_kind = 'movement'
          ORDER BY posting_sequence DESC, id DESC
          LIMIT 1`,
        [Number(id), existingProcessing[0].processing_no]
      );
      canRetryRejectedPosting = latestPostingRows[0]?.finance_status === 'rejected';
    }
    if (currentStatus === status && !canRetryRejectedPosting) {
      await connection.rollback();
      return ResponseHandler.success(res, { warnings: [] }, '委外加工单状态未变化');
    }

    if (!PROCESSING_STATUS_TRANSITIONS[currentStatus]?.has(status) && !canRetryRejectedPosting) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `委外加工单不能从 ${currentStatus} 变更为 ${status}`,
        'VALIDATION_ERROR',
        400
      );
    }

    if (status === 'cancelled') {
      const [activeReceipts] = await connection.execute(
        `SELECT id, receipt_no, status
           FROM outsourced_processing_receipts
          WHERE processing_id = ? AND status <> 'cancelled'
          LIMIT 1
          FOR UPDATE`,
        [id]
      );
      if (activeReceipts.length > 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `存在未取消的委外入库单 ${activeReceipts[0].receipt_no}，不能取消加工单`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    // 更新加工单状态
    await connection.execute(
      'UPDATE outsourced_processings SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [status, id]
    );

    // 如果从待出库(pending)状态执行发料出库(进入已确认或加工中)，则扣减发料原材料库存
    const isOutboundFromPending =
      (currentStatus === STATUS.PROCESSING.PENDING &&
        [STATUS.PROCESSING.CONFIRMED, STATUS.PROCESSING.IN_PROGRESS].includes(status)) ||
      (currentStatus === status && canRetryRejectedPosting);

    if (isOutboundFromPending) {
      // 获取发料明细
      const [materials] = await connection.execute(
        'SELECT id, processing_id, material_id, material_code, material_name, specification, unit, unit_id, quantity, remark, created_at, updated_at FROM outsourced_processing_materials WHERE processing_id = ?',
        [id]
      );
      const warehouseContext = await getMaterialWarehouseContext(
        connection,
        materials.map((material) => material.material_id)
      );

      // 减少每个发料物料的库存
      for (const material of materials) {
        const materialInfo = warehouseContext.materialInfoById.get(Number(material.material_id));
        const usedWarehouseId = materialInfo.locationId;
        const warehouseName = warehouseContext.warehouseById.get(Number(usedWarehouseId))?.name;

        try {
          // 出库不指定批次：由 InventoryService 按 FIFO 自动拆批写台账
          await InventoryService.updateStock(
            {
              materialId: material.material_id,
              locationId: usedWarehouseId,
              quantity: -parseFloat(material.quantity), // 出库为负数
              transactionType: 'outsourced_outbound',
              referenceNo: existingProcessing[0].processing_no,
              referenceType: 'outsourced_processing_material',
              sourceId: Number(id),
              operator: getRequestActorLabel(req),
              remark: `委外加工发料 ${existingProcessing[0].processing_no}`,
              unitId: material.unit_id,
              warehouseName,
              // 不传 batchNumber → FIFO 拆批；幂等键按物料行防重
              sourceLineKey: `outsourced_processing_material:${id}:item:${material.id}`,
              idempotencyKey: `outsourced_outbound:${existingProcessing[0].processing_no}:${material.material_id}:${usedWarehouseId}:${material.id}`,
            },
            connection
          );
          logger.info(
            `Outsourced issue stock deducted: materialId=${material.material_id}, quantity=${material.quantity}`
          );
        } catch (stockError) {
          warnings.push(`物料 ${material.material_name} 扣减失败: ${stockError.message}`);
          throw stockError; // 抛出错误以回滚事务，防止发料不成功却更新状态
        }
      }

      // 外委发料库存完成后只冻结过账快照；财务凭证由库存过账审核事件生成。
      await FinanceIntegrationService.generateOutsourcedIssueEntry(
        existingProcessing[0],
        materials,
        connection,
        { deferUntilInventoryApproval: true }
      );

      // ✅ 自动生成对应的委外入库单（进入待入库状态，收货时直接在委外入库单操作）
      try {
        const [existingReceipts] = await connection.execute(
          'SELECT id FROM outsourced_processing_receipts WHERE processing_id = ? AND status <> "cancelled" LIMIT 1',
          [id]
        );

        if (existingReceipts.length === 0) {
          const [products] = await connection.execute(
            'SELECT product_id, product_code, product_name, specification, unit, unit_id, quantity, unit_price, total_price FROM outsourced_processing_products WHERE processing_id = ?',
            [id]
          );
          const receiptWarehouseContext = await getMaterialWarehouseContext(
            connection,
            products.map((product) => product.product_id)
          );

          const receiptNo = await CodeGenerators.generateProcessingReceiptCode(connection);
          const today = new Date().toISOString().slice(0, 10);

          const [receiptInsert] = await connection.execute(
            `INSERT INTO outsourced_processing_receipts (
              receipt_no, processing_id, processing_no, supplier_id, supplier_name,
              location_id, warehouse_name, receipt_date, operator, remarks, status
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [
              safeString(receiptNo),
              safeNumber(id),
              safeString(existingProcessing[0].processing_no),
              safeNumber(existingProcessing[0].supplier_id),
              safeString(existingProcessing[0].supplier_name),
              safeNumber(receiptWarehouseContext.primaryLocationId),
              safeString(receiptWarehouseContext.headerWarehouseName),
              today,
              getRequestActorLabel(req),
              `由委外加工单 ${existingProcessing[0].processing_no} 发料出库自动生成`,
            ]
          );
          const newReceiptId = receiptInsert.insertId;

          for (const prod of products) {
            const qty = safeNumber(prod.quantity || 0);
            const uPrice = safeNumber(prod.unit_price || 0);
            await connection.execute(
              `INSERT INTO outsourced_processing_receipt_items (
                receipt_id, product_id, product_code, product_name,
                specification, unit, unit_id, expected_quantity,
                actual_quantity, unit_price, total_price
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                newReceiptId,
                safeNumber(prod.product_id),
                safeString(prod.product_code),
                safeString(prod.product_name),
                safeString(prod.specification),
                safeString(prod.unit),
                safeNumber(prod.unit_id),
                qty,
                // 发料后只建立“待到货”单据，实际到货数量由到货动作登记。
                0,
                uPrice,
                0,
              ]
            );
          }
          logger.info(`发料出库自动生成委外入库单成功: ${receiptNo}, ID=${newReceiptId}`);
          warnings.push(`已自动生成委外入库单【${receiptNo}】`);
        }
      } catch (receiptError) {
        logger.error('发料出库自动生成入库单失败:', receiptError.message);
        throw receiptError;
      }
    }

    // 如果从已确认状态取消，需要回退已扣减的发料库存
    if (
      status === 'cancelled' &&
      [STATUS.PROCESSING.CONFIRMED, STATUS.PROCESSING.IN_PROGRESS].includes(currentStatus)
    ) {
      const [materials] = await connection.execute(
        'SELECT id, processing_id, material_id, material_code, material_name, specification, unit, unit_id, quantity, remark, created_at, updated_at FROM outsourced_processing_materials WHERE processing_id = ?',
        [id]
      );

      if (materials.length > 0) {
        const processingNo = existingProcessing[0].processing_no;
        const InventoryPostingService = require('../../../services/InventoryPostingService');
        const posting = await InventoryPostingService.requireApprovedForTransaction(connection, {
          reference_no: processingNo,
          reference_type: 'outsourced_processing_material',
        });
        const reversal = await InventoryPostingService.requestReversal(
          posting.id,
          InventoryPostingService.actorFromRequest(req),
          `取消委外加工单 ${processingNo}`,
          {
            sourceType: 'outsourced_processing_material',
            sourceId: Number(id),
            sourceNo: processingNo,
            referenceType: 'outsourced_processing_material',
            referenceId: Number(id),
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
            warnings,
          },
          '委外加工取消申请已提交，待财务审批后冲销发料并完成业务收尾'
        );
      }
    }

    await connection.commit();

    // Keep the response shape stable so clients can always inspect warnings.
    const responseData = { warnings };
    ResponseHandler.success(res, responseData, '委外加工单状态更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新委外加工单状态失败:', error);
    const classified = classifyStatusUpdateError(error, '更新委外加工单状态失败');
    ResponseHandler.error(
      res,
      classified.message,
      classified.errorCode,
      classified.statusCode,
      error
    );
  } finally {
    connection.release();
  }
};

module.exports = {
  getOutsourcedSupplierOptions,
  getOutsourcedMaterialOptions,
  getProcessings,
  getProcessing,
  createProcessing,
  updateProcessing,
  deleteProcessing,
  updateProcessingStatus,
};
