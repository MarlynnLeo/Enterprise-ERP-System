/**
 * PurchaseOrderService.js
 * @description 采购订单服务类 - 统一处理重复的业务逻辑
 * @date 2025-09-29
 * @version 1.0.0
 */

const { logger } = require('../utils/logger');
const { lineAmount, normalizeTaxRate, roundMoney, taxAmount } = require('../utils/money');
const { resolveUnitPrice } = require('../utils/unitPriceFields');
const { purchaseQuantity } = require('../utils/purchase/purchaseValidation');
const { assertWorkbenchRevision } = require('../utils/workbenchRevision');
const {
  PURCHASE_ORDER_COLUMNS,
  PURCHASE_ORDER_ITEMS_COLUMNS,
} = require('../utils/purchase/purchaseSqlColumns');

function createBusinessError(message, statusCode = 400) {
  const error = new Error(message);
  error.statusCode = statusCode;
  error.code = statusCode === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR';
  return error;
}

class PurchaseOrderService {
  /**
   * 获取物料信息
   * @param {Object} connection - 数据库连接
   * @param {number} materialId - 物料ID
   * @returns {Object|null} 物料信息
   */
  static async getMaterialInfo(connection, materialId) {
    try {
      const [rows] = await connection.query(
        'SELECT code, name, specs, unit_id FROM materials WHERE id = ? AND deleted_at IS NULL AND status = 1',
        [materialId]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error(`查询物料信息失败，物料ID: ${materialId}`, error);
      throw error;
    }
  }

  /**
   * 获取供应商信息
   * @param {Object} connection - 数据库连接
   * @param {number} supplierId - 供应商ID
   * @returns {Object|null} 供应商信息
   */
  static async getSupplierInfo(connection, supplierId) {
    try {
      const [rows] = await connection.query(
        'SELECT name FROM suppliers WHERE id = ? AND deleted_at IS NULL AND status = 1',
        [supplierId]
      );
      return rows[0] || null;
    } catch (error) {
      logger.error(`查询供应商信息失败，供应商ID: ${supplierId}`, error);
      throw error;
    }
  }

  /**
   * Recalculate requisition completion from active purchase orders.
   * A requisition is completed only when every requested material quantity has
   * been covered by non-cancelled, non-deleted purchase orders.
   * @param {Object} connection - 数据库连接
   * @param {number} requisitionId - 申请单ID
   */
  static async syncRequisitionStatusFromOrders(connection, requisitionId) {
    if (!requisitionId) return null;

    const [requisitionRows] = await connection.query(
      'SELECT id, status FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [requisitionId]
    );
    if (requisitionRows.length === 0) {
      throw createBusinessError('采购申请不存在或已被删除', 404);
    }
    const currentStatus = requisitionRows[0].status;
    if (!['submitted', 'approved', 'completed'].includes(currentStatus)) {
      throw createBusinessError('当前采购申请状态不允许生成采购订单');
    }

    const [requisitionItems] = await connection.query(
      `SELECT material_id, material_code, quantity
       FROM purchase_requisition_items
       WHERE requisition_id = ?`,
      [requisitionId]
    );
    if (requisitionItems.length === 0) {
      throw createBusinessError('采购申请没有有效的物料明细');
    }

    const [orderedItems] = await connection.query(
      `SELECT poi.material_id, poi.material_code, SUM(COALESCE(poi.quantity, 0)) AS ordered_quantity
       FROM purchase_order_items poi
       JOIN purchase_orders po ON poi.order_id = po.id
       WHERE po.requisition_id = ?
         AND po.deleted_at IS NULL
         AND po.status <> 'cancelled'
       GROUP BY poi.material_id, poi.material_code`,
      [requisitionId]
    );

    const requiredQuantityByKey = new Map();
    requisitionItems.forEach((item) => {
      const key = this.getPrimaryMaterialMatchKey(item);
      if (!key) {
        throw createBusinessError('采购申请明细缺少有效物料');
      }
      requiredQuantityByKey.set(
        key,
        (requiredQuantityByKey.get(key) || 0) + (parseFloat(item.quantity) || 0)
      );
    });

    const orderedQuantityByKey = new Map();
    orderedItems.forEach((item) => {
      const key = this.getPrimaryMaterialMatchKey(item);
      if (!key) return;
      orderedQuantityByKey.set(
        key,
        (orderedQuantityByKey.get(key) || 0) + (parseFloat(item.ordered_quantity) || 0)
      );
    });

    let totalRequired = 0;
    let totalOrdered = 0;
    let allOrdered = true;
    for (const [key, requiredQuantity] of requiredQuantityByKey) {
      const orderedQuantity = orderedQuantityByKey.get(key) || 0;
      totalRequired += requiredQuantity;
      totalOrdered += Math.min(orderedQuantity, requiredQuantity);
      if (orderedQuantity + 0.0001 < requiredQuantity) allOrdered = false;
    }

    const nextStatus = allOrdered ? 'completed' : 'submitted';
    if (nextStatus !== currentStatus) {
      const [updateResult] = await connection.query(
        `UPDATE purchase_requisitions
         SET status = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND deleted_at IS NULL`,
        [nextStatus, requisitionId]
      );
      if (!updateResult || updateResult.affectedRows === 0) {
        throw createBusinessError('更新采购申请状态失败，请刷新后重试');
      }
    }

    logger.info(
      `Purchase requisition status synchronized: requisitionId=${requisitionId}, from=${currentStatus}, to=${nextStatus}, ordered=${totalOrdered}, required=${totalRequired}`
    );

    return {
      requisitionId,
      status: nextStatus,
      previousStatus: currentStatus,
      totalRequired,
      totalOrdered,
      completed: allOrdered,
    };
  }

  static getPrimaryMaterialMatchKey(item = {}) {
    const materialId = Number(item.material_id);
    const materialCode = String(item.material_code || '').trim();
    if (Number.isInteger(materialId) && materialId > 0) {
      return `id:${materialId}`;
    }
    if (materialCode) {
      return `code:${materialCode}`;
    }
    return null;
  }

  static async validateRequisitionAllocation(
    connection,
    requisitionId,
    items,
    excludeOrderId = null
  ) {
    if (!requisitionId) return null;
    const [requisitions] = await connection.query(
      'SELECT id, requisition_number, status FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [requisitionId]
    );
    const requisition = requisitions[0];
    if (!requisition) throw createBusinessError('采购申请不存在', 404);
    if (!['submitted', 'approved', 'completed'].includes(requisition.status))
      throw createBusinessError('只能从已提交的采购申请生成订单');
    const [requested] = await connection.query(
      'SELECT material_id, material_code, quantity FROM purchase_requisition_items WHERE requisition_id = ? FOR UPDATE',
      [requisitionId]
    );
    const [allocated] = await connection.query(
      `SELECT poi.material_id, poi.quantity FROM purchase_order_items poi
         JOIN purchase_orders po ON po.id = poi.order_id
        WHERE po.requisition_id = ? AND po.deleted_at IS NULL AND po.status <> 'cancelled'
          AND (? IS NULL OR po.id <> ?) FOR UPDATE`,
      [requisitionId, excludeOrderId, excludeOrderId]
    );
    const capacity = new Map();
    const materialCodeById = new Map();
    for (const item of requested)
      materialCodeById.set(Number(item.material_id), String(item.material_code || '').trim());
    for (const item of requested)
      capacity.set(
        Number(item.material_id),
        (capacity.get(Number(item.material_id)) || 0) + Number(item.quantity)
      );
    for (const item of allocated)
      capacity.set(
        Number(item.material_id),
        (capacity.get(Number(item.material_id)) || 0) - Number(item.quantity)
      );
    for (const item of items) {
      const materialId = Number(item.material_id ?? item.materialId);
      const remaining = capacity.get(materialId);
      if (remaining === undefined) throw createBusinessError('采购订单包含不属于来源申请的物料');
      const quantity = purchaseQuantity(item.quantity);
      if (quantity > remaining + 0.0001) {
        const materialCode = String(
          item.material_code ?? item.materialCode ?? materialCodeById.get(materialId) ?? ''
        ).trim();
        throw createBusinessError(
          `采购数量超过申请剩余可采购量：物料“${materialCode || '所选物料'}”，可采购${Math.max(remaining, 0)}，本次${quantity}`
        );
      }
      capacity.set(materialId, remaining - quantity);
    }
    return requisition;
  }

  // Only quantity edits on retained materials change the original demand.
  // Adding/removing materials or changing the source keeps normal allocation rules.
  // The caller holds the order lock and saves both documents in one transaction.
  static async syncRequisitionQuantitiesForOrderEdit(connection, requisitionId, orderId, items) {
    const [requisitions] = await connection.query(
      'SELECT id, status FROM purchase_requisitions WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [requisitionId]
    );
    if (!requisitions.length) throw createBusinessError('采购申请不存在', 404);
    if (!['submitted', 'approved', 'completed'].includes(requisitions[0].status)) {
      throw createBusinessError('只能修改已提交采购申请关联的订单数量');
    }
    const [requested] = await connection.query(
      `SELECT id, material_id, quantity FROM purchase_requisition_items
       WHERE requisition_id = ? ORDER BY id FOR UPDATE`,
      [requisitionId]
    );
    const [previousItems] = await connection.query(
      'SELECT material_id, quantity FROM purchase_order_items WHERE order_id = ? FOR UPDATE',
      [orderId]
    );
    // Work in hundredths to avoid rounding errors when applying repeated edits.
    const quantitiesByMaterial = (lines) => {
      const quantities = new Map();
      for (const line of lines) {
        const materialId = Number(line.material_id ?? line.materialId);
        const quantity = Math.round(purchaseQuantity(line.quantity) * 100);
        quantities.set(materialId, (quantities.get(materialId) || 0) + quantity);
      }
      return quantities;
    };
    const previous = quantitiesByMaterial(previousItems);
    const next = quantitiesByMaterial(items);
    const updates = [];
    for (const [materialId, quantity] of next) {
      if (!previous.has(materialId)) continue;
      let difference = quantity - previous.get(materialId);
      if (!difference) continue;
      const rows = requested.filter((row) => Number(row.material_id) === materialId);
      if (!rows.length) throw createBusinessError('采购订单包含不属于来源申请的物料');
      // Apply the delta once per material, even when either document has duplicate rows.
      // Retain every source row and its positive quantity; other materials are untouched.
      for (const row of [...rows].reverse()) {
        const oldQuantity = Math.round(Number(row.quantity) * 100);
        const adjustment =
          difference > 0
            ? Math.min(difference, 9999999999 - oldQuantity)
            : Math.max(difference, 1 - oldQuantity);
        if (adjustment) {
          updates.push({ id: row.id, quantity: (oldQuantity + adjustment) / 100 });
          difference -= adjustment;
        }
        if (!difference) break;
      }
      if (difference) {
        throw createBusinessError(
          '同步采购申请数量失败：申请明细数量须在0.01至99999999.99之间，请检查同物料的重复明细'
        );
      }
    }
    for (const update of updates) {
      await connection.query(
        `UPDATE purchase_requisition_items SET quantity = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND requisition_id = ?`,
        [update.quantity, update.id, requisitionId]
      );
    }
    if (updates.length) {
      await connection.query(
        'UPDATE purchase_requisitions SET updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [requisitionId]
      );
    }
  }

  static async assertOrderCanCancel(connection, orderId) {
    const [items] = await connection.query(
      'SELECT received_quantity, warehoused_quantity FROM purchase_order_items WHERE order_id = ? FOR UPDATE',
      [orderId]
    );
    if (
      items.some(
        (item) =>
          Number(item.received_quantity) > 0.0001 || Number(item.warehoused_quantity) > 0.0001
      )
    ) {
      throw createBusinessError('采购订单已有收货或入库数量，请先处理收货、退货后再取消');
    }
    const [receipts] = await connection.query(
      "SELECT id FROM purchase_receipts WHERE order_id = ? AND deleted_at IS NULL AND status <> 'cancelled' LIMIT 1 FOR UPDATE",
      [orderId]
    );
    if (receipts.length)
      throw createBusinessError('采购订单仍有关联收货单，请先处理收货单后再取消');
  }

  /**
   * Backward-compatible entry point. Completion is derived from quantities
   * instead of being written directly by callers.
   */
  static async updateRequisitionStatus(connection, requisitionId, status = 'completed') {
    if (status === 'completed') {
      return this.syncRequisitionStatusFromOrders(connection, requisitionId);
    }

    const [updateResult] = await connection.query(
      `UPDATE purchase_requisitions
       SET status = ?, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND deleted_at IS NULL`,
      [status, requisitionId]
    );
    if (!updateResult || updateResult.affectedRows === 0) {
      throw createBusinessError('更新采购申请状态失败，请刷新后重试');
    }
    return { requisitionId, status };
  }

  /**
   * 处理物料项目信息补充
   * @param {Object} connection - 数据库连接
   * @param {Object} item - 物料项目
   * @returns {Object} 处理后的物料项目
   */
  static async processOrderItem(connection, item) {
    const {
      material_id,
      material_code,
      specification,
      unit_id,
      price,
      unit_price,
      quantity,
      total_price: totalPrice,
    } = item;

    // 库列权威名为 price；入参兼容 unit_price / unitPrice
    const hasRaw =
      (price !== null && price !== undefined && price !== '') ||
      (unit_price !== null && unit_price !== undefined && unit_price !== '') ||
      (item.unitPrice !== null && item.unitPrice !== undefined && item.unitPrice !== '');
    if (!hasRaw) {
      throw createBusinessError(`物料 ${material_code || '所选物料'} 的单价缺失，请先维护采购价格`);
    }
    const itemPrice = resolveUnitPrice(item, { fallback: Number.NaN });
    const itemQuantity = purchaseQuantity(quantity, `物料 ${material_code || '所选物料'} 的数量`);
    const itemTaxRate = normalizeTaxRate(item.tax_rate ?? item.taxPercent ?? item.tax_percent, 0);
    const itemAmount =
      totalPrice !== undefined ? roundMoney(totalPrice) : lineAmount(itemQuantity, itemPrice);
    const itemTaxAmount =
      item.tax_amount !== undefined || item.taxAmount !== undefined
        ? roundMoney(item.tax_amount ?? item.taxAmount)
        : taxAmount(itemAmount, itemTaxRate);

    const materialInfo = await this.getMaterialInfo(connection, material_id);
    if (!materialInfo) {
      throw createBusinessError(
        `物料“${material_code || '所选物料'}”不存在或已停用，请重新选择有效物料`
      );
    }
    const itemCode = materialInfo.code;
    const itemName = materialInfo.name;
    const itemSpec = specification || materialInfo.specs || '';
    const itemUnitId = unit_id || materialInfo.unit_id;

    // 检查必须字段
    if (!itemCode || !itemName) {
      throw createBusinessError(`物料信息不完整：${itemCode || '所选物料'}，请先完善物料基础资料`);
    }

    // 数据完整性校验：价格和数量必须为非负数
    if (itemQuantity <= 0) {
      throw createBusinessError(`物料 ${itemCode} 的数量必须大于0，当前值: ${quantity}`);
    }
    if (!Number.isFinite(itemPrice) || itemPrice < 0) {
      throw createBusinessError(`物料 ${itemCode} 的单价不能为负数，当前值: ${itemPrice}`);
    }

    return {
      material_id,
      material_code: itemCode,
      material_name: itemName,
      specification: itemSpec,
      unit_id: itemUnitId,
      price: itemPrice, // 写入 purchase_order_items.price
      unit_price: itemPrice, // 内存双写，便于后续逻辑统一读取
      quantity: itemQuantity,
      tax_rate: itemTaxRate,
      tax_amount: itemTaxAmount,
      amount: itemAmount,
      metal_symbol: item.metal_symbol || null,
      metal_price: item.metal_price ?? null,
      metal_price_min: item.metal_price_min ?? null,
      metal_price_max: item.metal_price_max ?? null,
      metal_price_band_label: item.metal_price_band_label || null,
      price_source: item.price_source || null,
      metal_price_scheme_id: item.metal_price_scheme_id ?? null,
      metal_price_item_id: item.metal_price_item_id ?? null,
    };
  }

  /**
   * 批量处理订单物料项目
   * @param {Object} connection - 数据库连接
   * @param {Array} items - 物料项目数组
   * @returns {Array} 处理后的物料项目数组
   */
  static async processOrderItems(connection, items) {
    if (!items || items.length === 0) {
      return [];
    }

    const processedItems = [];
    for (const item of items) {
      const processedItem = await this.processOrderItem(connection, item);
      processedItems.push(processedItem);
    }

    return processedItems;
  }

  /**
   * 插入订单物料项目
   * @param {Object} connection - 数据库连接
   * @param {number} orderId - 订单ID
   * @param {Array} items - 物料项目数组
   */
  static async insertOrderItems(connection, orderId, items) {
    if (!items || items.length === 0) {
      return;
    }

    const processedItems = await this.processOrderItems(connection, items);

    if (processedItems.length === 0) {
      return;
    }

    const placeholders = processedItems
      .map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .join(', ');
    const values = [];
    for (const item of processedItems) {
      values.push(
        orderId,
        item.material_id,
        item.material_code,
        item.material_name,
        item.specification,
        null, // unit字段设为null
        item.unit_id,
        item.price,
        item.quantity,
        item.amount,
        item.amount,
        item.tax_rate,
        item.tax_amount,
        item.metal_symbol || null,
        item.metal_price ?? null,
        item.metal_price_min ?? null,
        item.metal_price_max ?? null,
        item.metal_price_band_label || null,
        item.price_source || null,
        item.metal_price_scheme_id ?? null,
        item.metal_price_item_id ?? null
      );
    }

    await connection.query(
      `INSERT INTO purchase_order_items
      (order_id, material_id, material_code, material_name, specification, unit, unit_id, price, quantity, total, amount_excluding_tax, tax_rate, tax_amount, metal_symbol, metal_price, metal_price_min, metal_price_max, metal_price_band_label, price_source, metal_price_scheme_id, metal_price_item_id)
      VALUES ${placeholders}`,
      values
    );
  }

  /**
   * 验证供应商存在性
   * @param {Object} connection - 数据库连接
   * @param {number} supplierId - 供应商ID
   * @returns {string} 供应商名称
   * @throws {Error} 供应商不存在时抛出错误
   */
  static async validateSupplier(connection, supplierId) {
    const supplierInfo = await this.getSupplierInfo(connection, supplierId);

    if (!supplierInfo) {
      throw createBusinessError('供应商不存在或已停用');
    }

    return supplierInfo.name;
  }

  /**
   * 验证订单状态是否可编辑
   * @param {Object} connection - 数据库连接
   * @param {number} orderId - 订单ID
   * @returns {Object} 订单信息
   * @throws {Error} 订单不存在或状态不可编辑时抛出错误
   */
  static async validateOrderEditable(connection, orderId, expectedRevision) {
    const [checkRows] = await connection.query(
      'SELECT status, requisition_id FROM purchase_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
      [orderId]
    );

    if (expectedRevision !== undefined) {
      const [orders] = await connection.query(
        `SELECT ${PURCHASE_ORDER_COLUMNS} FROM purchase_orders WHERE id = ? AND deleted_at IS NULL FOR UPDATE`,
        [orderId]
      );
      const [items] = await connection.query(
        `SELECT ${PURCHASE_ORDER_ITEMS_COLUMNS} FROM purchase_order_items WHERE order_id = ? ORDER BY id FOR UPDATE`,
        [orderId]
      );
      assertWorkbenchRevision('purchase-order', expectedRevision, orders[0] ?? null, items);
    }

    if (checkRows.length === 0) {
      throw createBusinessError('采购订单不存在或已被删除', 404);
    }

    const currentStatus = checkRows[0].status;
    if (currentStatus !== 'draft') {
      throw createBusinessError('只能编辑草稿状态的采购订单，审批中的订单请先撤回');
    }

    return checkRows[0];
  }
}

module.exports = PurchaseOrderService;
