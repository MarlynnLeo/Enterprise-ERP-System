<!--
/**
 * ReceiptDialog.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <AppDialog
    v-model="dialogVisible"
    :title="dialogTitle"
    :mode="viewOnly ? 'view' : 'form'"
    width="850px"
    :before-close="handleClose"
    :detail-navigation="detailNavigation"
    :detail-source="viewOnly ? detailSource : null"
    :detail-record="viewOnly ? receiptRecord : null"
    :detail-loading="receiptLoading || detailLoading || processing"
    :loading="receiptLoading || processing"
  >
    <div v-if="viewOnly" class="receipt-view">
      <el-descriptions border :column="2" class="purchase-view-desc">
        <el-descriptions-item label="入库单号">{{ receiptForm.receiptNo || '-' }}</el-descriptions-item>
        <el-descriptions-item label="加工单号">{{ receiptForm.processingNo || '-' }}</el-descriptions-item>
        <el-descriptions-item label="入库日期">{{ formatDate(receiptForm.receiptDate) }}</el-descriptions-item>
        <el-descriptions-item label="加工厂">{{ receiptForm.supplierName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="入库仓库">{{ receiptForm.warehouseName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="操作员">{{ receiptForm.operator || '-' }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(receiptForm.status)">
            {{ getStatusLabel(receiptForm.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="入库总金额">
          <span class="total-amount-highlight">{{ formatPrice(calculateTotal()) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ receiptForm.remarks || '无' }}</el-descriptions-item>
      </el-descriptions>

      <el-divider content-position="center">入库成品明细</el-divider>
      <el-table :data="receiptForm.items" border class="w-full" table-layout="fixed">
        <el-table-column type="index" width="60" label="序号" />
        <el-table-column prop="productCode" label="成品编码" min-width="120" />
        <el-table-column prop="productName" label="成品名称" min-width="150" />
        <el-table-column prop="specification" label="规格" min-width="120" />
        <el-table-column prop="unit" label="单位" width="70" />
        <el-table-column prop="expectedQuantity" label="应收数量" width="100" />
        <el-table-column prop="arrivedQuantity" label="到货数量" width="100" />
        <el-table-column prop="actualQuantity" label="实收数量" width="100" />
        <el-table-column prop="unitPrice" label="加工单价" width="100">
          <template #default="{ row }">{{ formatPrice(row.unitPrice) }}</template>
        </el-table-column>
        <el-table-column prop="totalPrice" label="小计金额" width="120">
          <template #default="{ row }">{{ formatPrice(row.totalPrice) }}</template>
        </el-table-column>
      </el-table>

      <div class="view-total-section">
        <span class="total-label">入库总金额：</span>
        <span class="total-value">{{ formatPrice(calculateTotal()) }}</span>
      </div>
      <InventoryApprovalPanel
        v-if="receiptForm.id"
        source-type="outsourced_processing_receipt"
        :source-id="receiptForm.id || props.receiptId"
        :source-no="receiptForm.receiptNo"
        :active="props.visible && viewOnly && !receiptLoading"
        :prefetched="prefetchedReceiptApproval"
        @changed="handleApprovalChanged"
      />
    </div>

    <el-form v-else ref="receiptFormRef" :model="receiptForm" :rules="rules" label-width="100px" class="form-container">
      <!-- 基本信息 -->
      <el-card class="data-card">
        <template #header>
          <div class="card-header">
            <span>基本信息</span>
          </div>
        </template>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="加工单号" prop="processingId">
              <el-select
                v-if="!viewOnly && mode === 'create' && !props.processingId"
                v-model="receiptForm.processingId"
                filterable
                remote
                reserve-keyword
                placeholder="请搜索或选择加工单"
                :remote-method="debouncedLoadProcessingOrders"
                :loading="processingOrdersLoading"
                class="w-full"
                @change="handleSelectProcessingOrder"
              >
                <el-option
                  v-for="item in processingOrderOptions"
                  :key="item.id"
                  :label="`${item.processingNo} (${item.supplierName})`"
                  :value="item.id"
                />
              </el-select>
              <el-input
                v-else
                v-model="receiptForm.processingNo"
                placeholder="加工单号"
                :disabled="true"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="加工厂" prop="supplierName">
              <el-input
                v-model="receiptForm.supplierName"
                placeholder="加工厂"
                :disabled="true"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="入库日期" prop="receiptDate">
              <el-date-picker
                v-model="receiptForm.receiptDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
                :disabled="viewOnly"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="入库仓库">
              <el-input
                model-value="按成品物料默认仓库自动入库"
                disabled
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="操作员" prop="operator">
          <el-input
            v-model="receiptForm.operator"
            placeholder="请输入操作员"
            :disabled="viewOnly"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注" prop="remarks">
          <el-input
            v-model="receiptForm.remarks"
            type="textarea"
            :rows="2"
            placeholder="请输入备注信息"
            :disabled="viewOnly"
            class="w-full"
          />
        </el-form-item>
      </el-card>

      <!-- 成品明细 -->
      <el-card class="data-card">
        <template #header>
          <div class="card-header">
            <span>入库明细</span>
          </div>
        </template>

        <el-table :data="receiptForm.items" border class="w-full">
          <el-table-column type="index" width="50" label="序号" />
          <el-table-column prop="productCode" label="成品编码" min-width="120" />
          <el-table-column prop="productName" label="成品名称" min-width="150" />
          <el-table-column prop="specification" label="规格" min-width="120" />
          <el-table-column prop="unit" label="单位" width="80" />
          <el-table-column prop="expectedQuantity" label="应收数量" width="100">
            <template #default="scope">
              <span>{{ scope.row.expectedQuantity }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="actualQuantity" label="实收数量" width="120">
            <template #default="scope">
              <el-input-number
                v-if="!viewOnly"
                v-model="scope.row.actualQuantity"
                :min="0"
                :precision="2"
                controls-position="right"
                size="small"
                class="w-full"
                :disabled="mode === 'create'"
                @change="calculateRowTotal(scope.row)"
              />
              <span v-else>{{ scope.row.actualQuantity }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="unitPrice" label="加工单价" width="100">
            <template #default="scope">
              <span>{{ formatPrice(scope.row.unitPrice) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="totalPrice" label="小计金额" width="120">
            <template #default="scope">
              <span>{{ formatPrice(scope.row.totalPrice) }}</span>
            </template>
          </el-table-column>
        </el-table>

        <div class="total-section">
          <span class="total-label">入库总金额：</span>
          <span class="total-value">{{ formatPrice(calculateTotal()) }}</span>
        </div>
      </el-card>
    </el-form>

    <template #footer>
      <span class="dialog-footer">
        <el-button @click="handleClose">{{ viewOnly ? '关闭' : '取消' }}</el-button>
        <el-button v-if="!viewOnly" type="primary" @click="handleSubmit">
          {{ processing ? '保存中...' : '保存' }}
        </el-button>
      </span>
    </template>
    </AppDialog>
</template>

<script setup>
import { formatLocalDate } from '@/utils/format';

import { ref, computed, reactive, watch, onDeactivated, onBeforeUnmount } from 'vue';
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch';
import { ElMessage } from 'element-plus/es/components/message/index';
import { purchaseApi } from '@/api/purchase';
import { useAuthStore } from '@/stores/auth';
import { canMaintainMaterialPrices, MASKED_PRICE } from '@/utils/priceVisibility';
import { ensureValidId } from '@/utils/helpers/dataUtils'
import {
  loadOutsourcedReceiptProcessingOptions,
  searchOutsourcedReceiptProcessingOptions,
} from '@/utils/optionLoaders';
import { formatDate } from '@/utils/helpers/dateUtils';
import {
  getOutsourcedStatusText,
  getOutsourcedStatusColor
} from '@/constants/systemConstants';
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue';
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader';
import { getApiErrorMessage } from '@/utils/errorHandler'


const props = defineProps({
  visible: {
    type: Boolean,
    default: false
  },
  mode: {
    type: String,
    default: 'create', // create, edit, view
    validator: (value) => ['create', 'edit', 'view'].includes(value)
  },
  receiptId: {
    type: [Number, String],
    default: null
  },
  processingId: {
    type: [Number, String],
    default: null
  },
  detailSource: { type: Object, default: null },
  detailLoading: { type: Boolean, default: false }
});

const emit = defineEmits(['update:visible', 'success', 'loaded']);
const authStore = useAuthStore();
const isMaskedPrice = (value) => value === MASKED_PRICE;
const canUpdatePrice = computed(() =>
  typeof authStore?.hasPermission === 'function' &&
  canMaintainMaterialPrices((code) => authStore.hasPermission(code))
);

// 计算属性：对话框标题
const dialogTitle = computed(() => {
  switch (props.mode) {
    case 'create':
      return '创建委外入库单';
    case 'edit':
      return '编辑委外入库单';
    case 'view':
      return '查看委外入库单';
    default:
      return '委外入库单';
  }
});

// 计算属性：是否为只读模式
const viewOnly = computed(() => props.mode === 'view');
const detailNavigation = computed(() => viewOnly.value && receiptRecord.value
  ? props.detailSource?.getDetailNavigation?.(receiptRecord.value) || null : null);
const getStatusLabel = (status) => getOutsourcedStatusText(status);
const getStatusType = (status) => getOutsourcedStatusColor(status);

// 对话框显示状态
const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => {
    if (!val) invalidateDetailRequest();
    emit('update:visible', val);
  }
});

// 入库单表单
const receiptForm = reactive({
  id: null,
  receiptNo: '',
  processingId: null,
  processingNo: '',
  supplierId: null,
  supplierName: '',
  warehouseName: '',
  receiptDate: formatLocalDate(new Date()), // 当前日期
  operator: '',
  remarks: '',
  status: '',
  items: [] // 入库明细
});

// 表单校验规则
const rules = {
  processingId: [
    { required: true, message: '请选择委外加工单', trigger: 'change' }
  ],
  receiptDate: [
    { required: true, message: '请选择入库日期', trigger: 'blur' }
  ],
  operator: [
    { required: true, message: '请输入操作员', trigger: 'blur' }
  ]
};

// 表单引用
const receiptFormRef = ref(null);
// 处理中状态
const processing = ref(false);
const receiptLoading = ref(false);
const receiptRecord = ref(null);
const prefetchedReceiptApproval = ref(null);
let detailRequestSequence = 0;
const isCurrentDetailRequest = (request) => request === detailRequestSequence && props.visible;
const invalidateDetailRequest = () => { prefetchedReceiptApproval.value = null; detailRequestSequence += 1; receiptLoading.value = false; };

// 加工单选择相关状态
const processingOrderOptions = ref([]);
const processingOrdersLoading = ref(false);

// 加载加工中或已确认的委外加工单
const loadProcessingOrders = async (query = '') => {
  processingOrdersLoading.value = true;
  try {
    const list = query
      ? await searchOutsourcedReceiptProcessingOptions(query)
      : await loadOutsourcedReceiptProcessingOptions();
    processingOrderOptions.value = list
      .map(item => ({
        id: item.id,
        processingNo: item.processingNo,
        supplierName: item.supplierName || '未知厂商'
      }));
  } catch (error) {
    console.error('获取加工单列表失败:', error);
  } finally {
    processingOrdersLoading.value = false;
  }
};
const debouncedLoadProcessingOrders = createDebouncedRemoteSearch(loadProcessingOrders);

// 选择加工单时联动带出成品明细
const handleSelectProcessingOrder = (processingId) => {
  if (processingId) {
    loadProcessingDetailById(processingId);
  }
};

// 通过加工单ID加载成品明细与供应商信息
const loadProcessingDetailById = async (processingId) => {
  const request = ++detailRequestSequence;
  if (!processingId) return;
  receiptLoading.value = true;
  try {
    const response = await purchaseApi.outsourcedReceipts.getProcessingDetail(processingId);
    if (!isCurrentDetailRequest(request)) return;
    const data = response.data;

    receiptForm.processingId = ensureValidId(data.id);
    receiptForm.processingNo = data.processingNo || '';
    receiptForm.supplierId = data.supplierId;
    receiptForm.supplierName = data.supplierName;

    // 转换成品为入库单明细项
    receiptForm.items = (data.products || [])
      .map(normalizeProcessingProduct)
      .filter(item => item.expectedQuantity > 0);
  } catch (error) {
    if (!isCurrentDetailRequest(request)) return;
    console.error('获取加工单详情失败:', error);
    ElMessage.error('获取加工单详情失败');
  } finally {
    if (isCurrentDetailRequest(request)) receiptLoading.value = false;
  }
};

const toFiniteNumber = (value, fallback = 0) => {
  const numberValue = Number(value);
  return Number.isFinite(numberValue) ? numberValue : fallback;
};

const normalizeProcessingProduct = (product) => {
  const expectedQuantity = toFiniteNumber(product.receivableQuantity, toFiniteNumber(product.quantity));
  const masked = isMaskedPrice(product.unitPrice) || isMaskedPrice(product.totalPrice);
  const unitPrice = masked ? MASKED_PRICE : toFiniteNumber(product.unitPrice);

  return {
    productId: ensureValidId(product.productId),
    productCode: product.productCode || '',
    productName: product.productName || '',
    specification: product.specification || product.specs || '',
    unit: product.unit || '',
    unitId: ensureValidId(product.unitId),
    expectedQuantity,
    // 新建单只登记应收数量；实际到货通过列表中的“到货”动作登记并触发 IQC。
    actualQuantity: 0,
    unitPrice,
    totalPrice: masked ? MASKED_PRICE : 0
  };
};

const normalizeReceiptItem = (item) => {
  const actualQuantity = toFiniteNumber(item.actualQuantity);
  const maskedPrice = isMaskedPrice(item.unitPrice);
  const unitPrice = maskedPrice ? MASKED_PRICE : toFiniteNumber(item.unitPrice);
  const maskedTotal = isMaskedPrice(item.totalPrice) || maskedPrice;

  return {
    productId: ensureValidId(item.productId),
    productCode: item.productCode || '',
    productName: item.productName || '',
    specification: item.specification || item.specs || '',
    unit: item.unit || '',
    unitId: ensureValidId(item.unitId),
    expectedQuantity: toFiniteNumber(item.expectedQuantity),
    actualQuantity,
    arrivedQuantity: toFiniteNumber(item.arrivedQuantity, actualQuantity),
    unitPrice,
    totalPrice: maskedTotal ? MASKED_PRICE : toFiniteNumber(item.totalPrice, actualQuantity * unitPrice)
  };
};

// 计算行总价
const calculateRowTotal = (row) => {
  if (isMaskedPrice(row.unitPrice) || isMaskedPrice(row.totalPrice)) {
    row.totalPrice = MASKED_PRICE;
    return;
  }
  row.totalPrice = (parseFloat(row.actualQuantity) || 0) * (parseFloat(row.unitPrice) || 0);
};

// 计算总金额
const calculateTotal = () => {
  if (
    isMaskedPrice(receiptRecord.value?.totalAmount) ||
    isMaskedPrice(receiptRecord.value?.totalPrice) ||
    receiptForm.items.some((item) => isMaskedPrice(item.unitPrice) || isMaskedPrice(item.totalPrice))
  ) {
    return MASKED_PRICE;
  }
  return receiptForm.items.reduce((sum, item) => sum + (parseFloat(item.totalPrice) || 0), 0);
};

// 格式化价格
const formatPrice = (price) => {
  if (isMaskedPrice(price)) return MASKED_PRICE;
  const num = parseFloat(price ?? 0);
  return Number.isFinite(num) ? `¥ ${num.toFixed(2)}` : '¥ 0.00';
};

// 加载入库单详情
const loadReceiptDetail = async (receiptId = props.receiptId) => {
  const request = ++detailRequestSequence;
  if (!receiptId) return;

  receiptLoading.value = true;
  try {
    const response = await purchaseApi.outsourcedReceipts.getDetail(receiptId);
    if (!isCurrentDetailRequest(request)) return;
    // 拦截器已解包，response.data 就是业务数据
    const data = response.data;
    const approvalSnapshot = viewOnly.value
      ? await preloadInventoryApprovalSnapshot({
          canView: authStore.canViewInventoryApproval,
          user: authStore.user,
          revision: request,
          sourceType: 'outsourced_processing_receipt',
          sourceId: data.id || receiptId,
          sourceNo: data.receiptNo || '',
        })
      : null;
    if (!isCurrentDetailRequest(request)) return;
    prefetchedReceiptApproval.value = approvalSnapshot;

    // 填充表单数据，使用工具函数确保数据格式正确
    receiptForm.processingId = ensureValidId(data.processingId);
    receiptForm.id = data.id || receiptId;
    receiptForm.receiptNo = data.receiptNo || '';
    receiptForm.processingNo = data.processingNo || '';
    receiptForm.supplierId = ensureValidId(data.supplierId);
    receiptForm.supplierName = data.supplierName || '';
    receiptForm.warehouseName = data.warehouseName || '';
    receiptForm.receiptDate = data.receiptDate || formatLocalDate(new Date());
    receiptForm.operator = data.operator || '';
    receiptForm.remarks = data.remarks || '';
    receiptForm.status = data.status || '';
    receiptForm.items = (data.items || []).map(normalizeReceiptItem);
    const listRecord = props.detailSource?.getDetailRecord?.({ id: receiptId }) || {};
    receiptRecord.value = {
      ...listRecord,
      ...data,
      id: data.id || receiptId,
      approvalStatus: data.approvalStatus ?? data.approval_status ?? listRecord.approvalStatus ?? null,
      approvalDocumentId: data.approvalDocumentId ?? data.approval_document_id ?? listRecord.approvalDocumentId ?? null,
      arrivalRequired: ['1', 1, true].includes(data.arrivalRequired ?? data.arrival_required ?? listRecord.arrivalRequired)
    };
    emit('loaded', receiptRecord.value);
  } catch {
    if (!isCurrentDetailRequest(request)) return;
    ElMessage.error('获取入库单详情失败');
    if (!receiptRecord.value || !viewOnly.value) dialogVisible.value = false;
  } finally {
    if (isCurrentDetailRequest(request)) receiptLoading.value = false;
  }
};
defineExpose({ reload: loadReceiptDetail });

// 提交表单
const handleSubmit = async () => {
  if (
    !dialogVisible.value ||
    viewOnly.value ||
    !receiptFormRef.value ||
    receiptLoading.value ||
    processing.value
  )
    return;
  processing.value = true;
  try {
    const valid = await receiptFormRef.value.validate().catch(() => false);
    if (!valid) return;

    if (!receiptForm.items || receiptForm.items.length === 0) {
      ElMessage.error('入库单必须包含至少一项物料');
      return;
    }

    const shouldValidateUnitPrice = (item) =>
      canUpdatePrice.value && !isMaskedPrice(item.unitPrice);

    const isCreateMode = props.mode === 'create';
    const qtyField = isCreateMode ? 'expectedQuantity' : 'actualQuantity';
    const qtyLabel = isCreateMode ? '应收数量' : '实收数量';
    const isValidOptionalQuantity = (val) =>
      val === null || val === undefined || val === '' || (Number.isFinite(Number(val)) && Number(val) >= 0);
    const invalidIndex = receiptForm.items.findIndex(
      (item) =>
        !Number.isFinite(Number(item[qtyField])) ||
        Number(item[qtyField]) < 0 ||
        !isValidOptionalQuantity(item.expectedQuantity) ||
        !isValidOptionalQuantity(item.actualQuantity) ||
        (Number(item[qtyField]) > 0 &&
          (!item.productId ||
            (shouldValidateUnitPrice(item) &&
              (item.unitPrice === null ||
                item.unitPrice === undefined ||
                item.unitPrice === '' ||
                !Number.isFinite(Number(item.unitPrice)) ||
                Number(item.unitPrice) < 0))))
    );
    if (invalidIndex >= 0) {
      ElMessage.error(`第 ${invalidIndex + 1} 行入库明细无效，请检查产品、${qtyLabel}和单价`);
      return;
    }
    const receiptItems = receiptForm.items.filter((item) => Number(item[qtyField]) > 0);
    if (!receiptItems.length) {
      ElMessage.error(`请至少填写一项大于0的${qtyLabel}`);
      return;
    }
    const payload = {
      processingId: receiptForm.processingId,
      processingNo: receiptForm.processingNo,
      supplierId: receiptForm.supplierId,
      supplierName: receiptForm.supplierName,
      receiptDate: receiptForm.receiptDate,
      operator: receiptForm.operator,
      remarks: receiptForm.remarks,
      items: receiptItems.map((item) => {
        const includePrice =
          canUpdatePrice.value &&
          !isMaskedPrice(item.unitPrice) &&
          item.unitPrice !== null &&
          item.unitPrice !== undefined &&
          item.unitPrice !== '' &&
          Number.isFinite(Number(item.unitPrice));
        return {
          productId: item.productId,
          productCode: item.productCode,
          productName: item.productName,
          specification: item.specification || '',
          unit: item.unit || '',
          unitId: item.unitId,
          expectedQuantity: Number(item.expectedQuantity || 0),
          actualQuantity: Number(item.actualQuantity || 0),
          ...(includePrice ? { unitPrice: Number(item.unitPrice) } : {})
        };
      })
    };

    if (props.mode === 'create') {
      await purchaseApi.outsourcedReceipts.create(payload);
      ElMessage.success('创建委外入库单成功');
    } else if (props.mode === 'edit') {
      await purchaseApi.outsourcedReceipts.update(props.receiptId, payload);
      ElMessage.success('更新委外入库单成功');
    }

    dialogVisible.value = false;
    emit('success');
  } catch (error) {
    console.error('保存委外入库单失败:', error);
    ElMessage.error(getApiErrorMessage(error, '保存委外入库单失败'));
  } finally {
    processing.value = false;
  }
};

// 关闭对话框
const handleApprovalChanged = async () => {
  await loadReceiptDetail(receiptForm.id);
  emit('success');
};

const handleClose = () => {
  if (processing.value) return;
  dialogVisible.value = false;
};

// 来源深链会在初次挂载前打开弹窗，也可能在弹窗打开时切换单据。
watch(() => [props.visible, props.mode, props.receiptId, props.processingId], ([newVal, mode], previous = []) => {
  invalidateDetailRequest();
  if (newVal) {
    // Preserve the previous record while switching, and throughout the close animation.
    if (!previous[0] || mode === 'create' || previous[1] === 'create') {
      receiptRecord.value = null;
      Object.assign(receiptForm, {
      processingId: null,
      id: null,
      receiptNo: '',
      processingNo: '',
      supplierId: null,
      supplierName: '',
      warehouseName: '',
      receiptDate: formatLocalDate(new Date()),
      operator: '',
      remarks: '',
      status: '',
      items: []
      });
    }

    // 如果是创建模式且有加工单ID，加载加工单详情；否则加载加工单列表供选择
    if (props.mode === 'create') {
      if (props.processingId) {
        loadProcessingDetailById(props.processingId);
      } else {
        loadProcessingOrders();
      }
    }

    // 如果是编辑或查看模式，加载入库单详情
    if ((props.mode === 'edit' || props.mode === 'view') && props.receiptId) {
      loadReceiptDetail();
    }
  }
}, { immediate: true });
onDeactivated(() => { invalidateDetailRequest(); dialogVisible.value = false; });
onBeforeUnmount(invalidateDetailRequest);
</script>

<style scoped>
.form-container {
  margin-top: var(--spacing-lg);
}

.receipt-view {
  margin-top: var(--spacing-lg);
}


.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.total-section {
  text-align: right;
  margin-top: 15px;
  padding-right: 20px;
}

.total-label {
  font-weight: bold;
  margin-right: 10px;
}

.total-value {
  font-size: 18px;
  color: var(--color-danger);
  font-weight: bold;
}

.purchase-view-desc,
.purchase-view-desc :deep(.el-descriptions__body),
.purchase-view-desc :deep(.el-descriptions__table) {
  width: 100%;
}
.purchase-view-desc :deep(.el-descriptions__label) {
  width: 112px;
  min-width: 112px;
  white-space: nowrap;
}
.purchase-view-desc :deep(.el-descriptions__content) {
  min-width: 0;
  white-space: normal;
  word-break: break-word;
}

.total-amount-highlight {
  font-size: 16px;
  font-weight: bold;
  color: var(--color-danger);
}

.view-total-section {
  margin-top: 20px;
  text-align: right;
  padding-right: 15px;
}

:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
