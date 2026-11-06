import { onBeforeUnmount, ref, toValue } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import { useAuthStore } from '@/stores/auth'
import { getApiErrorMessage } from '@/utils/errorHandler'

export function useHrSubmission(form) {
  const submitting = ref(false)
  const completed = ref(false)
  const router = useRouter()
  const authStore = useAuthStore()
  let disposed = false
  onBeforeUnmount(() => { disposed = true })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })
  const submit = async (action, message) => {
    if (submitting.value || completed.value || disposed) return
    submitting.value = true
    const generation = authStore.getSessionGeneration?.()
    const isCurrent = () => !disposed && generation === authStore.getSessionGeneration?.()
    const snapshot = JSON.parse(JSON.stringify(toValue(form)))
    try {
      const response = await action(snapshot, isCurrent)
      if (!isCurrent()) return
      completed.value = true
      if (isCurrent()) {
        markSaved()
        submitting.value = false
        showToast({ type: 'success', message: response?._message || message })
        await router.back()
      }
    } catch (error) {
      if (isCurrent()) showToast(completed.value ? '保存已完成，请返回列表查看' : getApiErrorMessage(error, '保存失败，请重试'))
    } finally {
      submitting.value = false
    }
  }
  return { submitting, completed, submit, markSaved }
}
