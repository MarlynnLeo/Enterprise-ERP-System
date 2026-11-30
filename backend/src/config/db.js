/**
 * db.js
 * @description 后端数据库连接与查询核心模块
 * @date 2025-08-27
 * @version 2.0.0 - 集成 SafePool 自动重试机制
 */

require('dotenv').config();
const { logger } = require('../utils/logger');
// bcrypt 已移至 seeds/001_default_admin_and_roles.js，此处不再需要
const { getPoolConfig, getPoolSafetyConfig } = require('./database-config');
const poolFactory = require('../database/ConnectionPoolFactory');
const { DBManager } = require('../database/DBManager');

// 获取安全保护配置
const safetyConfig = getPoolSafetyConfig();
const isTestRuntime = process.env.NODE_ENV === 'test' || Boolean(process.env.JEST_WORKER_ID);

// 创建主连接池（包含连接自动回收保护）
const { pool: rawPool, manager } = poolFactory.createPool('main', getPoolConfig(), {
  healthCheckInterval: 15000, // 15秒检查一次
  healthCheckTimeout: 3000, // 3秒超时
  connectionTimeout: 10000, // 10秒连接超时
  enableMetrics: true,
  enableLeakDetection: process.env.NODE_ENV !== 'production',
  leakDetectionThreshold: 30000,
  warmupEnabled: !isTestRuntime,
  warmupConnections: 2,
  // 连接泄漏安全保护
  maxConnectionHoldTime: safetyConfig.maxConnectionHoldTime,
  acquireTimeout: safetyConfig.acquireTimeout,
});

// 直接使用原生连接池，依靠底层 enableKeepAlive 和 idleTimeout 来管理健康连接
const pool = rawPool;

// 启动连接池管理器(异步)；测试运行时按需惰性建连，避免未 mock 的单元测试在沙箱销毁后触发 mysql2 异步握手竞态
if (!isTestRuntime || process.env.DB_POOL_AUTO_START === 'true') {
  (async () => {
    try {
      const started = await manager.start();
      if (!started) return;

      // 初始化数据库管理器
      const dbManager = new DBManager('main');
      dbManager.initialize();

      logger.info('Database system initialized');
    } catch (error) {
      logger.error('Database system initialization failed:', error);
      if (!isTestRuntime) {
        process.exit(1);
      }
    }
  })();
}

// 监听管理器事件
manager.on('health:critical', ({ failedCount }) => {
  logger.error(
    `Database connection pool health check failed repeatedly: failedCount=${failedCount}`
  );
});

manager.on('leak:detected', (leaks) => {
  logger.warn(`Potential database connection leaks detected: count=${leaks.length}`);
});

const closeLoadedSequelize = async () => {
  try {
    const sequelizeModulePath = require.resolve('./sequelize');
    const cached = require.cache[sequelizeModulePath];
    const sequelizeInstance = cached?.exports;
    if (sequelizeInstance) {
      sequelizeInstance.stopInitialization?.();
      if (typeof sequelizeInstance.close === 'function') {
        await sequelizeInstance.close();
        logger.info('Sequelize connection pool closed');
      }
    }
  } catch {
    /* Sequelize 未加载或已关闭 */
  }
};

let resourcesClosed = false;
let customShutdownHandler = null;

/**
 * 统一关闭 Redis、Sequelize 与 MySQL 连接池（幂等，供 index.js 优雅停机在排空请求后调用）
 */
const closeDatabaseResources = async () => {
  if (resourcesClosed) return;
  resourcesClosed = true;

  try {
    const { closeRedis } = require('./redisClient');
    await closeRedis();
  } catch {
    /* Redis 可能未启用 */
  }

  await closeLoadedSequelize();
  await poolFactory.closeAll();
  logger.info('All database connection pools closed');
};

/**
 * 注册应用级优雅停机处理器（由 index.js 接管 SIGTERM/SIGINT 停机顺序）
 */
const registerShutdownHandler = (handler) => {
  customShutdownHandler = typeof handler === 'function' ? handler : null;
};

// 兜底信号处理：HTTP 服务启动后由 index.js 接管，CLI/脚本独立运行时仍保证正常释放连接池
const handleProcessSignal = async (signal) => {
  if (customShutdownHandler) {
    return customShutdownHandler(signal);
  }

  logger.info(`收到${signal}信号,开始优雅关闭数据库连接...`);
  try {
    await closeDatabaseResources();
    await logger.flush?.();
    process.exit(0);
  } catch (error) {
    logger.error('关闭数据库连接池失败:', error);
    await logger.flush?.();
    process.exit(1);
  }
};

process.on('SIGTERM', () => handleProcessSignal('SIGTERM'));
process.on('SIGINT', () => handleProcessSignal('SIGINT'));
process.once('SIGUSR2', async () => {
  logger.info(`收到 SIGUSR2 信号(nodemon),开始优雅关闭...`);
  try {
    await closeDatabaseResources();
    await logger.flush?.();
    process.kill(process.pid, 'SIGUSR2');
  } catch (error) {
    logger.error('关闭数据库连接池失败:', error);
    process.exit(1);
  }
});

// 慢查询阈值（毫秒），可通过环境变量覆盖
const SLOW_QUERY_THRESHOLD = parseInt(process.env.SLOW_QUERY_THRESHOLD, 10) || 3000;

// 统一查询接口（提供给老代码使用）
const query = async (sql, params) => {
  // 清理参数：将undefined转换为null
  const cleanParams = params ? params.map((param) => (param === undefined ? null : param)) : [];

  const startTime = Date.now();
  const [result] = await pool.execute(sql, cleanParams);
  const duration = Date.now() - startTime;

  // 慢查询告警
  if (duration >= SLOW_QUERY_THRESHOLD) {
    logger.warn(`Slow query detected: durationMs=${duration}`, {
      sql: sql.substring(0, 200),
      duration,
      threshold: SLOW_QUERY_THRESHOLD,
      type: 'slow_query',
    });
  }

  return {
    rows: result,
    insertId: result.insertId,
    affectedRows: result.affectedRows,
  };
};

// 工具函数：确保参数为数字类型
const ensureNumber = (value, defaultValue = 0) => {
  const num = parseInt(value, 10);
  return isNaN(num) ? defaultValue : num;
};

// 获取事务连接客户端
// 用于需要显式管理事务的地方（BEGIN, COMMIT, ROLLBACK）
// 注意：SafePool 已经在 pool.getConnection 层统一处理了重试逻辑
const getClient = async () => {
  const connection = await pool.getConnection();

  // 保存原始方法的引用
  const originalQuery = connection.query.bind(connection);
  const originalExecute = connection.execute.bind(connection);

  // 仅做返回值格式兼容，返回前端需要的结果结构
  connection.query = async (sql, params) => {
    const upperSql = sql.trim().toUpperCase();
    if (upperSql === 'BEGIN' || upperSql === 'COMMIT' || upperSql === 'ROLLBACK') {
      await originalQuery(sql);
      return { success: true, rows: [] };
    } else {
      const safeParams = Array.isArray(params) ? params : params ? [params] : [];
      const [rows] = await originalExecute(sql, safeParams);
      return {
        success: true,
        rows: rows,
        insertId: rows.insertId,
        affectedRows: rows.affectedRows,
      };
    }
  };

  return connection;
};

// 直接获取原始连接（已受 SafePool 保护）
const getConnection = async () => {
  return await pool.getConnection();
};

// Database access functions
module.exports = {
  pool,
  query,
  getClient,
  getConnection,
  ensureNumber,
  closeDatabaseResources,
  registerShutdownHandler,
};
