const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const {
  normalizeActor,
  lockActor,
  buildRequestContext,
} = require('../auth/TransactionalActorService');
const {
  canonicalJson,
  payloadHash,
  parseStoredJson,
  operationError,
} = require('../../utils/operationIdentity');

/** The business write and its retry receipt share one transaction. */
class IdempotentBusinessRequestService {
  static async execute({ request, scope, key, payload, authorizeReplay }, write) {
    if (typeof key !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(key)) {
      throw operationError('请提供有效的申请请求标识');
    }
    if (
      typeof scope !== 'string' ||
      !/^[a-z0-9_.:-]{1,64}$/.test(scope) ||
      typeof write !== 'function'
    ) {
      throw operationError('业务请求类型无效');
    }
    const hash = payloadHash(payload);
    let actor;
    let connection;
    try {
      actor = normalizeActor(request?.user);
      connection = await pool.getConnection();
    } catch (error) {
      error.transactionCommitted = null;
      throw error;
    }
    let commitAttempted = false;
    let replaying = false;
    let newRequestVerified = false;
    let discardConnection = false;
    try {
      await connection.beginTransaction();
      const userId = actor.id;
      const context = buildRequestContext(request, await lockActor(connection, actor));
      await connection.execute(
        `INSERT INTO business_operation_requests (user_id, scope, request_key, payload_hash, created_at)
         VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
         ON DUPLICATE KEY UPDATE request_key = VALUES(request_key)`,
        [userId, scope, key, hash]
      );
      const [rows] = await connection.execute(
        `SELECT id, payload_hash, response_json FROM business_operation_requests
         WHERE user_id = ? AND scope = ? AND request_key = ? FOR UPDATE`,
        [userId, scope, key]
      );
      const record = rows[0];
      if (!record || record.payload_hash !== hash) {
        const error = operationError(
          '该申请已使用不同内容提交，请核对原申请结果',
          409,
          'IDEMPOTENCY_CONFLICT'
        );
        error.transactionCommitted = record?.response_json != null ? true : null;
        throw error;
      }
      if (record.response_json !== null && record.response_json !== undefined) {
        replaying = true;
        const result = parseStoredJson(record.response_json);
        const current = authorizeReplay ? await authorizeReplay(connection, result, context) : null;
        commitAttempted = true;
        await connection.commit();
        return { ...result, ...current, replayed: true };
      }
      newRequestVerified = true;
      const result = await write(connection, context);
      await connection.execute(
        `UPDATE business_operation_requests SET response_json = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [canonicalJson(result), record.id]
      );
      commitAttempted = true;
      await connection.commit();
      return result;
    } catch (error) {
      try {
        await connection.rollback();
        if (error.transactionCommitted === undefined) {
          error.transactionCommitted = replaying
            ? true
            : newRequestVerified && !commitAttempted
              ? false
              : null;
        }
      } catch (rollbackError) {
        discardConnection = true;
        logger.error('业务申请事务回滚失败', { code: rollbackError.code || 'ROLLBACK_FAILED' });
        if (error.transactionCommitted === undefined) {
          error.transactionCommitted = replaying ? true : null;
        }
      }
      throw error;
    } finally {
      await releaseTransactionConnection(connection, {
        discard: discardConnection,
        logContext: '业务申请',
      });
    }
  }
}

module.exports = IdempotentBusinessRequestService;
