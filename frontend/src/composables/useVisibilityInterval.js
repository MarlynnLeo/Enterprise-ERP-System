import { onActivated, onDeactivated, onMounted, onUnmounted } from 'vue'

/**
 * 页面可见性与 KeepAlive 活跃状态感知的定时轮询 composable。
 * 在浏览器标签隐藏或 KeepAlive 缓存页失活时自动暂停定时器，避免后台无效请求与内存/CPU 浪费。
 */
export function useVisibilityInterval(
  callback,
  intervalMs,
  { immediate = false, pauseOnDeactivate = true, runOnVisible = false } = {}
) {
  let timer = null
  let isActive = true
  let isDisposed = false

  const stop = () => {
    if (timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  const isDocumentHidden = () =>
    typeof document !== 'undefined' && document.visibilityState === 'hidden'

  const tick = () => {
    if (isDisposed || (pauseOnDeactivate && !isActive) || isDocumentHidden()) return
    Promise.resolve(callback()).catch(() => {})
  }

  const start = () => {
    if (isDisposed || timer !== null || !intervalMs || intervalMs <= 0) return
    if (pauseOnDeactivate && !isActive) return
    if (isDocumentHidden()) return
    timer = setInterval(tick, intervalMs)
  }

  const handleVisibilityChange = () => {
    if (isDocumentHidden()) {
      stop()
    } else if (!isDisposed && (!pauseOnDeactivate || isActive)) {
      if (runOnVisible) tick()
      start()
    }
  }

  onMounted(() => {
    isActive = true
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange)
    }
    if (immediate) tick()
    start()
  })

  if (pauseOnDeactivate) {
    onActivated(() => {
      isActive = true
      if (runOnVisible) tick()
      start()
    })

    onDeactivated(() => {
      isActive = false
      stop()
    })
  }

  onUnmounted(() => {
    isDisposed = true
    isActive = false
    stop()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange)
    }
  })

  return { start, stop }
}
