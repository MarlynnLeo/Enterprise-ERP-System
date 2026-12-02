/**
 * InventoryAlertService.js
 * @description 库存预警服务 - 库存变动预警通知、批次过期预警
 * @date 2025-12-11
 * @version 1.0.0
 */

const db = require('../../config/db');
const { logger } = require('../../utils/logger');
const NotificationService = require('../NotificationService');
const { currentDateString } = require('../../utils/dateUtils');

class InventoryAlertService {
  /**
   * 检查批次过期预警
   * @param {number} daysBeforeExpiry - 提前几天预警 (默认30天)
   * @returns {Promise<Object>} 检查结果
   */
  static async checkBatchExpiry(daysBeforeExpiry = 30) {
    try {
      // ✅ 单表架构：从 v_batch_stock 视图查询
      const [expiringBatches] = await db.pool.execute(
        `
        SELECT
          vbs.batch_number,
          m.code as material_code,
          m.name as material_name,
          vbs.current_quantity,
          u.name as unit,
          vbs.expiry_date,
          vbs.warehouse_name,
          DATEDIFF(vbs.expiry_date, CURDATE()) as days_until_expiry
        FROM v_batch_stock vbs
        LEFT JOIN materials m ON vbs.material_id = m.id
        LEFT JOIN units u ON m.unit_id = u.id
        WHERE vbs.current_quantity > 0
          AND vbs.expiry_date IS NOT NULL
          AND vbs.expiry_date <= DATE_ADD(CURDATE(), INTERVAL ? DAY)
        ORDER BY vbs.expiry_date ASC
      `,
        [daysBeforeExpiry]
      );

      if (expiringBatches.length === 0) {
        return {
          success: true,
          message: '没有发现即将过期的批次',
          expiringCount: 0,
        };
      }

      // 分类：已过期 vs 即将过期
      const expired = expiringBatches.filter((b) => b.days_until_expiry < 0);
      const expiringSoon = expiringBatches.filter((b) => b.days_until_expiry >= 0);

      // 发送通知
      if (expiringBatches.length > 0) {
        await this.sendBatchExpiryNotification(expired, expiringSoon);
      }

      logger.info(
        `Batch expiry check completed: expiredCount=${expired.length}, expiringSoonCount=${expiringSoon.length}`
      );

      return {
        success: true,
        message: `检查完成: ${expired.length}个已过期, ${expiringSoon.length}个即将过期`,
        expiringCount: expiringBatches.length,
        expired: expired.map((b) => ({
          batchNumber: b.batch_number,
          materialCode: b.material_code,
          materialName: b.material_name,
          quantity: b.current_quantity,
          expiryDate: b.expiry_date,
          daysOverdue: Math.abs(b.days_until_expiry),
        })),
        expiringSoon: expiringSoon.map((b) => ({
          batchNumber: b.batch_number,
          materialCode: b.material_code,
          materialName: b.material_name,
          quantity: b.current_quantity,
          expiryDate: b.expiry_date,
          daysUntilExpiry: b.days_until_expiry,
        })),
      };
    } catch (error) {
      logger.error('检查批次过期失败:', error);
      throw error;
    }
  }

  /**
   * 发送批次过期预警通知
   */
  static async sendBatchExpiryNotification(expired, expiringSoon) {
    try {
      let content = '';

      if (expired.length > 0) {
        content += `⚠️ 已过期批次 (${expired.length}个):\n`;
        content += expired
          .slice(0, 3)
          .map(
            (b) => `${b.batch_number} - ${b.material_name}: 过期${Math.abs(b.days_until_expiry)}天`
          )
          .join('\n');
        if (expired.length > 3) content += `\n...等${expired.length}个批次`;
        content += '\n\n';
      }

      if (expiringSoon.length > 0) {
        content += `⏰ 即将过期批次 (${expiringSoon.length}个):\n`;
        content += expiringSoon
          .slice(0, 3)
          .map((b) => `${b.batch_number} - ${b.material_name}: ${b.days_until_expiry}天后过期`)
          .join('\n');
        if (expiringSoon.length > 3) content += `\n...等${expiringSoon.length}个批次`;
      }

      await NotificationService.notifyByPermissions(
        ['inventory:stock', 'inventory:report'],
        {
          type: 'batch_expiry',
          title: '批次过期预警',
          content,
          link: '/inventory/stock',
          priority: expired.length > 0 ? 2 : 1,
          sourceType: 'batch_expiry',
          sourceId: Number(currentDateString().replace(/-/g, '')),
        },
        { dedupeByDay: true }
      );

      logger.info('📢 批次过期预警通知已发送');
    } catch (error) {
      logger.error('发送批次过期通知失败:', error);
    }
  }

  /**
   * 库存变动后检查预警（在库存更新后调用）
   * @param {number} materialId - 物料ID
   * @param {number} newQuantity - 变动后的库存数量
   */
  static async checkStockAfterChange(materialId, newQuantity) {
    try {
      // 获取物料的安全库存设置
      const [materials] = await db.pool.execute(
        'SELECT id, code, name, min_stock FROM materials WHERE id = ? AND deleted_at IS NULL AND min_stock > 0',
        [materialId]
      );

      if (materials.length === 0) return;

      const material = materials[0];

      // 如果库存低于安全库存，记录预警
      if (newQuantity < material.min_stock) {
        logger.warn(
          `⚠️ 物料 ${material.code} ${material.name} 库存预警: 当前${newQuantity}, 安全库存${material.min_stock}`
        );

        await NotificationService.notifyByPermissions(
          ['inventory:stock'],
          {
            type: 'inventory_alert',
            title: '库存预警',
            content: `物料 ${material.code} ${material.name} 库存不足: 当前${newQuantity}, 安全库存${material.min_stock}`,
            link: '/inventory/stock',
            linkParams: { materialId },
            priority: 1,
            sourceType: 'inventory_low_stock',
            sourceId: materialId,
          },
          { dedupeByDay: true }
        );
      }
    } catch (error) {
      logger.error('库存变动后检查预警失败:', error);
      const DLQService = require('./DLQService');
      await DLQService.recordSideEffectFailure(
        'InventoryAlert:checkStockAfterChange',
        { materialId, newQuantity },
        error
      );
    }
  }
}

module.exports = InventoryAlertService;
