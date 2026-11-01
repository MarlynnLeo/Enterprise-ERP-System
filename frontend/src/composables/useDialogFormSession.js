import { onBeforeUnmount, ref, watch } from 'vue'

// A submission belongs to the dialog and record that started it.
export function useDialogFormSession(props) {
  const submitting = ref(false)
  let version = 0

  const invalidate = () => {
    version += 1
    submitting.value = false
  }
  const captureSession = () => {
    const captured = version
    return () => captured === version && props.modelValue
  }
  const beginSubmission = () => {
    if (submitting.value || !props.modelValue || props.readonly) return null
    const isCurrent = captureSession()
    submitting.value = true
    return {
      isCurrent,
      finish: () => { if (isCurrent()) submitting.value = false },
    }
  }

  watch([() => props.modelValue, () => props.editData, () => props.readonly], invalidate, { deep: true, flush: 'sync' })
  onBeforeUnmount(invalidate)
  return { submitting, beginSubmission, captureSession, invalidate }
}
