const CREATE = 'create_material';
const COPY = 'clone_material_and_bom';
const LABELS = Object.freeze({
  finished_goods: '产成品',
  semi_finished: '半成品',
  component: '零部件',
  raw_material: '原材料',
  packaging: '包装物',
});
const ALIASES = Object.freeze({
  finished_product: 'finished_goods',
  finished: 'finished_goods',
  product: 'finished_goods',
  semi: 'semi_finished',
  semi_finished_goods: 'semi_finished',
  raw: 'raw_material',
  raw_materials: 'raw_material',
  package: 'packaging',
  packing: 'packaging',
  packaging_material: 'packaging',
  packaging_materials: 'packaging',
  part: 'component',
  parts: 'component',
  auxiliary: 'component',
  产成品: 'finished_goods',
  成品: 'finished_goods',
  半成品: 'semi_finished',
  零部件: 'component',
  零件: 'component',
  原材料: 'raw_material',
  原料: 'raw_material',
  包装物: 'packaging',
  包装材料: 'packaging',
});
const ARCHIVE_TYPES = new Set(['component', 'raw_material', 'packaging']);

function normalizeMaterialType(value) {
  if (typeof value !== 'string') return null;
  const type = value.trim().toLowerCase();
  if (Object.hasOwn(LABELS, type)) return type;
  return Object.hasOwn(ALIASES, type) ? ALIASES[type] : null;
}

function materialTypeLabel(value) {
  return LABELS[normalizeMaterialType(value)] || '物料';
}

function getMaterialCreationToolChoices(intent = {}) {
  if (intent?.bomAction === 'copy') return [COPY];
  if (intent?.bomAction === 'archive') return [CREATE];
  if (ARCHIVE_TYPES.has(normalizeMaterialType(intent?.materialType))) return [CREATE];
  return [COPY, CREATE];
}

// Material kind, procurement source and an explicit engineering request are
// independent facts. Missing BOM data never implies a purchased material.
function selectMaterialCreationTool(intent = {}, facts = {}) {
  if (intent?.bomAction === 'copy') return COPY;
  if (intent?.bomAction === 'archive') return CREATE;
  if (
    ARCHIVE_TYPES.has(normalizeMaterialType(intent?.materialType)) ||
    ARCHIVE_TYPES.has(normalizeMaterialType(facts?.materialType))
  )
    return CREATE;
  if (facts?.purchased === true) return CREATE;
  return facts?.hasBom === true ? COPY : CREATE;
}

module.exports = {
  normalizeMaterialType,
  materialTypeLabel,
  getMaterialCreationToolChoices,
  selectMaterialCreationTool,
};
