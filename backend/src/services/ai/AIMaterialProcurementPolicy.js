const { pool } = require('../../config/db');
const { normalizeId } = require('../../utils/safeParseId');
const { operationError } = require('../../utils/operationIdentity');
const { scoreMotherProduct } = require('./AIMaterialCloneResolver');
const { getElectricalModelFeatures } = require('./aiMaterialModelFeatures');
const {
  MATERIAL_REFERENCE_COLUMNS,
  MATERIAL_SOURCE_COLUMNS,
  qualifyColumns,
} = require('./aiSqlColumns');

const normalized = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
const sourceTypes = new Set(['external', 'internal', 'outsourced']);
const activeSource = (source) => source && Number(source.status) === 1 && source.deleted_at == null;

function isPurchasedSource(source) {
  // Legacy EXTERNAL_02 records described subcontracting. They are not evidence
  // of an ordinary purchase, even when their historical type is external.
  return (
    activeSource(source) &&
    source.type === 'external' &&
    !/OUTSOURCE|^EXTERNAL_02$/i.test(String(source.code ?? '')) &&
    !/委外|外协|外協/.test(String(source.name ?? ''))
  );
}

function materialCatalogueScope(context, alias = '') {
  if (Number(context?.authzScope?.type) !== 5) return { sql: '', params: [] };
  const ids = [...new Set((context.authzScope.locationIds || []).map(normalizeId))].filter(
    (id) => id !== null
  );
  const column = alias ? `${alias}.location_id` : 'location_id';
  return ids.length
    ? { sql: ` AND ${column} IN (${ids.map(() => '?').join(',')})`, params: ids }
    : { sql: ' AND 1 = 0', params: [] };
}

function purchasedModelBase(specs) {
  const electrical = getElectricalModelFeatures(specs);
  // Catalogue variants can encode supply after a slash (for example /D4).
  // Only purchased archive matching uses this base; the saved complete model
  // and every manufacturing/BOM family check retain the original specification.
  return normalized(electrical?.model ?? specs)
    .replace(/\/(?:A|D)\d+(?:\.\d+)?(?=$|\s|[（(])/g, '')
    .trim();
}

function scoreMaterialCreationReference(specs, material, source) {
  return isPurchasedSource(source)
    ? scoreMotherProduct(purchasedModelBase(specs), {
        ...material,
        specs: purchasedModelBase(material.specs),
      })
    : scoreMotherProduct(specs, material);
}

async function loadMaterialSources(connection, ids, { lock = false } = {}) {
  const valid = [...new Set(ids.map(normalizeId))].filter((id) => id !== null);
  if (!valid.length) return [];
  const result = await connection.query(
    `SELECT ${MATERIAL_SOURCE_COLUMNS} FROM material_sources WHERE id IN (${valid.map(() => '?').join(',')})${lock ? ' FOR UPDATE' : ''}`,
    valid
  );
  if (!Array.isArray(result) || !Array.isArray(result[0]))
    throw new Error('Invalid material source query result');
  return result[0];
}

async function isVerifiedPurchasedMaterialCreation(args, context = {}) {
  if (args?.materialSourceType && args.materialSourceType !== 'external') return false;
  const specs = args?.specs ?? args?.newSpecs;
  const keyword = args?.referenceMaterialKeyword ?? args?.sourceProductKeyword;
  if (typeof specs !== 'string' || !specs.trim()) return false;
  const connection = context.connection || pool;
  const scope = materialCatalogueScope(context, 'm');
  const catalogueResult = await connection.query(
    `SELECT ${qualifyColumns(MATERIAL_REFERENCE_COLUMNS, 'm')} FROM materials m WHERE m.status = 1 AND m.deleted_at IS NULL${scope.sql} ORDER BY m.id`,
    scope.params
  );
  if (!Array.isArray(catalogueResult) || !Array.isArray(catalogueResult[0]))
    throw new Error('Invalid material catalogue query result');
  const [rows] = catalogueResult;
  const sources = await loadMaterialSources(
    connection,
    rows.map((row) => row.material_source_id)
  );
  const byId = new Map(sources.map((row) => [normalizeId(row.id), row]));
  let selected;
  if (typeof keyword === 'string' && keyword.trim()) {
    const exact = (field) => rows.filter((row) => normalized(row[field]) === normalized(keyword));
    selected = exact('code').length ? exact('code') : exact('specs');
    if (!selected.length) return false;
  } else {
    const scored = rows
      .map((row) => ({
        row,
        score: scoreMaterialCreationReference(
          specs,
          row,
          byId.get(normalizeId(row.material_source_id))
        ),
      }))
      .filter((entry) => entry.score >= 0)
      .sort((left, right) => right.score - left.score);
    if (!scored.length) return false;
    selected = scored.filter((entry) => entry.score === scored[0].score).map((entry) => entry.row);
  }
  return (
    selected.length > 0 &&
    selected.every((row) => {
      const source = byId.get(normalizeId(row.material_source_id));
      // Model-selected references cannot turn an unrelated manufacturing model
      // into a purchased archive. Explicit purchase/standalone requests use
      // their own authorized path and do not need this automatic inference.
      return isPurchasedSource(source) && scoreMaterialCreationReference(specs, row, source) >= 0;
    })
  );
}

function sourceError(message, code = 'MATERIAL_SOURCE_INVALID', candidates) {
  const error = operationError(message, 400, code);
  if (candidates)
    error.extra = {
      sourceCandidates: candidates.map(({ id, name, code, type }) => ({ id, name, code, type })),
    };
  throw error;
}

async function resolveMaterialSourceSelection(args, reference, connection, { lock = false } = {}) {
  const requestedType = args.materialSourceType ?? args.material_source_type;
  const requestedId = args.materialSourceId ?? args.material_source_id;
  const requestedName = args.materialSource ?? args.material_source;
  if (requestedType === undefined && requestedId === undefined && requestedName === undefined)
    return null;
  if (requestedType !== undefined && !sourceTypes.has(requestedType))
    sourceError('物料来源类型无效，请选择采购、自制或外协');
  if (requestedId !== undefined && normalizeId(requestedId) === null)
    sourceError('请选择有效的物料来源');
  if (requestedName !== undefined && (typeof requestedName !== 'string' || !requestedName.trim()))
    sourceError('请选择有效的物料来源名称或代码');
  const [rows] = await connection.query(
    `SELECT ${MATERIAL_SOURCE_COLUMNS} FROM material_sources WHERE status = 1 AND deleted_at IS NULL ORDER BY id${lock ? ' FOR UPDATE' : ''}`
  );
  let candidates = rows;
  if (requestedId !== undefined)
    candidates = candidates.filter((row) => normalizeId(row.id) === normalizeId(requestedId));
  if (requestedName !== undefined) {
    const name = normalized(requestedName);
    const exact = candidates.filter(
      (row) => normalized(row.name) === name || normalized(row.code) === name
    );
    if (exact.length) candidates = exact;
    else {
      const alias = /^(?:采购|採購|外购|外購|购买|購買|PURCHASE)$/i.test(name)
        ? 'external'
        : /^(?:自制|自製|自产|自產|MAKE)$/i.test(name)
          ? 'internal'
          : /^(?:外协|外協|委外|OUTSOURCE)$/i.test(name)
            ? 'outsourced'
            : null;
      candidates = alias ? candidates.filter((row) => row.type === alias) : [];
    }
  }
  if (requestedType !== undefined)
    candidates = candidates.filter((row) => row.type === requestedType);
  if (requestedType === 'external') candidates = candidates.filter(isPurchasedSource);
  if (requestedId === undefined && requestedName === undefined && reference?.material_source_id) {
    const inherited = candidates.find(
      (row) => normalizeId(row.id) === normalizeId(reference.material_source_id)
    );
    if (inherited) candidates = [inherited];
  }
  if (!candidates.length)
    sourceError('物料来源不存在、已停用或与所选来源类型不一致，请维护基础资料');
  if (candidates.length > 1)
    sourceError(
      '存在多个适用物料来源，请明确来源名称或代码',
      'AMBIGUOUS_MATERIAL_SOURCE',
      candidates
    );
  if (!sourceTypes.has(candidates[0].type)) sourceError('所选物料来源缺少有效类型，请维护基础资料');
  return candidates[0];
}

module.exports = {
  isPurchasedSource,
  materialCatalogueScope,
  scoreMaterialCreationReference,
  loadMaterialSources,
  isVerifiedPurchasedMaterialCreation,
  resolveMaterialSourceSelection,
};
