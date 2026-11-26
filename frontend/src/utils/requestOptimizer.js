const CACHEABLE_METHODS = new Set(['get'])
const MUTATION_METHODS = new Set(['post', 'put', 'patch', 'delete'])
const DOWNLOAD_RESPONSE_TYPES = new Set(['blob', 'arraybuffer', 'stream'])

const getHeader = (headers, name) => {
  if (!headers) return ''
  if (typeof headers.get === 'function') return headers.get(name) || headers.get(name.toLowerCase()) || ''
  return headers[name] || headers[name.toLowerCase()] || ''
}

const hashValue = (value) => {
  let hash = 0
  const text = String(value || '')

  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0
  }

  return Math.abs(hash).toString(36)
}

/**
 * 缓存身份键：Cookie 会话下没有 Authorization，必须按登录用户隔离。
 * 优先 config.metadata.userId / 全局 __erpUserId，否则退回 Authorization，最后 anon。
 */
const getAuthCacheKey = (headers, config = {}) => {
  const userId =
    config.metadata?.userId ??
    config.userId ??
    (typeof window !== 'undefined' ? window.__erpUserId : null)

  if (userId !== undefined && userId !== null && userId !== '') {
    return `user:${String(userId)}`
  }

  const authHeader = String(getHeader(headers, 'Authorization') || '').trim()
  if (authHeader) {
    return `auth:${hashValue(authHeader.replace(/^Bearer\s+/i, ''))}`
  }

  return 'anon'
}

/** 模块级清空：供 logout / 401 跨实例清理 */
const optimizerClearHandlers = new Set()

export const clearAllRequestCaches = () => {
  optimizerClearHandlers.forEach((fn) => {
    try {
      fn()
    } catch {
      // ignore
    }
  })
}

export const setRequestCacheUserId = (userId) => {
  if (typeof window === 'undefined') return
  if (userId === undefined || userId === null || userId === '') {
    delete window.__erpUserId
  } else {
    window.__erpUserId = userId
  }
  // 切换用户后立即清空，防止串数据
  clearAllRequestCaches()
  // A new cookie session may belong to the same user. Invalidate higher-level
  // option caches on every session confirmation/reset, not only ID changes.
  if (typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new Event('erp:session-changed'))
  }
}

const stableSerialize = (value) => {
  if (value === undefined) return '["undefined"]'
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (value instanceof Date) return JSON.stringify(['date', value.toISOString()])
  if (value instanceof URLSearchParams) return JSON.stringify(['query', [...value.entries()]])
  if (Array.isArray(value)) return JSON.stringify(['array', value.map(stableSerialize)])
  return JSON.stringify(['object', Object.keys(value).sort().map(key => [key, stableSerialize(value[key])])])
}

const MAX_FAST_CLONE_DEPTH = 32

const clonePlainValue = (value, depth = 0) => {
  if (!value || typeof value !== 'object') return value
  if (depth >= MAX_FAST_CLONE_DEPTH) return undefined
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value
  if (value instanceof ArrayBuffer) return value.slice(0)
  if (value instanceof Date) return new Date(value.getTime())
  if (value instanceof RegExp) return new RegExp(value.source, value.flags)

  if (Array.isArray(value)) {
    const length = value.length
    const cloned = new Array(length)
    for (let i = 0; i < length; i += 1) {
      const next = clonePlainValue(value[i], depth + 1)
      if (next === undefined && value[i] !== undefined) return undefined
      cloned[i] = next
    }
    return cloned
  }

  const proto = Object.getPrototypeOf(value)
  if (proto !== Object.prototype && proto !== null) {
    return undefined
  }

  const cloned = proto === null ? Object.create(null) : {}
  const keys = Object.keys(value)
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]
    const next = clonePlainValue(value[key], depth + 1)
    if (next === undefined && value[key] !== undefined) return undefined
    cloned[key] = next
  }
  return cloned
}

const cloneData = (value) => {
  if (!value || typeof value !== 'object') return value
  const fastCloned = clonePlainValue(value)
  if (fastCloned !== undefined) return fastCloned

  try {
    if (typeof window !== 'undefined' && typeof window.structuredClone === 'function') {
      return window.structuredClone(value)
    }
  } catch {
    // Fall back to JSON cloning below.
  }

  try {
    return JSON.parse(JSON.stringify(value))
  } catch {
    return value
  }
}

const isReadonlyCacheConfig = (config) => Boolean(config?.readonlyCache ?? config?.metadata?.readonlyCache)

const cloneResponse = (response, config, meta = {}, { copyData = true } = {}) => ({
  ...response,
  config,
  data: copyData ? cloneData(response.data) : response.data,
  _requestOptimizer: meta,
})

const isNoCacheRequest = (config) => {
  const cacheControl = String(getHeader(config.headers, 'Cache-Control')).toLowerCase()
  const pragma = String(getHeader(config.headers, 'Pragma')).toLowerCase()
  return cacheControl.includes('no-cache') || cacheControl.includes('no-store') || pragma.includes('no-cache')
}

export const applyRequestOptimizer = (apiInstance, axios, options = {}) => {
  const {
    defaultCacheTtl = 1500,
    maxCacheSize = 200,
    executeAdapter = (adapter, config) => adapter(config),
  } = options

  const inflightRequests = new Map()
  const responseCache = new Map()
  const originalAdapters = new WeakMap()
  let cacheGeneration = 0

  const clearCache = () => {
    cacheGeneration += 1
    responseCache.clear()
    inflightRequests.clear()
  }

  optimizerClearHandlers.add(clearCache)

  const extractMutationUrl = (config = {}) => {
    const baseUrl = String(config.baseURL || '')
    const rawUrl = String(config.url || '')
    if (!rawUrl) return ''
    if (/^https?:\/\//i.test(rawUrl)) return rawUrl
    return baseUrl && !rawUrl.startsWith(baseUrl)
      ? `${baseUrl.replace(/\/$/, '')}/${rawUrl.replace(/^\//, '')}`
      : rawUrl
  }

  const isTelemetryOnlyMutation = (url = '') =>
    /(?:^|\/)(?:user-activities\/online-time|errors\/report)(?:$|[/?#])/i.test(url)

  const notifyMutation = (config) => {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const url = extractMutationUrl(config)
      window.dispatchEvent(new CustomEvent('erp:api-mutated', url ? { detail: { url } } : undefined))
    }
  }

  const trimCache = () => {
    while (responseCache.size > maxCacheSize) {
      const firstKey = responseCache.keys().next().value
      responseCache.delete(firstKey)
    }
  }

  const getRequestKey = (config) => {
    const method = String(config.method || 'get').toLowerCase()
    const dataYear = String(getHeader(config.headers, 'X-Data-Year') || '')
    return [
      method,
      config.baseURL || '',
      config.url || '',
      stableSerialize(config.params),
      stableSerialize(config.data),
      getAuthCacheKey(config.headers, config),
      dataYear ? `year:${dataYear}` : '',
    ].join('::')
  }

  const getCacheEntry = (key) => {
    const entry = responseCache.get(key)
    if (!entry) return null
    if (Date.now() > entry.expiresAt) {
      responseCache.delete(key)
      return null
    }
    return entry.response
  }

  const setCacheEntry = (key, response, ttl, config) => {
    if (!ttl || ttl <= 0) return
    responseCache.set(key, {
      expiresAt: Date.now() + ttl,
      response: cloneResponse(response, config, { source: 'cache-store' }, { copyData: !isReadonlyCacheConfig(config) }),
    })
    trimCache()
  }

  const shouldOptimize = (config) => {
    const method = String(config.method || 'get').toLowerCase()
    if (!CACHEABLE_METHODS.has(method)) return false
    if (config.skipDedupe || config.dedupe === false) return false
    // A caller's cancellation must not cancel another page's transport.
    if (config.signal || config.cancelToken) return false
    if (DOWNLOAD_RESPONSE_TYPES.has(String(config.responseType || '').toLowerCase())) return false
    return true
  }

  const getCacheTtl = (config) => {
    if (config.skipCache || config.cache === false || isNoCacheRequest(config)) return 0
    const ttl = Number(config.cacheTtl ?? config.metadata?.cacheTtl ?? defaultCacheTtl)
    return Number.isFinite(ttl) && ttl > 0 ? ttl : 0
  }

  apiInstance.interceptors.request.use((config) => {
    const selectedAdapter = config.adapter || apiInstance.defaults.adapter || axios.defaults.adapter
    // Authentication refresh can replay response.config. Unwrap our previous
    // adapter so retries/deduplication are not recursively nested on each replay.
    const originalAdapter = originalAdapters.get(selectedAdapter) || (axios.getAdapter
      ? axios.getAdapter(selectedAdapter)
      : selectedAdapter)
    const setAdapter = (adapter) => {
      originalAdapters.set(adapter, originalAdapter)
      config.adapter = adapter
      return config
    }
    const request = (adapterConfig) => executeAdapter(originalAdapter, adapterConfig)

    if (!shouldOptimize(config)) return setAdapter(request)

    const key = getRequestKey(config)
    const cacheTtl = getCacheTtl(config)
    const cachedResponse = cacheTtl > 0 ? getCacheEntry(key) : null

    if (cachedResponse) {
      return setAdapter(async (adapterConfig) =>
        cloneResponse(cachedResponse, adapterConfig, { source: 'cache' }, { copyData: !isReadonlyCacheConfig(adapterConfig) })
      )
    }

    return setAdapter(async (adapterConfig) => {
      const running = inflightRequests.get(key)
      if (running) {
        const response = await running
        return cloneResponse(response, adapterConfig, { source: 'dedupe' }, { copyData: !isReadonlyCacheConfig(adapterConfig) })
      }

      const requestGeneration = cacheGeneration
      const requestPromise = request(adapterConfig)
        .then((response) => {
          // A read started before a mutation/session change can still finish,
          // but must not repopulate the cache with its older snapshot.
          if (requestGeneration === cacheGeneration) {
            setCacheEntry(key, response, cacheTtl, adapterConfig)
          }
          return response
        })
        .finally(() => {
          // Clearing the cache may have allowed a newer read of the same key.
          if (inflightRequests.get(key) === requestPromise) {
            inflightRequests.delete(key)
          }
        })

      inflightRequests.set(key, requestPromise)
      const response = await requestPromise
      // The network caller already owns this response. The cache stores its own
      // defensive snapshot above, so cloning the same large list a second time
      // only blocks the main thread during page navigation.
      return cloneResponse(response, adapterConfig, { source: 'network' }, { copyData: false })
    })
  })

  apiInstance.interceptors.response.use(
    (response) => {
      const method = String(response.config?.method || '').toLowerCase()
      if (MUTATION_METHODS.has(method)) {
        const url = extractMutationUrl(response.config)
        if (!isTelemetryOnlyMutation(url)) {
          // 必须清空所有 axios 实例缓存：业务里常见 api 写 + fastApi 读，
          // 若只清当前实例，列表/详情会继续命中旧 GET 缓存，操作后要点刷新才更新。
          clearAllRequestCaches()
        }
        notifyMutation(response.config)
      }
      return response
    },
    (error) => {
      const method = String(error.config?.method || '').toLowerCase()
      if (MUTATION_METHODS.has(method)) {
        const url = extractMutationUrl(error.config)
        if (!isTelemetryOnlyMutation(url)) {
          clearAllRequestCaches()
        }
        notifyMutation(error.config)
      }
      return Promise.reject(error)
    }
  )

  apiInstance.clearRequestCache = clearCache
  return { clearCache }
}
