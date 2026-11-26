/**
 * API 客户端
 * @description Axios 实例、请求/响应拦截器、CSRF token 管理、Token 刷新队列
 * @date 2025-12-27
 * @version 2.0.0
 */

import axios from 'axios'
import { getActivePinia } from 'pinia'
import { showToast } from 'vant'
import { API_CONFIG, normalizeApiRequestUrl } from '@/config/app'
import { normalizeApiError } from '@/utils/errorHandler'
import { getActiveDataYearHeader, resetDataYearToCurrent } from '@/utils/dataYear'
import { bumpMutationRevision, createCachedGet } from '@/utils/apiReadCache'

// ==================== 创建 Axios 实例 ====================

/**
 * 开发环境：使用相对路径 /api，通过 Vite 代理转发到后端
 * 生产环境：使用完整 URL
 */
const api = axios.create({
  baseURL: API_CONFIG.defaultBaseURL,
  timeout: API_CONFIG.timeout,
  headers: {
    'Content-Type': 'application/json'
  },
  withCredentials: true
})

// ==================== 请求拦截器 ====================

const unsafeMethods = new Set(['post', 'put', 'patch', 'delete'])
let csrfToken = ''
let csrfTokenPromise = null
let csrfGeneration = 0
let authGeneration = 0

export const resetCsrfToken = ({ sessionChanged = true } = {}) => {
  if (sessionChanged) authGeneration++
  csrfGeneration++
  csrfToken = ''
  csrfTokenPromise = null
}

const assertRequestSession = (config) => {
  if (config?._authGeneration !== undefined && config._authGeneration !== authGeneration) {
    throw new axios.CanceledError('登录状态已变更，请重新提交操作')
  }
}

const removeStorageItems = items => {
  for (const [storageName, key] of items) {
    try {
      globalThis[storageName].removeItem(key)
    } catch {
      // Browser storage may be unavailable; HttpOnly Cookie requests still run.
    }
  }
}

const clearLegacyTokenStorage = () => removeStorageItems([
  ['sessionStorage', 'token'],
  ['localStorage', 'refreshToken']
])
if (typeof window !== 'undefined') clearLegacyTokenStorage()

const clearClientAuthState = () => {
  resetCsrfToken()
  resetDataYearToCurrent()
  // Revoke the existing memory session synchronously. Creating a store here
  // could read unavailable storage or revive cached data during a 401 response.
  const auth = getActivePinia()?._s.get('auth')
  auth?.clearClientSession?.()
  removeStorageItems([
    ['sessionStorage', 'token'],
    ['sessionStorage', 'user'],
    ['sessionStorage', 'isLoggedIn'],
    ['localStorage', 'user'],
    ['localStorage', 'isLoggedIn'],
    ['localStorage', 'refreshToken'],
    ['sessionStorage', 'user_permissions'],
    ['localStorage', 'user_permissions']
  ])
}

const getLoginUrlWithRedirect = () => {
  if (typeof window === 'undefined') return '/login'
  const currentPath = `${window.location.pathname}${window.location.search}${window.location.hash}`
  if (!currentPath || window.location.pathname.includes('/login')) return '/login'
  return `/login?redirect=${encodeURIComponent(currentPath)}`
}

const redirectToLogin = () => {
  if (typeof window === 'undefined') return
  if (window.location.pathname.includes('/login')) return
  window.location.replace(getLoginUrlWithRedirect())
}

const scheduleLoginRedirect = () => {
  const generation = authGeneration
  setTimeout(() => {
    if (generation === authGeneration) redirectToLogin()
  }, API_CONFIG.redirectDelayMs)
}

const resolveCsrfTokenUrl = () => {
  const base = String(api.defaults.baseURL || '/api').replace(/\/+$/, '')
  if (!base || base === '/') return '/api/csrf-token'
  return `${base}/csrf-token`
}

const fetchCsrfToken = async () => {
  if (csrfToken) return csrfToken
  if (!csrfTokenPromise) {
    const generation = csrfGeneration
    const principal = authGeneration
    const pending = axios.get(resolveCsrfTokenUrl(), {
      timeout: API_CONFIG.timeout,
      withCredentials: true
    }).then((response) => {
      if (principal !== authGeneration) {
        throw new axios.CanceledError('登录状态已变更，请重新提交操作')
      }
      if (generation !== csrfGeneration) return fetchCsrfToken()
      const body = response.data || {}
      const token = body.csrfToken || body.token || body.data?.csrfToken || body.data?.token || ''
      if (!token) {
        throw new Error('CSRF 响应中未包含令牌')
      }
      csrfToken = token
      return token
    }).finally(() => {
      if (csrfTokenPromise === pending) csrfTokenPromise = null
    })
    csrfTokenPromise = pending
  }
  return csrfTokenPromise
}

api.interceptors.request.use(
  async (config) => {
    config._authGeneration ??= authGeneration
    assertRequestSession(config)
    config.url = normalizeApiRequestUrl(config.url)
    const method = (config.method || 'get').toLowerCase()
    const url = config.url || ''
    if (method === 'get') {
      config.headers = config.headers || {}
      if (!config.headers['X-Data-Year'] && !config.headers['x-data-year']) {
        config.headers['X-Data-Year'] = getActiveDataYearHeader()
      }
    }
    const isAuthBootstrapRequest =
      url.includes('/csrf-token') ||
      url.includes('/auth/login')
    // HttpOnly Cookie 会话的写请求需要匹配当前会话的 CSRF 令牌。
    if (unsafeMethods.has(method) && !config.skipCsrf && !isAuthBootstrapRequest) {
      const csrf = await fetchCsrfToken()
      assertRequestSession(config)
      if (csrf) {
        config.headers = config.headers || {}
        config.headers['X-CSRF-Token'] = csrf
      }
    }

    return config
  },
  (error) => {
    console.error('请求拦截器错误:', error)
    return Promise.reject(error)
  }
)

// 响应拦截器 - 支持自动Token刷新
let isRefreshing = false
let failedQueue = []

const processQueue = (error) => {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error)
    } else {
      prom.resolve()
    }
  })
  failedQueue = []
}

api.interceptors.response.use(
  (response) => {
    assertRequestSession(response.config)
    // 解包后端 ResponseHandler 格式
    // 格式: { success: true, data: {...}, message: "..." }
    const responseData = response.data

    if (responseData && typeof responseData === 'object' && 'success' in responseData) {
      if (responseData.success === true) {
        const reqMethod = String(response.config?.method || 'get').toLowerCase()
        if (!['get', 'head', 'options'].includes(reqMethod) && !response.config?.url?.includes('/auth/refresh')) {
          bumpMutationRevision()
        }
        // 成功响应：解包 data 字段
        return {
          ...response,
          data: responseData.data,
          _message: responseData.message,
          _raw: responseData
        }
      } else {
        // 业务失败：抛出错误
        const error = new Error(responseData.message || '操作失败')
        error.response = response
        error.code = responseData.errorCode || 'BUSINESS_ERROR'
        normalizeApiError(error)
        throw error
      }
    }

    const reqMethod = String(response.config?.method || 'get').toLowerCase()
    if (!['get', 'head', 'options'].includes(reqMethod) && !response.config?.url?.includes('/auth/refresh')) {
      bumpMutationRevision()
    }
    return response
  },
  async (error) => {
    if (axios.isCancel(error)) return Promise.reject(error)
    const originalRequest = error.config || {}
    assertRequestSession(originalRequest)
    let errorMessage = normalizeApiError(error, '服务器错误，请稍后再试')

    if (error.response) {
      const status = error.response.status

      // 401错误 - 尝试自动刷新Token
      if (
        status === 401 &&
        !originalRequest._retry &&
        !originalRequest.url?.includes('/auth/login') &&
        !originalRequest.url?.includes('/auth/refresh')
      ) {
        // Queued requests also get a single refresh attempt.
        originalRequest._retry = true
        if (isRefreshing) {
          // 正在刷新Token，将请求加入队列
          return new Promise((resolve, reject) => {
            failedQueue.push({ resolve, reject })
          })
            .then(() => {
              return api(originalRequest)
            })
            .catch((err) => {
              return Promise.reject(err)
            })
        }

        isRefreshing = true

        try {
          // 尝试刷新Token
          await api.post('/auth/refresh')
          // Refresh may rotate CSRF cookie; drop cached token so the retry
          // and subsequent unsafe requests pick up a fresh value.
          resetCsrfToken({ sessionChanged: false })
          // 响应拦截器已经解包，直接使用 data
          processQueue(null)
          return api(originalRequest)
        } catch (refreshError) {
          processQueue(refreshError, null)
          assertRequestSession(originalRequest)
          // 刷新失败，清除所有认证信息并跳转登录
          clearClientAuthState()

          errorMessage = '登录已过期，请重新登录'

          showToast({
            type: 'fail',
            message: errorMessage,
            duration: API_CONFIG.toastDurationMs
          })

          // 延迟跳转，确保toast显示
          scheduleLoginRedirect()

          return Promise.reject(refreshError)
        } finally {
          isRefreshing = false
        }
      } else if (status === 401) {
        // 如果是登录或刷新接口返回401，直接跳转登录页
        if (
          originalRequest.url?.includes('/auth/login') ||
          originalRequest.url?.includes('/auth/refresh')
        ) {
          clearClientAuthState()

          if (!window.location.pathname.includes('/login')) {
            errorMessage = '登录已过期，请重新登录'
            showToast({
              type: 'fail',
              message: errorMessage,
              duration: API_CONFIG.toastDurationMs
            })

            scheduleLoginRedirect()
          }
        }
      } else if (status === 403) {
        const csrfErrorCode = error.response.data?.errorCode || error.response.data?.code
        if (csrfErrorCode === 'INVALID_CSRF_TOKEN' && !originalRequest._csrfRetry) {
          // CSRF token 失效，清除缓存后重新获取并重试一次
          resetCsrfToken({ sessionChanged: false })
          originalRequest._csrfRetry = true
          try {
            const newCsrf = await fetchCsrfToken()
            assertRequestSession(originalRequest)
            if (newCsrf) {
              originalRequest.headers = originalRequest.headers || {}
              delete originalRequest.headers['x-csrf-token']
              originalRequest.headers['X-CSRF-Token'] = newCsrf
              return api(originalRequest)
            }
          } catch (csrfError) {
            if (axios.isCancel(csrfError)) return Promise.reject(csrfError)
            // 重新获取 CSRF token 失败，走下面的错误提示
          }
        }
        errorMessage = normalizeApiError(error, '没有权限执行此操作')
      } else if (status === 404) {
        // 优先保留后端给出的业务中文提示（例如物料编码/业务单号），
        // 只有没有可读消息时才使用通用 404 文案。
        errorMessage = normalizeApiError(error, '请求的数据不存在或已被删除')
      } else {
        errorMessage = normalizeApiError(error, errorMessage)
      }
    } else if (error.request) {
      // 请求已发送但未收到响应
      errorMessage = '网络连接错误，请检查网络'

      // 自动重试：仅幂等安全方法，避免 POST/PUT/DELETE 重复出库/收款
      const method = String(originalRequest.method || 'get').toLowerCase()
      const safeMethod = method === 'get' || method === 'head' || method === 'options'
      const allowRetry = safeMethod || originalRequest.idempotent === true
      const shouldRetry =
        allowRetry &&
        (error.code === 'ECONNABORTED' || error.message.includes('Network Error'))
      if (shouldRetry) {
        if (!originalRequest._retryCount) {
          originalRequest._retryCount = 0
        }

        if (originalRequest._retryCount < API_CONFIG.retryCount) {
          originalRequest._retryCount++
          const delay = originalRequest._retryCount * API_CONFIG.retryBaseDelayMs
          console.warn(`网络请求失败: 正在进行第 ${originalRequest._retryCount} 次重试...`)

          return new Promise((resolve) => {
            setTimeout(() => {
              resolve(api(originalRequest))
            }, delay)
          })
        }
      }
    } else {
      // 请求设置时出错
      errorMessage = '请求发送失败'
    }

    showToast({
      type: 'fail',
      message: errorMessage,
      duration: API_CONFIG.toastDurationMs
    })

    return Promise.reject(error)
  }
)

let sharedSessionRefreshPromise = null

export const refreshSessionOnce = async () => {
  if (sharedSessionRefreshPromise) return sharedSessionRefreshPromise
  const generation = authGeneration
  sharedSessionRefreshPromise = (async () => {
    await api.post('/auth/refresh', {}, { _retry: true })
    if (generation !== authGeneration) {
      throw new axios.CanceledError('登录状态已变更，请重新登录')
    }
    resetCsrfToken({ sessionChanged: false })
    return true
  })().finally(() => {
    sharedSessionRefreshPromise = null
  })
  return sharedSessionRefreshPromise
}

const rawApiGet = api.get.bind(api)
api.get = createCachedGet(rawApiGet, {
  getAuthGeneration: () => authGeneration,
  getDataYear: getActiveDataYearHeader
})

export default api
