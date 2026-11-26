<!--
/**
 * CashFlowReport.vue - 出纳报表
 * @date 2026-04-15
 */
-->
<template>
  <div class="report-page">
    <NavBar title="出纳报表" left-arrow @click-left="$router.go(-1)" />

    <div class="report-body">
      <div class="date-picker-card">
        <div class="date-range">
          <span class="date-label">期间</span>
          <span class="date-value" @click="showMonthPicker = true">{{ startDate }} ~ {{ endDate }}</span>
        </div>
      </div>

      <div v-if="loading" class="loading-state">
        <Loading size="24px" /><span>报表生成中...</span>
      </div>

      <template v-else-if="reportData.length">
        <div
          class="account-card"
          v-for="item in reportData"
          :key="item.id"
          :class="{ 'total-row': item.type === 'total' }"
        >
          <div class="account-name">{{ item.name }}</div>
          <div class="account-grid">
            <div class="grid-item">
              <span class="grid-label">上月结存</span>
              <span class="grid-value">¥{{ fm(item.lastMonthBalance) }}</span>
            </div>
            <div class="grid-item">
              <span class="grid-label">本月收入</span>
              <span class="grid-value success">¥{{ fm(item.currentMonthIncome) }}</span>
            </div>
            <div class="grid-item">
              <span class="grid-label">本月支出</span>
              <span class="grid-value danger">¥{{ fm(item.currentMonthExpense) }}</span>
            </div>
            <div class="grid-item">
              <span class="grid-label">本月结存</span>
              <span class="grid-value primary">¥{{ fm(item.currentMonthBalance) }}</span>
            </div>
          </div>
        </div>
      </template>
      <Empty v-else :description="errorMessage || '暂无报表数据'"><Button plain type="primary" @click="reloadReport">重新加载</Button></Empty>
    </div>

    <Popup v-model:show="showMonthPicker" position="bottom" round>
      <DatePicker
        v-model="monthPickerValue"
        title="选择核算月份"
        :columns-type="['year', 'month']"
        @confirm="onMonthConfirm"
        @cancel="showMonthPicker = false"
      />
    </Popup>
  </div>
</template>

<script setup>
  import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
  import { NavBar, Loading, Empty, Button, Popup, DatePicker } from 'vant'
  import { financeApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getMutationRevision, runFreshRead } from '@/utils/apiReadCache'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import dayjs from 'dayjs'

  defineOptions({ name: 'FinanceCashFlowReport' })

  const now = dayjs()
  const startDate = ref(now.startOf('month').format('YYYY-MM-DD'))
  const endDate = ref(now.format('YYYY-MM-DD'))
  const monthPickerValue = ref([now.format('YYYY'), now.format('MM')])
  const showMonthPicker = ref(false)
  const loading = ref(true)
  const reportData = ref([])
  const errorMessage = ref('')
  let sequence = 0
  let disposed = false
  onBeforeUnmount(() => { disposed = true; sequence += 1 })

  const fm = (v) => {
    const n = Number(v)
    return v === null || v === undefined || v === '' || !Number.isFinite(n)
      ? '—'
      : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }

  const loadReport = async () => {
    const token = ++sequence
    const current = () => !disposed && token === sequence
    loading.value = true
    reportData.value = []
    errorMessage.value = ''
    try {
      const res = await financeApi.getCashFlowStatement({
        startDate: startDate.value,
        endDate: endDate.value
      })
      if (!current()) return
      const rows = extractApiData(res, null)
      const amountKeys = ['lastMonthBalance', 'currentMonthIncome', 'currentMonthExpense', 'currentMonthBalance']
      if (!Array.isArray(rows) || rows.some(row => !row?.id || !row.name || amountKeys.some(key => row[key] == null || row[key] === '' || !Number.isFinite(Number(row[key]))))) {
        throw new Error('报表数据不完整，请重新加载')
      }
      reportData.value = rows
    } catch (e) {
      if (current()) errorMessage.value = getApiErrorMessage(e, '加载出纳报表失败，请重试')
    } finally {
      if (current()) loading.value = false
    }
  }

  const onMonthConfirm = ({ selectedValues }) => {
    showMonthPicker.value = false
    const [y, m] = selectedValues
    const selectedMonth = dayjs(`${y}-${m}-01`)
    startDate.value = selectedMonth.startOf('month').format('YYYY-MM-DD')
    const current = dayjs()
    endDate.value =
      selectedMonth.format('YYYY-MM') === current.format('YYYY-MM')
        ? current.format('YYYY-MM-DD')
        : selectedMonth.endOf('month').format('YYYY-MM-DD')
    loadReport()
  }

  const reloadReport = () => runFreshRead(() => loadReport())

  let deactivatedAtRevision = null
  onDeactivated(() => {
    deactivatedAtRevision = getMutationRevision()
  })
  onActivated(() => {
    if (deactivatedAtRevision !== null && deactivatedAtRevision !== getMutationRevision()) {
      deactivatedAtRevision = null
      void runFreshRead(() => loadReport())
    }
  })

  onMounted(loadReport)
</script>

<style lang="scss" scoped>
  .report-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .report-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .date-picker-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .date-range {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .date-label {
    font-size: 0.8125rem;
    color: var(--text-tertiary);
  }
  .date-value {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--color-primary-text);
    font-family: var(--font-ui);
    cursor: pointer;
  }

  .account-card {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 14px 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    &.total-row {
      border-color: var(--color-primary);
      background: rgba(59, 130, 246, 0.05);
    }
  }
  .account-name {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 10px;
  }
  .account-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px;
  }
  .grid-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .grid-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .grid-value {
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--text-primary);
    font-family: var(--font-ui);
    &.primary {
      color: var(--color-primary-text);
    }
    &.success {
      color: var(--color-success-text);
    }
    &.danger {
      color: var(--color-danger-text);
    }
  }

  .loading-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding-top: 30vh;
    color: var(--text-tertiary);
  }
</style>
