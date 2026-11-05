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
    </header>
    <p v-if="panel.error" class="ai-result-error" role="status">{{ panel.error }}</p>
    <template v-if="!panel.error || panel.tables.length">
      <p v-if="panel.message && !panel.error">{{ panel.message }}</p>
      <dl v-if="panel.facts.length" class="ai-result-metrics">
        <div v-for="(fact, factIndex) in panel.facts" :key="factIndex">
          <dt>{{ fact.label }}</dt>
          <dd>{{ fact.value }}</dd>
        </div>
      </dl>
      <div v-for="(table, tableIndex) in panel.tables" :key="tableIndex" class="ai-result-table">
        <h5 v-if="panel.tables.length > 1 || table.title !== '明细'">{{ table.title }}</h5>
        <div v-if="table.rows.length" class="ai-result-table-wrap">
          <table>
            <thead>
              <tr>
                <th v-for="column in table.columns" :key="column">{{ fieldLabel(column) }}</th>
                <th v-if="table.hasDetails">详情</th>
                <th v-if="table.hasActions">业务单据</th>
                <th v-if="table.candidates">选择编码</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(row, rowIndex) in visibleRows(table, panelIndex, tableIndex)" :key="rowIndex">
                <td v-for="column in table.columns" :key="column">
                  {{ cellValue(row.values[column], column) }}
                </td>
                <td v-if="table.hasDetails">
                  <details v-if="row.hasDetails" class="ai-row-details">
                    <summary>查看完整明细</summary>
                    <dl class="ai-result-metrics">
                      <div v-for="(fact, factIndex) in row.facts" :key="factIndex">
                        <dt>{{ fact.label }}</dt>
                        <dd>{{ fact.value }}</dd>
                      </div>
                    </dl>
                    <AiAgentResult
                      v-for="(nested, nestedIndex) in row.nested"
                      :key="nestedIndex"
                      :result="{ success: true, data: nested.values }"
                      :title="nested.title"
                      :mode="mode"
                      :depth="depth + 1"
                    />
                  </details>
                </td>
                <td v-if="table.hasActions">
                  <button
                    v-if="row.action"
                    type="button"
                    class="ai-result-action"
                    @click="$emit('navigate', row.action)"
                  >
                    打开单据 →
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
        <nav v-if="table.rows.length > TABLE_PAGE_SIZE" class="ai-result-actions" aria-label="查询明细分页">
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
      <div v-if="panel.actions.length" class="ai-result-actions">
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
      <p v-if="panel.note" class="ai-result-note">{{ panel.note }}</p>
    </template>
    <div v-if="panel.operation" class="ai-operation-receipt">
      <p class="ai-result-note">
        操作编号：<code>{{ panel.operation.id }}</code>
      </p>
      <p v-if="panel.operation.preview && panel.operation.confirmable" class="ai-result-note">
        该变更尚未执行。请核对上述业务内容后确认提交。
      </p>
      <p v-if="panel.operation.status.outcome === 'unknown'" class="ai-result-note">
        执行结果尚未确认，请先核对原操作结果。
      </p>
      <p v-if="panel.operation.expired" class="ai-result-error" role="status">
        预览已过期，请重新生成并核对。
      </p>
      <p v-if="panel.operation.status.error" class="ai-result-error" role="status">
        {{ panel.operation.status.error }}
      </p>
      <div class="ai-result-actions">
        <button
          v-if="panel.operation.preview"
          type="button"
          class="ai-result-action ai-operation-confirm"
          :disabled="!canOperate || panel.operation.status.busy || !panel.operation.confirmable"
          @click="$emit('confirm', panel.operation.id)"
        >
          {{ panel.operation.status.busy ? '正在处理…' : '确认提交' }}
        </button>
        <button
          type="button"
          class="ai-result-action ai-operation-recover"
          :disabled="
            !canOperate ||
            panel.operation.status.busy ||
            panel.operation.status.outcome === 'unavailable'
          "
          @click="$emit('recover', panel.operation.id)"
        >
          {{ panel.operation.status.busy ? '正在核对…' : '核对结果' }}
        </button>
      </div>
    </div>
  </section>
  <button
    v-if="showWorkbench && panels.length"
    type="button"
    class="ai-result-action ai-workbench-action"
    @click="$emit('workbench')"
  >
    在工作台查看 →
  </button>
</template>

<script setup>
import { computed, onUnmounted, ref, watch } from 'vue';
import {
  formatToolDisplayName,
  getToolExecutionState,
  getWebAiToolRoute,
} from '@/utils/aiAgentPresentation';
import { isAiOperationId, isAiOperationPreview } from '@/utils/aiOperationProtocol';

defineOptions({ name: 'AiAgentResult' });
const props = defineProps({
  result: { type: [Object, Array], default: null },
  tool: { type: [String, Array], default: '' },
  args: { type: [Object, Array], default: () => ({}) },
  title: { type: String, default: '' },
  mode: { type: String, default: 'message' },
  depth: { type: Number, default: 0 },
  showWorkbench: { type: Boolean, default: false },
  operationStates: { type: Object, default: () => ({}) },
  canOperate: { type: Boolean, default: false },
});
defineEmits(['navigate', 'workbench', 'confirm', 'recover', 'select-candidate']);

const TABLE_PAGE_SIZE = 25;
const tablePages = ref({});
const tablePage = (panel, table) => tablePages.value[`${panel}:${table}`] || 1;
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
watch(() => props.result, () => { tablePages.value = {}; }, { deep: true });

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
  materialSource: '物料来源',
  location: '仓库',
  codeRule: '编码规则',
  bomAction: 'BOM处理',
  unit: '单位',
  unitName: '单位',
  quantity: '用量/数量',
  baseQuantity: '基数',
  oldQty: '原单台用量',
  newQty: '调整后用量',
  oldQuantity: '原单台用量',
  newQuantity: '调整后用量',
  finalQuantity: '单台用量',
  remainingCount: '剩余子件项数',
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
};
const titles = {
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
  'deletedAt',
  'createdBy',
  'updatedBy',
  'pagination',
  'hasMore',
  'confirmationToken',
  'operationId',
  'expiresAt',
]);

const fieldLabel = (key) => labels[key] || key;
const actionModes = { merged: '合并已有子件用量', added: '新增子件' };
const tableFields = {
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
      : ['status', 'approvalStatus'].includes(key)
        ? statuses[value] || String(value)
        : key === 'actionMode'
          ? actionModes[value] || String(value)
          : String(value);

function factsFrom(data, prefix = '', depth = 0) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || depth > 3) return [];
  return Object.entries(data).flatMap(([key, value]) => {
    if (omitted.has(key) || Array.isArray(value)) return [];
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

function destination(path, data = {}) {
  const route = { path, query: {} };
  if (path === '/basedata/boms') {
    const code = data.newMaterial?.code || data.product?.code || data.productCode;
    if (data.bomId) route.query.bomId = data.bomId;
    if (code) route.query.keyword = code;
    if (data.bomId || code) route.query.autoOpen = 'true';
  } else if (path === '/basedata/materials' && data.code) {
    route.query.keyword = data.code;
  } else if (path === '/purchase/requisitions') {
    if (data.requisitionId) route.query.requisitionId = data.requisitionId;
    if (data.requisitionNumber) route.query.keyword = data.requisitionNumber;
  } else if (['/sales/orders', '/purchase/orders'].includes(path)) {
    if (data.id) route.query.orderId = data.id;
    if (data.orderNo || data.orderNumber) route.query.orderNo = data.orderNo || data.orderNumber;
  }
  return Object.keys(route.query).length ? route : path;
}

function tableFrom(values, title, path, fields) {
  const records = values
    .filter((value) => value && typeof value === 'object' && !Array.isArray(value))
    .map((value) =>
      fields
        ? Object.fromEntries(Object.entries(value).filter(([key]) => fields.includes(key)))
        : value
    );
  const columns = [
    ...new Set(
      records.flatMap((row) =>
        Object.keys(row).filter((key) => scalar(row[key]) && !omitted.has(key))
      )
    ),
  ].slice(0, 12);
  const rows = records.map((values) => {
    const nested =
      props.depth < 3
        ? Object.entries(values)
            .filter(([key, value]) => !omitted.has(key) && Array.isArray(value))
            .map(([key, value]) => ({ title: fieldLabel(key), values: value }))
        : [];
    const facts = factsFrom(values);
    const action =
      ['/sales/orders', '/purchase/orders'].includes(path) && values.id
        ? destination(path, values)
        : path === '/basedata/boms' && values.bomId
          ? destination(path, values)
          : null;
    return {
      values,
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
  };
}

function normalize(result, tool = '', title = '', args = {}) {
  if (!result || typeof result !== 'object') return [];
  if (Array.isArray(result))
    return result.flatMap((item) => normalize(item.result, item.tool, '', item.args));
  if (result.type === 'finance_overview') {
    return [
      ...normalize(
        {
          ...result.data?.receivables,
          targetRoute: '/finance/ar/invoices',
          targetName: '应收发票',
        },
        '',
        '应收账款'
      ),
      ...normalize(
        { ...result.data?.payables, targetRoute: '/finance/ap/invoices', targetName: '应付发票' },
        '',
        '应付账款'
      ),
    ];
  }
  const operationId = isAiOperationId(result.operationId) ? result.operationId : '';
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
  const data = result.data;
  const path =
    getWebAiToolRoute(tool, args, result) ||
    (result.targetRoute === undefined ? typeRoutes[result.type] || '' : '');
  const tables = result.success === false ? [] : Array.isArray(data)
    ? [tableFrom(data, '明细', path)]
    : Object.entries(data || {})
        .filter(([key, value]) => !omitted.has(key) && Array.isArray(value))
        .map(([key, value]) => tableFrom(value, fieldLabel(key), path, tableFields[key]));
  if (Array.isArray(result.candidates) && result.candidates.length) {
    tables.push({ ...tableFrom(result.candidates, '候选物料', '', ['code', 'name', 'specs', 'materialCode', 'materialName', 'materialSpecs', 'productCode', 'productName', 'productSpecs', 'unit']), candidates: true });
  }
  const pagination = result.pagination || data?.pagination;
  const note = [
    result.note,
    Array.isArray(result.candidates) && result.candidates.length
      ? `已展示本次返回的 ${result.candidates.length} 个候选${result.hasMoreCandidates || result.candidatesComplete === false ? '；仍可能有更多匹配，请使用准确编码核对' : ''}。`
      : '',
    pagination?.total !== undefined
      ? `总计 ${pagination.total} 条；当前展示 ${tables[0]?.rows.length || 0} 条。`
      : '',
    data?.hasMore ? '当前结果已截取，请在业务页面查看完整明细。' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const actions = path
    ? [
        {
          route: destination(
            path,
            Array.isArray(data) || (preview && tool === 'create_material') ? {} : data
          ),
          label: `前往${result.targetName || (path === '/basedata/boms' ? 'BOM管理' : '业务页面')}${result.type === 'mutation_preview' ? '查看' : result.requiresUserAction ? '核对并提交' : ''}`,
        },
      ]
    : [];
  if (result.type === 'bom_comparison') {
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
      title: title || titles[result.type] || (tool ? formatToolDisplayName(tool) : '业务查询结果'),
      state: getToolExecutionState(result, operationId ? { [operationId]: operationStatus } : {}),
      error: result.success === false ? result.message || '查询未完成' : '',
      message: result.message,
      facts: result.success === false ? [] : factsFrom(data),
      tables,
      actions,
      note,
      operation: operationId
        ? {
            id: operationId,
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
</script>

<style scoped>
.ai-result-panel {
  margin-top: 12px;
  padding: 14px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 8px;
  background: var(--color-bg-card, #fff);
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
h4 {
  margin: 0;
  font-size: 14px;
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
.ai-workbench-action {
  margin-top: 12px;
}
</style>
