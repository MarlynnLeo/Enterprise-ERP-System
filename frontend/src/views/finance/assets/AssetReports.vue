<template>
  <div class="module-page asset-reports-container" v-loading="loading" element-loading-text="正在加载资产报表数据...">
    <PageHeader title="资产报表" subtitle="资产统计与分析">
      <template #actions>
<el-button @click="loadData" :icon="Refresh" :loading="loading">刷新数据</el-button>
          <el-button v-permission="'finance:assets:export'" type="primary" :icon="Download" :disabled="!reportReady" @click="exportReports">导出报告</el-button>
      </template>
    </PageHeader>

    <!-- 顶层汇总卡片 — 使用全局 statistics-row 布局 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ summary.totalAssets || 0 }}</div>
        <div class="stat-label">总资产数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatMoney(summary.totalValue) }}</div>
        <div class="stat-label">总资产原值</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value value-text">{{ formatMoney(summary.netValue) }}</div>
        <div class="stat-label">总资产净值</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inUseRatio }}%</div>
        <div class="stat-label">在用资产比例</div>
      </el-card>
    </div>

    <!-- 图表行 1 -->
    <el-row :gutter="20" class="chart-row">
      <el-col :span="12">
        <el-card class="dashboard-card" shadow="hover">
          <template #header>
            <div class="card-header">
              <span>资产状态分布</span>
            </div>
          </template>
          <div ref="statusChartRef" class="chart-container" v-loading="loading"></div>
        </el-card>
      </el-col>
      <el-col :span="12">
        <el-card class="dashboard-card" shadow="hover" >
          <template #header>
            <div class="card-header">
              <span>资产类别分布</span>
            </div>
          </template>
          <div ref="categoryChartRef" class="chart-container" v-loading="loading"></div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 图表行 2 -->
    <el-row :gutter="20" class="chart-row">
      <el-col :span="24">
        <el-card class="dashboard-card" shadow="hover" >
          <template #header>
            <div class="card-header">
              <span>近12个月资产新增趋势 (按原值)</span>
            </div>
          </template>
          <div ref="trendChartRef" class="chart-container" style="height: 350px;" v-loading="loading"></div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 图表行 3：折旧预测 -->
    <el-row :gutter="20" class="chart-row">
      <el-col :span="24">
        <el-card class="dashboard-card" shadow="hover" >
          <template #header>
            <div class="card-header">
              <span>未来6个月折旧费用预测</span>
              <el-select v-model="forecastMonths" size="small" class="form-control-sm" @change="loadForecast">
                <el-option label="3个月" :value="3" />
                <el-option label="6个月" :value="6" />
                <el-option label="12个月" :value="12" />
              </el-select>
            </div>
          </template>
          <div ref="forecastChartRef" class="chart-container" style="height: 350px;" v-loading="forecastLoading"></div>
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<script setup>
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, onMounted, onActivated, computed, onBeforeUnmount } from 'vue'
import { Refresh, Download } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { loadEcharts } from '@/utils/lazyCharts'
import { financeApi } from '@/api/finance'
import { parseDataObject } from '@/utils/responseParser'
import { alphaColor, getCssTokenValue } from '@/utils/designTokens'

const loading = ref(false)
const forecastLoading = ref(false)
const forecastMonths = ref(6)
const dataLoaded = ref(false)
const forecastLoaded = ref(false)
const reportReady = computed(() => dataLoaded.value && forecastLoaded.value && !loading.value && !forecastLoading.value)
let forecastRequestId = 0

// 概览数据
const summary = reactive({
  totalAssets: 0,
  totalValue: 0,
  netValue: 0,
  inUseCount: 0
})
const reportSnapshot = reactive({
  statusStats: [],
  categoryStats: [],
  trendStats: [],
  forecast: []
})

const inUseRatio = computed(() => {
  if (!summary.totalAssets) return '0.00'
  return ((summary.inUseCount / summary.totalAssets) * 100).toFixed(2)
})

// 图表 refs
const statusChartRef = ref(null)
const categoryChartRef = ref(null)
const trendChartRef = ref(null)
const forecastChartRef = ref(null)

// 存储 chart 实例以便统一 resize 和清理
let statusChart = null
let categoryChart = null
let trendChart = null
let forecastChart = null
let disposed = false

const formatMoney = (val) => {
  if (val === null || val === undefined || val === '') return '-'
  const value = Number(val)
  if (Number.isNaN(value)) return '-'
  return `¥ ${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const loadData = async () => {
  if (loading.value) return
  dataLoaded.value = false
  loading.value = true
  // 概览、看板统计、折旧预测与 ECharts 懒加载全部并行执行
  const echartsTask = loadEcharts()
  const forecastTask = loadForecast()
  try {
    const [statsRes, dashRes, echarts] = await Promise.all([
      financeApi.getAssetStats(),
      financeApi.getAssetDashboardStats(),
      echartsTask,
    ])
    if (disposed) return

    const statsData = parseDataObject(statsRes, { enableLog: false })
    summary.totalAssets = statsData.total || 0
    summary.totalValue = statsData.totalValue || 0
    summary.netValue = statsData.netValue || 0
    summary.inUseCount = statsData.inUseCount || 0

    const dashData = parseDataObject(dashRes, { enableLog: false })
    reportSnapshot.statusStats = dashData.statusStats || []
    reportSnapshot.categoryStats = dashData.categoryStats || []
    reportSnapshot.trendStats = dashData.trendStats || []

    renderStatusChart(dashData.statusStats, echarts)
    renderCategoryChart(dashData.categoryStats, echarts)
    renderTrendChart(dashData.trendStats, echarts)
    dataLoaded.value = true
  } catch (err) {
    if (!disposed) {
      ElMessage.error('加载看板数据失败')
      console.error(err)
    }
  } finally {
    loading.value = false
  }
  await forecastTask
}

const loadForecast = async () => {
  const requestId = ++forecastRequestId
  forecastLoading.value = true
  forecastLoaded.value = false
  try {
    const [res, echarts] = await Promise.all([
      financeApi.getAssetDepreciationForecast({ months: forecastMonths.value }),
      loadEcharts(),
    ])
    if (disposed || requestId !== forecastRequestId) return
    const forecastData = parseDataObject(res, { enableLog: false })
    reportSnapshot.forecast = Array.isArray(forecastData) ? forecastData : []
    renderForecastChart(forecastData, echarts)
    forecastLoaded.value = true
  } catch {
    if (disposed || requestId !== forecastRequestId) return
    ElMessage.error('加载预测数据失败')
  } finally {
    if (requestId === forecastRequestId) forecastLoading.value = false
  }
}

// 渲染状态饼图
const renderStatusChart = (data = [], echarts) => {
  if (!statusChartRef.value || !echarts) return
  if (!statusChart) statusChart = echarts.init(statusChartRef.value)

  const chartData = data.map(item => ({
    name: item.status,
    value: item.count
  }))

  const option = {
    tooltip: { trigger: 'item', formatter: '{a} <br/>{b}: {c} ({d}%)' },
    legend: { orient: 'vertical', left: '10', top: 'center' },
    color: [
      getCssTokenValue('primary'),
      getCssTokenValue('warning'),
      getCssTokenValue('danger'),
      getCssTokenValue('info')
    ],
    series: [
      {
        name: '资产状态',
        type: 'pie',
        radius: ['40%', '70%'],
        center: ['60%', '50%'],
        avoidLabelOverlap: false,
        itemStyle: { borderRadius: 10, borderColor: getCssTokenValue('surface'), borderWidth: 2 },
        label: { show: false, position: 'center' },
        emphasis: {
          label: { show: true, fontSize: '18', fontWeight: 'bold' }
        },
        labelLine: { show: false },
        data: chartData
      }
    ]
  }
  statusChart.setOption(option)
}

// 渲染类别饼图
const renderCategoryChart = (data = [], echarts) => {
  if (!categoryChartRef.value || !echarts) return
  if (!categoryChart) categoryChart = echarts.init(categoryChartRef.value)

  const chartData = data.map(item => ({
    name: item.category || '未分类',
    value: parseFloat(item.totalValue) || 0
  }))

  const option = {
    tooltip: { trigger: 'item', formatter: '{a} <br/>{b}: ¥{c} ({d}%)' },
    legend: { orient: 'vertical', left: '10', top: 'center' },
    series: [
      {
        name: '资产原值比例',
        type: 'pie',
        radius: '70%',
        center: ['60%', '50%'],
        data: chartData,
        emphasis: {
          itemStyle: { shadowBlur: 10, shadowOffsetX: 0, shadowColor: alphaColor('textPrimary', 0.5) }
        }
      }
    ]
  }
  categoryChart.setOption(option)
}

// 渲染趋势图
const renderTrendChart = (data = [], echarts) => {
  if (!trendChartRef.value || !echarts) return
  if (!trendChart) trendChart = echarts.init(trendChartRef.value)

  const months = data.map(item => item.month)
  const counts = data.map(item => item.count)
  const values = data.map(item => item.totalValue)

  const option = {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'cross', crossStyle: { color: getCssTokenValue('textMuted') } }
    },
    legend: { data: ['新增数量', '新增原值'] },
    grid: { left: '3%', right: '4%', bottom: '3%', containLabel: true },
    xAxis: [ { type: 'category', data: months, axisPointer: { type: 'shadow' } } ],
    yAxis: [
      { type: 'value', name: '原值 (元)', axisLabel: { formatter: '¥{value}' } },
      { type: 'value', name: '数量 (个)', min: 0, interval: 5, axisLabel: { formatter: '{value}' } }
    ],
    series: [
      {
        name: '新增原值',
        type: 'bar',
        barWidth: '40%',
        itemStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: getCssTokenValue('primary') },
            { offset: 0.5, color: getCssTokenValue('primary') },
            { offset: 1, color: getCssTokenValue('primary') }
          ])
        },
        data: values
      },
      {
        name: '新增数量',
        type: 'line',
        yAxisIndex: 1,
        symbol: 'circle',
        symbolSize: 8,
        itemStyle: { color: getCssTokenValue('danger') },
        lineStyle: { width: 3 },
        data: counts
      }
    ]
  }
  trendChart.setOption(option)
}

// 渲染折旧预测图
const renderForecastChart = (data = [], echarts) => {
  if (!forecastChartRef.value || !echarts) return
  if (!forecastChart) forecastChart = echarts.init(forecastChartRef.value)

  const months = data.map(item => item.month)
  const amounts = data.map(item => item.amount)

  const option = {
    tooltip: { trigger: 'axis' },
    grid: { left: '3%', right: '4%', bottom: '3%', containLabel: true },
    xAxis: { type: 'category', boundaryGap: false, data: months },
    yAxis: { type: 'value', axisLabel: { formatter: '¥{value}' } },
    series: [
      {
        name: '预计折旧额',
        type: 'line',
        smooth: true,
        symbolSize: 10,
        itemStyle: { color: getCssTokenValue('success') },
        areaStyle: {
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: alphaColor('success', 0.5) },
            { offset: 1, color: alphaColor('success', 0.1) }
          ])
        },
        data: amounts
      }
    ]
  }
  forecastChart.setOption(option)
}

const exportReports = () => {
  if (!reportReady.value) return
  const rows = [
    ['资产总数', summary.totalAssets],
    ['资产原值', summary.totalValue],
    ['资产净值', summary.netValue],
    ['在用资产', summary.inUseCount],
    [],
    ['状态分布'],
    ['状态', '数量'],
    ...reportSnapshot.statusStats.map(item => [item.status, item.count]),
    [],
    ['类别分布'],
    ['类别', '数量', '金额'],
    ...reportSnapshot.categoryStats.map(item => [item.category, item.count, item.totalValue ?? item.amount ?? 0]),
    [],
    ['资产新增趋势'],
    ['月份', '新增数量', '新增原值'],
    ...reportSnapshot.trendStats.map(item => [item.month, item.count, item.totalValue]),
    [],
    ['折旧预测'],
    ['月份', '预计折旧额'],
    ...reportSnapshot.forecast.map(item => [item.month, item.amount])
  ]
  const escapeCsvValue = (value) => {
    const text = String(value ?? '')
    return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
  }
  const csv = rows.map(row => row.map(escapeCsvValue).join(',')).join('\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `固定资产报表-${formatLocalDate(new Date())}.csv`
  link.click()
  URL.revokeObjectURL(url)
  ElMessage.success('导出成功')
}

const handleResize = () => {
  statusChart?.resize()
  categoryChart?.resize()
  trendChart?.resize()
  forecastChart?.resize()
}

let activatedOnce = false
onMounted(() => {
  loadData()
  window.addEventListener('resize', handleResize)
  activatedOnce = true
})

onActivated(() => {
  if (activatedOnce) {
    loadData()
  }
})

onBeforeUnmount(() => {
  disposed = true
  window.removeEventListener('resize', handleResize)
  statusChart?.dispose()
  categoryChart?.dispose()
  trendChart?.dispose()
  forecastChart?.dispose()
})
</script>

<style scoped>
.chart-row {
  margin-bottom: 20px;
}
.chart-container {
  height: 300px;
  width: 100%;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
