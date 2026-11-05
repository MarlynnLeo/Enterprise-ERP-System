import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { showToast } from 'vant'
import { inventoryApi } from '@/api'
import { useDebounceFn } from '@/composables/useDebounce'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { useAuthStore } from '@/stores/auth'
import { extractApiData, extractApiList } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { createIdempotencyKey } from '@/utils/idempotency'
import {
  clearPendingInventoryCreate,
  isInventoryCreateSessionCurrent,
  openInventoryCreateSession,
  readPendingInventoryCreate,
  savePendingInventoryCreate
} from '@/utils/inventoryCreateSession'

/** Shared picker and submission lifecycle for inventory document creation. */
export function useInventoryCreateForm({
  form,
  documentType,
  createDocument,
  successMessage,
  onCreated,
  onClosePickers
}) {
  const auth = useAuthStore()
  const submitting = ref(false)
  const submitted = ref(false)
  const pending = shallowRef(null)
  const completedRecord = shallowRef(null)
  const recoveryError = ref('')
  let owner = null
  const submitDisabled = computed(
    () =>
      submitting.value ||
      submitted.value ||
      Boolean(recoveryError.value) ||
      pending.value?.conflict === true
  )
  const formLocked = computed(() => submitDisabled.value || Boolean(pending.value))
  const submissionUncertain = computed(
    () => Boolean(pending.value) && !submitted.value && !submitting.value
  )
  const submissionNotice = computed(() => {
    if (submitted.value) {
      const number = completedRecord.value?.[`${documentType}No`] || completedRecord.value?.id
      return `单据${number ? ` ${number}` : ''}已创建，请到列表查看。`
    }
    if (recoveryError.value) return recoveryError.value
    if (pending.value?.conflict)
      return '原提交记录与当前内容不一致，请到单据列表核实，暂不能继续提交。'
    return pending.value ? '提交结果待核对，请核对并继续原提交，系统会保留同一张单据。' : ''
  })
  const ownsSession = () =>
    owner && String(auth.userId) === owner.userId && isInventoryCreateSessionCurrent(owner)
  const snapshot = (value) => JSON.parse(JSON.stringify(value))
  const restoreForm = (stored) => {
    for (const key of Object.keys(form)) {
      if (Object.hasOwn(stored.form, key)) form[key] = snapshot(stored.form[key])
    }
  }
  const restoreRecovery = () => {
    if (!isPageCurrent() || submitting.value) return
    try {
      if (!owner) owner = openInventoryCreateSession(auth.userId)
      if (!ownsSession()) throw new Error('登录或恢复会话已变化，请重新进入单据页面')
      if (submitted.value && completedRecord.value) {
        if (pending.value) {
          clearPendingInventoryCreate(owner, documentType, pending.value.idempotencyKey)
          pending.value = null
        }
      } else {
        const stored = readPendingInventoryCreate(owner, documentType)
        if (pending.value && stored?.idempotencyKey !== pending.value.idempotencyKey) {
          throw new Error('原提交恢复记录已变化，请先到单据列表核实提交结果')
        }
        if (pending.value?.conflict && stored) {
          stored.conflict = true
          savePendingInventoryCreate(owner, documentType, stored)
        }
        pending.value = stored
        if (stored) restoreForm(stored)
      }
      recoveryError.value = ''
    } catch (error) {
      recoveryError.value = getApiErrorMessage(
        error,
        '无法读取创建恢复信息，请恢复浏览器存储后重试'
      )
    }
  }

  const showWarehousePicker = ref(false)
  const warehouseOptions = ref([])
  const warehouseLoading = ref(false)
  const showMaterialPicker = ref(false)
  const materialKeyword = ref('')
  const materialList = ref([])
  const materialLoading = ref(false)
  const activeMaterial = shallowRef(null)

  const requestScope = usePageRequestScope({
    onResume: () => {
      isPageCurrent = requestScope.start('page')
      restoreRecovery()
      void loadWarehouses()
    },
    onLeave: () => {
      closePickers()
      warehouseOptions.value = []
      warehouseLoading.value = false
    }
  })
  let isPageCurrent = requestScope.start('page')

  const loadWarehouses = async () => {
    const isCurrent = requestScope.start('warehouses')
    if (!isCurrent()) return
    warehouseLoading.value = true
    try {
      const response = await inventoryApi.getWarehouses()
      if (!isCurrent()) return
      warehouseOptions.value = extractApiList(response).map((warehouse) => ({
        text: warehouse.name || warehouse.warehouseName || '未命名仓库',
        value: String(warehouse.id)
      }))
    } catch (error) {
      if (!isCurrent()) return
      console.error('加载仓库列表失败:', error)
      warehouseOptions.value = []
      showToast('仓库列表加载失败，请稍后重试')
    } finally {
      if (isCurrent()) warehouseLoading.value = false
    }
  }

  const selectWarehouse = ({ selectedOptions }, target = 'location') => {
    if (!isPageCurrent() || formLocked.value) return
    const warehouse = selectedOptions?.[0]
    const id = Number(warehouse?.value)
    if (!Number.isSafeInteger(id) || id <= 0) {
      showToast('请选择有效仓库')
      return
    }
    form[`${target}Id`] = id
    form[`${target}Name`] = warehouse.text
    showWarehousePicker.value = false
  }

  const fetchMaterials = async (keyword, isCurrent) => {
    if (!keyword || !isCurrent() || !showMaterialPicker.value) return
    materialLoading.value = true
    try {
      const response = await inventoryApi.getMaterials({ keyword, page: 1, pageSize: 30 })
      if (!isCurrent()) return
      materialList.value = extractApiList(response)
    } catch (error) {
      if (!isCurrent()) return
      console.error('搜索物料失败:', error)
      materialList.value = []
    } finally {
      if (isCurrent()) materialLoading.value = false
    }
  }
  const delayedSearch = useDebounceFn(fetchMaterials, 400)

  const resetMaterialSearch = () => {
    delayedSearch.cancel()
    requestScope.invalidate('materials')
    materialList.value = []
    materialLoading.value = false
  }

  const openMaterialPicker = (index) => {
    if (!isPageCurrent() || formLocked.value || !form.items[index]) return
    resetMaterialSearch()
    activeMaterial.value = form.items[index]
    materialKeyword.value = ''
    showMaterialPicker.value = true
  }

  const onMaterialKeywordChange = (value) => {
    delayedSearch.cancel()
    const isCurrent = requestScope.start('materials')
    if (!isCurrent() || !showMaterialPicker.value) return
    materialList.value = []
    materialLoading.value = false
    const keyword = String(value ?? '').trim()
    if (keyword) delayedSearch(keyword, isCurrent)
  }

  const searchMaterials = () => {
    delayedSearch.cancel()
    const isCurrent = requestScope.start('materials')
    if (!isCurrent() || !showMaterialPicker.value) return
    materialList.value = []
    materialLoading.value = false
    return fetchMaterials(String(materialKeyword.value ?? '').trim(), isCurrent)
  }

  const onMaterialSelect = (material) => {
    const item = activeMaterial.value
    if (
      !isPageCurrent() ||
      formLocked.value ||
      !showMaterialPicker.value ||
      !item ||
      !form.items.includes(item)
    ) {
      return
    }
    item.materialId = material.id
    item.materialName =
      material.name ||
      material.materialName ||
      material.code ||
      material.materialCode ||
      '未命名物料'
    if (Object.hasOwn(item, 'unitId')) item.unitId = material.unitId || null
    showMaterialPicker.value = false
  }

  watch(
    showMaterialPicker,
    (visible) => {
      if (visible) return
      resetMaterialSearch()
      activeMaterial.value = null
    },
    { flush: 'sync' }
  )

  const closePickers = () => {
    resetMaterialSearch()
    showMaterialPicker.value = false
    activeMaterial.value = null
    showWarehousePicker.value = false
    onClosePickers?.()
  }

  const submit = async (payload) => {
    if (submitDisabled.value || !isPageCurrent()) return false
    let stored
    try {
      if (!ownsSession()) throw new Error('登录或恢复会话已变化，请重新进入单据页面')
      stored = readPendingInventoryCreate(owner, documentType)
      if (pending.value && stored?.idempotencyKey !== pending.value.idempotencyKey) {
        throw new Error('原提交恢复记录已变化，请先到单据列表核实提交结果')
      }
      if (!stored) {
        if (!payload) throw new Error('没有可继续的原提交，请重新核对单据')
        stored = {
          version: 1,
          documentType,
          idempotencyKey: createIdempotencyKey(`inventory-${documentType}`),
          payload: snapshot(payload),
          form: snapshot(form)
        }
      }
      if (stored.conflict) {
        pending.value = stored
        return false
      }
      // A durable original payload and key must exist before sending any POST.
      savePendingInventoryCreate(owner, documentType, stored)
      pending.value = readPendingInventoryCreate(owner, documentType)
      if (pending.value?.idempotencyKey !== stored.idempotencyKey) {
        throw new Error('无法保存创建恢复信息，请恢复浏览器存储后重试')
      }
      restoreForm(pending.value)
    } catch (error) {
      recoveryError.value = getApiErrorMessage(
        error,
        '无法保存创建恢复信息，请恢复浏览器存储后重试'
      )
      showToast(recoveryError.value)
      return false
    }
    const isCurrent = requestScope.start('submit')
    if (!isCurrent()) return false
    const canPublish = () => isCurrent() && ownsSession()
    submitting.value = true
    closePickers()
    try {
      const response = await createDocument(snapshot(stored.payload), stored.idempotencyKey)
      if (!ownsSession()) return false
      const record = extractApiData(response, null)
      if (
        !['number', 'string'].includes(typeof record?.id) ||
        !Number.isSafeInteger(Number(record.id)) ||
        Number(record.id) <= 0 ||
        typeof record[`${documentType}No`] !== 'string' ||
        !record[`${documentType}No`].trim()
      ) {
        throw new Error('服务器未返回可核对的单据，请核对并继续原提交')
      }
      // The mutation remains complete even if its original page is no longer visible.
      submitted.value = true
      completedRecord.value = record
      if (canPublish()) {
        try {
          clearPendingInventoryCreate(owner, documentType, stored.idempotencyKey)
          pending.value = null
        } catch {
          // A retained record will replay this confirmed result after a reload.
        }
        showToast(successMessage)
        onCreated?.(record)
      }
      return true
    } catch (error) {
      if (!ownsSession()) return false
      const body = error?.response?.data
      const code = body?.errorCode || body?.code || error?.code
      if (code === 'IDEMPOTENCY_CONFLICT') {
        pending.value = { ...stored, conflict: true }
        if (ownsSession()) {
          try {
            savePendingInventoryCreate(owner, documentType, pending.value)
          } catch {
            recoveryError.value = '无法保存冲突记录，请先到单据列表核实提交结果'
          }
        }
      } else if (body?.data?.transactionCommitted === false && canPublish()) {
        try {
          clearPendingInventoryCreate(owner, documentType, stored.idempotencyKey)
          pending.value = null
        } catch {
          recoveryError.value = '无法更新创建恢复信息，请恢复浏览器存储后重试'
        }
      }
      if (canPublish()) {
        showToast(
          pending.value
            ? submissionNotice.value
            : `提交失败：${getApiErrorMessage(error, '系统错误')}`
        )
      }
      return false
    } finally {
      // No second mutation can start while this lock is held, including after reactivation.
      submitting.value = false
    }
  }
  const retrySubmission = () => submit()

  onMounted(() => {
    restoreRecovery()
    void loadWarehouses()
  })

  return {
    submitting,
    submitted,
    submissionUncertain,
    submitDisabled,
    formLocked,
    recoveryError,
    submissionNotice,
    submit,
    retrySubmission,
    restoreRecovery,
    showWarehousePicker,
    warehouseOptions,
    warehouseLoading,
    selectWarehouse,
    showMaterialPicker,
    materialKeyword,
    materialList,
    materialLoading,
    openMaterialPicker,
    onMaterialKeywordChange,
    searchMaterials,
    onMaterialSelect
  }
}
