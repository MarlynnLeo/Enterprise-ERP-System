<template>
  <el-main id="workspace-page" class="main-content" :role="tabbed ? 'tabpanel' : undefined" :aria-labelledby="tabbed ? activeTabId : undefined" :aria-label="t('workspaceNavigation.pageContent')" tabindex="-1">
    <router-view v-slot="{ Component, route: viewRoute }">
      <keep-alive :max="MAX_KEEP_ALIVE_TABS" :include="cachedTabNames">
        <component
          :is="resolveKeepAliveComponent(Component, viewRoute)"
          :key="resolveViewKey(viewRoute)"
        />
      </keep-alive>
    </router-view>
  </el-main>
</template>

<script setup>
import { computed, defineComponent, getCurrentInstance, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { normalizeRoutePath } from '@/utils/menuTree'
import { selectedDataYear } from '@/utils/dataYear'

const MAX_KEEP_ALIVE_TABS = 12
const NON_CACHED_PATH_PATTERN = /(\/create|\/edit|\/new|\/inspect)(\/|$)/i

defineProps({ tabbed: { type: Boolean, default: false } })
const { t } = useI18n()
const route = useRoute()
const currentInstance = getCurrentInstance()
const hasPinia = Boolean(currentInstance?.appContext?.config?.globalProperties?.$pinia)
const authStore = hasPinia ? useAuthStore() : null

const activeTabId = computed(() => `workspace-tab-${encodeURIComponent(normalizeRoutePath(route.path))}`)
const sessionOwner = computed(() => {
  if (!authStore) return 'anonymous'
  return `${authStore.user?.id ?? authStore.user?.username ?? ''}:${authStore.isAuthenticated ? 1 : 0}`
})

const wrapperCache = new Map()
const cachedTabNames = ref([])

const sanitizePath = (path) => String(path || '/').replace(/[^a-zA-Z0-9_]/g, '_')
const buildCacheKey = (year, path) => `${year}::${normalizeRoutePath(path)}`
const buildWrapperName = (year, path) => `ErpTab_${sanitizePath(year)}_${sanitizePath(normalizeRoutePath(path))}`

const isKeepAliveEligible = (targetRoute) => {
  if (!targetRoute?.path) return false
  if (targetRoute.meta?.keepAlive === false) return false
  if (Array.isArray(targetRoute.matched) && targetRoute.matched.some((record) => record.meta?.keepAlive === false)) {
    return false
  }
  if (Object.keys(targetRoute.params || {}).length > 0) return false
  if (Array.isArray(targetRoute.matched) && targetRoute.matched.some((record) => /:\w/.test(record.path || ''))) {
    return false
  }
  if (NON_CACHED_PATH_PATTERN.test(targetRoute.path)) return false
  return true
}

const registerActiveRouteCache = (targetRoute, year) => {
  if (!isKeepAliveEligible(targetRoute)) return
  const wrapperName = buildWrapperName(year, targetRoute.path)
  if (cachedTabNames.value.includes(wrapperName)) return
  const next = [...cachedTabNames.value, wrapperName]
  if (next.length > MAX_KEEP_ALIVE_TABS) {
    const evictedName = next.shift()
    for (const [key, entry] of wrapperCache.entries()) {
      if (entry.name === evictedName) wrapperCache.delete(key)
    }
  }
  cachedTabNames.value = next
}

const evictTabPaths = (paths = []) => {
  if (!Array.isArray(paths) || paths.length === 0) return
  const normalizedTargets = new Set(paths.map((item) => normalizeRoutePath(item)))
  const currentPath = normalizeRoutePath(route.path)
  const namesToRemove = new Set()
  for (const [key, entry] of wrapperCache.entries()) {
    if (normalizedTargets.has(entry.path)) {
      namesToRemove.add(entry.name)
      // 保留当前仍在视口内的组件 wrapper 引用，避免关闭当前路由同tick重挂载；
      // cachedTabNames 移除后会在离开该路由时由 KeepAlive 自动销毁
      if (entry.path !== currentPath) {
        wrapperCache.delete(key)
      }
    }
  }
  if (namesToRemove.size > 0) {
    cachedTabNames.value = cachedTabNames.value.filter((name) => !namesToRemove.has(name))
  }
}

const handleTabsClosed = (event) => {
  evictTabPaths(event?.detail?.paths || [])
}

const resolveViewKey = (viewRoute) => {
  const path = isKeepAliveEligible(viewRoute)
    ? normalizeRoutePath(viewRoute?.path)
    : viewRoute?.fullPath || viewRoute?.path || ''
  return `${selectedDataYear.value}:${path}`
}

const resolveKeepAliveComponent = (Component, viewRoute) => {
  if (!Component || !isKeepAliveEligible(viewRoute)) return Component
  const year = selectedDataYear.value
  const normalizedPath = normalizeRoutePath(viewRoute.path)
  const cacheKey = buildCacheKey(year, normalizedPath)
  const componentType = Component.type
  const initialProps = Component.props
  const existing = wrapperCache.get(cacheKey)
  if (existing && existing.componentType === componentType) {
    return existing.wrapper
  }
  const wrapperName = buildWrapperName(year, normalizedPath)
  const wrapper = defineComponent({
    name: wrapperName,
    inheritAttrs: false,
    setup(_, { attrs }) {
      return () => h(componentType, initialProps ? { ...initialProps, ...attrs } : attrs)
    }
  })
  wrapperCache.set(cacheKey, { name: wrapperName, path: normalizedPath, componentType, wrapper })
  return wrapper
}

watch(
  [selectedDataYear, sessionOwner],
  () => {
    wrapperCache.clear()
    cachedTabNames.value = []
    registerActiveRouteCache(route, selectedDataYear.value)
  },
  { flush: 'sync' }
)

watch(
  () => route.path,
  () => {
    registerActiveRouteCache(route, selectedDataYear.value)
  },
  { immediate: true, flush: 'sync' }
)

onMounted(() => {
  if (typeof window !== 'undefined') {
    window.addEventListener('erp:tabs-closed', handleTabsClosed)
  }
})

onBeforeUnmount(() => {
  if (typeof window !== 'undefined') {
    window.removeEventListener('erp:tabs-closed', handleTabsClosed)
  }
  wrapperCache.clear()
  cachedTabNames.value = []
})
</script>

<!-- Keep the route outlet independent of sidebar expansion and dynamic slots.
     Sidebar toggles must not rerender a dense business table;
     RouterView still reacts to navigation and children to their own stores. -->
