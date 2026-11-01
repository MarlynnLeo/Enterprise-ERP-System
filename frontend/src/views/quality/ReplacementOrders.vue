<template>
  <div class="module-page replacement-orders-container">
    <PageHeader title="换货单" subtitle="不合格换货业务处理" />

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
        <el-form-item label="换货单号">
          <el-input  v-model="searchForm.replacementNo" placeholder="请输入换货单号" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="不合格品编号">
          <el-input  v-model="searchForm.ncpNo" placeholder="请输入不合格品编号" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="供应商">
          <el-input  v-model="searchForm.supplierName" placeholder="请输入供应商名称" clearable @keyup.enter="fetchData" />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option v-for="item in dictStore.getOptions('replacement_status')" :key="item.value" :label="item.label" :value="item.value" />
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
    <el-alert v-if="listError" :title="listError" type="error" :closable="false" />
    <el-button v-if="listError" :loading="loading" @click="fetchData">重新加载换货单</el-button>
    <el-alert v-if="statisticsError" :title="statisticsError" type="warning" :closable="false" />

    <!-- 统计卡片 -->
    <el-row :gutter="20" class="stats-row">
      <el-col :span="6">
        <el-card class="stat-card">
          <div class="stat-content">
            <div class="stat-label">总换货单数</div>
            <div class="stat-value">{{ statistics.total || 0 }}</div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card class="stat-card pending">
          <div class="stat-content">
            <div class="stat-label">待收货</div>
            <div class="stat-value">{{ statistics.pending || 0 }}</div>
          </div>
        </el-card>
      </el-col>
      <el-col :span="6">
        <el-card class="stat-card partial">
          <div class="stat-content">
            <div class="stat-label">部分收货</div>
            <div class="stat-value">{{ statistics.partial || 0 }}</div>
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
      <BusinessTable ref="detailTableRef" title="换货单" :loading="loading" class="table-row-click" :data="tableData" border stripe v-loading="loading"
      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
        <el-table-column type="index" label="序号" width="60" />
        <el-table-column prop="replacementNo" label="换货单号" width="140" />
        <el-table-column prop="ncpNo" label="不合格品编号" width="140" />
        <el-table-column prop="returnNo" label="退货单号" width="140" />
        <el-table-column prop="supplierName" label="供应商" width="150" show-overflow-tooltip />
        <el-table-column prop="materialCode" label="物料编码" width="120" />
        <el-table-column prop="materialName" label="物料名称" width="150" show-overflow-tooltip />
        <el-table-column label="换货数量" width="100">
          <template #default="{ row }">
            {{ row.quantity }}
          </template>
        </el-table-column>
        <el-table-column label="已收货数量" width="110">
          <template #default="{ row }">
            <span :class="{ 'text-success': row.receivedQuantity >= row.quantity }">
              {{ row.receivedQuantity || 0 }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="expectedDate" label="预计到货日期" width="120" />
        <el-table-column prop="actualDate" label="实际到货日期" width="120" />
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

              <el-button
                type="success"
                size="small"
                @click="confirmReceipt(row)"
                :disabled="mutationBusy || receiptLoading"
                v-if="row.status === 'pending' || row.status === 'partial'"
                v-permission="'quality:replacement:update'"
              >
                <el-icon><Check /></el-icon> 收货确认
              </el-button>
              <el-button
                type="warning"
                size="small"
                @click="editOrder(row)"
                :disabled="mutationBusy || receiptLoading"
                v-if="row.status === 'pending' || row.status === 'partial'"
                v-permission="'quality:replacement:update'"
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

    <!-- 收货确认对话框 -->
    <AppDialog
      v-model="receiptDialogVisible"
      title="换货收货确认"
      mode="form"
      :loading="receiptLoading"
      width="500px"
      :close-on-click-modal="!mutationBusy"
      :close-on-press-escape="!mutationBusy"
      :show-close="!mutationBusy"
    >
      <el-alert v-if="receiptError" :title="receiptError" type="error" :closable="false" />
      <el-button v-if="!receiptReady" :loading="receiptLoading" :disabled="mutationBusy" @click="reloadReceipt">重新加载收货信息</el-button>
      <el-form :model="receiptForm" :disabled="mutationBusy || receiptLoading || !receiptReady" label-width="120px">
        <el-form-item label="换货单号">
          <el-input v-model="currentRow.replacementNo" disabled />
        </el-form-item>
        <el-form-item label="物料名称">
          <el-input v-model="currentRow.materialName" disabled />
        </el-form-item>
        <el-form-item label="换货数量">
          <el-input v-model="currentRow.quantity" disabled />
        </el-form-item>
        <el-form-item label="已收货数量">
          <el-input v-model="currentRow.receivedQuantity" disabled />
        </el-form-item>
        <el-form-item label="本次收货数量" required>
          <el-input-number
            v-model="receiptForm.receivedQuantity"
            :min="0.01"
            :max="remainingQuantity"
            :precision="2"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="实际到货日期" required>
          <el-date-picker
            v-model="receiptForm.actualDate"
            type="date"
            placeholder="选择日期"
            value-format="YYYY-MM-DD"
            :disabled-date="date => formatLocalDate(date) > formatLocalDate(new Date())"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="receiptForm.note" type="textarea" :rows="3" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="mutationBusy" @click="receiptDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:replacement:update'" type="primary" :loading="mutationBusy" :disabled="receiptLoading || !receiptReady" @click="submitReceipt">确认收货</el-button>
      </template>
        </AppDialog>

    <!-- 编辑对话框 -->
    <AppDialog
      v-model="editDialogVisible"
      title="编辑换货单"
      mode="form"
      width="500px"
      :close-on-click-modal="!mutationBusy"
      :close-on-press-escape="!mutationBusy"
      :show-close="!mutationBusy"
    >
      <el-form :model="editForm" :disabled="mutationBusy" label-width="120px">
        <el-form-item label="换货单号">
          <el-input v-model="currentRow.replacementNo" disabled />
        </el-form-item>
        <el-form-item label="预计到货日期">
          <el-date-picker
            v-model="editForm.expectedDate"
            type="date"
            placeholder="选择日期"
            value-format="YYYY-MM-DD"
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="editForm.note" type="textarea" :rows="3" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="mutationBusy" @click="editDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:replacement:update'" type="primary" :loading="mutationBusy" @click="submitEdit">保存</el-button>
      </template>
        </AppDialog>

    <!-- 详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="换货单详情"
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
        <el-descriptions-item label="换货单号">{{ detailData.replacementNo }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(detailData.status)">
            {{ getStatusLabel(detailData.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="不合格品编号">{{ detailData.ncpNo }}</el-descriptions-item>
        <el-descriptions-item label="退货单号">{{ detailData.returnNo }}</el-descriptions-item>
        <el-descriptions-item label="采购订单号">{{ detailData.purchaseOrderNo }}</el-descriptions-item>
        <el-descriptions-item label="检验单号">{{ detailData.inspectionNo }}</el-descriptions-item>
        <el-descriptions-item label="供应商">{{ detailData.supplierName }}</el-descriptions-item>
        <el-descriptions-item label="物料编码">{{ detailData.materialCode }}</el-descriptions-item>
        <el-descriptions-item label="物料名称" :span="2">{{ detailData.materialName }}</el-descriptions-item>
        <el-descriptions-item label="换货数量">{{ detailData.quantity }}</el-descriptions-item>
        <el-descriptions-item label="已收货数量">{{ detailData.receivedQuantity || 0 }}</el-descriptions-item>
        <el-descriptions-item label="预计到货日期">{{ detailData.expectedDate }}</el-descriptions-item>
        <el-descriptions-item label="实际到货日期">{{ detailData.actualDate || '-' }}</el-descriptions-item>
        <el-descriptions-item label="换货原因" :span="2">{{ detailData.replacementReason }}</el-descriptions-item>
        <el-descriptions-item label="缺陷描述" :span="2">{{ detailData.defectDescription }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ detailData.note || '-' }}</el-descriptions-item>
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
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { useDictionaryStore } from '@/stores/dictionary'
import { useAuthStore } from '@/stores/auth'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onDeactivated, onBeforeUnmount, watch } from 'vue'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Check, Edit } from '@element-plus/icons-vue'
import { replacementOrderApi } from '@/api/afterSales'
import { normalizePaginationData } from '@/utils/helpers/typeUtils'
import { parseResponseData } from '@/utils/responseParser'

const dictStore = useDictionaryStore()
const authStore = useAuthStore()
// 搜索表单
const searchForm = reactive({
  replacementNo: '',
  ncpNo: '',
  supplierName: '',
  materialCode: '',
  status: ''
})

const dateRange = ref([])
const loading = ref(false)
const tableData = ref([])
const listError = ref('')
const statisticsError = ref('')
let listRequestSequence = 0
// 分页
const pagination = reactive({
  current: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
})

// 统计数据
const statistics = ref({
  total: 0,
  pending: 0,
  partial: 0,
  completed: 0,
  cancelled: 0
})

// 对话框
const receiptDialogVisible = ref(false)
const editDialogVisible = ref(false)
const detailDialogVisible = ref(false)

// 当前行数据
const currentRow = ref({})
const detailData = ref(null)
const mutationBusy = ref(false)
const receiptLoading = ref(false)
const receiptReady = ref(false)
const receiptError = ref('')
let receiptRequestSequence = 0
const expectedReceivedQuantity = ref(0)
const quantityCents = value => {
  if (!['number', 'string'].includes(typeof value) || !/^\d+(?:\.\d{1,2})?$/.test(String(value))) return null
  const amount = Number(value)
  return Number.isFinite(amount) && amount <= 99999999.99 ? Math.round(amount * 100) : null
}
const remainingQuantity = computed(() => {
  const total = quantityCents(currentRow.value.quantity)
  const received = quantityCents(currentRow.value.receivedQuantity ?? 0)
  return total == null || received == null ? 0 : Math.max(0, total - received) / 100
})
const canChange = row => ['pending', 'partial'].includes(row?.status)
const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const date = new Date(`${value}T00:00:00`)
  return Number.isFinite(date.getTime()) && formatLocalDate(date) === value
}
watch(receiptDialogVisible, visible => {
  if (!visible) {
    receiptRequestSequence += 1
    receiptLoading.value = false
    receiptReady.value = false
  }
}, { flush: 'sync' })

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
onBeforeUnmount(() => {
  invalidateDetail()
  listRequestSequence += 1
  receiptRequestSequence += 1
})

// 收货表单
const receiptForm = reactive({
  receivedQuantity: 0,
  actualDate: '',
  note: ''
})

// 编辑表单
const editForm = reactive({
  expectedDate: '',
  note: ''
})

// 获取数据
const fetchData = async () => {
  const request = ++listRequestSequence
  loading.value = true
  listError.value = ''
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

    const response = await replacementOrderApi.getReplacementOrders(params)
    if (request !== listRequestSequence) return
    const pageData = normalizePaginationData(response)
    tableData.value = pageData.items
    pagination.total = pageData.total

    // 获取统计数据
    await fetchStatistics(request, params)
  } catch (error) {
    if (request !== listRequestSequence) return
    tableData.value = []
    pagination.total = 0
    statistics.value = {}
    listError.value = getApiErrorMessage(error, '获取换货单列表失败，请重新加载')
    console.error('获取换货单列表失败:', error)
    ElMessage.error('获取换货单列表失败')
  } finally {
    if (request === listRequestSequence) loading.value = false
  }
}

// 获取统计数据
const fetchStatistics = async (request, filters) => {
  statisticsError.value = ''
  try {
    const params = {}
    if (filters.startDate && filters.endDate) {
      params.startDate = filters.startDate
      params.endDate = filters.endDate
    }
    const response = await replacementOrderApi.getStatistics(params)
    if (request !== listRequestSequence) return
    // 后端 ResponseHandler 返回格式: { success, data, message }
    statistics.value = parseResponseData(response, {})
  } catch (error) {
    if (request !== listRequestSequence) return
    statistics.value = {}
    statisticsError.value = getApiErrorMessage(error, '换货统计加载失败，请重新查询')
    console.error('获取统计数据失败:', error)
  }
}

// 重置搜索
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
    const response = await replacementOrderApi.getReplacementOrderById(row.id)
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    detailData.value = { ...row, ...parseResponseData(response, {}) }
    detailReady = true
    setCurrentDetail(detailData.value)
    // 列表和详情共用当前记录状态，确保详情操作不会使用加载前的状态。
    tableData.value = tableData.value.map(item => String(item.id) === String(row.id)
      ? { ...item, ...detailData.value } : item)
  } catch (error) {
    if (request !== detailRequestSequence || !detailDialogVisible.value) return
    console.error('获取换货单详情失败:', error)
    ElMessage.error('获取换货单详情失败')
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

// 收货确认
const confirmReceipt = async (row) => {
  if (mutationBusy.value || receiptLoading.value || !authStore.hasPermission('quality:replacement:update') || !canChange(row)) return
  currentRow.value = { ...row }
  receiptForm.actualDate = formatLocalDate(new Date())
  receiptForm.note = ''
  receiptDialogVisible.value = true
  await reloadReceipt()
}

const reloadReceipt = async () => {
  if (mutationBusy.value || receiptLoading.value || !receiptDialogVisible.value) return
  const id = currentRow.value.id
  const request = ++receiptRequestSequence
  receiptLoading.value = true
  receiptReady.value = false
  receiptError.value = ''
  try {
    const response = await replacementOrderApi.getReplacementOrderById(id)
    if (request !== receiptRequestSequence || !receiptDialogVisible.value) return
    const latest = parseResponseData(response, {})
    if (String(latest.id) !== String(id)) throw new Error('换货单收货信息不完整，请重新加载')
    currentRow.value = { ...currentRow.value, ...latest }
    if (!canChange(latest) || remainingQuantity.value <= 0) throw new Error('该换货单当前不可收货，请重新查询')
    expectedReceivedQuantity.value = latest.receivedQuantity ?? 0
    receiptForm.receivedQuantity = remainingQuantity.value
    receiptReady.value = true
  } catch (error) {
    if (request !== receiptRequestSequence || !receiptDialogVisible.value) return
    receiptError.value = getApiErrorMessage(error, '收货信息加载失败，请重试')
  } finally {
    if (request === receiptRequestSequence) receiptLoading.value = false
  }
}

const mergeCurrentRecord = (id, changes) => {
  tableData.value = tableData.value.map(row => String(row.id) === String(id) ? { ...row, ...changes } : row)
  if (String(detailData.value?.id) === String(id)) detailData.value = { ...detailData.value, ...changes }
  if (String(currentRow.value.id) === String(id)) currentRow.value = { ...currentRow.value, ...changes }
}

// 提交收货
const submitReceipt = async () => {
  if (mutationBusy.value || !receiptReady.value || !receiptDialogVisible.value || !authStore.hasPermission('quality:replacement:update')) return
  const amount = quantityCents(receiptForm.receivedQuantity)
  if (amount == null || amount <= 0 || amount > Math.round(remainingQuantity.value * 100)) {
    ElMessage.error('本次收货数量必须大于0、不超过未收数量，最多两位小数')
    return
  }
  if (!validDate(receiptForm.actualDate) || receiptForm.actualDate > formatLocalDate(new Date())) {
    ElMessage.error('请选择有效且不晚于今天的实际到货日期')
    return
  }
  mutationBusy.value = true
  const id = currentRow.value.id
  const payload = { ...receiptForm, expectedReceivedQuantity: expectedReceivedQuantity.value }
  try {
    const response = await replacementOrderApi.confirmReceipt(id, payload)
    const result = parseResponseData(response, {})
    mergeCurrentRecord(id, { ...result, receivedQuantity: result.receivedQuantity ?? result.received_quantity ?? (Math.round(Number(payload.expectedReceivedQuantity) * 100) + amount) / 100 })
    ElMessage.success('收货确认成功')
    receiptDialogVisible.value = false
    await refreshAfterAction(id)
  } catch (error) {
    console.error('收货确认失败:', error)
    ElMessage.error(getApiErrorMessage(error, '收货确认失败'))
    if (error?.response?.status === 409 || error?.status === 409) {
      receiptReady.value = false
      receiptError.value = '已收货数量已变化，请重新加载收货信息后核对本次数量'
    }
  } finally {
    mutationBusy.value = false
  }
}

// 编辑换货单
const editOrder = (row) => {
  if (mutationBusy.value || receiptLoading.value || !authStore.hasPermission('quality:replacement:update') || !canChange(row)) return
  currentRow.value = { ...row }
  editForm.expectedDate = row.expectedDate
  editForm.note = row.note
  editDialogVisible.value = true
}

// 提交编辑
const submitEdit = async () => {
  if (mutationBusy.value || !editDialogVisible.value || !authStore.hasPermission('quality:replacement:update')) return
  if (editForm.expectedDate && !validDate(editForm.expectedDate)) {
    ElMessage.error('请选择有效的预计到货日期')
    return
  }
  mutationBusy.value = true
  const id = currentRow.value.id
  const payload = { ...editForm }
  try {
    await replacementOrderApi.updateReplacementOrder(id, payload)
    mergeCurrentRecord(id, payload)
    ElMessage.success('更新成功')
    editDialogVisible.value = false
    await refreshAfterAction(id)
  } catch (error) {
    console.error('更新失败:', error)
    ElMessage.error(getApiErrorMessage(error, '更新失败'))
  } finally {
    mutationBusy.value = false
  }
}

import { getReplacementStatusColor, getReplacementStatusText } from '@/constants/systemConstants'

// 状态标签类型（统一调用配置中心）
const getStatusType = (status) => {
  return getReplacementStatusColor(status)
}

// 状态标签文本（统一调用配置中心）
const getStatusLabel = (status) => {
  return getReplacementStatusText(status)
}

onMounted(() => {
  fetchData()
})
</script>

<style scoped>
.replacement-orders-container {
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

.stat-card.partial {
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
