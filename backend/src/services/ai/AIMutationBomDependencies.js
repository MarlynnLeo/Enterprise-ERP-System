const BomExplosionService = require('../BomExplosionService');
const { operationError } = require('../../utils/operationIdentity');
const { parseBomQuantity } = require('../../utils/bomQuantity');
const { matchInheritedInactiveMaterial } = require('../../utils/bomDraftInheritance');
const {
  BOM_COLUMNS,
  BOM_DETAIL_CORE_COLUMNS,
  UNIT_FULL_COLUMNS,
  queryBomMaterials,
} = require('./aiSqlColumns');

const MAX_DEPTH = 20;
const validId = (value) => {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
};
const uniqueIds = (values) =>
  [...new Set(values.map(validId).filter(Boolean))].sort((a, b) => a - b);
const invalid = (message, extra) => {
  const error = operationError(message, 400, 'VALIDATION_ERROR');
  if (extra) error.extra = extra;
  throw error;
};

/**
 * Capture the dependencies of the final details a BOM writer will insert.
 * Root lines adopt the shared writer's latest-approved selection. Descendants
 * retain their stored explicit references or use the expansion service's
 * implicit latest-approved rule. No shared expansion cache is used.
 */
async function loadWriteDependencies(
  details,
  connection,
  {
    lock = false,
    allowZeroQuantity = false,
    zeroQuantityDetailIds = new Set(),
    draftInheritance,
    rootSelectionMode = 'latest_approved',
    requireApprovedReferences = false,
  } = {}
) {
  if (!Array.isArray(details) || !details.length) invalid('BOM明细不能为空');
  if (!connection || typeof connection.query !== 'function')
    throw new TypeError('BOM依赖查询需要当前事务连接');
  const db = {
    query: (sql, parameters) =>
      connection.query(lock ? `${sql.trimEnd()} FOR UPDATE` : sql, parameters),
  };
  const materials = new Map();
  const units = new Map();
  const latest = new Map();
  const bomRows = new Map();
  const structures = new Map();
  const completed = new Map();
  const zeroQuantityLines = new Set();
  const inheritedInactiveMaterials = new Map();
  let defaultUnit;

  async function loadMaterials(lines) {
    if (lines.some((line) => !line || typeof line !== 'object' || !validId(line.material_id)))
      invalid('BOM明细缺少有效物料');
    const ids = uniqueIds(lines.map((line) => line.material_id));
    const missing = ids.filter((id) => !materials.has(id));
    if (missing.length) {
      const [rows] = await queryBomMaterials(db, missing);
      for (const row of rows) materials.set(Number(row.id), row);
    }
    for (const id of ids) {
      const row = materials.get(id);
      if (row && Number(row.status) === 1 && !row.deleted_at) continue;
      const related = lines.filter((line) => Number(line.material_id) === id);
      const inherited = related.map((line) =>
        matchInheritedInactiveMaterial(draftInheritance, line, row, connection)
      );
      if (inherited.length && inherited.every(Boolean)) {
        for (const issue of inherited)
          inheritedInactiveMaterials.set(`${issue.sourceBomId}:${issue.sourceDetailId}`, issue);
        continue;
      }
      const state = !row ? '不存在' : row.deleted_at ? '已删除' : '已停用';
      invalid(
        `BOM子件【${row?.code || id}${row?.name ? ` · ${row.name}` : ''}】${state}，请先维护子件档案或替换该明细`,
        {
          dependencyRole: 'bom_component',
          materialId: id,
          materialCode: row?.code || null,
          materialName: row?.name || null,
          materialState: !row ? 'missing' : row.deleted_at ? 'deleted' : 'inactive',
        }
      );
    }
    return ids;
  }

  async function loadLatest(ids) {
    const missing = uniqueIds(ids).filter((id) => !latest.has(id));
    if (missing.length) {
      // Invoke the SSOT itself; the wrapper only adds a current locking read.
      const selected = await BomExplosionService.getLatestApprovedBomMap(missing, db);
      const selectedById = new Map(
        [...selected.values()].map((row) => [Number(row.product_id), row])
      );
      for (const id of missing) {
        const row = selectedById.get(id) || null;
        latest.set(id, row);
        if (row) bomRows.set(Number(row.id), row);
      }
    }
    return new Map(
      uniqueIds(ids)
        .filter((id) => latest.get(id))
        .map((id) => [id, latest.get(id)])
    );
  }

  async function loadBomRows(ids) {
    const missing = uniqueIds(ids).filter((id) => !bomRows.has(id));
    if (missing.length) {
      const [rows] = await db.query(
        `SELECT ${BOM_COLUMNS} FROM bom_masters WHERE id IN (?) ORDER BY id`,
        [missing]
      );
      const found = new Map(rows.map((row) => [Number(row.id), row]));
      for (const id of missing) bomRows.set(id, found.get(id) || null);
    }
  }

  async function fallbackUnit() {
    if (defaultUnit !== undefined) return defaultUnit;
    const [preferred] = await db.query(
      `SELECT ${UNIT_FULL_COLUMNS} FROM units WHERE status = 1 AND deleted_at IS NULL
       AND (name IN ('个', 'PCS', 'pcs', '只', '件') OR code IN ('PCS', 'EA', 'PC'))
       ORDER BY id ASC LIMIT 1`
    );
    if (preferred.length) defaultUnit = preferred[0];
    else {
      const [any] = await db.query(
        `SELECT ${UNIT_FULL_COLUMNS} FROM units WHERE status = 1 AND deleted_at IS NULL ORDER BY id ASC LIMIT 1`
      );
      defaultUnit = any[0] || null;
    }
    if (defaultUnit) units.set(Number(defaultUnit.id), defaultUnit);
    return defaultUnit;
  }

  async function resolveUnits(lines, allowDefaults) {
    const resolved = [];
    for (const line of lines) {
      const candidates = [line.unit_id, line.unitId];
      if (allowDefaults) candidates.push(materials.get(Number(line.material_id))?.unit_id);
      let unitId = candidates.map(validId).find(Boolean);
      if (!unitId && allowDefaults) unitId = validId((await fallbackUnit())?.id);
      if (!unitId) invalid('BOM明细未维护有效计量单位');
      resolved.push(unitId);
    }
    const missing = uniqueIds(resolved).filter((id) => !units.has(id));
    if (missing.length) {
      const [rows] = await db.query(
        `SELECT ${UNIT_FULL_COLUMNS} FROM units WHERE id IN (?) ORDER BY id`,
        [missing]
      );
      for (const row of rows) units.set(Number(row.id), row);
    }
    for (const id of resolved) {
      const row = units.get(id);
      if (!row || Number(row.status) !== 1 || row.deleted_at)
        invalid('BOM明细计量单位不存在或已停用');
    }
    return resolved;
  }

  function validateTree(lines, storedStructure = false) {
    const byId = new Map();
    for (const line of lines) {
      if (line.ref_bom_id && !validId(line.ref_bom_id)) invalid('参考子BOM标识无效');
      const id = validId(line.id);
      if (id) {
        if (byId.has(id)) invalid('BOM明细标识重复');
        byId.set(id, line);
      }
      const retainedZero =
        id !== null && zeroQuantityDetailIds instanceof Set && zeroQuantityDetailIds.has(id);
      const allowZero = storedStructure || allowZeroQuantity === true || retainedZero;
      const quantity = parseBomQuantity(line.quantity, { allowZero });
      const base = Number(line.base_quantity ?? line.baseQuantity ?? 1);
      if (quantity === null) {
        const material = materials.get(Number(line.material_id));
        const label = material?.code || line.material_code || line.material_id;
        const value =
          line.quantity == null ? '未维护' : String(line.quantity).trim().slice(0, 60) || '空白';
        invalid(
          `BOM明细数量必须为有效的${allowZero ? '非负数' : '正数'}（物料 ${label}，用量：${value}）`
        );
      }
      if (quantity === 0) zeroQuantityLines.add(`${line.bom_id || 'root'}:${line.id}`);
      if (!Number.isFinite(base) || base <= 0) invalid('BOM基数必须为有效的正数');
    }
    const depths = new Map();
    const depthOf = (line, path = new Set()) => {
      if (depths.has(line)) return depths.get(line);
      if (path.has(line)) invalid('参考BOM存在循环引用');
      if (path.size >= MAX_DEPTH) invalid('参考BOM层级超过20层');
      const parentId = validId(line.parent_id);
      if (line.parent_id && Number(line.parent_id) !== 0 && !parentId) invalid('BOM明细父级无效');
      if (parentId && !byId.has(parentId)) invalid('BOM明细父级不存在');
      const depth = parentId ? 1 + depthOf(byId.get(parentId), new Set([...path, line])) : 1;
      if (depth > MAX_DEPTH) invalid('参考BOM层级超过20层');
      depths.set(line, depth);
      return depth;
    };
    return lines.map((line) => depthOf(line));
  }

  async function loadStructure(bom, path = []) {
    const productId = Number(bom.product_id);
    const bomId = Number(bom.id);
    if (requireApprovedReferences && bom.approved_by == null)
      invalid('引用的子BOM尚未审核，不能审核当前成品BOM');
    if (path.includes(productId)) invalid('参考BOM存在循环引用');
    if (path.length >= MAX_DEPTH) invalid('参考BOM层级超过20层');
    if (completed.has(bomId)) {
      const result = completed.get(bomId);
      if (path.some((id) => result.materialIds.has(id))) invalid('参考BOM存在循环引用');
      return result;
    }
    const [lines] = await db.query(
      `SELECT ${BOM_DETAIL_CORE_COLUMNS} FROM bom_details WHERE bom_id = ? ORDER BY level, id`,
      [bomId]
    );
    if (!lines.length) invalid('参考子BOM明细为空');
    await loadMaterials(lines);
    const resolvedUnits = await resolveUnits(lines, false);
    // Referenced structures are existing database records, never new input rows.
    const depths = validateTree(lines, true);
    const ancestors = [...path, productId];
    const materialIds = new Set([productId, ...lines.map((line) => Number(line.material_id))]);
    if (lines.some((line) => ancestors.includes(Number(line.material_id))))
      invalid('参考BOM存在循环引用');
    const references = [];
    let height = depths.reduce((maximum, depth) => Math.max(maximum, depth), 0);
    for (const [index, line] of lines.entries()) {
      if (!Number(line.has_sub_bom)) continue;
      const source = validId(line.ref_bom_id) ? 'explicit' : 'implicit';
      let selected;
      if (source === 'explicit') {
        await loadBomRows([line.ref_bom_id]);
        selected = bomRows.get(Number(line.ref_bom_id));
      } else selected = (await loadLatest([line.material_id])).get(Number(line.material_id));
      if (!selected || selected.deleted_at) invalid('参考子BOM不存在或已删除');
      if (Number(selected.product_id) !== Number(line.material_id))
        invalid('参考子BOM与所引用物料不一致');
      references.push({
        detailId: Number(line.id),
        materialId: Number(line.material_id),
        source,
        selectedBomId: Number(selected.id),
        selectedVersion: selected.version,
      });
      const child = await loadStructure(selected, ancestors);
      height = Math.max(height, depths[index] + child.height);
      for (const id of child.materialIds) materialIds.add(id);
    }
    if (height > MAX_DEPTH) invalid('参考BOM层级超过20层');
    structures.set(bomId, { bom, details: lines, unitIds: resolvedUnits, references });
    const result = { height, materialIds };
    completed.set(bomId, result);
    return result;
  }

  const rootIds = await loadMaterials(details);
  const rootUnitIds = await resolveUnits(details, true);
  const rootDepths = validateTree(details);
  const subBomMap = await loadLatest(rootIds);
  await loadBomRows(details.map((line) => line.ref_bom_id));
  const selections = [];
  const referenceChanges = [];
  for (const [index, line] of details.entries()) {
    const materialId = Number(line.material_id);
    const material = materials.get(materialId);
    const previousBomId = validId(line.ref_bom_id);
    const previous = previousBomId ? bomRows.get(previousBomId) : null;
    const previousHasSubBom = Boolean(Number(line.has_sub_bom));
    const selected =
      rootSelectionMode === 'stored'
        ? previousHasSubBom
          ? previousBomId
            ? previous
            : subBomMap.get(materialId) || null
          : null
        : subBomMap.get(materialId) || null;
    if (rootSelectionMode === 'stored' && previousHasSubBom && (!selected || selected.deleted_at))
      invalid('实际引用的子BOM不存在或已删除，不能审核当前成品BOM');
    if (selected && Number(selected.product_id) !== materialId)
      invalid('参考子BOM与所引用物料不一致');
    if (requireApprovedReferences && selected && selected.approved_by == null)
      invalid('实际引用的子BOM尚未审核，不能审核当前成品BOM');
    const source = previousHasSubBom ? (previousBomId ? 'explicit' : 'implicit') : 'none';
    const nextBomId = selected ? Number(selected.id) : null;
    const selection = {
      detailId: validId(line.id),
      materialId,
      unitId: rootUnitIds[index],
      source,
      previousHasSubBom,
      previousBomId,
      previousVersion: previous?.version || null,
      selectedBomId: nextBomId,
      selectedVersion: selected?.version || null,
      selectionMode: rootSelectionMode === 'stored' ? 'stored_reference' : 'latest_approved',
    };
    selections.push(selection);
    if (selected) {
      const structure = await loadStructure(selected);
      if (rootDepths[index] + structure.height > MAX_DEPTH) invalid('参考BOM层级超过20层');
    }
    if (previousBomId !== nextBomId || previousHasSubBom !== Boolean(selected)) {
      const oldLabel = previousHasSubBom
        ? previousBomId
          ? `${previous?.version || `#${previousBomId}`}（#${previousBomId}）`
          : '隐式引用'
        : '无子BOM引用';
      const nextLabel = selected ? `${selected.version}（#${selected.id}，已审核）` : '无子BOM引用';
      referenceChanges.push({
        ...selection,
        materialCode: material.code,
        materialName: material.name,
        nextBomId,
        nextVersion: selected?.version || null,
        message: `【${material.code} · ${material.name}】子BOM引用 ${oldLabel} → ${nextLabel}`,
      });
    }
  }
  return {
    snapshot: {
      materials: [...materials.values()].sort((a, b) => Number(a.id) - Number(b.id)),
      units: [...units.values()].sort((a, b) => Number(a.id) - Number(b.id)),
      defaultUnit: defaultUnit || null,
      sourceBoms: uniqueIds(details.map((line) => line.ref_bom_id)).map((id) => ({
        id,
        bom: bomRows.get(id) || null,
      })),
      selections,
      structures: [...structures.values()].sort((a, b) => Number(a.bom.id) - Number(b.bom.id)),
      ...(inheritedInactiveMaterials.size
        ? { inheritedInactiveMaterials: [...inheritedInactiveMaterials.values()] }
        : {}),
    },
    subBomMap,
    referenceChanges,
    zeroQuantityCount: zeroQuantityLines.size,
    inheritedInactiveMaterials: [...inheritedInactiveMaterials.values()],
  };
}

module.exports = { loadWriteDependencies };
