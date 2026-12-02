<!--
/**
 * Reconciliation.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page reconciliation-container">
    <PageHeader title="银行对账" subtitle="银行账户对账与核销">
      <template #actions>
        <el-button
          v-permission="'finance:cash:reconcile'"
          :disabled="!selectedAccount"
          :loading="balanceSheetLoading"
          @click="loadBalanceSheet"
        >
          余额调节表
        </el-button>
        <el-button v-permission="'finance:cash:reconcile'" type="primary" @click="startReconciliation">开始对账</el-button>
        <el-button v-permission="'finance:cash:reconcile'" type="success" @click="importStatement" :disabled="!selectedAccount || !dateRange">导入对账单</el-button>
      </template>
    </PageHeader>

    <!-- 账户选择 -->
    <FinanceQueryCard
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchReconciliation"
      @reset="resetSearch"
    >
      <template #basic>
          <el-form-item label="选择账户">
            <el-select v-model="selectedAccount" placeholder="请选择银行账户" @change="handleAccountChange" :disabled="matchSaving || uploading || cancelLoading || batchBusy">
              <el-option
                v-for="item in accountOptions"
                :key="item.id"
                :label="item.accountName"
                :value="item.id"
              ></el-option>
            </el-select>
          </el-form-item>
      </template>
      <template #advanced>
          <el-form-item label="对账期间">
            <el-date-picker
              v-model="dateRange"
              type="daterange"
              range-separator="至"
              start-placeholder="开始日期"
              end-placeholder="结束日期"
              format="YYYY-MM-DD"
              value-format="YYYY-MM-DD"
              :disabled="!selectedAccount || batchBusy || cancelLoading || matchSaving"
            ></el-date-picker>
          </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 余额调节表（选择账户后即可查看，不必进入对账会话） -->
    <el-card v-if="balanceSheet" class="data-card" shadow="never">
      <template #header>
        <div class="flex-between">
          <span>银行余额调节表 · {{ balanceSheet.account?.name }} · 截至 {{ balanceSheet.asOfDate }}</span>
          <el-button size="small" @click="balanceSheet = null">关闭</el-button>
        </div>
      </template>
      <el-descriptions :column="3" border class="mb-md">
        <el-descriptions-item label="账面余额">
          {{ formatAccountAmount(balanceSheet.bookBalance) }}
        </el-descriptions-item>
        <el-descriptions-item label="对账单余额">
          {{
            balanceSheet.statementBalance == null
              ? '无对账单'
              : formatAccountAmount(balanceSheet.statementBalance)
          }}
        </el-descriptions-item>
        <el-descriptions-item label="未达合计">
          {{ formatAccountAmount(balanceSheet.outstandingSum) }}
        </el-descriptions-item>
        <el-descriptions-item label="调节后差异" :span="3">
          <span
            :class="{
              'text-danger':
                balanceSheet.difference != null && Math.abs(balanceSheet.difference) > 0.01,
            }"
          >
            {{
              balanceSheet.difference == null ? '—' : formatAccountAmount(balanceSheet.difference)
            }}
          </span>
        </el-descriptions-item>
      </el-descriptions>
      <el-table :data="balanceSheet.outstandingItems || []" border size="small" max-height="280" class="journal-table w-full">
        <el-table-column type="selection" width="45" fixed="left" />
        <template #empty>
          <EmptyState description="无未对账流水" :image-size="48" />
        </template>
        <el-table-column prop="date" label="日期" width="110" />
        <el-table-column prop="type" label="类型" width="90" />
        <el-table-column prop="amount" label="金额" width="120" align="right">
          <template #default="{ row }">{{ formatAccountAmount(row.amount) }}</template>
        </el-table-column>
        <el-table-column prop="description" label="摘要" min-width="160" show-overflow-tooltip />
        <el-table-column prop="reference" label="参考号" width="120" show-overflow-tooltip />
      </el-table>
      <p class="text-muted-sm mt-sm">{{ balanceSheet.note }}</p>
    </el-card>

    <div v-if="isReconciling" class="reconciliation-content">
      <!-- 银行对账统计 -->
      <div class="statistics-row">
        <el-card class="stat-card" shadow="hover">
          <div class="stat-value">{{ formatAccountAmount(reconciliationStats.bookBalance) }}</div>
          <div class="stat-label">账面余额</div>
        </el-card>
        <el-card class="stat-card" shadow="hover">
          <div class="stat-value">{{ formatAccountAmount(reconciliationStats.bankBalance) }}</div>
          <div class="stat-label">对账单余额</div>
        </el-card>
        <el-card class="stat-card" shadow="hover">
          <div class="stat-value">{{ formatAccountAmount(reconciliationStats.difference) }}</div>
          <div class="stat-label">调节后差异</div>
        </el-card>
        <el-card class="stat-card" shadow="hover">
          <div class="stat-value">{{ reconciliationStats.unreconciledItems }}</div>
          <div class="stat-label">未对账项目</div>
        </el-card>
      </div>

      <!-- 对账状态 -->
      <el-card class="status-card" v-if="reconciliationStats.difference !== 0 || reconciliationStats.unreconciledItems > 0">
        <el-alert
          title="对账尚未完成"
          type="warning"
          description="存在未核对明细，请检查以下数据。"
          show-icon
        ></el-alert>
      </el-card>

      <el-card class="status-card" v-else>
        <el-alert
          title="账目已平衡"
          type="success"
          description="所有交易记录已核对完毕。"
          show-icon
        ></el-alert>
      </el-card>

      <!-- 标签页 -->
      <el-tabs v-model="activeTab" class="reconciliation-tabs">
        <el-tab-pane label="账面未达账项" name="unreconciled">
          <div class="journal-toolbar">
            <div class="journal-heading">
              <strong>账面未达流水</strong>
              <TableInteractionHelp content="先选择账面流水，再选择对应的银行明细确认匹配" />
            </div>
            <div role="toolbar" aria-label="列表操作" class="journal-actions">
              <el-button
                v-if="selectedUnreconciledItem"
                v-permission="'finance:cash:reconcile'"
                type="primary"
                size="small"
                :icon="Check"
                @click="markAsReconciled(selectedUnreconciledItem)"
              >
                对账所选
              </el-button>
              <el-button
                v-permission="'finance:cash:reconcile'"
                type="info"
                size="small"
                :disabled="selectedUnreconciled.length === 0"
                @click="prepareSelectedMatches"
              >
                <el-icon class="mr-1"><Check /></el-icon>
                选择银行明细匹配 ({{ selectedUnreconciled.length }})
              </el-button>
              <span class="tab-info">共 {{ unreconciledTotal }} 条未对账</span>
            </div>
          </div>
          <el-table
            :data="unreconciledItems"
            border
            stripe
            highlight-current-row
            class="journal-table table-row-click w-full"
            v-loading="loading"
            @selection-change="handleUnreconciledSelect"
            @current-change="handleUnreconciledRowSelect"
            @row-click="handleUnreconciledRowClick"
            @row-dblclick="handleUnreconciledRowDblClick"
          >
            <el-table-column type="selection" width="55"></el-table-column>
            <el-table-column prop="transactionNumber" label="交易编号" width="170" show-overflow-tooltip />
            <el-table-column prop="transactionDate" label="交易日期" width="110" show-overflow-tooltip></el-table-column>
            <el-table-column label="交易类型" width="90">
              <template #default="scope">
                <el-tag
                  :type="getTypeStyle(scope.row.type)"
                  size="small"
                >
                  {{ scope.row.type }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="120" align="right">
              <template #default="scope">
                <span :class="getAmountClass(scope.row.type)">
                  {{ formatAccountAmount(scope.row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="counterparty" label="交易对方" min-width="120" show-overflow-tooltip></el-table-column>
            <el-table-column prop="description" label="交易描述" min-width="180" show-overflow-tooltip></el-table-column>
            <el-table-column prop="referenceNumber" label="参考号" width="110" show-overflow-tooltip></el-table-column>

          </el-table>

          <div class="pagination-container" v-if="unreconciledTotal > 0">
            <el-pagination
              v-model:current-page="unreconciledPage"
              v-model:page-size="unreconciledPageSize"
              :page-sizes="PAGE_SIZE_OPTIONS"
              layout="total, sizes, prev, pager, next, jumper"
              :total="unreconciledTotal"
              @size-change="handleUnreconciledSizeChange"
              @current-change="searchReconciliation"
            />
          </div>
        </el-tab-pane>

        <el-tab-pane label="银行对账单" name="bank_statement">
          <div class="empty-statement">
            <EmptyState v-if="importedStatement.length === 0" description="本期间尚无银行对账单" />
            <el-upload
              class="upload-area"
              action="#"
              :auto-upload="false"
              :on-change="handleFileChange"
              :limit="1"
              :file-list="fileList"
            >
              <template #trigger>
                <el-button type="primary">选择文件</el-button>
              </template>
              <el-button v-permission="'finance:cash:reconcile'" class="ml-sm" type="success" @click="uploadFile" :loading="uploading" :disabled="batchBusy || cancelLoading || matchSaving">上传</el-button>
              <template #tip>
                <div class="el-upload__tip">支持.xlsx, .csv格式，请选择符合模板的银行对账单文件</div>
              </template>
            </el-upload>
          </div>

          <div v-if="importedStatement.length" class="journal-toolbar mt-sm">
            <div class="journal-heading">
              <strong>银行对账单记录</strong>
              <TableInteractionHelp content="单击行选中对账单流水，点击右侧匹配按钮或双击办理核对" />
            </div>
            <div role="toolbar" aria-label="列表操作" class="journal-actions">
              <el-button
                v-if="selectedStatementRow"
                v-permission="'finance:cash:reconcile'"
                :type="selectedStatementRow.status === 'matched' ? 'info' : 'primary'"
                size="small"
                @click="matchTransaction(selectedStatementRow)"
              >
                {{ selectedStatementRow.status === 'matched' ? '查看匹配' : '手动匹配' }}
              </el-button>
            </div>
          </div>

          <el-table
            v-if="importedStatement.length"
            :data="importedStatement"
            row-key="id"
            border
            stripe
            highlight-current-row
            class="journal-table table-row-click w-full"
            @current-change="handleStatementRowSelect"
            @row-click="handleStatementRowClick"
            @row-dblclick="handleStatementRowDblClick"
          >
            <el-table-column type="selection" width="55"></el-table-column>
            <el-table-column prop="referenceNumber" label="银行流水号" width="170" show-overflow-tooltip />
            <el-table-column prop="transactionDate" label="交易日期" width="120"></el-table-column>
            <el-table-column label="交易类型" width="100">
              <template #default="scope">
                <el-tag
                  :type="scope.row.type === 'income' ? 'success' : 'danger'"
                >
                  {{ getTransactionTypeText(scope.row.type) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="120" align="right">
              <template #default="scope">
                <span :class="getAmountClass(scope.row.type)">
                  {{ formatAccountAmount(scope.row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="summary" label="摘要" min-width="200"></el-table-column>
            <el-table-column prop="balance" label="余额" width="120" align="right">
              <template #default="scope">
                {{ formatAccountAmount(scope.row.balance) }}
              </template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="100" align="center">
              <template #default="scope">
                <el-tag :type="scope.row.status === 'matched' ? 'success' : 'info'">
                  {{ scope.row.status === 'matched' ? '已匹配' : '未匹配' }}
                </el-tag>
              </template>
            </el-table-column>

          </el-table>
          <div v-if="statementTotal > 0" class="pagination-container">
            <el-pagination
              v-model:current-page="statementPage" v-model:page-size="statementPageSize"
              :page-sizes="PAGE_SIZE_OPTIONS" :total="statementTotal" layout="total, sizes, prev, pager, next, jumper"
              @current-change="searchReconciliation" @size-change="handleStatementSizeChange"
            />
          </div>
        </el-tab-pane>

        <el-tab-pane label="已对账项目" name="reconciled">
          <div class="journal-toolbar">
            <div class="journal-heading">
              <strong>已完成对账流水</strong>
              <TableInteractionHelp content="展示已核对完成的银行交易，单击选择记录，双击发起取消对账确认" />
            </div>
            <div class="journal-actions" role="toolbar" aria-label="列表操作">
              <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
                <el-button
                  v-if="selectedReconciledItem"
                  v-permission="'finance:cash:reconcile'"
                  type="warning"
                  size="small"
                  @click="cancelReconciliation(selectedReconciledItem)"
                >
                  取消对账
                </el-button>
                <span class="tab-info">共 {{ reconciledTotal }} 条已对账</span>
              </div>
              <BatchActionBar
                v-show="checkedRows.length > 1"
                :rows="checkedRows"
                :actions="batchActions"
                :refresh="searchReconciliation"
                :loading="loading || cancelLoading || matchSaving || uploading"
                @complete="handleBatchComplete"
                @busy-change="onBatchBusyChange"
              />
            </div>
          </div>
          <el-table
            ref="reconciledTableRef"
            :data="reconciledItems"
            row-key="id"
            border
            stripe
            highlight-current-row
            class="journal-table table-row-click w-full"
            v-loading="loading"
            @current-change="handleReconciledRowSelect"
            @row-click="handleReconciledRowClick"
            @row-dblclick="handleReconciledRowDblClick"
            @selection-change="onBatchSelectionChange"
          >
            <el-table-column type="selection" width="45" fixed="left" :selectable="() => !loading && !batchBusy && !cancelLoading && !matchSaving" />
            <el-table-column prop="transactionNumber" label="交易编号" width="170" show-overflow-tooltip />
            <el-table-column prop="transactionDate" label="交易日期" width="120"></el-table-column>
            <el-table-column label="交易类型" width="100">
              <template #default="scope">
                <el-tag
                  :type="scope.row.type === 'income' ? 'success' : (scope.row.type === 'expense' ? 'danger' : 'info')"
                >
                  {{ getTransactionTypeText(scope.row.type) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="120" align="right">
              <template #default="scope">
                <span :class="getAmountClass(scope.row.type)">
                  {{ formatAccountAmount(scope.row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="counterparty" label="交易对方" min-width="150"></el-table-column>
            <el-table-column prop="description" label="交易描述" min-width="200"></el-table-column>
            <el-table-column prop="reconciliationDate" label="对账日期" width="120"></el-table-column>

          </el-table>

          <div class="pagination-container" v-if="reconciledTotal > 0">
            <el-pagination
              v-model:current-page="reconciledPage"
              v-model:page-size="reconciledPageSize"
              :page-sizes="PAGE_SIZE_OPTIONS"
              layout="total, sizes, prev, pager, next, jumper"
              :total="reconciledTotal"
              @size-change="handleReconciledSizeChange"
              @current-change="searchReconciliation"
            />
          </div>
        </el-tab-pane>
      </el-tabs>
    </div>

    <div v-if="!isReconciling && !loading" class="start-guide">
      <EmptyState description="请选择账户和日期范围，然后点击查询开始对账" />
    </div>

    <!-- 匹配交易对话框 -->
    <AppDialog
      v-model="matchDialogVisible"
      :close-on-click-modal="!matchSaving"
      :close-on-press-escape="!matchSaving"
      :show-close="!matchSaving"
      title="匹配交易记录"
      :loading="matchingLoading"
      mode="view"
      content-width="wide"
    >
      <div class="match-dialog-content">
        <div class="bank-transaction-info">
          <h4>银行交易信息</h4>
          <el-descriptions :column="2" border>
            <el-descriptions-item label="银行流水号">{{ selectedStatementItem.referenceNumber }}</el-descriptions-item>
            <el-descriptions-item label="交易日期">{{ selectedStatementItem.transactionDate }}</el-descriptions-item>
            <el-descriptions-item label="交易类型">{{ getTransactionTypeText(selectedStatementItem.type) }}</el-descriptions-item>
            <el-descriptions-item label="金额">{{ formatAccountAmount(selectedStatementItem.amount) }}</el-descriptions-item>
            <el-descriptions-item label="摘要">{{ selectedStatementItem.summary }}</el-descriptions-item>
          </el-descriptions>
        </div>

        <div class="matching-transactions">
          <h4>{{ selectedStatementItem.status === 'matched' ? '已匹配的账面交易' : '可匹配的账面交易' }}</h4>
          <el-table ref="matchingTableRef" :data="matchingTransactions" border class="w-full" :aria-busy="matchingLoading" @selection-change="handleSelectionChange">
            <el-table-column v-if="selectedStatementItem.status !== 'matched'" type="selection" width="55"></el-table-column>
            <el-table-column prop="transactionNumber" label="交易单号" min-width="200" show-overflow-tooltip />
            <el-table-column prop="transactionDate" label="交易日期" width="120"></el-table-column>
            <el-table-column label="交易类型" width="100">
              <template #default="scope">
                <el-tag
                  :type="getTypeStyle(scope.row.type)"
                >
                  {{ getTransactionTypeText(scope.row.type) }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="amount" label="金额" width="120">
              <template #default="scope">
                <span :class="[scope.row.type === 'income' ? 'positive-value' : 'negative-value']">
                  {{ formatAccountAmount(scope.row.amount) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column prop="counterparty" label="交易对方" min-width="150"></el-table-column>
            <el-table-column prop="description" label="交易描述" min-width="200"></el-table-column>
          </el-table>
        </div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="matchDialogVisible = false" :disabled="matchSaving">{{ selectedStatementItem.status === 'matched' ? '关闭' : '取消' }}</el-button>
          <el-button v-if="selectedStatementItem.status !== 'matched'" v-permission="'finance:cash:reconcile'" type="primary" @click="confirmMatch" :loading="matchSaving" :disabled="matchingLoading || selectedTransactions.length === 0">确认匹配</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'

import { formatLocalDate } from '@/utils/format'
import { formatSettlementAmount, settlementCurrency } from '../components/settlementCurrency'
import { parsePaginatedData, parseListData } from '@/utils/responseParser'

import { ref, reactive, computed, onMounted, onActivated, nextTick, watch } from 'vue';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Check } from '@element-plus/icons-vue'

import { financeApi } from '@/api/finance';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection';
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions';


const selectedUnreconciledItem = ref(null);
const selectedStatementRow = ref(null);
const selectedReconciledItem = ref(null);

const handleUnreconciledRowSelect = (row) => {
  selectedUnreconciledItem.value = row || null;
};
const handleUnreconciledRowClick = (row) => {
  selectedUnreconciledItem.value = row || null;
};
const handleUnreconciledRowDblClick = (row) => {
  selectedUnreconciledItem.value = row || null;
  if (row) {
    markAsReconciled(row);
  }
};

const handleStatementRowSelect = (row) => {
  selectedStatementRow.value = row || null;
};
const handleStatementRowClick = (row) => {
  selectedStatementRow.value = row || null;
};
const handleStatementRowDblClick = (row) => {
  selectedStatementRow.value = row || null;
  if (row) {
    matchTransaction(row);
  }
};

const handleReconciledRowSelect = (row) => {
  selectedReconciledItem.value = row || null;
};
const handleReconciledRowClick = (row) => {
  selectedReconciledItem.value = row || null;
};
const handleReconciledRowDblClick = (row) => {
  selectedReconciledItem.value = row || null;
  if (row) {
    cancelReconciliation(row);
  }
};

const route = useRoute();
// 权限计算属性

// 账户选择
const selectedAccount = ref(null);
const accountOptions = ref([]);
const dateRange = ref(null);
const showAdvancedSearch = ref(false);

// 余额调节表
const balanceSheet = ref(null);
const balanceSheetLoading = ref(false);

// 对账状态
const isReconciling = ref(false);
const loading = ref(false);
const uploading = ref(false);
const activeTab = ref('unreconciled');

// 分页状态
const unreconciledPage = ref(1);
const unreconciledPageSize = ref(getThemeDefaultPageSize());
const unreconciledTotal = ref(0);

const reconciledPage = ref(1);
const reconciledPageSize = ref(getThemeDefaultPageSize());
const reconciledTotal = ref(0);

// 导入对账单
const fileList = ref([]);
const importedStatement = ref([]);
const statementPage = ref(1);
const statementPageSize = ref(getThemeDefaultPageSize());
const statementTotal = ref(0);

// 对账数据
const unreconciledItems = ref([]);
const reconciledItems = ref([]);
const reconciledTableRef = ref(null);
const reconciliationStats = reactive({
  bookBalance: 0,
  bankBalance: 0,
  difference: 0,
  unreconciledItems: 0
});

// 批量选择
const selectedUnreconciled = ref([]);

// 匹配交易
const matchDialogVisible = ref(false);
const selectedStatementItem = ref({});
const matchingTransactions = ref([]);
const selectedTransactions = ref([]);
const matchingTableRef = ref(null);
const matchingLoading = ref(false);
const matchSaving = ref(false);
const cancelLoading = ref(false);
const matchAccountId = ref(null);
let matchingSequence = 0;
const clearMatching = () => {
  matchingSequence += 1;
  matchingLoading.value = false;
  matchDialogVisible.value = false;
  selectedStatementItem.value = {};
  matchingTransactions.value = [];
  selectedTransactions.value = [];
  matchAccountId.value = null;
};
const matchingRequests = usePageRequestScope({ onLeave: clearMatching });
watch(matchDialogVisible, (visible) => {
  if (!visible) {
    matchingSequence++;
    matchingLoading.value = false;
    matchingTransactions.value = [];
    selectedTransactions.value = [];
  }
}, { flush: 'sync' });

// 余额调节表
const loadBalanceSheet = async () => {
  if (!selectedAccount.value) {
    ElMessage.warning('请先选择银行账户');
    return;
  }
  balanceSheetLoading.value = true;
  try {
    const asOf =
      (Array.isArray(dateRange.value) && dateRange.value[1]) ||
      formatLocalDate(new Date());
    const res = await financeApi.getBankReconciliationBalanceSheet({
      accountId: selectedAccount.value,
      asOfDate: asOf,
    });
    balanceSheet.value = res?.data || res || null;
    if (!balanceSheet.value) {
      ElMessage.info('暂无调节表数据');
    }
  } catch (e) {
    ElMessage.error(getApiErrorMessage(e, '加载余额调节表失败'));
  } finally {
    balanceSheetLoading.value = false;
  }
};

// 获取交易类型文本
const getTransactionTypeText = (type) => {
  const typeMap = {
    income: '收入',
    expense: '支出',
    transfer: '转账'
  };
  return typeMap[type] || type;
};

// 获取交易类型标签样式
const getTypeStyle = (type) => {
  if (['存款', '转入', '利息', 'income'].includes(type)) return 'success';
  if (['取款', '转出', '费用', 'expense'].includes(type)) return 'danger';
  return 'info';
};

// 获取金额样式类
const getAmountClass = (type) => {
  if (['存款', '转入', '利息', 'income'].includes(type)) return 'positive-value';
  if (['取款', '转出', '费用', 'expense'].includes(type)) return 'negative-value';
  return '';
};

// 处理未对账项选择
const handleUnreconciledSelect = (selection) => {
  selectedUnreconciled.value = selection;
  if (selection.length === 1) selectedUnreconciledItem.value = selection[0];
};

// 加载账户选项
const loadAccountOptions = async () => {
  try {
    const response = await financeApi.getBankAccounts({ status: 'active', pageSize: 200 });
    const parsed = parsePaginatedData(response, { enableLog: false });
    accountOptions.value = parsed.list.length ? parsed.list : parseListData(response, { enableLog: false });
    if (parsed.total > accountOptions.value.length) {
      ElMessage.warning(`银行账户数量超过 ${accountOptions.value.length} 个，部分账户未完整展示，请联系管理员检查`);
    }
  } catch (error) {
    console.error('加载账户列表失败:', error);
    ElMessage.error('加载账户列表失败');
  }
};

const selectedAccountCurrency = computed(() => {
  const sheetAccount = balanceSheet.value?.account;
  if (sheetAccount) return settlementCurrency(sheetAccount);
  const matched = accountOptions.value.find(a => String(a.id) === String(selectedAccount.value));
  return matched ? settlementCurrency(matched) : 'CNY';
});

const formatAccountAmount = (value) => formatSettlementAmount(value, selectedAccountCurrency.value);

// 处理账户变更
const handleAccountChange = () => {
  clearMatching();
  selectedUnreconciledItem.value = null;
  selectedStatementRow.value = null;
  selectedReconciledItem.value = null;
  selectedUnreconciled.value = [];
  // 账户变更时重置对账状态
  isReconciling.value = false;
  importedStatement.value = [];
  unreconciledItems.value = [];
  reconciledItems.value = [];
  unreconciledPage.value = 1;
  reconciledPage.value = 1;
  statementPage.value = 1;
  statementTotal.value = 0;
  balanceSheet.value = null;
};

const resetSearch = () => {
  if (matchSaving.value || uploading.value || cancelLoading.value || batchBusy.value) return;
  clearMatching();
  selectedUnreconciledItem.value = null;
  selectedStatementRow.value = null;
  selectedReconciledItem.value = null;
  selectedAccount.value = null;
  dateRange.value = null;
  isReconciling.value = false;
  importedStatement.value = [];
  unreconciledItems.value = [];
  reconciledItems.value = [];
  selectedUnreconciled.value = [];
  unreconciledPage.value = 1;
  reconciledPage.value = 1;
  statementPage.value = 1;
  statementTotal.value = 0;
  balanceSheet.value = null;
};

// 搜索对账
let reconciliationRequestSeq = 0;

const handleUnreconciledSizeChange = () => {
  unreconciledPage.value = 1;
  searchReconciliation();
};

const handleStatementSizeChange = () => {
  statementPage.value = 1;
  searchReconciliation();
};

const handleReconciledSizeChange = () => {
  reconciledPage.value = 1;
  searchReconciliation();
};

const searchReconciliation = async () => {
  if (!selectedAccount.value || !dateRange.value || dateRange.value.length !== 2) {
    ElMessage.warning('请选择账户和日期范围');
    return;
  }

  const requestSeq = ++reconciliationRequestSeq;
  loading.value = true;
  try {
    const params = {
      accountId: selectedAccount.value,
      startDate: dateRange.value[0],
      endDate: dateRange.value[1]
    };
    const [
      statementsResponse,
      unreconciledResponse,
      reconciledResponse,
      sheetResponse,
    ] = await Promise.all([
      financeApi.reconciliation.getStatementItems({
        ...params, page: statementPage.value, pageSize: statementPageSize.value,
      }),
      financeApi.bankTransactions.getList({
        ...params,
        isReconciled: false,
        status: 'approved',
        page: unreconciledPage.value,
        limit: unreconciledPageSize.value
      }),
      financeApi.bankTransactions.getList({
        ...params,
        isReconciled: true,
        page: reconciledPage.value,
        limit: reconciledPageSize.value
      }),
      financeApi.getBankReconciliationBalanceSheet({
        accountId: selectedAccount.value, asOfDate: dateRange.value[1],
      }),
    ]);
    if (requestSeq !== reconciliationRequestSeq) return;

    importedStatement.value = statementsResponse.data.list;
    statementTotal.value = statementsResponse.data.total;

    const unreconciledData = unreconciledResponse.data?.list || unreconciledResponse.data?.transactions || unreconciledResponse.data || [];
    unreconciledTotal.value = unreconciledResponse.data?.pagination?.total || unreconciledResponse.data?.total || unreconciledData.length || 0;
    unreconciledItems.value = unreconciledData.map(item => ({
      id: item.id,
      transactionNumber: item.transactionNumber,
      transactionDate: item.transactionDate?.split('T')[0] || item.transactionDate,
      type: item.transactionType,
      amount: parseFloat(item.amount),
      counterparty: item.relatedParty || '',
      description: item.description || '',
      referenceNumber: item.referenceNumber || ''
    }));

    const reconciledData = reconciledResponse.data?.list || reconciledResponse.data?.transactions || reconciledResponse.data || [];
    reconciledTotal.value = reconciledResponse.data?.pagination?.total || reconciledResponse.data?.total || reconciledData.length || 0;
    reconciledItems.value = reconciledData.map(item => ({
      id: item.id,
      transactionNumber: item.transactionNumber,
      transactionDate: item.transactionDate?.split('T')[0] || item.transactionDate,
      type: item.transactionType,
      amount: parseFloat(item.amount),
      counterparty: item.relatedParty || '',
      description: item.description || '',
      referenceNumber: item.referenceNumber || '',
      reconciliationDate: item.reconciliationDate?.split('T')[0] || ''
    }));

    const sheet = sheetResponse.data;
    Object.assign(reconciliationStats, {
      bookBalance: sheet.bookBalance,
      bankBalance: sheet.statementBalance,
      difference: sheet.difference,
      unreconciledItems: unreconciledTotal.value,
    });

    isReconciling.value = true;
  } catch (error) {
    if (requestSeq !== reconciliationRequestSeq) return;
    console.error('加载对账数据失败:', error);
    ElMessage.error('加载对账数据失败');
  } finally {
    if (requestSeq === reconciliationRequestSeq) {
      loading.value = false;
    }
  }
};

// 开始对账
const startReconciliation = () => {
  if (!selectedAccount.value) {
    ElMessage.warning('请先选择账户');
    return;
  }

  // 默认设置日期范围为当前月
  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
  const lastDay = new Date(today.getFullYear(), today.getMonth() + 1, 0);

  dateRange.value = [
    formatLocalDate(firstDay),
    formatLocalDate(lastDay)
  ];

  unreconciledPage.value = 1;
  reconciledPage.value = 1;

  searchReconciliation();
};

// 导入对账单
const importStatement = () => {
  activeTab.value = 'bank_statement';
};

// 处理文件选择
const handleFileChange = (file) => {
  fileList.value = [file];
};

// 上传文件
const uploadFile = async () => {
  if (uploading.value || batchBusy.value || cancelLoading.value || matchSaving.value) return;
  if (fileList.value.length === 0) {
    ElMessage.warning('请选择要上传的文件');
    return;
  }
  if (!selectedAccount.value || !dateRange.value || dateRange.value.length !== 2) {
    ElMessage.warning('请选择对账账户和对账期间');
    return;
  }

  uploading.value = true;
  try {
    const formData = new FormData();
    formData.append('file', fileList.value[0].raw);
    formData.append('accountId', selectedAccount.value);
    formData.append('startDate', dateRange.value[0]);
    formData.append('endDate', dateRange.value[1]);

    const response = await financeApi.reconciliation.importStatement(formData);

    importedStatement.value = response.data || [];
    statementPage.value = 1;
    fileList.value = [];
    ElMessage.success('对账单导入成功');

    await searchReconciliation();
  } catch (error) {
    console.error('导入对账单失败:', error);
    ElMessage.error('导入对账单失败');
  } finally {
    uploading.value = false;
  }
};

// 标记为已对账
const markAsReconciled = async (transaction) => {
  selectedUnreconciled.value = [transaction];
  prepareSelectedMatches();
};

const prepareSelectedMatches = () => {
  if (!selectedUnreconciled.value.length) return;
  activeTab.value = 'bank_statement';
  ElMessage.info('请在银行对账单中选择对应明细，核对已选账面流水后确认匹配');
};

// 取消对账
const cancelReconciliation = async (transaction) => {
  if (!transaction?.id || !selectedAccount.value || cancelLoading.value || matchSaving.value || batchBusy.value) return;
  const accountId = selectedAccount.value;
  cancelLoading.value = true;
  try {
    await ElMessageBox.confirm(
      `确定取消交易「${transaction.transactionNumber}」的对账标记吗？`,
      '取消对账确认',
      {
        confirmButtonText: '确定取消对账',
        cancelButtonText: '返回',
        type: 'warning',
      }
    );

    await financeApi.reconciliation.cancelReconciliation({
      transactionId: transaction.id,
      accountId
    });

    ElMessage.success('已取消对账标记');

    // 刷新对账数据
    await searchReconciliation();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    console.error('取消对账失败:', error);
    ElMessage.error(getApiErrorMessage(error, '取消对账失败'));
  } finally {
    cancelLoading.value = false;
  }
};

// 匹配银行对账单明细与账面交易
const matchTransaction = async (statementItem) => {
  if (!statementItem?.id || !selectedAccount.value || matchSaving.value || batchBusy.value) return;
  const sequence = ++matchingSequence;
  const accountId = selectedAccount.value;
  const inActivation = matchingRequests.start('match');
  const isCurrent = () => inActivation() && sequence === matchingSequence && accountId === selectedAccount.value;
  selectedStatementItem.value = statementItem;
  matchAccountId.value = accountId;
  matchingTransactions.value = [];
  selectedTransactions.value = [];
  matchingLoading.value = true;
  matchDialogVisible.value = true;
  try {
    const response = statementItem.status === 'matched'
      ? await financeApi.reconciliation.getMatchedTransaction({ statementItemId: statementItem.id })
      : await financeApi.reconciliation.getPossibleMatches({ statementItemId: statementItem.id, accountId });
    if (!isCurrent()) return;
    matchingTransactions.value = Array.isArray(response.data) ? response.data : [];
    if (statementItem.status === 'matched') selectedTransactions.value = [...matchingTransactions.value];
    else {
      const selectedIds = new Set(selectedUnreconciled.value.map(item => String(item.id)));
      const candidates = matchingTransactions.value.filter(item => selectedIds.has(String(item.id)));
      await nextTick();
      if (!isCurrent()) return;
      matchingTableRef.value?.clearSelection?.();
      for (const candidate of candidates) matchingTableRef.value?.toggleRowSelection?.(candidate, true);
      selectedTransactions.value = candidates;
    }
  } catch (error) {
    if (!isCurrent()) return;
    matchingTransactions.value = [];
    selectedTransactions.value = [];
    ElMessage.error(getApiErrorMessage(error, '加载匹配交易失败，请重新选择对账单明细重试'));
  } finally {
    if (isCurrent()) matchingLoading.value = false;
  }
};

// 处理选择变更
const handleSelectionChange = (selection) => {
  selectedTransactions.value = selection;
};

// 确认匹配
const confirmMatch = async () => {
  if (matchSaving.value || matchingLoading.value || selectedStatementItem.value.status === 'matched') return;
  if (!matchAccountId.value || selectedAccount.value !== matchAccountId.value) {
    clearMatching();
    ElMessage.warning('对账账户已变化，请重新选择银行对账单明细');
    return;
  }
  if (selectedTransactions.value.length === 0) {
    ElMessage.warning('请选择要匹配的交易');
    return;
  }
  if (!selectedStatementItem.value?.id) {
    ElMessage.warning('请选择要匹配的银行对账单明细');
    return;
  }

  const matchData = {
      statementItemId: selectedStatementItem.value.id,
      transactionIds: selectedTransactions.value.map(t => t.id),
      accountId: matchAccountId.value
  };
  matchSaving.value = true;
  try {
    await financeApi.reconciliation.confirmMatch(matchData);

    ElMessage.success('交易匹配成功');
    matchDialogVisible.value = false;
    const matchedItem = importedStatement.value.find(item => item.id === selectedStatementItem.value.id);
    if (matchedItem) {
      matchedItem.status = 'matched';
    }

    // 刷新对账数据
    await searchReconciliation();
    activeTab.value = 'bank_statement';
  } catch (error) {
    console.error('确认匹配失败:', error);
    ElMessage.error(getApiErrorMessage(error, '确认匹配失败'));
  } finally {
    matchSaving.value = false;
  }
};

// 页面加载时执行（账户下拉与跳转期间列表并发获取）
let activatedOnce = false;
onMounted(async () => {
  if (route.query.accountId) {
    const parsedId = Number(route.query.accountId);
    selectedAccount.value = Number.isFinite(parsedId) && parsedId > 0 ? parsedId : route.query.accountId;
  }

  const accountTask = loadAccountOptions();
  const periodId = route.query.periodId;
  const periodTask = periodId
    ? financeApi.periods.getList({ pageSize: 200 }).then((res) => {
        const periods = res.data?.periods || res.data?.list || [];
        const period = periods.find(p => String(p.id) === String(periodId));
        if (period) {
          const startDate = period.startDate?.slice(0, 10);
          const endDate = period.endDate?.slice(0, 10);
          if (startDate && endDate) {
            dateRange.value = [startDate, endDate];
            showAdvancedSearch.value = true;
            ElMessage.info(`已自动设置对账期间：${period.periodName || startDate + ' ~ ' + endDate}`);
          }
        }
      }).catch((e) => {
        console.warn('自动设置对账期间失败:', e);
      })
    : Promise.resolve();

  await Promise.allSettled([accountTask, periodTask]);
  activatedOnce = true;
});

onActivated(() => {
  if (!activatedOnce) return;
  loadAccountOptions();
  if (isReconciling.value && selectedAccount.value && Array.isArray(dateRange.value) && dateRange.value.length === 2) {
    searchReconciliation();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(reconciledItems, reconciledTableRef);
const batchActions = createFinanceBatchActions('reconciliation', financeApi, { getAccountId: () => selectedAccount.value });
</script>

<style scoped>
.reconciliation-container {
  padding: 0;
}

.flex-between {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.mb-md {
  margin-bottom: 12px;
}

.mt-sm {
  margin-top: 8px;
}

.text-danger {
  color: var(--el-color-danger);
  font-weight: 600;
}

.text-muted-sm {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.header-card {
  margin-bottom: 16px;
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

.action-buttons {
  display: flex;
  gap: 10px;
}

.select-account-card {
  margin-bottom: 16px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  font-weight: bold;
  font-size: 15px;
  color: var(--color-text-primary);
}

.account-selection {
  padding-top: 8px;
}

/* 统计行 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(180px, 100%), 1fr));
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 16px 12px;
}

.stat-card :deep(.el-card__body) {
  padding: 16px 12px;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  margin-bottom: 8px;
}

.stat-card:nth-child(1) .stat-value { color: var(--color-primary); }
.stat-card:nth-child(2) .stat-value { color: var(--color-success); }
.stat-card:nth-child(3) .stat-value { color: var(--color-warning); }
.stat-card:nth-child(4) .stat-value { color: var(--color-danger); }

.stat-label {
  font-size: 13px;
  color: var(--color-text-secondary);
}

.status-card {
  margin-bottom: 16px;
}

.reconciliation-content {
  margin-top: 0;
}

.reconciliation-tabs {
  margin-bottom: 16px;
  background: var(--color-bg-base);
  padding: 16px;
  border-radius: 4px;
  box-shadow: 0 2px 12px 0 color-mix(in srgb, var(--ds-black) 10%, transparent);
}

.start-guide {
  margin: 60px 0;
  text-align: center;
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

.empty-statement {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 40px 0;
}

.upload-area {
  margin-top: 20px;
}

.match-dialog-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.negative-value {
  color: var(--color-danger);
}

.positive-value {
  color: var(--color-success);
}

/* 工具栏样式 */
.tab-toolbar {
  display: flex;
  align-items: center;
  gap: 16px;
  margin-bottom: 12px;
  padding: 12px 16px;
  background: linear-gradient(135deg, var(--color-bg-hover) 0%, var(--color-border-lighter) 100%);
  border-radius: 6px;
}

.tab-info {
  font-size: 13px;
  color: var(--color-text-secondary);
}

/* 表格样式优化 */
:deep(.el-table) {
  margin-top: 0;
}

:deep(.el-table th.el-table__cell) {
  background-color: var(--color-bg-hover);
  color: var(--color-text-primary);
  font-weight: 600;
}
</style>
