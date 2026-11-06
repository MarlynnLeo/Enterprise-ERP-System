const InventoryService = require('../InventoryService');
const InboundTransactionService = require('./InboundTransactionService');
const ProductionReturnService = require('./ProductionReturnService');
const PeriodValidationService = require('./PeriodValidationService');
const FinalInspectionReleaseService = require('./FinalInspectionReleaseService');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { assertShopFloorInbound } = require('../../authorization/shopFloorMaterialRequest');
const { CodeGenerators } = require('../../utils/codeGenerator');
const { getRequestActorLabel } = require('../../utils/userUtils');
const { inventoryInboundMap } = require('../../utils/inventory/inventoryFieldMap');
const businessConfig = require('../../config/businessConfig');
const { lockActor, buildRequestContext } = require('../auth/TransactionalActorService');
const DataScopeService = require('../DataScopeService');
const BusinessError = require('../../utils/BusinessError');
const InventoryCreateRequestService = require('./InventoryCreateRequestService');

async function authorize(context, mapped) {
  assertShopFloorInbound(context, mapped);
  for (const locationId of new Set(
    [
      mapped.location_id ?? mapped.warehouse_id,
      ...mapped.items.map((item) => item.location_id),
    ].filter(Boolean)
  )) {
    if (!(await DataScopeService.canAccessLocation(context, locationId)))
      throw new BusinessError('无权使用该入库仓库', null, 'FORBIDDEN', 403);
  }
}

/** The caller owns the transaction; creating a document never posts inventory. */
async function writeInbound(connection, context, input) {
  const mapped = { ...input, items: (input.items || []).map((item) => ({ ...item })) };
  InboundTransactionService.assertGenericInboundSource(mapped);
  const inboundDate = mapped.inbound_date;
  const warehouseId = mapped.location_id ?? mapped.warehouse_id;
  const operator = getRequestActorLabel(context);
  mapped.operator = operator;
  const items = mapped.items || [];
  const inboundType = mapped.inbound_type || 'other';
  await authorize(context, mapped);
  const status = mapped.status;
  if (!inboundDate || !warehouseId || !status || !operator || !items.length)
    throw new BusinessError(
      '缺少必填字段：入库日期、仓库、状态、操作员、物料项不能为空',
      null,
      'VALIDATION_ERROR'
    );
  if (
    ![businessConfig.status.inbound.DRAFT, businessConfig.status.inbound.CONFIRMED].includes(status)
  )
    throw new BusinessError(
      '创建入库单仅允许 draft/confirmed，完成入库请使用状态接口',
      null,
      'VALIDATION_ERROR'
    );
  if (status === businessConfig.status.inbound.CONFIRMED)
    InboundTransactionService.assertStandaloneInboundAccountingSource(mapped);

  const inventoryCheck = await PeriodValidationService.validateInventoryTransaction(
    inboundDate,
    connection
  );
  if (!inventoryCheck.allowed)
    throw new BusinessError(inventoryCheck.message, null, 'VALIDATION_ERROR');
  await InboundTransactionService.validateProductionSource(connection, mapped, items, context);
  // Drafts reserve no batch or return capacity. The warehouse validates the
  // original issued batch when it confirms the document.
  if (status === businessConfig.status.inbound.CONFIRMED)
    await ProductionReturnService.validate(
      connection,
      { ...mapped, id: null, location_id: warehouseId },
      items
    );
  await FinalInspectionReleaseService.validate(connection, mapped, items);
  const inboundNo = await CodeGenerators.generateInboundCode(connection);
  const owner = ScopeGuard.tryStampOwner(context, 'inventory_inbound');
  const [header] = await connection.execute(
    `INSERT INTO inventory_inbound
     (inbound_no, inbound_date, inbound_type, reference_type, reference_id, reference_no, location_id, status, operator, remark, created_by, inspection_id, inspection_no)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      inboundNo,
      inboundDate,
      inboundType,
      mapped.reference_type ?? null,
      mapped.reference_id ?? null,
      mapped.reference_no ?? null,
      warehouseId,
      status,
      operator,
      mapped.remark ?? null,
      owner.created_by,
      mapped.inspection_id || null,
      mapped.inspection_no || null,
    ]
  );
  const materialInfo = await InventoryService.getBatchMaterialInfo(
    items.map((item) => item.material_id),
    connection
  );
  for (const item of items) {
    if (!item.material_id || !item.quantity || item.quantity <= 0)
      throw new BusinessError('物料信息不完整或数量无效', null, 'VALIDATION_ERROR');
    const material = materialInfo.get(item.material_id);
    const unitId = item.unit_id || material.unitId;
    const locationId = item.location_id || warehouseId || material.locationId;
    await connection.execute(
      'INSERT INTO inventory_inbound_items (inbound_id, material_id, quantity, unit_id, location_id, batch_number, remark) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [
        header.insertId,
        item.material_id,
        item.quantity,
        unitId,
        locationId,
        item.batch_number || null,
        item.remark || null,
      ]
    );
  }
  return { id: header.insertId, inboundNo, status };
}

async function createInTransaction(connection, request, input) {
  const mapped = inventoryInboundMap.fromApi(input || {});
  InboundTransactionService.assertGenericInboundSource(mapped);
  const context = buildRequestContext(request, await lockActor(connection, request?.user));
  return writeInbound(connection, context, mapped);
}

async function create(request, input) {
  const payload = InventoryCreateRequestService.normalizePayload('inbound', input);
  return InventoryCreateRequestService.execute(
    {
      request,
      scope: 'inventory.inbound.create',
      payload,
      authorizeReplay: async (connection, result, context) => {
        const mapped = { ...payload, items: payload.items.map((item) => ({ ...item })) };
        await authorize(context, mapped);
        await InboundTransactionService.validateProductionSource(
          connection,
          mapped,
          mapped.items,
          context
        );
        return InventoryCreateRequestService.readReceipt(
          connection,
          context,
          'inventory_inbound',
          result
        );
      },
    },
    (connection, context) => writeInbound(connection, context, payload)
  );
}

module.exports = { createInTransaction, create };
