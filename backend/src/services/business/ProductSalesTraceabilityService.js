/**
 * 成品销售追溯服务
 * 实现从原材料批次到客户的完整追溯链路
 */

const { logger } = require('../../utils/logger');
const db = require('../../config/db');
const { resolveActorLabel } = require('../../utils/userUtils');
const {
  executeWithOperationalFallback,
  operationalLedgerUnionSubquery,
} = require('../../utils/operationalStockSql');

const validationError = (message) =>
  Object.assign(new Error(message), {
    statusCode: 400,
    code: 'VALIDATION_ERROR',
  });

class ProductSalesTraceabilityService {
  static _toDbValue(value) {
    return value === undefined ? null : value;
  }

  /**
   * 处理成品销售出库时的追溯记录
   * @param {Object} salesData - 销售出库数据
   * @param {Object} [externalConnection] - 外部数据库连接（可选）
   */
  static async handleProductSalesOutbound(salesData, externalConnection = null) {
    const connection = externalConnection || (await db.pool.getConnection());
    const shouldRelease = !externalConnection;

    try {
      if (shouldRelease) {
        await connection.beginTransaction();
      }

      const {
        outbound_id,
        outbound_no,
        order_id,
        delivery_date,
        items, // 销售的产品明细
        operator,
        operator_id,
      } = salesData;

      if (!Array.isArray(items) || items.length === 0) {
        throw validationError('销售出库单没有明细，不能完成');
      }

      const normalizedItems = items.map((item, index) => ({
        ...item,
        product_id: Number(
          item.productId ?? item.materialId ?? item.product_id ?? item.material_id
        ),
        quantity: Number(item.quantity ?? item.actual_quantity ?? item.actualQuantity),
        source_order_id: Number(
          item.sourceOrderId ?? item.source_order_id ?? item.orderId ?? item.order_id ?? order_id
        ),
        trace_line_key: item.id != null ? `item:${item.id}` : `line:${index}`,
      }));
      for (const item of normalizedItems) {
        if (
          !Number.isSafeInteger(item.product_id) ||
          item.product_id <= 0 ||
          !Number.isFinite(item.quantity) ||
          item.quantity <= 0
        ) {
          throw validationError('销售出库明细缺少物料或有效数量');
        }
        if (!Number.isSafeInteger(item.source_order_id) || item.source_order_id <= 0) {
          throw validationError('销售出库明细缺少来源订单，请先补全关联订单');
        }
      }

      // 在任何库存写入前，校验全部来源订单及其客户；多订单不能共用主表客户。
      const orderIds = [...new Set(normalizedItems.map((item) => item.source_order_id))];
      const [orders] = await connection.execute(
        `SELECT so.id, so.customer_id, c.id AS active_customer_id
         FROM sales_orders so
         LEFT JOIN customers c ON c.id = so.customer_id AND c.deleted_at IS NULL
         WHERE so.id IN (${orderIds.map(() => '?').join(',')}) AND so.deleted_at IS NULL`,
        orderIds
      );
      const ordersById = new Map(orders.map((order) => [Number(order.id), order]));
      for (const orderId of orderIds) {
        const order = ordersById.get(orderId);
        if (!order) throw validationError('关联销售订单不存在或已删除');
        if (!order.customer_id || !order.active_customer_id) {
          throw validationError('销售订单缺少有效客户，无法完成出库');
        }
      }

      logger.info(
        `Processing product sales traceability: outboundNo=${outbound_no}, orderIds=${orderIds.join(',')}`
      );

      for (const item of normalizedItems) {
        const order = ordersById.get(item.source_order_id);

        await this.createProductSalesTraceability(connection, {
          outbound_id,
          outbound_no,
          order_id: item.source_order_id,
          customer_id: order.customer_id,
          delivery_date,
          product_id: item.product_id,
          quantity: item.quantity,
          trace_line_key: item.trace_line_key,
          operator,
          operator_id,
        });
      }

      // 扣库成功后，同事务核销销售订单预留（支持多订单 source_order_id）
      await this.consumeSalesReservations(connection, order_id, normalizedItems);

      if (shouldRelease) {
        await connection.commit();
      }

      return {
        success: true,
        outbound_no,
        traced_items: items.length,
      };
    } catch (error) {
      if (shouldRelease) {
        await connection.rollback();
      }
      logger.error('处理成品销售追溯失败:', error);
      throw error;
    } finally {
      if (shouldRelease) {
        connection.release();
      }
    }
  }

  /**
   * 按订单汇总明细并核销 inventory_reservations（与扣库同事务）
   */
  static async consumeSalesReservations(connection, fallbackOrderId, items) {
    const InventoryReservationService = require('../InventoryReservationService');
    const byOrder = new Map();

    for (const item of items || []) {
      // 出库明细为 DB 行（snake）
      const materialId = item.product_id || item.material_id;
      const qty = parseFloat(item.quantity || item.actual_quantity || 0);
      const oid = item.source_order_id || item.order_id || fallbackOrderId;
      if (!oid || !materialId || !(qty > 0)) continue;

      if (!byOrder.has(oid)) {
        byOrder.set(oid, []);
      }
      byOrder.get(oid).push({ material_id: materialId, quantity: qty });
    }

    for (const [oid, consumedItems] of byOrder.entries()) {
      await InventoryReservationService.consumeReservation(oid, consumedItems, connection);
      logger.info(`销售出库核销预留: orderId=${oid}, items=${consumedItems.length}`);
    }
  }

  /**
   * 为单个产品创建销售追溯关系 (单表架构版本)
   */
  static async createProductSalesTraceability(connection, data) {
    try {
      const {
        outbound_id,
        outbound_no,
        order_id,
        customer_id,
        delivery_date,
        product_id,
        quantity,
        trace_line_key,
        operator,
        operator_id,
      } = data;

      if (!Number.isSafeInteger(Number(customer_id)) || Number(customer_id) <= 0) {
        throw validationError('销售出库缺少有效客户，请检查关联订单');
      }

      // 1. 获取产品信息
      const [productResult] = await connection.execute(
        `
        SELECT code, name FROM materials WHERE id = ? AND deleted_at IS NULL
      `,
        [product_id]
      );

      if (!productResult || productResult.length === 0) {
        throw validationError('所选成品不存在或已停用，请重新选择有效物料');
      }

      const product = productResult[0];

      // 2. 获取客户信息
      const [customerResult] = await connection.execute(
        `
        SELECT name, contact_person FROM customers WHERE id = ? AND deleted_at IS NULL
      `,
        [customer_id]
      );

      const customer = customerResult[0];
      if (!customer) {
        throw validationError('销售出库关联的客户不存在或已删除');
      }

      // 3. 使用FIFO原则获取成品批次
      const usedBatches = await this.allocateProductBatchesFIFO(
        connection,
        product_id,
        quantity,
        product.code
      );

      // 4. 为每个使用的成品批次创建销售追溯记录
      const InventoryService = require('../InventoryService');

      for (const batch of usedBatches) {
        // 创建成品销售追溯记录
        await connection.execute(
          `
          INSERT INTO product_sales_traceability (
            outbound_id, outbound_no, order_id, customer_id, customer_name,
            product_id, product_code, product_name, product_batch_number,
            allocated_quantity, delivery_date, operator, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        `,
          [
            outbound_id,
            outbound_no,
            order_id,
            customer_id,
            customer.name,
            product_id,
            product.code,
            product.name,
            batch.batch_number,
            batch.allocated_quantity,
            delivery_date,
            operator,
          ].map(this._toDbValue)
        );

        // ✅ 使用 InventoryService 更新库存
        await InventoryService.updateStock(
          {
            materialId: product_id,
            locationId: batch.location_id,
            quantity: -batch.allocated_quantity,
            transactionType: 'sales_outbound',
            referenceNo: outbound_no,
            referenceType: 'sales_outbound',
            operator: operator || (await resolveActorLabel(connection, operator_id)),
            businessApprovedById: operator_id || null,
            businessApprovedBy: operator || null,
            remark: `销售出库给客户: ${customer.name}`,
            batchNumber: batch.batch_number,
            transactionDate: delivery_date,
            idempotencyKey: `sales_outbound:${outbound_no}:${product_id}:${batch.batch_number}:${batch.location_id}:${trace_line_key ?? order_id}`,
            sourceId: outbound_id,
            sourceLineKey: `sales_outbound:${outbound_id}:${trace_line_key ?? `${order_id}:${product_id}`}`,
          },
          connection
        );
      }
    } catch (error) {
      logger.error('创建产品销售追溯失败:', error);
      throw error;
    }
  }

  /**
   * 使用FIFO原则分配成品批次 (单表架构版本)
   * 先按库位加库存锁，再读可用批次，避免并发销售超卖
   */
  static async allocateProductBatchesFIFO(
    connection,
    productId,
    requiredQuantity,
    productCode = null
  ) {
    try {
      const InventoryService = require('../InventoryService');
      const {
        executeWithOperationalAndLedgerFallback,
        operationalLocationStockSubquery,
      } = require('../../utils/operationalStockSql');

      // 先找出有可用业务库存（含待财务过账入库）的库位并加锁（与 InventoryService.updateStock 同一把锁）
      const [locationRows] = await executeWithOperationalAndLedgerFallback(
        connection,
        (includePending) => ({
          sql: `SELECT location_id
                FROM ${operationalLocationStockSubquery({
                  includePending,
                  havingClause: 'HAVING COALESCE(SUM(quantity), 0) > 0',
                  balanceWhereSql: 'AND material_id = ? AND location_id IS NOT NULL',
                  pendingWhereSql: 'AND l.material_id = ? AND l.location_id IS NOT NULL',
                })} op_loc`,
          params: includePending ? [productId, productId] : [productId],
        }),
        () => ({
          sql: `SELECT location_id
                FROM inventory_ledger
                WHERE material_id = ? AND location_id IS NOT NULL
                GROUP BY location_id
                HAVING COALESCE(SUM(quantity), 0) > 0`,
          params: [productId],
        }),
        'execute'
      );

      for (const row of locationRows) {
        await InventoryService.getCurrentStock(productId, row.location_id, connection, true, false);
      }

      // 锁后再读 FIFO 批次视图（已包含待财务过账入出库），保证并发下不会重复分配
      const [availableBatches] = await connection.execute(
        `
        SELECT
          batch_number,
          current_quantity as available_quantity,
          location_id,
          receipt_date
        FROM v_batch_stock v
        WHERE material_id = ?
          AND current_quantity > 0
        ORDER BY receipt_date ASC, batch_number ASC
          `,
        [productId]
      );

      const allocatedBatches = [];
      let remainingQuantity = parseFloat(requiredQuantity) || 0;

      for (const batch of availableBatches) {
        if (remainingQuantity <= 0) break;

        const available = parseFloat(batch.available_quantity) || 0;
        if (available <= 0) continue;

        const allocatedQuantity = Math.min(available, remainingQuantity);

        allocatedBatches.push({
          batch_number: batch.batch_number,
          location_id: batch.location_id,
          allocated_quantity: allocatedQuantity,
          before_quantity: available,
        });

        remainingQuantity -= allocatedQuantity;
      }

      if (remainingQuantity > 0) {
        throw Object.assign(
          new Error(
            `成品“${productCode || '所选物料'}”可用库存不足，缺少数量: ${remainingQuantity}`
          ),
          {
            statusCode: 400,
            code: 'INSUFFICIENT_STOCK',
          }
        );
      }

      return allocatedBatches;
    } catch (error) {
      logger.error('FIFO分配成品批次失败:', error);
      throw error;
    }
  }

  /**
   * 获取成品的完整追溯链路 (单表架构版本)
   * @param {string} productCode - 产品编码
   * @param {string} batchNumber - 成品批次号
   */
  static async getProductFullTraceability(productCode, batchNumber) {
    const connection = await db.pool.getConnection();

    try {
      // 统一聚合正式台账与待财务过账流水，支持未过账即出库成品批次全链路追溯
      const [productBatch] = await executeWithOperationalFallback(connection, (includePending) => ({
        sql: `
        SELECT
          il.material_id,
          il.batch_number,
          SUM(il.quantity) as current_quantity,
          SUM(CASE WHEN il.quantity > 0 THEN il.quantity ELSE 0 END) as original_quantity,
          COALESCE(MIN(CASE WHEN il.quantity > 0 THEN il.created_at END), MIN(il.created_at)) as receipt_date,
          m.code as material_code,
          m.name as material_name,
          m.specs as product_specs,
          u.name as unit
        FROM ${operationalLedgerUnionSubquery({ includePending })} il
        LEFT JOIN materials m ON il.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE m.code = ? AND il.batch_number = ?
        GROUP BY il.material_id, il.batch_number, m.code, m.name, m.specs, u.name
          `,
        params: [productCode, batchNumber],
      }));

      if (!productBatch || productBatch.length === 0) {
        throw new Error(`未找到成品批次: ${productCode} - ${batchNumber}`);
      }

      const batch = productBatch[0];

      // 获取原材料（基于 batch_relationships，兼容待财务过账采购入库批次）
      const [rawMaterials] = await executeWithOperationalFallback(connection, (includePending) => {
        const ledgerSrc = operationalLedgerUnionSubquery({ includePending });
        return {
          sql: `
          SELECT
            m.code as raw_material_code,
            m.name as raw_material_name,
            m.specs as specification,
            u.name as unit,
            br.parent_batch_number as raw_material_batch,
            COALESCE(
              (SELECT NULLIF(op_s.supplier_name, '')
               FROM ${ledgerSrc} op_s
               WHERE op_s.material_id = m.id
                 AND op_s.batch_number = br.parent_batch_number
                 AND op_s.quantity > 0
                 AND NULLIF(op_s.supplier_name, '') IS NOT NULL
               ORDER BY op_s.created_at ASC
               LIMIT 1),
              (SELECT s.name
               FROM inventory_ledger il_s
               JOIN suppliers s ON il_s.supplier_id = s.id
               WHERE il_s.material_id = m.id
                 AND il_s.batch_number = br.parent_batch_number
                 AND il_s.quantity > 0
               ORDER BY il_s.created_at ASC
               LIMIT 1)
            ) as supplier_name,
            (SELECT il_dt.created_at
             FROM ${ledgerSrc} il_dt
             WHERE il_dt.material_id = m.id
               AND il_dt.batch_number = br.parent_batch_number
               AND il_dt.quantity > 0
             ORDER BY il_dt.created_at ASC
             LIMIT 1) as receipt_date,
            br.consumed_quantity as consumed_quantity
          FROM batch_relationships br
          LEFT JOIN materials m ON m.code = br.parent_material_code
          LEFT JOIN units u ON m.unit_id = u.id
          WHERE br.child_batch_number = ?
            AND br.child_material_code = ?
            AND br.relationship_type = 'consume'
          ORDER BY receipt_date ASC, m.code ASC
            `,
          params: [batchNumber, productCode],
        };
      });

      // 获取销售记录（使用batch_number）
      const [salesRecords] = await connection.execute(
        `
        SELECT
          pst.outbound_no,
          pst.customer_name,
          pst.allocated_quantity,
          pst.delivery_date,
          pst.created_at as sales_created_at,
          so.order_no,
          c.contact_person
        FROM product_sales_traceability pst
        LEFT JOIN sales_orders so ON pst.order_id = so.id
        LEFT JOIN customers c ON pst.customer_id = c.id
        WHERE pst.product_batch_number = ?
          AND pst.product_code = ?
          ORDER BY pst.created_at DESC
          `,
        [batchNumber, productCode]
      );

      return {
        success: true,
        data: {
          product_batch: batch,
          raw_materials: rawMaterials,
          production_info: null,
          sales_records: salesRecords,
          traceability_summary: {
            raw_material_batches: rawMaterials.length,
            total_sales: salesRecords.reduce(
              (sum, record) => sum + parseFloat(record.allocated_quantity),
              0
            ),
            customers_count: new Set(salesRecords.map((r) => r.customer_name)).size,
            remaining_quantity: batch.current_quantity,
          },
        },
      };
    } catch (error) {
      logger.error('获取成品完整追溯失败:', error);
      return {
        success: false,
        message: '获取成品完整追溯失败，请稍后重试',
      };
    } finally {
      connection.release();
    }
  }

  /**
   * 反向追溯：根据客户查找使用的原材料批次 (单表架构版本)
   * @param {number} customerId - 客户ID
   * @param {string} productCode - 产品编码（可选）
   */
  static async getCustomerMaterialTraceability(customerId, productCode = null) {
    const connection = await db.pool.getConnection();

    try {
      let productFilter = '';
      const params = [customerId];

      if (productCode) {
        productFilter = 'AND pst.product_code = ?';
        params.push(productCode);
      }

      // 批号只在物料内唯一；历史追溯从关系和台账读取，不依赖当前剩余库存。
      const [traceabilityData] = await connection.execute(
        `
        SELECT
          pst.id as traceability_id,
          pst.customer_name,
          pst.outbound_no,
          pst.delivery_date,
          pst.product_code,
          pst.product_name,
          pst.product_batch_number,
          pst.allocated_quantity,
          br.parent_material_code as raw_material_code,
          m.name as raw_material_name,
          br.parent_batch_number as raw_material_batch,
          (SELECT COALESCE(NULLIF(il_s.supplier_name, ''), s.name)
           FROM inventory_ledger il_s
           LEFT JOIN suppliers s ON il_s.supplier_id = s.id
           WHERE il_s.material_id = m.id
             AND il_s.batch_number = br.parent_batch_number
             AND il_s.quantity > 0
           ORDER BY il_s.created_at ASC, il_s.id ASC
           LIMIT 1) as supplier_name,
          (SELECT il_dt.created_at
           FROM inventory_ledger il_dt
           WHERE il_dt.material_id = m.id
             AND il_dt.batch_number = br.parent_batch_number
             AND il_dt.quantity > 0
           ORDER BY il_dt.created_at ASC, il_dt.id ASC
           LIMIT 1) as receipt_date,
          br.consumed_quantity as consumed_quantity
        FROM product_sales_traceability pst
        LEFT JOIN batch_relationships br
          ON pst.product_batch_number = br.child_batch_number
          AND pst.product_code = br.child_material_code
          AND br.relationship_type = 'consume'
        LEFT JOIN materials m ON br.parent_material_code = m.code
        WHERE pst.customer_id = ? ${productFilter}
        ORDER BY pst.delivery_date DESC, pst.id ASC, receipt_date ASC
          `,
        params
      );

      // 一个出库单可有多个产品/批次，保留每条销售分配的身份和数量。
      const groupedData = new Map();
      traceabilityData.forEach((record) => {
        const key = record.traceability_id;
        if (!groupedData.has(key)) {
          groupedData.set(key, {
            outbound_no: record.outbound_no,
            customer_name: record.customer_name,
            delivery_date: record.delivery_date,
            product_code: record.product_code,
            product_name: record.product_name,
            product_batch_number: record.product_batch_number,
            allocated_quantity: record.allocated_quantity,
            raw_materials: [],
          });
        }

        if (record.raw_material_batch == null) return;
        groupedData.get(key).raw_materials.push({
          material_code: record.raw_material_code,
          material_name: record.raw_material_name,
          batch_number: record.raw_material_batch,
          supplier_name: record.supplier_name,
          receipt_date: record.receipt_date,
          consumed_quantity: record.consumed_quantity,
        });
      });

      return {
        success: true,
        data: [...groupedData.values()],
      };
    } catch (error) {
      logger.error('获取客户原材料追溯失败:', error);
      return {
        success: false,
        message: '获取客户原材料追溯失败，请稍后重试',
      };
    } finally {
      connection.release();
    }
  }
}

module.exports = ProductSalesTraceabilityService;
