<template>
  <el-form-item v-if="active && invoiceId && Number(amount) > 0" label="付款审批">
    <div class="payment-approval-field">
      <el-alert v-if="error" :title="error" type="warning" :closable="false" show-icon />
      <p v-else-if="context" class="approval-summary">
        本次付款折合 {{ formatSettlementAmount(context.baseAmount, 'CNY') }}，
        审批阈值 {{ formatSettlementAmount(context.threshold, 'CNY') }}。
        {{ context.required ? '须先经独立审核，再选择已通过的审批付款。' : '本次付款无需大额审批。' }}
      </p>
      <el-select
        v-if="context?.required"
        :model-value="modelValue"
        placeholder="选择当前发票与金额对应的已审核审批"
        :disabled="disabled || loading || applying"
        :loading="loading"
        clearable
        class="w-full"
        @update:model-value="selectApproval"
      >
        <el-option
          v-for="approval in approvals"
          :key="approval.id"
          :value="approval.id"
          :label="`${approval.approvalNo} · ${formatSettlementAmount(approval.amount, 'CNY')}`"
        />
      </el-select>
      <p v-if="createdApproval" class="approval-summary" role="status">
        申请已提交：{{ createdApproval.approvalNo }}。请在独立审核通过后刷新并选择该审批。
      </p>
      <p v-if="unknownResult" class="approval-summary" role="status">
        申请结果尚未确认，请先查看审批列表核对。
      </p>
      <div class="approval-actions">
        <el-button size="small" :disabled="disabled || applying" :loading="loading" @click="refresh">刷新审批</el-button>
        <el-button
          v-if="context?.required && canCreate"
          size="small"
          type="primary"
          :disabled="disabled || loading || applying || unknownResult"
          @click="openRequest"
        >申请付款审批</el-button>
        <el-button v-if="canRead" size="small" :disabled="disabled || applying" @click="centerVisible = true">查看审批列表</el-button>
        <el-button v-if="receivedCount < total" size="small" :disabled="disabled || applying || loading" @click="loadApprovals(true)">加载更多</el-button>
      </div>
      <p v-if="context?.required && !canCreate" class="approval-summary">当前账号没有付款申请权限，请由有权限的同事发起申请。</p>
    </div>
  </el-form-item>
  <AppDialog v-model="requestVisible" title="申请付款审批" mode="form" width="560px"
    :show-close="!applying" :close-on-click-modal="!applying" :close-on-press-escape="!applying">
    <el-form :model="requestForm" :disabled="applying" label-width="110px">
      <el-form-item label="审批金额"><span>{{ formatSettlementAmount(requestContext?.baseAmount, 'CNY') }}</span></el-form-item>
      <el-form-item label="审批单号"><el-input v-model="requestForm.approvalNo" placeholder="留空由系统生成" /></el-form-item>
      <el-form-item label="申请备注"><el-input v-model="requestForm.remark" type="textarea" :rows="3" /></el-form-item>
    </el-form>
    <template #footer>
      <el-button :disabled="applying" @click="requestVisible = false">取消</el-button>
      <el-button type="primary" :loading="applying" :disabled="unknownResult" @click="submitRequest">提交申请</el-button>
    </template>
  </AppDialog>
  <PaymentApprovalCenter v-model="centerVisible" @changed="refresh" />
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import AppDialog from '@/components/ui/AppDialog.vue';
import { financeApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { parseResponseData } from '@/utils/responseParser';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { formatSettlementAmount } from './settlementCurrency';
import PaymentApprovalCenter from './PaymentApprovalCenter.vue';

const props = defineProps({
  modelValue: { type: [Number, String], default: null },
  invoiceId: { type: [Number, String], default: null },
  amount: { type: [Number, String], default: 0 },
  currencyCode: { type: String, default: 'CNY' },
  exchangeRate: { type: [Number, String], default: 1 },
  discountAmount: { type: [Number, String], default: 0 },
  active: { type: Boolean, default: false },
  disabled: { type: Boolean, default: false },
});
const emit = defineEmits(['update:modelValue']);
const auth = useAuthStore();
const canCreate = computed(() => ['finance:ap:create', 'finance:ap:pay'].some(permission => auth.hasPermission(permission)));
const canRead = computed(() => ['finance:ap:view', 'finance:ap:pay', 'finance:ap:create', 'finance:ap:approve'].some(permission => auth.hasPermission(permission)));
const signature = computed(() => JSON.stringify([props.active, props.invoiceId, props.amount, props.currencyCode, props.exchangeRate, props.discountAmount, auth.user?.id]));
const pageRequests = usePageRequestScope();
const context = ref(null);
const approvals = ref([]);
const total = ref(0);
const receivedCount = ref(0);
const page = ref(1);
const loading = ref(false);
const error = ref('');
const applying = ref(false);
const requestVisible = ref(false);
const centerVisible = ref(false);
const requestContext = ref(null);
const requestSignature = ref('');
const createdApproval = ref(null);
const unknownResult = ref(false);
const requestForm = reactive({ approvalNo: '', remark: '' });

const isEligible = (approval, currentContext) => {
  if (!Number.isSafeInteger(Number(approval.id)) || Number(approval.id) <= 0) return false;
  if (approval.status !== 'approved' || approval.usedAt || approval.paymentId || !approval.approvedBy) return false;
  if (Math.round(Number(approval.amount) * 100) !== Math.round(Number(currentContext.baseAmount) * 100)) return false;
  if (approval.supplierId && Number(approval.supplierId) !== Number(currentContext.supplierId)) return false;
  const ids = Array.isArray(approval.invoiceIds) ? approval.invoiceIds : (approval.invoices || []).map(invoice => invoice.id);
  const uniqueIds = [...new Set([...ids, ...(approval.invoiceId ? [approval.invoiceId] : [])].map(Number))];
  return uniqueIds.length === 1 && uniqueIds[0] === Number(currentContext.invoiceId);
};

const loadApprovals = async (append = false) => {
  if (!props.active || !canRead.value || !Number.isSafeInteger(Number(props.invoiceId)) || Number(props.invoiceId) <= 0 || !Number.isFinite(Number(props.amount)) || Number(props.amount) <= 0 || (append && loading.value)) return;
  const isPageCurrent = pageRequests.start('list');
  const startedSignature = signature.value;
  const isCurrent = () => isPageCurrent() && signature.value === startedSignature && props.active;
  const nextPage = append ? page.value + 1 : 1;
  loading.value = true;
  error.value = '';
  try {
    const response = await financeApi.paymentApprovals.getList({
      page: nextPage, pageSize: 25, status: 'approved', unused: true,
      invoiceId: Number(props.invoiceId), amount: Number(props.amount),
      discountAmount: Number(props.discountAmount), currencyCode: props.currencyCode, exchangeRate: props.exchangeRate,
    });
    if (!isCurrent()) return;
    const report = parseResponseData(response, {});
    if (!Array.isArray(report.list) || !report.context || Number(report.context.invoiceId) !== Number(props.invoiceId) || typeof report.context.required !== 'boolean' || !Number.isFinite(Number(report.context.baseAmount)) || Number(report.context.baseAmount) <= 0 || !Number.isFinite(Number(report.context.threshold))) {
      throw new Error('付款审批规则暂不可用，请稍后重试');
    }
    context.value = report.context;
    const candidates = report.list.filter(approval => isEligible(approval, report.context));
    approvals.value = append ? [...new Map([...approvals.value, ...candidates].map(approval => [Number(approval.id), approval])).values()] : candidates;
    total.value = Number(report.total) || 0;
    receivedCount.value = append ? receivedCount.value + report.list.length : report.list.length;
    page.value = nextPage;
    if (props.modelValue && !approvals.value.some(approval => Number(approval.id) === Number(props.modelValue))) emit('update:modelValue', null);
  } catch (requestError) {
    if (!isCurrent()) return;
    error.value = getApiErrorMessage(requestError, '付款审批查询失败');
    if (!append) { approvals.value = []; context.value = null; total.value = 0; receivedCount.value = 0; emit('update:modelValue', null); }
  } finally {
    if (isCurrent()) loading.value = false;
  }
};
const refresh = () => loadApprovals();
const selectApproval = id => {
  const approval = approvals.value.find(item => Number(item.id) === Number(id));
  emit('update:modelValue', approval && context.value && isEligible(approval, context.value) ? Number(approval.id) : null);
};
const openRequest = () => {
  if (!canCreate.value || props.disabled || loading.value || applying.value || unknownResult.value || !context.value?.required) return;
  requestContext.value = { ...context.value };
  requestSignature.value = signature.value;
  requestForm.approvalNo = '';
  requestForm.remark = '';
  requestVisible.value = true;
};
const submitRequest = async () => {
  if (!requestVisible.value || applying.value || props.disabled || !canCreate.value || unknownResult.value || requestSignature.value !== signature.value || !requestContext.value) return;
  const isCurrent = pageRequests.start('create');
  const startedSignature = requestSignature.value;
  const input = {
    invoiceId: Number(requestContext.value.invoiceId), invoiceIds: [Number(requestContext.value.invoiceId)],
    supplierId: Number(requestContext.value.supplierId), amount: Number(requestContext.value.baseAmount),
    remark: requestForm.remark.trim(),
    ...(requestForm.approvalNo.trim() ? { approvalNo: requestForm.approvalNo.trim() } : {}),
  };
  applying.value = true;
  try {
    const response = await financeApi.paymentApprovals.create(input);
    if (!isCurrent() || startedSignature !== signature.value) return;
    const record = parseResponseData(response, {});
    if (!Number.isSafeInteger(Number(record.id)) || Number(record.id) <= 0 || record.status !== 'pending' || !record.approvalNo) {
      unknownResult.value = true;
      throw new Error('付款申请结果尚未确认，请在审批列表核对');
    }
    createdApproval.value = record;
    requestVisible.value = false;
    ElMessage.success('付款审批申请已提交，待独立审核');
    await refresh();
  } catch (requestError) {
    if (!isCurrent() || startedSignature !== signature.value) return;
    const status = requestError?.response?.status ?? requestError?.status;
    if (!status || status >= 500) unknownResult.value = true;
    ElMessage.error(getApiErrorMessage(requestError, '付款审批申请失败'));
  } finally {
    if (isCurrent()) applying.value = false;
  }
};
watch(signature, () => {
  pageRequests.start('list');
  emit('update:modelValue', null);
  context.value = null; approvals.value = []; total.value = 0; receivedCount.value = 0; loading.value = false; error.value = '';
  createdApproval.value = null;
  requestVisible.value = false;
  if (!applying.value) unknownResult.value = false;
  if (props.active) loadApprovals();
}, { immediate: true, flush: 'sync' });
defineExpose({ refresh });
</script>

<style scoped>
.payment-approval-field { width: 100%; min-width: 0; }
.approval-summary { margin: 0 0 8px; color: var(--color-text-secondary); line-height: 1.6; overflow-wrap: anywhere; }
.approval-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px; }
.approval-actions :deep(.el-button + .el-button) { margin-left: 0; }
</style>
