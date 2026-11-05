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
 * 系统智能推荐展示的默认项目数上限
 */
export const DEFAULT_RECOMMENDED_COUNT = 8

/**
 * 候选池失效时兜底提取的菜单项数
 */
export const FALLBACK_MENU_COUNT = 6

/**
 * 默认推荐的系统核心业务功能路径列表（作为首次使用或重置时的初始候选）
 */
export const DEFAULT_FAVORITE_PATHS = Object.freeze([
  '/sales/orders',      // 销售订单
  '/purchase/orders',   // 采购订单
  '/inventory/stock',   // 库存查询
  '/inventory/inbound', // 采购入库
  '/production/plan',   // 生产计划
  '/finance/gl/entries', // 财务凭证
  '/quality/incoming',  // 来料检验
  '/basedata/materials' // 物料管理
])

/**
 * 系统各顶级业务模块的视觉主题色配置表
 */
const moduleColors = {
  sales: 'blue', purchase: 'orange', inventory: 'green', production: 'teal',
  quality: 'purple', finance: 'yellow', basedata: 'indigo', system: 'gray',
  equipment: 'teal', hr: 'pink', dataoverview: 'blue', dashboard: 'blue', default: 'blue'
}

export const MODULE_THEME_MAP = Object.freeze(Object.fromEntries(
  Object.entries(moduleColors).map(([module, color]) => [module, Object.freeze({
    bg: `var(--ds-${color}-bg)`,
    color: `var(--ds-${color})`
  })])
))

/**
 * 根据路由路径或模块标识解析其所属的模块键名
 * @param {string} path 路由路径或模块标识，例如 '/sales/orders' 或 'sales'
 * @returns {string} 模块标识，例如 'sales'
 */
export function resolveModuleKey(path) {
  if (!path || typeof path !== 'string') return 'default'
  if (path === '/') return 'dashboard'
  const cleanPath = path.startsWith('/') ? path.slice(1) : path
  const segment = cleanPath.split('/')[0] || ''
  return MODULE_THEME_MAP[segment] ? segment : 'default'
}

/**
 * 获取指定路由或菜单节点的主题配色方案
 * @param {string|Object} target 路由路径或菜单树节点对象
 * @returns {{ bg: string, color: string }}
 */
export function getModuleTheme(target) {
  if (!target) return MODULE_THEME_MAP.default

  // 1. 若传入的是字符串路径或模块标识
  if (typeof target === 'string') {
    const key = resolveModuleKey(target)
    return MODULE_THEME_MAP[key] || MODULE_THEME_MAP.default
  }

  // 2. 若传入的是菜单节点对象
  if (typeof target === 'object') {
    if (target.path) {
      return getModuleTheme(target.path)
    }
    // 递归查找子节点中首个具有有效 path 的项
    if (Array.isArray(target.children) && target.children.length > 0) {
      const findChildPath = (nodes) => {
        for (const node of nodes) {
          if (node?.path && node.path !== '/') return node.path
          if (Array.isArray(node?.children) && node.children.length > 0) {
            const found = findChildPath(node.children)
            if (found) return found
          }
        }
        return null
      }
      const childPath = findChildPath(target.children)
      if (childPath) return getModuleTheme(childPath)
    }
    // 尝试根据 menuIndex 判断
    if (target.menuIndex) {
      return getModuleTheme(String(target.menuIndex))
    }
  }

  return MODULE_THEME_MAP.default
}

/**
 * 严格校验当前已认证用户是否拥有访问指定路径和菜单的完整权限
 * @param {string} path 目标路由路径
 * @param {Object} authStore 用户认证 Pinia Store
 * @param {Object} router Vue Router 实例
 * @param {Object} [menuNode] 菜单树节点对象
 * @returns {boolean}
 */
export function checkRoutePermission(path, authStore, router, menuNode = null) {
  if (!path || !authStore?.isAuthenticated || !authStore.permissionsLoaded || !router) return false
  try {
    const resolved = router.resolve(path)
    if (!resolved?.matched?.length || resolved.name === 'NotFound') return false
    const hasPermission = permission => !permission || authStore.isAdmin ||
      authStore.hasPermission(permission) || authStore.hasChildPermission(permission)
    // Use the same effective route metadata as the router guard. Child routes
    // can intentionally replace a parent's broad permission requirement.
    return hasPermission(menuNode?.permission || menuNode?.perms) && hasPermission(resolved.meta?.permission)
  } catch {
    return false
  }
}
