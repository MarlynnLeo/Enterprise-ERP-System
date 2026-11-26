<!--
/**
 * ActivityBasedCosting.vue
 * @description 作业成本法(ABC)序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page abc-container">
    <!-- 页面标题 -->
    <PageHeader title="作业成本法(ABC)" subtitle="作业定义管理 / 成本动因配置 / ABC成本分配">
      <template #actions>
        <el-button v-if="canCreateActivity" v-permission="'finance:cost:create'" type="primary" :icon="Plus" :disabled="saving || deletingId !== null" @click="showAddDialog">
          新增作业
        </el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadActivities">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ activityStats.totalCount }}</div>
        <div class="stat-label">作业定义总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ formatCurrency(activityStats.totalCostPool) }}</div>
        <div class="stat-label">成本池总额</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ activityStats.activeCount }}</div>
        <div class="stat-label">正常启用作业</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(activityStats.totalAllocated) }}</div>
        <div class="stat-label">已分配成本总计</div>
      </el-card>
    </div>

    <!-- 主内容区 -->
    <el-card class="data-card journal-card" shadow="never">
      <el-tabs v-model="activeTab">
        <!-- 作业管理 -->
        <el-tab-pane label="作业台账" name="activities">
          <!-- 序时簿工具栏 -->
          <div class="journal-toolbar">
            <div class="journal-heading">
              <strong>作业定义序时台账</strong>
              <TableInteractionHelp content="管理作业成本池与动因分配率。单击行选中作业，双击快速打开编辑对话框" />
            </div>
            <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
              <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
                <el-button
                  v-if="canCreateActivity"
                  v-permission="'finance:cost:create'"
                  type="primary"
                  size="small"
                  :icon="Plus"
                  :disabled="saving || deletingId !== null"
                  @click="showAddDialog"
                >
                  新增作业
                </el-button>
                <el-button
                  v-if="selectedActivity && canUpdateActivity"
                  v-permission="'finance:cost:update'"
                  size="small"
                  :icon="Edit"
                  :disabled="saving || deletingId !== null"
                  @click="editActivity(selectedActivity)"
                >
                  编辑
                </el-button>
                <el-button
                  v-if="selectedActivity"
                  v-permission="'finance:cost:delete'"
                  type="danger"
                  plain
                  size="small"
                  :icon="Delete"
                  :loading="deletingId === selectedActivity.id"
                  :disabled="saving"
                  @click="deleteActivity(selectedActivity)"
                >
                  删除
                </el-button>
                <el-button
                  size="small"
                  :icon="Refresh"
                  :disabled="loading"
                  @click="loadActivities"
                >
                  刷新
                </el-button>
              </div>
              <BatchActionBar
                v-show="checkedRows.length > 1"
                :rows="checkedRows"
                :actions="batchActions"
                :refresh="refreshFinanceBatch"
                :loading="loading || saving || deletingId !== null"
                @complete="handleBatchComplete"
                @busy-change="onBatchBusyChange"
              >
                <template #default="{ busy }">
                  <span>已勾选 {{ checkedRows.length }} 条</span>
                  <el-button size="small" :disabled="(loading || saving || deletingId !== null) || busy" @click="refreshFinanceBatch">刷新</el-button>
                </template>
              </BatchActionBar>
            </div>
            <div tabindex="0" class="journal-selection" aria-live="polite">
              <template v-if="selectedActivity">
                <span>作业编码：<strong>{{ selectedActivity.code }}</strong></span>
                <span>作业名称：<strong>{{ selectedActivity.name }}</strong></span>
                <span>成本池：<strong>{{ formatCurrency(selectedActivity.costPool) }}</strong></span>
                <span>成本动因：<strong>{{ getDriverTypeLabel(selectedActivity.costDriverType) }}</strong></span>
                <span>分配率：<strong>{{ selectedActivity.driverRate }}</strong></span>
                <span>
                  状态：
                  <el-tag :type="String(selectedActivity.status) === '1' ? 'success' : 'info'" size="small">
                    {{ String(selectedActivity.status) === '1' ? '启用' : '禁用' }}
                  </el-tag>
                </span>
              </template>
              <span class="journal-count">共 {{ activityList.length }} 个作业</span>
            </div>
          </div>

          <!-- 主表格（彻底移除可见操作列） -->
          <div class="table-container">
            <el-table
              ref="activityTableRef"
              :data="activityList"
              border
              stripe
              highlight-current-row
              v-loading="loading"
              class="journal-table table-row-click w-full"
              @current-change="handleRowSelect"
              @row-click="handleRowClick"
              @row-dblclick="handleRowDblClick"
              @selection-change="onBatchSelectionChange"
            >
              <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
              <template #empty>
                <EmptyState description="暂无作业定义数据" />
              </template>
              <el-table-column prop="code" label="作业编码" width="130" />
              <el-table-column prop="name" label="作业名称" width="160" />
              <el-table-column prop="description" label="描述" min-width="200" show-overflow-tooltip />
              <el-table-column label="成本池" width="140" align="right">
                <template #default="{ row }">
                  {{ formatCurrency(row.costPool) }}
                </template>
              </el-table-column>
              <el-table-column label="成本动因" width="120" align="center">
                <template #default="{ row }">
                  <el-tag size="small">{{ getDriverTypeLabel(row.costDriverType) }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column label="分配率" width="120" align="right">
                <template #default="{ row }">
                  {{ row.driverRate }}
                </template>
              </el-table-column>
              <el-table-column label="状态" width="90" align="center">
                <template #default="{ row }">
                  <el-tag :type="String(row.status) === '1' ? 'success' : 'info'" size="small">
                    {{ String(row.status) === '1' ? '启用' : '禁用' }}
                  </el-tag>
                </template>
              </el-table-column>

            </el-table>
          </div>

          <!-- 动态合计栏 -->
          <div class="journal-totals">
            <span>当前作业总数：<strong>{{ pageTotals.count }} 个</strong></span>
            <span>成本池总额：<strong>{{ formatCurrency(pageTotals.costPool) }}</strong></span>
          </div>
        </el-tab-pane>

        <!-- ABC汇总报表 -->
        <el-tab-pane label="ABC汇总报表" name="summary">
          <div class="table-container">
            <el-table :data="summaryList" border stripe v-loading="summaryLoading" class="w-full">
              <el-table-column type="selection" width="45" fixed="left" />
              <el-table-column prop="code" label="作业编码" width="130" />
              <el-table-column prop="name" label="作业名称" width="160" />
              <el-table-column label="成本池" width="140" align="right">
                <template #default="{ row }">
                  {{ formatCurrency(row.costPool) }}
                </template>
              </el-table-column>
              <el-table-column label="成本动因" width="130" align="center">
                <template #default="{ row }">
                  {{ getDriverTypeLabel(row.costDriverType) }}
                </template>
              </el-table-column>
              <el-table-column label="动因总量" width="120" align="right">
                <template #default="{ row }">
                  {{ row.totalDriverQuantity }}
                </template>
              </el-table-column>
              <el-table-column label="已分配成本" width="150" align="right">
                <template #default="{ row }">
                  <span class="allocated-cost">{{ formatCurrency(row.totalAllocatedCost) }}</span>
                </template>
              </el-table-column>
              <el-table-column prop="productCount" label="关联产品数" min-width="120" align="center" />
            </el-table>
          </div>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      :close-on-click-modal="!saving"
      :title="isEdit ? '编辑作业' : '新增作业'"
      mode="form"
      width="500px"
    >
      <el-form :model="form" :rules="rules" ref="formRef" label-width="100px" :disabled="saving">
        <el-form-item label="作业编码" prop="code">
          <el-input v-model="form.code" placeholder="如 ACT001" />
        </el-form-item>
        <el-form-item label="作业名称" prop="name">
          <el-input v-model="form.name" placeholder="如 机器加工" />
        </el-form-item>
        <el-form-item label="描述" prop="description">
          <el-input v-model="form.description" type="textarea" :rows="2" />
        </el-form-item>
        <el-form-item label="成本池" prop="costPool">
          <el-input-number v-model="form.costPool" :min="0" :precision="2" class="w-full" />
        </el-form-item>
        <el-form-item label="成本动因" prop="costDriverType">
          <el-select v-model="form.costDriverType" class="w-full">
            <el-option
              v-for="item in driverTypes"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="分配率" prop="driverRate">
          <el-input-number v-model="form.driverRate" :min="0" :precision="4" class="w-full" />
        </el-form-item>
        <el-form-item label="状态" prop="status">
          <el-switch v-model="form.status" :active-value="1" :inactive-value="0" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="dialogVisible = false">取消</el-button>
        <el-button
          v-if="isEdit ? canUpdateActivity : canCreateActivity"
          v-permission="isEdit ? 'finance:cost:update' : 'finance:cost:create'"
          type="primary"
          :loading="saving"
          @click="submitForm"
        >确定</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, onMounted, onActivated } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Edit, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
import { formatCurrency } from '@/utils/helpers/formatters'
import { parseResponseData } from '@/utils/responseParser'
import { useAuthStore } from '@/stores/auth'
import { MATERIAL_PRICE_UPDATE_PERMISSIONS } from '@/utils/priceVisibility'

const authStore = useAuthStore()
const canMaintainPrices = computed(() => MATERIAL_PRICE_UPDATE_PERMISSIONS.some(code => authStore.hasPermission(code)))
const canCreateActivity = computed(() => authStore.hasPermission('finance:cost:create') && canMaintainPrices.value)
const canUpdateActivity = computed(() => authStore.hasPermission('finance:cost:update') && canMaintainPrices.value)

const activityTableRef = ref(null)
const selectedActivity = ref(null)

// 数据
const activeTab = ref('activities')
const activityList = ref([])
const summaryList = ref([])
const loading = ref(false)
const summaryLoading = ref(false)
const saving = ref(false)
const deletingId = ref(null)
const dialogVisible = ref(false)
const isEdit = ref(false)
const formRef = ref(null)

const driverTypes = ref([
  { value: 'machine_hours', label: '机器工时' },
  { value: 'labor_hours', label: '人工工时' },
  { value: 'units', label: '生产数量' },
  { value: 'transactions', label: '作业次数' },
  { value: 'area', label: '占用面积' }
])

const form = ref({
  id: null,
  code: '',
  name: '',
  description: '',
  costPool: 0,
  costDriverType: 'labor_hours',
  driverRate: 0,
  status: 1
})

const rules = {
  code: [{ required: true, whitespace: true, message: '请输入作业编码', trigger: 'blur' }],
  name: [{ required: true, whitespace: true, message: '请输入作业名称', trigger: 'blur' }],
  costDriverType: [{ type: 'enum', enum: driverTypes.value.map(item => item.value), required: true, message: '请选择成本动因', trigger: 'change' }],
  costPool: [{ validator: (_rule, value, callback) => callback(Number.isFinite(value) && value >= 0 ? undefined : new Error('成本池必须为非负金额')), trigger: 'change' }],
  driverRate: [{ validator: (_rule, value, callback) => callback(Number.isFinite(value) && value >= 0 ? undefined : new Error('分配率必须为非负数')), trigger: 'change' }],
}

const activityStats = computed(() => {
  const rows = activityList.value || []
  const sumRows = summaryList.value || []
  return {
    totalCount: rows.length,
    totalCostPool: rows.reduce((sum, r) => sum + (Number(r.costPool) || 0), 0),
    activeCount: rows.filter(r => String(r.status) === '1').length,
    totalAllocated: sumRows.reduce((sum, r) => sum + (Number(r.totalAllocatedCost) || 0), 0)
  }
})

const pageTotals = computed(() => {
  const rows = activityList.value || []
  return {
    count: rows.length,
    costPool: rows.reduce((sum, r) => sum + (Number(r.costPool) || 0), 0)
  }
})

function handleRowSelect(row) {
  selectedActivity.value = row || null
}

function handleRowClick(row) {
  selectedActivity.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    editActivity(row)
  }
}

// 获取动因类型标签
const getDriverTypeLabel = (type) => {
  const item = driverTypes.value.find(d => d.value === type)
  return item ? item.label : type
}

// 加载作业列表
let activitiesRequestSeq = 0
const loadActivities = async () => {
  const requestSeq = ++activitiesRequestSeq
  loading.value = true
  try {
    const res = await financeApi.cost.getActivities()
    if (requestSeq !== activitiesRequestSeq) return
    activityList.value = parseResponseData(res, [])
    if (selectedActivity.value) {
      selectedActivity.value = activityList.value.find(a => a.id === selectedActivity.value.id) || null
    }
  } catch (error) {
    if (requestSeq !== activitiesRequestSeq) return
    console.error('加载作业列表失败:', error)
    ElMessage.error('加载作业列表失败')
  } finally {
    if (requestSeq === activitiesRequestSeq) loading.value = false
  }
}

// 加载汇总报表
const loadSummary = async () => {
  summaryLoading.value = true
  try {
    const res = await financeApi.cost.getActivitySummary()
    summaryList.value = parseResponseData(res, [])
  } catch (error) {
    console.error('加载汇总报表失败:', error)
    ElMessage.error(getApiErrorMessage(error, '加载汇总报表失败'))
  } finally {
    summaryLoading.value = false
  }
}

// 显示新增对话框
const showAddDialog = () => {
  if (!canCreateActivity.value || saving.value || deletingId.value !== null) return
  isEdit.value = false
  form.value = {
    id: null,
    code: '',
    name: '',
    description: '',
    costPool: 0,
    costDriverType: 'labor_hours',
    driverRate: 0,
    status: 1
  }
  dialogVisible.value = true
}

// 编辑作业
const editActivity = (row) => {
  if (!canUpdateActivity.value || !row?.id || saving.value || deletingId.value !== null) return
  isEdit.value = true
  form.value = {
    ...row,
    costPool: parseFloat(row.costPool) || 0,
    costDriverType: row.costDriverType || 'labor_hours',
    driverRate: parseFloat(row.driverRate) || 0,
    status: Number(row.status ?? 1)
  }
  dialogVisible.value = true
}

// 删除作业
const deleteActivity = async (row) => {
  if (!row?.id || saving.value || deletingId.value !== null) return
  deletingId.value = row.id
  try {
    await ElMessageBox.confirm(`确定删除作业"${row.name}"吗？`, '提示', {
      type: 'warning'
    })
    await financeApi.cost.deleteActivity(row.id)
    ElMessage.success('删除成功')
    if (selectedActivity.value?.id === row.id) selectedActivity.value = null
    activityList.value = activityList.value.filter(item => item.id !== row.id)
    await Promise.all([loadActivities(), loadSummary()])
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '删除失败'))
    }
  } finally {
    deletingId.value = null
  }
}

// 提交表单
const submitForm = async () => {
  if (!(isEdit.value ? canUpdateActivity.value : canCreateActivity.value)) return
  if (saving.value || deletingId.value !== null || !formRef.value) return
  saving.value = true
  try {
    if (await formRef.value.validate() === false) return
    const payload = { ...form.value, code: form.value.code.trim(), name: form.value.name.trim() }
    if (isEdit.value) {
      await financeApi.cost.updateActivity(form.value.id, payload)
      ElMessage.success('更新成功')
    } else {
      await financeApi.cost.createActivity(payload)
      ElMessage.success('创建成功')
    }
    dialogVisible.value = false
    loadActivities()
    loadSummary()
  } catch (error) {
    if (error !== false && !error?.fields) {
      ElMessage.error(getApiErrorMessage(error, '操作失败'))
    }
  } finally {
    saving.value = false
  }
}

// 初始化
let activatedOnce = false
onMounted(() => {
  loadActivities()
  loadSummary()
  activatedOnce = true
})

onActivated(() => {
  if (!activatedOnce) return
  loadActivities()
  loadSummary()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(activityList, activityTableRef)
const batchActions = createFinanceBatchActions('activities', financeApi)
const refreshFinanceBatch = () => Promise.all([loadActivities(), loadSummary()])
</script>

<style scoped>
.abc-container {
  padding: 20px;
}

.allocated-cost {
  color: var(--el-color-success);
  font-weight: bold;
}

.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 12px 8px;
}

.stat-value {
  font-size: 22px;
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
  margin-top: 12px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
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
  align-items: center;
  gap: 8px;
}

.journal-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 12px;
  margin-bottom: 10px;
  background-color: var(--el-color-primary-light-9);
  border-radius: 4px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.journal-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.table-container {
  overflow-x: auto;
}

.journal-table :deep(.el-table__row) {
  cursor: pointer;
}

.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

</style>
