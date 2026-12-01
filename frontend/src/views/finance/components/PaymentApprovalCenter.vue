<template>
  <AppDialog v-model="visible" title="付款审批" mode="detail" width="1040px"
    :show-close="!saving" :close-on-click-modal="!saving" :close-on-press-escape="!saving">
    <div class="approval-query">
      <el-input v-model="query.keyword" placeholder="审批单号、发票或供应商" clearable :disabled="saving" @keyup.enter="search" />
      <el-select v-model="query.status" placeholder="全部状态" clearable :disabled="saving">
        <el-option v-for="status in statuses" :key="status.value" :value="status.value" :label="status.label" />
      </el-select>
      <el-button :loading="loading" :disabled="saving" @click="search">查询</el-button>
    </div>
    <el-alert v-if="error" :title="error" type="warning" :closable="false" show-icon />
    <BusinessTable title="付款审批记录" :data="records" :loading="loading" :batch-loading="saving" row-key="id" label-key="approvalNo" @row-open="openDetail">
      <template #actions="{ row }">
        <el-button v-if="canReview(row)" size="small" type="success" :disabled="saving" @click="openReview(row, 'approve')">审核通过</el-button>
        <el-button v-if="canReview(row)" size="small" type="danger" :disabled="saving" @click="openReview(row, 'reject')">驳回申请</el-button>
      </template>
      <el-table-column prop="approvalNo" label="审批单号" min-width="180" />
      <el-table-column label="关联发票" min-width="180"><template #default="{ row }">{{ invoiceLabels(row) }}</template></el-table-column>
      <el-table-column prop="supplierName" label="供应商" min-width="160" />
      <el-table-column prop="amount" label="审批金额（CNY）" width="160" align="right"><template #default="{ row }">{{ formatSettlementAmount(row.amount, 'CNY') }}</template></el-table-column>
      <el-table-column prop="status" label="状态" width="110"><template #default="{ row }">{{ statusLabel(row.status) }}</template></el-table-column>
      <el-table-column prop="createdByName" label="申请人" width="110" />
      <el-table-column prop="approvedByName" label="审核人" width="110" />
      <el-table-column prop="paymentNumber" label="关联付款" min-width="170" />
    </BusinessTable>
    <el-pagination :current-page="page" :page-size="pageSize" :total="total" layout="total, prev, pager, next"
      :disabled="saving" @current-change="changePage" />
    <p class="approval-note">审批通过后，请回到原发票或付款录入窗口选择审批再登记付款。申请人与审核人须分离。</p>
    <template #footer><el-button :disabled="saving" @click="visible = false">关闭</el-button></template>
  </AppDialog>
  <AppDialog v-model="detailVisible" :title="detailTitle" mode="form" width="620px"
    :show-close="!saving" :close-on-click-modal="!saving" :close-on-press-escape="!saving">
    <el-descriptions v-if="detail" :column="1" border>
      <el-descriptions-item label="审批单号">{{ detail.approvalNo }}</el-descriptions-item>
      <el-descriptions-item label="关联发票">{{ invoiceLabels(detail) }}</el-descriptions-item>
      <el-descriptions-item label="供应商">{{ detail.supplierName || '—' }}</el-descriptions-item>
      <el-descriptions-item label="审批金额">{{ formatSettlementAmount(detail.amount, 'CNY') }}</el-descriptions-item>
      <el-descriptions-item label="状态">{{ statusLabel(detail.status) }}</el-descriptions-item>
      <el-descriptions-item label="申请人">{{ detail.createdByName || '—' }}</el-descriptions-item>
      <el-descriptions-item label="审核人">{{ detail.approvedByName || '—' }}</el-descriptions-item>
      <el-descriptions-item label="备注">{{ detail.remark || '—' }}</el-descriptions-item>
    </el-descriptions>
    <el-form v-if="reviewAction" :disabled="saving"><el-form-item label="审核备注"><el-input v-model="reviewRemark" type="textarea" :rows="3" /></el-form-item></el-form>
    <p v-if="detail?.status === 'pending' && Number(detail.createdBy) === Number(auth.user?.id)" class="approval-note">本人申请须由其他审核人处理。</p>
    <template #footer>
      <el-button :disabled="saving" @click="detailVisible = false">关闭</el-button>
      <el-button v-if="reviewAction && canReview(detail)" type="primary" :loading="saving" @click="confirmReview">{{ reviewAction === 'approve' ? '确认通过' : '确认驳回' }}</el-button>
    </template>
  </AppDialog>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import AppDialog from '@/components/ui/AppDialog.vue';
import BusinessTable from '@/components/common/BusinessTable.vue';
import { financeApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { parseResponseData } from '@/utils/responseParser';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { formatSettlementAmount } from './settlementCurrency';

const props = defineProps({ modelValue: { type: Boolean, default: false } });
const emit = defineEmits(['update:modelValue', 'changed']);
const auth = useAuthStore();
const visible = computed({ get: () => props.modelValue, set: value => { if (!saving.value) emit('update:modelValue', value); } });
const requests = usePageRequestScope();
const records = ref([]);
const total = ref(0);
const page = ref(1);
const pageSize = getThemeDefaultPageSize();
const loading = ref(false);
const saving = ref(false);
const error = ref('');
const query = reactive({ status: 'pending', keyword: '' });
const detailVisible = ref(false);
const detail = ref(null);
const reviewAction = ref('');
const reviewRemark = ref('');
const statuses = [
  { value: 'pending', label: '待审核' }, { value: 'approved', label: '已审核' },
  { value: 'rejected', label: '已驳回' }, { value: 'used', label: '已用于付款' },
];
const statusLabel = status => statuses.find(item => item.value === status)?.label || status || '—';
const invoiceLabels = approval => (approval.invoices || []).map(invoice => invoice.invoiceNumber).filter(Boolean).join('、') || approval.invoiceNumber || '—';
const canReview = approval => Boolean(approval?.id && approval.status === 'pending' && !approval.usedAt && !approval.paymentId && auth.hasPermission('finance:ap:approve') && auth.user?.id && Number(approval.createdBy) !== Number(auth.user.id));
const detailTitle = computed(() => reviewAction.value === 'approve' ? '审核付款申请' : reviewAction.value === 'reject' ? '驳回付款申请' : '付款审批详情');
const canRead = () => ['finance:ap:view', 'finance:ap:pay', 'finance:ap:create', 'finance:ap:approve'].some(permission => auth.hasPermission(permission));

const load = async () => {
  if (!visible.value || !canRead()) return;
  const isPageCurrent = requests.start('list');
  const owner = auth.user?.id;
  const isCurrent = () => isPageCurrent() && visible.value && auth.user?.id === owner;
  loading.value = true; error.value = '';
  try {
    const response = await financeApi.paymentApprovals.getList({ page: page.value, pageSize, status: query.status || undefined, keyword: query.keyword.trim() || undefined });
    if (!isCurrent()) return;
    const report = parseResponseData(response, {});
    if (!Array.isArray(report.list)) throw new Error('付款审批列表返回无效，请重新查询');
    records.value = report.list;
    total.value = Number(report.total) || 0;
  } catch (loadError) {
    if (!isCurrent()) return;
    records.value = []; total.value = 0; error.value = getApiErrorMessage(loadError, '付款审批列表加载失败');
  } finally { if (isCurrent()) loading.value = false; }
};
const search = () => { if (saving.value) return; page.value = 1; return load(); };
const changePage = nextPage => { if (saving.value) return; page.value = nextPage; return load(); };
const loadDetail = async (approval, action = '') => {
  if (saving.value || !visible.value || !approval?.id || (action && !canReview(approval))) return;
  const isPageCurrent = requests.start('detail');
  const owner = auth.user?.id;
  const isCurrent = () => isPageCurrent() && visible.value && auth.user?.id === owner;
  try {
    const response = await financeApi.paymentApprovals.getDetail(approval.id);
    if (!isCurrent()) return;
    const currentDetail = parseResponseData(response, {});
    if (Number(currentDetail.id) !== Number(approval.id)) throw new Error('付款审批详情不匹配，请刷新列表');
    if (action && !canReview(currentDetail)) throw new Error('当前申请状态或权限已变化，请刷新审批列表');
    detail.value = currentDetail; reviewAction.value = action; reviewRemark.value = ''; detailVisible.value = true;
  } catch (detailError) { if (isCurrent()) ElMessage.error(getApiErrorMessage(detailError, '付款审批详情加载失败')); }
};
const openDetail = approval => loadDetail(approval);
const openReview = (approval, action) => loadDetail(approval, action);
const confirmReview = async () => {
  if (saving.value || !detailVisible.value || !canReview(detail.value) || !['approve', 'reject'].includes(reviewAction.value)) return;
  const approvalId = Number(detail.value.id);
  const action = reviewAction.value;
  const owner = auth.user?.id;
  const isCurrent = requests.start('review');
  saving.value = true;
  try {
    await financeApi.paymentApprovals[action](approvalId, { remark: reviewRemark.value.trim() });
    if (!isCurrent() || !visible.value || auth.user?.id !== owner) return;
    ElMessage.success(action === 'approve' ? '付款审批已通过，请回到原付款窗口登记' : '付款审批已驳回');
    detailVisible.value = false;
    emit('changed');
    await load();
  } catch (reviewError) {
    if (isCurrent() && auth.user?.id === owner) ElMessage.error(getApiErrorMessage(reviewError, '付款审批处理失败'));
  } finally { if (isCurrent()) saving.value = false; }
};
watch(() => [props.modelValue, auth.user?.id], () => {
  requests.start('list'); requests.start('detail');
  detailVisible.value = false;
  records.value = []; total.value = 0; loading.value = false; error.value = '';
  if (props.modelValue) load();
}, { immediate: true, flush: 'sync' });
</script>

<style scoped>
.approval-query { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 12px; }
.approval-query :deep(.el-input) { flex: 1 1 240px; }
.approval-query :deep(.el-select) { flex: 0 1 160px; }
.approval-note { color: var(--color-text-secondary); line-height: 1.6; margin: 12px 0 0; overflow-wrap: anywhere; }
</style>
