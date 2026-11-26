<!--
/**
 * BalanceSheet.vue - 资产负债表
 * @date 2026-04-15
 */
-->
<template>
  <div class="report-page">
    <NavBar title="资产负债表" left-arrow @click-left="$router.go(-1)" />

    <div class="report-body">
      <!-- 日期选择 -->
      <div class="date-picker-card">
        <span class="date-label">报表日期</span>
        <span class="date-value" @click="showDatePicker = true">{{ reportDate }}</span>
      </div>

      <div v-if="loading" class="loading-state">
        <Loading size="24px" /><span>报表生成中...</span>
      </div>

      <template v-else-if="report">
        <!-- 关键指标 -->
        <div class="metrics-card">
          <div class="metric">
            <span class="metric-label">资产总计</span>
            <span class="metric-value primary">¥{{ fm(report.summary?.totalAssets) }}</span>
          </div>
          <div class="metric">
            <span class="metric-label">负债总计</span>
            <span class="metric-value danger">¥{{ fm(report.summary?.totalLiabilities) }}</span>
          </div>
          <div class="metric">
            <span class="metric-label">所有者权益</span>
            <span class="metric-value success">¥{{ fm(report.summary?.totalEquity) }}</span>
          </div>
        </div>

        <div v-if="report.summary.isBalanced === false" class="balance-warning" role="alert">
          资产负债表不平衡，差额 ¥{{ fm(report.summary.balanceDifference) }}。请核对账务数据。
        </div>

        <!-- 报表明细 -->
        <div class="section-card" v-for="section in report.sections || []" :key="section.title">
          <div class="section-title">{{ section.title }}</div>
          <div class="section-item" v-for="item in section.items || []" :key="item.id || item.accountCode">
            <span class="item-name" :class="{ indent: item.level > 1, bold: item.isTotal }">
              {{ item.accountName }}
            </span>
            <span class="item-amount" :class="{ bold: item.isTotal }"
              >¥{{ fm(item.amount) }}</span
            >
          </div>
          <div class="section-total" v-if="section.total !== undefined">
            <span>{{ section.totalLabel || '小计' }}</span>
            <span>¥{{ fm(section.total) }}</span>
          </div>
        </div>

        <Empty v-if="!report.sections || report.sections.length === 0" description="暂无报表数据" />
      </template>
      <Empty v-else :description="errorMessage || '加载失败，请稍后重试'">
        <Button type="primary" plain @click="reloadReport">重新加载报表</Button>
      </Empty>
    </div>

    <Popup v-model:show="showDatePicker" position="bottom" round>
      <DatePicker
        v-model="datePickerValue"
        title="选择报表日期"
        @confirm="onDateConfirm"
        @cancel="showDatePicker = false"
      />
    </Popup>
  </div>
</template>

<script setup>
  import { ref, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
  import { NavBar, Loading, Empty, Popup, DatePicker, Button } from 'vant'
  import { financeApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getMutationRevision, runFreshRead } from '@/utils/apiReadCache'
  import { normalizeBalanceSheet } from '@/utils/financeReports'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import dayjs from 'dayjs'

  defineOptions({ name: 'FinanceBalanceSheet' })

  const reportDate = ref(dayjs().format('YYYY-MM-DD'))
  const now = new Date()
  const datePickerValue = ref([
    String(now.getFullYear()),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0')
  ])
  const showDatePicker = ref(false)
  const loading = ref(true)
  const report = ref(null)
  const errorMessage = ref('')
  let requestSequence = 0

  const fm = (v) => {
    const n = Number(v)
    return v == null || !Number.isFinite(n)
      ? '—'
      : n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  }

  const loadReport = async () => {
    const sequence = ++requestSequence
    loading.value = true
    report.value = null
    errorMessage.value = ''
    try {
      const res = await financeApi.getBalanceSheet({ reportDate: reportDate.value })
      if (sequence !== requestSequence) return
      report.value = normalizeBalanceSheet(extractApiData(res))
    } catch (e) {
      if (sequence !== requestSequence) return
      console.error('加载资产负债表失败:', e)
      errorMessage.value = getApiErrorMessage(e, '加载失败，请稍后重试')
    } finally {
      if (sequence === requestSequence) loading.value = false
    }
  }

  const onDateConfirm = ({ selectedValues }) => {
    showDatePicker.value = false
    const [y, m, d] = selectedValues
    reportDate.value = `${y}-${m}-${d}`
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
  onBeforeUnmount(() => { requestSequence++ })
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
    display: flex;
    justify-content: space-between;
    align-items: center;
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .date-label {
    font-size: 0.8125rem;
    color: var(--text-tertiary);
  }
  .date-value {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--color-primary-text);
    cursor: pointer;
    font-family: var(--font-ui);
  }

  .metrics-card {
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 8px;
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .metric {
    display: flex;
    flex-direction: column;
    gap: 4px;
    text-align: center;
  }
  .metric-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .metric-value {
    font-size: 0.875rem;
    font-weight: 700;
    font-family: var(--font-ui);
    &.primary {
      color: var(--color-primary-text);
    }
    &.danger {
      color: var(--color-danger-text);
    }
    &.success {
      color: var(--color-success-text);
    }
  }

  .section-card {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .balance-warning {
    padding: 12px 16px;
    border-radius: 12px;
    color: var(--color-danger-text);
    background: var(--ds-red-bg);
    font-size: 0.8125rem;
    line-height: 1.6;
  }
  .section-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 10px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    padding-bottom: 8px;
  }
  .section-item {
    display: flex;
    justify-content: space-between;
    padding: 6px 0;
    font-size: 0.8125rem;
  }
  .item-name {
    color: var(--text-secondary);
    &.indent {
      padding-left: 16px;
    }
    &.bold {
      font-weight: 700;
      color: var(--text-primary);
    }
  }
  .item-amount {
    color: var(--text-primary);
    font-family: var(--font-ui);
    font-weight: 500;
    &.bold {
      font-weight: 700;
    }
  }
  .section-total {
    display: flex;
    justify-content: space-between;
    padding: 8px 0 0;
    margin-top: 6px;
    border-top: 1px dashed var(--surface-border, var(--border-subtle));
    font-weight: 700;
    font-size: 0.875rem;
    color: var(--text-primary);
  }

  .loading-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding-top: 30vh;
    color: var(--text-tertiary);
  }

  @media (max-width: 360px) {
    .metrics-card {
      grid-template-columns: 1fr;
      gap: 12px;
    }
    .metric {
      flex-direction: row;
      justify-content: space-between;
      align-items: center;
    }
  }
</style>
