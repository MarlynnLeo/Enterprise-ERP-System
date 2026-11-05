const { pool } = require('../../config/db');
const ScopeGuard = require('../../authorization/ScopeGuard');
const { findMaterial } = require('./AIMaterialResolver');
const { operationError } = require('../../utils/operationIdentity');
const { loadWriteDependencies } = require('./AIMutationBomDependencies');
const { resolveMaterialCreation } = require('./AIMaterialCreationResolver');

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

async function resolveProductWithBom(keyword, connection = pool, lock = false) {
  const product = await requireMaterial(keyword, connection, lock);
  const [boms] = await connection.query(
    `SELECT * FROM bom_masters WHERE product_id = ? AND status = 1 AND deleted_at IS NULL
     ORDER BY id DESC LIMIT 1${lock ? ' FOR UPDATE' : ''}`,
    [product.id]
  );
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
  const material = async (field) => {
    const row = await requireMaterial(args[field], connection, lock);
    args[field] = row.code;
    snapshot[field] = row;
    return row;
  };
  const validateNewMaterial = async (name, specs, code, unitName) => {
    const [duplicates] = await connection.query(
      `SELECT id, code FROM materials WHERE name = ? AND COALESCE(specs, '') = ?
       AND deleted_at IS NULL ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
      [name, specs]
    );
    if (duplicates.length) invalid(`同名同规格物料【${duplicates[0].code}】已存在`);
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
    const creation = await resolveMaterialCreation(args, connection, { lock });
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
       AND status <> 'cancelled' ORDER BY id${lock ? ' FOR UPDATE' : ''}`,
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
    const base = await resolveProductWithBom(args[field], connection, lock);
    args[field] = base.product.code;
    const details = await fetchBomDetails(base.bomId, connection, lock);
    let writeDetails = details.map((line) => ({ ...line }));
    snapshot.product = base.product;
    snapshot.bom = base.bom;
    snapshot.details = details;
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
      const adjustments = [];
      if (args.customQuantity !== undefined) {
        const selected = findBomDetailItem(details, args.customMaterialKeyword);
        args.customMaterialKeyword = selected.material_code;
        writeDetails.find((line) => Number(line.id) === Number(selected.id)).quantity =
          args.customQuantity * Number(selected.base_quantity || 1);
        adjustments.push({
          materialCode: selected.material_code,
          materialName: selected.material_name,
          oldQty: Number(selected.quantity) / Number(selected.base_quantity || 1),
          newQty: args.customQuantity,
          unit: selected.unit_name || '',
        });
      }
      data = {
        ...baseData,
        sourceMaterial: materialView(base.product),
        newMaterial: {
          code: args.newCode || '确认后按编码规则分配',
          name: args.newName || base.product.name,
          specs: args.newSpecs,
          unit: base.product.unit_name || '',
        },
        detailsCount: details.length,
        adjustments,
      };
      message = `待确认：参照【${base.product.code}】创建物料【${args.newSpecs}】及待审核BOM草稿`;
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
      const old = findBomDetailItem(details, args.oldMaterialKeyword);
      args.oldMaterialKeyword = old.material_code;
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
      if (
        details.some(
          (line) =>
            Number(line.id) !== Number(old.id) && Number(line.material_id) === Number(selected.id)
        )
      )
        invalid('目标物料已在BOM中使用，请在BOM页面核对位置与基数后合并');
      if (Number(old.unit_id) !== Number(selected.unit_id) && args.quantity === undefined)
        invalid('替换物料的计量单位不同，请明确新的单台用量');
      const quantity = args.quantity ?? Number(old.quantity) / Number(old.base_quantity || 1);
      const sameMaterial = Number(old.material_id) === Number(selected.id);
      const remaining = sameMaterial ? details : withoutDetailTree(details, old);
      const removedCount = sameMaterial ? 0 : details.length - remaining.length - 1;
      const replacement = {
        ...old,
        material_id: selected.id,
        unit_id: selected.unit_id,
        quantity: quantity * Number(old.base_quantity || 1),
      };
      writeDetails = sameMaterial
        ? remaining.map((line) => (Number(line.id) === Number(old.id) ? replacement : { ...line }))
        : [...remaining.map((line) => ({ ...line })), replacement];
      data = {
        ...baseData,
        oldMaterial: {
          ...lineView(old),
          code: old.material_code,
          name: old.material_name,
          quantity: Number(old.quantity) / Number(old.base_quantity || 1),
        },
        newMaterial: { ...materialView(selected), quantity },
        finalQuantity: quantity,
        referenceProduct: reference ? materialView(reference.product) : null,
        removedCount,
      };
      message = `待确认：将【${base.product.code}】BOM中的【${old.material_code}】替换为【${selected.code}】，单台用量 ${quantity} ${selected.unit_name || ''}`;
      if (removedCount) message += `；同时移除原物料的 ${removedCount} 项子级`;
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
    const dependencies = await loadWriteDependencies(writeDetails, connection, { lock });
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
  materialView,
  lineView,
  invalid,
};
