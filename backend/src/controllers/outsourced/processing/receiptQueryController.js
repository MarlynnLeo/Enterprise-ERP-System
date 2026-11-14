const { ResponseHandler } = require('../../../utils/responseHandler');
const crypto = require('crypto');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const db = require('../../../config/db');
const QualityInspection = require('../../../models/qualityInspection');
const InspectionClosureService = require('../../../services/quality/InspectionClosureService');
const { safeNumber } = require('../../../utils/typeHelper');
const { purchaseQuantity } = require('../../../utils/purchase/purchaseValidation');
const { parsePagination, appendPaginationSQL } = require('../../../utils/safePagination');
const { getRequestActorLabel, firstValidUserId } = require('../../../utils/userUtils');
const { validationError, STATUS } = require('./shared');

const getOutsourcedReceiptWarehouseOptions = async (req, res) => {
  try {
    const keyword = String(req.query.keyword || '').trim();
    const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
      defaultPageSize: 50,
      maxPageSize: 100,
    });
    const where = ['deleted_at IS NULL', '(status = 1 OR status = "active")'];
    const params = [];
    if (keyword) {
      where.push('name LIKE ?');
      params.push(`%${keyword}%`);
    }
    const whereSql = where.join(' AND ');
    const [countRows] = await db.pool.execute(
      `SELECT COUNT(*) AS total FROM locations WHERE ${whereSql}`,
      params
    );
    const query = appendPaginationSQL(
      `SELECT id, name, type, is_default
         FROM locations
        WHERE ${whereSql}
        ORDER BY is_default DESC, name ASC, id ASC`,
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
      '获取委外入库仓库选项成功'
    );
  } catch (error) {
    logger.error('获取委外入库仓库选项失败:', error);
    return ResponseHandler.error(res, '获取委外入库仓库选项失败', 'SERVER_ERROR', 500, error);
  }
};

const getOutsourcedReceiptProcessingOptions = async (req, res) => {
  try {
    const keyword = String(req.query.keyword || '').trim();
    const pagination = parsePagination(req.query.page, req.query.pageSize ?? req.query.limit, {
      defaultPageSize: 50,
      maxPageSize: 100,
    });
    const where = [
      "op.status IN ('confirmed', 'in_progress')",
      `EXISTS (
        SELECT 1
          FROM outsourced_processing_products opp0
         WHERE opp0.processing_id = op.id
      )`,
      `NOT EXISTS (
        SELECT 1
          FROM outsourced_processing_receipts pending_receipt
         WHERE pending_receipt.processing_id = op.id
           AND (pending_receipt.status = 'pending' OR pending_receipt.status = 'arrived')
      )`,
      `EXISTS (
        SELECT 1
          FROM outsourced_processing_products opp1
         WHERE opp1.processing_id = op.id
           AND opp1.quantity > COALESCE((
             SELECT SUM(opri1.actual_quantity)
               FROM outsourced_processing_receipt_items opri1
               INNER JOIN outsourced_processing_receipts opr1
                 ON opr1.id = opri1.receipt_id
              WHERE opr1.processing_id = op.id
                AND opr1.status <> 'cancelled'
                AND opri1.product_id = opp1.product_id
           ), 0) + 0.000001
      )`,
    ];
    const params = [];
    if (keyword) {
      where.push('(op.processing_no LIKE ? OR op.supplier_name LIKE ?)');
      params.push(`%${keyword}%`, `%${keyword}%`);
    }
    const whereSql = where.join(' AND ');
    const [countRows] = await db.pool.execute(
      `SELECT COUNT(*) AS total FROM outsourced_processings op WHERE ${whereSql}`,
      params
    );
    const query = appendPaginationSQL(
      `SELECT op.id, op.processing_no, op.supplier_id, op.supplier_name,
              op.processing_date, op.expected_delivery_date, op.status
         FROM outsourced_processings op
        WHERE ${whereSql}
        ORDER BY op.processing_date DESC, op.id DESC`,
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
      '获取可入库委外加工单选项成功'
    );
  } catch (error) {
    logger.error('获取可入库委外加工单选项失败:', error);
    return ResponseHandler.error(res, '获取可入库委外加工单选项失败', 'SERVER_ERROR', 500, error);
  }
};

const getOutsourcedReceiptProcessingDetail = async (req, res) => {
  try {
    const { processingId } = req.params;
    const [processingRows] = await db.pool.execute(
      `SELECT id, processing_no, processing_date, supplier_id, supplier_name,
              expected_delivery_date, contact_person, contact_phone, status
        FROM outsourced_processings
        WHERE id = ?
          AND status IN ('confirmed', 'in_progress')
          AND NOT EXISTS (
            SELECT 1
              FROM outsourced_processing_receipts pending_receipt
             WHERE pending_receipt.processing_id = outsourced_processings.id
             AND (pending_receipt.status = 'pending' OR pending_receipt.status = 'arrived')
          )`,
      [processingId]
    );
    if (processingRows.length === 0) {
      return ResponseHandler.error(res, '委外加工单不存在或当前不可入库', 'NOT_FOUND', 404);
    }

    const [products] = await db.pool.execute(
      `SELECT opp.id, opp.processing_id, opp.product_id, opp.product_code,
              opp.product_name, COALESCE(NULLIF(opp.specification, ''), m.specs, '') AS specification,
              COALESCE(NULLIF(opp.unit, ''), u.name, '') AS unit,
              opp.unit_id, opp.quantity, opp.unit_price, opp.total_price,
              COALESCE(received.received_quantity, 0) AS received_quantity,
              GREATEST(opp.quantity - COALESCE(received.received_quantity, 0), 0) AS receivable_quantity
         FROM outsourced_processing_products opp
         LEFT JOIN materials m ON m.id = opp.product_id
         LEFT JOIN units u ON u.id = COALESCE(NULLIF(opp.unit_id, 0), m.unit_id)
         LEFT JOIN (
           SELECT opri.product_id, SUM(opri.actual_quantity) AS received_quantity
             FROM outsourced_processing_receipt_items opri
             INNER JOIN outsourced_processing_receipts opr
               ON opr.id = opri.receipt_id
            WHERE opr.processing_id = ?
              AND opr.status <> 'cancelled'
            GROUP BY opri.product_id
         ) received ON received.product_id = opp.product_id
        WHERE opp.processing_id = ?
        ORDER BY opp.id ASC`,
      [processingId, processingId]
    );

    return ResponseHandler.success(res, {
      ...processingRows[0],
      products,
    });
  } catch (error) {
    logger.error('获取委外入库加工单详情失败:', error);
    return ResponseHandler.error(res, '获取委外入库加工单详情失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取委外入库单列表
 */
const getReceipts = async (req, res) => {
  try {
    const {
      page = 1,
      receipt_no = req.query.receiptNo || '',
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
      SELECT id, receipt_no, processing_id, processing_no, supplier_id, supplier_name, warehouse_id, warehouse_name, receipt_date, operator, remarks, status, created_at, updated_at, location_id,
             CASE WHEN EXISTS (
               SELECT 1 FROM outsourced_processing_receipt_items opri_status
                WHERE opri_status.receipt_id = outsourced_processing_receipts.id
                  AND COALESCE(opri_status.actual_quantity, 0) + 0.000001 <
                      COALESCE(opri_status.expected_quantity, 0)
             ) THEN 1 ELSE 0 END AS arrival_required,
             (
               SELECT d.finance_status
                 FROM inventory_posting_documents d
                WHERE d.source_type = 'outsourced_processing_receipt'
                  AND (d.source_id = outsourced_processing_receipts.id
                       OR d.source_no COLLATE utf8mb4_unicode_ci = outsourced_processing_receipts.receipt_no COLLATE utf8mb4_unicode_ci)
                  AND d.posting_kind = 'movement'
                ORDER BY d.posting_sequence DESC, d.id DESC
                LIMIT 1
             ) AS approval_status,
             (
               SELECT d.id
                 FROM inventory_posting_documents d
                WHERE d.source_type = 'outsourced_processing_receipt'
                  AND (d.source_id = outsourced_processing_receipts.id
                       OR d.source_no COLLATE utf8mb4_unicode_ci = outsourced_processing_receipts.receipt_no COLLATE utf8mb4_unicode_ci)
                  AND d.posting_kind = 'movement'
                ORDER BY d.posting_sequence DESC, d.id DESC
                LIMIT 1
             ) AS approval_document_id
        FROM outsourced_processing_receipts
      WHERE 1=1
    `;

    const params = [];

    if (receipt_no) {
      query += ' AND receipt_no LIKE ?';
      params.push(`%${receipt_no}%`);
    }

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
        receipt_no LIKE ?
        OR EXISTS (
          SELECT 1 FROM outsourced_processing_receipt_items opri
           WHERE opri.receipt_id = outsourced_processing_receipts.id
             AND (opri.product_name LIKE ? OR opri.product_code LIKE ?)
        )
      )`;
      params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }

    if (start_date && end_date) {
      query += ' AND receipt_date BETWEEN ? AND ?';
      params.push(start_date, end_date);
    }

    // 获取总数
    const [countResult] = await db.pool.execute(
      `SELECT COUNT(*) AS total,
        COALESCE(SUM(status='pending'), 0) AS pendingCount,
        COALESCE(SUM(status='arrived'), 0) AS arrivedCount,
        COALESCE(SUM(status='confirmed'), 0) AS confirmedCount,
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
      '获取委外入库单列表成功',
      { statistics: countResult[0] }
    );
  } catch (error) {
    logger.error('获取委外入库单列表失败:', error);
    ResponseHandler.error(res, '获取委外入库单列表失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 获取单个委外入库单详情
 */
const getReceipt = async (req, res) => {
  try {
    const { id } = req.params;

    // 获取入库单主信息
    const [receipt] = await db.pool.execute(
      'SELECT id, receipt_no, processing_id, processing_no, supplier_id, supplier_name, warehouse_id, warehouse_name, receipt_date, operator, remarks, status, created_at, updated_at, location_id FROM outsourced_processing_receipts WHERE id = ?',
      [id]
    );

    if (receipt.length === 0) {
      return ResponseHandler.error(res, '委外入库单不存在', 'NOT_FOUND', 404);
    }

    // 获取入库明细
    const [items] = await db.pool.execute(
      `SELECT opri.id, opri.receipt_id, opri.product_id, opri.product_code, opri.product_name,
              COALESCE(NULLIF(opri.specification, ''), m.specs, '') AS specification,
              COALESCE(NULLIF(opri.unit, ''), u.name, '') AS unit,
              opri.unit_id, opri.expected_quantity, opri.actual_quantity, opri.arrived_quantity,
              opri.unit_price, opri.total_price, opri.created_at, opri.updated_at
         FROM outsourced_processing_receipt_items opri
         LEFT JOIN materials m ON m.id = opri.product_id
         LEFT JOIN units u ON u.id = COALESCE(NULLIF(opri.unit_id, 0), m.unit_id)
        WHERE opri.receipt_id = ?`,
      [id]
    );

    return ResponseHandler.success(res, {
      ...receipt[0],
      items,
    });
  } catch (error) {
    logger.error('获取委外入库单详情失败:', error);
    ResponseHandler.error(res, '获取委外入库单详情失败', 'SERVER_ERROR', 500, error);
  }
};

/**
 * 委外入库到货：登记本次到货数量，并为每个到货成品自动生成来料检验单。
 *
 * 该动作只更新到货累计数量和检验单，不做库存过账；库存过账仍由“确认入库”完成，
 * 从而保证委外加工返回成品与采购到货使用相同的“到货 → IQC → 入库”节奏。
 */
const receiveReceiptWithInspection = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const receiptId = safeNumber(req.params.id);
    if (!Number.isInteger(receiptId) || receiptId <= 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外入库单ID无效', 'VALIDATION_ERROR', 400);
    }

    const body = mapKeysToSnake(req.body || {});
    const sourceItems = Array.isArray(body.items) ? body.items : [];
    const requestedByProductId = new Map();
    const requestedMetaByProductId = new Map();
    for (const item of sourceItems) {
      const productId = safeNumber(item?.product_id);
      const quantity = purchaseQuantity(item?.receive_quantity ?? item?.quantity, '委外到货数量');
      if (
        !Number.isInteger(productId) ||
        productId <= 0 ||
        !Number.isFinite(quantity) ||
        !(quantity > 0)
      ) {
        throw validationError('委外到货明细必须包含有效成品和正数数量');
      }
      requestedByProductId.set(productId, (requestedByProductId.get(productId) || 0) + quantity);
      requestedMetaByProductId.set(productId, item);
    }

    if (requestedByProductId.size === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '请至少填写一个成品的到货数量', 'VALIDATION_ERROR', 400);
    }

    const [receiptRows] = await connection.execute(
      `SELECT id, receipt_no, processing_id, processing_no, supplier_id, supplier_name,
              warehouse_id, warehouse_name, receipt_date, operator, remarks, status,
              arrival_idempotency_key,
              created_at, updated_at, location_id
         FROM outsourced_processing_receipts
        WHERE id = ?
        FOR UPDATE`,
      [receiptId]
    );
    if (receiptRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外入库单不存在', 'NOT_FOUND', 404);
    }

    const receipt = receiptRows[0];
    const fingerprint = crypto
      .createHash('sha256')
      .update(JSON.stringify({ receiptId, items: sourceItems }))
      .digest('hex');
    const idempotencyKey = String(
      req.headers['x-idempotency-key'] ||
        req.headers['idempotency-key'] ||
        body.idempotency_key ||
        `outsourced_arrival:${receiptId}:${fingerprint}`
    ).trim();
    if (!idempotencyKey || idempotencyKey.length > 191) throw validationError('到货幂等键无效');
    const [priorRequests] = await connection.execute(
      'SELECT payload_hash, result_json FROM outsourced_arrival_requests WHERE receipt_id = ? AND idempotency_key = ? FOR UPDATE',
      [receiptId, idempotencyKey]
    );
    if (priorRequests.length) {
      if (priorRequests[0].payload_hash !== fingerprint)
        throw Object.assign(validationError('相同到货幂等键不能用于不同的请求内容'), {
          statusCode: 409,
        });
      const original =
        typeof priorRequests[0].result_json === 'string'
          ? JSON.parse(priorRequests[0].result_json)
          : priorRequests[0].result_json;
      await connection.rollback();
      return ResponseHandler.success(
        res,
        { ...original, idempotentReplay: true },
        '委外入库到货请求已处理，返回原结果'
      );
    }
    if (receipt.arrival_idempotency_key === idempotencyKey) {
      throw Object.assign(validationError('此到货请求已处理，请刷新核对历史到货记录'), {
        statusCode: 409,
      });
    }

    if (![STATUS.RECEIPT.PENDING, STATUS.RECEIPT.ARRIVED].includes(receipt.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `当前状态为 ${receipt.status}，不能登记到货`,
        'VALIDATION_ERROR',
        400
      );
    }

    const [processingRows] = await connection.execute(
      `SELECT id, processing_no, supplier_id, supplier_name, status
         FROM outsourced_processings
        WHERE id = ?
        FOR UPDATE`,
      [receipt.processing_id]
    );
    if (processingRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '关联委外加工单不存在', 'NOT_FOUND', 404);
    }
    if (
      ![STATUS.PROCESSING.CONFIRMED, STATUS.PROCESSING.IN_PROGRESS].includes(
        processingRows[0].status
      )
    ) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `委外加工单状态为 ${processingRows[0].status}，不能登记到货`,
        'VALIDATION_ERROR',
        400
      );
    }

    const [receiptItems] = await connection.execute(
      `SELECT id, receipt_id, product_id, product_code, product_name, specification,
              unit, unit_id, expected_quantity, actual_quantity, arrived_quantity, unit_price, total_price
         FROM outsourced_processing_receipt_items
        WHERE receipt_id = ?
        ORDER BY id
        FOR UPDATE`,
      [receiptId]
    );
    if (receiptItems.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '委外入库单没有明细，不能登记到货',
        'VALIDATION_ERROR',
        400
      );
    }

    const itemByProductId = new Map();
    for (const item of receiptItems) {
      const productId = Number(item.product_id);
      if (!itemByProductId.has(productId)) itemByProductId.set(productId, item);
    }

    for (const [productId, quantity] of requestedByProductId.entries()) {
      const item = itemByProductId.get(productId);
      if (!item) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `成品 ${productId} 不属于该委外入库单`,
          'VALIDATION_ERROR',
          400
        );
      }
      const expectedQuantity = Number(item.expected_quantity || 0);
      const arrivedQuantity = Number(item.arrived_quantity ?? item.actual_quantity ?? 0);
      const remainingQuantity = Math.max(expectedQuantity - arrivedQuantity, 0);
      if (quantity > remainingQuantity + 0.000001) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `成品 ${item.product_name || item.product_code} 本次到货数量 ${quantity} 超过待到货数量 ${remainingQuantity}`,
          'VALIDATION_ERROR',
          400
        );
      }
    }

    const inspectorId = firstValidUserId(req.user?.userId, req.user?.id);
    if (!inspectorId) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        '当前登录用户无有效ID，无法生成来料检验单',
        'VALIDATION_ERROR',
        400
      );
    }
    const inspectorName = getRequestActorLabel(req) || String(inspectorId);
    const inspections = [];
    let sequence = 0;

    for (const [productId, quantity] of requestedByProductId.entries()) {
      const item = itemByProductId.get(productId);
      const nextActualQuantity = Number(
        (Number(item.arrived_quantity ?? item.actual_quantity ?? 0) + quantity).toFixed(6)
      );
      const unitPrice = Number(item.unit_price || 0);
      const batchSuffix = `${String(Date.now()).slice(-8)}${String(sequence + 1).padStart(2, '0')}`;
      const batchNo = `OSP-${receipt.receipt_no}-${item.id}-${batchSuffix}`.slice(0, 50);
      const meta = requestedMetaByProductId.get(productId) || {};

      await connection.execute(
        `UPDATE outsourced_processing_receipt_items
            SET arrived_quantity = ?, actual_quantity = ?,
                total_price = ?,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?`,
        [
          nextActualQuantity,
          nextActualQuantity,
          Number((nextActualQuantity * unitPrice).toFixed(2)),
          item.id,
        ]
      );

      const inspection = await QualityInspection.createInspection(
        {
          inspection_type: 'incoming',
          source_type: 'outsourced_receipt',
          reference_id: receipt.id,
          reference_no: receipt.receipt_no,
          material_id: productId,
          product_id: productId,
          material_code: item.product_code,
          material_name: item.product_name,
          product_code: item.product_code,
          product_name: item.product_name,
          supplier_id: receipt.supplier_id,
          supplier_name: receipt.supplier_name,
          batch_no: meta.batch_no || meta.batchNo || batchNo,
          quantity,
          unit: item.unit || '个',
          unit_id: item.unit_id || null,
          planned_date: new Date().toISOString().slice(0, 10),
          actual_date: null,
          status: 'pending',
          inspector_id: inspectorId,
          inspector_name: inspectorName,
          template_id: meta.template_id || meta.templateId || null,
          note: `委外入库到货自动生成来料检验单 - 委外入库单: ${receipt.receipt_no}`,
        },
        connection
      );

      // 免检物料沿用采购到货的自动放行逻辑，但只更新委外入库闭环，
      // 不创建采购入库单（InspectionClosureService 会依据 source_type 区分来源）。
      if (inspection.is_exempt) {
        const closureResult = await InspectionClosureService.closeIfTerminal(
          inspection,
          {
            id: inspection.id,
            status: 'passed',
            qualified_quantity: quantity,
            unqualified_quantity: 0,
          },
          connection
        );
        Object.assign(inspection, closureResult);
      }

      inspections.push({
        id: inspection.id,
        inspection_no: inspection.inspection_no,
        receipt_item_id: item.id,
        product_id: productId,
        product_name: item.product_name,
        quantity,
        batch_no: inspection.batch_no,
        status: inspection.status,
        is_exempt: Boolean(inspection.is_exempt),
      });
      sequence += 1;
    }

    await connection.execute(
      `UPDATE outsourced_processing_receipts
          SET status = ?, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [STATUS.RECEIPT.ARRIVED, receiptId]
    );

    const result = {
      receiptId,
      receiptNo: receipt.receipt_no,
      successCount: inspections.length,
      failedCount: 0,
      inspections,
      receiptStatus: STATUS.RECEIPT.ARRIVED,
    };
    await connection.execute(
      'INSERT INTO outsourced_arrival_requests (receipt_id, idempotency_key, payload_hash, result_json) VALUES (?, ?, ?, ?)',
      [receiptId, idempotencyKey, fingerprint, JSON.stringify(result)]
    );
    await connection.execute(
      'UPDATE outsourced_processing_receipts SET arrival_idempotency_key = ? WHERE id = ?',
      [idempotencyKey, receiptId]
    );
    await connection.commit();
    return ResponseHandler.success(res, result, '委外入库到货成功，已生成来料检验单');
  } catch (error) {
    await connection.rollback();
    logger.error('委外入库到货并生成来料检验失败:', error);
    const statusCode = error.statusCode || (error.code === 'VALIDATION_ERROR' ? 400 : 500);
    const errorCode = error.code || (statusCode === 400 ? 'VALIDATION_ERROR' : 'SERVER_ERROR');
    // 4xx 业务错误（包括不存在、状态不允许、数量超限）直接返回可操作提示；
    // 仅 5xx 才隐藏底层异常，和采购到货接口保持一致。
    const message = statusCode < 500 ? error.message : '委外入库到货失败';
    ResponseHandler.error(res, message, errorCode, statusCode, error);
  } finally {
    connection.release();
  }
};

module.exports = {
  getOutsourcedReceiptWarehouseOptions,
  getOutsourcedReceiptProcessingOptions,
  getOutsourcedReceiptProcessingDetail,
  getReceipts,
  getReceipt,
  receiveReceiptWithInspection,
};
