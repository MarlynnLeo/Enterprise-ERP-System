<template>
  <div class="cost-closing-page module-page">
    <PageHeader title="成本关账" :subtitle="statusText">
      <template #actions>
        <el-select
          v-model="selectedPeriodId"
          placeholder="选择期间"
          filterable
          :loading="periodsLoading"
          :disabled="executing"
          class="form-control-240"
          @change="loadStatus"
        >
          <el-option
            v-for="period in periods"
            :key="period.id"
            :label="costPeriodLabel(period)"
            :value="period.id"
          />
        </el-select>
        <el-button :icon="Refresh" @click="refreshChecks" :loading="loading || periodsLoading" :disabled="executing">刷新</el-button>
        <el-button
          v-permission="'finance:cost:execute'"
          type="primary"
          :icon="CircleCheck"
          :disabled="!canExecute"
          :loading="executing"
          @click="executeClosing"
        >
          执行闭环
        </el-button>
      </template>
    </PageHeader>

    <section class="summary-band statistics-row">
      <div class="summary-item stat-card">
        <span>检查项</span>
        <strong>{{ summary.total }}</strong>
      </div>
      <div class="summary-item stat-card success">
        <span>通过</span>
        <strong>{{ summary.passed }}</strong>
      </div>
      <div class="summary-item stat-card danger">
        <span>阻断</span>
        <strong>{{ summary.blockers }}</strong>
      </div>
      <div class="summary-item stat-card warning">
        <span>待执行</span>
        <strong>{{ summary.warnings }}</strong>
      </div>
      <div class="summary-item stat-card">
        <span>状态</span>
        <el-tag :type="overallTagType" effect="dark">{{ overallLabel }}</el-tag>
      </div>
    </section>

    <el-alert v-if="loadError" type="error" show-icon :closable="false" :title="loadError" />
    <el-alert v-else-if="!status" type="info" show-icon :closable="false" title="尚未完成成本检查，请加载期间并刷新检查结果。" />
    <el-alert
      v-else-if="status?.period?.isClosed"
      type="info"
      show-icon
      :closable="false"
      title="当前期间已关闭，成本数据已锁定。"
    />
    <el-alert
      v-else-if="summary.blockers > 0"
      type="error"
      show-icon
      :closable="false"
      title="存在阻断项，需要先修复数据后再执行成本闭环。"
    />
    <el-alert
      v-else-if="summary.warnings > 0"
      type="warning"
      show-icon
      :closable="false"
      title="基础数据已通过，还需要执行 WIP、凭证或差异动作。"
    />
    <el-alert
      v-else
      type="success"
      show-icon
      :closable="false"
      title="该期间成本链路已闭环，可以进入财务关账流程。"
    />

    <el-card class="data-card" shadow="never">
      <el-table class="journal-table check-table w-full" :data="checks" border v-loading="loading">
        <el-table-column type="selection" width="45" fixed="left" />
        <el-table-column label="结果" width="100">
          <template #default="{ row }">
            <el-tag :type="checkTagType(row.status)">{{ checkLabel(row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="title" label="检查项" min-width="160" />
        <el-table-column prop="description" label="闭环要求" min-width="260" />
        <el-table-column prop="count" label="异常数" width="100" align="right" />
        <el-table-column label="样例" min-width="260">
          <template #default="{ row }">
            <span class="sample-text">{{ sampleText(row.sampleRows) }}</span>
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <section v-if="executionResult" class="result-panel data-card">
      <h3>最近执行结果</h3>
      <el-descriptions :column="3" border>
        <el-descriptions-item label="WIP任务数">
          {{ executionResult.results?.wip?.taskCount ?? '-' }}
        </el-descriptions-item>
        <el-descriptions-item label="WIP金额">
          {{ formatMoney(executionResult.results?.wip?.totalWIPCost) }}
        </el-descriptions-item>
        <el-descriptions-item label="凭证">
          {{ executionResult.results?.wipVoucher?.entryNumber || executionResult.results?.wipVoucher?.entryId || executionResult.results?.wipVoucher?.reason || '-' }}
        </el-descriptions-item>
      </el-descriptions>
    </section>
  </div>
</template>

<script setup>
import { computed, onMounted, ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { CircleCheck, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { normalizeCostPeriods, isOpenCostPeriod, costPeriodLabel } from './costPeriods';
import { getApiErrorMessage } from '@/utils/errorHandler';

const periods = ref([]);
const periodsLoading = ref(false);
const selectedPeriodId = ref(null);
const status = ref(null);
const loading = ref(false);
const executing = ref(false);
const executionResult = ref(null);
const statusPeriodId = ref(null);
const loadError = ref('');
let statusVersion = 0;
const selectedPeriod = computed(() => periods.value.find(period => String(period.id) === String(selectedPeriodId.value)));

const checks = computed(() => status.value?.checks || []);
const summary = computed(() => status.value?.summary || {
  total: 0,
  passed: 0,
  blockers: 0,
  warnings: 0
});
const canExecute = computed(() => Boolean(status.value?.canExecute && isOpenCostPeriod(selectedPeriod.value)
  && String(statusPeriodId.value) === String(selectedPeriodId.value) && !loading.value && !executing.value));
const overallLabel = computed(() => {
  const map = {
    closed: '已关闭',
    blocked: '阻断',
    action_required: '待执行',
    ready: '已闭环'
  };
  return map[status.value?.status] || '未检查';
});
const overallTagType = computed(() => {
  const map = {
    closed: 'info',
    blocked: 'danger',
    action_required: 'warning',
    ready: 'success'
  };
  return map[status.value?.status] || 'info';
});
const statusText = computed(() => {
  const period = status.value?.period;
  if (!period) return '按期间检查采购、库存、生产、成本差异和凭证闭环';
  return `${period.periodName}：${period.startDate} 至 ${period.endDate}`;
});

const checkTagType = (state) => {
  if (state === 'passed') return 'success';
  if (state === 'blocker') return 'danger';
  if (state === 'warning') return 'warning';
  return 'info';
};

const checkLabel = (state) => {
  if (state === 'passed') return '通过';
  if (state === 'blocker') return '阻断';
  if (state === 'warning') return '待执行';
  return '未知';
};

const sampleText = (rows = []) => {
  if (!rows.length) return '-';
  const first = rows[0];
  const values = Object.entries(first)
    .filter(([, value]) => value !== null && value !== undefined && value !== '')
    .slice(0, 4)
    .map(([key, value]) => `${key}: ${value}`);
  return values.join('，');
};

const formatMoney = (value) => {
  const number = Number(value || 0);
  return `¥${number.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

const loadPeriods = async () => {
  periodsLoading.value = true;
  loadError.value = '';
  try {
    const response = await financeApi.cost.getPeriods();
    periods.value = normalizeCostPeriods(response);
    const firstOpen = periods.value.find(isOpenCostPeriod) || periods.value[0];
    if (firstOpen && !selectedPeriodId.value) {
      selectedPeriodId.value = firstOpen.id;
    }
  } catch (error) {
    periods.value = [];
    selectedPeriodId.value = null;
    status.value = null;
    loadError.value = getApiErrorMessage(error, '加载成本期间失败，请刷新重试');
  } finally {
    periodsLoading.value = false;
  }
};

const loadStatus = async () => {
  const version = ++statusVersion;
  executionResult.value = null;
  if (!selectedPeriodId.value) { status.value = null; loading.value = false; return; }
  const periodId = selectedPeriodId.value;
  statusPeriodId.value = null;
  status.value = null;
  loading.value = true;
  loadError.value = '';
  try {
    const response = await financeApi.cost.getClosingStatus({ periodId });
    if (version !== statusVersion || String(selectedPeriodId.value) !== String(periodId)) return;
    if (!response.data || typeof response.data.canExecute !== 'boolean') throw new Error('成本检查响应不完整，请刷新重试');
    status.value = response.data;
    statusPeriodId.value = periodId;
  } catch (error) {
    if (version === statusVersion) loadError.value = getApiErrorMessage(error, '成本检查失败，请刷新重试');
  } finally {
    if (version === statusVersion) loading.value = false;
  }
};

const refreshChecks = async () => {
  if (executing.value) return;
  if (!periods.value.length) await loadPeriods();
  await loadStatus();
};

const executeClosing = async () => {
  if (!canExecute.value) return;
  const periodId = selectedPeriodId.value;
  executing.value = true;
  try {
    await ElMessageBox.confirm(
      '将执行 WIP 计算、WIP 凭证和成本差异分摊。执行前请确认当前期间业务单据已经处理完成。',
      '执行成本闭环',
      { type: 'warning' }
    );
    if (String(selectedPeriodId.value) !== String(periodId)) return;
    const response = await financeApi.cost.executeClosingWorkbench(periodId);
    if (String(selectedPeriodId.value) !== String(periodId)) return;
    executionResult.value = response.data;
    status.value = response.data?.after || status.value;
    ElMessage.success('成本闭环执行完成');
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '成本闭环执行失败，请核对后重试'));
      await loadStatus();
    }
  } finally {
    executing.value = false;
  }
};

onMounted(async () => {
  await loadPeriods();
  await loadStatus();
});
</script>

<style scoped>
.summary-band {
  margin-bottom: 16px;
}

.summary-item {
  min-height: 82px;
}

.summary-item span {
  display: block;
  margin-bottom: 8px;
}

.summary-item strong {
  display: block;
}

.summary-item.success strong {
  color: var(--color-success);
}

.summary-item.warning strong {
  color: var(--color-warning);
}

.summary-item.danger strong {
  color: var(--color-danger);
}

.check-table {
  margin-top: 16px;
}

.sample-text {
  color: var(--color-text-secondary);
  font-size: 13px;
}

.result-panel {
  margin-top: 16px;
}

.result-panel h3 {
  margin: 0 0 12px;
  font-size: 16px;
}

@media (max-width: 900px) {
  .summary-band {
    grid-template-columns: repeat(2, minmax(120px, 1fr));
  }
}
</style>
