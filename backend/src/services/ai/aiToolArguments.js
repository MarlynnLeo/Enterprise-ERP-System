const { normalizeMaterialType } = require('./AIMaterialCreationPolicy');
const aliases = Object.freeze({
  query_materials: {
    materialType: ['material_type'],
    hasBom: ['has_bom'],
  },
  query_product_bom_details: {
    productKeyword: ['product_code', 'productCode', 'model'],
    bomId: ['bom_id'],
    targetMaterialKeyword: ['materialKeyword', 'material_code', 'materialCode'],
  },
  clone_material_and_bom: {
    materialType: ['material_type'],
    categoryKeyword: ['category_keyword', 'categoryName', 'categoryCode'],
    managerKeyword: ['manager_keyword', 'managerName', 'managerUsername'],
    sourceProductKeyword: [
      'sourceModel',
      'sourceCode',
      'source_code',
      'sourceKeyword',
      'productKeyword',
    ],
    newSpecs: ['newModel', 'specs', 'model', 'new_specs'],
    materialSourceType: ['material_source_type'],
    materialSource: ['material_source'],
    customMaterialKeyword: ['materialKeyword'],
    customQuantity: ['quantity'],
  },
  create_material: {
    materialType: ['material_type'],
    categoryKeyword: ['category_keyword', 'categoryName', 'categoryCode'],
    managerKeyword: ['manager_keyword', 'managerName', 'managerUsername'],
    name: ['materialName'],
    specs: ['model', 'specification', 'newSpecs'],
    unitName: ['unit_name', 'unit'],
    safetyStock: ['safety_stock'],
    materialSourceType: ['material_source_type'],
    materialSource: ['material_source'],
    referenceMaterialKeyword: ['referenceMaterialCode', 'referenceModel', 'referenceCode'],
  },
  replace_bom_material: {
    productKeyword: ['product_code', 'productCode', 'model'],
    bomId: ['bom_id'],
    oldMaterialKeyword: ['oldMaterial', 'old_material', 'sourceMaterial', 'from'],
    oldMaterialKeywords: ['oldMaterials', 'old_materials', 'sourceMaterials'],
    allOccurrences: ['all_occurrences'],
    newMaterialKeyword: ['newMaterial', 'new_material', 'targetMaterial', 'to'],
    referenceProductKeyword: [
      'referenceProduct',
      'reference_product',
      'sourceProduct',
      'refProduct',
    ],
    quantity: ['newQuantity'],
  },
  delete_bom_material: {
    productKeyword: ['product_code', 'productCode', 'model'],
    bomId: ['bom_id'],
    materialKeyword: ['material_code', 'materialCode', 'material', 'target', 'deleteMaterial'],
  },
  update_bom_material_quantity: {
    productKeyword: ['product_code', 'productCode', 'model'],
    bomId: ['bom_id'],
    materialKeyword: ['material_code', 'materialCode', 'material', 'target'],
    newQuantity: ['quantity'],
  },
  add_bom_material: {
    productKeyword: ['product_code', 'productCode', 'model'],
    bomId: ['bom_id'],
    materialKeyword: ['material_code', 'materialCode', 'material', 'target'],
  },
  create_purchase_requisition: {
    materialKeyword: ['material_code', 'materialCode', 'material', 'keyword'],
    quantity: ['qty'],
  },
  delete_purchase_requisition: {
    requisitionNumber: ['requisition_number', 'order_no', 'prNumber'],
  },
});

function normalizeToolArguments(name, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return input;
  const args = { ...input };
  for (const [canonical, names] of Object.entries(aliases[name] || {})) {
    for (const alias of names) {
      if (!Object.hasOwn(args, alias)) continue;
      if (args[canonical] !== undefined && args[canonical] !== args[alias]) return null;
      args[canonical] = args[alias];
      delete args[alias];
    }
  }
  if (
    ['clone_material_and_bom', 'create_material', 'query_materials'].includes(name) &&
    args.materialType !== undefined
  ) {
    const type = normalizeMaterialType(args.materialType);
    if (type) args.materialType = type;
  }
  return args;
}

module.exports = { normalizeToolArguments };
