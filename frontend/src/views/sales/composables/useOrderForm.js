import { formatLocalDate } from '@/utils/format';
/**
 * useOrderForm.js
 * @description 销售订单表单逻辑的组合式函数（从 SalesOrders.vue 抽取）
 * 包含：表单数据、验证规则、金额计算、物料操作、客户选择、提交逻辑
 */
import { ref, reactive, computed, watch, nextTick, onScopeDispose } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { salesApi, baseDataApi } from '@/api'
import { parseListData } from '@/utils/responseParser'
import { searchMaterials } from '@/utils/searchConfig'
import { loadCustomerPageOptions, searchCustomerPageOptions } from '@/utils/optionLoaders'
import { checkInventory } from '@/composables/useInventoryCheck'
import { useFinanceStore } from '@/stores/finance'
import { storeToRefs } from 'pinia'
import { getApiErrorMessage } from '@/utils/errorHandler'

/** 默认交期天数 */
const DEFAULT_DELIVERY_DAYS = 21
const isBlankAmount = (value) => value === null || value === undefined || value === ''
const toNumberOrNull = (value) => {
  if (isBlankAmount(value)) return null
  const normalized = typeof value === 'string' ? value.replace(/,/g, '') : value
  const number = Number(normalized)
  return Number.isFinite(number) ? number : null
}
const normalizeTaxRate = (rate, fallback = 0) => {
  const number = toNumberOrNull(rate)
  if (number === null) return fallback
  return number > 1 ? number / 100 : number
}

const BATCH_MATERIAL_QUERY_LIMIT = 100
const chunkArray = (items, size) => {
  const chunks = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

const createEmptyOrderItem = (defaultTaxRate = 0) => ({
  id: '',
  materialId: '',
  materialName: '',
  materialCode: '',
  name: '',
  code: '',
  specification: '',
  quantity: '',
  unitName: '',
  unitId: '',
  unitPrice: null,
  amount: 0,
  taxRate: defaultTaxRate,
  taxAmount: 0,
  remark: ''
})

async function getMaterialsByCodesInChunks(codes) {
  const materials = []
  for (const chunk of chunkArray(codes, BATCH_MATERIAL_QUERY_LIMIT)) {
    const response = await baseDataApi.getMaterialsByCodes(chunk)
    materials.push(...parseListData(response, { enableLog: false }))
  }
  return materials
}

export function useOrderForm(fetchDataCallback, updateParamsCallback) {
  // 财务 store
  const financeStore = useFinanceStore()
  const { vatRateOptions, defaultVATRate } = storeToRefs(financeStore)

  // 对话框控制
  const dialogVisible = ref(false)
  const dialogLoading = ref(false)
  const formSaving = ref(false)
  const dialogType = ref('add')
  let formRequest = 0
  const materialLookupRequests = new WeakMap()
  watch(dialogVisible, visible => {
    if (!visible) {
      formRequest++
      if (!formSaving.value) dialogLoading.value = false
    }
  }, { flush: 'sync' })
  onScopeDispose(() => { formRequest++ }, true)

  // 表单引用
  const formRef = ref(null)
  const contractCodeInput = ref(null)

  // 客户列表和产品列表
  const customers = ref([])
  const filteredCustomers = ref([])
  const selectedCustomerOption = ref(null)
  const customerSearchLoading = ref(false)
  const products = ref([])
  const filteredProducts = ref([])
  const materialsLoading = ref(false)

  // 表单数据
  const editingWorkbenchRevision = ref('')
  const form = reactive({
    customerId: '',
    customerName: '',
    contractCode: '',
    contact: '',
    phone: '',
    address: '',
    deliveryDate: '',
    status: 'pending',
    items: [],
    remark: '',
    subtotal: 0,
    taxAmount: 0,
    totalAmount: 0
  })

  // 表单验证规则
  const rules = {
    customerId: [
      { required: true, message: '请选择客户', trigger: 'change' }
    ],
    deliveryDate: [
      { required: true, message: '请选择交付日期', trigger: 'change' }
    ]
  }

  // 组件引用管理
  const materialSelectRefs = ref({})
  const quantityInputRefs = ref({})

  const setMaterialSelectRef = (el, index) => {
    if (el) materialSelectRefs.value[index] = el
  }

  const setQuantityInputRef = (el, index) => {
    if (el) quantityInputRefs.value[index] = el
  }

  // 简化监听器
  watch(() => products.value.length, (newLength) => {
    if (newLength > 0 && filteredProducts.value.length === 0) {
      filteredProducts.value = [...products.value]
    }
  })

  // ========== 金额计算 ==========

  const calculateTotalAmount = () => {
    const materialItems = form.items.filter(item => item.materialId)
    const hasUnknownAmount = materialItems.some(item => toNumberOrNull(item.unitPrice) === null || toNumberOrNull(item.amount) === null)
    if (hasUnknownAmount) {
      form.subtotal = null
      form.taxAmount = null
      form.totalAmount = null
      return
    }
    const subtotal = materialItems.reduce((total, item) => total + (toNumberOrNull(item.amount) ?? 0), 0)
    const taxAmount = materialItems.reduce((total, item) => total + (toNumberOrNull(item.taxAmount) ?? 0), 0)
    form.subtotal = subtotal
    form.taxAmount = taxAmount
    form.totalAmount = subtotal + taxAmount
  }

  watch(() => form.items, () => {
    calculateTotalAmount()
  }, { deep: true })

  const totalQuantity = computed(() => form.items
    .filter(item => item.materialId)
    .reduce((total, item) => total + (toNumberOrNull(item.quantity) ?? 0), 0))

  const calculateItemAmount = (index) => {
    if (index < 0 || index >= form.items.length) return
    const item = form.items[index]
    if (!item) return

    let quantity = toNumberOrNull(item.quantity)
    const unitPrice = toNumberOrNull(item.unitPrice)

    if (quantity === null) quantity = 0
    item.quantity = quantity
    if (unitPrice === null) {
      item.amount = null
      item.taxAmount = null
      calculateTotalAmount()
      return
    }
    item.unitPrice = unitPrice
    item.amount = quantity * unitPrice
    const taxRate = normalizeTaxRate(item.taxRate, 0)
    item.taxAmount = item.amount * taxRate
    calculateTotalAmount()
  }

  // ========== 客户操作 ==========

  const mapCustomerOption = (customer) => ({
    id: customer.id,
    code: customer.code || customer.customerCode || '',
    name: customer.name,
    contactPerson: customer.contactPerson,
    contactPhone: customer.contactPhone,
    address: customer.address
  })

  const refreshFilteredCustomers = () => {
    const options = [...customers.value]
    const selected = selectedCustomerOption.value
    if (selected && form.customerId === selected.id && !options.some(customer => String(customer.id) === String(selected.id))) {
      options.push(selected)
    }
    filteredCustomers.value = options
  }

  const fetchCustomers = async () => {
    try {
      const customersData = await loadCustomerPageOptions()
      customers.value = (customersData || []).map(mapCustomerOption)
      refreshFilteredCustomers()
    } catch (error) {
      console.error('获取客户数据失败:', error)
      ElMessage.error('获取客户数据失败')
      customers.value = []
      refreshFilteredCustomers()
    }
  }

  const searchCustomers = (query) => {
    customerSearchLoading.value = true
    const keyword = String(query || '').trim()
    ;(async () => {
      // 无关键字显示首屏客户；有关键字时由服务端按编码/名称/联系人搜索
      const remoteCustomers = keyword
        ? await searchCustomerPageOptions(keyword)
        : await loadCustomerPageOptions()
      customers.value = remoteCustomers.map(mapCustomerOption)
      refreshFilteredCustomers()
      customerSearchLoading.value = false
    })().catch(error => {
      console.error('搜索客户失败:', error)
      customers.value = []
      refreshFilteredCustomers()
      customerSearchLoading.value = false
    })
  }

  const handleCustomerChange = (customerId) => {
    if (!Array.isArray(customers.value)) {
      console.error('customers.value不是数组:', customers.value)
      ElMessage.error('客户数据格式错误')
      return
    }
    const selectedCustomer = filteredCustomers.value.find(c => c.id === customerId)
    selectedCustomerOption.value = selectedCustomer || null
    if (selectedCustomer) {
      form.customerName = selectedCustomer.name
      form.contact = selectedCustomer.contactPerson || ''
      form.phone = selectedCustomer.contactPhone || ''
      form.address = selectedCustomer.address || ''
    }
  }

  const handleCustomerEnterKey = () => {
    if (filteredCustomers.value && filteredCustomers.value.length > 0) {
      const firstCustomer = filteredCustomers.value[0]
      form.customerId = firstCustomer.id
      handleCustomerChange(firstCustomer.id)
      ElMessage.success(`已自动选择客户: ${firstCustomer.code} - ${firstCustomer.name}`)
      nextTick(() => {
        if (contractCodeInput.value) contractCodeInput.value.focus()
      })
    } else if (customers.value && customers.value.length > 0) {
      const firstCustomer = customers.value[0]
      form.customerId = firstCustomer.id
      handleCustomerChange(firstCustomer.id)
      ElMessage.success(`已自动选择客户: ${firstCustomer.code} - ${firstCustomer.name}`)
      nextTick(() => {
        if (contractCodeInput.value) contractCodeInput.value.focus()
      })
    } else {
      ElMessage.warning('没有可选择的客户，请先加载客户数据')
    }
  }

  // ========== 物料操作 ==========

  const addMaterial = () => {
    form.items.push(createEmptyOrderItem(defaultVATRate.value))
  }

  const removeMaterial = (index) => {
    form.items.splice(index, 1)
  }

  const fetchMaterialSuggestions = async (query, callback) => {
    if (!query || query.length < 1) {
      callback([])
      return
    }
    try {
      const searchResults = await searchMaterials(baseDataApi, query.trim(), {
        includeAll: true
      })
      const suggestions = searchResults.map(item => ({
        value: item.code || '无编码',
        code: item.code || '无编码',
        name: item.name || item.materialName || '未命名',
        specs: item.specification || item.specs || '',
        stockQuantity: item.stockQuantity || 0,
        id: item.id,
        unitName: item.unitName || item.unit || '个',
        unitId: item.unitId,
        price: item.price ?? item.salePrice ?? item.salesPrice ?? null,
        taxRate: item.taxRate ?? null
      }))
      filteredProducts.value = suggestions
      callback(suggestions)
    } catch {
      ElMessage.error('搜索物料失败')
      callback([])
    }
  }

  const handleMaterialSelect = (item, index) => {
    const row = form.items[index]
    if (!row || !dialogVisible.value || dialogLoading.value || formSaving.value) return
    materialLookupRequests.delete(row)
    const materialId = Number(item.id)
    if (!materialId || isNaN(materialId)) {
      console.error('物料ID无效:', item.id)
      ElMessage.error('所选物料无效，请重新选择')
      return
    }
    form.items[index].materialId = materialId
    form.items[index].code = item.code || ''
    form.items[index].materialCode = item.code || ''
    form.items[index].name = item.name || item.materialName || ''
    form.items[index].materialName = item.name || item.materialName || ''
    form.items[index].specification = item.specs || item.specification || ''
    form.items[index].unitName = item.unitName || item.unit || '个'
    form.items[index].unitId = item.unitId || null

    if (item.taxRate !== undefined && item.taxRate !== null && !isNaN(Number(item.taxRate))) {
      form.items[index].taxRate = normalizeTaxRate(item.taxRate, defaultVATRate.value)
    }

    const defaultPrice = toNumberOrNull(item.price ?? item.salePrice ?? item.salesPrice)
    if (defaultPrice !== null && defaultPrice > 0) {
      form.items[index].unitPrice = defaultPrice
      ElMessage.success({
        message: `已自动获取 ${item.code} 销售指导价: ¥${Number(defaultPrice).toFixed(2)}`,
        duration: 2000
      })
    } else {
      form.items[index].unitPrice = ''
    }

    calculateItemAmount(index)

    nextTick(() => {
      const quantityInput = quantityInputRefs.value[index]
      if (quantityInput) quantityInput.focus()
    })
  }

  const handleMaterialClear = (index) => {
    const row = form.items[index]
    if (!row || !dialogVisible.value || dialogLoading.value || formSaving.value) return
    materialLookupRequests.delete(row)
    Object.assign(form.items[index], {
      materialId: '',
      code: '',
      materialCode: '',
      name: '',
      materialName: '',
      specification: '',
      unitName: '',
      unitId: '',
      unitPrice: null,
      amount: 0,
      taxAmount: 0
    })
    calculateTotalAmount()
  }

  const handleMaterialInput = (value, index) => {
    const row = form.items[index]
    if (row?.materialId && String(value || '') !== String(row.materialCode || '')) {
      handleMaterialClear(index)
      row.code = value
    }
  }

  const handleMaterialEnter = async (index) => {
    const row = form.items[index]
    if (!row || !dialogVisible.value || dialogLoading.value || formSaving.value) return
    const inputCode = String(row.code || '').trim()
    if (!inputCode) { ElMessage.warning('请输入物料编码'); return }
    const query = inputCode.toLowerCase()
    const findExact = materials => {
      const byCode = materials.filter(m => String(m.code || '').toLowerCase() === query)
      if (byCode.length === 1) return byCode[0]
      const bySpecs = materials.filter(m => String(m.specs || m.specification || '').toLowerCase() === query)
      return bySpecs.length === 1 ? bySpecs[0] : null
    }
    let exactMatch = findExact(filteredProducts.value)
    if (exactMatch) { handleMaterialSelect(exactMatch, index); return }
    const request = { form: formRequest, inputCode }
    materialLookupRequests.set(row, request)
    const isCurrent = () => dialogVisible.value && !dialogLoading.value && !formSaving.value &&
      request.form === formRequest && materialLookupRequests.get(row) === request &&
      form.items.includes(row) && String(row.code || '').trim() === inputCode
    try {
      const res = await baseDataApi.getMaterials({ keyword: inputCode, page: 1, pageSize: 20 })
      if (!isCurrent()) return
      const materials = parseListData(res, { enableLog: false })
      exactMatch = findExact(materials)
      if (exactMatch) {
        const materialItem = {
          id: exactMatch.id,
          code: exactMatch.code || exactMatch.materialCode || '',
          name: exactMatch.name || exactMatch.materialName || '',
          specs: exactMatch.specs || exactMatch.specification || '',
          stockQuantity: exactMatch.stockQuantity || 0,
          unitName: exactMatch.unitName || exactMatch.unit || '个',
          unitId: exactMatch.unitId,
          price: exactMatch.price ?? exactMatch.salePrice ?? exactMatch.salesPrice ?? null,
          taxRate: exactMatch.taxRate ?? null
        }
        handleMaterialSelect(materialItem, form.items.indexOf(row)); return
      }
      ElMessage.warning(`未找到唯一匹配的物料 "${inputCode}"，请从搜索结果中选择`)
    } catch {
      if (isCurrent()) ElMessage.error('查找物料失败，请重试')
    }
  }

  const handleQuantityEnter = () => {
    addMaterial()
    nextTick(() => {
      const newIndex = form.items.length - 1
      const materialSelect = materialSelectRefs.value[newIndex]
      if (materialSelect) materialSelect.focus()
    })
  }

  // checkInventory 使用 @/composables/useInventoryCheck 公共实现

  // ========== 表单提交 ==========

  const handleSubmit = async () => {
    if (!dialogVisible.value || !formRef.value || dialogLoading.value || formSaving.value) return
    formSaving.value = true
    dialogLoading.value = true
    try {
      let valid
      try { valid = await formRef.value.validate() } catch { return }
      if (!valid) return
      if (!form.customerId) { ElMessage.error('请选择客户'); return }
      if (form.items.length === 0) { ElMessage.error('请添加至少一项产品'); return }

      const invalidItems = []
      form.items.forEach((item, index) => { if (!item.materialId) invalidItems.push(index + 1) })
      if (invalidItems.length > 0) {
        ElMessage.error(`第 ${invalidItems.join(', ')} 行物料未选择，请选择物料后再提交`); return
      }

      const incompleteItems = []
      form.items.forEach((item, index) => {
        const quantity = Number(item.quantity)
        if (!Number.isSafeInteger(quantity) || quantity <= 0) incompleteItems.push(index + 1)
      })
      if (incompleteItems.length > 0) {
        ElMessage.error(`第 ${incompleteItems.join(', ')} 行数量不正确，请检查后再提交`); return
      }

      const missingPriceItems = []
      form.items.forEach((item, index) => {
        const unitPrice = toNumberOrNull(item.unitPrice)
        if (item.materialId && (unitPrice === null || unitPrice < 0)) missingPriceItems.push(index + 1)
      })
      if (missingPriceItems.length > 0) {
        ElMessage.error(`第 ${missingPriceItems.join(', ')} 行销售单价缺失或无效，请确认价格权限或维护售价后再提交`)
        return
      }

      const insufficientItems = await checkInventory(form.items)
      let orderStatus
      let shouldGeneratePlans = false

      if (dialogType.value === 'edit') {
        orderStatus = form.status || 'pending'
        if (insufficientItems.length > 0) {
          const itemMessages = insufficientItems.map(item =>
            `${item.materialName || '未知物料'}: 需要 ${item.quantity}, 库存 ${item.currentStock}`)
          const alertMessage = `以下物料库存不足:\n${itemMessages.join('\n')}\n\n是否继续保存并生成生产/采购计划?`
          try {
            await ElMessageBox.confirm(alertMessage, '库存不足警告', {
              confirmButtonText: '继续保存', cancelButtonText: '取消', type: 'warning',
            })
            shouldGeneratePlans = true
          } catch { return }
        }
      } else {
        if (insufficientItems.length > 0) {
          const itemMessages = insufficientItems.map(item =>
            `${item.materialName || '未知物料'}: 需要 ${item.quantity}, 库存 ${item.currentStock}`)
          const alertMessage = `以下物料库存不足:\n${itemMessages.join('\n')}\n\n是否仍要创建订单?`
          try {
            await ElMessageBox.confirm(alertMessage, '库存不足警告', {
              confirmButtonText: '继续创建', cancelButtonText: '取消', type: 'warning',
            })
            orderStatus = 'in_production'
            shouldGeneratePlans = true
          } catch { return }
        } else {
          orderStatus = 'ready_to_ship'
        }
      }

      const contractCodeVal = form.contractCode || ''
      const customerIdVal = form.customerId
      const postData = {
        customer_id: customerIdVal,
        contract_code: contractCodeVal,
        delivery_date: form.deliveryDate,
        order_date: formatLocalDate(new Date()),
        updated_at: new Date().toISOString(),
        ...(dialogType.value === 'edit' && editingWorkbenchRevision.value
          ? { workbenchRevision: editingWorkbenchRevision.value }
          : {}),
        status: orderStatus,
        should_generate_plans: shouldGeneratePlans,
        subtotal: form.subtotal ?? 0,
        total_amount: form.totalAmount ?? 0,
        notes: form.remark || '',
        items: form.items.map(item => {
          const quantity = toNumberOrNull(item.quantity) ?? 0
          const unitPrice = toNumberOrNull(item.unitPrice)
          const taxRate = normalizeTaxRate(item.taxRate, defaultVATRate.value)
          const amount = quantity * unitPrice
          const taxAmount = amount * taxRate
          return {
            material_id: item.materialId, quantity, unit_price: unitPrice,
            amount, tax_percent: taxRate, tax_amount: taxAmount,
            specification: item.specification, remark: item.remark || ''
          }
        })
      }

      let orderSaved = false
      try {
        let response
        if (dialogType.value === 'edit') {
          response = await salesApi.updateOrder(form.id, postData)
          orderSaved = true
        } else {
          response = await salesApi.createOrder(postData)
          if (updateParamsCallback) updateParamsCallback({ page: 1 })
          orderSaved = true
        }
        const followUp = response?.data?.followUp || response?.followUp
        if (followUp?.status === 'failed') {
          ElMessage.warning({
            message: followUp.message || '订单已保存，但生产/采购单据生成失败，请检查配置后重新备货',
            duration: 8000,
            showClose: true
          })
        } else {
          ElMessage.success(dialogType.value === 'edit' ? '订单更新成功' : '订单创建成功')
        }
        dialogVisible.value = false
      } catch (error) {
        const action = dialogType.value === 'edit' ? '更新' : '创建'
        console.error(`${action}订单失败:`, error)
        ElMessage.error(`${action}订单失败: ${getApiErrorMessage(error, '操作失败')}`)
      } finally {
        if (orderSaved && fetchDataCallback) {
          try { await fetchDataCallback() }
          catch { ElMessage.warning('订单已保存，列表刷新失败，请手动刷新页面') }
        }
      }
    } catch (error) {
      console.error('提交过程中发生错误:', error)
      ElMessage.error('提交过程中发生错误: ' + (getApiErrorMessage(error, '未知错误')))
    } finally {
      formSaving.value = false
      dialogLoading.value = false
    }
  }

  // ========== 新增/编辑入口 ==========

  const handleAdd = () => {
    if (formSaving.value) return
    formRequest++
    dialogLoading.value = false
    dialogType.value = 'add'
    editingWorkbenchRevision.value = ''
    selectedCustomerOption.value = null
    refreshFilteredCustomers()
    Object.keys(form).forEach(key => {
      if (key === 'items') {
        form[key] = [createEmptyOrderItem(defaultVATRate.value)]
      } else if (key === 'deliveryDate') {
        const today = new Date(); const deliveryDate = new Date(today)
        deliveryDate.setDate(today.getDate() + DEFAULT_DELIVERY_DAYS)
        form[key] = formatLocalDate(deliveryDate)
      } else if (key === 'subtotal' || key === 'taxAmount' || key === 'totalAmount') {
        form[key] = 0
      } else {
        form[key] = ''
      }
    })
    const productsArray = Array.isArray(products.value) ? products.value : []
    filteredProducts.value = [...productsArray]
    // 物料使用远程搜索，客户在下拉展开时按页加载；新增弹窗不预加载全量基础资料。
    dialogVisible.value = true
  }

  const handleEdit = async (row) => {
    if (formSaving.value) return
    const request = ++formRequest
    dialogType.value = 'edit'
    editingWorkbenchRevision.value = ''
    selectedCustomerOption.value = null
    Object.keys(form).forEach(key => {
      if (key === 'items') form[key] = []
      else form[key] = ''
    })
    dialogVisible.value = true
    dialogLoading.value = true
    try {
      const response = await salesApi.getOrder(row.id)
      if (request !== formRequest) return
      const orderDetail = response.data
      if (!orderDetail?.id || String(orderDetail.id) !== String(row.id)) throw new Error('订单详情不完整，请重新打开')
      editingWorkbenchRevision.value = orderDetail.workbenchRevision || ''
      const contractCodeVal = orderDetail.contractCode || row.contractCode || ''
      const customerIdVal = orderDetail.customerId || row.customerId || ''
      const customerNameVal = orderDetail.customerName || row.customerName || row.customer || ''
      Object.assign(form, {
        id: orderDetail.id,
        customerId: customerIdVal,
        customerName: customerNameVal,
        deliveryDate: orderDetail.deliveryDate || row.deliveryDate || '',
        address: orderDetail.address || row.address || '',
        contact: orderDetail.contactPerson || orderDetail.contact || row.contact || '',
        phone: orderDetail.contactPhone || orderDetail.phone || row.phone || '',
        contractCode: contractCodeVal,
        status: orderDetail.status || row.status || 'pending',
        remark: orderDetail.remark || orderDetail.remarks || orderDetail.notes || row.remark || '',
        items: []
      })
      if (customerIdVal) {
        const loadedCustomer = customers.value.find(customer => String(customer.id) === String(customerIdVal))
        selectedCustomerOption.value = loadedCustomer || mapCustomerOption({
          id: customerIdVal,
          code: orderDetail.customerCode || row.customerCode,
          name: customerNameVal,
          contactPerson: form.contact,
          contactPhone: form.phone,
          address: form.address
        })
        form.customerId = selectedCustomerOption.value.id
        refreshFilteredCustomers()
        // 当前客户可能不在首屏或已停用，单独补齐选项以保留订单上的名称和编码。
        if (!loadedCustomer) {
          try {
            const customerResponse = await baseDataApi.getCustomer(customerIdVal)
            if (request !== formRequest) return
            if (customerResponse.data?.id) {
              selectedCustomerOption.value = mapCustomerOption(customerResponse.data)
              form.customerId = selectedCustomerOption.value.id
              refreshFilteredCustomers()
            }
          } catch (error) {
            console.error('获取订单客户选项失败:', error)
          }
        }
      }
      const orderItems = orderDetail.items || row.items || []
      if (Array.isArray(orderItems) && orderItems.length > 0) {
        form.items = orderItems.map(item => {
          const quantity = toNumberOrNull(item.quantity) ?? 0
          const unitPrice = toNumberOrNull(item.unitPrice)
          let amount = toNumberOrNull(item.amount)
          if (amount === null && unitPrice !== null) amount = quantity * unitPrice
          const taxRate = normalizeTaxRate(
            item.taxRate !== undefined ? item.taxRate : item.taxPercent,
            defaultVATRate.value
          )
          const taxAmount = toNumberOrNull(item.taxAmount)
            ?? (amount === null ? null : parseFloat((amount * taxRate).toFixed(2)))
          return {
            ...item,
            code: item.materialCode || item.code || '',
            materialCode: item.materialCode || item.code || '',
            name: item.materialName || item.name || '',
            materialName: item.materialName || item.name || '',
            materialId: item.materialId || '',
            specification: item.specification || item.specs || '',
            quantity,
            unitPrice,
            unitName: item.unitName || '个',
            unitId: item.unitId || '',
            amount,
            taxRate,
            taxAmount,
            remark: item.remark || item.remarks || ''
          }
        })
        // 异步补充缺失的 material_id
        const missingMaterialCodes = [...new Set(form.items.filter(item => !item.materialId && item.code).map(item => item.code))]
        if (missingMaterialCodes.length > 0) {
          try {
            const materials = await getMaterialsByCodesInChunks(missingMaterialCodes)
            if (request !== formRequest) return
            const materialsByCode = new Map(
              materials
                .filter(material => material.code)
                .map(material => [String(material.code).toLowerCase(), material])
            )
            form.items.forEach((item) => {
              const exactMatch = materialsByCode.get(String(item.code || '').toLowerCase())
              if (!item.materialId && exactMatch) {
                item.materialId = exactMatch.id
                item.materialCode = exactMatch.code || item.code
                item.materialName = exactMatch.name || item.materialName
                item.specification = exactMatch.specs || exactMatch.specification || item.specification
                item.unitId = exactMatch.unitId || item.unitId
                item.unitName = exactMatch.unitName || item.unitName
              }
            })
          } catch (error) { console.error('批量补充物料ID失败:', error) }
        }
      }
    } catch (error) {
      if (request !== formRequest) return
      console.error('获取订单详情失败:', error)
      ElMessage.error('获取订单详情失败，请重试')
      form.id = ''
      form.items = []
      dialogVisible.value = false
      dialogLoading.value = false
      return
    } finally {
      if (request === formRequest) dialogLoading.value = false
    }
    if (request !== formRequest) return
    calculateTotalAmount()
    filteredProducts.value = [...products.value]
    if (!form.customerId && form.customerName && Array.isArray(customers.value)) {
      const matchedCustomer = customers.value.find(c => c.name === form.customerName || c.name === form.customer)
      if (matchedCustomer) form.customerId = matchedCustomer.id
    }
  }

  return {
    // 对话框控制
    dialogVisible, dialogLoading, formSaving, dialogType,
    // 表单
    formRef, contractCodeInput, form, rules,
    // 客户
    customers, filteredCustomers, customerSearchLoading,
    fetchCustomers, searchCustomers, handleCustomerChange, handleCustomerEnterKey,
    // 产品/物料
    products, filteredProducts, materialsLoading,
    materialSelectRefs, quantityInputRefs,
    setMaterialSelectRef, setQuantityInputRef,
    addMaterial, removeMaterial,
    fetchMaterialSuggestions, handleMaterialSelect, handleMaterialClear, handleMaterialInput,
    handleMaterialEnter, handleQuantityEnter,
    // 金额
    calculateItemAmount, calculateTotalAmount, totalQuantity,
    // 提交
    handleSubmit, handleAdd, handleEdit,
    // 税率
    vatRateOptions, defaultVATRate, financeStore
  }
}
