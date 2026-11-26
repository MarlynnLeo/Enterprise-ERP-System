<!--
/**
 * ReportHistory.vue - 报工记录
 * @description 报工历史记录页面
 * @date 2026-04-15
 * @version 1.0.0
 */
-->
<template>
  <div class="report-history-page">
    <NavBar title="报工记录" left-arrow @click-left="goBack">
      <template #right>
        <DataYearPicker compact />
      </template>
    </NavBar>
    <div class="search-section">
      <Search v-model="searchValue" placeholder="搜索报工单、任务、产品或操作工" @search="onRefresh" @clear="onRefresh" />
    </div>
    <div class="filter-scroll">
      <button
        v-for="tab in dateTabs"
        :key="tab.value"
        type="button"
        class="filter-chip"
        :class="{ active: activeDate === tab.value }"
        @click="activeDate = tab.value"
      >
        {{ tab.label }}
      </button>
    </div>

    <div class="stats-row" v-if="statsData">
      <div v-for="stat in statsData" :key="stat.label" class="stat-item">
        <div class="stat-value">{{ stat.value }}</div>
        <div class="stat-label">{{ stat.label }}</div>
      </div>
    </div>

    <p class="report-scope">当前已展示 {{ reports.length }} 条记录<span v-if="total >= 0">，匹配总数 {{ total }} 条</span>；数量与不良汇总仅包含已展示记录。</p>
    <!-- 报工记录列表 -->
    <div class="report-list">
      <List v-model:loading="loading" :finished="finished" :error="error" error-text="加载失败，点击重试" finished-text="当前筛选已加载完毕" :immediate-check="false" @load="onLoad">
      <div
        v-for="report in filteredReports"
        :key="report.id"
        class="list-card"
        @click="viewReportDetail(report)"
      >
        <!-- 报工头部 -->
        <div class="list-card-header">
          <div class="list-card-title">{{ report.taskCode }} - {{ report.productName }}</div>
          <span class="report-status" :class="getStatusClass(report.status)">
            {{ getStatusText(report.status) }}
          </span>
        </div>

        <!-- 报工详情 -->
        <div class="list-card-body">
          <div class="info-row">
            <span class="info-label">完成数量</span>
            <span class="info-value">{{ report.completedQuantity }} {{ report.unit }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">合格数量</span>
            <span class="info-value success">{{ report.qualifiedQuantity }} {{ report.unit }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">不良数量</span>
            <span class="info-value error">{{ report.defectiveQuantity }} {{ report.unit }}</span>
          </div>
          <div class="info-row">
            <span class="info-label">工时</span>
            <span class="info-value">{{ report.workHours }} 小时</span>
          </div>
        </div>

        <!-- 底部信息 -->
        <div class="list-card-footer">
          <span class="footer-left">{{ report.reportDate }}</span>
          <span class="footer-right">操作人: {{ report.operator }}</span>
        </div>
      </div>

      <!-- 空状态 -->
      <VanEmpty v-if="!loading && !error && filteredReports.length === 0" description="暂无报工记录" />
      </List>
    </div>
    <Popup v-model:show="showDetail" position="bottom" round closeable :style="{ maxHeight: '80vh', overflowY: 'auto' }">
      <section v-if="currentReport" class="report-detail">
        <h3>报工明细</h3>
        <dl>
          <div v-for="(value, label) in reportDetailFields" :key="label"><dt>{{ label }}</dt><dd>{{ value }}</dd></div>
        </dl>
      </section>
    </Popup>
  </div>
</template>

<script setup>
defineOptions({ name: 'ProductionReportHistory' })
import { ref, computed, onMounted, onActivated, watch } from 'vue'
import DataYearPicker from '@/components/common/DataYearPicker.vue'
import { useRouter } from 'vue-router'
import { Empty as VanEmpty, NavBar, Search, List, Popup } from 'vant'
import dayjs from 'dayjs'
import { productionApi } from '@/api'
import { usePagination } from '@/composables/usePagination'
import { useDebouncedRef } from '@/composables/useDebounce'
import { getAiBusinessHandoff, getAiBusinessFilterParams, watchAiBusinessHandoff } from '@/utils/aiBusinessHandoff'

const router = useRouter()
let handoff = getAiBusinessHandoff(router.currentRoute?.value?.query)
let handoffFilters = getAiBusinessFilterParams(handoff)

// 搜索和筛选
const searchValue = ref(handoff.keyword || handoff.search || '')
const debouncedSearch = useDebouncedRef(searchValue, 300)
const activeDate = ref(handoff.startDate || handoff.endDate ? 'custom' : 'all')

// 日期标签
const dateTabs = ref([
  ...(handoff.startDate || handoff.endDate ? [{ label: '筛选日期', value: 'custom' }] : []),
  { label: '全部', value: 'all' },
  { label: '今天', value: 'today' },
  { label: '本周', value: 'week' },
  { label: '本月', value: 'month' }
])

// 统计数据
const {
  list: reportRows, total, loading, finished, error, onLoad: loadPage, onRefresh: refreshPages, pageSize: queryPageSize
} = usePagination(productionApi.getProductionReportDetail, { immediate: false, initialPage: handoff.page, initPageSize: handoff.pageSize })
const showDetail = ref(false)
const currentReport = ref(null)
const numericValue = value => ['number', 'string'].includes(typeof value) && String(value).trim() !== '' && Number.isFinite(Number(value)) ? Number(value) : '—'

// 过滤后的报工记录
const filteredReports = computed(() => reports.value)

// 方法
const goBack = () => {
  router.back()
}

const viewReportDetail = (report) => {
  currentReport.value = report
  showDetail.value = true
}

const normalizeReport = row => {
  const qualifiedQuantity = numericValue(row.qualifiedQuantity)
  const defectiveQuantity = numericValue(row.defectiveQuantity ?? row.unqualifiedQuantity)
  const storedQuantity = numericValue(row.completedQuantity ?? row.reportQuantity)
  const completedQuantity = storedQuantity !== '—' ? storedQuantity
    : typeof qualifiedQuantity === 'number' && typeof defectiveQuantity === 'number' ? numericValue(qualifiedQuantity + defectiveQuantity) : '—'
  return {
    id: row.id,
    reportNo: row.reportNo || '—',
    taskCode: row.taskCode || '',
    productName: row.productName || '',
    completedQuantity, qualifiedQuantity, defectiveQuantity,
    workHours: numericValue(row.actualHours ?? row.workHours),
    unit: row.unit || '',
    operator: row.operatorName || row.operator || '',
    reportDate: (row.reportTime || row.reportDate)
      ? dayjs(row.reportTime || row.reportDate).format('YYYY-MM-DD HH:mm') : '—',
    status: row.status || 'reported'
  }
}
const reports = computed(() => reportRows.value.map(normalizeReport))
const statsData = computed(() => [
  { label: '已展示报工', value: reports.value.length },
  { label: '已展示良品', value: reports.value.reduce((sum, report) => sum + (typeof report.qualifiedQuantity === 'number' ? report.qualifiedQuantity : 0), 0) },
  { label: '已展示不良', value: reports.value.reduce((sum, report) => sum + (typeof report.defectiveQuantity === 'number' ? report.defectiveQuantity : 0), 0) }
])
const reportDetailFields = computed(() => {
  const report = currentReport.value
  return report ? { 报工单号: report.reportNo, 任务号: report.taskCode, 产品: report.productName,
    完成数量: `${report.completedQuantity} ${report.unit}`, 合格数量: `${report.qualifiedQuantity} ${report.unit}`,
    不良数量: `${report.defectiveQuantity} ${report.unit}`, 工时: `${report.workHours} 小时`, 报工时间: report.reportDate, 操作工: report.operator } : {}
})

const queryParams = () => {
    const params = { ...handoffFilters, keyword: searchValue.value.trim() || undefined }
    delete params.startDate
    delete params.endDate
    const today = dayjs()
    if (activeDate.value === 'custom') {
      params.startDate = handoff.startDate
      params.endDate = handoff.endDate
    } else if (activeDate.value === 'today') {
      params.startDate = today.format('YYYY-MM-DD')
      params.endDate = today.format('YYYY-MM-DD')
    } else if (activeDate.value === 'week') {
      params.startDate = today.startOf('week').format('YYYY-MM-DD')
      params.endDate = today.endOf('week').format('YYYY-MM-DD')
    } else if (activeDate.value === 'month') {
      params.startDate = today.startOf('month').format('YYYY-MM-DD')
      params.endDate = today.endOf('month').format('YYYY-MM-DD')
    }

    return params
}
const onLoad = () => loadPage(queryParams())
const onRefresh = () => { showDetail.value = false; currentReport.value = null; return refreshPages(queryParams()) }

const getStatusClass = (status) => {
  const statusMap = {
    pending: 'status-pending',
    approved: 'status-approved',
    completed: 'status-approved',
    reported: 'status-approved',
    rejected: 'status-rejected'
  }
  return statusMap[status] || 'status-pending'
}

const getStatusText = (status) => {
  const statusMap = {
    pending: '待审核',
    approved: '已审核',
    completed: '已完成',
    reported: '已报工',
    rejected: '已拒绝'
  }
  return statusMap[status] || '未知'
}

let applyingHandoff = false
let routeSearch = null
watch(activeDate, () => { if (!applyingHandoff) void onRefresh() }, { flush: 'sync' })
watch(debouncedSearch, value => {
  if (routeSearch === value) { routeSearch = null; return }
  routeSearch = null
  void onRefresh()
})
watchAiBusinessHandoff(router, next => {
  applyingHandoff = true
  handoff = next
  handoffFilters = getAiBusinessFilterParams(next)
  routeSearch = next.keyword || next.search || ''
  searchValue.value = routeSearch
  activeDate.value = next.startDate || next.endDate ? 'custom' : 'all'
  queryPageSize.value = next.pageSize
  applyingHandoff = false
  showDetail.value = false
  currentReport.value = null
  void refreshPages(queryParams(), next.page)
})
let activatedOnce = false
onMounted(onLoad)
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  onRefresh()
})
</script>

<style lang="scss" scoped>
.report-history-page {
  min-height: 100%;
  background: var(--bg-primary);
}

.search-section {
  padding: 10px 16px 6px;
}

.filter-scroll {
  display: flex;
  gap: 8px;
  overflow-x: auto;
  padding: 4px 16px 10px;
}

.filter-chip {
  flex: 0 0 auto;
  border: 1px solid var(--surface-border, var(--border-subtle));
  border-radius: 16px;
  padding: 6px 14px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 0.8125rem;

  &.active {
    border-color: var(--color-primary);
    color: var(--color-primary-text);
  }
}

.stats-row {
  display: flex;
  justify-content: space-between;
  padding: 12px 16px;
  background-color: var(--van-background);
  margin-bottom: 12px;
}
.stat-item {
  text-align: center;
  flex: 1;
}
.stat-value {
  font-size: 1.25rem;
  font-weight: 600;
  color: var(--van-text-color);
  margin-bottom: 4px;
}
.stat-label {
  font-size: 0.75rem;
  color: var(--van-text-color-2);
}

.report-list {
  padding: 0 16px 16px;
}
.report-scope { margin: 10px 16px; font-size: 12px; line-height: 1.5; color: var(--van-text-color-2); }
.report-detail { padding: 20px 16px; }
.report-detail dl > div { display: grid; grid-template-columns: 80px minmax(0, 1fr); gap: 8px; margin: 10px 0; }
.report-detail dt { color: var(--van-text-color-2); }
.report-detail dd { margin: 0; overflow-wrap: anywhere; }

.report-status {
  padding: 4px 8px;
  border-radius: 4px;
  font-size: 0.75rem;
  font-weight: 500;
}

.status-pending {
  background: var(--module-orange-light);
  color: var(--module-orange-text);
}

.status-approved {
  background: var(--module-green-light);
  color: var(--module-green-text);
}

.status-rejected {
  background: var(--module-red-light);
  color: var(--module-red-text);
}

.info-row {
  display: flex;
  justify-content: space-between;
  margin-bottom: 8px;
  font-size: 0.875rem;
}
.info-label {
  color: var(--van-text-color-2);
}
.info-value.success {
  color: var(--module-green-text);
  font-weight: 600;
}
.info-value.error {
  color: var(--module-red-text);
  font-weight: 600;
}

.list-card-footer {
  display: flex;
  justify-content: space-between;
  padding-top: 12px;
  border-top: 1px solid var(--van-border-color);
  font-size: 0.75rem;
  color: var(--van-text-color-2);
}
</style>
