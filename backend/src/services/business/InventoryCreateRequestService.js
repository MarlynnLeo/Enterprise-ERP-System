const { pool } = require('../../config/db');
const BusinessError = require('../../utils/BusinessError');
const { ResponseHandler } = require('../../utils/responseHandler');
const { releaseTransactionConnection } = require('../../utils/transactionConnection');
const { safeParseId } = require('../../utils/safeParseId');
const { roundQuantity } = require('../../utils/quantity');
const { normalizeDateInput } = require('../../models/finance/helpers');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { lockActor, buildRequestContext } = require('../auth/TransactionalActorService');
const IdempotentBusinessRequestService = require('./IdempotentBusinessRequestService');
const { logger } = require('../../utils/logger');

const invalid = (message) => new BusinessError(message, null, 'VALIDATION_ERROR', 400);
const optionalId = (value, label) =>
  value === undefined || value === null || value === '' ? null : safeParseId(value, label);
const text = (value) => {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw invalid('文本字段格式无效');
  return value;
};
const date = (value, label, required = false) => {
  if (value === undefined || value === null || value === '') {
    if (required) throw invalid(`请提供${label}`);
    return null;
  }
  return normalizeDateInput(value, label);
};

function requestKey(request) {
  return typeof request?.get === 'function'
    ? request.get('Idempotency-Key')
    : request?.headers?.['idempotency-key'];
}

function normalizeItems(items, kind) {
  if (!Array.isArray(items) || items.length > 500 || (kind !== 'outbound' && !items.length))
    throw invalid('请提供 1-500 条有效物料明细');
  const ids = new Set();
  return items.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw invalid('物料明细格式无效');
    const materialId = safeParseId(item.materialId ?? item.material_id, '物料ID');
    const value = item.quantity;
    if (
      !['number', 'string'].includes(typeof value) ||
      (typeof value === 'string' &&
        !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()))
    )
      throw invalid('物料数量必须是有效正数');
    const quantity = roundQuantity(value);
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 999999999.999999)
      throw invalid('物料数量必须是有效正数且不能超出存储范围');
    if (kind === 'transfer') {
      if (ids.has(materialId)) throw invalid('调拨明细不能重复选择物料');
      ids.add(materialId);
      return { material_id: materialId, quantity };
    }
    const unitId = optionalId(item.unitId ?? item.unit_id, '计量单位ID');
    const locationId = optionalId(item.locationId ?? item.location_id, '库位ID');
    const batchNumber = text(item.batchNo ?? item.batchNumber ?? item.batch_number);
    const remark = text(item.remarks ?? item.remark);
    if (kind === 'inbound') {
      return {
        material_id: materialId,
        quantity,
        unit_id: unitId,
        location_id: locationId,
        batch_number: batchNumber,
        remark,
      };
    }
    return {
      materialId,
      quantity,
      unitId,
      locationId,
      batchNumber,
      remark,
      issueReason: text(item.issueReason ?? item.issue_reason),
    };
  });
}

/** Normalize only the submitted business data; generated codes and dates are not retry identity. */
function normalizePayload(kind, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw invalid('创建数据格式无效');
  if (kind === 'inbound') {
    return {
      inbound_date: date(input.inboundDate ?? input.inbound_date, '入库日期', true),
      inbound_type: text(input.inboundType ?? input.inbound_type) || 'other',
      status: text(input.status),
      location_id: safeParseId(
        input.locationId ?? input.location_id ?? input.warehouseId ?? input.warehouse_id,
        '入库库位ID'
      ),
      reference_type: text(input.referenceType ?? input.reference_type),
      reference_id: optionalId(input.referenceId ?? input.reference_id, '关联单据ID'),
      reference_no: text(input.referenceNo ?? input.reference_no),
      inspection_id: optionalId(input.inspectionId ?? input.inspection_id, '质检单ID'),
      inspection_no: text(input.inspectionNo ?? input.inspection_no),
      remark: text(input.remarks ?? input.remark),
      items: normalizeItems(input.items, kind),
    };
  }
  if (kind === 'outbound') {
    const isExcess = Boolean(input.isExcess ?? input.is_excess);
    return {
      outboundDate: date(input.outboundDate ?? input.outbound_date, '出库日期'),
      outboundType: text(input.outboundType ?? input.outbound_type) || 'manual',
      status: text(input.status) || 'draft',
      locationId: optionalId(input.locationId ?? input.location_id, '出库库位ID'),
      productionTaskId: optionalId(
        input.productionTaskId ?? input.production_task_id,
        '生产任务ID'
      ),
      issueReason: text(input.issueReason ?? input.issue_reason),
      isExcess,
      allowExcess: Boolean((input.allowExcess ?? input.allow_excess) || isExcess),
      forceExcess: Boolean(input.forceExcess ?? input.force_excess),
      remark: text(input.remarks ?? input.remark),
      items: normalizeItems(input.items || [], kind),
    };
  }
  if (kind === 'transfer') {
    const fromId = safeParseId(
      input.fromLocationId ?? input.from_location_id ?? input.outLocationId,
      '源库位ID'
    );
    const toId = safeParseId(
      input.toLocationId ?? input.to_location_id ?? input.inLocationId,
      '目标库位ID'
    );
    if (fromId === toId) throw invalid('源库位和目标库位不能相同');
    if (input.status !== undefined && input.status !== 'draft')
      throw invalid('新建调拨单只能为草稿状态');
    return {
      transfer_date: date(input.transferDate ?? input.transfer_date, '调拨日期'),
      from_location_id: fromId,
      to_location_id: toId,
      status: 'draft',
      remark: text(input.remarks ?? input.remark),
      items: normalizeItems(input.items, kind),
    };
  }
  throw invalid('库存单据类型无效');
}

async function execute({ request, scope, payload, authorizeReplay }, write) {
  const key = requestKey(request);
  if (key !== undefined) {
    return IdempotentBusinessRequestService.execute(
      { request, scope, key, payload, authorizeReplay },
      write
    );
  }
  // Legacy requests still create independently. The same writer receives one
  // connection and a fresh actor context in both entry paths.
  let connection;
  let commitAttempted = false;
  let discard = false;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const context = buildRequestContext(request, await lockActor(connection, request?.user));
    const result = await write(connection, context);
    commitAttempted = true;
    await connection.commit();
    return result;
  } catch (error) {
    if (connection) {
      try {
        await connection.rollback();
        if (error.transactionCommitted === undefined)
          error.transactionCommitted = commitAttempted ? null : false;
      } catch (rollbackError) {
        discard = true;
        error.transactionCommitted = null;
        logger.error('库存创建事务回滚失败', { code: rollbackError.code });
      }
    }
    throw error;
  } finally {
    if (connection)
      await releaseTransactionConnection(connection, { discard, logContext: '库存创建' });
  }
}

async function readReceipt(connection, context, policyKey, result) {
  const policy = ScopeGuard.getPolicy(policyKey);
  const clause = await ScopeGuard.applyListScope(context, policyKey, { tableAlias: 'created_doc' });
  const extra = policy.extraSoftDelete;
  const [rows] = await connection.execute(
    `SELECT created_doc.status, created_doc.deleted_at${extra ? `, created_doc.${extra.column}` : ''}
     FROM ${policy.table} created_doc${clause.join}
     WHERE created_doc.id = ?${clause.where} FOR UPDATE`,
    [result.id, ...clause.params]
  );
  if (!rows.length) throw new BusinessError('无权核对该创建请求的单据', null, 'FORBIDDEN', 403);
  const row = rows[0];
  return {
    status:
      row.deleted_at || (extra && Number(row[extra.column]) !== Number(extra.value))
        ? 'deleted'
        : row.status,
  };
}

function handleError(request, res, error, fallbackMessage) {
  const business = BusinessError.is(error);
  const status = business ? BusinessError.statusCodeOf(error) : 500;
  const code = business ? BusinessError.codeOf(error, 'VALIDATION_ERROR') : 'SERVER_ERROR';
  const committed = Object.hasOwn(error, 'transactionCommitted')
    ? error.transactionCommitted
    : null;
  const keyed = requestKey(request) !== undefined;
  const response = keyed
    ? {
        status(value) {
          res.status(value);
          return this;
        },
        json(body) {
          return res.json({ ...body, data: { transactionCommitted: committed } });
        },
      }
    : res;
  return ResponseHandler.error(
    response,
    business
      ? error.message
      : keyed && committed !== false
        ? '创建结果暂时无法确认，请使用原请求重试'
        : fallbackMessage,
    code,
    status,
    error
  );
}

module.exports = { normalizePayload, requestKey, execute, readReceipt, handleError };
