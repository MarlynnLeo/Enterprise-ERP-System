<!--
/**
 * SalesReturns.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page outbound-container">
    <!-- 页面标题 -->
    <PageHeader title="销售退货" subtitle="管理销售退货与处理">
      <template #actions>
<el-button type="primary" :icon="Plus" @click="openCreateDialog" v-permission="'sales:returns:create'">增加退货单</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :loading="loading"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchQuery"
            placeholder="物料名称"
            @keyup.enter="handleSearch"
            clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="退货状态">
          <el-select v-model="statusFilter" placeholder="退货状态" clearable @change="handleSearch" class="w-full">
            <el-option
              v-for="item in returnStatuses"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="日期范围">
          <el-date-picker
            v-model="dateRange"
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
        <div class="stat-value">{{ returnStats.total }}</div>
        <div class="stat-label">全部退货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.pending }}</div>
        <div class="stat-label">待审批</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.approved }}</div>
        <div class="stat-label">已审批</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.completed }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.rejected }}</div>
        <div class="stat-label">已拒绝</div>
      </el-card>
    </div>

    <!-- 退货单表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="销售退货管理" :loading="loading" :batch-actions="batchActions" :batch-refresh="fetchData"
        ref="returnTableRef"
        :data="returnRecords"
        border
        class="w-full"
        v-loading="loading"
        table-layout="fixed"
        @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))"
      >


        <el-table-column prop="returnNo" label="退货单号" width="150" fixed />
        <el-table-column prop="orderNo" label="原订单号" width="150" />
        <el-table-column prop="customerName" label="客户名称" min-width="450" />
        <el-table-column prop="returnDate" label="退货日期" width="200">
          <template #default="scope">
            {{ formatDate(scope.row.returnDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="returnAmount" label="退款金额" width="120">
          <template #default="scope">
            {{ formatCurrency(scope.row.returnAmount) }}
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="getReturnStatusType(scope.row.status)">{{ getReturnStatusText(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">

            <!-- 待审批状态：可以审批通过或拒绝 -->
            <template v-if="scope.row.status === 'pending'">
              <el-button
                size="small"
                type="success"
                @click="handleApprove(scope.row)"

                :disabled="statusUpdating"
              v-permission="'sales:returns:update'">
                审批通过
              </el-button>
              <el-button
                size="small"
                type="danger"
                v-permission="'sales:returns:update'"
                :disabled="statusUpdating"
                @click="handleReject(scope.row)"
              >
                拒绝
              </el-button>
            </template>

            <!-- 已审批状态：可以完成 -->
            <el-button
              v-if="scope.row.status === 'approved'"
              v-permission="'sales:returns:update'"
              :disabled="statusUpdating"
              size="small"
              type="warning"
              @click="handleComplete(scope.row)"
            >
              完成
            </el-button>
            <el-button
              v-if="canResubmitReturn(scope.row)"
              v-permission="'sales:returns:update'"
              size="small" type="warning" :loading="statusUpdating"
              @click="handleComplete(scope.row)"
            >重新提交入库审核</el-button>
            <el-button
              v-if="scope.row.status === 'completed'"
              v-permission="'finance:ar:create'"
              size="small"
              type="primary"
              :loading="creditNoteLoadingId === scope.row.id"
              @click="handleGenerateCreditNote(scope.row)"
            >
              生成红字应收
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
          @current-change="handleCurrentChange"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 退货单详情对话框 -->
    <AppDialog
      v-model="detailsVisible"
      title="退货单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="salesReturnViewNavigation"
      :detail-source="returnTableRef"
      :detail-record="currentReturn"
      :detail-loading="detailsLoading || statusUpdating"
    >
      <div :aria-busy="detailsLoading" class="min-h-form">
        <template v-if="currentReturn">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="退货单号">{{ currentReturn.returnNo || '未生成退货单号' }}</el-descriptions-item>
          <el-descriptions-item label="关联订单号">{{ currentReturn.orderNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="客户名称">{{ currentReturn.customerName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="退货日期">{{ formatDate(currentReturn.returnDate) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getReturnStatusType(currentReturn.status)">{{ getReturnStatusText(currentReturn.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="创建时间">{{ formatDateTime(currentReturn.createdAt) }}</el-descriptions-item>
          <el-descriptions-item label="退货原因" :span="2">{{ currentReturn.returnReason || '-' }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="2" v-if="currentReturn.remarks">{{ currentReturn.remarks }}</el-descriptions-item>
        </el-descriptions>

        <h3 class="mt-4">退货明细</h3>
        <el-table :data="currentReturn.items || []" class="w-full" border table-layout="fixed">
          <el-table-column type="index" width="50" label="#" />
          <el-table-column prop="materialCode" label="物料编码" width="120" />
          <el-table-column prop="materialName" label="物料名称" min-width="160" />
          <el-table-column prop="specification" label="规格" min-width="140" />
          <el-table-column prop="unitName" label="单位" width="80" />
          <el-table-column prop="quantity" label="退货数量" width="100" />
          <el-table-column label="未税金额" width="110">
            <template #default="{ row }">{{ formatCurrency(row.amount) }}</template>
          </el-table-column>
          <el-table-column label="税额" width="100">
            <template #default="{ row }">{{ formatCurrency(row.taxAmount) }}</template>
          </el-table-column>
          <el-table-column label="价税合计" width="110">
            <template #default="{ row }">{{ formatCurrency(row.totalAmount) }}</template>
          </el-table-column>
          <el-table-column prop="reason" label="明细原因" min-width="160" />
        </el-table>

        <InventoryApprovalPanel
          v-if="currentReturn?.id || currentReturn?.returnNo"
          source-type="sales_return"
          :active="detailsVisible && !detailsLoading"
          :source-id="currentReturn.id"
          :source-no="currentReturn.returnNo"
          :prefetched="prefetchedReturnApproval"
          @changed="handleApprovalChanged"
        />
        </template>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="detailsVisible = false">关闭</el-button>
          <el-button type="primary" @click="handlePrintReturn" :loading="printLoading" :disabled="detailsLoading || !currentReturn?.id">打印</el-button>
        </span>
      </template>
    </AppDialog>
    <!-- 新增退货单对话框 -->
    <AppDialog
      v-model="createDialog.visible"
      title="新增退货单"
      mode="form"
      wide
    >
      <el-form :model="createForm" ref="createFormRef" label-width="100px">
        <el-form-item label="选择出库单" required>
          <div style="display:flex; gap:8px; align-items:center;">
            <el-input v-model="createForm.outbound.outboundNo" placeholder="请选择已完成的出库单" disabled />
            <el-button type="primary" @click="openOutboundDialog">选择出库单</el-button>
            <span v-if="createForm.outbound.customerName">客户：{{ createForm.outbound.customerName }}</span>
          </div>
        </el-form-item>
        <el-form-item v-if="createForm.sourceOrders.length > 1" label="来源订单" required>
          <el-select v-model="createForm.orderId" placeholder="选择本次退货的订单">
            <el-option v-for="order in createForm.sourceOrders" :key="order.id" :value="order.id" :label="order.orderNo" />
          </el-select>
        </el-form-item>
        <el-form-item label="退货日期" required>
          <el-date-picker v-model="createForm.returnDate" type="date" value-format="YYYY-MM-DD" placeholder="选择日期" />
        </el-form-item>
        <el-form-item label="退货原因" required>
          <el-input v-model="createForm.returnReason" placeholder="请输入退货原因" />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="createForm.remarks" type="textarea" :rows="2" placeholder="备注（可选）" />
        </el-form-item>

        <el-divider content-position="center">退货明细</el-divider>
        <el-table :data="visibleReturnItems" border class="w-full">
          <el-table-column type="index" width="50" label="#" />
          <el-table-column prop="materialCode" label="产品编码" width="120" />
          <el-table-column prop="materialName" label="产品名称" min-width="140" />
          <el-table-column prop="specification" label="规格" min-width="140" />
          <el-table-column prop="unitName" label="单位" width="60" />
          <el-table-column label="可退数量" width="100">
            <template #default="{ row }">{{ row.quantity }}</template>
          </el-table-column>
          <el-table-column label="退货数量" width="100">
            <template #default="{ row }">
              <el-input
                v-model="row.returnQuantity"
                type="number"
                :min="0"
                :max="row.quantity"
                placeholder="请输入退货数量"
                @input="validateReturnQuantity(row)"
              />
            </template>
          </el-table-column>
          <el-table-column prop="reason" label="明细原因" min-width="120">
            <template #default="{ row }">
              <el-input v-model="row.reason" placeholder="原因" />
            </template>
          </el-table-column>
        </el-table>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="createDialog.visible = false">取消</el-button>
          <el-button v-permission="'sales:returns:create'" type="primary" :loading="createSubmitting" @click="submitCreate">提交</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 选择出库单对话框 -->
    <AppDialog
      v-model="outboundDialog.visible"
      :loading="outboundPicker.loading.value"
      title="选择已完成的出库单"
      mode="form"
      wide
    >
      <div style="display:flex; gap:8px; margin-bottom:12px;">
        <el-input  v-model="outboundDialog.keyword" placeholder="按出库单号/客户名搜索" clearable @keyup.enter="loadOutbounds" />
        <el-button type="primary" @click="loadOutbounds">查询</el-button>
      </div>
      <el-table :data="outboundDialog.list" border height="380">
        <el-table-column prop="outboundNo" label="出库单号" width="140" />
        <el-table-column prop="orderNo" label="关联订单" width="120" />
        <el-table-column prop="customerName" label="客户" min-width="140" />
        <el-table-column prop="deliveryDate" label="出库日期" width="120" />
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getSalesStatusColor(row.status)">
              {{ getSalesStatusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="120" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="{ row }">
            <el-button size="small" type="primary" @click="selectOutbound(row)">选择</el-button>
          </template>
        </el-table-column>
      </el-table>
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="outboundDialog.page"
          v-model:page-size="outboundDialog.pageSize"
          layout="total, sizes, prev, pager, next"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="outboundDialog.total"
          @current-change="loadOutbounds"
          @size-change="onOutboundPageSize"
        />
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="outboundDialog.visible = false">关闭</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { toRef } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatDate, formatDateTime } from '@/utils/helpers/dateUtils'
import { formatCurrency } from '@/utils/helpers/formatters'
import dayjs from 'dayjs'
import { ref, reactive, onMounted, onActivated, computed, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { useAuthStore } from '@/stores/auth'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { salesApi } from '@/api'
import { financeApi } from '@/api/finance'
import { Plus } from '@element-plus/icons-vue'
import printService from '@/services/printService'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue'
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader'
// 退货单详情相关
const detailsVisible = ref(false)
const currentReturn = ref(null)
const prefetchedReturnApproval = ref(null)
const returnTableRef = ref(null)
const detailsLoading = ref(false)
const creditNoteLoadingId = ref(null)
const authStore = useAuthStore()
const statusUpdating = ref(false)
const createSubmitting = ref(false)
let detailRequestSequence = 0
let detailLoadedForSession = false
let listRequestSequence = 0
const canResubmitReturn = row => Boolean(row?.id) && authStore.hasPermission('sales:returns:update') &&
  row.status === 'completed' && row.financeStatus === 'rejected' && [true, 1].includes(row.canResubmitInventory)

const handleGenerateCreditNote = async (row) => {
  if (!row?.id || row.status !== 'completed' || !authStore.hasPermission('finance:ar:create') || creditNoteLoadingId.value !== null) return
  creditNoteLoadingId.value = row.id
  try {
    const result = await financeApi.integration.generateARCreditNoteFromSalesReturn(row.id)
    ElMessage.success(result.message || '红字应收与会计凭证生成成功')
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '生成红字应收失败'))
  } finally {
    creditNoteLoadingId.value = null
  }
}

// 获取退货单状态类型（使用统一的销售状态颜色）
const getReturnStatusType = (status) => getSalesReturnStatusColor(status)

// 获取退货单状态文本（使用统一的销售状态文本）
const getReturnStatusText = (status) => getSalesReturnStatusText(status) || status

const createDialog = reactive({ visible: false })
const createFormRef = ref(null)
const createForm = reactive({
  outbound: { id: null, outboundNo: '', orderNo: '', customerName: '' },
  orderId: null,
  sourceOrders: [],
  returnDate: dayjs().format('YYYY-MM-DD'),
  returnReason: '',
  remarks: '',
  items: []
})
const visibleReturnItems = computed(() => createForm.items.filter(item => Number(item.sourceOrderId) === Number(createForm.orderId)))

import { getSalesStatusText, getSalesStatusColor, getSalesReturnStatusText, getSalesReturnStatusColor, SALES_RETURN_STATUS_OPTIONS } from '@/constants/systemConstants'
import { parseResponseData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { getApiErrorMessage } from '@/utils/errorHandler'
const outboundDialog = reactive({
  visible: false,
  keyword: '',
  page: 1,
  pageSize: 50,
  total: 0,
  list: []
})
const outboundPicker = useDialogLoadSession(toRef(outboundDialog, 'visible'))
onDeactivated(() => { outboundDialog.visible = false; outboundPicker.invalidate() })

const loading = ref(false)
const returnRecords = ref([])
const {
  previousItem: previousViewReturn,
  nextItem: nextViewReturn,
  hasPrevious: hasPreviousViewReturn,
  hasNext: hasNextViewReturn,
  setCurrentItem: setCurrentViewReturn
} = useListDetailNavigation(returnRecords)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const total = ref(0)
const searchQuery = ref('')
const statusFilter = ref('')
const dateRange = ref([])
const isBlankAmount = (value) => value === null || value === undefined || value === ''

// 退货单统计数据
const returnStats = ref({
  total: 0,
  pending: 0,
  approved: 0,
  completed: 0,
  rejected: 0
})

// 状态映射 - 使用统一配置中心的销售退货状态
const returnStatuses = SALES_RETURN_STATUS_OPTIONS

// 删除未使用的状态映射函数，保留实际使用的退货单和订单状态映射

// 计算统计数据
const calculateReturnStats = () => {
  const stats = {
    total: returnRecords.value.length,
    pending: 0,
    approved: 0,
    completed: 0,
    rejected: 0
  }

  returnRecords.value.forEach(record => {
    if (record.status === 'pending') stats.pending++
    else if (record.status === 'approved') stats.approved++
    else if (record.status === 'completed') stats.completed++
    else if (record.status === 'rejected') stats.rejected++
  })

  returnStats.value = stats
}

// ========== 新增退货单相关 ==========
// 打开新增对话框
const openCreateDialog = () => {
  // 重置表单
  createForm.outbound = { id: null, outboundNo: '', orderNo: '', customerName: '' }
  createForm.returnDate = dayjs().format('YYYY-MM-DD')
  createForm.returnReason = ''
  createForm.remarks = ''
  createForm.items = []
  createForm.orderId = null
  createForm.sourceOrders = []
  createDialog.visible = true
}

// 选择出库单对话框
const openOutboundDialog = async () => {
  outboundDialog.visible = true
  outboundDialog.page = 1
  await loadOutbounds()
}

const onOutboundPageSize = async (size) => {
  outboundDialog.pageSize = size
  outboundDialog.page = 1
  await loadOutbounds()
}

// 验证退货数量
const validateReturnQuantity = (row) => {
  // 确保输入值是数字
  const value = parseFloat(row.returnQuantity)
  if (isNaN(value) || value < 0) {
    row.returnQuantity = 0
    return
  }

  // 确保不超过可退数量
  if (value > row.quantity) {
    row.returnQuantity = row.quantity
    ElMessage.warning(`退货数量不能超过可退数量 ${row.quantity}`)
    return
  }

  row.returnQuantity = value
}

const loadOutbounds = async () => {
  const session = outboundPicker.begin()
  if (!session) return
  try {
    const params = {
      page: outboundDialog.page,
      pageSize: outboundDialog.pageSize,
      search: outboundDialog.keyword || undefined,
      status: 'completed', // 只获取已完成的出库单
      allYears: true
    }
    const resp = await salesApi.getOutbounds(params, { headers: { 'X-Data-Year': 'all' } })
    if (!session.isCurrent()) return
    // 适配后端的 { list, total } 结构和其他常见数据结构
    const responseData = resp.data || resp;
    const data = responseData.list || responseData.items || responseData.data || responseData || [];
    outboundDialog.list = Array.isArray(data) ? data : [];
    outboundDialog.total = parseInt(responseData.total) || outboundDialog.list.length;
  } catch (error) {
    if (!session.isCurrent()) return
    console.error('获取出库单列表失败:', error)
    ElMessage.error('获取出库单列表失败')
  } finally {
    session.finish()
  }
}

const selectOutbound = async (row) => {
  try {
    // 获取出库单详情，拿到明细
    const resp = await salesApi.getOutbound(row.id)
    const outboundData = resp.data || resp

    // 设置出库单信息
    createForm.outbound = {
      id: outboundData.id,
      outboundNo: outboundData.outboundNo,
      orderNo: outboundData.orderNo || '',
      customerName: outboundData.customerName || ''
    }

    // 设置退货明细（基于出库明细）
    createForm.sourceOrders = (outboundData.relatedOrderDetails || []).map(order => ({ ...order, id: Number(order.id) }))
    if (!createForm.sourceOrders.length && outboundData.orderId) createForm.sourceOrders = [{ id: Number(outboundData.orderId), orderNo: outboundData.orderNo }]
    createForm.orderId = createForm.sourceOrders[0]?.id || null
    createForm.items = (outboundData.items || []).map(item => ({
      sourceOrderId: item.sourceOrderId || outboundData.orderId,
      materialId: item.materialId || item.productId,
      materialCode: item.materialCode || item.productCode,
      materialName: item.materialName || item.productName,
      specification: item.specification || '',
      unitName: item.unitName || '个',
      quantity: item.returnableQuantity ?? item.quantity, // 可退数量（已扣减历史退货）
      returnQuantity: 0, // 退货数量，用户可编辑
      reason: '' // 明细退货原因
    }))

    outboundDialog.visible = false
    ElMessage.success('出库单选择成功')
  } catch (error) {
    console.error('获取出库单详情失败:', error)
    ElMessage.error('获取出库单详情失败')
  }
}

// 提交创建
const submitCreate = async () => {
  if (!createDialog.visible || createSubmitting.value || !authStore.hasPermission('sales:returns:create')) return
  createSubmitting.value = true
  try {
    if (!createForm.outbound.id) return ElMessage.warning('请选择出库单')
    if (!createForm.returnDate) return ElMessage.warning('请选择退货日期')
    if (!createForm.returnReason) return ElMessage.warning('请输入退货原因')

    // 验证退货明细
    const validItems = visibleReturnItems.value.filter(i => Number(i.returnQuantity) > 0)
    if (validItems.length === 0) return ElMessage.warning('请至少填写1条退货数量')

    // 验证退货数量不能超过原数量
    for (const item of validItems) {
      const returnQty = Number(item.returnQuantity)
      const originalQty = Number(item.quantity)
      if (returnQty > originalQty) {
        ElMessage.error(`商品 ${item.materialName} 的退货数量不能超过原数量`)
        return
      }
      if (!Number.isSafeInteger(returnQty) || returnQty <= 0) {
        ElMessage.error(`商品 ${item.materialName} 的退货数量必须为正整数`)
        return
      }
    }

    const payload = {
      outboundId: createForm.outbound.id,
      orderId: createForm.orderId,
      outboundNo: createForm.outbound.outboundNo,
      orderNo: createForm.outbound.orderNo,
      customerName: createForm.outbound.customerName,
      returnDate: createForm.returnDate,
      returnReason: createForm.returnReason,
      remarks: createForm.remarks,
      items: validItems.map(i => ({
        productId: i.materialId,
        quantity: Number(i.returnQuantity),
        reason: i.reason || ''
      }))
    }

    await salesApi.createReturn(payload)
    ElMessage.success('创建退货单成功')
    createDialog.visible = false
    await fetchData()
  } catch (e) {
    console.error('创建退货单失败:', e)
    ElMessage.error(getApiErrorMessage(e, '创建退货单失败'))
  } finally {
    createSubmitting.value = false
  }
}
// 搜索方法
const handleSearch = () => {
  currentPage.value = 1
  fetchData()
}

// 重置搜索方法
const resetSearch = () => {
  searchQuery.value = ''
  statusFilter.value = ''
  dateRange.value = []
  currentPage.value = 1
  fetchData()
}

// 获取退货单数据（从后端）
const listRequests = usePageRequestScope({ onLeave: () => { loading.value = false } })
const fetchData = async () => {
  const isCurrent = listRequests.start('list')
  if (!isCurrent()) return
  const request = ++listRequestSequence
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      search: searchQuery.value || undefined,
      status: statusFilter.value || undefined,
      startDate: Array.isArray(dateRange.value) && dateRange.value[0] ? dateRange.value[0] : undefined,
      endDate: Array.isArray(dateRange.value) && dateRange.value[1] ? dateRange.value[1] : undefined
    }
    const resp = await salesApi.getReturns(params)
    if (!isCurrent() || request !== listRequestSequence) return
    const data = parseResponseData(resp, {})
    const items = Array.isArray(data.items) ? data.items : (Array.isArray(data) ? data : [])

    // 适配后端数据到表格结构
    returnRecords.value = items.map((it, idx) => ({
      ...it,
      id: it.id || `RET_${idx}`, // 保持数字ID用于API调用
      returnNo: it.returnNo || `待生成-${idx + 1}`, // 显示用的退货单号，不回退到内部ID
      orderNo: it.orderNo || '-',
      customerName: it.customerName || '-',
      returnDate: it.returnDate,
      returnAmount: isBlankAmount(it.totalAmount) ? null : Number(it.totalAmount),
      status: it.status || '待审批',
      reason: it.returnReason || '-', // 添加退货原因
      items: it.items || []
    }))

    total.value = Number(data.total ?? returnRecords.value.length)
    calculateReturnStats()
    if (data.statusStats) {
      const stats = data.statusStats
      returnStats.value = {
        total: ['draft', 'pending', 'approved', 'completed', 'rejected', 'cancelled'].reduce((sum, status) => sum + Number(stats[`${status}Count`] || 0), 0),
        pending: Number(stats.pendingCount || 0), approved: Number(stats.approvedCount || 0),
        completed: Number(stats.completedCount || 0), rejected: Number(stats.rejectedCount || 0),
      }
    }
  } catch (error) {
    if (request !== listRequestSequence) return
    console.error('获取退货单数据失败:', error)
    ElMessage.error('获取退货单数据失败')
    returnRecords.value = []
    total.value = 0
  } finally {
    if (request === listRequestSequence) loading.value = false
  }
}

// 在组件挂载时获取数据
let returnsActivatedOnce = false
onMounted(() => {
  fetchData()
})
onActivated(() => {
  if (!returnsActivatedOnce) {
    returnsActivatedOnce = true
    return
  }
  fetchData()
})

// 查看详情
const handleView = async (row) => {
  if (!row?.id || !authStore.hasPermission('sales:returns:view')) return
  const request = ++detailRequestSequence
  const keepDetail = detailLoadedForSession
  detailsVisible.value = true
  detailsLoading.value = true
  try {
    const resp = await salesApi.getReturnDetails(row.id)
    if (request !== detailRequestSequence || !detailsVisible.value) return
    const data = parseResponseData(resp, null)
    if (!data?.id) throw new Error('退货单详情为空')
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'sales_return',
      sourceId: data.id,
      sourceNo: data.returnNo,
    })
    if (request !== detailRequestSequence || !detailsVisible.value) return
    prefetchedReturnApproval.value = approvalSnapshot
    currentReturn.value = { ...data, items: data.items || [] }
    detailLoadedForSession = true
    setCurrentViewReturn(row)
  } catch (error) {
    if (request !== detailRequestSequence || !detailsVisible.value) return
    console.error('获取退货单详情失败:', error)
    ElMessage.error('获取退货单详情失败')
    if (!keepDetail) detailsVisible.value = false
  } finally {
    if (request === detailRequestSequence) detailsLoading.value = false
  }
}

const clearReturnDetail = () => {
  prefetchedReturnApproval.value = null
  detailLoadedForSession = false
  detailRequestSequence += 1
  detailsLoading.value = false
}
watch(detailsVisible, visible => { if (!visible) clearReturnDetail() }, { flush: 'sync' })
onBeforeUnmount(() => { clearReturnDetail(); listRequestSequence += 1 })
onDeactivated(() => { detailsVisible.value = false; clearReturnDetail() })

const refreshReturn = async (id, context = detailRequestSequence) => {
  await fetchData()
  if (id && detailsVisible.value && context === detailRequestSequence && currentReturn.value?.id === id) await handleView({ id })
}
const handleApprovalChanged = () => refreshReturn(currentReturn.value?.id)

const handleViewPrevious = () => {
  if (previousViewReturn.value) handleView(previousViewReturn.value)
}

const handleViewNext = () => {
  if (nextViewReturn.value) handleView(nextViewReturn.value)
}

const salesReturnViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewReturn.value,
  hasNext: hasNextViewReturn.value,
  loading: detailsLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))

const batchActions = [
  { key: 'approve', label: '审批通过', type: 'success', permission: 'sales:returns:update',
    canRun: row => row.status === 'pending', execute: row => salesApi.updateReturn(row.id, { status: 'approved' }) },
  { key: 'reject', label: '拒绝审批', type: 'warning', permission: 'sales:returns:update',
    canRun: row => row.status === 'pending', fields: [{ key: 'reason', label: '拒绝原因', type: 'textarea', required: true }],
    execute: async (row, values) => {
      const response = await salesApi.getReturnDetails(row.id)
      const data = parseResponseData(response, {})
      return salesApi.updateReturn(row.id, { status: 'rejected', remarks: `${data.remarks || ''}\n拒绝原因：${values.reason}` })
    } },
  { key: 'complete', label: '完成退货入库', type: 'success', permission: 'sales:returns:update',
    canRun: row => row.status === 'approved', execute: row => salesApi.updateReturn(row.id, { status: 'completed' }) },
  { key: 'resubmit', label: '重新提交入库审核', type: 'warning', permission: 'sales:returns:update',
    canRun: canResubmitReturn, execute: row => salesApi.updateReturn(row.id, { status: 'completed' }) },
  { key: 'credit-note', label: '下推红字应收', type: 'primary', permission: 'finance:ar:create',
    canRun: row => row.status === 'completed', execute: row => financeApi.integration.generateARCreditNoteFromSalesReturn(row.id) }
]
// 通用状态更新函数
const updateReturnStatus = async (row, status, remarks = null) => {
  const context = detailRequestSequence
  await salesApi.updateReturn(row.id, {
    status,
    ...(remarks !== null ? { remarks } : {}),
  })
  for (const record of [row, currentReturn.value, ...returnRecords.value]) {
    if (record?.id !== row.id) continue
    record.status = status
    if (status === 'completed') { record.financeStatus = 'pending'; record.canResubmitInventory = false }
  }
  await refreshReturn(row.id, context)
}

// 审批通过
const handleApprove = async (row) => {
  if (!row?.id || row.status !== 'pending' || statusUpdating.value || !authStore.hasPermission('sales:returns:update')) return
  statusUpdating.value = true
  try {
    await ElMessageBox.confirm('确定要审批通过此退货单吗？', '审批通过', {
      confirmButtonText: '确定', cancelButtonText: '取消', type: 'success'
    })
    if (row.status !== 'pending' || !authStore.hasPermission('sales:returns:update')) return
    await updateReturnStatus(row, 'approved')
    ElMessage.success(`退货单 ${row.returnNo || '未命名'} 已审批通过`)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '审批失败，请重试'))
  } finally { statusUpdating.value = false }
}

// 拒绝审批
const handleReject = async (row) => {
  if (!row?.id || row.status !== 'pending' || statusUpdating.value || !authStore.hasPermission('sales:returns:update')) return
  statusUpdating.value = true
  try {
    const { value: rejectReason } = await ElMessageBox.prompt('请输入拒绝原因', '拒绝审批', {
      confirmButtonText: '确定', cancelButtonText: '取消', inputPattern: /\S+/, inputErrorMessage: '拒绝原因不能为空'
    })
    if (row.status !== 'pending' || !authStore.hasPermission('sales:returns:update')) return
    const response = await salesApi.getReturnDetails(row.id)
    const fullReturnData = parseResponseData(response, {})
    const newRemarks = (fullReturnData.remarks || '') + `\n拒绝原因：${rejectReason}`
    await updateReturnStatus(row, 'rejected', newRemarks)
    ElMessage.success(`退货单 ${row.returnNo || '未命名'} 已拒绝`)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '拒绝失败，请重试'))
  } finally { statusUpdating.value = false }
}

// 完成退货
const handleComplete = async (row) => {
  const retry = canResubmitReturn(row)
  if (!row?.id || (row.status !== 'approved' && !retry) || statusUpdating.value || !authStore.hasPermission('sales:returns:update')) return
  statusUpdating.value = true
  try {
    await ElMessageBox.confirm(retry ? '重新提交已驳回的退货入库，等待财务审核？' : '确定要完成此退货单吗？完成后将无法修改。', retry ? '重新提交入库审核' : '完成退货', {
      confirmButtonText: '确定', cancelButtonText: '取消', type: 'warning'
    })
    if (!authStore.hasPermission('sales:returns:update') || (retry ? !canResubmitReturn(row) : row.status !== 'approved')) return
    await updateReturnStatus(row, 'completed')
    ElMessage.success(retry ? '已重新提交入库审核' : `退货单 ${row.returnNo || '未命名'} 已完成`)
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, retry ? '重新提交失败，请重试' : '完成失败，请重试'))
  } finally { statusUpdating.value = false }
}

// 处理每页显示数量变化
const handleSizeChange = (val) => {
  currentPage.value = 1
  pageSize.value = val
  fetchData()
}

// 处理当前页码变化
const handleCurrentChange = (val) => {
  currentPage.value = val
  fetchData()
}
// ========== 打印功能 ==========
const printLoading = ref(false)
const handlePrintReturn = async () => {
  if (!detailsVisible.value || detailsLoading.value || !currentReturn.value?.id || printLoading.value || !authStore.hasPermission('sales:returns:view')) return
  printLoading.value = true
  try {
    const ret = currentReturn.value
    const printData = {
      return_no: ret.returnNo || '',
      returnDate: formatDate(ret.returnDate) || '',
      customerName: ret.customerName || '',
      orderNo: ret.orderNo || '',
      reason: ret.returnReason || '',
      operator: ret.createdByName || '',
      items: (ret.items || []).map((item, idx) => ({
        index: idx + 1,
        materialCode: item.materialCode || item.productCode || '',
        materialName: item.materialName || item.productName || '',
        specification: item.specification || '',
        quantity: parseFloat(item.quantity || item.returnQuantity || 0).toFixed(2),
        unitName: item.unitName || '',
        remark: item.reason || item.remark || ''
      }))
    }
    const html = await printService.generateByDefaultTemplate('sales', 'sales_return', printData)
    printService.previewDocument(html)
  } catch (error) {
    console.error('打印退货单失败:', error)
    ElMessage.error(`打印失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    printLoading.value = false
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

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: var(--spacing-base);
}

.operation-group {
  display: flex;
  gap: 4px;
}

.return-detail {
  padding: 16px;
}


:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
