import { onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { showToast, showConfirmDialog, closeDialog } from 'vant'
import { qualityApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { extractApiData } from '@/utils/apiHelper'
import { buildInspectionItemPayload } from '@/utils/inspectionItemPayload'
import {
  normalizeQualityItems,
  validateQualityItems,
  samplingPayload,
  validateSampling
} from '@/utils/qualityForm'
import { getApiErrorMessage } from '@/utils/errorHandler'

/** Snapshot the current actor so relogin cannot inherit an older request or picker. */
export function useQualityInspectionSession() {
  const auth = useAuthStore()
  const currentSession = () => ({
    userId: String(auth.userId ?? auth.user?.id ?? ''),
    generation: auth.getSessionGeneration?.() ?? 0
  })
  const hasUser = (owner) => Number.isSafeInteger(Number(owner.userId)) && Number(owner.userId) > 0
  const ownsSession = (owner) => {
    const current = currentSession()
    return (
      hasUser(owner) && current.userId === owner.userId && current.generation === owner.generation
    )
  }
  const watchSession = (onChange) =>
    watch(
      () => {
        const owner = currentSession()
        return [owner.userId, owner.generation]
      },
      onChange,
      { flush: 'sync' }
    )
  return { currentSession, hasUser, ownsSession, watchSession }
}

/** One action lock and one confirmation owner for both inspection detail pages. */
export function useQualityInspectionDetailActions({
  inspectionType,
  fetchInspection,
  inspectForm,
  inspectItems,
  confirmationMessage,
  completionMessage,
  completionError = '操作失败',
  onLoaded,
  onLeave
}) {
  const route = useRoute()
  const router = useRouter()
  const { currentSession, hasUser, ownsSession, watchSession } = useQualityInspectionSession()
  const inspection = ref(null)
  const loading = ref(false)
  const errorMessage = ref('')
  const submitting = ref(false)
  const typeLabel = inspectionType === 'final' ? '成品' : '过程'
  let activeAction = null
  let navigationTimer

  const currentId = () => String(route.params.id ?? '')
  const cancelNavigation = () => {
    if (navigationTimer !== undefined) clearTimeout(navigationTimer)
    navigationTimer = undefined
  }
  const abandonConfirmation = () => {
    const cancel = activeAction?.cancelConfirmation
    if (!cancel) return
    activeAction.cancelConfirmation = null
    cancel(false)
    // Vant hides the dialog without settling its promise, so cancel the owned race too.
    closeDialog()
  }
  const stopInteractions = () => {
    cancelNavigation()
    abandonConfirmation()
    onLeave?.()
  }

  const requests = usePageRequestScope({
    onResume: () => {
      isPageCurrent = requests.start('page')
      void loadDetail()
    },
    onLeave: () => {
      stopInteractions()
      loading.value = false
      // A sent mutation keeps its lock until its own promise settles.
    }
  })
  let isPageCurrent = requests.start('page')
  const isPageActive = () => isPageCurrent() && hasUser(currentSession())
  const capture = (key) => ({
    id: currentId(),
    session: currentSession(),
    isCurrent: requests.start(key)
  })
  const ownsContext = (context) =>
    isPageCurrent() &&
    context.isCurrent() &&
    ownsSession(context.session) &&
    currentId() === context.id

  const loadDetail = async () => {
    if (!isPageActive()) return false
    const context = capture('detail')
    if (!ownsContext(context)) return false
    loading.value = true
    errorMessage.value = ''
    try {
      const response = await fetchInspection(context.id)
      if (!ownsContext(context)) return false
      const data = extractApiData(response, null)
      if (!data?.id || Number(data.id) !== Number(context.id)) {
        const error = new Error('inspection not found')
        error.code = 'NOT_FOUND'
        throw error
      }
      inspection.value = data
      inspectItems.value = normalizeQualityItems(data.items || [])
      inspectForm.qualifiedQuantity = data.qualifiedQuantity ?? data.quantity ?? 0
      inspectForm.unqualifiedQuantity = data.unqualifiedQuantity || 0
      inspectForm.note = data.note || ''
      onLoaded?.(data)
      return true
    } catch (error) {
      if (!ownsContext(context)) return false
      console.error('加载' + typeLabel + '检验详情失败:', error)
      inspection.value = null
      const forbidden = error?.response?.status === 403
      const missing = error?.response?.status === 404 || error?.code === 'NOT_FOUND'
      const fallback = forbidden
        ? '没有权限查看此' + typeLabel + '检验记录'
        : missing
          ? typeLabel + '检验记录不存在或已被删除'
          : '加载失败，请重试'
      errorMessage.value = forbidden || missing ? fallback : getApiErrorMessage(error, fallback)
      showToast(errorMessage.value)
      return false
    } finally {
      if (ownsContext(context)) loading.value = false
    }
  }

  const refreshContext = () => {
    stopInteractions()
    requests.invalidate()
    isPageCurrent = requests.start('page')
    inspection.value = null
    inspectItems.value = []
    loading.value = false
    errorMessage.value = ''
    if (isPageActive()) void loadDetail()
  }
  watch(currentId, refreshContext, { flush: 'sync' })
  watchSession(refreshContext)

  const beginAction = (kind) => {
    if (submitting.value || loading.value || !isPageActive() || !inspection.value?.id) return null
    if (kind === 'start' && inspection.value.status !== 'pending') return null
    if (kind === 'complete' && !['pending', 'in_progress'].includes(inspection.value.status))
      return null
    const context = capture('action')
    if (!ownsContext(context) || Number(inspection.value.id) !== Number(context.id)) return null
    cancelNavigation()
    // Own the action before validation or an asynchronous confirmation can yield.
    submitting.value = true
    const action = { ...context, id: inspection.value.id, routeId: context.id, kind }
    activeAction = action
    return action
  }
  const ownsAction = (action) =>
    isPageCurrent() &&
    action.isCurrent() &&
    ownsSession(action.session) &&
    currentId() === action.routeId
  const finishAction = (action) => {
    if (activeAction !== action) return
    activeAction = null
    submitting.value = false
  }
  const applyStatus = (action, status) => {
    if (ownsAction(action) && Number(inspection.value?.id) === Number(action.id)) {
      inspection.value.status = status
    }
  }

  const handleStart = async () => {
    const action = beginAction('start')
    if (!action) return false
    try {
      await qualityApi.startInspection(action.id)
      if (!ownsAction(action)) return false
      applyStatus(action, 'in_progress')
      showToast('检验已开始')
      return true
    } catch (error) {
      if (ownsAction(action)) {
        console.error('开始检验失败:', error)
        showToast(getApiErrorMessage(error, '操作失败'))
      }
      return false
    } finally {
      finishAction(action)
    }
  }

  const buildCompletion = () => {
    const q = Number(inspectForm.qualifiedQuantity)
    const uq = Number(inspectForm.unqualifiedQuantity)
    if (
      !Number.isFinite(q) ||
      !Number.isFinite(uq) ||
      q < 0 ||
      uq < 0 ||
      q + uq <= 0 ||
      Math.abs(q + uq - Number(inspection.value.quantity)) > 0.0001
    ) {
      return { error: '合格与不合格数量必须非负且合计等于检验数量' }
    }
    const samplingError = validateSampling(inspection.value)
    if (samplingError) return { error: samplingError }
    const itemError = validateQualityItems(inspectItems.value)
    if (itemError) return { error: itemError }
    if (uq === 0 && inspectItems.value.some((item) => item.result === 'failed')) {
      return { error: '存在不合格检验项目，请核实不合格数量' }
    }
    const status = uq > 0 ? (q > 0 ? 'partial' : 'failed') : 'passed'
    return {
      payload: JSON.parse(
        JSON.stringify({
          ...samplingPayload(inspection.value),
          qualifiedQuantity: q,
          unqualifiedQuantity: uq,
          status,
          items: inspectItems.value.map(buildInspectionItemPayload),
          note: inspectForm.note
        })
      )
    }
  }

  const confirmCompletion = async (action) => {
    const abandoned = new Promise((resolve) => {
      action.cancelConfirmation = resolve
    })
    try {
      const confirmed = showConfirmDialog({
        title: '确认完成',
        message: confirmationMessage,
        closeOnPopstate: false
      }).then(
        () => true,
        (error) => {
          if (error === 'cancel' || error === 'close') return false
          throw error
        }
      )
      return await Promise.race([confirmed, abandoned])
    } finally {
      action.cancelConfirmation = null
    }
  }

  const handleComplete = async () => {
    const action = beginAction('complete')
    if (!action) return false
    try {
      const completion = buildCompletion()
      if (completion.error) {
        showToast(completion.error)
        return false
      }
      const accepted = await confirmCompletion(action)
      if (!accepted || !ownsAction(action)) return false
      await qualityApi.completeInspection(action.id, completion.payload)
      if (!ownsAction(action)) return false
      applyStatus(action, completion.payload.status)
      showToast(completionMessage)
      await loadDetail()
      if (!ownsAction(action)) return false
      navigationTimer = setTimeout(() => {
        navigationTimer = undefined
        if (ownsAction(action)) router.go(-1)
      }, 1000)
      return true
    } catch (error) {
      if (ownsAction(action)) {
        console.error('完成检验失败:', error)
        showToast(getApiErrorMessage(error, completionError))
      }
      return false
    } finally {
      finishAction(action)
    }
  }

  const updateSampling = (value) => {
    if (
      !isPageActive() ||
      submitting.value ||
      loading.value ||
      inspection.value?.status !== 'in_progress' ||
      Number(value?.id) !== Number(inspection.value.id)
    )
      return
    inspection.value = value
  }

  onMounted(() => {
    void loadDetail()
  })

  return {
    inspection,
    loading,
    errorMessage,
    submitting,
    loadDetail,
    handleStart,
    handleComplete,
    updateSampling,
    isPageActive
  }
}
