<template>
  <section v-if="displayedWorkbench" class="ai-business-workbench" aria-label="全域业务看板">
    <header class="workbench-heading">
      <div>
        <h3>
          {{
            liveResult
              ? `${recordTarget?.kind === 'bom' ? 'BOM' : workbenchOrderLabel(recordTarget?.kind)}最新明细`
              : displayedWorkbench.title || '业务查询结果'
          }}
        </h3>
        <p v-if="displayedWorkbench.timestamp && !liveResult">
          结果时间：{{ displayedWorkbench.timestamp }}
        </p>
      </div>
      <div v-if="showTargetControls" class="workbench-controls">
        <select
          v-if="targets.length > 1"
          v-model="selectedKey"
          aria-label="选择要编辑明细的单据"
          :disabled="editing"
          @change="changeTarget"
        >
          <option v-for="target in targets" :key="target.key" :value="target.key">
            {{ target.label }}
          </option>
        </select>
        <a
          v-else-if="
            selectedTarget &&
            mayEdit(selectedTarget.kind) &&
            blockedTargetKey !== selectedTarget.key &&
            !editing &&
            !savedIdentityUnknown
          "
          :href="viewHref"
          class="workbench-document"
          data-testid="document-code-link"
          title="查看单据"
          @click.prevent="viewSelected"
          >{{ selectedTarget.label }}</a
        >
        <span v-else class="workbench-document">{{ selectedTarget?.label }}</span>
        <button
          v-if="
            selectedTarget &&
            mayEdit(selectedTarget.kind) &&
            blockedTargetKey !== selectedTarget.key &&
            !editing &&
            !savedIdentityUnknown
          "
          type="button"
          class="workbench-edit"
          data-testid="edit-details"
          @click="startEditing()"
        >
          编辑明细
        </button>
        <button
          v-else-if="selectedTarget && !editing && !savedIdentityUnknown"
          type="button"
          class="workbench-edit"
          data-testid="view-document"
          :disabled="!canOperate"
          @click="viewSelected"
        >
          查看单据
        </button>
      </div>
    </header>
    <p v-if="pendingChange" class="workbench-note" role="status">
      有新的查询结果，保存或取消当前编辑后显示。
    </p>
    <p v-if="notice" class="workbench-note" role="status">{{ notice }}</p>
    <p v-if="error" class="workbench-error" role="alert">{{ error }}</p>
    <div v-if="loading" class="workbench-loading" role="status">
      正在读取完整单据明细…
      <button type="button" @click="cancelLoading">取消</button>
    </div>
    <template v-else-if="editorOpen && record && recordTarget">
      <p v-if="recordTarget.kind === 'bom'" class="workbench-note">
        {{ recordTarget.label }} · 完整明细 {{ record.details.length }} 项。
        {{ bomIsApproved(record) ? '保存后生成新版本待审核草稿。' : '保存后仍保留业务审核。' }}
      </p>
      <div :inert="!mayEdit(recordTarget.kind) ? true : undefined">
        <BomFormDialog
          v-if="recordTarget.kind === 'bom'"
          :key="editorKey"
          :model-value="editorOpen"
          :edit-data="record"
          embedded
          @update:model-value="handleEditorVisibility"
          @success="handleSaved"
        />
        <AiWorkbenchOrderDetails
          v-else
          :key="editorKey"
          :model-value="editorOpen"
          :kind="recordTarget.kind"
          :edit-data="record"
          :readonly="!mayEdit(recordTarget.kind)"
          @update:model-value="handleEditorVisibility"
          @success="handleSaved"
        />
      </div>
    </template>
    <p v-else-if="saveReloading" class="workbench-note" role="status">已保存，正在读取最新明细…</p>
    <div v-else-if="savedDataUnavailable" class="workbench-note">
      <p>
        {{
          savedIdentityUnknown
            ? '保存已完成，但返回的单据编号不完整，请用物料编码或单号重新查询。'
            : '单据已保存，当前无法读取最新明细。'
        }}
      </p>
      <button
        v-if="recordTarget?.id"
        type="button"
        class="workbench-edit"
        @click="reloadSavedRecord"
      >
        重新加载明细
      </button>
    </div>
    <AiAgentResult
      v-else
      :result="liveResult || displayedWorkbench.result"
      :tool="liveResult ? liveTool : displayedWorkbench.toolUsed"
      :args="liveResult ? {} : displayedWorkbench.toolArgs"
      :operation-states="operationStates"
      :can-operate="canOperate"
      :show-navigation="!targets.length"
      :allow-row-actions="!showTargetControls"
      :editable-routes="editableRoutes"
      mode="workbench"
      @edit="editRoute"
      @navigate="$emit('navigate', $event)"
      @confirm="$emit('confirm', $event)"
      @recover="$emit('recover', $event)"
      @select-candidate="$emit('select-candidate', $event)"
    />
  </section>
</template>

<script setup>
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import { useAuthStore } from '@/stores/auth';
import { bomApi } from '@/api/bom';
import { baseDataApi } from '@/api/baseData';
import { parseDataObject, parsePaginatedData } from '@/utils/responseParser';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { canMaintainMaterialPrices } from '@/utils/priceVisibility';
import { requireWorkbenchRevision } from '@/utils/workbenchRevision';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import {
  WORKBENCH_KINDS,
  bomIsApproved,
  findWorkbenchRouteTarget,
  getWorkbenchTargets,
  liveWorkbenchBomResult,
  workbenchId,
  workbenchTarget,
} from '@/utils/aiWorkbenchTargets';
import {
  canEditWorkbenchOrder,
  loadWorkbenchOrder,
  workbenchOrderItems,
  workbenchOrderLabel,
  workbenchOrderPermission,
} from '@/utils/aiWorkbenchOrderDetails';
import AiAgentResult from './AiAgentResult.vue';
import AiWorkbenchOrderDetails from './AiWorkbenchOrderDetails.vue';
import BomFormDialog from '@/views/baseData/components/BomFormDialog.vue';

const props = defineProps({
  workbench: { type: Object, default: null },
  owner: { type: String, default: '' },
  canOperate: { type: Boolean, default: false },
  operationStates: { type: Object, default: () => ({}) },
});
const emit = defineEmits(['navigate', 'confirm', 'recover', 'select-candidate', 'editing']);
const auth = useAuthStore();
const displayedWorkbench = shallowRef(null);
const pendingWorkbench = shallowRef(null);
const pendingChange = ref(false);
const selectedKey = ref('');
const resolvedTargets = ref({});
const overrides = ref({});
const extraTargets = ref([]);
const record = shallowRef(null);
const recordTarget = shallowRef(null);
const editorOpen = ref(false);
const loading = ref(false);
const saveReloading = ref(false);
const savedDataUnavailable = ref(false);
const savedIdentityUnknown = ref(false);
const blockedTargetKey = ref('');
const error = ref('');
const notice = ref('');
const liveResult = shallowRef(null);
let revision = 0;
let editorSession = null;

const editing = computed(() => editorOpen.value || loading.value || saveReloading.value);
const authContext = computed(() =>
  JSON.stringify([
    props.owner,
    auth.user?.id,
    auth.isAuthenticated,
    auth.permissionsLoaded,
    auth.permissions || [],
    auth.getSessionGeneration?.(),
  ])
);
const permission = (kind) =>
  kind === 'bom' ? 'basedata:boms:update' : workbenchOrderPermission(kind);
const mayEdit = (kind) =>
  !!(
    props.canOperate &&
    auth.isAuthenticated &&
    auth.permissionsLoaded &&
    typeof auth.hasPermission === 'function' &&
    permission(kind) &&
    auth.hasPermission(permission(kind)) &&
    (['bom', 'purchase-requisition'].includes(kind) ||
      canMaintainMaterialPrices(auth.hasPermission))
  );
const targets = computed(() => {
  const base = getWorkbenchTargets(
    displayedWorkbench.value?.result,
    displayedWorkbench.value?.toolUsed,
    displayedWorkbench.value?.toolArgs
  );
  const values = [
    ...base.flatMap((target) => resolvedTargets.value[target.key] || [target]),
    ...extraTargets.value,
  ].map((target) => overrides.value[target.key] || target);
  return [...new Map(values.map((target) => [target.key, target])).values()];
});
const selectedTarget = computed(
  () => targets.value.find((target) => target.key === selectedKey.value) || targets.value[0]
);
const showTargetControls = computed(
  () =>
    targets.value.length &&
    (targets.value.length === 1 ||
      targets.value.some((target) => target.kind === 'bom') ||
      editing.value ||
      liveResult.value)
);
const editableRoutes = computed(() =>
  Object.entries(WORKBENCH_KINDS)
    .filter(([, kind]) => mayEdit(kind))
    .map(([route]) => route)
);
const editorKey = computed(() => `${revision}:${recordTarget.value?.key || ''}`);
const viewHref = computed(() => {
  const route = selectedDocumentRoute();
  return route ? `${route.path}?${new URLSearchParams(route.query).toString()}` : '';
});
const liveTool = computed(
  () =>
    ({
      bom: 'query_bom',
      'purchase-requisition': 'query_purchase_requisitions',
      'purchase-order': 'query_purchase_orders',
      'sales-order': 'query_sales_orders',
    })[recordTarget.value?.kind] || ''
);

function clearRecord() {
  record.value = null;
  recordTarget.value = null;
  liveResult.value = null;
  savedDataUnavailable.value = false;
  savedIdentityUnknown.value = false;
  blockedTargetKey.value = '';
  error.value = '';
}
function applyWorkbench(value, keepNotice = false) {
  revision++;
  requestScope.invalidate();
  displayedWorkbench.value = value;
  pendingWorkbench.value = null;
  pendingChange.value = false;
  resolvedTargets.value = {};
  overrides.value = {};
  extraTargets.value = [];
  selectedKey.value = '';
  clearRecord();
  if (!keepNotice) notice.value = '';
  selectedKey.value = targets.value[0]?.key || '';
}
function finishEditing(keepNotice = false) {
  editorOpen.value = false;
  loading.value = false;
  saveReloading.value = false;
  editorSession = null;
  if (pendingChange.value) applyWorkbench(pendingWorkbench.value, keepNotice);
}
function leave() {
  revision++;
  editorOpen.value = false;
  loading.value = false;
  saveReloading.value = false;
  editorSession = null;
  pendingChange.value = false;
  pendingWorkbench.value = null;
  clearRecord();
}
const requestScope = usePageRequestScope({ onLeave: leave });
watch(editing, (value) => emit('editing', value), { immediate: true, flush: 'sync' });
watch(
  () => props.workbench,
  (value) => {
    if (editing.value) {
      pendingWorkbench.value = value;
      pendingChange.value = true;
    } else applyWorkbench(value);
  },
  { immediate: true, flush: 'sync' }
);
watch(
  authContext,
  () => {
    leave();
    requestScope.invalidate();
    displayedWorkbench.value = null;
    resolvedTargets.value = {};
    overrides.value = {};
    extraTargets.value = [];
    notice.value = '';
  },
  { flush: 'sync' }
);

function changeTarget() {
  if (!editing.value) {
    clearRecord();
    notice.value = '';
  }
}
function selectedDocumentRoute() {
  const target = selectedTarget.value;
  if (!target) return null;
  const path = Object.keys(WORKBENCH_KINDS).find((path) => WORKBENCH_KINDS[path] === target.kind);
  if (!path) return null;
  const query =
    target.kind === 'bom'
      ? {
          ...(target.id ? { bomId: target.id } : {}),
          ...(target.code ? { keyword: target.code } : {}),
          autoOpen: 'true',
        }
      : target.kind === 'purchase-requisition'
        ? { requisitionId: target.id, keyword: target.code }
        : { orderId: target.id, orderNo: target.code };
  return { path, query };
}
function viewSelected() {
  if (!props.canOperate || editing.value || savedIdentityUnknown.value) return;
  const route = selectedDocumentRoute();
  if (route) emit('navigate', route);
}
const identity = (value) =>
  String(value ?? '')
    .trim()
    .normalize('NFKC')
    .toUpperCase();
const field = (value, key) =>
  value?.[key] ?? value?.[key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)];
function assertBom(record, target) {
  if (
    !record ||
    workbenchId(record.id) !== target.id ||
    !Array.isArray(record.details) ||
    !workbenchId(field(record, 'productId')) ||
    (target.productId && workbenchId(field(record, 'productId')) !== target.productId) ||
    (target.code &&
      field(record, 'productCode') &&
      identity(field(record, 'productCode')) !== identity(target.code)) ||
    record.details.some((row) => !row || typeof row !== 'object' || !workbenchId(row.id)) ||
    ['totalItems', 'detailsCount'].some(
      (key) => field(record, key) != null && Number(field(record, key)) !== record.details.length
    ) ||
    [true, 1, '1'].includes(record.truncated) ||
    [true, 1, '1'].includes(record.hasMore)
  ) {
    throw new Error('BOM 身份或完整明细缺失，请重新读取完整 BOM。');
  }
  requireWorkbenchRevision(record);
  return record;
}
async function loadRecord(target) {
  if (target.kind === 'bom')
    return assertBom(parseDataObject(await bomApi.getBom(target.id), { enableLog: false }), target);
  const loaded = await loadWorkbenchOrder(target.kind, target.id);
  // Detail GETs do not calculate every list-only workflow flag. Keep known blockers.
  for (const [key, value] of Object.entries(target.restrictions || {})) {
    if ([true, 1, '1', 'true'].includes(value)) loaded[key] = true;
  }
  if (loaded.hasEffectiveOutbound === true) loaded.hasDraftOutbound = true;
  return loaded;
}
async function resolveBoms(target, current) {
  let productId = target.productId;
  if (!productId) {
    const response = await baseDataApi.getMaterials({
      keyword: target.code,
      page: 1,
      pageSize: 100,
    });
    if (!current()) return [];
    const matches = parsePaginatedData(response, { enableLog: false }).list.filter(
      (row) => identity(row.code) === identity(target.code) && workbenchId(row.id)
    );
    if (matches.length !== 1) throw new Error('无法唯一定位此产品，请先用完整物料编码查询 BOM。');
    productId = workbenchId(matches[0].id);
  }
  const found = [];
  let page = 1;
  let totalPages = 1;
  do {
    const response = await bomApi.getBoms({ productId, page, pageSize: 100 });
    if (!current()) return [];
    const parsed = parsePaginatedData(response, { pageSize: 100, enableLog: false });
    totalPages = parsed.totalPages;
    for (const row of parsed.list) {
      if (workbenchId(field(row, 'productId')) !== productId || Number(row.status) === 2) continue;
      if (
        target.code &&
        field(row, 'productCode') &&
        identity(target.code) !== identity(field(row, 'productCode'))
      ) {
        throw new Error('BOM 对应的产品编码与查询目标不一致，请重新查询。');
      }
      const resolved = workbenchTarget({
        ...target,
        id: row.id,
        productId,
        code: target.code || field(row, 'productCode'),
        name: field(row, 'productName') || target.name,
        version: row.version,
      });
      if (resolved?.id) found.push(resolved);
    }
    page++;
  } while (page <= totalPages);
  if (!found.length) throw new Error('此产品没有可编辑的 BOM。');
  return [...new Map(found.map((value) => [value.key, value])).values()];
}
async function startEditing(chosen = selectedTarget.value) {
  if (!chosen || editing.value || !mayEdit(chosen.kind)) return;
  error.value = '';
  notice.value = '';
  loading.value = true;
  const principal = authContext.value;
  const startedRevision = revision;
  const active = requestScope.start('record');
  const belongs = () => active() && principal === authContext.value && startedRevision === revision;
  const current = () => belongs() && mayEdit(chosen.kind);
  let target = chosen;
  try {
    if (target.kind === 'bom' && !target.id) {
      const versions = await resolveBoms(target, current);
      if (!current()) return;
      resolvedTargets.value = { ...resolvedTargets.value, [target.key]: versions };
      selectedKey.value = versions[0].key;
      if (versions.length > 1) {
        notice.value = '此产品有多个 BOM 版本，请选择要编辑的版本。';
        return;
      }
      target = versions[0];
    }
    const loaded = await loadRecord(target);
    if (!current()) return;
    if (
      target.kind === 'bom'
        ? Number(loaded.status) === 2
        : !canEditWorkbenchOrder(target.kind, loaded)
    ) {
      blockedTargetKey.value = target.key;
      record.value = loaded;
      recordTarget.value = target;
      selectedKey.value = target.key;
      liveResult.value = makeLiveResult(loaded, target);
      throw new Error(
        target.kind === 'bom'
          ? '归档 BOM 不可修改，请选择当前版本。'
          : '当前单据状态或关联业务不允许修改明细。'
      );
    }
    record.value = loaded;
    recordTarget.value = target;
    selectedKey.value = target.key;
    editorSession = { principal, revision: startedRevision, target };
    editorOpen.value = true;
    liveResult.value = makeLiveResult(loaded, target);
    savedDataUnavailable.value = false;
  } catch (caught) {
    if (current()) error.value = getApiErrorMessage(caught) || caught.message || '读取完整明细失败';
  } finally {
    if (belongs()) {
      loading.value = false;
      if (!editorOpen.value && pendingChange.value) finishEditing();
    }
  }
}
function editRoute(route) {
  const target = findWorkbenchRouteTarget(route, targets.value);
  if (!target || !mayEdit(target.kind) || editing.value) return;
  if (!targets.value.some((value) => value.key === target.key))
    extraTargets.value = [...extraTargets.value, target];
  selectedKey.value = target.key;
  startEditing(target);
}
function cancelLoading() {
  requestScope.invalidate();
  finishEditing();
}
function handleEditorVisibility(value) {
  if (value) return;
  editorOpen.value = false;
  // Existing forms close before emitting success. Let success own its refresh.
  nextTick(() => {
    if (!saveReloading.value && !editorOpen.value) finishEditing();
  });
}
function makeLiveResult(value, target) {
  if (target.kind === 'bom') return liveWorkbenchBomResult(value, target);
  const items = workbenchOrderItems(target.kind, value);
  const requisition = target.kind === 'purchase-requisition';
  return {
    success: true,
    type: 'workbench_document',
    data: {
      id: value.id,
      status: value.status,
      ...(requisition
        ? {
            requisitionId: value.id,
            requisitionNumber:
              field(value, 'requisitionNumber') || field(value, 'requisitionNo') || target.code,
            requestDate: field(value, 'requestDate'),
          }
        : {
            orderId: value.id,
            orderNo: field(value, 'orderNo') || field(value, 'orderNumber') || target.code,
            orderDate: field(value, 'orderDate'),
            supplierName: field(value, 'supplierName'),
            customerName: field(value, 'customerName'),
            totalAmount: field(value, 'totalAmount'),
          }),
      totalItems: items.length,
      items,
    },
  };
}
async function handleSaved(payload) {
  const session = editorSession;
  if (!session || session.principal !== authContext.value || session.revision !== revision) return;
  saveReloading.value = true;
  editorOpen.value = false;
  const saved = payload?.record || payload;
  const savedId = workbenchId(payload?.id || saved?.id);
  const target = workbenchTarget({
    ...session.target,
    id: savedId,
    version: saved?.version || session.target.version,
  });
  if (!target?.id || (target.kind !== 'bom' && target.id !== session.target.id)) {
    error.value = '保存请求已完成，但没有返回有效单据编号，无法读取最新明细。';
    savedDataUnavailable.value = true;
    savedIdentityUnknown.value = true;
    liveResult.value = null;
    recordTarget.value = null;
    record.value = null;
    finishEditing(true);
    return;
  }
  overrides.value = { ...overrides.value, [session.target.key]: target };
  selectedKey.value = target.key;
  recordTarget.value = target;
  savedIdentityUnknown.value = false;
  record.value = saved;
  liveResult.value = null;
  notice.value = `已保存${target.kind === 'bom' ? ' BOM' : workbenchOrderLabel(target.kind)} ${target.label}，保留原业务审核流程。`;
  const active = requestScope.start('record');
  const current = () =>
    active() && session.principal === authContext.value && session.revision === revision;
  try {
    const loaded = await loadRecord(target);
    if (!current()) return;
    record.value = loaded;
    liveResult.value = makeLiveResult(loaded, target);
    savedDataUnavailable.value = false;
    error.value = '';
  } catch (caught) {
    if (!current()) return;
    // A successful write remains successful even if the following GET fails.
    if (target.kind === 'bom' && Array.isArray(saved?.details)) {
      liveResult.value = makeLiveResult(saved, target);
    } else if (
      target.kind !== 'bom' &&
      (Array.isArray(saved?.items) || Array.isArray(saved?.materials))
    ) {
      liveResult.value = makeLiveResult(saved, target);
    } else savedDataUnavailable.value = true;
    error.value = `已保存；重新读取最新明细失败：${getApiErrorMessage(caught) || caught.message || '请稍后重试'}`;
  } finally {
    if (current()) finishEditing(true);
  }
}
async function reloadSavedRecord() {
  const target = recordTarget.value;
  if (!target?.id || !mayEdit(target.kind) || editing.value) return;
  saveReloading.value = true;
  const principal = authContext.value;
  const startedRevision = revision;
  const active = requestScope.start('record');
  const current = () => active() && principal === authContext.value && startedRevision === revision;
  try {
    const loaded = await loadRecord(target);
    if (!current()) return;
    record.value = loaded;
    liveResult.value = makeLiveResult(loaded, target);
    savedDataUnavailable.value = false;
    error.value = '';
  } catch (caught) {
    if (current())
      error.value = `已保存；重新读取明细失败：${getApiErrorMessage(caught) || caught.message}`;
  } finally {
    if (current()) finishEditing(true);
  }
}
</script>

<style scoped>
.ai-business-workbench {
  min-width: 0;
}
.workbench-heading {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  margin-bottom: 14px;
  border-bottom: 1px solid var(--color-border-base, #e2e8f0);
}
.workbench-heading h3 {
  margin: 0;
  font-size: 16px;
  color: var(--color-text-primary, #0f172a);
}
.workbench-heading p {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--color-text-secondary, #64748b);
}
.workbench-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.workbench-controls select {
  max-width: 100%;
  padding: 7px 9px;
  border: 1px solid var(--color-border-base, #e2e8f0);
  border-radius: 6px;
  background: var(--color-bg-base, #fff);
  color: var(--color-text-primary, #1e293b);
}
.workbench-document,
.workbench-note {
  color: var(--color-text-secondary, #64748b);
  font-size: 13px;
  line-height: 1.6;
}
.workbench-document[href] {
  color: var(--color-primary, #2563eb);
  text-decoration: underline;
  text-underline-offset: 2px;
}
.workbench-note {
  margin: 8px 0 12px;
}
.workbench-error {
  color: var(--color-danger, #dc2626);
  font-size: 13px;
  line-height: 1.6;
}
.workbench-edit,
.workbench-loading button {
  padding: 7px 12px;
  border: 1px solid var(--color-primary, #2563eb);
  border-radius: 6px;
  background: var(--color-primary, #2563eb);
  color: var(--color-on-primary, #fff);
  font: inherit;
  font-size: 13px;
  cursor: pointer;
}
.workbench-edit:focus-visible,
.workbench-controls select:focus-visible {
  outline: 2px solid var(--color-primary, #2563eb);
  outline-offset: 2px;
}
.workbench-loading {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 20px 0;
  color: var(--color-text-secondary, #64748b);
}
</style>
