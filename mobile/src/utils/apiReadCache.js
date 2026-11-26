const LONG_TTL_PATTERN =
  /\/(cash-transactions\/options|accounts|periods|assets\/categories|departments|base-data\/|settings|dictionary)(\/|$|\?)/
const MEDIUM_TTL_PATTERN = /\/(finance\/reports\/|aging|dashboard|statistics|stats)(\/|$|\?)/
const EXCLUDED_URL_PATTERN = /\/(auth\/|csrf-token)/

const MAX_CACHE_ENTRIES = 120
const LONG_TTL_MS = 30_000
const MEDIUM_TTL_MS = 15_000
const DEFAULT_TTL_MS = 6_000

const readCache = new Map()
const inFlightGets = new Map()
let mutationRevision = 0
let bypassCacheDepth = 0
let lastAuthGeneration = null

function clearAllCaches() {
  readCache.clear()
  inFlightGets.clear()
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('erp:data-year-changed', clearAllCaches)
}

export function getMutationRevision() {
  return mutationRevision
}

export function bumpMutationRevision() {
  mutationRevision += 1
  clearAllCaches()
}

export function runFreshRead(fn) {
  bypassCacheDepth += 1
  try {
    return fn()
  } finally {
    bypassCacheDepth = Math.max(0, bypassCacheDepth - 1)
  }
}

export function resolveGetCacheTtl(url, config = {}) {
  if (!url || typeof url !== 'string') return 0
  if (EXCLUDED_URL_PATTERN.test(url)) return 0
  if (config.cache === false || config.skipCache === true || config.signal) return 0
  if (config._retry || config._csrfRetry || Number(config._retryCount) > 0) return 0
  if (config.responseType && config.responseType !== 'json' && config.responseType !== 'text') {
    return 0
  }
  if (LONG_TTL_PATTERN.test(url)) return LONG_TTL_MS
  if (MEDIUM_TTL_PATTERN.test(url)) return MEDIUM_TTL_MS
  return DEFAULT_TTL_MS
}

function stableSerialize(value) {
  if (value === undefined) return undefined
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => stableSerialize(item))
  if (value instanceof Date) return value.toISOString()
  if (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null) {
    throw new Error('non-plain param')
  }
  const sorted = {}
  for (const key of Object.keys(value).sort()) {
    const serialized = stableSerialize(value[key])
    if (serialized !== undefined) sorted[key] = serialized
  }
  return sorted
}

function buildCacheKey({ authGeneration, dataYear, url, config }) {
  try {
    const normalizedUrl = String(url).startsWith('/api/') ? String(url).slice(4) : String(url)
    const serializedParams = config?.params ? JSON.stringify(stableSerialize(config.params)) : ''
    return `${authGeneration}|${dataYear}|${normalizedUrl}|${serializedParams}`
  } catch {
    return null
  }
}

function clonePayload(data) {
  if (data === null || data === undefined || typeof data !== 'object') return data
  if (typeof Blob !== 'undefined' && data instanceof Blob) return null
  if (typeof ArrayBuffer !== 'undefined' && (data instanceof ArrayBuffer || ArrayBuffer.isView(data))) {
    return null
  }
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(data)
    } catch {
      // fallback below
    }
  }
  try {
    return JSON.parse(JSON.stringify(data))
  } catch {
    return null
  }
}

function cloneResponse(response, requestConfig) {
  if (response?.data === null || response?.data === undefined || typeof response?.data !== 'object') {
    return { ...response, config: requestConfig }
  }
  const clonedData = clonePayload(response.data)
  if (clonedData === null && response.data !== null) return null
  return { ...response, config: requestConfig, data: clonedData }
}

function pruneCache() {
  while (readCache.size > MAX_CACHE_ENTRIES) {
    const oldestKey = readCache.keys().next().value
    readCache.delete(oldestKey)
  }
}

/**
 * 为移动端 axios `api.get` 提供并发请求去重与短时只读缓存（自动隔离会话与数据年度）。
 */
export function createCachedGet(rawGet, { getAuthGeneration, getDataYear }) {
  return function cachedGet(url, config = {}) {
    const authGeneration = getAuthGeneration()
    if (lastAuthGeneration !== null && lastAuthGeneration !== authGeneration) {
      clearAllCaches()
    }
    lastAuthGeneration = authGeneration

    const ttl = resolveGetCacheTtl(url, config)
    const dataYear = getDataYear()
    const key = ttl > 0 ? buildCacheKey({ authGeneration, dataYear, url, config }) : null

    if (!key) {
      return rawGet(url, config)
    }

    if (bypassCacheDepth > 0) {
      readCache.delete(key)
      inFlightGets.delete(key)
      return rawGet(url, config)
    }

    const cached = readCache.get(key)
    if (cached) {
      if (Date.now() < cached.expiresAt && cached.mutationRevision === mutationRevision) {
        readCache.delete(key)
        readCache.set(key, cached)
        const cloned = cloneResponse(cached.response, config)
        if (cloned) return Promise.resolve(cloned)
      }
      readCache.delete(key)
    }

    const pending = inFlightGets.get(key)
    if (pending) {
      return pending.promise.then((response) => cloneResponse(response, config) || response)
    }

    const startedRevision = mutationRevision
    const entry = {
      promise: null,
      authGeneration
    }
    entry.promise = rawGet(url, config)
      .then((response) => {
        if (getAuthGeneration() === authGeneration && mutationRevision === startedRevision) {
          const storable = cloneResponse(response, undefined)
          if (storable) {
            readCache.set(key, {
              response: storable,
              expiresAt: Date.now() + ttl,
              mutationRevision: startedRevision
            })
            pruneCache()
          }
        }
        return response
      })
      .finally(() => {
        if (inFlightGets.get(key) === entry) {
          inFlightGets.delete(key)
        }
      })

    inFlightGets.set(key, entry)
    return entry.promise.then((response) => cloneResponse(response, config) || response)
  }
}

export { clearAllCaches as clearApiReadCache }
