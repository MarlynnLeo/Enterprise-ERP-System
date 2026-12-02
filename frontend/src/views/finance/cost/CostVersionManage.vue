<!--
/**
 * CostVersionManage.vue
 * @description 成本版本序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page cost-version-manage">
    <PageHeader title="成本版本" subtitle="按周期管理标准成本的测算、提交、审核和发布">
      <template #actions>
        <el-button v-permission="'finance:cost:execute'" type="primary" :icon="Plus" @click="openCreateDialog">
          新建成本周期版本
        </el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="fetchVersions">刷新列表</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ versionStats.totalCount }}</div>
        <div class="stat-label">成本版本总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ versionStats.activeCount }}</div>
        <div class="stat-label">本页生效版本</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ versionStats.pendingCount }}</div>
        <div class="stat-label">本页待审核版本</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ versionStats.draftCount }}</div>
        <div class="stat-label">本页草稿版本</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>成本版本序时台账</strong>
          <TableInteractionHelp content="管理标准成本计算周期版本；草稿完成智能取价后提交审核，发布后生效。单击选择版本，在操作栏办理智能取价、提交与审核发布" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-radio-group v-model="filterStatus" @change="handleFilterStatusChange" size="small">
              <el-radio-button value="">全部状态</el-radio-button>
              <el-radio-button value="draft">草稿</el-radio-button>
              <el-radio-button value="pending">待审核</el-radio-button>
              <el-radio-button value="active">当前生效</el-radio-button>
              <el-radio-button value="archived">已归档</el-radio-button>
            </el-radio-group>
            <el-button
              v-permission="'finance:cost:execute'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="openCreateDialog"
            >
              新建版本
            </el-button>
            <el-button
              v-if="selectedVersion && selectedVersion.status === 'draft'"
              v-permission="'finance:cost:execute'"
              size="small"
              type="warning"
              plain
              :icon="MagicStick"
              :loading="operatingId === selectedVersion.id"
              :disabled="loading || operatingId !== null || saving"
              @click="handleGenerate(selectedVersion)"
            >
              智能取价
            </el-button>
            <el-button
              v-if="selectedVersion && selectedVersion.status === 'draft'"
              v-permission="'finance:cost:update'"
              size="small"
              type="primary"
              plain
              :icon="Check"
              :loading="operatingId === selectedVersion.id"
              :disabled="loading || operatingId !== null || saving || hasIncompleteCosts(selectedVersion)"
              @click="handleSubmit(selectedVersion)"
            >
              提交审核
            </el-button>
            <el-button
              v-if="selectedVersion && selectedVersion.status === 'pending'"
              v-permission="'finance:cost:execute'"
              size="small"
              type="success"
              plain
              :icon="DocumentChecked"
              :loading="operatingId === selectedVersion.id"
              :disabled="loading || operatingId !== null || saving || hasIncompleteCosts(selectedVersion)"
              @click="handleApprove(selectedVersion)"
            >
              审核生效
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="fetchVersions"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="fetchVersions"
            :loading="loading || saving || operatingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saving || operatingId !== null) || busy" @click="fetchVersions">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedVersion">
            <span>版本编码：<strong>{{ selectedVersion.versionNo }}</strong></span>
            <span>版本说明：<strong>{{ selectedVersion.versionName }}</strong></span>
            <span>计划生效日期：<strong>{{ formatDate(selectedVersion.effectiveDate) }}</strong></span>
            <span>发起人：<strong>{{ selectedVersion.createdBy || '-' }}</strong></span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedVersion.status)" effect="dark" size="small">
                {{ getStatusLabel(selectedVersion.status) }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ pagination.total }} 个版本</span>
        </div>
      </div>

      <!-- 提示条 -->
      <el-alert
        type="info"
        show-icon
        :closable="false"
        class="version-alert"
        title="草稿版本不影响线上核算；审核生效后会成为标准成本、差异分析和后续出库核算的成本基准。"
      />

      <!-- 主表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="versionTableRef"
          :data="versionList"
          v-loading="loading"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无成本版本数据" />
          </template>
          <el-table-column prop="versionNo" label="版本编码" width="160" />
          <el-table-column prop="versionName" label="版本说明" min-width="220" show-overflow-tooltip />
          <el-table-column prop="effectiveDate" label="计划生效日期" width="140">
            <template #default="scope">
              {{ formatDate(scope.row.effectiveDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="createdBy" label="发起人" width="120" />
          <el-table-column prop="status" label="状态" width="120" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" effect="dark" size="small">
                {{ getStatusLabel(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="成本核对" width="130" align="center">
            <template #default="scope">
              <el-tag
                v-if="['draft', 'pending'].includes(scope.row.status)"
                :type="hasIncompleteCosts(scope.row) ? 'warning' : 'info'"
                size="small"
              >
                {{ getCostLabel(scope.row) }}
              </el-tag>
              <span v-else>-</span>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页版本：<strong>{{ pageTotals.count }} 个</strong></span>
        <span>生效中：<strong>{{ pageTotals.activeCount }} 个</strong></span>
        <span>审核中：<strong>{{ pageTotals.pendingCount }} 个</strong></span>
        <span>草稿中：<strong>{{ pageTotals.draftCount }} 个</strong></span>
      </div>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="pagination.total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="fetchVersions"
        />
      </div>
    </el-card>

    <el-card v-if="selectedCostSummary" class="cost-draft-detail" shadow="never">
      <template #header>
        <strong>{{ selectedVersion.versionNo }} · 成本草稿核对明细</strong>
      </template>
      <el-alert
        :type="selectedCostSummary.generated ? (selectedCostSummary.incomplete ? 'warning' : 'success') : 'info'"
        :title="selectedCostSummary.message"
        show-icon
        :closable="false"
      />
      <p class="cost-draft-counts">
        <span>有效物料 {{ selectedCostSummary.materialCount }} 项</span>
        <span>已取价 {{ selectedCostSummary.pricedCount }} 项</span>
        <span>缺价或不完整 {{ selectedCostSummary.missingCount }} 项</span>
      </p>
      <el-table
        v-if="selectedCostSummary.generated && selectedCostSummary.missingMaterials.length"
        :data="selectedCostSummary.missingMaterials"
        border
        class="journal-table w-full"
        max-height="320"
      >
        <el-table-column prop="code" label="物料编码" min-width="160" />
        <el-table-column prop="name" label="物料名称" min-width="160" />
        <el-table-column prop="specs" label="规格型号" min-width="160" />
        <el-table-column prop="reason" label="待补齐原因" min-width="280" />
      </el-table>
      <p
        v-if="selectedCostSummary.generated && selectedCostSummary.missingCount > selectedCostSummary.missingMaterials.length"
        class="journal-hint"
      >
        当前展示前 {{ selectedCostSummary.missingMaterials.length }} 项，完整性检查覆盖全部有效物料。
      </p>
    </el-card>

    <AppDialog
      v-model="dialogVisible"
      title="新建标准成本版本"
      :show-close="!saving"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
      mode="form"
      width="500px"
    >
      <el-alert
        title="新版本会以草稿状态创建，不影响当前线上业务核算。完成测算和核对后，再提交审核并发布生效。"
        type="info"
        show-icon
        class="mb-20"
        :closable="false"
      />
      <el-form :model="form" :disabled="saving" :rules="rules" ref="formRef" label-width="120px">
        <el-form-item label="版本编码" prop="versionNo">
          <el-input v-model="form.versionNo" placeholder="留空时由后端按编码规则生成" />
        </el-form-item>
        <el-form-item label="版本说明" prop="versionName">
          <el-input v-model="form.versionName" placeholder="如：2026年第二季度标准成本核算表" />
        </el-form-item>
        <el-form-item label="计划生效日期" prop="effectiveDate">
          <el-date-picker v-model="form.effectiveDate" type="date" placeholder="选择日期" value-format="YYYY-MM-DD" class="w-full" />
        </el-form-item>
        <el-form-item label="备注说明">
          <el-input v-model="form.remark" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="dialogVisible = false">取消</el-button>
        <el-button v-permission="'finance:cost:execute'" type="primary" @click="saveVersion" :loading="saving">确认创建</el-button>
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
import { formatLocalDate } from '@/utils/format'
import { ref, reactive, computed, onMounted, onActivated } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Refresh, MagicStick, Check, DocumentChecked } from '@element-plus/icons-vue'
import { financeApi } from '@/api'
import { formatDate } from '@/utils/helpers/dateUtils'
import { parseResponseData } from '@/utils/responseParser'

const versionTableRef = ref(null)
const selectedVersion = ref(null)

const loading = ref(false)
const saving = ref(false)
const dialogVisible = ref(false)
const formRef = ref(null)
const operatingId = ref(null)

const filterStatus = ref('')
const versionList = ref([])
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(),
  total: 0
})

const form = reactive({
  versionNo: '',
  versionName: '',
  effectiveDate: '',
  remark: ''
})

const rules = {
  versionName: [{ required: true, message: '请输入版本说明', trigger: 'blur' }],
  effectiveDate: [{ required: true, message: '请选择生效日期', trigger: 'change' }]
}

const getStatusType = (status) => {
  const map = {
    draft: 'info',
    pending: 'warning',
    active: 'success',
    archived: ''
  }
  return map[status] || 'info'
}

const getStatusLabel = (status) => {
  const map = {
    draft: '草稿',
    pending: '审核中',
    active: '已生效',
    archived: '已归档'
  }
  return map[status] || status
}

const versionStats = computed(() => {
  const rows = versionList.value || []
  return {
    totalCount: pagination.total || rows.length,
    activeCount: rows.filter(r => r.status === 'active').length,
    pendingCount: rows.filter(r => r.status === 'pending').length,
    draftCount: rows.filter(r => r.status === 'draft').length
  }
})

const pageTotals = computed(() => {
  const rows = versionList.value || []
  return {
    count: rows.length,
    activeCount: rows.filter(r => r.status === 'active').length,
    pendingCount: rows.filter(r => r.status === 'pending').length,
    draftCount: rows.filter(r => r.status === 'draft').length
  }
})

const hasIncompleteCosts = (data) =>
  [false, 0, '0'].includes(data?.complete) ||
  (Array.isArray(data?.missingMaterials) && data.missingMaterials.length > 0)
const hasGeneratedCosts = (data) =>
  ![false, 0, '0'].includes(data?.costGenerated) &&
  (Boolean(data?.costGenerated) || Number(data?.insertedCount) > 0 ||
    [true, false, 0, 1, '0', '1'].includes(data?.complete))
const getCostLabel = (row) => {
  if (!hasGeneratedCosts(row)) return '未取价'
  return hasIncompleteCosts(row) ? '取价未完成' : '取价完整'
}
const getIncompleteMessage = (data) => {
  const count = Number(data?.missingCount) || data?.missingMaterials?.length || 0
  return `已保存成本草稿，取价未完成${count ? `（${count}项缺价或不完整）` : ''}，请补齐后重新取价`
}
const selectedCostSummary = computed(() => {
  const row = selectedVersion.value
  if (!row || !['draft', 'pending'].includes(row.status)) return null
  const generated = hasGeneratedCosts(row)
  const incomplete = hasIncompleteCosts(row)
  return {
    generated,
    incomplete,
    materialCount: Number(row.materialCount ?? row.insertedCount) || 0,
    pricedCount: Number(row.pricedCount) || 0,
    missingCount: Number(row.missingCount) || row.missingMaterials?.length || 0,
    missingMaterials: Array.isArray(row.missingMaterials) ? row.missingMaterials.slice(0, 100) : [],
    message: !generated
      ? '尚未生成成本明细，请先智能取价。'
      : incomplete ? getIncompleteMessage(row) : '取价完整，请核对成本后按原流程提交审核。'
  }
})
const applyGenerationResult = (row, data) => {
  const target = versionList.value.find(version => version.id === row.id) || row
  const missingMaterials = Array.isArray(data.incompleteMaterials)
    ? data.incompleteMaterials
    : Array.isArray(data.missingMaterials) ? data.missingMaterials : []
  Object.assign(target, {
    complete: !hasIncompleteCosts(data),
    costGenerated: true,
    insertedCount: Number(data.insertedCount) || 0,
    materialCount: Number(data.materialCount ?? data.insertedCount) || 0,
    pricedCount: Number(data.pricedCount) || 0,
    missingCount: Number(data.missingCount) || missingMaterials.length,
    missingMaterials: missingMaterials.slice(0, 100)
  })
  if (selectedVersion.value?.id === row.id) selectedVersion.value = target
}

function handleRowSelect(row) {
  selectedVersion.value = row || null
}

function handleRowClick(row) {
  selectedVersion.value = row || null
}

let versionsRequestSeq = 0
const fetchVersions = async () => {
  const requestSeq = ++versionsRequestSeq
  loading.value = true
  try {
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize,
      status: filterStatus.value || undefined
    }
    const res = await financeApi.cost.getCostVersions(params)
    if (requestSeq !== versionsRequestSeq) return
    const data = parseResponseData(res)
    versionList.value = data.list || []
    pagination.total = Number(data.total) || 0
    if (selectedVersion.value) {
      selectedVersion.value = versionList.value.find(v => v.id === selectedVersion.value.id) || null
    }
  } catch {
    if (requestSeq !== versionsRequestSeq) return
    versionList.value = []
    selectedVersion.value = null
    pagination.total = 0
    ElMessage.error('加载版本列表失败')
  } finally {
    if (requestSeq === versionsRequestSeq) loading.value = false
  }
}

const handleFilterStatusChange = () => {
  pagination.page = 1
  fetchVersions()
}

const handleSizeChange = () => {
  pagination.page = 1
  fetchVersions()
}

const openCreateDialog = () => {
  if (saving.value || operatingId.value !== null) return
  if (formRef.value) formRef.value.resetFields()
  form.versionNo = ''
  form.versionName = ''
  form.effectiveDate = formatLocalDate(new Date())
  form.remark = ''
  dialogVisible.value = true
}

const saveVersion = async () => {
  if (!formRef.value || saving.value || operatingId.value !== null) return
  saving.value = true
  try {
    if (!(await formRef.value.validate().catch(() => false))) return
    try {
      await financeApi.cost.createCostVersion(form)
      ElMessage.success('版本创建成功')
      dialogVisible.value = false
      await fetchVersions()
    } catch (error) {
      ElMessage.error(getApiErrorMessage(error, '创建失败'))
    }
  } finally {
    saving.value = false
  }
}

const handleGenerate = async (row) => {
  if (!row?.id || row.status !== 'draft' || loading.value || operatingId.value !== null || saving.value) return
  operatingId.value = row.id
  try {
    await ElMessageBox.confirm(
      '系统将抽取全量物料近3个月的加权采购均价，生成或覆盖此草稿版本的基础标准成本明细，是否继续？',
      '智能取价',
      { type: 'warning' }
    )
    const res = await financeApi.cost.generateCostVersion(row.id)
    const data = parseResponseData(res, {})
    applyGenerationResult(row, data)
    if (hasIncompleteCosts(data)) ElMessage.warning(getIncompleteMessage(data))
    else ElMessage.success(data.message || '测算成功')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '测算异常'))
  } finally {
    operatingId.value = null
  }
}

const handleSubmit = async (row) => {
  if (!row?.id || row.status !== 'draft' || hasIncompleteCosts(row) || loading.value || operatingId.value !== null || saving.value) return
  operatingId.value = row.id
  try {
    await ElMessageBox.confirm('确认已完成各项价格核算并提交审核？', '提交审核', { type: 'info' })
    await financeApi.cost.submitCostVersion(row.id)
    ElMessage.success('提交审核成功')
    row.status = 'pending'
    selectedVersion.value = null
    await fetchVersions()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '提交审核失败'))
  } finally {
    operatingId.value = null
  }
}

const handleApprove = async (row) => {
  if (!row?.id || row.status !== 'pending' || hasIncompleteCosts(row) || loading.value || operatingId.value !== null || saving.value) return
  operatingId.value = row.id
  try {
    await ElMessageBox.confirm(
      `审核通过“${row.versionName}”后，当前生效版本会被归档，新版本将主导后续出库核算、标准成本和差异分析。是否继续？`,
      '发布确认',
      { type: 'error', confirmButtonText: '确认生效', cancelButtonText: '取消' }
    )
    await financeApi.cost.approveCostVersion(row.id)
    ElMessage.success('新版本已生效')
    row.status = 'active'
    selectedVersion.value = null
    await fetchVersions()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '审核失败'))
  } finally {
    operatingId.value = null
  }
}

let activatedOnce = false
onMounted(() => {
  fetchVersions()
  activatedOnce = true
})

onActivated(() => {
  if (activatedOnce) fetchVersions()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(versionList, versionTableRef)
const batchActions = createFinanceBatchActions('costVersions', financeApi).map(action => {
  if (action.key === 'generate') return {
    ...action,
    description: '智能取价会保存草稿；缺价或不完整的版本将在结果中标记为未完成，补齐后可重新取价。',
    execute: async row => {
      const res = await financeApi.cost.generateCostVersion(row.id)
      const data = parseResponseData(res, {})
      applyGenerationResult(row, data)
      if (hasIncompleteCosts(data)) throw new Error(getIncompleteMessage(data))
      return res
    },
    successMessage: res => parseResponseData(res, {}).message || '取价完整'
  }
  if (action.key === 'submit') return {
    ...action,
    canRun: row => action.canRun(row) && !hasIncompleteCosts(row),
    skipReason: row => hasIncompleteCosts(row)
      ? '请补齐缺价或不完整成本并重新取价后提交审核'
      : action.skipReason(row)
  }
  return action
})
</script>

<style scoped>
.cost-version-manage {
  padding: 20px;
}

.version-alert {
  margin-bottom: 12px;
}

.cost-draft-detail {
  margin-top: 16px;
}

.cost-draft-counts {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  color: var(--el-text-color-regular);
  font-size: 13px;
}

.mb-20 {
  margin-bottom: 20px;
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
  flex-wrap: wrap;
  gap: 8px;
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
  flex-wrap: wrap;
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

.pagination-container {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}

</style>
