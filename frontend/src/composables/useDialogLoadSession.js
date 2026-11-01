import { onBeforeUnmount, onDeactivated, ref, watch } from 'vue'

// Keep loaded content while a newer request is pending. Only its owner can commit.
export function useDialogLoadSession(visible, loading = ref(false)) {
  let version = 0
  let disposed = false
  const invalidate = () => {
    version += 1
    loading.value = false
  }
  const begin = () => {
    if (disposed) return null
    const request = ++version
    loading.value = true
    if (!visible.value) visible.value = true
    const isCurrent = () => !disposed && request === version && visible.value
    return {
      isCurrent,
      finish: () => { if (isCurrent()) loading.value = false }
    }
  }
  watch(visible, open => { if (!open) invalidate() }, { flush: 'sync' })
  onDeactivated(() => { invalidate(); visible.value = false })
  onBeforeUnmount(() => { disposed = true; invalidate() })
  return { loading, begin, invalidate }
}
