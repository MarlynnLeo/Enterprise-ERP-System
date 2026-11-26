/**
 * InventoryConsistencyService.js
 * @description 库存数据一致性检查和修复服务
 * @date 2024-12-08
 * @version 1.0.0
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const { CodeGenerators } = require('../../utils/codeGenerator');
const PeriodValidationService = require('./PeriodValidationService');
const InventoryService = require('../InventoryService');
const { currentDateString } = require('../../utils/dateUtils');

class InventoryConsistencyService {
  /**
   * 检查库存是否充足（出库前必须调用）
   * @param {number} materialId - 物料ID
   * @param {number} locationId - 库位ID
   * @param {number} requiredQuantity - 需要的数量
   * @param {Object} connection - 数据库连接（可选，用于事务）
   * @param {boolean} withLock - 是否使用行级锁
   * @returns {Promise<Object>} 校验结果
   */
  static async checkStockSufficiency(
    materialId,
    locationId,
    requiredQuantity,
    connection = null,
    withLock = false
  ) {
    const conn = connection || db.pool;

    try {
      const lockSql = withLock ? ' FOR UPDATE' : '';

      const [result] = await conn.execute(
        `SELECT COALESCE(SUM(quantity), 0) as current_stock
         FROM inventory_ledger
         WHERE material_id = ? AND location_id = ?${lockSql}`,
        [materialId, locationId]
      );

      const currentStock = parseFloat(result[0].current_stock) || 0;
      const required = parseFloat(requiredQuantity) || 0;
      const isEnough = currentStock >= required;

      return {
        isEnough,
        currentStock,
        requiredQuantity: required,
        shortage: isEnough ? 0 : required - currentStock,
        message: isEnough
          ? '库存充足'
          : `库存不足，当前: ${currentStock}, 需要: ${required}, 差额: ${required - currentStock}`,
      };
    } catch (error) {
      logger.error('检查库存充足性失败:', error);
      throw error;
    }
  }

  /**
   * 批量检查多个物料的库存充足性
   * @param {Array} items - [{material_id, location_id, quantity}, ...]
   * @param {Object} connection - 数据库连接
   * @returns {Promise<Object>} 批量校验结果
   */
  static async batchCheckStockSufficiency(items, connection = null) {
    const conn = connection || db.pool;
    const insufficientItems = [];

    try {
      for (const item of items) {
        const result = await this.checkStockSufficiency(
          item.material_id,
          item.location_id,
          item.quantity,
          conn,
          false
        );

        if (!result.isEnough) {
          // 获取物料信息
          const [materialInfo] = await conn.execute(
            'SELECT code, name FROM materials WHERE id = ? AND deleted_at IS NULL',
            [item.material_id]
          );

          insufficientItems.push({
            material_id: item.material_id,
            material_code: materialInfo[0]?.code || '',
            material_name: materialInfo[0]?.name || '未知物料',
            location_id: item.location_id,
            currentStock: result.currentStock,
            requiredQuantity: result.requiredQuantity,
            shortage: result.shortage,
          });
        }
      }

      return {
        allSufficient: insufficientItems.length === 0,
        insufficientItems,
        message:
          insufficientItems.length === 0
            ? '所有物料库存充足'
            : `${insufficientItems.length}个物料库存不足`,
      };
    } catch (error) {
      logger.error('批量检查库存充足性失败:', error);
      throw error;
    }
  }

  /**
   * 检查负库存
   * @returns {Promise<Array>} 负库存列表
   */
  static async checkNegativeStock(connection = null) {
    const conn = connection || db.pool;
    try {
      const [results] = await conn.execute(`
        SELECT
          il.material_id,
          m.code as material_code,
          m.name as material_name,
          m.unit_id,
          il.location_id,
          l.name as location_name,
          SUM(il.quantity) as current_stock
        FROM inventory_ledger il
        JOIN materials m ON il.material_id = m.id
        JOIN locations l ON il.location_id = l.id
        GROUP BY il.material_id, il.location_id
        HAVING SUM(il.quantity) < 0
        ORDER BY SUM(il.quantity) ASC
      `);

      return results;
    } catch (error) {
      logger.error('检查负库存失败:', error);
      throw error;
    }
  }

  /**
   * 检查before_quantity/after_quantity一致性
   * @returns {Promise<Array>} 不一致的记录
   */
  static async checkQuantityConsistency() {
    try {
      const [results] = await db.pool.execute(`
        SELECT
          id, material_id, location_id, transaction_type,
          quantity, before_quantity, after_quantity,
          (before_quantity + quantity) as expected_after
        FROM inventory_ledger
        WHERE ABS(after_quantity - (before_quantity + quantity)) > 0.001
        LIMIT 100
      `);

      return results;
    } catch (error) {
      logger.error('检查数量一致性失败:', error);
      throw error;
    }
  }

  /**
   * Locked ledger rows are immutable. Quantity metadata defects must be
   * corrected through a reviewed reversal/adjustment, never by UPDATE.
   */
  static async fixQuantityConsistency() {
    const rows = await this.checkQuantityConsistency();
    return {
      success: rows.length === 0,
      fixedCount: 0,
      requiresReviewedAdjustment: rows.length > 0,
      records: rows,
      message:
        rows.length > 0
          ? '库存台账数量元数据不可直接修改，请通过财务审核的冲销/调整单修复'
          : '没有发现数量一致性问题',
    };
  }

  /**
   * 生成库存调整单修复负库存
   * @param {string} operator - 操作人
   * @param {Object} [actorContext] - 业务审核人上下文（用于职责分离）
   * @returns {Promise<Object>} 调整结果
   */
  static async generateAdjustmentForNegativeStock(operator, actorContext = {}) {
    const { resolveActorLabel, firstValidUserId } = require('../../utils/userUtils');
    const actor =
      operator != null && operator !== '' && operator !== 'system' && operator !== 'SYSTEM'
        ? String(operator)
        : await resolveActorLabel(null);
    const businessApprovedById =
      firstValidUserId(actorContext.businessApprovedById, actorContext.userId) || null;
    const businessApprovedBy = actorContext.businessApprovedBy || actor || null;

    const connection = await db.pool.getConnection();
    try {
      await connection.beginTransaction();

      const negativeStocks = await this.checkNegativeStock(connection);

      if (negativeStocks.length === 0) {
        await connection.commit();
        return { success: true, adjustedCount: 0, message: '没有负库存需要调整' };
      }

      const adjustmentNo = await CodeGenerators.generateAdjustmentCode(connection);
      const adjustmentDate = currentDateString();
      const inventoryCheck =
        await PeriodValidationService.validateInventoryTransaction(adjustmentDate);
      if (!inventoryCheck.allowed) {
        throw new Error(inventoryCheck.message);
      }

      let adjustedCount = 0;

      for (const item of negativeStocks) {
        const currentStock = await InventoryService.getCurrentStock(
          item.material_id,
          item.location_id,
          connection,
          true,
          false
        );
        if (currentStock >= 0) {
          continue;
        }

        const adjustQuantity = Math.abs(parseFloat(currentStock));
        const adjustmentBatchNumber = `ADJ-${adjustmentNo}-${item.material_id}-${item.location_id}`;

        await InventoryService.updateStock(
          {
            materialId: item.material_id,
            locationId: item.location_id,
            quantity: adjustQuantity,
            transactionType: 'adjustment_in',
            referenceNo: adjustmentNo,
            referenceType: 'inventory_adjustment',
            operator: actor,
            businessApprovedById,
            businessApprovedBy,
            remark: `System auto-adjust negative stock, original stock: ${currentStock}`,
            unitId: item.unit_id || null,
            batchNumber: adjustmentBatchNumber,
            transactionDate: adjustmentDate,
            allowNegativeStock: false,
            idempotencyKey: `negative-stock:${adjustmentNo}:${item.material_id}:${item.location_id}`,
          },
          connection
        );

        adjustedCount++;
      }

      await connection.commit();

      logger.info(`生成库存调整单 ${adjustmentNo}，调整了 ${adjustedCount} 个物料的负库存`);

      return {
        success: true,
        adjustmentNo,
        adjustedCount,
        message: `成功调整 ${adjustedCount} 个物料的负库存`,
      };
    } catch (error) {
      await connection.rollback();
      logger.error('生成负库存调整单失败:', error);
      throw error;
    } finally {
      connection.release();
    }
  }

  /**
   * 检查库存余额表 (inventory_stock_balances) 与台账汇总 (SUM(inventory_ledger)) 的漂移
   * @param {Object} [connection] - 数据库连接
   * @returns {Promise<Array>} 余额漂移明细
   */
  static async checkBalanceDrift(connection = null) {
    const conn = connection || db.pool;
    try {
      const [results] = await conn.execute(`
        SELECT
          k.material_id,
          m.code AS material_code,
          m.name AS material_name,
          k.location_id,
          l.name AS location_name,
          k.batch_key AS batch_number,
          COALESCE(b.balance_quantity, 0) AS balance_quantity,
          COALESCE(lg.ledger_quantity, 0) AS ledger_quantity,
          (COALESCE(b.balance_quantity, 0) - COALESCE(lg.ledger_quantity, 0)) AS drift_quantity
        FROM (
          SELECT material_id, location_id,
                 CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_key
            FROM inventory_stock_balances
           WHERE batch_number <> '__LOCATION_LOCK__'
          UNION
          SELECT material_id, location_id,
                 CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_key
            FROM inventory_ledger
           WHERE location_id IS NOT NULL
        ) k
        LEFT JOIN (
          SELECT material_id, location_id,
                 CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_key,
                 COALESCE(SUM(quantity), 0) AS balance_quantity
            FROM inventory_stock_balances
           WHERE batch_number <> '__LOCATION_LOCK__'
           GROUP BY material_id, location_id,
                    CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci
        ) b
          ON b.material_id = k.material_id
         AND b.location_id = k.location_id
         AND b.batch_key = k.batch_key
        LEFT JOIN (
          SELECT material_id, location_id,
                 CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci AS batch_key,
                 COALESCE(SUM(quantity), 0) AS ledger_quantity
            FROM inventory_ledger
           WHERE location_id IS NOT NULL
           GROUP BY material_id, location_id,
                    CONVERT(COALESCE(batch_number, '') USING utf8mb4) COLLATE utf8mb4_unicode_ci
        ) lg
          ON lg.material_id = k.material_id
         AND lg.location_id = k.location_id
         AND lg.batch_key = k.batch_key
        LEFT JOIN materials m ON m.id = k.material_id
        LEFT JOIN locations l ON l.id = k.location_id
        WHERE ABS(COALESCE(b.balance_quantity, 0) - COALESCE(lg.ledger_quantity, 0)) > 0.001
        ORDER BY ABS(COALESCE(b.balance_quantity, 0) - COALESCE(lg.ledger_quantity, 0)) DESC
        LIMIT 200
      `);
      return Array.isArray(results) ? results : [];
    } catch (error) {
      if (
        error?.code === 'ER_NO_SUCH_TABLE' ||
        /no such table.*inventory_stock_balances/i.test(String(error?.message || ''))
      ) {
        return [];
      }
      logger.error('检查库存余额漂移失败:', error);
      throw error;
    }
  }

  /**
   * 执行完整的数据一致性检查
   * @returns {Promise<Object>} 检查报告
   */
  static async runFullConsistencyCheck() {
    try {
      const negativeStock = await this.checkNegativeStock();
      const quantityIssues = await this.checkQuantityConsistency();
      const balanceDrift = await this.checkBalanceDrift();

      const report = {
        checkTime: new Date().toISOString(),
        negativeStock: {
          count: negativeStock.length,
          items: negativeStock,
        },
        quantityConsistency: {
          issueCount: quantityIssues.length,
          items: quantityIssues,
        },
        balanceDrift: {
          driftCount: balanceDrift.length,
          items: balanceDrift,
        },
        overallStatus:
          negativeStock.length === 0 && quantityIssues.length === 0 && balanceDrift.length === 0
            ? 'HEALTHY'
            : 'ISSUES_FOUND',
      };

      logger.info('库存数据一致性检查完成:', {
        negativeStockCount: negativeStock.length,
        quantityIssueCount: quantityIssues.length,
        balanceDriftCount: balanceDrift.length,
        status: report.overallStatus,
      });

      return report;
    } catch (error) {
      logger.error('执行数据一致性检查失败:', error);
      throw error;
    }
  }
}

module.exports = InventoryConsistencyService;
