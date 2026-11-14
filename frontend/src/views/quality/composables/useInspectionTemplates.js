import {
  ref,
  reactive,
  onMounted,
  computed,
  watch,
  onBeforeUnmount,
  onDeactivated,
} from 'vue'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { qualityApi } from '@/api'
import { useAuthStore } from '@/stores/auth'
import { loadUserListOptions } from '@/utils/optionLoaders'
import {
  getApiErrorMessage,
  handleApiError,
  handleSuccess,
  handleWarning,
} from '@/utils/errorHandler'
import {
  validateInspectionItems,
  normalizeBoolean,
} from '@/utils/inspectionValidation'
import {
  parseMaterialTypes,
  normalizeTemplateListResponse,
  normalizeTemplateRow,
  getStatusType,
  getStatusText,
  isGeneralTemplate,
  getItemsCount,
  formatDate,
} from './inspectionTemplateHelpers'
import { useInspectionTemplateMaterials } from './useInspectionTemplateMaterials'
import { useInspectionTemplateImport } from './useInspectionTemplateImport'

export function useInspectionTemplates() {
  const authStore = useAuthStore();

  const viewType = ref('templates');
  // 搜索相关
  const searchKeyword = ref('');
  const typeFilter = ref('');
  const statusFilter = ref('');
  // 表格数据相关
  const loading = ref(false);
  const tableRef = ref(null);
  const operationLoading = ref(false);
  let viewRequest = 0;
  let viewReady = false;
  const templateList = ref([]);
  const {
    previousItem: previousViewTemplate,
    nextItem: nextViewTemplate,
    hasPrevious: hasPreviousViewTemplate,
    hasNext: hasNextViewTemplate,
    setCurrentItem: setCurrentViewTemplate,
  } = useListDetailNavigation(templateList);
  const currentPage = ref(1);
  const pageSize = ref(getThemeDefaultPageSize(20));
  const total = ref(0);

  const userMap = ref({});
  const userDataRequested = ref(false);
  // 对话框相关
  const dialogVisible = ref(false);
  const viewDialogVisible = ref(false);
  const viewLoading = ref(false);
  const isEdit = ref(false);
  const currentTemplate = ref(null);
  watch(
    viewDialogVisible,
    (visible) => {
      if (visible) return;
      viewReady = false;
      viewRequest++;
      viewLoading.value = false;
    },
    { flush: 'sync' }
  );
  const closeCurrentDetail = (id) => {
    if (viewDialogVisible.value && String(currentTemplate.value?.id) === String(id))
      viewDialogVisible.value = false;
  };
  onDeactivated(() => {
    viewDialogVisible.value = false;
    viewRequest++;
  });
  onBeforeUnmount(() => {
    viewRequest++;
  });
  const formRef = ref(null);
  // 表单数据
  const form = reactive({
    id: null,
    templateCode: '',
    templateName: '',
    inspectionType: '',
    materialTypes: [],
    materialType: null,
    materialName: '',
    version: '',
    description: '',
    items: [],
    isGeneral: false,
    isDefault: false,
    priority: 100,
    isAql: false,
    aqlLevel: null,
    status: 'draft',
  });
  // AQL等级选项
  const aqlLevelOptions = ref([]);
  // 表单验证规则
  const rules = {
    templateCode: [
      { required: true, message: '请输入模板编号', trigger: 'blur' },
      { max: 50, message: '模板编号不能超过50个字符', trigger: 'blur' },
    ],
    templateName: [{ required: true, message: '请输入模板名称', trigger: 'blur' }],
    inspectionType: [{ required: true, message: '请选择检验类型', trigger: 'change' }],
    materialTypes: [
      {
        validator: (rule, value, callback) => {
          // 检查是否为通用模板
          if (form.isGeneral === true) {
            callback(); // 通用模板不验证物料类型
          } else if (!value || value.length === 0) {
            callback(new Error('请选择适用物料'));
          } else {
            callback();
          }
        },
        trigger: 'change',
      },
    ],
    version: [{ required: true, message: '请输入版本号', trigger: 'blur' }],
    priority: [{ required: true, type: 'number', message: '请输入模板优先级', trigger: 'change' }],
    items: [
      {
        validator: (rule, value, callback) => {
          if (!value || value.length === 0) {
            callback(new Error('请至少添加一个检验项目'));
          } else if (value.some((item) => !item.itemName || !item.standard || !item.method)) {
            callback(new Error('请完整填写项目、检验要求/标准和检测方法'));
          } else {
            callback();
          }
        },
        trigger: 'change',
      },
    ],
  };
  // 检验标准选择相关
  const standardSelectorVisible = ref(false);
  const currentEditingIndex = ref(-1);
  const reusableStandards = ref([]);
  const loadingStandards = ref(false);
  const standardSession = useDialogLoadSession(standardSelectorVisible, loadingStandards);
  let standardsReady = false;
  watch(
    standardSelectorVisible,
    (visible) => {
      if (!visible) standardsReady = false;
    },
    { flush: 'sync' }
  );
  const standardSearch = reactive({
    keyword: '',
    method: '',
  });
  // 添加检验标准相关
  const addStandardDialogVisible = ref(false);
  const newStandardForm = reactive({
    item_name: '',
    standard: '',
    method: '',
    type: 'other',
    is_critical: false,
    dimension_value: null,
    tolerance_upper: null,
    tolerance_lower: null,
  });
  const savingStandard = ref(false);

  const parsedTemplateData = ref(null);
  const loadingMaterials = ref(false);
  let cancelMaterialSearch = () => {};
  const pageRequestScope = usePageRequestScope({
    onLeave: () => {
      cancelMaterialSearch();
      loadingMaterials.value = false;
      loading.value = false;
    },
    onResume: () => {
      void fetchData();
    },
  });

  const {
    materialsList,
    materialsMap,
    cacheMaterialDetails,
    materialPickerVisible,
    pickerSearchKeyword,
    pickerTableData,
    pickerLoading,
    pickerTotal,
    pickerPage,
    pickerPageSize,
    pickerSelectedRow,
    pickerSelectedIds,
    pickerInputRef,
    pickerTableRef,
    debouncedMaterialSearch,
    debouncedSearchMaterials,
    handleMaterialSelectFocus,
    fetchMaterialsList,
    isPickerRowSelectable,
    openMaterialPicker,
    onMaterialPickerOpened,
    fetchPickerMaterials,
    handlePickerSearch,
    handlePickerReset,
    handlePickerSelectionChange,
    handlePickerCurrentRowChange,
    handlePickerConfirmRow,
    handlePickerConfirmSelected,
    getTableMaterialCodes,
    handleMaterialChange,
    handleParsedMaterialChange,
    pickerOnlyUnconfigured,
    fetchOccupiedMaterials,
    getPickerMaterialOccupiedInfo,
    pickerDisplayedTableData,
    duplicateMaterialWarning,
    importDuplicateWarning,
  } = useInspectionTemplateMaterials({
    pageRequestScope,
    loadingMaterials,
    form,
    isEdit,
    parsedTemplateData,
    formRef,
  });
  cancelMaterialSearch = () => debouncedMaterialSearch.cancel();

  onMounted(() => {
    // 强制刷新数据
    fetchData();
    fetchOccupiedMaterials();
    fetchMaterialsList(true); // 传递true以获取所有物料
    fetchUsers(); // 加载用户数据
    fetchAqlLevelOptions(); // 加载AQL等级选项
  });
  // 加载可用的AQL等级列表
  const fetchAqlLevelOptions = async () => {
    try {
      const res = await qualityApi.getAqlLevels();
      const data = res.data || res;
      aqlLevelOptions.value = Array.isArray(data) ? data : [];
    } catch {
      aqlLevelOptions.value = ['0.65', '1.0', '1.5', '2.5', '4.0'];
    }
  };
  // 根据用户ID获取用户真实姓名
  const getUserRealName = (userId) => {
    if (!userId) return '未知用户';

    // 如果是当前用户ID，直接从authStore获取
    if (authStore.user && authStore.user.id === userId) {
      return authStore.realName || authStore.user.username || userId;
    }

    // 从用户映射中查找
    if (userMap.value[userId]) {
      return (
        userMap.value[userId].realName ||
        userMap.value[userId].realName ||
        userMap.value[userId].name ||
        userMap.value[userId].username ||
        userId
      );
    }

    // 如果用户数据还没请求过，则请求一次
    if (!userDataRequested.value) {
      userDataRequested.value = true;
      // 延迟加载用户数据
      setTimeout(() => {
        fetchUsers();
      }, 100);
    }

    return userId;
  };
  // 获取用户列表
  const fetchUsers = async () => {
    try {
      const userData = await loadUserListOptions();
      // 创建用户ID到信息的映射
      userData.forEach((user) => {
        userMap.value[user.id] = user;
      });
    } catch (error) {
      if (error.response?.status !== 403) {
        handleApiError(error, '获取用户列表', { showMessage: false, logError: false });
      }
    }
  };
  // 获取模板列表
  const fetchData = async () => {
    const isCurrent = pageRequestScope.start('templates');
    if (!isCurrent()) return;
    loading.value = true;
    try {
      const response = await qualityApi.getTemplates({
        page: currentPage.value,
        pageSize: pageSize.value,
        keyword: searchKeyword.value,
        inspectionType: typeFilter.value,
        status: statusFilter.value,
      });
      if (!isCurrent()) return;
      const normalized = normalizeTemplateListResponse(response);
      const list = normalized.list.map(normalizeTemplateRow);

      // 自动将后端预加载的物料详情同步注入 materialsMap，避免冗余查询
      list.forEach((row) => cacheMaterialDetails(row.materialDetails));

      templateList.value = list;
      total.value = normalized.total;
    } catch (error) {
      if (!isCurrent()) return;
      ElMessage.error(`获取模板列表失败: ${getApiErrorMessage(error)}`);
      templateList.value = [];
      total.value = 0;
    } finally {
      if (isCurrent()) loading.value = false;
    }
  };

  const handleSearch = () => {
    currentPage.value = 1;
    fetchData();
  };
  // 重置
  const handleRefresh = () => {
    searchKeyword.value = '';
    typeFilter.value = '';
    statusFilter.value = '';
    currentPage.value = 1;
    fetchData();
  };
  // 分页
  const handleSizeChange = (val) => {
    pageSize.value = val;
    currentPage.value = 1;
    fetchData();
  };
  const handleCurrentChange = (val) => {
    currentPage.value = val;
    fetchData();
  };
  // 创建模板
  // 重置表单
  const resetForm = () => {
    form.id = null;
    form.templateCode = '';
    form.templateName = '';
    form.inspectionType = '';
    form.materialTypes = [];
    form.materialType = null;
    form.materialName = '';
    form.isGeneral = false;
    form.isDefault = false;
    form.priority = 100;
    form.isAql = false;
    form.aqlLevel = null;
    form.version = '';
    form.description = '';
    form.items = [];

    // 清除表单验证状态
    if (formRef.value) {
      formRef.value.clearValidate();
    }
  };
  // 新建模板
  const handleCreate = () => {
    isEdit.value = false;
    resetForm();
    dialogVisible.value = true;
  };
  // 编辑模板
  const handleEdit = async (row) => {
    if (operationLoading.value || viewLoading.value) return;
    const fromDetail = viewDialogVisible.value;
    const request = viewRequest;
    operationLoading.value = true;
    isEdit.value = true;
    try {
      // 先获取完整的模板数据，包含检验项目
      const response = await qualityApi.getTemplate(row.id);
      if (fromDetail && (!viewDialogVisible.value || request !== viewRequest)) return;
      // axios 拦截器已自动解包，response.data 是模板详情数据
      const templateData = response.data;
      if (templateData) {
        // 将模板数据填充到表单
        form.id = templateData.id;
        form.templateCode = templateData.templateCode || '';
        form.templateName = templateData.templateName;
        form.inspectionType = templateData.inspectionType;
        // 使用工具函数判断是否为通用模板
        form.isGeneral = isGeneralTemplate(templateData);
        // 处理material_type和material_types，根据通用状态决定
        if (!form.isGeneral) {
          // 非通用模板，需要设置物料
          let types = parseMaterialTypes(templateData.materialTypes);

          // 如果没有 material_types 但有 material_type，则使用 material_type
          if (types.length === 0 && templateData.materialType) {
            types = [templateData.materialType];
          }

          form.materialTypes = types;
          // 确保下拉列表和映射中包含当前选中的物料
          const details = templateData.materialDetails;
          if (details && Array.isArray(details)) {
            details.forEach((material) => {
              // 同时更新 materialsMap（用于显示）
              if (!materialsMap.value[material.id]) {
                materialsMap.value[material.id] = {
                  name: material.name,
                  code: material.code,
                  specs: material.specs,
                };
              }

              // 同时更新 materialsList（用于下拉选择）
              const exists = materialsList.value.some((item) => item.value === material.id);
              if (!exists) {
                materialsList.value.push({
                  value: material.id,
                  label: material.code,
                  name: material.name,
                  code: material.code,
                  specs: material.specs,
                });
              }
            });
          }
          // 兼容旧字段
          form.materialType =
            templateData.materialType ||
            (form.materialTypes.length > 0 ? form.materialTypes[0] : null);
          form.materialName = templateData.materialName || '';
        } else {
          // 通用模板，清空物料相关字段
          form.materialTypes = [];
          form.materialType = null;
          form.materialName = '';
        }
        form.version = templateData.version;
        form.description = templateData.description;
        form.status = templateData.status;
        form.isDefault = normalizeBoolean(templateData.isDefault);
        form.priority = Number(templateData.priority) || 100;
        form.isAql = templateData.isAql === true || templateData.isAql === 1;
        form.aqlLevel = templateData.aqlLevel || null;
        // 确保检验项目数据完整
        const inspectionItems = Array.isArray(templateData.InspectionItems)
          ? templateData.InspectionItems
          : Array.isArray(templateData.items)
            ? templateData.items
            : [];
        form.items = inspectionItems.map((item) => ({
          itemName: item.itemName || '',
          standard: item.standard || '',
          method: item.method || item.inspectionMethod || '目测',
          type: item.type || '',
          isCritical: normalizeBoolean(item.isCritical),
          dimensionValue: item.dimensionValue ?? null,
          toleranceUpper: item.toleranceUpper ?? null,
          toleranceLower: item.toleranceLower ?? null,
          id: item.id ?? null,
          reuseItemId: item.id ?? null,
        }));
        closeCurrentDetail(row.id);
        dialogVisible.value = true;
      } else {
        ElMessage.error('获取模板详情失败');
      }
    } catch (error) {
      if (!fromDetail || (viewDialogVisible.value && request === viewRequest))
        ElMessage.error(`获取模板详情失败: ${getApiErrorMessage(error)}`);
    } finally {
      operationLoading.value = false;
    }
  };
  // 查看模板
  const handleView = async (row) => {
    if (operationLoading.value || dialogVisible.value) return;
    const request = ++viewRequest;
    viewDialogVisible.value = true;
    viewLoading.value = true;
    try {
      const response = await qualityApi.getTemplate(row.id);
      if (request !== viewRequest || !viewDialogVisible.value) return;
      // axios 拦截器已自动解包，response.data 是模板详情数据
      const templateData = response.data;
      if (templateData) {
        // 预加载详情中的物料至 materialsMap
        cacheMaterialDetails(templateData.materialDetails);

        // 确保模板数据正确
        const rawItems = templateData.InspectionItems || templateData.items || [];
        currentTemplate.value = {
          ...templateData,
          items: rawItems.map((item) => ({
            ...item,
            itemName: item.itemName || '',
            item_name: item.itemName || '',
            standard: item.standard || '',
            method: item.method || item.inspection_method || item.inspectionMethod || '目测',
            inspection_method:
              item.method || item.inspection_method || item.inspectionMethod || '目测',
            type: item.type || 'other',
            isCritical: normalizeBoolean(item.isCritical ?? item.is_critical),
            dimensionValue: item.dimensionValue ?? item.dimension_value ?? null,
            dimension_value: item.dimensionValue ?? item.dimension_value ?? null,
            toleranceUpper: item.toleranceUpper ?? item.tolerance_upper ?? null,
            tolerance_upper: item.toleranceUpper ?? item.tolerance_upper ?? null,
            toleranceLower: item.toleranceLower ?? item.tolerance_lower ?? null,
            tolerance_lower: item.toleranceLower ?? item.tolerance_lower ?? null,
          })),
        };
        setCurrentViewTemplate(currentTemplate.value);
        viewReady = true;
        tableRef.value?.setCurrentRow?.(row);
      } else {
        throw new Error('获取模板详情失败');
      }
    } catch (error) {
      if (request === viewRequest && viewDialogVisible.value) {
        ElMessage.error(`获取模板详情失败: ${getApiErrorMessage(error)}`);
        if (!viewReady) viewDialogVisible.value = false;
      }
    } finally {
      if (request === viewRequest) viewLoading.value = false;
    }
  };

  const handleViewPrevious = () => {
    if (viewLoading.value || loading.value || operationLoading.value || dialogVisible.value) return;
    if (previousViewTemplate.value) handleView(previousViewTemplate.value);
  };

  const handleViewNext = () => {
    if (viewLoading.value || loading.value || operationLoading.value || dialogVisible.value) return;
    if (nextViewTemplate.value) handleView(nextViewTemplate.value);
  };

  const inspectionTemplateViewNavigation = computed(() => ({
    hasPrevious: hasPreviousViewTemplate.value,
    hasNext: hasNextViewTemplate.value,
    loading: viewLoading.value || loading.value || operationLoading.value || dialogVisible.value,
    previous: handleViewPrevious,
    next: handleViewNext,
  }));
  // 添加检验项
  const addItem = () => {
    form.items.push({
      itemName: '',
      standard: '',
      method: '',
      type: 'other',
      isCritical: false,
      dimensionValue: null,
      toleranceUpper: null,
      toleranceLower: null,
      id: null,
      reuseItemId: null,
    });
  };
  // 移除检验项
  const removeItem = (index) => {
    form.items.splice(index, 1);
  };
  // 提交表单
  const submitForm = async () => {
    if (operationLoading.value || !formRef.value) return;

    await formRef.value.validate(async (valid) => {
      if (valid && !operationLoading.value) {
        operationLoading.value = true;
        try {
          if (!isEdit.value && duplicateMaterialWarning.value) {
            handleWarning(duplicateMaterialWarning.value, 6000);
            return;
          }
          // 准备提交数据
          // 确保is_general是布尔值
          const isGeneralValue = normalizeBoolean(form.isGeneral);

          const formData = {
            templateCode: form.templateCode.trim(),
            templateName: form.templateName,
            inspectionType: form.inspectionType,
            isGeneral: isGeneralValue, // 明确使用布尔值true/false
            isDefault: isGeneralValue ? normalizeBoolean(form.isDefault) : false,
            priority: Number(form.priority) || 100,
            materialTypes: isGeneralValue ? [] : form.materialTypes, // 通用模板时清空物料
            materialType: isGeneralValue ? null : form.materialTypes[0] || null,
            materialName: form.materialName,
            version: form.version,
            description: form.description,
            isAql: form.isAql === true,
            aqlLevel: form.isAql ? form.aqlLevel : null,
            items: form.items.map((item) => {
              const itemData = {
                itemName: item.itemName,
                standard: item.standard,
                method: item.method,
                type: item.type || 'other',
                isCritical: item.isCritical === true,
                reuseItemId: item.reuseItemId,
              };

              // 所有检验类型都保留标准尺寸和公差字段；数值标准可能出现在
              // performance / safety 等类型中，来料检验会据此自动比较。
              itemData.dimensionValue = item.dimensionValue ?? null;
              itemData.toleranceUpper = item.toleranceUpper ?? null;
              itemData.toleranceLower = item.toleranceLower ?? null;

              return itemData;
            }),
          };

          // 使用统一的检验项验证函数
          const validation = validateInspectionItems(
            form.items.map((item) => ({
              item_name: item.itemName,
              standard: item.standard,
              method: item.method,
              type: item.type || 'other',
              dimension_value: item.dimensionValue,
            }))
          );
          if (!validation.valid) {
            if (validation.type === 'incomplete') {
              handleWarning(validation.message);
            } else if (validation.type === 'duplicate') {
              handleWarning(
                `${validation.message}：${validation.items.join(', ')}，请修改后再提交`,
                5000
              );
            } else if (validation.type === 'similar') {
              handleWarning(`${validation.message}：${validation.items.join(', ')}`, 6000);
            }
            return;
          }

          // 根据模式选择不同的API
          const response = isEdit.value
            ? await qualityApi.updateTemplate(form.id, formData)
            : await qualityApi.createTemplate(formData);
          // axios 拦截器已自动解包，检查响应是否存在即表示成功
          if (response.data !== undefined) {
            handleSuccess(isEdit.value ? '模板更新成功' : '模板创建成功');
            dialogVisible.value = false;
            fetchData(); // 刷新列表
          } else {
            handleWarning(isEdit.value ? '更新失败' : '创建失败');
          }
        } catch (error) {
          handleApiError(error, isEdit.value ? '更新模板' : '创建模板', { logError: false });
        } finally {
          operationLoading.value = false;
        }
      }
    });
  };
  // 处理更多操作
  const handleDropdownCommand = async (command, row) => {
    if (operationLoading.value || viewLoading.value) return;
    operationLoading.value = true;
    try {
      if (command === 'activate' || command === 'deactivate') {
        const status = command === 'activate' ? 'active' : 'inactive';
        const response = await qualityApi.updateTemplateStatus(row.id, status);
        // 后端可能返回 data: null，检查字段是否存在即可
        if (response.data !== undefined) {
          ElMessage.success(`模板${status === 'active' ? '启用' : '停用'}成功`);
          closeCurrentDetail(row.id);
          await fetchData();
        } else {
          ElMessage.error('操作失败');
        }
      } else if (command === 'copy') {
        const { value: templateCode } = await ElMessageBox.prompt(
          '请输入复制后新模板的模板编号',
          '复制检验模板',
          {
            confirmButtonText: '确认复制',
            cancelButtonText: '取消',
            inputPlaceholder: '请输入模板编号',
            inputValidator: (value) => {
              const code = String(value || '').trim();
              if (!code) return '请输入模板编号';
              if (code.length > 50) return '模板编号不能超过50个字符';
              return true;
            },
          }
        );
        const response = await qualityApi.copyTemplate(row.id, {
          templateCode: templateCode.trim(),
        });
        // 后端可能返回 data: null，检查字段是否存在即可
        if (response.data !== undefined) {
          ElMessage.success('模板复制成功');
          closeCurrentDetail(row.id);
          await fetchData();
        } else {
          ElMessage.error('复制失败');
        }
      } else if (command === 'delete') {
        await ElMessageBox.confirm('确定要删除该模板吗？', '提示', {
          confirmButtonText: '确定',
          cancelButtonText: '取消',
          type: 'warning',
        });
        const response = await qualityApi.deleteInspectionTemplate(row.id);
        if (response.data !== undefined) {
          ElMessage.success('模板删除成功');
          closeCurrentDetail(row.id);
          await fetchData();
        } else {
          ElMessage.error('删除失败');
        }
      }
    } catch (error) {
      if (error === 'cancel' || error === 'close') return;
      ElMessage.error(`操作失败: ${getApiErrorMessage(error)}`);
    } finally {
      operationLoading.value = false;
    }
  };
  // 打开检验标准选择器
  const openStandardSelector = (index) => {
    currentEditingIndex.value = index;
    standardSelectorVisible.value = true;
    searchStandards();
  };
  // 查询可复用的检验标准
  const searchStandards = async () => {
    const session = standardSession.begin();
    if (!session) return;
    try {
      const params = {
        keyword: standardSearch.keyword,
        method: standardSearch.method,
      };
      const response = await qualityApi.getReusableItems(params);
      if (!session.isCurrent()) return;
      // axios 拦截器已自动解包，response.data 直接是数据
      const responseData = response.data;
      if (responseData && Array.isArray(responseData)) {
        reusableStandards.value = responseData;
      } else if (responseData && responseData.rows) {
        reusableStandards.value = responseData.rows;
      } else if (responseData && responseData.list) {
        reusableStandards.value = responseData.list;
      } else {
        reusableStandards.value = [];
      }
      standardsReady = true;
    } catch (error) {
      if (!session.isCurrent()) return;
      ElMessage.error(`获取检验标准失败: ${getApiErrorMessage(error)}`);
      if (!standardsReady) standardSelectorVisible.value = false;
    } finally {
      session.finish();
    }
  };
  // 重置检验标准搜索
  const resetStandardSearch = () => {
    standardSearch.keyword = '';
    standardSearch.method = '';
    searchStandards();
  };
  // 选择检验标准
  const selectStandard = (row) => {
    if (currentEditingIndex.value >= 0 && currentEditingIndex.value < form.items.length) {
      // 复制选中的标准到当前编辑的项目
      form.items[currentEditingIndex.value].itemName = row.itemName;
      form.items[currentEditingIndex.value].standard = row.standard;
      form.items[currentEditingIndex.value].method = row.method || row.inspectionMethod || '目测';
      form.items[currentEditingIndex.value].type = row.type;
      form.items[currentEditingIndex.value].isCritical = normalizeBoolean(row.isCritical);
      form.items[currentEditingIndex.value].dimensionValue = row.dimensionValue ?? null;
      form.items[currentEditingIndex.value].toleranceUpper = row.toleranceUpper ?? null;
      form.items[currentEditingIndex.value].toleranceLower = row.toleranceLower ?? null;
      form.items[currentEditingIndex.value].reuseItemId = row.id ?? null;

      ElMessage.success('已选择标准');
      standardSelectorVisible.value = false;
    }
  };
  // 添加直接启用模板的方法
  const handleActivate = async (row) => {
    if (operationLoading.value || viewLoading.value) return;
    operationLoading.value = true;
    try {
      const response = await qualityApi.updateTemplateStatus(row.id, 'active');
      // 后端可能返回 data: null，检查字段是否存在即可
      if (response.data !== undefined) {
        ElMessage.success('模板启用成功');
        closeCurrentDetail(row.id);
        await fetchData();
      } else {
        ElMessage.error('操作失败');
      }
    } catch (error) {
      ElMessage.error(`启用失败: ${getApiErrorMessage(error)}`);
    } finally {
      operationLoading.value = false;
    }
  };
  // 打开添加标准对话框
  const openAddStandardDialog = () => {
    // 重置表单
    newStandardForm.item_name = '';
    newStandardForm.standard = '';
    newStandardForm.method = standardSearch.method || '';
    newStandardForm.type = 'other';
    newStandardForm.is_critical = false;
    newStandardForm.dimension_value = null;
    newStandardForm.tolerance_upper = null;
    newStandardForm.tolerance_lower = null;

    addStandardDialogVisible.value = true;
  };
  // 保存新标准
  const saveNewStandard = async () => {
    // 验证表单
    if (!newStandardForm.item_name || !newStandardForm.standard) {
      ElMessage.warning('请完整填写检验标准信息');
      return;
    }

    savingStandard.value = true;
    try {
      // 准备提交数据
      const submitData = {
        item_name: newStandardForm.item_name,
        standard: newStandardForm.standard,
        method: newStandardForm.method,
        type: newStandardForm.type,
        is_critical: newStandardForm.is_critical,
      };

      // 数值标准不局限于 dimension 类型，所有类型都保留可选尺寸/公差字段。
      submitData.dimension_value = newStandardForm.dimension_value;
      submitData.tolerance_upper = newStandardForm.tolerance_upper;
      submitData.tolerance_lower = newStandardForm.tolerance_lower;

      // 直接创建新的检验项目
      const response = await qualityApi.createReusableItem(submitData);
      // 后端可能返回 null，先检查字段是否存在
      const newStandard = response.data;
      if (newStandard !== undefined && newStandard !== null) {
        // 检查是新建还是已存在
        const isExisting = response._message && response._message.includes('已存在');
        if (isExisting) {
          // 标准已存在，提示用户并高亮显示
          ElMessage.warning({
            message: '该检验标准已存在，已为您定位',
            duration: 3000,
          });
        } else {
          // 新建成功
          ElMessage.success('检验标准添加成功');
        }
        addStandardDialogVisible.value = false;
        // 清空筛选条件，确保标准能被看到
        standardSearch.keyword = '';
        standardSearch.method = '';
        // 刷新检验标准列表
        await searchStandards();
        // 如果当前正在编辑检验项，自动选择该标准（无论是新建还是已存在）
        if (currentEditingIndex.value >= 0 && currentEditingIndex.value < form.items.length) {
          form.items[currentEditingIndex.value].itemName = newStandard.itemName;
          form.items[currentEditingIndex.value].standard = newStandard.standard;
          form.items[currentEditingIndex.value].method =
            newStandard.method || newStandard.inspectionMethod || '目测';
          form.items[currentEditingIndex.value].type = newStandard.type;
          form.items[currentEditingIndex.value].isCritical = normalizeBoolean(newStandard.isCritical);
          form.items[currentEditingIndex.value].dimensionValue = newStandard.dimensionValue ?? null;
          form.items[currentEditingIndex.value].toleranceUpper = newStandard.toleranceUpper ?? null;
          form.items[currentEditingIndex.value].toleranceLower = newStandard.toleranceLower ?? null;
          form.items[currentEditingIndex.value].reuseItemId = newStandard.id ?? null;
        }
      } else {
        ElMessage.error('添加检验标准失败');
      }
    } catch (error) {
      ElMessage.error(`添加检验标准失败: ${getApiErrorMessage(error)}`);
    } finally {
      savingStandard.value = false;
    }
  };
  // 处理通用模板变化
  const handleGeneralChange = (val) => {
    // 确保val是布尔值
    const isGeneral = val === true;

    // 确保form.isGeneral也是布尔值
    form.isGeneral = isGeneral;

    if (isGeneral) {
      // 如果选择了通用模板，清空物料选择
      form.materialTypes = [];
      form.materialType = null;
      form.materialName = '';
    } else {
      form.isDefault = false;
      // 如果取消了通用模板选择，可以保留之前的物料选择
      // 这里不清空物料选择，允许用户重新选择
    }
  };

  const {
    importDialogVisible,
    importActiveTab,
    importLoading,
    importSubmitting,
    presetDocxList,
    loadingPresets,
    uploadFileList,
    handleOpenImportDialog,
    handleFileUploadChange,
    handleParsePreset,
    handleDirectImportPreset,
    handleConfirmImport,
    handleJumpToExistingTemplate,
  } = useInspectionTemplateImport({
    parsedTemplateData,
    materialsList,
    fetchData,
    fetchOccupiedMaterials,
    searchKeyword,
    typeFilter,
    statusFilter,
    currentPage,
    handleView,
  });

  const batchActions = [
    {
      key: 'activate',
      label: '启用',
      type: 'success',
      permission: 'quality:templates:update',
      canRun: (row) => ['inactive', 'draft'].includes(row.status),
      execute: (row) => qualityApi.updateTemplateStatus(row.id, 'active'),
    },
    {
      key: 'deactivate',
      label: '停用',
      type: 'warning',
      permission: 'quality:templates:update',
      canRun: (row) => row.status === 'active',
      execute: (row) => qualityApi.updateTemplateStatus(row.id, 'inactive'),
    },
    {
      key: 'delete',
      label: '删除',
      type: 'danger',
      permission: 'quality:templates:delete',
      canRun: (row) => ['inactive', 'draft'].includes(row.status),
      execute: (row) => qualityApi.deleteInspectionTemplate(row.id),
    },
  ];

  return {
    viewType,
    searchKeyword,
    typeFilter,
    statusFilter,
    loading,
    tableRef,
    templateList,
    currentPage,
    pageSize,
    total,
    materialsList,
    loadingMaterials,
    materialsMap,
    materialPickerVisible,
    pickerSearchKeyword,
    pickerTableData,
    pickerLoading,
    pickerTotal,
    pickerPage,
    pickerPageSize,
    pickerSelectedRow,
    pickerSelectedIds,
    pickerInputRef,
    pickerTableRef,
    debouncedSearchMaterials,
    handleMaterialSelectFocus,
    isPickerRowSelectable,
    openMaterialPicker,
    onMaterialPickerOpened,
    fetchPickerMaterials,
    handlePickerSearch,
    handlePickerReset,
    handlePickerSelectionChange,
    handlePickerCurrentRowChange,
    handlePickerConfirmRow,
    handlePickerConfirmSelected,
    getTableMaterialCodes,
    handleMaterialChange,
    handleParsedMaterialChange,
    pickerOnlyUnconfigured,
    getPickerMaterialOccupiedInfo,
    pickerDisplayedTableData,
    duplicateMaterialWarning,
    importDuplicateWarning,
    dialogVisible,
    viewDialogVisible,
    isEdit,
    currentTemplate,
    formRef,
    form,
    aqlLevelOptions,
    rules,
    standardSelectorVisible,
    reusableStandards,
    loadingStandards,
    standardSearch,
    addStandardDialogVisible,
    newStandardForm,
    savingStandard,
    fetchData,
    getUserRealName,
    getStatusType,
    getStatusText,
    isGeneralTemplate,
    getItemsCount,
    formatDate,
    handleSearch,
    handleRefresh,
    handleSizeChange,
    handleCurrentChange,
    handleCreate,
    handleEdit,
    handleView,
    inspectionTemplateViewNavigation,
    addItem,
    removeItem,
    submitForm,
    handleDropdownCommand,
    openStandardSelector,
    searchStandards,
    resetStandardSearch,
    selectStandard,
    handleActivate,
    openAddStandardDialog,
    saveNewStandard,
    handleGeneralChange,
    parsedTemplateData,
    importDialogVisible,
    importActiveTab,
    importLoading,
    importSubmitting,
    presetDocxList,
    loadingPresets,
    uploadFileList,
    handleOpenImportDialog,
    handleFileUploadChange,
    handleParsePreset,
    handleDirectImportPreset,
    handleConfirmImport,
    handleJumpToExistingTemplate,
    batchActions,
  }
}
