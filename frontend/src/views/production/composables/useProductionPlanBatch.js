import { computed, ref } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { ElMessage } from 'element-plus/es/components/message/index'
import { productionApi } from '@/api'
import { parseDataObject } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { isBatchOutcomeUnknown } from '@/utils/batchOperations'
import { PRODUCTION_STATUS_KEYS, PRODUCTION_PLAN_PUSHABLE_STATUSES } from '@/constants/systemConstants'
import { chunkArray, getStatusText, getRemainingQuantity, canPushDownPlan, canDeletePlan, canCancelPlan, resolvePlanProductionGroup } from './productionPlanHelpers'

export function useProductionPlanBatch({
  authStore,
  planBatchLoading,
  planDetailVisible,
  planAction,
  currentPlan,
  setCurrentPlanItem,
  planDetailTableRef,
  callbacks,
}) {
  const planBatchDialogVisible = ref(false)

  const planBatchOperation = ref('delete')

  const planBatchEntries = ref([])

  const planBatchAttempted = ref(false)

  const planBatchSession = useDialogLoadSession(planBatchDialogVisible, planBatchLoading)

  const planBatchOperations = {
    delete: { label: '删除', permission: 'production:plans:delete', allowed: canDeletePlan },
    cancel: { label: '取消', permission: 'production:plans:cancel', allowed: canCancelPlan },
    pushdown: { label: '下推', permission: 'production:plans:pushdown', allowed: canPushDownPlan }
  }

  const planBatchConfig = computed(() => planBatchOperations[planBatchOperation.value])

  const planBatchRunning = computed(() => planAction.value.startsWith('batch-'))

  const planBatchTitle = computed(() => `批量${planBatchConfig.value.label}生产计划`)

  const planBatchTargets = computed(() => planBatchEntries.value.filter(entry => ['ready', 'failed'].includes(entry.result)))

  const planBatchSummary = computed(() => {
    const entries = planBatchEntries.value
    return {
      total: entries.length,
      success: entries.filter(entry => entry.result === 'success').length,
      failed: entries.filter(entry => entry.result === 'failed').length,
      uncertain: entries.filter(entry => entry.result === 'unknown').length,
      skipped: entries.filter(entry => entry.result === 'skipped').length
    }
  })

  const planBatchStatusText = entry => ({
    ready: '待处理', running: '处理中', success: '成功', failed: '失败', skipped: '跳过', unknown: '待核对'
  }[entry.result] || '')

  const planBatchStatusType = entry => ({
    ready: 'info', running: 'warning', success: 'success', failed: 'danger', skipped: 'info', unknown: 'warning'
  }[entry.result] || 'info')

  const planBatchSkipReason = (row, operation) => {
    if (!row?.id || !row.status) return '未能取得有效计划资料'
    if (operation === 'delete' && !canDeletePlan(row)) return '仅草稿计划可以删除'
    if (operation === 'cancel' && !canCancelPlan(row)) return `当前状态「${getStatusText(row.status)}」不可取消`
    if (operation === 'pushdown') {
      if (!PRODUCTION_PLAN_PUSHABLE_STATUSES.includes(row.status)) return `当前状态「${getStatusText(row.status)}」不可下推`
      if (getRemainingQuantity(row) <= 0) return '已全部下推完成'
    }
    return ''
  }

  const openPlanBatch = async (operation, rows) => {
    if (callbacks.isDetailBusy() || planBatchLoading.value) return
    const config = planBatchOperations[operation]
    if (!config || !authStore.hasPermission(config.permission)) {
      ElMessage.error('无权执行此批量操作')
      return
    }
    const uniqueRows = [...new Map((rows || []).filter(row => row?.id).map(row => [String(row.id), { ...row }])).values()]
    if (!uniqueRows.length) return
    planBatchOperation.value = operation
    planBatchAttempted.value = false
    planDetailVisible.value = false
    const session = planBatchSession.begin()
    if (!session) return
    const entries = []
    try {
      for (const chunk of chunkArray(uniqueRows, 5)) {
        if (!session.isCurrent()) return
        const results = await Promise.allSettled(chunk.map(row => productionApi.getProductionPlan(row.id)))
        if (!session.isCurrent()) return
        results.forEach((result, index) => {
          const original = chunk[index]
          const latest = result.status === 'fulfilled' ? parseDataObject(result.value, { enableLog: false }) : null
          const row = latest?.id ? { ...original, ...latest } : original
          const reason = result.status === 'rejected'
            ? getApiErrorMessage(result.reason, '加载计划失败')
            : !latest?.id ? '未能取得有效计划资料' : planBatchSkipReason(row, operation)
          entries.push({ row, quantity: getRemainingQuantity(row), result: reason ? 'skipped' : 'ready', message: reason })
        })
      }
      if (session.isCurrent()) planBatchEntries.value = entries
    } finally {
      session.finish()
    }
  }

  const confirmPlanBatch = async () => {
    if (callbacks.isDetailBusy() || planBatchLoading.value || !planBatchDialogVisible.value) return
    const operation = planBatchOperation.value
    const config = planBatchOperations[operation]
    if (!authStore.hasPermission(config.permission)) {
      ElMessage.error('无权执行此批量操作')
      return
    }
    const targets = planBatchTargets.value.map(entry => ({ entry, row: { ...entry.row }, quantity: Number(entry.quantity) }))
    if (!targets.length) return
    if (operation === 'pushdown') {
      const invalid = targets.find(item => !Number.isFinite(item.quantity) || item.quantity <= 0 || item.quantity > getRemainingQuantity(item.row))
      if (invalid) {
        ElMessage.warning(`计划 ${invalid.row.code || invalid.row.id} 的下推数量必须大于 0 且不超过剩余数量 ${getRemainingQuantity(invalid.row)}`)
        return
      }
    }
    planAction.value = `batch-${operation}`
    planBatchAttempted.value = true
    let changed = false
    try {
      // One confirmation owns the whole batch. Each request retains the existing transaction and document chain.
      for (const { entry, row, quantity } of targets) {
        entry.result = 'running'
        entry.message = ''
        try {
          if (operation === 'delete') {
            await productionApi.deleteProductionPlan(row.id)
            if (String(currentPlan.value?.id) === String(row.id)) {
              currentPlan.value = null
              setCurrentPlanItem(null)
            }
          } else if (operation === 'cancel') {
            await productionApi.updateProductionPlanStatus(row.id, { status: PRODUCTION_STATUS_KEYS.CANCELLED })
          } else {
            const full = quantity === getRemainingQuantity(row)
            const response = await productionApi.createProductionTask({
              plan_id: row.id,
              product_id: row.productId,
              quantity,
              manager: await resolvePlanProductionGroup(row),
              remarks: full
                ? `由生产计划 ${row.code} 批量全部下推`
                : `由生产计划 ${row.code} 批量部分下推（${quantity}/${row.quantity}）`
            })
            const task = parseDataObject(response, { enableLog: false })
            entry.message = task?.code ? `已生成任务 ${task.code}` : '生产任务已生成'
          }
          entry.result = 'success'
          changed = true
        } catch (error) {
          const uncertainPush = operation === 'pushdown' && isBatchOutcomeUnknown(error)
          entry.result = uncertainPush ? 'unknown' : 'failed'
          entry.message = uncertainPush
            ? `下推结果未确认，请关闭后刷新核对生产任务：${getApiErrorMessage(error, '连接中断')}`
            : getApiErrorMessage(error, `${config.label}失败`)
        }
      }
      if (changed) {
        await callbacks.fetchPlanList()
      }
      const results = planBatchEntries.value.map(entry => ({ row: entry.row, key: String(entry.row.id),
        label: entry.row.code || String(entry.row.id), status: entry.result, message: entry.message }))
      await planDetailTableRef.value?.applyBatchResults?.({ results,
        successes: results.filter(result => result.status === 'success'),
        failures: results.filter(result => result.status === 'failed'),
        skipped: results.filter(result => result.status === 'skipped') })
    } finally {
      planAction.value = ''
    }
  }

  return {
    planBatchDialogVisible,
    planBatchOperation,
    planBatchEntries,
    planBatchAttempted,
    planBatchConfig,
    planBatchRunning,
    planBatchTitle,
    planBatchTargets,
    planBatchSummary,
    planBatchStatusText,
    planBatchStatusType,
    openPlanBatch,
    confirmPlanBatch,
  }
}
