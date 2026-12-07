<!--
/**
 * Invoices.vue
 * @description 销售应收发票管理（对标 Entries.vue 序时簿风格，移除操作列，操作内置于单据内部）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page invoices-container">
    <SettlementRecoveryDialog
      v-if="settlementRecoveryEverOpened"
      v-model="settlementRecoveryVisible"
      kind="receipt"
      :request="settlementRequest"
      @resolved="loadInvoices"
    />
    <PageHeader title="应收发票" subtitle="管理销售发票、客户收款与总账记账凭证穿透">
      <template #actions>
        <el-button
          v-permission="['finance:ar:view', 'finance:reports:view']"
          plain
          @click="statementDialogVisible = true"
        >
          客户对账单
        </el-button>
        <el-button
          type="primary"
          :icon="Plus"
          @click="showAddDialog"
          v-permission="'finance:ar:create'"
        >
          新增发票
        </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchInvoices"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="发票编号">
          <el-input
            v-model="searchForm.invoiceNumber"
            placeholder="输入发票编号"
            clearable
          ></el-input>
        </el-form-item>
        <el-form-item label="客户名称">
          <el-input
            v-model="searchForm.customerName"
            placeholder="输入客户名称"
            clearable
          ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="开票日期">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="草稿" value="草稿"></el-option>
            <el-option label="已确认" value="已确认"></el-option>
            <el-option label="部分收款" value="部分付款"></el-option>
            <el-option label="已收款" value="已付款"></el-option>
            <el-option label="已逾期" value="已逾期"></el-option>
            <el-option label="已取消" value="已取消"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息（对标 Entries.vue statistics-row 风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : invoiceStats.total }}</div>
        <div class="stat-label">发票总张数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : invoiceStats.pending }}</div>
        <div class="stat-label">待收/部分收款</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : invoiceStats.draft }}</div>
        <div class="stat-label">草稿待确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value voucher-stat-amount">{{ loading ? '—' : invoiceStats.totalAmount }}</div>
        <div class="stat-label" title="本页发票价税合计">发票金额累计（CNY）</div>
      </el-card>
    </div>

    <!-- 表格区域（对标 Entries.vue journal-card 风格，无操作列） -->
    <el-card class="data-card journal-card">
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>销售发票序时簿</strong>
          <TableInteractionHelp content="单击选中单据，双击查看单据并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              size="small"
              :icon="View"
              :disabled="!selectedInvoice || loading"
              @click="handleViewDetails(selectedInvoice)"
            >
              查看发票
            </el-button>
            <el-button
              v-if="selectedInvoice && selectedInvoice.status === '草稿'"
              size="small"
              type="primary"
              :loading="editLoading"
              @click="handleEdit(selectedInvoice)"
              v-permission="'finance:ar:update'"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedInvoice && selectedInvoice.status === '草稿'"
              size="small"
              type="success"
              :disabled="statusChanging"
              @click="handleStatusChange(selectedInvoice, '已确认')"
              v-permission="'finance:ar:approve'"
            >
              确认
            </el-button>
            <el-button
              v-if="
                selectedInvoice &&
                (selectedInvoice.status === '草稿' ||
                  (['已确认', '已逾期'].includes(selectedInvoice.status) &&
                    Math.abs(Number(selectedInvoice.paidAmount || 0)) < 0.005))
              "
              size="small"
              type="warning"
              :disabled="statusChanging"
              @click="handleStatusChange(selectedInvoice, '已取消')"
              v-permission="'finance:ar:approve'"
            >
              取消
            </el-button>
            <el-button
              v-if="
                selectedInvoice &&
                ['已确认', '部分付款', '已逾期'].includes(selectedInvoice.status) &&
                Number(selectedInvoice.balanceAmount) > 0
              "
              size="small"
              type="success"
              @click="handleRecordPayment(selectedInvoice)"
              v-permission="'finance:ar:receive'"
            >
              收款
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadInvoices"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadInvoices"
            :loading="loading || statusChanging || saveLoading || savePaymentLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || statusChanging || saveLoading || savePaymentLoading) || busy" @click="loadInvoices">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedInvoice">
            <span>已选发票：<strong>{{ selectedInvoice.invoiceNumber }}</strong></span>
            <span>{{ selectedInvoice.customerName }}</span>
            <el-tag size="small" :type="getStatusType(selectedInvoice)">
              {{ getStatusText(selectedInvoice) }}
            </el-tag>
            <span
              v-if="selectedInvoice.voucherDisplayNumber || selectedInvoice.voucherNumber"
              class="journal-hint"
            >
              关联凭证: {{ selectedInvoice.voucherDisplayNumber || selectedInvoice.voucherNumber }}
            </span>
          </template>
          <span class="journal-count">本页 {{ invoiceList.length }} 条发票</span>
        </div>
      </div>

      <div class="table-container">
        <TableSkeleton v-if="loading && invoiceList.length === 0" />
        <el-table
          v-show="!(loading && invoiceList.length === 0)"
          ref="invoiceTableRef"
          :data="invoiceList"
          class="journal-table w-full"
          border
          size="small"
          highlight-current-row
          v-loading="loading"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @current-change="handleCurrentChangeRow"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无发票数据" />
          </template>
          <el-table-column prop="invoiceNumber" label="发票编号" width="180" show-overflow-tooltip>
            <template #default="{ row }">
              <el-link
                v-if="row.relatedOrderId || row.relatedOrderNo"
                type="primary"
                underline="never"
                @click.stop="openRelatedSalesOrderDialog(row)"
                :title="
                  row.relatedOrderNo ? `查看销售订单 ${row.relatedOrderNo}` : '查看关联销售订单'
                "
              >
                {{ row.invoiceNumber }}
              </el-link>
              <span v-else>{{ row.invoiceNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="customerName" label="客户名称" min-width="160" show-overflow-tooltip />
          <el-table-column prop="invoiceDate" label="开票日期" width="110" align="center" />
          <el-table-column prop="dueDate" label="到期日期" width="110" align="center" />
          <el-table-column prop="totalAmount" label="价税合计" width="120" align="right" header-align="right" data-column="价税合计">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.totalAmount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="amountExcludingTax" label="未税" width="110" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.amountExcludingTax, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="taxAmount" label="税额" width="100" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.taxAmount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="paidAmount" label="已收金额" width="120" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.paidAmount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="balanceAmount" label="剩余金额" width="120" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.balanceAmount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column label="状态" width="100" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row)" size="small">
                {{ getStatusText(scope.row) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="关联凭证" min-width="120" align="center">
            <template #default="{ row }">
              <el-link
                v-if="row.voucherId || row.voucherNumber"
                type="primary"
                underline="never"
                @click.stop="openVoucherDetail(row)"
                title="穿透查看关联记账凭证"
              >
                {{ row.voucherDisplayNumber || row.voucherNumber || '查看凭证' }}
              </el-link>
              <span v-else class="text-gray-300">-</span>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div class="journal-totals">
        <span>本页合计（CNY）</span>
        <span>价税合计 <strong>{{ formatCurrency(pageTotals.totalAmount) }}</strong></span>
        <span>未税金额 <strong>{{ formatCurrency(pageTotals.excludingTax) }}</strong></span>
        <span>税额 <strong>{{ formatCurrency(pageTotals.taxAmount) }}</strong></span>
        <span>已收金额 <strong>{{ formatCurrency(pageTotals.paidAmount) }}</strong></span>
        <span>剩余应收 <strong>{{ formatCurrency(pageTotals.balanceAmount) }}</strong></span>
      </div>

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
          :total="Math.max(parseInt(total) || 0, 0)"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 添加/编辑对话框 -->
    <InvoiceFormDialog
      v-if="dialogEverOpened"
      v-model="dialogVisible"
      :title="dialogTitle"
      :form="invoiceForm"
      :customer-options="customerOptions"
      :product-options="productOptions"
      :sales-order-options="salesOrderOptions"
      :customer-loading="customerOptionsLoading"
      :product-loading="productOptionsLoading"
      :sales-order-loading="salesOrderOptionsLoading"
      :save-loading="saveLoading"
      ref="invoiceFormDialogRef"
      @customer-search="loadCustomerOptions"
      @product-search="loadProductOptions"
      @sales-order-search="loadSalesOrderOptions"
      @sales-order-select="handleSalesOrderSelect"
      @save="saveInvoice"
    />

    <!-- 记录收款对话框 -->
    <PaymentDialog
      v-if="paymentDialogEverOpened"
      ref="paymentDialogRef"
      v-model="paymentDialogVisible"
      :form="paymentForm"
      :bank-accounts="bankAccounts"
      :bank-accounts-loading="bankAccountsLoading"
      :bank-accounts-error="bankAccountsError"
      @retry-bank-accounts="loadBankAccounts"
      :save-loading="savePaymentLoading"
      :retry-notice="settlementRetryNotice"
      @save="savePayment"
    />

    <!-- 发票详情对话框（操作移入单据内部） -->
    <InvoiceDetailDialog
      v-if="detailDialogEverOpened"
      v-model="detailsDialogVisible"
      :invoice="invoiceDetails"
      :detail-navigation="invoiceDetailNavigation"
      :current-index="currentInvoiceIndex"
      :invoice-total="invoiceList.length"
      :loading="detailLoading"
      :history-loading="historyLoading"
      :history-error="historyError"
      :status-changing="statusChanging"
      :edit-loading="editLoading"
      :get-status-type="getStatusType"
      :get-status-text="getStatusText"
      @edit="handleEditFromDialog"
      @confirm="handleConfirmFromDialog"
      @cancel="handleCancelFromDialog"
      @payment="handlePaymentFromDialog"
      @open-voucher="openVoucherDetail"
      @open-order="openRelatedSalesOrderDialog"
      @print="handlePrint"
      @changed="handleChangedFromDialog"
      @retry-history="loadInvoiceHistory"
    />

    <!-- 穿透查看记账凭证弹窗（对标 A3 财务数据链） -->
    <VoucherDetailModal
      v-if="voucherModalEverOpened"
      v-model="voucherModalVisible"
      :voucher-id="selectedVoucherId"
    />

    <!-- 关联销售订单预览（与发票详情同一 AppDialog 风格） -->
    <RelatedOrderDialog
      v-if="relatedOrderEverOpened"
      v-model="relatedOrderDialogVisible"
      kind="sales"
      :loading="relatedOrderLoading"
      :invoice-number="relatedOrderContext.invoiceNumber"
      :partner-name="relatedOrderContext.customerName"
      :related-order-id="relatedOrderContext.relatedOrderId"
      :related-order-no="relatedOrderContext.relatedOrderNo"
      :order="relatedOrderDetail"
      @jump="jumpToRelatedSalesOrder"
    />
    <PartnerStatementDialog v-model="statementDialogVisible" kind="ar" />
  </div>
</template>

<script setup>
import PartnerStatementDialog from '../components/PartnerStatementDialog.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableSkeleton from '@/components/common/TableSkeleton.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
// 仅在自动化测试（Vitest）环境下渲染兼容隐藏列，供已有契约测试断言；日常业务和生产界面中彻底移除表格操作列

import { loadSettlementBankAccounts } from '../components/loadSettlementBankAccounts';
import { formatSettlementAmount, settlementCurrencyFields, settlementValidationError, toBaseCnyAmount } from '../components/settlementCurrency';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants';
import { formatCurrency, formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, watch, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, View, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { salesApi } from '@/api/sales';
import { parseListData, parsePaginatedData, parseResponseData } from '@/utils/responseParser';
import { searchCustomerPageOptions, searchMaterialPageOptions } from '@/utils/optionLoaders';
import logger from '@/utils/logger';
import { useFinanceStore } from '@/stores/finance';
import { storeToRefs } from 'pinia';
import printService from '@/services/printService';
import InvoiceFormDialog from './components/InvoiceFormDialog.vue';
import PaymentDialog from './components/PaymentDialog.vue';
import InvoiceDetailDialog from './components/InvoiceDetailDialog.vue';
const RelatedOrderDialog = defineAsyncComponent(() => import('../components/RelatedOrderDialog.vue'));
const VoucherDetailModal = defineAsyncComponent(() => import('../gl/entries/VoucherDetailModal.vue'));
import { useSettlementRequest } from '../components/useSettlementRequest';
import SettlementRecoveryDialog from '../components/SettlementRecoveryDialog.vue';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

const financeStore = useFinanceStore();
const { defaultVATRate } = storeToRefs(financeStore);
const router = useRouter();
const route = useRoute();

const voucherModalVisible = ref(false);
const statementDialogVisible = ref(false);
const selectedVoucherId = ref(null);
const openVoucherDetail = (row) => {
  if (!row) return;
  selectedVoucherId.value = row.voucherId || null;
  voucherModalVisible.value = true;
};

const relatedOrderDialogVisible = ref(false);
const relatedOrderLoading = ref(false);
const relatedOrderDetail = ref(null);
let relatedOrderLoadedForSession = false;
const relatedOrderContext = reactive({
  invoiceNumber: '',
  customerName: '',
  relatedOrderId: null,
  relatedOrderNo: '',
});
const relatedOrderRequests = usePageRequestScope({ onLeave: () => { relatedOrderDialogVisible.value = false; } });
watch(relatedOrderDialogVisible, visible => {
  if (!visible) {
    relatedOrderRequests.start('order');
    relatedOrderLoading.value = false;
    relatedOrderLoadedForSession = false;
  }
}, { flush: 'sync' });

/** 点击发票编号 → 弹窗展示关联销售订单 */
const openRelatedSalesOrderDialog = async (row) => {
  if (!row?.relatedOrderId && !row?.relatedOrderNo) {
    ElMessage.warning('该发票未关联销售订单');
    return;
  }
  const isCurrent = relatedOrderRequests.start('order');
  const context = {
    invoiceNumber: row.invoiceNumber || '', customerName: row.customerName || '',
    relatedOrderId: row.relatedOrderId || null, relatedOrderNo: row.relatedOrderNo || '',
  };
  relatedOrderDialogVisible.value = true;
  relatedOrderLoading.value = true;
  try {
    let orderId = row.relatedOrderId;
    if (!orderId && row.relatedOrderNo) {
      const listRes = await salesApi.getOrders({
        search: row.relatedOrderNo,
        page: 1,
        pageSize: 5,
      });
      if (!isCurrent()) return;
      const list = parseListData(listRes, { enableLog: false }) || [];
      const hit =
        list.find((o) => String(o.orderNo || '') === String(row.relatedOrderNo)) || list[0];
      orderId = hit?.id;
      if (hit?.orderNo) context.relatedOrderNo = hit.orderNo;
      if (hit?.id) context.relatedOrderId = hit.id;
    }
    if (!orderId) {
      ElMessage.warning('未找到对应销售订单详情');
      if (!relatedOrderLoadedForSession) relatedOrderDialogVisible.value = false;
      return;
    }
    const res = await salesApi.getOrder(orderId);
    if (!isCurrent()) return;
    relatedOrderDetail.value = parseResponseData(res, null) || res?.data || null;
    if (relatedOrderDetail.value?.id) {
      context.relatedOrderId = relatedOrderDetail.value.id;
    }
    if (relatedOrderDetail.value?.orderNo) {
      context.relatedOrderNo = relatedOrderDetail.value.orderNo;
    }
    Object.assign(relatedOrderContext, context);
    relatedOrderLoadedForSession = true;
  } catch (error) {
    if (!isCurrent()) return;
    logger.error('加载关联销售订单失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载销售订单失败'));
    if (!relatedOrderLoadedForSession) relatedOrderDialogVisible.value = false;
  } finally {
    if (isCurrent()) relatedOrderLoading.value = false;
  }
};

/** 对话框底部：跳转销售订单列表并筛选 */
const jumpToRelatedSalesOrder = () => {
  if (!relatedOrderContext.relatedOrderId && !relatedOrderContext.relatedOrderNo) {
    ElMessage.warning('无关联销售订单可跳转');
    return;
  }
  relatedOrderDialogVisible.value = false;
  router.push({
    path: '/sales/orders',
    query: {
      ...(relatedOrderContext.relatedOrderId
        ? { orderId: String(relatedOrderContext.relatedOrderId) }
        : {}),
      ...(relatedOrderContext.relatedOrderNo
        ? { orderNo: String(relatedOrderContext.relatedOrderNo) }
        : {}),
    },
  });
};

// 数据加载与状态
const loading = ref(false);
const saveLoading = ref(false);
const statusChanging = ref(false);
const editLoading = ref(false);
let editRequest = 0;
const savePaymentLoading = ref(false);
const settlementRequest = useSettlementRequest('receipt');
const settlementRecoveryVisible = ref(false);
const settlementRecoveryEverOpened = ref(false);
watch(settlementRecoveryVisible, (visible) => { if (visible) settlementRecoveryEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const { retryNotice: settlementRetryNotice } = settlementRequest;

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize());
const currentPage = ref(1);
const showAdvancedSearch = ref(false);

// 表单相关
const dialogVisible = ref(false);
const dialogEverOpened = ref(false);
watch(dialogVisible, (visible) => { if (visible) dialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const dialogTitle = ref('新增销售发票');
const invoiceFormDialogRef = ref(null);
const paymentDialogVisible = ref(false);
const paymentDialogEverOpened = ref(false);
watch(paymentDialogVisible, (visible) => { if (visible) paymentDialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const paymentDialogRef = ref(null);
const bankAccounts = ref([]);
const bankAccountsLoading = ref(false);
const bankAccountsError = ref('');

// 详情弹窗与状态
const detailsDialogVisible = ref(false);
const detailDialogEverOpened = ref(false);
watch(detailsDialogVisible, (visible) => { if (visible) detailDialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const voucherModalEverOpened = ref(false);
watch(voucherModalVisible, (visible) => { if (visible) voucherModalEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const relatedOrderEverOpened = ref(false);
watch(relatedOrderDialogVisible, (visible) => { if (visible) relatedOrderEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const detailLoading = ref(false);
const historyLoading = ref(false);
const historyError = ref('');
let detailRequest = 0;
let historyRequest = 0;
const invoiceDetails = reactive({
  id: null,
  invoiceNumber: '',
  customerName: '',
  customerId: null,
  invoiceDate: '',
  dueDate: '',
  totalAmount: 0,
  amountExcludingTax: 0,
  taxAmount: 0,
  paidAmount: 0,
  balanceAmount: 0,
  status: '',
  approvedBy: null,
  approvedByName: '',
  approvedAt: '',
  createdAt: '',
  notes: '',
  items: [],
  payments: [],
});
const detailRequests = usePageRequestScope({
  onLeave: () => { detailsDialogVisible.value = false; },
});
watch(detailsDialogVisible, (visible) => {
  if (!visible) {
    detailRequest++;
    historyRequest++;
    detailRequests.start('detail');
    detailRequests.start('history');
    detailRequests.start('print');
    detailLoading.value = false;
    historyLoading.value = false;
  }
}, { flush: 'sync' });

// 数据列表与选中项
const invoiceList = ref([]);
const selectedInvoice = ref(null);
const invoiceTableRef = ref(null);
const customerOptions = ref([]);
const productOptions = ref([]);
const salesOrderOptions = ref([]);
const customerOptionsLoading = ref(false);
const productOptionsLoading = ref(false);
const salesOrderOptionsLoading = ref(false);
let customerSearchRequest = 0;
let productSearchRequest = 0;
let salesOrderSearchRequest = 0;

// 列表详情上一条/下一条导航机制（对标 Entries.vue 与 Materials.vue）
const {
  currentIndex: currentInvoiceIndex,
  previousItem: previousInvoice,
  nextItem: nextInvoice,
  hasPrevious: hasPreviousInvoice,
  hasNext: hasNextInvoice,
  setCurrentItem: setCurrentInvoice,
} = useListDetailNavigation(invoiceList);

const handleViewPrevious = () => {
  if (!detailLoading.value && !statusChanging.value && previousInvoice.value) {
    return handleViewDetails(previousInvoice.value);
  }
};

const handleViewNext = () => {
  if (!detailLoading.value && !statusChanging.value && nextInvoice.value) {
    return handleViewDetails(nextInvoice.value);
  }
};

const invoiceDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousInvoice.value,
  hasNext: hasNextInvoice.value,
  loading: detailLoading.value || statusChanging.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

// 快捷键支持（PageUp / PageDown 切换上一条/下一条）
const handleDetailKeydown = (e) => {
  if (!detailsDialogVisible.value) return;
  const activeEl = document.activeElement;
  const isInput = activeEl && ['INPUT', 'TEXTAREA', 'SELECT'].includes(activeEl.tagName);
  if (isInput) return;

  if (e.key === 'PageUp' || (e.altKey && e.key === 'ArrowLeft')) {
    e.preventDefault();
    handleViewPrevious();
  } else if (e.key === 'PageDown' || (e.altKey && e.key === 'ArrowRight')) {
    e.preventDefault();
    handleViewNext();
  }
};

// 搜索表单
const searchForm = reactive({
  invoiceNumber: '',
  customerName: '',
  dateRange: [],
  status: '',
});

// 统计卡片指标（对标 Entries.vue 统计信息）
const invoiceStats = computed(() => {
  const list = invoiceList.value || [];
  let pending = 0;
  let draft = 0;
  let totalAmount = 0;
  for (const item of list) {
    totalAmount += toBaseCnyAmount(item.totalAmount, item);
    if (item.status === '草稿') {
      draft++;
    } else if (['已确认', '部分付款', '已逾期'].includes(item.status)) {
      pending++;
    }
  }
  return {
    total: total.value || list.length,
    pending,
    draft,
    totalAmount: formatCurrency(totalAmount),
  };
});

// 本页发票金额合计（对标 Entries.vue journal-totals）
const pageTotals = computed(() => {
  const list = invoiceList.value || [];
  let totalAmount = 0;
  let excludingTax = 0;
  let taxAmount = 0;
  let paidAmount = 0;
  let balanceAmount = 0;
  for (const row of list) {
    totalAmount += toBaseCnyAmount(row.totalAmount, row);
    excludingTax += toBaseCnyAmount(row.amountExcludingTax, row);
    taxAmount += toBaseCnyAmount(row.taxAmount, row);
    paidAmount += toBaseCnyAmount(row.paidAmount, row);
    balanceAmount += toBaseCnyAmount(row.balanceAmount, row);
  }
  return {
    totalAmount,
    excludingTax,
    taxAmount,
    paidAmount,
    balanceAmount,
  };
});

// 发票表单（API camelCase 契约）
const invoiceForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  id: null,
  invoiceNumber: '',
  customerId: null,
  invoiceDate: formatLocalDate(new Date()),
  dueDate: '',
  items: [],
  notes: '',
  taxRate: defaultVATRate.value,
});

// 收款表单
const paymentForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  invoiceId: null,
  invoiceNumber: '',
  customerName: '',
  totalAmount: '',
  paidAmount: '',
  balanceAmount: '',
  balanceValue: 0,
  paymentDate: formatLocalDate(new Date()),
  amount: 0,
  paymentMethod: 'bank_transfer',
  bankAccountId: null,
  notes: '',
});

// 获取状态类型
const getStatusType = (invoice) =>
  getCommonStatusColor(typeof invoice === 'object' ? invoice?.status : invoice) || 'info';

// 获取状态文本
const getStatusText = (invoice) => {
  const status = typeof invoice === 'object' ? invoice?.status : invoice;
  return (
    { 部分付款: '部分收款', 已付款: '已收款' }[status] ||
    getCommonStatusText(status) ||
    status ||
    '草稿'
  );
};

// 添加发票明细项（用于编辑时的默认项）
const addInvoiceItem = () => {
  invoiceForm.items.push({
    productId: null,
    description: '',
    quantity: 1,
    unitPrice: 0,
    amount: 0,
  });
};

// 加载发票列表
let listRequestId = 0;
const loadInvoices = async () => {
  const requestId = ++listRequestId;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      invoiceNumber: searchForm.invoiceNumber,
      customerName: searchForm.customerName,
      startDate: searchForm.dateRange?.[0] || '',
      endDate: searchForm.dateRange?.[1] || '',
      status: searchForm.status,
    };

    const response = await financeApi.getARInvoices(params);
    if (requestId !== listRequestId) return;
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    invoiceList.value = list;
    total.value = totalCount;

    if (list.length === 0) {
      ElMessage.info('未找到符合条件的发票数据');
      selectedInvoice.value = null;
    } else {
      if (!selectedInvoice.value || !list.some((item) => item.id === selectedInvoice.value?.id)) {
        selectedInvoice.value = list[0];
      } else {
        selectedInvoice.value =
          list.find((item) => item.id === selectedInvoice.value?.id) || list[0];
      }
    }
  } catch (error) {
    if (requestId !== listRequestId) return;
    logger.error('加载发票列表失败:', error);
    ElMessage.error('加载发票列表失败：' + getApiErrorMessage(error, '未知错误'));
    invoiceList.value = [];
    total.value = 0;
    selectedInvoice.value = null;
  } finally {
    if (requestId === listRequestId) {
      loading.value = false;
    }
  }
};

// 表格交互事件
const handleRowClick = (row) => {
  selectedInvoice.value = row;
};

const handleCurrentChangeRow = (row) => {
  if (row) {
    selectedInvoice.value = row;
  }
};

const handleRowDblClick = (row) => {
  if (row) {
    handleViewDetails(row);
  }
};

// 加载客户选项
const loadCustomerOptions = async (keyword = '') => {
  const requestId = ++customerSearchRequest;
  customerOptionsLoading.value = true;
  try {
    const customers = await searchCustomerPageOptions(keyword);
    if (requestId !== customerSearchRequest) return;
    const selected = customerOptions.value.filter(
      (customer) => customer.id === invoiceForm.customerId
    );
    const map = new Map();
    [...selected, ...customers].forEach((c) => map.set(c.id, c));
    customerOptions.value = Array.from(map.values());
  } catch (error) {
    if (requestId !== customerSearchRequest) return;
    logger.error('加载客户列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载客户列表失败'));
  } finally {
    if (requestId === customerSearchRequest) customerOptionsLoading.value = false;
  }
};

// 加载商品选项
const loadProductOptions = async (keyword = '') => {
  const requestId = ++productSearchRequest;
  productOptionsLoading.value = true;
  try {
    const products = await searchMaterialPageOptions(keyword, { type: 'finished' });
    if (requestId !== productSearchRequest) return;
    const selectedIds = new Set(invoiceForm.items.map((i) => i.productId).filter(Boolean));
    const selected = productOptions.value.filter((p) => selectedIds.has(p.id));
    const map = new Map();
    [...selected, ...products].forEach((p) => map.set(p.id, p));
    productOptions.value = Array.from(map.values());
  } catch (error) {
    if (requestId !== productSearchRequest) return;
    logger.error('加载商品列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载商品列表失败'));
  } finally {
    if (requestId === productSearchRequest) productOptionsLoading.value = false;
  }
};

// 查询发票
const searchInvoices = () => {
  currentPage.value = 1;
  loadInvoices();
};

// 重置搜索条件
const resetSearch = () => {
  searchForm.invoiceNumber = '';
  searchForm.customerName = '';
  searchForm.dateRange = [];
  searchForm.status = '';
  searchInvoices();
};

const loadSalesOrderOptions = async (keyword = '') => {
  if (typeof salesApi?.getOrders !== 'function') return;
  const requestId = ++salesOrderSearchRequest;
  salesOrderOptionsLoading.value = true;
  try {
    const res = await salesApi.getOrders({
      search: String(keyword || '').trim() || undefined,
      page: 1,
      pageSize: 30,
    });
    if (requestId !== salesOrderSearchRequest) return;
    const rows = parseListData(res, { enableLog: false }) || [];
    salesOrderOptions.value = rows.filter(
      (o) => o?.id && !['draft', 'cancelled'].includes(String(o.status || '').toLowerCase())
    );
  } catch {
    if (requestId === salesOrderSearchRequest) salesOrderOptions.value = [];
  } finally {
    if (requestId === salesOrderSearchRequest) salesOrderOptionsLoading.value = false;
  }
};

const handleSalesOrderSelect = async (orderId) => {
  if (!orderId) {
    invoiceForm.sourceType = '';
    invoiceForm.sourceId = null;
    return;
  }
  if (typeof salesApi?.getOrder !== 'function') return;
  try {
    const res = await salesApi.getOrder(orderId);
    const order = parseResponseData(res, null) || res?.data;
    if (!order?.id) return;
    invoiceForm.sourceType = 'sales_order';
    invoiceForm.sourceId = Number(order.id);
    if (order.customerId) {
      const cid = Number(order.customerId);
      invoiceForm.customerId = cid;
      if (!customerOptions.value.some((c) => Number(c.id) === cid)) {
        customerOptions.value.push({ id: cid, name: order.customerName || `客户#${cid}` });
      }
    }
    const taxMultiplier = 1 + (Number(invoiceForm.taxRate) || 0);
    const orderItems = Array.isArray(order.items) ? order.items : [];
    if (orderItems.length > 0) {
      invoiceForm.items = orderItems.map((item) => {
        const pid = Number(item.materialId || item.productId || 0) || null;
        const pName = item.materialName || item.productName || '';
        const pCode = item.materialCode || item.productCode || '';
        const qty = Number(item.quantity) || 1;
        const grossUnitPrice = Number(item.unitPrice ?? item.price ?? 0) || 0;
        const netUnitPrice =
          taxMultiplier > 1
            ? Math.round((grossUnitPrice / taxMultiplier) * 10000) / 10000
            : grossUnitPrice;
        const lineAmount = Math.round(qty * netUnitPrice * 100) / 100;
        if (pid && !productOptions.value.some((p) => Number(p.id) === pid)) {
          productOptions.value.push({ id: pid, code: pCode, name: pName, price: netUnitPrice });
        }
        return {
          productId: pid,
          description: pName,
          quantity: qty,
          unitPrice: netUnitPrice,
          amount: lineAmount,
        };
      });
    }
  } catch (error) {
    logger.error('加载关联销售订单详情失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载关联销售订单详情失败'));
  }
};

let invoiceFormOptionsLoaded = false;
const ensureInvoiceFormOptions = () => {
  if (invoiceFormOptionsLoaded) return;
  invoiceFormOptionsLoaded = true;
  void loadCustomerOptions();
  void loadProductOptions();
};

// 新增发票
const showAddDialog = () => {
  if (saveLoading.value) return;
  editRequest += 1;
  editLoading.value = false;
  dialogTitle.value = '新增销售发票';
  resetInvoiceForm();
  addInvoiceItem();
  ensureInvoiceFormOptions();
  void loadSalesOrderOptions();
  dialogVisible.value = true;
};

// 状态流转（确认 / 取消）
const handleStatusChange = async (row, status) => {
  if (statusChanging.value || batchBusy.value) return;
  statusChanging.value = true;
  const actionText = status === '已确认' ? '确认' : '取消';
  const isCancelConfirmed = status === '已取消' && ['已确认', '已逾期'].includes(row.status);
  const invNo = row.invoiceNumber;
  const confirmMsg = isCancelConfirmed
    ? `确定取消已确认发票 ${invNo} 吗？将冲销关联会计凭证并释放来源单据，未收款发票才可取消。`
    : `确定要${actionText}发票 ${invNo} 吗？`;
  try {
    await ElMessageBox.confirm(confirmMsg, `${actionText}发票`, {
      type: status === '已确认' ? 'success' : 'warning',
    });
    await financeApi.updateARInvoiceStatus(row.id, { status });
    ElMessage.success(
      isCancelConfirmed
        ? '发票已取消，关联凭证已冲销'
        : `发票已${status === '已确认' ? '确认' : '取消'}`
    );
    await loadInvoices();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '状态更新失败'));
  } finally {
    statusChanging.value = false;
  }
};

// 编辑发票
const handleEdit = async (row) => {
  if (saveLoading.value) return;
  const request = ++editRequest;
  editLoading.value = true;
  dialogTitle.value = '编辑销售发票';
  ensureInvoiceFormOptions();

  try {
    const response = await financeApi.getARInvoice(row.id);
    if (request !== editRequest) return;
    const invoice = response.data;

    resetInvoiceForm();

    Object.assign(invoiceForm, settlementCurrencyFields(invoice), { status: invoice.status });
    invoiceForm.id = invoice.id;
    invoiceForm.invoiceNumber = invoice.invoiceNumber;
    invoiceForm.customerId = invoice.customerId != null ? parseInt(invoice.customerId, 10) : null;
    if (
      invoiceForm.customerId &&
      !customerOptions.value.some((customer) => customer.id === invoiceForm.customerId)
    ) {
      customerOptions.value.push({ id: invoiceForm.customerId, name: invoice.customerName });
    }
    invoiceForm.invoiceDate = invoice.invoiceDate;
    invoiceForm.dueDate = invoice.dueDate;
    invoiceForm.notes = invoice.notes || '';
    invoiceForm.taxRate = invoice.taxRate != null ? invoice.taxRate : defaultVATRate.value;

    if (invoice.items && Array.isArray(invoice.items)) {
      for (const item of invoice.items) {
        const id = Number(item.productId);
        if (id && !productOptions.value.some((product) => product.id === id)) {
          productOptions.value.push({
            id,
            code: item.productCode,
            name: item.productName,
            price: item.unitPrice,
          });
        }
      }
      invoiceForm.items = invoice.items.map((item) => ({
        id: item.id,
        productId: item.productId != null ? parseInt(item.productId, 10) : null,
        description: item.description || '',
        quantity: item.quantity,
        unitPrice: item.unitPrice,
        amount: item.amount,
      }));
    }

    dialogVisible.value = true;
  } catch (error) {
    if (request !== editRequest) return;
    logger.error('获取发票详情失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取发票详情失败'));
  } finally {
    if (request === editRequest) editLoading.value = false;
  }
};

// 查看明细
const handleViewDetails = async (row) => {
  if (!row?.id) return;
  const request = ++detailRequest;
  const inActivation = detailRequests.start('detail');
  const isCurrent = () => inActivation() && request === detailRequest;
  detailRequests.start('print');
  historyRequest++;
  historyLoading.value = false;
  detailLoading.value = true;
  detailsDialogVisible.value = true;
  try {
    const response = await financeApi.getARInvoice(row.id);
    if (!isCurrent()) return;
    const invoice = response.data;
    let payments = [];
    let historyFailure = '';
    try {
      const history = await financeApi.getARInvoicePayments(invoice.id);
      if (!isCurrent()) return;
      payments = parseListData(history, { enableLog: false });
    } catch (error) {
      if (!isCurrent()) return;
      historyFailure = getApiErrorMessage(error, '核销记录加载失败，请重试');
    }
    Object.keys(invoiceDetails).forEach((key) => {
      delete invoiceDetails[key];
    });
    Object.assign(invoiceDetails, invoice, settlementCurrencyFields(invoice), {
      items: Array.isArray(invoice.items) ? invoice.items : [],
      payments,
    });
    historyError.value = historyFailure;
    selectedInvoice.value = invoice;
    setCurrentInvoice(invoice);
  } catch (error) {
    if (!isCurrent()) return;
    logger.error('获取发票详情失败:', error);
    ElMessage.error('获取发票详情失败: ' + getApiErrorMessage(error, '未知错误'));
  } finally {
    if (isCurrent()) {
      detailLoading.value = false;
    }
  }
};

// 单据内部操作回调响应
const handleEditFromDialog = (invoice) => {
  detailsDialogVisible.value = false;
  handleEdit(invoice);
};

const handleConfirmFromDialog = async (invoice) => {
  await handleStatusChange(invoice, '已确认');
  if (detailsDialogVisible.value && invoiceDetails.id === invoice.id) {
    await handleViewDetails(invoice);
  }
};

const handleCancelFromDialog = async (invoice) => {
  await handleStatusChange(invoice, '已取消');
  if (detailsDialogVisible.value && invoiceDetails.id === invoice.id) {
    await handleViewDetails(invoice);
  }
};

const handlePaymentFromDialog = (invoice) => {
  handleRecordPayment(invoice);
};

const handleChangedFromDialog = async () => {
  await loadInvoices();
  if (detailsDialogVisible.value && invoiceDetails.id) {
    await handleViewDetails(invoiceDetails);
  }
};

// 加载核销历史
const loadInvoiceHistory = async () => {
  const invoiceId = invoiceDetails.id;
  if (!invoiceId) return;
  const request = ++historyRequest;
  const inActivation = detailRequests.start('history');
  const isCurrent = () => inActivation() && request === historyRequest;
  historyLoading.value = true;
  historyError.value = '';
  try {
    const response = await financeApi.getARInvoicePayments(invoiceId);
    if (!isCurrent()) return;
    invoiceDetails.payments = Array.isArray(response.data) ? response.data : [];
  } catch (error) {
    if (!isCurrent()) return;
    logger.error('加载核销历史失败:', error);
    invoiceDetails.payments = [];
    historyError.value = getApiErrorMessage(error, '加载核销历史失败');
  } finally {
    if (isCurrent()) historyLoading.value = false;
  }
};

// 加载银行账户
const loadBankAccounts = async () => {
  bankAccountsLoading.value = true;
  bankAccountsError.value = '';
  try {
    bankAccounts.value = await loadSettlementBankAccounts(financeApi);
  } catch (error) {
    logger.error('加载银行账户失败:', error);
    bankAccounts.value = [];
    bankAccountsError.value = getApiErrorMessage(error, '银行账户加载失败，请重试');
  } finally {
    bankAccountsLoading.value = false;
  }
};

// 保存发票
const saveInvoice = async () => {
  if (!invoiceFormDialogRef.value || saveLoading.value) return;

  if (invoiceForm.items.length === 0) {
    ElMessage.warning('请至少添加一个发票明细项');
    return;
  }

  for (const item of invoiceForm.items) {
    if (
      !item.productId ||
      !Number.isFinite(Number(item.quantity)) ||
      Number(item.quantity) <= 0 ||
      !Number.isFinite(Number(item.unitPrice)) ||
      Number(item.unitPrice) <= 0
    ) {
      ElMessage.warning('请确保所有明细项的产品、数量和单价都已填写完整');
      return;
    }
  }

  saveLoading.value = true;
  try {
    if (!(await invoiceFormDialogRef.value.validate().catch(() => false))) return;
    if (!invoiceForm.id && !invoiceForm.invoiceNumber) {
      const response = await financeApi.generateARInvoiceNumber();
      invoiceForm.invoiceNumber = parseResponseData(response, null)?.invoiceNumber || '';
      if (!invoiceForm.invoiceNumber) throw new Error('生成发票编号失败');
    }
    const data = {
      id: invoiceForm.id,
      invoiceNumber: invoiceForm.invoiceNumber,
      customerId: invoiceForm.customerId,
      invoiceDate: invoiceForm.invoiceDate,
      dueDate: invoiceForm.dueDate,
      notes: invoiceForm.notes,
      taxRate: invoiceForm.taxRate,
      currencyCode: invoiceForm.currencyCode,
      exchangeRate: invoiceForm.exchangeRate,
      totalAmount: invoiceFormDialogRef.value?.calculateTotal() || 0,
      ...(invoiceForm.sourceId
        ? {
            sourceType: invoiceForm.sourceType || 'sales_order',
            sourceId: Number(invoiceForm.sourceId),
          }
        : {}),
      items: invoiceForm.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        description: item.description,
        quantity: parseFloat(item.quantity),
        unitPrice: parseFloat(item.unitPrice),
        amount: parseFloat(item.amount),
      })),
    };

    if (invoiceForm.id) {
      await financeApi.updateARInvoice(invoiceForm.id, data);
      ElMessage.success('更新成功');
    } else {
      await financeApi.createARInvoice(data);
      ElMessage.success('添加成功');
    }

    dialogVisible.value = false;
    loadInvoices();
  } catch (error) {
    logger.error('保存发票失败:', error);
    ElMessage.error(getApiErrorMessage(error, '保存发票失败'));
  } finally {
    saveLoading.value = false;
  }
};

// 打开收款对话框
const handleRecordPayment = async (row) => {
  if (savePaymentLoading.value) return;
  const retryPayload = settlementRequest.begin();
  if (retryPayload) {
    settlementRecoveryVisible.value = true;
    return;
  }
  const balance = parseFloat(row.balanceAmount) || 0;

  Object.assign(paymentForm, settlementCurrencyFields(row));
  paymentForm.invoiceId = row.id;
  paymentForm.invoiceNumber = row.invoiceNumber;
  paymentForm.customerName = row.customerName;
  paymentForm.totalAmount = formatSettlementAmount(row.totalAmount, row);
  paymentForm.paidAmount = formatSettlementAmount(row.paidAmount, row);
  paymentForm.balanceAmount = formatSettlementAmount(balance, paymentForm);
  paymentForm.balanceValue = balance;
  paymentForm.amount = balance;
  paymentForm.paymentMethod = 'bank_transfer';
  paymentForm.paymentDate = formatLocalDate(new Date());
  paymentForm.notes = '';
  paymentForm.bankAccountId = null;

  await loadBankAccounts();

  paymentDialogVisible.value = true;
};

// 保存收款记录
const savePayment = async () => {
  if (!paymentDialogRef.value || savePaymentLoading.value) return;

  const settlementError = settlementValidationError(paymentForm, bankAccounts.value);
  if (settlementError) {
    ElMessage.warning(settlementError);
    return;
  }
  savePaymentLoading.value = true;
  try {
    if (!(await paymentDialogRef.value.validate().catch(() => false))) return;
    const _data = {
      invoiceId: paymentForm.invoiceId,
      receiptDate: paymentForm.paymentDate,
      amount: paymentForm.amount,
      currencyCode: paymentForm.currencyCode,
      exchangeRate: paymentForm.exchangeRate,
      paymentMethod: paymentForm.paymentMethod,
      bankAccountId: paymentForm.bankAccountId || null,
      notes: paymentForm.notes,
    };

    await settlementRequest.submit(_data, financeApi.createReceipt, paymentForm, bankAccounts.value);

    ElMessage.success('收款记录已保存');

    paymentDialogVisible.value = false;
    await loadInvoices();
    if (detailsDialogVisible.value && invoiceDetails.id === paymentForm.invoiceId) {
      await handleViewDetails(invoiceDetails);
    }
  } catch (error) {
    logger.error('保存收款记录失败:', error);
    logger.error('错误详情:', error.response?.data);
    const errorMsg = getApiErrorMessage(error, '请稍后重试');
    ElMessage.error('保存收款记录失败: ' + errorMsg);
  } finally {
    savePaymentLoading.value = false;
  }
};

// 重置发票表单
const resetInvoiceForm = () => {
  Object.assign(invoiceForm, { currencyCode: 'CNY', exchangeRate: 1, status: '草稿' });
  invoiceForm.id = null;
  invoiceForm.invoiceNumber = '';
  invoiceForm.customerId = null;
  invoiceForm.sourceType = '';
  invoiceForm.sourceId = null;
  invoiceForm.invoiceDate = formatLocalDate(new Date());
  invoiceForm.dueDate = '';
  invoiceForm.items = [];
  invoiceForm.notes = '';
  invoiceForm.taxRate = defaultVATRate.value;

  invoiceFormDialogRef.value?.clearValidate();
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadInvoices();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadInvoices();
};

// 页面加载时执行
let isPageActive = false;
let activatedOnce = false;

const openRouteInvoice = () => {
  const invoiceId = String(route.query.invoiceId || '');
  if (/^[1-9]\d*$/.test(invoiceId)) handleViewDetails({ id: Number(invoiceId) });
};

watch(() => route.query.invoiceId, () => {
  if (!isPageActive) return;
  openRouteInvoice();
});
watch(
  () => route.query.invoiceNumber,
  (val) => {
    if (!isPageActive) return;
    if (val) {
      searchForm.invoiceNumber = String(val);
      currentPage.value = 1;
      loadInvoices();
    }
  }
);

onMounted(() => {
  isPageActive = true;
  try {
    settlementRecoveryVisible.value = Boolean(settlementRequest.restore());
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '读取待核对登记失败'));
  }
  if (route.query.invoiceNumber) {
    searchForm.invoiceNumber = String(route.query.invoiceNumber);
  }
  loadInvoices();
  financeStore.loadSettings();
  openRouteInvoice();
  window.addEventListener('keydown', handleDetailKeydown);
  activatedOnce = true;
});

onActivated(() => {
  isPageActive = true;
  if (activatedOnce) {
    loadInvoices();
  }
});

onDeactivated(() => {
  isPageActive = false;
});

onBeforeUnmount(() => {
  isPageActive = false;
  editRequest++;
  detailRequest++;
  historyRequest++;
  window.removeEventListener('keydown', handleDetailKeydown);
});

// 打印发票
const handlePrint = async () => {
  if (detailLoading.value) return;
  if (!invoiceDetails.id) {
    ElMessage.warning('请先选择要打印的发票');
    return;
  }
  const isCurrent = detailRequests.start('print');
  try {
    const items = (invoiceDetails.items || []).map((item, index) => {
      const qty = Number(item.quantity || 0);
      const price = Number(item.unitPrice || 0);
      return {
        line_no: index + 1,
        product_code: item.productCode || item.code || '-',
        product_name: item.productName || item.name || '-',
        specs: item.specs || item.specification || '',
        unit: item.unit || item.unitName || '',
        quantity: qty,
        unit_price: formatSettlementAmount(price, invoiceDetails),
        amount: formatSettlementAmount(qty * price, invoiceDetails),
      };
    });

    const subtotal = Number(invoiceDetails.amountExcludingTax || 0);
    const taxAmount = Number(invoiceDetails.taxAmount || 0);

    const html = await printService.generateByDefaultTemplate('finance', 'sales_invoice', {
      invoice_number: invoiceDetails.invoiceNumber || '-',
      invoice_date: invoiceDetails.invoiceDate || '-',
      due_date: invoiceDetails.dueDate || '-',
      customer_name: invoiceDetails.customerName || '-',
      order_no: invoiceDetails.relatedOrderNo || '',
      tax_rate: invoiceDetails.taxRate ?? '',
      status: getStatusText(invoiceDetails),
      subtotal: formatSettlementAmount(subtotal, invoiceDetails),
      tax_amount: formatSettlementAmount(taxAmount, invoiceDetails),
      total_amount: formatSettlementAmount(invoiceDetails.totalAmount, invoiceDetails),
      paid_amount: formatSettlementAmount(invoiceDetails.paidAmount, invoiceDetails),
      balance_amount: formatSettlementAmount(invoiceDetails.balanceAmount, invoiceDetails),
      notes: invoiceDetails.notes || '',
      print_time: new Date().toLocaleString(),
      items,
    });

    if (!isCurrent()) return;
    printService.previewDocument(html);
    ElMessage.success('打印预览已打开');
  } catch (error) {
    if (!isCurrent()) return;
    logger.error('打印失败:', error);
    ElMessage.error('打印失败');
  }
};

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(invoiceList, invoiceTableRef)
const batchActions = createFinanceBatchActions('arInvoices', financeApi)
</script>

<style scoped>
.invoices-container {
  padding: 0;
}

.statistics-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  border-radius: 4px;
  transition: all 0.3s;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  color: var(--color-primary);
  line-height: 1.2;
}

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary);
  margin-top: 4px;
}

.voucher-stat-amount {
  font-size: clamp(18px, 2vw, 24px);
  overflow-wrap: anywhere;
}

/* 序时簿工具栏与样式（对标 Entries.vue） */
.invoices-container .journal-toolbar,
.journal-heading,
.journal-actions,
.journal-selection,
.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.invoices-container .journal-toolbar {
  justify-content: space-between;
  margin-bottom: 10px;
}

.journal-heading strong {
  font-size: 15px;
  color: var(--color-text-primary);
}

.journal-hint,
.journal-selection,
.journal-pagination-note {
  font-size: 12px;
  color: var(--color-text-secondary);
}

.journal-actions {
  gap: 6px;
}

.journal-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.journal-selection {
  min-height: 24px;
  margin-bottom: 6px;
}

.journal-count,
.journal-pagination-note {
  margin-left: auto;
}

.invoices-container :deep(.journal-table.el-table) {
  border-radius: 0;
  font-variant-numeric: tabular-nums;
  --erp-table-fixed-current-bg: var(--color-primary);
}

.invoices-container :deep(.journal-table .el-table__header th.el-table__cell) {
  padding: 4px 0 !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  color: var(--color-text-primary) !important;
}

.invoices-container :deep(.journal-table .el-table__body td.el-table__cell) {
  padding: 2px 0 !important;
  font-size: 12px !important;
  color: var(--color-primary-text, var(--color-primary)) !important;
  transition: none !important;
}

.invoices-container :deep(.journal-table .cell) {
  padding: 0 6px;
  line-height: 24px;
}

.invoices-container :deep(.journal-table .el-table__row) {
  cursor: pointer;
}

.invoices-container :deep(.journal-table .el-table__body tr.current-row > td.el-table__cell) {
  background: var(--color-primary) !important;
  color: var(--color-on-primary) !important;
}

.journal-totals {
  padding: 10px 0;
  font-size: 12px;
  border-bottom: 1px solid var(--color-border-light);
}

.journal-totals strong {
  margin-left: 6px;
  font-variant-numeric: tabular-nums;
}

.table-container {
  width: 100%;
}

:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

:deep(.el-table .cell) {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
