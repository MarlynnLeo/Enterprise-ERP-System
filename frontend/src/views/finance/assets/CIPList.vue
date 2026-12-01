<template>
  <div class="module-page cip-list-container">
    <PageHeader title="在建工程" subtitle="在建工程归集、预算执行与转固" />

    <!-- 搜索栏 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="工程编号">
          <el-input  v-model="searchForm.projectCode" placeholder="请输入工程编号" clearable
            @keyup.enter="handleSearch" />
        </el-form-item>
        <el-form-item label="工程名称">
          <el-input  v-model="searchForm.projectName" placeholder="请输入工程名称" clearable
            @keyup.enter="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="状态">
          <el-select  v-model="searchForm.status" placeholder="全部状态" clearable>
            <el-option label="建设中" value="建设中" />
            <el-option label="已转固" value="已转固" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ cipStats.totalCount }}</div>
        <div class="stat-label">在建工程总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ cipStats.inProgressCount }}</div>
        <div class="stat-label">建设中项目</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatMoney(cipStats.totalBudget) }}</div>
        <div class="stat-label">工程预算总额</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatMoney(cipStats.totalAccumulated) }}</div>
        <div class="stat-label">已归集成本总计</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>在建工程序时台账</strong>
          <TableInteractionHelp content="序时归集在建工程成本，监控预算执行率并实施资产转固。单击行选中工程，双击卡片办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:assets:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="handleCreate"
            >
              新建在建工程
            </el-button>
            <el-button
              v-if="selectedCIP && selectedCIP.status === '建设中'"
              v-permission="'finance:assets:update'"
              type="primary"
              plain
              size="small"
              :icon="Coin"
              @click="handleAddCost(selectedCIP)"
            >
              归集成本
            </el-button>
            <el-button
              v-if="selectedCIP && selectedCIP.status === '建设中'"
              v-permission="'finance:assets:update'"
              type="success"
              plain
              size="small"
              :icon="Finished"
              @click="handleTransfer(selectedCIP)"
            >
              转固
            </el-button>
            <el-button
              v-if="selectedCIP && selectedCIP.status === '建设中'"
              v-permission="'finance:assets:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedCIP)"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedCIP && selectedCIP.status === '建设中'"
              v-permission="'finance:assets:delete'"
              type="danger"
              plain
              size="small"
              :icon="Delete"
              :disabled="parseFloat(selectedCIP.accumulatedAmount) > 0 || submitting"
              @click="handleDelete(selectedCIP)"
            >
              删除
            </el-button>
            <el-button
              v-if="selectedCIP"
              size="small"
              type="primary"
              plain
              @click="handleAddCost(selectedCIP)"
            >
              成本来源
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadData"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadData"
            :loading="loading || submitting"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || submitting) || busy" @click="loadData">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedCIP">
            <span>已选工程：<strong>{{ selectedCIP.projectCode }}</strong></span>
            <span>名称：<strong>{{ selectedCIP.projectName }}</strong></span>
            <span>预算：<strong>{{ formatMoney(selectedCIP.budget) }}</strong></span>
            <span>已归集：<strong class="text-primary">{{ formatMoney(selectedCIP.accumulatedAmount) }}</strong></span>
            <span>执行率：<strong>{{ getProgressPercent(selectedCIP) }}%</strong></span>
            <span>
              状态：
              <el-tag :type="selectedCIP.status === '建设中' ? 'primary' : 'success'" size="small">
                {{ selectedCIP.status }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ pagination.total }} 项在建工程</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="cipTableRef"
          :data="tableData"
          v-loading="loading"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column prop="projectCode" label="工程编号" width="140" />
          <el-table-column prop="projectName" label="工程名称" min-width="180" show-overflow-tooltip />
          <el-table-column prop="budget" label="预算金额" width="130" align="right">
            <template #default="{ row }">
              {{ formatMoney(row.budget) }}
            </template>
          </el-table-column>
          <el-table-column prop="accumulatedAmount" label="已归集成本" width="130" align="right">
            <template #default="{ row }">
              <span :class="{ 'over-budget': parseFloat(row.accumulatedAmount) > parseFloat(row.budget) }">
                {{ formatMoney(row.accumulatedAmount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="执行率" width="100">
            <template #default="{ row }">
              <el-progress
                :percentage="getProgressPercent(row)"
                :status="getProgressStatus(row)"
                :stroke-width="6"
                :show-text="true"
              />
            </template>
          </el-table-column>
          <el-table-column prop="startDate" label="开工日期" width="110">
            <template #default="{ row }">
              {{ formatDate(row.startDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="estimatedEndDate" label="预计完工" width="110">
            <template #default="{ row }">
              {{ formatDate(row.estimatedEndDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="responsible" label="负责人" width="100" />
          <el-table-column prop="department" label="部门" width="100" />
          <el-table-column prop="status" label="状态" width="90" align="center">
            <template #default="{ row }">
              <el-tag :type="row.status === '建设中' ? 'primary' : 'success'" size="small">
                {{ row.status }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页在建工程汇总：</span>
        <span>本页工程 <strong>{{ pageTotals.count }} 项</strong></span>
        <span>预算总计 <strong>{{ formatMoney(pageTotals.budget) }}</strong></span>
        <span>已归集成本 <strong>{{ formatMoney(pageTotals.accumulated) }}</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="loadData"
        />
      </div>
    </el-card>

    <!-- 新建/编辑对话框 -->
    <AppDialog
      v-model="formDialogVisible"
      :title="isEdit ? '编辑在建工程' : '新建在建工程'"
      mode="form"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      width="600px"
    >
      <el-form :model="form" :rules="formRules" ref="formRef" label-width="100px">
        <el-form-item label="工程编号" prop="projectCode">
          <el-input v-model="form.projectCode" :disabled="isEdit" placeholder="请输入工程编号" />
        </el-form-item>
        <el-form-item label="工程名称" prop="projectName">
          <el-input v-model="form.projectName" placeholder="请输入工程名称" />
        </el-form-item>
        <el-form-item label="预算金额" prop="budget">
          <el-input-number v-model="form.budget" :min="0" :precision="2" :controls="false" class="w-full" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="开工日期">
              <el-date-picker v-model="form.startDate" type="date" value-format="YYYY-MM-DD"
                placeholder="请选择" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="预计完工">
              <el-date-picker v-model="form.estimatedEndDate" type="date" value-format="YYYY-MM-DD"
                placeholder="请选择" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="负责人">
              <el-input v-model="form.responsible" placeholder="负责人姓名" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="所属部门">
              <el-input v-model="form.department" placeholder="部门名称" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="备注">
          <el-input v-model="form.notes" type="textarea" :rows="2" placeholder="备注信息" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="formDialogVisible = false">取消</el-button>
        <el-button v-permission="isEdit ? 'finance:assets:update' : 'finance:assets:create'" type="primary" @click="submitForm" :loading="submitting">确定</el-button>
      </template>
        </AppDialog>

    <!-- 归集成本对话框 -->
    <AppDialog
      v-model="costDialogVisible"
      title="归集成本"
      :loading="costLoading"
      mode="form"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      width="450px"
    >
      <el-descriptions :column="1" border>
        <el-descriptions-item label="工程名称">{{ currentProject?.projectName }}</el-descriptions-item>
        <el-descriptions-item label="当前归集">{{ formatMoney(currentProject?.accumulatedAmount) }}</el-descriptions-item>
        <el-descriptions-item label="预算金额">{{ formatMoney(currentProject?.budget) }}</el-descriptions-item>
      </el-descriptions>
      <el-table v-if="costSources.length" :data="costSources" class="mt-md" size="small">
        <el-table-column prop="entryNumber" label="来源凭证" />
        <el-table-column prop="sourceDate" label="入账日期" />
        <el-table-column prop="amount" label="已归集金额" />
      </el-table>
      <el-form v-if="currentProject?.status === '建设中'" class="mt-md" label-width="100px">
        <el-form-item label="成本凭证" required>
          <AssetCostSourcePicker v-model="costSourceId" kind="cip" />
        </el-form-item>
        <el-form-item label="归集金额" required>
          <el-input-number v-model="costAmount" :min="0.01" :precision="2" :controls="false" class="w-full"
            placeholder="请输入归集金额" />
        </el-form-item>
        <el-form-item label="历史核对">
          <el-checkbox v-model="reconcilesExisting">仅补关联已有累计成本，不增加工程金额</el-checkbox>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="costDialogVisible = false">取消</el-button>
        <el-button v-if="currentProject?.status === '建设中'" v-permission="'finance:assets:update'" type="primary" @click="submitCost" :disabled="costLoading || costLoadFailed" :loading="submitting">确认归集</el-button>
      </template>
        </AppDialog>

    <!-- 转固对话框 -->
    <AppDialog
      v-model="transferDialogVisible"
      title="在建工程转固"
      mode="form"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      width="600px"
    >
      <el-alert type="warning" :closable="false" class="mb-md">
        转固后，在建工程将标记为"已转固"，并在固定资产中生成一条新记录。此操作不可撤销。
      </el-alert>
      <el-descriptions :column="2" border class="mb-md">
        <el-descriptions-item label="工程编号">{{ currentProject?.projectCode }}</el-descriptions-item>
        <el-descriptions-item label="工程名称">{{ currentProject?.projectName }}</el-descriptions-item>
        <el-descriptions-item label="归集成本">{{ formatMoney(currentProject?.accumulatedAmount) }}</el-descriptions-item>
      </el-descriptions>
      <el-form :model="transferForm" :rules="transferRules" ref="transferFormRef" label-width="100px">
        <el-form-item label="资产编号" prop="assetCode">
          <el-input v-model="transferForm.assetCode" placeholder="请输入固定资产编号" />
        </el-form-item>
        <el-form-item label="资产名称" prop="assetName">
          <el-input v-model="transferForm.assetName" placeholder="请输入固定资产名称" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="入账日期">
              <el-date-picker v-model="transferForm.acquisitionDate" type="date" value-format="YYYY-MM-DD"
                class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="使用年限">
              <el-input-number v-model="transferForm.usefulLife" :min="1" :max="50" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="折旧方法">
          <el-select v-model="transferForm.depreciationMethod" class="w-full">
            <el-option label="直线法" value="straight_line" />
            <el-option label="双倍余额递减法" value="double_declining" />
            <el-option label="年数总和法" value="sum_of_years" />
          </el-select>
        </el-form-item>
        <el-form-item label="残值">
          <el-input-number v-model="transferForm.salvageValue" :min="0" :precision="2" :controls="false"
            class="w-full" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="transferDialogVisible = false">取消</el-button>
        <el-button v-permission="'finance:assets:update'" type="primary" @click="submitTransfer" :loading="submitting">确认转固</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Coin, Finished, Edit, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi } from '@/api/finance'
import AssetCostSourcePicker from './AssetCostSourcePicker.vue'
import { formatDate } from '@/utils/helpers/dateUtils'


// ========== 数据 ==========
const loading = ref(false)
const showAdvancedSearch = ref(false)
const submitting = ref(false)
const tableData = ref([])
const cipTableRef = ref(null)
const selectedCIP = ref(null)
const formDialogVisible = ref(false)
const costDialogVisible = ref(false)
const transferDialogVisible = ref(false)
const isEdit = ref(false)
const currentProject = ref(null)
const costAmount = ref(0)
const costSourceId = ref(null)
const reconcilesExisting = ref(false)
const costSources = ref([])
const costLoading = ref(false)
const costLoadFailed = ref(false)
const costRequests = usePageRequestScope({ onLeave: () => { costDialogVisible.value = false } })
watch(costDialogVisible, visible => {
  if (!visible) { costRequests.start('cost'); costLoading.value = false }
}, { flush: 'sync' })
const formRef = ref(null)
const transferFormRef = ref(null)

const searchForm = reactive({
  projectCode: '',
  projectName: '',
  status: '',
})

const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0,
})

const form = reactive({
  id: null,
  projectCode: '',
  projectName: '',
  budget: 0,
  startDate: '',
  estimatedEndDate: '',
  responsible: '',
  department: '',
  notes: '',
})

const formRules = {
  projectCode: [{ required: true, message: '请输入工程编号', trigger: 'blur' }],
  projectName: [{ required: true, message: '请输入工程名称', trigger: 'blur' }],
}

const transferForm = reactive({
  assetCode: '',
  assetName: '',
  acquisitionDate: formatLocalDate(new Date()),
  usefulLife: 5,
  depreciationMethod: 'straight_line',
  salvageValue: 0,
})

const transferRules = {
  assetCode: [{ required: true, message: '请输入资产编号', trigger: 'blur' }],
  assetName: [{ required: true, message: '请输入资产名称', trigger: 'blur' }],
}

// ========== 计算属性与方法 ==========
const cipStats = computed(() => {
  const list = tableData.value || []
  let totalBudget = 0
  let totalAccumulated = 0
  let inProgressCount = 0
  list.forEach(item => {
    totalBudget += parseFloat(item.budget || 0)
    totalAccumulated += parseFloat(item.accumulatedAmount || 0)
    if (item.status === '建设中') {
      inProgressCount += 1
    }
  })
  return {
    totalCount: pagination.total || list.length,
    inProgressCount,
    totalBudget,
    totalAccumulated,
  }
})

const pageTotals = computed(() => {
  const list = tableData.value || []
  return list.reduce((acc, row) => {
    acc.count += 1
    acc.budget += parseFloat(row.budget || 0)
    acc.accumulated += parseFloat(row.accumulatedAmount || 0)
    return acc
  }, { count: 0, budget: 0, accumulated: 0 })
})

const handleRowSelect = (row) => {
  selectedCIP.value = row || null
}

const handleRowClick = (row) => {
  selectedCIP.value = row || null
}

const handleRowDblClick = (row) => {
  selectedCIP.value = row || null
  if (!row) return
  if (row.status === '建设中') {
    handleEdit(row)
  } else {
    handleAddCost(row)
  }
}

const formatMoney = (val) => {
  const num = parseFloat(val || 0)
  return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(num)
}

// formatDate 已统一引用公共实现

const getProgressPercent = (row) => {
  const budget = parseFloat(row.budget || 0)
  if (budget <= 0) return 0
  return Math.min(Math.round((parseFloat(row.accumulatedAmount || 0) / budget) * 100), 100)
}

const getProgressStatus = (row) => {
  const percent = getProgressPercent(row)
  if (percent >= 100) return 'exception'
  if (percent >= 80) return 'warning'
  return ''
}

// 加载列表数据
let cipListRequestSeq = 0
const loadData = async () => {
  const requestSeq = ++cipListRequestSeq
  loading.value = true
  try {
    const params = {
      page: pagination.page,
      limit: pagination.pageSize,
    }
    if (searchForm.projectCode) params.projectCode = searchForm.projectCode
    if (searchForm.projectName) params.projectName = searchForm.projectName
    if (searchForm.status) params.status = searchForm.status

    const response = await financeApi.assetCip.getList(params)
    if (requestSeq !== cipListRequestSeq) return
    const data = response.data
    tableData.value = data?.list || data?.items || data?.data || []
    pagination.total = data?.total || 0
    if (selectedCIP.value) {
      const found = tableData.value.find(item => item.id === selectedCIP.value.id)
      selectedCIP.value = found || null
    }
  } catch (error) {
    if (requestSeq !== cipListRequestSeq) return
    console.error('加载在建工程列表失败:', error)
    ElMessage.error('加载在建工程列表失败')
  } finally {
    if (requestSeq === cipListRequestSeq) loading.value = false
  }
}

const handleSizeChange = () => {
  pagination.page = 1
  loadData()
}

const handleSearch = () => {
  pagination.page = 1
  loadData()
}

const resetSearch = () => {
  searchForm.projectCode = ''
  searchForm.projectName = ''
  searchForm.status = ''
  handleSearch()
}

// 新建
const handleCreate = () => {
  if (submitting.value) return
  isEdit.value = false
  Object.assign(form, {
    id: null, projectCode: '', projectName: '', budget: 0,
    startDate: '', estimatedEndDate: '', responsible: '', department: '', notes: '',
  })
  formDialogVisible.value = true
}

// 编辑
const handleEdit = (row) => {
  if (submitting.value || row.status !== '建设中') return
  isEdit.value = true
  Object.assign(form, {
    id: row.id,
    projectCode: row.projectCode,
    projectName: row.projectName,
    budget: parseFloat(row.budget || 0),
    startDate: formatDate(row.startDate) === '-' ? '' : formatDate(row.startDate),
    estimatedEndDate: formatDate(row.estimatedEndDate) === '-' ? '' : formatDate(row.estimatedEndDate),
    responsible: row.responsible || '',
    department: row.department || '',
    notes: row.notes || '',
  })
  formDialogVisible.value = true
}

// 提交表单
const submitForm = async () => {
  if (submitting.value) return
  submitting.value = true
  try {
    const valid = await formRef.value?.validate().catch(() => false)
    if (!valid) return
    if (isEdit.value) {
      await financeApi.assetCip.update(form.id, { ...form })
      ElMessage.success('更新成功')
    } else {
      await financeApi.assetCip.create({ ...form })
      ElMessage.success('创建成功')
    }
    formDialogVisible.value = false
    loadData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '操作失败'))
  } finally {
    submitting.value = false
  }
}

// 删除
const handleDelete = async (row) => {
  if (submitting.value || row.status !== '建设中' || Number(row.accumulatedAmount) > 0) return
  submitting.value = true
  try {
  await ElMessageBox.confirm(`确定要删除工程 "${row.projectName}" 吗？`, '确认删除', {
    type: 'warning',
    confirmButtonText: '确定',
    cancelButtonText: '取消',
  })
      await financeApi.assetCip.delete(row.id)
      ElMessage.success('删除成功')
      loadData()
  } catch (error) {
    if (error === 'cancel' || error === 'close') return
    ElMessage.error(getApiErrorMessage(error, '删除失败'))
  } finally {
    submitting.value = false
  }
}

// 归集成本
const handleAddCost = async (row) => {
  if (submitting.value || costLoading.value) return
  const isCurrent = costRequests.start('cost')
  const wasOpen = costDialogVisible.value
  costLoading.value = true
  costLoadFailed.value = false
  costDialogVisible.value = true
  try {
    const response = await financeApi.assetCip.getDetail(row.id)
    if (!isCurrent()) return
    currentProject.value = response.data
    costSources.value = response.data?.costSources || []
    costAmount.value = 0
    costSourceId.value = null
    reconcilesExisting.value = false
  } catch (error) {
    if (!isCurrent()) return
    costLoadFailed.value = true
    ElMessage.error(getApiErrorMessage(error, '成本来源加载失败'))
    if (!wasOpen) costDialogVisible.value = false
  } finally {
    if (isCurrent()) costLoading.value = false
  }
}

const submitCost = async () => {
  if (submitting.value || costLoading.value || costLoadFailed.value || currentProject.value?.status !== '建设中') return
  if (!costSourceId.value) {
    ElMessage.warning('请选择已过账的在建工程成本凭证明细')
    return
  }
  if (!Number.isFinite(Number(costAmount.value)) || costAmount.value <= 0) {
    ElMessage.warning('请输入有效的归集金额')
    return
  }
  submitting.value = true
  try {
    await financeApi.assetCip.addCost(currentProject.value.id, {
      amount: costAmount.value,
      sourceEntryItemId: costSourceId.value,
      reconcilesExisting: reconcilesExisting.value,
    })
    ElMessage.success('成本归集成功')
    costDialogVisible.value = false
    loadData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '成本归集失败'))
  } finally {
    submitting.value = false
  }
}

// 转固
const handleTransfer = (row) => {
  if (submitting.value || row.status !== '建设中') return
  if (!(Number(row.accumulatedAmount) > 0)) {
    ElMessage.warning('请先归集实际成本后再转固')
    return
  }
  currentProject.value = row
  Object.assign(transferForm, {
    assetCode: '',
    assetName: row.projectName,
    acquisitionDate: formatLocalDate(new Date()),
    usefulLife: 5,
    depreciationMethod: 'straight_line',
    salvageValue: 0,
  })
  transferDialogVisible.value = true
}

const submitTransfer = async () => {
  if (submitting.value || currentProject.value?.status !== '建设中') return
  submitting.value = true
  try {
    const valid = await transferFormRef.value?.validate().catch(() => false)
    if (!valid) return
    if (!Number.isInteger(Number(transferForm.usefulLife)) || Number(transferForm.usefulLife) <= 0) {
      ElMessage.warning('资产使用年限必须为正整数')
      return
    }
    if (!Number.isFinite(Number(transferForm.salvageValue)) || Number(transferForm.salvageValue) < 0 || Number(transferForm.salvageValue) > Number(currentProject.value.accumulatedAmount)) {
      ElMessage.warning('资产残值必须介于0和转固成本之间')
      return
    }
    await financeApi.assetCip.transfer(currentProject.value.id, {
      assetData: { ...transferForm },
    })
    ElMessage.success('转固成功！已生成固定资产记录')
    transferDialogVisible.value = false
    loadData()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '转固失败'))
  } finally {
    submitting.value = false
  }
}

// ========== 生命周期 ==========
let activatedOnce = false
onMounted(() => {
  loadData()
  activatedOnce = true
})

onActivated(() => {
  if (activatedOnce) loadData()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(tableData, cipTableRef)
const batchActions = createFinanceBatchActions('cip', financeApi)
</script>

<style scoped>
.cip-list-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 0;
}

.stat-card {
  text-align: center;
  padding: 12px 0;
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  line-height: 1.3;
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.journal-card {
  margin-bottom: 16px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 4px;
  margin-bottom: 12px;
  gap: 12px;
}

.journal-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.journal-heading strong {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.journal-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.journal-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.journal-selection {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  padding: 8px 12px;
  background: var(--color-primary-light-9, #f0f7ff);
  border-left: 4px solid var(--el-color-primary);
  border-radius: 0 4px 4px 0;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.journal-totals {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: center;
  padding: 10px 16px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  margin-top: 12px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.search-card {
  margin-bottom: 0;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 0;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.over-budget {
  color: var(--el-color-danger);
  font-weight: bold;
}
</style>
