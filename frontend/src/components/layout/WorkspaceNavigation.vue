<template>
  <aside
    ref="navigationRoot"
    tabindex="-1"
    class="workspace-navigation"
    :class="{ 'is-collapsed': collapsed, 'is-mobile': mobile }"
    :aria-label="t('workspaceNavigation.navigation')"
  >
    <div class="workspace-rail">
      <div class="workspace-rail__brand" title="KACON ERP">
        <img src="../../assets/logo.svg" alt="KACON" />
      </div>
      <nav class="workspace-rail__modules" :aria-label="t('workspaceNavigation.modules')">
        <button
          v-for="item in modules"
          :key="item.menu.menuIndex"
          type="button"
          class="workspace-module"
          :class="{ 'is-selected': selectedModule?.menuIndex === item.menu.menuIndex }"
          :aria-pressed="selectedModule?.menuIndex === item.menu.menuIndex"
          :title="item.label"
          @click="selectModule(item.menu)"
        >
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ item.label }}</span>
        </button>
      </nav>
      <span class="workspace-rail__footer" aria-hidden="true">ERP</span>
    </div>

    <div class="workspace-panel">
      <div class="workspace-panel__brand">
        <div><strong>{{ t('workspaceNavigation.title') }}</strong><span>KACON ERP</span></div>
        <button
          v-if="mobile"
          type="button"
          class="workspace-panel__close"
          :aria-label="t('workspaceNavigation.close')"
          @click="$emit('close')"
        ><el-icon><Close /></el-icon></button>
      </div>
      <div class="workspace-panel__section">
        <h2 class="workspace-panel__title">{{ isDashboardModule ? '常用功能' : selectedLabel }}</h2>
        <span>{{ isDashboardModule ? `${filteredFavorites.length} 项` : t('workspaceNavigation.itemCount', { count: leafCount }) }}</span>
      </div>
      <label class="workspace-filter">
        <el-icon><Search /></el-icon>
        <input
          v-model="filter"
          type="search"
          :placeholder="isDashboardModule ? '搜索常用功能...' : t('workspaceNavigation.filterPlaceholder')"
          :aria-label="t('workspaceNavigation.filterLabel')"
        />
      </label>
      <nav class="workspace-panel__menu" :aria-label="isDashboardModule ? '常用功能' : selectedLabel">
        <!-- 仪表盘模块：专享展示常用功能列表，右侧直接显示页面，左侧面板保持不切走 -->
        <div v-if="isDashboardModule" class="workspace-dashboard-favorites">
          <ul class="app-menu-list favorites-menu-list" role="menu">
            <li
              v-for="item in filteredFavorites"
              :key="item.path"
              class="app-menu-node favorite-node"
              :class="{ 'is-active': isFavoriteActive(item.path) }"
              role="none"
            >
              <button
                type="button"
                class="app-menu-item app-menu-link"
                :class="{ 'is-active': isFavoriteActive(item.path) }"
                :aria-current="isFavoriteActive(item.path) ? 'page' : undefined"
                role="menuitem"
                :title="item.label"
                @click="navigateFavorite(item.path)"
              >
                <el-icon class="app-menu-icon" :style="{ color: item.theme.color }">
                  <component :is="item.iconComponent" />
                </el-icon>
                <span class="app-menu-label">{{ item.label }}</span>
              </button>
              <button
                type="button"
                class="favorite-remove-btn"
                title="从常用中移除"
                @click.stop="directRemoveFavorite(item.path)"
              >
                <el-icon><Close /></el-icon>
              </button>
            </li>

            <!-- 添加常用功能按钮 -->
            <li class="app-menu-node favorite-add-node" role="none">
              <button
                type="button"
                class="app-menu-item favorite-add-btn"
                role="menuitem"
                title="添加常用功能"
                @click="openConfigDialog"
              >
                <el-icon class="app-menu-icon add-icon"><Plus /></el-icon>
                <span class="app-menu-label">添加常用功能...</span>
              </button>
            </li>
          </ul>

          <div v-if="filter.trim() && filteredFavorites.length === 0" class="workspace-panel__empty">
            未匹配到相关常用功能
          </div>
        </div>

        <!-- 普通业务模块：展示原有层级树菜单 -->
        <template v-else>
          <SidebarMenu
            v-if="visibleMenus.length"
            :menus="visibleMenus"
            :active-path="activePath"
            :open-chain="openChain"
            :multiple="Boolean(filter.trim())"
            @navigate="$emit('navigate', $event)"
          />
          <p v-else class="workspace-panel__empty">
            {{ filter.trim() ? t('workspaceNavigation.noMatches') : t('workspaceNavigation.noMenus') }}
          </p>
        </template>
      </nav>
    </div>

    <!-- 自定义常用导航配置弹窗 -->
    <CustomNavDialog />
  </aside>
</template>

<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Close, Grid, Search, Plus } from '@element-plus/icons-vue'
import { usePermissionStore } from '@/stores/permissionStore'
import { getIconComponent } from '@/utils/menuIcons'
import { getMenuLabel } from '@/utils/menuLabels'
import { isRouteMatch, resolveMenuNavigationState } from '@/utils/menuTree'
import SidebarMenu from './SidebarMenu.vue'
import { useCustomNav } from '@/views/dashboard/composables/useCustomNav'
import CustomNavDialog from '@/views/dashboard/components/CustomNavDialog.vue'

defineProps({
  collapsed: { type: Boolean, default: false },
  mobile: { type: Boolean, default: false }
})
const emit = defineEmits(['navigate', 'expand', 'close'])
const route = useRoute()
const { t } = useI18n()
const permissionStore = usePermissionStore()
const filter = ref('')
const navigationRoot = ref(null)
const selectedIndex = ref('')
// 标识是否保持在常用功能模式下，避免路由跳转后左侧面板被强制切走到目标模块
const isStayingInFavorites = ref(false)

const menus = computed(() => permissionStore.preparedMenuTree)
const modules = computed(() => menus.value.map((menu) => ({
  menu,
  label: getMenuLabel(menu, t),
  icon: menu.icon ? getIconComponent(menu.icon) : Grid
})))

const dashboardMenu = computed(() => menus.value.find((m) => m.path === '/'))
const dashboardMenuIndex = computed(() => dashboardMenu.value?.menuIndex || '')

const selectedModule = computed(() => menus.value.find((menu) => menu.menuIndex === selectedIndex.value))
const selectedLabel = computed(() => selectedModule.value ? getMenuLabel(selectedModule.value, t) : t('workspaceNavigation.modules'))

const isDashboardModule = computed(() => selectedModule.value?.path === '/')

const {
  favoriteNavList,
  openConfigDialog,
  directRemoveFavorite
} = useCustomNav()

const filteredFavorites = computed(() => {
  const kw = filter.value.trim().toLocaleLowerCase()
  if (!kw) return favoriteNavList.value
  return favoriteNavList.value.filter(item =>
    (item.label || '').toLocaleLowerCase().includes(kw) ||
    (item.path || '').toLocaleLowerCase().includes(kw) ||
    (item.parentName && item.parentName.toLocaleLowerCase().includes(kw))
  )
})

// 精确判定常用项在当前路由中的高亮激活状态
const isFavoriteActive = (path) => {
  return Boolean(path) && isRouteMatch(path, route.fullPath)
}

// 从常用功能直接点击跳转：保持左侧常用面板不切走，右侧直接切换显示页面
const navigateFavorite = (path) => {
  if (!path) return
  isStayingInFavorites.value = true
  if (route.fullPath !== path) {
    emit('navigate', path)
  }
}

const moduleMenus = computed(() => {
  const menu = selectedModule.value
  return menu ? (menu.hasChildren ? menu.children : [menu]) : []
})
const countLeaves = (nodes) => nodes.reduce((count, node) => count + (node.hasChildren ? countLeaves(node.children) : 1), 0)
const leafCount = computed(() => countLeaves(moduleMenus.value))
const navigation = computed(() => resolveMenuNavigationState(moduleMenus.value, route.fullPath))
const activePath = computed(() => navigation.value.activePath)
const filterNodes = (nodes, keyword) => nodes.flatMap((node) => {
  if (getMenuLabel(node, t)?.toLocaleLowerCase().includes(keyword)) return [node]
  if (!node.hasChildren) return []
  const children = filterNodes(node.children, keyword)
  return children.length ? [{ ...node, children }] : []
})
const visibleMenus = computed(() => {
  const keyword = filter.value.trim().toLocaleLowerCase()
  return keyword ? filterNodes(moduleMenus.value, keyword) : moduleMenus.value
})
const openChain = computed(() => {
  if (!filter.value.trim()) return navigation.value.openeds
  const indexes = []
  const collect = (nodes) => nodes.forEach((node) => {
    if (node.hasChildren) {
      indexes.push(node.menuIndex)
      collect(node.children)
    }
  })
  collect(visibleMenus.value)
  return indexes
})

// 监听菜单树和路由变化
watch([menus, () => route.fullPath], () => {
  const focusedElement = document.activeElement
  const ownedFocus = navigationRoot.value?.contains(focusedElement)

  // 当用户处于常用功能面板下时，保持左侧模块不被路由强行切走，右边直接显示该业务页面
  if (isStayingInFavorites.value && dashboardMenu.value) {
    selectedIndex.value = dashboardMenuIndex.value
    filter.value = ''
    return
  }
  isStayingInFavorites.value = false

  let bestMatch
  let score = -1
  for (const menu of menus.value) {
    const state = resolveMenuNavigationState([menu], route.fullPath)
    if (state.score > score) {
      score = state.score
      bestMatch = menu
    }
  }
  selectedIndex.value = bestMatch?.menuIndex || (
    menus.value.some((menu) => menu.menuIndex === selectedIndex.value)
      ? selectedIndex.value
      : menus.value[0]?.menuIndex || ''
  )
  filter.value = ''
  if (ownedFocus) nextTick(() => {
    const root = navigationRoot.value
    if (!root || root.closest('[inert]') || focusedElement.isConnected || document.activeElement !== document.body) return
    const destination = root.querySelector('.workspace-module.is-selected') || root.querySelector('button') || root
    destination.focus()
  })
}, { immediate: true })

// 点击最左侧一级模块按钮
const selectModule = (menu) => {
  const isDashboard = menu.path === '/' || menu.menuIndex === dashboardMenuIndex.value
  isStayingInFavorites.value = isDashboard
  selectedIndex.value = menu.menuIndex
  filter.value = ''
  emit('expand')
  if (!menu.hasChildren && menu.path) emit('navigate', menu.path)
}
</script>

<style scoped>
.workspace-dashboard-favorites {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 4px 0;
}

.favorites-menu-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.favorite-node {
  position: relative;
  display: flex;
  align-items: center;
}

.favorite-node .app-menu-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding-right: 28px;
}

.favorite-remove-btn {
  position: absolute;
  right: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: none;
  background: transparent;
  color: var(--color-text-secondary, #94a3b8);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  cursor: pointer;
  opacity: 0;
  transition: all 0.15s ease;
}

.favorite-node:hover .favorite-remove-btn {
  opacity: 1;
}

.favorite-remove-btn:hover {
  background: var(--color-danger, #ef4444);
  color: #fff;
}

.favorite-add-btn {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  border: 1px dashed var(--color-border-base, #cbd5e1);
  background: transparent;
  color: var(--color-primary, #2563eb);
  border-radius: 4px;
  cursor: pointer;
  margin-top: 6px !important;
  font-size: 12px;
  padding: 6px 10px;
  transition: all 0.15s ease;
}

.favorite-add-btn:hover {
  border-color: var(--color-primary, #2563eb);
  background: color-mix(in srgb, var(--color-primary, #2563eb) 8%, transparent);
}

.favorite-add-btn .add-icon {
  color: var(--color-primary, #2563eb);
}
</style>
