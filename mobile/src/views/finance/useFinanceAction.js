import { computed, onBeforeUnmount, ref, toValue, watch } from 'vue'
import { showConfirmDialog, showToast } from 'vant'
import { useAuthStore } from '@/stores/auth'
import { getApiErrorMessage } from '@/utils/errorHandler'

export function useFinanceAction(route, detail, permission, stateAllowed) {
  const auth = useAuthStore()
  const busy = ref(false)
  let sequence = 0
  let disposed = false
  const key = () => `${route.path || ''}:${route.params.id || ''}`
  const sessionKey = () => `${auth.userId ?? auth.user?.id ?? ''}:${auth.getSessionGeneration?.() ?? ''}`
  const eligible = () => !disposed && !detail.loading.value && auth.hasPermission(toValue(permission))
    && detail.isCurrent(detail.record.value?.id) && stateAllowed(detail.record.value)
  const canAct = computed(() => !busy.value && eligible())
  watch(() => [route.path, route.params.id], () => { sequence += 1; busy.value = false })
  onBeforeUnmount(() => { disposed = true; sequence += 1 })
  const run = async ({ title, message, request, success, afterSuccess }) => {
    if (!canAct.value) return
    const token = ++sequence
    const routeKey = key()
    const session = sessionKey()
    const id = detail.record.value.id
    const current = () => !disposed && token === sequence && key() === routeKey && session === sessionKey()
    busy.value = true
    try {
      await showConfirmDialog({ title, message })
      if (!current() || !eligible() || String(detail.record.value.id) !== String(id)) return
      await request(id)
      if (!current()) return
      // Clear the actionable record before reloading, even when the reload fails.
      detail.record.value = null
      afterSuccess?.()
      showToast(success)
      await detail.reload()
    } catch (error) {
      if (current() && error !== 'cancel' && error !== 'close') showToast(getApiErrorMessage(error, '操作失败，请重试'))
    } finally { if (current()) busy.value = false }
  }
  return { busy, canAct, run }
}
