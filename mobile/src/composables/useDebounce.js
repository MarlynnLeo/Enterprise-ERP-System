/**
 * useDebounce.js
 * @description 通用防抖 composable，适用于搜索框等高频输入场景
 * @date 2026-04-18
 * @version 1.0.0
 */

import { getCurrentScope, onScopeDispose, ref, watch } from 'vue'

/**
 * 对 ref 值进行防抖处理
 *
 * @param {import('vue').Ref} source 源 ref
 * @param {number} delay 防抖延迟(ms)，默认 300
 * @returns {import('vue').Ref} 防抖后的 ref
 */
export function useDebouncedRef(source, delay = 300) {
  const debounced = ref(source.value)
  const update = useDebounceFn((val) => {
    debounced.value = val
  }, delay)
  watch(source, update)

  return debounced
}

/**
 * 对函数进行防抖包装
 *
 * @param {Function} fn 要防抖的函数
 * @param {number} delay 防抖延迟(ms)，默认 300
 * @returns {Function & { cancel: Function }} 防抖后的函数，可显式取消待执行回调
 */
export function useDebounceFn(fn, delay = 300) {
  let timer = null
  let disposed = false

  const cancel = () => {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  const debounced = (...args) => {
    if (disposed) return
    cancel()
    timer = setTimeout(() => {
      timer = null
      fn(...args)
    }, delay)
  }

  debounced.cancel = cancel
  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      cancel()
    })
  }
  return debounced
}
