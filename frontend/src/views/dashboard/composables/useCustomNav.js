import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus/es/components/message/index'
import { getMenuLabel } from '@/utils/menuLabels'
import { getIconComponent } from '@/utils/menuIcons'
import { MAX_CUSTOM_NAV_LIMIT, getModuleTheme } from './customNavConstants'
import { useCustomNavStore } from './useCustomNavStore'

export function useCustomNav() {
  const { t } = useI18n()
  const store = useCustomNavStore()
  const { dialogVisible, searchKeyword, editingPaths, saving } = storeToRefs(store)
  const availableMenuItems = computed(() => store.availableNodes.map(({ node, parents }) => {
    const label = getMenuLabel(node, t) || node.name || ''
    return {
      id: node.id || node.menuIndex || node.path,
      path: node.path,
      name: node.name || label,
      label,
      parentName: parents.map(parent => getMenuLabel(parent, t) || parent.name || '').join(' / '),
      groupTitle: parents.length ? getMenuLabel(parents[0], t) : '其他模块',
      icon: node.icon,
      iconComponent: getIconComponent(node.icon || 'icon-document'),
      theme: getModuleTheme(node.path)
    }
  }))
  const pathToMenuMap = computed(() => new Map(availableMenuItems.value.map(item => [item.path, item])))
  const favoriteNavList = computed(() => store.savedPaths.map(path => pathToMenuMap.value.get(path)).filter(Boolean))
  const groupedMenuItems = computed(() => {
    const groups = new Map()
    for (const item of availableMenuItems.value) {
      if (!groups.has(item.groupTitle)) groups.set(item.groupTitle, { title: item.groupTitle, items: [] })
      groups.get(item.groupTitle).items.push(item)
    }
    return [...groups.values()]
  })

  const openConfigDialog = () => {
    editingPaths.value = [...store.savedPaths]
    searchKeyword.value = ''
    dialogVisible.value = true
  }
  const removePath = (path) => {
    if (!saving.value) editingPaths.value = editingPaths.value.filter(item => item !== path)
  }
  const toggleSelectMenu = (path) => {
    if (saving.value) return
    if (editingPaths.value.includes(path)) return removePath(path)
    if (!pathToMenuMap.value.has(path)) return ElMessage.error('您没有权限添加此菜单')
    if (editingPaths.value.length >= MAX_CUSTOM_NAV_LIMIT) {
      return ElMessage.warning(`最多可添加 ${MAX_CUSTOM_NAV_LIMIT} 个常用菜单`)
    }
    editingPaths.value.push(path)
  }
  const move = (index, offset) => {
    const paths = editingPaths.value.filter(path => pathToMenuMap.value.has(path))
    const target = index + offset
    if (saving.value || !Number.isInteger(index) || index < 0 || index >= paths.length || target < 0 || target >= paths.length) return
    const current = paths[index]
    paths[index] = paths[target]
    paths[target] = current
    editingPaths.value = paths
  }
  const resetToDefault = () => {
    if (!saving.value) editingPaths.value = [...store.defaultPaths]
  }
  const reportSave = (result, message) => {
    if (result.stale) return
    if (result.cloudSaved) ElMessage.success(message)
    else if (result.localSaved) ElMessage.warning('设置已保存在本机，云端同步失败，请重试')
    else ElMessage.error('设置保存失败，请重试')
  }
  const directRemoveFavorite = async (path) => {
    if (!store.savedPaths.includes(path)) return
    const result = await store.persist(store.savedPaths.filter(item => item !== path))
    reportSave(result, '已从常用导航中移除')
  }
  const saveConfig = async () => {
    if (saving.value) return
    saving.value = true
    const result = await store.persist(editingPaths.value)
    if (result.stale) return
    saving.value = false
    reportSave(result, '常用导航设置已保存并同步至云端')
    if (result.cloudSaved) dialogVisible.value = false
  }

  return {
    dialogVisible, saving, searchKeyword, editingPaths, favoriteNavList,
    availableMenuItems, groupedMenuItems, pathToMenuMap, maxLimit: MAX_CUSTOM_NAV_LIMIT,
    openConfigDialog, toggleSelectMenu, moveUp: index => move(index, -1),
    moveDown: index => move(index, 1), removePath, directRemoveFavorite, resetToDefault, saveConfig
  }
}
