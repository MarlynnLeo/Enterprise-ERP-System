/**
 * 物料销售价/采购成本价/库存货值可见性 — 与电脑端及后端 desensitizer SSOT 对齐
 */
export const MASKED_PRICE = '***'

export const SALES_PRICE_VIEW_PERMISSIONS = [
  'finance:price:view',
  'finance:pricing:view',
  'finance:cost:view',
  'sales:price:view',
  'basedata:materials:view_price'
]

export const PURCHASE_COST_VIEW_PERMISSIONS = [
  'finance:price:view',
  'finance:pricing:view',
  'finance:cost:view',
  'purchase:price:view',
  'basedata:materials:view_cost'
]

export const MATERIAL_PRICE_VIEW_PERMISSIONS = [
  'finance:price:view',
  'finance:pricing:view',
  'finance:cost:view',
  'purchase:price:view',
  'sales:price:view',
  'basedata:materials:view_price',
  'basedata:materials:view_cost'
]

export const PRICE_VIEW_PERMISSIONS = [
  ...MATERIAL_PRICE_VIEW_PERMISSIONS,
  'inventory:value:view'
]

export const INVENTORY_VALUE_VIEW_PERMISSIONS = PRICE_VIEW_PERMISSIONS

export const MATERIAL_PRICE_UPDATE_PERMISSIONS = [
  'finance:price:update',
  'finance:pricing:update',
  'finance:cost:update',
  'purchase:price:update',
  'sales:price:update',
  'inventory:value:update'
]

export const SALES_PRICE_UPDATE_PERMISSIONS = [
  'finance:price:update',
  'finance:pricing:update',
  'sales:price:update'
]

const checkAnyPermission = (permissionChecker, codes) => {
  if (typeof permissionChecker === 'function') {
    return codes.some((code) => Boolean(permissionChecker(code)))
  }
  if (permissionChecker && typeof permissionChecker.hasPermission === 'function') {
    return codes.some((code) => Boolean(permissionChecker.hasPermission(code)))
  }
  return false
}

export function isMaskedPriceValue(value) {
  return value === MASKED_PRICE || (typeof value === 'string' && value.trim() === MASKED_PRICE)
}

export function canViewSalesPrices(hasPermission) {
  return checkAnyPermission(hasPermission, MATERIAL_PRICE_VIEW_PERMISSIONS)
}

export function canViewPurchaseCosts(hasPermission) {
  return checkAnyPermission(hasPermission, MATERIAL_PRICE_VIEW_PERMISSIONS)
}

export function canViewInventoryValues(hasPermission) {
  return checkAnyPermission(hasPermission, INVENTORY_VALUE_VIEW_PERMISSIONS)
}

export function canViewMaterialPrices(hasPermission) {
  return checkAnyPermission(hasPermission, MATERIAL_PRICE_VIEW_PERMISSIONS)
}

export function canMaintainMaterialPrices(hasPermission) {
  return checkAnyPermission(hasPermission, MATERIAL_PRICE_UPDATE_PERMISSIONS)
}

export function canUpdateSalesPrices(hasPermission) {
  return checkAnyPermission(hasPermission, MATERIAL_PRICE_UPDATE_PERMISSIONS)
}

export function formatMaskedPrice(value, canView, formatCurrency) {
  if (!canView || isMaskedPriceValue(value)) return MASKED_PRICE
  if (value === undefined || value === null || value === '') return '-'
  const number = Number(value)
  if (!Number.isFinite(number)) return '-'
  if (typeof formatCurrency === 'function') return formatCurrency(number)
  return `¥${number.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}
