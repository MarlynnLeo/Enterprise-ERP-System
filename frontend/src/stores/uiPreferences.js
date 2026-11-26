import { computed, getCurrentInstance, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { defineStore, getActivePinia } from 'pinia'
import { userApi } from '@/api/user'
import { useAuthStore } from './auth'
import logger from '@/utils/logger'

const STORAGE_KEY_PREFIX = 'ui_preferences_v1_'
const STORAGE_PENDING_PREFIX = 'ui_preferences_pending_v1_'

const normalizeUserId = (userId) => {
  if (userId === null || userId === undefined || userId === '') return null
  return String(userId)
}

const getStorageKey = (userId) => `${STORAGE_KEY_PREFIX}${userId}`
const getPendingStorageKey = (userId) => `${STORAGE_PENDING_PREFIX}${userId}`

const readJsonStorage = (key, fallback = {}) => {
  try {
    if (typeof localStorage === 'undefined') return fallback
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

const writeJsonStorage = (key, value) => {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    logger.warn('写入界面配置缓存失败:', error?.message || error)
  }
}

const removeStorageKey = (key) => {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(key)
  } catch {
    // 忽略本地存储清理异常
  }
}

let uiPreferenceStoreDefinition = null

const getOrCreateStoreDefinition = () => {
  if (!uiPreferenceStoreDefinition && typeof defineStore === 'function') {
    uiPreferenceStoreDefinition = defineStore('uiPreferences', () => {
  const preferencesByScope = ref({})
  const loaded = ref(false)
  const loading = ref(false)
  const loadedUserId = ref(null)

  let sessionGeneration = 0
  let inflightAbort = null
  let loadPromise = null
  let pendingUserId = null

  const getActiveUserId = () => {
    try {
      const authStore = useAuthStore()
      return normalizeUserId(authStore?.user?.id)
    } catch {
      return null
    }
  }

  const resetInMemoryState = () => {
    sessionGeneration += 1
    if (inflightAbort) {
      inflightAbort.abort()
      inflightAbort = null
    }
    loadPromise = null
    pendingUserId = null
    preferencesByScope.value = {}
    loaded.value = false
    loading.value = false
    loadedUserId.value = null
  }

  const readCachedForUser = (userId) => {
    if (!userId) return {}
    const saved = readJsonStorage(getStorageKey(userId), {})
    const pendingOps = readJsonStorage(getPendingStorageKey(userId), {})
    const merged = { ...saved }
    for (const [scopeKey, op] of Object.entries(pendingOps)) {
      if (!op || typeof op !== 'object') continue
      if (op.action === 'delete') delete merged[scopeKey]
      else if (op.action === 'save' && op.config) merged[scopeKey] = op.config
    }
    return merged
  }

  const enqueuePendingOp = (userId, scopeKey, op) => {
    if (!userId || !scopeKey) return
    const current = readJsonStorage(getPendingStorageKey(userId), {})
    current[scopeKey] = op
    writeJsonStorage(getPendingStorageKey(userId), current)
  }

  const clearPendingOp = (userId, scopeKey) => {
    if (!userId || !scopeKey) return
    const current = readJsonStorage(getPendingStorageKey(userId), {})
    if (!(scopeKey in current)) return
    delete current[scopeKey]
    if (Object.keys(current).length === 0) {
      removeStorageKey(getPendingStorageKey(userId))
    } else {
      writeJsonStorage(getPendingStorageKey(userId), current)
    }
  }

  const flushPendingOps = async (userId, generation) => {
    const pendingOps = readJsonStorage(getPendingStorageKey(userId), {})
    const entries = Object.entries(pendingOps)
    if (entries.length === 0) return

    for (const [scopeKey, op] of entries) {
      if (generation !== sessionGeneration) return
      try {
        if (op?.action === 'delete') {
          await userApi.resetUiPreference(scopeKey)
        } else if (op?.action === 'save' && op?.config) {
          await userApi.saveUiPreference({ scopeKey, config: op.config })
        }
        if (generation === sessionGeneration) {
          clearPendingOp(userId, scopeKey)
        }
      } catch (error) {
        logger.warn('同步离线界面配置失败:', scopeKey, error?.message || error)
      }
    }
  }

  const loadForUser = async ({ force = false } = {}) => {
    const userId = getActiveUserId()
    if (!userId) {
      resetInMemoryState()
      return {}
    }

    if (loaded.value && loadedUserId.value === userId && !force) {
      return preferencesByScope.value
    }

    if (loadPromise && pendingUserId === userId && !force) {
      return loadPromise
    }

    if (loadedUserId.value !== userId) {
      preferencesByScope.value = readCachedForUser(userId)
      loadedUserId.value = userId
      loaded.value = false
    }

    if (inflightAbort) {
      inflightAbort.abort()
    }
    const controller = new AbortController()
    inflightAbort = controller
    const generation = ++sessionGeneration
    pendingUserId = userId
    loading.value = true

    const task = (async () => {
      try {
        await flushPendingOps(userId, generation)
        if (generation !== sessionGeneration) return preferencesByScope.value

        const response = await userApi.getUiPreferences(undefined, { signal: controller.signal })
        if (generation !== sessionGeneration) return preferencesByScope.value

        const remote = response?.data?.preferences
        const normalizedRemote =
          remote && typeof remote === 'object' && !Array.isArray(remote) ? remote : {}

        writeJsonStorage(getStorageKey(userId), normalizedRemote)

        // 若刷新期间又有本地待同步修改，保留待同步覆盖
        const merged = readCachedForUser(userId)
        preferencesByScope.value = Object.keys(merged).length ? merged : normalizedRemote
        loadedUserId.value = userId
        loaded.value = true
        return preferencesByScope.value
      } catch (error) {
        if (error?.name === 'CanceledError' || error?.code === 'ERR_CANCELED') {
          return preferencesByScope.value
        }
        logger.warn('获取云端界面配置失败，使用本地用户缓存:', error?.message || error)
        preferencesByScope.value = readCachedForUser(userId)
        loadedUserId.value = userId
        return preferencesByScope.value
      } finally {
        if (generation === sessionGeneration) {
          loading.value = false
          inflightAbort = null
          loadPromise = null
          pendingUserId = null
        }
      }
    })()

    loadPromise = task
    return task
  }

  const getScopeConfig = (scopeKey) => {
    if (!scopeKey) return null
    return preferencesByScope.value?.[scopeKey] || null
  }

  const saveScopeConfig = async (scopeKey, config) => {
    if (!scopeKey || !config) return null
    const userId = getActiveUserId()
    const nextMap = { ...preferencesByScope.value, [scopeKey]: config }
    preferencesByScope.value = nextMap

    if (!userId) return config

    writeJsonStorage(getStorageKey(userId), nextMap)
    enqueuePendingOp(userId, scopeKey, { action: 'save', config, updatedAt: Date.now() })

    try {
      const response = await userApi.saveUiPreference({ scopeKey, config })
      const persisted = response?.data?.config || config
      if (getActiveUserId() === userId) {
        const updatedMap = { ...preferencesByScope.value, [scopeKey]: persisted }
        preferencesByScope.value = updatedMap
        writeJsonStorage(getStorageKey(userId), updatedMap)
        clearPendingOp(userId, scopeKey)
      }
      return persisted
    } catch (error) {
      logger.warn('云端保存界面配置失败，已暂存本地队列:', error?.message || error)
      throw error
    }
  }

  const resetScopeConfig = async (scopeKey) => {
    if (!scopeKey) return null
    const userId = getActiveUserId()
    const nextMap = { ...preferencesByScope.value }
    delete nextMap[scopeKey]
    preferencesByScope.value = nextMap

    if (!userId) return null

    writeJsonStorage(getStorageKey(userId), nextMap)
    enqueuePendingOp(userId, scopeKey, { action: 'delete', updatedAt: Date.now() })

    try {
      await userApi.resetUiPreference(scopeKey)
      if (getActiveUserId() === userId) {
        clearPendingOp(userId, scopeKey)
      }
      return null
    } catch (error) {
      logger.warn('云端重置界面配置失败，已暂存本地队列:', error?.message || error)
      throw error
    }
  }

  const hasScopeConfig = computed(() => (scopeKey) => Boolean(scopeKey && preferencesByScope.value?.[scopeKey]))

  try {
    const authStore = useAuthStore()
    watch(
      () => normalizeUserId(authStore?.user?.id),
      (nextUserId, previousUserId) => {
        if (!nextUserId) {
          resetInMemoryState()
          return
        }
        if (nextUserId !== previousUserId || loadedUserId.value !== nextUserId) {
          if (inflightAbort) {
            inflightAbort.abort()
            inflightAbort = null
          }
          sessionGeneration += 1
          loadPromise = null
          pendingUserId = null
          preferencesByScope.value = readCachedForUser(nextUserId)
          loadedUserId.value = nextUserId
          loaded.value = false
        }
      },
      { immediate: true, flush: 'sync' }
    )
  } catch {
    // 独立挂载测试环境允许延迟初始化
  }

  return {
    preferencesByScope,
    loaded,
    loading,
    loadedUserId,
    hasScopeConfig,
    loadForUser,
    getScopeConfig,
    saveScopeConfig,
    resetScopeConfig,
    resetInMemoryState,
  }
    })
  }
  return uiPreferenceStoreDefinition
}

export function useUiPreferenceStore(pinia) {
  const storeDef = getOrCreateStoreDefinition()
  if (!storeDef) {
    throw new Error('Pinia defineStore is unavailable')
  }
  return storeDef(pinia)
}

// 无 Pinia 上下文（如独立组件单元测试）时的安全内存兜底实现
const fallbackMap = reactive({})
const fallbackAccess = {
  loadForUser: async () => fallbackMap,
  getScopeConfig: (scopeKey) => (scopeKey ? fallbackMap[scopeKey] || null : null),
  saveScopeConfig: async (scopeKey, config) => {
    if (scopeKey && config) fallbackMap[scopeKey] = config
    return config
  },
  resetScopeConfig: async (scopeKey) => {
    if (scopeKey) delete fallbackMap[scopeKey]
    return null
  },
}

export function getSafeUiPreferenceAccess() {
  if (typeof defineStore !== 'function') {
    return fallbackAccess
  }
  const instance = getCurrentInstance()
  const gp = instance?.appContext?.config?.globalProperties
  if (gp && Object.hasOwn(gp, '$pinia') && gp.$pinia) {
    return useUiPreferenceStore(gp.$pinia)
  }
  if (!instance) {
    try {
      const active = getActivePinia()
      if (active) {
        return useUiPreferenceStore(active)
      }
    } catch {
      // 无活跃 Pinia 实例时回退内存态
    }
    return fallbackAccess
  }

  // 组件测试仅通过 setActivePinia 注册而未 app.use(pinia) 时，延迟在微任务中绑定，避免触发 inject 警告
  const lateStore = shallowRef(null)
  onMounted(() => {
    Promise.resolve().then(() => {
      try {
        const active = getActivePinia()
        if (active) {
          lateStore.value = useUiPreferenceStore(active)
        }
      } catch {
        // 保持内存兜底
      }
    })
  })

  return {
    loadForUser: (...args) => (lateStore.value || fallbackAccess).loadForUser(...args),
    getScopeConfig: (scopeKey) => (lateStore.value || fallbackAccess).getScopeConfig(scopeKey),
    saveScopeConfig: (...args) => (lateStore.value || fallbackAccess).saveScopeConfig(...args),
    resetScopeConfig: (...args) => (lateStore.value || fallbackAccess).resetScopeConfig(...args),
  }
}
