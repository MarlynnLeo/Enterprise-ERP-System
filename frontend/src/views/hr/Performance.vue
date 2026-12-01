<!--
/**
 * Performance.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page page-container">
    <!-- 页面头部卡片 -->
    <PageHeader title="绩效管理" subtitle="管理 KPI 指标库、考核周期与员工绩效评估">
      <template #actions>
        <el-button v-if="activeTab === 'indicators'" type="primary" v-permission="'hr:performance:edit'" @click="openIndicatorForm()">新建指标</el-button>
        <el-button v-if="activeTab === 'periods'" type="primary" v-permission="'hr:performance:edit'" @click="openPeriodForm()">新建周期</el-button>
        <el-button v-if="activeTab === 'evaluations'" type="primary" v-permission="'hr:performance:edit'" @click="openEvalForm()">发起评估</el-button>
      </template>
    </PageHeader>

    <!-- 数据卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <template #header>
        <el-tabs v-model="activeTab" class="performance-tabs" @tab-change="onTabChange">
          <el-tab-pane label="KPI指标库" name="indicators" />
          <el-tab-pane label="考核周期" name="periods" />
          <el-tab-pane label="绩效评估" name="evaluations" />
        </el-tabs>
      </template>
      <!-- KPI 指标库 -->
      <template v-if="activeTab === 'indicators'">
        <BusinessTable title="绩效管理" :loading="loading" :data="tableData" v-loading="loading" border stripe :batch-actions="indicatorBatchActions" :batch-loading="saving" :batch-refresh="fetchData">
          <el-table-column prop="code" label="编码" width="120" />
          <el-table-column prop="name" label="指标名称" min-width="180" />
          <el-table-column prop="category" label="分类" width="100">
            <template #default="{ row }">{{ catLabel[row.category] || row.category }}</template>
          </el-table-column>
          <el-table-column prop="weight" label="权重(%)" width="90" />
          <el-table-column prop="targetValue" label="目标值" width="100" />
          <el-table-column prop="scoringMethod" label="评分方式" width="100">
            <template #default="{ row }">{{ row.scoringMethod === 'manual' ? '手动' : row.scoringMethod === 'auto' ? '自动' : '公式' }}</template>
          </el-table-column>
          <el-table-column prop="isActive" label="状态" width="80">
            <template #default="{ row }"><el-tag :type="row.isActive ? 'success' : 'info'" size="small">{{ row.isActive ? '启用' : '停用' }}</el-tag></template>
          </el-table-column>
          <template #actions="{ row }">
              <el-button type="primary" size="small" v-permission="'hr:performance:edit'" @click="openIndicatorForm(row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm title="确定删除？" @confirm="delIndicator(row.id)">
                <template #reference>
                  <el-button type="danger" size="small" v-permission="'hr:performance:edit'">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
            </template>
        </BusinessTable>
      </template>

      <!-- 考核周期 -->
      <template v-if="activeTab === 'periods'">
        <BusinessTable title="绩效管理" :loading="loading" :data="tableData" v-loading="loading" border stripe :batch-actions="periodBatchActions" :batch-loading="saving" :batch-refresh="fetchData">
          <el-table-column prop="name" label="周期名称" min-width="200" />
          <el-table-column prop="type" label="类型" width="100">
            <template #default="{ row }">{{ periodTypeLabel[row.type] }}</template>
          </el-table-column>
          <el-table-column prop="startDate" label="开始日期" width="120" />
          <el-table-column prop="endDate" label="结束日期" width="120" />
          <el-table-column prop="status" label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="getPerformancePeriodStatusColor(row.status)" size="small">{{ getPerformancePeriodStatusText(row.status) }}</el-tag>
            </template>
          </el-table-column>
          <template #actions="{ row }">
              <el-button v-if="row.status === 'in_progress'" type="primary" size="small" v-permission="'hr:performance:edit'" @click="openEvalForm(row)">发起评估</el-button>
              <el-button v-if="row.status === 'draft'" type="primary" size="small" v-permission="'hr:performance:edit'" @click="updatePeriodStatus(row.id, 'in_progress')">
                <el-icon><VideoPlay /></el-icon> 开始
              </el-button>
              <el-button v-if="row.status === 'in_progress'" type="success" size="small" v-permission="'hr:performance:edit'" @click="updatePeriodStatus(row.id, 'scoring')">
                <el-icon><Edit /></el-icon> 评分
              </el-button>
              <el-button v-if="row.status === 'scoring'" type="warning" size="small" v-permission="'hr:performance:edit'" @click="updatePeriodStatus(row.id, 'completed')">
                <el-icon><Check /></el-icon> 完成
              </el-button>
            </template>
        </BusinessTable>
      </template>

      <!-- 绩效评估 -->
      <template v-if="activeTab === 'evaluations'">
        <BusinessTable ref="evaluationTableRef" title="绩效管理" :loading="loading" class="table-row-click" :data="tableData" v-loading="loading" border stripe
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewEval(row))">
          <el-table-column prop="employeeName" label="员工" width="120" />
          <el-table-column prop="periodName" label="考核周期" min-width="180" />
          <el-table-column prop="totalScore" label="总分" width="80">
            <template #default="{ row }"><span class="font-weight-700" :class="row.totalScore >= 80 ? 'text-success' : row.totalScore >= 60 ? 'text-warning' : 'text-danger'">{{ row.totalScore ?? '--' }}</span></template>
          </el-table-column>
          <el-table-column prop="grade" label="等级" width="60">
            <template #default="{ row }"><el-tag v-if="row.grade" :type="gradeTag[row.grade] || 'info'" size="small">{{ row.grade }}</el-tag></template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100">
            <template #default="{ row }"><el-tag :type="getPerformanceEvalStatusColor(row.status)" size="small">{{ getPerformanceEvalStatusText(row.status) }}</el-tag></template>
          </el-table-column>
          <el-table-column prop="evaluatorName" label="考核人" width="100" />
          <template #actions="{ row }">
              <el-button
                v-if="row.status !== 'completed'"
                type="primary"
                size="small"
                v-permission="'hr:performance:edit'"
                @click="viewEval(row, true)"
              >
                <el-icon><Edit /></el-icon>{{ row.status === 'completed' ? '' : '评分' }}
              </el-button>
            </template>
        </BusinessTable>
      </template>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="fetchData"
        />
      </div>
    </el-card>

    <!-- 指标表单 -->
    <AppDialog
      v-model="indicatorVis"
      :title="indicatorForm.id ? '编辑指标' : '新建指标'"
      mode="form"
      width="500px"
      :before-close="done => { if (!saving) done() }"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      :close-on-click-modal="false"
    >
      <el-form :model="indicatorForm" :disabled="saving" label-width="90px">
        <el-form-item label="编码" required><el-input v-model="indicatorForm.code" :disabled="!!indicatorForm.id" /></el-form-item>
        <el-form-item label="名称" required><el-input v-model="indicatorForm.name" /></el-form-item>
        <el-form-item label="分类">
          <el-select v-model="indicatorForm.category" class="w-full">
            <el-option v-for="(l,k) in catLabel" :key="k" :label="l" :value="k" />
          </el-select>
        </el-form-item>
        <el-row :gutter="16">
          <el-col :span="12"><el-form-item label="权重(%)"><el-input-number v-model="indicatorForm.weight" :min="0" :max="100" class="w-full" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="目标值"><el-input-number v-model="indicatorForm.targetValue" class="w-full" /></el-form-item></el-col>
        </el-row>
        <el-form-item label="描述"><el-input v-model="indicatorForm.description" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="indicatorVis = false">取消</el-button>
        <el-button type="primary" v-permission="'hr:performance:edit'" @click="saveIndicator" :loading="saving">保存</el-button>
      </template>
        </AppDialog>

    <!-- 周期表单 -->
    <AppDialog
      v-model="periodVis"
      title="新建考核周期"
      mode="form"
      width="500px"
      :before-close="done => { if (!saving) done() }"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      :close-on-click-modal="false"
    >
      <el-form :model="periodForm" :disabled="saving" label-width="90px">
        <el-form-item label="名称" required><el-input v-model="periodForm.name" /></el-form-item>
        <el-form-item label="类型">
          <el-select v-model="periodForm.type" class="w-full">
            <el-option v-for="(l,k) in periodTypeLabel" :key="k" :label="l" :value="k" />
          </el-select>
        </el-form-item>
        <el-row :gutter="16">
          <el-col :span="12"><el-form-item label="开始日期" required><el-date-picker v-model="periodForm.startDate" type="date" value-format="YYYY-MM-DD" class="w-full" /></el-form-item></el-col>
          <el-col :span="12"><el-form-item label="结束日期" required><el-date-picker v-model="periodForm.endDate" type="date" value-format="YYYY-MM-DD" class="w-full" /></el-form-item></el-col>
        </el-row>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="periodVis = false">取消</el-button>
        <el-button type="primary" v-permission="'hr:performance:edit'" @click="savePeriod" :loading="saving">保存</el-button>
      </template>
        </AppDialog>

    <AppDialog v-model="createEvaluationVisible" title="发起员工评估" mode="form" width="680px"
      :loading="evaluationOptionsLoading" :before-close="done => { if (!saving) done() }"
      :show-close="!saving" :close-on-press-escape="!saving" :close-on-click-modal="false">
      <el-alert v-if="evaluationOptionsError" :title="evaluationOptionsError" type="error" :closable="false" class="evaluation-summary">
        <el-button size="small" :loading="evaluationOptionsLoading" @click="loadEvaluationOptions">重新加载</el-button>
      </el-alert>
      <el-form ref="newEvaluationFormRef" :model="newEvaluation" :rules="newEvaluationRules" :disabled="saving || evaluationOptionsLoading" label-width="100px">
        <el-form-item label="考核周期" prop="periodId">
          <el-select v-model="newEvaluation.periodId" class="w-full" placeholder="选择进行中的周期">
            <el-option v-for="item in evaluationPeriods" :key="item.id" :value="item.id" :label="item.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="员工" prop="employeeId">
          <el-select v-model="newEvaluation.employeeId" class="w-full" filterable remote reserve-keyword
            :remote-method="debouncedSearchEvaluationEmployees" :loading="employeesLoading" placeholder="搜索姓名或工号">
            <el-option v-for="item in evaluationEmployees" :key="item.id" :value="item.id" :label="`${item.employeeNo} ${item.name}`" />
          </el-select>
        </el-form-item>
        <el-form-item label="考核指标" prop="indicatorIds">
          <el-select v-model="newEvaluation.indicatorIds" multiple filterable class="w-full" placeholder="选择启用的指标">
            <el-option v-for="item in evaluationIndicators" :key="item.id" :value="item.id" :label="item.name" />
          </el-select>
        </el-form-item>
        <el-form-item v-for="item in selectedIndicators" :key="item.id" :label="`${item.name}权重`">
          <el-input-number v-model="newEvaluation.weights[item.id]" :min="0" :max="100" :precision="2" /> %
        </el-form-item>
        <el-alert title="考核人为当前登录用户。" type="info" :closable="false" />
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="createEvaluationVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" :disabled="evaluationOptionsLoading || employeesLoading || !evaluationOptionsReady" v-permission="'hr:performance:edit'" @click="createEmployeeEvaluation">发起评估</el-button>
      </template>
    </AppDialog>

    <AppDialog
      v-model="evaluationVisible"
      :title="evaluationEditing ? '绩效评分' : '绩效评估详情'"
      :mode="evaluationEditing ? 'form' : 'view'"
      wide
      :detail-source="evaluationTableRef"
      :detail-record="evaluationData"
      :detail-loading="evaluationLoading || evaluationSaving"
      :loading="evaluationLoading"
      @closed="clearClosedEvaluation"
      :before-close="closeEvaluationDialog"
      :close-on-click-modal="false"
    >
      <template v-if="evaluationData">
        <el-descriptions :column="2" border class="evaluation-summary">
          <el-descriptions-item label="员工">{{ evaluationData.employeeName || '--' }}</el-descriptions-item>
          <el-descriptions-item label="考核周期">{{ evaluationData.periodName || '--' }}</el-descriptions-item>
          <el-descriptions-item label="考核人">{{ evaluationData.evaluatorName || '--' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getPerformanceEvalStatusColor(evaluationData.status)">{{ getPerformanceEvalStatusText(evaluationData.status) }}</el-tag>
          </el-descriptions-item>
        </el-descriptions>

        <el-form v-if="evaluationEditing" ref="evaluationFormRef" :model="evaluationForm" :rules="evaluationRules" label-width="100px">
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="总分" prop="totalScore">
                <el-input-number v-model="evaluationForm.totalScore" :min="0" :max="100" :precision="2" :controls="false" class="w-full" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="等级" prop="grade">
                <el-select v-model="evaluationForm.grade" placeholder="选择等级" class="w-full">
                  <el-option v-for="grade in Object.keys(gradeTag)" :key="grade" :label="grade" :value="grade" />
                </el-select>
              </el-form-item>
            </el-col>
          </el-row>
          <el-form-item label="考核评语">
            <el-input v-model="evaluationForm.evaluatorComment" type="textarea" :rows="3" />
          </el-form-item>
        </el-form>
        <el-descriptions v-else :column="2" border class="evaluation-summary">
          <el-descriptions-item label="总分">{{ evaluationData.totalScore ?? '--' }}</el-descriptions-item>
          <el-descriptions-item label="等级">{{ evaluationData.grade || '--' }}</el-descriptions-item>
          <el-descriptions-item label="员工自评" :span="2">{{ evaluationData.selfComment || '--' }}</el-descriptions-item>
          <el-descriptions-item label="考核评语" :span="2">{{ evaluationData.evaluatorComment || '--' }}</el-descriptions-item>
        </el-descriptions>

        <el-divider content-position="left">考核指标</el-divider>
        <el-table :data="evaluationEditing ? evaluationForm.items : evaluationData.items || []" data-no-auto-sort border class="w-full">
          <el-table-column prop="indicatorName" label="指标名称" min-width="160" show-overflow-tooltip />
          <el-table-column prop="weight" label="权重(%)" width="90" />
          <el-table-column prop="targetValue" label="目标值" width="100" />
          <el-table-column prop="actualValue" label="实际值" :width="evaluationEditing ? 140 : 100">
            <template #default="{ row }">
              <el-input-number v-if="evaluationEditing" v-model="row.actualValue" :precision="2" :controls="false" class="w-full" />
              <span v-else>{{ row.actualValue ?? '--' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="selfScore" label="自评分" width="90" />
          <el-table-column prop="managerScore" label="主管评分" :width="evaluationEditing ? 140 : 100">
            <template #default="{ row }">
              <el-input-number v-if="evaluationEditing" v-model="row.managerScore" :min="0" :max="100" :precision="2" :controls="false" class="w-full" />
              <span v-else>{{ row.managerScore ?? '--' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="finalScore" label="最终评分" :width="evaluationEditing ? 140 : 100">
            <template #default="{ row }">
              <el-input-number v-if="evaluationEditing" v-model="row.finalScore" :min="0" :max="100" :precision="2" :controls="false" class="w-full" />
              <span v-else>{{ row.finalScore ?? '--' }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="remark" label="备注" min-width="180">
            <template #default="{ row }">
              <el-input v-if="evaluationEditing" v-model="row.remark" />
              <span v-else>{{ row.remark || '--' }}</span>
            </template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <el-button :disabled="evaluationSaving" @click="cancelEvaluation">{{ evaluationEditing ? '取消评分' : '关闭' }}</el-button>
        <el-button v-if="evaluationEditing" type="primary" v-permission="'hr:performance:edit'" :disabled="evaluationLoading || !evaluationData" :loading="evaluationSaving" @click="saveEvaluation">保存评分</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { computed, ref, onMounted, onUnmounted, toRefs, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { usePaginatedFetching } from '@/composables/useDataFetching'
import { parseListData, parsePaginatedData } from '@/utils/responseParser'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Edit, Delete, VideoPlay, Check } from '@element-plus/icons-vue'
import { performanceApi } from '@/api/enhanced'
import { hrApi } from '@/api/hr'
import { useAuthStore } from '@/stores/auth'
import {
  getPerformancePeriodStatusText,
  getPerformancePeriodStatusColor,
  getPerformanceEvalStatusText,
  getPerformanceEvalStatusColor
} from '@/constants/systemConstants'

const activeTab = ref('indicators')
const saving = ref(false)
const { loading, data: tableData, pagination, fetchData: fetchPage, handleSizeChange } = usePaginatedFetching(
  async query => {
    if (activeTab.value === 'indicators') return performanceApi.getIndicators(query)
    if (activeTab.value === 'evaluations') return performanceApi.getEvaluations(query)
    const response = await performanceApi.getPeriods()
    const periods = parseListData(response, { enableLog: false })
    const start = (query.page - 1) * query.pageSize
    return { data: { list: periods.slice(start, start + query.pageSize), total: periods.length } }
  },
  { pageSize: getThemeDefaultPageSize(20), errorMessage: '加载失败' }
)
const { current: page, pageSize, total } = toRefs(pagination)

const indicatorVis = ref(false)
const indicatorForm = ref({})
const periodVis = ref(false)
const periodForm = ref({})
const createEvaluationVisible = ref(false)
const evaluationOptionsLoading = ref(false)
const evaluationOptionsReady = ref(false)
const evaluationOptionsError = ref('')
const newEvaluationFormRef = ref(null)
const employeesLoading = ref(false)
const evaluationPeriods = ref([])
const evaluationEmployees = ref([])
const evaluationIndicators = ref([])
const newEvaluation = ref({ periodId: null, employeeId: null, indicatorIds: [], weights: {} })
const newEvaluationRules = {
  periodId: [{ required: true, message: '请选择考核周期', trigger: 'change' }],
  employeeId: [{ required: true, message: '请选择被考核员工', trigger: 'change' }],
  indicatorIds: [{ type: 'array', required: true, min: 1, message: '请至少选择一个考核指标', trigger: 'change' }]
}
const selectedIndicators = computed(() => evaluationIndicators.value.filter(item => newEvaluation.value.indicatorIds.includes(item.id)))
let employeeSearchId = 0
let evaluationOptionsRequestId = 0
const evaluationTableRef = ref(null)
const evaluationVisible = ref(false)
const evaluationEditing = ref(false)
const evaluationLoading = ref(false)
const evaluationSaving = ref(false)
const evaluationData = ref(null)
const evaluationFormRef = ref(null)
const evaluationForm = ref({ totalScore: null, grade: '', evaluatorComment: '', items: [] })
const evaluationRules = {
  totalScore: [{ required: true, type: 'number', min: 0, max: 100, message: '请输入 0 至 100 的总分', trigger: 'change' }],
  grade: [{ required: true, message: '请选择等级', trigger: 'change' }]
}
let evaluationRequestId = 0
let evaluationReady = false

const catLabel = { work_quality:'工作质量', work_quantity:'工作数量', work_attitude:'工作态度', skill:'技能', other:'其他' }
const periodTypeLabel = { monthly:'月度', quarterly:'季度', semi_annual:'半年度', annual:'年度' }
const gradeTag = { S:'danger', A:'success', B:'primary', C:'warning', D:'info' }

const fetchData = () => { tableData.value = []; return fetchPage() }
const onTabChange = () => { page.value = 1; fetchData() }
const openIndicatorForm = (row) => { if (saving.value) return; indicatorForm.value = row ? { ...row } : { code:'', name:'', category:'other', weight:0, targetValue:null, scoringMethod:'manual' }; indicatorVis.value = true }
const openPeriodForm = () => { if (saving.value) return; periodForm.value = { name:'', type:'quarterly', startDate:'', endDate:'' }; periodVis.value = true }
const searchEvaluationEmployees = async keyword => {
  if (!createEvaluationVisible.value || saving.value || evaluationOptionsLoading.value) return
  const request = ++employeeSearchId
  const optionsRequest = evaluationOptionsRequestId
  employeesLoading.value = true
  try {
    const response = await hrApi.getEmployees({ keyword: String(keyword || '').trim(), status: 'active', page: 1, pageSize: 100 })
    if (request !== employeeSearchId || optionsRequest !== evaluationOptionsRequestId || !createEvaluationVisible.value) return
    const selected = evaluationEmployees.value.find(item => String(item.id) === String(newEvaluation.value.employeeId))
    const list = parseListData(response, { enableLog: false })
    evaluationEmployees.value = [...new Map([selected, ...list].filter(Boolean).map(item => [String(item.id), item])).values()]
  } catch (error) {
    if (request === employeeSearchId && optionsRequest === evaluationOptionsRequestId && createEvaluationVisible.value) ElMessage.error(getApiErrorMessage(error, '搜索员工失败'))
  } finally { if (request === employeeSearchId && optionsRequest === evaluationOptionsRequestId) employeesLoading.value = false }
}
const debouncedSearchEvaluationEmployees = createDebouncedRemoteSearch(searchEvaluationEmployees)
const loadEvaluationIndicators = async request => {
  const indicators = []
  const seen = new Set()
  for (let current = 1; current <= 50; current++) {
    const response = await performanceApi.getIndicators({ page: current, pageSize: 100 })
    if (request !== evaluationOptionsRequestId || !createEvaluationVisible.value) return []
    const { list, total } = parsePaginatedData(response, { enableLog: false, pageSize: 100 })
    const fresh = list.filter(item => !seen.has(String(item.id)))
    if (list.length && !fresh.length) throw new Error('指标分页重复，请重新加载')
    fresh.forEach(item => seen.add(String(item.id)))
    indicators.push(...fresh.filter(item => Number(item.isActive) === 1))
    if (list.length < 100 || seen.size >= total) return indicators
  }
  throw new Error('考核指标过多，请联系管理员调整指标库')
}
const loadEvaluationOptions = async () => {
  if (saving.value || !createEvaluationVisible.value) return
  const request = ++evaluationOptionsRequestId
  employeeSearchId++
  evaluationOptionsLoading.value = true
  evaluationOptionsReady.value = false
  evaluationOptionsError.value = ''
  const results = await Promise.allSettled([
    performanceApi.getPeriods(), loadEvaluationIndicators(request),
    hrApi.getEmployees({ status: 'active', page: 1, pageSize: 100 })
  ])
  if (request !== evaluationOptionsRequestId || !createEvaluationVisible.value) return
  const labels = ['考核周期', '考核指标', '员工']
  const failed = []
  results.forEach((result, index) => {
    if (result.status === 'rejected') { failed.push(labels[index]); return }
    if (index === 0) evaluationPeriods.value = parseListData(result.value, { enableLog: false }).filter(item => item.status === 'in_progress')
    if (index === 1) evaluationIndicators.value = result.value
    if (index === 2) {
      const selected = evaluationEmployees.value.find(item => String(item.id) === String(newEvaluation.value.employeeId))
      evaluationEmployees.value = [...new Map([selected, ...parseListData(result.value, { enableLog: false })].filter(Boolean).map(item => [String(item.id), item])).values()]
    }
  })
  evaluationOptionsError.value = failed.length ? `${failed.join('、')}选项加载失败，请重新加载` : ''
  evaluationOptionsReady.value = failed.length === 0
  evaluationOptionsLoading.value = false
  employeesLoading.value = false
}
const openEvalForm = async period => {
  if (saving.value) return
  newEvaluation.value = { periodId: period?.status === 'in_progress' ? period.id : null, employeeId: null, indicatorIds: [], weights: {} }
  evaluationPeriods.value = []; evaluationIndicators.value = []; evaluationEmployees.value = []
  createEvaluationVisible.value = true
  await loadEvaluationOptions()
}
watch(() => newEvaluation.value.indicatorIds, ids => {
  for (const id of ids) if (newEvaluation.value.weights[id] === undefined) newEvaluation.value.weights[id] = Number(evaluationIndicators.value.find(item => item.id === id)?.weight) || 0
})
const createEmployeeEvaluation = async () => {
  if (saving.value || evaluationOptionsLoading.value || employeesLoading.value || !evaluationOptionsReady.value || !newEvaluationFormRef.value) return
  saving.value = true
  try {
    if (!(await newEvaluationFormRef.value.validate().catch(() => false))) return
    const data = newEvaluation.value
    const period = evaluationPeriods.value.find(item => String(item.id) === String(data.periodId))
    const employee = evaluationEmployees.value.find(item => String(item.id) === String(data.employeeId))
    const selected = data.indicatorIds.map(id => evaluationIndicators.value.find(item => String(item.id) === String(id)))
    if (!period || !employee || !employee.name?.trim() || selected.some(item => !item)) return ElMessage.warning('所选周期、员工或指标已失效，请重新选择')
    const items = selected.map(item => ({ indicatorId: item.id, indicatorName: item.name, weight: data.weights[item.id], targetValue: item.targetValue ?? null }))
    if (items.some(item => !Number.isFinite(item.weight) || item.weight < 0 || item.weight > 100)) return ElMessage.warning('指标权重须为0至100')
    if (Math.abs(items.reduce((sum, item) => sum + item.weight, 0) - 100) > 0.001) return ElMessage.warning('考核指标权重合计须为100%')
    const currentUserId = Number(useAuthStore().user?.id)
    await performanceApi.createEvaluation({
      periodId: period.id, employeeId: employee.id, employeeName: employee.name.trim(), departmentId: employee.departmentId ?? null,
      evaluatorId: Number.isSafeInteger(currentUserId) && currentUserId > 0 ? currentUserId : null, items
    })
    ElMessage.success('评估已创建')
    createEvaluationVisible.value = false
    activeTab.value = 'evaluations'
    page.value = 1
    await fetchData()
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '发起评估失败')) }
  finally { saving.value = false }
}

const saveIndicator = async () => {
  if (saving.value) return
  const data = { ...indicatorForm.value, name: indicatorForm.value.name?.trim(), code: indicatorForm.value.code?.trim() }
  if (!data.name || !data.code) return ElMessage.warning('请填写指标编码和名称')
  if (!Number.isFinite(data.weight) || data.weight < 0 || data.weight > 100) return ElMessage.warning('权重须为0至100')
  saving.value = true
  try {
    if (data.id) await performanceApi.updateIndicator(data.id, data)
    else await performanceApi.createIndicator(data)
    ElMessage.success('保存成功'); indicatorVis.value = false; fetchData()
  } catch (e) { ElMessage.error(getApiErrorMessage(e, '保存失败')) }
  finally { saving.value = false }
}

const delIndicator = async (id) => {
  if (saving.value) return
  saving.value = true
  try { await performanceApi.deleteIndicator(id); ElMessage.success('已删除'); fetchData() }
  catch { ElMessage.error('删除失败') }
  finally { saving.value = false }
}

const savePeriod = async () => {
  if (saving.value) return
  const data = { ...periodForm.value, name: periodForm.value.name?.trim() }
  if (!data.name || !data.startDate || !data.endDate || data.endDate < data.startDate) return ElMessage.warning('请填写周期名称及先后顺序正确的起止日期')
  saving.value = true
  try { await performanceApi.createPeriod(data); ElMessage.success('创建成功'); periodVis.value = false; fetchData() }
  catch (e) { ElMessage.error(getApiErrorMessage(e, '创建失败')) }
  finally { saving.value = false }
}

const updatePeriodStatus = async (id, status) => {
  if (saving.value) return
  saving.value = true
  try { await performanceApi.updatePeriodStatus(id, status); ElMessage.success('状态已更新'); fetchData() }
  catch (error) { ElMessage.error(getApiErrorMessage(error, '操作失败')) }
  finally { saving.value = false }
}

const scoreNumber = value => value === null || value === undefined || value === '' ? null : Number(value)
const prepareEvaluationForm = data => {
  evaluationForm.value = {
    totalScore: scoreNumber(data.totalScore), grade: data.grade || '', evaluatorComment: data.evaluatorComment || '',
    items: (data.items || []).map(item => ({ ...item, actualValue: scoreNumber(item.actualValue),
      selfScore: scoreNumber(item.selfScore), managerScore: scoreNumber(item.managerScore), finalScore: scoreNumber(item.finalScore) }))
  }
}

const viewEval = async (row, editing = false) => {
  if (!row?.id || evaluationSaving.value) return
  const requestId = ++evaluationRequestId
  evaluationVisible.value = true
  evaluationLoading.value = true
  try {
    const res = await performanceApi.getEvaluationById(row.id)
    if (requestId !== evaluationRequestId || !evaluationVisible.value) return
    evaluationData.value = { ...row, ...(res.data || res) }
    tableData.value = tableData.value.map(item => item.id === row.id ? { ...item, ...evaluationData.value } : item)
    evaluationEditing.value = editing && evaluationData.value.status !== 'completed'
    prepareEvaluationForm(evaluationData.value)
    evaluationReady = true
  } catch (error) {
    if (requestId === evaluationRequestId && evaluationVisible.value) {
      ElMessage.error(getApiErrorMessage(error, '获取详情失败'))
      if (!evaluationReady) evaluationVisible.value = false
    }
  } finally {
    if (requestId === evaluationRequestId) evaluationLoading.value = false
  }
}

const cancelEvaluation = () => {
  if (evaluationSaving.value) return
  if (evaluationEditing.value && evaluationData.value) {
    evaluationEditing.value = false
    prepareEvaluationForm(evaluationData.value)
  } else evaluationVisible.value = false
}
const closeEvaluationDialog = done => { if (!evaluationSaving.value) done() }
const saveEvaluation = async () => {
  if (evaluationLoading.value || evaluationSaving.value || !evaluationData.value || !evaluationFormRef.value) return
  evaluationSaving.value = true
  try {
    if (!(await evaluationFormRef.value.validate().catch(() => false))) return
    const invalidItem = evaluationForm.value.items.find(item => !Number.isFinite(item.finalScore) || item.finalScore < 0 || item.finalScore > 100)
    if (invalidItem) {
      ElMessage.warning('请为每个考核指标填写 0 至 100 的最终评分')
      return
    }
    const currentEvaluation = { ...evaluationData.value }
    const payload = { ...evaluationForm.value, items: evaluationForm.value.items.map(item => ({ ...item })), status: 'completed' }
    await performanceApi.scoreEvaluation(currentEvaluation.id, payload)
    ElMessage.success('评分已保存')
    evaluationEditing.value = false
    evaluationData.value = { ...currentEvaluation, ...payload }
    tableData.value = tableData.value.map(row => row.id === currentEvaluation.id ? { ...row, ...payload } : row)
    await fetchData()
  } catch (error) { ElMessage.error(getApiErrorMessage(error, '保存评分失败')) }
  finally { evaluationSaving.value = false }
}

watch(evaluationVisible, visible => {
  if (!visible) {
    evaluationReady = false
    evaluationRequestId++
    evaluationLoading.value = false
  }
}, { flush: 'sync' })
const clearClosedEvaluation = () => {
  if (!evaluationVisible.value) { evaluationData.value = null; evaluationEditing.value = false }
}
watch(createEvaluationVisible, visible => {
  if (!visible) {
    evaluationOptionsRequestId++
    employeeSearchId++
    evaluationOptionsLoading.value = false
    employeesLoading.value = false
    evaluationOptionsReady.value = false
  }
}, { flush: 'sync' })
onUnmounted(() => { evaluationRequestId++; employeeSearchId++; evaluationOptionsRequestId++ })
onMounted(fetchData)
const indicatorBatchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'hr:performance:edit', execute: row => performanceApi.deleteIndicator(row.id) }
]
const periodBatchActions = [
  { key: 'start', label: '开始', permission: 'hr:performance:edit', canRun: row => row.status === 'draft', execute: row => performanceApi.updatePeriodStatus(row.id, 'in_progress') },
  { key: 'score', label: '进入评分', type: 'success', permission: 'hr:performance:edit', canRun: row => row.status === 'in_progress', execute: row => performanceApi.updatePeriodStatus(row.id, 'scoring') },
  { key: 'complete', label: '完成', type: 'warning', permission: 'hr:performance:edit', canRun: row => row.status === 'scoring', execute: row => performanceApi.updatePeriodStatus(row.id, 'completed') }
]
</script>

<style scoped>
.performance-tabs :deep(.el-tabs__header) {
  margin-bottom: 0;
}

.performance-tabs :deep(.el-tabs__nav-wrap::after) {
  display: none;
}

.evaluation-summary {
  margin-bottom: 20px;
}
</style>
