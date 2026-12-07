<!--
/**
 * Payments.vue
 * @description 供应商付款单管理（对标 Entries.vue 序时簿风格，移除操作列，操作内置于单据内部）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page payments-container">
    <SettlementRecoveryDialog
      v-model="settlementRecoveryVisible"
      kind="payment"
      :request="settlementRequest"
      @resolved="loadPayments"
    />
    <PageHeader title="付款管理" subtitle="从应付发票发起付款，手工录入仅用于例外付款">
      <template #actions>
        <el-button
          v-permission="['finance:ap:view', 'finance:ap:pay', 'finance:ap:approve']"
          type="primary"
          plain
          @click="advanceDialogVisible = true"
        >
          预付款管理
        </el-button>
        <el-button v-if="canReadPaymentApprovals" :disabled="saveLoading" @click="approvalCenterVisible = true">付款审批</el-button>
        <el-button
          v-permission="'finance:ap:pay'"
          type="info"
          plain
          :icon="Plus"
          @click="showAddDialog"
        >
          例外付款录入
        </el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchPayments"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="付款编号">
          <el-input v-model="searchForm.paymentNumber" placeholder="输入付款编号" clearable></el-input>
        </el-form-item>
        <el-form-item label="供应商名称">
          <el-input v-model="searchForm.supplierName" placeholder="输入供应商名称" clearable></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="付款日期">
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
        <el-form-item label="付款方式">
          <el-select v-model="searchForm.paymentMethod" placeholder="选择付款方式" clearable>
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
      :title="`当前只显示发票 ${currentInvoiceFilter} 的付款记录`"
      type="info"
      show-icon
      :closable="false"
      class="mb-20"
    >
      <template #default>
        <el-button type="primary" size="small" @click="clearInvoiceFilter" class="ml-sm">
          查看全部付款记录
        </el-button>
      </template>
    </el-alert>

    <!-- 统计信息（对标 Entries.vue statistics-row 风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : paymentStats.total }}</div>
        <div class="stat-label">付款总笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : paymentStats.normal }}</div>
        <div class="stat-label">正常有效笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ loading ? '—' : paymentStats.voided }}</div>
        <div class="stat-label">已作废笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value voucher-stat-amount">{{ loading ? '—' : paymentStats.totalAmount }}</div>
        <div class="stat-label" title="本页付款金额累计">付款金额累计（CNY）</div>
      </el-card>
    </div>

    <!-- 表格区域（对标 Entries.vue journal-card 风格，无操作列） -->
    <el-card class="data-card journal-card">
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>供应商付款序时簿</strong>
          <TableInteractionHelp content="单击选中单据，双击查看单据并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              size="small"
              :icon="View"
              :disabled="!selectedPayment || loading"
              @click="handleViewDetail(selectedPayment)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedPayment && selectedPayment.status === 'normal'"
              v-permission="'finance:ap:pay'"
              size="small"
              type="warning"
              @click="handleVoid(selectedPayment)"
            >
              作废
            </el-button>
            <el-button
              v-if="selectedPayment && selectedPayment.status === 'normal' && settlementCurrency(selectedPayment) === 'CNY'"
              v-permission="'finance:ap:view'"
              size="small"
              type="success"
              :icon="Printer"
              @click="handlePrint(selectedPayment)"
            >
              打印
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadPayments"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadPayments"
            :loading="loading || saveLoading || voidLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || voidLoading) || busy" @click="loadPayments">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedPayment">
            <span>已选付款：<strong>{{ selectedPayment.paymentNumber }}</strong></span>
            <span>{{ selectedPayment.supplierName }}</span>
            <el-tag :type="getStatusType(selectedPayment.status)" size="small">
              {{ getStatusText(selectedPayment.status) }}
            </el-tag>
            <span v-if="selectedPayment.invoiceNumber" class="journal-hint">
              对应发票：{{ selectedPayment.invoiceNumber }}
            </span>
          </template>
          <span class="journal-count">本页 {{ paymentList.length }} 条付款记录</span>
        </div>
      </div>

      <div class="table-container">
        <el-table
          ref="paymentTableRef"
          :data="paymentList"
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
            <EmptyState description="暂无付款记录数据" />
          </template>
          <el-table-column prop="paymentNumber" label="付款编号" width="200">
            <template #default="{ row }">
              <span class="cursor-pointer" @click="handleViewDetail(row)">{{ row.paymentNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="supplierName" label="供应商名称" min-width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="paymentDate" label="付款日期" width="110" align="center"></el-table-column>
          <el-table-column prop="invoiceNumber" label="对应发票" width="180">
            <template #default="scope">
              <el-link v-if="scope.row.invoiceNumber" type="primary" underline="never" @click.stop="jumpToInvoice(scope.row)">
                {{ scope.row.invoiceNumber }}
              </el-link>
              <span v-else class="text-gray-300">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="amount" label="金额" width="130" align="right" header-align="right">
            <template #default="scope">
              {{ formatSettlementAmount(scope.row.amount, scope.row) }}
            </template>
          </el-table-column>
          <el-table-column prop="paymentMethod" label="付款方式" width="110" align="center">
            <template #default="scope">
              {{ getPaymentMethodText(scope.row.paymentMethod) }}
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
          <el-table-column prop="notes" label="备注" min-width="140" show-overflow-tooltip></el-table-column>

        </el-table>
      </div>

      <div class="journal-totals">
        <span>本页合计（CNY）</span>
        <span>付款原币 <strong>{{ pageTotals.currencySummary }}</strong></span>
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
        :model="paymentForm"
        :rules="paymentRules"
        ref="paymentFormRef"
        :disabled="saveLoading"
        label-width="100px"
      >
        <el-form-item label="付款编号" prop="paymentNumber">
          <el-input v-model="paymentForm.paymentNumber" placeholder="系统自动生成" disabled></el-input>
        </el-form-item>
        <el-form-item label="关联发票" prop="invoiceId">
          <el-select
            v-model="paymentForm.invoiceId"
            placeholder="请选择关联发票"
            filterable
            class="w-full"
            @change="handleInvoiceChange"
          >
            <el-option
              v-for="invoice in invoiceOptions"
              :key="invoice.id"
              :label="`${invoice.invoiceNumber} - ${invoice.supplierName} - ${formatSettlementAmount(invoice.balanceAmount ?? invoice.balance, invoice)}`"
              :value="invoice.id"
            >
              <div class="flex-between">
                <span>{{ invoice.invoiceNumber }} - {{ invoice.supplierName }}</span>
                <span class="text-muted text-md">{{ formatSettlementAmount(invoice.balance, invoice) }}</span>
              </div>
            </el-option>
          </el-select>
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
        <PaymentApprovalField v-model="paymentForm.approvalId" :invoice-id="paymentForm.invoiceId"
          :amount="paymentForm.amount" :currency-code="paymentForm.currencyCode" :exchange-rate="paymentForm.exchangeRate"
          :active="dialogVisible" :disabled="saveLoading" />
        <el-form-item label="付款方式" prop="paymentMethod">
          <el-select
            v-model="paymentForm.paymentMethod"
            placeholder="请选择付款方式"
            class="w-full"
            @change="handlePaymentMethodChange"
          >
            <el-option v-if="settlementCurrency(paymentForm) === 'CNY'" label="现金" value="cash"></el-option>
            <el-option label="银行转账" value="bank_transfer"></el-option>
            <el-option label="支票" value="check"></el-option>
            <el-option label="信用卡" value="credit_card"></el-option>
            <el-option v-if="settlementCurrency(paymentForm) === 'CNY'" label="其他" value="other"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="银行账户" prop="bankAccountId" v-if="showBankAccountField">
          <el-select
            v-model="paymentForm.bankAccountId"
            placeholder="请选择银行账户"
            class="w-full"
            filterable
            :loading="bankAccountsLoading"
          >
            <el-option
              v-for="account in matchingSettlementBanks(bankAccountOptions, paymentForm)"
              :key="account.id"
              :label="`${account.bankName || account.accountName} (${account.accountNumber || '***'}) · ${settlementCurrency(account)}`"
              :value="account.id"
            ></el-option>
          </el-select>
          <BankAccountFeedback
            :loading="bankAccountsLoading"
            :error="bankAccountsError"
            :accounts="bankAccountOptions"
            :currency="paymentForm"
            @retry="loadBankAccountOptions"
          />
          <div class="form-tip"><el-icon class="icon-inline text-primary"><InfoFilled /></el-icon> 选择后将自动创建银行交易记录并更新账户余额</div>
        </el-form-item>

        <el-form-item label="参考号" prop="referenceNumber" v-if="paymentForm.paymentMethod !== 'cash'">
          <el-input v-model="paymentForm.referenceNumber" placeholder="请输入付款参考号/交易号"></el-input>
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
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:ap:pay'"
            type="primary"
            @click="savePayment"
            :loading="saveLoading"
            :disabled="invoiceLoading"
          >
            确认
          </el-button>
        </span>
      </template>
    </AppDialog>

    <PaymentApprovalCenter v-model="approvalCenterVisible" />

    <!-- 查看详情对话框（操作内置在单据内部） -->
    <AppDialog
      v-model="detailDialogVisible"
      title="付款记录详情"
      :detail-navigation="paymentViewNavigation"
      :loading="detailLoading"
      mode="view"
      content-width="wide"
      width="880px"
    >
      <template #header>
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">付款记录详情</span>
            <span v-if="currentPaymentIndex >= 0 && paymentList.length > 0" class="dialog-page-tag">
              第 {{ currentPaymentIndex + 1 }} / {{ paymentList.length }} 条
            </span>
            <el-tag :type="getStatusType(detailData.status)" size="small">
              {{ getStatusText(detailData.status) }}
            </el-tag>
          </div>
        </div>
      </template>

      <el-descriptions :column="2" border size="small">
        <el-descriptions-item label="付款编号">
          <strong>{{ detailData.paymentNumber }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="单据状态">
          <el-tag :type="getStatusType(detailData.status)" size="small">
            {{ getStatusText(detailData.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="供应商">
          <strong>{{ detailData.supplierName }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="付款日期">{{ detailData.paymentDate }}</el-descriptions-item>
        <el-descriptions-item label="对应发票">
          <el-link
            v-if="detailData.invoiceNumber"
            type="primary"
            underline="never"
            @click="jumpToInvoiceFromDetail"
            title="查看对应应付发票"
          >
            {{ detailData.invoiceNumber }}
          </el-link>
          <span v-else class="text-gray-400">无对应发票</span>
        </el-descriptions-item>
        <el-descriptions-item label="付款金额">
          <strong class="total-highlight">{{ formatSettlementAmount(detailData.amount, detailData) }}</strong>
        </el-descriptions-item>
        <el-descriptions-item label="币种">{{ settlementCurrency(detailData) }}</el-descriptions-item>
        <el-descriptions-item v-if="settlementCurrency(detailData) !== 'CNY'" label="确认汇率">
          {{ detailData.exchangeRate }}
        </el-descriptions-item>
        <el-descriptions-item label="本位金额 (CNY)">
          {{ formatSettlementAmount(detailData.baseAmount ?? (settlementCurrency(detailData) === 'CNY' ? detailData.amount : null)) }}
        </el-descriptions-item>
        <el-descriptions-item label="付款方式">{{ getPaymentMethodText(detailData.paymentMethod) }}</el-descriptions-item>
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
              v-permission="'finance:ap:view'"
              size="small"
              :icon="Printer"
              @click="handlePrint(detailData)"
            >
              打印付款凭证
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
              v-permission="'finance:ap:pay'"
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
      title="作废付款记录"
      mode="form"
      width="500px"
    >
      <el-alert
        type="warning"
        :closable="false"
        class="mb-20"
      >
        <template #title>
          <div class="font-weight-700">确认作废该付款记录？</div>
        </template>
        <div class="mt-10 line-height-tight">
          作废后将执行以下操作：<br>
          ✓ 恢复发票的应付余额<br>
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
        <el-form-item label="付款编号">
          <el-input v-model="voidForm.paymentNumber" disabled></el-input>
        </el-form-item>
        <el-form-item label="付款金额">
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
            v-permission="'finance:ap:pay'"
            type="danger"
            @click="confirmVoid"
            :loading="voidLoading"
          >
            确认作废
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 打印预览对话框 -->
    <PrintDialog
      v-model="printDialogVisible"
      title="付款凭证预览"
      template-type="ap_payment"
      module="finance"
      :data="printData"
    />
    <AdvanceSettlementDialog
      v-model="advanceDialogVisible"
      kind="ap"
      @changed="loadPayments"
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
import PaymentApprovalField from '../components/PaymentApprovalField.vue';
import PaymentApprovalCenter from '../components/PaymentApprovalCenter.vue';
import { useSettlementRequest } from '../components/useSettlementRequest';
import SettlementRecoveryDialog from '../components/SettlementRecoveryDialog.vue';
import { formatSettlementAmount, matchingSettlementBanks, settlementCurrency, settlementCurrencyFields, settlementValidationError, toBaseCnyAmount } from '../components/settlementCurrency';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants';
import { formatCurrency, formatLocalDate } from '@/utils/format';
import PrintDialog from '@/components/common/PrintDialog.vue';
import { ref as vueRef } from 'vue';
const advanceDialogVisible = vueRef(false);
import { ref, reactive, computed, onMounted, onActivated, nextTick, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index';
import { InfoFilled, Plus, View, Refresh, Printer, } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { parsePaginatedData, parseListData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { useAuthStore } from '@/stores/auth';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const approvalCenterVisible = ref(false);
const canReadPaymentApprovals = computed(() => ['finance:ap:view', 'finance:ap:pay', 'finance:ap:create', 'finance:ap:approve'].some(permission => authStore.hasPermission(permission)));

// 发票过滤状态
const currentInvoiceFilter = ref('');
const isFilteredByInvoice = computed(() => Boolean(currentInvoiceFilter.value));

const clearInvoiceFilter = () => {
  currentInvoiceFilter.value = '';
  router.replace({ path: '/finance/ap/payments' });
  loadPayments();
};

const showAdvancedSearch = ref(false);
const loading = ref(false);
const saveLoading = ref(false);
const settlementRequest = useSettlementRequest('payment');
const settlementRecoveryVisible = ref(false);
const { retryNotice: settlementRetryNotice } = settlementRequest;

const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize());
const currentPage = ref(1);

const dialogVisible = ref(false);
const dialogTitle = ref('例外付款录入');
const paymentFormRef = ref(null);

const paymentList = ref([]);
const selectedPayment = ref(null);
const paymentTableRef = ref(null);

const {
  previousItem: previousViewPayment,
  nextItem: nextViewPayment,
  hasPrevious: hasPreviousViewPayment,
  hasNext: hasNextViewPayment,
  setCurrentItem: setCurrentViewPayment,
} = useListDetailNavigation(paymentList);

const currentPaymentIndex = computed(() =>
  paymentList.value.findIndex((item) => String(item.id) === String(detailData.value?.id))
);

// 统计指标与动态合计栏
const paymentStats = computed(() => {
  const list = paymentList.value || [];
  const totalVal = total.value || list.length;
  const normal = list.filter((p) => p.status === 'normal').length;
  const voided = list.filter((p) => p.status === 'void').length;
  const totalAmount = list.reduce(
    (sum, p) => sum + toBaseCnyAmount(p.totalAmount ?? p.amount, p, p.baseAmount),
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
  const list = paymentList.value || [];
  const byCurrency = new Map();
  let baseAmount = 0;
  for (const row of list) {
    const amt = Number(row.amount ?? row.totalAmount) || 0;
    const currency = settlementCurrency(row);
    byCurrency.set(currency, (byCurrency.get(currency) || 0) + amt);
    baseAmount += toBaseCnyAmount(amt, row, row.baseAmount);
  }
  const currencySummary = [...byCurrency.entries()]
    .map(([currency, amt]) => formatSettlementAmount(amt, currency))
    .join(' + ');
  return {
    amount: byCurrency.size === 1 ? [...byCurrency.values()][0] : 0,
    currencySummary: currencySummary || formatCurrency(0),
    baseAmount,
  };
});

// 行点击与双击
const handleRowClick = (row) => {
  selectedPayment.value = row;
};

const handleRowDblClick = (row) => {
  selectedPayment.value = row;
  handleViewDetail(row);
};

const handleCurrentChangeRow = (row) => {
  if (row) selectedPayment.value = row;
};

const invoiceOptions = ref([]);
const bankAccountOptions = ref([]);
const bankAccountsLoading = ref(false);
const bankAccountsError = ref('');
const invoiceLoading = ref(false);
const loadedInvoiceId = ref(null);
let invoiceRequest = 0;

const showBankAccountField = computed(() => {
  return ['bank_transfer', 'credit_card', 'check'].includes(paymentForm.paymentMethod);
});

const searchForm = reactive({
  paymentNumber: '',
  supplierName: '',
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
  paymentNumber: '',
  amount: '',
  voidReason: '',
});

const voidRules = {
  voidReason: [
    { required: true, message: '请输入作废原因', trigger: 'blur' },
    { min: 10, message: '作废原因至少需要10个字符', trigger: 'blur' },
  ],
};

const paymentForm = reactive({
  currencyCode: 'CNY',
  exchangeRate: 1,
  id: null,
  paymentNumber: '',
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
  referenceNumber: '',
  notes: '',
});

const paymentRules = {
  paymentNumber: [{ required: false, message: '系统自动生成', trigger: 'blur' }],
  invoiceId: [{ required: true, message: '请选择关联发票', trigger: 'change' }],
  paymentDate: [{ required: true, message: '请选择付款日期', trigger: 'change' }],
  amount: [
    { required: true, message: '请输入付款金额', trigger: 'blur' },
    {
      validator: (rule, value, callback) => {
        const amount = Number(value);
        const balance = Number(paymentForm.balanceValue);
        const amountCents = Math.round(amount * 100);
        const balanceCents = Math.round(balance * 100);
        if (
          !Number.isFinite(amount) ||
          !Number.isFinite(balance) ||
          amountCents <= 0 ||
          amountCents > balanceCents
        ) {
          callback(new Error('付款金额须大于 0 且不超过剩余金额'));
        } else {
          callback();
        }
      },
      trigger: 'change',
    },
  ],
  paymentMethod: [{ required: true, message: '请选择付款方式', trigger: 'change' }],
  bankAccountId: [
    {
      validator: (rule, value, callback) => {
        if (
          ['bank_transfer', 'credit_card', 'check'].includes(paymentForm.paymentMethod) &&
          !value
        ) {
          callback(new Error('请选择付款账户'));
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
    paymentNumber: row.paymentNumber,
    supplierName: row.supplierName,
    invoiceNumber: row.invoiceNumber,
    paymentDate: row.paymentDate,
    amount: row.amount,
    paymentMethod: getPaymentMethodText(row.paymentMethod),
    notes: row.notes,
  };
  printDialogVisible.value = true;
};

let paymentsRequestSeq = 0;

const loadPayments = async () => {
  const requestSeq = ++paymentsRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      paymentNumber: searchForm.paymentNumber,
      supplierName: searchForm.supplierName,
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

    const response = await financeApi.getPayments(params);
    if (requestSeq !== paymentsRequestSeq) return;
    const parsed = parsePaginatedData(response);
    paymentList.value = parsed.list;
    total.value = parsed.total;

    if (paymentList.value.length > 0) {
      if (!selectedPayment.value || !paymentList.value.some((p) => p.id === selectedPayment.value.id)) {
        selectedPayment.value = paymentList.value[0];
        nextTick(() => {
          paymentTableRef.value?.setCurrentRow?.(paymentList.value[0]);
        });
      }
    } else {
      selectedPayment.value = null;
    }
  } catch (error) {
    if (requestSeq !== paymentsRequestSeq) return;
    console.error('获取付款记录列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取付款记录列表失败'));
  } finally {
    if (requestSeq === paymentsRequestSeq) {
      loading.value = false;
    }
  }
};

const loadInvoiceOptions = async () => {
  try {
    const response = await financeApi.getUnpaidAPInvoices();
    invoiceOptions.value = parseListData(response, { enableLog: false });
  } catch (error) {
    console.error('加载发票列表失败:', error);
    ElMessage.error('加载发票列表失败');
    invoiceOptions.value = [];
  }
};

const loadBankAccountOptions = async () => {
  if (bankAccountsLoading.value) return;
  bankAccountsLoading.value = true;
  bankAccountsError.value = '';
  try {
    bankAccountOptions.value = await loadSettlementBankAccounts(financeApi);
  } catch (error) {
    console.error('加载银行账户列表失败:', error);
    ElMessage.error('加载银行账户列表失败');
    bankAccountOptions.value = [];
    bankAccountsError.value = getApiErrorMessage(error, '银行账户加载失败，请重试');
  } finally {
    bankAccountsLoading.value = false;
  }
};

const handleInvoiceChange = async () => {
  paymentForm.approvalId = null;
  const request = ++invoiceRequest;
  const invoiceId = paymentForm.invoiceId;
  loadedInvoiceId.value = null;
  invoiceLoading.value = Boolean(invoiceId);
  paymentForm.invoiceNumber = '';
  paymentForm.supplierName = '';
  paymentForm.invoiceAmount = '';
  paymentForm.paidAmount = '';
  paymentForm.balance = '';
  paymentForm.balanceValue = 0;
  paymentForm.amount = 0;
  Object.assign(paymentForm, { currencyCode: 'CNY', exchangeRate: 1, bankAccountId: null });
  if (!invoiceId) return;

  try {
    const response = await financeApi.getAPInvoice(invoiceId);
    if (request !== invoiceRequest || invoiceId !== paymentForm.invoiceId) return;
    const invoice = response.data;
    const amount = Number(invoice.totalAmount ?? invoice.amount);
    const paidAmount = Number(invoice.paidAmount ?? 0);
    const balance = Number(
      invoice.balanceAmount ?? invoice.balance ?? Math.round((amount - paidAmount) * 100) / 100
    );
    if (![amount, paidAmount, balance].every(Number.isFinite)) throw new Error('发票金额数据无效');

    Object.assign(paymentForm, settlementCurrencyFields(invoice));
    paymentForm.paymentMethod = 'bank_transfer';
    paymentForm.invoiceNumber = invoice.invoiceNumber;
    paymentForm.supplierName = invoice.supplierName;
    paymentForm.invoiceAmount = formatSettlementAmount(amount, paymentForm);
    paymentForm.paidAmount = formatSettlementAmount(paidAmount, paymentForm);
    paymentForm.balance = formatSettlementAmount(balance, paymentForm);
    paymentForm.balanceValue = balance;
    paymentForm.amount = balance;
    loadedInvoiceId.value = invoiceId;
  } catch (error) {
    if (request !== invoiceRequest) return;
    console.error('获取发票详情失败:', error);
    ElMessage.error('获取发票详情失败');
  } finally {
    if (request === invoiceRequest) invoiceLoading.value = false;
  }
};

const searchPayments = () => {
  currentPage.value = 1;
  loadPayments();
};

const resetSearch = () => {
  searchForm.paymentNumber = '';
  searchForm.supplierName = '';
  searchForm.dateRange = [];
  searchForm.paymentMethod = '';
  searchForm.status = '';
  searchPayments();
};

const getStatusType = (status) => getCommonStatusColor(status) || 'info';
const getStatusText = (status) => getCommonStatusText(status) || status;

const handleViewDetail = async (row) => {
  if (!row?.id || detailLoading.value) return;

  const isCurrent = detailRequests.start('detail');
  detailLoading.value = true;
  detailDialogVisible.value = true;
  try {
    const response = await financeApi.getPayment(row.id);
    if (!isCurrent()) return;
    detailData.value = response.data;
    selectedPayment.value = row;
    setCurrentViewPayment(row);
    detailLoadedForSession = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取付款记录详情失败:', error);
    ElMessage.error('获取付款记录详情失败');
    if (!detailLoadedForSession) detailDialogVisible.value = false;
  } finally {
    if (isCurrent()) detailLoading.value = false;
  }
};

const handleViewPrevious = () => {
  if (previousViewPayment.value) handleViewDetail(previousViewPayment.value);
};

const handleViewNext = () => {
  if (nextViewPayment.value) handleViewDetail(nextViewPayment.value);
};

const paymentViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewPayment.value,
  hasNext: hasNextViewPayment.value,
  loading: detailLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

const handleVoid = (row) => {
  if (voidLoading.value) return;
  voidForm.id = row.id;
  voidForm.paymentNumber = row.paymentNumber;
  voidForm.amount = formatSettlementAmount(row.amount, row);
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
    await financeApi.voidPayment(id, { voidReason });
    ElMessage.success('付款记录已成功作废');
    voidDialogVisible.value = false;
    loadPayments();
    if (detailDialogVisible.value && detailData.value?.id === id) {
      handleViewDetail({ id });
    }
  } catch (error) {
    console.error('作废付款记录失败:', error);
    ElMessage.error(getApiErrorMessage(error, '作废付款记录失败'));
  } finally {
    voidLoading.value = false;
  }
};

const handlePaymentMethodChange = () => {
  if (paymentForm.paymentMethod === 'cash') {
    paymentForm.bankAccountId = null;
  }
};

const jumpToInvoice = (row) => {
  if (row.invoiceNumber) {
    router.push({
      path: '/finance/ap/invoices',
      query: { invoiceNumber: row.invoiceNumber },
    });
  }
};

const jumpToInvoiceFromDetail = () => {
  const invoiceNumber = detailData.value.invoiceNumber;
  if (invoiceNumber) {
    detailDialogVisible.value = false;
    router.push({
      path: '/finance/ap/invoices',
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
  dialogTitle.value = '例外付款录入';
  resetPaymentForm();
  loadInvoiceOptions();
  loadBankAccountOptions();
  dialogVisible.value = true;
};

const savePayment = async () => {
  if (!paymentFormRef.value || saveLoading.value || invoiceLoading.value) return;
  if (!loadedInvoiceId.value || loadedInvoiceId.value !== paymentForm.invoiceId) {
    ElMessage.warning('请重新选择发票并等待详情加载完成');
    return;
  }
  const settlementError = settlementValidationError(paymentForm, bankAccountOptions.value);
  if (settlementError) {
    ElMessage.warning(settlementError);
    return;
  }
  saveLoading.value = true;

  try {
    const valid = await paymentFormRef.value.validate().catch(() => false);
    if (!valid) return;
    const data = {
      id: paymentForm.id,
      paymentNumber: paymentForm.paymentNumber,
      invoiceId: paymentForm.invoiceId,
      paymentDate: paymentForm.paymentDate,
      amount: paymentForm.amount,
      currencyCode: paymentForm.currencyCode,
      exchangeRate: paymentForm.exchangeRate,
      paymentMethod: paymentForm.paymentMethod,
      notes: paymentForm.notes,
      bankAccountId: paymentForm.bankAccountId,
      referenceNumber: paymentForm.referenceNumber,
      ...(paymentForm.approvalId ? { approvalId: paymentForm.approvalId } : {}),
    };

    await settlementRequest.submit(data, financeApi.createPayment, paymentForm, bankAccountOptions.value);
    ElMessage.success('添加成功');
    dialogVisible.value = false;
    loadPayments();
  } catch (error) {
    console.error('保存付款记录失败:', error);
    ElMessage.error(getApiErrorMessage(error, '保存付款记录失败'));
  } finally {
    saveLoading.value = false;
  }
};

const resetPaymentForm = () => {
  invoiceRequest += 1;
  invoiceLoading.value = false;
  loadedInvoiceId.value = null;
  paymentForm.id = null;
  paymentForm.paymentNumber = '';
  paymentForm.invoiceId = null;
  paymentForm.invoiceNumber = '';
  paymentForm.supplierName = '';
  paymentForm.invoiceAmount = '';
  paymentForm.paidAmount = '';
  paymentForm.balance = '';
  paymentForm.balanceValue = 0;
  paymentForm.paymentDate = formatLocalDate(new Date());
  paymentForm.amount = 0;
  paymentForm.approvalId = null;
  Object.assign(paymentForm, { currencyCode: 'CNY', exchangeRate: 1, bankAccountId: null });
  paymentForm.paymentMethod = 'bank_transfer';
  paymentForm.notes = '';
  paymentForm.bankAccountId = null;
  paymentForm.referenceNumber = '';

  if (paymentFormRef.value) {
    paymentFormRef.value.resetFields();
  }
};

const handleSizeChange = (val) => {
  pageSize.value = val;
  currentPage.value = 1;
  loadPayments();
};

const handleCurrentChange = (val) => {
  currentPage.value = val;
  loadPayments();
};

let activatedOnce = false;

onMounted(() => {
  try {
    settlementRecoveryVisible.value = Boolean(settlementRequest.restore());
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '读取待核对登记失败'));
  }
  if (route.query.invoiceNumber) {
    currentInvoiceFilter.value = String(route.query.invoiceNumber);
  }
  loadPayments();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadPayments();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(paymentList, paymentTableRef)
const batchActions = createFinanceBatchActions('apPayments', financeApi)
</script>

<style scoped>
.payments-container {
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
.payments-container .journal-toolbar,
.journal-heading,
.journal-actions,
.journal-selection,
.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.payments-container .journal-toolbar {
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

.payments-container :deep(.journal-table.el-table) {
  border-radius: 0;
  font-variant-numeric: tabular-nums;
  --erp-table-fixed-current-bg: var(--color-primary);
}

.payments-container :deep(.journal-table .el-table__header th.el-table__cell) {
  padding: 4px 0 !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  color: var(--color-text-primary) !important;
}

.payments-container :deep(.journal-table .el-table__body td.el-table__cell) {
  padding: 2px 0 !important;
  font-size: 12px !important;
  color: var(--color-primary-text, var(--color-primary)) !important;
  transition: none !important;
}

.payments-container :deep(.journal-table .cell) {
  padding: 0 6px;
  line-height: 24px;
}

.payments-container :deep(.journal-table .el-table__row) {
  cursor: pointer;
}

.payments-container :deep(.journal-table .el-table__body tr.current-row > td.el-table__cell) {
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
