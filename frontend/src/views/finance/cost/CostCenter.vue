<!--
/**
 * CostCenter.vue
 * @description 成本中心序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page cost-center-container">
    <PageHeader title="成本中心" subtitle="管理企业成本中心架构与成本归集分析">
      <template #actions>
        <el-button v-permission="'finance:cost:create'" type="primary" :icon="Plus" :disabled="saving || deletingId !== null || batchBusy" @click="showCreateDialog">新增成本中心</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadCostCenters">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ centerStats.totalCount }}</div>
        <div class="stat-label">成本中心总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ centerStats.productionCount }}</div>
        <div class="stat-label">生产部门中心</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ centerStats.otherCount }}</div>
        <div class="stat-label">服务/管理中心</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ centerStats.activeCount }}</div>
        <div class="stat-label">正常启用中心</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <el-tabs v-model="activeTab">
        <!-- 成本中心列表 -->
        <el-tab-pane label="成本中心台账" name="centers">
          <!-- 序时簿工具栏 -->
          <div class="journal-toolbar">
            <div class="journal-heading">
              <strong>成本中心序时台账</strong>
              <TableInteractionHelp content="管理企业成本中心及成本归集主体。单击行选中成本中心，双击快速打开编辑对话框" />
            </div>
            <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
              <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
                <el-button
                  v-permission="'finance:cost:create'"
                  type="primary"
                  size="small"
                  :icon="Plus"
                  :disabled="saving || deletingId !== null || batchBusy" @click="showCreateDialog"
                >
                  新增成本中心
                </el-button>
                <el-button
                  v-if="selectedCenter"
                  v-permission="'finance:cost:update'"
                  size="small"
                  :icon="Edit"
                  :disabled="saving || deletingId !== null" @click="editCenter(selectedCenter)"
                >
                  编辑
                </el-button>
                <el-button
                  v-if="selectedCenter"
                  type="info"
                  plain
                  size="small"
                  :icon="DataAnalysis"
                  @click="viewReport(selectedCenter)"
                >
                  归集报表
                </el-button>
                <el-button
                  v-if="selectedCenter"
                  v-permission="'finance:cost:delete'"
                  type="danger"
                  plain
                  size="small"
                  :icon="Delete"
                  :disabled="selectedCenter.taskCount > 0 || saving || deletingId !== null"
                  :loading="deletingId === selectedCenter.id"
                  :title="selectedCenter.taskCount > 0 ? '该中心有关联任务，不可删除' : ''"
                  @click="deleteCenter(selectedCenter)"
                >
                  删除
                </el-button>
                <el-button
                  size="small"
                  :icon="Refresh"
                  :disabled="loading"
                  @click="loadCostCenters"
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
              <template v-if="selectedCenter">
                <span>编码：<strong>{{ selectedCenter.code }}</strong></span>
                <span>名称：<strong>{{ selectedCenter.name }}</strong></span>
                <span>关联部门：<strong>{{ selectedCenter.departmentName || '-' }}</strong></span>
                <span>
                  类型：
                  <el-tag :type="getTypeColor(selectedCenter.type)" size="small">
                    {{ getTypeName(selectedCenter.type) }}
                  </el-tag>
                </span>
                <span>负责人：<strong>{{ selectedCenter.manager || '-' }}</strong></span>
                <span>关联任务数：<strong>{{ selectedCenter.taskCount || 0 }}</strong></span>
                <span>
                  状态：
                  <el-tag :type="selectedCenter.isActive ? 'success' : 'info'" size="small">
                    {{ selectedCenter.isActive ? '启用' : '停用' }}
                  </el-tag>
                </span>
              </template>
              <span class="journal-count">共 {{ costCenters.length }} 个中心</span>
            </div>
          </div>

          <!-- 主表格（彻底移除可见操作列） -->
          <div class="table-container">
            <el-table
              ref="centerTableRef"
              :data="costCenters"
              border
              stripe
              highlight-current-row
              v-loading="loading"
              row-key="id"
              class="journal-table table-row-click w-full"
              @current-change="handleRowSelect"
              @row-click="handleRowClick"
              @row-dblclick="handleRowDblClick"
              @selection-change="onBatchSelectionChange"
            >
              <el-table-column type="selection" width="45" fixed="left" :selectable="() => (!loading) && !batchBusy" />
              <template #empty>
                <EmptyState description="暂无成本中心数据" />
              </template>
              <el-table-column prop="code" label="编码" width="150" />
              <el-table-column prop="name" label="名称" width="180" />
              <el-table-column prop="parentName" label="上级中心" width="180">
                <template #default="scope">{{ scope.row.parentName || '-' }}</template>
              </el-table-column>
              <el-table-column prop="departmentName" label="关联部门" width="180">
                <template #default="scope">
                  <span v-if="scope.row.departmentName">
                    <el-icon><OfficeBuilding /></el-icon>
                    {{ scope.row.departmentName }}
                  </span>
                  <span v-else class="text-muted">-</span>
                </template>
              </el-table-column>
              <el-table-column prop="type" label="类型" width="120">
                <template #default="scope">
                  <el-tag :type="getTypeColor(scope.row.type)" size="small">{{ getTypeName(scope.row.type) }}</el-tag>
                </template>
              </el-table-column>
              <el-table-column prop="manager" label="负责人" width="130" />
              <el-table-column prop="taskCount" label="关联任务" width="110" align="center" />
              <el-table-column prop="isActive" label="状态" width="100" align="center">
                <template #default="scope">
                  <el-tag :type="scope.row.isActive ? 'success' : 'info'" size="small">
                    {{ scope.row.isActive ? '启用' : '停用' }}
                  </el-tag>
                </template>
              </el-table-column>

            </el-table>
          </div>

          <!-- 动态合计栏 -->
          <div class="journal-totals">
            <span>成本中心总计：<strong>{{ pageTotals.count }} 个</strong></span>
            <span>关联任务总数：<strong>{{ pageTotals.taskCount }} 项</strong></span>
          </div>
        </el-tab-pane>

        <!-- 成本归集报表 -->
        <el-tab-pane label="成本归集报表" name="report">
          <div class="report-toolbar">
            <el-date-picker
              v-model="reportDateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              value-format="YYYY-MM-DD"
              style="width: 280px; margin-right: 10px;"
            />
            <el-button type="primary" @click="loadCostReport">查询报表</el-button>
          </div>
          <el-table :data="costReport" border stripe v-loading="reportLoading" show-summary class="w-full">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="code" label="成本中心编码" width="220" />
            <el-table-column prop="name" label="成本中心名称" width="220" />
            <el-table-column prop="type" label="类型" width="110">
              <template #default="scope">
                <el-tag size="small" :type="getTypeColor(scope.row.type)">{{ getTypeName(scope.row.type) }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="materialCost" label="材料成本" width="180" align="right">
              <template #default="scope">{{ formatCurrency(scope.row.materialCost) }}</template>
            </el-table-column>
            <el-table-column prop="laborCost" label="人工成本" width="180" align="right">
              <template #default="scope">{{ formatCurrency(scope.row.laborCost) }}</template>
            </el-table-column>
            <el-table-column prop="overheadCost" label="制造费用" width="180" align="right">
              <template #default="scope">{{ formatCurrency(scope.row.overheadCost) }}</template>
            </el-table-column>
            <el-table-column prop="totalCost" label="总成本" width="180" align="right">
              <template #default="scope">
                <span class="text-primary font-weight-700">{{ formatCurrency(scope.row.totalCost) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="taskCount" label="任务数" min-width="120" align="center" />
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 成本中心编辑对话框 -->
    <AppDialog
      v-model="centerDialogVisible"
      :title="isEdit ? '编辑成本中心' : '新增成本中心'"
      mode="form"
      width="500px"
    >
      <el-form :model="centerForm" :rules="centerRules" ref="centerFormRef" label-width="100px">
        <el-form-item label="编码" prop="code">
          <el-input v-model="centerForm.code" :disabled="isEdit" placeholder="如: CC-PRD-01" maxlength="20" show-word-limit />
        </el-form-item>
        <el-form-item label="名称" prop="name">
          <el-input v-model="centerForm.name" placeholder="成本中心名称" maxlength="100" show-word-limit />
        </el-form-item>
        <el-form-item label="类型" prop="type">
          <el-select v-model="centerForm.type" class="w-full">
            <el-option label="生产部门" value="production" />
            <el-option label="服务部门" value="service" />
            <el-option label="管理部门" value="administration" />
          </el-select>
        </el-form-item>
        <el-form-item label="上级中心">
          <el-select v-model="centerForm.parentId" clearable class="w-full">
            <el-option v-for="c in centerOptions" :key="c.id" :label="`${c.code} - ${c.name}`" :value="c.id" />
          </el-select>
        </el-form-item>
        <el-form-item label="负责人">
          <el-input v-model="centerForm.manager" placeholder="负责人姓名" maxlength="50" show-word-limit />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="centerForm.description" type="textarea" :rows="3" placeholder="成本中心描述" />
        </el-form-item>
        <el-form-item label="状态">
          <el-switch v-model="centerForm.isActive" active-text="启用" inactive-text="停用" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="centerDialogVisible = false">取消</el-button>
        <el-button v-permission="isEdit ? 'finance:cost:update' : 'finance:cost:create'" type="primary" @click="saveCenter" :loading="saving">保存</el-button>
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
import { ref, reactive, computed, onMounted, onActivated } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, OfficeBuilding, Edit, DataAnalysis, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
import { formatCurrency } from '@/utils/helpers/formatters'
import { parseListData, parseResponseData } from '@/utils/responseParser'

const centerTableRef = ref(null)
const selectedCenter = ref(null)

const activeTab = ref('centers')
const loading = ref(false)
const reportLoading = ref(false)
const saving = ref(false)
const deletingId = ref(null)

// 成本中心数据
const costCenters = ref([])
const flattenCenterRows = (source, parent = null) => (Array.isArray(source) ? source : []).flatMap(center => {
  const row = {
    ...center,
    parentId: center.parentId ?? parent?.id ?? null,
    parentName: center.parentName || parent?.name || ''
  }
  delete row.children
  delete row.hasChildren
  return [row, ...flattenCenterRows(center.children, row)]
})
const centerOptions = ref([])
const centerDialogVisible = ref(false)
const isEdit = ref(false)
const centerFormRef = ref(null)
const centerForm = reactive({
  id: null,
  code: '',
  name: '',
  type: 'production',
  parentId: null,
  manager: '',
  description: '',
  isActive: true
})

const centerRules = {
  code: [
    { required: true, message: '请输入编码', trigger: 'blur' },
    { max: 20, message: '编码长度不能超过20个字符', trigger: 'blur' }
  ],
  name: [
    { required: true, message: '请输入名称', trigger: 'blur' },
    { max: 100, message: '名称长度不能超过100个字符', trigger: 'blur' }
  ],
  type: [{ required: true, message: '请选择类型', trigger: 'change' }]
}

// 成本报表数据
const costReport = ref([])
const reportDateRange = ref([])

const centerStats = computed(() => {
  const rows = costCenters.value || []
  return {
    totalCount: rows.length,
    productionCount: rows.filter(r => r.type === 'production').length,
    otherCount: rows.filter(r => r.type !== 'production').length,
    activeCount: rows.filter(r => r.isActive).length
  }
})

const pageTotals = computed(() => {
  const rows = costCenters.value || []
  return {
    count: rows.length,
    taskCount: rows.reduce((sum, r) => sum + (Number(r.taskCount) || 0), 0)
  }
})

function handleRowSelect(row) {
  selectedCenter.value = row || null
}

function handleRowClick(row) {
  selectedCenter.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    editCenter(row)
  }
}

// 加载成本中心列表
let costCentersRequestSeq = 0
const loadCostCenters = async () => {
  const requestSeq = ++costCentersRequestSeq
  loading.value = true
  try {
    const res = await financeApi.cost.getCostCenters()
    if (requestSeq !== costCentersRequestSeq) return
    costCenters.value = flattenCenterRows(parseListData(res, { enableLog: false }))
    if (selectedCenter.value) {
      selectedCenter.value = costCenters.value.find(c => c.id === selectedCenter.value.id) || null
    }
  } catch (error) {
    if (requestSeq !== costCentersRequestSeq) return
    console.error('加载成本中心失败:', error)
    ElMessage.error('加载成本中心失败')
  } finally {
    if (requestSeq === costCentersRequestSeq) loading.value = false
  }
}

// 加载成本中心选项
const loadCenterOptions = async () => {
  try {
    const res = await financeApi.cost.getCostCenterOptions()
    centerOptions.value = parseResponseData(res, [])
  } catch (error) {
    console.error('加载成本中心选项失败:', error)
  }
}

// 加载成本报表
const loadCostReport = async () => {
  reportLoading.value = true
  try {
    const params = {}
    if (reportDateRange.value && reportDateRange.value.length === 2) {
      params.startDate = reportDateRange.value[0]
      params.endDate = reportDateRange.value[1]
    }
    const res = await financeApi.cost.getCostCenterReport(params)
    costReport.value = parseResponseData(res, [])
  } catch (error) {
    console.error('加载成本报表失败:', error)
    ElMessage.error('加载成本报表失败')
  } finally {
    reportLoading.value = false
  }
}

// 显示新增成本中心对话框
const showCreateDialog = () => {
  if (saving.value || deletingId.value !== null || batchBusy.value) return
  isEdit.value = false
  Object.assign(centerForm, { id: null, code: '', name: '', type: 'production', parentId: null, manager: '', description: '', isActive: true })
  centerDialogVisible.value = true
}

// 编辑成本中心
const editCenter = (row) => {
  if (saving.value || deletingId.value !== null || batchBusy.value) return
  isEdit.value = true
  Object.assign(centerForm, { ...row, isActive: !!row.isActive })
  centerDialogVisible.value = true
}

// 保存成本中心
const saveCenter = async () => {
  if (!centerFormRef.value || saving.value || deletingId.value !== null || batchBusy.value) return
  try {
    await centerFormRef.value.validate()
    saving.value = true
    if (isEdit.value) {
      await financeApi.cost.updateCostCenter(centerForm.id, centerForm)
      ElMessage.success('更新成功')
    } else {
      await financeApi.cost.createCostCenter(centerForm)
      ElMessage.success('创建成功')
    }
    centerDialogVisible.value = false
    loadCostCenters()
    loadCenterOptions()
  } catch (error) {
    console.error('保存失败:', error)
    ElMessage.error(getApiErrorMessage(error, '保存失败'))
  } finally {
    saving.value = false
  }
}

// 删除成本中心
const deleteCenter = async (row) => {
  if (!row?.id || saving.value || deletingId.value !== null || batchBusy.value) return
  deletingId.value = row.id
  try {
    await ElMessageBox.confirm(`确定删除成本中心 "${row.name}" 吗？`, '确认删除', { type: 'warning' })
    await financeApi.cost.deleteCostCenter(row.id)
    ElMessage.success('删除成功')
    loadCostCenters()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(getApiErrorMessage(error, '删除失败'))
    }
  } finally {
    deletingId.value = null
  }
}

// 查看成本报表
const viewReport = (_row) => {
  activeTab.value = 'report'
  loadCostReport()
}

// 工具函数
const getTypeName = (type) => ({ production: '生产', service: '服务', administration: '管理' }[type] || type)
const getTypeColor = (type) => ({ production: 'success', service: 'primary', administration: 'warning' }[type] || 'info')

// 初始化
let activatedOnce = false
onMounted(() => {
  loadCostCenters()
  loadCenterOptions()
  activatedOnce = true
})

onActivated(() => {
  if (!activatedOnce) return
  loadCostCenters()
  loadCenterOptions()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(costCenters, centerTableRef)
const batchActions = createFinanceBatchActions('costCenters', financeApi)
const refreshFinanceBatch = () => Promise.all([loadCostCenters(), loadCenterOptions()])
</script>

<style scoped>
.cost-center-container {
  padding: 20px;
}

.report-toolbar {
  margin-bottom: 15px;
}

.font-weight-700 {
  font-weight: 700;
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
