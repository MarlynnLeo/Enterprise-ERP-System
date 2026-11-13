const { pool } = require('../../config/db');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { findMaterial } = require('./AIMaterialResolver');
const { operationError } = require('../../utils/operationIdentity');
const { parseBomQuantity } = require('../../utils/bomQuantity');
const { normalizeId } = require('../../utils/safeParseId');
const Decimal = require('decimal.js');
const { loadWriteDependencies } = require('./AIMutationBomDependencies');
const { resolveMaterialCreation } = require('./AIMaterialCreationResolver');
const { normalizeMaterialType, materialTypeLabel } = require('./AIMaterialCreationPolicy');
const {
  resolveCloneReference,
  deriveCloneAdjustments,
  loadCloneWireLengthContext,
} = require('./AIMaterialCloneResolver');
const { buildCloneSpecificationReview } = require('./aiMaterialModelFeatures');
const {
  captureBomDraftInheritance,
  getBomDraftInheritanceSnapshot,
} = require('../../utils/bomDraftInheritance');
const { buildBomDependencyReview } = require('../../utils/bomDependencyReview');

const materialView = (material) => ({
  id: material.id,
  code: material.code,
  name: material.name,
  specs: material.specs || '',
  unit: material.unit_name || '',
});
const lineView = (line) => ({
  id: line.id,
  materialId: line.material_id,
  materialCode: line.material_code,
  materialName: line.material_name,
  specs: line.material_specs || '',
  quantity: Number(line.quantity),
  baseQuantity: Number(line.base_quantity || 1),
  unit: line.unit_name || '',
  parentId: Number(line.parent_id || 0),
  level: Number(line.level || 1),
  hasSubBom: Number(line.has_sub_bom || 0),
  refBomId: normalizeId(line.ref_bom_id),
});

function invalid(message, code = 'VALIDATION_ERROR', extra = {}) {
  const error = operationError(message, 400, code);
  error.extra = extra;
  throw error;
}

async function requireMaterial(keyword, connection = pool, lock = false) {
  const found = await findMaterial(keyword, { strict: true, connection });
  if (!found.success) invalid(found.message, found.code, { candidates: found.candidates });
  const [rows] = await connection.query(
    `SELECT m.*, u.name AS unit_name FROM materials m
     LEFT JOIN units u ON m.unit_id = u.id
     WHERE m.id = ? AND m.status = 1 AND m.deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    [found.material.id]
  );
  if (!rows.length) invalid('物料不存在或已停用');
  return rows[0];
}

async function resolveProductWithBom(keyword, connection = pool, lock = false, bomId) {
  const pinnedId = bomId === undefined ? undefined : normalizeId(bomId);
  if (bomId !== undefined && pinnedId === null) invalid('请提供有效的BOM编号');
  const product = await requireMaterial(keyword, connection, lock);
  const [boms] = await connection.query(
    pinnedId === undefined
      ? `SELECT * FROM bom_masters WHERE product_id = ? AND status = 1 AND deleted_at IS NULL
         ORDER BY id DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`
      : `SELECT * FROM bom_masters WHERE id = ? AND product_id = ? AND status = 1 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
    pinnedId === undefined ? [product.id] : [pinnedId, product.id]
  );
  if (!boms.length && pinnedId !== undefined)
    invalid('指定的BOM不存在、已停用或不属于该成品', 'BOM_TARGET_NOT_FOUND');
  if (!boms.length) invalid(`成品【${product.code}】未维护启用状态的BOM`);
  return { product, bom: boms[0], bomId: boms[0].id };
}

function findBomDetailItem(details, keyword) {
  const value = String(keyword || '')
    .trim()
    .toLowerCase();
  if (!value) invalid('请提供子物料编码或名称');
  const fields = (line) => [line.material_code, line.material_name, line.material_specs];
  const exact = details.filter((line) =>
    fields(line).some(
      (field) =>
        String(field || '')
          .trim()
          .toLowerCase() === value
    )
  );
  const matches = exact.length
    ? exact
    : details.filter((line) =>
        fields(line).some((field) =>
          String(field || '')
            .toLowerCase()
            .includes(value)
        )
      );
  if (!matches.length) invalid(`BOM中未找到匹配【${keyword}】的子物料`);
  if (matches.length > 1)
    invalid(`BOM中【${keyword}】匹配多项，请指定唯一子物料编码`, 'AMBIGUOUS_BOM_MATERIAL', {
      candidates: matches.slice(0, 8).map(lineView),
    });
  return matches[0];
}

async function fetchBomDetails(bomId, connection = pool, lock = false) {
  const [items] = await connection.query(
    `SELECT bd.*, m.code AS material_code, m.name AS material_name, m.specs AS material_specs,
            m.status AS material_status, m.deleted_at AS material_deleted_at,
            u.name AS unit_name, u.status AS unit_status, u.deleted_at AS unit_deleted_at
     FROM bom_details bd LEFT JOIN materials m ON bd.material_id = m.id
     LEFT JOIN units u ON bd.unit_id = u.id
     WHERE bd.bom_id = ? ORDER BY bd.level, bd.id${lock ? ' FOR UPDATE' : ''}`,
    [bomId]
  );
  return items;
}

function withoutDetailTree(details, target) {
  const removed = new Set([Number(target.id)]);
  for (let previous = 0; previous !== removed.size; ) {
    previous = removed.size;
    for (const line of details) {
      if (removed.has(Number(line.parent_id))) removed.add(Number(line.id));
    }
  }
  return details.filter((line) => !removed.has(Number(line.id)));
}

// Preview and the locked writer use this same transformation so a multi-part
// replacement is planned and committed as one BOM change.
function replaceBomDetails(details, args, material) {
  const keywords = args.oldMaterialKeywords ?? [args.oldMaterialKeyword];
  if (
    !Array.isArray(keywords) ||
    keywords.length < 1 ||
    keywords.length > 20 ||
    keywords.some((keyword) => typeof keyword !== 'string' || !keyword.trim())
  )
    invalid('请提供 1 至 20 项原子物料编码或名称');
  const originals = [
    ...new Map(
      keywords.flatMap((keyword) => {
        if (args.allOccurrences === true) {
          const code = keyword.trim().toLowerCase();
          const matches = details.filter(
            (line) =>
              String(line.material_code || '')
                .trim()
                .toLowerCase() === code
          );
          if (!matches.length)
            invalid(
              '替换全部位置时，请使用BOM中的准确子物料编码',
              'EXACT_BOM_MATERIAL_CODE_REQUIRED'
            );
          return matches.map((line) => [Number(line.id), line]);
        }
        const line = findBomDetailItem(details, keyword);
        return [[Number(line.id), line]];
      })
    ).values(),
  ];
  const originalIds = new Set(originals.map((line) => Number(line.id)));
  const byId = new Map(details.map((line) => [Number(line.id), line]));
  const removedIds = new Set();
  const replacements = new Map();
  const oldMaterials = [];
  for (const old of originals) {
    const base = Number(old.base_quantity ?? 1);
    const oldQuantity = parseBomQuantity(old.quantity, { allowZero: true });
    if (oldQuantity === null || !Number.isFinite(base) || base <= 0)
      invalid('原BOM子物料的用量或基数无效，不能据此替换');
    if (Number(old.unit_id) !== Number(material.unit_id) && args.quantity === undefined)
      invalid('替换物料的计量单位不同，请明确新的单台用量');
    const quantity =
      args.quantity === undefined ? new Decimal(oldQuantity).div(base) : new Decimal(args.quantity);
    if (!quantity.isFinite() || quantity.isNegative()) invalid('替换物料用量无效');
    const rawQuantity = quantity.times(base).toNumber();
    if (parseBomQuantity(rawQuantity, { allowZero: oldQuantity === 0 }) === null)
      invalid('替换后的BOM用量超出有效范围');
    oldMaterials.push({
      ...lineView(old),
      code: old.material_code,
      name: old.material_name,
      quantity: new Decimal(oldQuantity).div(base).toNumber(),
      replacementQuantity: quantity.toNumber(),
    });
    if (Number(old.material_id) !== Number(material.id)) {
      const retainedIds = new Set(withoutDetailTree(details, old).map((line) => Number(line.id)));
      for (const line of details) {
        const id = Number(line.id);
        if (!retainedIds.has(id) && id !== Number(old.id)) {
          if (originalIds.has(id))
            invalid('不能同时替换互为父子级的BOM明细', 'INCOMPATIBLE_BOM_REPLACEMENT');
          removedIds.add(id);
        }
      }
    }
    replacements.set(Number(old.id), {
      ...old,
      material_id: material.id,
      material_code: material.code,
      material_name: material.name,
      material_specs: material.specs || '',
      unit_id: material.unit_id,
      unit_name: material.unit_name || '',
      quantity: rawQuantity,
    });
  }
  let next = details
    .filter((line) => !removedIds.has(Number(line.id)))
    .map((line) => replacements.get(Number(line.id)) || { ...line });
  const groups = new Map();
  for (const line of next) {
    if (Number(line.material_id) !== Number(material.id)) continue;
    // Distinct engineering positions, notes and critical-part flags remain
    // distinct rows. A shared material alone is never a reason to erase them.
    const key = JSON.stringify([
      Number(line.parent_id || 0),
      Number(line.level || 1),
      String(line.position ?? '').trim(),
      String(line.remark ?? ''),
      Number(line.is_critical ?? line.isCritical ?? 0) === 1 ? 1 : 0,
    ]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(line);
  }
  let mergedCount = 0;
  let finalQuantity = new Decimal(0);
  const replacementGroups = [];
  const mergedIds = new Set();
  for (const lines of groups.values()) {
    if (!lines.some((line) => originalIds.has(Number(line.id)))) continue;
    if (lines.some((line) => Number(line.unit_id) !== Number(material.unit_id)))
      invalid('同一位置的目标物料单位不同，不能自动合并', 'INCOMPATIBLE_BOM_REPLACEMENT');
    if (
      lines.length > 1 &&
      lines.some((line) => {
        const original = byId.get(Number(line.id));
        return (
          Number(original?.has_sub_bom) ||
          original?.ref_bom_id ||
          details.some((child) => Number(child.parent_id) === Number(line.id))
        );
      })
    )
      invalid('同一位置的替换明细包含子级或子BOM，不能自动合并', 'INCOMPATIBLE_BOM_REPLACEMENT');
    const carrier = lines.find((line) => !originalIds.has(Number(line.id))) || lines[0];
    const base = Number(carrier.base_quantity ?? 1);
    let total = new Decimal(0);
    for (const line of lines) {
      const quantity = parseBomQuantity(line.quantity, { allowZero: true });
      const lineBase = Number(line.base_quantity ?? 1);
      if (quantity === null || !Number.isFinite(lineBase) || lineBase <= 0)
        invalid('目标BOM子物料的用量或基数无效，不能自动合并');
      total = total.plus(new Decimal(quantity).div(lineBase));
      if (Number(line.id) !== Number(carrier.id)) mergedIds.add(Number(line.id));
    }
    carrier.quantity = total.times(base).toNumber();
    if (parseBomQuantity(carrier.quantity, { allowZero: true }) === null)
      invalid('合并后的BOM用量超出有效范围');
    mergedCount += lines.length - 1;
    finalQuantity = finalQuantity.plus(total);
    replacementGroups.push({
      parentId: Number(carrier.parent_id || 0),
      level: Number(carrier.level || 1),
      position: carrier.position || '',
      remark: carrier.remark || '',
      isCritical: Number(carrier.is_critical ?? carrier.isCritical ?? 0) === 1,
      baseQuantity: base,
      quantity: total.toNumber(),
      unit: material.unit_name || '',
      mergedCount: lines.length - 1,
    });
  }
  next = next.filter((line) => !mergedIds.has(Number(line.id)));
  return {
    details: next,
    receipt: {
      ...(oldMaterials.length === 1 ? { oldMaterial: oldMaterials[0] } : {}),
      oldMaterials,
      newMaterial: { ...materialView(material), quantity: finalQuantity.toNumber() },
      finalQuantity: finalQuantity.toNumber(),
      replacementGroups,
      replacedCount: oldMaterials.length,
      removedCount: removedIds.size,
      mergedCount,
      actionMode: mergedCount ? 'merged' : 'replaced',
    },
  };
}

// Read every referenced structure using the same transaction as confirmation.
// Never use the shared expansion cache to choose a component for a write.
async function findReferenceComponent(
  productKeyword,
  materialKeyword,
  connection = pool,
  lock = false
) {
  const root = await resolveProductWithBom(productKeyword, connection, lock);
  const structures = [];
  const components = new Map();
  const walk = async (bom, path = []) => {
    if (path.length >= 20 || path.includes(Number(bom.product_id)))
      invalid('参考BOM存在循环或层级过深');
    const details = await fetchBomDetails(bom.id, connection, lock);
    structures.push({ bom, details });
    const ids = new Set(details.map((line) => Number(line.id)));
    const visit = async (line) => {
      components.set(Number(line.material_id), line);
      if (Number(line.has_sub_bom)) {
        const [boms] = await connection.query(
          line.ref_bom_id
            ? `SELECT * FROM bom_masters WHERE id = ? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`
            : `SELECT * FROM bom_masters WHERE product_id = ? AND approved_by IS NOT NULL
               AND deleted_at IS NULL ORDER BY approved_at DESC, id DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
          [line.ref_bom_id || line.material_id]
        );
        if (!boms.length) invalid('参考子BOM不存在，不能据此替换物料');
        await walk(boms[0], [...path, Number(bom.product_id)]);
      }
      for (const child of details.filter((item) => Number(item.parent_id) === Number(line.id))) {
        await visit(child);
      }
    };
    for (const line of details.filter((item) => !ids.has(Number(item.parent_id))))
      await visit(line);
  };
  await walk(root.bom);
  const selected = findBomDetailItem([...components.values()], materialKeyword);
  return {
    product: root.product,
    material: await requireMaterial(selected.material_code, connection, lock),
    structures,
  };
}

async function resolveTargets(tool, input, context, { lock = false } = {}) {
  const connection = context.connection || pool;
  const args = { ...input };
  const snapshot = {};
  let data;
  let message;
  let targetTable;
  let targetId;
  let targetRoute;
  let targetName;
  let subBomMap;
  let materialDefinition;
  let cloneReference;
  const material = async (field) => {
    const row = await requireMaterial(args[field], connection, lock);
    args[field] = row.code;
    snapshot[field] = row;
    return row;
  };
  const validateNewMaterial = async (name, specs, code, unitName) => {
    const [duplicates] = await connection.query(
      `SELECT id, code, name, specs FROM materials WHERE name = ? AND COALESCE(specs, '') = ?
       AND deleted_at IS NULL ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
      [name, specs]
    );
    if (duplicates.length)
      invalid(`同名同规格物料【${duplicates[0].code}】已存在`, 'MATERIAL_ALREADY_EXISTS', {
        candidates: duplicates.map(materialView),
      });
    snapshot.duplicates = duplicates;
    if (code) {
      const [codes] = await connection.query(
        `SELECT id FROM materials WHERE code = ?${lock ? ' FOR UPDATE' : ''}`,
        [code]
      );
      if (codes.length) invalid('目标物料编码已存在');
      snapshot.codes = codes;
    }
    if (unitName) {
      const [units] = await connection.query(
        `SELECT * FROM units WHERE name = ? AND status = 1 AND deleted_at IS NULL
         ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
        [unitName]
      );
      if (units.length !== 1) invalid('计量单位不存在、已停用或不唯一，请维护单位档案');
      snapshot.unit = units[0];
      return units[0];
    }
    return null;
  };

  if (tool === 'create_material') {
    const creation = await resolveMaterialCreation(args, connection, { lock, context });
    for (const key of Object.keys(args)) delete args[key];
    Object.assign(args, creation.args);
    Object.assign(snapshot, creation.snapshot);
    data = creation.data;
    materialDefinition = creation.materialDefinition;
    message = `待确认：创建物料【${args.name} · ${args.specs}】`;
    targetTable = 'materials';
    targetRoute = '/basedata/materials';
    targetName = '物料管理';
  } else if (tool === 'create_purchase_requisition') {
    const selected = await material('materialKeyword');
    // Reuse the same precision and unit validation as the normal purchase entry.
    const { normalizeRequisitionMaterials } = require('../../utils/purchase/purchaseValidation');
    await normalizeRequisitionMaterials(connection, [
      { material_id: selected.id, quantity: args.quantity },
    ]);
    const salesSource = args.remarks?.match(/由销售订单\s*(\d+)\s*自动生成/);
    if (salesSource) {
      const id = Number(salesSource[1]);
      if (
        !(await ScopeGuard.assertAccess(connection, context, 'sales_order', id, {
          accessMode: 'read',
        }))
      ) {
        throw operationError('无权为该销售订单创建采购申请', 403, 'FORBIDDEN');
      }
      const [orders] = await connection.query(
        `SELECT * FROM sales_orders WHERE id = ? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
        [id]
      );
      if (!orders.length) invalid('销售订单不存在');
      snapshot.salesOrder = orders[0];
    }
    data = {
      material: materialView(selected),
      quantity: args.quantity,
      remarks: args.remarks || 'AI助手申请采购',
      status: 'draft',
    };
    message = `待确认：为【${selected.code} · ${selected.name}】创建 ${args.quantity} ${selected.unit_name || ''} 的采购申请草稿`;
    targetTable = 'purchase_requisitions';
    targetRoute = '/purchase/requisitions';
    targetName = '采购申请';
  } else if (tool === 'delete_purchase_requisition') {
    const [rows] = await connection.query(
      `SELECT * FROM purchase_requisitions WHERE requisition_number = ? AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
      [args.requisitionNumber]
    );
    if (rows.length !== 1) throw operationError('采购申请不存在', 404, 'NOT_FOUND');
    const requisition = rows[0];
    if (
      !(await ScopeGuard.assertAccess(connection, context, 'purchase_requisition', requisition.id))
    ) {
      throw operationError('无权删除该采购申请', 403, 'FORBIDDEN');
    }
    if (requisition.status !== 'draft') invalid('只能删除草稿状态的采购申请');
    const [orders] = await connection.query(
      `SELECT id FROM purchase_orders WHERE requisition_id = ? AND deleted_at IS NULL
       AND (status IS NULL OR status <> 'cancelled') ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
      [requisition.id]
    );
    if (orders.length) invalid('采购申请已关联采购订单，不能删除');
    const [items] = await connection.query(
      `SELECT * FROM purchase_requisition_items WHERE requisition_id = ? ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
      [requisition.id]
    );
    snapshot.requisition = requisition;
    snapshot.items = items;
    snapshot.orders = orders;
    data = {
      requisitionId: requisition.id,
      requisitionNumber: requisition.requisition_number,
      status: requisition.status,
      remarks: requisition.remarks || '',
      items: items.map((item) => ({
        materialId: item.material_id,
        materialCode: item.material_code,
        materialName: item.material_name,
        quantity: Number(item.quantity),
        unit: item.unit,
      })),
    };
    message = `待确认：删除采购申请草稿【${requisition.requisition_number}】`;
    targetTable = 'purchase_requisitions';
    targetId = requisition.id;
    targetRoute = '/purchase/requisitions';
    targetName = '采购申请';
  } else {
    const clone = tool === 'clone_material_and_bom';
    const field = clone ? 'sourceProductKeyword' : 'productKeyword';
    cloneReference = clone ? await resolveCloneReference(args, context, { lock }) : undefined;
    if (cloneReference) Object.assign(args, cloneReference.args);
    const base = cloneReference
      ? { product: cloneReference.source, bom: cloneReference.bom, bomId: cloneReference.bomId }
      : await resolveProductWithBom(args[field], connection, lock, args.bomId);
    args[field] = base.product.code;
    const details = await fetchBomDetails(base.bomId, connection, lock);
    const zeroQuantityDetailIds = new Set(
      details
        .filter((line) => parseBomQuantity(line.quantity, { allowZero: true }) === 0)
        .map((line) => Number(line.id))
    );
    let writeDetails = details.map((line) => ({ ...line }));
    snapshot.product = base.product;
    snapshot.bom = base.bom;
    snapshot.details = details;
    if (clone && base.bom.approved_by != null) {
      cloneReference.draftInheritance = await captureBomDraftInheritance(base.bomId, connection, {
        lock,
      });
      snapshot.bomDraftInheritance = getBomDraftInheritanceSnapshot(
        cloneReference.draftInheritance
      );
    }
    targetTable = 'bom_masters';
    targetId = base.bomId;
    targetRoute = '/basedata/boms';
    targetName = 'BOM管理';
    const baseData = {
      product: materialView(base.product),
      bomId: base.bomId,
      version: base.bom.version,
      status: 'draft',
      approvalStatus: 'unapproved',
      draftDerived: base.bom.approved_by != null,
    };
    if (clone) {
      await validateNewMaterial(args.newName || base.product.name, args.newSpecs, args.newCode);
      const requestedType = normalizeMaterialType(args.materialType);
      const referenceType = normalizeMaterialType(base.product.material_type);
      const resolvesReferenceDefinition = Boolean(
        args.categoryKeyword || args.managerKeyword ||
        (requestedType && requestedType !== referenceType) ||
        args.materialSourceType || args.materialSource
      );
      if (
        resolvesReferenceDefinition || args.unitName !== undefined || args.safetyStock !== undefined
      ) {
        const creation = await resolveMaterialCreation(
          {
            specs: args.newSpecs,
            name: args.newName || base.product.name,
            referenceMaterialKeyword: base.product.code,
            ...(args.newCode ? { code: args.newCode } : {}),
            ...Object.fromEntries(
              ['materialType', 'categoryKeyword', 'managerKeyword', 'materialSourceType', 'materialSource', 'unitName', 'safetyStock']
                .filter((key) => args[key] !== undefined)
                .map((key) => [key, args[key]])
            ),
          },
          connection,
          { lock, context: { ...context, materialCreationMode: 'clone' } }
        );
        materialDefinition = creation.materialDefinition;
        // A unit/stock override is not a request to move the clone into a new
        // code namespace, including historical codes outside their folder's prefix.
        if (!resolvesReferenceDefinition) delete materialDefinition.codePrefix;
        snapshot.materialCreation = creation.snapshot;
        if (creation.args.categoryKeyword) args.categoryKeyword = creation.args.categoryKeyword;
        if (creation.args.managerKeyword) args.managerKeyword = creation.args.managerKeyword;
        if (args.unitName !== undefined) args.unitName = creation.args.unitName;
        if (args.safetyStock !== undefined) args.safetyStock = creation.args.safetyStock;
      } else if (requestedType) {
        materialDefinition = {
          materialType: requestedType,
          referenceAttributes: { material_type: requestedType },
        };
        snapshot.materialType = requestedType;
      }
      const wireLengthContext = await loadCloneWireLengthContext(
        cloneReference,
        details,
        args,
        context
      );
      snapshot.wireLengthContext = wireLengthContext;
      cloneReference.wireLengthContext = wireLengthContext;
      const customized = deriveCloneAdjustments(details, args, wireLengthContext);
      const specificationReview = buildCloneSpecificationReview(
        args.newSpecs,
        base.product.specs,
        customized.details
      );
      if (specificationReview) {
        cloneReference.specificationReview = specificationReview;
        snapshot.specificationReview = specificationReview;
      }
      Object.assign(args, customized.args);
      writeDetails = customized.details;
      data = {
        ...baseData,
        sourceMaterial: materialView(base.product),
        sourceBomId: base.bomId,
        referenceMother: { ...materialView(base.product), autoMatched: cloneReference.autoMatched },
        newMaterial: {
          code: args.newCode || '确认后沿母件编码前缀顺延',
          name: args.newName || base.product.name,
          specs: args.newSpecs,
          unit: snapshot.materialCreation?.unit?.name || base.product.unit_name || '',
          safetyStock: materialDefinition?.referenceAttributes?.safety_stock !== undefined
            ? materialDefinition.referenceAttributes.safety_stock
            : base.product.safety_stock === undefined ? 0 : base.product.safety_stock,
          materialType: materialDefinition?.materialType || base.product.material_type || null,
        },
        detailsCount: details.length,
        items: writeDetails.slice(0, 40).map(lineView),
        adjustments: customized.adjustments,
        adjustmentNote: wireLengthContext.reason,
        ...(specificationReview ? { specificationReview } : {}),
      };
      data.materialType = data.newMaterial.materialType;
      data.materialTypeLabel = materialTypeLabel(data.materialType);
      message = `待确认：参照【${base.product.code}】创建物料【${args.newSpecs}】及待审核BOM草稿`;
      if (specificationReview) message += `；${specificationReview.message}`;
    } else if (tool === 'add_bom_material') {
      const selected = await material('materialKeyword');
      const existing = details.filter((line) => Number(line.material_id) === Number(selected.id));
      if (existing.length > 1)
        invalid('该子物料已在BOM多处使用，请在BOM页面指定位置后修改', 'AMBIGUOUS_BOM_MATERIAL');
      if (Number(selected.id) === Number(base.product.id)) invalid('BOM不能循环引用自身');
      if (existing[0] && Number(existing[0].unit_id) !== Number(selected.unit_id))
        invalid('BOM子物料单位与主数据不一致，请先核对单位');
      const oldQuantity = existing[0]
        ? Number(existing[0].quantity) / Number(existing[0].base_quantity || 1)
        : 0;
      if (existing[0]) {
        writeDetails.find((line) => Number(line.id) === Number(existing[0].id)).quantity =
          Number(existing[0].quantity) +
          (args.quantity ?? 1) * Number(existing[0].base_quantity || 1);
      } else {
        writeDetails.push({
          material_id: selected.id,
          unit_id: selected.unit_id,
          quantity: args.quantity ?? 1,
          base_quantity: 1,
          parent_id: 0,
          level: 1,
        });
      }
      data = {
        ...baseData,
        addedMaterial: materialView(selected),
        oldQuantity,
        quantity: args.quantity ?? 1,
        finalQuantity: oldQuantity + (args.quantity ?? 1),
        actionMode: existing.length ? 'merged' : 'added',
      };
      message = `待确认：向【${base.product.code}】BOM添加【${selected.code}】，单台用量 ${oldQuantity} → ${data.finalQuantity} ${selected.unit_name || ''}`;
    } else if (tool === 'replace_bom_material') {
      const reference = args.referenceProductKeyword
        ? await findReferenceComponent(
            args.referenceProductKeyword,
            args.newMaterialKeyword,
            connection,
            lock
          )
        : null;
      const selected = reference?.material || (await material('newMaterialKeyword'));
      args.newMaterialKeyword = selected.code;
      snapshot.newMaterial = selected;
      if (reference) {
        args.referenceProductKeyword = reference.product.code;
        snapshot.reference = reference;
      }
      const replacement = replaceBomDetails(details, args, selected);
      if (args.oldMaterialKeywords !== undefined)
        args.oldMaterialKeywords = [
          ...new Set(replacement.receipt.oldMaterials.map((line) => line.code)),
        ];
      else args.oldMaterialKeyword = replacement.receipt.oldMaterials[0].code;
      writeDetails = replacement.details;
      data = {
        ...baseData,
        ...replacement.receipt,
        referenceProduct: reference ? materialView(reference.product) : null,
      };
      const oldCodes = data.oldMaterials.map((line) => line.code).join('、');
      message = `待确认：将【${base.product.code}】BOM中的【${oldCodes}】替换为【${selected.code}】，明细用量合计 ${data.finalQuantity} ${selected.unit_name || ''}`;
      if (data.removedCount) message += `；同时移除原物料的 ${data.removedCount} 项子级`;
      if (data.mergedCount) message += `；合并 ${data.mergedCount} 项同位置、同单位明细`;
    } else if (tool === 'update_bom_material_quantity' || tool === 'delete_bom_material') {
      const selected = findBomDetailItem(details, args.materialKeyword);
      args.materialKeyword = selected.material_code;
      const remove = tool === 'delete_bom_material' || args.newQuantity === 0;
      if (remove && !withoutDetailTree(details, selected).length)
        invalid('BOM明细不能为空，请在业务页面核对整个BOM');
      writeDetails = remove
        ? withoutDetailTree(writeDetails, selected)
        : writeDetails.map((line) =>
            Number(line.id) === Number(selected.id)
              ? { ...line, quantity: args.newQuantity * Number(selected.base_quantity || 1) }
              : line
          );
      data = {
        ...baseData,
        materialCode: selected.material_code,
        materialName: selected.material_name,
        oldQuantity: Number(selected.quantity) / Number(selected.base_quantity || 1),
        newQuantity: remove ? 0 : args.newQuantity,
        unit: selected.unit_name || '',
        ...(remove
          ? {
              removedMaterial: {
                ...materialView({
                  id: selected.material_id,
                  code: selected.material_code,
                  name: selected.material_name,
                  specs: selected.material_specs,
                  unit_name: selected.unit_name,
                }),
                removedCount: details.length - withoutDetailTree(details, selected).length,
              },
            }
          : {}),
      };
      message = remove
        ? `待确认：移除【${base.product.code}】BOM中的【${selected.material_code}】及其子级`
        : `待确认：将【${base.product.code}】BOM中的【${selected.material_code}】单台用量 ${data.oldQuantity} → ${args.newQuantity} ${data.unit}`;
    } else {
      invalid('不支持的写操作', 'UNKNOWN_TOOL');
    }
    let dependencies;
    try {
      dependencies = await loadWriteDependencies(writeDetails, connection, {
        lock,
        // Clones copy source rows; edits may retain only the original zero row IDs.
        allowZeroQuantity: clone,
        zeroQuantityDetailIds,
        draftInheritance: cloneReference?.draftInheritance,
      });
    } catch (error) {
      if (clone && error.extra?.dependencyRole === 'bom_component') {
        error.message = `参考成品【${base.product.code} · ${base.product.name}】已找到；${error.message}`;
        error.extra = {
          ...error.extra,
          sourceProductCode: base.product.code,
          sourceBomId: base.bomId,
        };
      }
      throw error;
    }
    if (cloneReference) cloneReference.zeroQuantityCount = dependencies.zeroQuantityCount;
    if (cloneReference) {
      const review = buildBomDependencyReview(base.bomId, dependencies.inheritedInactiveMaterials);
      if (review) {
        cloneReference.bomDependencyReview = review;
        data.bomDependencyReview = review;
        data.warnings = [review.message];
        message += `；${review.message}`;
      }
    }
    snapshot.writeDependencies = dependencies.snapshot;
    subBomMap = dependencies.subBomMap;
    if (dependencies.referenceChanges.length) {
      data.referenceChanges = dependencies.referenceChanges.map((change) => ({
        ...change,
        description: change.message || change.description,
      }));
      message += `；同时更新 ${dependencies.referenceChanges.length} 项子BOM引用，请一并核对`;
    }
  }
  return {
    args,
    snapshot,
    data,
    message,
    targetTable,
    targetId: targetId ?? null,
    targetRoute,
    targetName,
    subBomMap,
    materialDefinition,
    cloneReference,
  };
}

module.exports = {
  resolveTargets,
  requireMaterial,
  resolveProductWithBom,
  findBomDetailItem,
  fetchBomDetails,
  findReferenceComponent,
  withoutDetailTree,
  replaceBomDetails,
  materialView,
  lineView,
  invalid,
};
