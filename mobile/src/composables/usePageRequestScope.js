import {
  getCurrentInstance,
  getCurrentScope,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onScopeDispose
} from 'vue'

/** A result belongs to its page activation and the latest request with the same key. */
export function usePageRequestScope({ onResume, onLeave } = {}) {
  let state = 'active'
  let activation = 0
  const requests = new Map()

  const start = (key) => {
    if (state !== 'active') return () => false
    const request = (requests.get(key) || 0) + 1
    const currentActivation = activation
    requests.set(key, request)
    return () =>
      state === 'active' && activation === currentActivation && requests.get(key) === request
  }

  const invalidate = (key) => {
    if (key !== undefined) {
      // Keep the counter so reopening a picker cannot revive an earlier request.
      requests.set(key, (requests.get(key) || 0) + 1)
      return
    }
    activation += 1
    requests.clear()
  }

  const stop = (nextState) => {
    if (state === 'disposed') return
    const leaving = state === 'active'
    state = nextState
    if (leaving) {
      invalidate()
      onLeave?.()
    }
  }

  const dispose = () => stop('disposed')
  if (getCurrentScope()) onScopeDispose(dispose)
  if (getCurrentInstance()) {
    onBeforeUnmount(dispose)
    onDeactivated(() => stop('inactive'))
    onActivated(() => {
      if (state !== 'inactive') return
      state = 'active'
      onResume?.()
    })
  }

  return { start, invalidate }
}
