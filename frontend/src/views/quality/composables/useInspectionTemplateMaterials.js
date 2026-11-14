import { ref, watch, computed, nextTick } from 'vue'
import { debounce } from 'lodash-es'
import { ElMessage } from 'element-plus/es/components/message/index'
import { baseDataApi, qualityApi } from '@/api'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { parsePaginatedData } from '@/utils/responseParser'
import {
  SEARCH_CONFIG,
  mapMaterialData,
  searchMaterials as performSearchMaterials,
} from '@/utils/searchConfig'
import {
  parseMaterialTypes,
  normalizePickerMaterial,
  materialIdKey,
  dedupeMaterialIds,
} from './inspectionTemplateHelpers'

export function useInspectionTemplateMaterials({
  pageRequestScope,
  loadingMaterials,
  form,
  isEdit,
  parsedTemplateData,
  formRef,
}) {
  const materialsList = ref([]);

  const materialsMap = ref({});

  const cacheMaterialDetails = (details) => {
    if (!Array.isArray(details)) return;
    details.forEach((material) => {
      if (material && material.id && !materialsMap.value[material.id]) {
        materialsMap.value[material.id] = {
          name: material.name,
          code: material.code,
          specs: material.specs || material.specification || '',
        };
      }
    });
  };
  // 物料选择弹窗（与 BOM 新增页的双击选择方案保持一致）
  const materialPickerVisible = ref(false);
  const pickerTarget = ref('form');
  const pickerSearchKeyword = ref('');
  const pickerTableData = ref([]);
  const pickerLoading = ref(false);
  const pickerSession = useDialogLoadSession(materialPickerVisible, pickerLoading);
  let pickerReady = false;
  watch(
    materialPickerVisible,
    (visible) => {
      if (!visible) pickerReady = false;
    },
    { flush: 'sync' }
  );
  const pickerTotal = ref(0);
  const pickerPage = ref(1);
  const pickerPageSize = ref(50);
  const pickerSelectedRow = ref(null);
  // 弹窗内的勾选状态：保留已关联物料，并支持跨页累计本次勾选。
  const pickerSelectedIds = ref([]);
  const pickerExistingIds = ref(new Set());
  const pickerSelectionMap = ref({});
  const pickerSyncingSelection = ref(false);
  const pickerInputRef = ref(null);
  const pickerTableRef = ref(null);

  const searchProducts = async (query, isCurrent) => {
    if (!isCurrent()) return;
    loadingMaterials.value = true;

    try {
      const keyword = String(query || '').trim();
      const resultItems = await performSearchMaterials(baseDataApi, keyword, {
        pageSize: SEARCH_CONFIG.REMOTE_SEARCH_PAGE_SIZE,
        includeAll: true,
      });

      if (isCurrent()) {
        const mapped = mapMaterialData(resultItems);
        materialsList.value = mapped.map((item) => ({
          value: item.id,
          label: `${item.code} - ${item.name}`,
          name: item.name,
          code: item.code,
          specs: item.specification || item.specs || '',
        }));

        // 合并新物料到映射中，避免重复请求单条数据
        resultItems.forEach((item) => {
          materialsMap.value[item.id] = {
            name: item.name,
            code: item.code,
            specs: item.specs || item.specification || '',
          };
        });
      }
    } catch {
      if (isCurrent()) {
        materialsList.value = [];
      }
    } finally {
      if (isCurrent()) {
        loadingMaterials.value = false;
      }
    }
  };
  const debouncedMaterialSearch = debounce(searchProducts, SEARCH_CONFIG.SEARCH_DEBOUNCE_DELAY);
  const debouncedSearchMaterials = (query) => {
    const isCurrent = pageRequestScope.start('materials');
    if (isCurrent()) debouncedMaterialSearch(query, isCurrent);
  };
  const handleMaterialSelectFocus = () => {
    if (materialsList.value.length === 0) {
      debouncedSearchMaterials('');
    }
  };
  const fetchMaterialsList = async (query = '') => {
    if (query === true) {
      debouncedSearchMaterials('');
      return;
    }
    debouncedSearchMaterials(query);
  };

  const rememberPickerMaterial = (material) => {
    const normalized = normalizePickerMaterial(material);
    if (materialIdKey(normalized.id) === '') return;

    materialsMap.value[normalized.id] = {
      name: normalized.name,
      code: normalized.code,
      specs: normalized.specs,
    };

    const exists = materialsList.value.some((item) => String(item.value) === String(normalized.id));
    if (!exists) {
      materialsList.value.push({
        value: normalized.id,
        label: normalized.code,
        name: normalized.name,
        code: normalized.code,
        specs: normalized.specs,
      });
    }
  };

  const getPickerTarget = () => (pickerTarget.value === 'parsed' ? parsedTemplateData.value : form);

  // 兼容历史模板只保存单个 materialType 的情况。
  const getTargetMaterialIds = (target) => {
    const materialTypes = dedupeMaterialIds(target?.materialTypes);
    return materialTypes.length > 0 ? materialTypes : dedupeMaterialIds(target?.materialType);
  };

  // 已添加的物料只读勾选；已被生效模板占用的物料禁用勾选，避免重复创建
  const isPickerRowSelectable = (row) => {
    if (!row || !row.id) return false;
    if (pickerExistingIds.value.has(materialIdKey(row?.id))) return false;
    const occupied = getPickerMaterialOccupiedInfo(row.id);
    if (occupied) {
      if (isEdit.value && pickerTarget.value === 'form' && form.id === occupied.templateId) {
        return true;
      }
      return false;
    }
    return true;
  };

  // 双击“适用物料”输入区域打开物料分页选择器。
  const openMaterialPicker = (target = 'form') => {
    if (target === 'form' && form.isGeneral) return;
    if (target === 'parsed' && !parsedTemplateData.value) return;

    pickerTarget.value = target;
    pickerSearchKeyword.value = '';
    pickerPage.value = 1;
    pickerSelectedRow.value = null;
    const currentTarget = getPickerTarget();
    const existingIds = getTargetMaterialIds(currentTarget);
    pickerExistingIds.value = new Set(existingIds.map(materialIdKey));
    pickerSelectedIds.value = existingIds;
    pickerSelectionMap.value = {};
    materialPickerVisible.value = true;
    fetchPickerMaterials();
  };

  const onMaterialPickerOpened = () => {
    nextTick(() => pickerInputRef.value?.focus?.());
    pickerTableRef.value?.setCurrentRow?.(pickerSelectedRow.value);
    syncPickerTableSelection();
  };

  const syncPickerTableSelection = async (isCurrent = () => materialPickerVisible.value) => {
    await nextTick();
    if (!isCurrent()) return;
    const table = pickerTableRef.value;
    if (!table) return;

    pickerSyncingSelection.value = true;
    try {
      table.clearSelection?.();
      const selectedKeys = new Set(pickerSelectedIds.value.map(materialIdKey));
      const nextMap = { ...pickerSelectionMap.value };

      pickerTableData.value.forEach((row) => {
        const key = materialIdKey(row?.id);
        if (!key) return;
        if (selectedKeys.has(key)) {
          // toggleRowSelection 默认忽略 selectable，能够把历史已选物料显示为勾选状态。
          table.toggleRowSelection?.(row, true);
          nextMap[key] = row;
        } else if (!pickerExistingIds.value.has(key)) {
          delete nextMap[key];
        }
      });

      pickerSelectionMap.value = nextMap;
    } finally {
      pickerSyncingSelection.value = false;
    }
  };

  const fetchPickerMaterials = async () => {
    const session = pickerSession.begin();
    if (!session) return;
    try {
      const response = await baseDataApi.getMaterials({
        keyword: pickerSearchKeyword.value?.trim() || undefined,
        page: pickerPage.value,
        pageSize: pickerPageSize.value,
        status: 1,
      });
      if (!session.isCurrent()) return;
      const { list, total: listTotal } = parsePaginatedData(response);
      pickerTableData.value = Array.isArray(list) ? list.map(normalizePickerMaterial) : [];
      pickerTotal.value = Number(listTotal) || 0;
      pickerReady = true;

      // 缓存当前页的已勾选行，翻页后仍可一次性确认全部选择。
      const selectedKeys = new Set(pickerSelectedIds.value.map(materialIdKey));
      const nextMap = { ...pickerSelectionMap.value };
      pickerTableData.value.forEach((row) => {
        const key = materialIdKey(row?.id);
        if (key && selectedKeys.has(key)) nextMap[key] = row;
      });
      pickerSelectionMap.value = nextMap;

      // 与 BOM 弹窗一致：精确匹配优先，否则默认高亮第一条。
      if (pickerTableData.value.length > 0) {
        const keyword = pickerSearchKeyword.value?.trim();
        const exactMatch = keyword
          ? pickerTableData.value.find((material) => material.code === keyword)
          : null;
        const target = exactMatch || pickerTableData.value[0];
        pickerSelectedRow.value = target;
        await nextTick();
        if (!session.isCurrent()) return;
        pickerTableRef.value?.setCurrentRow?.(target);
      } else {
        pickerSelectedRow.value = null;
      }
      await syncPickerTableSelection(session.isCurrent);
    } catch (error) {
      if (!session.isCurrent()) return;
      console.error('获取物料列表失败:', error);
      ElMessage.error('获取物料列表失败');
      if (!pickerReady) materialPickerVisible.value = false;
    } finally {
      session.finish();
    }
  };

  const handlePickerSearch = () => {
    pickerPage.value = 1;
    fetchPickerMaterials();
  };

  const handlePickerReset = () => {
    pickerSearchKeyword.value = '';
    pickerPage.value = 1;
    fetchPickerMaterials();
  };

  const handlePickerSelectionChange = (selection = []) => {
    if (pickerSyncingSelection.value) return;

    const selectedKeys = new Set(selection.map((row) => materialIdKey(row?.id)).filter(Boolean));
    const nextIds = dedupeMaterialIds(pickerSelectedIds.value);
    const nextMap = { ...pickerSelectionMap.value };

    // 只更新当前页，避免翻页或搜索时丢掉其他页已经勾选的物料。
    pickerTableData.value.forEach((row) => {
      const key = materialIdKey(row?.id);
      if (!key) return;

      if (selectedKeys.has(key)) {
        if (!nextIds.some((id) => materialIdKey(id) === key)) {
          nextIds.push(row.id);
        }
        nextMap[key] = row;
      } else if (!pickerExistingIds.value.has(key)) {
        const index = nextIds.findIndex((id) => materialIdKey(id) === key);
        if (index >= 0) nextIds.splice(index, 1);
        delete nextMap[key];
      }
    });

    pickerSelectedIds.value = nextIds;
    pickerSelectionMap.value = nextMap;
  };

  const handlePickerCurrentRowChange = (row) => {
    pickerSelectedRow.value = row || null;
  };

  const handlePickerConfirmRow = (row) => {
    const target = getPickerTarget();
    if (!row || !target) return;

    const material = normalizePickerMaterial(row);
    const selectedIds = getTargetMaterialIds(target);
    const alreadySelected = selectedIds.some((id) => String(id) === String(material.id));

    if (alreadySelected) {
      materialPickerVisible.value = false;
      ElMessage.warning(`物料 ${material.code} 已在适用物料列表中`);
      return;
    }

    const occupied = getPickerMaterialOccupiedInfo(material.id);
    if (
      occupied &&
      !(isEdit.value && pickerTarget.value === 'form' && form.id === occupied.templateId)
    ) {
      ElMessage.warning(
        `物料 ${material.code} 已存在生效中的检验模板「${occupied.templateName} (${occupied.templateCode})」，不可重复选择！`
      );
      return;
    }

    target.materialTypes = [...selectedIds, material.id];
    target.materialType = target.materialTypes[0] || null;
    rememberPickerMaterial(material);

    if (pickerTarget.value === 'form') {
      handleMaterialChange(target.materialTypes);
      formRef.value?.validateField?.('materialTypes', () => {});
    } else {
      target.materialName = material.name || '';
    }

    materialPickerVisible.value = false;
    ElMessage.success(`已选择物料: ${material.code} (${material.name})`);
  };

  const handlePickerConfirmSelected = () => {
    const target = getPickerTarget();
    if (!target) return;

    const selectedIds = dedupeMaterialIds(pickerSelectedIds.value);
    if (selectedIds.length === 0) {
      ElMessage.warning('请至少勾选一个物料');
      return;
    }

    const currentIds = getTargetMaterialIds(target);
    const currentKeys = new Set(currentIds.map(materialIdKey));
    const newIds = selectedIds.filter((id) => !currentKeys.has(materialIdKey(id)));

    if (newIds.length === 0) {
      // 即使本次没有新增，也把历史重复/旧单值整理成唯一的数组格式。
      target.materialTypes = currentIds;
      target.materialType = currentIds[0] || null;
      materialPickerVisible.value = false;
      ElMessage.info('没有新增物料，已保留原有选择');
      return;
    }

    target.materialTypes = [...currentIds, ...newIds];
    target.materialType = target.materialTypes[0] || null;

    const selectedRows = newIds
      .map((id) => {
        const key = materialIdKey(id);
        return (
          pickerSelectionMap.value[key] ||
          pickerTableData.value.find((row) => materialIdKey(row?.id) === key)
        );
      })
      .filter(Boolean);
    selectedRows.forEach(rememberPickerMaterial);

    if (pickerTarget.value === 'form') {
      handleMaterialChange(target.materialTypes);
      formRef.value?.validateField?.('materialTypes', () => {});
    } else if (selectedRows[0]) {
      target.materialName = selectedRows[0].name || target.materialName || '';
    }

    materialPickerVisible.value = false;
    ElMessage.success(`已新增 ${newIds.length} 个适用物料`);
  };
  // ====== 物料弹窗选择（结束） ======

  // 根据ID获取物料编码（纯同步版本，用于表格显示与映射查找）
  const getMaterialCodeById = (id) => {
    if (!id) return '';
    // 1. 从映射中查找物料信息
    const material = materialsMap.value[id];
    if (material) {
      return material.code || material.name || '';
    }
    // 2. 从列表中查找
    const materialInList = materialsList.value.find(
      (item) => String(item.value ?? item.id) === String(id)
    );
    if (materialInList) {
      return materialInList.code || materialInList.name || '';
    }
    return '';
  };

  // 根据多个ID获取物料编码（纯同步版本，支持传入模板对象优先提取已关联信息）
  const getMultipleMaterialCodes = (ids, template = null) => {
    if (template) {
      const details = template.materialDetails;
      if (Array.isArray(details) && details.length > 0) {
        const codes = details.map((m) => m.code || m.name || m.id).filter(Boolean);
        if (codes.length > 0) return codes.join('、');
      }
      if (template.materialCode) {
        return template.materialCode;
      }
    }
    if (!ids || (Array.isArray(ids) && ids.length === 0)) return '未指定';
    const materialIds = Array.isArray(ids) ? ids : [ids];
    const codes = materialIds
      .map((id) => getMaterialCodeById(id))
      .filter((code) => code !== '' && code !== '未指定');
    if (codes.length === 0) return '未指定';
    return codes.join('、');
  };

  // 获取表格中显示的物料编码（纯同步纯函数，支持新旧格式与预加载数据）
  const getTableMaterialCodes = (row) => {
    if (!row) return '未指定';
    // 1. 优先使用后端预加载的详细信息，避免闪烁
    const details = row.materialDetails;
    if (Array.isArray(details) && details.length > 0) {
      const codes = details.map((m) => m.code || m.name || m.id).filter(Boolean);
      if (codes.length > 0) return codes.join('、');
    }

    // 2. 兼容直接绑定的物料编码
    if (row.materialCode) {
      return row.materialCode;
    }

    // 3. 优先使用新的 materialTypes 字段
    if (row.materialTypes) {
      const materialIds = parseMaterialTypes(row.materialTypes);
      if (materialIds.length > 0) {
        const codeStr = getMultipleMaterialCodes(materialIds, row);
        if (codeStr && codeStr !== '未指定') return codeStr;
      }
    }

    // 4. 兼容旧的 materialType 字段
    if (row.materialType) {
      const code = getMaterialCodeById(row.materialType);
      if (code) return code;
    }

    return '未指定';
  };
  // 物料选择改变时的处理
  const handleMaterialChange = (values) => {
    // 处理多选值，确保都是数组
    if (!Array.isArray(values)) {
      values = [values].filter(Boolean);
    }

    // 设置单个material_type为第一个值（兼容旧代码）
    form.materialType = values.length > 0 ? values[0] : '';

    // 获取第一个物料的名称（兼容旧代码）
    if (values.length > 0) {
      const firstMaterial = materialsList.value.find(
        (item) => String(item.value) === String(values[0])
      );
      if (firstMaterial) {
        form.materialName = firstMaterial.name;
      }
    } else {
      form.materialName = '';
    }
  };

  // 导入预览区的多选物料同步兼容字段。
  const handleParsedMaterialChange = (values) => {
    const target = parsedTemplateData.value;
    if (!target) return;

    const normalizedValues = Array.isArray(values)
      ? values.filter(Boolean)
      : [values].filter(Boolean);
    target.materialTypes = normalizedValues;
    target.materialType = normalizedValues[0] || null;

    const firstMaterial = materialsList.value.find(
      (item) => String(item.value) === String(normalizedValues[0])
    );
    target.materialName = firstMaterial?.name || '';
  };

  const occupiedMaterialMap = ref({});
  const occupiedMaterialsList = ref([]);
  const loadingOccupied = ref(false);
  const pickerOnlyUnconfigured = ref(false);

  const fetchOccupiedMaterials = async () => {
    loadingOccupied.value = true;
    try {
      const res = await qualityApi.getOccupiedMaterials();
      const data = res?.data?.data || res?.data || {};
      occupiedMaterialMap.value = data.map || {};
      occupiedMaterialsList.value = data.list || [];
    } catch (error) {
      console.error('获取模板绑定物料映射失败:', error);
    } finally {
      loadingOccupied.value = false;
    }
  };

  const getFormMaterialOccupiedInfo = (materialId) => {
    if (!materialId) return null;
    const inspectionType = form.inspectionType || 'incoming';
    const key = `${inspectionType}_${materialId}`;
    return occupiedMaterialMap.value[key] || null;
  };

  const getParsedMaterialOccupiedInfo = (materialId) => {
    if (!materialId || !parsedTemplateData.value) return null;
    const inspectionType = parsedTemplateData.value.inspectionType || 'incoming';
    const key = `${inspectionType}_${materialId}`;
    return occupiedMaterialMap.value[key] || null;
  };

  const getPickerMaterialOccupiedInfo = (materialId) => {
    if (!materialId) return null;
    const inspectionType =
      pickerTarget.value === 'parsed'
        ? parsedTemplateData.value?.inspectionType || 'incoming'
        : form.inspectionType || 'incoming';
    const key = `${inspectionType}_${materialId}`;
    return occupiedMaterialMap.value[key] || null;
  };

  const pickerDisplayedTableData = computed(() => {
    if (!pickerOnlyUnconfigured.value) return pickerTableData.value;
    return pickerTableData.value.filter((row) => !getPickerMaterialOccupiedInfo(row?.id));
  });

  // 防重校验：新建模板时检测所选物料是否已存在同类型的启用模板（全量实时校验）
  const duplicateMaterialWarning = computed(() => {
    if (isEdit.value || form.isGeneral || !form.materialTypes || form.materialTypes.length === 0) {
      return '';
    }
    const cleanSelectedIds = form.materialTypes
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0);
    if (cleanSelectedIds.length === 0) return '';

    for (const matId of cleanSelectedIds) {
      const occupied = getFormMaterialOccupiedInfo(matId);
      if (occupied) {
        const mat = materialsMap.value[matId];
        const matLabel = mat ? `「${mat.code} ${mat.name}」` : `ID=${matId}`;
        const typeLabel =
          form.inspectionType === 'incoming'
            ? '来料检验'
            : form.inspectionType === 'process'
              ? '过程检验'
              : form.inspectionType === 'final'
                ? '成品检验'
                : '首件检验';
        return `所选物料 ${matLabel} 已存在生效中的${typeLabel}模板「${occupied.templateName} (${occupied.templateCode})」，请勿重复新建！如需调整标准，请直接在列表中编辑该模板。`;
      }
    }
    return '';
  });

  // 防重校验：导入文档时检测匹配物料是否已有生效模板（全量实时校验并提供跳转）
  const importDuplicateWarning = computed(() => {
    if (
      !parsedTemplateData.value ||
      !parsedTemplateData.value.materialTypes ||
      parsedTemplateData.value.materialTypes.length === 0
    ) {
      return null;
    }
    const importMatIds = parsedTemplateData.value.materialTypes
      .map(Number)
      .filter((id) => Number.isInteger(id) && id > 0);
    if (importMatIds.length === 0) return null;

    for (const matId of importMatIds) {
      const occupied = getParsedMaterialOccupiedInfo(matId);
      if (occupied) {
        const mat =
          materialsMap.value[matId] ||
          (parsedTemplateData.value.materialDetails || []).find((m) => m.id === matId);
        const matLabel = mat ? `「${mat.code} ${mat.name}」` : `ID=${matId}`;
        const typeLabel =
          parsedTemplateData.value.inspectionType === 'incoming'
            ? '来料检验'
            : parsedTemplateData.value.inspectionType === 'process'
              ? '过程检验'
              : parsedTemplateData.value.inspectionType === 'final'
                ? '成品检验'
                : '首件检验';
        return {
          message: `检测到匹配物料 ${matLabel} 已存在生效中的${typeLabel}模板「${occupied.templateName} (${occupied.templateCode})」，系统已开启防重保护，禁止重复导入！`,
          occupiedTemplate: occupied,
        };
      }
    }
    return null;
  });

  return {
    materialsList,
    materialsMap,
    cacheMaterialDetails,
    materialPickerVisible,
    pickerTarget,
    pickerSearchKeyword,
    pickerTableData,
    pickerLoading,
    pickerTotal,
    pickerPage,
    pickerPageSize,
    pickerSelectedRow,
    pickerSelectedIds,
    pickerExistingIds,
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
    getMaterialCodeById,
    getMultipleMaterialCodes,
    getTableMaterialCodes,
    handleMaterialChange,
    handleParsedMaterialChange,
    loadingOccupied,
    pickerOnlyUnconfigured,
    fetchOccupiedMaterials,
    getPickerMaterialOccupiedInfo,
    pickerDisplayedTableData,
    duplicateMaterialWarning,
    importDuplicateWarning,
  }
}
