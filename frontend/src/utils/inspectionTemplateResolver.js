export const isGeneralInspectionTemplate = (template) => {
  const flag = template?.isGeneral
  return flag === true || flag === 1 || flag === '1' || flag === 'true'
}

export const getTemplateItems = (template) => {
  if (!template) return []
  if (Array.isArray(template.items)) return template.items
  if (Array.isArray(template.InspectionItems)) return template.InspectionItems
  return []
}

const getTemplateId = (template) => Number(template?.id) || 0
const getTemplatePriority = (template) => {
  const priority = Number(template?.priority)
  return Number.isFinite(priority) && priority > 0 ? priority : 100
}
const isDefaultInspectionTemplate = (template) => (
  template?.isDefault === true ||
  template?.isDefault === 1 ||
  template?.isDefault === '1' ||
  template?.isDefault === 'true'
)

export const compareInspectionTemplates = (left, right) => {
  const defaultDiff = Number(isDefaultInspectionTemplate(right)) - Number(isDefaultInspectionTemplate(left))
  if (defaultDiff !== 0) return defaultDiff

  const priorityDiff = getTemplatePriority(left) - getTemplatePriority(right)
  if (priorityDiff !== 0) return priorityDiff

  return getTemplateId(right) - getTemplateId(left)
}

export const resolveEffectiveInspectionTemplates = (templates = []) => {
  const activeTemplates = templates
    .filter(Boolean)
    .filter((template) => getTemplateItems(template).length > 0)
  const specificTemplates = activeTemplates
    .filter((template) => !isGeneralInspectionTemplate(template))
    .sort(compareInspectionTemplates)
  const generalTemplates = activeTemplates
    .filter(isGeneralInspectionTemplate)
    .sort(compareInspectionTemplates)

  return specificTemplates.length > 0 ? specificTemplates : generalTemplates
}

export const getDefaultInspectionTemplate = (templates = []) => (
  resolveEffectiveInspectionTemplates(templates)[0] || null
)

export const mapTemplateItemsToInspectionItems = (items = []) => items.map((item) => ({
  id: item.id,
  itemName: item.itemName || '',
  standard: item.standard || '',
  method: item.method || '',
  type: item.type || item.typeName || 'other',
  isCritical: item.isCritical === true || item.isCritical === 1,
  dimensionValue: item.dimensionValue ?? null,
  toleranceUpper: item.toleranceUpper ?? null,
  toleranceLower: item.toleranceLower ?? null,
  actualValue: '',
  result: '',
  remarks: ''
}))

export const getTemplateSourceText = (template) => {
  if (!template) return ''
  return `${isGeneralInspectionTemplate(template) ? '通用模板' : '产品专用模板'}：${template.templateName || ''}`
}
