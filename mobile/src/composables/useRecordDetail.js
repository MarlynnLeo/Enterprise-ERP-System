import { onBeforeUnmount, ref, toValue, watch } from 'vue'
import { showToast } from 'vant'
import { extractApiData } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'

export function useRecordDetail(id, fetcher) {
  const record = ref(null), loading = ref(false), errorMessage = ref('')
  let requestId = 0, disposed = false
  onBeforeUnmount(() => { disposed = true; requestId++ })
  const load = async () => {
    const request = ++requestId
    const key = toValue(id)
    record.value = null; errorMessage.value = ''; loading.value = true
    try {
      const response = await fetcher(key)
      if (disposed || request !== requestId) return
      record.value = extractApiData(response, null)
    } catch (error) {
      if (disposed || request !== requestId) return
      errorMessage.value = getApiErrorMessage(error, '加载失败，请重试')
      showToast(errorMessage.value)
    } finally { if (request === requestId) loading.value = false }
  }
  watch(() => toValue(id), load, { immediate: true })
  return { record, loading, errorMessage, load }
}
