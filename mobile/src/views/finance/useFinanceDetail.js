import { onBeforeUnmount, ref, watch } from 'vue'
import { extractApiData } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'

/** Keep a cached detail page bound to the current document, including retries. */
export function useFinanceDetail(route, fetchRecord, { scope, select = value => value } = {}) {
  const record = ref(null)
  const loading = ref(false)
  const errorMessage = ref('')
  let sequence = 0
  let disposed = false
  const routeKey = () => `${route.path || ''}:${route.params.id || ''}`
  const inScope = () => !route.path || !scope || scope(route.path)
  const isCurrent = id => !disposed && inScope() && String(route.params.id) === String(id) && String(record.value?.id) === String(id)

  const reload = async () => {
    const request = ++sequence
    const key = routeKey()
    const current = () => !disposed && request === sequence && key === routeKey() && inScope()
    record.value = null
    errorMessage.value = ''
    loading.value = inScope()
    if (!inScope()) return
    const id = route.params.id
    try {
      if (!/^\d+$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) <= 0) throw new Error('记录编号无效')
      const response = await fetchRecord(id)
      if (!current()) return
      const data = select(extractApiData(response, null))
      if (!data || String(data.id) !== String(id)) throw new Error('记录不存在或数据不完整，请重新加载')
      record.value = data
    } catch (error) {
      if (current()) errorMessage.value = getApiErrorMessage(error, '加载失败，请重试')
    } finally {
      if (current()) loading.value = false
    }
  }
  watch(() => [route.path, route.params.id], reload, { immediate: true })
  onBeforeUnmount(() => { disposed = true; sequence += 1 })
  return { record, loading, errorMessage, reload, isCurrent }
}
