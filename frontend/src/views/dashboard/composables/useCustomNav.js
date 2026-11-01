/**
 * useCustomNav.js
 * @description 仪表盘常用导航菜单的状态管理与持久化组合式函数
 */
import { ref, computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useAuthStore } from '@/stores/auth'
import { usePermissionStore } from '@/stores/permissionStore'
import { getMenuLabel } from '@/utils/menuLabels'
import { getIconComponent } from '@/utils/menuIcons'
import {
  CUSTOM_NAV_STORAGE_PREFIX,
  MAX_CUSTOM_NAV_LIMIT,
  DEFAULT_FAVORITE_PATHS,
  getModuleTheme
} from './customNavConstants'

/**
 * 安全读取 LocalStorage 中的 JSON 数据
 * @param {string} key
 * @returns {any|null}
 */
function safeStorageGet(key) {
  if (typeof window === 'undefined' || !window.localStorage) return null
  try {
    const raw = window.localStorage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch (error) {
    console.error('[useCustomNav] 读取本地存储失败:', error)
    return null
  }
}

/**
 * 安全写入 LocalStorage
 * @param {string} key
 * @param {any} value
 * @returns {boolean}
 */
function safeStorageSet(key, value) {
  if (typeof window === 'undefined' || !window.localStorage) return false
  try {
    window.localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch (error) {
    console.error('[useCustomNav] 写入本地存储失败:', error)
    return false
  }
}

// 模块级单例共享状态，保证二级抽屉导航面板与配置弹窗之间 100% 响应式联动
const currentSavedPaths = ref([...DEFAULT_FAVORITE_PATHS])
const dialogVisible = ref(false)
const searchKeyword = ref('')
const editingPaths = ref([])

export function useCustomNav() {
  const { t } = useI18n()
  const authStore = useAuthStore()
  const permissionStore = usePermissionStore()

  // 严格基于当前已认证用户的专属持久化缓存键，实现多账号隔离
  const storageKey = computed(() => {
    const userId = authStore.user?.id || authStore.user?.username || 'anonymous'
    return `${CUSTOM_NAV_STORAGE_PREFIX}${userId}`
  })

  // 扁平化提取当前用户有权限访问的所有末级（叶子）功能节点
  const availableMenuItems = computed(() => {
    const rawTree = permissionStore.preparedMenuTree || []
    const flatList = []

    const traverse = (nodes, parentName = '') => {
      for (const node of nodes) {
        if (!node) continue
        const label = getMenuLabel(node, t) || node.name || ''
        const hasChildren = Array.isArray(node.children) && node.children.length > 0

        // 仅收录具有有效路径且非仪表盘根节点（/）的末级可操作页面
        if (node.path && node.path !== '/' && !hasChildren) {
          flatList.push({
            id: node.id || node.menuIndex || node.path,
            path: node.path,
            name: node.name || label,
            label,
            parentName,
            icon: node.icon,
            iconComponent: getIconComponent(node.icon),
            theme: getModuleTheme(node.path)
          })
        }

        if (hasChildren) {
          traverse(node.children, parentName ? `${parentName} / ${label}` : label)
        }
      }
    }

    traverse(rawTree)
    return flatList
  })

  // 路径到完整菜单对象的极速查找索引表
  const pathToMenuMap = computed(() => {
    const map = new Map()
    for (const item of availableMenuItems.value) {
      map.set(item.path, item)
    }
    return map
  })

  // 按一级业务模块分类分组的菜单列表，供自定义弹窗展示选择
  const groupedMenuItems = computed(() => {
    const items = availableMenuItems.value
    const groupsMap = new Map()

    for (const item of items) {
      const groupTitle = item.parentName ? item.parentName.split(' / ')[0] : '其他模块'
      if (!groupsMap.has(groupTitle)) {
        groupsMap.set(groupTitle, {
          title: groupTitle,
          items: []
        })
      }
      groupsMap.get(groupTitle).items.push(item)
    }

    return Array.from(groupsMap.values())
  })

  // 从本地存储或默认策略中同步加载并过滤当前用户的常用菜单
  const syncSavedConfig = () => {
    const key = storageKey.value
    const stored = safeStorageGet(key)

    if (Array.isArray(stored) && stored.length > 0) {
      // 菜单树已就绪时，进行严格的权限和有效性校验过滤
      if (pathToMenuMap.value.size > 0) {
        const validPaths = stored.filter(p => pathToMenuMap.value.has(p))
        if (validPaths.length > 0) {
          currentSavedPaths.value = validPaths
          return
        }
      } else {
        // 菜单树加载中，先信任本地存储以防页面闪烁
        currentSavedPaths.value = stored
        return
      }
    }

    // 若无本地配置或历史配置已无权限访问，根据当前菜单树推荐可用项
    if (pathToMenuMap.value.size > 0) {
      const defaults = DEFAULT_FAVORITE_PATHS.filter(p => pathToMenuMap.value.has(p))
      if (defaults.length > 0) {
        currentSavedPaths.value = defaults.slice(0, 8)
      } else {
        currentSavedPaths.value = availableMenuItems.value.slice(0, 6).map(item => item.path)
      }
    }
  }

  // 监听权限菜单就绪与用户切换，保证配置实时准确
  watch(
    [() => permissionStore.preparedMenuTree, () => authStore.user?.id],
    () => {
      syncSavedConfig()
    },
    { immediate: true, deep: true }
  )

  // 供视图直接渲染的常用功能列表对象
  const favoriteNavList = computed(() => {
    const list = []
    const map = pathToMenuMap.value
    for (const path of currentSavedPaths.value) {
      const item = map.get(path)
      if (item) {
        list.push(item)
      }
    }
    return list
  })

  // 打开常用配置弹窗
  const openConfigDialog = () => {
    editingPaths.value = [...currentSavedPaths.value]
    searchKeyword.value = ''
    dialogVisible.value = true
  }

  // 切换选中菜单项
  const toggleSelectMenu = (path) => {
    if (!path) return
    const index = editingPaths.value.indexOf(path)
    if (index >= 0) {
      editingPaths.value.splice(index, 1)
    } else {
      if (editingPaths.value.length >= MAX_CUSTOM_NAV_LIMIT) {
        ElMessage.warning(`最多可添加 ${MAX_CUSTOM_NAV_LIMIT} 个常用菜单`)
        return
      }
      editingPaths.value.push(path)
    }
  }

  // 上移排序
  const moveUp = (index) => {
    if (index <= 0) return
    const nextArr = [...editingPaths.value]
    const current = nextArr[index]
    nextArr[index] = nextArr[index - 1]
    nextArr[index - 1] = current
    editingPaths.value = nextArr
  }

  // 下移排序
  const moveDown = (index) => {
    if (index >= editingPaths.value.length - 1) return
    const nextArr = [...editingPaths.value]
    const current = nextArr[index]
    nextArr[index] = nextArr[index + 1]
    nextArr[index + 1] = current
    editingPaths.value = nextArr
  }

  // 从编辑列表中移除
  const removePath = (path) => {
    const index = editingPaths.value.indexOf(path)
    if (index >= 0) {
      editingPaths.value.splice(index, 1)
    }
  }

  // 二级导航抽屉列表上直接移除某常用项并同步持久化
  const directRemoveFavorite = (path) => {
    const nextPaths = currentSavedPaths.value.filter(p => p !== path)
    currentSavedPaths.value = nextPaths
    const success = safeStorageSet(storageKey.value, nextPaths)
    if (success) {
      ElMessage.success('已从常用导航中移除')
    }
  }

  // 重置为系统推荐默认
  const resetToDefault = () => {
    const defaults = DEFAULT_FAVORITE_PATHS.filter(p => pathToMenuMap.value.has(p))
    const finalDefaults = defaults.length > 0
      ? defaults.slice(0, 8)
      : availableMenuItems.value.slice(0, 6).map(item => item.path)

    editingPaths.value = [...finalDefaults]
  }

  // 保存配置并更新本地存储
  const saveConfig = () => {
    currentSavedPaths.value = [...editingPaths.value]
    const success = safeStorageSet(storageKey.value, currentSavedPaths.value)
    if (success) {
      ElMessage.success('常用导航设置已保存')
    } else {
      ElMessage.error('保存设置失败，请检查浏览器存储权限')
    }
    dialogVisible.value = false
  }

  return {
    dialogVisible,
    searchKeyword,
    editingPaths,
    favoriteNavList,
    availableMenuItems,
    groupedMenuItems,
    pathToMenuMap,
    maxLimit: MAX_CUSTOM_NAV_LIMIT,
    openConfigDialog,
    toggleSelectMenu,
    moveUp,
    moveDown,
    removePath,
    directRemoveFavorite,
    resetToDefault,
    saveConfig
  }
}
