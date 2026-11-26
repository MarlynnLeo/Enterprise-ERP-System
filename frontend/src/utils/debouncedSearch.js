import { onScopeDispose } from 'vue'

export const DEFAULT_REMOTE_SEARCH_DEBOUNCE_MS = 250

/**
 * 为远程下拉检索创建带作用域自动清理的防抖包装器。
 * 空关键词或延迟小于等于 0 时立即触发，避免打开下拉预热时产生额外等待。
 */
export function createDebouncedRemoteSearch(handler, delayMs = DEFAULT_REMOTE_SEARCH_DEBOUNCE_MS) {
  let timer = null

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  onScopeDispose(cancel)

  const run = (query = '', ...args) => {
    cancel()
    const normalized = typeof query === 'string' ? query.trim() : query
    if (!normalized || delayMs <= 0) {
      return handler(query, ...args)
    }
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        timer = null
        Promise.resolve(handler(query, ...args)).then(resolve, reject)
      }, delayMs)
    })
  }

  run.cancel = cancel
  run.immediate = (query = '', ...args) => {
    cancel()
    return handler(query, ...args)
  }

  return run
}
