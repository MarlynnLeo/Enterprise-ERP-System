import { normalizeAiReceiptGuardFlags } from './aiReceiptBoundary';
import { normalizeMaterialType } from './materialTypes';

const materialTypeLabels = Object.freeze({
  finished_goods: '成品', semi_finished: '半成品', component: '零部件',
  raw_material: '原材料', packaging: '包装物',
  semi_finished_goods: '半成品', raw_materials: '原材料',
});
export function getAiMaterialTypeLabel(value) {
  if (typeof value !== 'string') return '';
  const type = normalizeMaterialType(value.trim().toLowerCase());
  return Object.hasOwn(materialTypeLabels, type) ? materialTypeLabels[type] : '';
}
export function getAiNewMaterialLabel(value) {
  const label = getAiMaterialTypeLabel(value);
  return label ? `新增${label}` : '新物料';
}

const record = value => value && typeof value === 'object' && !Array.isArray(value);
const scalar = value => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const aliases = keys => [...new Set(keys.flatMap(key => [key, key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`)]))];

/** Group saved material receipts without changing the shared operation state. */
export function buildAiMaterialCreationForm(result, state, operationStatus, { factsFrom, cellValue }) {
  const receiptFlags = normalizeAiReceiptGuardFlags(result);
  const executed = result?.executed === true || (result?.executed === undefined &&
    !result?.operationId && !result?.data?.operationId && !result?.data?.operation_id);
  if (result?.type !== 'material_created' || result.success !== true || !executed ||
    !['completed', 'draft'].includes(state?.code) ||
    result.requiresConfirmation || result.confirmationRequired || result.awaitingConfirmation ||
    result.status === 'pending_confirmation' || result.outcomeUnknown || result.outcome === 'unknown' ||
    result.transactionCommitted === false || result.transactionCommitted === null ||
    Object.hasOwn(result, 'confirmationToken') || Object.hasOwn(result, 'expiresAt') ||
    ['unknown', 'rejected', 'unavailable'].includes(operationStatus?.outcome) ||
    receiptFlags.isConsensus || result.candidates?.length || !record(result.data)) return null;
  const data = { ...result.data };
  if (normalizeAiReceiptGuardFlags(data).isConsensus || data.candidates?.length ||
    !aliases(['code', 'materialCode', 'name', 'materialName', 'specs', 'specification'])
      .some(key => scalar(data[key]) && data[key] !== null && data[key] !== '')) return null;
  const read = (source, label, keys) => {
    const present = aliases(keys).filter(key => Object.hasOwn(source, key) && scalar(source[key]));
    const chosen = present.find(key => source[key] !== null && source[key] !== '') ?? present[0];
    if (chosen === undefined) return [];
    const value = keys[0] === 'materialType' && source[chosen] !== null && source[chosen] !== ''
      ? getAiMaterialTypeLabel(source[chosen]) || '未注明'
      : keys[0] === 'status' && [0, 1, '0', '1', true, false].includes(source[chosen])
      ? Number(source[chosen]) === 1 ? 'active' : 'inactive' : source[chosen];
    const field = { label, value: cellValue(value, keys[0]) };
    for (const key of present) delete source[key];
    return [field];
  };
  const identity = source => [
    ...read(source, '编码', ['code', 'materialCode']),
    ...read(source, '名称', ['name', 'materialName']),
    ...read(source, '规格', ['specs', 'specification', 'materialSpecs']),
    ...read(source, '单位', ['unit', 'unitName']),
    ...read(source, '物料类型', ['materialType']),
  ];
  const factGroups = [];
  const add = (key, title, fields) => { if (fields.length) factGroups.push({ key, title, fields }); };
  add('material', '基础资料', [
    ...identity(data),
    ...read(data, '安全库存', ['safetyStock']),
    ...read(data, '状态', ['status']),
  ]);
  add('settings', '分类与采购', [
    ...read(data, '物料分类', ['category', 'categoryName']),
    ...read(data, '产品分类', ['productCategory', 'productCategoryName']),
    ...read(data, '物料来源', ['materialSource', 'materialSourceName']),
    ...read(data, '仓库', ['location', 'locationName', 'warehouseName']),
    ...read(data, '检验方式', ['inspectionMethod', 'inspectionMethodName']),
    ...read(data, '供应商', ['supplier', 'supplierName']),
    ...read(data, '生产组', ['productionGroup', 'productionGroupName']),
    ...read(data, '负责人', ['manager', 'managerName']),
    ...read(data, '负责人账号', ['managerUsername']),
  ]);
  const reference = data.referenceMaterial ?? data.reference_material;
  if (record(reference)) {
    const referenceData = { ...reference };
    add('referenceMaterial', '参考物料（仅供建档参考）', [
      ...identity(referenceData), ...factsFrom(referenceData),
    ]);
  }
  if (record(reference) || reference == null) {
    delete data.referenceMaterial;
    delete data.reference_material;
  }
  add('creation', '建档说明', [
    ...read(data, '编码规则', ['codeRule']),
    ...read(data, 'BOM处理', ['bomAction']),
    ...read(data, '检验方式提醒', ['inspectionMethodWarning']),
    ...read(data, '备注', ['remark', 'remarks']),
  ]);
  add('additional', '其他建档资料', factsFrom(data));
  return { formKind: 'material', formLabel: '物料建档结果表单', factGroups, fullFactGroups: [], facts: [], fullFacts: [] };
}
