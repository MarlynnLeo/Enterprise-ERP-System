import { onActivated, onDeactivated, onMounted, onUnmounted } from 'vue'
import { getActivePinia } from 'pinia'
import { useAuthStore } from '@/stores/auth'
import { useSocket } from '@/composables/useSocket'
import { useVisibilityInterval } from '@/composables/useVisibilityInterval'
import { clearAllRequestCaches } from '@/utils/requestOptimizer'

const DEFAULT_FALLBACK_INTERVAL_MS = 30 * 1000
const DEFAULT_SOCKET_DEBOUNCE_MS = 250

/**
 * 数据概览静默实时同步组合式函数。
 * 优先响应服务端 Socket.IO 推送的 dataoverview:updated 事件，
 * 同时配合页面可见感知的低频兜底轮询，实现跨终端无遮罩实时同步。
 */
export function useDashboardRealtimeSync(domain, onSilentRefresh, options = {}) {
  const {
    pollIntervalMs = DEFAULT_FALLBACK_INTERVAL_MS,
    socketDebounceMs = DEFAULT_SOCKET_DEBOUNCE_MS,
    runOnVisible = true,
  } = options

  let disposed = false
  let active = true
  let inFlight = false
  let pendingTrigger = false
  let debounceTimer = null

  const clearDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  const isVisible = () =>
    typeof document === 'undefined' || document.visibilityState !== 'hidden'

  const triggerSilentRefresh = async () => {
    if (disposed || !active || !isVisible() || typeof onSilentRefresh !== 'function') return
    if (inFlight) {
      pendingTrigger = true
      return
    }
    inFlight = true
    pendingTrigger = false
    try {
      clearAllRequestCaches()
      await onSilentRefresh()
    } catch {
      // Silent background sync must never interrupt an active dashboard.
    } finally {
      inFlight = false
      if (pendingTrigger && !disposed && active && isVisible()) {
        pendingTrigger = false
        void triggerSilentRefresh()
      }
    }
  }

  const matchesDomain = (payload) => {
    const domains = payload?.domains
    if (!Array.isArray(domains) || domains.length === 0) return true
    return domains.includes('*') || domains.includes(domain)
  }

  const scheduleSocketRefresh = (payload) => {
    if (disposed || !active || !isVisible() || !matchesDomain(payload)) return
    clearDebounce()
    if (socketDebounceMs <= 0) {
      void triggerSilentRefresh()
      return
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      void triggerSilentRefresh()
    }, socketDebounceMs)
  }

  let socketController = null
  const ensureSocketSubscribed = () => {
    if (socketController || typeof onSilentRefresh !== 'function') return
    if (!getActivePinia()) return
    const authStore = useAuthStore()
    if (!authStore?.isAuthenticated) return
    socketController = useSocket({
      onDataOverviewUpdate: scheduleSocketRefresh,
    })
    socketController.connect()
  }

  useVisibilityInterval(triggerSilentRefresh, pollIntervalMs, {
    immediate: false,
    pauseOnDeactivate: true,
    runOnVisible: false,
  })

  const handleVisibilityRefresh = () => {
    if (!disposed && active && isVisible() && runOnVisible) {
      scheduleSocketRefresh({ domains: [domain] })
    }
  }

  onMounted(() => {
    active = true
    ensureSocketSubscribed()
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityRefresh)
    }
  })

  onActivated(() => {
    if (disposed) return
    active = true
    ensureSocketSubscribed()
  })

  onDeactivated(() => {
    active = false
    pendingTrigger = false
    clearDebounce()
  })

  onUnmounted(() => {
    disposed = true
    active = false
    pendingTrigger = false
    clearDebounce()
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityRefresh)
    }
    socketController?.disconnect()
    socketController = null
  })

  return {
    triggerSilentRefresh,
  }
}

export default useDashboardRealtimeSync
