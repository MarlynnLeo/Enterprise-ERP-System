<!--
/**
 * ProductionPlan.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatLocalDate } from '@/utils/format';
import dayjs from 'dayjs'
import { formatDate } from '@/utils/helpers/dateUtils'
import { computed, ref, onMounted, onActivated, onBeforeUnmount, reactive, watch } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { productionApi, purchaseApi, baseDataApi, systemApi } from '@/api'
import { loadDepartmentOptions } from '@/utils/optionLoaders'
import { useAuthStore } from '@/stores/auth'
import { bomApi } from '@/api/bom'
import { Download, Plus } from '@element-plus/icons-vue'
import {
  parseQuantity,
  formatQuantity,
  compareQuantities,
  calculatePurchaseRequestQuantity
} from '@/utils/helpers/quantity'
import { SEARCH_CONFIG, searchMaterials, mapMaterialData } from '@/utils/searchConfig'
import { parseDataObject, parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { isBatchOutcomeUnknown } from '@/utils/batchOperations'
import { useFormKeyboardNav } from '@/composables/useFormKeyboardNav'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { useAiBusinessHandoff } from '@/utils/aiBusinessHandoff'
// ✅ 键盘导航：Enter 跳转下一字段，最后一个字段按 Enter 自动提交
const { onFormKeydown: planFormKeydown } = useFormKeyboardNav(() => handleModalOk())
const authStore = useAuthStore()
const route = useRoute()
const departmentOptions = ref([])
const BATCH_MATERIAL_QUERY_LIMIT = 100
const chunkArray = (items, size) => {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}
// 数据定义
const loading = ref(false)
const planList = ref([])
const productOptions = ref([])
const loadingProducts = ref(false)
const materialList = ref([])
const searchForm = ref({
  keyword: '',  // 合并的搜索关键词（计划编号/合同编码/产品）
  status: '',
  departmentId: '',
  dateRange: []  // 时间范围
})
// 添加响应式分页对象
const pagination = reactive({
  currentPage: 1,
  pageSize: getThemeDefaultPageSize(),
  total: 0
})
useAiBusinessHandoff((query, reload) => {
  searchForm.value.keyword = query.keyword
  searchForm.value.status = query.status
  searchForm.value.dateRange = query.dateRange
  pagination.currentPage = query.page
  if (query.pageSize) pagination.pageSize = query.pageSize
  if (reload) void fetchPlanList()
}, route)
// 表单相关
const modalVisible = ref(false)
const modalTitle = ref('新建生产计划')
const formRef = ref()
const formData = ref({
  code: '',
  name: '',
  startDate: null,
  endDate: null,
  deliveryDate: null,
  productId: undefined,
  quantity: 1,
  bomId: null,
  contractCode: '',
  departmentId: null
})
const isManualCode = ref(false)
// 生成计划编号 (调用后端API获取完整编号)
const generateCode = async () => {
  try {
    // 调用后端API获取今天的最大序号
    const response = await productionApi.getTodayMaxSequence()
    // 优先使用后端返回的完整编号
    if (response && response.data && response.data.fullCode) {
      return response.data.fullCode
    } else if (response && response.data && response.data.sequence) {
      // 兼容旧版本API，手动拼接
      const now = dayjs()
      const dateStr = now.format('YYMMDD')
      return `PP${dateStr}${response.data.sequence}`
    } else {
      // 如果API返回格式不对，生成默认001编号
      const now = dayjs()
      const dateStr = now.format('YYMMDD')
      return `PP${dateStr}001`
    }
  } catch (error) {
    console.error('生成计划编号失败:', error)
    // 出错时生成默认001编号
    const now = dayjs()
    const dateStr = now.format('YYMMDD')
    return `PP${dateStr}001`
  }
}
// 计划详情相关
const planDetailVisible = ref(false)
const planDetailLoading = ref(false)
const planAction = ref('')
const currentPlan = ref(null)
const planDetailTableRef = ref(null)
const {
  currentIndex: currentPlanIndex,
  previousItem: previousPlan,
  nextItem: nextPlan,
  hasPrevious: hasPreviousPlan,
  hasNext: hasNextPlan,
  setCurrentItem: setCurrentPlanItem
} = useListDetailNavigation(planList)
const viewPreviousPlan = () => {
  if (!planDetailBusy.value && previousPlan.value) return viewPlanDetail(previousPlan.value)
}
const viewNextPlan = () => {
  if (!planDetailBusy.value && nextPlan.value) return viewPlanDetail(nextPlan.value)
}
const planDetailBusy = computed(() => planDetailLoading.value || loading.value || !!planAction.value || planBatchLoading.value)
const planDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousPlan.value,
  hasNext: hasNextPlan.value,
  loading: planDetailBusy.value,
  previous: viewPreviousPlan,
  next: viewNextPlan
}))
const planDetailTitle = computed(() => currentPlanIndex.value >= 0
  ? `生产计划详情 · 第 ${currentPlanIndex.value + 1} / ${planList.value.length} 条`
  : '生产计划详情')
let planDetailRequestId = 0
let planDetailDisposed = false
// 表单弹窗相关加载
const modalLoading = ref(false)
const planSaving = ref(false)
const planFormSession = useDialogLoadSession(modalVisible, modalLoading)
const isValidPlanQuantity = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== '' &&
  Number.isFinite(Number(value)) && Number(value) > 0
const formatPlanDate = value => {
  if (value == null || value === '') return null
  const date = dayjs(value)
  if (!date.isValid()) return undefined
  const formatted = date.format('YYYY-MM-DD')
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value !== formatted) return undefined
  return formatted
}
const planDateError = () => {
  const form = formData.value
  const start = formatPlanDate(form.startDate)
  const end = formatPlanDate(form.endDate)
  const delivery = formatPlanDate(form.deliveryDate)
  if ([start, end, delivery].includes(undefined)) return '请输入有效日期'
  if (start && end && end < start) return '结束日期不能早于计划日期'
  if (modalTitle.value === '新建生产计划' && !delivery) return '请填写客户交期，这是排程和交期预警的基础数据'
  return ''
}
const validatePlanDateField = field => (_rule, value, callback) => {
  const date = formatPlanDate(value)
  let message = date === undefined ? '请输入有效日期' : ''
  if (field === 'endDate' && date && formatPlanDate(formData.value.startDate) && date < formatPlanDate(formData.value.startDate)) message = '结束日期不能早于计划日期'
  if (field === 'deliveryDate' && modalTitle.value === '新建生产计划' && !date) message = '请填写客户交期'
  callback(message ? new Error(message) : undefined)
}
// 表单验证规则
const rules = {
  name: [{ required: true, whitespace: true, message: '请输入计划名称', trigger: 'blur' }],
  startDate: [{ validator: validatePlanDateField('startDate'), trigger: 'change' }],
  endDate: [{ validator: validatePlanDateField('endDate'), trigger: 'change' }],
  deliveryDate: [{ validator: validatePlanDateField('deliveryDate'), trigger: 'change' }],
  productId: [{ required: true, message: '请选择产品', trigger: 'change' }],
  quantity: [{ required: true, message: '请输入计划数量', trigger: 'change' },
    { validator: (_rule, value, callback) => callback(isValidPlanQuantity(value) ? undefined : new Error('计划数量必须为大于零的有限数值')), trigger: ['blur', 'change'] }]
}
import {
  getProductionStatusText,
  getProductionStatusColor,
  getInventoryStatusText,
  getInventoryStatusColor,
  PRODUCTION_STATUS_KEYS,
  PRODUCTION_PLAN_CANCELABLE_STATUSES,
  PRODUCTION_PLAN_PUSHABLE_STATUSES,
  PRODUCTION_PLAN_STATUS_OPTIONS
} from '@/constants/systemConstants'
// 获取状态样式
const getStatusType = (status) => {
  return getProductionStatusColor(status)
}
// 获取状态文本
const getStatusText = (status) => {
  return getProductionStatusText(status)
}
// 获取状态自定义样式类
const getStatusClass = (status) => {
  if (status === PRODUCTION_STATUS_KEYS.IN_PROGRESS) return 'status-in-progress'
  if (status === PRODUCTION_STATUS_KEYS.INSPECTION) return 'status-inspection'
  return ''
}
// 添加计划统计数据
const getPushedQuantity = row => Number(row?.pushedQuantity ?? row?.pushed_quantity ?? 0) || 0
const getRemainingQuantity = row => Math.max(0, (Number(row?.quantity) || 0) - getPushedQuantity(row))
const canPushDownPlan = (row) => (
  PRODUCTION_PLAN_PUSHABLE_STATUSES.includes(row.status) &&
  getRemainingQuantity(row) > 0
)
const canEditPlan = (row) => row.status === PRODUCTION_STATUS_KEYS.DRAFT
const canDeletePlan = canEditPlan
const canCancelPlan = (row) => PRODUCTION_PLAN_CANCELABLE_STATUSES.includes(row.status)
const resolvePlanProductionGroup = async row => {
  try {
    const product = parseDataObject(await baseDataApi.getMaterial(row.productId), { enableLog: false })
    if (!product?.productionGroupId) return '未分配'
    const departments = parseListData(await systemApi.getDepartments(), { enableLog: false })
    return departments.find(department => String(department.id) === String(product.productionGroupId))?.name || '未分配'
  } catch {
    return '未分配'
  }
}
const planBatchDialogVisible = ref(false)
const planBatchLoading = ref(false)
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
// Capture the checked records before loading; current-row changes never alter the batch.
const openPlanBatch = async (operation, rows) => {
  if (planDetailBusy.value || planBatchLoading.value) return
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
  if (planDetailBusy.value || planBatchLoading.value || !planBatchDialogVisible.value) return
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
      await fetchPlanList()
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

// 多计划物料需求与缺料汇总查看
const planMaterialSummaryVisible = ref(false)
const planMaterialSummaryLoading = ref(false)
const planMaterialSummaryData = ref(null)
const summaryOnlyShortage = ref(false)
const summaryMaterialKeyword = ref('')
const planMaterialSummarySession = useDialogLoadSession(
  planMaterialSummaryVisible,
  planMaterialSummaryLoading
)

const filteredSummaryMaterials = computed(() => {
  const list = planMaterialSummaryData.value?.materials || []
  const kw = summaryMaterialKeyword.value.trim().toLowerCase()
  return list.filter((item) => {
    if (summaryOnlyShortage.value && !(Number(item.shortageQuantity) > 0)) return false
    if (!kw) return true
    return [item.code, item.name, item.specification]
      .some((val) => String(val || '').toLowerCase().includes(kw))
  })
})

const filteredSummaryStats = computed(() => {
  const list = filteredSummaryMaterials.value
  return list.reduce(
    (acc, item) => {
      acc.required += Number(item.requiredQuantity) || 0
      acc.shortage += Number(item.shortageQuantity) || 0
      acc.purchasing += Number(item.purchasingQuantity) || 0
      return acc
    },
    { required: 0, shortage: 0, purchasing: 0 }
  )
})

const formatPlanBreakdown = (item) => {
  const rows = item?.planBreakdown || []
  if (!rows.length) return '-'
  return rows
    .map((entry) => `${entry.planCode || entry.planId} × ${formatQuantity(entry.requiredQuantity)}`)
    .join('；')
}

const estimateSummaryTextPx = (text) => {
  let width = 0
  for (const ch of String(text || '')) {
    width += /[\u4e00-\u9fff\uff00-\uffef]/.test(ch) ? 14 : 8
  }
  return width
}

const calcSummaryColWidth = (headerText, values, minWidth, maxWidth = 420) => {
  let longest = estimateSummaryTextPx(headerText)
  for (const val of values) {
    const px = estimateSummaryTextPx(val)
    if (px > longest) longest = px
  }
  return Math.max(minWidth, Math.min(maxWidth, Math.ceil(longest + 32)))
}

const summaryColumnWidths = computed(() => {
  const rows = filteredSummaryMaterials.value
  const unitWidth = calcSummaryColWidth('单位', rows.map((r) => r.unit || '-'), 72, 110)
  return {
    code: calcSummaryColWidth('物料编码', rows.map((r) => r.code || ''), 120, 220),
    name: calcSummaryColWidth('物料名称', rows.map((r) => r.name || ''), 160, 320),
    specification: calcSummaryColWidth('规格型号', rows.map((r) => r.specification || '-'), 180, 360),
    unit: unitWidth,
    purchasing: calcSummaryColWidth('采购中', rows.map((r) => formatQuantity(r.purchasingQuantity || 0)), 88, 130),
    planBreakdown: calcSummaryColWidth('涉及计划明细', rows.map((r) => formatPlanBreakdown(r)), 240, 480),
  }
})

const getSummaryTableTotals = ({ columns, data }) => {
  const sums = []
  columns.forEach((column, index) => {
    if (index === 0) {
      sums[index] = '合计'
      return
    }
    if (column.property === 'requiredQuantity') {
      const total = data.reduce((sum, row) => sum + (Number(row.requiredQuantity) || 0), 0)
      sums[index] = formatQuantity(total)
      return
    }
    if (column.property === 'shortageQuantity') {
      const total = data.reduce((sum, row) => sum + (Number(row.shortageQuantity) || 0), 0)
      sums[index] = formatQuantity(total)
      return
    }
    if (column.property === 'purchasingQuantity') {
      const total = data.reduce((sum, row) => sum + (Number(row.purchasingQuantity) || 0), 0)
      sums[index] = formatQuantity(total)
      return
    }
    sums[index] = ''
  })
  return sums
}

const summaryRequestedMaterials = ref({})
const summaryPurchaseDialogVisible = ref(false)
const summaryPurchaseSubmitting = ref(false)
const summaryPurchaseForm = ref({
  requestDate: formatLocalDate(new Date()),
  contractCode: '',
  remarks: '',
  items: [],
})

const resolveSummaryDefaultContractCode = () => {
  const codes = [
    ...new Set(
      (planMaterialSummaryData.value?.plans || [])
        .map((plan) => String(plan?.contractCode || '').trim())
        .filter(Boolean)
    ),
  ]
  return codes.length === 1 ? codes[0] : ''
}

const buildSummaryPurchaseRemarks = () => {
  const planCodes = (planMaterialSummaryData.value?.plans || [])
    .map((plan) => plan?.code || (plan?.id ? `计划#${plan.id}` : ''))
    .filter(Boolean)
  if (!planCodes.length) return '生产计划物料汇总请购'
  const preview = planCodes.slice(0, 6).join('、')
  const suffix = planCodes.length > 6 ? ` 等${planCodes.length}条计划` : ''
  return `生产计划物料汇总请购（${preview}${suffix}）`
}

const openSummaryPurchaseDialog = (rows) => {
  if (!authStore.hasPermission('purchase:requisitions:create')) {
    ElMessage.error('无权发起采购申请')
    return
  }
  const validRows = (rows || []).filter((row) => row && (row.id || row.code))
  if (!validRows.length) {
    ElMessage.warning('暂无可供采购申请的物料')
    return
  }
  summaryPurchaseForm.value = {
    requestDate: formatLocalDate(new Date()),
    contractCode: resolveSummaryDefaultContractCode(),
    remarks: buildSummaryPurchaseRemarks(),
    items: validRows.map((row) => {
      const requiredQty = Number(row.requiredQuantity) || 0
      const shortageQty = Number(row.shortageQuantity) || 0
      const defaultQty = requiredQty > 0 ? requiredQty : (shortageQty > 0 ? shortageQty : 1)
      return {
        materialId: Number(row.id) || null,
        materialCode: row.code || '',
        materialName: row.name || '',
        specification: row.specification || '',
        unit: row.unit || '',
        requiredQuantity: requiredQty,
        availableQuantity: Number(row.availableQuantity) || 0,
        shortageQuantity: shortageQty,
        purchasingQuantity: Number(row.purchasingQuantity) || 0,
        quantity: Math.round(defaultQty * 100) / 100,
      }
    }),
  }
  summaryPurchaseDialogVisible.value = true
}

const openBatchSummaryPurchaseDialog = () => {
  const rows = filteredSummaryMaterials.value
  if (!rows.length) {
    ElMessage.warning('当前没有可申请采购的物料')
    return
  }
  const shortageRows = rows.filter((row) => Number(row.shortageQuantity) > 0)
  openSummaryPurchaseDialog(shortageRows.length ? shortageRows : rows)
}

const removeSummaryPurchaseItem = (index) => {
  if (summaryPurchaseForm.value.items.length <= 1) {
    ElMessage.warning('至少保留一条采购物料明细')
    return
  }
  summaryPurchaseForm.value.items.splice(index, 1)
}

const confirmSummaryPurchaseRequest = async () => {
  if (summaryPurchaseSubmitting.value) return
  if (!authStore.hasPermission('purchase:requisitions:create')) {
    ElMessage.error('无权发起采购申请')
    return
  }
  const requestDate = String(summaryPurchaseForm.value.requestDate || '').trim()
  if (!requestDate) {
    ElMessage.warning('请选择需求日期')
    return
  }
  const items = summaryPurchaseForm.value.items || []
  if (!items.length) {
    ElMessage.warning('请至少保留一条采购物料明细')
    return
  }
  const invalidItem = items.find((item) => !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0)
  if (invalidItem) {
    ElMessage.warning(`物料「${invalidItem.materialName || invalidItem.materialCode}」的申请数量必须大于0`)
    return
  }

  summaryPurchaseSubmitting.value = true
  try {
    const sourcePlanIds = (planMaterialSummaryData.value?.plans || [])
      .map((plan) => Number(plan?.id))
      .filter((id) => Number.isInteger(id) && id > 0)
    const response = await purchaseApi.createRequisition({
      requestDate,
      contractCode: String(summaryPurchaseForm.value.contractCode || '').trim() || null,
      remarks: String(summaryPurchaseForm.value.remarks || '').trim(),
      ...(sourcePlanIds.length ? { sourcePlanIds } : {}),
      materials: items.map((item) => ({
        materialId: item.materialId,
        materialCode: item.materialCode,
        materialName: item.materialName,
        specification: item.specification || '',
        unit: item.unit || '',
        quantity: Math.round(Number(item.quantity) * 100) / 100,
      })),
    })
    const created = parseDataObject(response, { enableLog: false }) || {}
    const requisitionNumber = created.requisitionNumber || created.requisitionNo || created.requisition_number || ''
    const nextRequested = { ...summaryRequestedMaterials.value }
    for (const item of items) {
      if (item.materialId) {
        nextRequested[item.materialId] = requisitionNumber || true
      }
    }
    summaryRequestedMaterials.value = nextRequested
    ElMessage.success(requisitionNumber ? `采购申请单 ${requisitionNumber} 创建成功` : '采购申请创建成功')
    summaryPurchaseDialogVisible.value = false
  } catch (error) {
    ElMessage.error(`采购申请创建失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    summaryPurchaseSubmitting.value = false
  }
}

const openMultiPlanMaterialSummary = async (rows) => {
  if (planDetailBusy.value || planBatchLoading.value || planMaterialSummaryLoading.value) return
  if (!authStore.hasPermission('production:plans:view')) {
    ElMessage.error('无权查看生产计划物料汇总')
    return
  }
  const uniqueIds = [
    ...new Set((rows || []).map((row) => Number(row?.id)).filter((id) => Number.isInteger(id) && id > 0))
  ]
  if (!uniqueIds.length) {
    ElMessage.warning('请先勾选至少一条生产计划')
    return
  }
  summaryOnlyShortage.value = false
  summaryMaterialKeyword.value = ''
  summaryRequestedMaterials.value = {}
  planMaterialSummaryData.value = null
  const session = planMaterialSummarySession.begin()
  if (!session) return
  try {
    const response = await productionApi.getPlansMaterialSummary(uniqueIds)
    if (!session.isCurrent()) return
    planMaterialSummaryData.value = parseDataObject(response, { enableLog: false })
  } catch (error) {
    if (!session.isCurrent()) return
    ElMessage.error(`获取物料汇总失败：${getApiErrorMessage(error, '请稍后重试')}`)
    planMaterialSummaryVisible.value = false
  } finally {
    session.finish()
  }
}
const planStats = ref({
  total: 0,
  draft: 0,
  preparing: 0,
  materialIssued: 0,
  inProgress: 0,
  inspection: 0,
  warehousing: 0,
  completed: 0,
  cancelled: 0
});
// 搜索方法
const searchPlans = () => {
  pagination.currentPage = 1;
  fetchPlanList();
};
// 重置搜索方法
const resetSearch = () => {
  searchForm.value.keyword = '';
  searchForm.value.status = '';
  searchForm.value.departmentId = '';
  searchForm.value.dateRange = [];
  searchPlans();
};
// 处理分页大小变化
const handleSizeChange = (val) => {
  pagination.pageSize = val;
  pagination.currentPage = 1; // 重置到第一页
  fetchPlanList();
};
// 处理页码变化
const handleCurrentChange = (val) => {
  pagination.currentPage = val;
  fetchPlanList();
};
// 更新统计数据（从后端返回的数据中获取）
const updatePlanStats = (statistics) => {
  if (statistics) {
    planStats.value = {
      total: Number(statistics.total) || 0,
      draft: Number(statistics.draft) || 0,
      preparing: Number(statistics.preparing) || 0,
      materialIssued: Number(statistics.materialIssued) || 0,
      inProgress: Number(statistics.inProgress) || 0,
      inspection: Number(statistics.inspection) || 0,
      warehousing: Number(statistics.warehousing) || 0,
      completed: Number(statistics.completed) || 0,
      cancelled: Number(statistics.cancelled) || 0
    };
  }
};
// 层级标签颜色 - L1蓝色, L2橙色, L3+紫色
const getLevelTagType = (level) => {
  const l = level || 1;
  if (l === 1) return 'primary';
  if (l === 2) return 'warning';
  return 'danger';
};
const getLevelTagClass = (level) => {
  const l = level || 1
  if (l === 2) return 'level-tag-l2'
  if (l >= 3) return 'level-tag-l3'
  return ''
}
// 通用工具函数：获取规格信息
const getSpecification = (item) => {
  if (!item) return '';
  return item.specs || item.specification || item.materialSpecs || item.spec || item.standard || '';
};
// 通用工具函数：设置规格信息到对象的所有可能字段
const setSpecification = (obj, specValue) => {
  if (!specValue || !obj) return obj;
  obj.specs = specValue;
  obj.specification = specValue;
  obj.material_specs = specValue;
  obj.spec = specValue;
  obj.standard = specValue;
  return obj;
};
// 通用工具函数：获取活跃的BOM
const fetchActiveBom = async (productId) => {
  try {
    // 使用 bomApi 查询BOM（不过滤status，只按product_id查询）
    const response = await bomApi.getBoms({
      productId: productId,
      pageSize: 10
    });
    const bomList = parseListData(response, { enableLog: false });
    if (bomList.length > 0) {
      // 优先选择已审核的BOM，如果没有则选择第一个
      const activeBom = bomList.find(bom => bom.approvedBy) || bomList[0];
      return activeBom;
    }
    return null;
  } catch (error) {
    throw error;
  }
};
// 辅助函数：标准化物料数据
const standardizeMaterialData = (material, materialInfo = null) => {
  if (!material) {
    return {};
  }

  // 尝试从物料信息中获取规格
  let specs = '';
  if (materialInfo && materialInfo.specs) {
    specs = materialInfo.specs;
  }

  // 使用通用函数获取规格信息
  const specValue = specs || getSpecification(material);

  // 提取库存数量和需求数量，确保为数字类型
  const stockQty = parseQuantity(material.stockQuantity || 0);
  const requiredQty = parseQuantity(material.requiredQuantity || 0);


  // 基础字段标准化
  const result = {
    ...material,
    // ID字段标准化 - 确保所有可能的ID字段都有值
    id: material.materialId || material.id,
    materialId: material.materialId || material.id,
    material_id: material.materialId || material.id,
    // 规格字段标准化 - 确保所有可能的规格字段都有相同的值
    specs: specValue,
    specification: specValue,
    material_specs: specValue,
    spec: specValue,
    standard: specValue,
    // 数量字段标准化 - 确保存储为数字类型
    required_quantity: requiredQty,
    requiredQuantity: requiredQty,
    stock_quantity: stockQty,
    stockQuantity: stockQty,
    bomPath: material.bomPath || '',
    bom_path: material.bomPath || '',
    bomPaths: material.bomPaths || [],
    parentMaterialId: material.parentMaterialId || null,
    parent_material_id: material.parentMaterialId || null,
    isLeaf: material.isLeaf ?? material.is_leaf ?? true,
    is_leaf: material.isLeaf ?? material.is_leaf ?? true
  };


  return result;
};
// 加载期间也接受新的筛选/分页操作，只允许最后一次请求更新页面。
let currentPlanRequestId = 0
const fetchPlanList = async () => {
  const requestId = ++currentPlanRequestId
  loading.value = true
  try {
    const params = {
      page: pagination.currentPage,
      pageSize: pagination.pageSize,
      keyword: searchForm.value.keyword,
      status: searchForm.value.status,
      departmentId: searchForm.value.departmentId || undefined
    }
    // 添加时间范围参数
    if (searchForm.value.dateRange && searchForm.value.dateRange.length === 2) {
      params.startDate = searchForm.value.dateRange[0]
      params.endDate = searchForm.value.dateRange[1]
    }
    const response = await productionApi.getProductionPlans(params)
    if (requestId !== currentPlanRequestId) return
    // 使用统一解析器处理数据
    const plans = parseListData(response, { enableLog: false });
    // 处理计划列表数据
    planList.value = plans.map(plan => ({
      ...plan,
      productName: plan.productName || '未知产品',
      productCode: plan.productCode || '',
      specification: plan.specification || '',
      unit: plan.unit || ''
    }));
    // 设置分页总数，确保解析为整数
    pagination.total = Number(response.data?.total) || plans.length;
    // 更新统计数据（使用后端返回的统计信息）
    updatePlanStats(response.data?.statistics);
  } catch (error) {
    if (requestId !== currentPlanRequestId) return
    console.error('获取计划列表失败:', error)
    ElMessage.error('获取计划列表失败')
    // 确保即使出错也有默认值
    pagination.total = 0;
  } finally {
    if (requestId === currentPlanRequestId) loading.value = false
  }
}
// ===== 产品搜索相关函数 =====
// 防抖函数
import { debounce } from '@/utils/commonHelpers'
// 搜索产品状态记录
let currentSearchId = 0
// 搜索产品函数 - 使用统一搜索配置
const searchProducts = async (query) => {
  const searchId = ++currentSearchId; // 记录当前请求ID
  loadingProducts.value = true
  try {
    if (!query || query.trim().length < SEARCH_CONFIG.MIN_SEARCH_LENGTH) {
      // 搜索词太短时，从API加载默认产品列表
      try {
        const defaultResults = await searchMaterials(baseDataApi, '', {
          pageSize: getThemeDefaultPageSize(),
          category: 'product',
          includeAll: true
        })
        if (searchId === currentSearchId) {
          productOptions.value = mapMaterialData(defaultResults)
        }
      } catch {
        if (searchId === currentSearchId) {
          productOptions.value = []
        }
      }
      return
    }
    const searchTerm = query.trim()
    // 使用统一的搜索函数
    const searchResults = await searchMaterials(baseDataApi, searchTerm, {
      pageSize: SEARCH_CONFIG.REMOTE_SEARCH_PAGE_SIZE,
      category: 'product',
      includeAll: true
    })
    // 仅当当前请求ID未被更新请求覆盖时，才更新结果
    if (searchId === currentSearchId) {
      // 映射搜索结果
      const mappedResults = mapMaterialData(searchResults)
      productOptions.value = mappedResults
    }
  } catch (error) {
    console.error('搜索产品失败:', error)
    if (searchId === currentSearchId) {
      productOptions.value = []
    }
  } finally {
    if (searchId === currentSearchId) {
      loadingProducts.value = false
    }
  }
}
// 带防抖的搜索产品函数
const debouncedSearchProducts = debounce(searchProducts, 300)
// 处理产品选择框焦点 - 取消默认搜索以避免性能问题和误查
const handleProductSelectFocus = () => {
  // 不再触发空搜索，避免大量无用数据并降低竞态可能
}
// 处理下拉框显示/隐藏
const handleSelectVisibleChange = () => {
  // 不再触发空搜索
}
// 处理粘贴事件，针对复制粘贴偶尔不触发远程搜索的问题
const handlePasteSearch = (e) => {
  const pasteText = (e.clipboardData || window.clipboardData).getData('text')
  if (pasteText) {
    // 稍微延迟，以便与Element Plus内部事件协调
    setTimeout(() => {
      debouncedSearchProducts(pasteText)
    }, 50)
  }
}
// 处理计划数量输入（限制为最多5位正整数）
const handleQuantityInput = (val) => {
  if (planSaving.value) return
  formData.value.quantity = val == null ? '' : String(val)
}
// 计算物料需求
const calculateMaterials = async (ownerSession) => {
  if (planSaving.value) return
  if (!formData.value?.productId || !formData.value?.quantity) {
    ElMessage.warning('请先选择产品并输入数量')
    return
  }
  const _selectedProduct = productOptions.value.find(p => p.id === formData.value.productId)
  if (!formData.value.bomId) {
    ElMessage.warning('未找到有效的BOM，请确保产品已关联BOM')
    return
  }
  const session = ownerSession?.isCurrent ? ownerSession : planFormSession.begin()
  if (!session) return
  const form = formData.value
  const { productId, bomId, quantity } = form
  const isCurrent = () => session.isCurrent() && formData.value === form
    && form.productId === productId && form.bomId === bomId && form.quantity === quantity
  try {
    modalLoading.value = true

    // 1. 先获取BOM详情，包含规格信息
    const bomDetailResponse = await bomApi.getBom(bomId);
    if (!isCurrent()) return
    // 2. 计算物料需求（已包含智能分析）
    const response = await productionApi.calculateMaterials({
      productId,
      bomId,
      quantity
    })
    if (!isCurrent()) return

    if (Array.isArray(response.data)) {
      let materials = response.data;
      // 从BOM详情中提取物料规格信息
      const bomDetails = bomDetailResponse.data?.details || [];
      // 创建物料编码到规格的映射
      const bomMaterialSpecMap = {};
      if (bomDetails.length > 0) {
        bomDetails.forEach(detail => {
          if (detail.materialCode && detail.specification) {
            bomMaterialSpecMap[detail.materialCode] = detail.specification;
            }
        });
      }

      // 获取物料ID列表
      const materialIds = [...new Set(materials
        .filter(mat => mat.materialId || mat.id)
        .map(mat => mat.materialId || mat.id))];

      if (materialIds.length > 0) {
        try {
          // 批量获取物料信息以获取规格
          // 创建物料ID映射
          const materialsMap = {};
          const materialsData = [];
          for (const chunk of chunkArray(materialIds, BATCH_MATERIAL_QUERY_LIMIT)) {
            const materialsResponse = await baseDataApi.getMaterialsByIds(chunk);
            if (!isCurrent()) return
            materialsData.push(...parseListData(materialsResponse, { enableLog: false }));
          }
          // 构建映射
          materialsData.forEach(mat => {
            if (mat.id) {
              materialsMap[mat.id] = mat;
            }
          });

          // 更新物料的规格信息 - 优化版本
          for (const mat of materials) {
            const materialId = mat.materialId || mat.id;
            const materialCode = mat.code || mat.materialCode;

            // 1. 首先尝试从BOM详情中获取规格信息
            if (materialCode && bomMaterialSpecMap[materialCode]) {
              setSpecification(mat, bomMaterialSpecMap[materialCode]);
              continue;
            }

            // 2. 尝试从物料映射中获取规格
            if (materialId && materialsMap[materialId]) {
              const materialInfo = materialsMap[materialId];
              const specValue = getSpecification(materialInfo) || getSpecification(mat);
              if (specValue) {
                setSpecification(mat, specValue);
                continue;
              }
            }

            // 3. 使用已有的规格信息
            const existingSpec = getSpecification(mat);
            if (existingSpec) {
              setSpecification(mat, existingSpec);
              continue;
            }

            // 4. 设置为空字符串
            setSpecification(mat, '');
          }

          // 然后处理其他属性，保持智能分析的结果
          materials = materials.map(mat => {
            const materialId = mat.materialId || mat.id;
            const materialInfo = materialId && materialsMap[materialId] ? materialsMap[materialId] : null;
            return standardizeMaterialData(mat, materialInfo);
          });

          } catch (error) {
          console.error('获取物料规格信息失败:', error);
        }
      }

      if (isCurrent()) materialList.value = materials;
    } else {
      if (isCurrent()) materialList.value = []
    }
  } catch (error) {
    if (!isCurrent()) return
    console.error('计算物料需求失败:', error)
    ElMessage.error(`计算物料需求失败：${getApiErrorMessage(error, '请稍后重试')}`)
    materialList.value = []
  } finally {
    session.finish()
  }
}
// 采购申请状态以服务端为准，避免多用户/多设备场景下 localStorage 状态失真
const purchaseRequestStatus = ref({});

const collectPurchaseStatusMaterialIds = (plan) => {
  const materials = plan?.materials || [];
  const ids = new Set();
  materials.forEach((material) => {
    const materialId = material.materialId || material.id;
    if (materialId) ids.add(String(materialId));
    const missingMaterials = material.substitutionInfo?.missingMaterials || [];
    missingMaterials.forEach((missing) => {
      const missingId = missing.materialId || missing.id;
      if (missingId) ids.add(String(missingId));
    });
  });
  return [...ids];
};

const loadPurchaseRequestStatus = async (planId, plan) => {
  if (!planId || !authStore.hasPermission('purchase:requisitions:view')) return {};

  try {
    const materialIds = collectPurchaseStatusMaterialIds(plan);
    const response = await purchaseApi.getProductionPlanRequisitionStatus({
      planId,
      ...(materialIds.length > 0 ? { materialIds: materialIds.join(',') } : {})
    });
    return response.data || {};
  } catch (e) {
    console.error('加载采购申请状态失败:', e);
    return {};
  }
};
// 与任务详情一致：先准备完整内容，再打开弹窗；切换时保留当前内容。
const viewPlanDetail = async (row) => {
  if (!row?.id || planDetailDisposed) return;
  const requestId = ++planDetailRequestId;
  const isCurrent = () => !planDetailDisposed && requestId === planDetailRequestId;
  planDetailLoading.value = true;
  try {
    // 使用现有API获取计划详情
    const response = await productionApi.getProductionPlan(row.id);
    if (!isCurrent()) return;
    // 创建当前计划对象的副本以避免引用原始对象
    const plan = JSON.parse(JSON.stringify(response.data));
    if (!plan || String(plan.id) !== String(row.id)) throw new Error('生产计划详情数据不完整');

    // 简化产品名称设置
    plan.productName = row.productName || plan.productName || '未知产品';
    // 简化规格设置
    plan.specification = plan.specification || plan.specs || '';
    plan.bomVersion = plan.bomVersion ?? row.bomVersion;
    plan.materialStockStatus = plan.materialStockStatus ?? row.materialStockStatus;
    plan.remark = plan.remark || plan.remarks || row.remark || row.remarks || '';

    // 如果物料需求为空，尝试从BOM计算物料需求
    if (!plan.materials || plan.materials.length === 0) {
      try {
        const bom = await fetchActiveBom(plan.productId || row.productId);
        if (!isCurrent()) return;
        if (bom) {
          const calcResponse = await productionApi.calculateMaterialsByBom(bom.id, {
            quantity: plan.quantity || 1
          });
          if (!isCurrent()) return;

          if (calcResponse.data?.materials && calcResponse.data.materials.length > 0) {
            plan.materials = calcResponse.data.materials;
          }
        }
      } catch (error) {
        if (!isCurrent()) return;
        console.error('计算物料需求失败:', error);
        // 继续执行，不阻塞详情显示
      }
    }

    // 获取智能物料需求分析数据
    if (plan.materials && plan.materials.length > 0) {
      // 如果计划已完成，使用简单格式化
      if (plan.status === PRODUCTION_STATUS_KEYS.COMPLETED) {
        plan.materials = plan.materials.map(material => {
          const reqQty = material.requiredQuantity || 0;
          const stockQty = material.stockQuantity || 0;
          return {
            ...formatMaterialForDisplay(material),
            stockStatus: compareQuantities(stockQty, reqQty, '>=') ? 'sufficient' : 'shortage'
          };
        });
      } else {
        // 对于未完成的计划，使用智能分析API获取准确的物料状态
        try {
          const materialsResponse = await productionApi.getPlanMaterials(row.id);
          if (!isCurrent()) return;
          if (materialsResponse.data && materialsResponse.data.length > 0) {
            plan.materials = materialsResponse.data.map(material => {
              const reqQty = material.requiredQuantity || 0;
              const stockQty = material.stockQuantity || 0;
              return {
                ...formatMaterialForDisplay(material),
                substitutionInfo: material.substitutionInfo,
                availableQuantity: material.availableQuantity,
                stockStatus: compareQuantities(stockQty, reqQty, '>=') ? 'sufficient' : 'shortage'
              };
            });
          }
        } catch (materialError) {
          if (!isCurrent()) return;
          console.error('获取智能物料分析失败:', materialError);
          // 降级到简单格式化
          plan.materials = plan.materials.map(material => {
            const reqQty = material.requiredQuantity || 0;
            const stockQty = material.stockQuantity || 0;
            return {
              ...formatMaterialForDisplay(material),
              stockStatus: compareQuantities(stockQty, reqQty, '>=') ? 'sufficient' : 'shortage'
            };
          });
        }
      }
    }
    const requisitionStatus = await loadPurchaseRequestStatus(row.id, plan);
    if (!isCurrent()) return;
    const listedPlan = planList.value.find(item => String(item.id) === String(plan.id));
    if (listedPlan) Object.assign(listedPlan, plan);
    currentPlan.value = plan;
    purchaseRequestStatus.value = requisitionStatus;
    setCurrentPlanItem(plan);
    planDetailTableRef.value?.setCurrentRow(listedPlan || plan);
    planDetailVisible.value = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取计划详情失败:', error);
    ElMessage.error('获取计划详情失败');
  } finally {
    if (isCurrent()) planDetailLoading.value = false;
  }
};
// 事件处理函数
const handleExport = async () => {
  try {
    const [startDate, endDate] = Array.isArray(searchForm.value.dateRange) ? searchForm.value.dateRange : []
    const { dateRange: _omit, ...rest } = searchForm.value
    const response = await productionApi.exportProductionData({
      ...rest,
      startDate: startDate || undefined,
      endDate: endDate || undefined
    })
    // 处理文件下载
    const url = window.URL.createObjectURL(new Blob([response.data]))
    try {
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', '生产计划数据.xlsx')
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } finally {
      window.URL.revokeObjectURL(url)
    }
    ElMessage.success('导出成功')
  } catch {
    ElMessage.error('导出失败')
  }
}
const showCreateModal = async () => {
  if (modalLoading.value || planSaving.value || planAction.value) return
  const session = planFormSession.begin()
  if (!session) return
  const code = await generateCode()
  if (!session.isCurrent()) return
  modalTitle.value = '新建生产计划'
  formData.value = {
    code,
    name: '',
    startDate: null,
    endDate: null,
    deliveryDate: null,
    productId: undefined,
    quantity: 1,
    bomId: null,
    contractCode: '',
    departmentId: authStore.user?.departmentId || null
  }
  isManualCode.value = false
  materialList.value = []
  modalVisible.value = true
  session.finish()
}
const handleProductChange = async () => {
  if (planSaving.value) return
  const session = planFormSession.begin()
  if (!session) return
  const form = formData.value
  const productId = form.productId
  const isCurrent = () => session.isCurrent() && formData.value === form && form.productId === productId
  // 从搜索选项中查找选中的产品
  const selectedProduct = productOptions.value.find(p => p.id === formData.value.productId)
  if (!selectedProduct) {
    formData.value.bomId = null
    materialList.value = []
    session.finish()
    return
  }
  // 给用户反馈选择的产品
  ElMessage.success(`已选择产品: ${selectedProduct.code} - ${selectedProduct.name}`)
  try {
    const materialResponse = await baseDataApi.getMaterial(selectedProduct.id)
    if (!isCurrent()) return
    const material = parseDataObject(materialResponse, { enableLog: false })
    if (material?.productionGroupId) {
      formData.value.departmentId = material.productionGroupId
    }
  } catch {
    // 选品后补生产组失败时仍可手动选部门
  }
  if (!isCurrent()) return
  // 自动生成计划名称时保留用户已输入的名称
  if (!formData.value.name) {
    const today = dayjs().format('YYYYMMDD')
    formData.value.name = `${selectedProduct.name}_${today}`
  }
  try {
    modalLoading.value = true
    // 直接查询BOM API检查是否存在BOM（不过滤status，只按product_id查询）
    const bomResponse = await bomApi.getBoms({
      productId: selectedProduct.id,  // 使用 productId 而不是 product_id
      pageSize: 10
    })
    if (!isCurrent()) return
    const bomList = parseListData(bomResponse, { enableLog: false });
    if (bomList.length > 0) {
      // 优先选择已审核的BOM，如果没有则选择第一个
      const activeBom = bomList.find(bom => bom.approvedBy) || bomList[0]
      formData.value.bomId = activeBom.id

      // 获取产品规格信息
      let specification = selectedProduct.specification || selectedProduct.specs || '';
      // 如果产品对象中没有规格信息，尝试从API获取
      if (!specification) {
        try {
          const materialResponse = await baseDataApi.getMaterial(selectedProduct.id)
          if (!isCurrent()) return
          const material = parseDataObject(materialResponse, { enableLog: false })
          specification = getSpecification(material)
          if (specification) {
            selectedProduct.specification = specification
          }
        } catch {
        }
      }

      // 如果仍然没有获取到规格，尝试直接从API获取
      if (!specification) {
        try {
          const productDetailResponse = await baseDataApi.getMaterial(selectedProduct.id);
          if (!isCurrent()) return
          const productDetail = parseDataObject(productDetailResponse, { enableLog: false });
          if (productDetail) {
            specification = productDetail.specs || productDetail.materialSpecs || productDetail.spec || productDetail.standard || '';
            if (specification) {
              selectedProduct.specification = specification;
            }
          }
        } catch (error) {
          console.error('获取产品规格详情失败:', error);
        }
      }

      // 计算物料需求
      await calculateMaterials(session)
    } else {
      ElMessage({
        message: `产品 ${selectedProduct.code} 没有关联的BOM，请先在BOM管理中创建BOM`,
        type: 'warning',
        duration: 5000
      })
      formData.value.bomId = null
      materialList.value = []
      return
    }
  } catch (error) {
    if (!isCurrent()) return
    console.error('处理产品选择失败:', error)
    ElMessage.error('获取产品BOM失败')
    formData.value.bomId = null
    materialList.value = []
  } finally {
    session.finish()
  }
}
const handleModalOk = async () => {
  if (!formData.value || !formRef.value?.validate || !modalVisible.value || modalLoading.value || planSaving.value || planAction.value) return
  const editing = modalTitle.value === '编辑生产计划'
  if (!authStore.hasPermission(editing ? 'production:plans:update' : 'production:plans:create')) return
  const session = planFormSession.begin()
  if (!session) return
  const form = formData.value
  const title = modalTitle.value
  const isCurrent = () => session.isCurrent() && formData.value === form && modalTitle.value === title
  planSaving.value = true
  try {
    let valid
    try { valid = await formRef.value.validate() } catch { return }
    if (valid === false || !isCurrent()) return
    if (!String(form.name || '').trim() || !form.productId) {
      ElMessage.warning('请填写计划名称并选择产品')
      return
    }
    if (!isValidPlanQuantity(form.quantity)) {
      ElMessage.warning('计划数量必须为大于零的有限数值')
      return
    }
    const dateError = planDateError()
    if (dateError) {
      ElMessage.warning(dateError)
      return
    }
    if (!editing && !form.bomId) {
      ElMessage.error('所选产品没有关联的BOM配置，请先在BOM管理中创建BOM')
      return
    }
    const data = {
      name: String(form.name).trim(),
      start_date: formatPlanDate(form.startDate), end_date: formatPlanDate(form.endDate),
      delivery_date: formatPlanDate(form.deliveryDate), productId: form.productId,
      quantity: Number(form.quantity), bomId: form.bomId,
      contract_code: form.contractCode || null, departmentId: form.departmentId || null
    }
    const code = String(form.code || '').trim()
    // 留空或预览编号交由后端生成，编辑不更改单号。
    if (!editing && code && !code.includes('xxx') && !code.includes('自动生成')) data.code = code
    if (editing) await productionApi.updateProductionPlan(form.id, data)
    else await productionApi.createProductionPlan(data)
    if (!isCurrent()) return
    ElMessage.success(editing ? '生产计划更新成功' : '生产计划创建成功')
    modalVisible.value = false
    await fetchPlanList()
  } catch (error) {
    if (!isCurrent()) return
    ElMessage.error({ message: `保存生产计划失败: ${getApiErrorMessage(error, '请稍后重试')}`, duration: 5000, showClose: true })
  } finally {
    planSaving.value = false
    session.finish()
  }
}
const handleModalCancel = () => {
  if (planSaving.value) return
  modalVisible.value = false
}
const handleEdit = async (row) => {
  if (planAction.value || modalLoading.value || planSaving.value) return
  const session = planFormSession.begin()
  if (!session) return
  planDetailVisible.value = false
  modalTitle.value = '编辑生产计划'
  formData.value = {
    ...row,
    code: row.code,
    startDate: row.startDate ? row.startDate : null,
    endDate: row.endDate ? row.endDate : null,
    deliveryDate: row.deliveryDate ? row.deliveryDate : null,
    productId: row.productId,
    bomId: null,
    contractCode: row.contractCode || '',
    departmentId: row.departmentId || null
  }
  // 编辑模式下锁定编号，不允许修改
  isManualCode.value = true
  // 立即清空物料列表，避免显示上次的数据
  materialList.value = []
  // 将当前产品添加到选项列表中，以便el-select能够显示产品编码和名称
  if (row.productId) {
    productOptions.value = [{
      id: row.productId,
      code: row.productCode || '',
      name: row.productName || '',
      specification: row.specification || row.specs || '',
      hasBom: true
    }]
  }
  // Prepare the BOM and materials before the shared dialog presents the form.
  try {
    const bom = await fetchActiveBom(row.productId)
    if (!session.isCurrent()) return
    if (bom) {
      formData.value.bomId = bom.id
      await calculateMaterials(session)
    } else {
      ElMessage.warning('未找到该产品的活跃BOM，请确保产品已关联并激活BOM')
      materialList.value = []
    }
  } catch (error) {
    if (!session.isCurrent()) return
    console.error('获取BOM失败:', error)
    ElMessage.error('获取产品BOM失败')
    materialList.value = []
  } finally {
    session.finish()
  }
}
const handleDelete = async (row) => {
  if (!row?.id || planAction.value) return
  planAction.value = 'delete'
  try {
    await productionApi.deleteProductionPlan(row.id)
    ElMessage.success('删除成功')
    if (String(currentPlan.value?.id) === String(row.id)) {
      planDetailVisible.value = false
      currentPlan.value = null
      setCurrentPlanItem(null)
    }
    await fetchPlanList()
  } catch (error) {
    const msg = getApiErrorMessage(error, '删除失败')
    ElMessage.error(msg)
  } finally {
    planAction.value = ''
  }
}
const handleCancelPlan = async (row) => {
  if (!row?.id || planAction.value) return
  planAction.value = 'cancel'
  try {
    await productionApi.updateProductionPlanStatus(row.id, { status: PRODUCTION_STATUS_KEYS.CANCELLED })
    ElMessage.success('生产计划已取消')
    await fetchPlanList()
    if (planDetailVisible.value && String(currentPlan.value?.id) === String(row.id)) {
      await viewPlanDetail(planList.value.find(plan => String(plan.id) === String(row.id)) || row)
    }
  } catch (error) {
    const msg = getApiErrorMessage(error, '取消失败')
    ElMessage.error(msg)
  } finally {
    planAction.value = ''
  }
}
// 下推对话框相关
const pushDownDialogVisible = ref(false);
const pushDownPlan = ref(null);
const pushDownQuantity = ref(null);
const pushDownType = ref('full'); // 'full' 或 'partial'
const pushDownResultUnknown = ref(false);
const pushDownPushedQuantity = computed(() => getPushedQuantity(pushDownPlan.value));
const pushDownRemainingQuantity = computed(() => getRemainingQuantity(pushDownPlan.value));
// 下推生成生产任务
const handlePushDown = async (row) => {
  if (!row?.id || planDetailBusy.value || !canPushDownPlan(row) || !authStore.hasPermission('production:plans:pushdown')) return;
  planDetailVisible.value = false;
  pushDownPlan.value = row;
  pushDownQuantity.value = getRemainingQuantity(row);
  pushDownType.value = 'full';
  pushDownResultUnknown.value = false;
  pushDownDialogVisible.value = true;
};
// 确认下推
const confirmPushDown = async () => {
  const row = pushDownPlan.value;
  if (!row?.id || planAction.value || !pushDownDialogVisible.value || pushDownResultUnknown.value ||
    !canPushDownPlan(row) || !authStore.hasPermission('production:plans:pushdown')) return;
  const remainingQuantity = getRemainingQuantity(row);
  const isFullPushDown = pushDownType.value === 'full';
  const taskQuantity = isFullPushDown ? remainingQuantity : Number(pushDownQuantity.value);
  if (remainingQuantity <= 0) {
    ElMessage.warning('该计划已全部下推完成');
    return;
  }
  if (!Number.isFinite(taskQuantity) || taskQuantity <= 0) {
    ElMessage.warning('请输入有效的下推数量');
    return;
  }
  if (taskQuantity > remainingQuantity) {
    ElMessage.warning(`下推数量不能超过剩余数量${remainingQuantity}`);
    return;
  }
  planAction.value = 'pushdown';
  loading.value = true;
  try {
    const productionGroupName = await resolvePlanProductionGroup(row);
    // 1. 生成生产任务（不设时间，由一键排程统一安排）
    const taskData = {
      plan_id: row.id,
      product_id: row.productId,
      quantity: taskQuantity,
      manager: productionGroupName,
      remarks: isFullPushDown
        ? `由生产计划 ${row.code} 全部下推`
        : `由生产计划 ${row.code} 部分下推（${taskQuantity}/${row.quantity}）`
    };
    // 2. 调用API创建生产任务
    const response = await productionApi.createProductionTask(taskData);
    // 拦截器已解包，response.data 就是业务数据
    // 如果业务失败，拦截器会抛出错误
    // 3. 已下推数量由创建生产任务接口在同一事务内维护，避免任务已创建但数量回写失败
    // 4. 不再直接更新生产计划状态，让后端根据任务状态自动同步
    // 生产计划状态会根据任务状态自动更新：
    // - 当有任务在分配中时 → 计划状态为"preparing"
    // - 当有任务在生产中时 → 计划状态为"in_progress"
    // - 当所有任务都已发料时 → 计划状态为"material_issued"
    const newRemaining = remainingQuantity - taskQuantity;
    const taskCode = response.data?.code || '';
    const message = isFullPushDown
      ? `生产任务 ${taskCode} 生成成功（全部下推）`
      : `生产任务 ${taskCode} 生成成功（下推 ${taskQuantity}，剩余 ${newRemaining}）`;
    // 下推成功提示
    pushDownDialogVisible.value = false;
    await fetchPlanList();
    ElMessage.success(message);
  } catch (error) {
    console.error('下推生成生产任务失败:', error);
    pushDownResultUnknown.value = isBatchOutcomeUnknown(error);
    ElMessage.error(pushDownResultUnknown.value
      ? `下推结果未确认，请关闭后刷新核对生产任务：${getApiErrorMessage(error, '连接中断')}`
      : `下推失败：${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    loading.value = false;
    planAction.value = '';
  }
};
// 更新结束日期
const updateEndDate = () => {
  if (formData.value.startDate) {
    // 确保startDate是日期对象
    const startDate = typeof formData.value.startDate === 'string'
      ? dayjs(formData.value.startDate)
      : dayjs(formData.value.startDate);

    // 设置结束日期为开始日期后的4周
    formData.value.endDate = startDate.add(4, 'week').format('YYYY-MM-DD');
  }
}
// 禁用开始日期之前的日期
const disableBeforeStartDate = (time) => {
  if (!formData.value.startDate) {
    return false
  }
  // 确保startDate是日期对象
  const startDate = typeof formData.value.startDate === 'string'
    ? dayjs(formData.value.startDate)
    : dayjs(formData.value.startDate);

  return dayjs(time).isBefore(startDate, 'day')
}
// 创建物料规格缓存
const materialSpecCache = ref({});
// 通用的获取物料规格函数
// 预加载物料规格信息
const preloadMaterialSpecs = async () => {
  try {
    const response = await baseDataApi.getMaterials({ page: 1, pageSize: SEARCH_CONFIG.DEFAULT_PAGE_SIZE });
    // 拦截器已解包，response.data 就是业务数据
    const materialsData = response.data?.list || response.data || [];
    if (Array.isArray(materialsData)) {
      const materials = materialsData;

      materials.forEach(material => {
        if (material.id && (material.specs || material.specification)) {
          const specValue = getSpecification(material);
          if (specValue) {
            materialSpecCache.value[`id_${material.id}`] = specValue;
            if (material.code) {
              materialSpecCache.value[`code_${material.code}`] = specValue;
            }
          }
        }
      });


    }
  } catch (err) {
    console.error('预加载物料规格信息失败:', err);
  }
};
// 生命周期钩子
onMounted(async () => {
  preloadMaterialSpecs();
  departmentOptions.value = await loadDepartmentOptions().catch(() => []);
  fetchPlanList();
});
let planActivatedOnce = false;
onActivated(() => {
  if (!planActivatedOnce) {
    planActivatedOnce = true;
    return;
  }
  fetchPlanList();
});
// 智能采购申请处理函数
const handleCreatePurchaseRequest = async (material) => {
  if (planDetailBusy.value || modalLoading.value || !currentPlan.value?.id) return;
  const plan = currentPlan.value;
  const requestId = planDetailRequestId;
  const context = {
    plan,
    isCurrent: () => !planDetailDisposed && requestId === planDetailRequestId &&
      currentPlan.value === plan && (planDetailVisible.value || modalVisible.value)
  };
  planAction.value = 'purchase';
  try {
    const materialName = material.name || material.materialName || '未知物料';
    const materialCode = material.code || material.materialCode || '';
    // 检查是否有缺料的子物料需要采购
    if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
      // 有缺料的子物料，应该采购子物料而不是父物料
      for (const missingMaterial of material.substitutionInfo.missingMaterials) {
        if (!context.isCurrent()) return;
        await createPurchaseRequestForMaterial({
          materialId: missingMaterial.materialId,
          code: missingMaterial.code,
          name: missingMaterial.name,
          stockQuantity: missingMaterial.stockQuantity,
          requiredQuantity: missingMaterial.requiredQuantity,
          shortage: missingMaterial.shortage
        }, context);
      }
      return;
    }
    // 如果该物料已申请，阻止重复操作
    if (getMaterialRequestStatus(material)) {
      ElMessage.warning(`物料 [${materialCode}] ${materialName} 已申请采购，请勿重复操作`);
      return;
    }
    // 没有子物料缺料，直接采购当前物料
    await createPurchaseRequestForMaterial(material, context);
  } finally {
    planAction.value = '';
  }
};
// 为具体物料创建采购申请的函数
const createPurchaseRequestForMaterial = async (material, context) => {
  if (!context.isCurrent()) return;
  const { plan, isCurrent } = context;
  const materialId = material.materialId || material.id;
  const materialName = material.name || material.materialName || '未知物料';
  const materialCode = material.code || material.materialCode || '';
  const specification = getSpecification(material);
  const unit = material.unitName || material.unit || '';
  const unitId = material.unitId || null;
  const stockQty = parseQuantity(material.stockQuantity || 0) ?? 0;
  const requiredQty = parseQuantity(material.requiredQuantity || material.shortage || 0) ?? 0;
  if (getMaterialRequestStatus(material)) {
    ElMessage.warning(`物料 [${materialCode}] ${materialName} 已申请采购，请勿重复操作`);
    return;
  }
  try {
    modalLoading.value = true;
    // 先获取物料详情，包括最小库存信息
    let minStock = 0;
    try {
      const materialDetailResponse = await baseDataApi.getMaterial(materialId);
      // 使用统一解析方式获取物料数据
      const materialData = parseDataObject(materialDetailResponse, { enableLog: false });
      if (materialData && typeof materialData.minStock !== 'undefined') {
        minStock = parseQuantity(materialData.minStock) ?? 0;
      } else {
      }
    } catch (detailError) {
      if (!isCurrent()) return;
      console.error('获取物料详情失败:', detailError);
      ElMessage.warning(`无法获取物料 [${materialCode}] 的详细信息，将使用默认最小库存0`);
    }
    if (!isCurrent()) return;

    // 计算需要采购的数量：
    // 1. 首先满足生产需求的不足量
    // 2. 如果库存低于最小库存，补充到最小库存
    const needQty = calculatePurchaseRequestQuantity({
      requiredQty,
      stockQty,
      minStock
    });

    // 如果没有需要采购的数量，给出提示
    if (needQty <= 0) {
      ElMessage.info(`物料 [${materialCode}] ${materialName} 当前库存充足，无需创建采购`);
      return;
    }

    // 准备采购申请数据
    const requestData = {
      requestDate: formatLocalDate(new Date()),
      remarks: `从生产计划${plan.code || ''}自动生成的采购申请，考虑最小库存${minStock}`,
      sourceType: 'production_plan',
      sourceId: plan.id,
      sourceMaterialId: materialId,
      materials: [
        {
          materialId,
          materialCode,
          materialName,
          specification,
          unit,
          unitId,
          quantity: needQty
        }
      ]
    };

    try {
      // 直接创建采购申请
      const response = await purchaseApi.createRequisition(requestData);
      if (!isCurrent()) return;
      const requisition = parseDataObject(response, { enableLog: false }) || response.data || response;

      ElMessage.success(`已成功创建采购申请: ${requisition.requisition_number || '采购'}`);
      // 更新申请状态
      purchaseRequestStatus.value[materialId] = {
        requested: true,
        requisitionId: requisition.id || null,
        requestTime: new Date(),
        requestNumber: requisition.requisition_number || null,
        requisitionStatus: requisition.status || 'draft'
      };
    } catch (apiError) {
      if (!isCurrent()) return;
      console.error('采购申请API错误:', apiError);

      // 检查是否是主键重复错误
      const duplicateMessage = [
        apiError.response?.data?.sqlMessage,
        apiError.response?.data?.error?.message,
        apiError.response?.data?.error,
        apiError.message
      ].filter(value => typeof value === 'string').join(' ')
      if (apiError.response &&
          apiError.response.data &&
          (duplicateMessage.includes('Duplicate entry') ||
           apiError.response.data.code === 'ER_DUP_ENTRY')) {

        // 这是重复申请，可能是多次点击或者已有申请
        ElMessage.info(`物料 [${materialCode}] ${materialName} 的采购申请已经存在，无需重复申请`);

        // 标记为已申请
        purchaseRequestStatus.value[materialId] = {
          requested: true,
          requestTime: new Date(),
          requestNumber: '已存在申请'
        };
        return;
      }

      // 其他错误
      throw apiError;
    }

  } catch (error) {
    if (!isCurrent()) return;
    console.error('创建采购申请失败:', error);
    ElMessage.error(`创建采购申请失败：${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    modalLoading.value = false;
  }
};
// 在script部分添加一个安全的状态获取函数
const getMaterialRequestStatus = (material) => {
  if (!material) return false;
  // 修复：正确获取物料ID，包括materialId字段
  const materialId = material.materialId || material.id;
  // 如果ID不存在，返回false
  if (!materialId) return false;
  // 返回该ID的申请状态，确保返回布尔值
  return Boolean(purchaseRequestStatus.value && purchaseRequestStatus.value[materialId]);
};
// 判断是否应该显示采购按钮
const shouldShowPurchaseButton = (material) => {
  // 如果物料库存不足，显示采购按钮
  const stockQty = parseQuantity(material.stockQuantity || 0) ?? 0;
  const requiredQty = parseQuantity(material.requiredQuantity || 0) ?? 0;
  if (compareQuantities(stockQty, requiredQty, '<')) {
    return true;
  }
  // 如果有缺料的子物料，也显示采购按钮
  if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
    return true;
  }
  return false;
};
const canPurchasePlanMaterials = computed(() => Boolean(currentPlan.value &&
  currentPlan.value.status !== 'completed' && authStore.hasPermission('purchase:requisitions:create')));
const hasDetailMaterialPurchaseActions = computed(() => canPurchasePlanMaterials.value &&
  (currentPlan.value?.materials || []).some(shouldShowPurchaseButton));
// 获取采购按钮的文本
const getPurchaseButtonText = (material) => {
  // 如果有缺料的子物料，显示"采购子料"
  if (material.substitutionInfo && material.substitutionInfo.missingMaterials && material.substitutionInfo.missingMaterials.length > 0) {
    return '采购子料';
  }
  return '采购';
};
// 通用函数：格式化物料显示数据
const formatMaterialForDisplay = (material) => {
  return {
    ...material,
    name: material.name || material.materialName || '未知物料',
    code: material.code || material.materialCode || '',
    specs: getSpecification(material),
    specification: getSpecification(material),
    unit: material.unit || material.unitName || ''
  };
};

// 缺料统计、仪表盘等入口可通过计划 ID 直接打开详情，无需等待列表加载。
watch(
  () => route.query.planId ?? route.query.id,
  (planId) => {
    if (typeof planId === 'string' && /^[1-9]\d*$/.test(planId)) {
      viewPlanDetail({ id: planId })
    } else {
      planDetailRequestId++
      planDetailLoading.value = false
      planDetailVisible.value = false
    }
  },
  { immediate: true }
)

watch(planDetailVisible, (visible) => {
  if (!visible) {
    planDetailRequestId++
    planDetailLoading.value = false
  }
}, { flush: 'sync' })

onBeforeUnmount(() => {
  planDetailDisposed = true
  planDetailRequestId++
})
</script>
<template>
  <div class="module-page production-plan-container"
    v-loading="planDetailLoading && !planDetailVisible"
    element-loading-text="正在加载计划详情">
    <PageHeader title="生产计划" subtitle="统筹产能排期与物料协调">
      <template #actions>
        <el-button type="primary" :icon="Plus" @click="showCreateModal" v-permission="'production:plans:create'">新建生产计划</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchPlans"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchForm.keyword"
            placeholder="物料名称"
            clearable
            @keyup.enter="searchPlans"
          />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="时间范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            clearable
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="状态" clearable>
            <el-option
              v-for="option in PRODUCTION_PLAN_STATUS_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="分配部门">
          <el-select
            v-model="searchForm.departmentId"
            placeholder="分配部门"
            clearable
            filterable
          >
            <el-option
              v-for="dept in departmentOptions"
              :key="dept.id"
              :label="dept.name"
              :value="dept.id"
            />
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
          <el-button type="success" @click="handleExport" v-permission="'production:plans:export'">
            <el-icon><Download /></el-icon> 导出
          </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.total || 0 }}</div>
        <div class="stat-label">计划总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.draft || 0 }}</div>
        <div class="stat-label">草稿</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ (planStats.preparing || 0) + (planStats.materialIssued || 0) }}</div>
        <div class="stat-label">备料/发料</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.inProgress || 0 }}</div>
        <div class="stat-label">生产中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.inspection || 0 }}</div>
        <div class="stat-label">待检验</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.completed || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="planDetailTableRef" title="生产计划管理" :loading="planDetailBusy"
        :data="planList"
        border
        class="table-row-click w-full"
        v-loading="loading"
        row-key="id"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewPlanDetail(row))">
        <el-table-column prop="code" label="计划编号" width="120"></el-table-column>
        <el-table-column prop="departmentName" label="分配部门" width="110">
          <template #default="{ row }">{{ row.departmentName || '未分配' }}</template>
        </el-table-column>
        <el-table-column prop="contractCode" label="合同编码" width="110">
          <template #default="scope">
            {{ scope.row.contractCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="productCode" label="物料编码" width="130"></el-table-column>
        <el-table-column prop="productName" label="产品名称" width="140"></el-table-column>
        <el-table-column prop="specification" label="型号规格" width="160">
          <template #default="scope">
            <!-- 优先使用specification字段，然后才是specs字段 -->
            <el-tooltip
              v-if="getSpecification(scope.row)"
              class="box-item"
              effect="dark"
              :content="getSpecification(scope.row)"
              placement="top-start"
            >
              <span class="specs-text">{{ getSpecification(scope.row) }}</span>
            </el-tooltip>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column prop="startDate" label="开始日期" width="100">
          <template #default="scope">
            <template v-if="scope.row.startDate">
              {{ formatDate(scope.row.startDate) }}
            </template>
            <el-tag v-else size="small" type="warning">待排程</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="endDate" label="结束日期" width="100">
          <template #default="scope">
            <template v-if="scope.row.endDate">
              {{ formatDate(scope.row.endDate) }}
            </template>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column prop="deliveryDate" label="客户交期" width="110">
          <template #default="scope">
            <template v-if="scope.row.deliveryDate">
              <span>{{ formatDate(scope.row.deliveryDate) }}</span>
              <el-tag
                v-if="scope.row.endDate && new Date(scope.row.endDate) > new Date(scope.row.deliveryDate)"
                size="small"
                type="danger"
                class="ml-4"
              >
                超{{ Math.ceil((new Date(scope.row.endDate) - new Date(scope.row.deliveryDate)) / 86400000) }}天
              </el-tag>
              <el-tag
                v-else-if="scope.row.endDate"
                size="small"
                type="success"
                class="ml-4"
              >OK</el-tag>
            </template>
            <span v-else class="text-secondary">—</span>
          </template>
        </el-table-column>
        <el-table-column prop="quantity" label="计划数量" width="80">
          <template #default="scope">
            {{ formatQuantity(scope.row.quantity) }}
          </template>
        </el-table-column>
        <el-table-column label="已下推" width="70" :sort-by="getPushedQuantity">
          <template #default="scope">
            <span class="text-success">
              {{ getPushedQuantity(scope.row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="剩余" width="65" :sort-by="getRemainingQuantity">
          <template #default="scope">
            <span class="text-primary font-weight-600">
              {{ getRemainingQuantity(scope.row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="91">
          <template #default="scope">
            <el-tag
              :type="getStatusType(scope.row.status)"
              :class="getStatusClass(scope.row.status)"
            >
              {{ getStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="materialStockStatus" label="库存" width="82">
          <template #default="scope">
            <div v-if="scope.row.status !== 'completed'">
              <el-tag v-if="scope.row.materialStockStatus === 'shortage'" type="danger">
                缺料
              </el-tag>
              <el-tag v-else-if="scope.row.materialStockStatus === 'sufficient'" type="success">
                充足
              </el-tag>
              <el-tag v-else type="info">
                未知
              </el-tag>
            </div>
            <span v-else class="text-secondary">—</span>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">

              <el-button
                v-if="canEditPlan(scope.row)"
                size="small"
                type="primary"
                @click="handleEdit(scope.row)"
                v-permission="'production:plans:update'"
              >
                编辑
              </el-button>
              <el-popconfirm
                v-if="canDeletePlan(scope.row)"
                title="确认删除此生产计划？"
                @confirm="handleDelete(scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="danger" v-permission="'production:plans:delete'">删除</el-button>
                </template>
              </el-popconfirm>
              <el-button
                v-if="canPushDownPlan(scope.row)"
                size="small"
                type="success"
                @click="handlePushDown(scope.row)"
                v-permission="'production:plans:pushdown'"
              >
                下推
              </el-button>
              <el-popconfirm
                v-if="canCancelPlan(scope.row)"
                title="确认取消此生产计划？"
                @confirm="handleCancelPlan(scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="warning" v-permission="'production:plans:cancel'">取消</el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
        <template #batch-actions="{ rows }">
          <el-button
            v-permission="'production:plans:view'"
            size="small"
            type="primary"
            :disabled="!rows.length"
            @click="openMultiPlanMaterialSummary(rows)"
          >物料汇总查看</el-button>
          <el-button
            v-permission="'production:plans:delete'"
            size="small"
            type="danger"
            :disabled="!rows.some(canDeletePlan)"
            @click="openPlanBatch('delete', rows)"
          >批量删除</el-button>
          <el-button
            v-permission="'production:plans:pushdown'"
            size="small"
            type="success"
            :disabled="!rows.some(canPushDownPlan)"
            @click="openPlanBatch('pushdown', rows)"
          >批量下推</el-button>
          <el-button
            v-permission="'production:plans:cancel'"
            size="small"
            type="warning"
            :disabled="!rows.some(canCancelPlan)"
            @click="openPlanBatch('cancel', rows)"
          >批量取消</el-button>
        </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
          :current-page="pagination.currentPage"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :page-size="pagination.pageSize"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 对话框 -->
    <AppDialog
      v-model="modalVisible"
      :title="modalTitle"
      mode="form"
      wide
      @close="handleModalCancel"
      :close-on-press-escape="!planSaving"
      :show-close="!planSaving"
      :before-close="done => { if (!planSaving) done() }"
      :loading="modalLoading"
    >
      <div :aria-busy="modalLoading" class="min-h-form">
      <el-form
        ref="formRef"
        :model="formData"
        :rules="rules"
        :disabled="planSaving"
        @submit.prevent="handleModalOk"
        label-width="100px"
        @keydown="planFormKeydown"
      >
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="计划编号" prop="code">
              <el-input
                v-model="formData.code"
                placeholder="请输入计划编号或留空自动生成"
                :disabled="modalTitle === '编辑生产计划'"
                :readonly="modalTitle === '编辑生产计划'"
                class="w-full"
              />
              <small v-if="modalTitle === '编辑生产计划'" class="text-muted">
                编辑模式下不能修改计划编号
              </small>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="计划日期" prop="startDate">
              <el-date-picker
                v-model="formData.startDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="可选，排程后自动回填"
                class="w-full"
                @change="updateEndDate"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="物料编码" prop="productId">
              <el-select
                v-model="formData.productId"
                placeholder="请选择产品或输入关键词搜索"
                filterable
                remote
                reserve-keyword
                default-first-option
                :remote-method="debouncedSearchProducts"
                :loading="loadingProducts"
                class="w-full"
                @change="handleProductChange"
                @focus="handleProductSelectFocus"
                @visible-change="handleSelectVisibleChange"
                @paste="handlePasteSearch"
                clearable
                no-data-text="没有找到匹配的产品"
                loading-text="搜索中..."
                no-match-text="没有匹配的选项"
              >
                <el-option
                  v-for="product in productOptions"
                  :key="product.id"
                  :label="product.code + ' - ' + product.name"
                  :value="product.id"
                  :disabled="!product.hasBom"
                >
                  <span :class="{ 'no-bom': !product.hasBom }">{{ product.code }} - {{ product.name }}</span>
                  <el-tag v-if="!product.hasBom" type="danger" size="small" class="ml-sm">
                    无BOM
                  </el-tag>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="计划名称" prop="name">
              <el-input v-model="formData.name" placeholder="请输入计划名称" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="分配部门" prop="departmentId">
              <el-select v-model="formData.departmentId" placeholder="选择负责部门" filterable clearable class="w-full">
                <el-option
                  v-for="dept in departmentOptions"
                  :key="dept.id"
                  :label="dept.name"
                  :value="dept.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="合同编码">
              <el-input v-model="formData.contractCode" placeholder="关联合同编码" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="结束日期" prop="endDate">
              <el-date-picker
                v-model="formData.endDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="可选，排程后自动回填"
                class="w-full"
                :disabled-date="disableBeforeStartDate"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="客户交期" prop="deliveryDate" :required="modalTitle === '新建生产计划'">
              <el-date-picker
                v-model="formData.deliveryDate"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="必填：客户要求的交货日期"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="计划数量" prop="quantity">
              <el-input
                v-model="formData.quantity"
                type="text"
                maxlength="20"
                inputmode="decimal"
                class="w-full"
                placeholder="请输入"
                @input="handleQuantityInput"
                @change="calculateMaterials"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="center">原材料需求</el-divider>
        <el-table
          :data="materialList"
          border
          class="w-full"
        >
          <el-table-column label="层级" width="70">
            <template #default="scope">
              <el-tag size="small" :type="getLevelTagType(scope.row.level)" :class="getLevelTagClass(scope.row.level)">L{{ scope.row.level || 1 }}</el-tag>
            </template>
          </el-table-column>

          <el-table-column prop="code" label="物料编码" width="120" />
          <el-table-column label="物料名称" width="180">
            <template #default="scope">
              <el-tooltip
                v-if="scope.row.name"
                class="box-item"
                effect="dark"
                :content="scope.row.name"
                placement="top-start"
              >
                <span class="specs-text text-nowrap">{{ scope.row.name }}</span>
              </el-tooltip>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column label="规格型号" width="276">
            <template #default="scope">
              <el-tooltip
                v-if="getSpecification(scope.row)"
                class="box-item"
                effect="dark"
                :content="getSpecification(scope.row)"
                placement="top-start"
              >
                <span class="specs-text text-nowrap">{{ getSpecification(scope.row) }}</span>
              </el-tooltip>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column label="需求" width="80">
            <template #default="scope">
              {{ formatQuantity(scope.row.requiredQuantity || 0) }}
            </template>
          </el-table-column>
          <el-table-column prop="unit" label="单位" width="55" />
          <el-table-column label="当前库存" width="110">
            <template #default="scope">
              <span :class="{ 'text-danger': compareQuantities(scope.row.stockQuantity || 0, scope.row.requiredQuantity || 0, '<') }">
                {{ formatQuantity(scope.row.stockQuantity || 0) }}
              </span>
            </template>
          </el-table-column>
        </el-table>
      </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="planSaving" @click="handleModalCancel">取消</el-button>
          <el-button
            v-permission="modalTitle === '新建生产计划' ? 'production:plans:create' : 'production:plans:update'"
            type="primary"
            @click="handleModalOk"
            :loading="modalLoading"
          >保存</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 计划详情对话框 -->
    <AppDialog
      v-model="planDetailVisible"
      :title="planDetailTitle"
      mode="view"
      content-width="wide"
      :detail-navigation="planDetailNavigation"
      :detail-source="planDetailTableRef"
      :detail-record="currentPlan"
      :detail-loading="planDetailBusy"
    >
      <div :aria-busy="planDetailLoading">
        <template v-if="currentPlan">
          <el-descriptions :column="2" border>
            <el-descriptions-item label="计划编号">{{ currentPlan.code }}</el-descriptions-item>
            <el-descriptions-item label="计划名称">{{ currentPlan.name }}</el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag :type="getStatusType(currentPlan.status)" :class="getStatusClass(currentPlan.status)">
                {{ getStatusText(currentPlan.status) }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="产品名称">{{ currentPlan.productName }}</el-descriptions-item>
            <el-descriptions-item label="型号规格">{{ currentPlan.specification || '-' }}</el-descriptions-item>
            <el-descriptions-item label="BOM版本">{{ currentPlan.bomVersion ?? '-' }}</el-descriptions-item>
            <el-descriptions-item label="计划数量">{{ currentPlan.quantity }}</el-descriptions-item>
            <el-descriptions-item label="合同编码">{{ currentPlan.contractCode || '-' }}</el-descriptions-item>
            <el-descriptions-item label="开始日期">{{ currentPlan.startDate || '-' }}</el-descriptions-item>
            <el-descriptions-item label="结束日期">{{ currentPlan.endDate || '-' }}</el-descriptions-item>
            <el-descriptions-item label="已下推数量">{{ currentPlan.pushedQuantity ?? currentPlan.pushed_quantity ?? 0 }}</el-descriptions-item>
            <el-descriptions-item label="库存状态">
              <el-tag v-if="currentPlan.materialStockStatus === 'shortage'" type="danger">缺料</el-tag>
              <el-tag v-else-if="currentPlan.materialStockStatus === 'sufficient'" type="success">充足</el-tag>
              <el-tag v-else type="info">未知</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="备注" :span="2">{{ currentPlan.remark || '-' }}</el-descriptions-item>
          </el-descriptions>
          <!-- 物料需求 -->
          <div style="display: flex; align-items: center; margin: 20px 0 15px;">
            <div style="flex: 1; border-top: 1px solid var(--el-border-color-light, #e4e7ed);"></div>
            <div style="padding: 0 15px; font-weight: 500; color: var(--el-text-color-regular, #606266);">物料需求</div>
            <div style="flex: 1; border-top: 1px solid var(--el-border-color-light, #e4e7ed);"></div>
          </div>
          <el-table :data="currentPlan.materials || []" border class="w-full" max-height="350">
            <el-table-column label="层级" width="70">
              <template #default="{ row }">
                <el-tag size="small" :type="getLevelTagType(row.level)" :class="getLevelTagClass(row.level)">L{{ row.level || 1 }}</el-tag>
              </template>
            </el-table-column>

            <el-table-column prop="code" label="物料编码" width="130" show-overflow-tooltip>
              <template #default="{ row }">{{ row.code || row.materialCode || '-' }}</template>
            </el-table-column>
            <el-table-column prop="name" label="物料名称" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ row.name || row.materialName || '-' }}</template>
            </el-table-column>
            <el-table-column prop="specification" label="规格" width="200" show-overflow-tooltip />
            <el-table-column label="需求" width="60">
              <template #default="{ row }">{{ formatQuantity(row.requiredQuantity || row.quantity || 0) }}</template>
            </el-table-column>
            <el-table-column label="单位" width="60">
              <template #default="{ row }">{{ row.unitName || row.unit || row.unit_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="库存状态" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.stockStatus === 'sufficient'" type="success" size="small">充足</el-tag>
                <el-tag v-else-if="row.stockStatus === 'shortage'" type="danger" size="small">缺料</el-tag>
                <el-tag v-else-if="row.stockStatus" :type="getInventoryStatusColor(row.stockStatus)" size="small">
                  {{ getInventoryStatusText(row.stockStatus) }}
                </el-tag>
                <span v-else class="text-muted">-</span>
              </template>
            </el-table-column>
            <el-table-column prop="remark" label="备注" min-width="100" show-overflow-tooltip />
            <el-table-column v-if="hasDetailMaterialPurchaseActions" label="操作" min-width="90" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="scope">
                <el-button
                  v-if="shouldShowPurchaseButton(scope.row) && currentPlan && currentPlan.status !== 'completed'"
                  v-permission="'purchase:requisitions:create'"
                  :type="getMaterialRequestStatus(scope.row) ? 'success' : 'primary'"
                  size="small"
                  :disabled="planDetailBusy || modalLoading || getMaterialRequestStatus(scope.row)"
                  @click="handleCreatePurchaseRequest(scope.row)"
                >
                  {{ getMaterialRequestStatus(scope.row) ? '已申请' : getPurchaseButtonText(scope.row) }}
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </template>
        <EmptyState v-else-if="!planDetailLoading" description="暂无数据" />
      </div>
      <template #footer>
        <el-button @click="planDetailVisible = false">关闭</el-button>
      </template>
    </AppDialog>
    <AppDialog
      v-model="planBatchDialogVisible"
      :title="planBatchTitle"
      mode="form"
      width="1050px"
      :loading="planBatchLoading"
      :show-close="!planBatchRunning"
      :close-on-click-modal="!planBatchRunning"
      :close-on-press-escape="!planBatchRunning"
    >
      <el-alert
        :title="planBatchAttempted
          ? `处理结果：成功 ${planBatchSummary.success} 条，失败 ${planBatchSummary.failed} 条${planBatchSummary.uncertain ? `，待核对 ${planBatchSummary.uncertain} 条` : ''}，跳过 ${planBatchSummary.skipped} 条`
          : `已勾选 ${planBatchSummary.total} 条计划，本次${planBatchConfig.label} ${planBatchTargets.length} 条，跳过 ${planBatchSummary.skipped} 条`"
        :type="planBatchAttempted ? (planBatchSummary.failed || planBatchSummary.uncertain ? 'warning' : 'success') : 'info'"
        :closable="false"
        show-icon
        class="mb-20"
      />
      <el-table :data="planBatchEntries" :row-key="entry => entry.row.id" border size="small">
        <el-table-column label="计划编号" min-width="120">
          <template #default="{ row: entry }">{{ entry.row.code || entry.row.id }}</template>
        </el-table-column>
        <el-table-column label="产品名称" min-width="130">
          <template #default="{ row: entry }">{{ entry.row.productName || '-' }}</template>
        </el-table-column>
        <el-table-column label="计划状态" width="100">
          <template #default="{ row: entry }">{{ getStatusText(entry.row.status) }}</template>
        </el-table-column>
        <el-table-column v-if="planBatchOperation === 'pushdown'" label="剩余数量" width="100">
          <template #default="{ row: entry }">{{ formatQuantity(getRemainingQuantity(entry.row)) }}</template>
        </el-table-column>
        <el-table-column v-if="planBatchOperation === 'pushdown'" label="本次下推数量" width="170">
          <template #default="{ row: entry }">
            <el-input-number
              v-if="entry.result !== 'skipped'"
              v-model="entry.quantity"
              :min="0"
              :max="getRemainingQuantity(entry.row)"
              :step="1"
              :disabled="planBatchRunning || entry.result === 'success'"
              size="small"
              controls-position="right"
              :aria-label="`${entry.row.code || entry.row.id} 下推数量`"
            />
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="处理结果" width="85">
          <template #default="{ row: entry }">
            <el-tag :type="planBatchStatusType(entry)" size="small">{{ planBatchStatusText(entry) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="170">
          <template #default="{ row: entry }">{{ entry.message || '-' }}</template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button :disabled="planBatchRunning" @click="planBatchDialogVisible = false">{{ planBatchAttempted ? '关闭' : '取消' }}</el-button>
        <el-button
          v-if="planBatchTargets.length"
          v-permission="planBatchConfig.permission"
          :type="planBatchOperation === 'delete' ? 'danger' : 'primary'"
          :loading="planBatchRunning"
          :disabled="planBatchLoading || planBatchRunning"
          @click="confirmPlanBatch"
        >{{ planBatchAttempted ? `重试失败 ${planBatchTargets.length} 条` : `确认${planBatchConfig.label} ${planBatchTargets.length} 条` }}</el-button>
      </template>
    </AppDialog>
    <!-- 下推数量选择对话框 -->
    <AppDialog
      v-model="pushDownDialogVisible"
      title="下推生产任务"
      mode="form"
      width="500px"
      :loading="planAction === 'pushdown'"
      :show-close="planAction !== 'pushdown'"
      :close-on-click-modal="planAction !== 'pushdown'"
      :close-on-press-escape="planAction !== 'pushdown'"
    >
      <div v-if="pushDownPlan">
        <el-alert v-if="pushDownResultUnknown" title="下推结果未确认，请关闭后刷新核对生产任务，避免重复生成。" type="warning" :closable="false" class="mb-20" />
        <el-alert
          title="计划信息"
          type="info"
          :closable="false"
          class="mb-20"
        >
          <div class="line-height-loose">
            <div><strong>计划编号：</strong>{{ pushDownPlan.code }}</div>
            <div><strong>产品名称：</strong>{{ pushDownPlan.productName }}</div>
            <div><strong>计划数量：</strong>{{ pushDownPlan.quantity }} 只</div>
            <div><strong>已下推：</strong><span class="text-success">{{ pushDownPushedQuantity }} 只</span></div>
            <div><strong>剩余可推：</strong><span class="text-primary font-weight-600">{{ pushDownRemainingQuantity }} 只</span></div>
          </div>
        </el-alert>
        <el-radio-group v-model="pushDownType" :disabled="planAction === 'pushdown'" class="mb-20">
          <el-radio value="full" size="large">
            <span class="text-lg">全部下推（{{ pushDownRemainingQuantity }} 只）</span>
          </el-radio>
          <el-radio value="partial" size="large">
            <span class="text-lg">部分下推</span>
          </el-radio>
        </el-radio-group>
        <el-form v-if="pushDownType === 'partial'" label-width="100px" :disabled="planAction === 'pushdown'">
          <el-form-item label="下推数量">
            <el-input-number
              v-model="pushDownQuantity"
              :min="1"
              :max="pushDownRemainingQuantity"
              :step="1"
              placeholder="请输入数量"
            />
            <span class="ml-sm text-muted">
              / {{ pushDownRemainingQuantity }} 只（剩余）
            </span>
          </el-form-item>
          <el-form-item>
            <el-alert
              type="warning"
              :closable="false"
              show-icon
            >
              <template #title>
                剩余数量将保留在计划中，可稍后继续下推
              </template>
            </el-alert>
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="planAction === 'pushdown'" @click="pushDownDialogVisible = false">取消</el-button>
          <el-button v-permission="'production:plans:pushdown'" type="primary" @click="confirmPushDown" :loading="loading" :disabled="pushDownResultUnknown">
            确认下推
          </el-button>
        </span>
      </template>
        </AppDialog>
    <AppDialog
      v-model="planMaterialSummaryVisible"
      title="多计划物料需求与缺料汇总"
      mode="view"
      width="min(1320px, 94vw)"
      :loading="planMaterialSummaryLoading"
    >
      <div :aria-busy="planMaterialSummaryLoading" class="summary-dialog-body">
        <template v-if="planMaterialSummaryData">
          <el-alert
            v-if="planMaterialSummaryData.skippedPlans?.length"
            type="info"
            :closable="false"
            class="mb-12"
            :title="`已勾选 ${planMaterialSummaryData.summary?.selectedPlanCount || 0} 条计划，其中 ${planMaterialSummaryData.skippedPlans.length} 条（已完成/已取消）已自动跳过：${planMaterialSummaryData.skippedPlans.map(p => p.code || p.id).join('、')}`"
          />
          <div class="summary-kpi-grid">
            <div class="summary-kpi-card">
              <div class="summary-kpi-label">参与核算计划</div>
              <div class="summary-kpi-value">{{ planMaterialSummaryData.summary?.includedPlanCount || 0 }} 条</div>
            </div>
            <div class="summary-kpi-card">
              <div class="summary-kpi-label">物料种类 / 缺料种数</div>
              <div class="summary-kpi-value">
                {{ planMaterialSummaryData.summary?.materialCount || 0 }} 种
                <span v-if="planMaterialSummaryData.summary?.shortageMaterialCount" class="text-danger summary-kpi-sub">
                  (缺料 {{ planMaterialSummaryData.summary.shortageMaterialCount }} 种)
                </span>
              </div>
            </div>
            <div class="summary-kpi-card">
              <div class="summary-kpi-label">物料需求合计</div>
              <div class="summary-kpi-value text-primary">
                {{ formatQuantity(planMaterialSummaryData.summary?.totalRequiredQuantity || 0) }}
              </div>
            </div>
            <div class="summary-kpi-card">
              <div class="summary-kpi-label">合计缺料 / 采购中</div>
              <div
                class="summary-kpi-value"
                :class="(planMaterialSummaryData.summary?.totalShortageQuantity || 0) > 0 ? 'text-danger' : 'text-success'"
              >
                {{ formatQuantity(planMaterialSummaryData.summary?.totalShortageQuantity || 0) }}
                <span class="text-secondary summary-kpi-sub">
                  (采购中 {{ formatQuantity(planMaterialSummaryData.summary?.totalPurchasingQuantity || 0) }})
                </span>
              </div>
            </div>
          </div>

          <div class="summary-filter-bar">
            <el-input
              v-model="summaryMaterialKeyword"
              placeholder="筛选物料编码 / 名称 / 规格"
              clearable
              size="small"
              style="width: 240px"
            />
            <el-switch
              v-model="summaryOnlyShortage"
              active-text="仅看缺料物料"
              size="small"
            />
            <span class="summary-filter-meta">
              当前显示 {{ filteredSummaryMaterials.length }} 种物料 ·
              需求合计 <strong>{{ formatQuantity(filteredSummaryStats.required) }}</strong> ·
              缺料合计 <strong :class="filteredSummaryStats.shortage > 0 ? 'text-danger' : 'text-success'">{{ formatQuantity(filteredSummaryStats.shortage) }}</strong> ·
              采购中合计 <strong>{{ formatQuantity(filteredSummaryStats.purchasing) }}</strong>
            </span>
            <el-button
              v-permission="'purchase:requisitions:create'"
              type="primary"
              size="small"
              style="margin-left: auto"
              :disabled="!filteredSummaryMaterials.length"
              @click="openBatchSummaryPurchaseDialog"
            >
              一键采购申请
            </el-button>
          </div>

          <el-table
            :data="filteredSummaryMaterials"
            border
            class="w-full"
            max-height="420"
            show-summary
            :summary-method="getSummaryTableTotals"
          >
            <el-table-column label="层级" width="72" align="center">
              <template #default="{ row }">
                <el-tag size="small" :type="getLevelTagType(row.level)" :class="getLevelTagClass(row.level)">
                  L{{ row.level || 1 }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="code" label="物料编码" :width="summaryColumnWidths.code" show-overflow-tooltip />
            <el-table-column prop="name" label="物料名称" :min-width="summaryColumnWidths.name" show-overflow-tooltip />
            <el-table-column prop="specification" label="规格型号" :min-width="summaryColumnWidths.specification" show-overflow-tooltip>
              <template #default="{ row }">{{ row.specification || '-' }}</template>
            </el-table-column>
            <el-table-column prop="unit" label="单位" :width="summaryColumnWidths.unit" align="center">
              <template #default="{ row }">{{ row.unit || '-' }}</template>
            </el-table-column>
            <el-table-column prop="requiredQuantity" label="合计" :width="summaryColumnWidths.unit" align="right" show-overflow-tooltip>
              <template #default="{ row }">
                <span class="font-weight-600">{{ formatQuantity(row.requiredQuantity) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="stockQuantity" label="当前" :width="summaryColumnWidths.unit" align="right" show-overflow-tooltip>
              <template #default="{ row }">{{ formatQuantity(row.stockQuantity) }}</template>
            </el-table-column>
            <el-table-column prop="availableQuantity" label="可用" :width="summaryColumnWidths.unit" align="right" show-overflow-tooltip>
              <template #default="{ row }">{{ formatQuantity(row.availableQuantity) }}</template>
            </el-table-column>
            <el-table-column prop="shortageQuantity" label="缺料" :width="summaryColumnWidths.unit" align="right" show-overflow-tooltip>
              <template #default="{ row }">
                <span :class="Number(row.shortageQuantity) > 0 ? 'text-danger font-weight-600' : 'text-success'">
                  {{ formatQuantity(row.shortageQuantity) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="purchasingQuantity" label="采购中" :width="summaryColumnWidths.purchasing" align="right" show-overflow-tooltip>
              <template #default="{ row }">
                <span :class="Number(row.purchasingQuantity) > 0 ? 'text-primary font-weight-600' : 'text-secondary'">
                  {{ formatQuantity(row.purchasingQuantity || 0) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column v-if="authStore.hasPermission('purchase:requisitions:create')" label="采购" width="84" align="center">
              <template #default="{ row }">
                <el-button
                  :type="summaryRequestedMaterials[row.id] ? 'success' : 'primary'"
                  :plain="Boolean(summaryRequestedMaterials[row.id])"
                  size="small"
                  @click="openSummaryPurchaseDialog([row])"
                >
                  {{ summaryRequestedMaterials[row.id] ? '已申请' : '申请' }}
                </el-button>
              </template>
            </el-table-column>
            <el-table-column label="涉及计划明细" :min-width="summaryColumnWidths.planBreakdown" show-overflow-tooltip>
              <template #default="{ row }">{{ formatPlanBreakdown(row) }}</template>
            </el-table-column>
          </el-table>
        </template>
        <EmptyState v-else-if="!planMaterialSummaryLoading" description="暂无可汇总的物料需求" />
      </div>
      <template #footer>
        <el-button @click="planMaterialSummaryVisible = false">关闭</el-button>
      </template>
    </AppDialog>
    <AppDialog
      v-model="summaryPurchaseDialogVisible"
      title="采购申请确认"
      mode="form"
      width="min(1040px, 94vw)"
    >
      <div class="summary-purchase-dialog-body">
        <el-alert
          type="info"
          :closable="false"
          class="mb-12"
          title="申请数量默认按当前汇总「合计」数量带出，可根据实际需求调整后再提交。"
        />
        <el-form :model="summaryPurchaseForm" label-width="88px" class="summary-purchase-form">
          <el-row :gutter="16">
            <el-col :span="8">
              <el-form-item label="需求日期" required>
                <el-date-picker
                  v-model="summaryPurchaseForm.requestDate"
                  type="date"
                  value-format="YYYY-MM-DD"
                  placeholder="选择需求日期"
                  style="width: 100%"
                />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="合同编码">
                <el-input
                  v-model="summaryPurchaseForm.contractCode"
                  placeholder="可选，留空不填"
                  clearable
                />
              </el-form-item>
            </el-col>
            <el-col :span="8">
              <el-form-item label="备注">
                <el-input
                  v-model="summaryPurchaseForm.remarks"
                  placeholder="请输入备注"
                  clearable
                />
              </el-form-item>
            </el-col>
          </el-row>
        </el-form>
        <el-table :data="summaryPurchaseForm.items" border class="w-full" max-height="360">
          <el-table-column prop="materialCode" label="物料编码" width="130" show-overflow-tooltip />
          <el-table-column prop="materialName" label="物料名称" min-width="150" show-overflow-tooltip />
          <el-table-column prop="specification" label="规格型号" min-width="140" show-overflow-tooltip>
            <template #default="{ row }">{{ row.specification || '-' }}</template>
          </el-table-column>
          <el-table-column prop="unit" label="单位" width="70" align="center">
            <template #default="{ row }">{{ row.unit || '-' }}</template>
          </el-table-column>
          <el-table-column prop="requiredQuantity" label="合计" width="90" align="right">
            <template #default="{ row }">{{ formatQuantity(row.requiredQuantity) }}</template>
          </el-table-column>
          <el-table-column prop="shortageQuantity" label="缺料" width="90" align="right">
            <template #default="{ row }">
              <span :class="Number(row.shortageQuantity) > 0 ? 'text-danger' : 'text-success'">
                {{ formatQuantity(row.shortageQuantity) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="purchasingQuantity" label="采购中" width="90" align="right">
            <template #default="{ row }">
              <span :class="Number(row.purchasingQuantity) > 0 ? 'text-primary font-weight-600' : 'text-secondary'">
                {{ formatQuantity(row.purchasingQuantity || 0) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="申请数量" width="150" align="center">
            <template #default="{ row }">
              <el-input-number
                v-model="row.quantity"
                :min="0.01"
                :max="99999999.99"
                :precision="2"
                :step="1"
                size="small"
                style="width: 100%"
              />
            </template>
          </el-table-column>
          <el-table-column v-if="summaryPurchaseForm.items.length > 1" label="操作" width="72" align="center">
            <template #default="{ $index }">
              <el-button type="danger" link size="small" @click="removeSummaryPurchaseItem($index)">
                移除
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="summaryPurchaseSubmitting" @click="summaryPurchaseDialogVisible = false">
            取消
          </el-button>
          <el-button
            type="primary"
            :loading="summaryPurchaseSubmitting"
            :disabled="!summaryPurchaseForm.items.length"
            @click="confirmSummaryPurchaseRequest"
          >
            提交采购申请
          </el-button>
        </span>
      </template>
    </AppDialog>
  </div>
</template>
<style scoped>
.text-danger {
  color: var(--color-danger);
}
.text-success {
  color: var(--color-success);
}
.summary-dialog-body {
  min-height: 220px;
}
.summary-kpi-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 12px;
}
.summary-kpi-card {
  padding: 12px 14px;
  border: 1px solid var(--el-border-color-light, #e4e7ed);
  border-radius: 6px;
  background: var(--el-fill-color-blank, #fff);
}
.summary-kpi-label {
  font-size: 12px;
  color: var(--color-text-secondary, #909399);
  margin-bottom: 4px;
}
.summary-kpi-value {
  font-size: 20px;
  font-weight: 600;
  line-height: 1.3;
}
.summary-kpi-sub {
  font-size: 12px;
  font-weight: 500;
  margin-left: 4px;
}
.summary-filter-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  margin-bottom: 10px;
}
.summary-filter-meta {
  margin-left: auto;
  font-size: 13px;
  color: var(--color-text-secondary, #606266);
}
.mb-12 {
  margin-bottom: 12px;
}
.task-detail {
  padding: 20px;
}
.specs-text {
  display: inline-block;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.text-nowrap {
  white-space: nowrap;
}
.bom-path-text {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-secondary);
}
/* 增强型号规格的显示 */
.el-table .specs-text {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
}
/* 确保工具提示有足够的宽度 */
:deep(.el-tooltip__popper) {
  max-width: 500px;
  word-break: break-word;
}
/* 产品搜索选项样式 */
.no-bom {
  color: var(--color-text-secondary) !important;
}
/* 表格单元格内容不换行，超出省略 */
:deep(.el-table .cell) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 确保表格列宽度限制 */
:deep(.el-table th.el-table__cell),
:deep(.el-table td.el-table__cell) {
  overflow: hidden;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 自定义状态标签颜色 */
/* 生产中 - 深蓝色 */
.status-in-progress {
  --el-tag-bg-color: var(--color-primary) !important;
  --el-tag-border-color: var(--color-primary) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--color-primary) !important;
  border-color: var(--color-primary) !important;
  color: var(--color-on-primary) !important;
}
/* 待检验 - 紫色 */
.status-inspection {
  --inspection-status-color: color-mix(in srgb, var(--color-primary) 60%, var(--color-danger));
  --el-tag-bg-color: var(--inspection-status-color) !important;
  --el-tag-border-color: var(--inspection-status-color) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--inspection-status-color) !important;
  border-color: var(--inspection-status-color) !important;
  color: var(--color-on-primary) !important;
}
</style>
