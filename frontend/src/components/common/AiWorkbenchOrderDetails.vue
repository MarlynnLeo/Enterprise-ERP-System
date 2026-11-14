<template>
  <AiWorkbenchFormFrame :model-value="modelValue" :title="`编辑${label}明细`" :loading="saving">
    <p v-if="error" class="order-details-error" role="alert">{{ error }}</p>
    <p v-if="readonly" class="order-details-note">当前明细只读。</p>
    <p
      v-if="kind === 'purchase-requisition' && baseline && baseline.status !== 'draft'"
      class="order-details-note"
    >
      保存后采购申请按原业务流程回到草稿状态。
    </p>
    <div class="order-details-table-wrap" tabindex="0" aria-label="单据完整明细">
      <table class="order-details-table">
        <thead>
          <tr>
            <th>
              <input
                type="checkbox"
                :checked="allSelected"
                :disabled="disabled || !rows.length"
                aria-label="选择全部明细"
                data-testid="select-all"
                @change="selectAll($event.target.checked)"
              />
            </th>
            <th>物料</th>
            <th>名称</th>
            <th>规格</th>
            <th>单位</th>
            <th>数量</th>
            <template v-if="hasPrices"
              ><th>单价</th>
              <th>税率 (%)</th>
              <th>金额</th></template
            >
          </tr>
        </thead>
        <tbody>
          <tr v-for="(row, index) in rows" :key="row._workbenchKey">
            <td>
              <input
                type="checkbox"
                :checked="selected.has(row._workbenchKey)"
                :disabled="disabled"
                :aria-label="`选择第 ${index + 1} 行`"
                :data-testid="`select-${index}`"
                @change="selectRow(row, $event.target.checked)"
              />
            </td>
            <td class="order-material-cell">
              <el-autocomplete
                v-model="row.materialDisplay"
                :disabled="disabled"
                :trigger-on-focus="false"
                :fetch-suggestions="(query, callback) => searchRowMaterials(row, query, callback)"
                :aria-label="`第 ${index + 1} 行物料`"
                :data-testid="`material-${index}`"
                placeholder="输入编码、名称或型号"
                clearable
                @update:model-value="handleMaterialInput(row, $event)"
                @select="selectMaterial(row, $event)"
              />
            </td>
            <td>{{ row.materialName || '—' }}</td>
            <td>{{ row.specification || '—' }}</td>
            <td>{{ row.unit || '—' }}</td>
            <td>
              <input
                v-model="row.quantity"
                type="number"
                min="0"
                :step="kind === 'sales-order' ? 1 : 'any'"
                :inputmode="kind === 'sales-order' ? 'numeric' : 'decimal'"
                :disabled="disabled"
                :aria-label="`第 ${index + 1} 行数量`"
                :data-testid="`quantity-${index}`"
              />
            </td>
            <template v-if="hasPrices">
              <td>
                <input
                  v-model="row[priceField]"
                  type="number"
                  min="0"
                  step="any"
                  inputmode="decimal"
                  :disabled="disabled"
                  :aria-label="`第 ${index + 1} 行单价`"
                  :data-testid="`price-${index}`"
                />
              </td>
              <td>
                <input
                  :value="taxPercent(row)"
                  type="number"
                  min="0"
                  max="100"
                  step="any"
                  inputmode="decimal"
                  :disabled="disabled"
                  :aria-label="`第 ${index + 1} 行税率`"
                  :data-testid="`tax-${index}`"
                  @input="setTaxPercent(row, $event.target.value)"
                />
              </td>
              <td>{{ formatMoney(amounts.lines[index]?.amount) }}</td>
            </template>
          </tr>
          <tr v-if="!rows.length">
            <td :colspan="hasPrices ? 9 : 6">暂无明细</td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="order-details-note">完整明细：{{ rows.length }} 项</p>
    <p v-if="hasPrices" class="order-details-totals">
      未税金额 {{ formatMoney(amounts.subtotal) }} · 税额 {{ formatMoney(amounts.taxAmount) }} ·
      合计 {{ formatMoney(amounts.totalAmount) }}
    </p>
    <template #footer>
      <el-button :disabled="disabled" data-testid="add-line" @click="addLine">添加明细</el-button>
      <el-button
        type="danger"
        :disabled="disabled || !selected.size"
        data-testid="remove-selected"
        @click="removeSelected"
        >删除选中行</el-button
      >
      <el-button :disabled="saving" data-testid="cancel" @click="cancel">取消</el-button>
      <el-button
        type="primary"
        :loading="saving"
        :disabled="disabled"
        data-testid="save"
        @click="save"
        >保存</el-button
      >
    </template>
  </AiWorkbenchFormFrame>
</template>

<script setup>
import { computed, onScopeDispose, ref, watch } from 'vue';
import { ElAutocomplete } from 'element-plus/es/components/autocomplete/index';
import { ElButton } from 'element-plus/es/components/button/index';
import { ElMessage } from 'element-plus/es/components/message/index';
import AiWorkbenchFormFrame from './AiWorkbenchFormFrame.vue';
import { baseDataApi } from '@/api/baseData';
import { purchaseApi } from '@/api/purchase';
import { searchMaterials } from '@/utils/searchConfig';
import { parseResponseData } from '@/utils/responseParser';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { useFinanceStore } from '@/stores/finance';
import {
  assertCompleteWorkbenchOrder,
  canEditWorkbenchOrder,
  createWorkbenchOrderItem,
  loadWorkbenchOrder,
  saveWorkbenchOrder,
  workbenchOrderAmounts,
  workbenchOrderItems,
  workbenchOrderLabel,
  workbenchOrderNumber,
  workbenchOrderTaxRate,
} from '@/utils/aiWorkbenchOrderDetails';

const props = defineProps({
  modelValue: { type: Boolean, default: false },
  kind: { type: String, default: '' },
  editData: { type: Object, default: null },
  readonly: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue', 'success']);
const finance = useFinanceStore();
const baseline = ref(null);
const rows = ref([]);
const selected = ref(new Set());
const saving = ref(false);
const closing = ref(false);
const error = ref('');
const materialRequests = new WeakMap();
let session = 0;
let rowKey = 0;
const label = computed(() => workbenchOrderLabel(props.kind));
const hasPrices = computed(() => props.kind !== 'purchase-requisition');
const priceField = computed(() => (props.kind === 'sales-order' ? 'unitPrice' : 'price'));
const defaultTaxRate = computed(() =>
  workbenchOrderTaxRate(baseline.value?.taxRate, finance.defaultVATRate ?? 0.13)
);
const disabled = computed(
  () =>
    props.readonly ||
    saving.value ||
    closing.value ||
    !baseline.value ||
    !canEditWorkbenchOrder(props.kind, props.editData)
);
const allSelected = computed(
  () => rows.value.length > 0 && rows.value.every((row) => selected.value.has(row._workbenchKey))
);
const amounts = computed(() => workbenchOrderAmounts(props.kind, rows.value, defaultTaxRate.value));
const materialLabel = (row) =>
  [row.materialCode || row.code, row.materialName || row.name, row.specification || row.specs]
    .filter(Boolean)
    .join(' · ');
const makeRow = (row) => {
  const materialDisplay = materialLabel(row);
  return {
    ...row,
    _workbenchKey: `${session}:${++rowKey}`,
    materialDisplay,
    _resolvedMaterialDisplay: materialDisplay,
  };
};

watch(
  () => [props.modelValue, props.kind, props.editData],
  () => {
    session++;
    baseline.value = null;
    rows.value = [];
    selected.value = new Set();
    error.value = '';
    closing.value = false;
    if (!props.modelValue) return;
    try {
      assertCompleteWorkbenchOrder(props.kind, props.editData);
      baseline.value = JSON.parse(JSON.stringify(props.editData));
      rows.value = workbenchOrderItems(props.kind, baseline.value).map(makeRow);
    } catch (caught) {
      error.value = caught.message;
    }
  },
  { immediate: true }
);
onScopeDispose(() => {
  session++;
});

function selectRow(row, checked) {
  if (disabled.value) return;
  const next = new Set(selected.value);
  if (checked) next.add(row._workbenchKey);
  else next.delete(row._workbenchKey);
  selected.value = next;
}
function selectAll(checked) {
  if (!disabled.value)
    selected.value = new Set(checked ? rows.value.map((row) => row._workbenchKey) : []);
}
function addLine() {
  if (!disabled.value)
    rows.value.push(makeRow(createWorkbenchOrderItem(props.kind, defaultTaxRate.value)));
}
function removeSelected() {
  if (disabled.value) return;
  rows.value = rows.value.filter((row) => !selected.value.has(row._workbenchKey));
  selected.value = new Set();
}
function taxPercent(row) {
  const rate = workbenchOrderTaxRate(row.taxRate, defaultTaxRate.value);
  return rate === null ? '' : Number((rate * 100).toFixed(6));
}
function setTaxPercent(row, value) {
  if (!disabled.value) row.taxRate = value === '' ? '' : Number(value) / 100;
}
function formatMoney(value) {
  return value === null || value === undefined
    ? '—'
    : Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
const priceMetadata = [
  'priceSource',
  'metalSymbol',
  'metalPrice',
  'metalPriceMin',
  'metalPriceMax',
  'metalPriceBandLabel',
  'metalPriceSchemeId',
  'metalPriceItemId',
];
function setMetadata(row, key, value) {
  row[key] = value;
  const snake = key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  if (Object.hasOwn(row, snake)) row[snake] = value;
}
function handleMaterialInput(row, value) {
  if (disabled.value || value === row._resolvedMaterialDisplay) return;
  materialRequests.delete(row);
  Object.assign(row, {
    materialId: null,
    materialCode: '',
    materialName: '',
    specification: '',
    unit: '',
    unitId: null,
    price: null,
    unitPrice: null,
  });
  priceMetadata.forEach((key) => setMetadata(row, key, null));
}
async function searchRowMaterials(row, query, callback) {
  if (disabled.value || !query.trim()) {
    callback([]);
    return;
  }
  const request = { session, query };
  materialRequests.set(row, request);
  try {
    const results = await searchMaterials(baseDataApi, query);
    const current =
      request.session === session &&
      materialRequests.get(row) === request &&
      props.modelValue &&
      rows.value.includes(row);
    callback(current ? results.map((item) => ({ ...item, value: materialLabel(item) })) : []);
  } catch {
    callback([]);
  }
}
async function selectMaterial(row, item) {
  if (disabled.value || !rows.value.includes(row)) return;
  Object.assign(row, {
    materialId: item.id,
    materialCode: item.code || item.materialCode || '',
    materialName: item.name || item.materialName || '',
    specification: item.specs || item.specification || '',
    unit: item.unitName || item.unit || '',
    unitId: item.unitId ?? null,
    taxRate: workbenchOrderTaxRate(item.taxRate, defaultTaxRate.value),
  });
  row.materialDisplay = materialLabel(row);
  row._resolvedMaterialDisplay = row.materialDisplay;
  if (props.kind === 'purchase-requisition') return;
  row.price = null;
  row.unitPrice = null;
  priceMetadata.forEach((key) => setMetadata(row, key, null));
  if (props.kind === 'sales-order') {
    const price = workbenchOrderNumber(item.price ?? item.salePrice ?? item.salesPrice);
    if (price !== null && price > 0) row.unitPrice = price;
    return;
  }
  const request = { session, materialId: row.materialId, price: row.price };
  materialRequests.set(row, request);
  const current = () =>
    !disabled.value &&
    request.session === session &&
    materialRequests.get(row) === request &&
    rows.value.includes(row) &&
    row.materialId === request.materialId &&
    Object.is(row.price, request.price);
  try {
    const response = await purchaseApi.getLatestPrice({
      materialId: item.id,
      supplierId: baseline.value.supplierId || item.supplierId || '',
    });
    if (!current()) return;
    const info = parseResponseData(response, {});
    const sources = [
      'supplier_metal_range',
      'supplier_history',
      'supplier_receipt_history',
      'other_supplier_history',
      'material_cost',
    ];
    if (
      info &&
      Number(info.price) > 0 &&
      info.autoFill !== false &&
      sources.includes(info.source)
    ) {
      row.price = info.price;
      priceMetadata.forEach((key) =>
        setMetadata(row, key, key === 'priceSource' ? info.source : (info[key] ?? null))
      );
    }
  } catch {
    if (!current()) return;
    const price = workbenchOrderNumber(item.costPrice);
    if (price !== null && price > 0) row.price = price;
  }
}
function cancel() {
  if (saving.value) return;
  session++;
  closing.value = true;
  emit('update:modelValue', false);
}
async function save() {
  if (disabled.value) return;
  const request = { session, kind: props.kind, id: baseline.value.id };
  error.value = '';
  saving.value = true;
  let committed = false;
  let record;
  try {
    record = await saveWorkbenchOrder(request.kind, baseline.value, rows.value, {
      expectedId: props.editData?.id,
      readonly: props.readonly,
      defaultTaxRate: defaultTaxRate.value,
    });
    committed = true;
    try {
      assertCompleteWorkbenchOrder(request.kind, record, request.id);
    } catch {
      record = await loadWorkbenchOrder(request.kind, request.id);
    }
  } catch (caught) {
    if (!committed) {
      if (request.session === session)
        error.value = getApiErrorMessage(caught, caught.message || '保存明细失败');
      return;
    }
    record = undefined;
    ElMessage.warning('明细已保存，重新读取失败，请刷新查看');
  } finally {
    saving.value = false;
  }
  emit('success', { kind: request.kind, id: request.id, ...(record ? { record } : {}) });
  if (request.session === session) {
    closing.value = true;
    emit('update:modelValue', false);
  }
  if (record) ElMessage.success(`${workbenchOrderLabel(request.kind)}明细已保存`);
}
</script>

<style scoped>
.order-details-table-wrap {
  max-width: 100%;
  max-height: 540px;
  overflow: auto;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
}
.order-details-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
}
th,
td {
  padding: 8px 10px;
  text-align: left;
  border-bottom: 1px solid var(--color-border-base, #e2e8f0);
  white-space: nowrap;
}
th {
  background: var(--color-bg-section, #f8fafc);
}
.order-material-cell {
  min-width: 270px;
}
td > input[type='number'] {
  width: 105px;
  padding: 6px 8px;
  border: 1px solid var(--color-border-base, #cbd5e1);
  border-radius: 4px;
  background: var(--color-bg-base, #fff);
  color: var(--color-text-primary, #1e293b);
  font: inherit;
}
input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}
input:focus-visible,
.order-details-table-wrap:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: 2px;
}
.order-details-note,
.order-details-totals {
  margin: 10px 0;
  color: var(--color-text-secondary, #64748b);
  font-size: 12px;
  line-height: 1.6;
}
.order-details-error {
  color: var(--color-danger, #b91c1c);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.order-details-totals {
  font-variant-numeric: tabular-nums;
}
</style>
