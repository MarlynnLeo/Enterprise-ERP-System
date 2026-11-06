import { ref, toValue, watch } from 'vue'
import { showToast } from 'vant'
import { extractApiData } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

export function useRecordDetail(id, fetcher) {
  const record = ref(null), loading = ref(false), errorMessage = ref('')
  const scope = usePageRequestScope({ onResume: () => load(), onLeave: () => { loading.value = false } })
  const load = async () => {
    const isCurrent = scope.start('record')
    if (!isCurrent()) return
    const key = toValue(id)
    record.value = null; errorMessage.value = ''; loading.value = true
    if (key == null || String(key).trim() === '') { loading.value = false; return }
    try {
      const response = await fetcher(key)
      if (!isCurrent()) return
      record.value = extractApiData(response, null)
    } catch (error) {
      if (!isCurrent()) return
      errorMessage.value = getApiErrorMessage(error, '加载失败，请重试')
      showToast(errorMessage.value)
    } finally { if (isCurrent()) loading.value = false }
  }
  watch(() => toValue(id), load, { immediate: true })
  return { record, loading, errorMessage, load }
}
