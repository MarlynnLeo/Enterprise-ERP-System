<template>
  <div class="batch-action-bar journal-actions" role="toolbar" aria-label="批量操作">
    <span v-if="permittedActions.length" class="batch-action-bar__label">批量操作</span>
    <span v-else-if="actions.length" class="batch-action-bar__description"
      >当前账号没有可用的批量操作权限</span
    >
    <ElButton
      v-for="action in permittedActions"
      :key="action.key || action.label"
      size="small"
      :type="action.type || 'primary'"
      :icon="action.icon"
      :disabled="loading || busy || initializing || !eligibleCount(action)"
      @click.stop="openAction(action)"
    >
      {{ action.label.startsWith('批量') ? action.label : `批量${action.label}` }}
      <span v-if="eligibleCount(action) !== rows.length"
        >（{{ eligibleCount(action) }}/{{ rows.length }}）</span
      >
    </ElButton>
    <ElButton
      v-if="unavailableActions.length"
      size="small"
      text
      :disabled="loading || busy || initializing"
      @click.stop="reasonsVisible = true"
      >不可用原因（{{ unavailableActions.length }}）</ElButton
    >
    <slot :rows="rows" :busy="busy" />
    <AppDialog v-model="reasonsVisible" title="不可用原因" width="640px" mode="view">
      <ul class="batch-action-bar__reasons">
        <li v-for="item in unavailableActions" :key="item.key">
          <strong>{{ item.label }}</strong
          >：{{ item.reason }}
        </li>
      </ul>
      <template #footer><ElButton @click="reasonsVisible = false">关闭</ElButton></template>
    </AppDialog>
    <AppDialog
      :model-value="visible"
      :title="`${currentAction?.label || ''} · ${snapshot.length} 条记录`"
      width="850px"
      mode="form"
      :loading="initializing"
      :show-close="!busy"
      :close-on-click-modal="!busy"
      :close-on-press-escape="!busy"
      @update:model-value="closeDialog"
    >
      <div class="batch-action-bar__summary" role="status" aria-live="polite">
        <template v-if="finished">
          成功 {{ successCount }} 条，失败 {{ failureCount }} 条，跳过 {{ skippedCount }} 条<span
            v-if="unknownCount"
            >，待核对 {{ unknownCount }} 条</span
          >
        </template>
        <template v-else-if="busy"
          >正在处理 {{ completed }} / {{ snapshot.length }} 条记录</template
        >
        <template v-else
          >本次处理 {{ pendingCount }} 条记录<span v-if="skippedCount"
            >，跳过 {{ skippedCount }} 条不符合条件的记录</span
          >。请核对后确认。</template
        >
      </div>
      <p v-if="currentAction?.description && !finished" class="batch-action-bar__description">
        {{ currentAction.description }}
      </p>
      <p v-if="unknownCount" class="batch-action-bar__notice" role="alert">
        部分记录的处理结果尚未确认。请刷新并核对单据状态及关联单据，确认未执行后再操作。
      </p>
      <p v-if="retryWriteKeys.length && !finished" class="batch-action-bar__description">
        重试沿用上次确认的填写内容和数量，避免重复生成单据。
      </p>
      <div v-if="currentAction?.fields?.length" class="batch-action-bar__fields">
        <label
          v-for="field in currentAction.fields"
          :key="field.key"
          class="batch-action-bar__field"
        >
          <span
            >{{ field.label
            }}<span v-if="field.required" class="batch-action-bar__error"> *</span></span
          >
          <textarea
            v-if="field.type === 'textarea'"
            v-model="values[field.key]"
            :placeholder="field.placeholder"
            :disabled="busy || finished || retryWriteKeys.length > 0"
            rows="3"
          />
          <select
            v-else-if="field.type === 'select'"
            v-model="values[field.key]"
            :disabled="busy || finished || retryWriteKeys.length > 0"
          >
            <option value="">请选择</option>
            <option v-for="option in field.options" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <input
            v-else
            v-model="values[field.key]"
            :type="field.type || 'text'"
            :min="field.min"
            :max="field.max"
            :step="field.step"
            :placeholder="field.placeholder"
            :disabled="busy || finished || retryWriteKeys.length > 0"
          />
        </label>
      </div>
      <p v-if="validationMessage && !finished" class="batch-action-bar__error" role="alert">
        {{ validationMessage }}
      </p>
      <p v-if="refreshError" class="batch-action-bar__error" role="alert">{{ refreshError }}</p>
      <div class="batch-action-bar__preview">
        <table>
          <thead>
            <tr>
              <th>记录</th>
              <th>处理状态</th>
              <th>说明</th>
            </tr>
          </thead>
          <tbody>
            <template v-for="result in results" :key="result.key">
              <tr>
                <td>{{ result.label }}</td>
                <td>
                  <span :class="`batch-action-bar__state--${result.status}`">{{
                    statusLabels[result.status]
                  }}</span>
                </td>
                <td>{{ result.message || '确认后执行' }}</td>
              </tr>
              <tr v-if="currentAction?.quantityItems && result.status === 'pending' && !finished">
                <td colspan="3">
                  <div
                    v-for="(item, index) in currentAction.quantityItems(result.row)"
                    :key="item.id ?? index"
                    class="batch-action-bar__quantity"
                  >
                    <span>{{
                      currentAction.quantityLabel?.(item) ||
                      item.materialName ||
                      item.productName ||
                      item.name ||
                      `明细 ${index + 1}`
                    }}</span>
                    <span>剩余 {{ currentAction.maxQuantity(item) }}</span>
                    <input
                      v-model.number="item[currentAction.quantityKey || 'quantity']"
                      type="number"
                      min="0"
                      :max="currentAction.maxQuantity(item)"
                      step="0.0001"
                      :aria-label="`${result.label} ${currentAction.quantityLabel?.(item) || item.materialName || item.productName || `明细 ${index + 1}`} 数量`"
                      :disabled="busy || retryWriteKeys.includes(result.key)"
                    />
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <template #footer>
        <ElButton :disabled="busy" @click="closeDialog(false)">{{
          finished ? '关闭' : '取消'
        }}</ElButton>
        <ElButton
          v-if="!finished"
          :type="currentAction?.type || 'primary'"
          :loading="busy"
          :disabled="
            !pendingCount ||
            loading ||
            initializing ||
            !isPermitted(currentAction) ||
            Boolean(validationMessage)
          "
          @click="confirmAction"
          >确认{{ currentAction?.label }}（{{ pendingCount }} 条）</ElButton
        >
        <ElButton
          v-else-if="failureCount"
          type="primary"
          :disabled="loading || busy || initializing || !isPermitted(currentAction)"
          @click="retryFailures"
          >重试失败项（{{ failureCount }} 条）</ElButton
        >
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, shallowRef } from 'vue';
import { getActivePinia } from 'pinia';
import { ElButton } from 'element-plus/es/components/button/index';
import 'element-plus/es/components/button/style/css';
import AppDialog from '@/components/ui/AppDialog.vue';
import { useAuthStore } from '@/stores/auth';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { clearAllRequestCaches } from '@/utils/requestOptimizer';
import {
  previewBatchOperation,
  runBatchOperation,
  snapshotBatchRows,
} from '@/utils/batchOperations';

const props = defineProps({
  rows: { type: Array, default: () => [] },
  actions: { type: Array, default: () => [] },
  refresh: { type: Function, default: undefined },
  loading: { type: Boolean, default: false },
});
const emit = defineEmits(['complete', 'busy-change']);
const authStore = getActivePinia() ? useAuthStore() : null;
const visible = ref(false);
const reasonsVisible = ref(false);
const active = ref(true);
const busy = ref(false);
const initializing = ref(false);
let preparationRequest = 0;
const finished = ref(false);
const completed = ref(0);
const currentAction = shallowRef(null);
const snapshot = ref([]);
const results = ref([]);
const refreshError = ref('');
const values = ref({});
const retryWriteKeys = ref([]);
const statusLabels = {
  pending: '待处理',
  success: '成功',
  failed: '失败',
  skipped: '跳过',
  unknown: '待核对',
};
const countStatus = (status) => results.value.filter((result) => result.status === status).length;
const successCount = computed(() => countStatus('success'));
const failureCount = computed(() => countStatus('failed'));
const skippedCount = computed(() => countStatus('skipped'));
const unknownCount = computed(() => countStatus('unknown'));
const pendingCount = computed(() => countStatus('pending'));
const isPermitted = (action) => {
  if (!action || (action.visible && !action.visible())) return false;
  if (!action.permission) return true;
  const permissions = Array.isArray(action.permission) ? action.permission : [action.permission];
  return Boolean(
    authStore?.permissionsLoaded &&
    permissions.some((permission) => authStore.hasPermission(permission))
  );
};
const permittedActions = computed(() => props.actions.filter(isPermitted));
const eligibleCount = (action) =>
  props.rows.filter((row) => !action.canRun || action.canRun(row)).length;
const unavailableActions = computed(() =>
  props.rows.length
    ? permittedActions.value
        .filter((action) => !eligibleCount(action))
        .map((action) => ({
          key: action.key || action.label,
          label: action.label,
          reason: [
            ...new Set(
              props.rows.map((row) => action.skipReason?.(row) || '所选记录的当前状态不允许此操作')
            ),
          ].join('；'),
        }))
    : []
);
const validationMessage = computed(() => {
  const action = currentAction.value;
  if (initializing.value) return '';
  for (const field of action?.fields || []) {
    const value = values.value[field.key];
    if (field.required && (value === undefined || value === null || String(value).trim() === ''))
      return `请填写${field.label}`;
    if (
      field.type === 'number' &&
      value !== '' &&
      (!Number.isFinite(Number(value)) ||
        (field.min !== undefined && Number(value) < field.min) ||
        (field.max !== undefined && Number(value) > field.max))
    )
      return `${field.label}超出允许范围`;
  }
  if (action?.quantityItems) {
    for (const result of results.value.filter((item) => item.status === 'pending')) {
      const items = action.quantityItems(result.row) || [];
      const key = action.quantityKey || 'quantity';
      if (!items.some((item) => Number(item[key]) > 0))
        return `${result.label}：请至少填写一项数量`;
      if (
        items.some(
          (item) =>
            !Number.isFinite(Number(item[key])) ||
            Number(item[key]) < 0 ||
            Number(item[key]) > Number(action.maxQuantity(item))
        )
      )
        return `${result.label}：数量必须在 0 和剩余数量之间`;
    }
  }
  return (
    action?.validate?.(
      values.value,
      results.value.filter((result) => result.status === 'pending').map((result) => result.row)
    ) || ''
  );
});

const replaceResults = (next) => {
  const byKey = new Map(next.map((result) => [result.key, result]));
  results.value = results.value.map((result) => byKey.get(result.key) || result);
  snapshot.value = results.value.map((result) => result.row);
  completed.value = results.value.filter((result) => result.status !== 'pending').length;
};
const invalidatePreparation = () => {
  preparationRequest++;
  if (initializing.value) {
    initializing.value = false;
    emit('busy-change', false);
  }
};
const leavePage = () => {
  active.value = false;
  visible.value = false;
  reasonsVisible.value = false;
  invalidatePreparation();
};
onActivated(() => {
  active.value = true;
});
onDeactivated(leavePage);
onBeforeUnmount(leavePage);

const prepareRows = async (action, keys, request) => {
  initializing.value = true;
  emit('busy-change', true);
  try {
    for (const key of keys) {
      if (request !== preparationRequest || !active.value || !visible.value) return;
      const result = results.value.find((item) => item.key === key);
      const row = result.row;
      try {
        const prepared = await action.prepare(row);
        if (request !== preparationRequest || !active.value || !visible.value) return;
        const nextRow = { ...row, ...prepared };
        delete nextRow._batchPreparationError;
        const next = previewBatchOperation([nextRow], action)[0];
        replaceResults([{ ...next, key }]);
      } catch (error) {
        if (request !== preparationRequest || !active.value || !visible.value) return;
        const nextRow = {
          ...row,
          _batchPreparationError: getApiErrorMessage(error, '读取记录失败'),
        };
        replaceResults([
          { ...result, row: nextRow, status: 'failed', message: nextRow._batchPreparationError },
        ]);
      }
    }
    if (!pendingCount.value) finished.value = true;
  } finally {
    if (request === preparationRequest) {
      initializing.value = false;
      emit('busy-change', false);
    }
  }
};

const openAction = async (action, rows = props.rows) => {
  if (!active.value || props.loading || busy.value || initializing.value || !isPermitted(action))
    return;
  const request = ++preparationRequest;
  currentAction.value = action;
  retryWriteKeys.value = [];
  snapshot.value = snapshotBatchRows(rows, action.getKey).map((row) => {
    const next = { ...row };
    delete next._batchPreparationError;
    return next;
  });
  values.value = Object.fromEntries(
    (action.fields || []).map((field) => [
      field.key,
      typeof field.value === 'function' ? field.value(snapshot.value) : (field.value ?? ''),
    ])
  );
  results.value = previewBatchOperation(snapshot.value, action);
  completed.value = 0;
  finished.value = false;
  refreshError.value = '';
  visible.value = true;
  if (!action.prepare) return;
  await prepareRows(
    action,
    results.value.filter((result) => result.status === 'pending').map((result) => result.key),
    request
  );
};
const closeDialog = (next) => {
  if (busy.value) return;
  visible.value = Boolean(next);
  if (!visible.value) invalidatePreparation();
};
const confirmAction = async () => {
  const action = currentAction.value;
  if (
    !active.value ||
    !visible.value ||
    busy.value ||
    initializing.value ||
    finished.value ||
    props.loading ||
    !isPermitted(action) ||
    !pendingCount.value ||
    validationMessage.value
  )
    return;
  const queue = results.value.filter((result) => result.status === 'pending');
  busy.value = true;
  emit('busy-change', true);
  try {
    replaceResults(
      await runBatchOperation({
        rows: queue.map((result) => result.row),
        rowKeys: queue.map((result) => result.key),
        action,
        values: { ...values.value },
        concurrency: action.concurrency || 1,
        onProgress: replaceResults,
      })
    );
    // A refresh failure cannot turn successful writes into retryable failures.
    try {
      clearAllRequestCaches();
      await (action.refresh || props.refresh)?.();
    } catch (error) {
      refreshError.value = `操作已执行，列表刷新失败：${getApiErrorMessage(error, '请关闭后刷新列表')}`;
    }
    const payload = {
      results: results.value,
      successes: results.value.filter((result) => result.status === 'success'),
      failures: results.value.filter((result) => result.status === 'failed'),
      unknown: results.value.filter((result) => result.status === 'unknown'),
      skipped: results.value.filter((result) => result.status === 'skipped'),
    };
    finished.value = true;
    emit('complete', payload);
    action.onComplete?.(payload);
  } finally {
    busy.value = false;
    emit('busy-change', false);
  }
};
const retryFailures = async () => {
  const action = currentAction.value;
  if (
    !active.value ||
    !visible.value ||
    busy.value ||
    initializing.value ||
    !finished.value ||
    props.loading ||
    !isPermitted(action)
  )
    return;
  const failed = results.value.filter((result) => result.status === 'failed');
  if (!failed.length) return;
  const request = ++preparationRequest;
  const readFailures = failed
    .filter((result) => result.row._batchPreparationError)
    .map((result) => result.key);
  retryWriteKeys.value = failed
    .filter((result) => !result.row._batchPreparationError)
    .map((result) => result.key);
  finished.value = false;
  refreshError.value = '';
  // Write failures keep the confirmed quantities and shared values. Re-reading
  // them could change the payload and invalidate a downstream idempotency key.
  replaceResults(
    failed.map((result) => {
      const row = { ...result.row };
      delete row._batchPreparationError;
      return { ...previewBatchOperation([row], action)[0], key: result.key };
    })
  );
  if (action.prepare && readFailures.length) await prepareRows(action, readFailures, request);
  if (request === preparationRequest && active.value && visible.value && !pendingCount.value)
    finished.value = true;
};
</script>

<style scoped>
.batch-action-bar {
  display: flex;
  align-items: center;
  gap: 8px;
}
.batch-action-bar__label {
  color: var(--color-primary-text, var(--color-primary));
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
}
.batch-action-bar__summary {
  padding: 12px 16px;
  margin-bottom: 12px;
  background: var(--color-primary-light-9);
  border-radius: 4px;
}
.batch-action-bar__description {
  white-space: normal;
  color: var(--color-text-regular);
}
.batch-action-bar__notice,
.batch-action-bar__state--unknown {
  color: var(--color-warning);
  white-space: normal;
}
.batch-action-bar__reasons {
  margin: 0;
  padding-left: 20px;
  white-space: normal;
  color: var(--color-text-regular);
}
.batch-action-bar__reasons li + li {
  margin-top: 12px;
}
.batch-action-bar__fields {
  margin: 12px 0;
}
.batch-action-bar__field {
  display: grid;
  grid-template-columns: 120px minmax(0, 1fr);
  align-items: start;
  gap: 12px;
  margin-bottom: 12px;
  white-space: normal;
}
.batch-action-bar__field input,
.batch-action-bar__field textarea,
.batch-action-bar__field select {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 8px 12px;
  border: 1px solid var(--color-border-base);
  border-radius: 4px;
  color: var(--color-text-regular);
  background: var(--color-bg-base);
  font: inherit;
}
.batch-action-bar__error,
.batch-action-bar__state--failed {
  color: var(--color-danger);
  white-space: normal;
}
.batch-action-bar__state--success {
  color: var(--color-success);
}
.batch-action-bar__state--skipped {
  color: var(--color-text-secondary);
}
.batch-action-bar__preview {
  max-height: 360px;
  overflow: auto;
}
.batch-action-bar__preview table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  text-align: left;
}
.batch-action-bar__preview th,
.batch-action-bar__preview td {
  padding: 8px 12px;
  border-bottom: 1px solid var(--color-border);
  white-space: normal;
  overflow-wrap: anywhere;
}
.batch-action-bar__preview th {
  position: sticky;
  top: 0;
  background: var(--color-bg-page);
}
.batch-action-bar__preview th:first-child {
  width: 28%;
}
.batch-action-bar__preview th:nth-child(2) {
  width: 15%;
}
.batch-action-bar__quantity {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 110px 110px;
  align-items: center;
  gap: 12px;
  margin: 8px 0;
}
.batch-action-bar__quantity input {
  min-width: 0;
  width: 100%;
  box-sizing: border-box;
  padding: 4px 8px;
  border: 1px solid var(--color-border-base);
  border-radius: 4px;
  color: var(--color-text-regular);
  background: var(--color-bg-base);
}
</style>
