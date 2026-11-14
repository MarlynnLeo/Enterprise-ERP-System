import dayjs from 'dayjs'
import { baseDataApi, systemApi } from '@/api'
import { parseQuantity } from '@/utils/helpers/quantity'
import { parseDataObject, parseListData } from '@/utils/responseParser'
import { getProductionStatusText, getProductionStatusColor, PRODUCTION_STATUS_KEYS, PRODUCTION_PLAN_CANCELABLE_STATUSES, PRODUCTION_PLAN_PUSHABLE_STATUSES } from '@/constants/systemConstants'

export const BATCH_MATERIAL_QUERY_LIMIT = 100

export const chunkArray = (items, size) => {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

export const formatPlanDate = value => {
  if (value == null || value === '') return null
  const date = dayjs(value)
  if (!date.isValid()) return undefined
  const formatted = date.format('YYYY-MM-DD')
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value !== formatted) return undefined
  return formatted
}

export const getStatusType = (status) => {
  return getProductionStatusColor(status)
}

export const getStatusText = (status) => {
  return getProductionStatusText(status)
}

export const getStatusClass = (status) => {
  if (status === PRODUCTION_STATUS_KEYS.IN_PROGRESS) return 'status-in-progress'
  if (status === PRODUCTION_STATUS_KEYS.INSPECTION) return 'status-inspection'
  return ''
}

export const getPushedQuantity = row => Number(row?.pushedQuantity ?? row?.pushed_quantity ?? 0) || 0

export const getRemainingQuantity = row => Math.max(0, (Number(row?.quantity) || 0) - getPushedQuantity(row))

export const canPushDownPlan = (row) => (
  PRODUCTION_PLAN_PUSHABLE_STATUSES.includes(row.status) &&
  getRemainingQuantity(row) > 0
)

export const canEditPlan = (row) => row.status === PRODUCTION_STATUS_KEYS.DRAFT

export const canDeletePlan = canEditPlan

export const canCancelPlan = (row) => PRODUCTION_PLAN_CANCELABLE_STATUSES.includes(row.status)

export const resolvePlanProductionGroup = async row => {
  try {
    const product = parseDataObject(await baseDataApi.getMaterial(row.productId), { enableLog: false })
    if (!product?.productionGroupId) return '未分配'
    const departments = parseListData(await systemApi.getDepartments(), { enableLog: false })
    return departments.find(department => String(department.id) === String(product.productionGroupId))?.name || '未分配'
  } catch {
    return '未分配'
  }
}

export const getLevelTagType = (level) => {
  const l = level || 1;
  if (l === 1) return 'primary';
  if (l === 2) return 'warning';
  return 'danger';
};

export const getLevelTagClass = (level) => {
  const l = level || 1
  if (l === 2) return 'level-tag-l2'
  if (l >= 3) return 'level-tag-l3'
  return ''
}

export const getSpecification = (item) => {
  if (!item) return '';
  return item.specs || item.specification || item.materialSpecs || item.spec || item.standard || '';
};

export const setSpecification = (obj, specValue) => {
  if (!specValue || !obj) return obj;
  obj.specs = specValue;
  obj.specification = specValue;
  obj.material_specs = specValue;
  obj.spec = specValue;
  obj.standard = specValue;
  return obj;
};

export const standardizeMaterialData = (material, materialInfo = null) => {
  if (!material) {
    return {};
  }

  // 尝试从物料信息中获取规格
  let specs = '';
  if (materialInfo && materialInfo.specs) {
    specs = materialInfo.specs;
  }

  // 使用通用函数获取规格信息
  const specValue = specs || getSpecification(material);

  // 提取库存数量和需求数量，确保为数字类型
  const stockQty = parseQuantity(material.stockQuantity || 0);
  const requiredQty = parseQuantity(material.requiredQuantity || 0);


  // 基础字段标准化
  const result = {
    ...material,
    // ID字段标准化 - 确保所有可能的ID字段都有值
    id: material.materialId || material.id,
    materialId: material.materialId || material.id,
    material_id: material.materialId || material.id,
    // 规格字段标准化 - 确保所有可能的规格字段都有相同的值
    specs: specValue,
    specification: specValue,
    material_specs: specValue,
    spec: specValue,
    standard: specValue,
    // 数量字段标准化 - 确保存储为数字类型
    required_quantity: requiredQty,
    requiredQuantity: requiredQty,
    stock_quantity: stockQty,
    stockQuantity: stockQty,
    bomPath: material.bomPath || '',
    bom_path: material.bomPath || '',
    bomPaths: material.bomPaths || [],
    parentMaterialId: material.parentMaterialId || null,
    parent_material_id: material.parentMaterialId || null,
    isLeaf: material.isLeaf ?? material.is_leaf ?? true,
    is_leaf: material.isLeaf ?? material.is_leaf ?? true
  };


  return result;
};

export const collectPurchaseStatusMaterialIds = (plan) => {
  const materials = plan?.materials || [];
  const ids = new Set();
  materials.forEach((material) => {
    const materialId = material.materialId || material.id;
    if (materialId) ids.add(String(materialId));
    const missingMaterials = material.substitutionInfo?.missingMaterials || [];
    missingMaterials.forEach((missing) => {
      const missingId = missing.materialId || missing.id;
      if (missingId) ids.add(String(missingId));
    });
  });
  return [...ids];
};

export const formatMaterialForDisplay = (material) => {
  return {
    ...material,
    name: material.name || material.materialName || '未知物料',
    code: material.code || material.materialCode || '',
    specs: getSpecification(material),
    specification: getSpecification(material),
    unit: material.unit || material.unitName || ''
  };
};
