/**
 * customNavConstants.js
 * @description 常用导航与自定义菜单的核心配置与主题常量
 */

/**
 * 用户自定义导航在 LocalStorage 中的键前缀
 */
export const CUSTOM_NAV_STORAGE_PREFIX = 'erp_dashboard_custom_nav_'

/**
 * 常用导航最多允许固定的项目数量上限
 */
export const MAX_CUSTOM_NAV_LIMIT = 12

/**
 * 默认推荐的系统核心业务功能路径列表（作为首次使用或重置时的初始候选）
 */
export const DEFAULT_FAVORITE_PATHS = Object.freeze([
  '/sales/orders',      // 销售订单
  '/purchase/orders',   // 采购订单
  '/inventory/stock',   // 库存查询
  '/inventory/inbound', // 采购入库
  '/production/plan',   // 生产计划
  '/finance/vouchers',  // 财务凭证
  '/quality/incoming',  // 来料检验
  '/basedata/materials' // 物料管理
])

/**
 * 系统各顶级业务模块的视觉主题色配置表
 */
export const MODULE_THEME_MAP = Object.freeze({
  sales: {
    bg: 'color-mix(in srgb, #3b82f6 12%, transparent)',
    color: '#2563eb'
  },
  purchase: {
    bg: 'color-mix(in srgb, #f97316 12%, transparent)',
    color: '#ea580c'
  },
  inventory: {
    bg: 'color-mix(in srgb, #10b981 12%, transparent)',
    color: '#059669'
  },
  production: {
    bg: 'color-mix(in srgb, #06b6d4 12%, transparent)',
    color: '#0891b2'
  },
  quality: {
    bg: 'color-mix(in srgb, #8b5cf6 12%, transparent)',
    color: '#7c3aed'
  },
  finance: {
    bg: 'color-mix(in srgb, #eab308 12%, transparent)',
    color: '#ca8a04'
  },
  basedata: {
    bg: 'color-mix(in srgb, #6366f1 12%, transparent)',
    color: '#4f46e5'
  },
  system: {
    bg: 'color-mix(in srgb, #64748b 12%, transparent)',
    color: '#475569'
  },
  equipment: {
    bg: 'color-mix(in srgb, #14b8a6 12%, transparent)',
    color: '#0d9488'
  },
  hr: {
    bg: 'color-mix(in srgb, #ec4899 12%, transparent)',
    color: '#db2777'
  },
  default: {
    bg: 'color-mix(in srgb, #3b82f6 12%, transparent)',
    color: '#2563eb'
  }
})

/**
 * 根据路由路径解析其所属的模块标识
 * @param {string} path 路由路径，例如 '/sales/orders'
 * @returns {string} 模块标识，例如 'sales'
 */
export function resolveModuleKey(path) {
  if (!path || typeof path !== 'string') return 'default'
  const segment = path.split('/')[1] || ''
  return MODULE_THEME_MAP[segment] ? segment : 'default'
}

/**
 * 获取指定路由的主题配色方案
 * @param {string} path 路由路径
 * @returns {{ bg: string, color: string }}
 */
export function getModuleTheme(path) {
  const key = resolveModuleKey(path)
  return MODULE_THEME_MAP[key] || MODULE_THEME_MAP.default
}
