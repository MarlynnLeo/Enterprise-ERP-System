<!--
/**
 * Receipts.vue
 * @description 客户收款单管理（对标 Entries.vue 序时簿风格，移除操作列，操作内置于单据内部）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page receipts-container">
    <SettlementRecoveryDialog
      v-model="settlementRecoveryVisible"
      kind="receipt"
      :request="settlementRequest"
      @resolved="loadReceipts"
    />
    <PageHeader title="收款管理" subtitle="从应收发票发起收款，手工录入仅用于例外收款">
      <template #actions>
        <el-button
          v-permission="['finance:ar:view', 'finance:ar:receive', 'finance:ar:approve']"
          type="primary"
          plain
          @click="advanceDialogVisible = true"
        >
          预收款管理
        </el-button>
        <el-button
          v-permission="'finance:ar:receive'"
          type="info"
          plain
          :icon="Plus"
          @click="showAddDialog"
        >
          例外收款录入
        </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchReceipts"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="收款编号">
          <el-input v-model="searchForm.receiptNumber" placeholder="输入收款编号" clearable></el-input>
        </el-form-item>
        <el-form-item label="客户名称">
          <el-input v-model="searchForm.customerName" placeholder="输入客户名称" clearable></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="收款日期">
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
        <el-form-item label="收款方式">
          <el-select v-model="searchForm.paymentMethod" placeholder="选择收款方式" clearable>
            <el-option label="现金" value="cash"></el-option>
            <el-option label="银行转账" value="bank_transfer"></el-option>
            <el-option label="支票" value="check"></el-option>
            <el-option label="信用卡" value="credit_card"></el-option>
            <el-option label="其他" value="other"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="正常" value="normal"></el-option>
            <el-option label="已作废" value="void"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 过滤提示条 - 当通过发票跳转时显示 -->
    <el-alert
      v-if="isFilteredByInvoice"
      :title="`当前只显示发票 ${currentInvoiceFilter} 的收款记录`"
      type="info"
      show-icon
      :closable="false"
      class="mb-20"
    >
      <template #default>
        <el-button type="primary" size="small" @click="clearInvoiceFilter" class="ml-sm">
          查看全部收款记录
        </el-button>
      </template>
    </el-alert>

    <!-- 统计信息（对标 Entries.vue statistics-row 风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : receiptStats.total }}</div>
        <div class="stat-label">收款总笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : receiptStats.normal }}</div>
        <div class="stat-label">正常有效笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : receiptStats.voided }}</div>
        <div class="stat-label">已作废笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value voucher-stat-amount">{{ loading ? '—' : receiptStats.totalAmount }}</div>
        <div class="stat-label" title="本页收款金额累计">收款金额累计（CNY）</div>
      </el-card>
    </div>

    <!-- 表格区域（对标 Entries.vue journal-card 风格，无操作列） -->
    <el-card class="data-card journal-card">
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>客户收款序时簿</strong>
          <TableInteractionHelp content="单击选中单据，双击查看单据并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              size="small"
              :icon="View"
              :disabled="!selectedReceipt || loading"
              @click="handleViewDetail(selectedReceipt)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedReceipt && selectedReceipt.status === 'normal'"
              v-permission="'finance:ar:receive'"
              size="small"
              type="warning"
              @click="handleVoid(selectedReceipt)"
            >
              作废
            </el-button>
            <el-button
              v-if="selectedReceipt && selectedReceipt.status === 'normal' && settlementCurrency(selectedReceipt) === 'CNY'"
              v-permission="'finance:ar:view'"
              size="small"
              type="success"
              :icon="Printer"
              @click="handlePrint(selectedReceipt)"
            >
              打印
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadReceipts"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadReceipts"
            :loading="loading || saveLoading || voidLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || voidLoading) || busy" @click="loadReceipts">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedReceipt">
            <span>已选收款：<strong>{{ selectedReceipt.receiptNumber }}</strong></span>
            <span>{{ selectedReceipt.customerName }}</span>
            <el-tag :type="getStatusType(selectedReceipt.status)" size="small">
              {{ getStatusText(selectedReceipt.status) }}
            </el-tag>
            <span v-if="selectedReceipt.invoiceNumber" class="journal-hint">
              对应发票：{{ selectedReceipt.invoiceNumber }}
            </span>
          </template>
          <span class="journal-count">本页 {{ receiptList.length }} 条收款记录</span>
        </div>
      </div>

      <div class="table-container">
        <el-table
          ref="receiptTableRef"
          :data="receiptList"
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
            <EmptyState description="暂无收款记录数据" />
          </template>
          <el-table-column prop="receiptNumber" label="收款编号" width="200">
            <template #default="{ row }">
              <span class="cursor-pointer" @click="handleViewDetail(row)">{{ row.receiptNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="customerName" label="客户名称" min-width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="receiptDate" label="收款日期" width="110" align="center"></el-table-column>
          <el-table-column prop="invoiceNumber" label="对应发票" width="180">
            <template #default="scope">
              <el-link v-if="scope.row.invoiceNumber" type="primary" underline="never" @click.stop="jumpToInvoice(scope.row)">
                {{ scope.row.invoiceNumber }}
              </el-link>
              <span v-else class="text-gray-300">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="totalAmount" label="收款金额" width="130" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.totalAmount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column label="本位金额 (CNY)" width="160" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.baseAmount ?? (settlementCurrency(scope.row) === 'CNY' ? (scope.row.totalAmount ?? scope.row.amount) : null)) }}
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" size="small">
                {{ getStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="paymentMethod" label="收款方式" width="110" align="center">
            <template #default="scope">
              {{ getPaymentMethodText(scope.row.paymentMethod) }}
            </template>
          </el-table-column>
          <el-table-column prop="notes" label="备注" min-width="140" show-overflow-tooltip></el-table-column>

        </el-table>
      </div>

      <div class="journal-totals">
        <span>本页合计（CNY）</span>
        <span>收款原币 <strong>{{ pageTotals.currencySummary }}</strong></span>
        <span>本位币合计 <strong>{{ formatCurrency(pageTotals.baseAmount) }}</strong></span>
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
    <AppDialog
      v-model="dialogVisible"
      :show-close="!saveLoading"
      :close-on-press-escape="!saveLoading"
      :close-on-click-modal="!saveLoading"
      :title="dialogTitle"
      mode="form"
      width="600px"
    >
      <el-form
        :model="receiptForm"
        :rules="receiptRules"
        ref="receiptFormRef"
        :disabled="saveLoading"
        label-width="100px"
      >
        <el-form-item label="收款编号" prop="receiptNumber">
          <el-input v-model="receiptForm.receiptNumber" placeholder="请输入收款编号"></el-input>
        </el-form-item>
        <el-form-item label="关联发票" prop="invoiceId">
          <el-select
            v-model="receiptForm.invoiceId"
            placeholder="请选择关联发票"
            filterable
            class="w-full"
            @change="handleInvoiceChange"
          >
            <el-option
              v-for="invoice in invoiceOptions"
              :key="invoice.id"
              :label="`${invoice.invoiceNumber} - ${invoice.customerName} - ${formatSettlementAmount(invoice.balance, invoice)}`"
              :value="invoice.id"
            >
              <div class="flex-between">
                <span>{{ invoice.invoiceNumber }} - {{ invoice.customerName }}</span>
                <span class="text-muted text-md">{{ formatSettlementAmount(invoice.balance, invoice) }}</span>
              </div>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="客户名称">
          <el-input v-model="receiptForm.customerName" disabled></el-input>
        </el-form-item>
        <el-form-item label="发票金额">
          <el-input v-model="receiptForm.invoiceAmount" disabled></el-input>
        </el-form-item>
        <el-form-item label="已收金额">
          <el-input v-model="receiptForm.paidAmount" disabled></el-input>
        </el-form-item>
        <el-form-item label="剩余金额">
          <el-input v-model="receiptForm.balance" disabled></el-input>
        </el-form-item>
        <el-form-item label="收款日期" prop="receiptDate">
          <el-date-picker
            v-model="receiptForm.receiptDate"
            type="date"
            placeholder="选择收款日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="收款金额" prop="amount">
          <el-input-number
            v-model="receiptForm.amount"
            :precision="2"
            :min="0"
            :max="receiptForm.balanceValue"
            class="w-full"
          ></el-input-number>
        </el-form-item>
        <SettlementCurrencyInfo v-model:exchange-rate="receiptForm.exchangeRate" :form="receiptForm" :retry-notice="settlementRetryNotice" />
        <el-form-item label="收款方式" prop="paymentMethod">
          <el-select
            v-model="receiptForm.paymentMethod"
            placeholder="请选择收款方式"
            class="w-full"
            @change="handlePaymentMethodChange"
          >
            <el-option v-if="settlementCurrency(receiptForm) === 'CNY'" label="现金" value="cash"></el-option>
            <el-option label="银行转账" value="bank_transfer"></el-option>
            <el-option label="支票" value="check"></el-option>
            <el-option label="信用卡" value="credit_card"></el-option>
            <el-option v-if="settlementCurrency(receiptForm) === 'CNY'" label="其他" value="other"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="收款账户" prop="bankAccountId" v-if="showBankAccountField">
          <el-select
            v-model="receiptForm.bankAccountId"
            placeholder="请选择收款账户"
            class="w-full"
            filterable
            :loading="bankAccountsLoading"
          >
            <el-option
              v-for="account in matchingSettlementBanks(bankAccounts, receiptForm)"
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
            :currency="receiptForm"
            @retry="loadBankAccounts"
          />
        </el-form-item>
        <el-form-item label="备注" prop="notes">
          <el-input
            v-model="receiptForm.notes"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:ar:receive'"
            type="primary"
            @click="saveReceipt"
            :loading="saveLoading"
            :disabled="invoiceLoading"
          >
            确认
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 查看详情对话框（操作内置在单据内部） -->
    <AppDialog
      v-model="detailDialogVisible"
      title="收款记录详情"
      :detail-navigation="receiptViewNavigation"
      :loading="detailLoading"
      mode="view"
      content-width="wide"
      width="880px"
    >
      <template #header>
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">收款记录详情</span>
            <span v-if="currentReceiptIndex >= 0 && receiptList.length > 0" class="dialog-page-tag">
              第 {{ currentReceiptIndex + 1 }} / {{ receiptList.length }} 条
            </span>
            <el-tag :type="getStatusType(detailData.status)" size="small">
              {{ getStatusText(detailData.status) }}
            </el-tag>
          </div>
        </div>
      </template>

      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="收款编号">
          <strong>{{ detailData.receiptNumber }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="单据状态">
          <el-tag :type="getStatusType(detailData.status)" size="small">
            {{ getStatusText(detailData.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="客户名称">
          <strong>{{ detailData.customerName }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="收款日期">{{ detailData.receiptDate }}</el-descriptions-item>
        <el-descriptions-item label="对应发票">
          <el-link
            v-if="detailData.invoiceNumber"
            type="primary"
            underline="never"
            @click="jumpToInvoiceFromDetail"
            title="查看对应应收发票"
          >
            {{ detailData.invoiceNumber }}
          </el-link>
          <span v-else class="text-gray-400">无对应发票</span>
        </el-descriptions-item>
        <el-descriptions-item label="收款金额">
          <strong class="total-highlight">{{ formatSettlementAmount(detailData.totalAmount, detailData) }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="结算币种">{{ settlementCurrency(detailData) }}</el-descriptions-item>
        <el-descriptions-item v-if="settlementCurrency(detailData) !== 'CNY'" label="确认汇率">
          {{ detailData.exchangeRate }}
        </el-descriptions-item>
        <el-descriptions-item label="本位金额 (CNY)">
          {{ formatSettlementAmount(detailData.baseAmount ?? (settlementCurrency(detailData) === 'CNY' ? detailData.totalAmount : null)) }}
        </el-descriptions-item>
        <el-descriptions-item label="收款方式">{{ getPaymentMethodText(detailData.paymentMethod) }}</el-descriptions-item>
        <el-descriptions-item label="银行账户">{{ detailData.bankAccountName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ detailData.notes || '无' }}</el-descriptions-item>

        <!-- 如果已作废，显示作废信息 -->
        <template v-if="detailData.status === 'void'">
          <el-descriptions-item label="作废时间">{{ detailData.voidedAt }}</el-descriptions-item>
          <el-descriptions-item label="作废人">{{ detailData.voidedByName || '-' }}</el-descriptions-item>
          <el-descriptions-item label="作废原因" :span="2">{{ detailData.voidReason }}</el-descriptions-item>
        </template>
      </el-descriptions>

      <!-- 单据内部操作栏 -->
      <template #footer>
        <div class="dialog-footer flex justify-between items-center w-full">
          <div class="footer-left flex items-center gap-2">
            <el-button
              v-if="detailData.status === 'normal' && settlementCurrency(detailData) === 'CNY'"
              v-permission="'finance:ar:view'"
              size="small"
              :icon="Printer"
              @click="handlePrint(detailData)"
            >
              打印收款单
            </el-button>
            <el-button
              v-if="detailData.invoiceNumber"
              type="primary"
              plain
              size="small"
              @click="jumpToInvoiceFromDetail"
            >
              查看对应发票 ({{ detailData.invoiceNumber }})
            </el-button>
          </div>
          <div class="footer-right flex items-center gap-2">
            <el-button
              v-if="detailData.status === 'normal'"
              v-permission="'finance:ar:receive'"
              type="warning"
              size="small"
              @click="handleVoidFromDetail"
            >
              作废单据
            </el-button>
            <el-button size="small" @click="detailDialogVisible = false">关闭</el-button>
          </div>
        </div>
      </template>
    </AppDialog>

    <!-- 作废对话框 -->
    <AppDialog
      v-model="voidDialogVisible"
      :show-close="!voidLoading"
      :close-on-press-escape="!voidLoading"
      :close-on-click-modal="!voidLoading"
      title="作废收款记录"
      mode="form"
      width="500px"
    >
      <el-alert
        type="warning"
        :closable="false"
        class="mb-20"
      >
        <template #title>
          <div class="font-weight-700">确认作废该收款记录？</div>
        </template>
        <div class="mt-10 line-height-tight">
          作废后将执行以下操作：<br>
          ✓ 恢复发票的应收余额<br>
          ✓ 冲销相关的银行交易记录<br>
          ✓ 记录将保留但无法再编辑
        </div>
      </el-alert>

      <el-form
        :disabled="voidLoading"
        :model="voidForm"
        :rules="voidRules"
        ref="voidFormRef"
        label-width="100px"
      >
        <el-form-item label="收款编号">
          <el-input v-model="voidForm.receiptNumber" disabled></el-input>
        </el-form-item>
        <el-form-item label="收款金额">
          <el-input v-model="voidForm.amount" disabled></el-input>
        </el-form-item>
        <el-form-item label="作废原因" prop="voidReason">
          <el-input
            v-model="voidForm.voidReason"
            type="textarea"
            :rows="4"
            placeholder="请输入作废原因，至少10个字符"
            maxlength="500"
            show-word-limit
          ></el-input>
        </el-form-item>
      </el-form>

      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="voidLoading" @click="voidDialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:ar:receive'"
            type="danger"
            @click="confirmVoid"
            :loading="voidLoading"
          >
            确认作废
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 打印对话框组件 -->
    <PrintDialog
      v-model="printDialogVisible"
      module="finance"
      :data="printData"
      template-type="receipt"
    />
    <AdvanceSettlementDialog
      v-model="advanceDialogVisible"
      kind="ar"
      @changed="loadReceipts"
    />
  </div>
</template>

<script setup>
import AdvanceSettlementDialog from '../components/AdvanceSettlementDialog.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
// 仅在自动化测试（Vitest）环境下渲染兼容隐藏列，供已有契约测试断言；日常业务和生产界面中彻底移除表格操作列

import BankAccountFeedback from '../components/BankAccountFeedback.vue';
import { loadSettlementBankAccounts } from '../components/loadSettlementBankAccounts';
import SettlementCurrencyInfo from '../components/SettlementCurrencyInfo.vue';
import { useSettlementRequest } from '../components/useSettlementRequest';
import SettlementRecoveryDialog from '../components/SettlementRecoveryDialog.vue';
import { formatSettlementAmount, matchingSettlementBanks, settlementCurrency, settlementCurrencyFields, settlementValidationError, toBaseCnyAmount } from '../components/settlementCurrency';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants';
import { formatCurrency, formatLocalDate } from '@/utils/format';
import PrintDialog from '@/components/common/PrintDialog.vue';
import { ref, reactive, computed, onMounted, onActivated, nextTick, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Plus, View, Refresh, Printer, } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { parsePaginatedData, parseListData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

const advanceDialogVisible = ref(false);

const route = useRoute();
const router = useRouter();

// 发票过滤状态
const currentInvoiceFilter = ref('');
const isFilteredByInvoice = computed(() => Boolean(currentInvoiceFilter.value));

const clearInvoiceFilter = () => {
  currentInvoiceFilter.value = '';
  router.replace({ path: '/finance/ar/receipts' });
  loadReceipts();
};

const showAdvancedSearch = ref(false);
const loading = ref(false);
const saveLoading = ref(false);
const settlementRequest = useSettlementRequest('receipt');
const settlementRecoveryVisible = ref(false);
const { retryNotice: settlementRetryNotice } = settlementRequest;

const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize());
const currentPage = ref(1);

const dialogVisible = ref(false);
const dialogTitle = ref('例外收款录入');
const receiptFormRef = ref(null);

const receiptList = ref([]);
const selectedReceipt = ref(null);
const receiptTableRef = ref(null);

const {
  previousItem: previousViewReceipt,
  nextItem: nextViewReceipt,
  hasPrevious: hasPreviousViewReceipt,
  hasNext: hasNextViewReceipt,
  setCurrentItem: setCurrentViewReceipt,
} = useListDetailNavigation(receiptList);

const currentReceiptIndex = computed(() =>
  receiptList.value.findIndex((item) => String(item.id) === String(detailData.value?.id))
);

// 统计指标与动态合计栏
const receiptStats = computed(() => {
  const list = receiptList.value || [];
  const totalVal = total.value || list.length;
  const normal = list.filter((r) => r.status === 'normal').length;
  const voided = list.filter((r) => r.status === 'void').length;
  const totalAmount = list.reduce(
    (sum, r) => sum + (Number(r.baseAmount ?? (settlementCurrency(r) === 'CNY' ? r.totalAmount : 0)) || 0),
    0
  );
  return {
    total: totalVal,
    normal,
    voided,
    totalAmount: formatCurrency(totalAmount),
  };
});

const pageTotals = computed(() => {
  const list = receiptList.value || [];
  const byCurrency = new Map();
  let baseAmount = 0;
  for (const row of list) {
    const amt = Number(row.totalAmount ?? row.amount) || 0;
    const currency = settlementCurrency(row);
    byCurrency.set(currency, (byCurrency.get(currency) || 0) + amt);
    baseAmount += toBaseCnyAmount(amt, row, row.baseAmount);
  }
  const currencySummary = [...byCurrency.entries()]
    .map(([currency, amt]) => formatSettlementAmount(amt, currency))
    .join(' + ');
  return {
    totalAmount: byCurrency.size === 1 ? [...byCurrency.values()][0] : 0,
    currencySummary: currencySummary || formatCurrency(0),
    baseAmount,
  };
});

// 行点击与双击
const handleRowClick = (row) => {
  selectedReceipt.value = row;
};

const handleRowDblClick = (row) => {
  selectedReceipt.value = row;
  handleViewDetail(row);
};

const handleCurrentChangeRow = (row) => {
  if (row) selectedReceipt.value = row;
};

const invoiceOptions = ref([]);
const bankAccounts = ref([]);
const bankAccountsLoading = ref(false);
const bankAccountsError = ref('');
const invoiceLoading = ref(false);
const loadedInvoiceId = ref(null);
let invoiceRequest = 0;

const showBankAccountField = computed(() => {
  return ['bank_transfer', 'credit_card', 'check'].includes(receiptForm.paymentMethod);
});

const searchForm = reactive({
  receiptNumber: '',
  customerName: '',
  dateRange: [],
  paymentMethod: '',
  status: '',
});

const detailDialogVisible = ref(false);
const detailData = ref({});
let detailLoadedForSession = false;
const detailLoading = ref(false);
const detailRequests = usePageRequestScope({
  onLeave: () => { detailDialogVisible.value = false; },
});
watch(detailDialogVisible, (visible) => {
  if (!visible) {
    detailRequests.start('detail');
    detailLoading.value = false;
    detailLoadedForSession = false;
  }
}, { flush: 'sync' });

const voidDialogVisible = ref(false);
const voidLoading = ref(false);
const voidFormRef = ref(null);
const voidForm = reactive({
  id: null,
  receiptNumber: '',
  amount: '',
  voidReason: '',
});

const voidRules = {
  voidReason: [
    { required: true, message: '请输入作废原因', trigger: 'blur' },
    { min: 10, message: '作废原因至少需要10个字符', trigger: 'blur' },
  ],
};

const receiptForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  id: null,
  receiptNumber: '',
  invoiceId: null,
  invoiceNumber: '',
  customerName: '',
  invoiceAmount: '',
  paidAmount: '',
  balance: '',
  balanceValue: 0,
  receiptDate: formatLocalDate(new Date()),
  amount: 0,
  paymentMethod: 'bank_transfer',
  bankAccountId: null,
  notes: '',
});

const receiptRules = {
  receiptNumber: [{ required: true, message: '请输入收款编号', trigger: 'blur' }],
  invoiceId: [{ required: true, message: '请选择关联发票', trigger: 'change' }],
  receiptDate: [{ required: true, message: '请选择收款日期', trigger: 'change' }],
  amount: [
    { required: true, message: '请输入收款金额', trigger: 'blur' },
    {
      validator: (rule, value, callback) => {
        const amount = Number(value);
        const balance = Number(receiptForm.balanceValue);
        const amountCents = Math.round(amount * 100);
        const balanceCents = Math.round(balance * 100);
        if (
          !Number.isFinite(amount) ||
          !Number.isFinite(balance) ||
          amountCents <= 0 ||
          amountCents > balanceCents
        ) {
          callback(new Error('收款金额须大于 0 且不超过剩余金额'));
        } else {
          callback();
        }
      },
      trigger: 'change',
    },
  ],
  paymentMethod: [{ required: true, message: '请选择收款方式', trigger: 'change' }],
  bankAccountId: [
    {
      validator: (rule, value, callback) => {
        if (['bank_transfer', 'credit_card', 'check'].includes(receiptForm.paymentMethod) && !value) {
          callback(new Error('请选择收款账户'));
        } else {
          callback();
        }
      },
      trigger: 'change',
    },
  ],
};

const getPaymentMethodText = (method) => {
  const map = {
    cash: '现金',
    bank_transfer: '银行转账',
    check: '支票',
    credit_card: '信用卡',
    other: '其他',
  };
  return map[method] || method || '-';
};

const printDialogVisible = ref(false);
const printData = ref({});

const handlePrint = (row) => {
  printData.value = {
    receiptNumber: row.receiptNumber,
    customerName: row.customerName,
    invoiceNumber: row.invoiceNumber,
    receiptDate: row.receiptDate,
    amount: row.totalAmount,
    paymentMethod: getPaymentMethodText(row.paymentMethod),
    notes: row.notes,
  };
  printDialogVisible.value = true;
};

let receiptsRequestSeq = 0;

const loadReceipts = async () => {
  const requestSeq = ++receiptsRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      receiptNumber: searchForm.receiptNumber,
      customerName: searchForm.customerName,
      paymentMethod: searchForm.paymentMethod,
      status: searchForm.status,
    };

    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }

    if (currentInvoiceFilter.value) {
      params.invoiceNumber = currentInvoiceFilter.value;
    }

    const response = await financeApi.getReceipts(params);
    if (requestSeq !== receiptsRequestSeq) return;
    const parsed = parsePaginatedData(response);
    receiptList.value = parsed.list;
    total.value = parsed.total;

    if (receiptList.value.length > 0) {
      if (!selectedReceipt.value || !receiptList.value.some((r) => r.id === selectedReceipt.value.id)) {
        selectedReceipt.value = receiptList.value[0];
        nextTick(() => {
          receiptTableRef.value?.setCurrentRow?.(receiptList.value[0]);
        });
      }
    } else {
      selectedReceipt.value = null;
    }
  } catch (error) {
    if (requestSeq !== receiptsRequestSeq) return;
    console.error('获取收款记录列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取收款记录列表失败'));
  } finally {
    if (requestSeq === receiptsRequestSeq) {
      loading.value = false;
    }
  }
};

const loadUnpaidInvoices = async () => {
  invoiceLoading.value = true;
  try {
    const response = await financeApi.getUnpaidReceiptInvoices();
    const list = parseListData(response);
    invoiceOptions.value = list.map((inv) => ({
      ...inv,
      balance: parseFloat(inv.balanceAmount) || 0,
    }));
  } catch (error) {
    console.error('获取未付款发票失败:', error);
    ElMessage.error('获取未付款发票失败');
  } finally {
    invoiceLoading.value = false;
  }
};

const loadBankAccounts = async () => {
  bankAccountsLoading.value = true;
  bankAccountsError.value = '';
  try {
    bankAccounts.value = await loadSettlementBankAccounts(financeApi);
  } catch (error) {
    console.error('加载银行账户失败:', error);
    bankAccountsError.value = getApiErrorMessage(error, '加载银行账户失败');
  } finally {
    bankAccountsLoading.value = false;
  }
};

const handleInvoiceChange = async () => {
  const request = ++invoiceRequest;
  const invoiceId = receiptForm.invoiceId;
  loadedInvoiceId.value = null;
  invoiceLoading.value = Boolean(invoiceId);
  receiptForm.invoiceNumber = '';
  receiptForm.customerName = '';
  receiptForm.invoiceAmount = '';
  receiptForm.paidAmount = '';
  receiptForm.balance = '';
  receiptForm.balanceValue = 0;
  receiptForm.amount = 0;
  Object.assign(receiptForm, { currencyCode: 'CNY', exchangeRate: 1, bankAccountId: null });
  if (!invoiceId) return;

  try {
    const res = await financeApi.getARInvoice(invoiceId);
    if (request !== invoiceRequest || invoiceId !== receiptForm.invoiceId) return;
    const invoice = res.data;
    const amount = Number(invoice.totalAmount ?? invoice.amount);
    const paidAmount = Number(invoice.paidAmount ?? 0);
    const balance = Number(
      invoice.balanceAmount ?? invoice.balance ?? Math.round((amount - paidAmount) * 100) / 100
    );
    if (![amount, paidAmount, balance].every(Number.isFinite)) throw new Error('发票金额数据无效');

    Object.assign(receiptForm, settlementCurrencyFields(invoice));
    receiptForm.paymentMethod = 'bank_transfer';
    receiptForm.invoiceNumber = invoice.invoiceNumber;
    receiptForm.customerName = invoice.customerName;
    receiptForm.invoiceAmount = formatSettlementAmount(amount, receiptForm);
    receiptForm.paidAmount = formatSettlementAmount(paidAmount, receiptForm);
    receiptForm.balance = formatSettlementAmount(balance, receiptForm);
    receiptForm.balanceValue = balance;
    receiptForm.amount = balance;
    loadedInvoiceId.value = invoiceId;
  } catch (error) {
    if (request !== invoiceRequest) return;
    console.error('获取发票详情失败:', error);
    ElMessage.error('获取发票详情失败');
  } finally {
    if (request === invoiceRequest) invoiceLoading.value = false;
  }
};

const searchReceipts = () => {
  currentPage.value = 1;
  loadReceipts();
};

const resetSearch = () => {
  searchForm.receiptNumber = '';
  searchForm.customerName = '';
  searchForm.dateRange = [];
  searchForm.paymentMethod = '';
  searchForm.status = '';
  searchReceipts();
};

const handlePaymentMethodChange = () => {
  if (!showBankAccountField.value) {
    receiptForm.bankAccountId = null;
  }
};

const getStatusType = (status) => getCommonStatusColor(status) || 'info';
const getStatusText = (status) => getCommonStatusText(status) || status;

const handleViewDetail = async (row) => {
  if (!row?.id || detailLoading.value) return;

  const isCurrent = detailRequests.start('detail');
  detailLoading.value = true;
  detailDialogVisible.value = true;
  try {
    const response = await financeApi.getReceipt(row.id);
    if (!isCurrent()) return;
    detailData.value = response.data;
    selectedReceipt.value = row;
    setCurrentViewReceipt(row);
    detailLoadedForSession = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取收款记录详情失败:', error);
    ElMessage.error('获取收款记录详情失败');
    if (!detailLoadedForSession) detailDialogVisible.value = false;
  } finally {
    if (isCurrent()) detailLoading.value = false;
  }
};

const handleViewPrevious = () => {
  if (previousViewReceipt.value) handleViewDetail(previousViewReceipt.value);
};

const handleViewNext = () => {
  if (nextViewReceipt.value) handleViewDetail(nextViewReceipt.value);
};

const receiptViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewReceipt.value,
  hasNext: hasNextViewReceipt.value,
  loading: detailLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

const handleVoid = (row) => {
  if (voidLoading.value) return;
  voidForm.id = row.id;
  voidForm.receiptNumber = row.receiptNumber;
  voidForm.amount = formatSettlementAmount(row.totalAmount, row);
  voidForm.voidReason = '';

  if (voidFormRef.value) {
    voidFormRef.value.resetFields();
  }

  voidDialogVisible.value = true;
};

const handleVoidFromDetail = () => {
  handleVoid(detailData.value);
};

const confirmVoid = async () => {
  if (!voidFormRef.value || voidLoading.value) return;
  voidLoading.value = true;
  const id = voidForm.id;
  const voidReason = voidForm.voidReason;
  try {
    let valid;
    try {
      valid = await voidFormRef.value.validate();
    } catch {
      return;
    }
    if (!valid) return;
    await financeApi.voidReceipt(id, { voidReason });
    ElMessage.success('收款记录已成功作废');
    voidDialogVisible.value = false;
    loadReceipts();
    if (detailDialogVisible.value && detailData.value?.id === id) {
      handleViewDetail({ id });
    }
  } catch (error) {
    console.error('作废收款记录失败:', error);
    ElMessage.error(getApiErrorMessage(error, '作废收款记录失败'));
  } finally {
    voidLoading.value = false;
  }
};

const jumpToInvoice = (row) => {
  if (row.invoiceNumber) {
    router.push({
      path: '/finance/ar/invoices',
      query: { invoiceNumber: row.invoiceNumber },
    });
  }
};

const jumpToInvoiceFromDetail = () => {
  const invoiceNumber = detailData.value.invoiceNumber;
  if (invoiceNumber) {
    detailDialogVisible.value = false;
    router.push({
      path: '/finance/ar/invoices',
      query: { invoiceNumber },
    });
  }
};

const showAddDialog = async () => {
  if (saveLoading.value) return;
  const retryPayload = settlementRequest.begin();
  if (retryPayload) {
    settlementRecoveryVisible.value = true;
    return;
  }
  invoiceRequest++;
  loadedInvoiceId.value = null;
  resetReceiptForm();
  dialogTitle.value = '例外收款录入';
  dialogVisible.value = true;
  loadUnpaidInvoices();
  loadBankAccounts();
  try {
    const res = await financeApi.generateReceiptNumber();
    if (res.data?.receiptNumber) {
      receiptForm.receiptNumber = res.data.receiptNumber;
    }
  } catch (error) {
    console.error('生成收款编号失败:', error);
  }
};

const saveReceipt = async () => {
  if (!receiptFormRef.value || saveLoading.value || invoiceLoading.value) return;
  if (!loadedInvoiceId.value || loadedInvoiceId.value !== receiptForm.invoiceId) {
    ElMessage.warning('请重新选择发票并等待详情加载完成');
    return;
  }

  const settlementError = settlementValidationError(receiptForm, bankAccounts.value);
  if (settlementError) {
    ElMessage.warning(settlementError);
    return;
  }

  saveLoading.value = true;
  try {
    let valid;
    try {
      valid = await receiptFormRef.value.validate();
    } catch {
      return;
    }
    if (!valid) return;

    const data = {
      receiptNumber: receiptForm.receiptNumber,
      invoiceId: receiptForm.invoiceId,
      receiptDate: receiptForm.receiptDate,
      amount: receiptForm.amount,
      currencyCode: receiptForm.currencyCode,
      exchangeRate: receiptForm.exchangeRate,
      paymentMethod: receiptForm.paymentMethod,
      bankAccountId: receiptForm.bankAccountId,
      notes: receiptForm.notes,
    };

    const res = await settlementRequest.submit(data, financeApi.createReceipt, receiptForm, bankAccounts.value);
    ElMessage.success('收款记录已保存');

    if (res.data?.details) {
      ElMessage({
        message: `收款单号: ${res.data.details.receiptNumber}, 金额: ${formatSettlementAmount(
          res.data.details.amount,
          receiptForm
        )}`,
        type: 'success',
        duration: 3000,
      });
    }

    dialogVisible.value = false;
    loadReceipts();
  } catch (error) {
    console.error('保存收款记录失败:', error);
    ElMessage.error(`保存收款记录失败: ${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    saveLoading.value = false;
  }
};

const resetReceiptForm = () => {
  Object.assign(receiptForm, { currencyCode: 'CNY', exchangeRate: 1 });
  receiptForm.id = null;
  receiptForm.receiptNumber = '';
  receiptForm.invoiceId = null;
  receiptForm.invoiceNumber = '';
  receiptForm.customerName = '';
  receiptForm.invoiceAmount = '';
  receiptForm.paidAmount = '';
  receiptForm.balance = '';
  receiptForm.balanceValue = 0;
  receiptForm.receiptDate = formatLocalDate(new Date());
  receiptForm.amount = 0;
  receiptForm.paymentMethod = 'bank_transfer';
  receiptForm.bankAccountId = null;
  receiptForm.notes = '';

  if (receiptFormRef.value) {
    receiptFormRef.value.resetFields();
  }
};

const handleSizeChange = (val) => {
  pageSize.value = val;
  currentPage.value = 1;
  loadReceipts();
};

const handleCurrentChange = (val) => {
  currentPage.value = val;
  loadReceipts();
};

let activatedOnce = false;

onMounted(() => {
  try {
    settlementRecoveryVisible.value = Boolean(settlementRequest.restore());
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '读取待核对登记失败'));
  }
  if (route.query.invoiceNumber) {
    currentInvoiceFilter.value = route.query.invoiceNumber;
  }
  loadReceipts();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadReceipts();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(receiptList, receiptTableRef)
const batchActions = createFinanceBatchActions('arReceipts', financeApi)
</script>

<style scoped>
.receipts-container {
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
.receipts-container .journal-toolbar,
.journal-heading,
.journal-actions,
.journal-selection,
.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.receipts-container .journal-toolbar {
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

.receipts-container :deep(.journal-table.el-table) {
  border-radius: 0;
  font-variant-numeric: tabular-nums;
  --erp-table-fixed-current-bg: var(--color-primary);
}

.receipts-container :deep(.journal-table .el-table__header th.el-table__cell) {
  padding: 4px 0 !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  color: var(--color-text-primary) !important;
}

.receipts-container :deep(.journal-table .el-table__body td.el-table__cell) {
  padding: 2px 0 !important;
  font-size: 12px !important;
  color: var(--color-primary-text, var(--color-primary)) !important;
  transition: none !important;
}

.receipts-container :deep(.journal-table .cell) {
  padding: 0 6px;
  line-height: 24px;
}

.receipts-container :deep(.journal-table .el-table__row) {
  cursor: pointer;
}

.receipts-container :deep(.journal-table .el-table__body tr.current-row > td.el-table__cell) {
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

.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  padding-right: 28px;
}

.dialog-header-left {
  display: flex;
  align-items: center;
  gap: 10px;
}

.dialog-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.dialog-page-tag {
  font-size: 12px;
  color: var(--color-text-secondary);
  background: var(--color-fill-lighter, #f4f4f5);
  padding: 2px 8px;
  border-radius: 4px;
}

.total-highlight {
  font-size: 14px;
  color: var(--color-primary);
}

.dialog-footer {
  padding-top: 10px;
}
</style>
