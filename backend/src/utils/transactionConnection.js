const { logger } = require('./logger');

// Cleanup must preserve the business result. An unacknowledged rollback cannot
// leave a connection available for another transaction in the pool.
async function releaseTransactionConnection(
  connection,
  { discard = false, logContext = '业务事务', metadata = {} } = {}
) {
  if (!discard) {
    try {
      await connection.release();
      return;
    } catch (error) {
      logger.warn(`${logContext}连接释放失败`, {
        ...metadata,
        code: error.code || 'CONNECTION_RELEASE_FAILED',
      });
    }
  }
  try {
    await connection.destroy?.();
  } catch (error) {
    logger.warn(`${logContext}连接销毁失败`, {
      ...metadata,
      code: error.code || 'CONNECTION_DESTROY_FAILED',
    });
  }
}

module.exports = { releaseTransactionConnection };
