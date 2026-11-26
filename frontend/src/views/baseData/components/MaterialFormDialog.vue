<template>
  <AppDialog
    :model-value="modelValue"
    @update:model-value="handleVisibilityChange"
    :title="title"
    mode="form"
    wide
    :show-close="!submitting"
    :close-on-click-modal="!submitting"
    :close-on-press-escape="!submitting"
    @close="handleClose"
    @closed="!modelValue && resetForm()"
  >
    <el-form :model="form" :disabled="submitting" :rules="rules" ref="formRef" label-width="95px">
      <!-- 物料大类和物料编码 -->
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="物料大类" prop="categoryId">
            <el-cascader
              v-model="productCategoryCascaderValue"
              :options="productCategoryOptions"
              :props="{
                value: 'id',
                label: 'displayName',
                children: 'children',
                checkStrictly: true,
                emitPath: false,
              }"
              placeholder="请选择物料大类（支持搜索）"
              clearable
              filterable
              :filter-method="cascaderFilterMethod"
              :debounce="300"
              class="w-full"
              @change="handleCascaderChange"
            />
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="物料编码" prop="code">
            <div class="material-code-field">
              <el-input
                v-model="form.code"
                placeholder="选择大类自动生成"
                class="material-code-input"
              />
              <el-button
                type="primary"
                class="material-code-btn"
                :disabled="!form.categoryId"
                @click="regenerateMaterialCode"
                title="重新生成编码"
              >
                <el-icon><Refresh /></el-icon>
              </el-button>
            </div>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 物料名称、物料类型、单位 -->
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="物料名称" prop="name">
            <el-input v-model="form.name" placeholder="请输入物料名称"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="物料类型" prop="materialType">
            <el-select v-model="form.materialType" placeholder="请选择物料类型" class="w-full">
              <el-option
                v-for="item in materialTypeOptions"
                :key="item.value"
                :label="item.label"
                :value="item.value"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="单位" prop="unitId">
            <el-select v-model="form.unitId" placeholder="请选择单位" class="w-full">
              <el-option
                v-for="item in unitOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 检验方式、物料来源、库位 -->
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="检验方式" prop="inspectionMethodId">
            <el-select
              v-model="form.inspectionMethodId"
              placeholder="请选择检验方式"
              clearable
              class="w-full"
            >
              <el-option
                v-for="item in inspectionMethodOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="物料来源" prop="materialSourceId">
            <el-select v-model="form.materialSourceId" placeholder="请选择物料来源" class="w-full">
              <el-option
                v-for="item in materialSourceOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
                <span class="option-row--split">
                  <span class="option-code">{{ item.name }}</span>
                  <span class="option-name">{{ getSourceTypeLabel(item.type) }}</span>
                </span>
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="库位">
            <el-input v-model="form.locationDetail" placeholder="请输入库位" clearable />
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 规格型号、材料、供应商 -->
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="规格型号">
            <el-input v-model="form.specs" placeholder="请输入规格型号"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="材料" prop="material">
            <el-input v-model="form.material" placeholder="请输入材料/材质" clearable></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="供应商" prop="supplierId">
            <el-select
              v-model="form.supplierId"
              placeholder="请输入供应商名称或编码搜索"
              clearable
              filterable
              remote
              reserve-keyword
              :remote-method="debouncedSearchSuppliers"
              :loading="supplierLoading"
              class="w-full"
            >
              <el-option
                v-for="item in filteredSupplierOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
                <span class="option-row--split">
                  <span class="option-code">{{ item.name }}</span>
                  <span class="option-name">{{ item.code }}</span>
                </span>
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 生产组、色号 -->
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="生产组" prop="productionGroupId">
            <el-select
              v-model="form.productionGroupId"
              placeholder="请选择生产组"
              clearable
              class="w-full"
            >
              <el-option
                v-for="item in productionGroupOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
                <span class="option-row--split">
                  <span class="option-code">{{ item.name }}</span>
                  <span class="option-name">{{ item.code }}</span>
                </span>
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="色号">
            <el-input v-model="form.colorCode" placeholder="请输入色号"></el-input>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 仓库、物料负责人 -->
      <el-row :gutter="16">
        <el-col :span="12">
          <el-form-item label="仓库" prop="locationId">
            <el-select v-model="form.locationId" placeholder="请选择仓库" class="w-full">
              <el-option
                v-for="item in locationOptions"
                :key="item.id"
                :label="item.name"
                :value="item.id"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="12">
          <el-form-item label="物料负责人">
            <el-select
              v-model="form.managerId"
              placeholder="请选择仓库人员"
              clearable
              filterable
              class="w-full"
            >
              <el-option
                v-for="item in managerOptions"
                :key="item.id"
                :label="item.realName || item.username"
                :value="item.id"
              />
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 销售价格、采购成本、安全库存 -->
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="销售价格">
            <el-input v-if="canMaintainPrice" v-model="form.price" placeholder="0.00" />
            <el-input v-else :model-value="canViewPrice ? form.price : '***'" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="采购成本">
            <el-input
              v-if="canViewPrice || canMaintainPrice"
              v-model="form.costPrice"
              placeholder="0.00"
              disabled
            >
              <template #suffix>
                <el-tooltip content="采购入库时自动更新">
                  <el-icon><InfoFilled /></el-icon>
                </el-tooltip>
              </template>
            </el-input>
            <el-input v-else model-value="***" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="安全库存">
            <el-input v-model="form.safetyStock" placeholder="0"></el-input>
          </el-form-item>
        </el-col>
      </el-row>

      <!-- 最小库存、最大库存、税率 -->
      <el-row :gutter="16">
        <el-col :span="8">
          <el-form-item label="最小库存">
            <el-input v-model="form.minStock" placeholder="0"></el-input>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="最大库存">
            <el-input v-model="form.maxStock" placeholder="0"></el-input>
          </el-form-item>
        </el-col>
        <el-col v-if="canMaintainPrice" :span="8">
          <el-form-item label="税率">
            <el-select v-model="form.taxRate" placeholder="请选择税率" class="w-full">
              <el-option
                v-for="rate in financeStore.vatRateOptions"
                :key="rate"
                :label="financeStore.formatTaxRate(rate)"
                :value="rate"
              >
              </el-option>
            </el-select>
          </el-form-item>
        </el-col>
      </el-row>

      <el-form-item label="备注">
        <el-input v-model="form.remark" placeholder="请输入备注" clearable></el-input>
      </el-form-item>

      <el-form-item label="上传附件">
        <el-upload
          :disabled="submitting"
          action="#"
          :auto-upload="false"
          :on-change="handleAttachmentChange"
          :on-remove="handleAttachmentRemove"
          :file-list="attachmentFileList"
          multiple
          :limit="5"
          accept=".jpg,.jpeg,.png,.pdf,.doc,.docx,.xls,.xlsx"
        >
          <el-button type="primary" size="small">
            <el-icon><Upload /></el-icon> 选择文件
          </el-button>
        </el-upload>
      </el-form-item>
    </el-form>
    <template #footer>
      <span class="dialog-footer">
        <el-button :disabled="submitting" @click="handleClose">取消</el-button>
        <el-button type="primary" @click="submitForm" :loading="submitting">确定</el-button>
      </span>
    </template>
  </AppDialog>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler';
import { ref, reactive, computed, watch, nextTick } from 'vue';
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch';
import { Refresh, InfoFilled, Upload } from '@element-plus/icons-vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { materialApi } from '@/api/material';
import { useFinanceStore } from '@/stores/finance';
import { MATERIAL_TYPE_OPTIONS, normalizeMaterialType } from '@/utils/materialTypes';
import { parseDataObject } from '@/utils/responseParser';
import { useDialogFormSession } from '@/composables/useDialogFormSession';

const financeStore = useFinanceStore();
financeStore.loadSettings();

const props = defineProps({
  modelValue: Boolean,
  title: String,
  editData: Object,
  productCategoryOptions: { type: Array, default: () => [] },
  inspectionMethodOptions: { type: Array, default: () => [] },
  materialSourceOptions: { type: Array, default: () => [] },
  unitOptions: { type: Array, default: () => [] },
  locationOptions: { type: Array, default: () => [] },
  productionGroupOptions: { type: Array, default: () => [] },
  managerOptions: { type: Array, default: () => [] },
  canMaintainPrice: { type: Boolean, default: false },
  canViewPrice: { type: Boolean, default: false },
});

const emit = defineEmits(['update:modelValue', 'success', 'search-suppliers']);

const formRef = ref(null);
const { submitting, beginSubmission, captureSession, invalidate } = useDialogFormSession(props);
let codeRequest = 0;
let supplierRequest = 0;
let attachmentRequest = 0;
const supplierLoading = ref(false);
const filteredSupplierOptions = ref([]);
const productCategoryCascaderValue = ref(null);
const materialTypeOptions = MATERIAL_TYPE_OPTIONS;

const isEdit = computed(() => !!props.editData?.id);
const isCopyMode = computed(() => !!props.editData && !props.editData.id);

const COPYABLE_FIELDS = [
  'name',
  'materialType',
  'material',
  'specs',
  'locationDetail',
  'colorCode',
  'unitId',
  'inspectionMethodId',
  'materialSourceId',
  'locationId',
  'managerId',
  'supplierId',
  'productionGroupId',
  'price',
  'costPrice',
  'safetyStock',
  'minStock',
  'maxStock',
  'taxRate',
  'remark',
];

const ID_FIELDS = [
  'productCategoryId',
  'categoryId',
  'inspectionMethodId',
  'materialSourceId',
  'unitId',
  'locationId',
  'managerId',
  'supplierId',
  'productionGroupId',
];

const toId = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : value;
};

const pickValue = (data, camelKey, snakeKey) => {
  if (!data) return undefined;
  if (data[camelKey] !== undefined) return data[camelKey];
  if (snakeKey && data[snakeKey] !== undefined) return data[snakeKey];
  return undefined;
};

const getSourceTypeLabel = (type) => {
  const labels = {
    internal: '内部',
    external: '外部',
    outsourced: '外协',
  };
  return labels[type] || type || '-';
};

const createEmptyForm = () => ({
  id: '',
  code: '',
  name: '',
  productCategoryId: null,
  categoryId: null,
  inspectionMethodId: null,
  materialSourceId: null,
  unitId: null,
  locationId: null,
  managerId: null,
  supplierId: null,
  productionGroupId: null,
  materialType: '',
  material: '',
  specs: '',
  locationDetail: '',
  colorCode: '',
  price: '',
  costPrice: '',
  safetyStock: '',
  minStock: '',
  maxStock: '',
  taxRate: financeStore.defaultVATRate,
  remark: '',
});

const form = reactive(createEmptyForm());

// 附件相关状态
const attachmentFileList = ref([]);
const removedAttachmentIds = ref([]);

// 附件选择
const handleAttachmentChange = (file, fileList) => {
  if (submitting.value) return;
  attachmentRequest += 1;
  attachmentFileList.value = fileList;
};

// 附件移除
const handleAttachmentRemove = (file, fileList) => {
  if (submitting.value) return;
  attachmentRequest += 1;
  if (file?.id && !removedAttachmentIds.value.includes(file.id)) {
    removedAttachmentIds.value.push(file.id);
  }
  attachmentFileList.value = fileList;
};

const rules = {
  name: [{ required: true, message: '请输入物料名称', trigger: 'blur' }],
  categoryId: [{ required: true, message: '请选择物料大类', trigger: 'change' }],
  code: [{ required: true, message: '请输入或生成物料编码', trigger: 'blur' }],
  unitId: [{ required: true, message: '请选择单位', trigger: 'change' }],
  materialType: [{ required: true, message: '请选择物料类型', trigger: 'change' }],
};

const seedSupplierOption = (data) => {
  const supplierId = toId(pickValue(data, 'supplierId', 'supplier_id'));
  const supplierName = pickValue(data, 'supplierName', 'supplier_name');
  const supplierCode = pickValue(data, 'supplierCode', 'supplier_code') || '';
  if (!supplierId) {
    return;
  }
  const exists = filteredSupplierOptions.value.some(
    (item) => Number(item.id) === Number(supplierId)
  );
  if (exists) return;
  filteredSupplierOptions.value = [
    {
      id: supplierId,
      name: supplierName || '未命名供应商',
      code: supplierCode,
    },
    ...filteredSupplierOptions.value,
  ];
};

const syncProductCategoryFromLeaf = (leafId) => {
  const categoryInfo = findCategoryPath(leafId, props.productCategoryOptions);
  if (!categoryInfo) {
    if (leafId) form.productCategoryId = leafId;
    return;
  }
  form.productCategoryId =
    categoryInfo.level3?.id || categoryInfo.level2?.id || categoryInfo.current?.id || leafId;
};

const applyMaterialFields = (data, fields) => {
  fields.forEach((key) => {
    const snakeKey = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
    const value = pickValue(data, key, snakeKey);
    if (value === undefined) return;
    if (ID_FIELDS.includes(key)) {
      form[key] = toId(value);
    } else if (key === 'materialType') {
      form[key] = normalizeMaterialType(value);
    } else {
      form[key] = value;
    }
  });
};

const fillFormData = (data) => {
  if (!data) {
    resetForm();
    return;
  }

  Object.assign(form, createEmptyForm());
  applyMaterialFields(data, Object.keys(form));
  form.id = data.id || '';

  if (!form.categoryId && form.productCategoryId) {
    form.categoryId = form.productCategoryId;
  }
  if (form.categoryId) {
    syncProductCategoryFromLeaf(form.categoryId);
  }

  seedSupplierOption(data);
  productCategoryCascaderValue.value = form.categoryId;

  if (!data.id && form.categoryId) {
    const isCurrent = captureSession();
    nextTick(() => {
      if (isCurrent()) regenerateMaterialCode();
    });
  }
  if (data.id) {
    removedAttachmentIds.value = [];
    loadExistingAttachments(data.id);
  } else {
    removedAttachmentIds.value = [];
    attachmentFileList.value = [];
  }
};

// 加载已有附件（编辑模式）
const loadExistingAttachments = async (materialId) => {
  const request = ++attachmentRequest;
  const isCurrent = captureSession();
  try {
    const res = await materialApi.getMaterialAttachments(materialId);
    if (!isCurrent() || request !== attachmentRequest || String(form.id) !== String(materialId))
      return;
    const list = res?.data || res;
    const items = Array.isArray(list) ? list : list?.data || [];
    attachmentFileList.value = items.map((a) => ({
      id: a.id,
      name: a.fileName || a.name || '附件',
      url: a.url || a.filePath,
      // 没有raw属性表示是已存在的附件，submitForm中会跳过上传
    }));
  } catch {
    if (isCurrent() && request === attachmentRequest && String(form.id) === String(materialId))
      attachmentFileList.value = [];
  }
};

const handleClose = () => {
  if (submitting.value || !props.modelValue) return;
  invalidate();
  emit('update:modelValue', false);
};
const handleVisibilityChange = (visible) => {
  if (!visible) handleClose();
  else emit('update:modelValue', true);
};

const resetForm = () => {
  attachmentRequest += 1;
  if (formRef.value) formRef.value.resetFields();
  Object.assign(form, createEmptyForm());
  filteredSupplierOptions.value = [];
  productCategoryCascaderValue.value = null;
  attachmentFileList.value = [];
  removedAttachmentIds.value = [];
  supplierLoading.value = false;
};

const buildSubmitPayload = () => {
  const payload = { ...form };
  delete payload.id;
  if (form.categoryId) {
    syncProductCategoryFromLeaf(form.categoryId);
    payload.categoryId = form.categoryId;
    payload.productCategoryId = form.productCategoryId;
  }
  const isMasked = (val) => val === '***' || (typeof val === 'string' && val.includes('*'));
  if (!props.canMaintainPrice || isMasked(payload.price)) delete payload.price;
  if (!props.canMaintainPrice || isMasked(payload.costPrice)) delete payload.costPrice;
  if (!props.canMaintainPrice || isMasked(payload.taxRate)) delete payload.taxRate;
  return payload;
};

// === Cascader 级联选择器逻辑 ===
// 搜索过滤方法：支持按编码和名称搜索
const cascaderFilterMethod = (node, keyword) => {
  const data = node.data;
  const kw = keyword.toLowerCase();
  return (
    (data.displayName && data.displayName.toLowerCase().includes(kw)) ||
    (data.name && data.name.toLowerCase().includes(kw)) ||
    (data.code && data.code.toLowerCase().includes(kw))
  );
};

const applyPreviousMaterial = (data) => {
  const keptCode = form.code;
  const keptCategoryId = form.categoryId;
  const keptProductCategoryId = form.productCategoryId;

  applyMaterialFields(data, COPYABLE_FIELDS);

  form.id = '';
  form.code = keptCode;
  form.categoryId = keptCategoryId;
  form.productCategoryId = keptProductCategoryId;
  seedSupplierOption(data);
};

const promptCopyPreviousMaterial = async (categoryId) => {
  const isCurrent = captureSession();
  const code = form.code;
  const canApply = () =>
    isCurrent() &&
    !submitting.value &&
    !isEdit.value &&
    form.categoryId === categoryId &&
    form.code === code;
  try {
    const res = await materialApi.getLatestMaterialByCategory({ categoryId });
    if (!canApply()) return;
    const previous = parseDataObject(res);
    if (!previous || !previous.id) return;

    const label = [previous.code, previous.name].filter(Boolean).join(' ');
    await ElMessageBox.confirm(
      `该大类下上一个物料是「${label}」。是否复制它的信息？`,
      '复制上一物料',
      {
        confirmButtonText: '是',
        cancelButtonText: '否',
        type: 'info',
        distinguishCancelAndClose: true,
      }
    );
    if (!canApply()) return;
    applyPreviousMaterial(previous);
    ElMessage.success(`已复制物料 ${label} 的信息，请核对后保存`);
  } catch (error) {
    if (!canApply()) return;
    if (error === 'cancel' || error === 'close') return;
    console.error('获取上一物料失败:', error);
  }
};

const handleCascaderChange = async (value) => {
  if (submitting.value || !props.modelValue) return;
  form.categoryId = value || null;
  if (value) {
    syncProductCategoryFromLeaf(value);
  } else {
    form.productCategoryId = null;
  }
  if (value && !isEdit.value) {
    const generated = await regenerateMaterialCode({ silent: true });
    if (generated && !isCopyMode.value) {
      await promptCopyPreviousMaterial(value);
    }
  }
};

watch(
  () => form.categoryId,
  (val) => {
    if (val !== productCategoryCascaderValue.value) {
      productCategoryCascaderValue.value = val;
    }
  },
  { immediate: true }
);

watch(
  () => props.productCategoryOptions,
  () => {
    if (props.modelValue && form.categoryId) {
      syncProductCategoryFromLeaf(form.categoryId);
      productCategoryCascaderValue.value = form.categoryId;
    }
  }
);

const findCategoryPath = (targetId, categories, path = []) => {
  if (targetId === null || targetId === undefined || targetId === '') return null;
  for (const category of categories) {
    const currentPath = [...path, category];

    if (Number(category.id) === Number(targetId)) {
      return {
        level1: currentPath[0] || null,
        level2: currentPath[1] || null,
        level3: currentPath[2] || null,
        current: category,
      };
    }

    if (category.children && category.children.length > 0) {
      const found = findCategoryPath(targetId, category.children, currentPath);
      if (found) return found;
    }
  }
  return null;
};

// 获取下一个物料序号
const getNextMaterialSequence = async (codePrefix) => {
  try {
    const response = await materialApi.getNextMaterialCode({ prefix: codePrefix });
    const responseData = response?.data || response;
    if (responseData?.nextSequence) {
      return responseData.nextSequence;
    }
    return 1;
  } catch (error) {
    console.error('获取下一个物料序号失败:', error);
    return 1;
  }
};

// 生成物料编码
const generateMaterialCode = async (selectedCategoryId) => {
  // 1. 找到选中的产品大类及其层级结构
  const categoryInfo = findCategoryPath(selectedCategoryId, props.productCategoryOptions);
  if (!categoryInfo) {
    throw new Error('未找到选中的产品大类信息');
  }

  // 2. 检查是否选择了至少2级目录
  if (!categoryInfo.level2) {
    throw new Error('请选择具体的2级产品大类，不能只选择1级大类');
  }

  // 3. 编码前缀：直接使用选中分类节点的数字编码（如 1052、100104）
  const codePrefix = categoryInfo.current.code || '';

  if (!codePrefix) {
    throw new Error('产品大类编码信息不完整');
  }

  // 4. 查询现有物料编码，找到下一个可用序号
  const nextSequence = await getNextMaterialSequence(codePrefix);

  // 5. 生成完整编码（分类编码 + 3位序号，如 1052001）
  const fullCode = codePrefix + nextSequence.toString().padStart(3, '0');

  return fullCode;
};

// 手动重新生成物料编码
const regenerateMaterialCode = async (options = {}) => {
  if (submitting.value || !props.modelValue || isEdit.value) return false;
  if (!form.categoryId) {
    if (!options.silent) ElMessage.warning('请先选择物料大类');
    return false;
  }

  const request = ++codeRequest;
  const isCurrent = captureSession();
  const categoryId = form.categoryId;
  const previousCode = form.code;
  const canApply = () =>
    isCurrent() &&
    request === codeRequest &&
    !submitting.value &&
    form.categoryId === categoryId &&
    form.code === previousCode;
  try {
    const generatedCode = await generateMaterialCode(categoryId);
    if (!canApply()) return false;
    if (generatedCode) {
      form.code = generatedCode;
      if (!options.silent) {
        ElMessage.success(`已生成物料编码: ${generatedCode}`);
      }
      return true;
    }
  } catch (error) {
    if (!canApply()) return false;
    console.error('生成物料编码失败:', error);
    ElMessage.error(getApiErrorMessage(error, '生成编码失败'));
  }
  return false;
};

const searchSuppliers = (query) => {
  if (submitting.value || !props.modelValue) return;
  const request = ++supplierRequest;
  const isCurrent = captureSession();
  supplierLoading.value = true;
  emit('search-suppliers', query, (options) => {
    if (!isCurrent() || request !== supplierRequest || submitting.value) return;
    const list = Array.isArray(options) ? options : [];
    const currentId = toId(form.supplierId);
    if (currentId && !list.some((item) => Number(item.id) === Number(currentId))) {
      const current = filteredSupplierOptions.value.find(
        (item) => Number(item.id) === Number(currentId)
      );
      filteredSupplierOptions.value = current ? [current, ...list] : list;
    } else {
      filteredSupplierOptions.value = list;
    }
    supplierLoading.value = false;
  });
};

const debouncedSearchSuppliers = createDebouncedRemoteSearch(searchSuppliers);

const submitForm = async () => {
  if (!formRef.value) return;
  const submission = beginSubmission();
  if (!submission) return;
  supplierLoading.value = false;
  supplierRequest += 1;
  try {
    const valid = await formRef.value.validate().catch(() => false);
    if (!valid || !submission.isCurrent()) return;
    let materialId = form.id;
    const editing = !!materialId;
    const payload = buildSubmitPayload();
    const pendingFiles = attachmentFileList.value
      .filter((file) => file.raw)
      .map((file) => ({ name: file.name, raw: file.raw }));
    const deleteIds = [...removedAttachmentIds.value];
    if (materialId) {
      await materialApi.updateMaterial(materialId, payload);
      if (deleteIds.length > 0) {
        let deleteFailures = 0;
        for (const attachmentId of deleteIds) {
          try {
            await materialApi.deleteMaterialAttachment(attachmentId);
          } catch (delErr) {
            deleteFailures += 1;
            console.error('删除附件失败:', attachmentId, delErr);
          }
        }
        removedAttachmentIds.value = [];
        if (submission.isCurrent() && deleteFailures > 0) {
          ElMessage.warning(`${deleteFailures} 个旧附件删除失败或无删除权限`);
        }
      }
    } else {
      const res = await materialApi.createMaterial(payload);
      const resData = res?.data || res;
      materialId = resData?.id || resData?.data?.id;
    }

    if (materialId && pendingFiles.length > 0) {
      let uploadedCount = 0;
      for (const fileItem of pendingFiles) {
        try {
          const formData = new FormData();
          formData.append('file', fileItem.raw);
          await materialApi.uploadMaterialAttachment(materialId, formData);
          uploadedCount++;
        } catch (uploadErr) {
          console.error('附件上传失败:', fileItem.name, uploadErr);
        }
      }
      if (submission.isCurrent() && uploadedCount > 0)
        ElMessage.success(`已上传 ${uploadedCount} 个附件`);
      if (submission.isCurrent() && uploadedCount < pendingFiles.length)
        ElMessage.warning(`${pendingFiles.length - uploadedCount} 个附件上传失败`);
    }

    if (!submission.isCurrent()) return;
    ElMessage.success(editing ? '更新成功' : '创建成功');
    submitting.value = false;
    handleClose();
    emit('success');
  } catch (error) {
    if (!submission.isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '操作失败'));
  } finally {
    submission.finish();
  }
};

watch(
  [() => props.modelValue, () => props.editData],
  ([visible, data]) => {
    if (!visible) return;
    resetForm();
    if (visible && data) fillFormData(data);
    const isCurrent = captureSession();
    nextTick(() => {
      if (isCurrent()) formRef.value?.clearValidate?.();
    });
  },
  { immediate: true, deep: true }
);
</script>

<style scoped>
.attachment-tip {
  font-size: 12px;
  color: var(--color-text-secondary);
}

/* 物料编码：输入框 + 刷新按钮，限制在表单项内容宽度内 */
.material-code-field {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  max-width: 100%;
  min-width: 0;
  box-sizing: border-box;
}
.material-code-field :deep(.material-code-input) {
  flex: 1 1 auto;
  min-width: 0;
  width: auto;
}
.material-code-field :deep(.material-code-input .el-input__wrapper) {
  width: 100%;
}
.material-code-btn {
  flex: 0 0 auto;
}

/* 表单项内容区防止 flex 子项把对话框撑宽 */
:deep(.el-form-item__content) {
  max-width: 100%;
  min-width: 0;
}
:deep(.w-full) {
  width: 100%;
  max-width: 100%;
}

/* 附件列表显示在按钮前面（左侧），而不是下方 */
:deep(.el-upload-list) {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-right: 8px;
  vertical-align: middle;
}
:deep(.el-form-item__content > .el-upload) {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
}
:deep(.el-upload-list__item) {
  margin-top: 0;
}
</style>
