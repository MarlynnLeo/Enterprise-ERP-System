/**
 * 发票状态定时任务
 * 每日自动检查并更新逾期发票状态
 */

const cron = require('node-cron');
const {
  updateAllOverdueInvoices,
  getOverdueInvoicesStats,
} = require('../utils/invoiceStatusUpdater');
const { logger } = require('../utils/logger');

let invoiceStatusTask = null;
let isRunning = false;

/**
 * 启动发票状态定时任务
 */
function startInvoiceStatusJob() {
  if (invoiceStatusTask) {
    stopInvoiceStatusJob();
  }

  // 每日凌晨1点执行（东八区业务时区）
  invoiceStatusTask = cron.schedule(
    '0 1 * * *',
    async () => {
      if (isRunning) {
        logger.warn('[定时任务] 上一轮发票状态更新任务仍在运行，跳过本次触发');
        return;
      }
      isRunning = true;
      logger.info('[定时任务] 开始执行发票状态更新任务...');

      try {
        const result = await updateAllOverdueInvoices();
        logger.info(`[定时任务] 发票状态更新完成: 共更新 ${result.total} 条发票`);

        // 获取逾期统计
        const stats = await getOverdueInvoicesStats();
        logger.info('[定时任务] 当前逾期发票统计:');
        logger.info(`  - 应收逾期: ${stats.ar.count}条, 金额: ¥${stats.ar.totalAmount.toFixed(2)}`);
        logger.info(`  - 应付逾期: ${stats.ap.count}条, 金额: ¥${stats.ap.totalAmount.toFixed(2)}`);
      } catch (error) {
        logger.error('[定时任务] 发票状态更新失败:', error);
      } finally {
        isRunning = false;
      }
    },
    { timezone: 'Asia/Shanghai' }
  );

  logger.info('[定时任务] 发票状态更新任务已启动 (每日凌晨1点执行)');
  return invoiceStatusTask;
}

/**
 * 停止发票状态定时任务
 */
function stopInvoiceStatusJob() {
  if (!invoiceStatusTask) return;
  try {
    invoiceStatusTask.stop();
    if (typeof invoiceStatusTask.destroy === 'function') {
      invoiceStatusTask.destroy();
    }
  } catch (error) {
    logger.warn('[定时任务] 停止发票状态更新任务失败:', error.message);
  }
  invoiceStatusTask = null;
}

/**
 * 手动执行发票状态更新
 */
async function runInvoiceStatusUpdateNow() {
  logger.info('[手动执行] 开始更新发票状态...');

  try {
    const result = await updateAllOverdueInvoices();
    logger.info(`[手动执行] 发票状态更新完成: 共更新 ${result.total} 条发票`);

    // 获取逾期统计
    const stats = await getOverdueInvoicesStats();
    logger.info('[手动执行] 当前逾期发票统计:');
    logger.info(`  - 应收逾期: ${stats.ar.count}条, 金额: ¥${stats.ar.totalAmount.toFixed(2)}`);
    logger.info(`  - 应付逾期: ${stats.ap.count}条, 金额: ¥${stats.ap.totalAmount.toFixed(2)}`);

    return { result, stats };
  } catch (error) {
    logger.error('[手动执行] 发票状态更新失败:', error);
    throw error;
  }
}

module.exports = {
  startInvoiceStatusJob,
  stopInvoiceStatusJob,
  runInvoiceStatusUpdateNow,
};
