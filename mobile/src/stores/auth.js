/**
 * 认证状态管理
 * @description 统一的认证状态管理，支持权限同步（与网页端共用后端 API）
 * @date 2025-12-27
 * @version 3.0.0 — 增加权限管理
 */

import { defineStore, getActivePinia } from 'pinia'
import { ref, computed } from 'vue'
import api from '../api'
import { resetCsrfToken } from '../api/client'
import { buildResourceUrl } from '@/config/app'
import { resetThemeForSession } from '@/composables/useTheme'
import { isActionPermission } from '@/utils/permissionActions'
import { clearMaterialRequestSession } from '@/utils/materialRequestSession'
import { clearAiOperationSession } from '@/utils/aiOperationSession'
import { clearInventoryCreateSession } from '@/utils/inventoryCreateSession'
import { clearSessionStorageNamespace } from '@/utils/sessionStorageCleanup'
import { resetDataYearToCurrent } from '@/utils/dataYear'

const PROFILE_CACHE_TTL_MS = 10_000

// 存储键名
const STORAGE_KEYS = {
  USER: 'user',
  IS_LOGGED_IN: 'isLoggedIn',
  PERMISSIONS: 'user_permissions'
}

/**
 * 安全地从指定 storage 获取并解析 JSON
 */
const safeGetJSON = (key, defaultValue = null, storageName = 'sessionStorage') => {
  try {
    const storage = globalThis[storageName]
    const value = storage.getItem(key)
    if (!value || value === 'undefined' || value === 'null') {
      return defaultValue
    }
    return JSON.parse(value)
  } catch {
    return defaultValue
  }
}

/**
 * 安全地保存 JSON 到指定 storage
 */
const safeSaveJSON = (key, value, storageName = 'sessionStorage') => {
  try {
    const storage = globalThis[storageName]
    if (value === null || value === undefined) {
      storage.removeItem(key)
    } else {
      storage.setItem(key, JSON.stringify(value))
    }
  } catch (e) {
    console.error(`保存 ${key} 失败:`, e)
  }
}

const normalizeUserData = (userData) => {
  if (!userData || typeof userData !== 'object') return userData
  const normalized = { ...userData }
  // HTTP 统一 camel；兼容历史本地缓存中的 snake 键
  if (normalized.realName == null && normalized.real_name != null) {
    normalized.realName = normalized.real_name
  }
  if (normalized.forcePasswordChange == null && normalized.force_password_change != null) {
    normalized.forcePasswordChange = Boolean(normalized.force_password_change)
  }
  if (normalized.passwordExpired == null && normalized.password_expired != null) {
    normalized.passwordExpired = Boolean(normalized.password_expired)
  }
  if (normalized.passwordChangeRequired == null && normalized.password_change_required != null) {
    normalized.passwordChangeRequired = Boolean(normalized.password_change_required)
  }
  if (normalized.departmentName == null && normalized.department_name != null) {
    normalized.departmentName = normalized.department_name
  }
  if (normalized.createdAt == null && normalized.created_at != null) {
    normalized.createdAt = normalized.created_at
  }
  if (normalized.avatarFrame == null && normalized.avatar_frame != null) {
    normalized.avatarFrame = normalized.avatar_frame
  }
  if (normalized.avatar) {
    normalized.avatar = buildResourceUrl(normalized.avatar)
  }
  return normalized
}

export const useAuthStore = defineStore('auth', () => {
  // ==================== 状态 ====================
  // 后端使用 httpOnly cookie 管理 accessToken / refreshToken，前端无需操作 token
  // 用户信息优先 sessionStorage；localStorage 仅存最小化登录标记（降低共享设备 PII）
  const token = ref('')
  const user = ref(
    normalizeUserData(
      safeGetJSON(STORAGE_KEYS.USER) || safeGetJSON(STORAGE_KEYS.USER, null, 'localStorage')
    )
  )
  const profileLoaded = ref(false)
  const refreshToken = ref('')

  // 权限状态 — 与网页端 authStore 保持一致
  // 权限缓存使用 sessionStorage，关闭浏览器即失效，降低泄露风险
  const permissions = ref(safeGetJSON(STORAGE_KEYS.PERMISSIONS, []) || [])
  const permissionsLoaded = ref(false)
  const permissionsLoading = ref(false)

  // 冷启动会话探测：cookie 可能有效但 user 尚未恢复
  const sessionProbed = ref(false)
  let authGeneration = 0
  let profileGeneration = 0
  let permissionsGeneration = 0
  let _profilePromise = null
  let _permissionsPromise = null
  let lastProfileFetchedAt = 0

  // ==================== 计算属性 ====================
  // 与 PC 对齐：以 user 为准；探测完成前可短暂用登录标记触发 profile 拉取
  const isAuthenticated = computed(() => {
    if (user.value) return true
    if (!sessionProbed.value) {
      return (
        safeGetJSON(STORAGE_KEYS.IS_LOGGED_IN, false, 'localStorage') === true ||
        safeGetJSON(STORAGE_KEYS.IS_LOGGED_IN, false) === true
      )
    }
    return false
  })
  const userId = computed(() => user.value?.id)
  const username = computed(() => user.value?.username)
  const realName = computed(() => user.value?.realName || user.value?.username)
  // 强制修改密码功能已彻底关闭
  const mustChangePassword = computed(() => false)

  // ==================== 私有方法 ====================

  /**
   * 设置认证头
   */
  const setAuthHeader = () => {
    const headers = api.defaults.headers.common
    for (const key of Object.keys(headers)) {
      if (['authorization', 'x-csrf-token'].includes(key.toLowerCase())) delete headers[key]
    }
  }

  /**
   * 保存认证信息
   * 后端通过 httpOnly cookie 管理 token，前端只保存 user 数据
   */
  const saveAuthData = (authData) => {
    const { user: rawUserData } = authData
    const userData = normalizeUserData(rawUserData)

    if (userData) {
      user.value = userData
      profileLoaded.value = true
      lastProfileFetchedAt = Date.now()
      // 完整用户资料仅放 sessionStorage；localStorage 仅存 id/username 便于会话恢复探测
      safeSaveJSON(STORAGE_KEYS.USER, userData)
      safeSaveJSON(
        STORAGE_KEYS.USER,
        { id: userData.id, username: userData.username },
        'localStorage'
      )
    }

    // 登录标记：session 为主，local 仅布尔标记
    safeSaveJSON(STORAGE_KEYS.IS_LOGGED_IN, true)
    safeSaveJSON(STORAGE_KEYS.IS_LOGGED_IN, true, 'localStorage')
    setAuthHeader()
  }

  /**
   * 清除认证信息
   */
  const clearAuthData = () => {
    // Revoke the current principal before any browser storage cleanup.
    authGeneration++
    const clearedGeneration = authGeneration
    profileGeneration++
    permissionsGeneration++
    _profilePromise = null
    _permissionsPromise = null
    lastProfileFetchedAt = 0
    sessionProbed.value = true
    token.value = ''
    user.value = null
    profileLoaded.value = false
    refreshToken.value = ''
    permissions.value = []
    permissionsLoaded.value = false
    permissionsLoading.value = false
    setAuthHeader()
    resetCsrfToken()

    resetThemeForSession()
    resetDataYearToCurrent()
    clearMaterialRequestSession()
    clearAiOperationSession()
    clearInventoryCreateSession()
    clearSessionStorageNamespace('erp:chat:session', 'erp:chat:pending:')
    void import('@/composables/useSocket')
      .then(({ disconnectSocket }) => {
        if (clearedGeneration === authGeneration) disconnectSocket?.()
      })
      .catch(() => {})
    getActivePinia()?._s.get('dictionary')?.clearSession?.()

    // 清除所有存储的认证数据
    for (const [storageName, key] of [
      ['sessionStorage', 'token'],
      ['sessionStorage', STORAGE_KEYS.USER],
      ['sessionStorage', STORAGE_KEYS.IS_LOGGED_IN],
      ['localStorage', STORAGE_KEYS.USER],
      ['localStorage', STORAGE_KEYS.IS_LOGGED_IN],
      ['localStorage', 'refreshToken'],
      ['sessionStorage', STORAGE_KEYS.PERMISSIONS],
      ['localStorage', STORAGE_KEYS.PERMISSIONS]
    ]) {
      safeSaveJSON(key, null, storageName)
    }
  }

  // ==================== 公共方法 ====================

  /**
   * 登录
   * @param {Object} credentials - 登录凭证 { username, password }
   * @returns {Promise<boolean>} 登录是否成功
   */
  const login = async (credentials) => {
    // Invalidate pending work from the previous principal before signing in.
    clearAuthData()
    const generation = authGeneration
    try {
      const response = await api.post('/auth/login', credentials)
      if (generation !== authGeneration) throw new Error('登录状态已变更，请重新登录')
      // Login rotates the auth cookies; discard any token that may have been
      // cached by a previous account/tab before the first protected write.
      resetCsrfToken()

      // 响应拦截器已经解包了 ResponseHandler 格式
      // response.data 就是 { token, accessToken, refreshToken, user }
      const authData = response.data

      if (!authData || !authData.user) {
        throw new Error('登录响应数据格式错误')
      }

      saveAuthData(authData)

      // 登录成功后清除旧权限缓存，再获取新权限
      permissions.value = []
      permissionsLoaded.value = false
      safeSaveJSON(STORAGE_KEYS.PERMISSIONS, null)
      try {
        await fetchUserPermissions()
      } catch (e) {
        console.warn('[auth] 获取权限数据失败:', e.message)
      }

      if (generation !== authGeneration) throw new Error('登录状态已变更，请重新登录')
      return true
    } catch (error) {
      if (generation === authGeneration) clearAuthData()
      throw error
    }
  }

  /**
   * 登出
   */
  const logout = async () => {
    clearAuthData()
    const generation = authGeneration
    try {
      // 调用后端登出接口
      await api.post('/auth/logout')
    } catch {
      // 即使后端登出失败，也要清除本地数据
    } finally {
      try {
        const { disconnectSocket } = await import('@/composables/useSocket')
        if (generation === authGeneration) disconnectSocket()
      } catch {
        // ignore
      }
    }
  }

  /**
   * 获取用户信息
   * @param {boolean} force - 强制重新探测，忽略同会话内正在进行的请求
   * @returns {Promise<boolean>} 是否成功
   */
  const fetchUserProfile = async (force = false) => {
    if (
      !force &&
      profileLoaded.value &&
      user.value?.id &&
      Date.now() - lastProfileFetchedAt < PROFILE_CACHE_TTL_MS
    ) {
      return true
    }
    if (_profilePromise && !force) return _profilePromise
    const generation = authGeneration
    const requestId = ++profileGeneration
    const isCurrent = () => generation === authGeneration && requestId === profileGeneration
    const pending = (async () => {
      try {
        const response = await api.get('/auth/profile')
        if (!isCurrent()) return false
        const userData = normalizeUserData(response.data)

        if (userData?.id) {
          if (user.value?.id && String(user.value.id) !== String(userData.id)) {
            // A shared cookie can change in another tab. Revoke the former
            // principal's permissions and pending work before adopting it.
            clearAuthData()
          }
          user.value = userData
          profileLoaded.value = true
          lastProfileFetchedAt = Date.now()
          sessionProbed.value = true
          safeSaveJSON(STORAGE_KEYS.USER, userData)
          safeSaveJSON(
            STORAGE_KEYS.USER,
            { id: userData.id, username: userData.username },
            'localStorage'
          )
          safeSaveJSON(STORAGE_KEYS.IS_LOGGED_IN, true)
          safeSaveJSON(STORAGE_KEYS.IS_LOGGED_IN, true, 'localStorage')
          return true
        }
        clearAuthData()
        sessionProbed.value = true
        return false
      } catch {
        if (!isCurrent()) return false
        clearAuthData()
        sessionProbed.value = true
        return false
      }
    })()
    _profilePromise = pending
    try {
      return await pending
    } finally {
      if (_profilePromise === pending) _profilePromise = null
    }
  }

  // Prevent a stale cached/local avatar from being requested on every view.
  // The server also normalizes profile responses; this handler covers other
  // user lists and older sessions that may still contain a removed file.
  const clearInvalidAvatar = (failedAvatar = null) => {
    if (!user.value?.avatar) return false
    if (failedAvatar && user.value.avatar !== failedAvatar) return false

    user.value = { ...user.value, avatar: null }
    safeSaveJSON(STORAGE_KEYS.USER, user.value)
    safeSaveJSON(
      STORAGE_KEYS.USER,
      { id: user.value?.id, username: user.value?.username },
      'localStorage'
    )
    return true
  }

  /**
   * 更新用户资料
   * @param {Object} data - 待更新的用户字段
   * @returns {Promise<boolean>} 是否成功
   */
  const updateProfile = async (data) => {
    const generation = authGeneration
    const response = await api.put('/auth/profile', data)
    if (generation !== authGeneration) return false
    if (response.data) {
      user.value = normalizeUserData({ ...user.value, ...response.data })
      profileLoaded.value = true
      safeSaveJSON(STORAGE_KEYS.USER, user.value)
      safeSaveJSON(
        STORAGE_KEYS.USER,
        { id: user.value?.id, username: user.value?.username },
        'localStorage'
      )
    }
    return true
  }

  /**
   * 获取用户权限列表 — 复用网页端同一后端 API
   * @param {boolean} force - 是否强制刷新
   */
  const fetchUserPermissions = async (force = false) => {
    if (!isAuthenticated.value) return false
    if (force) {
      permissionsLoaded.value = false
      permissionsGeneration++
      _permissionsPromise = null
    }

    if (permissionsLoaded.value && !force) {
      return true
    }

    // Coalesce only requests that still belong to this session.
    if (_permissionsPromise) {
      return _permissionsPromise
    }

    permissionsLoading.value = true

    const generation = authGeneration
    const requestId = ++permissionsGeneration
    const isCurrent = () => generation === authGeneration && requestId === permissionsGeneration
    let timer = null
    const pending = Promise.race([
      api.get('/auth/permissions?_t=' + Date.now()),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error('权限加载超时'))
        }, 10000)
      })
    ])
      .then((response) => {
        if (!isCurrent()) return false
        const data = response.data
        const permissionList = Array.isArray(data) ? data : data?.permissions
        if (
          !Array.isArray(permissionList) ||
          permissionList.some((permission) => typeof permission !== 'string')
        ) {
          throw new Error('权限数据格式不正确')
        }
        permissions.value = permissionList
        safeSaveJSON(STORAGE_KEYS.PERMISSIONS, permissionList)
        permissionsLoaded.value = true
        return true
      })
      .catch((error) => {
        if (!isCurrent()) return false
        permissions.value = []
        permissionsLoaded.value = false
        safeSaveJSON(STORAGE_KEYS.PERMISSIONS, null, 'localStorage')
        safeSaveJSON(STORAGE_KEYS.PERMISSIONS, null)
        if (error?.message === '权限加载超时') return false
        throw error
      })
      .finally(() => {
        clearTimeout(timer)
        if (isCurrent()) {
          permissionsLoading.value = false
          _permissionsPromise = null
        }
      })
    _permissionsPromise = pending
    return pending
  }

  /**
   * 清除缓存并重新加载权限
   */
  const refreshPermissions = async () => {
    permissions.value = []
    permissionsLoaded.value = false
    permissionsLoading.value = false
    safeSaveJSON(STORAGE_KEYS.PERMISSIONS, null)
    safeSaveJSON(STORAGE_KEYS.PERMISSIONS, null, 'localStorage')
    return await fetchUserPermissions(true)
  }

  /**
   * 检查是否有特定权限 — 逻辑与网页端 authStore.hasPermission 完全一致
   * @param {string} perm - 权限标识（如 'purchase:requisitions:create'）
   * @returns {boolean}
   */
  const hasPermission = (perm) => {
    if (!perm) return true
    if (Array.isArray(perm)) {
      return perm.some((item) => hasPermission(item))
    }
    if (typeof perm !== 'string') return false

    // 权限未从服务端确认前一律拒绝，避免短暂信任陈旧缓存
    if (!permissionsLoaded.value) {
      return false
    }

    // 超级管理员通配符
    if (permissions.value.includes('*')) {
      return true
    }

    // 精确匹配
    if (permissions.value.includes(perm)) {
      return true
    }

    // 前缀通配符匹配（如 'production:*' 匹配 'production:tasks:view'）
    return permissions.value.some((p) => {
      if (p.endsWith(':*')) {
        const prefix = p.slice(0, -2)
        return perm.startsWith(prefix + ':')
      }
      return false
    })
  }

  /**
   * 检查是否拥有某模块的子权限 — 与网页端 authStore.hasChildPermission 保持一致
   * 例如检查 'purchase' 时，用户有 'purchase:requisitions' 也算有权限
   * @param {string} permission - 权限标识
   * @returns {boolean}
   */
  const hasChildPermission = (permission) => {
    if (Array.isArray(permission)) return permission.some(hasChildPermission)
    if (typeof permission !== 'string' || !permission) return false
    if (isActionPermission(permission)) return false
    if (!permissionsLoaded.value) {
      return false
    }

    if (permissions.value.includes('*')) {
      return true
    }

    // 后端已展开别名，直接前缀匹配
    return permissions.value.some((p) => p.startsWith(`${permission}:`))
  }

  // ==================== 初始化 ====================
  setAuthHeader()

  // ==================== 导出 ====================
  return {
    // 状态
    token,
    user,
    profileLoaded,
    sessionProbed,
    refreshToken,
    permissions,
    permissionsLoaded,
    permissionsLoading,

    // 计算属性
    isAuthenticated,
    userId,
    username,
    realName,
    mustChangePassword,

    // 方法
    login,
    logout,
    clearClientSession: clearAuthData,
    getSessionGeneration: () => authGeneration,
    fetchUserProfile,
    clearInvalidAvatar,
    updateProfile,
    fetchUserPermissions,
    refreshPermissions,
    hasPermission,
    hasChildPermission
  }
})
