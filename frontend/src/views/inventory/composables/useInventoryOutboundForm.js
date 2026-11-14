import { ref, reactive, computed, nextTick, h } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { productionApi, inventoryApi, baseDataApi } from '@/api'
import { searchMaterials } from '@/utils/searchConfig'
import { parseListData, parseResponseData } from '@/utils/responseParser'
import { formatDate } from '@/utils/helpers/dateUtils'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { BATCH_MATERIAL_QUERY_LIMIT, BATCH_STOCK_QUERY_LIMIT, chunkArray, _buildExpandedItems } from './outboundHelpers'

export function useInventoryOutboundForm({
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
}) {
  const outboundFormRef = ref(null)
  
  const materialDialogVisible = ref(false)
  
  const materialSearchKeyword = ref('')
  
  const materialList = ref([])
  
  const loadingMaterials = ref(false)
  
  const productionPlanOptions = ref([])
  
  const selectedPlan = computed(() => {
        if (!outboundForm.productionTaskId) return null
        return productionPlanOptions.value.find(plan => plan.id === outboundForm.productionTaskId)
      })
  
  const loadProductionPlans = async () => {
        const isCurrent = pageRequests.start('productionPlans')
        if (!isCurrent()) return
        try {
          // 只获取待处理状态的生产任务，避免重复引用
          const res = await productionApi.getProductionTasks({ status: ['pending'] })
          if (!isCurrent()) return
  
          // 使用统一解析器
          const tasks = parseListData(res, { enableLog: false })
  
          productionPlanOptions.value = tasks
            .filter(task => task && task.id !== undefined && task.id !== null)
            .map(task => ({
              id: task.id,
              name: task.productName, // 使用产品名称
              code: task.code || '未命名任务',
              productId: task.productId,
              quantity: task.quantity || 0, // 添加生产任务数量
              unitName: task.unit || task.unitName, // 添加单位信息
              status: task.status, // 添加状态信息
              taskId: task.id // 保存任务ID用于后续引用
            }))
        } catch (error) {
          if (!isCurrent()) return
          productionPlanOptions.value = []
          if (error.response?.status !== 403) {
            console.error('加载生产任务失败:', error)
            ElMessage.error('加载生产任务失败')
          }
        }
      }
  
  const outboundForm = reactive({
        id: null,
        outboundNo: '',
        outboundDate: new Date(),
        status: 'draft',
        operator: authStore.realName || '系统用户',  // 使用真实姓名
        remarks: '',
        productionTaskId: null,
        items: []
      })
  
  const outboundRules = {
        outboundDate: [
          { required: true, message: '请选择出库日期', trigger: 'change' }
        ],
        operator: [
          { required: true, message: '请填写操作人', trigger: 'blur' }
        ]
      }
  
  const searchMaterialsInDialog = async () => {
        loadingMaterials.value = true
        try {
          const params = {
            keyword: materialSearchKeyword.value,
            include_stock: true,  // 添加参数，确保返回库存信息
            include_location: true  // 包含物料的默认库位信息
          }
  
          const res = await inventoryApi.getMaterialsWithStock(params)
  
          // 确保每个物料都有正确的库存数量和ID，以及默认库位信息（纯 camel）
          materialList.value = res.data.map(item => {
            const materialId = item.id || item.materialId
            const stockQuantity = item.stockQuantity !== undefined
              ? parseFloat(item.stockQuantity)
              : (item.quantity !== undefined ? parseFloat(item.quantity) : 0)
  
            return {
              ...item,
              id: materialId,
              materialId,
              stockQuantity,
              unitName: item.unitName,
              unitId: item.unitId,
              locationId: item.locationId,
              locationName: item.locationName,
              specification: item.specification || item.specs || ''
            }
          })
        } catch (error) {
          console.error('搜索物料失败:', error)
          ElMessage.error('搜索物料失败')
        } finally {
          loadingMaterials.value = false
        }
      }
  
  const handleSelectMaterial = async (row) => {
        const materialId = row.id || row.materialId
  
        // 检查是否已添加
        const existingIndex = outboundForm.items.findIndex(item => item.materialId === materialId)
        if (existingIndex !== -1) {
          ElMessage.warning('该物料已添加')
          return
        }
  
        const defaultLocationId = row.locationId
        if (!defaultLocationId) {
          ElMessage.warning('该物料没有设置默认库位，无法获取库存信息')
          return
        }
  
        // 先使用行数据中的库存量作为默认值
        let stockQuantity = row.stockQuantity !== undefined
          ? parseFloat(row.stockQuantity)
          : (row.quantity !== undefined ? parseFloat(row.quantity) : 0)
  
        // 尝试从Lean API获取最新库存
        try {
          const stockRes = await inventoryApi.getMaterialStock(materialId, defaultLocationId)
          if (stockRes?.data) {
            stockQuantity = (stockRes.data.quantity !== undefined && stockRes.data.quantity !== null)
              ? parseFloat(stockRes.data.quantity)
              : (stockRes.data.stockQuantity !== undefined && stockRes.data.stockQuantity !== null)
                ? parseFloat(stockRes.data.stockQuantity)
                : stockQuantity
          }
        } catch (error) {
          console.error('获取物料库存失败，使用列表数据:', error)
        }
  
        // 统一推送物料（纯 camel）
        outboundForm.items.push({
          materialId,
          materialCode: row.code,
          materialName: row.name,
          specification: row.specification || row.specs || '',
          unitId: row.unitId,
          unitName: row.unitName,
          stockQuantity,
          quantity: Math.min(1, stockQuantity),
          locationId: defaultLocationId,
          locationName: row.locationName,
          isFromPlan: false
        })
  
        ElMessage.success(`物料添加成功${row.locationName ? '，将从 ' + row.locationName + ' 出库' : ''}`)
        materialDialogVisible.value = false
      }
  
  const handleAdd = async () => {
        if (submitting.value || !authStore.hasPermission('inventory:outbound:create')) return
        const isCurrent = pageRequests.start('create')
        if (!isCurrent()) return
        await loadProductionPlans() // 加载生产计划列表
        if (!isCurrent()) return
        resetForm()                 // 重置表单数据
        dialogType.value = 'add'    // 设置对话框类型为新增
        dialogVisible.value = true  // 显示对话框
      }
  
  const handleEdit = (row) => {
        if (submitting.value || !authStore.hasPermission('inventory:outbound:update') || !['draft', 'confirmed'].includes(row.status)) return
        return fetchOutboundDetail(row.id, 'edit')
      }
  
  const _ensureTaskInOptions = (outboundData, fallbackStatus = 'pending') => {
        const taskId = outboundData.productionTaskId
        const taskCode = outboundData.productionTaskCode
        if (taskId && taskCode) {
          const exists = productionPlanOptions.value.find(task => task.id === taskId)
          if (!exists) {
            productionPlanOptions.value.push({
              id: taskId,
              code: taskCode,
              name: outboundData.productionTaskProductName,
              quantity: outboundData.productionTaskQuantity ?? 0,
              unitName: '',
              status: fallbackStatus,
              taskId,
              productId: outboundData.productId
            })
          }
        }
      }
  
  const handleSupplementIssue = async (row) => {
        if (submitting.value || !authStore.hasPermission('inventory:outbound:update')) return
        const id = row.id
        const request = ++sessionState.editRequestSequence
        resetForm()
        dialogType.value = 'supplement'
        dialogVisible.value = true
        editLoading.value = true
  
        try {
          // 获取出库单详情
          const res = await inventoryApi.getOutbound(id)
          if (request !== sessionState.editRequestSequence || !dialogVisible.value) return
  
          // 后端使用 ResponseHandler.success 返回，统一由 parser 解包
          const outboundData = parseResponseData(res)
  
          // 检查是否有缺料记录
          if (!outboundData.items || outboundData.items.length === 0) {
            ElMessage.warning('该出库单没有物料信息')
            dialogVisible.value = false
            return
          }
  
          // 筛选出有缺料的物料
          const shortageItems = outboundData.items.filter(item => {
            const shortage = item.shortageQuantity
            return shortage && parseFloat(shortage) > 0
          })
  
          if (shortageItems.length === 0) {
            ElMessage.warning('该出库单没有缺料，无需补发')
            dialogVisible.value = false
            return
          }
  
          // 创建补发对话框数据（纯 camel）
          Object.assign(outboundForm, {
            id: outboundData.id,
            outboundNo: (outboundData.outboundNo || '') + '-补发',
            outboundDate: formatDate(outboundData.outboundDate),
            productionTaskId: outboundData.productionTaskId ?? null,
            remarks: ((outboundData.remarks || '') + ' [补发]').trim(),
            items: shortageItems.map(item => {
              const shortage = parseFloat(item.shortageQuantity)
              return {
                id: item.id,
                materialId: item.materialId,
                materialCode: item.materialCode,
                materialName: item.materialName,
                specification: item.specification,
                quantity: shortage,
                plannedQuantity: item.plannedQuantity,
                actualQuantity: item.actualQuantity,
                shortageQuantity: shortage,
                stockQuantity: item.stockQuantity,
                unitId: item.unitId,
                unitName: item.unitName,
                locationId: item.locationId,
                locationName: item.locationName,
                isFromPlan: true,
                isSupplement: true
              }
            })
          })
  
          _ensureTaskInOptions(outboundData, 'material_partial_issued')
  
        } catch (error) {
          if (request !== sessionState.editRequestSequence || !dialogVisible.value) return
          console.error('获取补发信息失败:', error)
          ElMessage.error('获取补发信息失败: ' + (getApiErrorMessage(error, '未知错误')))
          resetForm()
          dialogVisible.value = false
        } finally {
          if (request === sessionState.editRequestSequence) editLoading.value = false
        }
      }
  
  const fetchOutboundDetail = async (id, type) => {
        const request = ++sessionState.editRequestSequence
        resetForm()
        dialogType.value = type
        dialogVisible.value = true
        editLoading.value = true
  
        try {
          const res = await inventoryApi.getOutbound(id)
          if (request !== sessionState.editRequestSequence || !dialogVisible.value) return
  
          const outboundData = parseResponseData(res)
  
          Object.assign(outboundForm, {
            id: outboundData.id,
            outboundNo: outboundData.outboundNo ?? '',
            outboundDate: formatDate(outboundData.outboundDate || new Date()),
            status: outboundData.status || 'draft',
            operator: outboundData.operatorName || outboundData.operator || authStore.realName || '系统用户',
            remarks: outboundData.remarks ?? '',
            productionTaskId: outboundData.productionTaskId ?? null,
            items: (outboundData.items || []).map((item) => ({
              id: item.id,
              materialId: item.materialId,
              materialCode: item.materialCode,
              materialName: item.materialName,
              specification: item.specification,
              quantity: item.quantity,
              plannedQuantity: item.plannedQuantity,
              actualQuantity: item.actualQuantity,
              shortageQuantity: item.shortageQuantity,
              unitId: item.unitId,
              unitName: item.unitName,
              batchNo: item.batchNo,
              locationId: item.locationId,
              locationName: item.locationName,
              stockQuantity: item.stockQuantity,
              remarks: item.remarks,
              isFromPlan: item.isFromPlan
            }))
          })
  
          _ensureTaskInOptions(outboundData, 'pending')
  
        } catch (error) {
          if (request !== sessionState.editRequestSequence || !dialogVisible.value) return
          console.error('获取出库单详情失败:', error)
          ElMessage.error(getApiErrorMessage(error, '获取出库单详情失败'))
          dialogVisible.value = false
        } finally {
          if (request === sessionState.editRequestSequence) editLoading.value = false
        }
      }
  
  const canResubmitOutbound = computed(() =>
        viewDialogVisible.value && !viewLoading.value && Boolean(currentOutbound.id) &&
        authStore.hasPermission('inventory:outbound:update') &&
        ['completed', 'partial_completed'].includes(currentOutbound.status) && currentOutbound.financeStatus === 'rejected'
      )
  
  const handleResubmitOutbound = async (status = 'completed') => {
        if (status !== 'completed' || !canResubmitOutbound.value || resubmittingOutbound.value) return
        const id = currentOutbound.id
        resubmittingOutbound.value = true
        try {
          await inventoryApi.updateOutboundStatus(id, 'completed')
          ElMessage.success('已重新提交财务审核')
          if (currentOutbound.id === id) currentOutbound.financeStatus = 'pending'
          await callbacks.fetchOutboundList()
          if (viewDialogVisible.value && currentOutbound.id === id) await callbacks.handleView({ id })
        } catch (error) {
          ElMessage.error(getApiErrorMessage(error, '重新提交审核失败'))
        } finally {
          resubmittingOutbound.value = false
        }
      }
  
  const materialSelectRefs = ref({})
  
  const quantityInputRefs = ref({})
  
  const setMaterialSelectRef = (el, index) => {
        if (el) {
          materialSelectRefs.value[index] = el
        }
      }
  
  const setQuantityInputRef = (el, index) => {
        if (el) {
          quantityInputRefs.value[index] = el
        }
      }
  
  const handleAddItem = () => {
        if (dialogType.value === 'supplement') return
        if (outboundForm.productionTaskId) {
          ElMessage.warning('已选择生产任务，无法手动添加物料')
          return
        }
  
        outboundForm.items.push({
          materialId: '',
          materialCode: '',
          materialName: '',
          specification: '',
          quantity: '',
          unitName: '',
          unitId: '',
          locationName: '',
          locationId: '',
          stockQuantity: 0,
          isFromPlan: false
        })
  
        // 聚焦到新添加行的物料输入框
        nextTick(() => {
          const newIndex = outboundForm.items.length - 1
          const materialInput = materialSelectRefs.value[newIndex]
          if (materialInput) {
            materialInput.focus()
          }
        })
      }
  
  const fetchMaterialSuggestions = async (queryString, callback) => {
        if (!queryString || queryString.trim().length === 0) {
          callback([])
          return
        }
  
        try {
          const searchResults = await searchMaterials(baseDataApi, queryString.trim(), {
            includeAll: true
          })
  
          // 确保 searchResults 是数组
          if (!searchResults || !Array.isArray(searchResults)) {
            callback([])
            return
          }
  
          const suggestions = searchResults.map(item => ({
            value: item.code || '无编码',
            id: item.id,
            code: item.code || '无编码',
            name: item.name || '未命名',
            specs: item.specification || item.specs || '',
            unitName: item.unitName || '个',
            unitId: item.unitId,
            locationName: item.locationName || '',
            locationId: item.locationId,
            stockQuantity: item.stockQuantity ?? item.stockQuantity ?? 0
          }))
  
          callback(suggestions)
        } catch {
          ElMessage.error('搜索物料失败')
          callback([])
        }
      }
  
  const handleMaterialSelectAutocomplete = async (item, index) => {
        const materialId = Number(item.id)
        if (!materialId || isNaN(materialId)) {
          ElMessage.error('所选物料无效，请重新选择')
          return
        }
  
        // 检查是否已经添加过该物料
        const existingIndex = outboundForm.items.findIndex((existingItem, idx) =>
          idx !== index && existingItem.materialId === materialId
        )
  
        if (existingIndex !== -1) {
          ElMessage.warning('该物料已添加，请勿重复添加')
          // 清除当前行
          handleMaterialClear(index)
          return
        }
  
        try {
          // 获取库存信息
          const stockRes = await inventoryApi.getStock({
            materialId: materialId,
            locationId: item.locationId
          })
  
          const stockData = parseResponseData(stockRes, {})
          const stockQuantity = stockData.quantity !== undefined && stockData.quantity !== null
            ? parseFloat(stockData.quantity)
            : (stockData.stockQuantity !== undefined && stockData.stockQuantity !== null)
              ? parseFloat(stockData.stockQuantity)
              : 0
  
          // 更新物料信息（纯 camel）
          outboundForm.items[index].materialId = materialId
          outboundForm.items[index].materialCode = item.code
          outboundForm.items[index].materialName = item.name
          outboundForm.items[index].specification = item.specs
          outboundForm.items[index].unitName = item.unitName
          outboundForm.items[index].unitId = item.unitId
          outboundForm.items[index].locationName = item.locationName
          outboundForm.items[index].locationId = item.locationId
          outboundForm.items[index].stockQuantity = stockQuantity
  
          // 选择物料后，自动聚焦到数量输入框
          nextTick(() => {
            const quantityInput = quantityInputRefs.value[index]
            if (quantityInput) {
              quantityInput.focus()
            }
          })
        } catch (error) {
          console.error('获取库存信息失败:', error)
          ElMessage.error('获取库存信息失败')
        }
      }
  
  const handleMaterialEnter = (index) => {
        if (outboundForm.items[index].materialId) {
          const quantityInput = quantityInputRefs.value[index]
          if (quantityInput) {
            quantityInput.focus()
          }
        }
      }
  
  const handleMaterialClear = (index) => {
        outboundForm.items[index].materialId = ''
        outboundForm.items[index].materialCode = ''
        outboundForm.items[index].materialName = ''
        outboundForm.items[index].specification = ''
        outboundForm.items[index].unitName = ''
        outboundForm.items[index].unitId = ''
        outboundForm.items[index].locationName = ''
        outboundForm.items[index].locationId = ''
        outboundForm.items[index].stockQuantity = 0
      }
  
  const handleQuantityEnter = (index) => {
        // 如果是最后一行，添加新行
        if (index === outboundForm.items.filter(item => !item.isFromPlan).length - 1) {
          handleAddItem()
        } else {
          // 否则跳转到下一行的物料输入框
          const nextMaterialInput = materialSelectRefs.value[index + 1]
          if (nextMaterialInput) {
            nextMaterialInput.focus()
          }
        }
      }
  
  const validateOutboundQuantity = (row) => {
        if (!row) return
        // 确保数量是有效数字
        const quantity = Number(row.quantity)
        if (!Number.isFinite(quantity) || quantity < 0) {
          row.quantity = 0
          return
        }
  
        // 保留两位小数
        row.quantity = Number(quantity.toFixed(2))
  
        // 补发模式下只检查不能超过缺料数量
        if (dialogType.value === 'supplement') {
          const maxQuantity = row.shortageQuantity ?? 9999
          if (row.quantity > maxQuantity) {
            row.quantity = maxQuantity
            ElMessage.warning(`补发数量不能超过缺料数量 ${maxQuantity}`)
          }
        }
      }
  
  const validateItems = () => {
        if (outboundForm.items.length === 0) {
          ElMessage.warning('请添加至少一个物料')
          return false
        }
  
        for (const item of outboundForm.items) {
          const materialName = item.materialName || item.materialCode || '物料'
          if (!Number.isInteger(Number(item.materialId)) || Number(item.materialId) <= 0) {
            ElMessage.warning(`${materialName} 未选择有效物料`)
            return false
          }
          if (!Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0) {
            ElMessage.warning(`${materialName} 的出库数量必须大于0`)
            return false
          }
  
          if (!Number.isInteger(Number(item.locationId)) || Number(item.locationId) <= 0) {
            ElMessage.warning(`${materialName} 未配置默认库位，请先维护物料库位`)
            return false
          }
  
          // 补发模式下跳过库存检查,因为后端支持预扣库存冲正
          if (dialogType.value === 'supplement') {
            const shortage = Number(item.shortageQuantity)
            // 补发模式下只检查补发数量不能超过缺料数量
            if (!Number.isInteger(Number(item.id)) || Number(item.id) <= 0 || !Number.isFinite(shortage) || shortage <= 0 || Number(item.quantity) > shortage) {
              ElMessage.warning(`${materialName} 的补发数量不能超过缺料数量(${shortage})`)
              return false
            }
            continue
          }
  
          // 移除库存数量限制，允许出库数量大于库存数量
          // 这样可以支持预出库、负库存等业务场景
        }
        return true
      }
  
  const handleRemoveItem = (index) => {
        outboundForm.items.splice(index, 1)
      }
  
  const resetForm = () => {
        // 重置表单数据为初始状态
        Object.assign(outboundForm, {
          id: null,
          outboundNo: '',
          outboundDate: formatDate(new Date()),
          status: 'draft',
          operator: authStore.realName || '系统用户',
          remarks: '',
          productionTaskId: null,
          items: []
        })
  
        // 如果表单引用存在，重置表单的验证状态
        if (outboundFormRef.value) {
          outboundFormRef.value.clearValidate?.()
        }
      }
  
  const handleSubmit = async () => {
        if (!outboundFormRef.value || submitting.value || editLoading.value || !dialogVisible.value) return
        const mode = dialogType.value
        const permission = mode === 'add' ? 'inventory:outbound:create' : 'inventory:outbound:update'
        if (!['add', 'edit', 'supplement'].includes(mode) || !authStore.hasPermission(permission)) return
        const request = sessionState.editRequestSequence
        const id = outboundForm.id
        const isCurrent = () => dialogVisible.value && sessionState.editRequestSequence === request && dialogType.value === mode && outboundForm.id === id
        submitting.value = true
        try {
          const valid = await outboundFormRef.value.validate().catch(() => false)
          if (valid === false || !isCurrent() || !validateItems()) return
          if (mode !== 'add' && !id) {
            ElMessage.error('缺少出库单信息，无法保存')
            return
          }
          const dataToSubmit = {
            id: outboundForm.id,
            outboundNo: outboundForm.outboundNo,
            outboundDate: formatDate(outboundForm.outboundDate),
            status: outboundForm.status,
            operator: outboundForm.operator,
            remarks: outboundForm.remarks,
            productionTaskId: outboundForm.productionTaskId,
            items: (outboundForm.items || []).map((item) => ({
              id: item.id,
              materialId: item.materialId ? Number(item.materialId) : item.materialId,
              quantity: parseFloat(item.quantity) || 0,
              plannedQuantity: item.plannedQuantity !== undefined && item.plannedQuantity !== null ? parseFloat(item.plannedQuantity) : undefined,
              unitId: item.unitId ? Number(item.unitId) : null,
              batchNo: item.batchNo,
              locationId: item.locationId ? Number(item.locationId) : null,
              remarks: item.remarks || item.remark || ''
            }))
          }
  
          if (mode === 'add') {
            dataToSubmit.outboundType = dataToSubmit.productionTaskId ? 'bom_issue' : 'manual'
          }
          const save = (payload) => {
            if (mode === 'add') return inventoryApi.createOutbound(payload)
            if (mode === 'edit') return inventoryApi.updateOutbound(payload)
            return inventoryApi.supplementOutbound(id, {
              outboundId: id,
              outboundDate: payload.outboundDate,
              remarks: payload.remarks,
              items: payload.items.map(item => ({ materialId: item.materialId, quantity: item.quantity, outboundItemId: item.id })),
            })
          }
          try {
            await save(dataToSubmit)
          } catch (error) {
            const errorData = error.response?.data
            const errCode = errorData?.errorCode || errorData?.code
            if (errCode !== 'EXCESS_ISSUE' || !Array.isArray(errorData?.details) || mode === 'supplement') throw error
            if (!isCurrent()) return
            const excessMessage = h('div', [
              h('div', { style: { fontWeight: 'bold', marginBottom: '10px' } }, '检测到以下超额领料项，是否确认继续？'),
              ...errorData.details.map(d =>
                h('div', { style: { color: 'var(--color-danger)', marginBottom: '4px' } }, `• ${d.message || '超额领料'}`)
              ),
              h('div', { style: { marginTop: '15px', color: 'var(--color-text-regular)' } }, '确认后请填写补发/超额原因。')
            ])
            await ElMessageBox.confirm(excessMessage, '超额领料警告', {
              confirmButtonText: '确认并填写原因', cancelButtonText: '取消', type: 'warning',
              dangerouslyUseHTMLString: false, closeOnClickModal: false,
            })
            if (!isCurrent()) return
            const { value } = await ElMessageBox.prompt('请输入补发/超额原因', '填写原因', {
              confirmButtonText: '提交', cancelButtonText: '取消',
              inputValidator: value => (typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 1000) || '请输入 1–1000 字原因',
            })
            if (!isCurrent() || !authStore.hasPermission(permission)) return
            const issueReason = String(value || '').trim()
            if (!issueReason || issueReason.length > 1000) return
            await save({ ...dataToSubmit, allowExcess: true, issueReason })
          }
          ElMessage.success(mode === 'add' ? '创建出库单成功' : mode === 'supplement' ? '补发成功' : '更新出库单成功')
          if (isCurrent()) dialogVisible.value = false
          await callbacks.fetchOutboundList()
          if (id && viewDialogVisible.value && currentOutbound.id === id) await callbacks.handleView({ id })
        } catch (error) {
          if (error === 'cancel' || error === 'close') return
          console.error('保存出库单失败:', error)
          ElMessage.error(getApiErrorMessage(error, '保存出库单失败'))
        } finally {
          submitting.value = false
        }
      }
  
  const fetchBomData = async (productId) => {
        try {
          const bomRes = await baseDataApi.getBoms({
            params: {
              productId,
              page: 1,
              pageSize: 10
            }
          })
  
          const [bomData] = parseListData(bomRes)
  
          if (!bomData?.id) {
            throw new Error('未找到对应的BOM信息')
          }
  
          return bomData
        } catch (error) {
          throw error
        }
      }
  
  const fetchBomDetails = async (bomData, productId, quantity) => {
        try {
          const materialsRes = await productionApi.calculateMaterials({
            productId,
            bomId: bomData.id,
            quantity
          })
  
          if (Array.isArray(materialsRes.data) && materialsRes.data.length > 0) {
            return materialsRes.data
          }
  
          throw new Error('统一净需求结果为空')
        } catch {
          throw new Error('计算物料净需求失败')
        }
      }
  
  const handleProductionPlanChange = async (taskId) => {
        if (dialogType.value === 'supplement' || submitting.value) return
        if (!taskId) {
          outboundForm.items = []
          outboundForm.productionTaskId = null
          return
        }
  
        // 设置生产任务ID
        outboundForm.productionTaskId = taskId
  
        try {
          // 获取选中的生产任务
          const selectedTask = productionPlanOptions.value?.find(task => task?.id === taskId)
          if (!selectedTask) {
            ElMessage.warning('未找到选中的生产任务，请刷新页面重试')
            outboundForm.items = []
            return
          }
  
          if (!selectedTask.quantity || selectedTask.quantity <= 0) {
            ElMessage.warning('生产任务数量异常，请检查生产任务')
            outboundForm.items = []
            return
          }
  
          // 获取BOM信息和明细
          let bomData, details
          try {
            bomData = await fetchBomData(selectedTask.productId)
            details = await fetchBomDetails(bomData, selectedTask.productId, selectedTask.quantity)
          } catch (error) {
            ElMessage({
              message: getApiErrorMessage(error, '获取BOM信息失败'),
              type: 'warning',
              duration: 5000
            })
            outboundForm.items = []
            return
          }
  
          // 获取库存信息 - 使用批量查询优化性能
          const materialIds = [...new Set(details.map(detail => detail.materialId).filter(id => id))]
  
          if (materialIds.length === 0) {
            ElMessage.warning('BOM中没有有效的物料信息')
            outboundForm.items = []
            return
          }
  
          // 初始化映射
          const materialInfoMap = new Map()
          const stockMap = new Map()
  
          try {
            // 批量获取物料信息
            const materialsInfo = []
            for (const chunk of chunkArray(materialIds, BATCH_MATERIAL_QUERY_LIMIT)) {
              const materialInfoRes = await baseDataApi.getMaterialsByIds(chunk)
              materialsInfo.push(...parseListData(materialInfoRes))
            }
            if (!materialsInfo.length) {
              throw new Error('获取物料信息失败')
            }
  
            // 构建批量库存查询参数
            const stockQueries = materialsInfo
              .filter(material => material.locationId)
              .map(material => ({
                materialId: material.id,
                locationId: material.locationId
              }))
  
            // 批量获取库存信息
            const stockResults = []
            if (stockQueries.length > 0) {
              for (const chunk of chunkArray(stockQueries, BATCH_STOCK_QUERY_LIMIT)) {
                const stockRes = await inventoryApi.getBatchMaterialStock(chunk)
                stockResults.push(...(stockRes?.data || []))
              }
            }
  
            // 构建物料ID到信息的映射（纯 camel）
            materialsInfo.forEach(material => {
              materialInfoMap.set(material.id, {
                materialCode: material.code,
                materialName: material.name,
                specification: material.specs || material.specification || '',
                unitId: material.unitId,
                unitName: material.unitName,
                locationId: material.locationId,
                locationName: material.locationName
              })
            })
  
            // 构建物料ID到库存的映射
            stockResults.forEach(stock => {
              const mid = stock.materialId ?? stock.materialId
              const lid = stock.locationId ?? stock.locationId
              const key = `${mid}_${lid}`
              stockMap.set(key, {
                quantity: parseFloat(stock.quantity || 0),
                stockQuantity: parseFloat(stock.stockQuantity ?? stock.stock_quantity ?? stock.quantity ?? 0)
              })
            })
  
          } catch (error) {
            console.error('批量获取物料信息和库存失败:', error)
            ElMessage.error('获取物料信息失败，请重试')
            outboundForm.items = []
            return
          }
  
          // 更新出库单明细（纯 camel）
          outboundForm.items = details.map(detail => {
            const materialId = detail.materialId
            const materialInfo = materialInfoMap.get(materialId) || {}
  
            // BOM 用量：优先净需求 API 的 unitQuantity / bomQuantity
            const bomQuantity = detail.unitQuantity ?? detail.bomQuantity ?? detail.quantity ?? 0
  
            // 生产出库以统一净需求为准
            const requiredQuantity = detail.requiredQuantity ?? (selectedTask.quantity * bomQuantity)
            const issueQuantity = detail.issueQuantity ?? detail.actualQuantity ?? requiredQuantity
            const shortageQuantity = detail.shortageQuantity ?? Math.max(0, requiredQuantity - issueQuantity)
            const grossRequiredQuantity = detail.grossRequiredQuantity ?? requiredQuantity
  
            const stockKey = materialInfo.locationId ? `${materialId}_${materialInfo.locationId}` : null
            const stockInfo = stockKey
              ? (stockMap.get(stockKey) || { quantity: 0, stockQuantity: 0 })
              : { quantity: 0, stockQuantity: 0 }
  
            return {
              materialId,
              materialCode: materialInfo.materialCode || detail.materialCode || detail.code,
              materialName: materialInfo.materialName || detail.materialName || detail.name,
              specification: materialInfo.specification || detail.specification || '',
              unitId: materialInfo.unitId || detail.unitId,
              unitName: materialInfo.unitName || detail.unitName || detail.unit,
              stockQuantity: stockInfo.stockQuantity,
              quantity: requiredQuantity,
              plannedQuantity: requiredQuantity,
              actualQuantity: issueQuantity,
              shortageQuantity,
              grossRequiredQuantity,
              bomQuantity,
              locationId: materialInfo.locationId,
              locationName: materialInfo.locationName,
              isFromPlan: true
            }
          })
  
          const shortageItems = outboundForm.items.filter(item => Number(item.shortageQuantity || 0) > 0)
          if (shortageItems.length > 0) {
            const warningMessages = shortageItems.map(item =>
              `${item.materialCode} - ${item.materialName}: 计划 ${item.plannedQuantity}，可发 ${item.actualQuantity}，缺料 ${item.shortageQuantity}`
            )
  
            ElMessage({
              message: `以下物料存在缺料:\n${warningMessages.join('\n')}`,
              type: 'warning',
              duration: 8000,
              showClose: true
            })
          }
  
        } catch (error) {
          console.error('获取生产计划相关信息失败:', error)
          ElMessage.error(getApiErrorMessage(error, '获取生产计划相关信息失败'))
          outboundForm.items = []
        }
      }
  
  const expandedTableData = computed(() =>
        _buildExpandedItems(outboundForm.items)
      )
  
  const hasSubstitutionItems = computed(() => {
        return false
      })
  
  const substitutionItems = computed(() => {
        return []
      })

  return {
    outboundFormRef,
    materialDialogVisible,
    materialSearchKeyword,
    materialList,
    loadingMaterials,
    productionPlanOptions,
    selectedPlan,
    loadProductionPlans,
    outboundForm,
    outboundRules,
    searchMaterialsInDialog,
    handleSelectMaterial,
    handleAdd,
    handleEdit,
    _ensureTaskInOptions,
    handleSupplementIssue,
    fetchOutboundDetail,
    canResubmitOutbound,
    handleResubmitOutbound,
    materialSelectRefs,
    quantityInputRefs,
    setMaterialSelectRef,
    setQuantityInputRef,
    handleAddItem,
    fetchMaterialSuggestions,
    handleMaterialSelectAutocomplete,
    handleMaterialEnter,
    handleMaterialClear,
    handleQuantityEnter,
    validateOutboundQuantity,
    validateItems,
    handleRemoveItem,
    resetForm,
    handleSubmit,
    fetchBomData,
    fetchBomDetails,
    handleProductionPlanChange,
    expandedTableData,
    hasSubstitutionItems,
    substitutionItems,
  }
}
