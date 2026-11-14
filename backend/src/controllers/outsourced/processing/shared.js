const InventoryService = require('../../../services/InventoryService');
const { safeString, safeNumber } = require('../../../utils/typeHelper');
const { roundMoney } = require('../../../utils/money');
const {
  normalizePurchaseDate,
  purchaseQuantity,
} = require('../../../utils/purchase/purchaseValidation');
const {
  OUTSOURCED_PROCESSING_TRANSITIONS,
  OUTSOURCED_RECEIPT_TRANSITIONS,
} = require('../../../constants/statusRegistry');

const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const getProcessingValidationError = ({
  processing_date,
  supplier_id,
  expected_delivery_date,
  materials,
  products,
}) => {
  if (!ISO_DATE_PATTERN.test(String(processing_date || ''))) {
    return '加工日期不能为空且必须为 YYYY-MM-DD 格式';
  }
  if (!Number.isInteger(Number(supplier_id)) || Number(supplier_id) <= 0) {
    return '加工厂不能为空';
  }
  if (!ISO_DATE_PATTERN.test(String(expected_delivery_date || ''))) {
    return '预计交期不能为空且必须为 YYYY-MM-DD 格式';
  }
  try {
    normalizePurchaseDate(processing_date, '加工日期');
    normalizePurchaseDate(expected_delivery_date, '预计交期');
  } catch (error) {
    return error.message;
  }
  if (!Array.isArray(materials) || materials.length === 0) {
    return '至少需要一条发料物料';
  }
  if (!Array.isArray(products) || products.length === 0) {
    return '至少需要一条加工成品';
  }

  const lineChecks = [
    { lines: materials, label: '发料物料', idKey: 'material_id' },
    { lines: products, label: '加工成品', idKey: 'product_id' },
  ];
  for (const { lines, label, idKey } of lineChecks) {
    const ids = new Set();
    for (const [index, line] of lines.entries()) {
      const id = Number(line?.[idKey]);
      const quantity = Number(line?.quantity);
      if (ids.has(id)) return `${label}存在重复物料，请合并为一条明细`;
      ids.add(id);
      if (!Number.isInteger(id) || id <= 0) {
        return `${label}第 ${index + 1} 行缺少有效物料ID`;
      }
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return `${label}第 ${index + 1} 行数量必须大于0`;
      }
    }
  }
  for (const [index, product] of products.entries()) {
    const unitPrice = Number(product?.unit_price);
    if (!Number.isFinite(unitPrice) || unitPrice < 0) {
      return `加工成品第 ${index + 1} 行加工单价不能为负数`;
    }
  }
  return null;
};

const validationError = (message) => {
  const error = new Error(message);
  error.code = 'VALIDATION_ERROR';
  error.statusCode = 400;
  return error;
};

const getValidSupplier = async (connection, supplierId) => {
  const normalizedSupplierId = safeNumber(supplierId);
  if (!Number.isInteger(normalizedSupplierId) || normalizedSupplierId <= 0) return null;
  const [rows] = await connection.execute(
    'SELECT id, name, contact_person, contact_phone FROM suppliers WHERE id = ? AND status = 1 AND deleted_at IS NULL',
    [normalizedSupplierId]
  );
  return rows[0] || null;
};

const normalizeProcessingLines = (lines, type) => {
  const source = Array.isArray(lines) ? lines : [];
  return source.map((line, index) => {
    const idKey = type === 'material' ? 'material_id' : 'product_id';
    const id = safeNumber(line?.[idKey]);
    const quantity = safeNumber(line?.quantity);
    const unitPrice = type === 'product' ? safeNumber(line?.unit_price ?? 0) : 0;
    if (!Number.isInteger(id) || id <= 0) {
      throw validationError(
        `${type === 'material' ? '发料物料' : '加工成品'}第 ${index + 1} 行缺少有效物料ID`
      );
    }
    if (!(quantity > 0)) {
      throw validationError(
        `${type === 'material' ? '发料物料' : '加工成品'}第 ${index + 1} 行数量必须大于0`
      );
    }
    if (type === 'product' && (!Number.isFinite(unitPrice) || unitPrice < 0)) {
      throw validationError(`加工成品第 ${index + 1} 行加工单价不能为负数`);
    }
    return {
      ...line,
      [idKey]: id,
      quantity,
      ...(type === 'product'
        ? {
            unit_price: unitPrice,
            total_price: roundMoney(quantity * unitPrice),
          }
        : {}),
    };
  });
};

const validateProcessingReferences = async (connection, materials, products) => {
  const normalizedMaterials = normalizeProcessingLines(materials, 'material');
  const normalizedProducts = normalizeProcessingLines(products, 'product');
  const ids = [
    ...new Set(
      [...normalizedMaterials, ...normalizedProducts].map((line) =>
        Number(line.material_id ?? line.product_id)
      )
    ),
  ];
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await connection.execute(
    `SELECT m.id, m.code, m.name, m.specs, m.unit_id, u.name AS unit_name
       FROM materials m
       LEFT JOIN units u ON u.id = m.unit_id
      WHERE m.id IN (${placeholders}) AND m.status = 1`,
    ids
  );
  const materialById = new Map(rows.map((row) => [Number(row.id), row]));
  const canonicalize = (line, type) => {
    const id = Number(line.material_id ?? line.product_id);
    const master = materialById.get(id);
    if (!master) {
      throw validationError(
        `${type === 'material' ? '发料物料' : '加工成品'}“${line.material_code || line.product_code || '所选物料'}”不存在或已停用`
      );
    }
    const base = {
      ...line,
      unit: safeString(line.unit || master.unit_name),
      ...(type === 'material'
        ? {
            material_id: id,
            material_code: safeString(master.code),
            material_name: safeString(master.name),
            specification: safeString(line.specification || master.specs),
            unit_id: safeNumber(line.unit_id ?? master.unit_id),
          }
        : {
            product_id: id,
            product_code: safeString(master.code),
            product_name: safeString(master.name),
            specification: safeString(line.specification || master.specs),
            unit_id: safeNumber(line.unit_id ?? master.unit_id),
          }),
    };
    return base;
  };

  return {
    materials: normalizedMaterials.map((line) => canonicalize(line, 'material')),
    products: normalizedProducts.map((line) => canonicalize(line, 'product')),
  };
};

// 状态常量
const STATUS = {
  PROCESSING: {
    PENDING: 'pending',
    CONFIRMED: 'confirmed',
    IN_PROGRESS: 'in_progress',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
  },
  RECEIPT: {
    PENDING: 'pending',
    ARRIVED: 'arrived',
    CONFIRMED: 'confirmed',
    COMPLETED: 'completed',
    CANCELLED: 'cancelled',
  },
};

// 加工单状态转换规则
const toTransitionSets = (transitions) =>
  Object.fromEntries(Object.entries(transitions).map(([status, next]) => [status, new Set(next)]));

const PROCESSING_STATUS_TRANSITIONS = toTransitionSets(OUTSOURCED_PROCESSING_TRANSITIONS);

// 入库单独立状态转换规则（入库单业务流程与加工单不同）
const RECEIPT_STATUS_TRANSITIONS = toTransitionSets(OUTSOURCED_RECEIPT_TRANSITIONS);

const classifyStatusUpdateError = (error, fallbackMessage) => {
  const message = String(error?.message || fallbackMessage);
  const explicitStatusCode = Number(error?.statusCode);
  const explicitErrorCode = String(error?.code || '');

  // 业务校验错误（包括到货/检验前置条件）必须按 4xx 返回，
  // 否则前端会把“尚未完成检验”等可操作提示误显示成服务器故障。
  if (
    (Number.isInteger(explicitStatusCode) &&
      explicitStatusCode >= 400 &&
      explicitStatusCode < 500) ||
    explicitErrorCode === 'VALIDATION_ERROR'
  ) {
    return {
      message,
      errorCode: explicitErrorCode || 'VALIDATION_ERROR',
      statusCode: Number.isInteger(explicitStatusCode) ? explicitStatusCode : 400,
    };
  }

  // InventoryService marks shortages explicitly; keep the message fallback for
  // legacy/wrapped errors so stock issues are never exposed as a generic 500.
  const insufficientStock =
    explicitErrorCode === 'INSUFFICIENT_STOCK' || /库存不足|FIFO批次库存不足/.test(message);
  const businessFailure =
    insufficientStock ||
    /缺少有效成本|找不到外委发料台账|未找到单据|无法安全回退|分录生成失败|数量必须大于0|没有明细|没有有效物料|不存在|不能|未配置默认仓库|仓库不存在|仓库ID/.test(
      message
    );

  return {
    message: businessFailure ? message : fallbackMessage,
    errorCode: insufficientStock
      ? 'INSUFFICIENT_STOCK'
      : businessFailure
        ? 'VALIDATION_ERROR'
        : 'SERVER_ERROR',
    statusCode: businessFailure ? 400 : 500,
  };
};

const normalizeReceiptItems = (items) =>
  (Array.isArray(items) ? items : []).map((item) => ({
    product_id: safeNumber(item.product_id),
    product_code: safeString(item.product_code),
    product_name: safeString(item.product_name),
    specification: safeString(item.specification),
    unit: safeString(item.unit),
    unit_id: safeNumber(item.unit_id),
    expected_quantity: purchaseQuantity(
      item.expected_quantity ?? item.actual_quantity ?? 0,
      '应收数量',
      { allowZero: true }
    ),
    actual_quantity: purchaseQuantity(item.actual_quantity ?? 0, '实收数量', { allowZero: true }),
    unit_price: safeNumber(item.unit_price || 0),
  }));

const validateReceiptItems = async (
  connection,
  processingId,
  items,
  excludedReceiptId = null,
  { allowZeroQuantities = false } = {}
) => {
  const normalizedItems = normalizeReceiptItems(items);
  if (normalizedItems.length === 0) {
    throw new Error('委外入库单必须包含至少一项成品');
  }

  const [productRows] = await connection.execute(
    `SELECT opp.product_id, opp.product_code, opp.product_name,
            COALESCE(NULLIF(opp.specification, ''), m.specs, '') AS specification,
            opp.unit, opp.unit_id, opp.quantity, opp.unit_price
       FROM outsourced_processing_products opp
       LEFT JOIN materials m ON m.id = opp.product_id
      WHERE opp.processing_id = ?`,
    [processingId]
  );
  const productById = new Map(productRows.map((row) => [Number(row.product_id), row]));
  const receivedParams = [processingId];
  let excludedReceiptSql = '';
  if (excludedReceiptId) {
    excludedReceiptSql = ' AND opr.id <> ?';
    receivedParams.push(excludedReceiptId);
  }
  const [receivedRows] = await connection.execute(
    `SELECT opri.product_id,
            COALESCE(SUM(opri.actual_quantity), 0) AS received_quantity
       FROM outsourced_processing_receipt_items opri
       INNER JOIN outsourced_processing_receipts opr
         ON opr.id = opri.receipt_id
      WHERE opr.processing_id = ?
        AND opr.status <> 'cancelled'
        ${excludedReceiptSql}
      GROUP BY opri.product_id`,
    receivedParams
  );
  const receivedByProductId = new Map(
    receivedRows.map((row) => [Number(row.product_id), Number(row.received_quantity || 0)])
  );
  const requestedByProductId = new Map();

  const validatedItems = [];
  for (const item of normalizedItems) {
    const product = productById.get(Number(item.product_id));
    if (!product) {
      throw new Error(`成品“${item.product_code || '所选成品'}”不属于当前委外加工单`);
    }
    if (!allowZeroQuantities && !(item.actual_quantity > 0)) {
      throw new Error(`成品 ${product.product_name || product.product_code} 实收数量必须大于0`);
    }

    const productId = Number(item.product_id);
    if (requestedByProductId.has(productId)) throw validationError('同一成品只能填写一条收货明细');
    if (item.actual_quantity > item.expected_quantity)
      throw validationError('实收数量不能超过应收数量');
    requestedByProductId.set(
      productId,
      (requestedByProductId.get(productId) || 0) +
        Math.max(item.actual_quantity, item.expected_quantity)
    );
    validatedItems.push({
      ...item,
      product_code: safeString(product.product_code),
      product_name: safeString(product.product_name),
      specification: safeString(product.specification),
      unit: safeString(product.unit),
      unit_id: safeNumber(product.unit_id),
      unit_price: safeNumber(product.unit_price || 0),
    });
  }

  for (const [productId, requestedQuantity] of requestedByProductId.entries()) {
    const product = productById.get(productId);
    const orderedQuantity = Number(product.quantity || 0);
    const receivedQuantity = receivedByProductId.get(productId) || 0;
    const remainingQuantity = Math.max(orderedQuantity - receivedQuantity, 0);
    if (requestedQuantity > remainingQuantity + 0.000001) {
      throw new Error(
        `成品 ${product.product_name || product.product_code} 实收数量 ${requestedQuantity} 超过剩余应收数量 ${remainingQuantity}`
      );
    }
  }

  return validatedItems;
};

const getIncompleteReceiptProductCount = async (connection, processingId) => {
  const [rows] = await connection.execute(
    `SELECT COUNT(*) AS incomplete_count
       FROM (
         SELECT opp.product_id,
                SUM(opp.quantity) AS ordered_quantity,
                COALESCE(received.received_quantity, 0) AS received_quantity
           FROM outsourced_processing_products opp
           LEFT JOIN (
             SELECT opri.product_id,
                    SUM(opri.actual_quantity) AS received_quantity
               FROM outsourced_processing_receipt_items opri
               INNER JOIN outsourced_processing_receipts opr
                 ON opr.id = opri.receipt_id
              WHERE opr.processing_id = ?
                AND opr.status = 'completed'
              GROUP BY opri.product_id
           ) received
             ON received.product_id = opp.product_id
          WHERE opp.processing_id = ?
          GROUP BY opp.product_id, received.received_quantity
         HAVING COALESCE(received.received_quantity, 0) + 0.000001 < SUM(opp.quantity)
       ) incomplete_products`,
    [processingId, processingId]
  );

  return Number(rows[0]?.incomplete_count || 0);
};

/**
 * Resolve the warehouse context from material master data.
 * The document header warehouse is only a legacy display field; inventory
 * postings must use the location configured on each material.
 */
const getMaterialWarehouseContext = async (connection, materialIds) => {
  const normalizedMaterialIds = [
    ...new Set(
      (Array.isArray(materialIds) ? materialIds : [])
        .map((id) => safeNumber(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];

  if (normalizedMaterialIds.length === 0) {
    throw validationError('委外单没有有效物料，无法确定默认仓库');
  }

  const materialInfoById = await InventoryService.getBatchMaterialInfo(
    normalizedMaterialIds,
    connection
  );
  const locationIds = [
    ...new Set(normalizedMaterialIds.map((id) => safeNumber(materialInfoById.get(id)?.locationId))),
  ].filter((id) => Number.isInteger(id) && id > 0);
  if (locationIds.length === 0) {
    throw validationError('委外单物料未配置默认仓库，请先在物料编码管理中设置仓库');
  }
  const placeholders = locationIds.map(() => '?').join(',');
  const [warehouseRows] = await connection.execute(
    `SELECT id, name
       FROM locations
      WHERE id IN (${placeholders})
        AND deleted_at IS NULL
        AND (status = 1 OR status = 'active')`,
    locationIds
  );
  const warehouseById = new Map(warehouseRows.map((row) => [Number(row.id), row]));

  for (const materialId of normalizedMaterialIds) {
    const materialInfo = materialInfoById.get(materialId);
    const locationId = safeNumber(materialInfo?.locationId);
    if (!warehouseById.has(locationId)) {
      throw validationError(
        `物料 ${materialInfo?.code || '所选物料'} 的默认仓库不存在或已停用，请先在物料编码管理中修正仓库设置`
      );
    }
  }

  const warehouseNames = [
    ...new Set(
      locationIds
        .map((locationId) => safeString(warehouseById.get(locationId)?.name))
        .filter(Boolean)
    ),
  ];
  return {
    materialInfoById,
    warehouseById,
    primaryLocationId: locationIds[0],
    headerWarehouseName: warehouseNames.length === 1 ? warehouseNames[0] : '按物料默认仓库（多仓）',
  };
};

const INCOMING_TERMINAL_STATUSES = new Set(['passed', 'failed', 'partial', 'completed']);

const resolveInspectionQualifiedQuantity = (inspection) => {
  const rawExplicit = inspection?.qualified_quantity;
  // MySQL NULL 经过 Number(null) 会变成 0，不能把“未填合格数”误判为
  // 已明确判定为 0；对历史 passed/completed 检验单应回退到检验数量。
  if (rawExplicit !== null && rawExplicit !== undefined && rawExplicit !== '') {
    const explicit = Number(rawExplicit);
    if (Number.isFinite(explicit)) return Math.max(explicit, 0);
  }
  if (['passed', 'completed'].includes(String(inspection.status))) {
    return Math.max(Number(inspection.quantity || 0), 0);
  }
  return 0;
};

/**
 * Resolve the quantities that are allowed to be posted into stock.
 * New arrival documents must have complete incoming inspections; legacy pending
 * documents with an already-filled actual_quantity keep the historical direct
 * confirmation path for backward compatibility.
 */
const resolveReceiptItemsForPosting = async (connection, receipt, receiptItems, currentStatus) => {
  const requiresInspection =
    currentStatus === STATUS.RECEIPT.ARRIVED ||
    // 只要仍有未到货数量，就不能沿用历史“直接入库”兼容路径。
    // 这样可避免手工单据填写部分实收数量后绕过到货/IQC。
    receiptItems.some(
      (item) => Number(item.actual_quantity || 0) + 0.000001 < Number(item.expected_quantity || 0)
    );

  if (!requiresInspection) return receiptItems;

  const [inspectionRows] = await connection.execute(
    `SELECT id, inspection_no, source_type, reference_id, reference_no,
            material_id, product_id, batch_no, quantity, qualified_quantity,
            unqualified_quantity, status
       FROM quality_inspections
      WHERE inspection_type = 'incoming'
        AND source_type = 'outsourced_receipt'
        AND reference_id = ?
        AND reference_no = ?
        AND deleted_at IS NULL
      ORDER BY id ASC
      FOR UPDATE`,
    [receipt.id, receipt.receipt_no]
  );

  if (inspectionRows.length === 0) {
    throw validationError('请先执行到货并生成来料检验单，完成检验后才能确认入库');
  }

  const unfinished = inspectionRows.filter(
    (inspection) => !INCOMING_TERMINAL_STATUSES.has(String(inspection.status))
  );
  if (unfinished.length > 0) {
    throw validationError(`存在 ${unfinished.length} 张未完成的来料检验单，请完成检验后再确认入库`);
  }

  const inspectedByProduct = new Map();
  const qualifiedByProduct = new Map();
  for (const inspection of inspectionRows) {
    const productId = Number(inspection.material_id || inspection.product_id || 0);
    if (!productId) continue;
    const quantity = Math.max(Number(inspection.quantity || 0), 0);
    inspectedByProduct.set(productId, (inspectedByProduct.get(productId) || 0) + quantity);
    qualifiedByProduct.set(
      productId,
      (qualifiedByProduct.get(productId) || 0) + resolveInspectionQualifiedQuantity(inspection)
    );
  }

  const itemsForPosting = [];
  for (const item of receiptItems) {
    const productId = Number(item.product_id);
    const arrivedQuantity = Math.max(Number(item.arrived_quantity ?? item.actual_quantity ?? 0), 0);
    const inspectedQuantity = inspectedByProduct.get(productId) || 0;
    if (Math.abs(inspectedQuantity - arrivedQuantity) > 0.0001) {
      throw validationError(
        `成品 ${item.product_name || item.product_code} 的检验数量 ${inspectedQuantity} 与到货数量 ${arrivedQuantity} 不一致`
      );
    }
    const qualifiedQuantity = Math.min(
      Math.max(qualifiedByProduct.get(productId) || 0, 0),
      arrivedQuantity
    );
    if (qualifiedQuantity > 0) {
      itemsForPosting.push({
        ...item,
        arrived_quantity: arrivedQuantity,
        actual_quantity: qualifiedQuantity,
      });
    }
  }

  if (itemsForPosting.length === 0) {
    throw validationError('来料检验没有合格数量，不能确认入库');
  }

  return itemsForPosting;
};

module.exports = {
  ISO_DATE_PATTERN,
  getProcessingValidationError,
  validationError,
  getValidSupplier,
  normalizeProcessingLines,
  validateProcessingReferences,
  STATUS,
  toTransitionSets,
  PROCESSING_STATUS_TRANSITIONS,
  RECEIPT_STATUS_TRANSITIONS,
  classifyStatusUpdateError,
  normalizeReceiptItems,
  validateReceiptItems,
  getIncompleteReceiptProductCount,
  getMaterialWarehouseContext,
  INCOMING_TERMINAL_STATUSES,
  resolveInspectionQualifiedQuantity,
  resolveReceiptItemsForPosting,
};
