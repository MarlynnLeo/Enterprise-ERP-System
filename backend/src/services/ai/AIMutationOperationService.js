const crypto = require('crypto');
const { pool } = require('../../config/db');
const { logger } = require('../../utils/logger');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const { normalizeId } = require('../../utils/safeParseId');
const { PermissionUtils } = require('../../utils/authUtils');
const { getRequestActorLabel } = require('../../utils/userUtils');
const { desensitizeDataForUser } = require('../../utils/desensitizer');
const { mapKeysToCamel } = require('../../utils/fieldMap');
const {
  canonicalJson,
  payloadHash,
  parseStoredJson,
  operationError,
} = require('../../utils/operationIdentity');
const {
  normalizeActor,
  lockActor,
  buildRequestContext,
} = require('../auth/TransactionalActorService');
const DataScopeService = require('../DataScopeService');
const ScopeGuard = require('../../authorization/ScopeGuard');
const AuditLogService = require('../system/AuditLogService');
const { resolveTargets } = require('./AIMutationTargets');
const { normalizeToolArguments } = require('./aiToolArguments');
const { requestAbortError, throwIfRequestAborted } = require('./aiRequestAbort');
const mutations = require('./AIBusinessMutationService');

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

function definition(name) {
  const registry = require('./AIAgentService').TOOLS;
  if (!Object.hasOwn(registry, name) || registry[name].mutation !== true) {
    throw operationError('不支持的写操作', 400, 'UNKNOWN_TOOL');
  }
  // The tool registry is the sole authority for business permissions and writers.
  return registry[name];
}

function validatedArguments(name, input) {
  const args = normalizeToolArguments(name, input);
  if (!require('./AIAgentService').validateArguments(definition(name), args)) {
    throw operationError('工具参数不符合要求', 400, 'VALIDATION_ERROR');
  }
  return args;
}

function requestActor(request) {
  return normalizeActor({
    ...request?.user,
    id: normalizeId(request?.user?.id ?? request?.user?.userId),
  });
}

function expirationMilliseconds(record) {
  const epoch = Number(record.expires_epoch);
  return Number.isFinite(epoch) && epoch > 0 ? epoch * 1000 : NaN;
}

async function releaseConnection(connection, operationId, discard = false) {
  await releaseTransactionConnection(connection, {
    discard,
    logContext: 'AI操作',
    metadata: { operationId },
  });
}

async function rollbackConnection(connection, operationId) {
  try {
    await connection.rollback();
    return true;
  } catch (error) {
    logger.error('AI操作事务回滚失败', {
      operationId,
      code: error.code || 'ROLLBACK_FAILED',
    });
    // Release locks before the separate failure audit uses another connection.
    await releaseConnection(connection, operationId, true);
    return false;
  }
}

function scopeHash(scope) {
  const normalized = { ...scope };
  for (const key of ['departmentIds', 'locationIds']) {
    if (Array.isArray(normalized[key]))
      normalized[key] = [...normalized[key]].map(Number).sort((a, b) => a - b);
  }
  return payloadHash(normalized);
}

async function freshContext(request, toolName, connection, actorContext) {
  const currentActor = actorContext || (await lockActor(connection, requestActor(request)));
  const context = buildRequestContext(request, currentActor);
  if (
    !PermissionUtils.hasAllPermissions(context.userPermissions, definition(toolName).permissions)
  ) {
    throw operationError('当前账号没有该业务权限', 403, 'FORBIDDEN');
  }
  return {
    ...context,
    req: request.req || request,
    connection,
    authVersion: String(currentActor.user.tokenVersion),
  };
}

function envelope(toolName, args, result) {
  return { reply: result.message, toolUsed: toolName, toolArgs: args, toolResult: result };
}

async function desensitizeOperationOutput(payload, context) {
  if (!payload || typeof payload !== 'object') return payload;
  const cloned = structuredClone(payload);
  const masked = await desensitizeDataForUser(
    cloned,
    context?.user,
    'view',
    Array.isArray(context?.userPermissions) ? context.userPermissions : null
  );
  return masked !== undefined ? masked : cloned;
}

function receiptTarget(record, result) {
  const preview = parseStoredJson(record.preview_json);
  return {
    table: preview.targetTable,
    id: result?.data?.bomId ?? result?.data?.requisitionId ?? result?.data?.id ?? preview.targetId,
  };
}

function auditParameters(request, record, outcome, result, error) {
  const preview = parseStoredJson(record.preview_json);
  const target = receiptTarget(record, result);
  return {
    request_id: request.requestId || request.req?.requestId || record.id,
    operator_id: request.user?.id,
    operator_name: getRequestActorLabel(request),
    module: 'AI_AGENT',
    action: `AI_${record.tool_name}`,
    method: request.method || request.req?.method || 'POST',
    path:
      request.originalUrl ||
      request.req?.originalUrl ||
      `/api/ai-agent/operations/${record.id}/confirm`,
    target_table: target.table,
    target_id: target.id ?? record.id,
    request_body: {
      operationId: record.id,
      tool: record.tool_name,
      args: parseStoredJson(record.args_json),
    },
    old_payload: preview.data,
    new_payload: result
      ? {
          status: result.data?.status,
          targetId: target.id,
          materialId: result.data?.newMaterial?.id,
          bomId: result.data?.bomId,
          requisitionId: result.data?.requisitionId,
          requisitionNumber: result.data?.requisitionNumber,
        }
      : null,
    response_status: error?.statusCode || (error ? 503 : 200),
    response_body: {
      operationId: record.id,
      tool: record.tool_name,
      outcome,
      success: !error,
      executed: result?.executed === true,
      code: error?.code || null,
    },
    ip_address: request.ip || request.req?.ip,
    user_agent: request.headers?.['user-agent'] || request.req?.headers?.['user-agent'],
  };
}

async function authorizeReceipt(connection, context, record, result) {
  const id = result?.data?.requisitionId;
  if (!id) return;
  const policy = ScopeGuard.getPolicy('purchase_requisition');
  // A deletion receipt remains recoverable after its own soft delete. Ownership
  // and the current data scope are still checked with the standard scope engine.
  const allowed = await DataScopeService.assertRecordAccess(connection, context, policy.table, id, {
    ...policy,
    deletedAtColumn: false,
  });
  if (!allowed) throw operationError('无权查看该采购申请的执行结果', 403, 'FORBIDDEN');
}

async function loadOperation(connection, id, request) {
  const actor = requestActor(request);
  if (typeof id !== 'string' || !UUID_PATTERN.test(id))
    throw operationError('操作记录不存在', 404, 'NOT_FOUND');
  // Match prepare's user-first lock order. Authorization reads happen only after
  // an in-flight confirmation or session change releases that user lock.
  const actorContext = await lockActor(connection, actor);
  const [rows] = await connection.query(
    `SELECT *, UNIX_TIMESTAMP(expires_at) AS expires_epoch
     FROM ai_operations WHERE id = ? AND user_id = ? FOR UPDATE`,
    [id, actor.id]
  );
  if (!rows.length) throw operationError('操作记录不存在', 404, 'NOT_FOUND');
  const record = rows[0];
  try {
    const context = await freshContext(request, record.tool_name, connection, actorContext);
    if (record.auth_version !== context.authVersion) {
      throw operationError(
        '该操作属于较早的登录，请重新生成预览',
        409,
        'OPERATION_SESSION_CHANGED'
      );
    }
    if (record.scope_hash !== scopeHash(context.authzScope)) {
      throw operationError('账号的数据范围已变更，请重新核对', 403, 'FORBIDDEN');
    }
    return { record, context };
  } catch (error) {
    error.operationRecord = record;
    throw error;
  }
}

class AIMutationOperationService {
  static async execute(toolName, args, request) {
    const signal = request.signal || request.req?.signal;
    if (signal?.aborted) throw requestAbortError(signal.reason, { transactionCommitted: false });
    const prepared = await this.prepare(toolName, args, request, { automatic: true });
    if (signal?.aborted) {
      throw requestAbortError(signal.reason, {
        operationId: prepared.operationId,
        transactionCommitted: false,
      });
    }
    const response = await this.confirm(prepared.operationId, prepared.confirmationToken, request);
    return response.toolResult;
  }

  static async prepare(toolName, args, request, { automatic = false } = {}) {
    args = validatedArguments(toolName, args);
    let connection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      error.transactionCommitted = false;
      throw error;
    }
    let commitAttempted = false;
    let discardConnection = false;
    let id;
    try {
      await connection.beginTransaction();
      const context = await freshContext(request, toolName, connection);
      const signal = request.signal || request.req?.signal;
      throwIfRequestAborted(signal);
      const targets = await resolveTargets(toolName, args, context, { lock: true });
      throwIfRequestAborted(signal);
      id = crypto.randomUUID();
      const confirmationToken = crypto.randomBytes(32).toString('hex');
      const expiresEpoch = Math.floor((Date.now() + PREVIEW_TTL_MS) / 1000);
      const expiresAt = new Date(expiresEpoch * 1000);
      const result = mapKeysToCamel({
        success: true,
        type: 'mutation_preview',
        executed: false,
        requiresUserAction: true,
        operationId: id,
        confirmationToken,
        expiresAt: expiresAt.toISOString(),
        message: targets.message,
        data: targets.data,
        targetRoute: targets.targetRoute,
        targetName: targets.targetName,
      });
      const storedPreview = {
        ...(automatic ? { executionMode: 'automatic' } : {}),
        data: result.data,
        targetTable: targets.targetTable,
        targetId: targets.targetId,
        result,
      };
      const record = {
        id,
        tool_name: toolName,
        args_json: targets.args,
        preview_json: storedPreview,
      };
      await connection.execute(
        `INSERT INTO ai_operations (id, user_id, auth_version, scope_hash, tool_name, args_json,
          snapshot_json, snapshot_hash, preview_json, confirmation_token, status, expires_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', FROM_UNIXTIME(?), CURRENT_TIMESTAMP)`,
        [
          id,
          context.user.id,
          context.authVersion,
          scopeHash(context.authzScope),
          toolName,
          canonicalJson(targets.args),
          canonicalJson(targets.snapshot),
          payloadHash(targets.snapshot),
          canonicalJson(storedPreview),
          confirmationToken,
          expiresEpoch,
        ]
      );
      await AuditLogService.log(
        auditParameters(context, record, automatic ? 'prepared_automatic' : 'pending_confirmation'),
        connection
      );
      if (automatic) {
        // The request may end while COMMIT is awaiting its acknowledgement.
        // Keep the ID available before that wait, without exposing credentials.
        const notify = request.onMutationPrepared || request.req?.onMutationPrepared;
        await notify?.(
          {
            operationId: id,
            tool: toolName,
            args: targets.args,
            targetRoute: targets.targetRoute,
            targetName: targets.targetName,
          },
          connection
        );
      }
      commitAttempted = true;
      await connection.commit();
      return await desensitizeOperationOutput(result, context);
    } catch (error) {
      const rolledBack = await rollbackConnection(connection, id);
      discardConnection = !rolledBack;
      error.transactionCommitted = !commitAttempted && rolledBack ? false : null;
      if (id) error.operationId = id;
      throw error;
    } finally {
      if (!discardConnection) await releaseConnection(connection, id);
    }
  }

  static async get(id, request) {
    const connection = await pool.getConnection();
    let discardConnection = false;
    let terminalizing = false;
    try {
      await connection.beginTransaction();
      const { record, context } = await loadOperation(connection, id, request);
      let response;
      if (record.status === 'completed') {
        response = parseStoredJson(record.response_json);
        await authorizeReceipt(connection, context, record, response.toolResult);
      } else {
        if (record.status !== 'pending')
          throw operationError('操作状态无效，请重新核对', 409, 'OPERATION_CONFLICT');
        if (record.tool_name === 'delete_purchase_requisition') {
          const snapshot = parseStoredJson(record.snapshot_json);
          const allowed = await ScopeGuard.assertAccess(
            connection,
            context,
            'purchase_requisition',
            snapshot.requisition.id
          );
          if (!allowed) throw operationError('无权访问该采购申请', 403, 'FORBIDDEN');
        }
        const storedPreview = parseStoredJson(record.preview_json);
        if (storedPreview.executionMode === 'automatic') {
          response = envelope(record.tool_name, parseStoredJson(record.args_json), {
            success: false,
            type: 'operation_not_executed',
            executed: false,
            requiresUserAction: false,
            operationId: id,
            transactionCommitted: false,
            code: 'OPERATION_NOT_EXECUTED',
            message: '原操作未提交，请重新发送新增或修改请求',
          });
          // Once a recovery response says the automatic operation did not run,
          // its original worker must not be able to execute after this lock is
          // released. Persist that terminal receipt under the same operation ID.
          terminalizing = true;
          await connection.execute(
            `UPDATE ai_operations SET status = 'completed', response_json = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [canonicalJson(response), id]
          );
          await AuditLogService.log(
            auditParameters(context, record, 'not_executed', response.toolResult),
            connection
          );
        } else {
          const preview = { ...storedPreview.result };
          const expiration = expirationMilliseconds(record);
          preview.expiresAt = new Date(Number.isFinite(expiration) ? expiration : 0).toISOString();
          response = envelope(record.tool_name, parseStoredJson(record.args_json), preview);
        }
      }
      await connection.commit();
      return await desensitizeOperationOutput(response, context);
    } catch (error) {
      discardConnection = !(await rollbackConnection(connection, id));
      if (terminalizing) {
        error.operationId = id;
        error.transactionCommitted = null;
      }
      throw error;
    } finally {
      if (!discardConnection) await releaseConnection(connection, id);
    }
  }

  static async confirm(id, confirmationToken, request) {
    let connection;
    try {
      connection = await pool.getConnection();
    } catch (error) {
      error.transactionCommitted = null;
      error.operationId = id;
      throw error;
    }
    const afterCommit = [];
    let record;
    let context;
    let commitAttempted = false;
    let discardConnection = false;
    let completed = false;
    let pendingVerified = false;
    let response;
    try {
      await connection.beginTransaction();
      ({ record, context } = await loadOperation(connection, id, request));
      completed = record.status === 'completed';
      pendingVerified = record.status === 'pending';
      if (
        typeof confirmationToken !== 'string' ||
        !TOKEN_PATTERN.test(confirmationToken) ||
        typeof record.confirmation_token !== 'string' ||
        !TOKEN_PATTERN.test(record.confirmation_token) ||
        !crypto.timingSafeEqual(
          Buffer.from(confirmationToken.toLowerCase(), 'hex'),
          Buffer.from(record.confirmation_token.toLowerCase(), 'hex')
        )
      ) {
        throw operationError('确认凭据无效，请重新核对', 403, 'INVALID_CONFIRMATION');
      }
      if (record.status === 'completed') {
        response = parseStoredJson(record.response_json);
        await authorizeReceipt(connection, context, record, response.toolResult);
      } else {
        if (record.status !== 'pending')
          throw operationError('操作状态无效', 409, 'OPERATION_CONFLICT');
        const expiration = expirationMilliseconds(record);
        if (!Number.isFinite(expiration) || Date.now() >= expiration) {
          throw operationError('预览已过期，请重新生成并确认', 409, 'OPERATION_EXPIRED');
        }
        const args = validatedArguments(record.tool_name, parseStoredJson(record.args_json));
        const storedSnapshot = parseStoredJson(record.snapshot_json);
        const preparedData = parseStoredJson(record.preview_json).data;
        const targetContext =
          record.tool_name === 'clone_material_and_bom'
            ? {
                ...context,
                cloneReferenceHint: {
                  sourceId: storedSnapshot.product.id,
                  bomId: storedSnapshot.bom.id,
                  autoMatched: preparedData.referenceMother?.autoMatched === true,
                },
              }
            : context;
        let targets;
        try {
          targets = await resolveTargets(record.tool_name, args, targetContext, { lock: true });
        } catch (error) {
          // The stored arguments were valid at preview time. A missing, disabled
          // or newly invalid target requires a fresh preview, just like a hash change.
          if ([400, 404].includes(error.statusCode)) {
            throw operationError(
              '业务数据已发生变化，请重新生成预览后确认',
              409,
              'OPERATION_TARGET_CHANGED'
            );
          }
          throw error;
        }
        if (
          payloadHash(targets.snapshot) !== record.snapshot_hash ||
          payloadHash(targets.args) !== payloadHash(args)
        ) {
          throw operationError(
            '业务数据已发生变化，请重新生成预览后确认',
            409,
            'OPERATION_TARGET_CHANGED'
          );
        }
        const signal = request.signal || request.req?.signal;
        throwIfRequestAborted(signal);
        const result = mapKeysToCamel(
          await definition(record.tool_name).execute(args, {
            ...context,
            afterCommit,
            bomReferenceMap: targets.subBomMap,
            materialDefinition: targets.materialDefinition,
            cloneReference: targets.cloneReference
              ? {
                  ...targets.cloneReference,
                  autoMatched: preparedData.referenceMother?.autoMatched === true,
                }
              : undefined,
            operationId: id,
          })
        );
        if (!result?.success || result.executed !== true)
          throw operationError('业务操作未完成', 503, 'OPERATION_FAILED');
        result.operationId = id;
        // The final receipt contains no confirmation credential.
        delete result.confirmationToken;
        delete result.expiresAt;
        response = envelope(record.tool_name, args, result);
        await connection.execute(
          `UPDATE ai_operations SET status = 'completed', response_json = ?, completed_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [canonicalJson(response), id]
        );
        await AuditLogService.log(
          auditParameters(context, record, 'committed', result),
          connection
        );
        throwIfRequestAborted(signal);
      }
      commitAttempted = true;
      await connection.commit();
    } catch (error) {
      record ||= error.operationRecord;
      completed ||= record?.status === 'completed';
      pendingVerified ||= record?.status === 'pending';
      const rolledBack = await rollbackConnection(connection, id);
      discardConnection = !rolledBack;
      error.transactionCommitted = completed
        ? parseStoredJson(record.response_json).toolResult?.executed === true
        : pendingVerified && !commitAttempted && rolledBack
          ? false
          : null;
      error.operationId = id;
      if (record) {
        try {
          await AuditLogService.log(
            auditParameters(
              context || request,
              record,
              error.transactionCommitted === null
                ? 'outcome_unknown'
                : completed
                  ? 'replay_denied'
                  : 'rolled_back',
              null,
              error
            )
          );
        } catch (auditError) {
          logger.error('AI操作失败审计未写入数据库', { operationId: id, code: auditError.code });
        }
      }
      throw error;
    } finally {
      if (!discardConnection) await releaseConnection(connection, id);
    }
    await mutations.runAfterCommit(afterCommit);
    return desensitizeOperationOutput(response, context);
  }
}

module.exports = AIMutationOperationService;
