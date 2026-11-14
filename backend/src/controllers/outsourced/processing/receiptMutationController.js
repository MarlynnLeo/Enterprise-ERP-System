const { ResponseHandler } = require('../../../utils/responseHandler');
const { mapKeysToSnake } = require('../../../utils/fieldMap');
const { logger } = require('../../../utils/logger');
const db = require('../../../config/db');
const purchaseModel = require('../../../models/purchase');
const FinanceIntegrationService = require('../../../services/external/FinanceIntegrationService');
const DocumentLinkService = require('../../../services/business/DocumentLinkService');
const { DOCUMENT_LINK_TYPES: DocType } = require('../../../constants/documentLinkTypes');
const InventoryService = require('../../../services/InventoryService');
const { safeString, safeNumber } = require('../../../utils/typeHelper');
const { roundMoney } = require('../../../utils/money');
const { getRequestActorLabel } = require('../../../utils/userUtils');
const {
  validationError,
  STATUS,
  RECEIPT_STATUS_TRANSITIONS,
  classifyStatusUpdateError,
  normalizeReceiptItems,
  validateReceiptItems,
  getIncompleteReceiptProductCount,
  getMaterialWarehouseContext,
  resolveReceiptItemsForPosting,
} = require('./shared');

/**
 * 创建委外入库单
 */
const createReceipt = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { processing_id, receipt_date, operator, remarks, items } = mapKeysToSnake(
      req.body || {}
    );

    const [processingRows] = await connection.execute(
      `SELECT id, processing_no, supplier_id, supplier_name, status
         FROM outsourced_processings
        WHERE id = ?
        FOR UPDATE`,
      [processing_id]
    );
    if (processingRows.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外加工单不存在', 'NOT_FOUND', 404);
    }
    const processing = processingRows[0];
    if (!['confirmed', 'in_progress'].includes(processing.status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `只有已确认或加工中的委外加工单才能创建入库单，当前状态为 ${processing.status}`,
        'VALIDATION_ERROR',
        400
      );
    }

    const [pendingReceiptRows] = await connection.execute(
      `SELECT id, receipt_no
         FROM outsourced_processing_receipts
        WHERE processing_id = ? AND (status = 'pending' OR status = 'arrived')
        LIMIT 1
        FOR UPDATE`,
      [processing_id]
    );
    if (pendingReceiptRows.length > 0) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `该委外加工单已有待处理入库单 ${pendingReceiptRows[0].receipt_no}，请直接编辑该单据`,
        'VALIDATION_ERROR',
        400
      );
    }

    let normalizedItems;
    try {
      // 新建委外入库单只登记应收数量；实际到货必须通过到货动作登记，
      // 由到货动作自动生成来料检验单，避免手工建单绕过 IQC。
      normalizedItems = await validateReceiptItems(connection, processing_id, items, null, {
        allowZeroQuantities: true,
      });
      if (!normalizedItems.some((item) => Number(item.expected_quantity || 0) > 0)) {
        throw validationError('委外入库单至少需要一项应收数量大于0的成品');
      }
      if (normalizedItems.some((item) => Number(item.actual_quantity || 0) > 0.000001)) {
        throw validationError('新建委外入库单不能直接填写实收数量，请保存后使用“到货”操作');
      }
    } catch (validationError) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        validationError.message,
        'VALIDATION_ERROR',
        400,
        validationError
      );
    }
    let warehouseContext;
    try {
      warehouseContext = await getMaterialWarehouseContext(
        connection,
        normalizedItems.map((item) => item.product_id)
      );
    } catch (warehouseError) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        warehouseError.message,
        'VALIDATION_ERROR',
        400,
        warehouseError
      );
    }

    // 生成入库单号
    const receipt_no = await purchaseModel.generateProcessingReceiptNo();

    try {
      // 插入入库单主表
      const [result] = await connection.execute(
        `INSERT INTO outsourced_processing_receipts (
          receipt_no, processing_id, processing_no, supplier_id, supplier_name,
          location_id, warehouse_name, receipt_date, operator, remarks, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
        [
          safeString(receipt_no),
          safeNumber(processing_id),
          safeString(processing.processing_no),
          safeNumber(processing.supplier_id),
          safeString(processing.supplier_name),
          safeNumber(warehouseContext.primaryLocationId),
          safeString(warehouseContext.headerWarehouseName),
          safeString(receipt_date),
          safeString(operator),
          safeString(remarks),
        ]
      );

      const receipt_id = result.insertId;

      // 插入入库明细
      if (normalizedItems.length > 0) {
        for (const item of normalizedItems) {
          // 安全计算总价
          const unitPrice = safeNumber(item.unit_price || 0);
          const actualQty = safeNumber(item.actual_quantity || 0);
          const total_price = unitPrice * actualQty;

          await connection.execute(
            `INSERT INTO outsourced_processing_receipt_items (
              receipt_id, product_id, product_code, product_name,
              specification, unit, unit_id, expected_quantity,
              actual_quantity, unit_price, total_price
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              receipt_id,
              safeNumber(item.product_id),
              safeString(item.product_code),
              safeString(item.product_name),
              safeString(item.specification),
              safeString(item.unit),
              safeNumber(item.unit_id),
              safeNumber(item.expected_quantity || 0),
              actualQty,
              unitPrice,
              total_price,
            ]
          );
        }
      }

      await DocumentLinkService.tryAutoLink(
        DocType.OUTSOURCED_PROCESSING,
        processing_id,
        processing.processing_no,
        DocType.OUTSOURCED_RECEIPT,
        receipt_id,
        receipt_no,
        req.user?.id || null,
        connection
      );

      await connection.commit();

      ResponseHandler.success(res, { id: receipt_id, receipt_no }, '委外入库单创建成功', 201);
    } catch (error) {
      logger.error('创建委外入库单错误:', error.code, error.message);

      // 检查是否是外键约束错误
      if (error.code === 'ER_NO_REFERENCED_ROW_2' || error.code === 'ER_NO_REFERENCED_ROW') {
        // 外键约束结构由 Knex 迁移文件 000007/000010 管理
        logger.error('外键约束错误，请检查迁移文件是否已执行:', error.message);
      }

      throw error; // 如果不是特定的外键约束错误，继续抛出错误
    }
  } catch (error) {
    await connection.rollback();
    logger.error('创建委外入库单失败:', error);

    // 提供更友好的错误信息
    let errorMessage = '创建委外入库单失败';

    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
      if (error.sqlMessage.includes('location_id')) {
        errorMessage = '所选仓库不存在或无效，请检查仓库设置';
      } else if (error.sqlMessage.includes('supplier_id')) {
        errorMessage = '所选供应商不存在或无效，请检查供应商设置';
      } else if (error.sqlMessage.includes('processing_id')) {
        errorMessage = '所选加工单不存在或无效，请检查加工单信息';
      }
    }

    ResponseHandler.error(res, errorMessage, 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新委外入库单
 */
const updateReceipt = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { receipt_date, operator, remarks, items } = mapKeysToSnake(req.body || {});

    // 检查入库单是否存在且状态为待确认
    const [existingReceipt] = await connection.execute(
      'SELECT status, processing_id FROM outsourced_processing_receipts WHERE id = ? FOR UPDATE',
      [id]
    );

    if (existingReceipt.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外入库单不存在', 'NOT_FOUND', 404);
    }

    if (existingReceipt[0].status !== 'pending') {
      await connection.rollback();
      return ResponseHandler.error(res, '只能修改待确认状态的入库单', 'VALIDATION_ERROR', 400);
    }

    // 自动生成的委外入库单在到货前实收数量为 0。禁止通过“编辑”
    // 直接填入实收数量绕过“到货 → IQC → 入库”流程；已有历史实收单据
    // 仍保留原有编辑/直入兼容路径。
    const [existingItems] = await connection.execute(
      `SELECT product_id, expected_quantity, actual_quantity
         FROM outsourced_processing_receipt_items
        WHERE receipt_id = ?
        FOR UPDATE`,
      [id]
    );
    const isPendingArrivalReceipt =
      existingItems.length > 0 &&
      existingItems.every((item) => Number(item.actual_quantity || 0) <= 0.000001);
    if (isPendingArrivalReceipt) {
      const requestedItems = normalizeReceiptItems(items);
      if (requestedItems.some((item) => Number(item.actual_quantity || 0) > 0.000001)) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '该委外入库单尚未到货，请使用“到货”操作，系统会自动生成来料检验单',
          'VALIDATION_ERROR',
          400
        );
      }
    }

    let normalizedItems;
    try {
      normalizedItems = await validateReceiptItems(
        connection,
        existingReceipt[0].processing_id,
        items,
        id,
        { allowZeroQuantities: true }
      );
    } catch (validationError) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        validationError.message,
        'VALIDATION_ERROR',
        400,
        validationError
      );
    }
    let warehouseContext;
    try {
      warehouseContext = await getMaterialWarehouseContext(
        connection,
        normalizedItems.map((item) => item.product_id)
      );
    } catch (warehouseError) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        warehouseError.message,
        'VALIDATION_ERROR',
        400,
        warehouseError
      );
    }

    // 更新入库单主表
    await connection.execute(
      `UPDATE outsourced_processing_receipts SET
        location_id = ?, warehouse_name = ?, receipt_date = ?,
        operator = ?, remarks = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?`,
      [
        safeNumber(warehouseContext.primaryLocationId),
        safeString(warehouseContext.headerWarehouseName),
        safeString(receipt_date),
        safeString(operator),
        safeString(remarks),
        id,
      ]
    );

    // 删除旧的入库明细
    await connection.execute(
      'DELETE FROM outsourced_processing_receipt_items WHERE receipt_id = ?',
      [id]
    );

    // 插入新的入库明细
    if (normalizedItems.length > 0) {
      for (const item of normalizedItems) {
        const unitPrice = safeNumber(item.unit_price || 0);
        const actualQty = safeNumber(item.actual_quantity || 0);
        const total_price = unitPrice * actualQty;

        await connection.execute(
          `INSERT INTO outsourced_processing_receipt_items (
            receipt_id, product_id, product_code, product_name,
            specification, unit, unit_id, expected_quantity,
            actual_quantity, unit_price, total_price
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            safeNumber(item.product_id),
            safeString(item.product_code),
            safeString(item.product_name),
            safeString(item.specification),
            safeString(item.unit),
            safeNumber(item.unit_id),
            safeNumber(item.expected_quantity || 0),
            actualQty,
            unitPrice,
            total_price,
          ]
        );
      }
    }

    await connection.commit();

    ResponseHandler.success(res, null, '委外入库单更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新委外入库单失败:', error);
    ResponseHandler.error(res, '更新委外入库单失败', 'SERVER_ERROR', 500, error);
  } finally {
    connection.release();
  }
};

/**
 * 更新委外入库单状态
 */
const updateReceiptStatus = async (req, res) => {
  const connection = await db.pool.getConnection();
  try {
    await connection.beginTransaction();

    const { id } = req.params;
    const { status } = req.body;

    if (!Object.prototype.hasOwnProperty.call(RECEIPT_STATUS_TRANSITIONS, status)) {
      await connection.rollback();
      return ResponseHandler.error(res, '无效的状态值', 'VALIDATION_ERROR', 400);
    }

    // 检查入库单是否存在
    const [existingReceipt] = await connection.execute(
      'SELECT id, receipt_no, processing_id, processing_no, supplier_id, supplier_name, warehouse_id, warehouse_name, receipt_date, operator, remarks, status, created_at, updated_at, location_id FROM outsourced_processing_receipts WHERE id = ? FOR UPDATE',
      [id]
    );

    if (existingReceipt.length === 0) {
      await connection.rollback();
      return ResponseHandler.error(res, '委外入库单不存在', 'NOT_FOUND', 404);
    }

    const currentStatus = existingReceipt[0].status;
    if (['confirmed', 'completed'].includes(currentStatus) && status === currentStatus) {
      const InventoryPostingResubmissionService = require('../../../services/business/InventoryPostingResubmissionService');
      const InventoryPostingService = require('../../../services/InventoryPostingService');
      const retry = await InventoryPostingResubmissionService.resubmit(connection, {
        sourceType: 'outsourced_processing_receipt',
        sourceId: id,
        sourceNo: existingReceipt[0].receipt_no,
        actor: InventoryPostingService.actorFromRequest(req),
      });
      if (retry) {
        await connection.commit();
        return ResponseHandler.success(
          res,
          { id: Number(id), status, ...retry },
          '委外库存过账已重新提交，待财务审核'
        );
      }
    }
    if (currentStatus === status) {
      await connection.rollback();
      return ResponseHandler.success(res, null, '委外入库单状态未变化');
    }

    if (!RECEIPT_STATUS_TRANSITIONS[currentStatus]?.has(status)) {
      await connection.rollback();
      return ResponseHandler.error(
        res,
        `委外入库单不能从 ${currentStatus} 变更为 ${status}`,
        'VALIDATION_ERROR',
        400
      );
    }

    if (status === 'confirmed') {
      const [processingRows] = await connection.execute(
        'SELECT id, status FROM outsourced_processings WHERE id = ? FOR UPDATE',
        [existingReceipt[0].processing_id]
      );
      if (
        processingRows.length === 0 ||
        ![STATUS.PROCESSING.CONFIRMED, STATUS.PROCESSING.IN_PROGRESS].includes(
          processingRows[0].status
        )
      ) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          `委外加工单状态为 ${processingRows[0]?.status || '不存在'}，不能确认入库`,
          'VALIDATION_ERROR',
          400
        );
      }

      const [receiptItems] = await connection.execute(
        'SELECT id, receipt_id, product_id, product_code, product_name, specification, unit, unit_id, expected_quantity, actual_quantity, arrived_quantity, unit_price, total_price, created_at, updated_at FROM outsourced_processing_receipt_items WHERE receipt_id = ?',
        [id]
      );
      if (receiptItems.length === 0) {
        await connection.rollback();
        return ResponseHandler.error(
          res,
          '委外入库单没有明细，不能确认入库',
          'VALIDATION_ERROR',
          400
        );
      }
      // 只有新到货单（arrived，或历史 pending 但尚未登记实收数量）需要
      // 校验来料检验结果；旧的已填实收数量 pending 单据保留兼容直入路径。
      existingReceipt[0].itemsForPosting = await resolveReceiptItemsForPosting(
        connection,
        existingReceipt[0],
        receiptItems,
        currentStatus
      );
      const qualifiedByItem = new Map(
        existingReceipt[0].itemsForPosting.map((item) => [
          Number(item.id),
          Number(item.actual_quantity),
        ])
      );
      for (const item of receiptItems) {
        const acceptedQuantity = qualifiedByItem.get(Number(item.id)) || 0;
        if (acceptedQuantity === Number(item.actual_quantity) && item.arrived_quantity != null)
          continue;
        await connection.execute(
          'UPDATE outsourced_processing_receipt_items SET arrived_quantity = COALESCE(arrived_quantity, actual_quantity), actual_quantity = ?, total_price = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
          [acceptedQuantity, roundMoney(acceptedQuantity * Number(item.unit_price || 0)), item.id]
        );
      }
      existingReceipt[0].warehouseContext = await getMaterialWarehouseContext(
        connection,
        existingReceipt[0].itemsForPosting.map((item) => item.product_id)
      );
    }

    // 更新入库单状态
    await connection.execute(
      'UPDATE outsourced_processing_receipts SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?',
      [status, id]
    );

    // 如果状态为已确认，则需要更新库存
    if (status === STATUS.RECEIPT.CONFIRMED) {
      // 获取入库单明细
      const items = existingReceipt[0].itemsForPosting || [];

      if (items.length === 0) {
        throw new Error('委外入库单没有明细，不能确认入库');
      }

      const warehouseContext = existingReceipt[0].warehouseContext;

      const costAllocation = await FinanceIntegrationService.getOutsourcedReceiptCostAllocation(
        connection,
        { ...existingReceipt[0], id: Number(id) },
        items
      );

      // 更新库存
      for (const item of items) {
        try {
          const material_id = item.product_id;
          const materialInfo = warehouseContext.materialInfoById.get(Number(material_id));
          if (!materialInfo) {
            throw new Error(`成品“${item.product_code || '所选成品'}”基础资料不存在或已停用`);
          }
          const location_id = materialInfo.locationId;
          const warehouseName = warehouseContext.warehouseById.get(Number(location_id))?.name;
          const actualQuantity = parseFloat(item.actual_quantity);
          if (!Number.isFinite(actualQuantity) || actualQuantity <= 0) {
            throw new Error(
              `物料 ${item.product_code || item.product_name || '所选物料'} 入库数量必须大于0`
            );
          }

          // 入库必须可追溯批次 + 有效成本：按入库单明细生成稳定业务批次键
          const receiptNo = existingReceipt[0].receipt_no;
          const inboundBatch = `OSP-${receiptNo}-${item.id}`;
          const itemCost = costAllocation.materialCostByItemId.get(Number(item.id));
          const inboundUnitCost = Number(itemCost?.unitCost || 0);
          if (!(inboundUnitCost > 0)) {
            throw new Error(
              `委外入库缺少有效成品成本: receipt_no=${receiptNo}, item_id=${item.id}`
            );
          }
          await InventoryService.updateStock(
            {
              materialId: material_id,
              locationId: location_id,
              quantity: actualQuantity, // 入库为正数
              transactionType: 'outsourced_inbound',
              referenceNo: receiptNo,
              referenceType: 'outsourced_processing_receipt',
              transactionDate: existingReceipt[0].receipt_date,
              sourceId: Number(id),
              operator: existingReceipt[0].operator || getRequestActorLabel(req),
              remark: `委外入库 ${receiptNo}`,
              unitId: item.unit_id,
              warehouseName,
              batchNumber: inboundBatch,
              unitCost: inboundUnitCost,
              sourceLineKey: `outsourced_processing_receipt:${id}:item:${item.id}`,
              idempotencyKey: `outsourced_inbound:${receiptNo}:${item.id}`,
            },
            connection
          );

          logger.info(
            `Outsourced receipt stock posted: materialId=${material_id}, quantity=${actualQuantity}`
          );
        } catch (error) {
          logger.error(`处理物料ID ${item.product_id} 的入库库存时出错:`, error);
          throw error;
        }
      }

      // 委外入库库存完成后只冻结过账快照；财务凭证由库存过账审核事件生成。
      await FinanceIntegrationService.generateOutsourcedReceiptEntry(
        { ...existingReceipt[0], id: Number(id) },
        items,
        connection,
        { deferUntilInventoryApproval: true }
      );
    }

    // 确认入库只负责库存和财务过账。加工单完成必须由完成入库动作触发。
    if (status === STATUS.RECEIPT.COMPLETED && existingReceipt[0].processing_id) {
      const incompleteProductCount = await getIncompleteReceiptProductCount(
        connection,
        existingReceipt[0].processing_id
      );
      if (incompleteProductCount === 0) {
        await connection.execute(
          `UPDATE outsourced_processings SET status = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status IN (?, ?)`,
          [
            STATUS.PROCESSING.COMPLETED,
            existingReceipt[0].processing_id,
            STATUS.PROCESSING.CONFIRMED,
            STATUS.PROCESSING.IN_PROGRESS,
          ]
        );
        logger.info(
          `委外加工单 ${existingReceipt[0].processing_id} 已完成全部成品入库，自动标记为完成`
        );
      }
    }

    await connection.commit();

    ResponseHandler.success(res, null, '委外入库单状态更新成功');
  } catch (error) {
    await connection.rollback();
    logger.error('更新委外入库单状态失败:', error);
    const classified = classifyStatusUpdateError(error, '更新委外入库单状态失败');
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
  createReceipt,
  updateReceipt,
  updateReceiptStatus,
};
