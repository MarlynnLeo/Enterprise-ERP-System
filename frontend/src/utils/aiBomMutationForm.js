import { normalizeAiReceiptGuardFlags } from './aiReceiptBoundary';

const mutationTypes = new Set([
  'bom_material_replaced', 'bom_quantity_updated', 'bom_material_added', 'bom_material_deleted',
]);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const scalar = value => ['string', 'number', 'boolean'].includes(typeof value);
const pick = (value, ...keys) => keys.map(key => value?.[key]).find(item => scalar(item) && item !== '');
const shown = value => typeof value === 'boolean' ? (value ? '是' : '否') : String(value);
const flag = value => [true, 1, '1', 'true'].includes(value) ? true :
  [false, 0, '0', 'false'].includes(value) ? false : value;
const fields = entries => entries.filter(([, value]) => scalar(value) && value !== '')
  .map(([label, value]) => ({ label, value: shown(value) }));
const identityFields = value => fields([
  ['物料编码', pick(value, 'code', 'materialCode', 'material_code', 'productCode', 'product_code')],
  ['物料名称', pick(value, 'name', 'materialName', 'material_name', 'productName', 'product_name')],
  ['规格', pick(value, 'specs', 'specification', 'materialSpecs', 'material_specs', 'productSpecs', 'product_specs')],
  ['单位', pick(value, 'unit', 'unitName', 'unit_name')],
]);
const statusLabels = {
  draft: '草稿', unapproved: '未审核', approved: '已审核', rejected: '已驳回',
  pending: '待审核', active: '启用', inactive: '停用', 1: '启用', 0: '停用',
};
const statusValue = value => value === undefined ? undefined : statusLabels[value] || '待核对';
const materialMetadata = (value, replacementUnit) => fields([
  ['层级', pick(value, 'level')],
  ['基数', pick(value, 'baseQuantity', 'base_quantity')],
  ['引用子BOM', flag(pick(value, 'hasSubBom', 'has_sub_bom'))],
  ['引用BOM编号', pick(value, 'refBomId', 'ref_bom_id')],
  ['本次替换单台用量', pick(value, 'replacementQuantity', 'replacement_quantity')],
  ['替换用量单位', pick(value, 'replacementQuantity', 'replacement_quantity') !== undefined ? replacementUnit : undefined],
  ['位置', pick(value, 'position')],
  ['关键件', flag(pick(value, 'isCritical', 'is_critical'))],
  ['备注', pick(value, 'remark', 'remarks')],
]);

/** Format saved BOM receipts only; operation state remains owned by the shared renderer. */
export function buildAiBomMutationForm(result, state, operationStatus = {}) {
  const receiptFlags = normalizeAiReceiptGuardFlags(result);
  const executed = result?.executed === true ||
    (result?.executed === undefined && !result?.operationId && !result?.data?.operationId && !result?.data?.operation_id);
  if (!mutationTypes.has(result?.type) || result.success !== true || !executed ||
    result.requiresConfirmation || result.confirmationRequired || result.awaitingConfirmation ||
    result.status === 'pending_confirmation' || result.outcomeUnknown || result.outcome === 'unknown' ||
    !['completed', 'draft'].includes(state?.code) ||
    ['unknown', 'rejected', 'unavailable'].includes(operationStatus.outcome) ||
    receiptFlags.isConsensus || result.candidates?.length || !record(result.data)) return null;
  const data = result.data;
  if (normalizeAiReceiptGuardFlags(data).isConsensus || data.candidates?.length) return null;
  const replaced = result.type === 'bom_material_replaced';
  const originalArray = data.oldMaterials ?? data.old_materials;
  const originals = Array.isArray(originalArray) && originalArray.some(record)
    ? originalArray.filter(record) : [data.oldMaterial ?? data.old_material].filter(record);
  const replacement = data.newMaterial ?? data.new_material;
  const product = data.product;
  if (!pick(data, 'bomId', 'bom_id') && !identityFields(product).length &&
    ![replacement, ...originals, data.material, data.addedMaterial, data.removedMaterial].some(value => identityFields(value).length)) return null;
  const factGroups = [], fullFactGroups = [];
  const add = (groups, key, title, values) => {
    if (values.length) groups.push({ key, title, fields: values });
  };
  add(factGroups, 'bom', 'BOM信息', fields([
    ['BOM编号', pick(data, 'bomId', 'bom_id')],
    ['BOM版本', pick(data, 'version')],
    ['BOM状态', statusValue(pick(data, 'bomStatus', 'bom_status', 'status'))],
    ['审核状态', statusValue(pick(data, 'approvalStatus', 'approval_status'))],
    ['子件项数', pick(data, 'itemsCount', 'items_count', 'detailsCount', 'details_count', 'totalItems', 'total_items')],
  ]));
  add(factGroups, 'product', '成品信息', identityFields(product).map(field => ({
    ...field, label: field.label === '物料编码' ? '成品编码' : field.label === '物料名称' ? '成品名称' : field.label,
  })));
  if (replaced) {
    originals.forEach((material, index) => {
      add(factGroups, `oldMaterial-${index}`, originals.length > 1 ? `替换前物料 ${index + 1}` : '替换前物料', [
        ...identityFields(material),
        ...fields([['原单台用量', pick(material, 'quantity', 'oldQuantity', 'old_quantity', 'unitQuantity', 'unit_quantity', 'unitQty')]]),
      ]);
      add(fullFactGroups, `oldMaterialDetails-${index}`, `原物料结构信息${originals.length > 1 ? ` ${index + 1}` : ''}`,
        materialMetadata(material, pick(replacement, 'unit', 'unitName', 'unit_name')));
    });
    add(factGroups, 'newMaterial', '替换后物料', [
      ...identityFields(replacement),
      ...fields([['替换后合计单台用量', pick(data, 'finalQuantity', 'final_quantity') ?? pick(replacement, 'quantity', 'unitQuantity', 'unit_quantity')]]),
    ]);
    const positions = data.replacementGroups ?? data.replacement_groups;
    if (Array.isArray(positions)) positions.filter(record).forEach((position, index) => {
      add(fullFactGroups, `replacementGroup-${index}`, `替换位置 ${index + 1}`, fields([
        ['位置', pick(position, 'position')],
        ['位置合计单台用量', pick(position, 'quantity', 'unitQuantity', 'unit_quantity', 'unitQty')],
        ['单位', pick(position, 'unit', 'unitName', 'unit_name') ?? pick(replacement, 'unit', 'unitName', 'unit_name')],
        ['关键件', flag(pick(position, 'isCritical', 'is_critical'))],
        ['层级', pick(position, 'level')],
        ['基数', pick(position, 'baseQuantity', 'base_quantity')],
        ['合并明细数', pick(position, 'mergedCount', 'merged_count')],
        ['备注', pick(position, 'remark', 'remarks')],
      ]));
    });
  } else if (result.type === 'bom_quantity_updated') {
    add(factGroups, 'material', '调整物料', [
      ...identityFields({ materialCode: data.materialCode, materialName: data.materialName, unit: data.unit, ...data.material }),
      ...fields([['原单台用量', pick(data, 'oldQuantity', 'old_quantity')], ['调整后单台用量', pick(data, 'newQuantity', 'new_quantity')]]),
    ]);
  } else {
    const added = result.type === 'bom_material_added';
    const material = added ? data.addedMaterial ?? data.added_material : data.removedMaterial ?? data.removed_material;
    add(factGroups, added ? 'addedMaterial' : 'removedMaterial', added ? '新增物料' : '移除物料', [
      ...identityFields(material),
      ...fields([[added ? '添加后合计单台用量' : '移除BOM用量', added ? pick(data, 'finalQuantity', 'final_quantity') ?? pick(material, 'quantity') : pick(material, 'quantity')]]),
    ]);
    add(fullFactGroups, 'materialDetails', '物料结构信息', materialMetadata(material));
  }
  const mode = pick(data, 'actionMode', 'action_mode');
  const modeLabels = {
    replaced: '替换子物料', merged: replaced ? '替换并合并同位置明细' : '合并已有子件用量', added: '新增子物料',
  };
  add(factGroups, 'processing', '处理结果', fields([
    ['处理方式', mode === undefined ? undefined : modeLabels[mode] || '待核对'],
    ['替换原件数', pick(data, 'replacedCount', 'replaced_count')],
    ['合并明细数', pick(data, 'mergedCount', 'merged_count')],
    ['移除子级明细数', pick(data, 'removedCount', 'removed_count')],
    ['剩余子件项数', pick(data, 'remainingCount', 'remaining_count')],
    ['由已审核版本派生草稿', flag(pick(data, 'draftDerived', 'draft_derived'))],
  ]));
  add(factGroups, 'referenceProduct', '参考产品', identityFields(data.referenceProduct ?? data.reference_product).map(field => ({
    ...field, label: field.label === '物料编码' ? '产品编码' : field.label === '物料名称' ? '产品名称' : field.label,
  })));
  return {
    formKind: 'bom', formLabel: 'BOM保存结果', formVariant: replaced && originals.length === 1 ? 'single-replacement' : '',
    fullFactLabel: '更多BOM结构信息', factGroups, fullFactGroups, facts: [], fullFacts: [],
    consumedCollections: ['oldMaterials', 'replacementGroups'],
  };
}
