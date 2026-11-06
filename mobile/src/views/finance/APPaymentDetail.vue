<!--
/**
 * APPaymentDetail.vue - 付款详情
 * @date 2026-04-15
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="付款详情" left-arrow @click-left="$router.go(-1)" />

    <div class="detail-body" v-if="payment">
      <div class="hero-card">
        <div class="hero-icon"><Icon name="credit-card" size="1.5rem" /></div>
        <div class="hero-info">
          <div class="hero-title">
            {{ payment.supplierName || '未知供应商' }}
          </div>
          <div class="hero-sub">{{ payment.paymentNumber || '' }}</div>
        </div>
        <div
          class="hero-status"
          :class="payment.status === 'void' || payment.status === '已作废' ? 'danger' : 'success'"
        >
          {{ payment.status === 'void' || payment.status === '已作废' ? '已作废' : '正常' }}
        </div>
      </div>

      <div class="amount-card">
        <div class="amount-row">
          <div class="amount-item">
            <span class="amount-label">付款金额</span>
            <span class="amount-value primary"
              >{{ fm(payment.amount ?? payment.totalAmount) }}</span
            >
          </div>
          <div class="amount-item">
            <span class="amount-label">付款日期</span>
            <span class="amount-value">{{ fd(payment.paymentDate) }}</span>
          </div>
        </div>
        <div class="amount-row">
          <div class="amount-item">
            <span class="amount-label">支付方式</span>
            <span class="amount-value">{{
              payment.paymentMethod || '—'
            }}</span>
          </div>
          <div class="amount-item">
            <span class="amount-label">银行账户</span>
            <span class="amount-value">{{
              payment.bankAccountName || '—'
            }}</span>
          </div>
        </div>
        <div class="amount-row" v-if="payment.referenceNumber">
          <div class="amount-item">
            <span class="amount-label">参考编号</span>
            <span class="amount-value">{{
              payment.referenceNumber
            }}</span>
          </div>
        </div>
      </div>

      <div class="info-section" v-if="payment.items && payment.items.length">
        <div class="section-title">付款明细</div>
        <div class="payment-item" v-for="item in payment.items" :key="item.id">
          <div class="payment-left">
            <div class="payment-invoice">
              {{ item.invoiceNumber || '—' }}
            </div>
          </div>
          <div class="payment-amount">{{ fm(item.amount) }}</div>
        </div>
      </div>

      <div class="info-section" v-if="payment.notes || payment.memo">
        <div class="section-title">备注</div>
        <div class="notes-text">{{ payment.notes || payment.memo }}</div>
      </div>

      <div class="info-section" v-if="payment.approvalId">
        <div class="section-title">付款审批</div>
        <VanButton plain block v-permission="apApprovalReadPermissions" @click="openApproval">查看关联审批</VanButton>
      </div>

      <!-- 操作按钮 -->
      <div class="action-section" v-if="canAct || actionLoading" v-permission="'finance:ap:pay'">
        <VanButton round block type="danger" @click="openVoidDialog" :loading="actionLoading" :disabled="actionLoading">
          作废付款
        </VanButton>
      </div>

      <Popup v-model:show="showVoidDialog" position="bottom" round :close-on-click-overlay="!actionLoading" :close-on-popstate="!actionLoading">
        <div class="void-dialog">
          <div class="dialog-title">作废付款</div>
          <Field
            v-model="voidReason"
            type="textarea"
            rows="3"
            autosize
            maxlength="200"
            show-word-limit
            placeholder="请输入作废原因"
          />
          <div class="dialog-actions">
            <VanButton round block :disabled="actionLoading" @click="showVoidDialog = false">取消</VanButton>
            <VanButton round block type="danger" @click="handleVoid" :loading="actionLoading" :disabled="actionLoading">
              确认作废
            </VanButton>
          </div>
        </div>
      </Popup>
    </div>

    <div class="loading-state" v-else-if="loading">
      <Loading size="24px" /><span>加载中...</span>
    </div>
    <Empty v-else :description="errorMessage || '付款记录不存在'"><VanButton plain type="primary" @click="loadDetail">重新加载</VanButton></Empty>
  </div>
</template>

<script setup>
  import { ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { NavBar, Loading, Empty, Button as VanButton, Popup, Field, showToast } from 'vant'
  import Icon from '@/components/icons/index.vue'
  import { financeApi } from '@/api'
  import dayjs from 'dayjs'
  import { financeCurrency, formatFinanceMoney } from '@/utils/financeCurrency'
  import { useFinanceDetail } from './useFinanceDetail'
  import { useFinanceAction } from './useFinanceAction'
  import { useAuthStore } from '@/stores/auth'
  import { apApprovalReadPermissions, positiveApprovalId } from '@/utils/apPaymentApproval'

  const route = useRoute()
  const router = useRouter()
  const auth = useAuthStore()
  const detail = useFinanceDetail(route, id => financeApi.getAPPaymentById(id), { scope: path => /^\/finance\/ap\/payments\/\d+$/.test(path) })
  const { record: payment, loading, errorMessage, reload: loadDetail } = detail
  const { busy: actionLoading, canAct, run } = useFinanceAction(route, detail, 'finance:ap:pay', record => ['normal', '正常'].includes(record?.status))
  const showVoidDialog = ref(false)
  const voidReason = ref('')

  const fd = (d) => (d ? dayjs(d).format('YYYY-MM-DD') : '—')
  const fm = value => formatFinanceMoney(value, financeCurrency(payment.value))
  const openApproval = () => {
    if (positiveApprovalId(payment.value?.approvalId) && detail.isCurrent(payment.value.id)
      && apApprovalReadPermissions.some(permission => auth.hasPermission(permission))) router.push(`/finance/ap/payment-approvals/${payment.value.approvalId}`)
  }

  watch(() => [route.path, route.params.id], () => { showVoidDialog.value = false; voidReason.value = '' })
  const openVoidDialog = () => {
    if (!canAct.value) return
    voidReason.value = ''
    showVoidDialog.value = true
  }
  const handleVoid = () => {
    if (!canAct.value || !showVoidDialog.value) return
    const reason = voidReason.value.trim()
    if (!reason || reason.length > 200) return showToast('请填写200字以内的作废原因')
    return run({
      title: '作废确认', message: '确定作废此付款记录？此操作不可撤销。',
      request: id => financeApi.voidAPPayment(id, reason), success: '付款已作废',
      afterSuccess: () => { showVoidDialog.value = false }
    })
  }
</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .detail-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .hero-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .hero-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(249, 115, 22, 0.1);
    color: var(--module-orange-text);
    flex-shrink: 0;
  }
  .hero-info {
    flex: 1;
  }
  .hero-title {
    font-size: 1.0625rem;
    font-weight: 700;
    color: var(--text-primary);
  }
  .hero-sub {
    font-size: 0.75rem;
    color: var(--text-tertiary);
    margin-top: 2px;
    font-family: var(--font-ui);
  }
  .hero-status {
    padding: 4px 12px;
    border-radius: 12px;
    font-size: 0.6875rem;
    font-weight: 700;
    flex-shrink: 0;
    &.success {
      background: rgba(16, 185, 129, 0.1);
      color: var(--color-success-text);
    }
    &.danger {
      background: rgba(239, 68, 68, 0.1);
      color: var(--color-danger-text);
    }
  }
  .amount-card {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .amount-row {
    display: flex;
    gap: 12px;
  }
  .amount-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .amount-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .amount-value {
    font-size: 1rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
    &.primary {
      color: var(--module-orange-text);
    }
  }
  .info-section {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .section-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;
  }
  .payment-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 12px;
    background: var(--bg-primary);
    border-radius: 10px;
    margin-bottom: 6px;
  }
  .payment-invoice {
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .payment-amount {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--module-orange-text);
    font-family: var(--font-ui);
  }
  .notes-text {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    line-height: 1.6;
  }
  .loading-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding-top: 40vh;
    color: var(--text-tertiary);
  }
  .action-section {
    padding: 20px 16px;
  }
  .void-dialog {
    padding: 18px 16px calc(18px + var(--safe-area-bottom, 0px));
    background: var(--bg-secondary);
  }
  .dialog-title {
    font-size: 1rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;
  }
  .dialog-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 14px;
  }
</style>
