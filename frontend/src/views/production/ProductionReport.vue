<!--
/**
 * ProductionReport.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page production-report-container">
    <PageHeader title="生产报工" subtitle="管理生产报工记录">
      <template #actions>
        <el-button
          v-if="canCreate"
          type="primary"
          :icon="Plus"
          :disabled="submitting || deleting"
          @click="showReportModal"
        >
          新增报工
        </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item v-if="activeTab === 'detail'" label="关键字">
          <el-input v-model="searchForm.keyword" placeholder="报工单、任务、产品或操作工" clearable />
        </el-form-item>
        <el-form-item label="物料名称">
          <el-select  v-model="searchForm.taskId" placeholder="选择生产任务" clearable>
            <el-option
              v-for="task in taskList"
              :key="task.id"
              :label="`${task.code} - ${task.productName}`"
              :value="task.id"
            />
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item v-if="activeTab === 'detail'" label="操作工">
          <el-input v-model="searchForm.operator" placeholder="操作工姓名" clearable />
        </el-form-item>
        <el-form-item label="时间范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            @change="handleDateRangeChange"
          />
        </el-form-item>
      </template>
      <template #actions>
          <el-button type="warning" @click="handleExport">
            <el-icon><Download /></el-icon> 导 出
          </el-button>
      </template>
    </FinanceQueryCard>
    <el-alert v-if="listError" :title="listError" type="error" :closable="false" />
    <el-button v-if="listError" :loading="loading" @click="fetchData">重新加载报工</el-button>
    <el-alert v-if="statisticsError" :title="statisticsError" type="warning" :closable="false" />
    <el-alert v-if="reportStats.conflictTasks" :title="`${reportStats.conflictTasks} 个任务混用了任务报工与工序报工，产出统计暂不包含这些任务，请核对报工归属`" type="warning" :closable="false" />

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ reportStats.total || 0 }}</div>
        <div class="stat-label">报工记录数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ reportStats.completed || 0 }}</div>
        <div class="stat-label">涉及任务数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ reportStats.inProgress || 0 }}</div>
        <div class="stat-label">完成总数量</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ reportStats.qualifiedRate || '0%' }}</div>
        <div class="stat-label">合格率</div>
      </el-card>
    </div>

    <!-- 表格区域 -->
    <el-card class="data-card journal-card">
      <el-tabs v-model="activeTab" class="report-tabs" @tab-click="handleTabChange">
        <el-tab-pane label="生产汇总" name="summary">
          <el-table
            :data="summaryData"
            border
            class="w-full journal-table"
            v-loading="loading"
            stripe
          >
            <el-table-column type="selection" width="45" fixed="left" />
            <template #empty>
              <EmptyState description="暂无报工数据，请先进行生产报工" />
            </template>

            <el-table-column prop="productName" label="产品名称" min-width="180" />
            <el-table-column prop="plannedQuantity" label="计划数量" width="100" />
            <el-table-column prop="actualQuantity" label="完成数量" width="100" />
            <el-table-column prop="completionRate" label="完成率" width="100">
              <template #default="scope">
                {{ typeof scope.row.completionRate === 'number' ?
                  (scope.row.completionRate * 100).toFixed(2) + '%' :
                  scope.row.completionRate }}
              </template>
            </el-table-column>
            <el-table-column prop="qualifiedQuantity" label="合格数量" width="100" />
            <el-table-column prop="unqualifiedQuantity" label="不合格数量" width="100" />
            <el-table-column prop="qualificationRate" label="合格率" width="100" />
          </el-table>
        </el-tab-pane>

        <el-tab-pane label="生产明细" name="detail">
          <BusinessTable title="生产报工管理" :loading="loading"
            ref="reportDetailTableRef"
            :data="detailData"
            :batch-actions="batchActions"
            :batch-refresh="fetchDetailData"
            :batch-loading="submitting || deleting"
            border
            class="table-row-click w-full"
            v-loading="loading"
            stripe

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewReportDetail(row))">
            <template #empty>
              <EmptyState description="暂无报工数据，请先进行生产报工" />
            </template>

            <el-table-column prop="taskCode" label="任务编号" min-width="150" />
            <el-table-column prop="productName" label="产品名称" min-width="180" />
            <el-table-column prop="processName" label="工序名称" min-width="150" />
            <el-table-column prop="reportDate" label="报工日期" width="120" />
            <el-table-column prop="completedQuantity" label="完成数量" width="100" />
            <el-table-column prop="qualifiedQuantity" label="合格数量" width="100" />
            <el-table-column label="合格率" width="100">
              <template #default="scope">
                {{ calculateQualifiedRate(scope.row.qualifiedQuantity, scope.row.completedQuantity) }}
              </template>
            </el-table-column>
            <el-table-column prop="reporter" label="报工人" width="120" />
            <template #actions="scope">

                <el-button
                  v-if="canUpdate"
                  size="small"
                  type="warning"
                  :disabled="submitting || deleting"
                  @click="handleEditReport(scope.row)"
                >
                  编辑
                </el-button>
                <el-button
                  v-if="canDelete"
                  size="small"
                  type="danger"
                  :disabled="submitting || deleting"
                  @click="handleDeleteReport(scope.row)"
                >
                  删除
                </el-button>
              </template>
          </BusinessTable>

          <!-- 分页 -->
          <div class="pagination-container">
            <el-pagination
              @size-change="handleSizeChange"
              @current-change="handleCurrentChange"
              :current-page="currentPage"
              :page-sizes="PAGE_SIZE_OPTIONS"
              :page-size="pageSize"
              :small="false"
              :disabled="false"
              :background="true"
              layout="total, sizes, prev, pager, next, jumper"
              :total="Math.max(total, 0)"
            >
            </el-pagination>
          </div>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 报工详情弹窗 -->
    <AppDialog
      v-model="detailVisible"
      title="报工详情"
      mode="view"
      content-width="wide"
      :detail-navigation="reportDetailNavigation"
      :detail-source="reportDetailTableRef"
      :detail-record="reportDetail"
      :detail-loading="loading"
    >
      <el-descriptions :column="2" border size="medium">
        <el-descriptions-item label="任务编号" label-align="right" width="120px">{{ reportDetail.taskCode }}</el-descriptions-item>
        <el-descriptions-item label="产品名称" label-align="right" width="120px">{{ reportDetail.productName }}</el-descriptions-item>
        <el-descriptions-item label="工序名称" label-align="right">{{ reportDetail.processName }}</el-descriptions-item>
        <el-descriptions-item label="报工日期" label-align="right">{{ reportDetail.reportDate }}</el-descriptions-item>
        <el-descriptions-item label="计划数量" label-align="right">{{ reportDetail.plannedQuantity }}</el-descriptions-item>
        <el-descriptions-item label="完成数量" label-align="right">{{ reportDetail.completedQuantity }}</el-descriptions-item>
        <el-descriptions-item label="合格数量" label-align="right">{{ reportDetail.qualifiedQuantity }}</el-descriptions-item>
        <el-descriptions-item label="不合格数量" label-align="right">{{ reportDetail.unqualifiedQuantity }}</el-descriptions-item>
        <el-descriptions-item label="合格率" label-align="right">
          {{ calculateQualifiedRate(reportDetail.qualifiedQuantity, reportDetail.completedQuantity) }}
        </el-descriptions-item>
        <el-descriptions-item label="工时" label-align="right">{{ reportDetail.workHours }}小时</el-descriptions-item>
        <el-descriptions-item label="报工人" label-align="right">{{ reportDetail.reporter }}</el-descriptions-item>
      </el-descriptions>

      <el-divider>备注信息</el-divider>
      <div class="remarks-content">
        <div style="white-space: pre-line;">{{ reportDetail.remarks || '无' }}</div>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="detailVisible = false">关闭</el-button>
          <el-button v-permission="'production:reports:view'" type="primary" @click="printReport" v-if="reportDetail.id">打印报工单</el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 新增/编辑报工弹窗 -->
    <AppDialog
      v-model="reportModalVisible"
      :title="formData.id ? '编辑生产报工' : '新增生产报工'"
      mode="form"
      width="700px"
      :loading="formSourceLoading || submitting"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
    >
      <el-alert v-if="formSourceError" :title="formSourceError" type="error" :closable="false" />
      <el-button v-if="formSourceError" :loading="formSourceLoading" :disabled="submitting" @click="retryFormSource">重新加载报工额度</el-button>
      <el-form
        ref="formRef"
        :model="formData"
        :rules="rules"
        :disabled="submitting"
        label-width="100px"
        label-position="right"
        class="report-form"
        @keydown="reportFormKeydown"
      >
        <el-divider content-position="left">基本信息</el-divider>
        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="生产任务" prop="taskId">
              <el-select
                v-model="formData.taskId"
                placeholder="选择生产任务"
                class="w-full"
                filterable
                :disabled="Boolean(formData.id)"
                @change="handleTaskFormChange"
              >
                <el-option
                  v-for="task in taskList"
                  :key="task.id"
                  :label="`${task.code} - ${task.productName}`"
                  :value="task.id"
                >
                  <div style="display: flex; justify-content: space-between; align-items: center; width: 100%">
                    <span class="font-weight-700">{{ task.code }}</span>
                    <span class="text-muted text-md">{{ task.productName }}</span>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <!-- 任务报工统计信息 -->
        <el-row :gutter="20" v-if="formData.taskId && !formData.id">
          <el-col :span="24">
            <el-alert type="info" :closable="false" class="task-stats-alert">
              <template #title>
                <div class="task-stats-info">
                  <span>计划数量: <b>{{ taskReportStats.planQuantity }}</b></span>
                  <el-divider direction="vertical" />
                  <span>{{ formData.processId ? '本工序已报工' : '最终产品已报工' }}: <b>{{ taskReportStats.reportedQuantity }}</b></span>
                  <el-divider direction="vertical" />
                  <span>剩余: <b class="text-warning">{{ taskReportStats.remainingQuantity }}</b></span>
                  <el-divider direction="vertical" />
                  <span>完成率: <b>{{ taskReportStats.completionRate }}</b></span>
                  <el-divider direction="vertical" />
                  <span>合格率: <b>{{ taskReportStats.qualificationRate }}</b></span>
                </div>
              </template>
            </el-alert>
          </el-col>
        </el-row>

        <!-- 工序选择（如果有工序） -->
        <el-row :gutter="20" v-if="processList.length > 0">
          <el-col :span="24">
            <el-form-item label="生产工序">
              <el-select
                v-model="formData.processId"
                placeholder="工序报工请选择工序；任务报工留空，两种方式不能混用"
                class="w-full"
                clearable
                :disabled="Boolean(formData.id) || formSourceLoading"
                @change="handleProcessChange"
              >
                <el-option
                  v-for="process in processList"
                  :key="process.id"
                  :label="`${process.sequence}. ${process.processName}`"
                  :value="process.id"
                >
                  <div class="flex-between">
                    <span>{{ process.sequence }}. {{ process.processName }}</span>
                    <el-tag size="small" :type="process.status === 'completed' ? 'success' : (process.status === 'in_progress' ? 'warning' : 'info')">
                      {{ process.status === 'completed' ? '已完成' : (process.status === 'in_progress' ? '进行中' : '待开始') }}
                    </el-tag>
                  </div>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="报工日期" prop="reportDate">
              <el-date-picker
                v-model="formData.reportDate"
                type="date"
                placeholder="选择报工日期"
                class="w-full"
                format="YYYY-MM-DD"
                value-format="YYYY-MM-DD"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="报工人" prop="reporter">
              <el-input v-model="formData.reporter" placeholder="当前登录用户" disabled />
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="left">数量信息</el-divider>

        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="计划数量" prop="plannedQuantity">
              <el-input v-model="formData.plannedQuantity" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="完成数量" prop="completedQuantity">
              <el-input
                v-model="formData.completedQuantity"
                inputmode="decimal"
                placeholder="请输入完成数量"
                class="w-full"
                @input="handleQuantityChange"
              />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="合格数量" prop="qualifiedQuantity">
              <el-input
                v-model="formData.qualifiedQuantity"
                inputmode="decimal"
                placeholder="请输入合格数量"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="不合格数量" prop="unqualifiedQuantity">
              <el-input v-model="unqualifiedQuantity" disabled />
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="left">其他信息</el-divider>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="工时(小时)" prop="workHours">
              <el-input
                v-model="formData.workHours"
                inputmode="decimal"
                placeholder="请输入工时"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="24">
            <el-form-item label="备注" prop="remarks">
              <el-input
                v-model="formData.remarks"
                type="textarea"
                placeholder="请输入备注信息"
                :rows="4"
              />
            </el-form-item>
          </el-col>
        </el-row>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="submitting" @click="reportModalVisible = false">取 消</el-button>
          <el-button type="primary" :loading="submitting" :disabled="formSourceLoading || !formSourceReady" @click="handleReportSubmit">提 交</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useAiBusinessHandoff } from '@/utils/aiBusinessHandoff'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, onMounted, onBeforeUnmount, computed, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Download, Plus } from '@element-plus/icons-vue'
import dayjs from 'dayjs'
import { parseListData, parseResponseData } from '@/utils/responseParser'
import { productionApi } from '@/api/production'
import { useAuthStore } from '@/stores/auth'
import { useFormKeyboardNav } from '@/composables/useFormKeyboardNav'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import printService from '@/services/printService'

// 权限store
const authStore = useAuthStore()

// ✅ 键盘导航：Enter 跳转下一字段，最后一个字段 Enter 提交
const { onFormKeydown: reportFormKeydown } = useFormKeyboardNav(() => handleReportSubmit())

const canCreate = computed(() => authStore.hasPermission('production:reports:create'));
const canUpdate = computed(() => authStore.hasPermission('production:reports:update'));
const canDelete = computed(() => authStore.hasPermission('production:reports:delete'));
const batchActions = [{
  key: 'delete', label: '删除', type: 'danger', permission: 'production:reports:delete',
  execute: row => productionApi.deleteProductionReport(row.id),
  onComplete: ({ successes }) => {
    if (detailVisible.value && successes.some(result => String(result.row.id) === String(reportDetail.value.id))) detailVisible.value = false
  }
}]
// 数据定义
const loading = ref(false)
const listError = ref('')
const statisticsError = ref('')
let listRequestSequence = 0
const submitting = ref(false)
const deleting = ref(false)
const formSourceLoading = ref(false)
const formSourceReady = ref(false)
const formSourceError = ref('')
let formRequestSequence = 0
const editingRecord = ref(null)
const originalCompletedQuantity = ref(0)
const activeTab = ref('summary')
const searchForm = ref({
  dateRange: [dayjs().subtract(30, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')],
  taskId: undefined, keyword: '', operator: ''
})

// 表格数据
const summaryData = ref([])
const detailData = ref([])
const taskList = ref([])
const processList = ref([])  // 工序列表

// 分页
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(10))
useAiBusinessHandoff((query, reload) => {
  searchForm.value = { dateRange: query.dateRange, taskId: query.taskId || undefined, keyword: query.keyword, operator: query.operator }
  currentPage.value = query.page
  if (query.pageSize) pageSize.value = query.pageSize
  if (query.active) activeTab.value = 'detail'
  if (reload) void fetchData()
})
const total = ref(0)

// 统计数据
const reportStats = ref({
  total: 0,
  completed: 0,
  inProgress: 0,
  qualifiedRate: '0%'
})

// 任务报工统计信息
const taskReportStats = ref({
  planQuantity: 0,
  reportedQuantity: 0,
  remainingQuantity: 0,
  qualifiedQuantity: 0,
  defectiveQuantity: 0,
  reportCount: 0,
  completionRate: '0%',
  qualificationRate: '0%'
})

// 表单相关
const formRef = ref()
const formData = ref({
  taskId: undefined,
  processId: undefined,  // 新增工序ID
  processName: '',       // 工序名称
  reportDate: dayjs().format('YYYY-MM-DD'),
  plannedQuantity: 0,
  completedQuantity: 0,
  qualifiedQuantity: 0,
  workHours: 8,
  reporter: '',
  remarks: ''
})

// 不合格数量计算属性
const unqualifiedQuantity = computed(() => {
  const completedQuantity = Number(formData.value.completedQuantity)
  const qualifiedQuantity = Number(formData.value.qualifiedQuantity)
  if (!Number.isFinite(completedQuantity) || !Number.isFinite(qualifiedQuantity)) return 0
  return completedQuantity - qualifiedQuantity
})

// 详情弹窗
const detailVisible = ref(false)
const reportDetail = ref({})
const reportDetailTableRef = ref(null)

// 详情弹窗复用当前明细列表页的记录顺序和列表操作权限/状态判断。
const {
  previousItem: previousReport,
  nextItem: nextReport,
  hasPrevious: hasPreviousReport,
  hasNext: hasNextReport,
  setCurrentItem: setCurrentReport
} = useListDetailNavigation(detailData)

const viewPreviousReport = () => {
  if (!loading.value && previousReport.value) viewReportDetail(previousReport.value)
}

const viewNextReport = () => {
  if (!loading.value && nextReport.value) viewReportDetail(nextReport.value)
}

const reportDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousReport.value,
  hasNext: hasNextReport.value,
  loading: loading.value,
  previous: viewPreviousReport,
  next: viewNextReport
}))

// 新增报工弹窗
const reportModalVisible = ref(false)
watch(reportModalVisible, visible => {
  if (!visible) {
    formRequestSequence += 1
    formSourceLoading.value = false
    formSourceReady.value = false
  }
}, { flush: 'sync' })
onBeforeUnmount(() => { formRequestSequence += 1; listRequestSequence += 1 })

// 表单验证规则
const validateNonNegativeNumber = (_rule, value, callback) => {
  if (value === '' || value === null || value === undefined) {
    callback(new Error('请输入数量'))
    return
  }

  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) {
    callback(new Error('请输入大于或等于 0 的数字'))
    return
  }

  callback()
}

const rules = {
  taskId: [{ required: true, message: '请选择生产任务', trigger: 'change' }],
  reportDate: [{ required: true, message: '请选择报工日期', trigger: 'change' }],
  completedQuantity: [{ validator: validateNonNegativeNumber, trigger: 'blur' }],
  qualifiedQuantity: [{ validator: validateNonNegativeNumber, trigger: 'blur' }],
  workHours: [{ validator: validateNonNegativeNumber, trigger: 'blur' }],
  reporter: [{ required: true, message: '请输入报工人', trigger: 'blur' }]
}

// 获取任务列表
const fetchTaskList = async () => {
  try {
    // 报工只允许选择生产中的任务；分页拉取避免超过默认10条被截断
    const allTasks = []
    let current = 1
    let totalCount = Infinity
    while (allTasks.length < totalCount && current <= 20) {
      const response = await productionApi.getProductionTasks(
        { status: 'in_progress', page: current, pageSize: 100 },
        { headers: { 'X-Data-Year': 'all' } }
      )
      const list = parseListData(response, { enableLog: false })
      const meta = parseResponseData(response, {})
      totalCount = Number(meta?.total) || list.length
      allTasks.push(...list)
      if (list.length < 100) break
      current += 1
    }
    taskList.value = allTasks
  } catch (error) {
    console.error('获取生产任务列表失败:', error)
    ElMessage.error('获取生产任务列表失败')
  }
}

// 获取汇总数据
const fetchSummaryData = async () => {
  const request = ++listRequestSequence
  loading.value = true
  listError.value = ''
  try {
    const [startDate, endDate] = searchForm.value.dateRange || []
    const params = {
      startDate,
      endDate,
      taskId: searchForm.value.taskId
    }

    const response = await productionApi.getProductionReportSummary(params)
    if (request !== listRequestSequence) return
    const rawData = parseListData(response, { enableLog: false })

    // 处理汇总数据，添加计算字段
    summaryData.value = rawData.map(item => {
      const totalQuantity = Number(item.totalQuantity) || 0
      const totalQualified = Number(item.totalQualified) || 0
      const totalDefective = Number(item.totalDefective) || 0
      const plannedQuantity = Number(item.plannedQuantity) || 0
      const conflict = Number(item.reportingConflict) > 0

      return {
        taskCode: item.taskCode,
        productName: item.productName,
        plannedQuantity,
        actualQuantity: conflict ? '待核对' : totalQuantity,
        completedQuantity: totalQuantity,
        qualifiedQuantity: conflict ? '待核对' : totalQualified,
        unqualifiedQuantity: conflict ? '待核对' : totalDefective,
        completionRate: conflict ? '待核对' : plannedQuantity > 0 ? totalQuantity / plannedQuantity : 0,
        qualificationRate: conflict ? '待核对' : totalQuantity > 0 ? ((totalQualified / totalQuantity) * 100).toFixed(2) + '%' : '0%'
      }
    })

    // 计算统计数据
    await calculateReportStats(request, params)
  } catch (error) {
    if (request !== listRequestSequence) return
    console.error('获取生产汇总数据失败:', error)
    listError.value = getApiErrorMessage(error, '获取生产汇总失败，请重新加载')
    summaryData.value = []
    reportStats.value = {
      total: 0,
      completed: 0,
      inProgress: 0,
      qualifiedRate: '0%'
    }
  }
  if (request === listRequestSequence) loading.value = false
}

// 获取明细数据
const fetchDetailData = async () => {
  const request = ++listRequestSequence
  loading.value = true
  listError.value = ''
  try {
    const [startDate, endDate] = searchForm.value.dateRange || []
    const params = {
      startDate,
      endDate,
      taskId: searchForm.value.taskId,
      page: currentPage.value,
      pageSize: pageSize.value,
      keyword: searchForm.value.keyword || undefined,
      operator: searchForm.value.operator || undefined
    }

    const response = await productionApi.getProductionReportDetail(params)
    if (request !== listRequestSequence) return
    const responseData = parseResponseData(response, {})
    const rawItems = parseListData(response, { enableLog: false })
    detailData.value = rawItems.map(item => ({
      id: item.id,
      taskId: item.taskId,
      processId: item.processId,
      task_id: item.taskId,
      process_id: item.processId,
      taskCode: item.taskCode,
      productName: item.productName,
      processName: item.processName || '-',
      reportDate: dayjs(item.reportTime).format('YYYY-MM-DD'),
      plannedQuantity: item.plannedQuantity || item.reportQuantity || 0,
      completedQuantity: item.completedQuantity || 0,
      qualifiedQuantity: item.qualifiedQuantity || 0,
      unqualifiedQuantity: item.unqualifiedQuantity || item.defectiveQuantity || 0,
      workHours: item.workHours || 0,
      reporter: item.operatorName || '-',
      remarks: item.remarks || '',
      report_time: item.reportTime,
      operator_name: item.operatorName,
      report_quantity: item.reportQuantity,
      qualified_quantity: item.qualifiedQuantity,
      work_hours: item.workHours
    }))
    total.value = Number(responseData.total) || rawItems.length

    await calculateReportStats(request, params)
  } catch (error) {
    if (request !== listRequestSequence) return
    console.error('获取报工明细失败:', error)
    detailData.value = []
    total.value = 0
    listError.value = getApiErrorMessage(error, '获取报工明细失败，请重新加载')
    reportStats.value = {
      total: 0,
      completed: 0,
      inProgress: 0,
      qualifiedRate: '0%'
    }
  }
  if (request === listRequestSequence) loading.value = false
}

// 计算报工统计数据（使用后端API）
const calculateReportStats = async (request, params) => {
  statisticsError.value = ''
  try {
    const response = await productionApi.getProductionReportStatistics(params)
    if (request !== listRequestSequence) return
    const stats = parseResponseData(response, {})

    reportStats.value = {
      total: stats.total || 0,
      completed: stats.taskCount || 0,
      inProgress: stats.totalCompleted || 0,  // 显示完成数量
      qualifiedRate: stats.qualifiedRate || '0%',
      conflictTasks: Number(stats.conflictTasks) || 0
    }
  } catch (error) {
    if (request !== listRequestSequence) return
    console.error('获取统计数据失败:', error)
    statisticsError.value = getApiErrorMessage(error, '报工统计加载失败，请重新查询')
    reportStats.value = {
      total: 0,
      completed: 0,
      inProgress: 0,
      qualifiedRate: '0%'
    }
  }
}

// 计算合格率
const calculateQualifiedRate = (qualified, total) => {
  if (!total || total === 0) return '0%'
  return ((qualified / total) * 100).toFixed(2) + '%'
}

// 导出报表
const handleExport = async () => {
  if (!searchForm.value.dateRange || searchForm.value.dateRange.length !== 2) {
    ElMessage.warning('请选择日期范围')
    return
  }

  try {
    const [startDate, endDate] = searchForm.value.dateRange
    const params = {
      startDate,
      endDate,
      taskId: searchForm.value.taskId || undefined,
      operator: searchForm.value.operator || undefined,
      keyword: searchForm.value.keyword || undefined
    }

    const response = await productionApi.exportProductionReports(params)

    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    })
    const url = window.URL.createObjectURL(blob)
    try {
      const link = document.createElement('a')
      link.href = url
      link.download = `生产报工_${params.startDate}_${params.endDate}.xlsx`
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    } finally {
      window.URL.revokeObjectURL(url)
    }

    ElMessage.success('导出报表成功')
  } catch (error) {
    console.error('导出报表失败:', error)
    ElMessage.error('导出报表失败')
  }
}

// 查看报工详情
const viewReportDetail = (record) => {
  setCurrentReport(record)
  reportDetail.value = record
  detailVisible.value = true
}

watch(detailData, rows => {
  if (!detailVisible.value) return
  const current = rows.find(row => String(row.id) === String(reportDetail.value.id))
  if (current) viewReportDetail(current)
})

// 编辑报工
const handleEditReport = async (record) => {
  if (submitting.value || deleting.value || !canUpdate.value) return
  const request = ++formRequestSequence
  const taskId = record.taskId ?? record.task_id
  const taskExists = taskList.value.some(task => String(task.id) === String(taskId))

  // 历史报工对应的任务可能已完成，不在“生产中”任务列表内；补入只读回显项，
  // 避免 el-select 找不到选项时直接显示数据库 ID。
  if (!taskExists && taskId != null) {
    taskList.value.unshift({
      id: taskId,
      code: record.taskCode || '未命名任务',
      productName: record.productName || ''
    })
  }

  // 填充表单数据
  formData.value = {
    id: record.id,
    taskId,
    processId: record.processId ?? record.process_id,
    processName: record.processName || '',
    reportDate: dayjs(record.reportTime || record.reportDate).format('YYYY-MM-DD'),
    plannedQuantity: record.reportQuantity ?? record.plannedQuantity ?? 0,
    completedQuantity: record.completedQuantity ?? record.completed_quantity ?? 0,
    qualifiedQuantity: record.qualifiedQuantity ?? record.qualified_quantity ?? 0,
    workHours: record.workHours ?? record.work_hours ?? 8,
    reporter: record.operatorName || record.reporter || '',
    remarks: record.remarks || ''
  }
  editingRecord.value = { ...record }
  originalCompletedQuantity.value = Number(formData.value.completedQuantity) || 0
  processList.value = []
  formSourceReady.value = false
  formSourceLoading.value = true
  formSourceError.value = ''
  reportModalVisible.value = true
  try {
    const [response, statsResponse] = await Promise.all([
      productionApi.getTaskProcesses(taskId),
      productionApi.getTaskReportStats(taskId, { processId: formData.value.processId ?? '' })
    ])
    if (request !== formRequestSequence || !reportModalVisible.value) return
    processList.value = parseResponseData(response, [])
    const stats = checkedStats(statsResponse)
    taskReportStats.value = stats
    formData.value.plannedQuantity = stats.planQuantity
    formSourceReady.value = true
  } catch (error) {
    if (request !== formRequestSequence || !reportModalVisible.value) return
    processList.value = []
    formSourceError.value = getApiErrorMessage(error, '获取报工额度失败，请重新加载')
    ElMessage.error(getApiErrorMessage(error, '获取报工工序失败'))
  } finally {
    if (request === formRequestSequence) formSourceLoading.value = false
  }
}

// 删除报工
const handleDeleteReport = async (record) => {
  if (deleting.value || submitting.value || !canDelete.value) return
  deleting.value = true
  const id = record.id
  try {
    await ElMessageBox.confirm('确认删除此报工记录吗？删除后无法恢复。', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })

    if (!canDelete.value) return
    await productionApi.deleteProductionReport(id)
    ElMessage.success('删除成功')
    if (detailVisible.value && String(reportDetail.value.id) === String(record.id)) detailVisible.value = false

    // 刷新数据
    await fetchData()
  } catch (error) {
    if (!['cancel', 'close'].includes(error)) {
      console.error('删除报工记录失败:', error)
      ElMessage.error('删除失败: ' + (getApiErrorMessage(error, '未知错误')))
    }
  } finally {
    deleting.value = false
  }
}

// 显示新增报工弹窗
const showReportModal = () => {
  if (submitting.value || deleting.value || !canCreate.value) return
  formRequestSequence += 1
  formSourceReady.value = false
  formSourceLoading.value = false
  formSourceError.value = ''
  processList.value = []
  editingRecord.value = null
  originalCompletedQuantity.value = 0
  // 报工人默认填充当前登录用户
  const currentUser = authStore.user
  formData.value = {
    taskId: undefined,
    processId: undefined,
    processName: '',
    reportDate: dayjs().format('YYYY-MM-DD'),
    plannedQuantity: 0,
    completedQuantity: 0,
    qualifiedQuantity: 0,
    workHours: 8,
    reporter: currentUser?.realName || currentUser?.username || '',
    remarks: ''
  }

  reportModalVisible.value = true
}

const checkedStats = response => {
  const stats = parseResponseData(response, {})
  if (![stats.planQuantity, stats.remainingQuantity, stats.reportedQuantity].every(value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0)) {
    throw new Error('报工额度信息不完整，请重新加载')
  }
  return stats
}

const retryFormSource = () => editingRecord.value ? handleEditReport(editingRecord.value) : handleTaskFormChange(formData.value.taskId)

// 任务变更处理
const handleTaskFormChange = async (taskId) => {
  if (submitting.value || formData.value.id) return
  const request = ++formRequestSequence
  formSourceReady.value = false
  formSourceError.value = ''
  processList.value = []
  taskReportStats.value = {}
  formData.value.processId = undefined
  formData.value.processName = ''
  formData.value.completedQuantity = 0
  formData.value.qualifiedQuantity = 0
  formData.value.plannedQuantity = 0
  const selectedTask = taskList.value.find(t => String(t.id) === String(taskId))
  if (!selectedTask) { formSourceLoading.value = false; return }
  formSourceLoading.value = true
  try {
    const [statsRes, processRes] = await Promise.all([
      productionApi.getTaskReportStats(taskId), productionApi.getTaskProcesses(taskId)
    ])
    if (request !== formRequestSequence || String(formData.value.taskId) !== String(taskId)) return
    const stats = checkedStats(statsRes)
    const processes = parseResponseData(processRes, [])
    if (!Array.isArray(processes)) throw new Error('工序信息不完整，请重新加载')
    taskReportStats.value = stats
    processList.value = processes
    formData.value.plannedQuantity = stats.planQuantity
    formData.value.completedQuantity = stats.remainingQuantity
    formData.value.qualifiedQuantity = stats.remainingQuantity
    formSourceReady.value = true
    if (stats.reportingMode === 'process') {
      const process = processes.find(item => ['pending', 'in_progress'].includes(item.status))
        || processes.find(item => String(item.id) === String(stats.outputProcessId))
      if (!process) throw new Error('缺少可报工工序，请核对任务工序')
      formData.value.processId = process.id
      await handleProcessChange(process.id)
    }
  } catch (error) {
    if (request !== formRequestSequence) return
    formSourceReady.value = false
    formSourceError.value = getApiErrorMessage(error, '报工额度加载失败，请重新加载')
    ElMessage.error(formSourceError.value)
  } finally {
    if (request === formRequestSequence) formSourceLoading.value = false
  }
}

// 工序变更处理
const handleProcessChange = async (processId) => {
  if (submitting.value || formData.value.id) return
  const request = ++formRequestSequence
  formSourceReady.value = false
  formSourceError.value = ''
  const selectedProcess = processList.value.find(p => p.id === processId)
  formData.value.processName = selectedProcess?.processName || ''
  const taskId = formData.value.taskId
  if (!taskId) return
  formSourceLoading.value = true
  try {
    const response = await productionApi.getTaskReportStats(taskId, { processId: processId ?? '' })
    if (request !== formRequestSequence || formData.value.taskId !== taskId || formData.value.processId !== processId) return
    taskReportStats.value = checkedStats(response)
    formData.value.plannedQuantity = taskReportStats.value.planQuantity || 0
    if (!formData.value.id) {
      formData.value.completedQuantity = taskReportStats.value.remainingQuantity || 0
      formData.value.qualifiedQuantity = formData.value.completedQuantity
    }
    formSourceReady.value = true
  } catch (error) {
    if (request !== formRequestSequence) return
    taskReportStats.value = {}
    formSourceError.value = getApiErrorMessage(error, '获取工序报工额度失败，请重新加载')
    ElMessage.error(getApiErrorMessage(error, '获取工序报工额度失败'))
  } finally {
    if (request === formRequestSequence) formSourceLoading.value = false
  }
}

// 完成数量变更处理
const handleQuantityChange = (value) => {
  const completedQuantity = Number(value)
  if (!Number.isFinite(completedQuantity)) return

  // 如果合格数量大于新的完成数量，则修改合格数量
  if (Number(formData.value.qualifiedQuantity) > completedQuantity) {
    formData.value.qualifiedQuantity = value
  }
}

// 提交报工
const handleReportSubmit = async () => {
  if (submitting.value || deleting.value || !reportModalVisible.value || !formSourceReady.value || formSourceLoading.value) return
  if (!(formData.value.id ? canUpdate.value : canCreate.value)) return
  submitting.value = true
  const form = { ...formData.value }
  const expectedReportedQuantity = taskReportStats.value.reportedQuantity
  try {
    await formRef.value.validate()
    if (!(form.id ? canUpdate.value : canCreate.value)) return

    const completedQuantity = Number(form.completedQuantity)
    const qualifiedQuantity = Number(form.qualifiedQuantity)
    const plannedQuantity = Number(form.plannedQuantity)
    const workHours = Number(form.workHours)
    if (![completedQuantity, qualifiedQuantity, workHours].every(Number.isFinite) || completedQuantity <= 0 || qualifiedQuantity < 0 || workHours < 0) {
      ElMessage.warning('完成数量必须大于0，合格数量和工时必须为有效的非负数')
      return
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.reportDate || '') || !dayjs(form.reportDate).isValid() || dayjs(form.reportDate).format('YYYY-MM-DD') !== form.reportDate || form.reportDate > dayjs().format('YYYY-MM-DD')) {
      ElMessage.warning('请选择有效且不晚于今天的报工日期')
      return
    }
    const available = Number(taskReportStats.value.remainingQuantity) + (form.id ? originalCompletedQuantity.value : 0)
    if (completedQuantity > available + 0.000001) {
      ElMessage.warning('完成数量不能超过当前剩余可报工额度')
      return
    }

    // 检查完成数量和合格数量
    if (completedQuantity > plannedQuantity) {
      ElMessage.warning('完成数量不能大于计划数量')
      return
    }

    if (qualifiedQuantity > completedQuantity) {
      ElMessage.warning('合格数量不能大于完成数量')
      return
    }

    // 准备提交数据（使用下划线命名，与后端API一致）
    const reportData = {
      task_id: form.taskId,
      expected_reported_quantity: expectedReportedQuantity,
      process_id: form.processId,
      process_name: form.processName,
      operator_name: form.reporter.trim(),
      report_time: form.reportDate,
      report_quantity: completedQuantity,
      completed_quantity: completedQuantity,
      qualified_quantity: qualifiedQuantity,
      defective_quantity: completedQuantity - qualifiedQuantity,
      unqualified_quantity: completedQuantity - qualifiedQuantity,
      work_hours: workHours,
      remarks: form.remarks
    }

    // 判断是新增还是编辑
    if (form.id) {
      // 编辑模式
      await productionApi.updateProductionReport(form.id, reportData)
      ElMessage.success('报工更新成功')
    } else {
      // 新增模式
      await productionApi.createProductionReport(reportData)
      ElMessage.success('报工提交成功')
    }

    reportModalVisible.value = false

    // 刷新数据
    await fetchData()
  } catch (error) {
    console.error('报工提交失败:', error)
    ElMessage.error('操作失败: ' + (getApiErrorMessage(error, '未知错误')))
    if (error?.response?.status === 409 || error?.status === 409 || (!error?.response && !error?.fields)) {
      formSourceReady.value = false
      formSourceError.value = '请重新加载报工额度并核对已报记录后，再确认本次数量'
    }
  } finally {
    submitting.value = false
  }
}

// 事件处理
const handleDateRangeChange = () => {
  // 日期范围变化时重置页码
  currentPage.value = 1
}

const handleSearch = () => {
  currentPage.value = 1
  fetchData()
}

const handleReset = () => {
  searchForm.value = {
    dateRange: [dayjs().subtract(30, 'day').format('YYYY-MM-DD'), dayjs().format('YYYY-MM-DD')],
    taskId: undefined
  }
  handleSearch()
}

const handleSizeChange = (val) => {
  pageSize.value = val
  currentPage.value = 1
  fetchDetailData()
}

const handleCurrentChange = (val) => {
  currentPage.value = val
  fetchDetailData()
}

const handleTabChange = (tab) => {
  activeTab.value = typeof tab === 'string' ? tab : tab?.props?.name || activeTab.value
  fetchData()
}

// 获取数据
const fetchData = () => {
  if (activeTab.value === 'summary') {
    return fetchSummaryData()
  } else {
    return fetchDetailData()
  }
}

// 生命周期
onMounted(() => {
  fetchTaskList()
  fetchData()
})

// 监听
watch(() => searchForm.value.dateRange, () => {
  if (searchForm.value.dateRange && searchForm.value.dateRange.length === 2) {
    currentPage.value = 1
  }
}, { flush: 'sync' })

// 添加打印报工单方法 - 使用打印模板系统
const printReport = async () => {
  const reportData = reportDetail.value;

  try {
    const html = await printService.generateByDefaultTemplate('production', 'production_task', {
      task_no: reportData.taskCode || '-',
      product_name: reportData.productName || '-',
      process_name: reportData.processName || '-',
      responsible_person: reportData.reporter || '-',
      report_date: reportData.reportDate || '-',
      planned_quantity: reportData.plannedQuantity || 0,
      completed_quantity: reportData.completedQuantity || 0,
      qualified_quantity: reportData.qualifiedQuantity || 0,
      unqualified_quantity: reportData.unqualifiedQuantity || 0,
      work_hours: reportData.workHours || 0,
      remark: reportData.remarks || '-',
      print_time: new Date().toLocaleString(),
      items: []
    });

    printService.previewDocument(html);
  } catch (error) {
    console.error('打印失败:', error);
    ElMessage.error('打印失败');
  }
}

</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0 0 5px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.report-tabs {
  margin-bottom: var(--spacing-base);
}

.report-detail {
  padding: 20px;
  background-color: var(--color-bg-hover);
}

.report-form .el-form-item {
  margin-bottom: 18px;
}

.remarks-content {
  padding: 10px;
  min-height: 60px;
  background-color: var(--color-bg-hover);
  border-radius: var(--radius-sm);
}

/* 操作列样式 - 与库存出库页面保持一致 */
.el-table .el-button + .el-button {
  margin-left: 8px;
}

/* 任务报工统计信息样式 */
.task-stats-alert {
  margin-bottom: 16px;
}

.task-stats-info {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.task-stats-info span {
  font-size: 13px;
}

.task-stats-info b {
  color: var(--color-primary);
}


:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
