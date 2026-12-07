<!--
/**
 * Invoices.vue
 * @description 采购应付发票管理（对标 Entries.vue 序时簿风格，移除操作列，操作内置于单据内部）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page invoices-container">
    <SettlementRecoveryDialog
      v-if="settlementRecoveryEverOpened"
      v-model="settlementRecoveryVisible"
      kind="payment"
      :request="settlementRequest"
      @resolved="loadInvoices"
    />
    <PageHeader
      title="应付发票"
      subtitle="管理采购发票、供应商付款与总账记账凭证穿透"
    >
      <template #actions>
        <el-button
          v-permission="['finance:ap:view', 'finance:reports:view']"
          plain
          @click="statementDialogVisible = true"
        >
          供应商对账单
        </el-button>
        <el-button
          type="info"
          plain
          :icon="Plus"
          @click="showAddDialog"
          v-permission="'finance:ap:create'"
        >
          期初/例外录入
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
          <el-input v-model="searchForm.invoiceNumber" placeholder="系统编号" clearable></el-input>
        </el-form-item>
        <el-form-item label="供应商发票号">
          <el-input
            v-model="searchForm.supplierInvoiceNumber"
            placeholder="供应商发票号"
            clearable
          ></el-input>
        </el-form-item>
        <el-form-item label="供应商">
          <el-input
            v-model="searchForm.supplierName"
            placeholder="输入供应商名称"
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
            <el-option label="部分付款" value="部分付款"></el-option>
            <el-option label="已付款" value="已付款"></el-option>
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
        <div class="stat-label">待付/部分付款</div>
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
          <strong>采购发票序时簿</strong>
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
              :loading="saveInvoiceLoading"
              @click="handleEdit(selectedInvoice)"
              v-permission="'finance:ap:update'"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedInvoice && selectedInvoice.status === '草稿'"
              size="small"
              type="success"
              :disabled="statusChanging"
              @click="handleStatusChange(selectedInvoice, '已确认')"
              v-permission="'finance:ap:approve'"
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
              v-permission="'finance:ap:approve'"
            >
              取消
            </el-button>
            <el-button
              v-if="
                selectedInvoice &&
                ['已确认', '部分付款', '已逾期'].includes(selectedInvoice.status) &&
                (selectedInvoice.balanceAmount ?? 0) > 0
              "
              size="small"
              type="success"
              @click="handleRecordPayment(selectedInvoice)"
              v-permission="'finance:ap:pay'"
            >
              付款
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
            :loading="loading || statusChanging || saveInvoiceLoading || savePaymentLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || statusChanging || saveInvoiceLoading || savePaymentLoading) || busy" @click="loadInvoices">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedInvoice">
            <span>已选发票：<strong>{{ selectedInvoice.invoiceNumber }}</strong></span>
            <span>{{ selectedInvoice.supplierName }}</span>
            <el-tag :type="getStatusType(selectedInvoice)" size="small">
              {{ getStatusText(selectedInvoice) }}
            </el-tag>
            <span v-if="selectedInvoice.voucherDisplayNumber || selectedInvoice.voucherNumber" class="journal-hint">
              关联凭证：{{ selectedInvoice.voucherDisplayNumber || selectedInvoice.voucherNumber }}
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
          <el-table-column prop="invoiceNumber" label="系统编号" width="160" show-overflow-tooltip>
            <template #default="{ row }">
              <el-link
                v-if="row.relatedOrderId || row.relatedOrderNo"
                type="primary"
                underline="never"
                @click.stop="openRelatedPurchaseOrderDialog(row)"
                :title="
                  row.relatedOrderNo ? `查看采购订单 ${row.relatedOrderNo}` : '查看关联采购订单'
                "
              >
                {{ row.invoiceNumber }}
              </el-link>
              <span v-else>{{ row.invoiceNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column
            prop="supplierInvoiceNumber"
            label="供应商发票号"
            width="180"
            show-overflow-tooltip
          ></el-table-column>
          <el-table-column prop="supplierName" label="供应商" min-width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="invoiceDate" label="开票日期" width="110" align="center"></el-table-column>
          <el-table-column prop="dueDate" label="到期日期" width="110" align="center"></el-table-column>
          <el-table-column prop="totalAmount" label="价税合计" width="120" align="right" header-align="right">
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
          <el-table-column prop="paidAmount" label="已付金额" width="120" align="right" header-align="right">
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
                v-if="row.voucherId"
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
        <span>已付金额 <strong>{{ formatCurrency(pageTotals.paidAmount) }}</strong></span>
        <span>剩余应付 <strong>{{ formatCurrency(pageTotals.balanceAmount) }}</strong></span>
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

    <InvoiceFormDialog
      v-if="dialogEverOpened"
      ref="invoiceFormRef"
      v-model="dialogVisible"
      :title="dialogTitle"
      :form="invoiceForm"
      :suppliers="supplierOptions"
      :materials="materialOptions"
      :supplier-loading="loadingSuppliers"
      :material-loading="loadingMaterials"
      :saving="saveInvoiceLoading"
      @save="saveInvoice"
      @supplier-search="loadSupplierOptions"
      @material-search="loadMaterialOptions"
      @date-change="handlePaymentTermsChange(paymentTerms)"
    />

    <!-- 记录付款对话框 -->
    <AppDialog
      :show-close="!savePaymentLoading"
      :close-on-press-escape="!savePaymentLoading"
      :close-on-click-modal="!savePaymentLoading"
      v-model="paymentDialogVisible"
      title="记录付款"
      mode="form"
      width="600px"
    >
      <el-form
        :disabled="savePaymentLoading"
        :model="paymentForm"
        :rules="paymentRules"
        ref="paymentFormRef"
        label-width="100px"
      >
        <el-form-item label="发票编号">
          <el-input v-model="paymentForm.invoiceNumber" disabled></el-input>
        </el-form-item>
        <el-form-item label="供应商名称">
          <el-input v-model="paymentForm.supplierName" disabled></el-input>
        </el-form-item>
        <el-form-item label="发票金额">
          <el-input v-model="paymentForm.invoiceAmount" disabled></el-input>
        </el-form-item>
        <el-form-item label="已付金额">
          <el-input v-model="paymentForm.paidAmount" disabled></el-input>
        </el-form-item>
        <el-form-item label="剩余金额">
          <el-input v-model="paymentForm.balance" disabled></el-input>
        </el-form-item>
        <el-form-item label="付款日期" prop="paymentDate">
          <el-date-picker
            v-model="paymentForm.paymentDate"
            type="date"
            placeholder="选择付款日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="付款金额" prop="amount">
          <el-input-number
            v-model="paymentForm.amount"
            :precision="2"
            :min="0"
            :max="paymentForm.balanceValue"
            class="w-full"
          ></el-input-number>
        </el-form-item>
        <SettlementCurrencyInfo v-model:exchange-rate="paymentForm.exchangeRate" :form="paymentForm" :retry-notice="settlementRetryNotice" />
        <PaymentApprovalField
          v-if="paymentDialogEverOpened"
          v-model="paymentForm.approvalId"
          :invoice-id="paymentForm.invoiceId"
          :amount="paymentForm.amount"
          :currency-code="paymentForm.currencyCode"
          :exchange-rate="paymentForm.exchangeRate"
          :active="paymentDialogVisible"
          :disabled="savePaymentLoading"
        />
        <el-form-item label="付款方式" prop="paymentMethod">
          <el-select
            v-model="paymentForm.paymentMethod"
            placeholder="请选择付款方式"
            class="w-full"
          >
            <el-option v-if="settlementCurrency(paymentForm) === 'CNY'" label="现金" value="cash"></el-option>
            <el-option label="银行转账" value="bank_transfer"></el-option>
            <el-option label="支票" value="check"></el-option>
            <el-option label="信用卡" value="credit_card"></el-option>
            <el-option v-if="settlementCurrency(paymentForm) === 'CNY'" label="其他" value="other"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item
          label="银行账户"
          prop="bankAccountId"
          v-if="['bank_transfer', 'credit_card', 'check'].includes(paymentForm.paymentMethod)"
        >
          <el-select
            v-model="paymentForm.bankAccountId"
            placeholder="请选择银行账户"
            class="w-full"
            filterable
            :loading="bankAccountsLoading"
          >
            <el-option
              v-for="account in matchingSettlementBanks(bankAccounts, paymentForm)"
              :key="account.id"
              :label="`${account.bankName} - ${account.accountName} · ${settlementCurrency(account)}`"
              :value="account.id"
            >
              <div class="flex-between">
                <span>{{ account.bankName }} - {{ account.accountName }}</span>
                <span class="text-muted text-md">{{ formatSettlementAmount(account.balance, account) }}</span>
              </div>
            </el-option>
          </el-select>
          <BankAccountFeedback
            :loading="bankAccountsLoading"
            :error="bankAccountsError"
            :accounts="bankAccounts"
            :currency="paymentForm"
            @retry="loadBankAccounts"
          />
        </el-form-item>
        <el-form-item label="备注" prop="notes">
          <el-input
            v-model="paymentForm.notes"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="savePaymentLoading" @click="paymentDialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:ap:pay'"
            type="primary"
            @click="savePayment"
            :loading="savePaymentLoading"
          >
            确认
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 发票明细查看对话框（操作移入单据内部） -->
    <InvoiceDetailDialog
      v-if="detailDialogEverOpened"
      v-model="detailsDialogVisible"
      :invoice="invoiceDetail"
      :detail-navigation="invoiceDetailNavigation"
      :current-index="currentInvoiceIndex"
      :invoice-total="invoiceList.length"
      :loading="detailsLoading"
      :history-loading="historyLoading"
      :history-error="historyError"
      :status-changing="statusChanging"
      :save-invoice-loading="saveInvoiceLoading"
      :get-status-type="getStatusType"
      :get-status-text="getStatusText"
      @edit="handleEditFromDialog"
      @confirm="handleConfirmFromDialog"
      @cancel="handleCancelFromDialog"
      @payment="handlePaymentFromDialog"
      @open-voucher="openVoucherDetail"
      @open-order="openRelatedPurchaseOrderDialog"
      @print="printInvoiceDetail"
      @changed="handleChangedFromDialog"
      @retry-history="loadInvoiceHistory"
    />

    <!-- 穿透查看记账凭证弹窗（对标 A3 财务数据链） -->
    <VoucherDetailModal
      v-if="voucherModalEverOpened"
      v-model="voucherModalVisible"
      :voucher-id="selectedVoucherId"
    />

    <!-- 关联采购订单预览 -->
    <RelatedOrderDialog
      v-if="relatedOrderEverOpened"
      v-model="relatedOrderDialogVisible"
      kind="purchase"
      :loading="relatedOrderLoading"
      :invoice-number="relatedOrderContext.invoiceNumber"
      :partner-name="relatedOrderContext.supplierName"
      :related-order-id="relatedOrderContext.relatedOrderId"
      :related-order-no="relatedOrderContext.relatedOrderNo"
      :order="relatedOrderDetail"
      @jump="jumpToRelatedPurchaseOrder"
    />
    <PartnerStatementDialog v-model="statementDialogVisible" kind="ap" />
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

import BankAccountFeedback from '../components/BankAccountFeedback.vue';
const VoucherDetailModal = defineAsyncComponent(() => import('../gl/entries/VoucherDetailModal.vue'));
import { loadSettlementBankAccounts } from '../components/loadSettlementBankAccounts';
import SettlementCurrencyInfo from '../components/SettlementCurrencyInfo.vue';
const PaymentApprovalField = defineAsyncComponent(() => import('../components/PaymentApprovalField.vue'));
import { formatSettlementAmount, matchingSettlementBanks, settlementCurrency, settlementCurrencyFields, settlementValidationError, toBaseCnyAmount } from '../components/settlementCurrency';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants';
import { parsePaginatedData, parseListData, parseResponseData } from '@/utils/responseParser';
import { searchSupplierOptions, searchMaterialPageOptions } from '@/utils/optionLoaders';
import { formatCurrency, formatLocalDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onBeforeUnmount, onActivated, onDeactivated, nextTick, watch, defineAsyncComponent } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, View, Refresh } from '@element-plus/icons-vue';
const statementDialogVisible = ref(false);
import { purchaseApi } from '@/api';
import { financeApi } from '@/api/finance';
import { useFinanceStore } from '@/stores/finance';
import { storeToRefs } from 'pinia';
import printService from '@/services/printService';
const RelatedOrderDialog = defineAsyncComponent(() => import('../components/RelatedOrderDialog.vue'));
import { useSettlementRequest } from '../components/useSettlementRequest';
import SettlementRecoveryDialog from '../components/SettlementRecoveryDialog.vue';
import { getApiErrorMessage } from '@/utils/errorHandler';
import InvoiceFormDialog from './components/InvoiceFormDialog.vue';
import InvoiceDetailDialog from './components/InvoiceDetailDialog.vue';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

const router = useRouter();
const route = useRoute();
const financeStore = useFinanceStore();

const relatedOrderDialogVisible = ref(false);
const relatedOrderLoading = ref(false);
const relatedOrderDetail = ref(null);
let relatedOrderLoadedForSession = false;
const relatedOrderContext = reactive({
  invoiceNumber: '',
  supplierName: '',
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

/** 点击发票编号 → 弹窗展示关联采购订单 */
const openRelatedPurchaseOrderDialog = async (row) => {
  if (!row?.relatedOrderId && !row?.relatedOrderNo) {
    ElMessage.warning('该发票未关联采购订单');
    return;
  }
  const isCurrent = relatedOrderRequests.start('order');
  const context = {
    invoiceNumber: row.invoiceNumber || '', supplierName: row.supplierName || '',
    relatedOrderId: row.relatedOrderId || null, relatedOrderNo: row.relatedOrderNo || '',
  };
  relatedOrderDialogVisible.value = true;
  relatedOrderLoading.value = true;
  try {
    let orderId = row.relatedOrderId;
    if (!orderId && row.relatedOrderNo) {
      const listRes = await purchaseApi.getOrders({
        keyword: row.relatedOrderNo,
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
      ElMessage.warning('未找到对应采购订单详情');
      if (!relatedOrderLoadedForSession) relatedOrderDialogVisible.value = false;
      return;
    }
    const res = await purchaseApi.getOrder(orderId);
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
    console.error('加载关联采购订单失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载采购订单失败'));
    if (!relatedOrderLoadedForSession) relatedOrderDialogVisible.value = false;
  } finally {
    if (isCurrent()) relatedOrderLoading.value = false;
  }
};

/** 对话框底部：跳转采购订单列表并筛选 */
const jumpToRelatedPurchaseOrder = () => {
  if (!relatedOrderContext.relatedOrderId && !relatedOrderContext.relatedOrderNo) {
    ElMessage.warning('无关联采购订单可跳转');
    return;
  }
  relatedOrderDialogVisible.value = false;
  router.push({
    path: '/purchase/orders',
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

const { defaultVATRate, defaultPaymentTermDays } = storeToRefs(financeStore);
// 高级搜索展开状态
const showAdvancedSearch = ref(false);
// 数据加载状态
const loading = ref(false);
const savePaymentLoading = ref(false);
const settlementRequest = useSettlementRequest('payment');
const settlementRecoveryVisible = ref(false);
const { retryNotice: settlementRetryNotice } = settlementRequest;
const saveInvoiceLoading = ref(false);
const statusChanging = ref(false);
const detailsLoading = ref(false);
const historyLoading = ref(false);
const historyError = ref('');
const bankAccountsLoading = ref(false);
const bankAccountsError = ref('');

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize());
const currentPage = ref(1);
const loadingMaterials = ref(false);
const loadingSuppliers = ref(false);
let supplierSearchId = 0;
let currentSearchId = 0;
let listRequestId = 0;
let bankRequestId = 0;
let editRequestId = 0;
let detailRequestId = 0;
let historyRequestId = 0;
let disposed = false;
let sessionGeneration = 0;
let sessionOwner = window.__erpUserId;
const currentSession = () => {
  const generation = sessionGeneration;
  const owner = window.__erpUserId;
  return () => !disposed && generation === sessionGeneration && owner === window.__erpUserId;
};

// 表单相关
const dialogVisible = ref(false);
const dialogEverOpened = ref(false);
watch(dialogVisible, (visible) => { if (visible) dialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const dialogTitle = ref('期初/例外录入采购发票');
const invoiceFormRef = ref(null);
const paymentDialogVisible = ref(false);
const paymentDialogEverOpened = ref(false);
watch(paymentDialogVisible, (visible) => { if (visible) paymentDialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const paymentFormRef = ref(null);
const detailsDialogVisible = ref(false);
const detailDialogEverOpened = ref(false);
watch(detailsDialogVisible, (visible) => { if (visible) detailDialogEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const voucherModalVisible = ref(false);
const voucherModalEverOpened = ref(false);
watch(voucherModalVisible, (visible) => { if (visible) voucherModalEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const relatedOrderEverOpened = ref(false);
watch(relatedOrderDialogVisible, (visible) => { if (visible) relatedOrderEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const settlementRecoveryEverOpened = ref(false);
watch(settlementRecoveryVisible, (visible) => { if (visible) settlementRecoveryEverOpened.value = true; }, { immediate: true, flush: 'sync' });
const selectedVoucherId = ref(null);
const openVoucherDetail = (row) => {
  if (!row) return;
  selectedVoucherId.value = row.voucherId || null;
  voucherModalVisible.value = true;
};

// 数据列表
const invoiceList = ref([]);
const selectedInvoice = ref(null);
const invoiceTableRef = ref(null);
const supplierOptions = ref([]);
const materialOptions = ref([]);
const bankAccounts = ref([]);
const invoiceDetail = ref({});
const detailRequests = usePageRequestScope({
  onLeave: () => { detailsDialogVisible.value = false; },
});

// 详情上一条 / 下一条导航
const {
  currentIndex: currentInvoiceIndex,
  previousItem: previousInvoice,
  nextItem: nextInvoice,
  hasPrevious: hasPreviousInvoice,
  hasNext: hasNextInvoice,
  setCurrentItem: setCurrentInvoice,
} = useListDetailNavigation(invoiceList);

const handleViewPrevious = () => {
  if (!detailsLoading.value && !statusChanging.value && previousInvoice.value) {
    return handleViewDetails(previousInvoice.value);
  }
};

const handleViewNext = () => {
  if (!detailsLoading.value && !statusChanging.value && nextInvoice.value) {
    return handleViewDetails(nextInvoice.value);
  }
};

const invoiceDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousInvoice.value,
  hasNext: hasNextInvoice.value,
  loading: detailsLoading.value || statusChanging.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

// 统计卡片与动态合计栏
const invoiceStats = computed(() => {
  const list = invoiceList.value || [];
  const totalCountVal = total.value || list.length;
  const pending = list.filter((i) =>
    ['已确认', '部分付款', '已逾期'].includes(i.status) && Number(i.balanceAmount) > 0
  ).length;
  const draft = list.filter((i) => i.status === '草稿').length;
  const totalAmount = list.reduce((sum, i) => sum + toBaseCnyAmount(i.totalAmount, i), 0);
  return {
    total: totalCountVal,
    pending,
    draft,
    totalAmount: formatCurrency(totalAmount),
  };
});

const pageTotals = computed(() => {
  const list = invoiceList.value || [];
  return list.reduce(
    (acc, row) => ({
      totalAmount: acc.totalAmount + toBaseCnyAmount(row.totalAmount, row),
      excludingTax: acc.excludingTax + toBaseCnyAmount(row.amountExcludingTax, row),
      taxAmount: acc.taxAmount + toBaseCnyAmount(row.taxAmount, row),
      paidAmount: acc.paidAmount + toBaseCnyAmount(row.paidAmount, row),
      balanceAmount: acc.balanceAmount + toBaseCnyAmount(row.balanceAmount, row),
    }),
    { totalAmount: 0, excludingTax: 0, taxAmount: 0, paidAmount: 0, balanceAmount: 0 }
  );
});

// 行点击与双击
const handleRowClick = (row) => {
  selectedInvoice.value = row;
};

const handleRowDblClick = (row) => {
  selectedInvoice.value = row;
  handleViewDetails(row);
};

const handleCurrentChangeRow = (row) => {
  if (row) selectedInvoice.value = row;
};

// 搜索表单
const searchForm = reactive({
  invoiceNumber: '',
  supplierInvoiceNumber: '',
  supplierName: '',
  dateRange: [],
  status: '',
});

// 发票表单
const invoiceForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  id: null,
  invoiceNumber: '',
  supplierInvoiceNumber: '',
  supplierId: null,
  invoiceDate: formatLocalDate(new Date()),
  dueDate: '',
  items: [],
  notes: '',
  taxRate: defaultVATRate.value,
  status: '草稿',
});

// 付款期限
const paymentTerms = ref(defaultPaymentTermDays.value || 30);

// 付款表单
const paymentForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  invoiceId: null,
  invoiceNumber: '',
  supplierName: '',
  invoiceAmount: '',
  paidAmount: '',
  balance: '',
  balanceValue: 0,
  paymentDate: formatLocalDate(new Date()),
  amount: 0,
  approvalId: null,
  paymentMethod: 'bank_transfer',
  bankAccountId: null,
  notes: '',
});

const paymentRules = {
  paymentDate: [{ required: true, message: '请选择付款日期', trigger: 'change' }],
  amount: [
    {
      validator: (_rule, value, callback) => {
        const cents = Math.round(Number(value) * 100);
        callback(
          !Number.isFinite(cents) || cents <= 0
            ? new Error('付款金额必须大于0')
            : cents > Math.round(paymentForm.balanceValue * 100)
            ? new Error('付款金额不能超过剩余金额')
            : undefined
        );
      },
      trigger: 'blur',
    },
  ],
  paymentMethod: [{ required: true, message: '请选择付款方式', trigger: 'change' }],
  bankAccountId: [
    {
      required: true,
      message: '请选择银行账户',
      trigger: 'change',
      validator: (rule, value, callback) => {
        if (
          ['bank_transfer', 'credit_card', 'check'].includes(paymentForm.paymentMethod) &&
          !value
        ) {
          callback(new Error('请选择银行账户'));
        } else {
          callback();
        }
      },
    },
  ],
};

const getStatusType = (invoice) =>
  getCommonStatusColor(typeof invoice === 'object' ? invoice?.status : invoice) || 'info';

const getStatusText = (invoice) =>
  getCommonStatusText(typeof invoice === 'object' ? invoice?.status : invoice) ||
  invoice?.status ||
  '草稿';

const handlePaymentTermsChange = (days) => {
  if (invoiceForm.invoiceDate && days !== null) {
    const invoiceDate = new Date(invoiceForm.invoiceDate);
    const dueDate = new Date(invoiceDate);
    dueDate.setDate(dueDate.getDate() + days);
    invoiceForm.dueDate = formatLocalDate(dueDate);
  }
};

const addInvoiceItem = () => {
  invoiceForm.items.push({
    materialId: null,
    description: '',
    quantity: 1,
    unitPrice: 0,
    amount: 0,
  });
};

const showAddDialog = async () => {
  if (saveInvoiceLoading.value) return;
  editRequestId++;
  dialogTitle.value = '期初/例外录入采购发票';
  resetInvoiceForm();
  addInvoiceItem();
  dialogVisible.value = true;
  await nextTick();
  invoiceFormRef.value?.clearValidate();
};

const searchInvoices = () => {
  currentPage.value = 1;
  loadInvoices();
};

const resetSearch = () => {
  searchForm.invoiceNumber = '';
  searchForm.supplierInvoiceNumber = '';
  searchForm.supplierName = '';
  searchForm.dateRange = [];
  searchForm.status = '';
  currentPage.value = 1;
  loadInvoices();
};

const loadInvoices = async () => {
  const requestId = ++listRequestId;
  const inSession = currentSession();
  const isCurrent = () => inSession() && requestId === listRequestId;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      invoiceNumber: searchForm.invoiceNumber,
      supplierInvoiceNumber: searchForm.supplierInvoiceNumber,
      supplierName: searchForm.supplierName,
      status: searchForm.status,
    };

    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }

    const response = await financeApi.getAPInvoices(params);
    if (!isCurrent()) return;

    const parsed = parsePaginatedData(response);
    invoiceList.value = parsed.list;
    total.value = parsed.total;

    // 默认高亮并选中第一行
    if (invoiceList.value.length > 0) {
      if (!selectedInvoice.value || !invoiceList.value.some((i) => i.id === selectedInvoice.value.id)) {
        selectedInvoice.value = invoiceList.value[0];
        nextTick(() => {
          invoiceTableRef.value?.setCurrentRow?.(invoiceList.value[0]);
        });
      }
    } else {
      selectedInvoice.value = null;
    }
  } catch (error) {
    if (!isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '获取发票列表失败'));
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

const loadSupplierOptions = async (query = '') => {
  const searchId = ++supplierSearchId;
  const inSession = currentSession();
  loadingSuppliers.value = true;
  try {
    const options = await searchSupplierOptions(query);
    if (!inSession() || searchId !== supplierSearchId) return;
    const selected = supplierOptions.value.filter(
      (item) => Number(item.id) === Number(invoiceForm.supplierId)
    );
    supplierOptions.value = [
      ...new Map([...selected, ...options].map((item) => [Number(item.id), item])).values()
    ];
  } catch (error) {
    if (inSession() && searchId === supplierSearchId) {
      ElMessage.error(getApiErrorMessage(error, '加载供应商失败'));
    }
  } finally {
    if (inSession() && searchId === supplierSearchId) {
      loadingSuppliers.value = false;
    }
  }
};

const loadMaterialOptions = async (query = '') => {
  const searchId = ++currentSearchId;
  const inSession = currentSession();
  const isCurrent = () => inSession() && searchId === currentSearchId;
  loadingMaterials.value = true;
  try {
    const results = await searchMaterialPageOptions(query, { pageSize: 50 });
    if (isCurrent()) {
      const selectedIds = new Set(invoiceForm.items.map(item => Number(item.materialId)));
      const selected = materialOptions.value.filter(item => selectedIds.has(Number(item.id)));
      materialOptions.value = [...new Map([...results, ...selected].map(item => [Number(item.id), { ...item, id: Number(item.id) }])).values()];
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取物料数据失败:', error);
    ElMessage.error('加载物料选项失败，请重试搜索或重新打开录入窗口');
  } finally {
    if (isCurrent()) {
      loadingMaterials.value = false;
    }
  }
};

const loadBankAccounts = async () => {
  const requestId = ++bankRequestId;
  const inSession = currentSession();
  const isCurrent = () => inSession() && requestId === bankRequestId;
  bankAccountsError.value = '';
  bankAccountsLoading.value = true;
  try {
    const data = await loadSettlementBankAccounts(financeApi, isCurrent);
    if (!isCurrent()) return;
    bankAccounts.value = data.map(account => ({
      ...account,
      balance: Number(account.currentBalance ?? account.balance ?? 0)
    }));
  } catch (error) {
    if (!isCurrent()) return;
    bankAccounts.value = [];
    bankAccountsError.value = getApiErrorMessage(error, '银行账户加载失败，请重试');
  } finally {
    if (isCurrent()) bankAccountsLoading.value = false;
  }
};

const saveInvoice = async () => {
  if (saveInvoiceLoading.value || !invoiceFormRef.value) return;
  saveInvoiceLoading.value = true;
  try {
    if (!(await invoiceFormRef.value.validate().catch(() => false))) return;
    if (!invoiceForm.id && !invoiceForm.invoiceNumber) {
      const response = await financeApi.generateAPInvoiceNumber();
      invoiceForm.invoiceNumber = parseResponseData(response, null)?.invoiceNumber || '';
      if (!invoiceForm.invoiceNumber) throw new Error('生成发票编号失败');
    }
    const data = {
      ...invoiceForm,
      totalAmount: invoiceFormRef.value.calculateTotal(),
      items: invoiceForm.items.map((item) => ({
        id: item.id,
        materialId: item.materialId,
        description: item.description,
        quantity: Number(item.quantity),
        unitPrice: Number(item.unitPrice),
        amount: Math.round(Number(item.quantity) * Number(item.unitPrice) * 100) / 100,
      })),
    };
    if (invoiceForm.id) await financeApi.updateAPInvoice(invoiceForm.id, data);
    else await financeApi.createAPInvoice(data);
    ElMessage.success(invoiceForm.id ? '发票已更新' : '发票已创建');
    dialogVisible.value = false;
    await loadInvoices();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存发票失败'));
  } finally {
    saveInvoiceLoading.value = false;
  }
};

const handleStatusChange = async (row, status) => {
  if (statusChanging.value || batchBusy.value) return;
  statusChanging.value = true;
  const actionText = status === '已确认' ? '确认' : '取消';
  const isCancelConfirmed = status === '已取消' && ['已确认', '已逾期'].includes(row.status);
  const confirmMsg = isCancelConfirmed
    ? `确定取消已确认发票 ${row.invoiceNumber} 吗？将冲销关联会计凭证并释放来源单据，未付款发票才可取消。`
    : `确定要${actionText}发票 ${row.invoiceNumber} 吗？`;
  try {
    await ElMessageBox.confirm(confirmMsg, `${actionText}发票`, {
      type: status === '已确认' ? 'success' : 'warning',
    });
    await financeApi.updateAPInvoiceStatus(row.id, { status });
    ElMessage.success(
      isCancelConfirmed
        ? '发票已取消，关联凭证已冲销'
        : `发票已${status === '已确认' ? '确认' : '取消'}`
    );
    await loadInvoices();
    if (detailsDialogVisible.value && invoiceDetail.value?.id === row.id) {
      await handleViewDetails(row);
    }
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '状态更新失败'));
  } finally {
    statusChanging.value = false;
  }
};

const handleEdit = async (row) => {
  const requestId = ++editRequestId;
  const inSession = currentSession();
  const isCurrent = () => inSession() && requestId === editRequestId;
  dialogTitle.value = '编辑采购发票';

  try {
    const response = await financeApi.getAPInvoice(row.id);
    if (!isCurrent()) return;
    const invoice = response.data;

    resetInvoiceForm();

    Object.assign(invoiceForm, settlementCurrencyFields(invoice), { status: invoice.status });
    invoiceForm.id = invoice.id;
    invoiceForm.invoiceNumber = invoice.invoiceNumber;
    invoiceForm.supplierInvoiceNumber = invoice.supplierInvoiceNumber;
    invoiceForm.supplierId = invoice.supplierId != null ? parseInt(invoice.supplierId) : null;
    invoiceForm.invoiceDate = invoice.invoiceDate;
    invoiceForm.dueDate = invoice.dueDate;
    invoiceForm.notes = invoice.notes;
    invoiceForm.items = invoice.items || [];
    if (!supplierOptions.value.some((item) => Number(item.id) === invoiceForm.supplierId)) {
      supplierOptions.value.push({ id: invoiceForm.supplierId, name: invoice.supplierName });
    }
    for (const item of invoiceForm.items) {
      if (item.materialId) {
        const historical = {
          id: Number(item.materialId),
          name: item.materialName || item.description,
          code: item.materialCode,
          price: item.unitPrice,
          purchasePrice: item.unitPrice,
        };
        materialOptions.value = [
          ...materialOptions.value.filter((option) => Number(option.id) !== historical.id),
          historical,
        ];
      }
    }

    if (invoice.taxRate != null) {
      invoiceForm.taxRate = Number(invoice.taxRate);
    }

    dialogVisible.value = true;
  } catch (error) {
    if (!isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '获取发票详情失败'));
  }
};

const handleViewDetails = async (row) => {
  if (!row?.id) return;
  const requestId = ++detailRequestId;
  historyRequestId++;
  historyLoading.value = false;
  const inSession = currentSession();
  const inActivation = detailRequests.start('detail');
  const isCurrent = () => inSession() && inActivation() && requestId === detailRequestId;
  detailRequests.start('print');
  detailsLoading.value = true;
  detailsDialogVisible.value = true;
  try {
    const response = await financeApi.getAPInvoice(row.id);
    if (!isCurrent()) return;
    const invoice = response.data;
    let paymentRecords = [];
    let historyFailure = '';
    try {
      const history = await financeApi.getAPInvoicePayments(invoice.id);
      if (!isCurrent()) return;
      paymentRecords = parseListData(history, { enableLog: false });
    } catch (error) {
      if (!isCurrent()) return;
      historyFailure = getApiErrorMessage(error, '核销记录加载失败，请重试');
    }
    invoiceDetail.value = { ...invoice, paymentRecords };
    historyError.value = historyFailure;
    setCurrentInvoice(invoice);
    selectedInvoice.value = invoice;
    detailsDialogVisible.value = true;
  } catch {
    if (!isCurrent()) return;
    ElMessage.error('获取发票详情失败');
  } finally {
    if (isCurrent()) detailsLoading.value = false;
  }
};

const loadInvoiceHistory = async () => {
  const invoiceId = invoiceDetail.value.id;
  if (!invoiceId) return;
  const requestId = ++historyRequestId;
  const inSession = currentSession();
  const inActivation = detailRequests.start('history');
  const isCurrent = () => inSession() && inActivation() && requestId === historyRequestId;
  historyLoading.value = true;
  historyError.value = '';
  try {
    const response = await financeApi.getAPInvoicePayments(invoiceId);
    if (!isCurrent()) return;
    invoiceDetail.value.paymentRecords = parseListData(response, { enableLog: false });
  } catch (error) {
    if (!isCurrent()) return;
    historyError.value = getApiErrorMessage(error, '核销记录加载失败，请重试');
  } finally {
    if (isCurrent()) historyLoading.value = false;
  }
};

const printInvoiceDetail = async () => {
  if (detailsLoading.value || !invoiceDetail.value.id) return;
  const isCurrent = detailRequests.start('print');
  try {
    const sourceItems = invoiceDetail.value.items || [];
    const netAmount = sourceItems.reduce((sum, item) => sum + Number(item.amount || 0), 0);
    const totalTaxCents = Math.round(Number(invoiceDetail.value.taxAmount || 0) * 100);
    let assignedTaxCents = 0;
    const items = sourceItems.map((item, index) => {
      const lineTaxCents =
        index === sourceItems.length - 1
          ? totalTaxCents - assignedTaxCents
          : netAmount
          ? Math.round((totalTaxCents * Number(item.amount || 0)) / netAmount)
          : 0;
      assignedTaxCents += lineTaxCents;
      return {
        index: index + 1,
        material_code: item.materialCode || '',
        material_name: item.materialName || item.description || '',
        specification: item.specification || item.specs || '',
        quantity: item.quantity?.toString() || '0',
        unit_price: formatCurrency(item.unitPrice),
        tax_amount: formatCurrency(lineTaxCents / 100),
        amount: formatCurrency(item.amount),
      };
    });
    const visibleAmounts = (invoiceDetail.value.items || []).every(
      (item) => item.amount !== null && item.amount !== undefined && item.amount !== ''
    );
    const subtotal = visibleAmounts
      ? (invoiceDetail.value.items || []).reduce((sum, item) => sum + Number(item.amount || 0), 0)
      : null;
    const taxAmount = invoiceDetail.value.taxAmount;

    const html = await printService.generateByDefaultTemplate('finance', 'ap_invoice', {
      invoice_number: invoiceDetail.value.invoiceNumber || '-',
      order_no: invoiceDetail.value.orderNumber || invoiceDetail.value.relatedOrderNo || '',
      supplier_name: invoiceDetail.value.supplierName || '-',
      invoice_date: invoiceDetail.value.invoiceDate || '-',
      due_date: invoiceDetail.value.dueDate || '-',
      tax_rate: financeStore.formatTaxRate(Number(invoiceDetail.value.taxRate || 0)),
      status: getStatusText(invoiceDetail.value),
      subtotal: formatCurrency(invoiceDetail.value.subtotal ?? subtotal),
      tax_amount: formatCurrency(taxAmount),
      total_amount: formatCurrency(invoiceDetail.value.totalAmount),
      paid_amount: formatCurrency(invoiceDetail.value.paidAmount),
      balance_amount: formatCurrency(invoiceDetail.value.balanceAmount),
      notes: invoiceDetail.value.notes || '无',
      print_time: new Date().toLocaleString(),
      items,
    });

    if (!isCurrent()) return;
    printService.previewDocument(html);
  } catch (error) {
    if (!isCurrent()) return;
    console.error('打印失败:', error);
    ElMessage.error('打印失败');
  }
};

const handleRecordPayment = (row) => {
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
  paymentForm.supplierName = row.supplierName;
  paymentForm.invoiceAmount = formatSettlementAmount(row.totalAmount, row);
  paymentForm.paidAmount = formatSettlementAmount(row.paidAmount, row);
  paymentForm.balance = formatSettlementAmount(balance, paymentForm);
  paymentForm.balanceValue = balance;
  paymentForm.amount = balance;
  paymentForm.approvalId = null;
  paymentForm.paymentMethod = 'bank_transfer';
  paymentForm.bankAccountId = null;
  paymentForm.paymentDate = formatLocalDate(new Date());
  paymentForm.notes = '';

  paymentDialogVisible.value = true;
};

const savePayment = async () => {
  if (!paymentFormRef.value || savePaymentLoading.value) return;

  if (
    ['bank_transfer', 'credit_card', 'check'].includes(paymentForm.paymentMethod) &&
    !paymentForm.bankAccountId
  ) {
    ElMessage.warning('请选择银行账户');
    return;
  }

  const settlementError = settlementValidationError(paymentForm, bankAccounts.value);
  if (settlementError) {
    ElMessage.warning(settlementError);
    return;
  }
  savePaymentLoading.value = true;
  try {
    if (!(await paymentFormRef.value.validate().catch(() => false))) return;
    const data = {
      invoiceId: paymentForm.invoiceId,
      paymentDate: paymentForm.paymentDate,
      amount: paymentForm.amount,
      currencyCode: paymentForm.currencyCode,
      exchangeRate: paymentForm.exchangeRate,
      paymentMethod: paymentForm.paymentMethod,
      bankAccountId: paymentForm.bankAccountId,
      notes: paymentForm.notes,
      ...(paymentForm.approvalId ? { approvalId: paymentForm.approvalId } : {}),
    };

    const response = await settlementRequest.submit(
      data,
      financeApi.createPayment,
      paymentForm,
      bankAccounts.value
    );
    ElMessage.success('付款记录已保存');

    if (response.data?.details) {
      ElMessage({
        message: `付款单号: ${response.data.details.paymentNumber}, 金额: ${formatSettlementAmount(
          response.data.details.amount,
          paymentForm
        )}`,
        type: 'success',
        duration: 3000,
      });
    }

    paymentDialogVisible.value = false;
    loadInvoices();
    if (detailsDialogVisible.value && invoiceDetail.value?.id) {
      handleViewDetails({ id: invoiceDetail.value.id });
    }
  } catch (error) {
    ElMessage.error(`保存付款记录失败: ${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    savePaymentLoading.value = false;
  }
};

// 单据内部操作转发
const handleEditFromDialog = (invoice) => {
  detailsDialogVisible.value = false;
  handleEdit(invoice);
};

const handleConfirmFromDialog = async (invoice) => {
  await handleStatusChange(invoice, '已确认');
};

const handleCancelFromDialog = async (invoice) => {
  await handleStatusChange(invoice, '已取消');
};

const handlePaymentFromDialog = (invoice) => {
  handleRecordPayment(invoice);
};

const handleChangedFromDialog = async () => {
  await loadInvoices();
  if (invoiceDetail.value?.id) {
    await handleViewDetails(invoiceDetail.value);
  }
};

const resetInvoiceForm = () => {
  invoiceForm.id = null;
  invoiceForm.currencyCode = 'CNY';
  invoiceForm.exchangeRate = 1;
  invoiceForm.invoiceNumber = '';
  invoiceForm.supplierInvoiceNumber = '';
  invoiceForm.supplierId = null;
  invoiceForm.invoiceDate = formatLocalDate(new Date());
  invoiceForm.dueDate = '';
  invoiceForm.items = [];
  invoiceForm.notes = '';
  invoiceForm.taxRate = defaultVATRate.value;
  invoiceForm.status = '草稿';
  paymentTerms.value = defaultPaymentTermDays.value || 30;
  handlePaymentTermsChange(paymentTerms.value);
  if (invoiceFormRef.value) {
    invoiceFormRef.value.clearValidate();
  }
};

const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadInvoices();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadInvoices();
};

watch(
  dialogVisible,
  (visible) => {
    supplierSearchId++;
    currentSearchId++;
    loadingSuppliers.value = false;
    loadingMaterials.value = false;
    if (visible) {
      loadSupplierOptions();
      loadMaterialOptions();
    } else {
      editRequestId++;
      supplierOptions.value = [];
      materialOptions.value = [];
    }
  },
  { flush: 'sync' }
);

watch(
  paymentDialogVisible,
  (visible) => {
    bankRequestId++;
    bankAccounts.value = [];
    bankAccountsLoading.value = false;
    if (visible) loadBankAccounts();
  },
  { flush: 'sync' }
);

watch(
  detailsDialogVisible,
  (visible) => {
    if (!visible) {
      detailRequestId++;
      historyRequestId++;
      detailRequests.start('detail');
      detailRequests.start('history');
      detailRequests.start('print');
      detailsLoading.value = false;
      historyLoading.value = false;
    }
  },
  { flush: 'sync' }
);

const handleSessionChange = () => {
  if (sessionOwner === window.__erpUserId) return;
  sessionOwner = window.__erpUserId;
  sessionGeneration++;
  listRequestId++;
  editRequestId++;
  detailRequestId++;
  supplierSearchId++;
  currentSearchId++;
  bankRequestId++;
  invoiceList.value = [];
  total.value = 0;
  supplierOptions.value = [];
  materialOptions.value = [];
  bankAccounts.value = [];
  dialogVisible.value = false;
  paymentDialogVisible.value = false;
  detailsDialogVisible.value = false;
  loading.value = false;
  detailsLoading.value = false;
  loadingSuppliers.value = false;
  loadingMaterials.value = false;
  bankAccountsLoading.value = false;
};

let isPageActive = false;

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

let activatedOnce = false;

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
  window.addEventListener('erp:session-changed', handleSessionChange);
  loadInvoices();
  financeStore.loadSettings();
  openRouteInvoice();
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
  disposed = true;
  window.removeEventListener('erp:session-changed', handleSessionChange);
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(invoiceList, invoiceTableRef)
const batchActions = createFinanceBatchActions('apInvoices', financeApi)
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
