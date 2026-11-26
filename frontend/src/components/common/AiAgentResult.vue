<template>
  <section
    v-for="(panel, panelIndex) in panels"
    :key="panelIndex"
    class="ai-result-panel"
    :class="{ 'is-workbench': mode === 'workbench' }"
  >
    <header class="ai-result-header">
      <h4>{{ panel.title }}</h4>
      <span :class="['ai-result-status', panel.state.tone]">{{ panel.state.label }}</span>
      <button
        v-if="workbenchFallbackActions[panelIndex]"
        type="button"
        class="ai-result-action ai-workbench-document-action"
        @click="$emit('navigate', workbenchFallbackActions[panelIndex].route)"
      >查看单据 →</button>
    </header>
    <p v-if="panel.error" class="ai-result-error" role="status">{{ panel.error }}</p>
    <p v-if="panel.queryScope" class="ai-result-note ai-query-scope">查询条件：{{ panel.queryScope }}</p>
    <p v-if="panel.repeatedQueryCount > 1" class="ai-result-note">相同条件与结果返回 {{ panel.repeatedQueryCount }} 次。</p>
    <template v-if="!panel.error || panel.tables.length">
      <p v-if="panel.message && !panel.error">{{ panel.message }}</p>
      <AiAgentBomResult
        v-if="panel.bom"
        :card="panel.bom"
        :mode="mode"
        :actions="panel.actions"
        :show-navigation="showNavigationActions"
        :show-workbench="showWorkbench && mode !== 'workbench' && panels.length === 1"
        @navigate="$emit('navigate', $event)"
        @workbench="$emit('workbench')"
      />
      <template v-else>
      <div v-if="panel.factGroups.length || panel.fullFactGroups.length" class="ai-query-form"
        :class="{ 'ai-bom-mutation-form': panel.formKind === 'bom', 'ai-bom-single-replacement': panel.formVariant === 'single-replacement', 'ai-material-creation-form': panel.formKind === 'material' }"
        :aria-label="panel.formLabel || '采购订单查询结果'">
        <fieldset v-for="group in panel.factGroups" :key="group.key" class="ai-query-form-group" :data-group="group.key">
          <legend>{{ group.title }}</legend>
          <dl class="ai-query-fields">
            <div v-for="(field, fieldIndex) in group.fields" :key="fieldIndex">
              <dt>{{ field.label }}</dt>
              <dd>{{ field.value }}</dd>
            </div>
          </dl>
        </fieldset>
        <details v-if="panel.fullFactGroups.length" class="ai-row-details ai-query-full-details">
          <summary>{{ panel.fullFactLabel || '其他统计与判定规则' }}</summary>
          <fieldset v-for="group in panel.fullFactGroups" :key="group.key" class="ai-query-form-group" :data-group="group.key">
            <legend>{{ group.title }}</legend>
            <dl class="ai-query-fields" :class="{ 'ai-query-rule-fields': group.key === 'rules' }">
              <div v-for="(field, fieldIndex) in group.fields" :key="fieldIndex">
                <dt>{{ field.label }}</dt>
                <dd>{{ field.value }}</dd>
              </div>
            </dl>
          </fieldset>
        </details>
      </div>
      <dl v-if="panel.facts.length" class="ai-result-metrics">
        <div v-for="(fact, factIndex) in panel.facts" :key="factIndex">
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
      <details v-if="panel.fullFacts.length" class="ai-row-details ai-query-full-details">
        <summary>查看完整统计与判定规则</summary>
        <dl class="ai-result-metrics">
          <div v-for="(fact, factIndex) in panel.fullFacts" :key="factIndex">
            <dt>{{ fact.label }}</dt>
            <dd>{{ fact.value }}</dd>
          </div>
        </dl>
      </details>
      <div v-if="identifierActionsVisible && panel.identifier" class="ai-result-actions ai-identifier-actions">
        <button type="button" class="ai-result-action" :aria-label="`复制${panel.identifierLabel} ${panel.identifier}`" @click="copyIdentifier(panel.identifier, panel.identifierLabel)">复制{{ panel.identifierLabel }}</button>
        <button type="button" class="ai-result-action" :aria-label="`填入下一问 ${panel.identifier}`" :disabled="!canOperate" @click="$emit('select-candidate', panel.identifier)">填入下一问</button>
      </div>
      <component :is="panel.formKind === 'bom' ? 'details' : 'div'" v-if="panel.tables.length" :class="{ 'ai-bom-extra-tables': panel.formKind === 'bom' }">
      <summary v-if="panel.formKind === 'bom'">查看其他BOM明细</summary>
      <div v-for="(table, tableIndex) in panel.tables" :key="tableIndex" class="ai-result-table">
        <h5 v-if="panel.tables.length > 1 || table.title !== '明细'">{{ table.title }}</h5>
        <div v-if="table.rows.length" class="ai-result-table-wrap">
          <table>
            <thead>
              <tr>
                <th v-for="column in table.columns" :key="column">{{ fieldLabel(column) }}</th>
                <th v-if="table.hasDetails">详情</th>
                <th v-if="showRowActions && table.hasActions">业务单据</th>
                <th v-if="table.candidates">选择编码</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, rowIndex) in visibleRows(table, panelIndex, tableIndex)" :key="rowIndex">
                <td v-for="column in table.columns" :key="column">
                  {{ cellValue(row.values[column], column) }}
                  <div v-if="identifierActionsVisible && row.identifier && column === table.columns[0] && !table.candidates" class="ai-result-actions ai-identifier-actions">
                    <button type="button" class="ai-result-action" :aria-label="`复制${row.identifierLabel} ${row.identifier}`" @click="copyIdentifier(row.identifier, row.identifierLabel)">复制{{ row.identifierLabel }}</button>
                    <button type="button" class="ai-result-action" :aria-label="`填入下一问 ${row.identifier}`" :disabled="!canOperate" @click="$emit('select-candidate', row.identifier)">填入下一问</button>
                  </div>
                </td>
                <td v-if="table.hasDetails">
                  <button v-if="row.hasDetails && table.separateDetails" type="button" class="ai-result-action ai-row-details-toggle"
                    :aria-expanded="rowDetailsOpen(panelIndex, tableIndex, rowIndex)"
                    :aria-controls="rowDetailsId(panelIndex, tableIndex, rowIndex)"
                    @click="toggleRowDetails(panelIndex, tableIndex, rowIndex)">查看完整明细</button>
                  <details v-else-if="row.hasDetails" class="ai-row-details">
                    <summary>查看完整明细</summary>
                    <dl class="ai-result-metrics">
                      <div v-for="(fact, factIndex) in row.facts" :key="factIndex"><dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd></div>
                    </dl>
                    <AiAgentResult v-for="(nested, nestedIndex) in row.nested" :key="nestedIndex"
                      :result="{ success: true, data: nested.values }" :title="nested.title" :mode="mode" :depth="depth + 1"
                      :show-navigation="showNavigationActions" :show-identifier-actions="false" :allow-row-actions="allowRowActions"
                      :can-operate="canOperate" :editable-routes="editableRoutes" :operation-states="operationStates"
                      @navigate="$emit('navigate', $event)" @edit="$emit('edit', $event)" @select-candidate="$emit('select-candidate', $event)"
                      @confirm="$emit('confirm', $event)" @recover="$emit('recover', $event)" />
                  </details>
                </td>
                <td v-if="showRowActions && table.hasActions">
                  <button
                    v-if="row.action"
                    type="button"
                    class="ai-result-action"
                    :class="{ 'ai-result-row-edit': isEditableAction(row.action) }"
                    :disabled="isEditableAction(row.action) && !canOperate"
                    @click="handleRowAction(row.action)"
                  >
                    {{ isEditableAction(row.action) ? '编辑明细' : mode === 'workbench' ? '查看单据 →' : '打开单据 →' }}
                  </button>
                </td>
                <td v-if="table.candidates">
                  <button
                    v-if="candidateCode(row.values)"
                    type="button"
                    class="ai-result-action ai-candidate-select"
                    :disabled="!canOperate"
                    @click="$emit('select-candidate', candidateCode(row.values))"
                  >填入下一问</button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="ai-result-note">当前查询未返回明细记录。</p>
        <template v-for="(row, rowIndex) in visibleRows(table, panelIndex, tableIndex)" :key="`details-${rowIndex}`">
          <details v-if="row.hasDetails && table.separateDetails" v-show="rowDetailsOpen(panelIndex, tableIndex, rowIndex)"
            :id="rowDetailsId(panelIndex, tableIndex, rowIndex)" class="ai-row-details ai-record-full-details"
            :open="rowDetailsOpen(panelIndex, tableIndex, rowIndex)"
            @toggle="syncRowDetails(panelIndex, tableIndex, rowIndex, $event.target.open)">
            <summary>{{ rowDetailsTitle(row, rowIndex) }}</summary>
            <button type="button" class="ai-result-action ai-row-details-copy"
              :aria-label="`复制完整明细 ${rowIdentity(row)}`" @click="copyRowDetails(row, rowIndex)">复制完整明细</button>
            <dl class="ai-result-metrics ai-record-fields">
              <div v-for="(fact, factIndex) in row.facts" :key="factIndex">
                <dt>{{ fact.label }}</dt><dd>{{ fact.value }}</dd>
              </div>
            </dl>
            <AiAgentResult v-for="(nested, nestedIndex) in row.nested" :key="nestedIndex"
              :result="{ success: true, data: nested.values }" :title="nested.title" :mode="mode" :depth="depth + 1"
              :show-navigation="showNavigationActions" :show-identifier-actions="false" :allow-row-actions="allowRowActions"
              :can-operate="canOperate" :editable-routes="editableRoutes" :operation-states="operationStates"
              @navigate="$emit('navigate', $event)" @edit="$emit('edit', $event)" @select-candidate="$emit('select-candidate', $event)"
              @confirm="$emit('confirm', $event)" @recover="$emit('recover', $event)" />
          </details>
        </template>
        <nav v-if="table.rows.length > TABLE_PAGE_SIZE" class="ai-result-actions ai-result-pagination" aria-label="查询明细分页">
          <button type="button" class="ai-result-action ai-table-previous"
            :disabled="tablePage(panelIndex, tableIndex) === 1"
            @click="changePage(panelIndex, tableIndex, -1)">上一页</button>
          <span class="ai-result-note">第 {{ tablePage(panelIndex, tableIndex) }} / {{ Math.ceil(table.rows.length / TABLE_PAGE_SIZE) }} 页，共 {{ table.rows.length }} 条</span>
          <button type="button" class="ai-result-action ai-table-next"
            :disabled="tablePage(panelIndex, tableIndex) >= Math.ceil(table.rows.length / TABLE_PAGE_SIZE)"
            @click="changePage(panelIndex, tableIndex, 1)">下一页</button>
        </nav>
        <p v-if="table.candidates" class="ai-result-note">请使用编码区分同名物料；选择只会填写下一条问题。</p>
      </div>
      </component>
      <div v-if="showNavigationActions && panel.actions.length" class="ai-result-actions">
        <button
          v-for="(action, actionIndex) in panel.actions"
          :key="actionIndex"
          type="button"
          class="ai-result-action"
          @click="$emit('navigate', action.route)"
        >
          {{ action.label }} →
        </button>
      </div>
      </template>
      <p v-if="panel.note" class="ai-result-note">{{ panel.note }}</p>
    </template>
    <div v-if="panel.operation" class="ai-operation-receipt">
      <p class="ai-result-note">
        操作编号：<code>{{ panel.operation.id }}</code>
      </p>
      <p v-if="panel.operation.preview && panel.operation.confirmable" class="ai-result-note">
        该变更尚未执行。请核对上述业务内容后确认提交。
      </p>
      <p v-if="panel.operation.notExecuted" class="ai-result-note">
        本次操作已确定未执行。
      </p>
      <p v-if="!panel.operation.notExecuted && panel.operation.status.outcome === 'unknown'" class="ai-result-note">
        执行结果尚未确认，请先核对原操作结果。
      </p>
      <p v-if="panel.operation.expired" class="ai-result-error" role="status">
        预览已过期，请重新生成并核对。
      </p>
      <p v-if="!panel.operation.notExecuted && panel.operation.status.error" class="ai-result-error" role="status">
        {{ panel.operation.status.error }}
      </p>
      <div v-if="!panel.operation.notExecuted && panel.operation.preview" class="ai-result-actions">
        <button
          v-if="panel.operation.preview"
          type="button"
          class="ai-result-action ai-operation-confirm"
          :disabled="!canOperate || panel.operation.status.busy || !panel.operation.confirmable"
          @click="$emit('confirm', panel.operation.id)"
        >
          {{ panel.operation.status.busy ? '正在处理…' : '确认提交' }}
        </button>
      </div>
    </div>
  </section>
  <button
    v-if="showWorkbench && mode !== 'workbench' && panels.length && !(panels.length === 1 && panels[0].bom)"
    type="button"
    class="ai-result-action ai-workbench-action"
    @click="$emit('workbench')"
  >
    在工作台查看 →
  </button>
</template>

<script setup>
import { computed, getCurrentInstance, nextTick, onUnmounted, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import {
  formatToolDisplayName,
  formatArgsToBusinessTags,
  formatAiRecordDetails,
  formatAiRecordFields,
  coalesceMaterialQueryResults,
  getToolExecutionState,
  getWebAiToolRoute,
  isMutationTool,
} from '@/utils/aiAgentPresentation';
import { isAiOperationId, isAiOperationNotExecuted, isAiOperationPreview } from '@/utils/aiOperationProtocol';
import { buildAiBomMutationForm } from '@/utils/aiBomMutationForm';
import { buildAiMaterialCreationForm } from '@/utils/aiMaterialCreationForm';
import AiAgentBomResult, { normalizeAiAgentBomResult } from './AiAgentBomResult.vue';

defineOptions({ name: 'AiAgentResult' });
const props = defineProps({
  result: { type: [Object, Array], default: null },
  tool: { type: [String, Array], default: '' },
  args: { type: [Object, Array], default: () => ({}) },
  title: { type: String, default: '' },
  mode: { type: String, default: 'message' },
  depth: { type: Number, default: 0 },
  showWorkbench: { type: Boolean, default: false },
  showNavigation: { type: Boolean, default: true },
  showIdentifierActions: { type: Boolean, default: true },
  allowRowActions: { type: Boolean, default: true },
  editableRoutes: { type: Array, default: () => [] },
  operationStates: { type: Object, default: () => ({}) },
  canOperate: { type: Boolean, default: false },
});
const emit = defineEmits(['navigate', 'workbench', 'confirm', 'recover', 'select-candidate', 'edit']);

const identifierActionsVisible = computed(() =>
  props.showIdentifierActions && props.mode !== 'workbench' && !props.showWorkbench
);
const showNavigationActions = computed(() =>
  props.showNavigation && props.mode !== 'workbench' && !props.showWorkbench
);
const showRowActions = computed(() =>
  props.allowRowActions && (props.mode === 'workbench' || showNavigationActions.value)
);
const isEditableAction = (action) =>
  props.mode === 'workbench' && props.editableRoutes.includes(action?.path);
const handleRowAction = (action) => {
  if (!action) return;
  if (isEditableAction(action)) {
    if (props.canOperate) emit('edit', action);
    return;
  }
  emit('navigate', action);
};

const TABLE_PAGE_SIZE = 25;
const tablePages = ref({});
const expandedRowDetails = ref({});
const resultInstanceId = getCurrentInstance().uid;
const tablePage = (panel, table) => tablePages.value[`${panel}:${table}`] || 1;
const rowDetailsKey = (panel, table, row) => `${panel}:${table}:${(tablePage(panel, table) - 1) * TABLE_PAGE_SIZE + row}`;
const rowDetailsId = (panel, table, row) => `ai-record-details-${resultInstanceId}-${rowDetailsKey(panel, table, row).replace(/:/g, '-')}`;
const rowDetailsOpen = (panel, table, row) => Boolean(expandedRowDetails.value[rowDetailsKey(panel, table, row)]);
const syncRowDetails = (panel, table, row, open) => { expandedRowDetails.value[rowDetailsKey(panel, table, row)] = open; };
const toggleRowDetails = async (panel, table, row) => {
  syncRowDetails(panel, table, row, !rowDetailsOpen(panel, table, row));
  await nextTick();
  if (rowDetailsOpen(panel, table, row)) document.getElementById(rowDetailsId(panel, table, row))?.scrollIntoView?.({ block: 'nearest' });
};
const rowIdentity = row => row.identifier || row.values.code || row.values.materialCode || row.values.material_code || row.values.name || '';
const rowDetailsTitle = (row, index) => `${rowIdentity(row) || `第 ${index + 1} 条记录`} · 完整明细`;
const changePage = (panel, table, delta) => {
  tablePages.value[`${panel}:${table}`] = Math.max(1, tablePage(panel, table) + delta);
};
const visibleRows = (table, panel, index) => {
  const start = (tablePage(panel, index) - 1) * TABLE_PAGE_SIZE;
  return table.rows.slice(start, start + TABLE_PAGE_SIZE);
};
const candidateCode = (value) => {
  const code = value.code || value.materialCode || value.productCode;
  return typeof code === 'string' ? code.trim() : '';
};
watch(() => props.result, () => { tablePages.value = {}; expandedRowDetails.value = {}; }, { deep: true });
const businessIdentifier = (value = {}, path = '') => {
  if (!value || typeof value !== 'object') return '';
  const record = Object.fromEntries(Object.entries(value).map(([key, item]) => [camelKey(key), item]));
  const primary = {
    '/purchase/receipts': ['receiptNo', 'receiptNumber'],
    '/purchase/requisitions': ['requisitionNumber', 'requisitionNo'],
    '/purchase/orders': ['orderNo', 'orderNumber'], '/sales/orders': ['orderNo', 'orderNumber'],
    '/production/report': ['reportNo'], '/production/task': ['taskCode', 'taskNumber', 'taskNo', 'code'],
    '/production/plan': ['planCode', 'planNumber', 'planNo', 'code'],
    '/equipment/list': ['equipmentCode', 'code'],
  }[path] || [];
  const keys = [...primary, 'receiptNo', 'receiptNumber', 'reportNo', 'inspectionNo', 'invoiceNo', 'invoiceNumber',
    'orderNo', 'orderNumber', 'requisitionNumber', 'requisitionNo', 'taskCode', 'taskNumber', 'taskNo', 'planCode', 'planNumber', 'planNo', 'equipmentCode'];
  return keys.map(key => record[key]).find(code => typeof code === 'string' && code.trim())?.trim() || '';
};
const copyPlainText = async (text) => {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const field = document.createElement('textarea');
  field.value = text;
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  try {
    field.select();
    if (!document.execCommand('copy')) throw new Error('复制失败');
  } finally {
    field.remove();
  }
};
const copyIdentifier = async (code, label = '单号') => {
  try { await copyPlainText(code); ElMessage.success(`已复制${label}`); }
  catch { ElMessage.warning(`复制失败，请手动选择${label}复制`); }
};
const copyRowDetails = async (row, index) => {
  const text = formatAiRecordDetails(row.values, { title: rowDetailsTitle(row, index), fieldLabel, cellValue, omittedField });
  try {
    await copyPlainText(text);
    ElMessage.success('已复制完整明细');
  } catch { ElMessage.warning('复制失败，请手动选择完整明细复制'); }
};

const now = ref(Date.now());
const previewExpirations = computed(() => {
  const results = Array.isArray(props.result)
    ? props.result.map((item) => item?.result)
    : [props.result];
  return results
    .filter((item) => item?.type === 'mutation_preview')
    .map((item) => Date.parse(item.expiresAt));
});
let expiryTimer;
function scheduleExpiration() {
  clearTimeout(expiryTimer);
  const currentTime = Date.now();
  const next = previewExpirations.value
    .filter((expiration) => Number.isFinite(expiration) && expiration > currentTime)
    .sort((a, b) => a - b)[0];
  if (next) {
    expiryTimer = setTimeout(
      () => {
        now.value = Date.now();
        scheduleExpiration();
      },
      Math.min(next - currentTime + 1, 2147483647)
    );
  }
}
watch(
  previewExpirations,
  () => {
    now.value = Date.now();
    scheduleExpiration();
  },
  { immediate: true }
);
onUnmounted(() => clearTimeout(expiryTimer));

const labels = {
  materialCode: '物料编码',
  materialName: '物料名称',
  materialSpecs: '物料规格',
  specs: '规格',
  specification: '规格',
  category: '物料分类',
  productCategory: '产品分类',
  productCategoryName: '产品分类',
  materialSource: '物料来源',
  materialSourceName: '物料来源',
  materialSourceType: '物料来源类型',
  location: '仓库',
  inspectionMethod: '检验方式',
  inspectionMethodName: '检验方式',
  inspection_method: '检验方式',
  supplier: '供应商',
  productionGroup: '生产组',
  productionGroupName: '生产组',
  production_group: '生产组',
  manager: '负责人',
  managerName: '负责人',
  managerUsername: '负责人账号',
  codeRule: '编码规则',
  bomAction: 'BOM处理',
  unit: '单位',
  unitName: '单位',
  quantity: '用量/数量',
  baseQuantity: '基数',
  unitQty: '单台用量',
  unitQuantity: '单台用量',
  bomStatus: 'BOM状态',
  hasSubBom: '引用子BOM',
  hasBom: '可用BOM',
  has_sub_bom: '引用子BOM',
  refBomId: '引用BOM编号',
  ref_bom_id: '引用BOM编号',
  oldQty: '原单台用量',
  newQty: '调整后用量',
  oldQuantity: '原单台用量',
  newQuantity: '调整后用量',
  finalQuantity: '单台用量',
  remainingCount: '剩余子件项数',
  replacedCount: '替换原件数',
  mergedCount: '合并明细数',
  replacementQuantity: '替换单台用量',
  replacementGroups: '替换后位置用量',
  isCritical: '关键件',
  position: '位置',
  actionMode: '处理方式',
  removedCount: '移除子级明细数',
  affectedItemsCount: '受影响明细数',
  referenceChanges: '子BOM引用变更',
  detailId: 'BOM明细编号',
  previousBomId: '原引用BOM编号',
  nextBomId: '新引用BOM编号',
  previousVersion: '原引用版本',
  nextVersion: '新引用版本',
  description: '变更说明',
  quantityA: 'A 用量',
  quantityB: 'B 用量',
  difference: '用量差异',
  available: '可用库存',
  required: '需求数量',
  shortage: '缺料数量',
  unitCost: '维护单价',
  price: '单价',
  costPrice: '成本单价',
  materialType: '物料类型',
  drawingNo: '图号',
  colorCode: '颜色编码',
  locationDetail: '库位说明',
  subtotal: '金额小计',
  productCode: '产品编码',
  productName: '产品名称',
  productSpecs: '产品规格',
  version: 'BOM版本',
  bomId: 'BOM编号',
  code: '编码',
  name: '名称',
  materialId: '物料编号',
  productId: '产品编号',
  level: '层级',
  parentId: '父级',
  product: '产品',
  productA: '产品A',
  productB: '产品B',
  material: '物料',
  newMaterial: '新物料',
  oldMaterial: '原物料',
  oldMaterials: '原物料明细',
  removedMaterial: '移除物料',
  addedMaterial: '新增物料',
  sourceMaterial: '来源物料',
  referenceMaterial: '参考物料（仅供建档参考）',
  referenceMother: '参考母件',
  referenceProduct: '参考产品',
  autoMatched: '自动匹配',
  orderNo: '订单号',
  orderNumber: '订单号',
  requisitionNumber: '申请单号',
  requisitionId: '申请单编号',
  receiptNo: '收料单号',
  receiptNumber: '收料单号',
  taskNumber: '任务号',
  taskNo: '任务号',
  planNumber: '计划号',
  planNo: '计划号',
  warehouseName: '仓库',
  warehouseCode: '仓库编码',
  locationName: '库位',
  customerName: '客户',
  customerCode: '客户编码',
  supplierName: '供应商',
  supplierCode: '供应商编码',
  status: '状态',
  approvalStatus: '审核状态',
  draftDerived: '由已审核版本派生草稿',
  totalAmount: '总金额',
  amount: '金额',
  paidAmount: '已付金额',
  receivedAmount: '已收金额',
  balance: '余额',
  remainingAmount: '剩余金额',
  createdAt: '创建时间',
  updatedAt: '更新时间',
  dueDate: '到期日期',
  invoiceNo: '发票号',
  invoiceNumber: '发票号',
  invoiceDate: '发票日期',
  currency: '币种',
  taxRate: '税率',
  taxAmount: '税额',
  orderDate: '订单日期',
  deliveryDate: '交付日期',
  quantityOrdered: '订单数量',
  receivedQuantity: '已收数量',
  orderedQuantity: '订购数量',
  shippedQuantity: '已发数量',
  completedQuantity: '已完成数量',
  remark: '备注',
  remarks: '备注',
  operator: '操作员',
  requester: '申请人',
  realName: '姓名',
  batchNumber: '批次',
  currentStock: '当前库存',
  availableQuantity: '可用数量',
  reservedQuantity: '预留数量',
  safetyStock: '安全库存',
  totalItems: '物料项数',
  sameCount: '相同项数',
  differenceCount: '差异项数',
  totalCount: '记录数',
  planQuantity: '计划数量',
  maxProducibleSets: '预计可生产套数',
  shortageCount: '缺料项数',
  knownMaterialCost: '已知物料成本',
  missingPriceCount: '未维护价格项数',
  complete: '价格是否齐全',
  clonedDetailsCount: '克隆子件项数',
  detailsCount: '子件项数',
  itemsCount: '子件项数',
  bomCloned: '已克隆BOM',
  items: '物料明细',
  adjustments: '用量调整',
  differences: '用量差异明细',
  shortages: '缺料明细',
  directParents: '直接父级BOM',
  rows: '明细',
  list: '明细',
  records: '明细',
  data: '明细',
  summary: '汇总',
  stats: '统计',
  totalQuantity: '合计数量',
  qualifiedQuantity: '合格数量',
  defectiveQuantity: '不良数量',
  totalOutput: '合计产出',
  totalQualified: '合格产出',
  totalDefective: '不良数量',
  totalHours: '投入工时',
  workHours: '工时',
  productionQuantity: '报工数量',
  inspectionNo: '检验单号',
  inspectionDate: '检验日期',
  inspectionType: '检验类型',
  result: '结果',
  defectDescription: '缺陷描述',
  disposition: '处置方式',
  equipmentCode: '设备编码',
  equipmentName: '设备名称',
  model: '型号',
  installationLocation: '安装位置',
  responsiblePerson: '负责人',
  progress: '进度',
  unitPrice: '单价',
  total: '匹配总数', page: '当前页', pageSize: '每页条数', totalPages: '总页数',
  reportNo: '报工单号', taskCode: '任务号', reportTime: '报工时间', reportDate: '报工日期',
  actualHours: '工时', processName: '工序', sequence: '工序顺序', standardHours: '标准工时', plannedQuantity: '计划数量',
  planCode: '计划号', planName: '计划名称', requisitionNo: '申请单号', requestDate: '申请日期', receiptDate: '收料日期',
  inspectionStatus: '检验状态', unqualifiedQuantity: '不合格数量', sampleQuantity: '抽检数量',
  itemName: '物料名称', itemCode: '物料编码', itemSpecs: '物料规格', referenceNo: '关联单号',
  balanceAmount: '余额', amountExcludingTax: '不含税金额', currencyCode: '币种', exchangeRate: '汇率',
  relatedOrderNo: '关联订单号', totalPrice: '明细金额', stockQuantity: '库存数量', categoryName: '物料分类', maxStock: '最高库存',
  materials: '物料明细', statistics: '统计', pendingCount: '待处理数', draftCount: '草稿数',
  approvedCount: '已审核数', completedCount: '已完成数', submittedCount: '已提交数', cancelledCount: '已取消数', inspectedCount: '已检验数',
  taskId: '任务编号', processId: '工序编号', customer: '客户', contractCode: '合同号', contactPerson: '联系人', contactPhone: '联系电话',
  phone: '联系电话', contact: '联系人', address: '地址', createdByName: '创建人', createdByRealName: '创建人',
  expectedDeliveryDate: '预计交付日期', nextInspectionDate: '下次检验日期', manufacturer: '制造商', purchaseDate: '购置日期',
  id: '记录编号', terms: '付款条款', notes: '备注', sourceType: '来源类型', sourceId: '来源单据编号', relatedOrderId: '关联订单编号',
  voucherId: '凭证编号', voucherNumber: '凭证号', voucherWord: '凭证字', voucherEntryNumber: '凭证流水号', voucherDisplayNumber: '凭证显示号',
  createdBy: '创建人编号', updatedBy: '更新人编号', approvedBy: '审核人编号', approvedByName: '审核人', approvedAt: '审核时间',
  customerId: '客户编号', customerInvoiceNumber: '客户发票号', supplierInvoiceNumber: '供应商发票号',
  supplierId: '供应商编号', minStock: '最低库存', categoryId: '物料分类编号',
  productCategoryId: '产品分类编号', unitId: '单位编号', materialSourceId: '物料来源编号',
  inspectionMethodId: '检验方式编号', locationId: '库位编号', operatorName: '操作员',
  startDate: '开始日期', endDate: '结束日期', receivables: '应收账款', payables: '应付账款',
  overdueSummary: '逾期核对', asOfDate: '核对截止日', filteredToOverdue: '仅显示逾期订单',
  baseMatchCount: '基础筛选订单数', matchedCount: '匹配订单数', overdueCount: '逾期未完成订单数',
  pendingDeliveryOverdueCount: '逾期未交足订单数', receivedButOpenOverdueCount: '逾期已交足待处理订单数',
  unknownFulfillmentOverdueCount: '逾期交付情况待核对订单数', missingDeliveryDateCount: '未设置交期订单数',
  openMissingDeliveryDateCount: '未完成且缺交期订单数', assessmentStatus: '交期核对状态',
  criteria: '逾期判定', deliveryDatePolicy: '交期取值规则', statisticsScope: '统计范围',
  isOverdue: '是否逾期', overdueDays: '逾期天数', fulfillmentStage: '交付阶段',
  itemCount: '物料明细数', pendingDeliveryItemCount: '未交足明细数', invalidQuantityItemCount: '数量异常明细数',
};
const statuses = {
  draft: '草稿',
  unapproved: '未审核',
  approved: '已审核',
  pending: '待处理',
  confirmed: '已确认',
  processing: '处理中',
  in_production: '生产中',
  completed: '已完成',
  ready_to_ship: '待发货',
  shipped: '已发货',
  delivered: '已交付',
  cancelled: '已取消',
  deleted: '已删除',
  rejected: '已驳回',
  active: '启用',
  inactive: '停用',
  in_progress: '进行中', allocated: '已分配', submitted: '待提交', normal: '正常', idle: '闲置',
  offline: '离线', maintenance: '保养中', repair: '维修中', scrapped: '报废',
  inspected: '已检验', preparing: '备料中', material_issued: '已发料', warehousing: '入库中', warehoused: '已入库', inspection: '检验中',
  received: '已收货', inspecting: '检验中', partial_received: '部分收货',
};
const deliveryStages = {
  pending_delivery: '未交足', received_but_open: '已交足，待检验/入库',
  no_items: '缺少明细，需核对', invalid_items: '数量异常，需核对',
  completed: '已完成', cancelled: '已取消',
};
const deadlineAssessments = {
  no_matching_orders: '无匹配订单', missing_delivery_dates: '部分订单缺交期，需核对', evaluated: '已核对',
};
const titles = {
  bom_details: 'BOM原始明细',
  bom: 'BOM累计用量',
  where_used: '直接父级BOM',
  bom_comparison: 'BOM用量对比',
  bom_feasibility: '齐套估算',
  product_cost_analysis: '已维护物料成本',
  finance_overview: '应收应付查询',
  navigation: '业务操作指引',
  mutation_preview: '业务操作预览',
  operation_recovery: '操作结果待核实',
  material_cloned: '物料与BOM克隆结果',
  material_created: '物料建档结果',
  bom_quantity_updated: 'BOM用量调整结果',
  bom_material_replaced: 'BOM物料替换结果',
  bom_material_added: 'BOM物料新增结果',
  bom_material_deleted: 'BOM物料移除结果',
  purchase_requisition_created: '采购申请草稿',
  purchase_requisition_deleted: '采购申请删除结果',
};
const typeRoutes = {
  bom_details: '/basedata/boms',
  bom: '/basedata/boms',
  where_used: '/basedata/boms',
  bom_comparison: '/basedata/boms',
  bom_feasibility: '/basedata/boms',
  product_cost_analysis: '/basedata/boms',
  sales_orders: '/sales/orders',
  purchase_orders: '/purchase/orders',
  purchase_requisitions: '/purchase/requisitions',
  purchase_receipts: '/purchase/receipts',
  materials_list: '/basedata/materials',
  equipment_list: '/equipment/list',
};
const omitted = new Set([
  'id',
  'materialId',
  'productId',
  'parentId',
  'categoryId',
  'productCategoryId',
  'unitId',
  'materialSourceId',
  'inspectionMethodId',
  'supplierId',
  'locationId',
  'productionGroupId',
  'managerId',
  'deletedAt',
  'createdBy',
  'updatedBy',
  'pagination',
  'hasMore',
  'confirmationToken',
  'operationId',
  'expiresAt',
  'workbenchRevision',
  'workbench_revision',
]);

const camelKey = key => key.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
const omittedField = key => omitted.has(camelKey(key));
const fieldLabel = (key) => labels[key] || labels[camelKey(key)] || key;
const collectionKeys = new Set(['items', 'list', 'rows', 'records', 'data', 'materials']);
const collectionEntries = value => Object.entries(value).filter(([key, item], index, entries) =>
  !(Array.isArray(item) && collectionKeys.has(key) && entries.slice(0, index).some(([previous, candidate]) =>
    collectionKeys.has(previous) && Array.isArray(candidate) && JSON.stringify(candidate) === JSON.stringify(item))));
const actionModes = { replaced: '替换子物料', merged: '合并已有子件用量', added: '新增子件' };
const tableFields = {
  oldMaterials: ['code', 'name', 'specs', 'oldQuantity', 'replacementQuantity', 'baseQuantity', 'unit', 'level'],
  replacementGroups: ['position', 'remark', 'isCritical', 'baseQuantity', 'unitQty', 'unit', 'level', 'mergedCount'],
  referenceChanges: [
    'detailId',
    'materialCode',
    'materialName',
    'previousBomId',
    'previousVersion',
    'nextBomId',
    'nextVersion',
    'description',
  ],
};
const scalar = (value) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const cellValue = (value, key) =>
  value === null || value === undefined || value === ''
    ? '—'
    : typeof value === 'boolean'
      ? value
        ? '是'
        : '否'
      : ['hasSubBom', 'hasBom', 'isCritical'].includes(camelKey(key || ''))
        ? [1, '1', 'true'].includes(value)
          ? '是'
          : [0, '0', 'false'].includes(value)
            ? '否'
            : '—'
      : ['status', 'bomStatus', 'approvalStatus', 'inspectionStatus', 'taskStatus'].includes(camelKey(key || ''))
        ? statuses[value] || String(value)
        : camelKey(key || '') === 'fulfillmentStage'
          ? deliveryStages[value] || String(value)
          : camelKey(key || '') === 'assessmentStatus'
            ? deadlineAssessments[value] || String(value)
            : key === 'actionMode'
              ? actionModes[value] || String(value)
              : String(value);

function factsFrom(data, prefix = '', depth = 0) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || depth > 3) return [];
  return Object.entries(data).flatMap(([key, value]) => {
    if (omittedField(key) || Array.isArray(value)) return [];
    const field =
      key === 'removedCount' && prefix === labels.removedMaterial
        ? '移除明细数（含本行及子级）'
        : fieldLabel(key);
    const label = [prefix, field].filter(Boolean).join(' · ');
    return scalar(value)
      ? [{ label, value: cellValue(value, key) }]
      : factsFrom(value, label, depth + 1);
  });
}

function purchaseOrderFacts(result, tool, data, allFacts) {
  const summary = data?.overdueSummary;
  if (result.success !== true || result.executed === true ||
    !(result.type === 'purchase_orders' || (!result.type && tool === 'query_purchase_orders')) ||
    !summary || typeof summary !== 'object' || Array.isArray(summary)) {
    return { facts: allFacts, fullFacts: [], factGroups: [], fullFactGroups: [] };
  }
  const query = { key: 'query', title: '查询信息', fields: [] };
  const overdue = { key: 'overdue', title: '逾期概况', fields: [] };
  const statistics = { key: 'statistics', title: '其他统计', fields: [] };
  const rules = { key: 'rules', title: '判定规则', fields: [] };
  const source = (value, label, prefix = label) => ({
    record: value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).map(([key, item]) => [camelKey(key), item])) : {},
    label, prefix,
  });
  const sources = {
    pagination: source(result.pagination, '分页信息', null),
    data: source(data, '查询结果', ''),
    dataPagination: source(data.pagination, '分页信息'),
    statistics: source(data.statistics, labels.statistics),
    summary: source(summary, labels.overdueSummary),
  };
  const identity = field => JSON.stringify([field.label, field.value]);
  const consumed = new Set();
  const addField = (group, key, sourceNames) => {
    const values = new Set();
    for (const name of sourceNames) {
      const current = sources[name];
      const aliases = key === 'total' ? ['total', 'matchedCount'] : [key];
      for (const alias of aliases) {
        if (!Object.hasOwn(current.record, alias) || !scalar(current.record[alias])) continue;
        const value = cellValue(current.record[alias], alias);
        if (current.prefix !== null) {
          consumed.add(identity({ label: [current.prefix, fieldLabel(alias)].filter(Boolean).join(' · '), value }));
        }
        if (values.has(value)) continue;
        const label = fieldLabel(key);
        if (values.size === 0) group.fields.push({ label, value });
        else statistics.fields.push({ label: `${label}（${current.label}）`, value });
        values.add(value);
      }
    }
  };
  for (const key of ['asOfDate', 'filteredToOverdue', 'baseMatchCount']) {
    addField(query, key, ['summary', 'statistics', 'data']);
  }
  for (const key of ['total', 'page', 'pageSize', 'totalPages']) {
    addField(query, key, ['pagination', 'data', 'dataPagination', 'statistics', 'summary']);
  }
  for (const key of ['overdueCount', 'pendingDeliveryOverdueCount', 'receivedButOpenOverdueCount',
    'unknownFulfillmentOverdueCount', 'missingDeliveryDateCount', 'openMissingDeliveryDateCount']) {
    addField(overdue, key, ['statistics', 'summary', 'data']);
  }
  addField(overdue, 'assessmentStatus', ['summary', 'statistics', 'data']);
  for (const key of ['totalAmount', 'pendingCount', 'approvedCount', 'completedCount']) {
    addField(statistics, key, ['statistics', 'data', 'summary']);
  }
  for (const key of ['criteria', 'deliveryDatePolicy', 'statisticsScope']) {
    addField(rules, key, ['summary', 'data', 'statistics']);
  }
  // Consume the exact source fields shown above. Other nested values retain
  // their full paths so equal numbers from different scopes stay distinct.
  const remaining = new Map();
  for (const field of allFacts) {
    if (consumed.has(identity(field))) continue;
    const prefix = field.label.split(' · ').length === 2
      ? field.label.match(/^(统计|逾期核对|分页信息) · /) : null;
    const label = prefix ? field.label.slice(prefix[0].length) : field.label;
    const values = remaining.get(label) || new Set();
    if (values.has(field.value)) continue;
    statistics.fields.push({
      label: values.size ? `${label}（${prefix?.[1] || '查询结果'}）` : label,
      value: field.value,
    });
    values.add(field.value);
    remaining.set(label, values);
  }
  return {
    facts: [], fullFacts: [],
    factGroups: [query, overdue].filter(group => group.fields.length),
    fullFactGroups: [statistics, rules].filter(group => group.fields.length),
  };
}

const isRecordId = (value) =>
  ['string', 'number'].includes(typeof value) &&
  (typeof value !== 'string' || /^\d+$/.test(value.trim())) &&
  Number.isSafeInteger(Number(value)) && Number(value) > 0;
const snakeKey = key => key.replace(/[A-Z]/g, letter => `_${letter.toLowerCase()}`);
const businessField = (value, key) => value?.[key] ?? value?.[snakeKey(key)];
const documentIdentity = (value, path) => {
  const requisition = path === '/purchase/requisitions';
  if (!requisition && !['/sales/orders', '/purchase/orders'].includes(path)) return null;
  const explicitId = businessField(value, requisition ? 'requisitionId' : 'orderId');
  const detailShape = ['materialId', 'materialCode', 'materialName', 'quantity', 'price', 'unitPrice', 'itemId', 'detailId']
    .some(key => Object.hasOwn(value ?? {}, key) || Object.hasOwn(value ?? {}, snakeKey(key)));
  const id = explicitId ?? (detailShape ? undefined : value?.id);
  const numberKeys = requisition ? ['requisitionNumber', 'requisitionNo'] : ['orderNo', 'orderNumber'];
  const number = numberKeys.map(key => businessField(value, key))
    .find(item => typeof item === 'string' && item.trim());
  return { id: isRecordId(id) ? id : undefined, number: number?.trim() || '' };
};

function destination(path, data = {}, args = {}, pagination = {}) {
  data = data || {};
  const route = { path, query: {} };
  const document = documentIdentity(data, path);
  if (path === '/basedata/boms') {
    const code = data.newMaterial?.code || data.product?.code || data.productCode;
    if (data.bomId) route.query.bomId = data.bomId;
    if (code) route.query.keyword = code;
    if (data.bomId || code) route.query.autoOpen = 'true';
  } else if (path === '/basedata/materials' && data.code) {
    route.query.keyword = data.code;
  } else if (path === '/purchase/requisitions') {
    if (document.id) route.query.requisitionId = document.id;
    if (document.number) route.query.keyword = document.number;
  } else if (['/sales/orders', '/purchase/orders'].includes(path)) {
    if (document.id) route.query.orderId = document.id;
    if (document.number) route.query.orderNo = document.number;
  }
  for (const key of ['keyword', 'status', 'operator', 'taskId', 'startDate', 'endDate', 'materialCode', 'locationId', 'stockStatus']) {
    if (['string', 'number'].includes(typeof args?.[key]) && String(args[key]).trim()) route.query[key] = String(args[key]).trim();
  }
  for (const key of ['page', 'pageSize']) {
    const value = pagination?.[key] ?? args?.[key];
    if (Number.isSafeInteger(Number(value)) && Number(value) > 0) route.query[key] = String(value);
  }
  return Object.keys(route.query).length ? route : path;
}

const businessColumnOrder = {
  '/basedata/materials': ['code', 'materialCode', 'name', 'materialName', 'specs', 'specification',
    'unitName', 'unit', 'materialSourceName', 'materialSource', 'locationName', 'location',
    'stockQuantity', 'currentStock', 'price', 'costPrice', 'status', 'hasBom', 'bomId',
    'categoryName', 'productCategoryName', 'productionGroupName', 'managerName', 'supplierName',
    'inspectionMethodName', 'safetyStock', 'minStock', 'maxStock', 'remark', 'remarks'],
  '/production/report': ['reportNo', 'taskCode', 'productCode', 'productName', 'processName', 'completedQuantity', 'reportQuantity',
    'qualifiedQuantity', 'defectiveQuantity', 'actualHours', 'workHours', 'unit', 'operatorName', 'operator', 'reportTime'],
  '/production/task': ['taskCode', 'code', 'planCode', 'productCode', 'productName', 'specification', 'unit', 'quantity', 'completedQuantity', 'progress', 'status', 'manager'],
  '/production/plan': ['code', 'planCode', 'planNumber', 'planNo', 'name', 'productCode', 'productName', 'specification', 'unit', 'quantity', 'completedQuantity', 'progress', 'status', 'startDate', 'endDate'],
  '/equipment/list': ['code', 'equipmentCode', 'name', 'equipmentName', 'model', 'location', 'responsiblePerson', 'status', 'inspectionDate', 'nextInspectionDate', 'manufacturer', 'purchaseDate'],
  '/purchase/receipts': ['receiptNo', 'receiptNumber', 'orderNo', 'supplierName', 'warehouseName', 'receiptDate', 'qualifiedQuantity', 'totalAmount', 'status', 'receiver', 'inspectionNo', 'inspectionStatus'],
  '/purchase/requisitions': ['requisitionNumber', 'requisitionNo', 'requestDate', 'requester', 'status', 'materialCode', 'materialName', 'specification', 'quantity', 'unitName', 'unit', 'totalAmount'],
  '/purchase/orders': ['orderNo', 'orderNumber', 'supplierName', 'orderDate', 'expectedDeliveryDate', 'overdueDays', 'fulfillmentStage', 'status', 'pendingDeliveryItemCount', 'itemCount', 'totalAmount', 'contactPerson', 'contactPhone', 'requisitionNumber'],
  '/sales/orders': ['orderNo', 'orderNumber', 'customerName', 'contractCode', 'orderDate', 'deliveryDate', 'status', 'totalAmount', 'contactPerson', 'contactPhone', 'address'],
  '/inventory/stock': ['materialCode', 'materialName', 'specification', 'specs', 'unitName', 'unit', 'locationName', 'quantity', 'availableQuantity', 'minStock', 'maxStock', 'unitPrice', 'totalAmount'],
  '/finance/ar/invoices': ['invoiceNumber', 'invoiceNo', 'customerName', 'invoiceDate', 'dueDate', 'totalAmount', 'paidAmount', 'balanceAmount', 'currencyCode', 'status', 'relatedOrderNo'],
  '/finance/ap/invoices': ['invoiceNumber', 'invoiceNo', 'supplierName', 'invoiceDate', 'dueDate', 'totalAmount', 'paidAmount', 'balanceAmount', 'currencyCode', 'status', 'relatedOrderNo'],
};
for (const path of ['/quality/incoming', '/quality/process', '/quality/final']) {
  businessColumnOrder[path] = ['inspectionNo', 'itemCode', 'itemName', 'itemSpecs', 'inspectionType', 'quantity', 'sampleQuantity',
    'qualifiedQuantity', 'unqualifiedQuantity', 'unit', 'status', 'inspectorName', 'plannedDate'];
}

function tableFrom(values, title, path, fields) {
  const records = values
    .filter((value) => value && typeof value === 'object' && !Array.isArray(value))
    .map((value) =>
      fields
        ? Object.fromEntries(Object.entries(value).filter(([key]) => fields.includes(key)))
        : value
    )
    .map(value => path === '/basedata/materials' && [0, 1, '0', '1', true, false].includes(value.status)
      ? { ...value, status: Number(value.status) === 1 ? 'active' : 'inactive' }
      : value);
  let columns = [
    ...new Set(
      records.flatMap((row) =>
        Object.keys(row).filter((key) => scalar(row[key]) && !omittedField(key))
      )
    ),
  ];
  const priority = businessColumnOrder[path];
  if (priority) {
    const bomReferences = new Set(['bomId', 'refBomId', 'previousBomId', 'nextBomId']);
    const primary = columns.filter(key => bomReferences.has(camelKey(key)) ||
      (!camelKey(key).endsWith('Id') && records.some(row => row[key] !== null && row[key] !== undefined && row[key] !== '')));
    const rank = key => priority.includes(camelKey(key)) ? priority.indexOf(camelKey(key)) : priority.length;
    columns = (primary.length ? primary : columns).sort((left, right) => rank(left) - rank(right));
  }
  columns = columns.slice(0, 12);
  const rows = records.map((values) => {
    const nested =
      path !== '/basedata/materials' && props.depth < 3
        ? collectionEntries(values)
            .filter(([key, value]) => !omittedField(key) && Array.isArray(value) && value.length > 0)
            .map(([key, value]) => ({ title: fieldLabel(key), values: value }))
        : [];
    const facts = path === '/basedata/materials'
      ? formatAiRecordFields(values, { fieldLabel, cellValue, omittedField }) : factsFrom(values);
    const document = documentIdentity(values, path);
    const action =
      document?.id && document.number
        ? destination(path, values)
        : path === '/basedata/boms' && values.bomId
          ? destination(path, values)
          : null;
    return {
      values,
      identifier: businessIdentifier(values, path),
      identifierLabel: path === '/equipment/list' ? '编号' : '单号',
      facts,
      nested,
      action,
      hasDetails:
        nested.length > 0 ||
        Object.values(values).some((value) => value && typeof value === 'object') ||
        facts.length > columns.length,
    };
  });
  return {
    title,
    columns,
    rows,
    hasDetails: rows.some((row) => row.hasDetails),
    hasActions: rows.some((row) => row.action),
    separateDetails: path === '/basedata/materials',
  };
}

function normalize(result, tool = '', title = '', args = {}) {
  if (!result || typeof result !== 'object') return [];
  if (Array.isArray(result))
    return coalesceMaterialQueryResults(result).flatMap(({ item, count }) =>
      normalize(item.result, item.tool, '', item.args).map(panel => ({ ...panel, repeatedQueryCount: count })));
  if (result.type === 'finance_overview' || (tool === 'query_finance_overview' && result.data?.receivables)) {
    const financeResult = value => value?.success !== undefined ? value : { success: result.success, data: value, pagination: value?.pagination };
    return [
      ...normalize(
        {
          ...financeResult(result.data?.receivables),
          targetRoute: '/finance/ar/invoices',
          targetName: '应收发票',
        },
        'query_finance_overview',
        '应收账款', args
      ),
      ...normalize(
        { ...financeResult(result.data?.payables), targetRoute: '/finance/ap/invoices', targetName: '应付发票' },
        'query_finance_overview',
        '应付账款', args
      ),
    ];
  }
  const operationId = isAiOperationId(result.operationId) ? result.operationId : '';
  const notExecuted = isAiOperationNotExecuted(result);
  const status = operationId ? props.operationStates[operationId] || {} : {};
  const preview =
    result.type === 'mutation_preview' && result.success === true && result.executed === false;
  const expired =
    preview &&
    !status.busy &&
    status.outcome !== 'unknown' &&
    (!Number.isFinite(Date.parse(result.expiresAt)) || Date.parse(result.expiresAt) <= now.value);
  const operationStatus = expired
    ? { ...status, outcome: 'rejected', errorCode: 'OPERATION_EXPIRED' }
    : status;
  const confirmable =
    isAiOperationPreview(result) &&
    !expired &&
    !['unknown', 'rejected', 'unavailable'].includes(operationStatus.outcome);
  const state = notExecuted
    ? { code: 'failed', label: '未执行', tone: 'danger' }
    : getToolExecutionState(result, operationId ? { [operationId]: operationStatus } : {});
  const hasOperation = result.operationId !== undefined && result.operationId !== null && result.operationId !== '';
  const workbenchHandoffAllowed =
    !['mutation_preview', 'operation_recovery', 'operation_not_executed'].includes(result.type) &&
    !notExecuted &&
    (!hasOperation || (result.success === true && result.executed === true)) &&
    (!isMutationTool(tool) || (result.success === true && [true, undefined].includes(result.executed))) &&
    !['unknown', 'rejected', 'unavailable'].includes(operationStatus.outcome);
  const bom = normalizeAiAgentBomResult(result, state, operationStatus, tool);
  const bomForm = bom ? null : buildAiBomMutationForm(result, state, operationStatus);
  const replacementRows = (values, key) => values.map((row) =>
    row && typeof row === 'object' && !Array.isArray(row)
      ? { ...row, [key]: row.quantity ?? row.unitQuantity ?? row.unitQty } : row);
  const data = result.type === 'bom_material_replaced' && result.data && !Array.isArray(result.data)
    ? { ...result.data,
      ...(Array.isArray(result.data.oldMaterials) ? { oldMaterials: replacementRows(result.data.oldMaterials, 'oldQuantity') } : {}),
      ...(Array.isArray(result.data.replacementGroups) ? { replacementGroups: replacementRows(result.data.replacementGroups, 'unitQty') } : {}),
    }
    : result.type === 'material_created' &&
    result.data && !Array.isArray(result.data) && [0, 1, '0', '1'].includes(result.data.status)
    ? { ...result.data, status: Number(result.data.status) === 1 ? 'active' : 'inactive' }
    : result.data;
  const path =
    getWebAiToolRoute(tool, args, result) ||
    (result.targetRoute === undefined ? typeRoutes[result.type] || '' : '');
  const tables = result.success === false ? [] : Array.isArray(data)
    ? [tableFrom(data, '明细', path)]
    : collectionEntries(data || {})
        .filter(([key, value]) => !omittedField(key) && Array.isArray(value) && !bomForm?.consumedCollections.includes(camelKey(key)))
        .map(([key, value]) => tableFrom(value, fieldLabel(key), path, tableFields[key]));
  if (Array.isArray(result.candidates) && result.candidates.length) {
    tables.push({ ...tableFrom(result.candidates, '候选物料', '', ['code', 'name', 'specs', 'materialCode', 'materialName', 'materialSpecs', 'productCode', 'productName', 'productSpecs', 'unit']), candidates: true });
  }
  const pagination = result.pagination || data?.pagination ||
    (data?.total !== undefined && data?.total !== null && Number.isFinite(Number(data.total)) ? data : undefined);
  const allFacts = result.success === false ? [] : factsFrom(data).map((fact) =>
    result.type === 'bom_material_replaced' && fact.label === fieldLabel('finalQuantity')
      ? { ...fact, label: '替换后合计单台用量' } : fact);
  const displayedFacts = bomForm || buildAiMaterialCreationForm(result, state, operationStatus, { factsFrom, cellValue }) ||
    purchaseOrderFacts(result, tool, data, allFacts);
  const returnedRows = tables[0]?.rows.length || 0;
  const note = [
    result.note,
    Array.isArray(result.candidates) && result.candidates.length
      ? `已展示本次返回的 ${result.candidates.length} 个候选${result.hasMoreCandidates || result.candidatesComplete === false ? '；仍可能有更多匹配，请使用准确编码核对' : ''}。`
      : '',
    pagination?.total !== undefined
      ? returnedRows > TABLE_PAGE_SIZE
        ? `总计 ${pagination.total} 条；本次返回 ${returnedRows} 条，表格分页展示。`
        : `总计 ${pagination.total} 条；当前展示 ${returnedRows} 条。`
      : '',
    result.hasMore || data?.hasMore ? '当前结果已截取，请在业务页面查看完整明细。' : '',
  ]
    .filter(Boolean)
    .join(' ');
  let actions = path
    ? [
        {
          route: destination(
            path,
            Array.isArray(data) || (preview && tool === 'create_material') ? {} : data,
            typeof tool === 'string' && tool.startsWith('query_') ? args : {},
            typeof tool === 'string' && tool.startsWith('query_') ? pagination || data : {}
          ),
          label: `前往${result.targetName || (path === '/basedata/boms' ? 'BOM管理' : '业务页面')}${result.type === 'mutation_preview' ? '查看' : result.requiresUserAction ? '核对并提交' : ''}`,
        },
      ]
    : [];
  if (bomForm && path === '/basedata/boms') {
    actions = [{
      route: destination(path, { product: data?.product, bomId: data?.bomId ?? data?.bom_id }),
      label: state.code === 'draft' ? '打开BOM草稿' : '打开BOM',
    }];
  } else if (bom && path === '/basedata/boms') {
    actions = bom.kind === 'clone' && !bom.bomCloned
      ? [{ route: destination('/basedata/materials', { code: bom.newMaterial.code }), label: '查看新物料' }]
      : bom.targets.map((target) => ({ route: destination(path, target), label: target.label }));
  } else if (bom?.kind === 'clone' && path === '/basedata/materials') {
    actions = [{ route: destination(path, { code: bom.newMaterial.code }), label: '查看新物料' }];
  }
  if (!bom && result.type === 'bom_comparison' && path === '/basedata/boms') {
    for (const [key, name] of [
      ['productA', 'A'],
      ['productB', 'B'],
    ]) {
      if (data?.[key]?.code)
        actions.push({
          route: destination('/basedata/boms', { product: data[key] }),
          label: `查看产品${name}的BOM`,
        });
    }
  }
  return [
    {
      title: title || (notExecuted ? '业务操作未执行' : '') || bom?.title || titles[result.type] || (tool ? formatToolDisplayName(tool) : '业务查询结果'),
      state,
      bom,
      identifier: result.success === true && result.executed === true ? businessIdentifier(data, path) : '',
      identifierLabel: path === '/equipment/list' ? '编号' : '单号',
      error: result.success === false ? result.message || '查询未完成' : '',
      message: result.message,
      queryScope: typeof tool === 'string' && tool.startsWith('query_') ? formatArgsToBusinessTags(args).join('；') : '',
      ...displayedFacts,
      tables,
      actions,
      workbenchHandoffAllowed,
      note,
      operation: operationId
        ? {
            id: operationId,
            notExecuted,
            preview,
            confirmable,
            expired,
            status: operationStatus,
          }
        : null,
    },
  ];
}
const panels = computed(() => normalize(props.result, props.tool, props.title, props.args));

const navigationKey = (route) => {
  const path = typeof route === 'string' ? route : route?.path;
  if (typeof path !== 'string' || !path) return '';
  const beforeHash = path.split('#')[0];
  const separator = beforeHash.indexOf('?');
  const pathname = separator < 0 ? beforeHash : beforeHash.slice(0, separator);
  const search = separator < 0 ? '' : beforeHash.slice(separator + 1);
  const query = new URLSearchParams(search);
  if (route && typeof route === 'object' && route.query) {
    for (const [key, value] of Object.entries(route.query)) {
      query.delete(key);
      for (const item of Array.isArray(value) ? value : [value]) {
        if (item !== undefined) query.append(key, item === null ? '' : String(item));
      }
    }
  }
  query.sort();
  return `${pathname}?${query.toString()}`;
};
const workbenchFallbackActions = computed(() => {
  if (props.mode !== 'workbench' || !props.showNavigation) return {};
  const rowActions = panels.value.map((panel, panelIndex) =>
    showRowActions.value && !panel.bom
      ? panel.tables.flatMap((table, tableIndex) => visibleRows(table, panelIndex, tableIndex)
        .map(row => row.action).filter(Boolean))
      : []
  );
  const seen = new Set(rowActions.flat().map(navigationKey));
  const actions = {};
  for (const [panelIndex, panel] of panels.value.entries()) {
    const action = panel.actions[0];
    const key = navigationKey(action?.route);
    const materialOnlyClone = panel.bom?.kind === 'clone' && panel.bom.bomCloned === false;
    if (!panel.workbenchHandoffAllowed || (panel.bom && !materialOnlyClone) ||
      (panel.error && !panel.tables.length) || rowActions[panelIndex].length || !key ||
      key.split('?')[0] === '/basedata/boms' || seen.has(key)) continue;
    seen.add(key);
    actions[panelIndex] = action;
  }
  return actions;
});
</script>

<style scoped>
.ai-result-panel {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-card, var(--color-bg-base, #fff));
  color: var(--color-text-primary, #1e293b);
  font-size: 13px;
  overflow: hidden;
}
.ai-operation-receipt {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
}
.ai-operation-receipt code {
  overflow-wrap: anywhere;
}
.ai-result-action:disabled {
  cursor: default;
  opacity: 0.55;
}
.ai-result-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}
.ai-workbench-document-action {
  flex-shrink: 0;
  white-space: nowrap;
}
h4 {
  margin: 0;
  font-size: 14px;
  min-width: 0;
  overflow-wrap: anywhere;
}
h5 {
  margin: 12px 0 8px;
  font-size: 13px;
}
p {
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.ai-result-status {
  white-space: nowrap;
  font-size: 11px;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--color-bg-section, #f8fafc);
}
.ai-result-status.success {
  color: var(--color-success, #15803d);
}
.ai-result-status.warning {
  color: var(--color-warning, #a16207);
}
.ai-result-status.danger,
.ai-result-error {
  color: var(--color-danger, #b91c1c);
}
.ai-result-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 12px 24px;
  margin: 12px 0;
}
dt {
  color: var(--color-text-secondary, #64748b);
  font-size: 12px;
}
dd {
  margin: 4px 0 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.ai-query-form {
  margin: 14px 0;
  min-width: 0;
}
.ai-query-form-group {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
.ai-query-form-group + .ai-query-form-group {
  margin-top: 16px;
  padding-top: 14px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
}
.ai-query-form-group legend {
  margin-bottom: 10px;
  padding: 0;
  font-size: 13px;
  font-weight: 600;
}
.ai-query-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(260px, 100%), 1fr));
  gap: 8px 20px;
  margin: 0;
}
.ai-query-fields > div {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ai-query-fields dt {
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.ai-query-fields dd {
  min-width: 0;
  margin: 0;
  padding: 7px 10px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: var(--radius-sm, 4px);
  background: var(--color-bg-section, #f8fafc);
  font-weight: 500;
  line-height: 1.5;
  font-variant-numeric: tabular-nums;
}
.ai-query-rule-fields {
  grid-template-columns: minmax(0, 1fr);
}
.ai-query-rule-fields > div {
  grid-template-columns: minmax(80px, 0.3fr) minmax(0, 1fr);
  align-items: start;
}
.ai-query-rule-fields dt {
  padding-top: 7px;
}
.ai-query-form .ai-query-full-details {
  min-width: 0;
  max-width: none;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--color-border-base, #e2e8f0);
}
.ai-query-form .ai-query-full-details summary {
  font-size: 12px;
}
.ai-query-form .ai-query-full-details .ai-query-form-group {
  margin-top: 12px;
}
.ai-bom-mutation-form {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
  container-type: inline-size;
  container-name: bom-mutation-form;
}
.ai-bom-mutation-form .ai-query-form-group {
  grid-column: 1 / -1;
  margin: 0;
  padding: 10px 12px 12px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
}
.ai-bom-mutation-form .ai-query-form-group legend {
  margin: 0 0 6px;
  padding: 0 5px;
}
.ai-bom-mutation-form .ai-query-fields {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 20px;
}
.ai-bom-mutation-form .ai-query-fields > div {
  grid-template-columns: minmax(72px, 0.7fr) minmax(0, 1.3fr);
  gap: 8px;
}
.ai-bom-mutation-form .ai-query-fields dd {
  padding: 6px 8px;
  min-height: 30px;
  box-sizing: border-box;
}
.ai-bom-mutation-form .ai-query-full-details {
  grid-column: 1 / -1;
  margin-top: 0;
}
.ai-bom-extra-tables {
  margin-top: 12px;
}
.ai-material-creation-form {
  display: grid;
  gap: 16px;
  container: material-creation-form / inline-size;
}
.ai-material-creation-form .ai-query-form-group {
  margin: 0;
  padding: 10px 12px 12px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
}
.ai-material-creation-form .ai-query-form-group legend {
  margin: 0 0 6px;
  padding: 0 5px;
}
.ai-material-creation-form .ai-query-fields {
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 20px;
}
.ai-material-creation-form .ai-query-fields > div {
  grid-template-columns: 84px minmax(0, 1fr);
  align-items: start;
  gap: 8px;
}
.ai-material-creation-form .ai-query-fields dt {
  padding-top: 6px;
}
.ai-material-creation-form .ai-query-fields dd {
  min-height: 32px;
  padding: 6px 8px;
  box-sizing: border-box;
}
.ai-material-creation-form [data-group="creation"] .ai-query-fields {
  grid-template-columns: minmax(0, 1fr);
}
@container material-creation-form (max-width: 520px) {
  .ai-material-creation-form .ai-query-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container bom-mutation-form (min-width: 620px) {
  .ai-bom-single-replacement .ai-query-form-group[data-group="oldMaterial-0"],
  .ai-bom-single-replacement .ai-query-form-group[data-group="newMaterial"] {
    grid-column: auto;
  }
  .ai-bom-single-replacement [data-group="oldMaterial-0"] .ai-query-fields,
  .ai-bom-single-replacement [data-group="newMaterial"] .ai-query-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
@container bom-mutation-form (max-width: 520px) {
  .ai-bom-mutation-form .ai-query-fields {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ai-result-table-wrap {
  max-height: 340px;
  overflow: auto;
}
.is-workbench .ai-result-table-wrap {
  max-height: 600px;
}
table {
  width: 100%;
  border-collapse: collapse;
}
th,
td {
  padding: 8px;
  border-bottom: 1px solid var(--color-border-base, #e2e8f0);
  text-align: left;
  white-space: nowrap;
}
th {
  background: var(--color-bg-section, #f8fafc);
}
.ai-row-details {
  min-width: 160px;
  max-width: 600px;
  white-space: normal;
}
.ai-record-full-details {
  max-width: none;
  min-width: 0;
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
  background: var(--color-bg-section, #f8fafc);
}
.ai-record-full-details .ai-row-details-copy { margin-top: 10px; }
.ai-record-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(240px, 100%), 1fr));
  gap: 10px 20px;
}
.ai-record-fields > div { min-width: 0; }
summary {
  cursor: pointer;
  color: var(--color-primary, #2563eb);
}
.ai-result-note {
  color: var(--color-text-secondary, #64748b);
  font-size: 12px;
}
.ai-result-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}
.ai-result-action {
  border: 1px solid var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
  border-radius: 6px;
  padding: 6px 10px;
  background: transparent;
  cursor: pointer;
  font: inherit;
}
.ai-result-pagination {
  align-items: center;
  flex-wrap: nowrap;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 8px;
}
.ai-result-pagination .ai-result-action {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  flex: 0 0 auto;
  height: var(--el-component-size-small, 24px);
  min-width: 0;
  padding: 0 8px;
  border-color: var(--color-border-base, #e2e8f0);
  border-radius: var(--radius-sm, 4px);
  color: var(--color-text-secondary, #64748b);
  font-size: var(--font-size-xs, 12px);
  line-height: 1.2;
  white-space: nowrap;
}
.ai-result-pagination .ai-result-action:not(:disabled):hover {
  border-color: var(--color-primary, #2563eb);
  color: var(--color-primary, #2563eb);
  background: var(--color-primary-light-9, #eff6ff);
}
.ai-result-pagination .ai-result-action:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: 2px;
}
.ai-result-pagination .ai-result-note {
  min-width: 0;
  margin: 0;
  line-height: 1.4;
  text-align: center;
  overflow-wrap: anywhere;
}
.ai-workbench-action {
  margin-top: 12px;
}
</style>
