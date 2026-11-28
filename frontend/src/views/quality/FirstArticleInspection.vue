<!--
/**
 * FirstArticleInspection.vue
 * @description 首检管理页面
 * @date 2025-12-04
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page inspection-container">
    <PageHeader title="首检管理" subtitle="首件检验记录与放行管理">
      <template #actions>
        <el-button v-permission="'quality:settings:view'" type="primary" @click="showRulesDialog = true">
              <el-icon><Setting /></el-icon>首检规则
            </el-button>
      </template>
    </PageHeader>

    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.total || 0 }}</div>
        <div class="stat-label">全部首检单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value pending">{{ stats.pending || 0 }}</div>
        <div class="stat-label">待检验</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value passed">{{ stats.passed || 0 }}</div>
        <div class="stat-label">合格</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value failed">{{ stats.failed || 0 }}</div>
        <div class="stat-label">不合格</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value conditional">{{ stats.conditional || 0 }}</div>
        <div class="stat-label">有条件放行</div>
      </el-card>
    </div>
    <FinanceQueryCard :model="searchForm" @search="handleSearch" @reset="handleReset">
      <template #basic>
        <el-form-item label="关键词">
          <el-input v-model="searchKeyword" placeholder="检验单号/任务号/产品名称" clearable @keyup.enter="handleSearch" />
        </el-form-item>
        <el-form-item label="检验状态">
          <el-select v-model="statusFilter" placeholder="检验状态" clearable class="form-control-md">
            <el-option v-for="opt in statusOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="时间范围">
          <el-date-picker v-model="dateRange" type="daterange" range-separator="至" start-placeholder="开始日期" end-placeholder="结束日期" value-format="YYYY-MM-DD" />
        </el-form-item>
      </template>
      <template #actions>
        <el-button v-permission="'quality:inspections:create'" type="primary" @click="showCreateDialog = true"><el-icon><Plus /></el-icon>新增</el-button>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card journal-card">
      <!-- 首检单列表 -->
      <BusinessTable ref="firstArticleTableRef" title="首检管理" :loading="loading" :data="inspectionList" border class="table-row-click w-full" v-loading="loading"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <el-table-column prop="inspectionNo" label="检验单号" min-width="140" />
        <el-table-column prop="taskCode" label="生产任务号" min-width="130" />
        <el-table-column prop="productName" label="产品名称" min-width="160" />
        <el-table-column prop="productCode" label="产品编码" min-width="120" />
        <el-table-column prop="batchNo" label="批次号" min-width="160" />
        <el-table-column label="检验数量" min-width="120">
          <template #default="{ row }">
            {{ row.quantity }} {{ row.unit }}
          </template>
        </el-table-column>
        <el-table-column prop="plannedDate" label="计划日期" min-width="100">
          <template #default="{ row }">{{ formatDate(row.plannedDate) }}</template>
        </el-table-column>
        <el-table-column prop="inspectorName" label="检验员" min-width="80" />
        <el-table-column prop="firstArticleResult" label="首检结果" min-width="110">
          <template #default="{ row }">
            <el-tag :type="getResultType(row.firstArticleResult)">{{ getResultText(row.firstArticleResult) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="productionCanContinue" label="可继续生产" min-width="100">
          <template #default="{ row }">
            <el-tag :type="row.productionCanContinue ? 'success' : 'info'" size="small">
              {{ row.productionCanContinue ? '是' : '否' }}
            </el-tag>
          </template>
        </el-table-column>
        <template #actions="{ row }">

            <el-button v-permission="'quality:inspections:update'" v-if="row.firstArticleResult === 'pending'" size="small" type="primary" @click="handleInspect(row)">检验</el-button>
            <el-button v-permission="'quality:inspections:update'" v-if="row.firstArticleResult === 'failed'" size="small" type="warning" @click="handleReinspect(row)">重检</el-button>
            <el-button v-permission="'quality:inspections:view'" v-if="row.firstArticleResult === 'passed'" size="small" type="success" @click="handlePrint(row)">打印</el-button>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination v-model:current-page="currentPage" v-model:page-size="pageSize" :page-sizes="PAGE_SIZE_OPTIONS" background layout="total, sizes, prev, pager, next, jumper" :total="total" @size-change="handleSizeChange" @current-change="handleCurrentChange" />
      </div>
    </el-card>
    <!-- 新建首检单弹窗 -->
    <CreateDialog v-if="createDialogEverOpened" v-model:visible="showCreateDialog" @success="handleCreateSuccess" />

    <!-- 检验弹窗 -->
    <InspectDialog v-if="inspectDialogEverOpened" v-model:visible="showInspectDialog" :inspection="currentInspection" @success="handleInspectSuccess" />

    <!-- 查看详情弹窗 -->
    <ViewDialog v-if="viewDialogEverOpened" v-model:visible="showViewDialog" :inspection="currentViewInspection"
      :detail-source="firstArticleTableRef" :detail-record="currentViewRecord"
      :detail-loading="firstArticleDetailBusy" :loading="viewLoading" @closed="clearClosedView" />

    <!-- 首检规则配置弹窗 -->
    <RulesDialog v-if="rulesDialogEverOpened" v-model:visible="showRulesDialog" />
  </div>
</template>
<script setup>
import { useInspectionDeepLink } from '@/composables/useInspectionDeepLink'
import { useRouter } from 'vue-router'
const router = useRouter()
import { getApiErrorMessage } from '@/utils/errorHandler'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, reactive, computed, onMounted, onBeforeUnmount, onDeactivated, onActivated, watch, defineAsyncComponent } from 'vue'
import { Plus, Setting } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { qualityApi } from '@/api/quality'
import dayjs from 'dayjs'
import { formatDate } from '@/utils/helpers/dateUtils'
import printService from '@/services/printService'
import {
  FIRST_ARTICLE_RESULT_OPTIONS,
  getFirstArticleResultText,
  getFirstArticleResultColor
} from '@/constants/systemConstants'
import FinanceQueryCard from '@/components/common/FinanceQueryCard.vue'
// 状态选项
const statusOptions = FIRST_ARTICLE_RESULT_OPTIONS
const getResultText = (status) => getFirstArticleResultText(status) || status
const getResultType = (status) => getFirstArticleResultColor(status)
// 异步加载子组件
const CreateDialog = defineAsyncComponent(() => import('./components/FirstArticleCreateDialog.vue'))
const InspectDialog = defineAsyncComponent(() => import('./components/FirstArticleInspectDialog.vue'))
const ViewDialog = defineAsyncComponent(() => import('./components/FirstArticleViewDialog.vue'))
const RulesDialog = defineAsyncComponent(() => import('./components/FirstArticleRulesDialog.vue'))
// 状态
const loading = ref(false)
const firstArticleTableRef = ref(null)
const inspectionList = ref([])
const stats = reactive({ total: 0, pending: 0, passed: 0, failed: 0, conditional: 0 })
const total = ref(0)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
// 搜索条件
const searchKeyword = ref('')
const statusFilter = ref('')
const dateRange = ref(null)
const searchForm = computed(() => ({ keyword: searchKeyword.value, status: statusFilter.value, dateRange: dateRange.value }))
// 弹窗控制
const showCreateDialog = ref(false)
const showInspectDialog = ref(false)
const showViewDialog = ref(false)
const showRulesDialog = ref(false)
const createDialogEverOpened = ref(false)
const inspectDialogEverOpened = ref(false)
const viewDialogEverOpened = ref(false)
const rulesDialogEverOpened = ref(false)
watch(showCreateDialog, (visible) => { if (visible) createDialogEverOpened.value = true }, { immediate: true })
watch(showInspectDialog, (visible) => { if (visible) inspectDialogEverOpened.value = true }, { immediate: true })
watch(showViewDialog, (visible) => { if (visible) viewDialogEverOpened.value = true }, { immediate: true })
watch(showRulesDialog, (visible) => { if (visible) rulesDialogEverOpened.value = true }, { immediate: true })
const currentInspection = ref(null)
const currentViewInspection = ref(null)
const currentViewRecord = ref(null)
const viewLoading = ref(false)
const inspectLoading = ref(false)
const printLoading = ref(false)
let viewRequestSequence = 0
let viewReady = false
let inspectRequestSequence = 0
let printRequestSequence = 0
let pageActive = true
const firstArticleDetailBusy = computed(() => loading.value || viewLoading.value || inspectLoading.value ||
  printLoading.value || showInspectDialog.value || showCreateDialog.value || showRulesDialog.value)

const clearViewInspection = () => {
  viewReady = false
  viewRequestSequence += 1
  viewLoading.value = false
  if (inspectLoading.value) {
    inspectRequestSequence += 1
    inspectLoading.value = false
  }
  printRequestSequence += 1
  printLoading.value = false
}
const clearClosedView = () => {
  if (!showViewDialog.value) { currentViewInspection.value = null; currentViewRecord.value = null }
}
watch(showViewDialog, visible => { if (!visible) clearViewInspection() }, { flush: 'sync' })
const leaveInspectionPage = () => {
  pageActive = false
  showViewDialog.value = false
  showInspectDialog.value = false
  clearViewInspection()
  inspectRequestSequence += 1
  inspectLoading.value = false
}
onBeforeUnmount(leaveInspectionPage)
onDeactivated(leaveInspectionPage)
let firstArticleActivatedOnce = false
onActivated(() => {
  pageActive = true
  if (!firstArticleActivatedOnce) {
    firstArticleActivatedOnce = true
    return
  }
  void Promise.all([fetchList(), fetchStats()])
})
// 获取首检列表
const fetchList = async () => {
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      keyword: searchKeyword.value || undefined,
      status: statusFilter.value || undefined,
      startDate: dateRange.value?.[0] ? dayjs(dateRange.value[0]).format('YYYY-MM-DD') : undefined,
      endDate: dateRange.value?.[1] ? dayjs(dateRange.value[1]).format('YYYY-MM-DD') : undefined
    }
    const res = await qualityApi.getFirstArticleInspections(params)
    const data = res.data || res
    inspectionList.value = data.list || []
    total.value = data.total || 0
  } catch (error) {
    console.error('获取首检列表失败:', error)
    ElMessage.error('获取首检列表失败')
  } finally {
    loading.value = false
  }
}
// 获取统计
const fetchStats = async () => {
  try {
    const res = await qualityApi.getFirstArticleStats()
    const data = res.data || res
    Object.assign(stats, data)
  } catch (error) {
    console.error('获取首检统计失败:', error)
  }
}
// 搜索
const handleSearch = () => {
  currentPage.value = 1
  fetchList()
}
// 重置
const handleReset = () => {
  searchKeyword.value = ''
  statusFilter.value = ''
  dateRange.value = null
  handleSearch()
}
// 分页
const handleSizeChange = (val) => { currentPage.value = 1; pageSize.value = val; fetchList() }
const handleCurrentChange = (val) => { currentPage.value = val; fetchList() }
// 查看
const loadInspection = async (row) => {
  const response = await qualityApi.getFirstArticleInspection(row.id)
  const detail = response?.data || response
  if (!detail?.id) throw new Error('检验单详情为空')
  return { ...row, ...detail, isReinspect: Boolean(row.isReinspect) }
}
const handleView = async (row) => {
  if (!row?.id || showInspectDialog.value || inspectLoading.value) return
  const request = ++viewRequestSequence
  viewLoading.value = true
  showViewDialog.value = true
  try {
    const detail = await loadInspection(row)
    if (!pageActive || request !== viewRequestSequence || !showViewDialog.value) return
    currentInspection.value = detail
    currentViewInspection.value = detail
    viewReady = true
    currentViewRecord.value = detail
    const source = inspectionList.value.find(item => String(item.id) === String(detail.id))
    if (source) {
      Object.assign(source, detail)
      firstArticleTableRef.value?.setCurrentRow?.(source)
    }
  } catch (error) {
    if (pageActive && request === viewRequestSequence && showViewDialog.value) {
      ElMessage.error(getApiErrorMessage(error, '读取首检详情失败'))
      if (!viewReady) showViewDialog.value = false
    }
  } finally {
    if (request === viewRequestSequence) viewLoading.value = false
  }
}
const handleInspect = async (row) => {
  if (!row?.id || showInspectDialog.value || inspectLoading.value) return
  const request = ++inspectRequestSequence
  const viewContext = showViewDialog.value ? viewRequestSequence : null
  const isCurrent = () => pageActive && request === inspectRequestSequence &&
    (viewContext === null || (showViewDialog.value && viewContext === viewRequestSequence))
  inspectLoading.value = true
  try {
    const detail = await loadInspection(row)
    if (!isCurrent()) return
    currentInspection.value = detail
    showInspectDialog.value = true
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '读取首检详情失败'))
  } finally {
    if (request === inspectRequestSequence) inspectLoading.value = false
  }
}
const handleReinspect = (row) => handleInspect({ ...row, isReinspect: true })
// 打印
const handlePrint = async (row) => {
  if (!row?.id || printLoading.value) return
  const request = ++printRequestSequence
  const isCurrent = () => pageActive && request === printRequestSequence
  printLoading.value = true
  try {
    // 首先获取完整的检验详情（包含检验项目）
    let inspectionDetail = row
    try {
      const detailRes = await qualityApi.getFirstArticleInspection(row.id)
      inspectionDetail = detailRes.data || detailRes || row
    } catch (error) {
      if (!isCurrent()) return
      console.error('获取首检详情失败，使用基础数据打印:', error)
    }
    if (!isCurrent()) return

    // 使用获取到的完整详情进行打印
    const data = inspectionDetail

    // 准备打印数据 - 确保所有模板变量都有对应的值
    const getStatusText = (status) => {
      return getFirstArticleResultText(status) || status || '-'
    }

    const getResultText = (result) => {
      return getFirstArticleResultText(result) || result || '-'
    }

    const formatDateValue = (date) => {
      if (!date) return '-'
      return dayjs(date).format('YYYY-MM-DD')
    }

    const printData = {
      // 基本信息
      inspection_no: data.inspectionNo || '-',
      reference_no: data.taskCode || data.taskNo || data.referenceNo || '-',
      task_no: data.taskCode || data.taskNo || '-',
      product_name: data.productName || '-',
      product_code: data.productCode || '-',
      batch_no: data.batchNo || '-',
      quantity: data.quantity || 0,
      unit: data.unit || '',
      standard_no: data.standardNo || '-',

      // 日期
      inspection_date: formatDateValue(data.inspectionDate),
      planned_date: formatDateValue(data.plannedDate),

      // 人员
      inspector_name: data.inspector || data.inspectorName || '-',
      inspector: data.inspector || data.inspectorName || '-',

      // 状态和结果
      status: getStatusText(data.status || data.firstArticleResult),
      result: getResultText(data.firstArticleResult || data.result),
      first_article_result: getResultText(data.firstArticleResult),

      // 备注
      remark: data.remark || '',
      note: data.remark || data.note || '',

      // 打印时间
      print_date: new Date().toLocaleDateString(),
      print_time: new Date().toLocaleTimeString()
    }

    const items = data.items || data.inspectionItems || [];
    const html = await printService.generateByDefaultTemplate('quality', 'first_article_inspection', {
      ...printData,
      document_no: printData.inspection_no,
      date: printData.inspection_date !== '-' ? printData.inspection_date : printData.planned_date,
      items: items.map((item, index) => ({
        index: index + 1,
        item_code: item.itemCode || item.code || '',
        item_name: item.itemName || item.name || '-',
        specification: item.standard || item.standardValue || item.standardValue || '-',
        quantity: item.actualValue || item.measuredValue || '-',
        unit_name: item.unit || '',
        result: getResultText(item.result || item.status),
        remark: item.remarks || item.remark || ''
      }))
    })

    if (!isCurrent()) return
    printService.previewDocument(html)
    ElMessage.success('打印预览已打开')
  } catch (error) {
    if (!isCurrent()) return
    console.error('打印失败:', error)
    ElMessage.error('打印失败')
  } finally {
    if (request === printRequestSequence) printLoading.value = false
  }
}
// 创建成功回调
const handleCreateSuccess = () => {
  showCreateDialog.value = false
  fetchList()
  fetchStats()
}
// 检验成功回调
const handleInspectSuccess = async () => {
  const id = currentInspection.value?.id
  showInspectDialog.value = false
  await Promise.all([fetchList(), fetchStats()])
  if (pageActive && showViewDialog.value && String(currentViewRecord.value?.id) === String(id)) {
    await handleView(inspectionList.value.find(row => String(row.id) === String(id)) || { id })
  }
}
// 初始化加载
onMounted(() => {
  fetchList()
  fetchStats()
})
useInspectionDeepLink(router, '/quality/first-article', handleInspect)
</script>
<style scoped>
.inspection-container {
  padding: 20px;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.search-container {
  margin-bottom: 16px;
}
.search-buttons {
  display: flex;
  gap: 8px;
}
.pagination-container {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}
.stat-value {
  font-size: 28px;
  font-weight: bold;
  color: var(--color-text-primary);
}
.stat-value.pending { color: var(--color-text-secondary); }
.stat-value.passed { color: var(--color-success); }
.stat-value.failed { color: var(--color-danger); }
.stat-value.conditional { color: var(--color-warning); }
.stat-label {
  font-size: 14px;
  color: var(--color-text-secondary);
  margin-top: 8px;
}
</style>
