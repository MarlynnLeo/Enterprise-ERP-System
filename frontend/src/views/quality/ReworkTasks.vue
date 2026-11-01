<template>
  <div class="module-page rework-tasks-container">
    <PageHeader title="返工任务" subtitle="返工任务创建与执行跟踪" />

    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="fetchData"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input  v-model="searchForm.materialCode" placeholder="物料名称/编码" clearable @keyup.enter="fetchData" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="返工单号">
          <el-input  v-model="searchForm.reworkNo" placeholder="请输入返工单号" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="不合格品编号">
          <el-input  v-model="searchForm.ncpNo" placeholder="请输入不合格品编号" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="负责人">
          <el-input  v-model="searchForm.assignedTo" placeholder="请输入负责人" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option v-for="item in dictStore.getOptions('rework_status')" :key="item.value" :label="getStatusLabel(item.value)" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="创建日期">
          <el-date-picker
            v-model="dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计卡片 -->
    <el-row :gutter="20" class="stats-row">
      <el-col :span="6">
        <el-card class="stat-card">
          <div class="stat-content">
            <div class="stat-label">总返工任务数</div>
            <div class="stat-value">{{ statistics.total || 0 }}</div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card class="stat-card pending">
          <div class="stat-content">
            <div class="stat-label">待处理</div>
            <div class="stat-value">{{ statistics.pending || 0 }}</div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card class="stat-card in-progress">
          <div class="stat-content">
            <div class="stat-label">进行中</div>
            <div class="stat-value">{{ statistics.in_progress || 0 }}</div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card class="stat-card completed">
          <div class="stat-content">
            <div class="stat-label">已完成</div>
            <div class="stat-value">{{ statistics.completed || 0 }}</div>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 数据表格 -->
    <el-card class="table-card journal-card">
      <BusinessTable ref="detailTableRef" title="返工任务" :loading="loading" class="table-row-click" :data="tableData" border stripe v-loading="loading" :batch-actions="batchActions" :batch-loading="actionLoading" :batch-refresh="fetchData"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
        <el-table-column type="index" label="序号" width="60" />
        <el-table-column prop="reworkNo" label="返工单号" width="140" />
        <el-table-column prop="ncpNo" label="不合格品编号" width="140" />
        <el-table-column prop="materialCode" label="物料编码" width="120" />
        <el-table-column prop="materialName" label="物料名称" width="150" show-overflow-tooltip />
        <el-table-column label="返工数量" width="100">
          <template #default="{ row }">
            {{ row.quantity }}
          </template>
        </el-table-column>
        <el-table-column prop="assignedTo" label="负责人" width="100" />
        <el-table-column prop="plannedDate" label="计划完成日期" width="120" />
        <el-table-column prop="actualDate" label="实际完成日期" width="120" />
        <el-table-column label="返工成本" width="100">
          <template #default="{ row }">
            {{ formatMoney(row.reworkCost) }}
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getStatusType(row.status)">
              {{ getStatusLabel(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建时间" width="160" />
        <template #actions="{ row }">
            <div class="table-actions">

              <el-button v-if="row.status === 'completed'" v-permission="'quality:inspections:update'" size="small" type="primary" @click="openReinspection(row)">进入复检</el-button>
              <el-button
                type="success"
                size="small"
                @click="assignTask(row)"
                v-if="row.status === 'pending'"
                v-permission="'quality:rework:update'"
              >
                <el-icon><User /></el-icon> 分配任务
              </el-button>
              <el-button
                type="warning"
                size="small"
                @click="completeTask(row)"
                v-if="row.status === 'in_progress'"
                v-permission="'quality:rework:update'"
              >
                <el-icon><Finished /></el-icon> 完成返工
              </el-button>
              <el-button
                type="info"
                size="small"
                @click="editTask(row)"
                v-if="row.status === 'pending' || row.status === 'in_progress'"
                v-permission="'quality:rework:update'"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
            </div>
          </template>
      </BusinessTable>

      <el-pagination
        v-model:current-page="pagination.current"
        v-model:page-size="pagination.pageSize"
        :total="pagination.total"
        :page-sizes="PAGE_SIZE_OPTIONS"
        layout="total, sizes, prev, pager, next, jumper"
        @size-change="fetchData"
        @current-change="fetchData"
        class="pagination"
      />
    </el-card>

    <!-- 分配任务对话框 -->
    <AppDialog
      v-model="assignDialogVisible"
      title="分配返工任务"
      mode="form"
      width="500px"
    >
      <el-form :model="assignForm" label-width="120px">
        <el-form-item label="返工单号">
          <el-input v-model="currentRow.reworkNo" disabled />
        </el-form-item>
        <el-form-item label="物料名称">
          <el-input v-model="currentRow.materialName" disabled />
        </el-form-item>
        <el-form-item label="返工数量">
          <el-input v-model="currentRow.quantity" disabled />
        </el-form-item>
        <el-form-item label="负责人" required>
          <el-input v-model="assignForm.assigned_to" placeholder="请输入负责人姓名" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="assignDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:rework:update'" type="primary" @click="submitAssign">确认分配</el-button>
      </template>
        </AppDialog>

    <!-- 完成返工对话框 -->
    <AppDialog
      v-model="completeDialogVisible"
      title="完成返工任务"
      mode="form"
      width="500px"
    >
      <el-form :model="completeForm" label-width="120px">
        <el-form-item label="返工单号">
          <el-input v-model="currentRow.reworkNo" disabled />
        </el-form-item>
        <el-form-item label="物料名称">
          <el-input v-model="currentRow.materialName" disabled />
        </el-form-item>
        <el-form-item label="实际完成日期">
          <el-date-picker
            v-model="completeForm.actualDate"
            type="date"
            placeholder="选择日期"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="返工成本">
          <el-input-number
            v-model="completeForm.reworkCost"
            :min="0"
            :precision="2"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="completeForm.note" type="textarea" :rows="3" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="completeDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:rework:update'" type="primary" @click="submitComplete">确认完成</el-button>
      </template>
        </AppDialog>

    <!-- 编辑对话框 -->
    <AppDialog
      v-model="editDialogVisible"
      title="编辑返工任务"
      mode="form"
      width="500px"
    >
      <el-form :model="editForm" label-width="120px">
        <el-form-item label="返工单号">
          <el-input v-model="currentRow.reworkNo" disabled />
        </el-form-item>
        <el-form-item label="返工说明">
          <el-input v-model="editForm.reworkInstructions" type="textarea" :rows="3" />
        </el-form-item>
        <el-form-item label="计划完成日期">
          <el-date-picker
            v-model="editForm.plannedDate"
            type="date"
            placeholder="选择日期"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="预计成本">
          <el-input-number
            v-model="editForm.reworkCost"
            :min="0"
            :precision="2"
            class="w-full"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:rework:update'" type="primary" @click="submitEdit">保存</el-button>
      </template>
        </AppDialog>

    <!-- 详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="返工任务详情"
      mode="view"
      content-width="wide"
      :loading="detailLoading"
      :detail-navigation="detailNavigation"
      :detail-source="detailTableRef"
      :detail-record="detailData"
      :detail-loading="detailLoading"
      @closed="!detailDialogVisible && (detailData = null)"
    >
      <el-descriptions :column="2" border v-if="detailData">
        <el-descriptions-item label="返工单号">{{ detailData.reworkNo }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(detailData.status)">
            {{ getStatusLabel(detailData.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="不合格品编号">{{ detailData.ncpNo }}</el-descriptions-item>
        <el-descriptions-item label="检验单号">{{ detailData.inspectionNo }}</el-descriptions-item>
        <el-descriptions-item label="物料编码">{{ detailData.materialCode }}</el-descriptions-item>
        <el-descriptions-item label="物料名称">{{ detailData.materialName }}</el-descriptions-item>
        <el-descriptions-item label="返工数量">{{ detailData.quantity }}</el-descriptions-item>
        <el-descriptions-item label="负责人">{{ detailData.assignedTo || '-' }}</el-descriptions-item>
        <el-descriptions-item label="计划完成日期">{{ detailData.plannedDate }}</el-descriptions-item>
        <el-descriptions-item label="实际完成日期">{{ detailData.actualDate || '-' }}</el-descriptions-item>
        <el-descriptions-item label="返工成本">{{ formatMoney(detailData.reworkCost) }}</el-descriptions-item>
        <el-descriptions-item label="返工原因" :span="2">{{ detailData.reworkReason }}</el-descriptions-item>
        <el-descriptions-item label="返工说明" :span="2">{{ detailData.reworkInstructions || '-' }}</el-descriptions-item>
        <el-descriptions-item label="缺陷描述" :span="2">{{ detailData.defectDescription }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ detailData.createdAt }}</el-descriptions-item>
        <el-descriptions-item label="更新时间">{{ detailData.updatedAt }}</el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <el-button @click="detailDialogVisible = false">关闭</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { useRouter } from 'vue-router'
const router = useRouter()
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { useDictionaryStore } from '@/stores/dictionary'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onDeactivated, onBeforeUnmount, watch } from 'vue'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { ElMessage } from 'element-plus/es/components/message/index'
import { User, Finished, Edit } from '@element-plus/icons-vue'
import { qualityApi } from '@/api/quality'
import { normalizePaginationData } from '@/utils/helpers/typeUtils'
import { parseResponseData } from '@/utils/responseParser'

const dictStore = useDictionaryStore()
const searchForm = reactive({
  reworkNo: '',
  ncpNo: '',
  materialCode: '',
  assignedTo: '',
  status: ''
})

const dateRange = ref([])
const loading = ref(false)
const actionLoading = ref(false)
const tableData = ref([])
const pagination = reactive({
  current: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
})

const formatMoney = (value) => {
  if (value === null || value === undefined || value === '') return '-'
  const amount = Number(value)
  if (Number.isNaN(amount)) return '-'
  return `¥${amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const statistics = ref({
  total: 0,
  pending: 0,
  in_progress: 0,
  completed: 0,
  cancelled: 0
})

const assignDialogVisible = ref(false)
const completeDialogVisible = ref(false)
const editDialogVisible = ref(false)
const detailDialogVisible = ref(false)

const currentRow = ref({})
const detailData = ref(null)

const detailTableRef = ref(null)
const detailLoading = ref(false)
let detailRequestSequence = 0
let detailReady = false
const {
  previousItem: previousDetail,
  nextItem: nextDetail,
  hasPrevious: hasPreviousDetail,
  hasNext: hasNextDetail,
  setCurrentItem: setCurrentDetail
} = useListDetailNavigation(tableData)
const detailNavigation = computed(() => ({
  hasPrevious: hasPreviousDetail.value,
  hasNext: hasNextDetail.value,
  loading: loading.value || detailLoading.value,
  previous: () => {
    if (!loading.value && !detailLoading.value && previousDetail.value) viewDetail(previousDetail.value)
  },
  next: () => {
    if (!loading.value && !detailLoading.value && nextDetail.value) viewDetail(nextDetail.value)
  }
}))
const invalidateDetail = () => {
  detailReady = false
  detailRequestSequence += 1
  detailLoading.value = false
}
watch(detailDialogVisible, visible => {
  if (!visible) invalidateDetail()
}, { flush: 'sync' })
onDeactivated(() => {
  detailDialogVisible.value = false
  invalidateDetail()
})
onBeforeUnmount(invalidateDetail)

const assignForm = reactive({
  assigned_to: ''
})

const completeForm = reactive({
  actualDate: '',
  reworkCost: 0,
  note: ''
})

const editForm = reactive({
  reworkInstructions: '',
  plannedDate: '',
  reworkCost: 0
})

const fetchData = async () => {
  loading.value = true
  try {
    const params = {
      page: pagination.current,
      pageSize: pagination.pageSize,
      ...searchForm
    }

    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0]
      params.endDate = dateRange.value[1]
    }

    const response = await qualityApi.reworkTasks.getList(params)
    const pageData = normalizePaginationData(response)
    tableData.value = pageData.items
    pagination.total = pageData.total

    await fetchStatistics()
  } catch (error) {
    console.error('获取返工任务列表失败:', error)
    ElMessage.error('获取返工任务列表失败')
  } finally {
    loading.value = false
  }
}

const fetchStatistics = async () => {
  try {
    const params = {}
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0]
      params.endDate = dateRange.value[1]
    }
    const response = await qualityApi.reworkTasks.getStatistics(params)
    // 后端 ResponseHandler 返回格式: { success, data, message }
    statistics.value = parseResponseData(response, {})
  } catch (error) {
    console.error('获取统计数据失败:', error)
  }
}

const resetSearch = () => {
  Object.keys(searchForm).forEach(key => {
    searchForm[key] = ''
  })
  dateRange.value = []
  pagination.current = 1
  fetchData()
}

const viewDetail = async (row) => {
  if (row?.id == null) return
  const request = ++detailRequestSequence
  detailLoading.value = true
  detailDialogVisible.value = true
  try {
    const response = await qualityApi.reworkTasks.getDetail(row.id)
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    detailData.value = { ...row, ...parseResponseData(response, {}) }
    detailReady = true
    setCurrentDetail(detailData.value)
    // 列表和详情共用当前记录状态，确保详情操作不会使用加载前的状态。
    tableData.value = tableData.value.map(item => String(item.id) === String(row.id)
      ? { ...item, ...detailData.value } : item)
  } catch (error) {
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    console.error('获取返工任务详情失败:', error)
    ElMessage.error('获取返工任务详情失败')
    if (!detailReady) detailDialogVisible.value = false
  } finally {
    if (request === detailRequestSequence) detailLoading.value = false
  }
}

const refreshAfterAction = async (id) => {
  await fetchData()
  if (detailDialogVisible.value && String(detailData.value?.id) === String(id)) {
    await viewDetail({ id })
  }
}

const assignTask = (row) => {
  currentRow.value = row
  assignForm.assigned_to = ''
  assignDialogVisible.value = true
}

const submitAssign = async () => {
  if (actionLoading.value) return
  if (!assignForm.assigned_to) {
    ElMessage.warning('请输入负责人')
    return
  }
  actionLoading.value = true
  try {
    await qualityApi.reworkTasks.assign(currentRow.value.id, assignForm)
    ElMessage.success('任务分配成功')
    assignDialogVisible.value = false
    await refreshAfterAction(currentRow.value.id)
  } catch (error) {
    console.error('任务分配失败:', error)
    ElMessage.error(getApiErrorMessage(error, '任务分配失败'))
  } finally {
    actionLoading.value = false
  }
}

const completeTask = (row) => {
  currentRow.value = row
  completeForm.actualDate = formatLocalDate(new Date())
  completeForm.reworkCost = row.reworkCost ?? null
  completeForm.note = ''
  completeDialogVisible.value = true
}

const openReinspection = async (row) => {
  try {
    const response = await qualityApi.reworkTasks.getDetail(row.id)
    const task = parseResponseData(response, {})
    let inspectionId = task.reinspectionId
    if (!inspectionId && task.inspectionId) {
      const status = parseResponseData(await qualityApi.getReworkStatusByInspectionIds([task.inspectionId]), {})
      inspectionId = status[task.inspectionId]?.reinspectionId
    }
    if (!inspectionId) { ElMessage.warning('尚未生成独立复检单，请刷新后确认'); return }
    const detail = parseResponseData(await qualityApi.getIncomingInspection(inspectionId), {})
    const page = ({ incoming: 'incoming', final: 'final', process: 'process', first_article: 'first-article' })[detail.inspectionType]
    if (!page) { ElMessage.warning('无法识别复检类型，请从检验列表打开'); return }
    router.push({ path: `/quality/${page}`, query: { inspectionId } })
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '无法打开复检')) }
}

const submitComplete = async () => {
  if (actionLoading.value) return
  actionLoading.value = true
  try {
    await qualityApi.reworkTasks.complete(currentRow.value.id, completeForm)
    ElMessage.success('返工任务完成')
    completeDialogVisible.value = false
    await refreshAfterAction(currentRow.value.id)
  } catch (error) {
    console.error('完成返工任务失败:', error)
    ElMessage.error(getApiErrorMessage(error, '完成返工任务失败'))
  } finally {
    actionLoading.value = false
  }
}

const editTask = (row) => {
  currentRow.value = row
  editForm.reworkInstructions = row.reworkInstructions
  editForm.plannedDate = row.plannedDate
  editForm.reworkCost = row.reworkCost
  editDialogVisible.value = true
}

const submitEdit = async () => {
  if (actionLoading.value) return
  actionLoading.value = true
  try {
    await qualityApi.reworkTasks.update(currentRow.value.id, editForm)
    ElMessage.success('更新成功')
    editDialogVisible.value = false
    await refreshAfterAction(currentRow.value.id)
  } catch (error) {
    console.error('更新失败:', error)
    ElMessage.error(getApiErrorMessage(error, '更新失败'))
  } finally {
    actionLoading.value = false
  }
}

import { getReworkStatusColor, getReworkStatusText } from '@/constants/systemConstants'

// 状态标签类型（统一调用配置中心）
const getStatusType = (status) => {
  return getReworkStatusColor(status)
}

// 状态标签文本（统一调用配置中心）
const getStatusLabel = (status) => {
  return ({ pending: '待分配', in_progress: '返工中', completed: '已完成', cancelled: '已取消' })[status] || getReworkStatusText(status)
}

onMounted(() => {
  fetchData()
})
const batchActions = [
  { key: 'assign', label: '分配任务', type: 'success', permission: 'quality:rework:update', canRun: row => row.status === 'pending', fields: [{ key: 'assignedTo', label: '负责人', required: true, placeholder: '请输入负责人姓名' }], execute: (row, values) => qualityApi.reworkTasks.assign(row.id, { assigned_to: values.assignedTo.trim() }) },
  { key: 'complete', label: '完成返工', type: 'warning', permission: 'quality:rework:update', canRun: row => row.status === 'in_progress',
    description: '成本留空时沿用各记录原成本；填写后该成本将应用到每条返工任务。',
    fields: [{ key: 'actualDate', label: '实际完成日期', type: 'date', required: true, value: () => formatLocalDate(new Date()) }, { key: 'reworkCost', label: '每条返工成本', type: 'number', min: 0, step: 0.01, placeholder: '留空沿用各记录原成本' }, { key: 'note', label: '备注', type: 'textarea' }],
    execute: (row, values) => qualityApi.reworkTasks.complete(row.id, { actualDate: values.actualDate, reworkCost: values.reworkCost === '' ? row.reworkCost ?? null : Number(values.reworkCost), note: values.note || '' }) }
]
</script>

<style scoped>
.rework-tasks-container {
  padding: 20px;
}

.search-card {
  margin-bottom: 20px;
}

.stats-row {
  margin-bottom: 20px;
}

.stat-card {
  cursor: pointer;
  box-shadow: var(--shadow-sm);
  transition: border-color 0.2s ease, background-color 0.2s ease;
}

.stat-card:hover {
  transform: none;
  box-shadow: var(--shadow-sm);
  background: var(--color-bg-section);
}

.stat-card.pending {
  border-left: 4px solid var(--color-warning);
}

.stat-card.in-progress {
  border-left: 4px solid var(--color-primary);
}

.stat-card.completed {
  border-left: 4px solid var(--color-success);
}

.stat-content {
  text-align: center;
}

.stat-label {
  font-size: 14px;
  color: var(--color-text-secondary);
  margin-bottom: 10px;
}

.stat-value {
  font-size: 28px;
  font-weight: bold;
  color: var(--color-text-primary);
}

.table-card {
  margin-top: 20px;
}

.pagination {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}
</style>
