<template>
  <div class="detail-page">
    <NavBar title="费用报销详情" left-arrow @click-left="router.back()" />
    <div v-if="expense" class="detail-body">
      <CellGroup inset title="报销单据">
        <Cell title="报销单号" :value="expense.expenseNumber || `报销 ${expense.id}`" />
        <Cell title="状态" :value="statusText(expense.status)" />
        <Cell title="费用类型" :value="expense.categoryName || '—'" />
        <Cell title="报销事由" :value="expense.title || '—'" />
        <Cell title="费用日期" :value="formatDateOnly(expense.expenseDate)" />
        <Cell title="价税总额" :value="formatFinanceMoney(expense.amount, 'CNY')" />
        <Cell
          v-if="Number(expense.taxAmount) > 0"
          title="专票进项税额"
          :value="formatFinanceMoney(expense.taxAmount, 'CNY')"
        />
        <Cell
          v-if="Number(expense.advanceOffsetAmount) > 0"
          title="冲抵备用金"
          :value="formatFinanceMoney(expense.advanceOffsetAmount, 'CNY')"
        />
        <Cell title="报销收款人" :value="expense.payee || expense.createdByName || '—'" />
        <Cell v-if="expense.invoiceNumber" title="发票号码" :value="expense.invoiceNumber" />
        <Cell v-if="expense.approvedByName" title="审批人" :value="expense.approvedByName" />
        <Cell v-if="expense.paymentVoucherNumber" title="记账凭证" :value="expense.paymentVoucherNumber" />
      </CellGroup>

      <CellGroup v-if="expense.description" inset title="费用说明">
        <Field :model-value="expense.description" type="textarea" readonly autosize />
      </CellGroup>

      <CellGroup v-if="expense.approvalRemark" inset title="审批意见">
        <Field :model-value="expense.approvalRemark" type="textarea" readonly autosize />
      </CellGroup>

      <p v-if="isSelfSubmitted && expense.status === 'pending'" class="feedback">
        职责分离限制：不能审批自己填报或提交的费用报销单。
      </p>

      <div v-if="canSubmit" class="actions">
        <VanButton block round type="primary" :loading="busy" @click="handleSubmit">
          提交审批
        </VanButton>
      </div>

      <div v-if="canApprove" class="actions">
        <VanButton block round type="primary" :loading="busy" @click="openReview('approve')">
          审批通过（自动计提入账）
        </VanButton>
        <VanButton block round plain type="danger" :disabled="busy" @click="openReview('reject')">
          驳回报销
        </VanButton>
      </div>

      <Popup v-model:show="showReview" position="bottom" round>
        <div class="review-dialog">
          <h3>{{ reviewAction === 'reject' ? '驳回费用报销' : '审批通过费用报销' }}</h3>
          <Field
            v-model="reviewRemark"
            label="审批意见"
            type="textarea"
            rows="3"
            autosize
            maxlength="300"
            :placeholder="reviewAction === 'reject' ? '请填写驳回原因' : '选填'"
          />
          <div class="review-actions">
            <VanButton :disabled="busy" @click="showReview = false">取消</VanButton>
            <VanButton
              :type="reviewAction === 'reject' ? 'danger' : 'primary'"
              :loading="busy"
              @click="confirmReview"
            >
              确认
            </VanButton>
          </div>
        </div>
      </Popup>
    </div>
    <div v-else-if="loading" class="loading-state"><Loading /><span>加载中…</span></div>
    <Empty v-else :description="errorMessage || '费用报销不存在'">
      <VanButton plain type="primary" @click="reload">重新加载</VanButton>
    </Empty>
  </div>
</template>

<script setup>
  import { computed, ref } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import {
    Button as VanButton,
    Cell,
    CellGroup,
    Empty,
    Field,
    Loading,
    NavBar,
    Popup,
    showSuccessToast,
    showToast
  } from 'vant'
  import dayjs from 'dayjs'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { formatFinanceMoney } from '@/utils/financeCurrency'
  import { useFinanceDetail } from './useFinanceDetail'

  defineOptions({ name: 'FinanceExpenseDetail' })

  const route = useRoute()
  const router = useRouter()
  const auth = useAuthStore()
  const detail = useFinanceDetail(route, id => financeApi.getExpenseById(id), {
    scope: path => /^\/finance\/expenses\/\d+$/.test(path)
  })
  const { record: expense, loading, errorMessage, reload } = detail

  const busy = ref(false)
  const showReview = ref(false)
  const reviewAction = ref('approve')
  const reviewRemark = ref('')

  const actorId = computed(() => Number(auth.userId ?? auth.user?.id ?? 0))
  const isSelfSubmitted = computed(
    () =>
      actorId.value > 0 &&
      (Number(expense.value?.createdBy) === actorId.value ||
        Number(expense.value?.submittedBy) === actorId.value)
  )

  const canSubmit = computed(
    () =>
      ['draft', 'rejected'].includes(expense.value?.status) &&
      auth.hasPermission('finance:expenses:update')
  )

  const canApprove = computed(
    () =>
      expense.value?.status === 'pending' &&
      auth.hasPermission('finance:expenses:approve') &&
      !isSelfSubmitted.value
  )

  const statusText = status =>
    ({
      draft: '草稿',
      pending: '待审批',
      approved: '已审批（待出纳付款）',
      paid: '已付款',
      rejected: '已驳回',
      cancelled: '已取消'
    })[status] || status || '—'

  const formatDateOnly = val => (val ? dayjs(val).format('YYYY-MM-DD') : '—')

  const handleSubmit = async () => {
    if (!expense.value?.id || busy.value) return
    busy.value = true
    try {
      await financeApi.submitExpense(expense.value.id, { useDingtalk: false })
      showSuccessToast('已提交审批')
      await reload()
    } catch (error) {
      showToast(error?.response?.data?.message || error?.message || '提交失败')
    } finally {
      busy.value = false
    }
  }

  const openReview = action => {
    reviewAction.value = action
    reviewRemark.value = ''
    showReview.value = true
  }

  const confirmReview = async () => {
    if (!expense.value?.id || busy.value) return
    if (reviewAction.value === 'reject' && !reviewRemark.value.trim()) {
      return showToast('请填写驳回原因')
    }
    busy.value = true
    try {
      await financeApi.approveExpense(expense.value.id, {
        action: reviewAction.value,
        remark: reviewRemark.value.trim()
      })
      showReview.value = false
      showSuccessToast(reviewAction.value === 'approve' ? '已审批通过' : '已驳回')
      await reload()
    } catch (error) {
      showToast(error?.response?.data?.message || error?.message || '审批失败')
    } finally {
      busy.value = false
    }
  }
</script>

<style scoped>
  .detail-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .detail-body {
    padding: 12px 0;
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .feedback {
    margin: 0;
    padding: 10px 16px;
    color: var(--text-secondary);
    font-size: 13px;
    line-height: 1.6;
  }
  .actions {
    padding: 0 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .loading-state {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding-top: 35vh;
    color: var(--text-secondary);
  }
  .review-dialog {
    padding: 16px 16px var(--app-fixed-control-padding-bottom);
    background: var(--bg-primary);
  }
  .review-dialog h3 {
    margin: 0 0 12px;
    font-size: 16px;
  }
  .review-actions {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
    margin-top: 14px;
  }
</style>
