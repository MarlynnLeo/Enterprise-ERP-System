import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import dayjs from 'dayjs'
import { computed, ref, onMounted, onBeforeUnmount, reactive, watch } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { productionApi, baseDataApi } from '@/api'
import { loadDepartmentOptions } from '@/utils/optionLoaders'
import { useAuthStore } from '@/stores/auth'
import { bomApi } from '@/api/bom'
import { parseDataObject, parseListData } from '@/utils/responseParser'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { isBatchOutcomeUnknown } from '@/utils/batchOperations'
import { useFormKeyboardNav } from '@/composables/useFormKeyboardNav'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { useAiBusinessHandoff } from '@/utils/aiBusinessHandoff'
import { PRODUCTION_STATUS_KEYS } from '@/constants/systemConstants'
import {
  formatPlanDate,
  getStatusType,
  getStatusText,
  getStatusClass,
  getPushedQuantity,
  getRemainingQuantity,
  canPushDownPlan,
  canEditPlan,
  canDeletePlan,
  canCancelPlan,
  resolvePlanProductionGroup,
  getLevelTagType,
  getLevelTagClass,
  getSpecification,
  formatMaterialForDisplay,
} from './productionPlanHelpers'
import { useProductionPlanMaterials } from './useProductionPlanMaterials'
import { useProductionPlanBatch } from './useProductionPlanBatch'

export function useProductionPlan() {
  const detailState = { requestId: 0, disposed: false }

  const listState = { requestId: 0 }

  const planBatchLoading = ref(false)

  const callbacks = {}

  const { onFormKeydown: planFormKeydown } = useFormKeyboardNav(() => handleModalOk())

  const authStore = useAuthStore()

  const route = useRoute()

  const departmentOptions = ref([])

  const loading = ref(false)

  const planList = ref([])

  const searchForm = ref({
    keyword: '',  // 合并的搜索关键词（计划编号/合同编码/产品）
    status: '',
    departmentId: '',
    dateRange: []  // 时间范围
  })

  const pagination = reactive({
    currentPage: 1,
    pageSize: getThemeDefaultPageSize(10),
    total: 0
  })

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

  const planDetailBusy = computed(() => planDetailLoading.value || loading.value || !!planAction.value || planBatchLoading.value)

  const planDetailTitle = computed(() => currentPlanIndex.value >= 0
    ? `生产计划详情 · 第 ${currentPlanIndex.value + 1} / ${planList.value.length} 条`
    : '生产计划详情')

  const modalLoading = ref(false)

  const planSaving = ref(false)

  const planFormSession = useDialogLoadSession(modalVisible, modalLoading)

  const isValidPlanQuantity = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== '' &&
    Number.isFinite(Number(value)) && Number(value) > 0

  const {
    productOptions,
    loadingProducts,
    materialList,
    fetchActiveBom,
    debouncedSearchProducts,
    handleProductSelectFocus,
    handleSelectVisibleChange,
    handlePasteSearch,
    handleQuantityInput,
    calculateMaterials,
    purchaseRequestStatus,
    loadPurchaseRequestStatus,
    preloadMaterialSpecs,
    handleCreatePurchaseRequest,
    getMaterialRequestStatus,
    shouldShowPurchaseButton,
    hasFormMaterialPurchaseActions,
    hasDetailMaterialPurchaseActions,
    getPurchaseButtonText,
  } = useProductionPlanMaterials({
    authStore,
    formData,
    modalVisible,
    modalLoading,
    planSaving,
    planFormSession,
    planDetailVisible,
    planAction,
    currentPlan,
    detailState,
    callbacks,
  })

  const {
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
  } = useProductionPlanBatch({
    authStore,
    planBatchLoading,
    planDetailVisible,
    planAction,
    currentPlan,
    setCurrentPlanItem,
    planDetailTableRef,
    callbacks,
  })

  useAiBusinessHandoff((query, reload) => {
    searchForm.value.keyword = query.keyword
    searchForm.value.status = query.status
    searchForm.value.dateRange = query.dateRange
    pagination.currentPage = query.page
    if (query.pageSize) pagination.pageSize = query.pageSize
    if (reload) void fetchPlanList()
  }, route)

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

  const viewPreviousPlan = () => {
    if (!planDetailBusy.value && previousPlan.value) return viewPlanDetail(previousPlan.value)
  }

  const viewNextPlan = () => {
    if (!planDetailBusy.value && nextPlan.value) return viewPlanDetail(nextPlan.value)
  }

  const planDetailNavigation = computed(() => ({
    hasPrevious: hasPreviousPlan.value,
    hasNext: hasNextPlan.value,
    loading: planDetailBusy.value,
    previous: viewPreviousPlan,
    next: viewNextPlan
  }))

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

  const rules = {
    name: [{ required: true, whitespace: true, message: '请输入计划名称', trigger: 'blur' }],
    startDate: [{ validator: validatePlanDateField('startDate'), trigger: 'change' }],
    endDate: [{ validator: validatePlanDateField('endDate'), trigger: 'change' }],
    deliveryDate: [{ validator: validatePlanDateField('deliveryDate'), trigger: 'change' }],
    productId: [{ required: true, message: '请选择产品', trigger: 'change' }],
    quantity: [{ required: true, message: '请输入计划数量', trigger: 'change' },
      { validator: (_rule, value, callback) => callback(isValidPlanQuantity(value) ? undefined : new Error('计划数量必须为大于零的有限数值')), trigger: ['blur', 'change'] }]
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

  const searchPlans = () => {
    pagination.currentPage = 1;
    fetchPlanList();
  };

  const resetSearch = () => {
    searchForm.value.keyword = '';
    searchForm.value.status = '';
    searchForm.value.departmentId = '';
    searchForm.value.dateRange = [];
    searchPlans();
  };

  const handleSizeChange = (val) => {
    pagination.pageSize = val;
    pagination.currentPage = 1; // 重置到第一页
    fetchPlanList();
  };

  const handleCurrentChange = (val) => {
    pagination.currentPage = val;
    fetchPlanList();
  };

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

  const fetchPlanList = async () => {
    const requestId = ++listState.requestId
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
      if (requestId !== listState.requestId) return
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
      if (requestId !== listState.requestId) return
      console.error('获取计划列表失败:', error)
      ElMessage.error('获取计划列表失败')
      // 确保即使出错也有默认值
      pagination.total = 0;
    } finally {
      if (requestId === listState.requestId) loading.value = false
    }
  }

  const viewPlanDetail = async (row) => {
    if (!row?.id || detailState.disposed) return;
    const requestId = ++detailState.requestId;
    const isCurrent = () => !detailState.disposed && requestId === detailState.requestId;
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
              stockStatus: stockQty >= reqQty ? 'sufficient' : 'shortage'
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
                  stockStatus: stockQty >= reqQty ? 'sufficient' : 'shortage'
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
                stockStatus: stockQty >= reqQty ? 'sufficient' : 'shortage'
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

  const handleExport = async () => {
    try {
      const response = await productionApi.exportProductionData(searchForm.value)
      // 处理文件下载
      const url = window.URL.createObjectURL(new Blob([response.data]))
      const link = document.createElement('a')
      link.href = url
      link.setAttribute('download', '生产计划数据.xlsx')
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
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

  const pushDownDialogVisible = ref(false);

  const pushDownPlan = ref(null);

  const pushDownQuantity = ref(null);

  const pushDownType = ref('full');

  const pushDownResultUnknown = ref(false);

  const pushDownPushedQuantity = computed(() => getPushedQuantity(pushDownPlan.value));

  const pushDownRemainingQuantity = computed(() => getRemainingQuantity(pushDownPlan.value));

  const handlePushDown = async (row) => {
    if (!row?.id || planDetailBusy.value || !canPushDownPlan(row) || !authStore.hasPermission('production:plans:pushdown')) return;
    planDetailVisible.value = false;
    pushDownPlan.value = row;
    pushDownQuantity.value = getRemainingQuantity(row);
    pushDownType.value = 'full';
    pushDownResultUnknown.value = false;
    pushDownDialogVisible.value = true;
  };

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

  const updateEndDate = () => {
    if (formData.value.startDate) {
      // 确保startDate是日期对象
      const startDate = typeof formData.value.startDate === 'string'
        ? dayjs(formData.value.startDate)
        : dayjs(formData.value.startDate);

      // 设置结束日期为开始日期后的4周
      formData.value.endDate = startDate.add(4, 'week').toDate();
    }
  }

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

  onMounted(async () => {
    preloadMaterialSpecs();
    departmentOptions.value = await loadDepartmentOptions().catch(() => []);
    fetchPlanList();
  });

  watch(
    () => route.query.planId ?? route.query.id,
    (planId) => {
      if (typeof planId === 'string' && /^[1-9]\d*$/.test(planId)) {
        viewPlanDetail({ id: planId })
      } else {
        detailState.requestId++
        planDetailLoading.value = false
        planDetailVisible.value = false
      }
    },
    { immediate: true }
  )

  watch(planDetailVisible, (visible) => {
    if (!visible) {
      detailState.requestId++
      planDetailLoading.value = false
    }
  }, { flush: 'sync' })

  onBeforeUnmount(() => {
    detailState.disposed = true
    detailState.requestId++
  })

  callbacks.fetchPlanList = fetchPlanList

  callbacks.isDetailBusy = () => planDetailBusy.value

  return {
    planFormKeydown,
    departmentOptions,
    loading,
    planList,
    searchForm,
    pagination,
    modalVisible,
    modalTitle,
    formRef,
    formData,
    planDetailVisible,
    planDetailLoading,
    planAction,
    currentPlan,
    planDetailTableRef,
    planDetailBusy,
    planDetailNavigation,
    planDetailTitle,
    modalLoading,
    planSaving,
    rules,
    planStats,
    searchPlans,
    resetSearch,
    handleSizeChange,
    handleCurrentChange,
    viewPlanDetail,
    handleExport,
    showCreateModal,
    handleProductChange,
    handleModalOk,
    handleModalCancel,
    handleEdit,
    handleDelete,
    handleCancelPlan,
    pushDownDialogVisible,
    pushDownPlan,
    pushDownQuantity,
    pushDownType,
    pushDownResultUnknown,
    pushDownPushedQuantity,
    pushDownRemainingQuantity,
    handlePushDown,
    confirmPushDown,
    updateEndDate,
    disableBeforeStartDate,
    getStatusType,
    getStatusText,
    getStatusClass,
    getPushedQuantity,
    getRemainingQuantity,
    canPushDownPlan,
    canEditPlan,
    canDeletePlan,
    canCancelPlan,
    getLevelTagType,
    getLevelTagClass,
    getSpecification,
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
    productOptions,
    loadingProducts,
    materialList,
    debouncedSearchProducts,
    handleProductSelectFocus,
    handleSelectVisibleChange,
    handlePasteSearch,
    handleQuantityInput,
    calculateMaterials,
    purchaseRequestStatus,
    handleCreatePurchaseRequest,
    getMaterialRequestStatus,
    shouldShowPurchaseButton,
    hasFormMaterialPurchaseActions,
    hasDetailMaterialPurchaseActions,
    getPurchaseButtonText,
    planBatchLoading,
  }
}
