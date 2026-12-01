<!--
/**
 * DeliveryStats.vue
 * @description 发货统计页面组件
 * @date 2025-09-24
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page outbound-container">
    <!-- 页面标题 -->
    <PageHeader title="发货统计" subtitle="统计发货数据与分析" />
    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchForm.search"
            placeholder="物料名称"
            @keyup.enter="handleSearch"
            clearable
          />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="发货状态">
          <el-select
            v-model="searchForm.status"
            placeholder="全部状态"
            clearable
            @change="handleSearch"
          >
            <el-option v-for="item in dictStore.getOptions('delivery_status')" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="日期范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
            @change="handleSearch"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>
    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ deliveryStats.total }}</div>
        <div class="stat-label">总产品数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ deliveryStats.shipped }}</div>
        <div class="stat-label">已发货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ deliveryStats.partial }}</div>
        <div class="stat-label">部分发货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ deliveryStats.unshipped }}</div>
        <div class="stat-label">未发货</div>
      </el-card>
    </div>
    <!-- 数据表格 -->
    <el-card class="data-card journal-card" :class="{ 'has-floating-bar': selectedRows.length > 0 }">
      <BusinessTable title="发货统计" :loading="loading"
        ref="deliveryTableRef"
        :data="tableData"
        :row-key="deliveryRecordKey"
        border
        class="w-full"
        v-loading="loading"
        table-layout="fixed"
        @row-open="viewDeliveryDetails"
        @selection-change="handleSelectionChange"
      >
        <el-table-column type="selection" width="55" fixed :selectable="checkSelectable" />
        <el-table-column prop="orderNo" label="订单编号" width="120" fixed resizable>
          <template #default="{ row }">
            <el-link type="primary" @click="viewOrderDetails(row.orderId)">
              {{ row.orderNo }}
            </el-link>
          </template>
        </el-table-column>
        <el-table-column prop="customerName" label="客户名称" min-width="200" resizable />
        <el-table-column prop="contractCode" label="合同编码" width="120" resizable>
          <template #default="{ row }">
            {{ row.contractCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="materialCode" label="产品编码" width="120" resizable />
        <el-table-column prop="materialName" label="产品名称" min-width="150" resizable show-overflow-tooltip />
        <el-table-column prop="specification" label="规格" width="120" resizable show-overflow-tooltip />
        <el-table-column prop="orderedQuantity" label="订单数量" width="90" resizable>
          <template #default="{ row }">
            {{ row.orderedQuantity }} {{ row.unitName }}
          </template>
        </el-table-column>
        <el-table-column prop="shippedQuantity" label="已发数量" width="100" resizable>
          <template #default="{ row }">
            {{ row.shippedQuantity }} {{ row.unitName }}
          </template>
        </el-table-column>
        <el-table-column prop="unshippedQuantity" label="未发数量" width="100" resizable>
          <template #default="{ row }">
            <span :class="{ 'text-red': row.unshippedQuantity > 0 }">
              {{ row.unshippedQuantity }} {{ row.unitName }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="deliveryProgress" label="发货进度" width="120" resizable>
          <template #default="{ row }">
            <el-progress
              :percentage="Math.min(100, Math.max(0, Number(row.deliveryProgress) || 0))"
              :color="getProgressColor(Number(row.deliveryProgress) || 0)"
              :stroke-width="8"
            />
          </template>
        </el-table-column>
        <el-table-column prop="stockQuantity" label="库存" width="100" resizable>
          <template #default="{ row }">
            <span :class="{
              'text-green': (row.stockQuantity || 0) >= (row.unshippedQuantity || 0),
              'text-red': (row.stockQuantity || 0) < (row.unshippedQuantity || 0)
            }">
              {{ row.stockQuantity || 0 }} {{ row.unitName }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="deliveryStatus" label="发货状态" width="100" resizable>
          <template #default="{ row }">
            <el-tag :type="getStatusType(row.deliveryStatus)">
              {{ getStatusText(row.deliveryStatus) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="orderDate" label="订单日期" width="120" resizable>
          <template #default="{ row }">
            {{ formatDate(row.orderDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="deliveryDate" label="要求交期" width="120" resizable>
          <template #default="{ row }">
            {{ formatDate(row.deliveryDate) }}
          </template>
        </el-table-column>
        <template #actions="{ row, detail }">
            <el-button
              v-if="canCreateOutbound && canShip(row)"
              type="success"
              size="small"
              @click="handleSingleShipping(row)"
            >
              <el-icon><Van /></el-icon> 发货
            </el-button>
            <el-button
              v-if="!detail"
              type="primary"
              size="small"
              @click="viewDeliveryDetails(row)"
            >
              查看明细
            </el-button>
          </template>
      </BusinessTable>
      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="Math.max(total, 0)"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>
    <!-- 发货明细对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="发货明细"
      mode="view"
      content-width="wide"
      :detail-source="deliveryTableRef"
      :detail-record="orderDetails ? currentDeliveryRow : null"
      :detail-navigation="deliveryDetailNavigation"
      :loading="detailLoading"
      :detail-loading="detailLoading || loading || shippingLoading || shippingDialogVisible"
    >
      <div v-if="orderDetails">
        <div class="order-info">
          <h4>订单信息</h4>
          <el-descriptions :column="3" border>
            <el-descriptions-item label="订单号">{{ orderDetails.orderInfo.orderNo }}</el-descriptions-item>
            <el-descriptions-item label="客户名称">{{ orderDetails.orderInfo.customerName }}</el-descriptions-item>
            <el-descriptions-item label="订单日期">{{ formatDate(orderDetails.orderInfo.orderDate) }}</el-descriptions-item>
            <el-descriptions-item label="要求交期">{{ formatDate(orderDetails.orderInfo.deliveryDate) }}</el-descriptions-item>
            <el-descriptions-item label="订单状态">
              <el-tag :type="getOrderStatusType(orderDetails.orderInfo.status)">
                {{ getOrderStatusText(orderDetails.orderInfo.status) }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="合同编码">{{ orderDetails.orderInfo.contractCode || '-' }}</el-descriptions-item>
          </el-descriptions>
        </div>
        <div class="delivery-details mt-20">
          <h4>发货明细</h4>
          <el-table :data="orderDetails.details" border stripe>
            <el-table-column prop="materialCode" label="产品编码" width="120" />
            <el-table-column prop="materialName" label="产品名称" width="160" show-overflow-tooltip />
            <el-table-column prop="specification" label="规格" width="150" show-overflow-tooltip />
            <el-table-column prop="orderedQuantity" label="订单数量" width="100">
              <template #default="{ row }">
                {{ row.orderedQuantity }} {{ row.unitName }}
              </template>
            </el-table-column>
            <el-table-column prop="outboundNo" label="出库单号" width="150">
              <template #default="{ row }">
                {{ row.outboundNo || '-' }}
              </template>
            </el-table-column>
            <el-table-column prop="shippedQuantity" label="发货数量" width="90">
              <template #default="{ row }">
                {{ row.shippedQuantity || 0 }} {{ row.unitName }}
              </template>
            </el-table-column>
            <el-table-column prop="shippedDate" label="发货日期" width="100">
              <template #default="{ row }">
                {{ row.shippedDate ? formatDate(row.shippedDate) : '-' }}
              </template>
            </el-table-column>
            <el-table-column prop="outboundStatus" label="出库状态" width="100">
              <template #default="{ row }">
                <el-tag :type="getOutboundStatusType(row.outboundStatus, row.shippedQuantity)">
                  {{ getOutboundStatusText(row.outboundStatus, row.shippedQuantity) }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </div>
    </AppDialog>
    <!-- 发货对话框 -->
    <AppDialog
      v-model="shippingDialogVisible"
      :title="isBatchShipping ? '批量发货' : '创建出库单'"
      mode="form"
      wide
    >
      <div v-if="shippingItems.length > 0">
        <el-alert
          title="提示"
          type="info"
          :closable="false"
          show-icon
          class="mb-md"
        >
          <template v-if="isBatchShipping">
            已选择 {{ shippingItems.length }} 个订单项，请为每个项目填写发货数量
          </template>
          <template v-else>
            请填写发货数量，系统将自动创建销售出库单
          </template>
        </el-alert>
        <el-table :data="shippingItems" data-no-auto-sort border max-height="400">
          <el-table-column prop="orderNo" label="订单编号" width="120" show-overflow-tooltip />
          <el-table-column prop="materialCode" label="产品编码" width="120" show-overflow-tooltip />
          <el-table-column prop="materialName" label="产品名称" min-width="100" show-overflow-tooltip />
          <el-table-column prop="specification" label="规格" width="150" show-overflow-tooltip />
          <el-table-column label="未发数量" width="100">
            <template #default="{ row }">
              {{ row.unshippedQuantity }} {{ row.unitName }}
            </template>
          </el-table-column>
          <el-table-column label="库存" width="100">
            <template #default="{ row }">
              <span :class="{
                'text-green': (row.stockQuantity || 0) >= (row.unshippedQuantity || 0),
                'text-red': (row.stockQuantity || 0) < (row.unshippedQuantity || 0)
              }">
                {{ row.stockQuantity || 0 }} {{ row.unitName }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="发货数量" width="100">
            <template #default="{ row }">
              <el-input
                v-model.number="row.shippingQuantity"
                type="number"
                :min="0"
                :max="Math.min(row.unshippedQuantity, row.stockQuantity || 0)"
                size="small"
                class="w-full"
                @input="handleShippingQuantityInput(row)"
              />
            </template>
          </el-table-column>
        </el-table>
        <div class="mt-md">
          <el-form :model="shippingForm" label-width="100px">
            <el-form-item label="出库日期">
              <el-date-picker
                v-model="shippingForm.outbound_date"
                type="date"
                value-format="YYYY-MM-DD"
                placeholder="选择出库日期"
                :disabled-date="disabledDate"
              />
            </el-form-item>
            <el-form-item label="备注">
              <el-input
                v-model="shippingForm.remark"
                type="textarea"
                :rows="3"
                placeholder="请输入备注信息（选填）"
                maxlength="500"
                show-word-limit
              />
            </el-form-item>
          </el-form>
        </div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="shippingDialogVisible = false">取消</el-button>
          <el-button
            v-if="canCreateOutbound"
            type="primary"
            @click="confirmShipping"
            :loading="shippingLoading"
          >
            确认生成出库单
          </el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 浮动批量操作栏 -->
    <Transition name="slide-up">
      <div v-if="selectedRows.length > 0" class="floating-batch-bar">
        <div class="batch-info">
          <el-icon><Select /></el-icon>
          <span>已选中 <strong>{{ selectedRows.length }}</strong> 个订单项</span>
        </div>
        <div class="batch-buttons">
          <el-button
            v-if="canCreateOutbound"
            type="success"
            @click="handleBatchShipping"
            :loading="shippingLoading"
          >
            <el-icon><Van /></el-icon> 批量发货
          </el-button>
          <el-button
            v-permission="'sales:reports:view'"
            @click="handleExport"
          >
            <el-icon><Download /></el-icon> 导出
          </el-button>
          <el-button
            @click="clearSelection"
          >
            <el-icon><Close /></el-icon> 清空选择
          </el-button>
        </div>
      </div>
    </Transition>
  </div>
</template>
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useDictionaryStore } from '@/stores/dictionary'
import { useAuthStore } from '@/stores/auth'
import { parseListData } from '@/utils/responseParser'
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants'
import { computed, ref, reactive, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue'
import dayjs from 'dayjs'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Download, Van, Select, Close } from '@element-plus/icons-vue'
import { salesApi } from '@/api'
import { useRouter, useRoute } from 'vue-router'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { formatDate } from '@/utils/helpers/dateUtils'
import { getApiErrorMessage } from '@/utils/errorHandler'

const dictStore = useDictionaryStore()
const authStore = useAuthStore()
const canCreateOutbound = computed(() => authStore.hasPermission('sales:outbound:create'))
const router = useRouter()
const route = useRoute()
// 常量定义
const _TABLE_HEIGHT = 'calc(100vh - 280px)' // 与销售出库页面保持一致
// 数据定义
const loading = ref(false)
const listRequests = usePageRequestScope({ onLeave: () => { loading.value = false } })
const tableData = ref([])
const deliveryRecordKey = row => row.orderItemId ?? `${row.orderId}:${row.materialId}`
const total = ref(0)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
// 统计数据
const deliveryStats = ref({
  total: 0,
  shipped: 0,
  partial: 0,
  unshipped: 0
})
// 搜索表单
const searchForm = reactive({
  search: '',
  status: '',
  dateRange: null
})
// 发货明细对话框
const detailDialogVisible = ref(false)
const orderDetails = ref(null)
const currentDeliveryRow = ref(null)
const detailLoading = ref(false)
let detailRequestSequence = 0
let detailLoadedForSession = false
const resetDeliveryDetail = () => {
  detailLoadedForSession = false
  detailRequestSequence += 1
  detailLoading.value = false
}
watch(detailDialogVisible, visible => {
  if (!visible) resetDeliveryDetail()
}, { flush: 'sync' })
onDeactivated(() => {
  detailDialogVisible.value = false
  resetDeliveryDetail()
})
onBeforeUnmount(resetDeliveryDetail)
// 多选数据
const selectedRows = ref([])
// 发货对话框
const shippingDialogVisible = ref(false)
const isBatchShipping = ref(false)
const shippingItems = ref([])
const shippingLoading = ref(false)
const shippingForm = reactive({
  outbound_date: dayjs().format('YYYY-MM-DD'),
  remark: ''
})
// 正在处理的订单项集合（用于防止重复提交）
const processingItems = ref(new Set())
// 获取发货统计数据
const fetchDeliveryStats = async () => {
  const isCurrent = listRequests.start('list')
  if (!isCurrent()) return
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      search: searchForm.search?.trim() || '',
      status: searchForm.status || '',
      sort: 'created_at',
      order: 'desc'
    }
    // 处理日期范围
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0]
      params.endDate = searchForm.dateRange[1]
    }
    // 如果URL中有orderId参数，添加到请求参数中
    if (route.query.orderId) {
      params.orderId = route.query.orderId
    }
    const response = await salesApi.getDeliveryStats(params)
    if (!isCurrent()) return
    // 使用统一解析器
    tableData.value = parseListData(response, { enableLog: false })
    total.value = Number(response.data?.total) || tableData.value.length
    deliveryStats.value = response.data?.stats || {
      total: 0,
      shipped: 0,
      partial: 0,
      unshipped: 0
    }
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取发货统计数据失败:', error)
    ElMessage.error('获取数据失败: ' + (getApiErrorMessage(error, '网络错误')))
    // 设置默认值，避免页面出错
    tableData.value = []
    total.value = 0
    deliveryStats.value = {
      total: 0,
      shipped: 0,
      partial: 0,
      unshipped: 0
    }
  } finally {
    if (isCurrent()) loading.value = false
  }
}
// 搜索处理
const handleSearch = () => {
  currentPage.value = 1
  fetchDeliveryStats()
}
// 重置搜索
const handleReset = async () => {
  searchForm.search = ''
  searchForm.status = ''
  searchForm.dateRange = null
  currentPage.value = 1
  if (route.query.orderId) {
    const restQuery = { ...route.query }
    delete restQuery.orderId
    await router.replace({ query: restQuery })
  }
  fetchDeliveryStats()
}
// 分页处理
const handleSizeChange = (size) => {
  pageSize.value = size
  currentPage.value = 1
  fetchDeliveryStats()
}
const handlePageChange = (page) => {
  currentPage.value = page
  fetchDeliveryStats()
}
// 查看订单详情
const viewOrderDetails = (orderId) => {
  if (!orderId) return
  router.push({ path: '/sales/orders', query: { orderId: String(orderId) } })
}
// 查看发货明细
const viewDeliveryDetails = async (record) => {
  const orderId = record && typeof record === 'object' ? record.orderId : record
  if (orderId == null || shippingDialogVisible.value || shippingLoading.value) return false
  const request = ++detailRequestSequence
  const keepDetail = detailLoadedForSession
  const row = record && typeof record === 'object'
    ? tableData.value.find(row => String(deliveryRecordKey(row)) === String(deliveryRecordKey(record))) || record
    : tableData.value.find(row => String(row.orderId) === String(orderId)) || { orderId }
  detailLoading.value = true
  detailDialogVisible.value = true
  try {
    const response = await salesApi.getOrderDeliveryDetails(orderId)
    if (request !== detailRequestSequence || !detailDialogVisible.value) return false
    // axios拦截器已自动解包ResponseHandler格式
    orderDetails.value = response.data
    detailLoadedForSession = true
    currentDeliveryRow.value = row
    deliveryTableRef.value?.setCurrentRow?.(row)
    return true
  } catch (error) {
    if (request !== detailRequestSequence || !detailDialogVisible.value) return false
    console.error('获取发货明细失败:', error)
    ElMessage.error('获取发货明细失败: ' + (getApiErrorMessage(error, '网络错误')))
    if (!keepDetail) detailDialogVisible.value = false
    return false
  } finally {
    if (request === detailRequestSequence) detailLoading.value = false
  }
}
// 工具函数
// formatDate: 使用公共实现
const deliveryStatusCode = status => status === 'partial' ? 'partial_shipped' : status
const getStatusType = (status) => getCommonStatusColor(deliveryStatusCode(status)) || 'info'
const getStatusText = (status) => getCommonStatusText(deliveryStatusCode(status)) || status
const getProgressColor = (percentage) => {
  if (percentage === 100) return 'var(--color-success)'
  if (percentage >= 50) return 'var(--color-warning)'
  return 'var(--color-danger)'
}
// 订单状态转换函数
const getOrderStatusType = (status) => getCommonStatusColor(status) || "info"
const getOrderStatusText = (status) => getCommonStatusText(status) || "未知"
// 出库状态转换函数
const getOutboundStatusType = (status, shippedQuantity) => getCommonStatusColor(status, shippedQuantity) || "info"
const getOutboundStatusText = (status, shippedQuantity) => getCommonStatusText(status, shippedQuantity) || "未知"
// 导出功能
const handleExport = () => {
  if (tableData.value.length === 0) {
    ElMessage.warning('暂无数据可导出')
    return
  }
  try {
    // 准备导出数据
    const exportData = selectedRows.value.length > 0 ? selectedRows.value : tableData.value
    // 转换为CSV格式
    const headers = ['订单号', '客户名称', '产品名称', '订单数量', '已发货数量', '未发货数量', '发货状态', '要求交期', '备注']
    const csvCell = value => `"${String(value ?? '').replace(/"/g, '""')}"`
    const csvContent = [
      headers.map(csvCell).join(','),
      ...exportData.map(row => [
        row.orderNo || '',
        row.customerName || '',
        row.materialName || '',
        row.orderedQuantity || 0,
        row.shippedQuantity || 0,
        row.unshippedQuantity || 0,
        getStatusText(row.deliveryStatus),
        row.deliveryDate || '',
        row.notes || row.remarks || ''
      ].map(csvCell).join(','))
    ].join('\n')
    // 添加BOM头以支持中文
    const BOM = '\uFEFF'
    const blob = new Blob([BOM + csvContent], { type: 'text/csv;charset=utf-8;' })
    // 创建下载链接
    const url = window.URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `发货统计_${new Date().toLocaleDateString().replace(/\//g, '-')}.csv`
    document.body.appendChild(a)
    a.click()
    // 清理
    window.URL.revokeObjectURL(url)
    document.body.removeChild(a)
    ElMessage.success(`成功导出${exportData.length}条记录`)
  } catch (error) {
    console.error('导出失败:', error)
    ElMessage.error('导出失败')
  }
}
// 多选处理
const handleSelectionChange = (selection) => {
  selectedRows.value = selection
}
// 表格引用
const deliveryTableRef = ref(null)
const deliveryDetailNavigation = computed(() => {
  const navigation = deliveryTableRef.value?.getDetailNavigation?.(currentDeliveryRow.value)
  return navigation ? {
    ...navigation,
    loading: detailLoading.value || loading.value || shippingLoading.value || shippingDialogVisible.value
  } : null
})
// 清空选择
const clearSelection = () => {
  selectedRows.value = []
  deliveryTableRef.value?.clearSelection()
}
// 检查行是否可选择
const checkSelectable = (row) => {
  if (!canShip(row)) return false
  if (selectedRows.value.length > 0 && selectedRows.value[0]?.customerId != null && row?.customerId != null) {
    return String(selectedRows.value[0].customerId) === String(row.customerId)
  }
  return true
}
// 检查是否可以发货
const canShip = (row) => {
  if (!canCreateOutbound.value) return false
  // 如果有待处理的出库单（草稿状态），禁用按钮
  // 注意：has_pending_outbound 可能是数字 0/1 或布尔值 false/true
  const hasPending = Number(row.hasPendingOutbound) === 1 || row.hasPendingOutbound === true
  if (hasPending) {
    return false
  }
  // 如果正在处理中，禁用按钮
  const itemKey = `${row.orderId}_${row.materialId}`
  if (processingItems.value.has(itemKey)) {
    return false
  }
  // 未发数量大于0，且库存大于0（转换为数字比较）
  const unshippedQty = Number(row.unshippedQuantity) || 0
  const stockQty = Number(row.stockQuantity) || 0
  const canShipResult = unshippedQty > 0 && stockQty > 0
  return canShipResult
}
// 单个发货
const handleSingleShipping = (row) => {
  if (!canCreateOutbound.value) return
  // 防止重复打开对话框
  if (shippingDialogVisible.value || shippingLoading.value) {
    ElMessage.warning('请先完成当前发货操作')
    return
  }

  detailDialogVisible.value = false
  isBatchShipping.value = false
  shippingItems.value = [{
    ...row,
    shippingQuantity: Math.min(row.unshippedQuantity, row.stockQuantity || 0)
  }]
  shippingForm.outbound_date = dayjs().format('YYYY-MM-DD')
  shippingForm.remark = ''
  shippingDialogVisible.value = true
}
// 批量发货
const handleBatchShipping = () => {
  if (!canCreateOutbound.value) return
  // 防止重复打开对话框
  if (shippingDialogVisible.value || shippingLoading.value) {
    ElMessage.warning('请先完成当前发货操作')
    return
  }

  if (selectedRows.value.length === 0) {
    ElMessage.warning('请先选择要发货的订单项')
    return
  }

  const customerIds = [...new Set(selectedRows.value.map(r => r.customerId).filter(id => id !== null && id !== undefined))]
  if (customerIds.length > 1) {
    ElMessage.warning('同一出库单只能包含同一客户的订单项，请先取消不同客户的勾选')
    return
  }

  detailDialogVisible.value = false
  isBatchShipping.value = true
  shippingItems.value = selectedRows.value.map(row => ({
    ...row,
    shippingQuantity: Math.min(row.unshippedQuantity, row.stockQuantity || 0)
  }))
  shippingForm.outbound_date = dayjs().format('YYYY-MM-DD')
  shippingForm.remark = ''
  shippingDialogVisible.value = true
}
// 处理发货数量输入
const handleShippingQuantityInput = (row) => {
  // 确保输入的是数字
  if (isNaN(row.shippingQuantity) || row.shippingQuantity === null || row.shippingQuantity === '') {
    row.shippingQuantity = 0
    return
  }

  // 转换为整数
  row.shippingQuantity = Math.floor(Number(row.shippingQuantity))

  // 限制最小值
  if (row.shippingQuantity < 0) {
    row.shippingQuantity = 0
  }

  // 限制最大值（不能超过未发数量和库存中的较小值）
  const maxQuantity = Math.min(row.unshippedQuantity, row.stockQuantity || 0)
  if (row.shippingQuantity > maxQuantity) {
    row.shippingQuantity = maxQuantity
  }
}
// 格式化日期为 YYYY-MM-DD（供数据库使用）
const formatDateForDB = (date) => {
  if (!date) return null
  const d = new Date(date)
  const year = d.getFullYear()
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
// 确认发货
const confirmShipping = async () => {
  if (!canCreateOutbound.value) return
  // 🔒 第一层防护：防止重复提交（在确认对话框之前检查）
  if (shippingLoading.value) {
    ElMessage.warning('正在处理中，请勿重复操作')
    return
  }
  // 验证发货数量
  const validItems = shippingItems.value.filter(item => item.shippingQuantity > 0)
  if (validItems.length === 0) {
    ElMessage.warning('请至少输入一个发货数量')
    return
  }
  // 🔒 第二层防护：在显示确认对话框前立即设置 loading 状态
  // 这样可以防止用户在对话框显示期间多次点击按钮
  shippingLoading.value = true
  try {
    // 确认对话框
    await ElMessageBox.confirm(
      `确认为 ${validItems.length} 个订单项生成出库单？`,
      '确认发货',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning'
      }
    )
    if (!canCreateOutbound.value) return
    // 构建出库单数据（批量和单个使用统一结构）
    const orderIds = [...new Set(validItems.map(item => item.orderId))]
    const outboundData = {
      orderId: orderIds.length === 1 ? orderIds[0] : null,
      relatedOrders: orderIds,
      isMultiOrder: orderIds.length > 1,
      deliveryDate: formatDateForDB(shippingForm.outbound_date),
      status: 'draft',
      remarks: shippingForm.remark,
      items: validItems.map(item => ({
        productId: item.materialId,
        quantity: item.shippingQuantity,
        sourceOrderId: item.orderId,
        sourceOrderNo: item.orderNo
      }))
    }
    // 🔒 第三层防护：后端会进行幂等性检查（基于订单ID和时间窗口）
    // 调用销售出库API创建出库单
    await salesApi.createOutbound(outboundData)
    ElMessage.success(isBatchShipping.value ? '批量出库单创建成功' : '出库单创建成功')
    // 将订单项标记为正在处理（禁用发货按钮）
    validItems.forEach(item => {
      const itemKey = `${item.orderId}_${item.materialId}`
      processingItems.value.add(itemKey)
    })
    shippingDialogVisible.value = false
    selectedRows.value = []
    await fetchDeliveryStats() // 刷新列表
  } catch (error) {
    // 用户取消操作
    if (error === 'cancel') {
      // 用户取消了确认对话框，重置 loading 状态
      shippingLoading.value = false
      return
    }
    console.error('创建出库单失败:', error)
    // 提取后端返回的错误信息
    const errorMsg = getApiErrorMessage(error, '网络错误')
    // 如果是重复提交错误（409状态码），显示警告而不是错误
    if (error.response?.status === 409) {
      ElMessage.warning(errorMsg)
    } else {
      ElMessage.error('创建出库单失败: ' + errorMsg)
    }
  } finally {
    // 只有在非取消的情况下才重置 loading 状态
    // 如果是取消，loading 已经在 catch 中重置了
    if (shippingLoading.value) {
      shippingLoading.value = false
    }
  }
}
// 禁用未来日期
const disabledDate = (time) => {
  return time.getTime() > Date.now()
}
// 页面加载时获取数据
let statsActivatedOnce = false
onMounted(() => {
  // 如果URL中有订单号，自动填充到搜索框
  if (route.query.orderNo) {
    searchForm.search = route.query.orderNo
    ElMessage.info(`已自动筛选订单: ${route.query.orderNo}`)
  }
  fetchDeliveryStats()
})
onActivated(() => {
  if (!statsActivatedOnce) {
    statsActivatedOnce = true
    return
  }
  fetchDeliveryStats()
})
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
.search-form {
  margin-bottom: 0;
}
/* 数据卡片底部留白（当有浮动栏时） */
.data-card.has-floating-bar {
  padding-bottom: 120px;
}
.text-red {
  color: var(--color-danger);
  font-weight: bold;
}
.text-green {
  color: var(--color-success);
  font-weight: bold;
}
.order-info {
  margin-bottom: var(--spacing-lg);
}
.order-info h4,
.delivery-details h4 {
  margin: 0 0 16px 0;
  color: var(--color-text-primary);
  font-size: 16px;
  font-weight: 600;
}
:deep(.el-progress-bar__outer) {
  border-radius: var(--radius-sm);
}
:deep(.el-progress-bar__inner) {
  border-radius: var(--radius-sm);
}
:deep(.el-table .el-table__cell) {
  padding: 8px 0;
}
:deep(.el-card__body) {
  padding: 20px;
}
:deep(.el-form--inline .el-form-item) {
  margin-right: 16px;
  margin-bottom: var(--spacing-base);
}
/* 发货对话框样式 */
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
