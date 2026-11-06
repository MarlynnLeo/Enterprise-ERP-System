<template>
  <div class="detail-page">
    <NavBar title="付款审批详情" left-arrow @click-left="router.back()" />
    <div v-if="approval" class="detail-body">
      <CellGroup inset title="审批申请">
        <Cell title="审批单号" :value="approval.approvalNo || `审批 ${approval.id}`" />
        <Cell title="状态" :value="apApprovalStatuses[approval.status]?.text || '未知状态'" />
        <Cell title="供应商" :value="approval.supplierName || '—'" />
        <Cell title="审批金额（人民币）" :value="formatFinanceMoney(approval.amount, 'CNY')" />
        <Cell title="申请时审批阈值" :value="formatFinanceMoney(approval.threshold, 'CNY')" />
        <Cell title="申请人" :value="approval.createdByName || '—'" />
        <Cell title="申请时间" :value="formatDate(approval.createdAt)" />
        <Cell v-if="approval.approvedBy" title="审核人" :value="approval.approvedByName || '—'" />
        <Cell v-if="approval.approvedAt" title="审核时间" :value="formatDate(approval.approvedAt)" />
      </CellGroup>
      <CellGroup inset title="关联发票">
        <Cell v-for="invoice in linkedInvoices" :key="invoice.id" :title="invoice.invoiceNumber || `发票 ${invoice.id}`"
          :label="`${invoice.currencyCode || 'CNY'} · ${invoice.status || '—'}`"
          :value="formatFinanceMoney(invoice.balanceAmount, financeCurrency(invoice))"
          :is-link="auth.hasPermission('finance:ap:view')" @click="openInvoice(invoice)" />
        <p v-if="!invoicesComplete" class="feedback" role="alert">关联发票数据不完整，暂不能审核或使用，请重新加载核对。</p>
      </CellGroup>
      <CellGroup v-if="approval.remark" inset title="审核意见／备注"><Field :model-value="approval.remark" type="textarea" readonly autosize /></CellGroup>
      <CellGroup v-if="approval.usedAt || approval.paymentId" inset title="审批使用记录">
        <Cell title="使用时间" :value="formatDate(approval.usedAt)" />
        <Cell title="关联付款" :value="approval.paymentNumber || `付款 ${approval.paymentId || '—'}`"
          :is-link="canOpenPayment" @click="openPayment" />
      </CellGroup>
      <p v-if="isApplicant && approval.status === 'pending'" class="feedback">申请人与审核人必须不同，请由有权限的另一位财务人员审核。</p>
      <div v-if="canAct || actionLoading" class="actions">
        <VanButton block round type="primary" :loading="actionLoading" :disabled="actionLoading" @click="openReview('approve')">审核通过</VanButton>
        <VanButton block round plain type="danger" :disabled="actionLoading" @click="openReview('reject')">驳回申请</VanButton>
      </div>
      <div v-if="canUse" class="actions">
        <p class="feedback">付款时将重新核对发票余额、原币金额和汇率。审批只可使用一次。</p>
        <VanButton block round type="primary" @click="useForPayment">用于新建付款</VanButton>
      </div>
      <Popup v-model:show="showReview" position="bottom" round :close-on-click-overlay="!actionLoading" :close-on-popstate="!actionLoading">
        <div class="review-dialog">
          <h3>{{ reviewKind === 'reject' ? '驳回付款审批' : '审核付款审批' }}</h3>
          <Field v-model="reviewRemark" label="审核意见" type="textarea" rows="3" autosize maxlength="500" show-word-limit
            :disabled="actionLoading" :placeholder="reviewKind === 'reject' ? '请填写驳回原因' : '选填'" />
          <div class="review-actions">
            <VanButton :disabled="actionLoading" @click="showReview = false">取消</VanButton>
            <VanButton :type="reviewKind === 'reject' ? 'danger' : 'primary'" :loading="actionLoading" :disabled="actionLoading" @click="submitReview">确认{{ reviewKind === 'reject' ? '驳回' : '审核' }}</VanButton>
          </div>
        </div>
      </Popup>
    </div>
    <div v-else-if="loading" class="loading-state"><Loading /><span>加载中…</span></div>
    <Empty v-else :description="errorMessage || '付款审批不存在'"><VanButton plain type="primary" @click="reload">重新加载</VanButton></Empty>
  </div>
</template>

<script setup>
  import { computed, ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Button as VanButton, Cell, CellGroup, Empty, Field, Loading, NavBar, Popup, showToast } from 'vant'
  import dayjs from 'dayjs'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { financeCurrency, formatFinanceMoney, validInvoiceRate, validSettlementAmount } from '@/utils/financeCurrency'
  import { apApprovalInvoiceIds, apApprovalStatuses, positiveApprovalId, unusedAPApproval } from '@/utils/apPaymentApproval'
  import { useFinanceDetail } from './useFinanceDetail'
  import { useFinanceAction } from './useFinanceAction'

  const route = useRoute()
  const router = useRouter()
  const auth = useAuthStore()
  const detail = useFinanceDetail(route, id => financeApi.getAPPaymentApprovalById(id), { scope: path => /^\/finance\/ap\/payment-approvals\/\d+$/.test(path) })
  const { record: approval, loading, errorMessage, reload } = detail
  const linkedIds = computed(() => apApprovalInvoiceIds(approval.value))
  const linkedInvoices = computed(() => Array.isArray(approval.value?.invoices) ? approval.value.invoices.filter(invoice => linkedIds.value.includes(Number(invoice.id))) : [])
  const invoicesComplete = computed(() => approval.value?.invoicesAvailable !== false && linkedIds.value.length > 0
    && linkedIds.value.every(id => linkedInvoices.value.some(invoice => Number(invoice.id) === id)))
  const actorId = computed(() => auth.userId ?? auth.user?.id)
  const isApplicant = computed(() => positiveApprovalId(actorId.value) && Number(approval.value?.createdBy) === Number(actorId.value))
  const { busy: actionLoading, canAct, run } = useFinanceAction(route, detail, 'finance:ap:approve', record => record?.status === 'pending'
    && positiveApprovalId(actorId.value) && positiveApprovalId(record.createdBy) && !isApplicant.value && invoicesComplete.value)
  const canUse = computed(() => !loading.value && detail.isCurrent(approval.value?.id) && auth.hasPermission('finance:ap:pay')
    && unusedAPApproval(approval.value) && invoicesComplete.value && linkedIds.value.length === 1)
  const canOpenPayment = computed(() => positiveApprovalId(approval.value?.paymentId) && auth.hasPermission('finance:ap:view'))
  const showReview = ref(false)
  const reviewKind = ref('approve')
  const reviewRemark = ref('')
  const formatDate = value => value ? dayjs(value).format('YYYY-MM-DD HH:mm') : '—'
  const openReview = kind => {
    if (!canAct.value || !['approve', 'reject'].includes(kind)) return
    reviewKind.value = kind; reviewRemark.value = ''; showReview.value = true
  }
  const submitReview = () => {
    if (!canAct.value || !showReview.value) return
    const remark = reviewRemark.value.trim()
    const rejecting = reviewKind.value === 'reject'
    if (rejecting && !remark) return showToast('请填写驳回原因')
    if (remark.length > 500) return showToast('审核意见最多500个字符')
    return run({ title: rejecting ? '驳回确认' : '审核确认', message: rejecting ? '确认驳回此付款申请？' : '确认通过此付款申请的业务审核？',
      request: id => rejecting ? financeApi.rejectAPPaymentApproval(id, { remark }) : financeApi.approveAPPaymentApproval(id, { remark }),
      success: rejecting ? '付款审批已驳回' : '付款审批已审核', afterSuccess: () => { showReview.value = false } })
  }
  const useForPayment = () => {
    if (!canUse.value) return
    const invoice = linkedInvoices.value[0]
    const rate = validInvoiceRate(invoice)
    // This is only a form suggestion. The payment form rechecks the server's rounded CNY amount.
    const amount = financeCurrency(invoice) === 'CNY' ? Number(approval.value.amount) : rate ? Number((Number(approval.value.amount) / rate).toFixed(2)) : null
    const query = { invoiceId: String(invoice.id), approvalId: String(approval.value.id) }
    if (validSettlementAmount(amount) && amount <= Number(invoice.balanceAmount)) query.amount = String(amount)
    router.push({ path: '/finance/ap/payments/create', query })
  }
  const openInvoice = invoice => {
    if (auth.hasPermission('finance:ap:view') && detail.isCurrent(approval.value?.id) && positiveApprovalId(invoice.id)) router.push(`/finance/ap/invoices/${invoice.id}`)
  }
  const openPayment = () => { if (canOpenPayment.value && detail.isCurrent(approval.value?.id)) router.push(`/finance/ap/payments/${approval.value.paymentId}`) }
  watch(() => [route.path, route.params.id], () => { showReview.value = false; reviewRemark.value = '' })
</script>

<style scoped>
  .detail-page { min-height: 100%; background: var(--bg-primary); padding-bottom: var(--app-bottom-space); }
  .detail-body { padding: 12px 0; display: flex; flex-direction: column; gap: 14px; }
  .feedback { margin: 0; padding: 10px 16px; color: var(--text-secondary); font-size: 13px; line-height: 1.6; }
  .actions { padding: 0 16px; display: flex; flex-direction: column; gap: 10px; }
  .actions .feedback { padding: 0; }
  .loading-state { display: flex; align-items: center; justify-content: center; gap: 12px; padding-top: 35vh; color: var(--text-secondary); }
  .review-dialog { padding: 16px 16px var(--app-fixed-control-padding-bottom); background: var(--bg-primary); }
  .review-dialog h3 { margin: 0 0 12px; font-size: 16px; }
  .review-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-top: 14px; }
</style>
