<!--
/**
 * PurchaseReturns.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page purchase-returns-container">
    <PageHeader title="采购退货" subtitle="管理采购退货与处理">
      <template #actions>
<el-button type="primary" :icon="Plus" @click="showAddDialog" v-permission="'purchase:returns:create'">新建退货单</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchReturns"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="退货单号">
          <el-input  v-model="searchForm.returnNo" placeholder="请输入退货单号" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="收货单号">
          <el-input  v-model="searchForm.receiptNo" placeholder="请输入收货单号" clearable ></el-input>
        </el-form-item>
        <el-form-item label="退货日期">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option label="草稿" value="draft"></el-option>
            <el-option label="已确认" value="confirmed"></el-option>
            <el-option label="已完成" value="completed"></el-option>
            <el-option label="已取消" value="cancelled"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.total || 0 }}</div>
        <div class="stat-label">退货单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.draftCount || 0 }}</div>
        <div class="stat-label">草稿状态</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.confirmedCount || 0 }}</div>
        <div class="stat-label">已确认退货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.completedCount || 0 }}</div>
        <div class="stat-label">已完成退货</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(returnStats.totalAmount) }}</div>
        <div class="stat-label">退货总金额</div>
      </el-card>
    </div>

    <!-- 退货单列表 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="采购退货管理" :loading="loading" :batch-actions="batchActions" :batch-refresh="loadReturns"
        ref="returnTableRef"
        v-loading="loading"
        :data="returnList"
        border
        class="table-row-click w-full"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewReturn(row))">
        <template #empty>
          <EmptyState description="暂无退货单数据" />
        </template>
        <el-table-column prop="returnNumber" label="退货单号" min-width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="returnDate" label="退货日期" min-width="110">
          <template #default="scope">
            {{ formatDate(scope.row.returnDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="receiptNumber" label="关联收货单" min-width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="supplierName" label="供应商" min-width="220" show-overflow-tooltip></el-table-column>
        <el-table-column prop="operatorName" label="经办人" min-width="100"></el-table-column>
        <el-table-column prop="warehouseName" label="出库仓库" min-width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="status" label="状态" min-width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{ getStatusText(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">
              <el-popconfirm
                v-if="scope.row.status === 'completed' && scope.row.canResubmitInventory"
                title="重新提交已驳回的库存过账，等待财务审核？"
                @confirm="handleCommand('complete', scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="warning" v-permission="'purchase:returns:update'">重新提交审批</el-button>
                </template>
              </el-popconfirm>

              <el-button
                v-if="scope.row.status === 'draft'"
                size="small"
                @click="editReturn(scope.row)"
                v-permission="'purchase:returns:update'"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm
                v-if="scope.row.status === 'draft'"
                title="确定要删除该退货单吗？此操作无法恢复。"
                @confirm="handleCommand('delete', scope.row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button v-permission="'purchase:returns:delete'" size="small" type="danger">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="scope.row.status === 'draft'"
                title="确定要确认该退货单吗？"
                @confirm="handleCommand('confirm', scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="success" v-permission="'purchase:returns:update'">
                    <el-icon><Check /></el-icon> 确认
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="['draft', 'confirmed'].includes(scope.row.status)"
                title="确定要取消该退货单吗？"
                @confirm="handleCommand('cancel', scope.row)"
                confirm-button-type="warning"
              >
                <template #reference>
                  <el-button size="small" type="warning" v-permission="'purchase:returns:update'">
                    <el-icon><Close /></el-icon> 取消
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="scope.row.status === 'confirmed'"
                title="确定要完成该退货单吗？"
                @confirm="handleCommand('complete', scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="primary" v-permission="'purchase:returns:update'">
                    <el-icon><Finished /></el-icon> 完成退货
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.current"
          v-model:page-size="pagination.size"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        ></el-pagination>
      </div>
    </el-card>

    <!-- 查看退货单详情对话框 -->
    <AppDialog
      v-model="viewDialog.show"
      title="退货单详情"
      mode="view"
      width="850px"
      :detail-navigation="purchaseReturnViewNavigation"
      :detail-source="returnTableRef"
      :detail-record="viewDialog.return"
      :detail-loading="viewDialog.loading"
    >
      <div :aria-busy="viewDialog.loading" class="return-view">
        <el-descriptions border :column="2" class="purchase-view-desc">
          <el-descriptions-item label="退货单号">{{ viewDialog.return.returnNumber }}</el-descriptions-item>
          <el-descriptions-item label="退货日期">{{ formatDate(viewDialog.return.returnDate) }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(viewDialog.return.status)">{{ getStatusText(viewDialog.return.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="关联收货单">{{ viewDialog.return.receiptNumber }}</el-descriptions-item>
          <el-descriptions-item label="供应商">{{ viewDialog.return.supplierName }}</el-descriptions-item>
          <el-descriptions-item label="经办人">{{ viewDialog.return.operatorName || viewDialog.return.operator || '未知' }}</el-descriptions-item>
          <el-descriptions-item label="出库仓库">{{ viewDialog.return.warehouseName }}</el-descriptions-item>
          <el-descriptions-item label="退货原因" :span="2">{{ viewDialog.return.reason }}</el-descriptions-item>
        </el-descriptions>

        <el-divider content-position="center">退货物料</el-divider>
        <el-table :data="viewDialog.return.items || []" border class="w-full purchase-view-table" table-layout="fixed">
          <el-table-column type="index" label="序号" width="60"></el-table-column>
          <el-table-column label="物料名称" prop="materialName" min-width="150" show-overflow-tooltip></el-table-column>
          <el-table-column label="规格" prop="specification" min-width="150" show-overflow-tooltip></el-table-column>
          <el-table-column label="单位" prop="unitName" min-width="80" show-overflow-tooltip></el-table-column>
          <el-table-column label="收货数量" prop="receivedQuantity" min-width="100"></el-table-column>
          <el-table-column label="退货数量" prop="returnQuantity" min-width="100"></el-table-column>
          <el-table-column label="单价" min-width="100">
            <template #default="scope">
              {{ formatCurrency(scope.row.price) }}
            </template>
          </el-table-column>
          <el-table-column label="金额" min-width="100">
            <template #default="scope">
              {{ formatReturnLineAmount(scope.row) }}
            </template>
          </el-table-column>
          <el-table-column label="退货原因" prop="returnReason" min-width="150" show-overflow-tooltip></el-table-column>
        </el-table>

        <InventoryApprovalPanel
          v-if="viewDialog.return?.id || viewDialog.return?.returnNumber || viewDialog.return?.returnNo"
          source-type="purchase_return"
          :active="viewDialog.show && !viewDialog.loading"
          :source-id="viewDialog.return.id"
          :source-no="viewDialog.return.returnNumber || viewDialog.return.returnNo"
          :prefetched="prefetchedReturnApproval"
          @changed="loadReturns"
        />
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="viewDialog.show = false">关闭</el-button>
          <el-button v-permission="'purchase:returns:view'" type="primary" @click="printReturn" v-if="viewDialog.return.id">打印</el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 新建/编辑退货单对话框 -->
    <AppDialog :loading="returnDialog.loading || submitLoading"
      v-model="returnDialog.show"
      :title="returnDialog.isEdit ? '编辑退货单' : '新建退货单'"
      mode="form"
      width="850px"
    >
      <div :aria-busy="returnDialog.loading">
      <el-form ref="returnForm" :model="returnDialog.form" :rules="returnRules" label-width="100px">
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="关联收货单" prop="receiptId">
              <el-select
                v-model="returnDialog.form.receiptId"
                placeholder="请选择收货单"
                filterable
                :disabled="returnDialog.isEdit"
                class="w-full"
                @change="handleReceiptChange"
              >
                <el-option
                  v-for="item in receipts"
                  :key="item.id || ''"
                  :label="item.receiptNumber || '未知收货单'"
                  :value="item.id || ''"
                ></el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="退货日期" prop="returnDate">
              <el-date-picker
                v-model="returnDialog.form.returnDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="经办人">
              <el-input v-model="returnDialog.form.operator" disabled placeholder="自动获取当前用户" class="w-full"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="出库仓库">
              <el-input v-model="returnDialog.form.warehouseName" disabled placeholder="从收货单自动获取" class="w-full"></el-input>
            </el-form-item>
          </el-col>
          <el-col :span="24">
            <el-form-item label="退货原因" prop="reason">
              <el-input
                v-model="returnDialog.form.reason"
                type="textarea"
                :rows="2"
                placeholder="请输入退货原因"
                class="w-full"
              ></el-input>
            </el-form-item>
          </el-col>
        </el-row>

        <div class="mt-4">
          <div class="mb-2 font-weight-bold">物料清单</div>
          <el-table :data="returnDialog.form.items" border class="w-full">
            <el-table-column type="index" label="序号" width="50"></el-table-column>
            <el-table-column label="物料名称" prop="materialName" min-width="150"></el-table-column>
            <el-table-column label="规格" prop="specification" min-width="120"></el-table-column>
            <el-table-column label="单位" prop="unitName" min-width="80"></el-table-column>
            <el-table-column label="收货数量" min-width="100">
              <template #default="scope">
                {{ scope.row.receivedQuantity }}
              </template>
            </el-table-column>
            <el-table-column label="可退数量" prop="returnableQuantity" min-width="100" />
            <el-table-column label="退货数量" min-width="120">
              <template #default="scope">
                <el-input-number
                  v-model="scope.row.returnQuantity"
                  :min="0"
                  :max="scope.row.returnableQuantity"
                  :precision="2"
                  :step="1"
                  controls-position="right"
                  size="small"
                ></el-input-number>
              </template>
            </el-table-column>
            <el-table-column label="单价" min-width="100">
              <template #default="scope">{{ formatCurrency(scope.row.price) }}</template>
            </el-table-column>
            <el-table-column label="金额" min-width="100">
              <template #default="scope">
                {{ formatReturnLineAmount(scope.row) }}
              </template>
            </el-table-column>
            <el-table-column label="退货原因" min-width="180">
              <template #default="scope">
                <el-select
                  v-model="scope.row.returnReason"
                  placeholder="请选择"
                  size="small"
                  class="w-full"
                  :disabled="!scope.row.returnQuantity"
                >
                  <el-option
                    v-for="reason in returnReasons"
                    :key="reason"
                    :label="reason"
                    :value="reason"
                  ></el-option>
                </el-select>
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="closeReturnDialog">取 消</el-button>
          <el-button type="primary" v-permission="returnDialog.isEdit ? 'purchase:returns:update' : 'purchase:returns:create'" @click="submitReturn" :loading="submitLoading">确 定</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 状态更新确认对话框 -->
    <AppDialog :loading="statusDialog.loading"
      v-model="statusDialog.visible"
      :title="statusDialog.title"
      mode="form"
      width="500px"
    >
      <div :aria-busy="statusDialog.loading">
        <div>您确定要{{ statusDialog.description }}吗？</div>
      </div>
      <template #footer>
        <el-button @click="statusDialog.visible = false">取消</el-button>
        <el-button
          v-permission="'purchase:returns:update'"
          type="primary"
          @click="updateStatus"
        >
          确认
        </el-button>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { toRef } from 'vue';
import { useDialogLoadSession } from '@/composables/useDialogLoadSession';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatLocalDate } from '@/utils/format';
import { buildPurchaseReturnItems, purchaseReturnLineAmount, purchaseReturnTotal } from '@/utils/purchaseReturns';
import { parseListData, parsePaginatedData } from '@/utils/responseParser';
import { ref, reactive, computed, onMounted, onActivated, watch, onBeforeUnmount, onDeactivated } from 'vue';
const returnTableRef = ref(null);
import { ElMessage } from 'element-plus/es/components/message/index';
import { Plus, Edit, Delete, Check, Close, Finished } from '@element-plus/icons-vue';

import { useAuthStore } from '@/stores/auth';
import { canMaintainMaterialPrices, MASKED_PRICE } from '@/utils/priceVisibility';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { purchaseApi } from '@/api';
import { baseDataApi } from '@/api';
import { formatCurrency } from '@/utils/helpers/formatters';
import printService from '@/services/printService';
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue';
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader';
import { getApiErrorMessage } from '@/utils/errorHandler'
import {
  getPurchaseReturnStatusText,
  getPurchaseReturnStatusColor
} from '@/constants/systemConstants';

const authStore = useAuthStore();
const isMaskedValue = (value) => value === MASKED_PRICE;
const canUpdatePrice = computed(() =>
  typeof authStore?.hasPermission === 'function' &&
  canMaintainMaterialPrices((code) => authStore.hasPermission(code))
);
const isBlankAmount = (value) => value === null || value === undefined || value === '';
const toMoneyNumber = (value) => {
  if (isBlankAmount(value) || isMaskedValue(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};
const formatReturnLineAmount = (row) => {
  if (
    isMaskedValue(row?.price) ||
    isMaskedValue(row?.taxRate) ||
    isMaskedValue(row?.amount) ||
    isMaskedValue(row?.totalPrice)
  ) {
    return MASKED_PRICE;
  }
  return formatCurrency(purchaseReturnLineAmount(row));
};
// 表格列定义

// 状态选项（使用统一常量）
// 退货原因选项
const returnReasons = [
  '质量问题',
  '物料损坏',
  '规格错误',
  '数量不符',
  '交期延迟',
  '其他原因'
];
// 退货单数据
const returnList = ref([]);
const {
  previousItem: previousViewReturn,
  nextItem: nextViewReturn,
  hasPrevious: hasPreviousViewReturn,
  hasNext: hasNextViewReturn,
  setCurrentItem: setCurrentViewReturn
} = useListDetailNavigation(returnList);
const loading = ref(false);
const pagination = ref({ current: 1, size: getThemeDefaultPageSize(), total: 0 });
// 供应商、收货单和仓库
const suppliers = ref([]);
const receipts = ref([]);
const warehouses = ref([]);
// 搜索表单
const searchForm = reactive({
  returnNo: '',
  receiptNo: '',
  dateRange: [],
  status: ''
});
// 新建/编辑退货单对话框
const returnDialog = reactive({
  show: false,
  isEdit: false,
  loading: false,
  valid: false,
  dateMenu: false,
  form: {
    id: null,
    receiptId: null,
    returnDate: formatLocalDate(new Date()),
    operator: '',
    warehouseId: null,
    warehouseName: '',
    reason: '',
    items: []
  }
});
const returnEditor = useDialogLoadSession(toRef(returnDialog, 'show'), toRef(returnDialog, 'loading'));
onDeactivated(() => { returnDialog.show = false; returnEditor.invalidate(); });
// 查看退货单详情对话框
const viewDialog = reactive({
  show: false,
  loading: false,
  return: {}
});
const prefetchedReturnApproval = ref(null);
let detailRequestSequence = 0;
let detailLoadedForSession = false;
const invalidateReturnDetail = () => { prefetchedReturnApproval.value = null; detailLoadedForSession = false; detailRequestSequence += 1; viewDialog.loading = false; };
watch(() => viewDialog.show, visible => { if (!visible) invalidateReturnDetail(); }, { flush: 'sync' });
onBeforeUnmount(invalidateReturnDetail);
onDeactivated(() => { viewDialog.show = false; invalidateReturnDetail(); });
// 状态更新对话框
const statusDialog = reactive({
  visible: false,
  loading: false,
  title: '',
  description: '',
  returnId: null,
  newStatus: ''
});
// 计算是否有需要退货的物料
const hasReturnItems = computed(() => {
  return returnDialog.form.items.some(item => item.returnQuantity > 0);
});
// 退货单统计数据
const returnStats = ref({
  total: 0,
  draftCount: 0,
  confirmedCount: 0,
  completedCount: 0,
  cancelledCount: 0,
  totalAmount: null
});
const returnForm = ref(null);
// 提交状态
const submitLoading = ref(false);
// 表单验证规则
const returnRules = {
  receiptId: [{ required: true, message: '请选择关联收货单', trigger: 'change' }],
  returnDate: [{ required: true, message: '请选择退货日期', trigger: 'change' }]
};
// 生命周期钩子
onMounted(async () => {
  try {
    await Promise.allSettled([
      loadReturns(),
      loadSuppliers(),
      loadCompletedReceipts(),
      loadWarehouses()
    ]);
  } catch (error) {
    console.error('退货单初始化加载异常:', error);
  }
});
let returnsActivatedOnce = false;
onActivated(() => {
  if (!returnsActivatedOnce) {
    returnsActivatedOnce = true;
    return;
  }
  void Promise.allSettled([loadReturns(), loadCompletedReceipts()]);
});
// 方法：加载退货单列表
async function loadReturns() {
  loading.value = true;
  try {
    const params = {
      page: pagination.value.current,
      pageSize: pagination.value.size,
      returnNo: searchForm.returnNo || undefined,
      receiptNo: searchForm.receiptNo || undefined,
      status: searchForm.status || undefined,
      startDate: searchForm.dateRange?.[0] || undefined,
      endDate: searchForm.dateRange?.[1] || undefined
    };

    const response = await purchaseApi.getReturns(params);
    const paginated = parsePaginatedData(response);
    returnStats.value = paginated.statistics || {};

    const returnsData = paginated.list || [];
    const paginationData = { total: paginated.total };
    // 映射后端字段名到前端字段名
    returnList.value = returnsData.map(item => ({
      id: item.id,
      returnNumber: item.returnNo,
      returnDate: item.returnDate,
      receiptNumber: item.receiptNo,
      supplierName: item.supplierName || '未知供应商',
      warehouseName: item.warehouseName || '未知仓库',
      operatorName: item.operatorName || item.operator,
      status: item.status,
      reason: item.reason,
      totalAmount: item.totalAmount,
      remarks: item.remarks,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      // 保留原始数据以备后用
      ...item
    }));
    pagination.value.total = parseInt(paginationData.total) || 0;
  } catch (error) {
    console.error('加载退货单失败:', error);
    ElMessage.error('加载退货单失败: ' + (getApiErrorMessage(error, '未知错误')));
    // 出错时设置为空数组，避免类型错误
    returnList.value = [];
    pagination.value.total = 0;
    returnStats.value = {};
  } finally {
    loading.value = false;
  }

}
// 方法：加载供应商列表
async function loadSuppliers() {
  try {
    const response = await baseDataApi.getSuppliers({ page: 1, pageSize: 50 });
    suppliers.value = parseListData(response, { enableLog: false });

    } catch (error) {
    console.error('加载供应商失败:', error);
    ElMessage.error('加载供应商失败');
    suppliers.value = [];
  }
}
// 方法：加载已完成的收货单
async function loadCompletedReceipts() {
  try {
    const response = await purchaseApi.getReceipts({
      status: 'completed',
      limit: 50
    }, { headers: { 'X-Data-Year': 'all' } });
    // 使用统一解析器
    const receiptsData = parseListData(response, { enableLog: false });
    // 确保所有属性都有有效值并映射到组件需要的格式
    receipts.value = receiptsData
      .filter(item => item && item.id)
      .map(item => ({
        id: item.id,
        receiptNumber: item.receiptNo || '未知收货单号',
        orderNumber: item.orderNo || '',
        receiptDate: item.receiptDate || '',
        supplierName: item.supplierName || '',
        warehouseId: item.warehouseId || null,
        warehouseName: item.warehouseName || '',
        status: item.status || '',
        items: Array.isArray(item.items) ? item.items : []
      }));
    } catch (error) {
    console.error('加载收货单失败:', error);
    ElMessage.error('加载收货单失败');
    receipts.value = []; // 出错时设置为空数组
  }
}
// 方法：加载仓库列表
async function loadWarehouses() {
  try {
    const response = await baseDataApi.getWarehouses();
    // 拦截器已解包，response.data 就是业务数据
    if (Array.isArray(response.data)) {
      warehouses.value = response.data;
    } else if (response.data?.list) {
      warehouses.value = response.data.list;
    } else if (Array.isArray(response)) {
      warehouses.value = response;
    } else {
      warehouses.value = [];
    }
    } catch (error) {
    console.error('加载仓库失败:', error);
    ElMessage.error('加载仓库失败');
    warehouses.value = [];
  }
}
// 方法：重置搜索条件
function resetSearch() {
  searchForm.returnNo = '';
  searchForm.receiptNo = '';
  searchForm.dateRange = [];
  searchForm.status = '';
  pagination.value.current = 1;
  loadReturns();
}
// 方法：获取状态颜色类型
function getStatusType(status) {
  return getPurchaseReturnStatusColor(status);
}
// 方法：获取状态文本（使用统一常量）
function getStatusText(status) {
  return getPurchaseReturnStatusText(status);
}
// 方法：格式化日期
function formatDate(date) {
  if (!date) return '';
  try {
    const d = new Date(date);
    if (isNaN(d.getTime())) return date;
    return formatLocalDate(d);
  } catch {
    return date;
  }
}
// 方法：打开创建退货单对话框
function showAddDialog() {
  if (submitLoading.value) return;
  returnEditor.invalidate();
  returnDialog.isEdit = false;
  returnDialog.form = {
    id: null,
    receiptId: null,
    returnDate: formatLocalDate(new Date()),
    operator: authStore.realName || authStore.username || '系统用户',  // 使用真实姓名或用户名
    warehouseId: null,
    warehouseName: '',
    reason: '',
    items: []
  };
  returnDialog.show = true;
}
// 方法：关闭退货单对话框
function closeReturnDialog() {
  if (submitLoading.value) return;
  returnDialog.show = false;
}
// 方法：查看退货单详情
async function viewReturn(returnItem) {
  const request = ++detailRequestSequence;
  const keepDetail = detailLoadedForSession;
  viewDialog.show = true;
  viewDialog.loading = true;
  try {
    // 调用API获取完整的退货单详情（包括退货物料）
    const response = await purchaseApi.getReturn(returnItem.id);
    if (request !== detailRequestSequence || !viewDialog.show) return;
    const returnData = response.data || response;
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'purchase_return',
      sourceId: returnData?.id,
      sourceNo: returnData?.returnNo || returnData?.returnNumber,
    });
    if (request !== detailRequestSequence || !viewDialog.show) return;
    prefetchedReturnApproval.value = approvalSnapshot;
    // 设置详情数据
    viewDialog.return = {
      ...returnData,
      // 确保字段名映射正确
      returnNumber: returnData.returnNo || returnData.returnNumber,
      returnDate: returnData.returnDate,
      receiptNumber: returnData.receiptNo || returnData.receiptNumber,
      supplierName: returnData.supplierName,
      warehouseName: returnData.warehouseName,
      operatorName: returnData.operatorName || returnData.operator,
      reason: returnData.reason,
      status: returnData.status,
      // 映射退货物料字段
      items: (returnData.items || []).map(item => ({
        id: item.id,
        receiptItemId: item.receiptItemId,
        taxRate: item.taxRate,
        materialCode: item.materialCode || '',
        materialName: item.materialName,
        specification: item.specification || '',
        unitName: item.unit || '',
        receivedQuantity: item.quantity || 0,
        returnQuantity: item.returnQuantity || 0,
        price: isBlankAmount(item.price) ? null : item.price,
        returnReason: item.returnReason || ''
      }))
    };
    setCurrentViewReturn(returnItem);
    detailLoadedForSession = true;
  } catch (error) {
    if (request !== detailRequestSequence || !viewDialog.show) return;
    console.error('获取退货单详情失败:', error);
    ElMessage.error('获取退货单详情失败');
    if (!keepDetail) viewDialog.show = false;
  } finally {
    if (request === detailRequestSequence) viewDialog.loading = false;
  }
}

const handleViewPrevious = () => {
  if (previousViewReturn.value) viewReturn(previousViewReturn.value);
};

const handleViewNext = () => {
  if (nextViewReturn.value) viewReturn(nextViewReturn.value);
};

const purchaseReturnViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewReturn.value,
  hasNext: hasNextViewReturn.value,
  loading: viewDialog.loading,
  previous: handleViewPrevious,
  next: handleViewNext
}));
// 方法：编辑退货单
async function editReturn(returnItem) {
  if (submitLoading.value) return;
  const session = returnEditor.begin();
  if (!session) return;
  returnDialog.isEdit = true;
  try {
    // 获取完整的退货单详情
    const response = await purchaseApi.getReturn(returnItem.id);
    if (!session.isCurrent()) return;
    const returnData = response.data || response;
    returnDialog.form = {
      id: returnData.id,
      receiptId: returnData.receiptId,
      returnDate: returnData.returnDate,
      operator: returnData.operatorName || returnData.operator,
      warehouseId: returnData.warehouseId,  // 使用数据库字段名
      warehouseName: returnData.warehouseName || '',
      reason: returnData.reason,
      items: [...(returnData.items || [])].map(item => ({
        id: item.id,
        receiptItemId: item.receiptItemId,
        taxRate: item.taxRate,
        materialId: item.materialId,
        materialCode: item.materialCode || '',
        materialName: item.materialName,
        specification: item.specification || '',
        unitId: item.unitId,
        unitName: item.unit || '',
        receivedQuantity: item.quantity || 0,
        returnQuantity: Number(item.returnQuantity || 0),
        price: isMaskedValue(item.price) ? MASKED_PRICE : toMoneyNumber(item.price),
        returnReason: item.returnReason || ''
      }))
    };
    // 如果有收货单ID，触发收货单变更以加载相关数据
    if (returnDialog.form.receiptId) {
      await handleReceiptChange(returnDialog.form.receiptId);
    }
  } catch (error) {
    if (!session.isCurrent()) return;
    console.error('获取退货单详情失败:', error);
    ElMessage.error('获取退货单详情失败');
    returnDialog.show = false;
  } finally {
    session.finish();
  }
}
// 方法：处理收货单选择变更
async function handleReceiptChange(receiptId) {
  const form = returnDialog.form;
  if (!receiptId) {
    returnDialog.form.items = [];
    returnDialog.form.warehouseId = null;
    returnDialog.form.warehouseName = '';
    return;
  }
  try {
    // 获取收货单详情以获取物料信息
    const response = await purchaseApi.getReceipt(receiptId);
    if (!returnDialog.show || returnDialog.form !== form || String(form.receiptId) !== String(receiptId)) return;
    // 兼容不同数据结构
    let receiptData = {};
    if (response.data) {
      receiptData = response.data;
    } else {
      receiptData = response || {};
    }
    // 确保物料项格式正确
    let items = [];
    if (Array.isArray(receiptData.items)) {
      items = receiptData.items;
    } else {
      items = [];
    }
    // 在编辑模式下，保留已有的退货数量和原因
    const existingItems = returnDialog.isEdit ? returnDialog.form.items : [];
    // 清空现有物料并添加收货单中的物料
    returnDialog.form.items = buildPurchaseReturnItems(items, existingItems);
    // ✅ 自动设置仓库信息(从收货单获取)
    returnDialog.form.warehouseId = receiptData.warehouseId;
    returnDialog.form.warehouseName = receiptData.warehouseName || '';
  } catch {
    ElMessage.error('获取收货单详情失败');
  }
}
// 方法：提交退货单
async function submitReturn() {
  if (!returnDialog.show || !returnForm.value || returnDialog.loading || submitLoading.value) return;
  submitLoading.value = true;
  try {
    const valid = await returnForm.value.validate().catch(() => false);
    if (!valid) return;
    // 检查是否有退货物料
    if (!hasReturnItems.value) {
      ElMessage.warning('请至少选择一种物料进行退货');
      return;
    }
    // 验证退货数量
    for (const item of returnDialog.form.items) {
      if (
        !Number.isFinite(Number(item.returnQuantity)) ||
        item.returnQuantity < 0 ||
        item.returnQuantity > item.returnableQuantity
      ) {
        ElMessage.warning(`物料 ${item.materialName} 的退货数量必须在0至可退数量之间`);
        return;
      }

      if (item.returnQuantity > 0 && !item.returnReason) {
        ElMessage.warning(`请为退货物料 ${item.materialName} 选择退货原因`);
        return;
      }
    }
    // 筛选出退货数量大于0的物料
    const returnItems = returnDialog.form.items
      .filter((item) => item.returnQuantity > 0)
      .map((item) => {
        const numericPrice = canUpdatePrice.value && !isMaskedValue(item.price)
          ? toMoneyNumber(item.price)
          : null;
        const numericTaxRate = canUpdatePrice.value && !isMaskedValue(item.taxRate)
          ? toMoneyNumber(item.taxRate)
          : null;
        return {
          receiptItemId: item.receiptItemId,
          ...(numericTaxRate !== null ? { taxRate: numericTaxRate } : {}),
          materialId: item.materialId,
          materialCode: item.materialCode,
          materialName: item.materialName,
          specification: item.specification,
          unitId: item.unitId,
          unitName: item.unitName,
          quantity: Number(item.receivedQuantity),
          returnQuantity: Number(item.returnQuantity),
          ...(numericPrice !== null ? { price: numericPrice } : {}),
          returnReason: item.returnReason
        };
      });
    // 计算总金额
    const totalAmount = canUpdatePrice.value ? purchaseReturnTotal(returnItems) : null;
    const includeTotalAmount =
      canUpdatePrice.value &&
      !isMaskedValue(totalAmount) &&
      totalAmount !== null &&
      Number.isFinite(totalAmount);
    // ✅ 准备提交数据 - 使用operator字段而不是handler
    const returnData = {
      id: returnDialog.form.id,
      receiptId: returnDialog.form.receiptId,
      returnDate: returnDialog.form.returnDate,
      operator: returnDialog.form.operator || authStore.realName || authStore.username || '系统用户', // ✅ 使用operator
      warehouseId: returnDialog.form.warehouseId,
      reason: returnDialog.form.reason || '',
      status: 'draft',
      ...(includeTotalAmount ? { totalAmount } : {}),
      items: returnItems
    };
    if (returnDialog.isEdit) {
      await purchaseApi.updateReturn(returnDialog.form.id, returnData);
      ElMessage.success('退货单更新成功');
    } else {
      await purchaseApi.createReturn(returnData);
      ElMessage.success('退货单创建成功');
    }
    returnDialog.show = false;
    loadReturns();
  } catch (error) {
    ElMessage.error('提交退货单失败: ' + getApiErrorMessage(error, '未知错误'));
  } finally {
    submitLoading.value = false;
  }
}

const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'purchase:returns:delete',
    canRun: row => row.status === 'draft', execute: row => purchaseApi.deleteReturn(row.id) },
  ...[
    { key: 'confirm', label: '确认', status: 'confirmed', states: ['draft'] },
    { key: 'complete', label: '完成退货', status: 'completed', states: ['confirmed'] },
    { key: 'cancel', label: '取消', status: 'cancelled', states: ['draft', 'confirmed'], type: 'warning' }
  ].map(action => ({ ...action, type: action.type || 'success', permission: 'purchase:returns:update',
    canRun: row => action.states.includes(row.status),
    execute: row => purchaseApi.updateReturnStatus(row.id, { newStatus: action.status }) })),
  { key: 'resubmit', label: '重新提交审批', type: 'warning', permission: 'purchase:returns:update',
    canRun: row => row.status === 'completed' && Boolean(row.canResubmitInventory),
    execute: row => purchaseApi.updateReturnStatus(row.id, { newStatus: 'completed' }) }
];
// 处理下拉菜单命令
const handleCommand = (command, row) => {
  switch (command) {
    case 'confirm':
      directUpdateStatus(row.id, 'confirmed');
      break;
    case 'complete':
      directUpdateStatus(row.id, 'completed');
      break;
    case 'cancel':
      directUpdateStatus(row.id, 'cancelled');
      break;
    case 'delete':
      handleDelete(row);
      break;
  }
};
// 显示状态更新对话框
// 确认删除
// 确认删除（保留给可能未使用 popconfirm 的地方使用，如果有的话）
// 执行删除逻辑
const handleDelete = async (row) => {
    try {
      await purchaseApi.deleteReturn(row.id);
      ElMessage.success('删除成功');
      loadReturns();
    } catch (error) {
      console.error('删除退货单失败:', error);
      ElMessage.error(`删除失败: ${getApiErrorMessage(error, '请稍后重试')}`);
    }
}
// 直接更新状态（绕过对话框）
const directUpdateStatus = async (id, newStatus) => {
  try {
    statusDialog.loading = true;
    await purchaseApi.updateReturnStatus(
      id,
      { newStatus: newStatus }
    );
    ElMessage.success('状态更新成功');
    loadReturns();
  } catch (error) {
    console.error('更新状态失败:', error);
    ElMessage.error(`更新状态失败: ${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    statusDialog.loading = false;
  }
};
// 更新状态 (保留给对话框使用，虽然目前可能不再使用)
const updateStatus = async () => {
    // 复用逻辑
  await directUpdateStatus(statusDialog.returnId, statusDialog.newStatus);
  statusDialog.visible = false;
};
// 方法：搜索退货单
function searchReturns() {
  pagination.value.current = 1;
  loadReturns();
}
// 方法：处理页面大小变化
function handleSizeChange(size) {
  pagination.value.current = 1;
  pagination.value.size = size;
  loadReturns();
}
// 方法：处理页码变化
function handleCurrentChange(current) {
  pagination.value.current = current;
  loadReturns();
}
// 方法：打印退货单
async function printReturn() {
  if (!viewDialog.return?.id) {
    ElMessage.warning('退货单数据未就绪');
    return;
  }

  try {
    const currentReturn = viewDialog.return;
    const items = currentReturn.items || [];
    const totalAmount = currentReturn.totalAmount ?? purchaseReturnTotal(items);
    const html = await printService.generateByDefaultTemplate('purchase', 'purchase_return', {
      return_no: currentReturn.returnNumber || currentReturn.returnNo || '',
      return_date: formatDate(currentReturn.returnDate),
      receipt_no: currentReturn.receiptNumber || currentReturn.receiptNo || '',
      supplier_name: currentReturn.supplierName || '',
      warehouse_name: currentReturn.warehouseName || '',
      operator: currentReturn.operatorName || currentReturn.operator || '',
      status: getStatusText(currentReturn.status),
      reason: currentReturn.reason || '',
      total_amount: formatCurrency(totalAmount),
      print_time: new Date().toLocaleString(),
      items: items.map((item, index) => {
        const amount = purchaseReturnLineAmount(item);
        return {
          index: index + 1,
          material_code: item.materialCode || '',
          material_name: item.materialName || '',
          specification: item.specification || '',
          received_quantity: item.receivedQuantity || item.quantity || '',
          return_quantity: item.returnQuantity || '',
          unit_name: item.unitName || item.unit || '',
          unit_price: formatCurrency(item.price),
          amount: formatCurrency(amount),
          return_reason: item.returnReason || ''
        };
      })
    });
    printService.previewDocument(html);
    ElMessage.success('打印预览已打开');
  } catch (error) {
    console.error('打印采购退货单失败:', error);
    ElMessage.error('打印采购退货单失败');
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
.mt-4 {
  margin-top: var(--spacing-base);
}
.mb-2 {
  margin-bottom: 8px;
}
.font-weight-bold {
  font-weight: bold;
}
/* 操作按钮样式 - 与库存出库页面保持一致 */
.el-table .el-button + .el-button {
  margin-left: 8px;
}
.purchase-view-desc,
.purchase-view-desc :deep(.el-descriptions__body),
.purchase-view-desc :deep(.el-descriptions__table),
.purchase-view-table {
  width: 100%;
}
.purchase-view-desc :deep(.el-descriptions__label) {
  width: 112px;
  min-width: 112px;
  white-space: nowrap;
}
.purchase-view-desc :deep(.el-descriptions__content) {
  min-width: 0;
  white-space: normal;
  word-break: break-word;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
