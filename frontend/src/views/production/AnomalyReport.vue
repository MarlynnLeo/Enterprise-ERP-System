<template>
  <div class="module-page page-container">
    <PageHeader title="异常上报 (Andon)" subtitle="关联生产任务，记录现场异常与处理结果">
      <template #actions>
<el-button type="primary" v-permission="'production:anomaly:create'" @click="openForm()">上报异常</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard :model="filters" :loading="loading" @search="handleSearch" @reset="resetSearch">
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="filters.keyword" placeholder="搜索标题/编号/任务单" clearable @clear="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="状态">
          <el-select v-model="filters.status" placeholder="全部状态" clearable @change="handleSearch">
            <el-option label="待处理" value="open" />
            <el-option label="处理中" value="processing" />
            <el-option label="已解决" value="resolved" />
            <el-option label="已关闭" value="closed" />
          </el-select>
        </el-form-item>
        <el-form-item label="严重程度">
          <el-select v-model="filters.severity" placeholder="全部严重程度" clearable @change="handleSearch">
            <el-option label="低" value="low" />
            <el-option label="中" value="medium" />
            <el-option label="高" value="high" />
            <el-option label="紧急" value="critical" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计卡片 -->
    <el-row :gutter="12" class="mb-md">
      <el-col :span="6" v-for="(item, key) in statsConfig" :key="key">
        <el-card shadow="hover" class="stat-card">
          <div class="stat-value" :class="item.colorClass">{{ stats[key] || 0 }}</div>
          <div class="stat-label">{{ item.label }}</div>
        </el-card>
      </el-col>
    </el-row>

    <el-card class="data-card journal-card">
      <BusinessTable ref="tableRef" title="异常上报 (Andon)" :loading="loading" class="table-row-click" :data="tableData" v-loading="loading" border stripe
        :batch-actions="batchActions" :batch-refresh="refreshAnomalies" :batch-loading="saving || actionLoading"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
        <el-table-column prop="code" label="编号" width="160" />
        <el-table-column prop="title" label="标题" min-width="180" show-overflow-tooltip />
        <el-table-column prop="taskCode" label="关联任务单" min-width="160">
          <template #default="{ row }">{{ row.taskCode || '现场异常' }}</template>
        </el-table-column>
        <el-table-column prop="productName" label="产品" min-width="130" show-overflow-tooltip />
        <el-table-column prop="category" label="类别" width="100">
          <template #default="{ row }"><el-tag size="small" type="info">{{ categoryLabel[row.category] }}</el-tag></template>
        </el-table-column>
        <el-table-column prop="severity" label="严重程度" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="severityTag[row.severity]">{{ severityLabel[row.severity] }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag size="small" :type="statusTag[row.status]">{{ statusLabel[row.status] }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="reporterName" label="上报人" width="100" />
        <el-table-column prop="location" label="位置" width="100" show-overflow-tooltip />
        <el-table-column prop="createdAt" label="上报时间" width="160" />
        <template #actions="{ row }">

            <el-button type="warning" size="small" v-if="row.status === 'open'" v-permission="'production:anomaly:update'" @click="handleAssign(row)">
              <el-icon><User /></el-icon> 指派
            </el-button>
            <el-button type="success" size="small" v-if="row.status === 'processing'" v-permission="'production:anomaly:update'" @click="handleResolve(row)">
              <el-icon><Check /></el-icon> 解决
            </el-button>
            <el-button type="info" size="small" v-if="row.status === 'resolved'" v-permission="'production:anomaly:update'" @click="handleClose(row.id)">
              <el-icon><CircleClose /></el-icon> 关闭
            </el-button>
          </template>
      </BusinessTable>

      <div class="pagination-container">
        <el-pagination :page-sizes="PAGE_SIZE_OPTIONS" v-model:current-page="page" v-model:page-size="pageSize" :total="total" layout="total, sizes, prev, pager, next, jumper" @size-change="handleSearch" @current-change="fetchData" />
      </div>
    </el-card>

    <!-- 上报对话框 -->
    <AppDialog
      v-model="formVis"
      title="上报异常"
      mode="form"
      width="720px"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      :loading="taskPrefilling || saving"
    >
      <el-form :model="form" label-width="100px" :disabled="saving">
        <el-form-item label="关联任务单">
          <div class="task-field">
            <el-select v-model="form.taskId" filterable remote clearable :remote-method="searchTasks" :loading="taskLoading || taskPrefilling" :disabled="taskPrefilling" placeholder="搜索任务单号、生产计划或产品" class="w-full" @change="selectTask" @visible-change="visible => visible && searchTasks('')">
              <el-option v-if="selectedTask && !taskOptions.some(task => task.id === selectedTask.id)" :value="selectedTask.id" :label="taskOptionLabel(selectedTask)" />
              <el-option v-for="task in taskOptions" :key="task.id" :value="task.id" :label="taskOptionLabel(task)" />
              <template #footer>
                <el-button v-if="taskOptions.length < taskTotal" link type="primary" :loading="taskLoading" @click="loadMoreTasks">加载更多任务</el-button>
                <span v-else class="form-tip">{{ taskOptions.length ? '已显示全部匹配任务' : '可不关联任务，直接上报现场异常' }}</span>
              </template>
            </el-select>
            <p class="form-tip">生产异常建议关联任务；设备、安全等现场异常可不关联。</p>
          </div>
        </el-form-item>
        <el-form-item v-if="selectedTask" label="任务信息">
          <el-descriptions :column="2" border size="small" class="w-full">
            <el-descriptions-item label="生产计划">{{ selectedTask.planCode || '-' }}</el-descriptions-item>
            <el-descriptions-item label="工序">{{ selectedTask.processName || '-' }}</el-descriptions-item>
            <el-descriptions-item label="产品" :span="2">{{ [selectedTask.productCode, selectedTask.productName].filter(Boolean).join(' · ') || '-' }}</el-descriptions-item>
          </el-descriptions>
        </el-form-item>
        <el-form-item label="标题" required><el-input v-model="form.title" placeholder="简要描述异常" maxlength="200" /></el-form-item>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="类别" required>
              <el-select v-model="form.category" class="w-full">
                <el-option v-for="(label, key) in categoryLabel" :key="key" :label="label" :value="key" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="严重程度" required>
              <el-select v-model="form.severity" class="w-full">
                <el-option v-for="(label, key) in severityLabel" :key="key" :label="label" :value="key" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="位置"><el-input v-model="form.location" placeholder="发生位置/工位" maxlength="100" /></el-form-item>
        <el-form-item label="描述" required><el-input v-model="form.description" type="textarea" :rows="4" placeholder="详细描述异常情况" /></el-form-item>
        <el-form-item label="现场图片">
          <AnomalyImages ref="reportImages" :disabled="saving" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="formVis = false">取消</el-button>
        <el-button type="primary" v-permission="'production:anomaly:create'" @click="submitReport" :loading="saving" :disabled="taskPrefilling">提交</el-button>
      </template>
        </AppDialog>

    <!-- 详情/解决对话框 -->
    <AppDialog
      v-model="detailVis"
      :title="detailMode === 'resolve' ? '解决异常' : '异常详情'"
      :mode="detailMode === 'resolve' ? 'form' : 'view'"
      width="650px"
      content-width="wide"
      :loading="detailLoading"
      :detail-source="tableRef"
      :detail-record="detail || detailRow"
      :detail-loading="saving || actionLoading"
      @closed="clearDetail"
    >
      <template v-if="detail">
        <el-descriptions :column="2" border size="small">
          <el-descriptions-item label="编号">{{ detail.code }}</el-descriptions-item>
          <el-descriptions-item label="状态"><el-tag :type="statusTag[detail.status]" size="small">{{ statusLabel[detail.status] }}</el-tag></el-descriptions-item>
          <el-descriptions-item label="标题" :span="2">{{ detail.title }}</el-descriptions-item>
          <el-descriptions-item label="关联任务单">{{ detail.taskCode || '现场异常（未关联）' }}</el-descriptions-item>
          <el-descriptions-item label="生产计划">{{ detail.planCode || '-' }}</el-descriptions-item>
          <el-descriptions-item label="产品">{{ detail.productName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="工序">{{ detail.processName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="类别">{{ categoryLabel[detail.category] }}</el-descriptions-item>
          <el-descriptions-item label="严重程度"><el-tag :type="severityTag[detail.severity]" size="small">{{ severityLabel[detail.severity] }}</el-tag></el-descriptions-item>
          <el-descriptions-item label="上报人">{{ detail.reporterName }}</el-descriptions-item>
          <el-descriptions-item label="位置">{{ detail.location || '-' }}</el-descriptions-item>
          <el-descriptions-item label="描述" :span="2">{{ detail.description }}</el-descriptions-item>
          <el-descriptions-item label="现场图片" :span="2"><AnomalyImages :key="detail.id" readonly :images="detail.images || []" /></el-descriptions-item>
          <el-descriptions-item label="处理人">{{ detail.assigneeName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="解决方案" :span="2" v-if="detail.resolution">{{ detail.resolution }}</el-descriptions-item>
        </el-descriptions>
        <div v-if="detailMode === 'resolve'" class="mt-md">
          <el-input v-model="resolution" type="textarea" :rows="3" placeholder="请输入解决方案" />
        </div>
      </template>
      <template #footer v-if="detailMode === 'resolve'">
        <el-button @click="detailVis = false">取消</el-button>
        <el-button type="primary" v-permission="'production:anomaly:update'" @click="submitResolve" :loading="saving" :disabled="!detail || detailLoading">确认解决</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, onMounted, onActivated, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { useRoute } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { User, Check, CircleClose } from '@element-plus/icons-vue'
import { anomalyReportApi } from '@/api/productionAssist'
import { useAuthStore } from '@/stores/auth'
import AnomalyImages from '@/components/production/AnomalyImages.vue'

const route = useRoute()
const authStore = useAuthStore()

const loading = ref(false)
const saving = ref(false)
const actionLoading = ref(false)
const tableRef = ref(null)
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const total = ref(0)
const tableData = ref([])
const formVis = ref(false)
const detailVis = ref(false)
const detailMode = ref('view')
const detail = ref(null)
const detailRow = ref(null)
const detailLoading = ref(false)
const resolution = ref('')
const stats = ref({})

const filters = ref({ keyword: '', status: '', severity: '' })

const emptyForm = () => ({ title: '', category: 'quality', severity: 'medium', location: '', description: '', taskId: null })
const form = ref(emptyForm())
const reportImages = ref(null)
const selectedTask = ref(null)
const taskOptions = ref([])
const taskLoading = ref(false)
const taskPrefilling = ref(false)
const taskTotal = ref(0)
let taskPage = 1
let taskKeyword = ''
let taskRequest = 0
let formRequest = 0
let detailRequest = 0
let detailHasContent = false
let listRequest = 0
watch(detailVis, visible => {
  if (visible) return
  detailRequest++
  detailHasContent = false
  detailLoading.value = false
}, { flush: 'sync' })
const clearDetail = () => {
  if (detailVis.value) return
  detail.value = null
  detailRow.value = null
}
const closeCurrentDetail = id => {
  if (detailVis.value && String(detail.value?.id) === String(id)) detailVis.value = false
}
const finishAnomalyBatch = ({ successes }) => {
  if (detailVis.value && successes.some(result => String(result.row.id) === String(detail.value?.id))) detailVis.value = false
}
const batchActions = [
  {
    key: 'assign', label: '指派', type: 'warning', permission: 'production:anomaly:update',
    canRun: row => row.status === 'open', skipReason: () => '仅待处理的异常可以指派',
    fields: [{ key: 'assignedTo', label: '处理人用户ID', type: 'number', required: true, min: 1, step: 1 }],
    validate: values => Number.isSafeInteger(Number(values.assignedTo)) && Number(values.assignedTo) > 0 ? '' : '请输入有效的处理人用户ID',
    execute: (row, values) => anomalyReportApi.assign(row.id, { assigned_to: Number(values.assignedTo) }),
    onComplete: finishAnomalyBatch
  },
  {
    key: 'resolve', label: '解决', type: 'success', permission: 'production:anomaly:update',
    canRun: row => row.status === 'processing', skipReason: () => '仅处理中的异常可以解决',
    fields: [{ key: 'resolution', label: '解决方案', type: 'textarea', required: true }],
    execute: (row, values) => anomalyReportApi.resolve(row.id, { resolution: values.resolution.trim() }),
    onComplete: finishAnomalyBatch
  },
  {
    key: 'close', label: '关闭', type: 'info', permission: 'production:anomaly:update',
    canRun: row => row.status === 'resolved', skipReason: () => '仅已解决的异常可以关闭',
    execute: row => anomalyReportApi.close(row.id),
    onComplete: finishAnomalyBatch
  }
]
const taskOptionLabel = task => [task.code, task.productName, task.planCode].filter(Boolean).join(' · ')
const selectTask = id => {
  selectedTask.value = taskOptions.value.find(task => task.id === id) || null
  if (!id) form.value.taskId = null
}
const loadTasks = async (append = false) => {
  const request = ++taskRequest
  const nextPage = append ? taskPage + 1 : 1
  taskLoading.value = true
  try {
    const response = await anomalyReportApi.getTaskOptions({ keyword: taskKeyword, page: nextPage, pageSize: 20 })
    if (request !== taskRequest) return
    const data = response.data || response
    taskOptions.value = append ? [...taskOptions.value, ...(data.list || [])] : data.list || []
    taskTotal.value = data.total || 0
    taskPage = nextPage
  } catch (error) {
    if (request === taskRequest) ElMessage.error(getApiErrorMessage(error, '加载任务失败，请重新搜索'))
  } finally { if (request === taskRequest) taskLoading.value = false }
}
const searchTasks = keyword => { taskKeyword = keyword; return loadTasks() }
const loadMoreTasks = () => { if (!taskLoading.value) return loadTasks(true) }

const categoryLabel = { quality: '质量', equipment: '设备', material: '物料', safety: '安全', process: '工艺', other: '其他' }
const severityLabel = { low: '低', medium: '中', high: '高', critical: '紧急' }
const severityTag = { low: 'info', medium: 'warning', high: 'danger', critical: 'danger' }
const statusLabel = { open: '待处理', processing: '处理中', resolved: '已解决', closed: '已关闭' }
const statusTag = { open: 'danger', processing: 'warning', resolved: 'success', closed: 'info' }
const statsConfig = {
  open: { label: '待处理', colorClass: 'text-warning' },
  processing: { label: '处理中', colorClass: 'text-primary' },
  resolved: { label: '已解决', colorClass: 'text-success' },
  closed: { label: '已关闭', colorClass: 'text-muted' },
}

const fetchData = async () => {
  const request = ++listRequest
  loading.value = true
  try {
    const res = await anomalyReportApi.getList({ page: page.value, pageSize: pageSize.value, ...filters.value })
    if (request !== listRequest) return
    const data = res.data || res
    tableData.value = data.list || []
    total.value = data.total || 0
  } catch { if (request === listRequest) ElMessage.error('加载失败') }
  finally { if (request === listRequest) loading.value = false }
}

const handleSearch = () => {
  page.value = 1
  return fetchData()
}

const resetSearch = () => {
  filters.value = { keyword: '', status: '', severity: '' }
  return handleSearch()
}

const fetchStats = async () => {
  try {
    const res = await anomalyReportApi.getStats()
    stats.value = res.data || res || {}
  } catch { /* silent */ }
}

const refreshAnomalies = () => Promise.all([fetchData(), fetchStats()])

const openForm = async (taskId = null) => {
  if (saving.value) return
  const request = ++formRequest
  taskRequest++
  taskLoading.value = false
  reportImages.value?.clearImages()
  form.value = emptyForm()
  selectedTask.value = null
  taskOptions.value = []
  taskTotal.value = 0
  formVis.value = true
  taskPrefilling.value = Boolean(taskId)
  if (!taskId) return
  try {
    const response = await anomalyReportApi.getTaskOptions({ taskId })
    if (request !== formRequest || !formVis.value) return
    const task = (response.data || response).list?.find(item => String(item.id) === String(taskId))
    if (!task) throw new Error('该生产任务不存在或无权访问，请重新选择')
    taskOptions.value = [task]
    selectedTask.value = task
    form.value.taskId = task.id
  } catch (error) {
    if (request === formRequest) ElMessage.warning(getApiErrorMessage(error, '加载关联任务失败，请重新选择'))
  } finally { if (request === formRequest) taskPrefilling.value = false }
}

const submitReport = async () => {
  if (saving.value || taskPrefilling.value) return
  if (!form.value.title?.trim()) return ElMessage.warning('请填写标题')
  if (!form.value.description?.trim()) return ElMessage.warning('请填写描述')
  saving.value = true
  try {
    const images = await reportImages.value.uploadPending()
    await anomalyReportApi.create({ ...form.value, title: form.value.title.trim(), description: form.value.description.trim(), images })
    ElMessage.success('上报成功')
    formVis.value = false
    fetchData()
    fetchStats()
  } catch (err) { ElMessage.error(getApiErrorMessage(err, '上报失败')) }
  finally { saving.value = false }
}

const viewDetail = async (row, mode = 'view') => {
  if (saving.value || actionLoading.value) return
  const request = ++detailRequest
  detailVis.value = true
  detailLoading.value = true
  try {
    const response = await anomalyReportApi.getById(row.id)
    if (request !== detailRequest || !detailVis.value) return
    detail.value = response.data || response
    detailRow.value = row
    detailMode.value = mode
    detailHasContent = true
    resolution.value = ''
  } catch (error) {
    if (request === detailRequest) {
      if (!detailHasContent) detailVis.value = false
      ElMessage.error(getApiErrorMessage(error, '加载异常详情失败'))
    }
  } finally { if (request === detailRequest) detailLoading.value = false }
}

const handleAssign = async (row) => {
  if (actionLoading.value || saving.value) return
  actionLoading.value = true
  try {
    const { value } = await ElMessageBox.prompt('请输入处理人用户ID', '指派处理', { inputPattern: /^\d+$/, inputErrorMessage: '请输入数字ID' })
    await anomalyReportApi.assign(row.id, { assigned_to: Number(value) })
    ElMessage.success('指派成功')
    closeCurrentDetail(row.id)
    await fetchData()
    fetchStats()
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '指派失败')) }
  finally { actionLoading.value = false }
}

const handleResolve = row => viewDetail(row, 'resolve')

const submitResolve = async () => {
  if (saving.value || !detail.value || detailLoading.value) return
  if (!resolution.value?.trim()) return ElMessage.warning('请输入解决方案')
  saving.value = true
  try {
    await anomalyReportApi.resolve(detail.value.id, { resolution: resolution.value })
    ElMessage.success('已解决')
    detailVis.value = false
    fetchData()
    fetchStats()
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '操作失败')) }
  finally { saving.value = false }
}

const handleClose = async (id) => {
  if (actionLoading.value || saving.value) return
  actionLoading.value = true
  try {
    await anomalyReportApi.close(id)
    ElMessage.success('已关闭')
    closeCurrentDetail(id)
    await fetchData()
    fetchStats()
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '操作失败')) }
  finally { actionLoading.value = false }
}

onMounted(() => { fetchData(); fetchStats() })
onActivated(() => { fetchData(); fetchStats() })
watch(() => route.query.taskId, taskId => {
  if (taskId && authStore.hasPermission('production:anomaly:create')) openForm(taskId)
}, { immediate: true })
onDeactivated(() => { detailVis.value = false; detailRequest++ })
onBeforeUnmount(() => { taskRequest++; formRequest++; detailRequest++; listRequest++ })
</script>

<style scoped>
.stat-value { font-size: 28px; font-weight: 700; }
.stat-label { font-size: 13px; color: var(--color-text-secondary, var(--color-text-secondary)); margin-top: 4px; }
.task-field { width: 100%; }
.form-tip { margin: 6px 0 0; color: var(--el-text-color-secondary); font-size: 12px; line-height: 1.5; }
</style>
