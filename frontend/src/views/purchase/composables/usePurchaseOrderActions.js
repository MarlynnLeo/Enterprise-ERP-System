/**
 * usePurchaseOrderActions.js
 * @description 采购订单操作逻辑的组合式函数（从 PurchaseOrders.vue 抽取）
 * 包含：状态更新、到货、收货、详情查看、打印、删除、批量操作
 */
import { ref, reactive, computed, watch, getCurrentScope, onScopeDispose } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { purchaseApi } from '@/api'
import { createIdempotencyKey } from '@/api/purchase'
import { normalizePurchaseReceivingItems } from '@/utils/purchaseReceiving'
import { buildPurchaseOrderPrintData } from '@/utils/purchaseOrderPrint'
import printService from '@/services/printService'
import {
  PURCHASE_STATUS_ACTION_TEXT,
  getPurchaseStatusColor,
  getPurchaseStatusLabel,
  getPurchaseStatusText,
  isValidStatusTransition
} from '@/constants/systemConstants'
import { formatDate } from '@/utils/helpers/dateUtils'
import { formatCurrency } from '@/utils/format'
import { parseResponseData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { getApiErrorMessage } from '@/utils/errorHandler'

const MASKED_AMOUNT_PLACEHOLDER = '***'

function isMaskedAmountValue(value) {
  return typeof value === 'string' && value.trim() === MASKED_AMOUNT_PLACEHOLDER
}

function isPositiveAmountValue(value) {
  if (value === null || value === undefined || value === '') return false
  const normalized = typeof value === 'string' ? value.replace(/,/g, '').trim() : value
  const number = Number(normalized)
  return Number.isFinite(number) && number > 0
}

/** 采购订单是否已设置有效供应商（用于提交审批前校验） */
export function hasPurchaseOrderSupplier(order) {
  if (!order) return false
  const id = order.supplierId
  if (id === null || id === undefined || id === '' || id === 0 || id === '0') return false
  const name = order.supplierName
  if (name === '暂无设置供应商') return false
  return true
}

/** 采购订单是否已填写有效的采购单价与金额（无价格查看权限时后端脱敏为 ***，放行交由服务端校验） */
export function hasPurchaseOrderAmount(order) {
  if (!order) return false
  const items = Array.isArray(order.items) ? order.items : null
  if (items && items.length > 0) {
    const allItemsPriced = items.every((item) => {
      const rawPrice = item?.price ?? item?.unitPrice
      if (isMaskedAmountValue(rawPrice)) return true
      return isPositiveAmountValue(rawPrice)
    })
    if (!allItemsPriced) return false
  }
  const rawTotal = order.totalAmount
  if (isMaskedAmountValue(rawTotal)) return true
  if (rawTotal === null || rawTotal === undefined || rawTotal === '') {
    return Boolean(items && items.length > 0)
  }
  return isPositiveAmountValue(rawTotal)
}

/** 获取草稿采购订单提交审核的前置阻塞原因，无阻塞返回空字符串 */
export function getPurchaseOrderSubmitBlockReason(order) {
  if (!order) return '订单信息不完整'
  const missingSupplier = !hasPurchaseOrderSupplier(order)
  const missingAmount = !hasPurchaseOrderAmount(order)
  if (missingSupplier && missingAmount) {
    return '请先编辑订单并设置供应商及采购金额后再提交审核'
  }
  if (missingSupplier) {
    return '请先编辑订单并设置供应商后再提交审核'
  }
  if (missingAmount) {
    return '请先编辑订单并填写采购单价/金额后再提交审核'
  }
  return ''
}

export function usePurchaseOrderActions(loadOrdersCallback, orderList) {
  const isBlankAmount = (value) => value === null || value === undefined || value === ''
  const toNumberOrNull = (value) => {
    if (isBlankAmount(value)) return null
    const number = Number(value)
    return Number.isNaN(number) ? null : number
  }
  // 详情对话框
  const detailLoading = ref(false)
  const viewDialogVisible = ref(false)
  const sourceOrderForPrint = ref(null)
  const actionLoadingId = ref(null)
  let detailRequest = 0
  let requisitionRequest = 0
  let receiveRequest = 0
  let disposed = false
  let receivingSubmitting = false
  const {
    previousItem: previousViewOrder,
    nextItem: nextViewOrder,
    hasPrevious: hasPreviousViewOrder,
    hasNext: hasNextViewOrder,
    setCurrentItem: setCurrentViewOrder
  } = useListDetailNavigation(orderList)
  const viewData = reactive({
    id: null, orderNo: '', orderDate: '', expectedDeliveryDate: '',
    supplierId: '', supplierName: '', contactPerson: '', contactPhone: '',
    remarks: '', status: '', totalAmount: null, subtotal: null, taxAmount: null,
    contractCode: '', requisitionId: null, requisitionNumber: '', items: []
  })

  // 到货对话框
  const receiveDialogVisible = ref(false)
  const receiveDialogLoading = ref(false)
  const receiveForm = reactive({ order_id: null, order_no: '', items: [] })
  const arrivalAttempts = new Map()
  const submitPurchaseArrival = async (orderId, items) => {
    const receivingItems = normalizePurchaseReceivingItems(items)
    const payload = JSON.stringify(receivingItems)
    const orderKey = String(orderId)
    let attempt = arrivalAttempts.get(orderKey)
    if (attempt?.payload !== payload) {
      attempt = { payload, key: createIdempotencyKey(`purchase-arrival:${orderId}`) }
      arrivalAttempts.set(orderKey, attempt)
    }
    const response = await purchaseApi.receiveOrderWithInspection(orderId, receivingItems, attempt.key)
    arrivalAttempts.delete(orderKey)
    return response
  }
  const receiveTableRef = ref(null)
  const totalReceiveQuantity = computed(() => receiveForm.items.reduce((sum, item) => sum + parseFloat(item.receiveQuantity || 0), 0))

  const unwrapBusinessData = (response) => parseResponseData(response, {})

  const getRequestErrorMessage = (error, fallback = '操作失败') => {
    return getApiErrorMessage(error, fallback)
  }

  const refreshOrders = async () => {
    const detailId = viewDialogVisible.value ? viewData.id : null
    try { if (loadOrdersCallback) await loadOrdersCallback() }
    catch { ElMessage.warning('操作已成功，列表刷新失败，请手动刷新页面') }
    if (detailId && viewDialogVisible.value && String(viewData.id) === String(detailId)) await viewOrder(detailId)
  }

  // 申请单详情
  const requisitionViewDialog = reactive({ visible: false, loading: false })
  const requisitionViewData = reactive({
    id: null,
    requisitionNo: '',
    requisitionNumber: '',
    requestDate: '',
    requester: '',
    realName: '',
    department: '',
    status: '',
    remarks: '',
    createdAt: '',
    updatedAt: '',
    materials: [],
    items: []
  })

  // 批量操作
  const orderTableRef = ref(null)
  const selectedOrders = ref([])
  const batchLoading = ref(false)
  const canBatchSubmit = computed(() => {
    if (selectedOrders.value.length === 0) return false
    return selectedOrders.value.every(order => order.status === 'draft' && !getPurchaseOrderSubmitBlockReason(order))
  })

  // 统计数据
  const orderStats = ref({ total: 0, totalAmount: 0, pendingCount: 0, approvedCount: 0, completedCount: 0 })

  watch(viewDialogVisible, visible => {
    if (!visible) { detailRequest += 1; detailLoading.value = false; sourceOrderForPrint.value = null }
  }, { flush: 'sync' })
  watch(() => requisitionViewDialog.visible, visible => {
    if (!visible) { requisitionRequest += 1; requisitionViewDialog.loading = false }
  }, { flush: 'sync' })
  watch(receiveDialogVisible, visible => {
    if (!visible) { receiveRequest += 1; if (!receivingSubmitting) receiveDialogLoading.value = false }
  }, { flush: 'sync' })
  if (getCurrentScope()) onScopeDispose(() => {
    disposed = true; detailRequest += 1; requisitionRequest += 1; receiveRequest += 1
  })

  // 格式化（formatDate/formatCurrency 已统一使用公共实现）
  const getStatusText = (status) => getPurchaseStatusText(status)
  const getStatusType = (status) => getPurchaseStatusColor(status)

  const getCountdownText = (deliveryDate, status) => {
    if (status === 'completed') return '已完成'
    if (status === 'cancelled') return '已取消'
    if (!deliveryDate) return '未设置'
    const today = new Date(); const delivery = new Date(deliveryDate)
    today.setHours(0, 0, 0, 0); delivery.setHours(0, 0, 0, 0)
    const diffDays = Math.ceil((delivery - today) / (1000 * 60 * 60 * 24))
    if (diffDays < 0) return `已逾期${Math.abs(diffDays)}天`
    if (diffDays === 0) return '今天到货'
    if (diffDays === 1) return '明天到货'
    return `还有${diffDays}天`
  }

  const getCountdownType = (deliveryDate, status) => {
    if (status === 'completed') return 'success'
    if (status === 'cancelled') return 'info'
    if (!deliveryDate) return 'info'
    const today = new Date(); const delivery = new Date(deliveryDate)
    today.setHours(0, 0, 0, 0); delivery.setHours(0, 0, 0, 0)
    const diffDays = Math.ceil((delivery - today) / (1000 * 60 * 60 * 24))
    if (diffDays < 0) return 'danger'
    if (diffDays <= 3) return 'warning'
    return 'success'
  }

  // ========== 查看详情 ==========
  const fixItemsStructure = (items) => {
    if (!Array.isArray(items) || items.length === 0) return []
    return items.map(item => {
      const quantity = toNumberOrNull(item.quantity) ?? 0
      const price = toNumberOrNull(item.price ?? item.unitPrice) ?? 0
      const explicitTotal = toNumberOrNull(item.totalPrice ?? item.total ?? item.amount)
      const calculatedTotal = (price !== null && quantity !== null) ? (quantity * price) : null
      const totalPrice = (explicitTotal !== null && explicitTotal > 0) ? explicitTotal : (calculatedTotal ?? explicitTotal ?? 0)
      const taxRate = toNumberOrNull(item.taxRate) ?? 0
      const taxAmount = toNumberOrNull(item.taxAmount) ?? (totalPrice * taxRate)
      return {
        materialId: item.materialId || item.id || '',
        materialCode: item.materialCode || item.code || '',
        materialName: item.materialName || item.name || '',
        specification: item.specification || item.specs || item.resolvedSpecification || '',
        unit: item.unit || item.unitName || '',
        unitName: item.unitName || item.unit || '',
        quantity,
        price,
        unitPrice: price,
        totalPrice,
        amount: totalPrice,
        total: totalPrice,
        taxRate,
        taxAmount,
        receivedQuantity: toNumberOrNull(item.receivedQuantity) ?? 0,
        warehousedQuantity: toNumberOrNull(item.warehousedQuantity) ?? 0,
        receivedPercentage: toNumberOrNull(item.receivedPercentage) ?? 0,
        warehousedPercentage: toNumberOrNull(item.warehousedPercentage) ?? 0,
        pendingQuantity: toNumberOrNull(item.pendingQuantity) ?? 0
      }
    })
  }

  const viewOrder = async (id) => {
    const request = ++detailRequest
    const isCurrent = () => !disposed && request === detailRequest && viewDialogVisible.value
    detailLoading.value = true; viewDialogVisible.value = true
    try {
      const response = await purchaseApi.getOrder(id)
      if (!isCurrent()) return
      if (response) {
        const data = parseResponseData(response)
        sourceOrderForPrint.value = data
        let items = data.items || data.orderItems || data.materialItems || []
        items = fixItemsStructure(items)
        const calculatedSubtotal = items.reduce((sum, it) => sum + (Number(it.totalPrice) || 0), 0)
        const calculatedTaxAmount = items.reduce((sum, it) => sum + (Number(it.taxAmount) || 0), 0)
        const totalAmount = (data.totalAmount && Number(data.totalAmount) > 0)
          ? Number(data.totalAmount)
          : (calculatedSubtotal + calculatedTaxAmount)
        const subtotal = (data.subtotal && Number(data.subtotal) > 0) ? Number(data.subtotal) : calculatedSubtotal
        const taxAmount = (data.taxAmount && Number(data.taxAmount) > 0)
          ? Number(data.taxAmount)
          : calculatedTaxAmount

        Object.assign(viewData, {
          id: data.id,
          orderNo: data.orderNo || data.orderNumber || '',
          orderDate: formatDate(data.orderDate || ''),
          expectedDeliveryDate: formatDate(data.expectedDeliveryDate || ''),
          supplierId: data.supplierId ?? '',
          supplierName: data.supplierName || '',
          contactPerson: data.contactPerson || '',
          contactPhone: data.contactPhone || '',
          remarks: data.remarks || data.notes || '', status: data.status || '',
          totalAmount,
          subtotal,
          taxAmount,
          contractCode: data.contractCode || '',
          requisitionId: data.requisitionId ?? null,
          requisitionNumber: data.requisitionNumber || '', items
        })
        const row = orderList.value.find((item) => String(item.id) === String(id))
        setCurrentViewOrder(row || { id: data.id })
      } else { ElMessage.warning('获取不到订单详情') }
    } catch (error) { if (isCurrent()) { console.error('获取采购订单详情失败:', error); ElMessage.error(`获取采购订单详情失败：${getApiErrorMessage(error, '请稍后重试')}`); if (!viewData.id) viewDialogVisible.value = false } }
    finally { if (isCurrent()) detailLoading.value = false }
  }

  const handleViewPrevious = () => {
    if (previousViewOrder.value) viewOrder(previousViewOrder.value.id)
  }

  const handleViewNext = () => {
    if (nextViewOrder.value) viewOrder(nextViewOrder.value.id)
  }

  const purchaseOrderViewNavigation = computed(() => ({
    hasPrevious: hasPreviousViewOrder.value,
    hasNext: hasNextViewOrder.value,
    loading: detailLoading.value,
    previous: handleViewPrevious,
    next: handleViewNext
  }))

  const viewRequisition = async (requisitionId) => {
    const request = ++requisitionRequest
    const isCurrent = () => !disposed && request === requisitionRequest && requisitionViewDialog.visible
    try {
      requisitionViewDialog.loading = true; requisitionViewDialog.visible = true
      const response = await purchaseApi.getOrderRequisition(requisitionId)
      if (!isCurrent()) return
      const data = parseResponseData(response, {}) || {}
      const materials = Array.isArray(data.materials) ? data.materials : []
      Object.assign(requisitionViewData, {
        ...data,
        requisitionNo: data.requisitionNo ?? '',
        requisitionNumber: data.requisitionNumber ?? data.requisitionNo ?? '',
        requestDate: data.requestDate ?? '',
        realName: data.realName ?? '',
        createdAt: data.createdAt ?? '',
        updatedAt: data.updatedAt ?? '',
        materials,
        items: materials
      })
    } catch (error) { if (isCurrent()) { console.error('获取采购申请详情失败:', error); ElMessage.error('获取采购申请详情失败'); if (!requisitionViewData.id) requisitionViewDialog.visible = false } }
    finally { if (isCurrent()) requisitionViewDialog.loading = false }
  }

  // ========== 状态操作 ==========
  const updateStatus = async (id, status) => {
    if (actionLoadingId.value !== null || batchLoading.value) return
    actionLoadingId.value = id
    try {
      const orderRes = await purchaseApi.getOrder(id)
      if (!orderRes || !orderRes.data) { ElMessage.error('获取订单信息失败，无法更新状态'); return }
      const orderData = parseResponseData(orderRes, orderRes.data)
      const currentStatus = orderData.status
      if (currentStatus === status) { ElMessage.info(`订单当前已经是"${getPurchaseStatusLabel(status)}"状态`); return }
      if (!isValidStatusTransition(currentStatus, status)) { ElMessage.error(`无法将订单从"${getPurchaseStatusLabel(currentStatus)}"状态转换为"${getPurchaseStatusLabel(status)}"状态`); return }
      // 提交审批前必须已设置供应商与有效采购金额，避免 0 金额订单流转至入库环节受阻
      if (status === 'pending') {
        const blockReason = getPurchaseOrderSubmitBlockReason(orderData)
        if (blockReason) {
          ElMessage.warning(blockReason)
          return
        }
      }
      await ElMessageBox.confirm(`确定要${PURCHASE_STATUS_ACTION_TEXT[status] || '更新'}此采购订单吗？`, '提示', { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' })
      await purchaseApi.updateOrderStatus(id, status)
      ElMessage.success(`订单已${PURCHASE_STATUS_ACTION_TEXT[status] || '更新'}`)
      await refreshOrders()
    } catch (error) {
      if (error === 'cancel' || error === 'close') return
      console.error('更新订单状态失败:', error)
      if (error.response && error.response.data) {
        const errorData = error.response.data
        if (errorData.error === '当前已经是该状态') ElMessage.info(`订单当前已经是"${getPurchaseStatusLabel(status)}"状态`)
        else ElMessage.error(`更新失败: ${getApiErrorMessage(error, '操作失败')}`)
      } else { ElMessage.error(`更新失败: ${getApiErrorMessage(error, '操作失败')}`) }
    } finally { actionLoadingId.value = null }
  }

  const deleteOrder = async (id) => {
    if (actionLoadingId.value !== null || batchLoading.value) return
    actionLoadingId.value = id
    try {
      await purchaseApi.deleteOrder(id)
      if (viewDialogVisible.value && String(viewData.id) === String(id)) viewDialogVisible.value = false
      ElMessage.success('删除成功')
      await refreshOrders()
    }
    catch (error) { console.error('删除订单失败:', error); ElMessage.error(`删除订单失败：${getApiErrorMessage(error, '请稍后重试')}`) }
    finally { actionLoadingId.value = null }
  }

  // ========== 到货操作 ==========
  const openReceiveDialog = async (order) => {
    if (receivingSubmitting) return
    const request = ++receiveRequest
    const isCurrent = () => !disposed && request === receiveRequest && receiveDialogVisible.value
    try {
      receiveDialogLoading.value = true; receiveDialogVisible.value = true
      Object.assign(receiveForm, { orderId: null, orderNo: '', supplierId: null, supplier_code: '', supplierName: '', items: [] })
      const orderRes = await purchaseApi.getOrder(order.id)
      if (!isCurrent()) return
      if (!orderRes || !orderRes.data) { ElMessage.error('获取订单信息失败'); receiveDialogVisible.value = false; return }
      const orderData = parseResponseData(orderRes)
      receiveForm.orderId = orderData.id; receiveForm.orderNo = orderData.orderNumber || orderData.orderNo
      receiveForm.supplierId = orderData.supplierId; receiveForm.supplier_code = orderData.supplier_code
      receiveForm.supplierName = orderData.supplierName
      const items = orderData.items || []
      receiveForm.items = items.map(item => {
        const totalQty = parseFloat(item.quantity || 0)
        const receivedQty = parseFloat(item.receivedQuantity || 0)
        const pendingQty = Math.max(0, parseFloat((totalQty - receivedQty).toFixed(4)))
        return {
          ...item,
          unit: item.unit || item.unitName || '-',
          unitName: item.unitName || item.unit || '-',
          // 默认带入待收货数量（未收货即采购数量），方便用户一键确认直接到货
          receiveQuantity: pendingQty,
          pendingQuantity: pendingQty
        }
      })
      const hasPendingItems = receiveForm.items.some(item => parseFloat(item.pendingQuantity || 0) > 0)
      if (!hasPendingItems) { ElMessage.info('该订单所有物料已全部收货完成'); receiveDialogVisible.value = false }
    } catch (error) { if (isCurrent()) { console.error('打开到货对话框失败:', error); ElMessage.error(`打开到货对话框失败：${getApiErrorMessage(error, '请稍后重试')}`); receiveDialogVisible.value = false } }
    finally { if (isCurrent()) receiveDialogLoading.value = false }
  }

  const handleReceiveQuantityChange = (row) => {
    if (row.receiveQuantity === '' || row.receiveQuantity === null || row.receiveQuantity === undefined) {
      return
    }
    let qty = parseFloat(row.receiveQuantity)
    if (isNaN(qty) || qty < 0) qty = 0
    const maxQty = parseFloat((parseFloat(row.quantity || 0) - parseFloat(row.receivedQuantity || 0)).toFixed(4))
    if (qty > maxQty) {
      qty = maxQty
      ElMessage.warning(`到货数量不能超过待收货数量 ${maxQty}`)
    }
    row.receiveQuantity = qty
  }

  const confirmReceive = async () => {
    if (receiveDialogLoading.value || actionLoadingId.value !== null || batchLoading.value || !receiveForm.orderId) return
    receivingSubmitting = true
    receiveDialogLoading.value = true
    actionLoadingId.value = receiveForm.orderId
    try {
      const receivingItems = normalizePurchaseReceivingItems(receiveForm.items)
      if (receivingItems.length === 0) { ElMessage.warning('请至少填写一个物料的到货数量'); return }
      const allReceived = receiveForm.items.every(item => { const totalReceived = parseFloat(item.receivedQuantity || 0) + parseFloat(item.receiveQuantity || 0); return totalReceived >= parseFloat(item.quantity || 0) })
      const result = unwrapBusinessData(await submitPurchaseArrival(receiveForm.orderId, receivingItems))
      const statusText = allReceived ? '已收货' : '部分收货'
      ElMessage.success(`到货成功！已为 ${result.successCount || 0} 个物料生成检验单，订单状态已更新为${statusText}`)
      receiveDialogVisible.value = false
      await refreshOrders()
    } catch (error) { console.error('确认到货失败:', error); ElMessage.error('到货失败: ' + getRequestErrorMessage(error, '未知错误')) }
    finally { receivingSubmitting = false; receiveDialogLoading.value = false; actionLoadingId.value = null }
  }

  const updateReceiving = async (order) => {
    if (actionLoadingId.value !== null || batchLoading.value) return
    actionLoadingId.value = order.id
    try {
      const orderRes = await purchaseApi.getOrder(order.id)
      if (!orderRes || !orderRes.data) { ElMessage.error('获取订单信息失败'); return }
      const orderData = parseResponseData(orderRes); const items = orderData.items || []
      const pendingItems = items.filter(item => { const pendingQty = parseFloat(item.quantity) - parseFloat(item.receivedQuantity || 0); return pendingQty > 0 })
      if (pendingItems.length === 0) { ElMessage.info('该订单所有物料已全部收货完成'); return }
      const totalPendingQty = pendingItems.reduce((sum, item) => sum + (parseFloat(item.quantity) - parseFloat(item.receivedQuantity || 0)), 0)
      await ElMessageBox.confirm(`确定要收货剩余的 ${totalPendingQty.toFixed(2)} 个物料吗？收货后将自动生成检验单并更新收货状态。`, '确认收货', { confirmButtonText: '确定收货', cancelButtonText: '取消', type: 'info' })
      const receivingItems = normalizePurchaseReceivingItems(pendingItems.map(item => {
        const pendingQty = parseFloat(item.quantity) - parseFloat(item.receivedQuantity || 0)
        return { materialId: item.materialId ?? item.material_id, orderItemId: item.orderItemId ?? item.id, receiveQuantity: pendingQty }
      }))
      const result = unwrapBusinessData(await submitPurchaseArrival(order.id, receivingItems))
      ElMessage.success(`收货成功！已为 ${result.successCount || 0} 个物料生成检验单，订单状态已更新为已收货`)
      await refreshOrders()
    } catch (error) { if (error === 'cancel' || error === 'close') return; console.error('更新收货失败:', error); ElMessage.error('收货失败: ' + getRequestErrorMessage(error, '未知错误')) }
    finally { actionLoadingId.value = null }
  }

  // ========== 打印 ==========
  const printOrder = async () => {
    if (!viewData.id || !sourceOrderForPrint.value || detailLoading.value) { ElMessage.warning('无法打印，订单详情不完整'); return }
    try {
      let companyInfo = { company_name: '', company_phone: '', company_fax: '', company_address: '' }
      try {
        companyInfo = await printService.getCompanyInfo()
      } catch {
        ElMessage.warning('系统设置读取失败，已使用默认公司信息')
      }
      const printData = {
        ...companyInfo,
        ...buildPurchaseOrderPrintData(sourceOrderForPrint.value),
        status: getStatusText(sourceOrderForPrint.value.status),
        printTime: new Date().toLocaleString('zh-CN')
      }
      await printService.previewByDefaultTemplate('purchase', 'purchase_order', printData)
    } catch (error) { console.error('打印失败:', error); ElMessage.error(`打印失败：${getApiErrorMessage(error, '请稍后重试')}`) }
  }

  // ========== 统计与批量 ==========
  const handleSelectionChange = (selection) => { selectedOrders.value = selection }
  const clearSelection = () => { if (orderTableRef.value) orderTableRef.value.clearSelection(); selectedOrders.value = [] }

  const handleBatchSubmit = async () => {
    if (batchLoading.value || actionLoadingId.value !== null) return
    const orders = selectedOrders.value.map(order => ({ ...order }))
    if (!orders.length || orders.some(order => order.status !== 'draft')) { ElMessage.warning('请选择草稿订单提交审批'); return }
    batchLoading.value = true
    try {
      const missingSupplier = orders.filter(order => !hasPurchaseOrderSupplier(order))
      if (missingSupplier.length > 0) {
        ElMessage.warning(`有 ${missingSupplier.length} 个订单未设置供应商，请先编辑设置后再提交审批`)
        return
      }
      const missingAmount = orders.filter(order => !hasPurchaseOrderAmount(order))
      if (missingAmount.length > 0) {
        ElMessage.warning(`有 ${missingAmount.length} 个订单未填写采购单价/金额，请先编辑填写后再提交审批`)
        return
      }
      await ElMessageBox.confirm(`确定要批量提交选中的 ${orders.length} 个订单吗？`, '批量提交', { confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning' })
      const response = await purchaseApi.batchUpdateOrderStatus(orders.map(order => order.id), 'pending')
      const data = parseResponseData(response, {})
      const successCount = Number(data.successCount) || 0
      const failCount = Number(data.failCount) || 0
      const firstFailureMessage = Array.isArray(data.failures) ? data.failures.find(item => item?.message)?.message : ''
      if (successCount > 0) { ElMessage.success(`成功提交 ${successCount} 个订单${failCount > 0 ? `，${failCount} 个失败` : ''}`); clearSelection(); await refreshOrders() }
      else ElMessage.error(firstFailureMessage || '批量提交失败')
    } catch (error) { if (error !== 'cancel' && error !== 'close') { console.error('批量提交失败:', error); ElMessage.error(getRequestErrorMessage(error, '批量提交失败')) } }
    finally { batchLoading.value = false }
  }

  return {
    detailLoading, viewDialogVisible, viewData, purchaseOrderViewNavigation, actionLoadingId,
    receiveDialogVisible, receiveDialogLoading, receiveForm, receiveTableRef, totalReceiveQuantity,
    requisitionViewDialog, requisitionViewData,
    orderTableRef, selectedOrders, batchLoading, canBatchSubmit,
    orderStats, formatDate, formatCurrency, getStatusText, getStatusType,
    getCountdownText, getCountdownType,
    hasPurchaseOrderSupplier,
    hasPurchaseOrderAmount,
    getPurchaseOrderSubmitBlockReason,
    viewOrder, viewRequisition, updateStatus, deleteOrder,
    openReceiveDialog, handleReceiveQuantityChange, confirmReceive, updateReceiving, submitPurchaseArrival,
    printOrder,
    handleSelectionChange, clearSelection, handleBatchSubmit
  }
}
