import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { processSnapshotInstructions } from '@/utils/productProcessRoute'
import { defineAsyncComponent, ref, onMounted, onDeactivated, watch, computed } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import dayjs from 'dayjs'
import { commonApi, productionApi } from '@/api'
import { parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { getProductionStatusText, getProductionStatusColor } from '@/constants/systemConstants'
import { useAuthStore } from '@/stores/auth'
import { buildResourceUrl } from '@/config/app'
import {
  formatQuantity,
  showBusinessWarnings,
  getTaskStatusClass,
  getTaskStatusText,
  getCountdown,
  getCountdownClass,
  extractInstructionDocs,
  processStartableTaskStatuses,
  getProgressStatus,
} from './productionProcessHelpers'
import { useProductionProcessMaterials } from './useProductionProcessMaterials'

export function useProductionProcess() {
  const authStore = useAuthStore()

  const BATCH_MATERIAL_QUERY_LIMIT = 100

  const {
    applyPartsVisible,
    submittingApply,
    applyPartsFormRef,
    applyPartsLoading,
    applyPartsForm,
    supplementReasonOptions,
    bomList,
    materialOptions,
    applyPartsRules,
    isDefectiveReason,
    returnLocationOptions,
    handleApplyParts,
    fetchSupplementReasons,
    handleBomSelect,
    materialLoading,
    searchMaterials,
    handleMaterialChange,
    submitApplyParts,
    applyExchangeVisible,
    submittingExchange,
    applyExchangeLoading,
    applyExchangeFormRef,
    applyExchangeForm,
    applyExchangeRules,
    handleApplyExchange,
    handleExchangeFromMaterialChange,
    handleExchangeToMaterialChange,
    submitApplyExchange,
    returnMaterialVisible,
    returnMaterialLoading,
    submittingReturn,
    returnItems,
    returnBomList,
    returnMaterialFormRef,
    returnMaterialForm,
    handleReturnMaterial,
    submitReturnMaterial,
    warehouseList,
  } = useProductionProcessMaterials({
    authStore,
    BATCH_MATERIAL_QUERY_LIMIT,
  })

  const getStatusType = (status) => getProductionStatusColor(status)

  const getStatusText = (status) => getProductionStatusText(status)

  const router = useRouter()

  const canStartTask = row => ['material_issued', 'material_partial_issued'].includes(row.status)

  const batchActions = [{
    key: 'start', label: '开始', type: 'success', permission: 'production:tasks:update',
    canRun: canStartTask,
    skipReason: () => '仅已发料或部分发料且未开始的任务可以开始',
    execute: row => productionApi.updateProductionTaskStatus(row.id, { status: 'in_progress' }),
    successMessage: response => {
      const warnings = (response?.data ?? response)?.warnings
      return `任务已开始${Array.isArray(warnings) && warnings.length ? `；${warnings.join('；')}` : ''}`
    }
  }]

  const VueOfficeDocx = defineAsyncComponent(() => import('@vue-office/docx/lib/v3/index.js'))

  const VueOfficeExcel = defineAsyncComponent(() => import('@vue-office/excel/lib/v3/index.js'))

  const loading = ref(false)

  const taskList = ref([])

  const processTableRef = ref(null)

  const processDetailsVisible = ref(false)

  const processDetailTaskId = ref(null)

  const currentProcessTask = computed(() => processDetailTaskId.value == null ? null
    : taskList.value.find(task => String(task.id) === String(processDetailTaskId.value)) || null)

  const closeProcessDetails = () => {
    processDetailsVisible.value = false
    processDetailTaskId.value = null
  }

  const openProcessDetails = (row) => {
    if (loading.value || !row || !taskList.value.some(task => String(task.id) === String(row.id))) return
    processDetailTaskId.value = row.id
    processDetailsVisible.value = true
  }

  watch(processDetailsVisible, open => { if (!open) processDetailTaskId.value = null }, { flush: 'sync' })

  watch(currentProcessTask, task => { if (!task) closeProcessDetails() }, { flush: 'sync' })

  watch(() => authStore.user?.id, closeProcessDetails, { flush: 'sync' })

  onDeactivated(closeProcessDetails)

  const currentPage = ref(1)

  const pageSize = ref(getThemeDefaultPageSize(10))

  const total = ref(0)

  const searchForm = ref({
    keyword: '',  // 合并的搜索关键词（任务编号/产品名称/产品编码）
    manager: '',
    dateRange: []  // 时间范围
  })

  const managers = ref([])

  const taskStats = ref({
    total: 0,
    pending: 0,
    preparing: 0,
    materialIssued: 0,
    inProgress: 0,
    completed: 0,
    cancelled: 0
  })

  const modalVisible = ref(false)

  const formRef = ref()

  const formData = ref({
    id: '',
    processName: '',
    status: '',
    progress: 0,
    taskStatus: '',
    actualStartTime: null,
    actualEndTime: null,
    remarks: ''
  })

  const rules = {
    status: [{ required: true, message: '请选择状态', trigger: 'change' }],
    progress: [{ required: true, message: '请设置进度', trigger: 'change' }],
    actualStartTime: [{ required: true, message: '请选择实际开始时间', trigger: 'change' }]
  }

  const completionDialogVisible = ref(false)

  const submittingCompletion = ref(false)

  const completionForm = ref({
    taskId: null,
    taskCode: '',
    productName: '',
    totalQuantity: 0,
    completedQuantity: 0,
    quantity: 0,
    remark: ''
  })

  const remainingQuantity = computed(() => (
    Number(completionForm.value.totalQuantity || 0) - Number(completionForm.value.completedQuantity || 0)
  ))

  onMounted(() => {
      fetchSupplementReasons()
  })

  const fetchTaskList = async () => {
    try {
      loading.value = true

      // 查询参数，只获取已发料、进行中和已完成的任务
      const params = {
        page: currentPage.value,
        pageSize: pageSize.value,
        keyword: searchForm.value.keyword,  // 合并搜索关键词
        manager: searchForm.value.manager,
        // 只显示已发料及之后状态的任务（这些任务才有生产过程）
        // 使用数据库实际的状态值（下划线命名）
        statusList: 'material_issued,material_partial_issued,in_progress,inspection,warehousing,completed'
      }

      // 添加时间范围参数
      if (searchForm.value.dateRange && searchForm.value.dateRange.length === 2) {
        params.startDate = searchForm.value.dateRange[0]
        params.endDate = searchForm.value.dateRange[1]
      }

      const response = await productionApi.getProductionTasks(params)

      // 使用统一解析器处理数据
      const tasks = parseListData(response, { enableLog: false })

      // 确保每个任务都有processes数组
      taskList.value = tasks.map(task => ({
        ...task,
        processes: task.processes || []
      }))

      total.value = response.data?.total || tasks.length

      // 统计字段遵循 API 的 camelCase，任务状态值仍使用下划线枚举
      taskStats.value = response.data.statistics || {
        total: 0,
        pending: 0,
        preparing: 0,
        materialIssued: 0,
        inProgress: 0,
        completed: 0,
        cancelled: 0
      }
    } catch (error) {
      console.error('获取生产任务列表失败:', error)
      ElMessage.error('获取生产任务列表失败')
    } finally {
      loading.value = false
    }
  }

  const getTaskStatusType = getStatusType

  const fetchManagers = async () => {
    try {
      const response = await productionApi.getTaskManagers()
      // 拦截器已解包，response.data 就是业务数据
      managers.value = response.data || []
    } catch (error) {
      console.error('获取负责人列表失败:', error)
      managers.value = []
    }
  }

  const handleManagerChange = () => {
    currentPage.value = 1
    fetchTaskList()
  }

  const handleSearch = () => {
    currentPage.value = 1
    fetchTaskList()
  }

  const handleRefresh = () => {
    searchForm.value.keyword = ''
    searchForm.value.manager = ''
    searchForm.value.dateRange = []
    currentPage.value = 1
    fetchTaskList()
  }

  const handleSizeChange = (val) => {
    pageSize.value = val
    fetchTaskList()
  }

  const handleCurrentChange = (val) => {
    currentPage.value = val
    fetchTaskList()
  }

  const showUpdateModal = (record, task) => {
    formData.value = {
      id: record.id,
      processName: record.processName,
      status: record.status,
      progress: record.progress,
      taskStatus: task?.status || '',
      actualStartTime: record.actualStartTime ? dayjs(record.actualStartTime).toDate() : null,
      actualEndTime: record.actualEndTime ? dayjs(record.actualEndTime).toDate() : null,
      remarks: ''
    }
    modalVisible.value = true
  }

  const instructionDocsVisible = ref(false)

  const instructionDocsLoading = ref(false)

  const instructionSession = useDialogLoadSession(instructionDocsVisible, instructionDocsLoading)

  const currentInstructionDocs = ref([])

  const currentProcessName = ref('')

  const currentSopContent = ref('')

  const allProcessInstructionDocs = ref([])

  const allInstructionDocsVisible = ref(false)

  const allInstructionDocsLoading = ref(false)

  const allInstructionSession = useDialogLoadSession(allInstructionDocsVisible, allInstructionDocsLoading)

  const fetchProcessTemplateProcesses = async (task) => {
    const response = await productionApi.getProductionProcesses({ taskId: task.id, pageSize: 100 })
    return parseListData(response, { enableLog: false })
  }

  const viewInstructionDocs = async (process) => {
    const session = instructionSession.begin()
    if (!session) return
    try {
      const { data } = await productionApi.getProductionProcess(process.id)
      if (!session.isCurrent()) return
      currentProcessName.value = process.processName || ''
      currentInstructionDocs.value = extractInstructionDocs(data)
      currentSopContent.value = processSnapshotInstructions(data).sopContent
    } catch (error) {
      if (session.isCurrent()) {
        instructionDocsVisible.value = false
        ElMessage.error(getApiErrorMessage(error, '读取任务作业要求失败'))
      }
    } finally {
      session.finish()
    }
  }

  const viewTaskInstructionDocs = async (task) => {
    const session = allInstructionSession.begin()
    if (!session) return
    try {
      const processes = await fetchProcessTemplateProcesses(task)
      if (!session.isCurrent()) return

      // 收集所有工序的作业指导书
      const allDocs = []
      processes.forEach(process => {
        const docs = extractInstructionDocs(process)
        docs.forEach(doc => {
          allDocs.push({ processName: process.processName, ...doc })
        })
      })

      if (allDocs.length > 0) {
        allProcessInstructionDocs.value = allDocs
      } else {
        allInstructionDocsVisible.value = false
        ElMessage.info('该任务的工序暂无作业指导书')
      }
    } catch (error) {
      if (!session.isCurrent()) return
      allInstructionDocsVisible.value = false
      console.error('获取作业指导书失败:', error)
      ElMessage.info('该产品暂无作业指导书')
    } finally {
      session.finish()
    }
  }

  const handleQuickStart = async (row, task) => {
    if (!canStartProcess(task)) {
      ElMessage.warning('任务必须先完成发料，才能开始工序')
      return
    }

    try {
      loading.value = true
      const now = dayjs().format('YYYY-MM-DD HH:mm:ss')
      await productionApi.updateProductionProcess(row.id, {
        status: 'in_progress',
        actualStartTime: now,
        progress: 0
      })
      ElMessage.success('工序已开始')
      await fetchTaskList()
    } catch (error) {
      console.error('开始工序失败:', error)
      ElMessage.error(`操作失败：${getApiErrorMessage(error, '请稍后重试')}`)
    } finally {
      loading.value = false
    }
  }

  const handleQuickComplete = async (row, task) => {
    if (!canCompleteProcess(task)) {
      ElMessage.warning('任务必须处于生产中，才能完成工序')
      return
    }

    try {
      loading.value = true
      const now = dayjs().format('YYYY-MM-DD HH:mm:ss')
      const res = await productionApi.updateProductionProcess(row.id, {
        status: 'completed',
        progress: 100,
        actualEndTime: now
      })
      ElMessage.success('工序已完成')
      showBusinessWarnings(res)
      await fetchTaskList()
    } catch (error) {
      console.error('完成工序失败:', error)
      await handleProcessUpdateError(error, '完成工序失败')
    } finally {
      loading.value = false
    }
  }

  const handleProcessUpdateError = async (error, fallback = '操作失败') => {
    const data = error?.response?.data || {}
    const message = getApiErrorMessage(error, fallback)
    const action = data.action
    const code = data.errorCode || data.code

    if (code === 'OPEN_INSPECTIONS' || action?.route) {
      try {
        await ElMessageBox.confirm(message, '无法完成工序', {
          type: 'warning',
          confirmButtonText: action?.buttonText || '去处理检验单',
          cancelButtonText: '关闭',
          distinguishCancelAndClose: true,
        })
        if (action?.route) {
          router.push(action.route)
        }
      } catch {
        // 用户关闭
      }
      return
    }

    ElMessage.error(message)
  }

  const previewVisible = ref(false)

  const previewFileUrl = ref('')

  const previewFileName = ref('')

  const previewFileType = ref('')

  const originalFileUrl = ref('')

  const openInstructionDoc = (doc) => {
    if (doc && doc.url) {
      const fileUrl = buildResourceUrl(doc.url)
      if (!fileUrl) {
        ElMessage.warning('作业指导书地址不可用')
        return
      }

      originalFileUrl.value = fileUrl

      const fileName = doc.name || doc.url
      const ext = fileName.substring(fileName.lastIndexOf('.')).toLowerCase()

      previewFileName.value = doc.name || '作业指导书'
      previewFileType.value = ext
      previewFileUrl.value = fileUrl
      previewVisible.value = true
    }
  }

  const downloadFile = async () => {
    try {
      const fileUrl = originalFileUrl.value || previewFileUrl.value
      if (!fileUrl) return

      const response = await commonApi.downloadResource(fileUrl)

      const blob = new Blob([response.data])
      const url = window.URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = previewFileName.value
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
      window.URL.revokeObjectURL(url)

      ElMessage.success('文件下载成功')
    } catch (error) {
      console.error('文件下载失败:', error)
      ElMessage.error(`文件下载失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  }

  const handleDocRendered = () => {
    // 文档渲染成功
  }

  const handleDocError = () => {
    ElMessage.error('文档加载失败，请尝试下载到本地查看')
  }

  const hasInstructionDocs = (task) => {
    return !!(task.productId)
  }

  const canStartProcess = (task) => processStartableTaskStatuses.has(task?.status)

  const canCompleteProcess = (task) => task?.status === 'in_progress'

  const handleModalOk = async () => {
    try {
      await formRef.value.validate()

      // 检查状态和进度是否匹配
      if (formData.value.status === 'completed' && formData.value.progress !== 100) {
        ElMessage.warning('已完成状态下进度必须为100%')
        return
      }

      if (formData.value.status === 'pending' && formData.value.progress > 0) {
        ElMessage.warning('未开始状态下进度必须为0%')
        return
      }

      if (formData.value.status === 'in_progress' && !processStartableTaskStatuses.has(formData.value.taskStatus)) {
        ElMessage.warning('任务必须先完成发料，才能开始工序')
        return
      }

      if (formData.value.status === 'completed' && formData.value.taskStatus !== 'in_progress') {
        ElMessage.warning('任务必须处于生产中，才能完成工序')
        return
      }

      // 如果状态是已完成，但是没有设置实际结束时间，则使用当前时间
      if (formData.value.status === 'completed' && !formData.value.actualEndTime) {
        formData.value.actualEndTime = new Date()
      }

      const data = {
        status: formData.value.status,
        progress: formData.value.progress,
        actualStartTime: formData.value.actualStartTime ? dayjs(formData.value.actualStartTime).format('YYYY-MM-DD HH:mm:ss') : null,
        actualEndTime: formData.value.actualEndTime ? dayjs(formData.value.actualEndTime).format('YYYY-MM-DD HH:mm:ss') : null,
        remarks: formData.value.remarks
      }

      const res = await productionApi.updateProductionProcess(formData.value.id, data)
      ElMessage.success('进度更新成功')
      modalVisible.value = false
      showBusinessWarnings(res)
      fetchTaskList()
    } catch (error) {
      console.error('更新进度失败:', error)
      await handleProcessUpdateError(error, '更新进度失败')
    }
  }

  watch(() => formData.value.progress, (newValue) => {
    if (newValue === 0) {
      formData.value.status = 'pending'
    } else if (newValue === 100) {
      formData.value.status = 'completed'
    } else {
      formData.value.status = 'in_progress'
    }
  })

  const handleStartTask = async (row) => {
    try {
      loading.value = true
      await productionApi.updateProductionTaskStatus(row.id, { status: 'in_progress' })
      ElMessage.success('任务已开始')
      fetchTaskList()
    } catch (error) {
      console.error('开始任务失败:', error)
      ElMessage.error(`开始任务失败：${getApiErrorMessage(error, '请稍后重试')}`)
    } finally {
      loading.value = false
    }
  }

  const handleCompleteTask = (row) => {
    // 校验：必须完成所有工序才能完工
    if (row.processes && row.processes.length > 0) {
      // 检查是否有未完成的工序 (状态不是 completed 且不是 cancelled)
      const uncompletedProcesses = row.processes.filter(p => p.status !== 'completed' && p.status !== 'cancelled')

      if (uncompletedProcesses.length > 0) {
        ElMessage.warning(`存在 ${uncompletedProcesses.length} 个未完成的工序，请先完成所有工序后再进行任务完工。`)
        return
      }
    }

    // 初始化完工表单数据
    completionForm.value = {
      taskId: row.id,
      taskCode: row.code,
      productName: row.productName,
      totalQuantity: Number(row.quantity) || 0,
      completedQuantity: Number(row.completedQuantity) || 0,
      quantity: (Number(row.quantity) || 0) - (Number(row.completedQuantity) || 0), // 默认填入剩余数量
      remark: ''
    }
    completionDialogVisible.value = true
  }

  const submitCompletion = async () => {
    if (completionForm.value.quantity <= 0) {
      ElMessage.warning('请输入有效的完工数量')
      return
    }

    if (completionForm.value.quantity > remainingQuantity.value) {
      ElMessage.warning('完工数量不能超过剩余数量')
      return
    }

    submittingCompletion.value = true

    try {
      // 调用后端完工API，传入本次完工数量
      const res = await productionApi.completeTask(completionForm.value.taskId, {
        quantity: completionForm.value.quantity,
        remark: completionForm.value.remark
      })

      const newCompleted = completionForm.value.completedQuantity + completionForm.value.quantity
      const isFullComplete = newCompleted >= completionForm.value.totalQuantity

      if (isFullComplete) {
        ElMessage.success('全部完工！任务已进入待检验状态')
      } else {
        ElMessage.success(`本次完工 ${completionForm.value.quantity} 件，累计完工 ${newCompleted} 件`)
      }

      showBusinessWarnings(res)

      completionDialogVisible.value = false
      fetchTaskList()
    } catch (error) {
      console.error('完工失败:', error)
      ElMessage.error(`完工失败：${getApiErrorMessage(error, '请稍后重试')}`)
    } finally {
      submittingCompletion.value = false
    }
  }

  const canRequestMaterial = (row) =>
    ['material_issued', 'material_partial_issued', 'in_progress'].includes(row.status)

  const canReturnMaterial = (row) => {
    // 待检验、入库中、已完成状态的任务均可退料
    return ['inspection', 'warehousing', 'completed'].includes(row.status)
  }

  const returnBomTableRef = ref()

  const returnMaterialRules = {}

  const handleReturnSelectionChange = (selection) => {
    returnItems.value = selection
  }

  onMounted(() => {
    // 加载数据
    fetchTaskList()

    // 获取负责人列表
    fetchManagers()
  })

  return {
    getStatusType,
    getStatusText,
    router,
    canStartTask,
    batchActions,
    VueOfficeDocx,
    VueOfficeExcel,
    loading,
    taskList,
    processTableRef,
    processDetailsVisible,
    currentProcessTask,
    openProcessDetails,
    currentPage,
    pageSize,
    total,
    searchForm,
    managers,
    taskStats,
    modalVisible,
    formRef,
    formData,
    rules,
    completionDialogVisible,
    submittingCompletion,
    completionForm,
    remainingQuantity,
    fetchTaskList,
    getTaskStatusType,
    handleManagerChange,
    handleSearch,
    handleRefresh,
    handleSizeChange,
    handleCurrentChange,
    showUpdateModal,
    instructionDocsVisible,
    instructionDocsLoading,
    currentInstructionDocs,
    currentProcessName,
    currentSopContent,
    allProcessInstructionDocs,
    allInstructionDocsVisible,
    allInstructionDocsLoading,
    viewInstructionDocs,
    viewTaskInstructionDocs,
    handleQuickStart,
    handleQuickComplete,
    previewVisible,
    previewFileUrl,
    previewFileName,
    previewFileType,
    openInstructionDoc,
    downloadFile,
    handleDocRendered,
    handleDocError,
    hasInstructionDocs,
    canStartProcess,
    canCompleteProcess,
    handleModalOk,
    handleStartTask,
    handleCompleteTask,
    submitCompletion,
    canRequestMaterial,
    canReturnMaterial,
    returnBomTableRef,
    returnMaterialRules,
    handleReturnSelectionChange,
    formatQuantity,
    getTaskStatusClass,
    getTaskStatusText,
    getCountdown,
    getCountdownClass,
    getProgressStatus,
    applyPartsVisible,
    submittingApply,
    applyPartsFormRef,
    applyPartsLoading,
    applyPartsForm,
    supplementReasonOptions,
    bomList,
    materialOptions,
    applyPartsRules,
    isDefectiveReason,
    returnLocationOptions,
    handleApplyParts,
    handleBomSelect,
    materialLoading,
    searchMaterials,
    handleMaterialChange,
    submitApplyParts,
    applyExchangeVisible,
    submittingExchange,
    applyExchangeLoading,
    applyExchangeFormRef,
    applyExchangeForm,
    applyExchangeRules,
    handleApplyExchange,
    handleExchangeFromMaterialChange,
    handleExchangeToMaterialChange,
    submitApplyExchange,
    returnMaterialVisible,
    returnMaterialLoading,
    submittingReturn,
    returnItems,
    returnBomList,
    returnMaterialFormRef,
    returnMaterialForm,
    handleReturnMaterial,
    submitReturnMaterial,
    warehouseList,
  }
}
