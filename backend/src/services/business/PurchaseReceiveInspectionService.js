const crypto = require('node:crypto');
const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const QualityInspection = require('../../models/qualityInspection');
const PurchaseOrderStatusService = require('./PurchaseOrderStatusService');
const InspectionClosureService = require('../quality/InspectionClosureService');
const PurchasePriceService = require('./PurchasePriceService');
const { purchaseQuantity } = require('../../utils/purchase/purchaseValidation');
const { currentDateString } = require('../../utils/dateUtils');

const createBusinessError = (message, statusCode = 400) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = statusCode === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR';
  return error;
};

const todayString = currentDateString;

const arrivalRequestEvidence = (orderId, receivingItems, optionalKey) => {
  if (optionalKey == null) return null;
  if (typeof optionalKey !== 'string' || !optionalKey.trim() || optionalKey.trim().length > 191) {
    throw createBusinessError('到货幂等键必须为1至191位字符串');
  }
  const key = optionalKey.trim();
  // Hash supplied business fields rather than generated batches or current
  // order state, so an unchanged retry can return the original arrival.
  const items = receivingItems.map((item) => ({
    orderItemId: item.orderItemId == null ? null : Number(item.orderItemId),
    materialId: item.material_id,
    receiveQuantity: item.receive_quantity,
    batchNo: item.batchNo || null,
    materialCode: item.materialCode || null,
    supplierMaterialCode: item.material_code || item.materialCode || null,
    materialName: item.materialName || null,
    unit: item.unitName || item.unit || null,
    unitId: Number(item.unitId) || null,
    templateId: Number(item.templateId) || null,
  }));
  const hash = crypto
    .createHash('sha256')
    .update(JSON.stringify({ version: 1, orderId, items }))
    .digest('hex');
  return { key, hash };
};

class PurchaseReceiveInspectionService {
  static async receiveWithIncomingInspection(orderId, items, optionalKey) {
    const cleanOrderId = Number(orderId);
    if (!Number.isInteger(cleanOrderId) || cleanOrderId <= 0) {
      throw createBusinessError('采购订单ID无效');
    }

    if (!Array.isArray(items) || items.length === 0) {
      throw createBusinessError('缺少物料收货信息');
    }

    const receivingItems = items.map((item, index) => ({
      ...item,
      // 收货明细入参只认 camel（控制器边界已 fromApi）
      material_id: Number(item.materialId || 0),
      receive_quantity: purchaseQuantity(
        item.receiveQuantity ?? item.quantity,
        `第${index + 1}行到货数量`
      ),
    }));

    if (receivingItems.some((item) => !Number.isInteger(item.material_id) || item.material_id <= 0))
      throw createBusinessError('请为每一条到货明细选择有效物料');

    if (receivingItems.length === 0) {
      throw createBusinessError('没有有效的收货物料');
    }

    const arrivalRequest = arrivalRequestEvidence(cleanOrderId, receivingItems, optionalKey);
    const connection = await db.pool.getConnection();

    try {
      await connection.beginTransaction();

      let order = await this.getOrderContext(connection, cleanOrderId);
      // The source-order lock serializes arrivals. Replay before validating
      // current status/quantity because the first attempt may have completed.
      if (arrivalRequest) {
        const [priorRequests] = await connection.query(
          `SELECT payload_hash, result_json FROM purchase_arrival_requests
           WHERE order_id = ? AND idempotency_key = ? FOR UPDATE`,
          [cleanOrderId, arrivalRequest.key]
        );
        if (priorRequests.length) {
          if (priorRequests[0].payload_hash !== arrivalRequest.hash) {
            throw Object.assign(createBusinessError('相同到货幂等键不能用于不同的请求内容', 409), {
              code: 'IDEMPOTENCY_CONFLICT',
            });
          }
          const original =
            typeof priorRequests[0].result_json === 'string'
              ? JSON.parse(priorRequests[0].result_json)
              : priorRequests[0].result_json;
          await connection.rollback();
          return { ...original, idempotentReplay: true };
        }
      }
      if (order.status === 'cancelled') {
        throw createBusinessError('已取消的采购订单不能收货');
      }
      if (order.status === 'completed') {
        throw createBusinessError('已完成的采购订单不能再次收货');
      }
      if (['draft', 'pending', 'rejected'].includes(order.status))
        throw createBusinessError('采购订单尚未审批通过，不能登记到货');
      order = await this.resolveMissingOrderSupplier(connection, order, receivingItems);
      if (!order.supplier_code) {
        throw createBusinessError('供应商缺少编码，无法生成可追溯的来料批次号');
      }

      const inspections = [];

      for (const item of receivingItems) {
        const itemContext = await this.getOrderItemContext(
          connection,
          cleanOrderId,
          item.material_id,
          item.orderItemId
        );
        await PurchaseOrderStatusService.updateOrderItemReceivedQuantity(
          cleanOrderId,
          item.material_id,
          item.receive_quantity,
          connection,
          itemContext.order_item_id
        );

        // 明细入参 camel；库上下文 snake
        const batchNo =
          item.batchNo ||
          (await this.generateBatchNo(connection, order.supplier_code, order.supplier_id));

        const inspectionPayload = {
          inspection_type: 'incoming',
          purchase_order_item_id: itemContext.order_item_id,
          material_id: item.material_id,
          material_code: item.materialCode || itemContext.material_code,
          material_name: item.materialName || itemContext.material_name,
          supplier_id: order.supplier_id,
          supplier_name: order.supplier_name,
          batch_no: batchNo,
          quantity: item.receive_quantity,
          reference_id: cleanOrderId,
          reference_no: order.order_no,
          unit: item.unitName || item.unit || itemContext.unit_name || '个',
          unit_id: item.unitId || itemContext.unit_id || null,
          planned_date: todayString(),
          actual_date: null,
          status: 'pending',
          template_id: item.templateId || null,
          note: `采购收货自动生成来料检验单 - 供应商: ${order.supplier_name}`,
        };

        const inspection = await QualityInspection.createInspection(inspectionPayload, connection);

        if (inspection.is_exempt) {
          await InspectionClosureService.closeIfTerminal(
            inspection,
            {
              id: inspection.id,
              status: 'passed',
              qualified_quantity: item.receive_quantity,
              unqualified_quantity: 0,
            },
            connection
          );
        }

        inspections.push({
          id: inspection.id,
          inspection_no: inspection.inspection_no,
          material_id: item.material_id,
          material_name: inspectionPayload.material_name,
          quantity: item.receive_quantity,
          batch_no: batchNo,
          is_exempt: Boolean(inspection.is_exempt),
        });
      }

      const orderStatus = await PurchaseOrderStatusService.updateOrderStatus(
        cleanOrderId,
        connection
      );

      const result = {
        orderId: cleanOrderId,
        orderNo: order.order_no,
        successCount: inspections.length,
        failedCount: 0,
        skippedCount: 0,
        inspections,
        orderStatus: orderStatus?.status || order.status,
      };
      if (arrivalRequest) {
        await connection.query(
          `INSERT INTO purchase_arrival_requests
             (order_id, idempotency_key, payload_hash, result_json)
           VALUES (?, ?, ?, ?)`,
          [cleanOrderId, arrivalRequest.key, arrivalRequest.hash, JSON.stringify(result)]
        );
      }
      await connection.commit();

      logger.info(
        `[PurchaseReceiveInspectionService] 订单${cleanOrderId}收货并生成${inspections.length}张来料检验单`
      );

      return result;
    } catch (error) {
      await connection.rollback();
      logger.error('[PurchaseReceiveInspectionService] 收货并生成来料检验失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  static async getOrderContext(connection, orderId) {
    const [rows] = await connection.query(
      `SELECT
        po.id,
        po.order_no,
        po.supplier_id,
        COALESCE(po.supplier_name, s.name) AS supplier_name,
        po.status,
        s.code AS supplier_code
      FROM purchase_orders po
      LEFT JOIN suppliers s ON po.supplier_id = s.id
      WHERE po.id = ? AND po.deleted_at IS NULL
      FOR UPDATE`,
      [orderId]
    );

    if (!rows || rows.length === 0) {
      throw createBusinessError('采购订单不存在', 404);
    }

    return rows[0];
  }

  static async resolveMissingOrderSupplier(connection, order, receivingItems) {
    if (order.supplier_id) {
      if (order.supplier_code) return order;
      throw createBusinessError('供应商缺少编码，无法生成可追溯的来料批次号');
    }

    const resolvedPrices = await PurchasePriceService.resolvePurchasePrices(
      connection,
      receivingItems.map((item) => ({
        materialId: item.material_id,
        materialCode: item.material_code || item.materialCode,
      }))
    );
    const supplierIds = [
      ...new Set(
        resolvedPrices
          .map((priceInfo) => Number(priceInfo?.supplier_id))
          .filter((supplierId) => Number.isInteger(supplierId) && supplierId > 0)
      ),
    ];

    if (supplierIds.length === 0) {
      throw createBusinessError('供应商缺少编码，无法生成可追溯的来料批次号');
    }
    if (supplierIds.length > 1) {
      throw createBusinessError('本次到货物料存在多个历史供应商，请先在采购订单中指定供应商');
    }

    const [supplierRows] = await connection.query(
      `SELECT id, code, name
       FROM suppliers
       WHERE id = ? AND deleted_at IS NULL
       LIMIT 1`,
      [supplierIds[0]]
    );
    const supplier = supplierRows[0];
    if (!supplier) {
      throw createBusinessError('历史供应商不存在，请先在采购订单中指定有效供应商');
    }
    if (!supplier.code) {
      throw createBusinessError('历史供应商缺少编码，无法生成可追溯的来料批次号');
    }

    await connection.query(
      `UPDATE purchase_orders
       SET supplier_id = ?, supplier_name = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND deleted_at IS NULL`,
      [supplier.id, supplier.name, order.id]
    );

    logger.info(
      `[PurchaseReceiveInspectionService] 订单${order.order_no}供应商为空，已根据历史采购自动补齐为${supplier.name}`
    );

    return {
      ...order,
      supplier_id: supplier.id,
      supplier_name: supplier.name,
      supplier_code: supplier.code,
    };
  }

  static async getOrderItemContext(connection, orderId, materialId, orderItemId = null) {
    const [rows] = await connection.query(
      `SELECT
        poi.id AS order_item_id,
        poi.material_id,
        COALESCE(poi.material_code, m.code) AS material_code,
        COALESCE(poi.material_name, m.name) AS material_name,
        COALESCE(poi.specification, m.specs) AS specification,
        COALESCE(poi.unit_id, m.unit_id) AS unit_id,
        COALESCE(u1.name, u2.name, poi.unit) AS unit_name
      FROM purchase_order_items poi
      LEFT JOIN materials m ON poi.material_id = m.id
      LEFT JOIN units u1 ON poi.unit_id = u1.id
      LEFT JOIN units u2 ON m.unit_id = u2.id
      WHERE poi.order_id = ? AND poi.material_id = ? AND (? IS NULL OR poi.id = ?)`,
      [orderId, materialId, orderItemId, orderItemId]
    );

    if (!rows || rows.length === 0) {
      throw createBusinessError('采购订单物料不存在或已停用，请重新选择有效物料');
    }

    if (rows.length > 1) throw createBusinessError('同物料存在多条采购明细，请指定订单明细ID');
    return rows[0];
  }

  static async generateBatchNo(connection, supplierCode, supplierId) {
    const date = new Date();
    const [rules] = await connection.query(
      "SELECT sequence_length FROM coding_rules WHERE business_type = 'batch_number' AND is_active = 1 LIMIT 1"
    );
    const configuredLength = Number(rules[0]?.sequence_length);
    const sequenceLength =
      Number.isInteger(configuredLength) && configuredLength >= 1 && configuredLength <= 10
        ? configuredLength
        : 3;
    const dateStr = `${String(date.getFullYear()).slice(-2)}${String(date.getMonth() + 1).padStart(
      2,
      '0'
    )}${String(date.getDate()).padStart(2, '0')}`;

    // 基于已生成批次号取序号数值最大值（而非检验单行数），避免软删除导致计数回退撞号、并发重号
    const likePrefix = `${supplierCode}-${dateStr}`;
    const [rows] = await connection.query(
      `SELECT MAX(CAST(SUBSTRING(batch_no, ?) AS UNSIGNED)) AS max_seq
       FROM quality_inspections
       WHERE inspection_type = 'incoming' AND supplier_id = ? AND batch_no LIKE ?
       FOR UPDATE`,
      [likePrefix.length + 1, supplierId, `${likePrefix}%`]
    );

    const serialNo = String(Number(rows[0]?.max_seq || 0) + 1).padStart(sequenceLength, '0');
    return `${likePrefix}${serialNo}`;
  }
}

module.exports = PurchaseReceiveInspectionService;
