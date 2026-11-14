<template>
  <div class="detail-page">
    <NavBar :title="pageTitle" left-arrow @click-left="router.back()" />

    <div v-if="loading" class="state">
      <Loading size="24px" vertical>加载中...</Loading>
    </div>

    <div v-else-if="transaction" class="content">
      <div class="hero">
        <div>
          <div class="amount">{{ money(transaction.amount) }}</div>
          <div class="desc">{{ transaction.counterparty || transaction.relatedParty || pageTitle }}</div>
        </div>
        <Tag v-if="!isCash" :type="transaction.isReconciled ? 'success' : 'warning'">
          {{ transaction.isReconciled ? '已对账' : '未对账' }}
        </Tag>
      </div>

      <CellGroup inset title="交易信息">
        <Cell title="交易编号" :value="transaction.transactionNumber || transaction.transactionNo || '-'" />
        <Cell title="交易日期" :value="dateText(transaction.transactionDate)" />
        <Cell title="交易类型" :value="(isCash ? ({ income: '收入', expense: '支出' }[transaction.type] || transaction.type) : transaction.transactionType) || '-'" />
        <Cell title="账户" :value="transaction.accountName || transaction.cashAccountName || '-'" />
        <Cell title="往来方" :value="transaction.counterparty || transaction.relatedParty || '-'" />
        <Cell title="凭证" :value="transaction.voucherDisplayNumber || transaction.entryNumber || transaction.voucherEntryNumber || transaction.voucherNumber || transaction.referenceNumber || transaction.voucherNo || '-'" />
        <Cell v-if="isCash" title="状态" :value="cashStatus" />
      </CellGroup>

      <CellGroup inset title="附加信息">
        <Cell title="创建时间" :value="dateTimeText(transaction.createdAt)" />
        <Cell title="更新时间" :value="dateTimeText(transaction.updatedAt)" />
        <Cell title="备注" :label="transaction.notes || transaction.remark || transaction.description || '-'" />
      </CellGroup>

      <div v-if="canAct || actionBusy" class="cash-actions">
        <Button v-if="['draft', 'rejected'].includes(transaction.status)" block round type="primary" :loading="actionBusy" :disabled="actionBusy" @click="submitCash">提交审核</Button>
        <template v-if="['pending', 'reviewed'].includes(transaction.status)">
          <Button block round type="success" :loading="actionBusy" :disabled="actionBusy" @click="approveCash">审核通过</Button>
          <Button block round plain type="danger" :disabled="actionBusy" @click="openReason('reject')">驳回</Button>
        </template>
        <Button v-if="transaction.status === 'approved'" block round plain type="danger" :disabled="actionBusy" @click="openReason('void')">作废交易</Button>
      </div>
    </div>

    <Empty v-else :description="errorMessage || '交易记录不存在'"><Button plain type="primary" @click="fetchDetail">重新加载</Button></Empty>

    <Popup v-model:show="reasonVisible" position="bottom" round :close-on-click-overlay="!actionBusy" :close-on-popstate="!actionBusy">
      <div class="cash-reason">
        <h3>{{ reasonAction === 'void' ? '作废交易' : '驳回交易' }}</h3>
        <Field v-model="reason" type="textarea" rows="3" maxlength="200" show-word-limit placeholder="请输入原因" :disabled="actionBusy" />
        <div class="cash-actions">
          <Button block round type="danger" :loading="actionBusy" :disabled="actionBusy" @click="confirmReason">确认{{ reasonAction === 'void' ? '作废' : '驳回' }}</Button>
          <Button block round :disabled="actionBusy" @click="reasonVisible = false">取消</Button>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { computed, ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Cell, CellGroup, Empty, Loading, NavBar, Tag, Button, Field, Popup, showToast } from 'vant'
  import { financeApi } from '@/api'
  import { useFinanceDetail } from './useFinanceDetail'
  import { useFinanceAction } from './useFinanceAction'
  import { financeCurrency, formatFinanceMoney } from '@/utils/financeCurrency'

  const route = useRoute()
  const router = useRouter()

  const isCash = computed(() => (route.path || '').includes('/cash-transactions/'))
  const pageTitle = computed(() => (isCash.value ? '现金交易详情' : '银行交易详情'))
  const detail = useFinanceDetail(route,
    id => isCash.value ? financeApi.getCashTransaction(id) : financeApi.getBankTransaction(id),
    { scope: path => /^\/finance\/cash\/(cash-transactions|bank-transactions|transactions)\/\d+$/.test(path) })
  const { record: transaction, loading, errorMessage, reload: fetchDetail } = detail
  const actionPermission = computed(() => ['draft', 'rejected'].includes(transaction.value?.status) ? 'finance:cash:update' : 'finance:cash:approve')
  const { busy: actionBusy, canAct, run } = useFinanceAction(route, detail, actionPermission,
    record => isCash.value && ['draft', 'rejected', 'pending', 'reviewed', 'approved'].includes(record?.status))
  const reasonVisible = ref(false)
  const reasonAction = ref('reject')
  const reason = ref('')
  watch(() => [route.path, route.params.id], () => { reasonVisible.value = false; reason.value = '' })
  const submitCash = () => {
    if (!['draft', 'rejected'].includes(transaction.value?.status)) return
    return run({ title: '提交审核', message: '确认提交此现金交易？', request: id => financeApi.submitCashTransaction(id), success: '现金交易已提交' })
  }
  const approveCash = () => {
    if (!['pending', 'reviewed'].includes(transaction.value?.status)) return
    return run({ title: '审核通过', message: '确认审核此现金交易并生成记账凭证？', request: id => financeApi.approveCashTransaction(id), success: '现金交易已审核' })
  }
  const openReason = action => {
    if (!canAct.value || !(action === 'void' ? transaction.value?.status === 'approved' : ['pending', 'reviewed'].includes(transaction.value?.status))) return
    reasonAction.value = action
    reason.value = ''
    reasonVisible.value = true
  }
  const confirmReason = () => {
    if (!canAct.value || !reasonVisible.value) return
    const text = reason.value.trim()
    if (!text || text.length > 200) return showToast('请填写200字以内的原因')
    const action = reasonAction.value
    if (!(action === 'void' ? transaction.value?.status === 'approved' : ['pending', 'reviewed'].includes(transaction.value?.status))) return
    return run({ title: action === 'void' ? '作废确认' : '驳回确认', message: action === 'void' ? '确认作废此交易并冲销凭证？' : '确认驳回此现金交易？',
      request: id => action === 'void' ? financeApi.voidCashTransaction(id, text) : financeApi.rejectCashTransaction(id, text),
      success: action === 'void' ? '现金交易已作废' : '现金交易已驳回', afterSuccess: () => { reasonVisible.value = false } })
  }
  const cashStatus = computed(() => ({ draft: '草稿', pending: '待审核', reviewed: '已复核', approved: '已批准', rejected: '已驳回', void: '已作废' }[transaction.value?.status] || transaction.value?.status || '—'))
  const money = value => formatFinanceMoney(value, financeCurrency(transaction.value))
  const dateText = (value) => (value ? String(value).slice(0, 10) : '-')
  const dateTimeText = (value) => (value ? new Date(value).toLocaleString('zh-CN') : '-')

</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background: var(--bg-primary);
  }

  .content {
    padding: 12px 0 24px;
  }

  .hero {
    margin: 0 12px 12px;
    padding: 16px;
    border-radius: 8px;
    background: var(--bg-secondary);
    border: 1px solid var(--surface-border);
    display: flex;
    justify-content: space-between;
    gap: 12px;
  }

  .amount {
    font-size: 20px;
    font-weight: 600;
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
  }

  .desc {
    margin-top: 4px;
    font-size: 12px;
    color: var(--text-secondary);
  }

  .state {
    padding-top: 35vh;
  }

  .cash-actions {
    display: flex;
    flex-direction: column;
    gap: 12px;
    margin: 16px 12px;
  }

  .cash-reason {
    padding: 16px 12px var(--app-fixed-control-padding-bottom);
  }
</style>
