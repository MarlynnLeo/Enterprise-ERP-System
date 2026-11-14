import { ref, onBeforeUnmount, watch, computed } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { ElMessage } from 'element-plus/es/components/message/index'
import dayjs from 'dayjs'
import { baseDataApi, financeApi, inventoryApi, productionApi } from '@/api'
import { parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { chunkArray } from './productionProcessHelpers'

export function useProductionProcessMaterials({
  authStore,
  BATCH_MATERIAL_QUERY_LIMIT,
}) {
  const searchState = { requestId: 0 }

  const applyPartsVisible = ref(false)

  const { loading: applyPartsLoading, begin: beginApplyParts } = useDialogLoadSession(applyPartsVisible)

  const submittingApply = ref(false)

  const materialLoading = ref(false)

  const materialOptions = ref([])

  const applyPartsFormRef = ref()

  const applyPartsForm = ref({
    taskId: null,
    taskCode: '',
    productName: '',
    materialId: null,
    quantity: 1,
    unitId: null,
    unitName: '',
    reason: '',
    remark: '',
    returnDefective: true,
    returnLocationId: null // 隔离区仓库ID
  })

  const isDefectiveReason = computed(() => {
    const reason = applyPartsForm.value.reason
    return reason && reason.includes('来料不良')
  })

  const warehouseList = ref([])

  const returnLocationOptions = computed(() => warehouseList.value || [])

  const loadMaterialFormOptions = async (taskId) => {
    const [bom, locations] = await Promise.all([
      productionApi.getTaskBom(taskId),
      baseDataApi.getLocations({ page: 1, pageSize: 50 })
    ])
    return { bom: parseListData(bom, { enableLog: false }), locations: parseListData(locations, { enableLog: false }) }
  }

  const applyPartsRules = {
    materialId: [{ required: true, message: '请选择物料', trigger: 'change' }],
    quantity: [{ required: true, message: '请输入数量', trigger: 'blur' }],
    reason: [{ required: true, message: '请选择或输入原因', trigger: 'change' }]
  }

  const bomList = ref([])

  const handleApplyParts = async (row) => {
    if (submittingApply.value || submittingExchange.value) return
    applyExchangeVisible.value = false
    const session = beginApplyParts()
    if (!session) return
    const nextForm = {
      taskId: row.id,
      taskCode: row.code,
      productName: row.productName,
      materialId: null,
      quantity: 1,
      unitId: null,
      unitName: '',
      reason: '',
      remark: '',
      returnDefective: true,
      returnLocationId: null
    }
    try {
      const options = await loadMaterialFormOptions(row.id)
      if (!session.isCurrent()) return
      nextForm.returnLocationId = options.locations.find(location => location.type === 'quarantine')?.id || null
      applyPartsForm.value = nextForm
      materialOptions.value = []
      bomList.value = options.bom
      warehouseList.value = options.locations
    } catch (error) {
      if (session.isCurrent()) {
        applyPartsVisible.value = false
        ElMessage.error(getApiErrorMessage(error, '加载补料资料失败，请重试'))
      }
    } finally { session.finish() }
  }

  const supplementReasonOptions = ref([])

  const fetchSupplementReasons = async () => {
      try {
          const res = await financeApi.cost.getSupplementReasons()
          supplementReasonOptions.value = parseListData(res, { enableLog: false })
      } catch (error) {
          console.error('获取补料原因失败', error)
      }
  }

  const handleBomSelect = (row) => {
    if (!row) return

    // 将选中的BOM项添加到下拉选项中，并选中
    const option = {
      id: row.materialId,
      label: `${row.materialCode} - ${row.materialName} (${row.materialSpecs || '-'})`,
      unitId: row.unitId,
      unitName: row.unitName
    }

    // 检查是否已存在
    const exists = materialOptions.value.find(opts => opts.id === option.id)
    if (!exists) {
      materialOptions.value.push(option)
    }

    applyPartsForm.value.materialId = row.materialId
    applyPartsForm.value.unitId = row.unitId
    applyPartsForm.value.unitName = row.unitName
  }

  onBeforeUnmount(() => { searchState.requestId += 1 })

  const searchMaterials = async (query) => {
    const request = ++searchState.requestId
    const forParts = applyPartsVisible.value
    const owner = forParts ? applyPartsForm.value : applyExchangeForm.value
    const isCurrent = () => request === searchState.requestId && (forParts
      ? applyPartsVisible.value && applyPartsForm.value === owner
      : applyExchangeVisible.value && applyExchangeForm.value === owner)
    if (!query) {
      materialOptions.value = []
      materialLoading.value = false
      return
    }

    try {
      materialLoading.value = true
      const res = await baseDataApi.getMaterials({
        page: 1,
        limit: 20,
        search: query,
        status: 1
      })
      if (!isCurrent()) return

      // 解析返回结构，兼容 paginated response
      const items = parseListData(res, { enableLog: false })

      materialOptions.value = items.map(item => ({
        id: item.id,
        label: `${item.code} - ${item.name} (${item.specs || '-'})`,
        unitId: item.unitId,
        unitName: item.unitName
      }))
    } catch (error) {
      if (isCurrent()) console.error('搜索物料失败', error)
    } finally {
      if (request === searchState.requestId) materialLoading.value = false
    }
  }

  const handleMaterialChange = (val) => {
    const selected = materialOptions.value.find(item => item.id === val)
    if (selected) {
      applyPartsForm.value.unitId = selected.unitId
      applyPartsForm.value.unitName = selected.unitName
    }
  }

  const submitApplyParts = async () => {
    if (applyPartsLoading.value || submittingApply.value || !applyPartsVisible.value) return
    if (!applyPartsFormRef.value) return

    await applyPartsFormRef.value.validate(async (valid) => {
      if (valid) {
        try {
          submittingApply.value = true

          // 步骤1：生成补料出库单（新料发出）
          const payload = {
            outbound_date: dayjs().format('YYYY-MM-DD'),
            status: 'draft',
            outbound_type: 'supplement',
            production_task_id: applyPartsForm.value.taskId,
            force_excess: true,
            issue_reason: applyPartsForm.value.reason,
            remark: `【补料申请】${applyPartsForm.value.remark || applyPartsForm.value.reason}`,
            items: [
              {
                materialId: applyPartsForm.value.materialId,
                quantity: applyPartsForm.value.quantity,
                unitId: applyPartsForm.value.unitId,
                remark: applyPartsForm.value.remark
              }
            ]
          }

          await inventoryApi.createOutbound(payload)

          let successMsg = '补料申请已提交，生成的出库单为草稿状态，请联系仓库审核。'

          // 步骤2：来料不良 → 自动生成不良退回入库单（直接退入隔离区）
          if (isDefectiveReason.value && applyPartsForm.value.returnLocationId) {
            try {
              const currentUser = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
              if (!currentUser) {
                ElMessage.error('无法识别当前登录用户，请重新登录后再操作')
                return
              }

              const inboundPayload = {
                inbound_date: dayjs().format('YYYY-MM-DD'),
                location_id: applyPartsForm.value.returnLocationId,
                status: 'draft',
                operator: currentUser,
                inbound_type: 'defective_return',
                reference_type: 'production_task',
                reference_id: applyPartsForm.value.taskId,
                reference_no: applyPartsForm.value.taskCode,
                remark: `【不良退回】产线退回来料不良物料，关联补料申请。${applyPartsForm.value.remark || ''}`,
                items: [
                  {
                    material_id: applyPartsForm.value.materialId,
                    quantity: applyPartsForm.value.quantity,
                    unit_id: applyPartsForm.value.unitId,
                    location_id: applyPartsForm.value.returnLocationId, // 明确把退回舱位传给明细，防止后端只查明细仓位时丢失
                    remark: `来料不良退回 - ${applyPartsForm.value.remark || '待质检处置'}`
                  }
                ]
              }

              await inventoryApi.createInbound(inboundPayload)

              // 新流程：此步骤仅发起退回隔离区的入库单草稿，不越权直接生成 NCP
              // 等待库管确认收货后，由后端服务自动抛出进料检验单(IQA)，再由检验定性抛出 NCP。
              successMsg = '补料申请已提交！不良品收货通知已发送至入库管理，等待库管入库后将由品质部门处理。'
            } catch (returnError) {
              console.error('创建不良退回单失败:', returnError)
              successMsg = '补料出库单已生成，但退回单创建失败，请手动到入库管理创建。'
            }
          }

          ElMessage.success(successMsg)
          applyPartsVisible.value = false
        } catch (error) {
          console.error('补料申请提交失败:', error)
          console.error('后端返回:', error.response?.data)
          const backendMessage = getApiErrorMessage(error, '提交失败')
          ElMessage.error(backendMessage)
        } finally {
          submittingApply.value = false
        }
      }
    })
  }

  const applyExchangeVisible = ref(false)

  const { loading: applyExchangeLoading, begin: beginApplyExchange } = useDialogLoadSession(applyExchangeVisible)

  const submittingExchange = ref(false)

  const applyExchangeFormRef = ref()

  const applyExchangeForm = ref({
    taskId: null,
    taskCode: '',
    productName: '',
    fromMaterialId: null,
    fromUnitId: null,
    toMaterialId: null,
    toUnitId: null,
    quantity: 1,
    returnLocationId: null,
    reason: '',
    remark: ''
  })

  watch([applyPartsVisible, applyExchangeVisible], () => {
    searchState.requestId += 1
    materialLoading.value = false
  }, { flush: 'sync' })

  const applyExchangeRules = {
    fromMaterialId: [{ required: true, message: '请选择退下物料', trigger: 'change' }],
    toMaterialId: [{ required: true, message: '请选择换上物料', trigger: 'change' }],
    quantity: [{ required: true, message: '请输入数量', trigger: 'blur' }],
    returnLocationId: [{ required: true, message: '请选择退回仓库', trigger: 'change' }],
    reason: [{ required: true, message: '请选择或输入原因', trigger: 'change' }]
  }

  const handleApplyExchange = async (row) => {
    if (submittingExchange.value || submittingApply.value) return
    applyPartsVisible.value = false
    const session = beginApplyExchange()
    if (!session) return
    const nextForm = {
      taskId: row.id,
      taskCode: row.code,
      productName: row.productName,
      fromMaterialId: null,
      fromUnitId: null,
      toMaterialId: null,
      toUnitId: null,
      quantity: 1,
      returnLocationId: null,
      reason: '',
      remark: ''
    }
    try {
      const options = await loadMaterialFormOptions(row.id)
      if (!session.isCurrent()) return
      nextForm.returnLocationId = options.locations.find(location => location.type === 'quarantine')?.id || options.locations[0]?.id || null
      applyExchangeForm.value = nextForm
      materialOptions.value = []
      bomList.value = options.bom
      warehouseList.value = options.locations
    } catch (error) {
      if (session.isCurrent()) {
        applyExchangeVisible.value = false
        ElMessage.error(getApiErrorMessage(error, '加载换料资料失败，请重试'))
      }
    } finally { session.finish() }
  }

  const handleExchangeFromMaterialChange = (materialId) => {
    const selected = materialOptions.value.find((item) => item.id === materialId)
    applyExchangeForm.value.fromUnitId = selected?.unitId || null
  }

  const handleExchangeToMaterialChange = (materialId) => {
    const selected = materialOptions.value.find((item) => item.id === materialId)
    applyExchangeForm.value.toUnitId = selected?.unitId || null
  }

  const materialDisplayName = (materialId) => {
    const material = materialOptions.value.find((item) => Number(item.id) === Number(materialId))
    return material?.code || material?.materialCode || material?.name || material?.materialName || '未命名物料'
  }

  const submitApplyExchange = async () => {
    if (applyExchangeLoading.value || submittingExchange.value || !applyExchangeVisible.value) return
    if (!applyExchangeFormRef.value) return
    await applyExchangeFormRef.value.validate(async (valid) => {
      if (!valid) return
      try {
        submittingExchange.value = true
        const currentUser = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
        if (!currentUser) {
          ElMessage.error('无法识别当前登录用户，请重新登录后再操作')
          return
        }
        await inventoryApi.createOutbound({
          outbound_date: dayjs().format('YYYY-MM-DD'),
          status: 'draft',
          outbound_type: 'exchange',
          production_task_id: applyExchangeForm.value.taskId,
          force_excess: true,
          issue_reason: applyExchangeForm.value.reason,
          remark: `【换料申请】退下 ${materialDisplayName(applyExchangeForm.value.fromMaterialId)}，换上 ${materialDisplayName(applyExchangeForm.value.toMaterialId)}。${applyExchangeForm.value.remark || applyExchangeForm.value.reason}`,
          items: [
            {
              materialId: applyExchangeForm.value.toMaterialId,
              quantity: applyExchangeForm.value.quantity,
              unitId: applyExchangeForm.value.toUnitId,
              remark: applyExchangeForm.value.remark
            }
          ]
        })
        await inventoryApi.createInbound({
          inbound_date: dayjs().format('YYYY-MM-DD'),
          location_id: applyExchangeForm.value.returnLocationId,
          status: 'draft',
          operator: currentUser,
          inbound_type: 'production_return',
          reference_type: 'production_task',
          reference_id: applyExchangeForm.value.taskId,
          reference_no: applyExchangeForm.value.taskCode,
          remark: `【换料退回】原物料退回，等待仓库确认。${applyExchangeForm.value.remark || ''}`,
          items: [
            {
              material_id: applyExchangeForm.value.fromMaterialId,
              quantity: applyExchangeForm.value.quantity,
              unit_id: applyExchangeForm.value.fromUnitId,
              location_id: applyExchangeForm.value.returnLocationId,
              remark: `换料退回 - ${applyExchangeForm.value.reason || ''}`
            }
          ]
        })
        ElMessage.success('换料申请已提交：新料出库草稿和原物料退回草稿已生成，请联系仓库确认。')
        applyExchangeVisible.value = false
      } catch (error) {
        const backendMessage = getApiErrorMessage(error, '提交失败')
        ElMessage.error(backendMessage)
      } finally {
        submittingExchange.value = false
      }
    })
  }

  const returnMaterialVisible = ref(false)

  const { loading: returnMaterialLoading, begin: beginReturnMaterial } = useDialogLoadSession(returnMaterialVisible)

  const submittingReturn = ref(false)

  const returnMaterialFormRef = ref()

  const returnBomList = ref([])

  const returnItems = ref([])

  const returnMaterialForm = ref({
    taskId: null,
    taskCode: '',
    productName: '',
    remark: ''
  })

  const handleReturnMaterial = async (row) => {
    if (submittingReturn.value) return
    const session = beginReturnMaterial()
    if (!session) return
    const nextForm = {
      taskId: row.id,
      taskCode: row.code,
      productName: row.productName,
      remark: ''
    }
    try {
      const bomRes = await productionApi.getTaskBom(row.id)
      if (!session.isCurrent()) return
      const list = parseListData(bomRes, { enableLog: false })
      returnMaterialForm.value = nextForm
      returnItems.value = []
      returnBomList.value = list.map(item => ({ ...item, returnQty: 0 }))
    } catch (err) {
      if (session.isCurrent()) {
        returnMaterialVisible.value = false
        ElMessage.error(getApiErrorMessage(err, '加载退料资料失败，请重试'))
      }
    } finally { session.finish() }
  }

  const submitReturnMaterial = async () => {
    if (returnMaterialLoading.value || submittingReturn.value || !returnMaterialVisible.value) return
    // 过滤出退料数量 > 0 的勾选项
    const validItems = returnItems.value.filter(item => item.returnQty > 0)

    if (validItems.length === 0) {
      ElMessage.warning('请勾选要退的物料并填写退料数量')
      return
    }

    try {
      submittingReturn.value = true
      const currentUser = authStore.user?.realName || authStore.user?.name || authStore.realName || ''
      if (!currentUser) {
        ElMessage.error('无法识别当前登录用户，请重新登录后再操作')
        return
      }

      const materialLocations = {}
      let firstLocationId = null
      const materialIds = [...new Set(validItems.map(item => item.materialId).filter(Boolean))]
      try {
        const materials = []
        for (const chunk of chunkArray(materialIds, BATCH_MATERIAL_QUERY_LIMIT)) {
          const materialsRes = await baseDataApi.getMaterialsByIds(chunk)
          materials.push(...parseListData(materialsRes, { enableLog: false }))
        }
        const locationMap = new Map(materials.map(mat => [Number(mat.id), mat.locationId || null]))
        for (const item of validItems) {
          const locationId = locationMap.get(Number(item.materialId)) || null
          materialLocations[item.materialId] = locationId
          if (!firstLocationId && locationId) firstLocationId = locationId
        }
      } catch {
        for (const item of validItems) {
          materialLocations[item.materialId] = null
        }
      }

      const payload = {
        inbound_date: dayjs().format('YYYY-MM-DD'),
        location_id: firstLocationId,
        status: 'draft',
        operator: currentUser,
        inbound_type: 'production_return',
        reference_type: 'production_task',
        reference_id: returnMaterialForm.value.taskId,
        reference_no: returnMaterialForm.value.taskCode,
        remark: `【生产退料】${returnMaterialForm.value.remark || '剩余物料退回仓库'}`,
        items: validItems.map(item => ({
          material_id: item.materialId,
          quantity: item.returnQty,
          unit_id: item.unitId,
          location_id: materialLocations[item.materialId] || firstLocationId,
          remark: returnMaterialForm.value.remark || '生产退料'
        }))
      }

      await inventoryApi.createInbound(payload)
      ElMessage.success(`退料入库单已创建（${validItems.length} 种物料），请通知仓库确认入库。`)
      returnMaterialVisible.value = false
    } catch (error) {
      console.error('退料失败:', error)
      const msg = getApiErrorMessage(error, '退料失败')
      ElMessage.error(msg)
    } finally {
      submittingReturn.value = false
    }
  }

  return {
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
  }
}
