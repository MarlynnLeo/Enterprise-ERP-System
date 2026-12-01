import { ref } from 'vue'

/**
 * 创建统一的前台/后台并发加载状态控制器。
 * 隔离版本取消语义（isCurrent）、切页代际（invalidate）与前台转圈计数（loading），
 * 防止后台静默刷新覆盖版本号或 KeepAlive 切页导致 loading 永久卡死。
 */
export function createLoadTracker({ loading = ref(false), isDisposed = () => false, onInvalidate } = {}) {
  let version = 0
  let epoch = 0
  let activeForegroundLoads = 0

  const begin = ({ silent = false } = {}) => {
    const requestVersion = ++version
    const requestEpoch = epoch
    if (!silent) {
      activeForegroundLoads += 1
      loading.value = true
    }

    let finished = false
    const finish = () => {
      if (finished) return
      finished = true
      if (requestEpoch !== epoch) return
      if (!silent) {
        activeForegroundLoads = Math.max(0, activeForegroundLoads - 1)
      }
      if (!isDisposed() && activeForegroundLoads === 0) {
        loading.value = false
      }
    }

    return {
      isCurrent: () => !isDisposed() && requestVersion === version && requestEpoch === epoch,
      finish,
    }
  }

  const invalidate = () => {
    version += 1
    epoch += 1
    activeForegroundLoads = 0
    loading.value = false
    onInvalidate?.()
  }

  return {
    loading,
    begin,
    invalidate,
  }
}

export default createLoadTracker
