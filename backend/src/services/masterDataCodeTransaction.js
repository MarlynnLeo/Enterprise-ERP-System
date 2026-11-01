const { pool } = require('../config/db');
const { logger } = require('../utils/logger');
const { invalid } = require('./masterDataInput');

// The named lock and every allocation/write use one dedicated connection.
// Acquire before the transaction starts so the MAX read sees the last commit.
module.exports = async function masterDataCodeTransaction(
  { table, prefix, width, providedCode },
  write
) {
  if (!['customers', 'suppliers'].includes(table) || !/^[A-Z]+\d{4}$/.test(prefix))
    invalid('编码规则无效');
  const connection = await pool.getConnection();
  const lockName = `erp:master-code:${table}:${prefix}`;
  let locked = false;
  let transactionStarted = false;
  let destroyed = false;
  try {
    const [[lock]] = await connection.query('SELECT GET_LOCK(?, 10) AS acquired', [lockName]);
    if (Number(lock?.acquired) !== 1) invalid('编码正在分配，请稍后重试', 409);
    locked = true;
    await connection.beginTransaction();
    transactionStarted = true;
    let code = providedCode;
    if (!code) {
      const [[row]] = await connection.query(
        `SELECT MAX(CAST(SUBSTRING(code, ?) AS UNSIGNED)) AS max_sequence FROM ${table} WHERE code REGEXP ?`,
        [prefix.length + 1, `^${prefix}[0-9]+$`]
      );
      const maximum = Number(row?.max_sequence ?? 0);
      if (!Number.isSafeInteger(maximum) || maximum < 0 || !Number.isSafeInteger(maximum + 1))
        invalid('编码序号已超出有效范围', 409);
      code = prefix + String(maximum + 1).padStart(width, '0');
    }
    const result = await write(connection, code);
    await connection.commit();
    transactionStarted = false;
    return result;
  } catch (error) {
    if (transactionStarted) {
      try {
        await connection.rollback();
      } catch (rollbackError) {
        logger.error('基础资料编码事务回滚失败，关闭连接:', rollbackError);
        connection.destroy();
        destroyed = true;
      }
    }
    throw error;
  } finally {
    if (locked && !destroyed) {
      try {
        const [[released]] = await connection.query('SELECT RELEASE_LOCK(?) AS released', [
          lockName,
        ]);
        if (Number(released?.released) !== 1) {
          logger.error('基础资料编码锁未释放，关闭连接');
          connection.destroy();
          destroyed = true;
        }
      } catch (error) {
        // A pooled connection must never retain this session-scoped lock.
        logger.error('基础资料编码锁释放失败，关闭连接:', error);
        connection.destroy();
        destroyed = true;
      }
    }
    if (!destroyed) connection.release();
  }
};
