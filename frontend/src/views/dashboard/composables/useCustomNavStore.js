import { computed, onScopeDispose, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { useRouter } from 'vue-router'
import { userApi } from '@/api/user'
import { useAuthStore } from '@/stores/auth'
import { usePermissionStore } from '@/stores/permissionStore'
import logger from '@/utils/logger'
import {
  CUSTOM_NAV_STORAGE_PREFIX, MAX_CUSTOM_NAV_LIMIT, DEFAULT_RECOMMENDED_COUNT,
  FALLBACK_MENU_COUNT, DEFAULT_FAVORITE_PATHS, checkRoutePermission
} from './customNavConstants'

const normalizePaths = (paths) => [...new Set(paths.filter(path => typeof path === 'string'))]
  .slice(0, MAX_CUSTOM_NAV_LIMIT)

function readCache(key) {
  try {
    const value = JSON.parse(window.localStorage.getItem(key))
    if (Array.isArray(value)) return { paths: normalizePaths(value), pending: false, legacy: true }
    if (Array.isArray(value?.paths)) return { paths: normalizePaths(value.paths), pending: value.pending === true }
  } catch (error) {
    logger.warn('[CustomNav] 读取本地配置失败:', error)
  }
  return { paths: null, pending: false }
}

function writeCache(key, paths, pending = false) {
  try {
    window.localStorage.setItem(key, JSON.stringify({ paths, pending }))
    return true
  } catch (error) {
    logger.warn('[CustomNav] 写入本地配置失败:', error)
    return false
  }
}

// Pinia owns this watcher, so mounting or removing a dialog cannot stop account
// synchronization. Each application/test instance has its own state.
export const useCustomNavStore = defineStore('customNav', () => {
  const router = useRouter()
  const auth = useAuthStore()
  const permissions = usePermissionStore()
  const customPaths = ref(null)
  const dialogVisible = ref(false)
  const searchKeyword = ref('')
  const editingPaths = ref([])
  const saving = ref(false)
  let session = null
  let revision = 0
  let saveQueue = Promise.resolve()

  const availableNodes = computed(() => {
    if (!auth.isAuthenticated || !auth.permissionsLoaded) return []
    const items = new Map()
    const visit = (nodes, parents = []) => {
      for (const node of nodes) {
        if (node.children?.length) visit(node.children, [...parents, node])
        else if (node.path && node.path !== '/' && checkRoutePermission(node.path, auth, router, node)) {
          if (!items.has(node.path)) items.set(node.path, { node, parents })
        }
      }
    }
    visit(permissions.preparedMenuTree)
    return [...items.values()]
  })
  const allowedPaths = computed(() => new Set(availableNodes.value.map(({ node }) => node.path)))
  const filterPaths = (paths) => normalizePaths(paths).filter(path => allowedPaths.value.has(path))
  const defaultPaths = computed(() => {
    const recommended = DEFAULT_FAVORITE_PATHS.filter(path => allowedPaths.value.has(path))
    return recommended.length
      ? recommended.slice(0, DEFAULT_RECOMMENDED_COUNT)
      : [...allowedPaths.value].slice(0, FALLBACK_MENU_COUNT)
  })
  const savedPaths = computed(() => filterPaths(customPaths.value ?? defaultPaths.value))
  const isCurrent = (owner) => owner === session && !owner.controller.signal.aborted

  const queueSave = (paths, owner) => {
    const task = saveQueue.then(async () => {
      // A queued request must never use the next account's authentication.
      if (!isCurrent(owner)) return false
      try {
        await userApi.saveCustomNav(paths, { signal: owner.controller.signal })
        return isCurrent(owner)
      } catch (error) {
        if (isCurrent(owner)) logger.warn('[CustomNav] 云端同步失败:', error)
        return false
      }
    })
    saveQueue = task
    return task
  }

  watch(
    [() => auth.isAuthenticated, () => auth.permissionsLoaded, () => auth.user?.id],
    async ([authenticated, loaded, userId]) => {
      session?.controller.abort()
      session = null
      revision++
      customPaths.value = null
      editingPaths.value = []
      searchKeyword.value = ''
      dialogVisible.value = false
      saving.value = false
      saveQueue = Promise.resolve()
      if (!authenticated || !loaded || !userId) return

      const owner = { key: `${CUSTOM_NAV_STORAGE_PREFIX}${userId}`, controller: new AbortController() }
      session = owner
      const cached = readCache(owner.key)
      customPaths.value = cached.paths
      const requestedRevision = revision
      try {
        const { data } = await userApi.getCustomNav({ signal: owner.controller.signal, skipCache: true })
        if (!isCurrent(owner) || requestedRevision !== revision) return
        if (cached.pending || (data === null && cached.legacy)) {
          // Keep offline edits (including []) until they have reached the
          // server. An older cloud snapshot cannot overwrite these edits.
          writeCache(owner.key, cached.paths, true)
          const saved = await queueSave(cached.paths, owner)
          if (saved && requestedRevision === revision) writeCache(owner.key, cached.paths)
        } else if (Array.isArray(data)) {
          // [] is an intentional empty configuration; null means not configured.
          customPaths.value = normalizePaths(data)
          writeCache(owner.key, customPaths.value)
        } else if (data === null) {
          customPaths.value = null
          writeCache(owner.key, null)
        }
      } catch (error) {
        if (isCurrent(owner)) logger.warn('[CustomNav] 使用本地配置，云端读取失败:', error)
      }
    },
    { immediate: true, flush: 'sync' }
  )
  onScopeDispose(() => session?.controller.abort())

  const persist = async (paths) => {
    const owner = session
    if (!owner || !auth.isAuthenticated || !auth.permissionsLoaded) return { stale: true }
    const savedRevision = ++revision
    const normalized = filterPaths(paths)
    customPaths.value = normalized
    const localSaved = writeCache(owner.key, normalized, true)
    const cloudSaved = await queueSave(normalized, owner)
    if (cloudSaved && savedRevision === revision) writeCache(owner.key, normalized)
    return { localSaved, cloudSaved, stale: !isCurrent(owner) }
  }

  return {
    availableNodes, savedPaths, defaultPaths, dialogVisible, searchKeyword,
    editingPaths, saving, filterPaths, persist
  }
})
