const DataScopeService = require('../DataScopeService');
const IdempotentBusinessRequestService = require('./IdempotentBusinessRequestService');
const InventoryInboundCreateService = require('./InventoryInboundCreateService');
const {
  _createOutbound,
} = require('../../controllers/business/inventory/outbound/outboundCrudController');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { assertShopFloorOutbound } = require('../../authorization/shopFloorMaterialRequest');
const { PermissionUtils } = require('../../utils/authUtils');
const { getAuthenticatedUserId } = require('../../utils/authContext');
const { getRequestActorLabel } = require('../../utils/userUtils');
const { safeParseId, normalizeId } = require('../../utils/safeParseId');
const { roundQuantity } = require('../../utils/quantity');
const { currentDateString } = require('../../utils/dateUtils');
const BusinessError = require('../../utils/BusinessError');

const invalid = (message) => new BusinessError(message, null, 'VALIDATION_ERROR', 400);
const INPUT_FIELDS = new Set([
  'requestType',
  'toMaterialId',
  'fromMaterialId',
  'toUnitId',
  'fromUnitId',
  'quantity',
  'returnLocationId',
  'defectiveReturn',
  'reason',
  'remark',
]);

function optionalId(value, label) {
  if (value === null || value === undefined || value === '') return null;
  const id = normalizeId(value);
  if (!id) throw invalid(`${label}无效，请重新选择`);
  return id;
}

function normalizeRequest(taskId, input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    Object.keys(input).some((key) => !INPUT_FIELDS.has(key))
  )
    throw invalid('补料/换料申请内容无效');
  if (!['supplement', 'exchange'].includes(input.requestType))
    throw invalid('请选择补料或换料申请');
  const rawQuantity =
    typeof input.quantity === 'number' || typeof input.quantity === 'string'
      ? Number(input.quantity)
      : NaN;
  const quantity = Number.isFinite(rawQuantity) ? roundQuantity(rawQuantity) : NaN;
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 1000000000)
    throw invalid('申请数量必须为有效正数');
  if (typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 200)
    throw invalid('请填写200字以内的申请原因');
  if (
    input.remark !== undefined &&
    input.remark !== null &&
    (typeof input.remark !== 'string' || input.remark.length > 1000)
  )
    throw invalid('申请备注需为1000字以内的文本');
  const exchange = input.requestType === 'exchange';
  const defectiveReturn = !exchange && Boolean(input.defectiveReturn);
  return {
    taskId: safeParseId(taskId, '生产任务'),
    requestType: input.requestType,
    toMaterialId: safeParseId(input.toMaterialId, '申请物料'),
    toUnitId: optionalId(input.toUnitId, '申请物料单位'),
    fromMaterialId: exchange ? safeParseId(input.fromMaterialId, '退回物料') : null,
    fromUnitId: exchange ? optionalId(input.fromUnitId, '退回物料单位') : null,
    returnLocationId:
      exchange || defectiveReturn ? safeParseId(input.returnLocationId, '退回仓库') : null,
    ...(defectiveReturn ? { defectiveReturn: true } : {}),
    quantity,
    reason: input.reason.trim(),
    remark: input.remark?.trim() || '',
  };
}

async function authorize(connection, request, payload) {
  if (
    !PermissionUtils.hasAnyPermission(request.userPermissions, [
      `production:${payload.requestType}:create`,
      'production:process:update',
    ])
  )
    throw new BusinessError('当前账号没有该补料/换料申请权限', null, 'FORBIDDEN', 403);
  await ScopeGuard.ensureAccess(
    connection,
    request,
    'production_task',
    payload.taskId,
    '无权为该生产任务申请补料或换料',
    { lock: true }
  );
}

async function validateMaterialUnits(connection, payload) {
  const ids = [...new Set([payload.toMaterialId, payload.fromMaterialId].filter(Boolean))];
  const [rows] = await connection.execute(
    `SELECT m.id, m.code, m.name, m.unit_id, m.location_id
     FROM materials m JOIN units u ON u.id = m.unit_id
     WHERE m.id IN (${ids.map(() => '?').join(',')}) AND m.status = 1 AND m.deleted_at IS NULL
       AND u.status = 1 AND u.deleted_at IS NULL FOR SHARE`,
    ids
  );
  const materials = new Map(rows.map((row) => [Number(row.id), row]));
  for (const [materialId, requestedUnitId] of [
    [payload.toMaterialId, payload.toUnitId],
    [payload.fromMaterialId, payload.fromUnitId],
  ]) {
    if (!materialId) continue;
    const material = materials.get(materialId);
    if (!material) throw invalid('所选物料不存在、已停用或未维护有效计量单位');
    if (requestedUnitId && requestedUnitId !== Number(material.unit_id))
      throw invalid('物料单位与档案不一致，请核对单位换算后重新申请');
  }
  return materials;
}

async function createInTransaction(connection, request, payload) {
  const [tasks] = await connection.execute(
    'SELECT id, code, status FROM production_tasks WHERE id = ? AND deleted_at IS NULL FOR UPDATE',
    [payload.taskId]
  );
  const task = tasks[0];
  if (!task) throw invalid('关联生产任务不存在或已删除');
  await authorize(connection, request, payload);
  if (['completed', 'cancelled'].includes(task.status))
    throw invalid('已结束的生产任务不能申请补料或换料');
  const materials = await validateMaterialUnits(connection, payload);
  const toMaterial = materials.get(payload.toMaterialId);
  if (
    toMaterial.location_id &&
    !(await DataScopeService.canAccessLocation(request, toMaterial.location_id))
  )
    throw new BusinessError('无权向该仓库申请物料', null, 'FORBIDDEN', 403);
  if (payload.requestType === 'exchange' || payload.defectiveReturn) {
    const [locations] = await connection.execute(
      'SELECT id FROM locations WHERE id = ? AND status = 1 AND deleted_at IS NULL FOR SHARE',
      [payload.returnLocationId]
    );
    if (!locations.length) throw invalid('退回仓库不存在或已停用');
    if (!(await DataScopeService.canAccessLocation(request, payload.returnLocationId)))
      throw new BusinessError('无权使用该退回仓库', null, 'FORBIDDEN', 403);
  }
  const date = currentDateString();
  const outboundPayload = {
    outboundDate: date,
    outboundType: payload.requestType,
    productionTaskId: payload.taskId,
    status: 'draft',
    created_by: getAuthenticatedUserId(request),
    operator: getRequestActorLabel(request),
    forceExcess: true,
    issueReason: payload.reason,
    remark: `【${payload.requestType === 'exchange' ? '换料' : '补料'}申请】${payload.remark || payload.reason}`,
    items: [
      {
        materialId: payload.toMaterialId,
        quantity: payload.quantity,
        unitId: Number(toMaterial.unit_id),
        issueReason: payload.reason,
        remark: payload.remark,
      },
    ],
    request,
  };
  assertShopFloorOutbound(request, outboundPayload);
  const outbound = await _createOutbound(outboundPayload, { connection });
  let inbound = null;
  if (payload.requestType === 'exchange') {
    inbound = await InventoryInboundCreateService.createInTransaction(connection, request, {
      inboundDate: date,
      inboundType: 'production_return',
      status: 'draft',
      locationId: payload.returnLocationId,
      referenceType: 'production_task',
      referenceId: payload.taskId,
      referenceNo: task.code,
      remark: `【换料退回】${outbound.outboundNo}；${payload.remark || payload.reason}`,
      items: [
        {
          materialId: payload.fromMaterialId,
          quantity: payload.quantity,
          unitId: Number(materials.get(payload.fromMaterialId).unit_id),
          locationId: payload.returnLocationId,
          remark: payload.reason,
        },
      ],
    });
  } else if (payload.defectiveReturn) {
    inbound = await InventoryInboundCreateService.createInTransaction(connection, request, {
      inboundDate: date,
      inboundType: 'defective_return',
      status: 'draft',
      locationId: payload.returnLocationId,
      referenceType: 'production_task',
      referenceId: payload.taskId,
      referenceNo: task.code,
      remark: `【不良退回】${outbound.outboundNo}；产线退回来料不良物料，关联补料申请。${payload.remark || payload.reason}`,
      items: [
        {
          materialId: payload.toMaterialId,
          quantity: payload.quantity,
          unitId: Number(toMaterial.unit_id),
          locationId: payload.returnLocationId,
          remark: `来料不良退回 - ${payload.remark || payload.reason}`,
        },
      ],
    });
  }
  return {
    productionTaskId: payload.taskId,
    requestType: payload.requestType,
    status: 'draft',
    outboundId: outbound.id,
    outboundNo: outbound.outboundNo,
    inboundId: inbound?.id ?? null,
    inboundNo: inbound?.inboundNo ?? null,
    outboundStatus: 'draft',
    inboundStatus: inbound ? 'draft' : null,
    requiresWarehouseAction: true,
  };
}

async function readDocumentStatus(connection, request, policyKey, id) {
  if (!id) return null;
  const policy = ScopeGuard.getPolicy(policyKey);
  const clause = await ScopeGuard.applyListScope(request, policyKey, { tableAlias: 'receipt_doc' });
  const [rows] = await connection.execute(
    `SELECT receipt_doc.status, receipt_doc.deleted_at${policy.extraSoftDelete ? `, receipt_doc.${policy.extraSoftDelete.column}` : ''}
     FROM ${policy.table} receipt_doc${clause.join}
     WHERE receipt_doc.id = ?${clause.where} FOR UPDATE`,
    [id, ...clause.params]
  );
  if (!rows.length) {
    const [existing] = await connection.execute(
      `SELECT id FROM ${policy.table} WHERE id = ? FOR UPDATE`,
      [id]
    );
    if (existing.length) throw new BusinessError('无权查看该申请关联单据', null, 'FORBIDDEN', 403);
    return 'deleted';
  }
  const row = rows[0];
  return row.deleted_at ||
    (policy.extraSoftDelete &&
      Number(row[policy.extraSoftDelete.column]) !== Number(policy.extraSoftDelete.value))
    ? 'deleted'
    : row.status;
}

async function readReceiptState(connection, request, result) {
  const outboundStatus = await readDocumentStatus(
    connection,
    request,
    'inventory_outbound',
    result.outboundId
  );
  const inboundStatus = await readDocumentStatus(
    connection,
    request,
    'inventory_inbound',
    result.inboundId
  );
  const terminal = new Set(['completed', 'cancelled', 'deleted', 'reversed']);
  return {
    outboundStatus,
    inboundStatus,
    requiresWarehouseAction: [outboundStatus, inboundStatus].some(
      (status) => status != null && !terminal.has(status)
    ),
  };
}

async function create(request, taskId, input, key) {
  const payload = normalizeRequest(taskId, input);
  return IdempotentBusinessRequestService.execute(
    {
      request,
      scope: 'production.material-request',
      key,
      payload,
      authorizeReplay: async (connection, result, context) => {
        await authorize(connection, context, payload);
        return readReceiptState(connection, context, result);
      },
    },
    (connection, context) => createInTransaction(connection, context, payload)
  );
}

module.exports = { create, normalizeRequest };
