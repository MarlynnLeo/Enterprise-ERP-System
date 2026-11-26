<!--
/**
 * SalesQuotations.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page quotation-container">
    <!-- 页面标题 -->
    <PageHeader title="销售报价管理" subtitle="管理销售报价与询价">
      <template #actions>
<el-button v-permission="'sales:quotations:create'" type="primary" :icon="Plus" @click="showCreateDialog">新增报价单</el-button>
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
        <el-form-item label="报价状态">
          <el-select v-model="statusFilter" placeholder="报价状态" clearable @change="handleSearch">
              <el-option
                v-for="item in quotationStatuses"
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
              @change="handleSearch"
            value-format="YYYY-MM-DD"
            />
        </el-form-item>
      </template>
    </FinanceQueryCard>
    <!-- 统计卡片 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === ''" @click="resetStatusFilter" @keydown.enter.self.prevent="resetStatusFilter" @keydown.space.self.prevent="resetStatusFilter">
        <div class="stat-value">{{ quotationStats.total }}</div>
        <div class="stat-label">全部报价</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'draft'" @click="setStatusFilter('draft')" @keydown.enter.self.prevent="setStatusFilter('draft')" @keydown.space.self.prevent="setStatusFilter('draft')">
        <div class="stat-value">{{ quotationStats.pending }}</div>
        <div class="stat-label">待确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'accepted'" @click="setStatusFilter('accepted')" @keydown.enter.self.prevent="setStatusFilter('accepted')" @keydown.space.self.prevent="setStatusFilter('accepted')">
        <div class="stat-value">{{ quotationStats.confirmed }}</div>
        <div class="stat-label">已确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'converted'" @click="setStatusFilter('converted')" @keydown.enter.self.prevent="setStatusFilter('converted')" @keydown.space.self.prevent="setStatusFilter('converted')">
        <div class="stat-value">{{ quotationStats.converted }}</div>
        <div class="stat-label">已转订单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover" role="button" tabindex="0" :aria-pressed="statusFilter === 'expired'" @click="setStatusFilter('expired')" @keydown.enter.self.prevent="setStatusFilter('expired')" @keydown.space.self.prevent="setStatusFilter('expired')">
        <div class="stat-value">{{ quotationStats.expired }}</div>
        <div class="stat-label">已过期</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ conversionRate }}%</div>
        <div class="stat-label">转化率</div>
      </el-card>
      </div>
    <!-- 报价单表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="销售报价管理" :loading="loading" :batch-actions="batchActions" :batch-refresh="fetchData"
        ref="quotationTableRef"
        :data="quotations"
        border
        class="table-row-click w-full"
        v-loading="loading"
        table-layout="fixed"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <template #empty>
          <EmptyState description="暂无报价单数据" />
        </template>
        <el-table-column prop="quotationNo" label="报价单号" width="150" />
        <el-table-column label="客户名称" min-width="150">
          <template #default="scope">
            {{ scope.row.customerName || getCustomerName(scope.row.customerId) }}
          </template>
        </el-table-column>
        <el-table-column prop="totalAmount" label="总金额" width="120">
          <template #default="scope">
            {{ formatCurrency(scope.row.totalAmount) }}
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建日期" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.createdAt) }}
          </template>
        </el-table-column>
        <el-table-column prop="validityDate" label="有效期至" width="120">
          <template #default="scope">
            {{ formatDate(scope.row.validityDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{ getStatusLabel(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">

              <el-button
                v-if="scope.row.status === 'draft'"
                size="small"
                @click="handleEdit(scope.row)"
                v-permission="'sales:quotations:update'"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm
                v-if="scope.row.status === 'draft'"
                title="确定要删除该报价单吗？此操作无法恢复。"
                @confirm="handleDelete(scope.row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button
                    v-permission="'sales:quotations:delete'"
                    size="small"
                    type="danger"
                    :loading="actionLoadingId === scope.row.id"
                    :disabled="actionLoadingId !== null && actionLoadingId !== scope.row.id"
                  >
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
              <el-button
                v-if="scope.row.status === 'draft'"
                size="small" type="success" v-permission="'sales:quotations:update'"
                :loading="actionLoadingId === scope.row.id"
                :disabled="actionLoadingId !== null && actionLoadingId !== scope.row.id"
                @click="handleConfirm(scope.row)"
              >
                <el-icon><Check /></el-icon> 确认
              </el-button>
              <el-button
                v-if="scope.row.status === 'accepted' && !scope.row.orderId"
                size="small"
                type="success"
                v-permission="'sales:quotations:update'"
                :loading="actionLoadingId === scope.row.id"
                :disabled="actionLoadingId !== null && actionLoadingId !== scope.row.id"
                @click="handleConvert(scope.row)"
              >
                <el-icon><Right /></el-icon> 转订单
              </el-button>
            </div>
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
          @size-change="(val) => { currentPage = 1; pageSize = val; fetchData() }"
          @current-change="fetchData"
        />
      </div>
    </el-card>

    <!-- 创建/编辑报价单对话框 -->
    <AppDialog :loading="dialogLoading || quotationSaving"
      v-model="dialogVisible"
      :title="dialogType === 'create' ? '创建报价单' : '编辑报价单'"
      mode="form"
      wide
    >
      <div :aria-busy="dialogLoading">
      <el-form :model="quotationForm" ref="quotationFormRef" :rules="rules" label-width="100px">
        <el-form-item label="客户" prop="customerId">
          <el-select
            v-model="quotationForm.customerId"
            placeholder="请选择客户"
            filterable
            remote
            clearable
            :remote-method="searchCustomers"
            :loading="customerLoading"
            class="w-full"
          >
            <el-option
              v-for="customer in customers"
              :key="customer.id"
              :label="customer.name"
              :value="customer.id"
            />
          </el-select>
        </el-form-item>

        <el-form-item label="有效期至" prop="validityDate">
          <el-date-picker
            v-model="quotationForm.validityDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择有效期"
            :disabled="dialogType === 'view'"
            class="w-full"
          />
        </el-form-item>

        <!-- 添加BOM查看字段 -->
        <el-form-item label="选择BOM">
          <div class="flex-gap">
            <el-select
              v-model="selectedProductId"
              placeholder="选择产品BOM"
              filterable
              remote
              clearable
              :remote-method="searchProducts"
              :loading="productLoading"
              :disabled="dialogType === 'view'"
              @change="handleProductBomChange"
              class="w-full"
            >
              <el-option
                v-for="product in products"
                :key="product.id"
                :label="product.name"
                :value="product.id"
              >
                <div class="flex-between-center">
                  <span class="font-weight-700">{{ product.code || '未设置产品编码' }}</span>
                  <span class="text-muted text-md">{{ product.name }}</span>
                </div>
              </el-option>
            </el-select>
            <el-button
              type="primary"
              @click="loadBomDetails"
              :disabled="!selectedProductId || dialogType === 'view'"
            >
              加载BOM
            </el-button>
          </div>
        </el-form-item>

        <!-- 报价单明细 -->
        <el-form-item label="报价明细">
          <div class="materials-table-container">
              <el-table
                :data="quotationForm.items"
                border
              class="w-full"
              table-layout="fixed"
              :header-cell-style="{ background: 'var(--color-bg-hover)', color: 'var(--color-text-regular)' }"
              empty-text="请添加报价物料"
              >
                <el-table-column label="产品" min-width="200">
                  <template #default="{ row, $index }">
                    <el-select
                      v-model="row.productId"
                      placeholder="选择产品"
                      filterable
                      remote
                      clearable
                      :remote-method="searchProducts"
                      :loading="productLoading"
                      :disabled="dialogType === 'view'"
                      @change="() => handleProductChange($index)"
                      class="w-full"
                    >
                      <el-option
                        v-for="product in products"
                        :key="product.id"
                        :label="product.name"
                        :value="product.id"
                      >
                        <div class="flex-between-center">
                          <span class="font-weight-700">{{ product.code || '未设置产品编码' }}</span>
                          <span class="text-muted text-md">{{ product.name }}</span>
                        </div>
                      </el-option>
                    </el-select>
                  </template>
                </el-table-column>

              <el-table-column label="规格" min-width="180">
                  <template #default="{ row }">
                    <el-input v-model="row.specification" disabled placeholder="规格" />
                  </template>
                </el-table-column>

              <el-table-column label="数量" width="120">
                  <template #default="{ row, $index }">
                  <el-input
                      v-model="row.quantity"
                    placeholder="输入数量"
                      :disabled="dialogType === 'view'"
                    @input="() => calculateItemAmount($index)"
                    type="number"
                    min="1"
                    />
                  </template>
                </el-table-column>

              <el-table-column label="单价" width="120">
                  <template #default="{ row, $index }">
                  <el-input
                      v-model="row.unitPrice"
                    placeholder="输入单价"
                      :disabled="dialogType === 'view'"
                    @input="() => calculateItemAmount($index)"
                    type="number"
                    min="0"
                    step="0.01"
                    />
                  </template>
                </el-table-column>

              <el-table-column label="金额" width="120">
                  <template #default="{ row }">
                    {{ formatQuotationLineAmount(row) }}
                  </template>
                </el-table-column>

              <el-table-column label="操作" min-width="120" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
                  <template #default="{ $index }">
                    <el-button
                      type="danger"
                      size="small"
                      @click="removeItem($index)"
                      v-if="dialogType !== 'view'"

              v-permission="dialogType === 'create' ? 'sales:quotations:create' : 'sales:quotations:update'">
                    删除
                    </el-button>
                  </template>
                </el-table-column>
              </el-table>

            <div class="add-material mt-10 flex-between-center">
              <el-button type="primary" v-permission="dialogType === 'create' ? 'sales:quotations:create' : 'sales:quotations:update'" @click="addItem" v-if="dialogType !== 'view'">
                <el-icon><Plus /></el-icon> 添加产品
              </el-button>

              <div class="text-lg-bold" v-if="quotationForm.items.length > 0">
                总计金额：
                <span class="text-amount-lg">
                  {{ formatCurrency(calculateTotalAmount()) }}
                </span>
              </div>
            </div>
          </div>
        </el-form-item>
        <el-form-item label="备注">
          <el-input
            type="textarea"
            v-model="quotationForm.remarks"
            :disabled="dialogType === 'view'"
          />
        </el-form-item>
      </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="dialogType === 'create' ? 'sales:quotations:create' : 'sales:quotations:update'" type="primary" @click="submitQuotation" :loading="quotationSaving" :disabled="dialogLoading">保存</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 查看报价单对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="报价单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="quotationViewNavigation"
      :detail-source="quotationTableRef"
      :detail-record="currentQuotation"
      :detail-loading="viewDialogLoading"
    >
      <div :aria-busy="viewDialogLoading">
      <el-descriptions :column="2" border>
        <el-descriptions-item label="报价单号">{{ currentQuotation.quotationNo || '-' }}</el-descriptions-item>
        <el-descriptions-item label="客户名称">{{ currentQuotation.customerName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="有效期至">{{ formatDate(currentQuotation.validityDate) }}</el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(currentQuotation.status)">
            {{ getStatusText(currentQuotation.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="总金额">{{ formatCurrency(currentQuotation.totalAmount) }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ formatDateTime(currentQuotation.createdAt) }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ currentQuotation.remarks || '无' }}</el-descriptions-item>
      </el-descriptions>
      <el-divider>报价明细</el-divider>
      <el-table :data="currentQuotation.items" border class="w-full">
        <el-table-column prop="productName" label="产品名称" min-width="150" />
        <el-table-column prop="specification" label="规格" min-width="120" />
        <el-table-column prop="quantity" label="数量" width="100" />
      </el-table>
      <!-- 合计行 -->
      <div class="summary-box-right">
        <span class="text-lg-bold text-regular">
          合计：{{ formatCurrency(currentQuotation.totalAmount) }}
        </span>
      </div>
      </div>
    </AppDialog>
  </div>
</template>
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { parseListData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { formatDate, formatDateTime } from '@/utils/helpers/dateUtils'
import { formatCurrency } from '@/utils/helpers/formatters'
import dayjs from 'dayjs'
import { ref, onMounted, onActivated, computed, watch, onBeforeUnmount, onDeactivated } from 'vue'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { baseDataApi, salesApi } from '@/api'
import { Plus, Edit, Delete, Check, Right } from '@element-plus/icons-vue'
import { useRouter } from 'vue-router'
import {
  loadCustomerPageOptions,
  loadMaterialPageOptions,
  searchCustomerPageOptions,
  searchMaterialPageOptions,
} from '@/utils/optionLoaders'
// 销售报价功能 - 完善版
// 支持报价单的创建、编辑、查看、删除和转为订单功能
// 实现了与后端的真实API交互
const router = useRouter()
const loading = ref(false)
const actionLoadingId = ref(null)
const listRequests = usePageRequestScope({ onLeave: () => { loading.value = false } })
const quotations = ref([])
const {
  previousItem: previousViewQuotation,
  nextItem: nextViewQuotation,
  hasPrevious: hasPreviousViewQuotation,
  hasNext: hasNextViewQuotation,
  setCurrentItem: setCurrentViewQuotation
} = useListDetailNavigation(quotations)
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const total = ref(0)
const searchQuery = ref('')
const statusFilter = ref('')
const dateRange = ref([])
// 报价单统计数据
const quotationStats = ref({
  total: 0,
  pending: 0,
  confirmed: 0,
  converted: 0,
  expired: 0
})
const monthlyQuotations = ref(0)
const monthlyAmount = ref(0)
const conversionRate = ref(0)
const customers = ref([])
const customerLoading = ref(false)
const dialogVisible = ref(false)
const dialogLoading = ref(false)
const quotationSaving = ref(false)
const dialogType = ref('create')
const quotationFormRef = ref(null)
const quotationTableRef = ref(null)
// 查看对话框控制
const viewDialogVisible = ref(false)
const viewDialogLoading = ref(false)
let detailRequestSequence = 0
let detailLoadedForSession = false
let editRequestSequence = 0
let customerSearchSequence = 0
let customerSearchTimer = null
let productSearchSequence = 0
let productSearchTimer = null
const cancelOptionSearches = () => {
  if (customerSearchTimer) {
    clearTimeout(customerSearchTimer)
    customerSearchTimer = null
  }
  if (productSearchTimer) {
    clearTimeout(productSearchTimer)
    productSearchTimer = null
  }
  customerSearchSequence += 1
  productSearchSequence += 1
  customerLoading.value = false
  productLoading.value = false
}
watch(viewDialogVisible, visible => {
  if (!visible) { detailLoadedForSession = false; detailRequestSequence += 1; viewDialogLoading.value = false }
}, { flush: 'sync' })
watch(dialogVisible, visible => {
  if (!visible) { editRequestSequence += 1; dialogLoading.value = false; cancelOptionSearches() }
}, { flush: 'sync' })
const invalidateDialogs = () => { detailRequestSequence += 1; editRequestSequence += 1; cancelOptionSearches() }
onBeforeUnmount(invalidateDialogs)
onDeactivated(() => { invalidateDialogs(); viewDialogVisible.value = false; dialogVisible.value = false })
const currentQuotation = ref({
  quotationNo: '',
  customerName: '',
  validityDate: '',
  status: '',
  totalAmount: null,
  createdAt: '',
  items: []
})
const isBlankAmount = (value) => value === null || value === undefined || value === ''
const toMoneyNumber = (value) => {
  if (isBlankAmount(value)) return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}
const formatQuotationLineAmount = (row) => {
  const quantity = toMoneyNumber(row?.quantity)
  const unitPrice = toMoneyNumber(row?.unitPrice)
  if (quantity === null || unitPrice === null) return '-'
  return formatCurrency(quantity * unitPrice)
}
// 产品列表
const products = ref([])
const productLoading = ref(false)
// BOM相关数据
const selectedProductId = ref('') // 选中的产品ID
const loadingBom = ref(false) // BOM加载状态
// 表单数据
const quotationForm = ref({
  customerId: '',
  validityDate: dayjs().add(30, 'day').format('YYYY-MM-DD'), // 默认30天有效期
  items: [
    {
      productId: '',
      specification: '',
      quantity: 1,
      unitPrice: 0,
      amount: 0
    }
  ],
  remarks: ''
})
// 表单验证规则
const rules = {
  customerId: [
    { required: true, message: '请选择客户', trigger: 'change' }
  ],
  validityDate: [
    { required: true, message: '请选择有效期', trigger: 'change' }
  ]
}
import { getSalesQuotationStatusText, getSalesQuotationStatusColor, SALES_QUOTATION_STATUS_OPTIONS } from '@/constants/systemConstants'
// 状态映射 - 动态绑定统一配置中心
const quotationStatuses = SALES_QUOTATION_STATUS_OPTIONS
// 获取状态类型（使用统一常量）
const getStatusType = (status) => {
  return getSalesQuotationStatusColor(status)
}
// 获取状态文本（使用统一常量）
const getStatusText = (status) => {
  return getSalesQuotationStatusText(status)
}
// 获取状态显示文本
const getStatusLabel = (status) => {
  return getSalesQuotationStatusText(status)
}
// 格式化日期
// formatDate 已统一引用公共实现
// 格式化日期时间
// formatDateTime 已统一引用公共实现
// 计算统计数据
const calculateQuotationStats = () => {
  const stats = {
    total: quotations.value.length,
    pending: 0,
    confirmed: 0,
    converted: 0,
    expired: 0
  }

  quotations.value.forEach(quotation => {
    if (quotation.status === 'draft') stats.pending++
    else if (quotation.status === 'accepted') stats.confirmed++
    else if (quotation.status === 'converted') stats.converted++
    else if (quotation.status === 'expired') stats.expired++
  })

  quotationStats.value = stats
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
// 重置状态过滤器
const resetStatusFilter = () => {
  statusFilter.value = ''
  currentPage.value = 1
  fetchData()
}
// 设置状态过滤器
const setStatusFilter = (status) => {
  statusFilter.value = status
  currentPage.value = 1
  fetchData()
}
// 获取报价单数据
const fetchData = async () => {
  const isCurrent = listRequests.start('list')
  if (!isCurrent()) return
  loading.value = true
  try {
    // 构建查询参数
    const params = {}
    if (searchQuery.value) params.search = searchQuery.value
    if (statusFilter.value) params.status = statusFilter.value
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dayjs(dateRange.value[0]).format('YYYY-MM-DD')
      params.endDate = dayjs(dateRange.value[1]).format('YYYY-MM-DD')
    }
    params.page = currentPage.value
    params.pageSize = pageSize.value
    // 调用API获取数据
    const response = await salesApi.getQuotations(params)
    if (response && response.data) {
      // 使用统一解析器
      quotations.value = parseListData(response, { enableLog: false })
      total.value = Number(response.data?.total) || quotations.value.length
      calculateQuotationStats()
    }
    loading.value = false

    // 获取统计数据
    fetchQuotationStats()
  } catch (error) {
    console.error('获取报价单数据失败:', error)
    ElMessage.error('获取报价单数据失败')
    loading.value = false
  }
}
// 获取报价单统计数据
const fetchQuotationStats = async () => {
  try {
    const response = await salesApi.getQuotationStatistics()
    if (response && response.data) {
      // 更新统计数据
      monthlyQuotations.value = response.data.monthlyCount || 0
      monthlyAmount.value = response.data.monthlyAmount || 0
      conversionRate.value = response.data.conversionRate ?
        (response.data.conversionRate * 100).toFixed(2) : 0
      if (response.data.statusStats) {
        quotationStats.value = Object.fromEntries(['total', 'pending', 'confirmed', 'converted', 'expired'].map(status => [status, Number(response.data.statusStats[status] || 0)]))
      }
    }
  } catch (error) {
    console.error('获取报价单统计数据失败:', error)
  }
}
const normalizeCustomerOption = (customer) => ({
  ...customer,
  id: customer.id,
  name: customer.name || customer.customerName || '',
  code: customer.code || customer.customerCode || '',
})

const normalizeProductOption = (product) => ({
  ...product,
  id: product.id,
  code: product.code || product.materialCode || '',
  name: product.name || product.materialName || '',
  specs: product.specs || product.specification || '',
  unit_name: product.unitName || product.unit || '',
  price: product.price ?? product.sale_price ?? null,
  sale_price: product.sale_price ?? product.price ?? null,
})

// 获取客户数据
const fetchCustomers = async () => {
  const sequence = ++customerSearchSequence
  customerLoading.value = true
  try {
    const list = (await loadCustomerPageOptions()).map(normalizeCustomerOption)
    if (sequence !== customerSearchSequence) return
    const selectedId = Number(quotationForm.value.customerId)
    const selected = selectedId ? customers.value.filter(customer => Number(customer.id) === selectedId) : []
    customers.value = [...new Map([...selected, ...list].map(customer => [Number(customer.id), customer])).values()]
  } catch (error) {
    if (sequence !== customerSearchSequence) return
    console.error('获取客户数据失败:', error)
    ElMessage.error('获取客户数据失败')
    customers.value = []
  } finally {
    if (sequence === customerSearchSequence) customerLoading.value = false
  }
}

const runCustomerSearch = async (keyword, sequence) => {
  customerLoading.value = true
  try {
    const list = keyword ? await searchCustomerPageOptions(keyword) : await loadCustomerPageOptions()
    if (sequence !== customerSearchSequence) return
    const selectedId = Number(quotationForm.value.customerId)
    const selected = selectedId ? customers.value.filter(customer => Number(customer.id) === selectedId) : []
    customers.value = [...new Map([...selected, ...list.map(normalizeCustomerOption)].map(customer => [Number(customer.id), customer])).values()]
  } catch (error) {
    if (sequence !== customerSearchSequence) return
    console.error('搜索客户失败:', error)
    customers.value = []
  } finally {
    if (sequence === customerSearchSequence) customerLoading.value = false
  }
}

const searchCustomers = (query = '') => {
  if (customerSearchTimer) {
    clearTimeout(customerSearchTimer)
    customerSearchTimer = null
  }
  const sequence = ++customerSearchSequence
  const keyword = String(query || '').trim()
  if (!keyword) {
    return runCustomerSearch('', sequence)
  }
  customerSearchTimer = setTimeout(() => {
    customerSearchTimer = null
    void runCustomerSearch(keyword, sequence)
  }, 250)
}

// 获取产品列表
const fetchProducts = () => searchProducts('')

const runProductSearch = async (keyword, sequence) => {
  productLoading.value = true
  try {
    const list = keyword ? await searchMaterialPageOptions(keyword) : await loadMaterialPageOptions()
    if (sequence !== productSearchSequence) return
    const selectedIds = new Set(quotationForm.value.items.map(item => Number(item.productId)))
    const selected = products.value.filter(product => selectedIds.has(Number(product.id)))
    products.value = [...new Map([...selected, ...list.map(normalizeProductOption)].map(product => [Number(product.id), product])).values()]
  } catch (error) {
    if (sequence !== productSearchSequence) return
    console.error('搜索产品失败:', error)
    ElMessage.error('搜索产品失败，请重试')
  } finally {
    if (sequence === productSearchSequence) productLoading.value = false
  }
}

const searchProducts = (query = '') => {
  if (productSearchTimer) {
    clearTimeout(productSearchTimer)
    productSearchTimer = null
  }
  const sequence = ++productSearchSequence
  const keyword = String(query || '').trim()
  if (!keyword) {
    return runProductSearch('', sequence)
  }
  productSearchTimer = setTimeout(() => {
    productSearchTimer = null
    void runProductSearch(keyword, sequence)
  }, 250)
}
// 根据产品ID获取产品信息
const getProductById = (productId) => {
  return products.value.find(p => p.id === productId)
}
// 产品选择变更处理
const handleProductChange = (index) => {
  const item = quotationForm.value.items[index]
  if (item.productId) {
    const product = getProductById(item.productId)
    if (product) {
      item.productName = product.name
      item.specification = product.specs || ''
      item.unitPrice = isBlankAmount(product.sale_price ?? product.price) ? null : (product.sale_price ?? product.price)
      calculateItemAmount(index)
    }
  }
}
// 在组件挂载时仅获取列表数据；客户与物料选项延迟至打开表单时按需加载
let quotationsActivatedOnce = false
onMounted(() => {
  fetchData()
})
onActivated(() => {
  if (!quotationsActivatedOnce) {
    quotationsActivatedOnce = true
    return
  }
  fetchData()
})
// 添加明细项
const addItem = () => {
  quotationForm.value.items.push({
    productId: '',
    specification: '',
    quantity: 1,
    unitPrice: 0,
    amount: 0
  })
}
// 移除明细项
const removeItem = (index) => {
  quotationForm.value.items.splice(index, 1)
}
// 计算明细项金额
const calculateItemAmount = (index) => {
  const item = quotationForm.value.items[index]
  if (item) {
    const quantity = toMoneyNumber(item.quantity)
    const unitPrice = toMoneyNumber(item.unitPrice)
    item.amount = quantity === null || unitPrice === null ? null : quantity * unitPrice
  }
}
// 计算总金额
const calculateTotalAmount = () => {
  return quotationForm.value.items.reduce((sum, item) => {
    const quantity = toMoneyNumber(item.quantity)
    const unitPrice = toMoneyNumber(item.unitPrice)
    return sum + (quantity === null || unitPrice === null ? 0 : quantity * unitPrice)
  }, 0)
}
// 显示创建对话框
const showCreateDialog = () => {
  if (quotationSaving.value) return
  editRequestSequence += 1
  dialogLoading.value = false
  dialogType.value = 'create'
  selectedProductId.value = '' // 重置选中的产品ID
  quotationForm.value = {
    customerId: '',
    validityDate: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000), // 默认30天有效期
    items: [
      {
        productId: '',
        specification: '',
        quantity: 1,
        unitPrice: 0,
        amount: 0
      }
    ],
    remarks: ''
  }
  dialogVisible.value = true
  if (customers.value.length === 0) void fetchCustomers()
  if (products.value.length === 0) void fetchProducts()
}
// 提交报价单
const submitQuotation = async () => {
  if (!dialogVisible.value || !quotationFormRef.value || dialogLoading.value || quotationSaving.value) return
  quotationSaving.value = true
  try {
    const valid = await quotationFormRef.value.validate().catch(() => false)
    if (!valid) return
    if (!quotationForm.value.items.length) {
      ElMessage.error('请添加至少一项报价产品')
      return
    }
    const invalidLine = quotationForm.value.items.findIndex(
      (item) => !item.productId || toMoneyNumber(item.quantity) === null || toMoneyNumber(item.quantity) <= 0
    )
    if (invalidLine >= 0) {
      ElMessage.error(`第 ${invalidLine + 1} 行请选择产品并填写有效的正数数量`)
      return
    }
    const invalidPriceItem = quotationForm.value.items.find(
      (item) => toMoneyNumber(item.unitPrice) === null || toMoneyNumber(item.unitPrice) < 0
    )
    if (invalidPriceItem) {
      ElMessage.error(
        `产品 ${invalidPriceItem.productName || invalidPriceItem.productId || ''} 缺少有效单价，无法保存报价`
      )
      return
    }

    // 计算总金额
    const totalAmount = quotationForm.value.items.reduce((sum, item) => {
      return sum + (toMoneyNumber(item.quantity) || 0) * (toMoneyNumber(item.unitPrice) || 0)
    }, 0)

    // 构建提交数据
    const quotationData = {
      quotation: {
        customerId: quotationForm.value.customerId,
        remarks: quotationForm.value.remarks,
        totalAmount: totalAmount,
        validityDate: quotationForm.value.validityDate ? dayjs(quotationForm.value.validityDate).format('YYYY-MM-DD') : '',
        status: 'draft'
      },
      items: quotationForm.value.items.map((item) => ({
        productId: item.productId,
        quantity: toMoneyNumber(item.quantity) || 0,
        unitPrice: toMoneyNumber(item.unitPrice),
        totalPrice: (toMoneyNumber(item.quantity) || 0) * (toMoneyNumber(item.unitPrice) || 0)
      }))
    }

    if (dialogType.value === 'create') {
      await salesApi.createQuotation(quotationData)
      ElMessage.success('报价单创建成功')
    } else {
      await salesApi.updateQuotation(quotationForm.value.id, quotationData)
      ElMessage.success('报价单更新成功')
    }

    dialogVisible.value = false
    fetchData() // 刷新数据
  } catch (error) {
    console.error('保存报价单失败:', error)
    ElMessage.error('保存报价单失败')
  } finally {
    quotationSaving.value = false
  }
}

const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'sales:quotations:delete',
    canRun: row => row.status === 'draft', execute: row => salesApi.deleteQuotation(row.id) },
  { key: 'confirm', label: '确认', type: 'success', permission: 'sales:quotations:update',
    canRun: row => row.status === 'draft', execute: async row => {
      const response = await salesApi.getQuotation(row.id)
      const current = response.data
      if (current?.status !== 'draft') throw new Error('报价单状态已变化，请刷新后重试')
      return salesApi.updateQuotation(row.id, { quotation: { customerId: current.customerId,
        totalAmount: current.totalAmount, validityDate: current.validityDate, remarks: current.remarks || '', status: 'accepted' }, items: current.items || [] })
    } },
  { key: 'convert', label: '下推销售订单', type: 'success', permission: 'sales:quotations:update',
    canRun: row => row.status === 'accepted' && !row.orderId,
    description: '每张报价单分别生成销售订单，并按库存缺口办理备货。',
    execute: row => salesApi.convertQuotationToOrder(row.id),
    successMessage: response => response?.data?.followUp?.status === 'failed' ? `订单已生成；${response.data.followUp.message || '备货处理失败，请检查配置'}` : '销售订单已生成' }
]
// 删除报价单
const handleDelete = async (row) => {
  if (actionLoadingId.value !== null) return
  actionLoadingId.value = row.id
  try {
    await salesApi.deleteQuotation(row.id)
    ElMessage.success('报价单删除成功')
    fetchData()
  } catch (error) {
    console.error('删除报价单失败:', error)
    ElMessage.error('删除报价单失败')
  } finally {
    actionLoadingId.value = null
  }
}
// 确认报价单
const handleConfirm = async (row) => {
  if (actionLoadingId.value !== null) return
  ElMessageBox.confirm('确定要确认该报价单吗？', '确认操作', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning'
  }).then(async () => {
    actionLoadingId.value = row.id
    try {
      // 首先获取完整的报价单数据
      const response = await salesApi.getQuotation(row.id)
      if (!response || !response.data) {
        throw new Error('获取报价单数据失败')
      }

      const currentQuotation = response.data

      // 构建更新数据，保留所有原始字段，仅更新状态
      const updateData = {
        quotation: {
          customerId: currentQuotation.customerId,
          totalAmount: currentQuotation.totalAmount,
          validityDate: currentQuotation.validityDate,
          remarks: currentQuotation.remarks || '',
          status: 'accepted'
        },
        items: currentQuotation.items || []
      }

      // 调用API确认报价单
      await salesApi.updateQuotation(row.id, updateData)
      ElMessage.success('报价单已确认')
      fetchData()
    } catch (error) {
      console.error('确认报价单失败:', error)
      ElMessage.error('确认报价单失败: ' + (getApiErrorMessage(error, '未知错误')))
    } finally {
      actionLoadingId.value = null
    }
  }).catch(() => {
    // 用户取消操作
  })
}
// 刷新数据
const _refreshData = () => {
  fetchData()
}
// 查看报价单详情
const handleView = async (row) => {
  const request = ++detailRequestSequence
  const keepDetail = detailLoadedForSession
  viewDialogVisible.value = true
  viewDialogLoading.value = true
  try {
    // 获取报价单详情
    const response = await salesApi.getQuotation(row.id)
    if (request !== detailRequestSequence || !viewDialogVisible.value) return
    if (response && response.data) {
      const quotation = response.data
      // 设置查看数据
      currentQuotation.value = {
        id: quotation.id || row.id,
        quotationNo: quotation.quotationNo || '-',
        customerName: quotation.customerName || '-',
        validityDate: quotation.validityDate || '',
        status: quotation.status || 'draft',
        totalAmount: isBlankAmount(quotation.totalAmount) ? null : quotation.totalAmount,
        createdAt: quotation.createdAt || quotation.createdTime || '',
        remarks: quotation.remarks || '',
        items: quotation.items || []
      }
      setCurrentViewQuotation(row)
      detailLoadedForSession = true
    }
  } catch (error) {
    if (request !== detailRequestSequence || !viewDialogVisible.value) return
    console.error('获取报价单详情失败:', error)
    ElMessage.error('获取报价单详情失败')
    if (!keepDetail) viewDialogVisible.value = false
  } finally {
    if (request === detailRequestSequence) viewDialogLoading.value = false
  }
}

const handleViewPrevious = () => {
  if (previousViewQuotation.value) handleView(previousViewQuotation.value)
}

const handleViewNext = () => {
  if (nextViewQuotation.value) handleView(nextViewQuotation.value)
}

const quotationViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewQuotation.value,
  hasNext: hasNextViewQuotation.value,
  loading: viewDialogLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}))
// 编辑报价单
const handleEdit = async (row) => {
  if (quotationSaving.value) return
  const request = ++editRequestSequence
  dialogType.value = 'edit'
  dialogVisible.value = true
  dialogLoading.value = true
  selectedProductId.value = ''
  if (customers.value.length === 0) void fetchCustomers()
  if (products.value.length === 0) void fetchProducts()

  try {
    const response = await salesApi.getQuotation(row.id)
    if (request !== editRequestSequence || !dialogVisible.value) return
    if (response && response.data) {
      const quotationData = response.data
      quotationForm.value = {
        id: quotationData.id,
        customerId: quotationData.customerId,
        validityDate: quotationData.validityDate ? dayjs(quotationData.validityDate).format('YYYY-MM-DD') : dayjs().add(30, 'day').format('YYYY-MM-DD'),
        items: quotationData.items && quotationData.items.length > 0 ? [...quotationData.items] : [
          {
            productId: '',
            specification: '',
            quantity: 1,
            unitPrice: 0,
            amount: 0
          }
        ],
        remarks: quotationData.remarks || ''
      }
      customers.value = [...new Map([...customers.value, { id: quotationData.customerId, name: quotationData.customerName }].map(customer => [Number(customer.id), customer])).values()]
      const selectedProducts = quotationForm.value.items.filter(item => item.productId).map(item => normalizeProductOption({
        id: item.productId, name: item.productName, code: item.productCode,
        specs: item.specification, price: item.unitPrice,
      }))
      products.value = [...new Map([...products.value, ...selectedProducts].map(product => [Number(product.id), product])).values()]
    }
  } catch (error) {
    if (request !== editRequestSequence || !dialogVisible.value) return
    console.error('获取报价单数据失败:', error)
    ElMessage.error('获取报价单数据失败')
    dialogVisible.value = false
  } finally {
    if (request === editRequestSequence) dialogLoading.value = false
  }
}
// 转为销售订单
const handleConvert = (row) => {
  if (actionLoadingId.value !== null) return
  ElMessageBox.confirm('确定将此报价单转为销售订单？', '提示', {
    confirmButtonText: '确定',
    cancelButtonText: '取消',
    type: 'warning'
  }).then(async () => {
    actionLoadingId.value = row.id
    try {
      const response = await salesApi.convertQuotationToOrder(row.id)
      const order = response.data || response
      if (order.followUp?.status === 'failed') {
        ElMessage.warning({
          message: order.followUp.message || '订单已生成，但备货处理失败，请检查配置后重新备货',
          duration: 8000,
          showClose: true
        })
      } else {
        ElMessage.success(`报价单 ${row.quotationNo} 已成功转为销售订单`)
      }
      await fetchData()
      if (order.orderId) router.push(`/sales/orders?id=${order.orderId}`)
    } catch (error) {
      console.error('转换报价单失败:', error)
      ElMessage.error('转换报价单失败: ' + (getApiErrorMessage(error, '未知错误')))
    } finally {
      actionLoadingId.value = null
    }
  }).catch(() => {})
}
// 获取客户名称
const getCustomerName = (customerId) => {
  const customer = customers.value.find(c => c.id === customerId)
  return customer ? customer.name : customerId || '未指定客户'
}
// 处理产品BOM选择变化
const handleProductBomChange = (_productId) => {
  // 当产品选择变化时，可以在这里做一些额外处理
}
// 加载BOM详情
const loadBomDetails = async () => {
  if (!selectedProductId.value) {
    ElMessage.warning('请先选择产品')
    return
  }

  try {
    loadingBom.value = true
    // 移除加载提示

    // 调用API获取产品的BOM详情 - 使用getBoms而不是getBom
    const response = await baseDataApi.getBoms({
      productId: selectedProductId.value,
      status: 1 // 获取状态为活跃的BOM
    })
    const bomList = parseListData(response)
    if (bomList.length === 0) {
      ElMessage.warning('未找到该产品的BOM信息')
      return
    }
    // 获取第一个BOM的详情
    const bom = bomList[0]
    if (!bom.details || !Array.isArray(bom.details) || bom.details.length === 0) {
      ElMessage.warning('该产品的BOM不包含任何零部件')
      return
    }

    const bomDetails = bom.details

    // 将BOM零部件添加到报价明细中
    const newItems = bomDetails.map(detail => {
      // 尝试从产品列表中查找对应产品的价格信息
      const product = products.value.find(p => p.id === detail.materialId);
      const unitPrice = product ? (product.salePrice || 0) : 0;

      return {
        productId: detail.materialId,
        materialId: detail.materialId,
        specification: detail.materialCode ? `${detail.materialCode} - ${detail.materialName}` : detail.materialName,
        quantity: parseFloat(detail.quantity) || 1,
        unitPrice: unitPrice, // 使用找到的产品价格
        amount: (parseFloat(detail.quantity) || 1) * unitPrice, // 计算金额
        materialCode: detail.materialCode,
        materialName: detail.materialName,
        unitId: detail.unitId,
        unitName: detail.unitName
      }
    })

    // 如果当前报价单只有一个空项，则替换；否则追加
    if (quotationForm.value.items.length === 1 && !quotationForm.value.items[0].productId) {
      quotationForm.value.items = newItems
    } else {
      // 过滤掉已存在的产品，避免重复添加
      const existingProductIds = quotationForm.value.items.map(item => item.productId)
      const filteredNewItems = newItems.filter(item => !existingProductIds.includes(item.productId))

      if (filteredNewItems.length === 0) {
        ElMessage.info('所有BOM零部件已经存在于报价明细中')
        return
      }

      quotationForm.value.items.push(...filteredNewItems)
    }

    ElMessage.success(`成功添加 ${newItems.length} 个BOM零部件到报价明细`)

  } catch (error) {
    console.error('加载BOM详情失败:', error)
    // 如果用户取消操作，不显示错误信息
    if (error !== 'cancel' && error.message !== 'cancel') {
      ElMessage.error('加载BOM详情失败: ' + (getApiErrorMessage(error, '未知错误')))
    }
  } finally {
    loadingBom.value = false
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
}
.materials-table-container {
  margin-bottom: var(--spacing-base);
  width: 100%;
  overflow-x: auto;
}
.add-material {
  margin-top: 10px;
  text-align: right;
}
/* 覆盖Element Plus的默认样式 */
:deep(.el-table .el-table__header-wrapper th) {
  background-color: var(--color-bg-hover);
  color: var(--color-text-regular);
  font-weight: bold;
}
:deep(.el-input-number) {
  width: 100%;
}
:deep(.el-input-number .el-input__wrapper) {
  padding-left: 8px;
  padding-right: 30px;
}
/* 对话框限高由 dialog-system / AppDialog 统一管理 */
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
