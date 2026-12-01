<template>
  <div class="module-page asset-detail-container">
    <!-- 头部卡片 -->
    <PageHeader :title="`${assetCode || ''} - ${assetInfo.assetName || '资产详情'}`" subtitle="固定资产详情与折旧属性">
      <template #actions>
        <el-button link :icon="Back" @click="goBack" class="back-btn">返回列表</el-button>
        <el-tag :type="getStatusType(assetInfo.status)" class="status-tag">
          {{ getStatusText(assetInfo.status) }}
        </el-tag>
        <el-button v-permission="'finance:assets:update'" type="danger" @click="openImpairmentDialog" v-if="canImpairAsset">计提减值</el-button>
      </template>
    </PageHeader>

    <div class="main-content">
      <!-- 左侧：基本信息与折旧属性 -->
      <div class="left-panel">
        <el-card class="info-card" shadow="never">
          <template #header>
            <div class="card-header">
              <span>基本信息</span>
            </div>
          </template>
          <el-descriptions :column="2" border class="asset-descriptions">
            <el-descriptions-item label="资产编号">{{ assetInfo.assetCode }}</el-descriptions-item>
            <el-descriptions-item label="资产名称">{{ assetInfo.assetName }}</el-descriptions-item>
            <el-descriptions-item label="资产类别">{{ getCategoryName(assetInfo.categoryId) }}</el-descriptions-item>
            <el-descriptions-item label="购入日期">{{ formatDate(assetInfo.purchaseDate) }}</el-descriptions-item>
            <el-descriptions-item label="原值"><span class="amount-text">{{ formatCurrency(assetInfo.originalValue) }}</span></el-descriptions-item>
            <el-descriptions-item label="净值"><span class="amount-text value-text">{{ formatCurrency(assetInfo.netValue) }}</span></el-descriptions-item>
            <el-descriptions-item label="使用部门">{{ assetInfo.department || '-' }}</el-descriptions-item>
            <el-descriptions-item label="责任人">{{ assetInfo.responsible || '-' }}</el-descriptions-item>
            <el-descriptions-item label="存放地点">{{ assetInfo.location || '-' }}</el-descriptions-item>
            <el-descriptions-item label="备注" :span="2">{{ assetInfo.notes || '无' }}</el-descriptions-item>
          </el-descriptions>
        </el-card>

        <el-card class="info-card mt-4" shadow="never">
          <template #header>
            <div class="card-header">
              <span>折旧属性</span>
            </div>
          </template>
          <el-descriptions :column="2" border class="asset-descriptions">
            <el-descriptions-item label="折旧方法">{{ getDepreciationMethodText(assetInfo.depreciationMethod) }}</el-descriptions-item>
            <el-descriptions-item label="预计使用年限">{{ assetInfo.usefulLife }} 年</el-descriptions-item>
            <el-descriptions-item label="残值率">{{ assetInfo.salvageRate }}%</el-descriptions-item>
            <el-descriptions-item label="减值准备">
              <span class="amount-text danger-text">{{ formatCurrency(assetInfo.impairmentAmount) }}</span>
            </el-descriptions-item>
            <el-descriptions-item label="累计折旧"><span class="amount-text warning-text">{{ formatCurrency(calculatedDepreciation) }}</span></el-descriptions-item>
          </el-descriptions>
        </el-card>
      </div>

      <!-- 右侧：时间线与记录 -->
      <div class="right-panel">
        <el-card class="timeline-card" shadow="never">
          <el-tabs v-model="activeTab" class="asset-tabs">
            <el-tab-pane label="变动记录" name="changelogs">
              <el-timeline v-loading="logsLoading">
                <el-timeline-item
                  v-for="(log, index) in changeLogs"
                  :key="index"
                  :timestamp="formatDateTime(log.changeDate)"
                  :type="getLogType(log.changeType)"
                >
                  <div class="log-content">
                    <div class="log-title">
                      <strong>{{ log.changeType }}</strong>
                      <span class="log-user">由 {{ log.changedBy }} 操作</span>
                    </div>
                    <div class="log-details" v-if="log.fieldName">
                      <span class="log-field">{{ log.fieldName }}: </span>
                      <span class="log-old">{{ log.oldValue ?? '-' }}</span>
                      <el-icon><Right /></el-icon>
                      <span class="log-new">{{ log.newValue ?? '-' }}</span>
                    </div>
                    <div class="log-remarks" v-if="log.remarks">{{ log.remarks }}</div>
                  </div>
                </el-timeline-item>
                <EmptyState v-if="changeLogs.length === 0" description="暂无变动记录" />
              </el-timeline>
            </el-tab-pane>

            <el-tab-pane label="折旧历史" name="depreciation">
              <el-table :data="depreciationHistory" v-loading="depHistoryLoading" class="journal-table w-full" size="small" border max-height="400">
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="depreciationDate" label="折旧日期" width="100">
                  <template #default="scope">{{ formatDate(scope.row.depreciationDate) }}</template>
                </el-table-column>
                <el-table-column prop="depreciationAmount" label="折旧金额">
                  <template #default="scope">
                    <span class="amount-text">{{ formatCurrency(scope.row.depreciationAmount) }}</span>
                  </template>
                </el-table-column>
                <el-table-column prop="bookValueAfter" label="折旧后净值">
                  <template #default="scope">{{ formatCurrency(scope.row.bookValueAfter) }}</template>
                </el-table-column>
                <el-table-column prop="voucherNo" label="总账凭证号" width="180">
                  <template #default="scope">
                    <el-link v-if="scope.row.entryId && canViewVoucher" type="primary" @click="openVoucherDetail(scope.row.entryId)">{{ scope.row.voucherNo || '查看凭证' }}</el-link>
                    <el-tag v-else-if="scope.row.voucherNo" type="success" size="small">{{ scope.row.voucherNo }}</el-tag>
                    <span v-else class="text-muted">-</span>
                  </template>
                </el-table-column>
              </el-table>
            </el-tab-pane>
            <el-tab-pane label="减值记录" name="impairment">
              <el-table :data="impairmentHistory" v-loading="impLoading" class="journal-table w-full" size="small" border max-height="400">
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="impairmentDate" label="减值日期" width="100">
                  <template #default="scope">{{ formatDate(scope.row.impairmentDate) }}</template>
                </el-table-column>
                <el-table-column prop="impairmentAmount" label="减值金额">
                  <template #default="scope">
                    <span class="amount-text danger-text">{{ formatCurrency(scope.row.impairmentAmount) }}</span>
                  </template>
                </el-table-column>
                <el-table-column prop="reason" label="减值原因" show-overflow-tooltip></el-table-column>
                <el-table-column prop="handledBy" label="经办人" width="100"></el-table-column>
              </el-table>
            </el-tab-pane>
          </el-tabs>
        </el-card>
      </div>
    </div>

    <!-- 计提减值对话框 -->
    <AppDialog
      v-model="impairmentDialogVisible"
      title="计提资产减值"
      mode="form"
      :close-on-click-modal="!submitLoading"
      :close-on-press-escape="!submitLoading"
      :show-close="!submitLoading"
      width="500px"
    >
      <el-form :model="impairmentForm" :rules="impairmentRules" ref="impairmentFormRef" label-width="100px">
        <el-alert
          title="当前资产净值"
          :description="formatCurrency(assetInfo.netValue)"
          type="warning"
          :closable="false"
          class="mb-20"
        />
        <el-form-item label="减值金额" prop="impairmentAmount">
          <el-input-number v-model="impairmentForm.impairmentAmount" :min="0.01" :max="assetInfo.netValue" :precision="2" :step="100" class="w-full" />
        </el-form-item>
        <el-form-item label="减值日期" prop="impairmentDate">
          <el-date-picker v-model="impairmentForm.impairmentDate" type="date" value-format="YYYY-MM-DD" class="w-full" />
        </el-form-item>
        <el-form-item label="减值原因" prop="reason">
          <el-input v-model="impairmentForm.reason" type="textarea" :rows="3" placeholder="请输入发生减值的原因（如：损坏、技术淘汰等）" />
        </el-form-item>
      </el-form>
      <template #footer>
        <div class="dialog-footer">
          <el-button :disabled="submitLoading" @click="impairmentDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:update'" type="danger" @click="submitImpairment" :loading="submitLoading">确认计提</el-button>
        </div>
      </template>
        </AppDialog>
    <VoucherDetailModal v-model="voucherModalVisible" :voucher-id="selectedVoucherId" />
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Back, Right } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { formatDate, formatDateTime, formatCurrency } from '@/utils/helpers/formatters';
import { getAssetStatusText, getAssetStatusColor } from '@/constants/systemConstants';
import { loadAssetCategoryOptions } from './loadAssetCategoryOptions';
import { useAuthStore } from '@/stores/auth';
import VoucherDetailModal from '../gl/entries/VoucherDetailModal.vue';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const canViewVoucher = computed(() => authStore.hasPermission('finance:entries:view'));
const assetId = computed(() => route.params.id);
let detailLoadSeq = 0;
let logsLoadSeq = 0;
let depHistoryLoadSeq = 0;
let impHistoryLoadSeq = 0;
const assetCode = ref('');

const activeTab = ref('changelogs');
const voucherModalVisible = ref(false);
const selectedVoucherId = ref(null);
const openVoucherDetail = (entryId) => {
  if (!entryId || !canViewVoucher.value) return;
  selectedVoucherId.value = entryId;
  voucherModalVisible.value = true;
};

// 状态标识
const loading = ref(false);
const detailLoaded = ref(false);
const logsLoading = ref(false);
const depHistoryLoading = ref(false);

// 数据记录
const assetInfo = reactive({
  id: null,
  assetCode: '',
  assetName: '',
  categoryId: null,
  purchaseDate: '',
  originalValue: 0,
  netValue: 0,
  impairmentAmount: 0,
  auditStatus: 'draft',
  usefulLife: 5,
  salvageRate: 5.0,
  depreciationMethod: 'straight_line',
  location: '',
  department: '',
  responsible: '',
  status: 'in_use',
  notes: ''
});

const changeLogs = ref([]);
const depreciationHistory = ref([]);
const impairmentHistory = ref([]);
const categoryOptions = ref([]);

// 减值相关的状态
const impLoading = ref(false);
const impairmentDialogVisible = ref(false);
const submitLoading = ref(false);
const impairmentFormRef = ref(null);
const impairmentForm = reactive({
  impairmentAmount: 0,
  impairmentDate: '',
  reason: ''
});
const impairmentRules = {
  impairmentAmount: [{ required: true, message: '请输入减值金额', trigger: 'blur' }],
  impairmentDate: [{ required: true, message: '请选择减值日期', trigger: 'change' }],
  reason: [{ required: true, message: '请输入减值原因', trigger: 'blur' }]
};
const canImpairAsset = computed(() => detailLoaded.value && !loading.value && assetInfo.id && assetInfo.auditStatus === 'approved' && ['in_use', 'idle', '在用', '闲置'].includes(assetInfo.status));
const toMoneyNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const calculatedDepreciation = computed(() => {
  const originalValue = toMoneyNumber(assetInfo.originalValue);
  const netValue = toMoneyNumber(assetInfo.netValue);
  const impairmentAmount = toMoneyNumber(assetInfo.impairmentAmount) || 0;
  if (originalValue === null || netValue === null) return null;
  return originalValue - netValue - impairmentAmount;
});

// 状态处理
const getStatusType = (status) => getAssetStatusColor(status);
const getStatusText = (status) => getAssetStatusText(status);

const getDepreciationMethodText = (method) => {
  const map = {
    'straight_line': '直线法',
    'double_declining': '双倍余额递减法',
    'sum_of_years': '年数总和法',
    'no_depreciation': '不计提折旧'
  };
  return map[method] || method;
};

const getCategoryName = (id) => {
  const cat = categoryOptions.value.find(c => c.id === id);
  return cat ? cat.name : id;
};

const getLogType = (type) => {
  const map = {
    '创建': 'success',
    '编辑': 'primary',
    '折旧': 'warning',
    '调拨': 'info',
    '处置': 'danger',
    '状态变更': 'primary'
  };
  return map[type] || 'info';
};

const goBack = () => {
  router.push('/finance/assets/list');
};

const loadAssetData = async () => {
  const targetId = assetId.value;
  if (!targetId) return;

  const requestSeq = ++detailLoadSeq;
  loading.value = true;
  detailLoaded.value = false;
  try {
    const response = await financeApi.getAsset(targetId);
    if (requestSeq !== detailLoadSeq || String(assetId.value) !== String(targetId)) return;
    const data = response.data || {};
    Object.assign(assetInfo, data);
    assetCode.value = data.assetCode || '';
    detailLoaded.value = true;
  } catch {
    if (requestSeq === detailLoadSeq) {
      ElMessage.error('获取资产详情失败');
    }
  } finally {
    if (requestSeq === detailLoadSeq) {
      loading.value = false;
    }
  }
};

const loadChangeLogs = async () => {
  const targetId = assetId.value;
  if (!targetId) return;

  const requestSeq = ++logsLoadSeq;
  logsLoading.value = true;
  try {
    const response = await financeApi.getAssetChangeLogs(targetId);
    if (requestSeq !== logsLoadSeq || String(assetId.value) !== String(targetId)) return;
    changeLogs.value = Array.isArray(response.data?.logs) ? response.data.logs : [];
  } catch (error) {
    if (requestSeq === logsLoadSeq) {
      console.error('获取变动记录失败:', error);
    }
  } finally {
    if (requestSeq === logsLoadSeq) {
      logsLoading.value = false;
    }
  }
};

const loadDepreciationHistory = async () => {
  const targetId = assetId.value;
  if (!targetId) return;

  const requestSeq = ++depHistoryLoadSeq;
  depHistoryLoading.value = true;
  try {
    const response = await financeApi.getAssetDepreciationHistory(targetId);
    if (requestSeq !== depHistoryLoadSeq || String(assetId.value) !== String(targetId)) return;
    depreciationHistory.value = Array.isArray(response.data) ? response.data : [];
  } catch (error) {
    if (requestSeq === depHistoryLoadSeq) {
      console.error('获取折旧历史失败:', error);
    }
  } finally {
    if (requestSeq === depHistoryLoadSeq) {
      depHistoryLoading.value = false;
    }
  }
};

const loadImpairmentHistory = async () => {
  const targetId = assetId.value;
  if (!targetId) return;
  const requestSeq = ++impHistoryLoadSeq;
  impLoading.value = true;
  try {
    const response = await financeApi.getAssetImpairments(targetId);
    if (requestSeq !== impHistoryLoadSeq || String(assetId.value) !== String(targetId)) return;
    impairmentHistory.value = Array.isArray(response.data) ? response.data : [];
  } catch (error) {
    if (requestSeq === impHistoryLoadSeq) {
      console.error('获取减值记录失败:', error);
    }
  } finally {
    if (requestSeq === impHistoryLoadSeq) {
      impLoading.value = false;
    }
  }
};

const openImpairmentDialog = () => {
  if (!canImpairAsset.value) return;
  impairmentForm.impairmentAmount = 0;
  impairmentForm.impairmentDate = formatLocalDate(new Date());
  impairmentForm.reason = '';
  impairmentDialogVisible.value = true;
};

const submitImpairment = async () => {
  const targetId = assetId.value;
  if (!targetId || !impairmentFormRef.value || submitLoading.value || !canImpairAsset.value) return;
  submitLoading.value = true;
  try {
    const valid = await impairmentFormRef.value.validate().catch(() => false);
    if (!valid) return;
    if (!Number.isFinite(Number(impairmentForm.impairmentAmount)) || Number(impairmentForm.impairmentAmount) <= 0) {
      ElMessage.warning('减值金额必须大于0');
      return;
    }
    if (Number(impairmentForm.impairmentAmount) > Number(assetInfo.netValue)) {
      ElMessage.error('减值金额不能大于当前净值');
      return;
    }

    try {
      await financeApi.impairAsset(targetId, { ...impairmentForm });
      ElMessage.success('减值计提成功');
      impairmentDialogVisible.value = false;
      // 重新加载所有相关数据
      await Promise.all([loadAssetData(), loadChangeLogs(), loadImpairmentHistory()]);
    } catch (error) {
      ElMessage.error(getApiErrorMessage(error, '减值计提失败'));
    }
  } finally {
    submitLoading.value = false;
  }
};

const loadCategoryOptions = async () => {
  try {
    categoryOptions.value = await loadAssetCategoryOptions(financeApi);
  } catch (error) {
    console.error('获取类别失败:', error);
  }
};

const reloadAllAssetData = () => {
  if (!assetId.value) return;
  impairmentDialogVisible.value = false;
  voucherModalVisible.value = false;
  assetCode.value = '';
  changeLogs.value = [];
  depreciationHistory.value = [];
  impairmentHistory.value = [];
  loadAssetData();
  loadChangeLogs();
  loadDepreciationHistory();
  loadImpairmentHistory();
};

watch(
  () => route.params.id,
  (newId, oldId) => {
    if (newId && newId !== oldId) {
      reloadAllAssetData();
    }
  }
);

let activatedOnce = false;
onMounted(() => {
  // 类别选项、资产详情与各辅助台账页签并发加载，避免等待类别循环结束才请求详情
  loadCategoryOptions();
  reloadAllAssetData();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce && assetId.value) {
    reloadAllAssetData();
  }
});
</script>

<style scoped>
.asset-detail-container {
  padding: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.header-card {
  margin-bottom: 20px;
  border-radius: 8px;
}

.title-section {
  display: flex;
  align-items: center;
  gap: 15px;
}

.title-section h2 {
  margin: 0;
  font-size: 22px;
  color: var(--color-text-primary);
}

.back-btn {
  margin-right: 10px;
  font-size: 14px;
}

.main-content {
  display: flex;
  gap: 20px;
  align-items: flex-start;
}

.left-panel {
  flex: 5;
  display: flex;
  flex-direction: column;
}

.right-panel {
  flex: 4;
}

.info-card, .timeline-card {
  border-radius: 8px;
}

.mt-4 {
  margin-top: 20px;
}

.card-header {
  font-weight: bold;
  font-size: 16px;
  color: var(--color-text-primary);
  display: flex;
  align-items: center;
}

.card-header::before {
  content: '';
  display: inline-block;
  width: 4px;
  height: 16px;
  background-color: var(--el-color-primary);
  margin-right: 8px;
  border-radius: 2px;
}

/* 描述列表样式调整 */
.asset-descriptions {
  --el-descriptions-item-bordered-label-background: var(--color-bg-section);
}

:deep(.el-descriptions__label) {
  width: 120px;
  color: var(--color-text-regular);
}

:deep(.el-descriptions__content) {
  color: var(--color-text-primary);
  font-weight: 500;
}

.amount-text {
  font-family: var(--font-ui);
  font-weight: bold;
}

.value-text {
  color: var(--el-color-success);
}

.warning-text {
  color: var(--el-color-warning);
}

.danger-text {
  color: var(--el-color-danger);
}

/* 时间线样式 */
.timeline-card {
  max-height: calc(100vh - 200px);
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.timeline-card :deep(.el-card__body) {
  overflow: hidden;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.timeline-card :deep(.el-tabs) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.timeline-card :deep(.el-tabs__content) {
  flex: 1;
  overflow: hidden;
  min-height: 0;
}

.timeline-card :deep(.el-tab-pane) {
  max-height: calc(100vh - 320px);
  overflow-y: auto;
}

.log-content {
  background: var(--color-bg-section);
  padding: 12px 16px;
  border-radius: 6px;
  margin-top: 5px;
  border: 1px solid var(--color-border-lighter);
}

.log-title {
  margin-bottom: 8px;
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.log-title strong {
  color: var(--color-text-primary);
  font-size: 14px;
}

.log-user {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.log-details {
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
}

.log-field {
  color: var(--color-text-regular);
}

.log-old {
  text-decoration: line-through;
  color: var(--color-text-secondary);
}

.log-new {
  color: var(--el-color-success);
  font-weight: 500;
}

.log-remarks {
  font-size: 13px;
  color: var(--color-text-regular);
  background: var(--color-bg-base);
  padding: 8px;
  border-radius: 4px;
  margin-top: 8px;
  border-left: 3px solid var(--color-border-base);
}
</style>
