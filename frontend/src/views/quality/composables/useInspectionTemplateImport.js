import { ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { qualityApi } from '@/api'
import { handleApiError } from '@/utils/errorHandler'
import {
  normalizeImportedInspectionItem,
  normalizeParsedInspectionTemplate,
} from '@/utils/inspectionTemplateImport'

export function useInspectionTemplateImport({
  parsedTemplateData,
  materialsList,
  fetchData,
  fetchOccupiedMaterials,
  searchKeyword,
  typeFilter,
  statusFilter,
  currentPage,
  handleView,
}) {
  const importDialogVisible = ref(false);
  const importActiveTab = ref('upload');
  const importLoading = ref(false);
  const importSubmitting = ref(false);
  const presetDocxList = ref([]);
  const loadingPresets = ref(false);

  const uploadFileList = ref([]);

  const appendImportedMaterialOptions = (details) => {
    if (!Array.isArray(details)) return;
    details.forEach((material) => {
      if (!materialsList.value.some((item) => item.value === material.id)) {
        materialsList.value.push({
          value: material.id,
          label: `${material.code} - ${material.name}`,
          code: material.code,
          name: material.name,
        });
      }
    });
  };

  const handleOpenImportDialog = async () => {
    importDialogVisible.value = true;
    parsedTemplateData.value = null;
    uploadFileList.value = [];
    importActiveTab.value = 'upload';
    await loadPresetDocxList();
  };

  const loadPresetDocxList = async () => {
    loadingPresets.value = true;
    try {
      const res = await qualityApi.getPresetDocxList();
      presetDocxList.value = res.data || res || [];
    } catch (err) {
      console.error('加载预置文档列表失败:', err);
    } finally {
      loadingPresets.value = false;
    }
  };

  const handleFileUploadChange = async (uploadFile) => {
    if (!uploadFile || !uploadFile.raw) return;
    const isDocx = uploadFile.raw.name.endsWith('.docx') || uploadFile.raw.type.includes('word');
    if (!isDocx) {
      ElMessage.error('仅支持上传 .docx 格式的 Word 检验记录单');
      uploadFileList.value = [];
      return;
    }

    const formData = new FormData();
    formData.append('file', uploadFile.raw);

    importLoading.value = true;
    try {
      const res = await qualityApi.parseDocxTemplate(formData);
      const data = normalizeParsedInspectionTemplate(res.data || res);
      parsedTemplateData.value = {
        ...data,
        isGeneral: false,
        priority: 100,
      };
      appendImportedMaterialOptions(data.materialDetails);
      ElMessage.success('Word 检验单解析成功，请在下方预览确认');
    } catch (error) {
      handleApiError(error, '解析 Word 检验单失败');
      parsedTemplateData.value = null;
    } finally {
      importLoading.value = false;
    }
  };

  const handleParsePreset = async (preset) => {
    importLoading.value = true;
    try {
      const res = await qualityApi.parsePresetDocx({
        fileName: preset.fileName,
      });
      const data = normalizeParsedInspectionTemplate(res.data || res);
      parsedTemplateData.value = {
        ...data,
        isGeneral: false,
        priority: 100,
      };
      appendImportedMaterialOptions(data.materialDetails);
      ElMessage.success(`预置文档「${preset.fileName}」解析成功，请在下方预览确认`);
    } catch (err) {
      handleApiError(err, '解析预置文档失败');
    } finally {
      importLoading.value = false;
    }
  };

  const handleDirectImportPreset = async (preset) => {
    try {
      const { value: templateCode } = await ElMessageBox.prompt(
        `请输入「${preset.fileName}」导入后的模板编号`,
        '填写模板编号',
        {
          confirmButtonText: '确认导入',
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
      importSubmitting.value = true;
      await qualityApi.importPresetDocx({
        fileName: preset.fileName,
        templateCode: templateCode.trim(),
      });
      ElMessage.success('检验模板导入创建成功');
      importDialogVisible.value = false;
      await fetchData();
    } catch (err) {
      if (err !== 'cancel' && err !== 'close') {
        handleApiError(err, '一键导入预置文档失败');
      }
    } finally {
      importSubmitting.value = false;
    }
  };

  const handleConfirmImport = async () => {
    if (!parsedTemplateData.value) return;
    if (!parsedTemplateData.value.templateCode?.trim()) {
      ElMessage.warning('请输入模板编号');
      return;
    }
    if (!parsedTemplateData.value.templateName?.trim()) {
      ElMessage.warning('请输入模板名称');
      return;
    }
    if (!parsedTemplateData.value.items || parsedTemplateData.value.items.length === 0) {
      ElMessage.warning('模板必须包含至少一个检验项目');
      return;
    }

    const normalizedItems = parsedTemplateData.value.items.map(normalizeImportedInspectionItem);

    importSubmitting.value = true;
    try {
      await qualityApi.importPresetDocx({
        customTemplateData: {
          ...parsedTemplateData.value,
          items: normalizedItems,
        },
      });
      ElMessage.success('检验模板导入成功');
      importDialogVisible.value = false;
      parsedTemplateData.value = null;
      uploadFileList.value = [];
      await fetchData();
      fetchOccupiedMaterials();
    } catch (error) {
      handleApiError(error, '创建导入模板失败');
    } finally {
      importSubmitting.value = false;
    }
  };

  const handleJumpToExistingTemplate = async (occupiedTemplate) => {
    if (!occupiedTemplate) return;
    importDialogVisible.value = false;
    searchKeyword.value = occupiedTemplate.templateCode;
    typeFilter.value = occupiedTemplate.inspectionType;
    statusFilter.value = 'active';
    currentPage.value = 1;
    await fetchData();
    if (occupiedTemplate.templateId) {
      handleView({ id: occupiedTemplate.templateId });
    }
  };

  return {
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
  }
}
