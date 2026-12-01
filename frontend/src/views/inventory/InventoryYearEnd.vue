<template>
  <div class="module-page year-end-container">
    <PageHeader title="年度库存结存" subtitle="执行年度库存结存、冻结和查看明细" />

    <!-- 操作区域 -->
    <FinanceQueryCard
      search-label="查询状态"
      :search-loading="statusLoading"
      @search="fetchStatus"
      @reset="resetYearEndQuery"
    >
      <template #basic>
        <el-form-item label="会计年度">
          <el-date-picker
            v-model="selectedYear"
            type="year"
            placeholder="选择年度"
            format="YYYY"
            value-format="YYYY"
            @change="handleYearChange"
          />
        </el-form-item>
      </template>
      <template #actions>
        <el-button @click="handlePreview" :loading="previewLoading">
          预览结存
        </el-button>
        <el-button type="success" @click="handleExecute" :disabled="statusInfo.isFrozen" :loading="executeLoading"
          v-permission="'inventory:stock:adjust'">
          执行结存
        </el-button>
        <el-button type="warning" @click="handleFreeze" :disabled="!statusInfo.hasRecords || statusInfo.isFrozen" :loading="freezeLoading"
          v-permission="'inventory:stock:adjust'">
          冻结结存
        </el-button>
        <el-button type="danger" plain @click="handleUnfreeze" :disabled="!statusInfo.isFrozen" :loading="unfreezeLoading"
          v-permission="'inventory:stock:adjust'">
          反冻结
        </el-button>
        <el-button v-if="canExportYearEnd" type="info" @click="handleExport" :disabled="!statusInfo.hasRecords">
          导出报表
        </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 结存状态 -->
    <div class="statistics-row" v-if="statusInfo.hasRecords">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statusInfo.totalRecords }}</div>
        <div class="stat-label">结存记录数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">
          <el-tag :type="statusInfo.isFrozen ? 'danger' : 'success'" size="large">
            {{ statusInfo.isFrozen ? '已冻结' : '未冻结' }}
          </el-tag>
        </div>
        <div class="stat-label">冻结状态</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatNumber(statusInfo.summary?.openingQuantity) }}</div>
        <div class="stat-label">期初总数量</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatNumber(statusInfo.summary?.inboundQuantity) }}</div>
        <div class="stat-label">入库总数量</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatNumber(statusInfo.summary?.outboundQuantity) }}</div>
        <div class="stat-label">出库总数量</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatNumber(statusInfo.summary?.closingQuantity) }}</div>
        <div class="stat-label">期末总数量</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(statusInfo.summary?.closingValue) }}</div>
        <div class="stat-label">期末总金额</div>
      </el-card>
    </div>

    <!-- 无记录提示 -->
    <el-card v-if="statusLoaded && !statusInfo.hasRecords" class="empty-card">
      <EmptyState description="该年度尚未执行库存结存">
        <el-button type="primary" @click="handleExecute"
          v-permission="'inventory:stock:adjust'">立即执行结存</el-button>
      </EmptyState>
    </el-card>

    <!-- 结存明细表格 -->
    <el-card class="data-card" v-if="statusInfo.hasRecords">
      <h3 class="card-title">{{ selectedYear }}年度结存明细</h3>
      <el-table
        :data="balanceList"
        border
        class="w-full journal-table"
        v-loading="listLoading"
        show-summary
        :summary-method="getYearEndSummary"
      >
        <el-table-column type="selection" width="45" fixed="left" />
        <el-table-column prop="materialCode" label="物料编码" width="140" />
        <el-table-column prop="materialName" label="物料名称" width="200" />
        <el-table-column prop="specification" label="规格" width="200" />
        <el-table-column prop="unitName" label="单位" width="60" />
        <el-table-column prop="locationName" label="仓库" width="100" />
        <el-table-column label="期初">
          <el-table-column prop="openingQuantity" label="数量" width="100">
            <template #default="scope">
              {{ formatNumber(scope.row.openingQuantity) }}
            </template>
          </el-table-column>
          <el-table-column prop="openingValue" label="金额" width="120">
            <template #default="scope">
              {{ formatCurrency(scope.row.openingValue) }}
            </template>
          </el-table-column>
        </el-table-column>
        <el-table-column label="入库">
          <el-table-column prop="inboundQuantity" label="数量" width="100">
            <template #default="scope">
              {{ formatNumber(scope.row.inboundQuantity) }}
            </template>
          </el-table-column>
          <el-table-column prop="inboundValue" label="金额" width="120">
            <template #default="scope">
              {{ formatCurrency(scope.row.inboundValue) }}
            </template>
          </el-table-column>
        </el-table-column>
        <el-table-column label="出库">
          <el-table-column prop="outboundQuantity" label="数量" width="100">
            <template #default="scope">
              {{ formatNumber(scope.row.outboundQuantity) }}
            </template>
          </el-table-column>
          <el-table-column prop="outboundValue" label="金额" width="120">
            <template #default="scope">
              {{ formatCurrency(scope.row.outboundValue) }}
            </template>
          </el-table-column>
        </el-table-column>
        <el-table-column label="期末">
          <el-table-column prop="closingQuantity" label="数量" width="100">
            <template #default="scope">
              {{ formatNumber(scope.row.closingQuantity) }}
            </template>
          </el-table-column>
          <el-table-column prop="closingValue" label="金额" width="120">
            <template #default="scope">
              {{ formatCurrency(scope.row.closingValue) }}
            </template>
          </el-table-column>
        </el-table-column>
        <el-table-column label="状态" width="80">
          <template #default="scope">
            <el-tag :type="scope.row.isFrozen ? 'danger' : 'success'" size="small">
              {{ scope.row.isFrozen ? '冻结' : '正常' }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>

      <!-- 分页 -->
      <div class="pagination-container" v-if="pagination.total > 0">
        <el-pagination
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
          :current-page="pagination.currentPage"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :page-size="pagination.pageSize"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="showPreviewDialog"
      :loading="previewLoading"
      title="年度库存结存预览"
      mode="view"
      content-width="wide"
    >
      <template v-if="previewData">
        <el-table :data="previewData.checks || []" border size="small" class="preview-checks">
          <el-table-column prop="name" label="检查项" width="180" />
          <el-table-column label="状态" width="100">
            <template #default="{ row }">
              <el-tag :type="row.passed ? 'success' : 'danger'" size="small">
                {{ row.passed ? '通过' : '未通过' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="message" label="说明" />
        </el-table>

        <el-descriptions :column="4" border size="small" class="preview-summary">
          <el-descriptions-item label="记录数">{{ previewData.summary?.totalRecords || 0 }}</el-descriptions-item>
          <el-descriptions-item label="期初数量">{{ formatNumber(previewData.summary?.openingQuantity) }}</el-descriptions-item>
          <el-descriptions-item label="入库数量">{{ formatNumber(previewData.summary?.inboundQuantity) }}</el-descriptions-item>
          <el-descriptions-item label="出库数量">{{ formatNumber(previewData.summary?.outboundQuantity) }}</el-descriptions-item>
          <el-descriptions-item label="期末数量">{{ formatNumber(previewData.summary?.closingQuantity) }}</el-descriptions-item>
          <el-descriptions-item label="期末金额">{{ formatCurrency(previewData.summary?.closingValue) }}</el-descriptions-item>
          <el-descriptions-item label="已有结存">{{ previewData.hasExistingRecords ? '是' : '否' }}</el-descriptions-item>
          <el-descriptions-item label="可执行">{{ previewData.canExecute ? '是' : '否' }}</el-descriptions-item>
        </el-descriptions>

        <el-table :data="previewData.rows || []" border height="320" size="small">
          <el-table-column prop="materialCode" label="物料编码" width="120" />
          <el-table-column prop="materialName" label="物料名称" min-width="160" />
          <el-table-column prop="locationName" label="仓库" width="120" />
          <el-table-column prop="openingQuantity" label="期初" width="100">
            <template #default="{ row }">{{ formatNumber(row.openingQuantity) }}</template>
          </el-table-column>
          <el-table-column prop="inboundQuantity" label="入库" width="100">
            <template #default="{ row }">{{ formatNumber(row.inboundQuantity) }}</template>
          </el-table-column>
          <el-table-column prop="outboundQuantity" label="出库" width="100">
            <template #default="{ row }">{{ formatNumber(row.outboundQuantity) }}</template>
          </el-table-column>
          <el-table-column prop="closingQuantity" label="期末" width="100">
            <template #default="{ row }">{{ formatNumber(row.closingQuantity) }}</template>
          </el-table-column>
          <el-table-column prop="closingValue" label="期末金额" width="120">
            <template #default="{ row }">{{ formatCurrency(row.closingValue) }}</template>
          </el-table-column>
        </el-table>
      </template>
      <template #footer>
        <el-button @click="showPreviewDialog = false">关闭</el-button>
        <el-button
          type="success"
          :disabled="!previewData?.canExecute || statusInfo.isFrozen"
          :loading="executeLoading"
          @click="handleExecute"
          v-permission="'inventory:stock:adjust'"
        >
          执行结存
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, reactive, computed, onMounted, onActivated, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import dayjs from 'dayjs'
import { inventoryApi } from '@/api/inventory'
import { useAuthStore } from '@/stores/auth'
import { canExportMaterialPrices } from '@/utils/priceVisibility'
import { formatCurrency, formatNumber } from '@/utils/format'
import { parseResponseData } from '@/utils/responseParser'

const authStore = useAuthStore()
const canExportYearEnd = computed(() =>
  authStore.hasPermission('inventory:stock:view') && canExportMaterialPrices(authStore.hasPermission)
)

// 页面状态
const selectedYear = ref(dayjs().format('YYYY'))
const statusLoading = ref(false)
const statusLoaded = ref(false)
const executeLoading = ref(false)
const freezeLoading = ref(false)
const previewLoading = ref(false)
const unfreezeLoading = ref(false)
const listLoading = ref(false)
const showPreviewDialog = ref(false)
const previewData = ref(null)
let previewRequest = 0
let previewLoadedForSession = false
const invalidatePreview = () => { previewLoadedForSession = false; previewRequest += 1; previewLoading.value = false }
watch(showPreviewDialog, visible => { if (!visible) invalidatePreview() }, { flush: 'sync' })
onBeforeUnmount(invalidatePreview)
onDeactivated(() => { showPreviewDialog.value = false; invalidatePreview() })

const toBoolean = (value) => value === true || value === 1 || value === '1' || value === 'true'

const createEmptyStatusInfo = () => ({
  hasRecords: false,
  totalRecords: 0,
  isFrozen: false,
  summary: {}
})

const normalizeStatusInfo = (data = {}) => ({
  ...data,
  hasRecords: toBoolean(data.hasRecords),
  isFrozen: toBoolean(data.isFrozen),
  summary: data.summary || {}
})

const normalizePreviewData = (data = {}) => ({
  ...data,
  canExecute: toBoolean(data.canExecute),
  hasExistingRecords: toBoolean(data.hasExistingRecords),
  isFrozen: toBoolean(data.isFrozen),
  checks: Array.isArray(data.checks)
    ? data.checks.map((item) => ({
        ...item,
        passed: toBoolean(item.passed)
      }))
    : []
})

// 结存状态信息
const statusInfo = ref(createEmptyStatusInfo())

// 明细列表
const balanceList = ref([])
const pagination = reactive({
  currentPage: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
})

// 格式化函数
// formatNumber 已统一引用公共实现

// formatCurrency 已统一引用公共实现

// 查询年度结存状态
const resetYearEndQuery = () => {
  selectedYear.value = dayjs().format('YYYY')
  void fetchStatus()
}

const fetchStatus = async () => {
  if (!selectedYear.value) {
    ElMessage.warning('请选择会计年度')
    return
  }
  pagination.currentPage = 1
  statusLoading.value = true
  try {
    const response = await inventoryApi.getYearEndStatus(selectedYear.value)
    statusInfo.value = normalizeStatusInfo(parseResponseData(response, {}))
    statusLoaded.value = true

    // 如果有记录，加载明细
    if (statusInfo.value.hasRecords) {
      await fetchBalanceList()
    }
  } catch (error) {
    console.error('获取结存状态失败:', error)
    ElMessage.error('获取结存状态失败')
  } finally {
    statusLoading.value = false
  }
}

// 获取结存明细列表
const fetchBalanceList = async () => {
  listLoading.value = true
  try {
    const response = await inventoryApi.getYearEndList({
      year: selectedYear.value,
      page: pagination.currentPage,
      pageSize: pagination.pageSize
    })
    const data = parseResponseData(response, {})
    balanceList.value = data.list || []
    pagination.total = data.total || 0
  } catch (error) {
    console.error('获取结存明细失败:', error)
    ElMessage.error('获取结存明细失败')
  } finally {
    listLoading.value = false
  }
}

// 执行年度结存
const handlePreview = async (openDialog = true) => {
  if (!selectedYear.value) {
    ElMessage.warning('请选择会计年度')
    return null
  }

  const request = ++previewRequest
  const year = selectedYear.value
  const keepPreview = previewLoadedForSession
  const isCurrent = () => request === previewRequest && year === selectedYear.value
  previewLoading.value = true
  if (openDialog) showPreviewDialog.value = true
  try {
    const response = await inventoryApi.previewYearEnd(year)
    if (!isCurrent()) return null
    const data = parseResponseData(response, {})
    previewData.value = normalizePreviewData(data)
    previewLoadedForSession = true
    return previewData.value
  } catch (error) {
    if (!isCurrent()) return null
    console.error('获取年度库存结存预览失败:', error)
    ElMessage.error(getApiErrorMessage(error, '获取年度库存结存预览失败'))
    if (openDialog && !keepPreview) showPreviewDialog.value = false
    return null
  } finally {
    if (isCurrent()) previewLoading.value = false
  }
}

const handleExecute = async () => {
  if (!selectedYear.value) {
    ElMessage.warning('请选择会计年度')
    return
  }

  try {
    const preview =
      previewData.value?.year === parseInt(selectedYear.value)
        ? previewData.value
        : await handlePreview(false)

    if (!preview) return
    if (!preview?.canExecute) {
      showPreviewDialog.value = true
      ElMessage.warning('预览检查未通过，请先处理后再执行')
      return
    }

    await ElMessageBox.confirm(
      `确定要执行 ${selectedYear.value} 年度的库存结存吗？这将根据当年的出入库记录计算各物料的期初、收发、期末数据。`,
      '执行年度结存',
      { type: 'warning', confirmButtonText: '确认执行', cancelButtonText: '取消' }
    )

    executeLoading.value = true
    const response = await inventoryApi.executeYearEnd({
      year: parseInt(selectedYear.value)
    })
    const result = parseResponseData(response, {})
    showPreviewDialog.value = false
    ElMessage.success(result.message || '年度结存执行成功')

    // 刷新状态
    await fetchStatus()
  } catch (error) {
    if (error !== 'cancel') {
      console.error('执行年度结存失败:', error)
      ElMessage.error(getApiErrorMessage(error, '执行年度结存失败'))
    }
  } finally {
    executeLoading.value = false
  }
}

// 冻结年度结存
const handleFreeze = async () => {
  try {
    await ElMessageBox.confirm(
      `确定要冻结 ${selectedYear.value} 年度的库存结存吗？冻结后将无法修改或重新执行。`,
      '冻结年度结存',
      { type: 'warning', confirmButtonText: '确认冻结', cancelButtonText: '取消' }
    )

    freezeLoading.value = true
    const response = await inventoryApi.freezeYearEnd({
      year: parseInt(selectedYear.value)
    })
    const result = parseResponseData(response, {})
    ElMessage.success(result.message || '年度结存已冻结')

    // 刷新状态
    await fetchStatus()
  } catch (error) {
    if (error !== 'cancel') {
      console.error('冻结年度结存失败:', error)
      ElMessage.error(getApiErrorMessage(error, '冻结年度结存失败'))
    }
  } finally {
    freezeLoading.value = false
  }
}

// 导出报表
const handleUnfreeze = async () => {
  if (!selectedYear.value) {
    ElMessage.warning('请选择会计年度')
    return
  }

  try {
    await ElMessageBox.confirm(
      `确定要反冻结 ${selectedYear.value} 年度库存结存吗？反冻结后该年度库存单据可继续调整。`,
      '反冻结年度库存结存',
      { type: 'warning', confirmButtonText: '确认反冻结', cancelButtonText: '取消' }
    )

    unfreezeLoading.value = true
    const response = await inventoryApi.unfreezeYearEnd({
      year: parseInt(selectedYear.value)
    })
    const result = parseResponseData(response, {})
    ElMessage.success(result.message || '年度库存结存已反冻结')
    await fetchStatus()
  } catch (error) {
    if (error !== 'cancel') {
      console.error('反冻结年度库存结存失败:', error)
      ElMessage.error(getApiErrorMessage(error, '反冻结年度库存结存失败'))
    }
  } finally {
    unfreezeLoading.value = false
  }
}

const handleExport = async () => {
  try {
    const response = await inventoryApi.exportYearEnd(selectedYear.value)
    const data = parseResponseData(response, [])

    if (!data || data.length === 0) {
      ElMessage.warning('没有可导出的数据')
      return
    }

    // 将数据转为 RFC4180 规范 CSV 并下载
    const escapeCsvCell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`
    const headers = Object.keys(data[0])
    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...data.map(row => headers.map(h => escapeCsvCell(row[h])).join(','))
    ].join('\n')

    const blob = new Blob(['\uFEFF' + csvContent], { type: 'text/csv;charset=utf-8' })
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${selectedYear.value}年度库存结存报表.csv`
    document.body.appendChild(a)
    a.click()
    window.URL.revokeObjectURL(url)
    document.body.removeChild(a)

    ElMessage.success('导出成功')
  } catch (error) {
    console.error('导出报表失败:', error)
    ElMessage.error('导出报表失败')
  }
}

// 年度变更
const handleYearChange = () => {
  invalidatePreview()
  statusLoaded.value = false
  statusInfo.value = createEmptyStatusInfo()
  showPreviewDialog.value = false
  balanceList.value = []
  pagination.currentPage = 1
  pagination.total = 0
  if (selectedYear.value) {
    fetchStatus()
  }
}

// 分页
const handleSizeChange = (val) => {
  pagination.pageSize = val
  pagination.currentPage = 1
  fetchBalanceList()
}

const handleCurrentChange = (val) => {
  pagination.currentPage = val
  fetchBalanceList()
}

// 合计行
const getYearEndSummary = ({ columns, data }) => {
  const sums = []
  columns.forEach((column, index) => {
    if (index === 0) {
      sums[index] = '合计'
      return
    }
    const prop = column.property
    if (['openingQuantity', 'openingValue', 'inboundQuantity', 'inboundValue',
         'outboundQuantity', 'outboundValue', 'closingQuantity', 'closingValue'].includes(prop)) {
      const total = data.reduce((sum, item) => sum + (parseFloat(item[prop]) || 0), 0)
      if (prop.includes('Value')) {
        sums[index] = formatCurrency(total)
      } else {
        sums[index] = formatNumber(total)
      }
    } else {
      sums[index] = ''
    }
  })
  return sums
}

// 初始化
let activatedOnce = false
onMounted(() => {
  fetchStatus()
  activatedOnce = true
})
onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  if (selectedYear.value) {
    fetchStatus()
  }
})
</script>

<style scoped>
.year-end-container {
  padding: 20px;
}

.header-card {
  margin-bottom: 16px;
}

.title-section h2 {
  margin: 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--color-text-secondary);
}

.action-card {
  margin-bottom: 16px;
}

.stat-card {
  flex: 1;
  min-width: 130px;
  text-align: center;
}

.stat-value {
  font-size: 22px;
  font-weight: 600;
  color: var(--color-text-primary);
  margin-bottom: 4px;
}

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.empty-card {
  margin-bottom: 16px;
}

.card-title {
  margin: 0 0 16px;
  font-size: 16px;
  color: var(--color-text-primary);
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.preview-checks,
.preview-summary {
  margin-bottom: 16px;
}
</style>
