const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

const { logger } = require('./utils/logger');
const app = require('./app');
const { server: serverConfig } = require('./config');
const { closeDatabaseResources, registerShutdownHandler } = require('./config/db');
const { initLimiters } = require('./middleware/rateLimiter');

const SHUTDOWN_TIMEOUT_MS = Number.parseInt(process.env.SHUTDOWN_TIMEOUT_MS, 10) || 30000;
let activeHttpServer = null;
let shutdownInProgress = false;

/**
 * 启动时迁移策略：
 * - production 默认关闭（须发布流水线显式 migrate）
 * - 开发/测试默认开启
 * - 可用 AUTO_MIGRATE=true|false 覆盖
 */
function shouldAutoMigrate() {
  if (process.env.AUTO_MIGRATE === 'true') return true;
  if (process.env.AUTO_MIGRATE === 'false') return false;
  return process.env.NODE_ENV !== 'production';
}

async function runMigrations() {
  if (!shouldAutoMigrate()) {
    logger.info(
      'AUTO_MIGRATE disabled (production default). Run `npm run migrate` in release pipeline.'
    );
    return;
  }

  let knex;

  try {
    const knexConfig = require('../knexfile');
    knex = require('knex')(knexConfig[process.env.NODE_ENV || 'development']);
    logger.info('Running database migrations...');

    const [batchNo, migrations] = await knex.migrate.latest();
    if (migrations.length > 0) {
      logger.info(`Database migrations completed. Batch: ${batchNo}, files: ${migrations.length}`);
      migrations.forEach((migration) => logger.info(`Migration executed: ${migration}`));
    } else {
      logger.info('Database schema is already up to date.');
    }
  } finally {
    if (knex) {
      await knex.destroy();
    }
  }
}

function startCronJobs() {
  if (process.env.DISABLE_CRON === 'true') {
    logger.info('DISABLE_CRON=true, scheduled jobs skipped.');
    return;
  }

  try {
    const { startInvoiceStatusJob } = require('./jobs/invoiceStatusJob');
    startInvoiceStatusJob();
  } catch (error) {
    logger.warn('Invoice status job failed to start.', { error: error.message });
  }

  try {
    const { startNotificationCleanupJob } = require('./jobs/notificationCleanupJob');
    startNotificationCleanupJob();
  } catch (error) {
    logger.warn('Notification cleanup job failed to start.', { error: error.message });
  }
}

function stopAllCronJobs() {
  app.stopBackgroundJobs?.();

  for (const [label, fn] of [
    ['invoiceStatusJob', () => require('./jobs/invoiceStatusJob').stopInvoiceStatusJob?.()],
    [
      'notificationCleanupJob',
      () => require('./jobs/notificationCleanupJob').stopNotificationCleanupJob?.(),
    ],
    [
      'metalPricesController',
      () => require('./controllers/business/metalPricesController').stopScheduledUpdate?.(),
    ],
    ['dingtalkService', () => require('./services/integrations/dingtalkService').stopPollingSync?.()],
  ]) {
    try {
      fn();
    } catch (error) {
      logger.warn(`Failed to stop ${label}:`, { error: error.message });
    }
  }
}

/**
 * 统一有序优雅停机：
 * 1. 停止全部 Cron 与 DLQ Worker，不再产生新后台写任务；
 * 2. 关闭 Socket.IO 长连接；
 * 3. server.close() 停止接收新连接并等待在途 HTTP/DB 事务排空；
 * 4. 关闭 Redis、Sequelize 与 MySQL 连接池；
 * 5. flush 日志文件流后退出（含 30s 强退兜底，防止僵死容器阻塞发版）。
 */
async function gracefulShutdown(signal, { exitProcess = true } = {}) {
  if (shutdownInProgress) {
    logger.warn(`优雅停机已在执行中，忽略重复信号: ${signal}`);
    return;
  }
  shutdownInProgress = true;
  logger.info(`收到 ${signal} 信号，开始有序优雅停机...`);

  const forceExitTimer = exitProcess
    ? setTimeout(() => {
        process.stderr.write(`[shutdown] 优雅停机超过 ${SHUTDOWN_TIMEOUT_MS}ms，强制退出\n`);
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS)
    : null;
  forceExitTimer?.unref?.();

  let exitCode = 0;
  try {
    // Step 1: 停止定时任务与 DLQ 重试
    stopAllCronJobs();

    // Step 2: 关闭 Socket.IO
    try {
      const { closeSocket } = require('./socket/index');
      await closeSocket();
    } catch (error) {
      logger.warn('关闭 Socket.IO 失败:', { error: error.message });
    }

    // Step 3: 排空在途 HTTP 请求
    if (activeHttpServer) {
      const serverToClose = activeHttpServer;
      activeHttpServer = null;
      await new Promise((resolve) => {
        if (!serverToClose.listening) return resolve();
        serverToClose.close((err) => {
          if (err) {
            logger.warn('关闭 HTTP 服务出现异常:', { error: err.message });
          } else {
            logger.info('HTTP 服务已停止接收新连接且在途请求已排空');
          }
          resolve();
        });
      });
    }

    // Step 4: 关闭缓存/Redis/Sequelize/MySQL 连接池
    await closeDatabaseResources();
  } catch (error) {
    exitCode = 1;
    logger.error('优雅停机过程发生异常:', error);
  } finally {
    if (forceExitTimer) clearTimeout(forceExitTimer);
    // Step 5: 刷盘并关闭日志文件流
    await logger.flush?.();
    if (exitProcess) {
      process.exit(exitCode);
    }
  }
}

async function startServer() {
  try {
    // 由 index.js 统一接管 SIGTERM / SIGINT，避免 db.js 提前强杀连接池腰斩在途事务
    registerShutdownHandler((signal) => gracefulShutdown(signal));

    await runMigrations();

    // 生产期 fail-fast 初始化限流器（避免启动瞬间 Redis 抖动导致请求期永久 503）
    if (process.env.ENABLE_RATE_LIMIT !== 'false') {
      await initLimiters();
    }

    const cacheManager = require('./services/cache/CacheManager');
    await cacheManager.initialize();
    logger.info('Cache service initialized.');

    const globalConfigManager = require('./config/globalConfig');
    await globalConfigManager.init();

    const PermissionService = require('./services/PermissionService');
    await PermissionService.initOnStartup();

    const http = require('http');
    const { initSocket } = require('./socket/index');
    const server = http.createServer(app);
    // 高于 Nginx 默认 60s upstream keepalive，避免反向代理复用刚关闭的后端连接触发偶发 502
    server.keepAliveTimeout = 65000;
    server.headersTimeout = 66000;
    server.timeout = serverConfig.timeoutMs;
    activeHttpServer = server;

    initSocket(server, { trustProxy: app.get('trust proxy fn') });

    server.listen(serverConfig.port, () => {
      logger.info(`Server started on port ${serverConfig.port}`);
      if (serverConfig.publicApiBaseUrl) {
        logger.info(`Socket.IO: ${serverConfig.publicApiBaseUrl.replace(/^http/, 'ws')}/socket.io`);
      } else {
        logger.info('Socket.IO: /socket.io');
      }
    });

    startCronJobs();

    return server;
  } catch (error) {
    logger.error('Server startup failed.', error);
    await logger.flush?.();
    process.exit(1);
  }
}

if (require.main === module) {
  startServer();
}

module.exports = { startServer, gracefulShutdown, stopAllCronJobs };
