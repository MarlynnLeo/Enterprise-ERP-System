const db = require('../config/db');
const InventoryService = require('./InventoryService');
const Precision = require('../utils/precision');

/**
 * Inventory reservation service for sales orders.
 *
 * The important rule here is that an order can be marked ready to ship only
 * after its own active reservations cover every order line. Re-running the
 * reservation flow is idempotent for the same order: existing active
 * reservations count toward the requirement and only the remaining quantity is
 * reserved.
 */
class InventoryReservationService {
  buildReservationKey(orderId, materialId, locationId) {
    return `SO:${orderId}:${materialId}:${locationId}`;
  }

  async reserveInventoryForOrder(orderId, orderNo, items, userId, connection = null) {
    const conn = connection || (await db.pool.getConnection());
    const shouldReleaseConnection = !connection;

    try {
      if (!connection) {
        await conn.beginTransaction();
      }

      const reservations = [];
      const insufficientItems = [];
      // Reservations are keyed by order/material/location, so repeated order
      // lines must contribute to one combined requirement for that material.
      const requiredByMaterial = new Map();
      for (const item of items) {
        const materialId = Number(item.material_id);
        const quantity = Number(item.quantity ?? item.ordered_quantity ?? 0);
        if (
          !Number.isInteger(materialId) ||
          materialId <= 0 ||
          !Number.isFinite(quantity) ||
          quantity <= 0
        ) {
          throw new Error(
            'Inventory reservations require a valid material and a positive quantity'
          );
        }
        requiredByMaterial.set(
          materialId,
          Precision.add(requiredByMaterial.get(materialId) || 0, quantity)
        );
      }
      const sortedRequirements = [...requiredByMaterial.entries()].sort(([a], [b]) => a - b);
      const materialIds = sortedRequirements.map(([id]) => id);
      const materialInfoMap = await InventoryService.getBatchMaterialInfo(materialIds, conn);
      const reservationPlans = [];

      // 第一阶段：严格按 material_id ASC 锁库存再锁预留表（与销售出库锁序一致防死锁），并完成整单可用量预检
      for (const [materialId, requiredQuantity] of sortedRequirements) {
        const matInfo = materialInfoMap.get(materialId);
        if (!matInfo) {
          throw new Error('所选物料不存在或未配置默认仓库，请先维护物料资料');
        }

        const material = {
          id: materialId,
          code: matInfo.code || matInfo.materialCode,
          name: matInfo.name || matInfo.materialName,
        };
        const locationId = matInfo.locationId;

        if (typeof InventoryService._lockStockLocation === 'function') {
          await InventoryService._lockStockLocation(materialId, locationId, conn);
        }

        const reservationKey = this.buildReservationKey(orderId, materialId, locationId);
        const [existingRows] = await conn.execute(
          `SELECT id, reserved_quantity
           FROM inventory_reservations
           WHERE order_id = ? AND material_id = ? AND location_id = ? AND status = 'active'
           FOR UPDATE`,
          [orderId, materialId, locationId]
        );
        const alreadyReserved = existingRows.reduce(
          (sum, row) => Precision.add(sum, parseFloat(row.reserved_quantity) || 0),
          0
        );

        const availableForOrder = await this.getAvailableStock(
          materialId,
          locationId,
          conn,
          orderId
        );
        const remainingQuantity = Math.max(0, Precision.sub(requiredQuantity, alreadyReserved));
        // availableForOrder excludes other orders only; this order's existing
        // reservations already consume part of that stock and cannot be added again.
        const availableForNewReservation = Math.max(
          0,
          Precision.sub(availableForOrder, alreadyReserved)
        );
        const reservableQuantity = Math.min(availableForNewReservation, remainingQuantity);
        const projectedTotal = Precision.add(alreadyReserved, reservableQuantity);

        if (projectedTotal < requiredQuantity) {
          insufficientItems.push({
            materialId,
            materialCode: material.code,
            materialName: material.name,
            required: requiredQuantity,
            requiredQuantity,
            available: availableForOrder,
            availableStock: availableForOrder,
            reserved: alreadyReserved,
            shortage: Precision.sub(requiredQuantity, projectedTotal),
          });
        }

        reservationPlans.push({
          materialId,
          material,
          locationId,
          reservationKey,
          existingId: existingRows[0]?.id || null,
          requiredQuantity,
          alreadyReserved,
          reservableQuantity,
        });
      }

      const fullSuccess = insufficientItems.length === 0;

      // 第二阶段：仅当整单所有明细均满足库存时才写入 active 预留；任一缺货绝不残留半截预留记录
      if (fullSuccess) {
        for (const plan of reservationPlans) {
          const {
            materialId,
            material,
            locationId,
            reservationKey,
            existingId,
            requiredQuantity,
            alreadyReserved,
            reservableQuantity,
          } = plan;

          if (reservableQuantity > 0) {
            let reservationId = existingId;
            if (reservationId) {
              await conn.execute(
                `UPDATE inventory_reservations
                    SET reserved_quantity = reserved_quantity + ?,
                        reservation_key = ?,
                        updated_at = NOW()
                  WHERE id = ? AND status = 'active'`,
                [reservableQuantity, reservationKey, reservationId]
              );
            } else {
              const [reservationResult] = await conn.execute(
                `INSERT INTO inventory_reservations (
                  order_id, order_no, material_id, material_code, material_name,
                  location_id, reserved_quantity, status, created_by, remarks, reservation_key
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
                ON DUPLICATE KEY UPDATE
                  reserved_quantity = reserved_quantity + VALUES(reserved_quantity),
                  updated_at = NOW(),
                  id = LAST_INSERT_ID(id)`,
                [
                  orderId,
                  orderNo,
                  materialId,
                  material.code,
                  material.name,
                  locationId,
                  reservableQuantity,
                  userId || null,
                  `Order ${orderNo} inventory reservation`,
                  reservationKey,
                ]
              );
              reservationId = reservationResult.insertId;
            }

            reservations.push({
              id: reservationId,
              materialId,
              materialCode: material.code,
              materialName: material.name,
              locationId,
              reservedQuantity: reservableQuantity,
              requiredQuantity,
              alreadyReserved,
            });
          } else if (alreadyReserved > 0) {
            reservations.push({
              id: existingId,
              materialId,
              materialCode: material.code,
              materialName: material.name,
              locationId,
              reservedQuantity: alreadyReserved,
              requiredQuantity,
              alreadyReserved,
            });
          }
        }
      }

      if (!connection) {
        await conn.commit();
      }

      const partialSuccess = false;

      return {
        success: fullSuccess,
        fullSuccess,
        partialSuccess,
        reservations,
        insufficientItems,
        message: fullSuccess
          ? `Reserved all inventory for ${reservations.length} items`
          : `Insufficient inventory for ${insufficientItems.length} items; no partial active reservations written`,
      };
    } catch (error) {
      if (!connection) {
        await conn.rollback();
      }
      throw error;
    } finally {
      if (shouldReleaseConnection) {
        conn.release();
      }
    }
  }

  async releaseInventoryReservation(orderId, userId, connection = null) {
    const conn = connection || (await db.pool.getConnection());
    const shouldReleaseConnection = !connection;

    try {
      if (!connection) {
        await conn.beginTransaction();
      }

      const [reservations] = await conn.execute(
        'SELECT id, order_id, order_no, material_id, material_code, material_name, location_id, reserved_quantity, status, reserved_at, released_at, created_by, remarks, created_at, updated_at FROM inventory_reservations WHERE order_id = ? AND status = "active" FOR UPDATE',
        [orderId]
      );

      if (reservations.length === 0) {
        if (!connection) {
          await conn.commit();
        }
        return {
          success: true,
          message: 'No active inventory reservations to release',
          releasedCount: 0,
        };
      }

      const [updateResult] = await conn.execute(
        `UPDATE inventory_reservations
         SET status = 'released', released_at = NOW(), reservation_key = NULL, updated_at = NOW()
         WHERE order_id = ? AND status = 'active'`,
        [orderId]
      );

      if (!connection) {
        await conn.commit();
      }

      return {
        success: true,
        message: `Released ${updateResult.affectedRows} inventory reservations`,
        releasedCount: updateResult.affectedRows,
      };
    } catch (error) {
      if (!connection) {
        await conn.rollback();
      }
      throw error;
    } finally {
      if (shouldReleaseConnection) {
        conn.release();
      }
    }
  }

  async getAvailableStock(materialId, locationId, connection, excludeOrderId = null) {
    const totalStock = await InventoryService.getCurrentStock(
      materialId,
      locationId,
      connection,
      true,
      false
    );

    let reservedSql = `
      SELECT id, reserved_quantity
      FROM inventory_reservations
      WHERE material_id = ? AND location_id = ? AND status = 'active'
    `;
    const reservedParams = [materialId, locationId];

    if (excludeOrderId) {
      reservedSql += ' AND order_id != ?';
      reservedParams.push(excludeOrderId);
    }
    reservedSql += ' FOR UPDATE';

    const [reservedResult] = await connection.execute(reservedSql, reservedParams);
    const reservedStock = reservedResult.reduce(
      (sum, row) => Precision.add(sum, parseFloat(row.reserved_quantity) || 0),
      0
    );

    return Math.max(0, Precision.sub(totalStock, reservedStock));
  }

  async getOrderReservations(orderId) {
    const [reservations] = await db.pool.execute(
      `SELECT ir.id, ir.order_id, ir.order_no, ir.material_id, ir.material_code,
              COALESCE(m.name, ir.material_name) as material_name,
              ir.location_id, ir.reserved_quantity, ir.status, ir.reserved_at,
              ir.released_at, ir.created_by, ir.remarks, ir.reservation_key,
              ir.created_at, ir.updated_at, l.name as location_name
       FROM inventory_reservations ir
       LEFT JOIN materials m ON ir.material_id = m.id
       LEFT JOIN locations l ON ir.location_id = l.id
       WHERE ir.order_id = ?
       ORDER BY ir.created_at DESC`,
      [orderId]
    );

    return reservations;
  }

  async hasActiveReservations(orderId) {
    const [result] = await db.pool.execute(
      'SELECT COUNT(*) as count FROM inventory_reservations WHERE order_id = ? AND status = "active"',
      [orderId]
    );

    return result[0].count > 0;
  }

  /**
   * 出库发货时按数量核销预留（支持同事务 connection）。
   * 部分发货：扣减 reserved_quantity；扣完则 status=consumed。
   * @param {number} orderId
   * @param {Array<{material_id?:number,product_id?:number,quantity?:number,consumed_quantity?:number}>} consumedItems
   * @param {import('mysql2/promise').PoolConnection|null} connection
   */
  async consumeReservation(orderId, consumedItems, connection = null) {
    const conn = connection || (await db.pool.getConnection());
    const shouldReleaseConnection = !connection;

    try {
      if (!connection) {
        await conn.beginTransaction();
      }

      if (!orderId || !Array.isArray(consumedItems) || consumedItems.length === 0) {
        if (!connection) {
          await conn.commit();
        }
        return {
          success: true,
          message: 'No reservation consumption required',
          consumedCount: 0,
        };
      }

      let consumedCount = 0;
      const sortedConsumedItems = [...consumedItems].sort(
        (a, b) =>
          Number(a.material_id || a.product_id || 0) - Number(b.material_id || b.product_id || 0)
      );

      for (const item of sortedConsumedItems) {
        const materialId = item.material_id || item.product_id;
        let remaining = parseFloat(item.quantity ?? item.consumed_quantity ?? 0);
        if (!materialId || !(remaining > 0)) {
          continue;
        }

        const [rows] = await conn.execute(
          `SELECT id, reserved_quantity
           FROM inventory_reservations
           WHERE order_id = ? AND material_id = ? AND status = 'active'
           ORDER BY id ASC
           FOR UPDATE`,
          [orderId, materialId]
        );

        for (const row of rows) {
          if (remaining <= 0) break;
          const reserved = parseFloat(row.reserved_quantity) || 0;
          if (reserved <= 0) continue;

          if (reserved <= remaining + 1e-9) {
            await conn.execute(
              `UPDATE inventory_reservations
               SET status = 'consumed',
                   reserved_quantity = 0,
                   reservation_key = NULL,
                   released_at = NOW(),
                   updated_at = NOW()
               WHERE id = ? AND status = 'active'`,
              [row.id]
            );
            remaining -= reserved;
            consumedCount += 1;
          } else {
            await conn.execute(
              `UPDATE inventory_reservations
               SET reserved_quantity = reserved_quantity - ?,
                   updated_at = NOW()
               WHERE id = ? AND status = 'active'`,
              [remaining, row.id]
            );
            remaining = 0;
            consumedCount += 1;
          }
        }
      }

      if (!connection) {
        await conn.commit();
      }

      return {
        success: true,
        message: `Consumed reservations for order ${orderId} (${consumedCount} rows touched)`,
        consumedCount,
      };
    } catch (error) {
      if (!connection) {
        await conn.rollback();
      }
      throw error;
    } finally {
      if (shouldReleaseConnection) {
        conn.release();
      }
    }
  }
}

module.exports = new InventoryReservationService();
