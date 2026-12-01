<!--
/**
 * BankAccounts.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page bank-accounts-container">
    <PageHeader title="银行账户" subtitle="管理银行账户信息">
      <template #actions>
<el-button v-permission="'finance:cash:create'" type="primary" :icon="Plus" @click="showAddDialog">新增账户</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      @search="searchAccounts"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="账户名称">
          <el-input  v-model="searchForm.accountName" placeholder="输入账户名称" clearable ></el-input>
        </el-form-item>
        <el-form-item label="开户银行">
          <el-input  v-model="searchForm.bankName" placeholder="输入开户银行" clearable ></el-input>
        </el-form-item>
        <el-form-item label="账户状态">
          <el-select  v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="正常" value="active"></el-option>
            <el-option label="冻结" value="frozen"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ accountStats.totalAccounts }}</div>
        <div class="stat-label">账户总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ accountStats.activeAccounts }}</div>
        <div class="stat-label">正常账户</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ accountStats.hasMixedCurrencies ? accountStats.currencySummaryText : formatCurrency(accountStats.totalBalance) }}</div>
        <div class="stat-label">{{ accountStats.hasMixedCurrencies ? '分币种账户余额' : '账户总余额' }}</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">
          {{ formatCurrency((accountStats.totalInLastMonth || 0) - (accountStats.totalOutLastMonth || 0)) }}
        </div>
        <div class="stat-label">本月收支净额</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>银行账户序时台账</strong>
          <TableInteractionHelp content="序时管理银行账户资金状况与收支变动。单击行选中账户，双击查看交易明细" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:cash:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="showAddDialog"
            >
              新增账户
            </el-button>
            <el-button
              v-if="selectedAccount && selectedAccount.id"
              v-permission="'finance:cash:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedAccount)"
            >
              编辑账户
            </el-button>
            <el-button
              v-if="selectedAccount && selectedAccount.id"
              type="success"
              plain
              size="small"
              :icon="List"
              @click="showTransactions(selectedAccount)"
            >
              交易明细
            </el-button>
            <el-button
              v-if="selectedAccount && selectedAccount.id"
              v-permission="'finance:cash:update'"
              :type="selectedAccount.status === 'active' ? 'danger' : 'success'"
              :loading="statusLoading"
              plain
              size="small"
              :icon="selectedAccount.status === 'active' ? Lock : Unlock"
              @click="toggleAccountStatus(selectedAccount)"
            >
              {{ selectedAccount.status === 'active' ? '冻结账户' : '激活账户' }}
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadAccounts"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadAccounts"
            :loading="loading || saveLoading || statusLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || statusLoading) || busy" @click="loadAccounts">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedAccount && selectedAccount.id">
            <span>已选账户：<strong>{{ selectedAccount.accountName }}</strong></span>
            <span>账号：<strong>{{ maskBankAccount(selectedAccount.accountNumber) }}</strong></span>
            <span>开户银行：<strong>{{ selectedAccount.bankName }}</strong></span>
            <span>网点：<strong>{{ selectedAccount.branchName || '-' }}</strong></span>
            <span>币种：<strong>{{ getCurrencyText(selectedAccount.currency) }}</strong></span>
            <span>
              当前余额：
              <strong :class="{ 'negative-value': selectedAccount.balance < 0 }">
                {{ formatAccountAmount(selectedAccount.balance, selectedAccount.currency) }}
              </strong>
            </span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedAccount.status)" size="small">
                {{ getStatusText(selectedAccount.status) }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 个银行账户</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="accountTableRef"
          :data="accountList"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column prop="accountName" label="账户名称" min-width="130" show-overflow-tooltip />
          <el-table-column prop="accountNumber" label="账号" min-width="180" show-overflow-tooltip>
            <template #default="scope">
              {{ maskBankAccount(scope.row.accountNumber) }}
            </template>
          </el-table-column>
          <el-table-column prop="bankName" label="开户银行" min-width="160" show-overflow-tooltip />
          <el-table-column prop="branchName" label="开户网点" min-width="160" show-overflow-tooltip />
          <el-table-column prop="accountType" label="账户类型" width="100" align="center" />
          <el-table-column prop="currency" label="币种" width="80" align="center">
            <template #default="scope">
              {{ getCurrencyText(scope.row.currency) }}
            </template>
          </el-table-column>
          <el-table-column prop="balance" label="当前余额" width="150" align="right">
            <template #default="scope">
              <span :class="{ 'negative-value': scope.row.balance < 0 }">
                {{ formatAccountAmount(scope.row.balance, scope.row.currency) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="openDate" label="开户日期" width="110" align="center" />
          <el-table-column prop="status" label="账户状态" width="90" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" size="small">
                {{ getStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="lastTransactionDate" label="最后交易日期" width="120" align="center" />

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页账户汇总：</span>
        <span>本页账户 <strong>{{ pageTotals.count }} 个</strong></span>
        <span>当前余额合计 <strong>{{ pageTotals.mixed ? pageTotals.byCurrencyText : formatAccountAmount(pageTotals.balance, pageTotals.singleCurrency) }}</strong></span>
        <span>正常账户 <strong>{{ pageTotals.activeCount }} 个</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          :page-sizes="PAGE_SIZE_OPTIONS"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="total"
          :page-size="pageSize"
          :current-page="currentPage"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 添加/编辑账户对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
      :show-close="!saveLoading"
      :title="dialogTitle"
      mode="form"
      width="600px"
    >
      <el-form :model="accountForm" :rules="accountRules" ref="accountFormRef" label-width="100px">
        <el-form-item label="账户名称" prop="accountName">
          <el-input v-model="accountForm.accountName" placeholder="请输入账户名称"></el-input>
        </el-form-item>
        <el-form-item label="账号" prop="accountNumber">
          <el-input v-model="accountForm.accountNumber" placeholder="请输入银行账号"></el-input>
        </el-form-item>
        <el-form-item label="开户银行" prop="bankName">
          <el-input v-model="accountForm.bankName" placeholder="请输入开户银行名称"></el-input>
        </el-form-item>
        <el-form-item label="开户网点" prop="branchName">
          <el-input v-model="accountForm.branchName" placeholder="请输入开户网点名称"></el-input>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="币种" prop="currency">
              <el-select v-model="accountForm.currency" placeholder="请选择币种" class="w-full">
                <el-option label="人民币" value="CNY"></el-option>
                <el-option label="美元" value="USD"></el-option>
                <el-option label="欧元" value="EUR"></el-option>
                <el-option label="日元" value="JPY"></el-option>
                <el-option label="英镑" value="GBP"></el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="初始余额" prop="initialBalance">
              <el-input-number
                v-model="accountForm.initialBalance"
                :precision="2"
                :step="1000"
                class="w-full"
                :disabled="!isNewAccount"
              ></el-input-number>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="建档日期">
              <el-input :model-value="isNewAccount ? '保存时自动记录' : (accountForm.openDate || '-')" disabled />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="账户状态" prop="status">
              <el-select v-model="accountForm.status" placeholder="请选择状态" class="w-full">
                <el-option label="正常" value="active"></el-option>
                <el-option label="冻结" value="frozen"></el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="账户类型" prop="accountType">
          <el-select v-model="accountForm.accountType" placeholder="请选择账户类型" class="w-full">
            <el-option label="活期" value="活期"></el-option>
            <el-option label="定期" value="定期"></el-option>
            <el-option label="信用卡" value="信用卡"></el-option>
            <el-option label="其他" value="其他"></el-option>
          </el-select>
        </el-form-item>

        <el-form-item label="备注" prop="notes">
          <el-input
            v-model="accountForm.notes"
            type="textarea"
            :rows="2"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="isNewAccount ? 'finance:cash:create' : 'finance:cash:update'" type="primary" @click="saveAccount" :loading="saveLoading">确认</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 交易明细对话框 -->
    <AppDialog
      v-model="transactionsDialogVisible"
      :title="`${transactionAccount.accountName || ''} - 交易明细`"
      mode="view"
      content-width="wide"
      :detail-navigation="accountTransactionsNavigation"
      :detail-loading="transactionsLoading"
      :detail-record="transactionAccount"
      @closed="!transactionsDialogVisible && clearTransactions()"
    >
      <div class="transaction-filters">
        <el-form :inline="true" class="search-form" :model="transactionSearchForm">
          <el-form-item label="日期范围">
            <el-date-picker
              v-model="transactionSearchForm.dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              format="YYYY-MM-DD"
              value-format="YYYY-MM-DD"
            ></el-date-picker>
          </el-form-item>
          <el-form-item label="交易类型">
            <el-select  v-model="transactionSearchForm.type" placeholder="全部" clearable>
              <el-option label="存款" value="存款"></el-option>
              <el-option label="取款" value="取款"></el-option>
              <el-option label="转入" value="转入"></el-option>
              <el-option label="转出" value="转出"></el-option>
              <el-option label="利息" value="利息"></el-option>
              <el-option label="费用" value="费用"></el-option>
            </el-select>
          </el-form-item>
          <el-form-item>
            <el-button type="primary" @click="searchTransactions">查询</el-button>
            <el-button v-permission="'finance:cash:export'" type="success" @click="exportTransactions">导出</el-button>
            <el-button v-permission="'finance:cash:reconcile'" type="warning" @click="goToReconciliation">去对账</el-button>
            <el-button @click="goToTransactions">交易管理</el-button>
          </el-form-item>
        </el-form>
      </div>

      <el-table
        :data="transactionsList"
        class="w-full"
        border
        :aria-busy="transactionsLoading"
        :max-height="450"
        show-overflow-tooltip
      >
        <el-table-column prop="transactionDate" label="交易日期" width="100"></el-table-column>
        <el-table-column label="交易类型" width="90">
          <template #default="scope">
            <el-tag
              :type="getTransactionTagType(scope.row.transactionType)"
            >
              {{ scope.row.transactionType }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="amount" label="交易金额" width="130">
          <template #default="scope">
            <span :class="[getAmountClass(scope.row.transactionType, scope.row.amount)]">
              {{ formatCurrency(scope.row.amount) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column prop="description" label="交易描述" min-width="200" show-overflow-tooltip></el-table-column>
        <el-table-column prop="referenceNumber" label="参考号" width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="isReconciled" label="对账状态" width="90">
          <template #default="scope">
            <el-tag :type="scope.row.isReconciled ? 'success' : 'info'">
              {{ scope.row.isReconciled ? '已对账' : '未对账' }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination :page-sizes="PAGE_SIZE_OPTIONS"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="transactionsTotal"
          :current-page="transactionsCurrentPage"
          :page-size="transactionsPageSize"
          @size-change="handleTransactionsSizeChange"
          @current-change="handleTransactionsPageChange"
        >
        </el-pagination>
      </div>
        </AppDialog>
  </div>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { parsePaginatedData, parseDataObject } from '@/utils/responseParser'
import { getCommonStatusText, getCommonStatusColor } from '@/constants/systemConstants'
import { formatCurrency, formatLocalDate, maskBankAccount } from '@/utils/format'

import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, Edit, List, Lock, Unlock, Refresh } from '@element-plus/icons-vue';
import { useRouter } from 'vue-router';
import { financeApi } from '@/api';
import { downloadBlobResponse } from '@/utils/blobDownload';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { getApiErrorMessage } from '@/utils/errorHandler';


const loading = ref(false);
const accountList = ref([]);
const accountTableRef = ref(null);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(10));

const searchForm = reactive({ accountName: '', bankName: '', status: '' });

const dialogTitle = ref('新增银行账户');
const dialogVisible = ref(false);
const isNewAccount = ref(true);
const saveLoading = ref(false);
const statusLoading = ref(false);
const accountFormRef = ref(null);

const accountForm = reactive({
  id: null, accountName: '', accountNumber: '', bankName: '', branchName: '',
  currency: 'CNY', accountType: '活期', initialBalance: 0, balance: 0,
  openDate: formatLocalDate(new Date()),
  status: 'active', notes: '', lastTransactionDate: ''
});

const accountRules = {
  accountName: [{ required: true, message: '请输入账户名称', trigger: 'blur' }],
  accountNumber: [{ required: true, message: '请输入银行账号', trigger: 'blur' }],
  bankName: [{ required: true, message: '请输入开户银行', trigger: 'blur' }],
  currency: [{ required: true, message: '请选择币种', trigger: 'change' }],
  accountType: [{ required: true, message: '请选择账户类型', trigger: 'change' }],
};

const selectedAccount = ref({});
const transactionAccount = ref({});
let transactionsLoadedForSession = false;
const transactionsDialogVisible = ref(false);
const transactionsLoading = ref(false);
const transactionsList = ref([]);
const transactionsTotal = ref(0);
const transactionsCurrentPage = ref(1);
const transactionsPageSize = ref(20);
const transactionSearchForm = reactive({ dateRange: null, type: '' });
const transactionRequests = usePageRequestScope({
  onLeave: () => { transactionsDialogVisible.value = false; },
});
watch(transactionsDialogVisible, (visible) => {
  if (!visible) {
    transactionRequests.start('transactions');
    transactionsLoading.value = false;
    transactionsLoadedForSession = false;
  }
}, { flush: 'sync' });
const clearTransactions = () => { transactionsList.value = []; transactionsTotal.value = 0; transactionAccount.value = {}; };

const {
  previousItem: previousAccount,
  nextItem: nextAccount,
  hasPrevious: hasPreviousAccount,
  hasNext: hasNextAccount,
  setCurrentItem: setCurrentAccount,
} = useListDetailNavigation(accountList);
const accountTransactionsNavigation = computed(() => ({
  hasPrevious: hasPreviousAccount.value,
  hasNext: hasNextAccount.value,
  loading: transactionsLoading.value,
  previous: () => previousAccount.value && showTransactions(previousAccount.value),
  next: () => nextAccount.value && showTransactions(nextAccount.value),
}));

const accountStats = reactive({
  totalAccounts: 0, activeAccounts: 0, totalBalance: 0,
  totalInLastMonth: 0, totalOutLastMonth: 0,
  hasMixedCurrencies: false, currencySummaryText: ''
});

const CURRENCY_SYMBOL_MAP = { CNY: '¥', USD: '$', EUR: '€', JPY: '¥', GBP: '£' };
const formatAccountAmount = (amount, currency = 'CNY') => {
  const code = String(currency || 'CNY').toUpperCase();
  const symbol = CURRENCY_SYMBOL_MAP[code] || `${code} `;
  return formatCurrency(amount, symbol);
};

const getTransactionTagType = (type) => {
  const typeMap = { '存款': 'success', '转入': 'success', '利息': 'success', '取款': 'danger', '转出': 'danger', '费用': 'warning' };
  return typeMap[type] || 'info';
};

// 获取金额的样式类
const getAmountClass = (type) => {
  if (['存款', '转入', '利息'].includes(type)) {
    return 'positive-value';
  } else if (['取款', '转出', '费用'].includes(type)) {
    return 'negative-value';
  }
  return '';
};

// 获取币种文本
const getCurrencyText = (currency) => {
  const currencyMap = {
    CNY: '人民币',
    USD: '美元',
    EUR: '欧元',
    JPY: '日元',
    GBP: '英镑'
  };
  return currencyMap[currency] || currency;
};

// 获取状态类型
const getStatusType = (status) => {
  return getCommonStatusColor(status);
};

// 获取状态文本
const getStatusText = (status) => {
  return getCommonStatusText(status);
};

const pageTotals = computed(() => {
  const list = accountList.value || []
  const byCurrency = new Map()
  let count = 0
  let balance = 0
  let activeCount = 0
  for (const row of list) {
    count += 1
    const amt = Number(row.balance || 0)
    const cur = String(row.currency || 'CNY').toUpperCase()
    balance = Math.round((balance + amt) * 100) / 100
    byCurrency.set(cur, Math.round(((byCurrency.get(cur) || 0) + amt) * 100) / 100)
    if (row.status === 'active') activeCount += 1
  }
  const currencies = [...byCurrency.keys()]
  const mixed = currencies.length > 1
  const singleCurrency = currencies[0] || 'CNY'
  const byCurrencyText = [...byCurrency.entries()]
    .map(([cur, val]) => formatAccountAmount(val, cur))
    .join(' / ')
  return { count, balance, activeCount, mixed, singleCurrency, byCurrencyText }
});

const handleRowSelect = (row) => {
  selectedAccount.value = row || {}
};

const handleRowClick = (row) => {
  selectedAccount.value = row || {}
};

const handleRowDblClick = (row) => {
  selectedAccount.value = row || {}
  if (row && row.id) {
    showTransactions(row)
  }
};

// 加载账户列表
let accountsRequestSeq = 0;
const loadAccounts = async () => {
  const requestSeq = ++accountsRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      accountName: searchForm.accountName,
      bankName: searchForm.bankName,
      status: searchForm.status
    };

    const response = await financeApi.getBankAccounts(params);
    if (requestSeq !== accountsRequestSeq) return;
    // 使用统一的响应解析工具
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    accountList.value = list.map(account => ({
      id: account.id,
      accountName: account.accountName || '',
      accountNumber: account.accountNumber || '',
      bankName: account.bankName || '',
      branchName: account.branchName || '',
      accountType: account.accountType || account.purpose || '活期',
      currency: account.currency || 'CNY',
      balance: account.balance || 0,
      initialBalance: account.initialBalance || 0,
      openDate: account.openDate || '',
      status: account.status || 'active',
      notes: account.notes || '',
      lastTransactionDate: account.lastTransactionDate || ''
    }));

    total.value = totalCount;
    if (selectedAccount.value?.id) {
      const found = accountList.value.find(item => item.id === selectedAccount.value.id);
      selectedAccount.value = found || {};
    }

    // 加载账户统计
    loadAccountsStats();
  } catch (error) {
    if (requestSeq !== accountsRequestSeq) return;
    console.error('加载银行账户列表失败:', error);
    ElMessage.error('加载银行账户列表失败');
    accountList.value = [];
    total.value = 0;
  } finally {
    if (requestSeq === accountsRequestSeq) {
      loading.value = false;
    }
  }
};

// 加载账户统计信息
const loadAccountsStats = async () => {
  try {
    const response = await financeApi.getBankAccountsStats();
    // 使用统一的响应解析工具
    const stats = parseDataObject(response, { enableLog: false }) || {};
    const currencyStats = Array.isArray(stats.currencyStats) ? stats.currencyStats : [];
    const hasMixedCurrencies = currencyStats.length > 1;
    const currencySummaryText = hasMixedCurrencies
      ? currencyStats
          .map((item) =>
            formatAccountAmount(
              item.totalBalance ?? item.total_balance ?? 0,
              item.currencyCode ?? item.currency_code ?? 'CNY'
            )
          )
          .join(' / ')
      : '';
    Object.assign(accountStats, {
      totalAccounts: stats.totalAccounts || 0,
      activeAccounts: stats.activeAccounts || 0,
      totalBalance: stats.totalBalance || 0,
      totalInLastMonth: stats.totalInLastMonth || 0,
      totalOutLastMonth: stats.totalOutLastMonth || 0,
      hasMixedCurrencies,
      currencySummaryText,
    });
  } catch (error) {
    console.error('加载账户统计信息失败:', error);
  }
};

// 搜索账户
const searchAccounts = () => {
  currentPage.value = 1;
  loadAccounts();
};

// 重置搜索条件
const resetSearch = () => {
  searchForm.accountName = '';
  searchForm.bankName = '';
  searchForm.status = '';
  searchAccounts();
};

// 新增账户
const showAddDialog = () => {
  dialogTitle.value = '新增银行账户';
  resetAccountForm();
  isNewAccount.value = true;
  dialogVisible.value = true;
};

// 编辑账户
const handleEdit = (row) => {
  dialogTitle.value = '编辑银行账户';
  resetAccountForm();

  // 填充表单数据
  Object.assign(accountForm, row);
  isNewAccount.value = false;

  dialogVisible.value = true;
};

// 切换账户状态
const toggleAccountStatus = async (row) => {
  if (!row?.id || statusLoading.value) return;
  const action = row.status === 'active' ? '冻结' : '激活';
  const newStatus = row.status === 'active' ? 'frozen' : 'active';
  statusLoading.value = true;
  try {
    await ElMessageBox.confirm(`确认要${action}该银行账户吗？`, '提示', {
      confirmButtonText: '确认', cancelButtonText: '取消', type: 'warning'
    });
    await financeApi.updateBankAccountStatus(row.id, { status: newStatus });
    row.status = newStatus;
    ElMessage.success(`账户${action}成功`);
    await loadAccounts();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, `${action}账户失败`));
    }
  } finally {
    statusLoading.value = false;
  }
};

// 保存账户
const saveAccount = async () => {
  if (!accountFormRef.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    if (!(await accountFormRef.value.validate().catch(() => false))) return;
        // 准备提交的数据，将前端字段名转换为后端所需字段名
        const data = {
          account_name: accountForm.accountName,
          account_number: accountForm.accountNumber,
          bank_name: accountForm.bankName,
          branch_name: accountForm.branchName,
          currency_code: accountForm.currency,
          account_type: accountForm.accountType || '活期',
          is_active: accountForm.status === 'active',
          notes: accountForm.notes
        };
        if (isNewAccount.value) data.initial_balance = accountForm.initialBalance;

        if (accountForm.id) {
          // 更新
          await financeApi.updateBankAccount(accountForm.id, data);
          ElMessage.success('更新成功');
        } else {
          // 新增
          await financeApi.createBankAccount(data);
          ElMessage.success('添加成功');
        }
        dialogVisible.value = false;
        await loadAccounts();
  } catch (error) {
    console.error('保存银行账户失败:', error);
    ElMessage.error(getApiErrorMessage(error, '保存银行账户失败'));
  } finally {
    saveLoading.value = false;
  }
};

// 查看交易明细
const showTransactions = (row) => {
  if (!row?.id) return;
  transactionsDialogVisible.value = true;
  return loadTransactions(row, true);
};

// 加载交易明细
const loadTransactions = async (account = transactionAccount.value, reset = false) => {
  if (!account?.id) return;

  const isCurrent = transactionRequests.start('transactions');
  transactionsLoading.value = true;
  try {
    const params = {
      accountId: account.id,
      page: reset ? 1 : transactionsCurrentPage.value,
      limit: transactionsPageSize.value
    };

    if (!reset && transactionSearchForm.dateRange && transactionSearchForm.dateRange.length === 2) {
      params.startDate = transactionSearchForm.dateRange[0];
      params.endDate = transactionSearchForm.dateRange[1];
    }

    if (!reset && transactionSearchForm.type) {
      params.transactionType = transactionSearchForm.type;
    }

    const response = await financeApi.bankTransactions.getList(params);
    if (!isCurrent()) return;
    // 使用统一的响应解析工具
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    transactionsList.value = list;
    transactionsTotal.value = totalCount;
    transactionAccount.value = account;
    selectedAccount.value = account;
    setCurrentAccount(account);
    transactionsLoadedForSession = true;
    if (reset) {
      transactionSearchForm.dateRange = null;
      transactionSearchForm.type = '';
      transactionsCurrentPage.value = 1;
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('加载交易明细失败:', error);
    ElMessage.error('加载交易明细失败');
    if (!transactionsLoadedForSession) transactionsDialogVisible.value = false;
  } finally {
    if (isCurrent()) transactionsLoading.value = false;
  }
};

// 搜索交易明细
const searchTransactions = () => {
  transactionsCurrentPage.value = 1;
  loadTransactions();
};

// 导出交易明细
const exportingTransactions = ref(false);
const exportTransactions = async () => {
  if (!transactionAccount.value.id || transactionsLoading.value || exportingTransactions.value) return;

  exportingTransactions.value = true;
  try {
    const params = { accountId: transactionAccount.value.id };
    if (transactionSearchForm.dateRange && transactionSearchForm.dateRange.length === 2) {
      params.startDate = transactionSearchForm.dateRange[0];
      params.endDate = transactionSearchForm.dateRange[1];
    }
    if (transactionSearchForm.type) {
      params.type = transactionSearchForm.type;
    }

    const response = await financeApi.bankTransactions.export(params);
    downloadBlobResponse(response, `银行账户交易明细_${formatLocalDate(new Date())}.xlsx`);
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出银行交易明细失败:', error);
    ElMessage.error(getApiErrorMessage(error, '导出银行交易明细失败'));
  } finally {
    exportingTransactions.value = false;
  }
};

// 重置账户表单
const resetAccountForm = () => {
  accountForm.id = null;
  accountForm.accountName = '';
  accountForm.accountNumber = '';
  accountForm.bankName = '';
  accountForm.branchName = '';
  accountForm.currency = 'CNY';
  accountForm.accountType = '活期';
  accountForm.initialBalance = 0;
  accountForm.balance = 0;
  accountForm.openDate = formatLocalDate(new Date());
  accountForm.status = 'active';
  accountForm.notes = '';
  accountForm.lastTransactionDate = '';

  // 清除校验
  if (accountFormRef.value) {
    accountFormRef.value.resetFields();
  }
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadAccounts();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadAccounts();
};

const handleTransactionsSizeChange = (size) => {
  transactionsPageSize.value = size;
  transactionsCurrentPage.value = 1;
  loadTransactions();
};

const handleTransactionsPageChange = (page) => {
  transactionsCurrentPage.value = page;
  loadTransactions();
};

// 页面跳转
const router = useRouter();

const goToReconciliation = () => {
  transactionsDialogVisible.value = false;
  router.push({
    path: '/finance/cash/reconciliation',
    query: { accountId: transactionAccount.value.id }
  });
};

const goToTransactions = () => {
  transactionsDialogVisible.value = false;
  router.push({
    path: '/finance/cash/bank-transactions',
    query: { accountId: transactionAccount.value.id }
  });
};

// 页面加载时执行
let activatedOnce = false;
onMounted(() => {
  loadAccounts();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadAccounts();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(accountList, accountTableRef)
const batchActions = createFinanceBatchActions('bankAccounts', financeApi)
</script>

<style scoped>
/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 12px 0;
}

.stat-value {
  font-size: 20px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  line-height: 1.3;
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.journal-card {
  margin-bottom: 16px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 4px;
  margin-bottom: 12px;
  gap: 12px;
}

.journal-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.journal-heading strong {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.journal-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.journal-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.journal-selection {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  align-items: center;
  padding: 8px 12px;
  background: var(--color-primary-light-9, #f0f7ff);
  border-left: 4px solid var(--el-color-primary);
  border-radius: 0 4px 4px 0;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
}

.journal-totals {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: center;
  padding: 10px 16px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  margin-top: 12px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.pagination-wrapper {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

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

.negative-value {
  color: var(--color-danger);
}

.positive-value {
  color: var(--color-success);
}

.transaction-filters {
  margin-bottom: 15px;
}
</style>
