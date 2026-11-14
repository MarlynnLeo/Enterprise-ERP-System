const BomExplosionService = require('../services/BomExplosionService');
const { canonicalJson, operationError } = require('./operationIdentity');
const { normalizeId } = require('./safeParseId');
const { parseBomQuantity } = require('./bomQuantity');

const BOM_COLUMNS =
  'id, product_id, version, status, remark, created_at, created_by, updated_at, updated_by, attachment, approved_by, approved_at, deleted_at';
const BOM_DETAIL_INHERITANCE_COLUMNS =
  'id, bom_id, material_id, position, quantity, base_quantity, is_critical, unit_id, remark, level, parent_id, has_sub_bom, ref_bom_id';
const MATERIAL_MINIMAL_COLUMNS = 'id, code, name, unit_id, status, deleted_at';

const MAX_DEPTH = 20;
const proofs = new WeakMap();
const ids = (values) =>
  [...new Set(values.map(normalizeId).filter((id) => id !== null))].sort((a, b) => a - b);
const plain = (value) => JSON.parse(canonicalJson(value));
const invalid = (message) => {
  throw operationError(message, 400, 'VALIDATION_ERROR');
};
const changed = () => {
  throw operationError(
    '历史BOM来源已发生变化，请重新核验后创建草稿',
    409,
    'OPERATION_TARGET_CHANGED'
  );
};
const undeleted = (row) => row && row.deleted_at == null;
const approved = (row) => undeleted(row) && row.approved_by != null;
const inactive = (row) => row && (row.status === 0 || row.status === '0');

function integer(value, fallback = null) {
  if (value == null) return fallback;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const result = Number(value);
  return Number.isSafeInteger(result) && result >= 0 ? result : null;
}

function flag(value) {
  if (value == null || value === false || value === 0 || value === '0') return 0;
  if (value === true || value === 1 || value === '1') return 1;
  return null;
}

function lineIdentity(line) {
  if (!line || typeof line !== 'object' || Array.isArray(line)) return null;
  const base = Number(line.base_quantity ?? line.baseQuantity ?? 1);
  const ref = integer(line.ref_bom_id, 0);
  const identity = {
    id: normalizeId(line.id),
    bomId: normalizeId(line.bom_id),
    materialId: normalizeId(line.material_id),
    unitId: normalizeId(line.unit_id ?? line.unitId),
    quantity: parseBomQuantity(line.quantity, { allowZero: true }),
    baseQuantity: Number.isFinite(base) && base > 0 ? base : null,
    level: integer(line.level),
    parentId: integer(line.parent_id, 0),
    position: line.position == null ? null : String(line.position),
    remark: line.remark == null ? null : String(line.remark),
    isCritical: flag(line.is_critical ?? line.isCritical),
    hasSubBom: flag(line.has_sub_bom),
    refBomId: ref === 0 ? null : ref,
  };
  return identity.id !== null &&
    identity.bomId !== null &&
    identity.materialId !== null &&
    identity.unitId !== null &&
    identity.quantity !== null &&
    identity.baseQuantity !== null &&
    identity.level !== null &&
    identity.parentId !== null &&
    identity.isCritical !== null &&
    identity.hasSubBom !== null &&
    ref !== null
    ? identity
    : null;
}

function record(proof, connection) {
  const entry = proof && typeof proof === 'object' ? proofs.get(proof) : null;
  return entry && (connection === undefined || entry.connection === connection) ? entry : null;
}

async function collect(sourceBomId, connection, lock) {
  if (normalizeId(sourceBomId) === null) invalid('请提供有效的历史源BOM编号');
  if (!connection || typeof connection.query !== 'function')
    throw new TypeError('历史BOM继承需要当前事务连接');
  sourceBomId = normalizeId(sourceBomId);
  const db = {
    query: (sql, parameters) =>
      connection.query(lock ? `${sql.trimEnd()} FOR UPDATE` : sql, parameters),
  };
  const masters = new Map();
  const origins = new Map();
  const latest = new Map();
  const completed = new Map();

  async function loadMasters(values) {
    const missing = ids(values).filter((id) => !masters.has(id));
    if (!missing.length) return;
    const [rows] = await db.query(
      `SELECT ${BOM_COLUMNS} FROM bom_masters WHERE id IN (?) ORDER BY id`,
      [missing]
    );
    const found = new Map(rows.map((row) => [Number(row.id), plain(row)]));
    for (const id of missing) masters.set(id, found.get(id) || null);
  }

  async function origin(id) {
    await loadMasters([id]);
    if (!origins.has(id)) {
      const bom = masters.get(id);
      const [rows] = bom
        ? await db.query(
            `SELECT ${BOM_DETAIL_INHERITANCE_COLUMNS} FROM bom_details WHERE bom_id = ? ORDER BY level, id`,
            [id]
          )
        : [[]];
      origins.set(id, {
        bomId: id,
        bom,
        eligible: Boolean(approved(bom)),
        details: rows.map(plain),
        references: [],
      });
    }
    return origins.get(id);
  }

  async function latestApproved(values) {
    const missing = ids(values).filter((id) => !latest.has(id));
    if (missing.length) {
      // Use the writer's approved-version SSOT, without its shared expansion cache.
      const selected = await BomExplosionService.getLatestApprovedBomMap(missing, db);
      const byProduct = new Map(
        [...selected.values()].map((row) => [Number(row.product_id), Number(row.id)])
      );
      for (const id of missing) latest.set(id, byProduct.get(id) || null);
      await loadMasters([...byProduct.values()]);
    }
    return new Map(
      ids(values)
        .filter((id) => latest.get(id))
        .map((id) => [id, latest.get(id)])
    );
  }

  async function walk(bomId, path = []) {
    const source = await origin(bomId);
    if (!undeleted(source.bom)) return new Set();
    const productId = normalizeId(source.bom.product_id);
    if (productId === null) invalid('历史源BOM缺少有效成品');
    if (path.includes(productId)) invalid('参考BOM存在循环引用');
    if (path.length >= MAX_DEPTH) invalid('参考BOM层级超过20层');
    if (completed.has(bomId)) {
      const closure = completed.get(bomId);
      if (path.some((id) => closure.has(id))) invalid('参考BOM存在循环引用');
      return closure;
    }
    const ancestors = [...path, productId];
    const closure = new Set([productId, ...ids(source.details.map((line) => line.material_id))]);
    if (source.details.some((line) => ancestors.includes(normalizeId(line.material_id))))
      invalid('参考BOM存在循环引用');
    const references = [];
    for (const line of source.details) {
      if (!Number(line.has_sub_bom)) continue;
      const materialId = normalizeId(line.material_id);
      const explicitId = normalizeId(line.ref_bom_id);
      if (line.ref_bom_id && explicitId === null) invalid('参考子BOM标识无效');
      const selectedId = explicitId || (await latestApproved([materialId])).get(materialId) || null;
      const selected = selectedId ? await origin(selectedId) : null;
      if (selected?.bom && Number(selected.bom.product_id) !== materialId)
        invalid('参考子BOM与所引用物料不一致');
      references.push({
        detailId: Number(line.id),
        materialId,
        selection: explicitId ? 'stored_explicit' : 'stored_implicit',
        selectedBomId: selectedId,
      });
      // An unapproved origin is signed but never grants inactive-row inheritance.
      if (selected && undeleted(selected.bom)) {
        for (const id of await walk(selectedId, ancestors)) closure.add(id);
      }
    }
    source.references = references;
    completed.set(bomId, closure);
    return closure;
  }

  const source = await origin(sourceBomId);
  if (!undeleted(source.bom)) invalid('历史源BOM不存在或已删除');
  const rootMap = await latestApproved(source.details.map((line) => line.material_id));
  const rootSelections = [];
  for (const line of source.details) {
    const materialId = normalizeId(line.material_id);
    const selectedBomId = rootMap.get(materialId) || null;
    rootSelections.push({
      detailId: Number(line.id),
      materialId,
      selection: 'latest_approved',
      selectedBomId,
    });
    if (selectedBomId) await walk(selectedBomId);
  }
  const materialIds = ids(
    [...origins.values()].flatMap((entry) => [
      entry.bom?.product_id,
      ...entry.details.map((line) => line.material_id),
    ])
  );
  const [materialRows] = materialIds.length
    ? await db.query(
        `SELECT ${MATERIAL_MINIMAL_COLUMNS} FROM materials WHERE id IN (?) ORDER BY id`,
        [materialIds]
      )
    : [[]];
  const materials = new Map(materialRows.map((row) => [Number(row.id), plain(row)]));
  const lineOrigins = new Map();
  for (const entry of origins.values()) {
    for (const line of entry.details) {
      const identity = lineIdentity(line);
      if (identity) lineOrigins.set(identity.id, { source: entry, identity });
    }
  }
  const snapshot = plain({
    policy: 'approved_bom_inactive_draft_v1',
    sourceBomId,
    sources: [...origins.values()].sort((a, b) => a.bomId - b.bomId),
    rootSelections,
    materials: materialIds.map((id) => ({ id, material: materials.get(id) || null })),
  });
  return {
    sourceBomId,
    rootEligible: source.eligible,
    connection,
    lineOrigins,
    materials,
    snapshot,
  };
}

/** The caller owns the transaction; this proof never commits or changes source data. */
async function captureBomDraftInheritance(sourceBomId, connection, { lock = false } = {}) {
  const entry = await collect(sourceBomId, connection, lock);
  const proof = Object.freeze(Object.create(null));
  proofs.set(proof, entry);
  return proof;
}

function matchInheritedInactiveMaterial(proof, line, material, connection) {
  const entry = record(proof, connection);
  const identity = lineIdentity(line);
  if (
    !entry ||
    !entry.rootEligible ||
    !connection ||
    entry.connection !== connection ||
    !identity ||
    !material ||
    normalizeId(material.id) !== identity.materialId ||
    !inactive(material) ||
    !undeleted(material)
  )
    return null;
  const original = entry.lineOrigins.get(identity.id);
  const captured = entry.materials.get(identity.materialId);
  if (
    !original?.source.eligible ||
    !captured ||
    !inactive(captured) ||
    !undeleted(captured) ||
    canonicalJson(identity) !== canonicalJson(original.identity)
  )
    return null;
  for (const field of ['code', 'name']) {
    if (
      Object.hasOwn(material, field) &&
      canonicalJson(material[field]) !== canonicalJson(captured[field])
    )
      return null;
  }
  if (
    Object.hasOwn(material, 'unit_id') &&
    normalizeId(material.unit_id) !== normalizeId(captured.unit_id)
  )
    return null;
  return {
    sourceBomId: original.source.bomId,
    sourceDetailId: identity.id,
    materialId: identity.materialId,
    materialCode: captured.code,
    materialName: captured.name,
    quantity: identity.quantity,
    baseQuantity: identity.baseQuantity,
    unitId: identity.unitId,
    isCritical: identity.isCritical,
    message: `停用子件【${captured.code} · ${captured.name}】来自已审核BOM #${original.source.bomId} 的原明细，仅允许原样继承至未审核草稿，业务审核前请核对`,
  };
}

function getBomDraftInheritanceSnapshot(proof) {
  const entry = record(proof);
  if (!entry) invalid('历史BOM继承凭据无效，请重新核验源BOM');
  return plain(entry.snapshot);
}

async function validateBomDraftInheritance(proof, details, connection) {
  const entry = record(proof, connection);
  if (!entry || !connection || entry.connection !== connection)
    invalid('历史BOM继承凭据无效或不属于当前事务');
  if (!Array.isArray(details) || !details.length) invalid('BOM明细不能为空');
  let current;
  try {
    current = await collect(entry.sourceBomId, connection, true);
  } catch (error) {
    if ([400, 404, 409].includes(error.statusCode)) changed();
    throw error;
  }
  if (canonicalJson(current.snapshot) !== canonicalJson(entry.snapshot)) changed();
  const seen = new Set();
  for (const line of details) {
    const id = normalizeId(line?.id);
    if (id !== null) {
      if (seen.has(id)) invalid('BOM明细重复引用同一源行，请保持每行仅继承一次');
      seen.add(id);
    }
  }
  const materialIds = ids(details.map((line) => line?.material_id));
  if (!materialIds.length || details.some((line) => normalizeId(line?.material_id) === null))
    invalid('BOM明细缺少有效物料');
  const [rows] = await connection.query(
    `SELECT ${MATERIAL_MINIMAL_COLUMNS} FROM materials WHERE id IN (?) ORDER BY id FOR UPDATE`,
    [materialIds]
  );
  const materials = new Map(rows.map((row) => [Number(row.id), row]));
  for (const line of details) {
    const material = materials.get(normalizeId(line.material_id));
    if (!undeleted(material))
      invalid(`BOM物料【${material?.code || line.material_id}】不存在或已删除`);
    if (Number(material.status) === 1) continue;
    if (
      normalizeId(line.bom_id) !== entry.sourceBomId ||
      !matchInheritedInactiveMaterial(proof, line, material, connection)
    )
      invalid(
        `停用子件【${material.code}】只能原样继承已审核源BOM行；新增、替换或修改用量请使用启用物料`
      );
  }
  return true;
}

module.exports = {
  captureBomDraftInheritance,
  matchInheritedInactiveMaterial,
  getBomDraftInheritanceSnapshot,
  validateBomDraftInheritance,
};
