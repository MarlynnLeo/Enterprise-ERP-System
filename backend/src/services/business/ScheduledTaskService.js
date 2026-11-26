/**
 * ScheduledTaskService.js
 * @description 服务层文件
 * @date 2025-08-27
 * @version 1.0.0
 */

const { logger } = require('../../utils/logger');
const cron = require('node-cron');
const DepreciationService = require('./DepreciationService');
const PeriodEndService = require('./PeriodEndService');
const InventoryConsistencyService = require('./InventoryConsistencyService');
const InventoryAlertService = require('./InventoryAlertService');
const NotificationService = require('../NotificationService');
const { EVENT_TYPES } = require('../../events/NotificationEventRegistry');

/**
 * 定时任务调度服务
 * 处理财务相关的定时自动化任务
 */
class ScheduledTaskService {
  static tasks = new Map();
  static runningTasks = new Set();

  /**
   * 按本地时区格式化 YYYY-MM（避免 UTC+8 环境下 toISOString 倒退 8 小时导致错月）
   */
  static formatLocalYearMonth(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  }

  /**
   * 计算指定时间（默认当前本地时间）的上一个自然月 YYYY-MM
   */
  static getPreviousYearMonth(referenceDate = new Date()) {
    const lastMonth = new Date(referenceDate.getFullYear(), referenceDate.getMonth() - 1, 1);
    return this.formatLocalYearMonth(lastMonth);
  }

  /**
   * 任务防重入锁：同一任务上一轮尚未完成时跳过本轮触发，防止重叠执行与连接池耗尽
   */
  static async runExclusive(taskName, fn) {
    if (this.runningTasks.has(taskName)) {
      logger.warn(`[ScheduledTask] 上一轮任务仍在运行，跳过本次触发: ${taskName}`);
      return;
    }
    this.runningTasks.add(taskName);
    try {
      await fn();
    } finally {
      this.runningTasks.delete(taskName);
    }
  }

  /**
   * 启动所有定时任务
   */
  static startAllTasks() {
    if (this.tasks.size > 0) {
      this.stopAllTasks();
    }

    // 每月1日自动计提折旧
    this.scheduleMonthlyDepreciation();

    // 每月末自动期末结转提醒
    this.schedulePeriodEndReminder();

    // 每天凌晨3点执行库存数据一致性检查
    this.scheduleInventoryConsistencyCheck();

    // 每天凌晨4点执行数据库加密自动备份（AUTO_BACKUP_ENABLED=false 时跳过）
    if (process.env.AUTO_BACKUP_ENABLED !== 'false') {
      this.scheduleDailyDatabaseBackup();
    }

    // 每天上午9点执行库存预警检查并自动生成采购申请
    this.scheduleLowStockAlertCheck();

    // 每天上午9:30执行逾期发票检查
    this.scheduleOverdueInvoiceCheck();

    // 每周一上午9点执行批次过期预警检查
    this.scheduleBatchExpiryCheck();

    // 每30分钟执行业务告警检查（基于 business_alerts 配置表）
    this.scheduleBusinessAlertCheck();

    // 每分钟小批量派发领域事件积压（避免业务操作时一次清空队列刷屏通知）
    this.scheduleDomainEventDispatch();

    // 每天凌晨3:30按保留天数分批清理历史 ACTIVITY 心跳审计日志，防止 audit_logs 无限膨胀
    if (process.env.AUDIT_LOG_RETENTION_ENABLED !== 'false') {
      this.scheduleAuditLogRetention();
    }

    logger.info(
      `Scheduled finance, inventory, backup, and alert tasks started: taskCount=${this.tasks.size}`
    );
  }

  /**
   * 停止所有定时任务
   */
  static stopAllTasks() {
    this.tasks.forEach((task, name) => {
      try {
        task.stop();
        if (typeof task.destroy === 'function') {
          task.destroy();
        }
      } catch (error) {
        logger.warn(`停止定时任务失败: ${name}`, error);
      }
    });

    this.tasks.clear();
    this.runningTasks.clear();
  }

  /**
   * 调度每日数据库全量一致性加密备份任务
   * 默认每天凌晨 4:00 执行（可通过 AUTO_BACKUP_CRON 覆盖）
   */
  static scheduleDailyDatabaseBackup() {
    const expression = String(process.env.AUTO_BACKUP_CRON || '0 4 * * *').trim();
    if (!cron.validate(expression)) {
      logger.warn(`[ScheduledTask] AUTO_BACKUP_CRON 无效 (${expression})，回退为 0 4 * * *`);
    }
    const scheduleExpr = cron.validate(expression) ? expression : '0 4 * * *';

    const task = cron.schedule(
      scheduleExpr,
      () =>
        this.runExclusive('dailyDatabaseBackup', async () => {
          try {
            logger.info('[ScheduledTask] 开始执行每日数据库自动备份...');
            const BackupService = require('../system/BackupService');
            const result = await BackupService.createBackup(null);
            logger.info('[ScheduledTask] 每日数据库自动备份完成', {
              filename: result.filename,
              size: result.file_size,
              encrypted: result.encrypted,
            });
          } catch (error) {
            logger.error('[ScheduledTask] 每日数据库自动备份失败:', error);
            await this.sendSystemBackupFailureNotification('每日数据库自动备份失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('dailyDatabaseBackup', task);
  }

  /**
   * 调度月度折旧计提任务
   * 每月1日凌晨2点执行
   */
  static scheduleMonthlyDepreciation() {
    const task = cron.schedule(
      '0 2 1 * *',
      () =>
        this.runExclusive('monthlyDepreciation', async () => {
          try {
            const periodMonth = this.getPreviousYearMonth(new Date());

            const result = await DepreciationService.calculateMonthlyDepreciation(periodMonth);

            // 可以在这里添加通知逻辑，比如发送邮件或系统通知
            await this.sendNotification(
              '月度折旧计提',
              `${periodMonth} 月度折旧计提完成，共计提 ${result.assetCount} 项资产，总金额: ${result.totalDepreciation}`
            );
          } catch (error) {
            logger.error('月度折旧计提任务失败:', error);
            await this.sendErrorNotification('月度折旧计提失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('monthlyDepreciation', task);
  }

  /**
   * 领域事件积压小批量派发
   * 每分钟最多处理 5 条，避免用户一次操作触发历史事件通知刷屏
   */
  static scheduleDomainEventDispatch() {
    const task = cron.schedule(
      '* * * * *',
      () =>
        this.runExclusive('domainEventDispatch', async () => {
          try {
            const DomainEventService = require('./DomainEventService');
            const count = await DomainEventService.dispatchPending(5);
            if (count > 0) {
              logger.info(`[ScheduledTask] Domain event backlog dispatched: ${count}`);
            }
          } catch (error) {
            logger.warn('[ScheduledTask] Domain event dispatch failed:', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('domainEventDispatch', task);
  }

  /**
   * 调度审计心跳日志分批清理任务（每天凌晨 3:30）
   * 仅清理超期的 ACTIVITY 心跳流水，保留业务变更审计日志
   */
  static scheduleAuditLogRetention() {
    const task = cron.schedule(
      '30 3 * * *',
      () =>
        this.runExclusive('auditLogRetention', async () => {
          try {
            await this.executeAuditLogRetention();
          } catch (error) {
            logger.error('[ScheduledTask] 审计心跳日志清理失败:', error);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('auditLogRetention', task);
  }

  /**
   * 分批清理超过保留期的 ACTIVITY 审计心跳记录（单批 LIMIT 5000，避免长事务锁表）
   * @param {number} [retentionDays]
   * @param {number} [batchSize=5000]
   * @param {number} [maxBatches=20]
   * @returns {Promise<{ deletedTotal: number, batches: number, cutoffIso: string }>}
   */
  static async executeAuditLogRetention(
    retentionDays = Number.parseInt(process.env.AUDIT_LOG_ACTIVITY_RETENTION_DAYS || '90', 10),
    batchSize = 5000,
    maxBatches = 20
  ) {
    const { pool } = require('../../config/db');
    const safeDays = Number.isInteger(retentionDays) && retentionDays >= 7 ? retentionDays : 90;
    const safeBatchSize = Math.min(Math.max(parseInt(batchSize, 10) || 5000, 100), 10000);
    const safeMaxBatches = Math.min(Math.max(parseInt(maxBatches, 10) || 20, 1), 100);
    const cutoffDate = new Date(Date.now() - safeDays * 24 * 60 * 60 * 1000);
    const pad2 = (n) => String(n).padStart(2, '0');
    const cutoffStr = `${cutoffDate.getFullYear()}-${pad2(cutoffDate.getMonth() + 1)}-${pad2(cutoffDate.getDate())} ${pad2(cutoffDate.getHours())}:${pad2(cutoffDate.getMinutes())}:${pad2(cutoffDate.getSeconds())}`;

    let deletedTotal = 0;
    let batches = 0;
    while (batches < safeMaxBatches) {
      const [result] = await pool.execute(
        `DELETE FROM audit_logs
         WHERE action = 'ACTIVITY' AND created_at < ?
         LIMIT ${safeBatchSize}`,
        [cutoffStr]
      );
      const affected = Number(result?.affectedRows || 0);
      deletedTotal += affected;
      batches += 1;
      if (affected < safeBatchSize) {
        break;
      }
    }

    if (deletedTotal > 0) {
      logger.info(
        `[ScheduledTask] 已清理历史 ACTIVITY 心跳日志: deleted=${deletedTotal}, batches=${batches}, cutoff=${cutoffStr}`
      );
    }
    return { deletedTotal, batches, cutoffStr };
  }

  /**
   * 调度期末结转提醒任务
   * 每月最后一天晚上8点提醒
   */
  static schedulePeriodEndReminder() {
    const task = cron.schedule(
      '0 20 28-31 * *',
      () =>
        this.runExclusive('periodEndReminder', async () => {
          try {
            const today = new Date();
            const tomorrow = new Date(today);
            tomorrow.setDate(today.getDate() + 1);

            // 检查明天是否是下个月（即今天是月末）
            if (tomorrow.getMonth() !== today.getMonth()) {
              const currentMonth = this.formatLocalYearMonth(today);

              await this.sendNotification(
                '期末结转提醒',
                `${currentMonth} 月即将结束，请及时进行期末结转操作。`
              );
            }
          } catch (error) {
            logger.error('期末结转提醒任务失败:', error);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('periodEndReminder', task);
  }

  /**
   * 调度库存数据一致性检查任务
   * 每天凌晨3点执行
   */
  static scheduleInventoryConsistencyCheck() {
    const task = cron.schedule(
      '0 3 * * *',
      () =>
        this.runExclusive('inventoryConsistencyCheck', async () => {
          try {
            logger.info('开始执行库存数据一致性检查...');

            const report = await InventoryConsistencyService.runFullConsistencyCheck();

            // 如果发现问题，发送通知
            if (report.overallStatus === 'ISSUES_FOUND') {
              const issues = [];

              if (report.negativeStock.count > 0) {
                issues.push(`发现 ${report.negativeStock.count} 个负库存记录`);
              }

              if (report.quantityConsistency.issueCount > 0) {
                issues.push(`发现 ${report.quantityConsistency.issueCount} 条数量不一致的记录`);

                // 自动修复数量不一致问题
                try {
                  const fixResult = await InventoryConsistencyService.fixQuantityConsistency();
                  issues.push(`已自动修复 ${fixResult.fixedCount} 条数量不一致记录`);
                } catch (fixError) {
                  issues.push(`自动修复失败: ${fixError.message}`);
                }
              }

              await this.sendNotification(
                '库存数据一致性检查报告',
                `检查时间: ${report.checkTime}\n问题详情:\n${issues.join('\n')}`
              );
            } else {
              logger.info('库存数据一致性检查完成，未发现问题');
            }
          } catch (error) {
            logger.error('库存数据一致性检查任务失败:', error);
            await this.sendErrorNotification('库存数据一致性检查失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('inventoryConsistencyCheck', task);
  }

  /**
   * 调度低库存预警检查任务
   * 每天上午9点执行，检查低库存并自动生成采购申请
   */
  static scheduleLowStockAlertCheck() {
    const task = cron.schedule(
      '0 9 * * *',
      () =>
        this.runExclusive('lowStockAlertCheck', async () => {
          try {
            logger.info('开始执行低库存预警检查...');

            const { resolveActorLabel } = require('../../utils/userUtils');
            const result = await InventoryAlertService.checkLowStockAndCreateRequisition({
              autoCreate: true,
              operator: await resolveActorLabel(null),
            });

            logger.info(`低库存预警检查完成: ${result.message}`);
          } catch (error) {
            logger.error('低库存预警检查任务失败:', error);
            await this.sendErrorNotification('低库存预警检查失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('lowStockAlertCheck', task);
  }

  /**
   * 调度批次过期预警检查任务
   * 每周一上午9点执行
   */
  static scheduleBatchExpiryCheck() {
    const task = cron.schedule(
      '0 9 * * 1',
      () =>
        this.runExclusive('batchExpiryCheck', async () => {
          try {
            logger.info('开始执行批次过期预警检查...');

            const result = await InventoryAlertService.checkBatchExpiry(30); // 提前30天预警

            if (result.expiringCount > 0) {
              await this.sendNotification(
                '批次过期预警',
                `发现 ${result.expired?.length || 0} 个已过期批次, ${result.expiringSoon?.length || 0} 个即将过期批次`
              );
            }

            logger.info(`批次过期预警检查完成: ${result.message}`);
          } catch (error) {
            logger.error('批次过期预警检查任务失败:', error);
            await this.sendErrorNotification('批次过期预警检查失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('batchExpiryCheck', task);
  }

  /**
   * 调度逾期发票检查任务
   * 每天上午9:30执行
   */
  static scheduleOverdueInvoiceCheck() {
    const { runOverdueCheck } = require('../overdueCheckService');
    const task = cron.schedule(
      '30 9 * * *',
      () =>
        this.runExclusive('overdueInvoiceCheck', async () => {
          try {
            logger.info('开始执行逾期发票检查...');
            const result = await runOverdueCheck();

            if (result.success) {
              const arCount = result.ar?.count || 0;
              const apCount = result.ap?.count || 0;
              if (arCount > 0 || apCount > 0) {
                await this.sendNotification(
                  '逾期发票检查',
                  `发现 ${arCount} 张逾期应收发票, ${apCount} 张逾期应付发票`
                );
              }
              logger.info(`逾期发票检查完成: AR=${arCount}, AP=${apCount}`);
            }
          } catch (error) {
            logger.error('逾期发票检查任务失败:', error);
            await this.sendErrorNotification('逾期发票检查失败', error.message);
          }
        }),
      {
        scheduled: false,
        timezone: 'Asia/Shanghai',
      }
    );

    task.start();
    this.tasks.set('overdueInvoiceCheck', task);
  }

  /**
   * 调度业务告警检查任务
   * 每30分钟执行一次，读取 business_alerts 配置并触发检查
   */
  static scheduleBusinessAlertCheck() {
    const task = cron.schedule(
      '*/30 * * * *',
      () =>
        this.runExclusive('businessAlertCheck', async () => {
          try {
            await this.executeBusinessAlertCheck();
          } catch (error) {
            logger.error('业务告警检查任务失败:', error);
          }
        }),
      { scheduled: false, timezone: 'Asia/Shanghai' }
    );
    task.start();
    this.tasks.set('businessAlertCheck', task);
  }

  /**
   * 执行业务告警检查（可手动调用）
   */
  static async executeBusinessAlertCheck() {
    const { pool } = require('../../config/db');
    const [alerts] = await pool.query(
      `SELECT id, code, name, category, condition_type, condition_params, severity, notify_roles, notify_users, is_active, check_interval_minutes, last_checked_at, created_at, updated_at FROM business_alerts
       WHERE is_active = 1
         AND (
           last_checked_at IS NULL
           OR TIMESTAMPDIFF(MINUTE, last_checked_at, NOW()) >= COALESCE(check_interval_minutes, 60)
         )`
    );
    if (!alerts.length) return { checked: 0, triggered: 0 };

    let triggered = 0;
    for (const alert of alerts) {
      try {
        const raw = alert.condition_params;
        const params = !raw ? {} : typeof raw === 'object' ? raw : JSON.parse(raw);
        let hit = false;
        let detail = '';

        switch (alert.condition_type) {
          case 'stock_below_safety': {
            const [rows] = await pool.query(
              `SELECT m.code, m.name, COALESCE(SUM(il.quantity),0) AS on_hand, m.safety_stock
               FROM materials m LEFT JOIN inventory_ledger il ON il.material_id = m.id
               WHERE m.safety_stock > 0 AND m.deleted_at IS NULL
               GROUP BY m.id HAVING on_hand < m.safety_stock * ? / 100`,
              [params.threshold_pct || 100]
            );
            if (rows.length) {
              hit = true;
              detail = `${rows.length}种物料低于安全库存`;
            }
            break;
          }
          case 'stock_zero': {
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM materials m
               WHERE m.safety_stock > 0 AND m.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM inventory_ledger il WHERE il.material_id = m.id AND il.quantity > 0)`
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}种物料库存为零`;
            }
            break;
          }
          case 'contract_expiring': {
            const daysBefore = params.days_before || 30;
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM contracts
               WHERE status IN ('active','executing') AND deleted_at IS NULL
               AND expiry_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)`,
              [daysBefore]
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}份合同将在${daysBefore}天内到期`;
            }
            break;
          }
          case 'delivery_overdue': {
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM sales_orders
               WHERE status IN ('confirmed','processing','in_production','in_procurement','shortage','ready_to_ship','partial_shipped')
               AND delivery_date < CURDATE() AND deleted_at IS NULL`
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}个销售订单交付逾期`;
            }
            break;
          }
          case 'quality_failure_rate':
          case 'reject_rate_high': {
            const threshold = params.threshold_pct || 5;
            const [[stat]] = await pool.query(
              `SELECT COUNT(*) AS total,
                      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS fail_cnt
               FROM quality_inspections
               WHERE created_at >= DATE_SUB(NOW(), INTERVAL 7 DAY) AND deleted_at IS NULL`
            );
            const rate = stat.total > 0 ? (stat.fail_cnt / stat.total) * 100 : 0;
            if (rate > threshold) {
              hit = true;
              detail = `近7天质检不合格率 ${rate.toFixed(1)}% 超过阈值 ${threshold}%`;
            }
            break;
          }
          case 'ar_overdue': {
            const days = params.days || 30;
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM ar_invoices
               WHERE status IN ('已确认', '部分付款', '已逾期')
               AND balance_amount > 0
               AND due_date < DATE_SUB(CURDATE(), INTERVAL ? DAY)`,
              [days]
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}笔应收账款逾期超过${days}天`;
            }
            break;
          }
          case 'ap_due_soon': {
            const days = params.days_before || 7;
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM ap_invoices
               WHERE status IN ('已确认', '部分付款', '已逾期')
               AND balance_amount > 0
               AND due_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)`,
              [days]
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}笔应付账款将在${days}天内到期`;
            }
            break;
          }
          case 'task_overdue': {
            const days = params.days || 1;
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM production_tasks
               WHERE status IN ('pending','in_progress')
               AND expected_end_date < DATE_SUB(CURDATE(), INTERVAL ? DAY) AND deleted_at IS NULL`,
              [days]
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}个生产任务逾期超过${days}天`;
            }
            break;
          }
          case 'maintenance_due': {
            const days = params.days_before || 7;
            const [[{ cnt }]] = await pool.query(
              `SELECT COUNT(*) AS cnt FROM equipment
               WHERE next_inspection_date BETWEEN CURDATE() AND DATE_ADD(CURDATE(), INTERVAL ? DAY)
               AND status IN ('normal', 'idle') AND is_active = 1 AND deleted_at IS NULL`,
              [days]
            );
            if (cnt > 0) {
              hit = true;
              detail = `${cnt}台设备需在${days}天内保养`;
            }
            break;
          }
          default:
            break;
        }

        if (hit) {
          triggered++;
          // 通知目标用户（notify_users > notify_roles；未配置时不隐式广播）
          let targetUserIds = [];
          if (alert.notify_users) {
            try {
              targetUserIds = JSON.parse(alert.notify_users);
            } catch {
              targetUserIds = [];
            }
          }
          if (!targetUserIds.length && alert.notify_roles) {
            try {
              const roleIds = JSON.parse(alert.notify_roles);
              if (roleIds.length) {
                const [users] = await pool.query(
                  `SELECT DISTINCT ur.user_id
                   FROM user_roles ur
                   JOIN users u ON u.id = ur.user_id AND u.status = 1
                   JOIN roles r ON r.id = ur.role_id AND r.status = 1
                   WHERE ur.role_id IN (?)`,
                  [roleIds]
                );
                targetUserIds = users.map((u) => u.user_id);
              }
            } catch {
              /* ignore */
            }
          }
          targetUserIds = [...new Set(targetUserIds.map(Number).filter(Number.isInteger))];

          if (!targetUserIds.length) {
            logger.warn(`业务告警触发但未找到通知对象: [${alert.code}] ${alert.name}`);
          } else {
            const priorityMap = { low: 0, info: 0, medium: 1, warning: 1, high: 2, critical: 2 };
            const prio = priorityMap[alert.severity] || 1;
            const notifyResult = await NotificationService.notifyUsers(
              targetUserIds,
              {
                type: 'business_alert',
                title: `[${alert.severity.toUpperCase()}] ${alert.name}`,
                content: detail,
                priority: prio,
                sourceType: 'business_alert',
                sourceId: alert.id,
              },
              { dedupeByDay: true }
            );
            logger.info(
              `业务告警触发: [${alert.code}] ${alert.name} - ${detail} -> ${targetUserIds.length}人, inserted=${notifyResult.inserted}, updated=${notifyResult.updated}`
            );
          }
        }
        // 更新最后检查时间
        await pool.query('UPDATE business_alerts SET last_checked_at = NOW() WHERE id = ?', [
          alert.id,
        ]);
      } catch (e) {
        logger.error(`业务告警 [${alert.code}] 检查失败:`, e);
      }
    }
    return { checked: alerts.length, triggered };
  }

  /**
   * 手动执行低库存预警检查
   * @param {boolean} autoCreate 是否自动创建采购申请
   * @returns {Promise<Object>} 检查结果
   */
  static async executeLowStockAlertManually(autoCreate = false) {
    try {
      logger.info('手动执行低库存预警检查...');
      const result = await InventoryAlertService.checkLowStockAndCreateRequisition({
        autoCreate,
        operator: 'manual',
      });
      return result;
    } catch (error) {
      logger.error('手动低库存预警检查失败:', error);
      throw error;
    }
  }

  /**
   * 手动执行批次过期预警检查
   * @param {number} daysBeforeExpiry 提前天数
   * @returns {Promise<Object>} 检查结果
   */
  static async executeBatchExpiryManually(daysBeforeExpiry = 30) {
    try {
      logger.info('手动执行批次过期预警检查...');
      const result = await InventoryAlertService.checkBatchExpiry(daysBeforeExpiry);
      return result;
    } catch (error) {
      logger.error('手动批次过期预警检查失败:', error);
      throw error;
    }
  }

  /**
   * 手动执行库存数据一致性检查
   * @returns {Promise<Object>} 检查报告
   */
  static async executeInventoryConsistencyCheckManually() {
    try {
      logger.info('手动执行库存数据一致性检查...');
      const report = await InventoryConsistencyService.runFullConsistencyCheck();
      return report;
    } catch (error) {
      logger.error('手动库存数据一致性检查失败:', error);
      throw error;
    }
  }

  /**
   * 手动执行月度折旧计提
   * @param {string} periodMonth 折旧月份 (YYYY-MM)
   */
  static async executeDepreciationManually(periodMonth) {
    try {
      const result = await DepreciationService.calculateMonthlyDepreciation(periodMonth);

      return result;
    } catch (error) {
      logger.error('手动折旧计提失败:', error);
      throw error;
    }
  }

  /**
   * 手动执行期末结转
   * @param {number} periodId 期间ID
   */
  static async executePeriodEndManually(periodId) {
    try {
      const result = await PeriodEndService.executeAutoClosing(periodId);

      return result;
    } catch (error) {
      logger.error('手动期末结转失败:', error);
      throw error;
    }
  }

  static computeNotificationSourceId(title) {
    return (
      (String(title)
        .split('')
        .reduce((hash, ch) => (hash << 5) - hash + ch.charCodeAt(0), 0) >>>
        0) %
      2147483647
    );
  }

  /**
   * 发送通知
   * @param {string} title 通知标题
   * @param {string} message 通知内容
   */
  static async sendNotification(title, message) {
    try {
      const sourceId = this.computeNotificationSourceId(title);
      const EventBus = require('../../events/EventBus');
      await EventBus.emitAsync(EVENT_TYPES.FINANCE_AUTOMATION_COMPLETED, {
        title,
        message,
        sourceId,
        notificationType: 'finance_auto',
        notificationPriority: 1,
        notificationDedupe: 'day',
      });
    } catch (error) {
      logger.error('发送通知失败:', error);
    }
  }

  /**
   * 发送错误通知
   * @param {string} title 错误标题
   * @param {string} error 错误信息
   */
  static async sendErrorNotification(title, error) {
    try {
      logger.error(`错误通知: ${title} - ${error}`);
      const sourceId = this.computeNotificationSourceId(title);
      const EventBus = require('../../events/EventBus');
      await EventBus.emitAsync(EVENT_TYPES.FINANCE_AUTOMATION_FAILED, {
        title,
        message: error,
        sourceId,
        notificationType: 'finance_error',
        notificationPriority: 2,
        notificationDedupe: 'day',
      });
    } catch (err) {
      logger.error('发送错误通知失败:', err);
    }
  }

  /**
   * 发送系统自动备份失败告警（路由至 SYSTEM_BACKUP_FAILED 事件并直接通知超级管理员，避免误投递到财务人员）
   * @param {string} title 告警标题
   * @param {string} error 错误详情
   */
  static async sendSystemBackupFailureNotification(title, error) {
    try {
      logger.error(`系统备份告警: ${title} - ${error}`);
      const sourceId = this.computeNotificationSourceId(title);
      const EventBus = require('../../events/EventBus');
      await EventBus.emitAsync(EVENT_TYPES.SYSTEM_BACKUP_FAILED, {
        title,
        message: error,
        sourceId,
        notificationType: 'system_error',
        notificationPriority: 2,
        notificationDedupe: 'day',
      });

      const { pool } = require('../../config/db');
      const [admins] = await pool.query(
        `SELECT DISTINCT u.id
           FROM users u
           INNER JOIN user_roles ur ON ur.user_id = u.id
           INNER JOIN roles r ON r.id = ur.role_id
          WHERE u.status = 1 AND r.status = 1 AND r.is_super_admin = 1`
      );
      const adminIds = admins.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0);
      if (adminIds.length > 0) {
        await NotificationService.notifyUsers(
          adminIds,
          {
            type: 'system',
            title,
            content: error,
            link: '/system/backup',
            priority: 2,
            sourceType: 'system_backup_failed',
            sourceId,
          },
          { dedupeBySource: true }
        );
      }
    } catch (err) {
      logger.error('发送系统备份失败告警失败:', err);
    }
  }

  /**
   * 获取任务状态
   */
  static getTaskStatus() {
    const status = {};

    this.tasks.forEach((task, name) => {
      const state =
        typeof task.getStatus === 'function'
          ? task.getStatus()
          : task.running
            ? 'running'
            : 'unknown';

      status[name] = {
        state,
        running: state === 'running',
        scheduled: state === 'idle' || state === 'running',
        stopped: state === 'stopped',
        destroyed: state === 'destroyed',
      };
    });

    return status;
  }

  /**
   * 重启特定任务
   * @param {string} taskName 任务名称
   */
  static restartTask(taskName) {
    const task = this.tasks.get(taskName);
    if (task) {
      task.stop();
      task.start();

      return true;
    }

    return false;
  }
}

module.exports = ScheduledTaskService;
