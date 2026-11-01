<template>
  <div class="module-page budget-execution-page">
    <PageHeader title="预算执行" subtitle="预算执行进度与差异分析" />

    <FinanceQueryCard
      :loading="loading"
      :search-loading="loading"
      @search="fetchAnalysis"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="选择预算">
          <el-select v-model="selectedBudgetId" :loading="budgetListLoading" placeholder="请选择预算方案" filterable clearable>
            <el-option
              v-for="item in budgetList"
              :key="item.id"
              :label="item.budgetName"
              :value="item.id"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-alert v-if="budgetListError" :title="budgetListError" type="error" :closable="false" show-icon>
      <el-button :loading="budgetListLoading" @click="fetchBudgetList">重新加载预算</el-button>
    </el-alert>

    <div v-if="analysisData" class="analysis-body">
      <!-- 概览卡片 -->
      <el-row :gutter="16" class="stats-row">
        <el-col :xs="12" :sm="12" :md="6">
          <el-card shadow="hover" class="stat-card summary-card">
            <div class="stat-label">总预算</div>
            <div class="stat-value">{{ formatCurrency(summary.totalBudget) }}</div>
          </el-card>
        </el-col>
        <el-col :xs="12" :sm="12" :md="6">
          <el-card shadow="hover" class="stat-card summary-card">
            <div class="stat-label">实际执行</div>
            <div class="stat-value text-primary">{{ formatCurrency(summary.totalActual) }}</div>
          </el-card>
        </el-col>
        <el-col :xs="12" :sm="12" :md="6">
          <el-card shadow="hover" class="stat-card summary-card">
            <div class="stat-label">预算结余</div>
            <div
              class="stat-value"
              :class="summary.totalVariance >= 0 ? 'text-success' : 'text-danger'"
            >
              {{ formatCurrency(summary.totalVariance) }}
            </div>
          </el-card>
        </el-col>
        <el-col :xs="12" :sm="12" :md="6">
          <el-card shadow="hover" class="stat-card summary-card summary-card--progress">
            <div class="stat-label">总体执行率</div>
            <el-progress
              type="dashboard"
              :percentage="Math.max(0, Math.min(summary.totalExecutionRate, 100))"
              :status="getProgressStatus(summary.totalExecutionRate)"
              :width="80"
            >
              <template #default>
                <span class="percentage-value">{{ summary.totalExecutionRate.toFixed(1) }}%</span>
              </template>
            </el-progress>
          </el-card>
        </el-col>
      </el-row>

      <!-- 图表区域 -->
      <el-card class="data-card" shadow="never">
        <template #header>
          <div class="card-header">
            <span>预算执行对比图</span>
            <span v-if="analysisData.budget?.budgetName">{{ analysisData.budget.budgetName }}</span>
          </div>
        </template>
        <div class="chart-container">
          <canvas ref="chartCanvas"></canvas>
        </div>
      </el-card>

      <!-- 详细表格 -->
      <el-card class="data-card" shadow="never">
        <template #header>
          <div class="card-header">
            <span>执行明细表</span>
          </div>
        </template>
        <el-table :data="analysisData.details" border class="w-full" stripe>
          <el-table-column type="selection" width="45" fixed="left" />
          <el-table-column prop="accountCode" label="科目编码" width="120" sortable />
          <el-table-column prop="accountName" label="预算科目" min-width="150" />
          <el-table-column prop="budgetAmount" label="预算金额" width="150">
            <template #default="{ row }">
              {{ formatCurrency(row.budgetAmount) }}
            </template>
          </el-table-column>
          <el-table-column prop="actualAmount" label="实际金额" width="150">
            <template #default="{ row }">
              {{ formatCurrency(row.actualAmount) }}
            </template>
          </el-table-column>
          <el-table-column prop="variance" label="差异 (结余)" width="150">
            <template #default="{ row }">
              <span :class="row.variance >= 0 ? 'text-green' : 'text-red'">
                {{ formatCurrency(row.variance) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="执行进度" width="200">
            <template #default="{ row }">
              <el-progress
                :percentage="Math.max(0, Math.min(row.executionRate, 100))"
                :status="getProgressStatus(row.executionRate)"
                :format="() => row.executionRate.toFixed(1) + '%'"
              />
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="getStatusType(row.status)">
                {{ getStatusLabel(row.status) }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
      </el-card>
    </div>

    <EmptyState
      v-else
      :description="loading ? '正在加载预算执行分析…' : analysisError || (selectedBudgetId ? '点击查询查看所选预算的执行分析' : '请选择一个预算方案以查看分析')"
    >
      <el-button v-if="analysisError && selectedBudgetId" type="primary" :loading="loading" @click="fetchAnalysis">重试</el-button>
    </EmptyState>
  </div>
</template>

<script setup>
import { ref, watch, onMounted, onUnmounted, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { financeApi } from '@/api/finance'
import { formatCurrency } from '@/utils/format'
import Chart from '@/utils/chartCore'
import { alphaColor, getCssTokenValue } from '@/utils/designTokens'
import { loadBudgetOptions } from '@/utils/budgetOptions'

const route = useRoute()
const loading = ref(false)
const budgetList = ref([])
const budgetListLoading = ref(false)
const budgetListError = ref('')
const selectedBudgetId = ref('')
const analysisData = ref(null)
const analysisError = ref('')
const chartCanvas = ref(null)
const summary = ref({
  totalBudget: 0,
  totalActual: 0,
  totalVariance: 0,
  totalExecutionRate: 0
})

let chartInstance = null
let analysisVersion = 0
let listVersion = 0
let selectionVersion = 0
let defaultSelectionPending = true
let disposed = false

const getBudgetId = value => {
  const text = String(value ?? '')
  const id = Number(text)
  return /^\d+$/.test(text) && Number.isSafeInteger(id) && id > 0 ? id : null
}

const clearAnalysis = () => {
  analysisData.value = null
  summary.value = { totalBudget: 0, totalActual: 0, totalVariance: 0, totalExecutionRate: 0 }
  if (chartInstance) {
    chartInstance.destroy()
    chartInstance = null
  }
}

const invalidateAnalysis = () => {
  analysisVersion += 1
  loading.value = false
  analysisError.value = ''
  clearAnalysis()
}

watch(selectedBudgetId, () => {
  selectionVersion += 1
  invalidateAnalysis()
}, { flush: 'sync' })

// 获取预算列表
const fetchBudgetList = async () => {
  if (budgetListLoading.value) return
  const version = ++listVersion
  const initialSelectionVersion = selectionVersion
  budgetListLoading.value = true
  budgetListError.value = ''
  try {
    const options = await loadBudgetOptions({}, {
      isCurrent: () => !disposed && version === listVersion,
      onPage: rows => { budgetList.value = rows }
    })
    if (!options) return

    // 慢列表不能覆盖用户随后选择或重置的预算。
    if (defaultSelectionPending && selectionVersion === initialSelectionVersion && !selectedBudgetId.value && budgetList.value.length > 0) {
      defaultSelectionPending = false
      selectedBudgetId.value = budgetList.value[0].id
      fetchAnalysis()
    }
  } catch (error) {
    if (disposed || version !== listVersion) return
    budgetListError.value = '预算列表未完整加载，请重新加载预算'
    console.error('获取预算列表失败', error)
  } finally {
    if (!disposed && version === listVersion) budgetListLoading.value = false
  }
}

const asNumber = value => {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value))) {
    throw new Error('预算分析金额或执行率不完整')
  }
  return Number(value)
}

const normalizeAnalysis = (data, budgetId) => {
  if (!data?.summary || !Array.isArray(data.details)) throw new Error('预算分析响应不完整')
  if (data.budget?.id !== undefined && getBudgetId(data.budget.id) !== budgetId) throw new Error('预算分析来源不匹配')
  return {
    ...data,
    summary: Object.fromEntries(['totalBudget', 'totalActual', 'totalVariance', 'totalExecutionRate'].map(key => [key, asNumber(data.summary[key])])),
    details: data.details.map(row => ({ ...row, ...Object.fromEntries(
      ['budgetAmount', 'actualAmount', 'variance', 'executionRate'].map(key => [key, asNumber(row[key])])
    ) }))
  }
}

// 获取分析数据
const fetchAnalysis = async () => {
  if (loading.value || disposed) return
  const budgetId = getBudgetId(selectedBudgetId.value)
  if (!budgetId) {
    invalidateAnalysis()
    analysisError.value = '请选择有效的预算方案'
    return
  }

  const version = ++analysisVersion
  const isCurrent = () => !disposed && version === analysisVersion && getBudgetId(selectedBudgetId.value) === budgetId
  loading.value = true
  analysisError.value = ''
  clearAnalysis()
  try {
    const res = await financeApi.budgets.getAnalysis(budgetId)
    if (!isCurrent()) return
    const data = normalizeAnalysis(res.data, budgetId)
    analysisData.value = data
    summary.value = data.summary

    await nextTick()
    if (isCurrent()) renderChart(data.details)
  } catch (error) {
    if (!isCurrent()) return
    clearAnalysis()
    analysisError.value = '获取预算执行分析失败，请重试'
    console.error('获取分析数据失败', error)
  } finally {
    if (isCurrent()) loading.value = false
  }
}

const resetSearch = () => {
  defaultSelectionPending = false
  selectionVersion += 1
  selectedBudgetId.value = ''
  invalidateAnalysis()
}

// 渲染图表
const renderChart = (details) => {
  const ctx = chartCanvas.value
  if (!ctx) return

  if (chartInstance) {
    chartInstance.destroy()
  }

  // 只展示金额最大的15个科目，避免图表过密。
  const sortedDetails = [...details].sort((a, b) => b.budgetAmount - a.budgetAmount).slice(0, 15)

  chartInstance = new Chart(ctx, {
    type: 'bar',
    data: {
      labels: sortedDetails.map(item => item.accountName),
      datasets: [
        {
          label: '预算金额',
          data: sortedDetails.map(item => item.budgetAmount),
          backgroundColor: alphaColor('primary', 0.5),
          borderColor: getCssTokenValue('primary'),
          borderWidth: 1
        },
        {
          label: '实际金额',
          data: sortedDetails.map(item => item.actualAmount),
          backgroundColor: alphaColor('danger', 0.5),
          borderColor: getCssTokenValue('danger'),
          borderWidth: 1
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: {
          position: 'top',
        },
        title: {
          display: true,
          text: '重点科目预算执行对比 (Top 15)'
        }
      },
      scales: {
        y: {
          beginAtZero: true
        }
      }
    }
  })
}

// 辅助函数
const getProgressStatus = (rate) => {
  if (rate > 100) return 'exception'
  if (rate > 80) return 'warning'
  return 'success'
}

const getStatusType = (status) => {
  switch (status) {
    case 'over_budget': return 'danger'
    case 'warning': return 'warning'
    case 'normal': return 'success'
    default: return 'info'
  }
}

const getStatusLabel = (status) => {
  switch (status) {
    case 'over_budget': return '超支'
    case 'warning': return '预警'
    case 'normal': return '正常'
    default: return '未知'
  }
}

onMounted(() => {
  fetchBudgetList()
})

watch(() => route.params.id, id => {
  if (id === undefined || id === null || id === '') {
    resetSearch()
    // 无路由编号的首次加载仍默认选中第一个预算。
    defaultSelectionPending = budgetList.value.length === 0 && !budgetListLoading.value
    return
  }
  defaultSelectionPending = false
  selectedBudgetId.value = getBudgetId(id) || ''
  invalidateAnalysis()
  if (selectedBudgetId.value) fetchAnalysis()
  else analysisError.value = '预算编号无效，请重新选择预算方案'
}, { immediate: true, flush: 'sync' })

onUnmounted(() => {
  disposed = true
  listVersion += 1
  invalidateAnalysis()
})
</script>

<style scoped>
/* 根节点交给 .module-page；卡片间距由 data-card / stats-row 约定 */

.analysis-body {
  display: flex;
  flex-direction: column;
  gap: 0;
}

.summary-card {
  height: 100%;
  text-align: center;
}

.summary-card :deep(.el-card__body) {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 110px;
  gap: 8px;
}

.summary-card--progress :deep(.el-card__body) {
  min-height: 140px;
}

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary, var(--el-text-color-secondary));
}

.stat-value {
  font-size: 22px;
  font-weight: 700;
  color: var(--color-text-primary, var(--el-text-color-primary));
  line-height: 1.2;
}

.text-primary {
  color: var(--color-primary);
}

.text-success {
  color: var(--color-success);
}

.text-danger {
  color: var(--color-danger);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-weight: 600;
}

.chart-container {
  position: relative;
  height: 400px;
  width: 100%;
}

.percentage-value {
  display: block;
  font-size: 18px;
  font-weight: 600;
}
</style>
