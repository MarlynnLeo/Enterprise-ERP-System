<!--
/**
 * IncomeStatement.vue - 利润表
 * @date 2026-04-15
 */
-->
<template>
  <div class="report-page">
    <NavBar title="利润表" left-arrow @click-left="$router.go(-1)" />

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

      <template v-else-if="report">
        <div class="metrics-card">
          <div class="metric">
            <span class="metric-label">营业收入</span>
            <span class="metric-value primary">¥{{ fm(report.summary?.totalRevenue) }}</span>
          </div>
          <div class="metric">
            <span class="metric-label">营业成本</span>
            <span class="metric-value danger">¥{{ fm(report.summary?.totalCost) }}</span>
          </div>
          <div class="metric">
            <span class="metric-label">净利润</span>
            <span class="metric-value success">¥{{ fm(report.summary?.netProfit) }}</span>
          </div>
        </div>

        <div class="section-card" v-for="section in report.sections || []" :key="section.title">
          <div class="section-title">{{ section.title }}</div>
          <div
            class="section-item"
            v-for="item in section.items || []"
            :key="item.id || item.accountCode"
          >
            <span class="item-name" :class="{ indent: item.level > 1, bold: item.isTotal }">
              {{ item.accountName }}
            </span>
            <div class="item-values">
              <span class="item-amount" :class="{ bold: item.isTotal }"
                >¥{{ fm(item.amount) }}</span
              >
              <span v-if="item.ytdAmount != null" class="item-ytd"
                >本年累计 ¥{{ fm(item.ytdAmount) }}</span
              >
            </div>
          </div>
          <div class="section-total" v-if="section.total !== undefined">
            <span>{{ section.totalLabel || '小计' }}</span>
            <span v-if="section.ytdTotal != null" class="section-ytd"
              >本年累计 ¥{{ fm(section.ytdTotal) }}</span
            >
            <span>¥{{ fm(section.total) }}</span>
          </div>
        </div>

        <Empty v-if="!report.sections || report.sections.length === 0" description="暂无报表数据" />
      </template>
      <Empty v-else :description="errorMessage || '加载失败，请稍后重试'">
        <Button type="primary" plain @click="reloadReport">重新加载报表</Button>
      </Empty>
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
  import { normalizeIncomeStatement } from '@/utils/financeReports'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import dayjs from 'dayjs'

  defineOptions({ name: 'FinanceIncomeStatement' })

  const now = dayjs()
  const startDate = ref(now.startOf('month').format('YYYY-MM-DD'))
  const endDate = ref(now.format('YYYY-MM-DD'))
  const monthPickerValue = ref([now.format('YYYY'), now.format('MM')])
  const showMonthPicker = ref(false)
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
      const res = await financeApi.getIncomeStatement({
        startDate: startDate.value,
        endDate: endDate.value
      })
      if (sequence !== requestSequence) return
      report.value = normalizeIncomeStatement(extractApiData(res))
    } catch (e) {
      if (sequence !== requestSequence) return
      console.error('加载利润表失败:', e)
      errorMessage.value = getApiErrorMessage(e, '加载失败，请稍后重试')
    } finally {
      if (sequence === requestSequence) loading.value = false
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
  .item-values {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 2px;
  }
  .item-ytd,
  .section-ytd {
    font-size: 0.6875rem;
    font-weight: 400;
    color: var(--text-tertiary);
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
