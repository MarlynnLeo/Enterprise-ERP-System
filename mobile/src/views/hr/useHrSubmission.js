import { onBeforeUnmount, ref, toValue } from 'vue'
import { useRouter } from 'vue-router'
import { showToast } from 'vant'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'

export function useHrSubmission(form) {
  const submitting = ref(false)
  const completed = ref(false)
  const router = useRouter()
  let disposed = false
  onBeforeUnmount(() => { disposed = true })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })
  const submit = async (action, message) => {
    if (submitting.value || completed.value || disposed) return
    submitting.value = true
    const snapshot = JSON.parse(JSON.stringify(toValue(form)))
    try {
      const response = await action(snapshot)
      completed.value = true
      if (!disposed) {
        markSaved()
        submitting.value = false
        showToast({ type: 'success', message: response?._message || message })
        router.back()
      }
    } catch (error) {
      if (!disposed) showToast(error?.response?.data?.message || error?.message || '保存失败，请重试')
    } finally {
      submitting.value = false
    }
  }
  return { submitting, completed, submit, markSaved }
}
