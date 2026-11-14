import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { ref, reactive, toRef, onMounted, onBeforeUnmount, onActivated, onDeactivated, watch, computed } from 'vue'
import { formatQuantityNumber } from '@/utils/helpers/quantity'
import { formatOutboundQuantity } from '@/utils/inventory/outboundQuantity'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { handleTableRowView } from '@/utils/tableRowView'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { useTableColumnWidths } from '@/composables/useTableColumnWidths'
import { Search as SearchIcon, Plus, Printer, Select as SelectIcon, Close, Edit, Delete, RefreshRight, Check, Finished, RefreshLeft } from '@element-plus/icons-vue'
import { inventoryApi, systemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { parseListData, parsePaginatedData, parseResponseData } from '@/utils/responseParser'
import { formatDate } from '@/utils/helpers/dateUtils'
import { useDictionaryStore } from '@/stores/dictionary'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { loadLocationOptions } from '@/utils/optionLoaders'
import { formatUnit, getTooltipContent, getStatusType, getStatusText, getOutboundStatusDisplay, getOutboundTypeText, getOutboundTypeTag, getCountdownText, getCountdownType, _buildExpandedItems } from './outboundHelpers'
import { useInventoryOutboundForm } from './useInventoryOutboundForm'
import { useInventoryOutboundPrint } from './useInventoryOutboundPrint'

export function useInventoryOutbound() {
  const sessionState = { viewRequestSequence: 0, detailLoadedForSession: false, editRequestSequence: 0, pageActive: true }
  
  const authStore = useAuthStore()
  
  const dictionaryStore = useDictionaryStore()
  
  const pageRequests = usePageRequestScope({
        onResume: () => initializePage(),
        onLeave: () => { loading.value = false }
      })
  
  const outboundList = ref([])
  
  const {
        previousItem: previousViewOutbound,
        nextItem: nextViewOutbound,
        hasPrevious: hasPreviousViewOutbound,
        hasNext: hasNextViewOutbound,
        setCurrentItem: setCurrentViewOutbound
      } = useListDetailNavigation(outboundList)
  
  const loading = ref(false)
  
  const currentPage = ref(1)
  
  const pageSize = ref(getThemeDefaultPageSize(10))
  
  const total = ref(0)
  
  const searchForm = reactive({ materialName: '', outboundNo: '', locationId: '', status: '', productionGroupId: '', dateRange: [] })
  
  const searchKeyword = toRef(searchForm, 'materialName')
  
  const statusFilter = toRef(searchForm, 'status')
  
  const productionGroupFilter = toRef(searchForm, 'productionGroupId')
  
  const dateRange = toRef(searchForm, 'dateRange')
  
  const locations = ref([])
  
  const productionGroupList = ref([])
  
  const tableHeight = ref('500px')
  
  const cancellingOutboundId = ref(null)
  
  const updatingOutboundId = ref(null)
  
  const deletingOutboundId = ref(null)
  
  const statusOptions = computed(() => {
        const configured = dictionaryStore.getOptions('inbound_outbound_status')
        if (configured.length > 0) {
          const values = new Set(configured.map((item) => item.value))
          return [
            ...configured,
            ...(values.has('reversed') ? [] : [{ value: 'reversed', label: '已冲销' }]),
          ]
        }
        return [
          { value: 'draft', label: '草稿' },
          { value: 'confirmed', label: '已确认' },
          { value: 'partial_completed', label: '部分完成' },
          { value: 'completed', label: '已完成' },
          { value: 'reversed', label: '已冲销' },
          { value: 'cancelled', label: '已取消' },
        ]
      })
  
  const outboundTableRef = ref(null)
  
  const outboundColumnWidths = useTableColumnWidths(outboundTableRef, {
        status: undefined, type: undefined, operations: 420,
      })
  
  const selectedOutbounds = ref([])
  
  const dialogVisible = ref(false)
  
  const dialogType = ref('add')
  
  const submitting = ref(false)
  
  const viewDialogVisible = ref(false)
  
  const viewLoading = ref(false)
  
  const editLoading = ref(false)
  
  const currentOutbound = reactive({
        outboundNo: '',
        outboundDate: '',
        status: '',
        operator: '',
        operatorName: '',
        productionTaskCode: '',
        productionTaskProductName: '',
        productionPlanCode: '',
        productionPlanName: '',
        remarks: '',
        items: []
      })
  
  const printDialogVisible = ref(false)
  
  const printLoading = ref(false)
  
  const outboundStats = reactive({
        total: 0,
        draftCount: 0,
        confirmedCount: 0,
        partialCompletedCount: 0,
        completedCount: 0,
        reversedCount: 0,
        cancelledCount: 0
      })
  
  const inventoryApprovalPanelRef = ref(null)
  const resubmittingOutbound = ref(false)
  const callbacks = {}
  
  const {
    outboundFormRef,
    materialDialogVisible,
    materialSearchKeyword,
    materialList,
    loadingMaterials,
    productionPlanOptions,
    selectedPlan,
    outboundForm,
    outboundRules,
    searchMaterialsInDialog,
    handleSelectMaterial,
    handleAdd,
    handleEdit,
    handleSupplementIssue,
    canResubmitOutbound,
    handleResubmitOutbound,
    setMaterialSelectRef,
    setQuantityInputRef,
    handleAddItem,
    fetchMaterialSuggestions,
    handleMaterialSelectAutocomplete,
    handleMaterialEnter,
    handleMaterialClear,
    handleQuantityEnter,
    validateOutboundQuantity,
    handleRemoveItem,
    handleSubmit,
    handleProductionPlanChange,
    expandedTableData,
    hasSubstitutionItems,
    substitutionItems,
  } = useInventoryOutboundForm({
    authStore,
    pageRequests,
    sessionState,
    currentOutbound,
    dialogVisible,
    dialogType,
    submitting,
    editLoading,
    viewDialogVisible,
    viewLoading,
    resubmittingOutbound,
    callbacks,
  })

  const {
    printContent,
    printData,
    handlePrint,
    printOutbound,
    handlePrintDetail,
    printExpandedTableData,
    handleBatchPrint,
  } = useInventoryOutboundPrint({
  
    authStore,
  
    currentOutbound,
  
    printDialogVisible,
  
    printLoading,
  
    selectedOutbounds,

    callbacks,

  })
  
  const handleSearch = () => {
        currentPage.value = 1
        fetchOutboundList()
      }
  
  const handleResetSearch = () => {
        Object.assign(searchForm, { materialName: '', outboundNo: '', locationId: '', status: '', productionGroupId: '', dateRange: [] })
        currentPage.value = 1
        fetchOutboundList()
      }
  
  const handleSizeChange = (val) => {
        pageSize.value = val
        currentPage.value = 1
        fetchOutboundList()
      }
  
  const handleCurrentChange = (val) => {
        currentPage.value = val
        fetchOutboundList()
      }
  
  const fetchOutboundList = async () => {
        const isCurrent = pageRequests.start('list')
        if (!isCurrent()) return
        clearSelection()
        loading.value = true
        try {
          const params = {
            page: currentPage.value,
            limit: pageSize.value,
            materialName: searchForm.materialName,
            outboundNo: searchForm.outboundNo,
            locationId: searchForm.locationId,
            status: statusFilter.value,
            statusMode: 'business',
            productionGroupId: productionGroupFilter.value
          }
  
          // 添加时间范围参数
          if (dateRange.value && dateRange.value.length === 2) {
            params.startDate = dateRange.value[0]
            params.endDate = dateRange.value[1]
          }
  
          const res = await inventoryApi.getOutboundList(params)
          if (!isCurrent()) return
  
          // 使用统一解析器处理分页数据
          const { list, total: totalCount, statistics } = parsePaginatedData(res, { enableLog: false })
  
          outboundList.value = list
          total.value = totalCount
  
          // 更新统计数据
          updateStats(statistics)
        } catch (error) {
          if (!isCurrent()) return
          console.error('获取出库单列表失败:', error)
          ElMessage.error('获取出库单列表失败')
          // 确保出错时也有默认值
          outboundList.value = []
          total.value = 0
        } finally {
          if (isCurrent()) loading.value = false
        }
      }
  
  const clearOutboundDetail = () => {
        Object.keys(currentOutbound).forEach(key => { delete currentOutbound[key] })
        currentOutbound.items = []
      }
  
  const handleView = async (row) => {
        const id = row.id
        if (!id) return
        const request = ++sessionState.viewRequestSequence
        const keepDetail = sessionState.detailLoadedForSession
        viewDialogVisible.value = true
        viewLoading.value = true
        try {
          const res = await inventoryApi.getOutbound(id)
          if (request !== sessionState.viewRequestSequence || !viewDialogVisible.value) return
          const outboundData = parseResponseData(res, {})
          clearOutboundDetail()
          Object.assign(currentOutbound, outboundData, { items: outboundData.items || [] })
          setCurrentViewOutbound({ id })
          sessionState.detailLoadedForSession = true
          const listRow = outboundList.value.find(item => String(item.id) === String(id))
          if (listRow) {
            Object.assign(listRow, outboundData)
            outboundTableRef.value?.setCurrentRow?.(listRow)
          }
        } catch (error) {
          if (request !== sessionState.viewRequestSequence || !viewDialogVisible.value) return
          console.error('获取出库单详情失败:', error)
          ElMessage.error(getApiErrorMessage(error, '获取出库单详情失败'))
          if (!keepDetail) viewDialogVisible.value = false
        } finally {
          if (request === sessionState.viewRequestSequence) viewLoading.value = false
        }
      }
  
  watch(viewDialogVisible, visible => {
        if (!visible) { sessionState.detailLoadedForSession = false; sessionState.viewRequestSequence += 1; viewLoading.value = false }
      }, { flush: 'sync' })
  
  watch(dialogVisible, visible => { if (!visible) { sessionState.editRequestSequence += 1; editLoading.value = false } }, { flush: 'sync' })
  
  const invalidateDetails = () => { sessionState.viewRequestSequence += 1; sessionState.editRequestSequence += 1; viewLoading.value = false; editLoading.value = false; clearOutboundDetail() }
  
  onBeforeUnmount(() => { clearSelection(); sessionState.pageActive = false; invalidateDetails() })
  
  onActivated(() => { sessionState.pageActive = true })
  
  onDeactivated(() => {
        clearSelection()
        sessionState.pageActive = false
        invalidateDetails()
        viewDialogVisible.value = false
        dialogVisible.value = false
      })
  
  const handleViewPrevious = () => {
        if (!outboundDetailBusy.value && previousViewOutbound.value) handleView(previousViewOutbound.value)
      }
  
  const handleViewNext = () => {
        if (!outboundDetailBusy.value && nextViewOutbound.value) handleView(nextViewOutbound.value)
      }
  
  const outboundViewNavigation = computed(() => ({
        hasPrevious: hasPreviousViewOutbound.value,
        hasNext: hasNextViewOutbound.value,
        loading: outboundDetailBusy.value,
        previous: handleViewPrevious,
        next: handleViewNext
      }))
  
  const batchActions = [
        { key: 'delete', label: '删除', type: 'danger', permission: 'inventory:outbound:delete',
          canRun: row => row.status === 'draft', executeBatch: rows => inventoryApi.batchDeleteOutbound(rows.map(row => row.id)) },
        { key: 'confirm', label: '确认', type: 'success', permission: 'inventory:outbound:update',
          canRun: row => row.status === 'draft', execute: row => inventoryApi.updateOutboundStatus(row.id, 'confirmed') },
        { key: 'complete', label: '完成出库', type: 'primary', permission: 'inventory:outbound:update',
          canRun: row => row.status === 'confirmed', description: '系统逐单校验库存并提交出库，最终可出数量由后端库存事务决定。',
          execute: row => inventoryApi.updateOutboundStatus(row.id, 'completed') },
        { key: 'cancel', label: '取消', type: 'warning', permission: 'inventory:outbound:cancel',
          visible: () => authStore.hasPermission('inventory:outbound:update'),
          canRun: row => ['draft', 'confirmed'].includes(row.status),
          execute: row => inventoryApi.updateOutboundStatus(row.id, 'cancelled') },
        { key: 'resubmit', label: '重新提交审核', type: 'warning', permission: 'inventory:outbound:update',
          canRun: row => ['completed', 'partial_completed'].includes(row.status) && row.financeStatus === 'rejected',
          execute: row => inventoryApi.updateOutboundStatus(row.id, 'completed') },
        { key: 'revoke', label: '撤销出库', type: 'danger', permission: 'inventory:outbound:cancel',
          canRun: row => ['completed', 'partial_completed'].includes(row.status),
          description: '已财务审核的单据提交反审核申请；尚未财务审核的单据直接冲回库存。需要强制撤销的记录将列为失败，须在详情中核对生产消耗后办理。',
          execute: row => inventoryApi.cancelOutbound(row.id, { force: false }),
          successMessage: response => parseResponseData(response, {}).directCancelled ? '出库已撤销，库存已冲回' : '撤销申请已提交，等待财务审核' }
      ]
  
  const handleDelete = async (row) => {
        const id = row.id
        if (!id || deletingOutboundId.value !== null || !authStore.hasPermission('inventory:outbound:delete') || row.status !== 'draft') return
        deletingOutboundId.value = id
        try {
          await inventoryApi.deleteOutbound(id)
          ElMessage.success('删除成功')
          if (currentOutbound.id === id) viewDialogVisible.value = false
          await fetchOutboundList()
        } catch (error) {
          console.error('删除出库单失败:', error)
          ElMessage.error(getApiErrorMessage(error, '删除出库单失败'))
        } finally {
          deletingOutboundId.value = null
        }
      }
  
  const handleUpdateStatus = async (row, newStatus) => {
        const id = row.id
        const permission = newStatus === 'cancelled' ? 'inventory:outbound:cancel' : 'inventory:outbound:update'
        const transitions = { confirmed: ['draft'], completed: ['confirmed'], cancelled: ['draft', 'confirmed'] }
        if (!id || updatingOutboundId.value !== null || !authStore.hasPermission(permission) || !transitions[newStatus]?.includes(row.status)) return
        updatingOutboundId.value = id
        const statusText = {
          'confirmed': '确认',
          'completed': '完成',
          'cancelled': '取消'
        }
  
        try {
          // 库存预检用于提示，最终可用量由后端事务校验。
          if (newStatus === 'completed') {
            let detail
            try {
              const detailRes = await inventoryApi.getOutbound(id)
              detail = parseResponseData(detailRes, {})
            } catch {
              detail = { items: [] }
            }
            const items = detail.items || []
            const insufficientList = []
  
            for (const item of items) {
              const stockQty = parseFloat(item.stockQuantity || 0)
              const outQty = parseFloat(item.quantity || 0)
              if (outQty > stockQty) {
                insufficientList.push(
                  `${item.materialCode || '?'} (${item.materialName || '未知'}): 需出库 ${outQty}, 库存 ${stockQty}`
                )
              }
            }
  
            if (insufficientList.length > 0) {
              await ElMessageBox.confirm(
                `以下物料库存不足：\n${insufficientList.join('\n')}\n\n后端将尝试FIFO分批出库，是否继续？`,
                '库存预检警告',
                { confirmButtonText: '继续完成', cancelButtonText: '取消', type: 'warning' }
              )
            }
          }
          await inventoryApi.updateOutboundStatus(id, newStatus)
          ElMessage.success(`${statusText[newStatus]}成功`)
          await fetchOutboundList()
          if (viewDialogVisible.value && currentOutbound.id === id) {
            await handleView({ id })
          }
        } catch (error) {
          if (error === 'cancel' || error === 'close') return
          console.error('更新出库单状态失败:', error)
          ElMessage.error(getApiErrorMessage(error, '更新出库单状态失败'))
        } finally {
          updatingOutboundId.value = null
        }
      }
  
  const outboundDetailBusy = computed(() => viewLoading.value || loading.value ||
        editLoading.value || dialogVisible.value || submitting.value || printLoading.value ||
        printDialogVisible.value || resubmittingOutbound.value || updatingOutboundId.value !== null ||
        deletingOutboundId.value !== null || cancellingOutboundId.value !== null)
  
  const handleApprovalChanged = async () => {
        const id = currentOutbound.id
        await fetchOutboundList()
        if (viewDialogVisible.value && currentOutbound.id === id && id) {
          await handleView({ id })
        }
      }
  
  const handleCancelOutbound = async (row, force = false) => {
        if (!row.id || cancellingOutboundId.value !== null || !sessionState.pageActive || !authStore.hasPermission('inventory:outbound:cancel') || !['completed', 'partial_completed'].includes(row.status)) return
        const target = { id: row.id, outboundNo: row.outboundNo, financeStatus: row.financeStatus }
        const fromDetail = row === currentOutbound
        const context = sessionState.viewRequestSequence
        const isCurrent = () => sessionState.pageActive && authStore.hasPermission('inventory:outbound:cancel') &&
          (!fromDetail || (viewDialogVisible.value && currentOutbound.id === target.id && sessionState.viewRequestSequence === context))
        const isApproved = target.financeStatus === 'approved'
        const confirmMsg = force
          ? `出库单 ${target.outboundNo} 关联的生产任务正在进行中，部分物料可能已被消耗。确定要提交强制撤销申请吗？`
          : isApproved
            ? `出库单 ${target.outboundNo} 已完成财务审核入账。撤销将提交反审核申请，待财务审核通过后冲回库存并将原单标记为已冲销。确定继续吗？`
            : `出库单 ${target.outboundNo} 尚未完成财务审核。撤销将直接冲回实物库存并将单据标记为已冲销。确定要撤销吗？`
  
        cancellingOutboundId.value = target.id
        try {
          await ElMessageBox.confirm(confirmMsg, force ? '强制撤销确认' : '撤销出库确认', {
            confirmButtonText: force ? '申请强制撤销' : isApproved ? '提交反审核申请' : '确认撤销出库',
            cancelButtonText: '取消',
            type: force ? 'error' : 'warning',
            dangerouslyUseHTMLString: false
          })
          if (!isCurrent()) return
          let response
          try {
            response = await inventoryApi.cancelOutbound(target.id, { force })
          } catch (error) {
            const data = error.response?.data
            if (force || data?.code !== 'NEED_CONFIRM' || !(data?.details?.needConfirm || data?.data?.needConfirm)) throw error
            if (!isCurrent()) return
            await ElMessageBox.confirm(
              `${getApiErrorMessage(error, '撤销需要确认')}\n\n确定要提交强制撤销申请吗？财务审核前请核实已消耗物料和生产进度。`,
              '需要确认', { confirmButtonText: '申请强制撤销', cancelButtonText: '取消', type: 'error' }
            )
            if (!isCurrent()) return
            response = await inventoryApi.cancelOutbound(target.id, { force: true })
          }
          const direct = parseResponseData(response, {}).directCancelled
          ElMessage.success(direct ? '出库单已成功撤销，实物库存已直接冲回' : '撤销申请已提交，待财务审核通过后冲销库存')
          await fetchOutboundList()
          if (viewDialogVisible.value && currentOutbound.id === target.id) await handleView({ id: target.id })
        } catch (error) {
          if (error === 'cancel' || error === 'close') return
          console.error('撤销失败:', error)
          ElMessage.error(getApiErrorMessage(error, '撤销失败'))
        } finally {
          cancellingOutboundId.value = null
        }
      }
  
  const updateStats = (statistics = null) => {
        if (statistics) {
          outboundStats.total = statistics.total || 0
          outboundStats.draftCount = statistics.draftCount || 0
          outboundStats.confirmedCount = statistics.confirmedCount || 0
          outboundStats.partialCompletedCount = statistics.partialCompletedCount || 0
          outboundStats.completedCount = statistics.completedCount || 0
          outboundStats.reversedCount = statistics.reversedCount || 0
          outboundStats.cancelledCount = statistics.cancelledCount || 0
          return
        }
        const list = Array.isArray(outboundList.value) ? outboundList.value : []
        outboundStats.total = total.value || 0
        outboundStats.draftCount = list.filter(item => item.status === 'draft').length
        outboundStats.confirmedCount = list.filter(item => item.status === 'confirmed').length
        outboundStats.partialCompletedCount = list.filter(item => item.status === 'partial_completed').length
        outboundStats.completedCount = list.filter(item => item.status === 'completed').length
        outboundStats.reversedCount = list.filter(item => item.status === 'reversed').length
        outboundStats.cancelledCount = list.filter(item => item.status === 'cancelled').length
      }
  
  const loadProductionGroups = async () => {
        const isCurrent = pageRequests.start('productionGroups')
        if (!isCurrent()) return
        try {
          const res = await systemApi.getDepartments({ status: 1 })
          if (!isCurrent()) return
  
          // 使用统一解析器
          const groups = parseListData(res, { enableLog: false })
  
          // 过滤掉 id 为 undefined 或 null 的项
          productionGroupList.value = groups.filter(g => g && (g.id !== undefined && g.id !== null))
        } catch (error) {
          if (!isCurrent()) return
          console.error('加载生产组列表失败:', error)
          productionGroupList.value = []
          // 不显示错误消息，因为这不是关键功能
        }
      }
  
  const loadLocations = async () => {
        const isCurrent = pageRequests.start('locations')
        if (!isCurrent()) return
        try {
          const options = await loadLocationOptions()
          if (isCurrent()) locations.value = options
        } catch (error) {
          if (!isCurrent()) return
          ElMessage.error(getApiErrorMessage(error, '加载仓库失败'))
        }
      }
  
  const initializePage = async () => {
        const isCurrent = pageRequests.start('initialize')
        if (!isCurrent()) return
        try {
          await dictionaryStore.fetchDictionary()
          if (!isCurrent()) return
          await Promise.all([
            fetchOutboundList(),  // 获取出库单列表
            loadProductionGroups(), // 获取生产组列表
            loadLocations()
          ])
        } catch (error) {
          if (!isCurrent()) return
          console.error('初始化数据失败:', error)
          ElMessage.error('初始化数据失败')
        }
      }
  
  onMounted(initializePage)
  
  const viewExpandedTableData = computed(() =>
        _buildExpandedItems(currentOutbound.items)
      )
  
  const handleSelectionChange = (selection) => {
        selectedOutbounds.value = loading.value ? [] : selection
      }
  
  const clearSelection = () => {
        selectedOutbounds.value = []
        outboundTableRef.value?.clearSelection?.()
      }
  
  watch(searchForm, clearSelection, { deep: true, flush: 'sync' })
  
  watch(outboundList, clearSelection, { flush: 'sync' })
  
  callbacks.fetchOutboundList = fetchOutboundList
  
  callbacks.handleView = handleView
  
  callbacks.updateStats = updateStats
  
  callbacks.isDetailBusy = () => outboundDetailBusy.value
  
  return {
        PAGE_SIZE_OPTIONS,
        formatUnit,
        formatQuantityNumber,
        formatOutboundQuantity,
        getTooltipContent,
        handleTableRowView,
        // 图标组件
        SearchIcon,
        Plus,
        Printer,
        SelectIcon,
        Close,
        Edit,
        Delete,
        RefreshRight,
        Check,
        Finished,
        RefreshLeft,
        // 数据
        outboundList,
        loading,
        currentPage,
        pageSize,
        total,
        searchForm,
        locations,
        searchKeyword,
        statusFilter,
        statusOptions,
        productionGroupFilter,
        dateRange,
        productionGroupList,
        dialogVisible,
        dialogType,
        outboundFormRef,
        outboundForm,
        outboundRules,
        submitting,
        viewDialogVisible,
        viewLoading,
        editLoading,
        currentOutbound,
        productionPlanOptions,
        selectedPlan,
        materialDialogVisible,
        materialSearchKeyword,
        materialList,
        loadingMaterials,
        printDialogVisible,
        printContent,
        printData,
        printLoading,
        handleSearch,
        handleResetSearch,
        handleSizeChange,
        handleCurrentChange,
        fetchOutboundList,
        handleAdd,
        handleView,
        outboundViewNavigation,
        outboundDetailBusy,
        handleEdit,
        handleDelete,
        batchActions,
        handleUpdateStatus,
        handleCancelOutbound,
        handleAddItem,
        handleRemoveItem,
        handleSubmit,
        handleSupplementIssue,
        handlePrint,
        handlePrintDetail,
        printOutbound,
        searchMaterialsInDialog,
        handleSelectMaterial,
        formatDate,
        getStatusType,
        getStatusText,
        getOutboundStatusDisplay,
        getOutboundTypeText,
        getOutboundTypeTag,
        getCountdownText,
        getCountdownType,
        tableHeight,
        handleProductionPlanChange,
        outboundStats,
        // 新增的自动完成相关函数
        setMaterialSelectRef,
        setQuantityInputRef,
        fetchMaterialSuggestions,
        handleMaterialSelectAutocomplete,
        handleMaterialEnter,
        handleMaterialClear,
        handleQuantityEnter,
        validateOutboundQuantity,
        updateStats,
        hasSubstitutionItems,
        substitutionItems,
        expandedTableData,
        viewExpandedTableData,
        printExpandedTableData,
        // 批量选择相关
        outboundTableRef,
        outboundColumnWidths,
        selectedOutbounds,
        handleSelectionChange,
        clearSelection,
        handleBatchPrint,
        cancellingOutboundId,
        updatingOutboundId,
        authStore,
        inventoryApprovalPanelRef,
        handleResubmitOutbound,
        canResubmitOutbound,
        resubmittingOutbound,
        handleApprovalChanged
      }
}
