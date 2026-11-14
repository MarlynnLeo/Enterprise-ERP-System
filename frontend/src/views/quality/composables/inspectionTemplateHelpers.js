import { formatDateTime } from '@/utils/helpers/dateUtils'
import { normalizeBoolean, isGeneralTemplate as isGeneralTemplateUtil } from '@/utils/inspectionValidation'

export const parseMaterialTypes = (value) => {
  if (Array.isArray(value)) {
    return value.filter(Boolean);
  }
  if (value === null || value === undefined || value === '') {
    return [];
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.filter(Boolean) : [parsed].filter(Boolean);
    } catch {
      return [];
    }
  }
  return [value].filter(Boolean);
};
export const normalizeTemplateListResponse = (response) => {
  const payload = response?.data;
  const source = payload?.success === true && payload.data !== undefined ? payload.data : payload;

  if (Array.isArray(source)) {
    return { list: source, total: Number(payload?.total ?? source.length) || 0 };
  }

  if (source && typeof source === 'object') {
    const list = source.rows || source.list || source.items || source.data;
    if (Array.isArray(list)) {
      return {
        list,
        total: Number(source.count ?? source.total ?? payload?.total ?? list.length) || 0,
      };
    }
  }

  return { list: [], total: 0 };
};
export const normalizeTemplateRow = (template) => {
  const materialTypes = parseMaterialTypes(template.materialTypes);
  const inspectionItems = Array.isArray(template.InspectionItems) ? template.InspectionItems : [];
  const items = Array.isArray(template.items) ? template.items : [];
  const normalizedTemplate = {
    ...template,
    materialTypes: materialTypes,
    items_count: template.items_count ?? (inspectionItems.length || items.length || 0),
  };

  return {
    ...normalizedTemplate,
    isGeneral: isGeneralTemplateUtil(normalizedTemplate),
    isDefault: normalizeBoolean(normalizedTemplate.isDefault),
    priority: Number(normalizedTemplate.priority) || 100,
  };
};

export const normalizePickerMaterial = (material = {}) => ({
  ...material,
  id: material.id ?? material.materialId,
  code: material.code || material.materialCode || '',
  name: material.name || material.materialName || '',
  specs: material.specs || material.specification || material.materialSpecs || '',
  unitName: material.unitName || material.unit || '',
});

export const materialIdKey = (id) => {
  if (id === null || id === undefined || id === '') return '';
  return String(id);
};

export const dedupeMaterialIds = (values) => {
  const seen = new Set();
  return parseMaterialTypes(values).filter((id) => {
    const key = materialIdKey(id);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export const getStatusType = (status) => {
  const statusMap = {
    active: 'success',
    inactive: 'warning',
    draft: 'info',
  };
  return statusMap[status] || 'info';
};
// 获取状态文本
export const getStatusText = (status) => {
  const statusMap = {
    active: '启用',
    inactive: '停用',
    draft: '草稿',
  };
  return statusMap[status] || status;
};

export const isGeneralTemplate = isGeneralTemplateUtil

export const getItemsCount = (row) => {
  // 检查不同的数据结构可能性
  if (row.itemsCount !== undefined) {
    return row.itemsCount;
  }

  if (row.InspectionItems && Array.isArray(row.InspectionItems)) {
    return row.InspectionItems.length;
  }

  if (row.items && Array.isArray(row.items)) {
    return row.items.length;
  }

  // 返回默认值
  return 0;
};
// 日期格式化
export const formatDate = (date) => formatDateTime(date);
