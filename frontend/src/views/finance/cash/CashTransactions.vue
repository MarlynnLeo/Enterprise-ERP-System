<!--
/**
 * CashTransactions.vue
 * @description 现金日记账（对标 Entries.vue 序时簿风格，移除主表操作列，操作内置于单据内部办理）
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page cash-transactions-container">
    <PageHeader title="现金日记账" subtitle="按会计期间序时管理现金收支记录，单据内部全生命周期闭环办理">
      <template #actions>
        <el-button
          v-permission="'finance:cash:create'"
          type="primary"
          :icon="Plus"
          @click="showAddDialog"
        >新增交易</el-button>
        <el-button
          v-permission="'finance:cash:export'"
          type="success"
          @click="exportTransactions"
        >导出数据</el-button>
        <el-button
          v-permission="'finance:cash:create'"
          type="warning"
          @click="showImportDialog"
        >导入数据</el-button>
        <el-button
          v-permission="'finance:cash:view'"
          type="primary"
          plain
          @click="printCashStatement"
        >打印</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      @search="searchTransactions"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="交易日期">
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
        <el-form-item label="交易类型">
          <el-select v-model="searchForm.type" placeholder="选择类型" clearable>
            <el-option label="收入" value="income"></el-option>
            <el-option label="支出" value="expense"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="交易分类">
          <el-select v-model="searchForm.category" placeholder="选择分类" clearable>
            <el-option label="销售收入" value="sales"></el-option>
            <el-option label="其他收入" value="other_income"></el-option>
            <el-option label="办公费用" value="office"></el-option>
            <el-option label="差旅费" value="travel"></el-option>
            <el-option label="餐饮费" value="meal"></el-option>
            <el-option label="其他支出" value="other_expense"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计卡片 - 序时簿风格对标 Entries.vue -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatCurrency(transactionStats.totalIncome) }}</div>
        <div class="stat-label">总收入</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">{{ formatCurrency(transactionStats.totalExpense) }}</div>
        <div class="stat-label">总支出</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(transactionStats.netAmount) }}</div>
        <div class="stat-label">净现金流</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ transactionStats.totalCount }}</div>
        <div class="stat-label">交易笔数</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>现金收支序时簿</strong>
          <TableInteractionHelp content="序时记录现金收支流水，单击选中行，双击查看详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              type="primary"
              size="small"
              :icon="Plus"
              v-permission="'finance:cash:create'"
              @click="showAddDialog"
            >
              新增交易
            </el-button>
            <el-button
              size="small"
              :disabled="!selectedTransaction"
              @click="handleView(selectedTransaction)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedTransaction && ['draft', 'rejected'].includes(selectedTransaction.status || 'draft')"
              v-permission="'finance:cash:update'"
              size="small"
              type="warning"
              plain
              :icon="Edit"
              :disabled="actionPending"
              @click="editTransaction(selectedTransaction)"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedTransaction && ['draft', 'rejected'].includes(selectedTransaction.status || 'draft')"
              v-permission="'finance:cash:update'"
              size="small"
              type="success"
              plain
              :icon="Promotion"
              :disabled="actionPending"
              @click="submitForAudit(selectedTransaction)"
            >
              提交审核
            </el-button>
            <el-button
              v-if="selectedTransaction && (selectedTransaction.status === 'pending' || selectedTransaction.status === 'reviewed')"
              v-permission="'finance:cash:approve'"
              size="small"
              type="info"
              plain
              :icon="Check"
              :disabled="actionPending"
              @click="handleAudit(selectedTransaction)"
            >
              审核
            </el-button>
            <el-button
              v-if="selectedTransaction && selectedTransaction.status === 'approved'"
              v-permission="'finance:cash:approve'"
              size="small"
              type="danger"
              plain
              :loading="voidingId === selectedTransaction.id"
              :disabled="actionPending"
              @click="voidTransaction(selectedTransaction)"
            >
              作废冲销
            </el-button>
            <el-button
              v-if="selectedTransaction && ['draft', 'rejected'].includes(selectedTransaction.status || 'draft')"
              v-permission="'finance:cash:delete'"
              size="small"
              type="danger"
              plain
              :disabled="actionPending"
              @click="deleteTransaction(selectedTransaction)"
            >
              删除
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadTransactions"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadTransactions"
            :loading="loading || actionPending || saveLoading || importLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || actionPending || saveLoading || importLoading) || busy" @click="loadTransactions">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedTransaction">
            <span>已选单据：<strong>{{ selectedTransaction.transactionNumber || `ID:${selectedTransaction.id}` }}</strong></span>
            <span v-if="selectedTransaction.counterparty">对方：{{ selectedTransaction.counterparty }}</span>
            <span>
              类型：
              <el-tag :type="selectedTransaction.type === 'income' ? 'success' : 'danger'" size="small">
                {{ getTransactionTypeText(selectedTransaction.type) }}
              </el-tag>
            </span>
            <span>
              状态：
              <el-tag :type="getAuditStatusType(selectedTransaction.status)" size="small">
                {{ getAuditStatusText(selectedTransaction.status) }}
              </el-tag>
            </span>
            <span v-if="selectedTransaction.voucherDisplayNumber || selectedTransaction.voucherNumber" class="journal-hint">
              关联凭证：{{ selectedTransaction.voucherDisplayNumber || selectedTransaction.voucherNumber }}
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 笔交易记录</span>
        </div>
      </div>

      <!-- 数据表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="transactionTableRef"
          :data="transactionList"
          v-loading="loading"
          stripe
          border
          highlight-current-row
          class="journal-table table-row-click w-full"
          :default-sort="{ prop: 'transactionDate', order: 'descending' }"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleView"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column prop="transactionDate" label="交易日期" width="110" sortable>
            <template #default="scope">
              {{ formatDate(scope.row.transactionDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="transactionNumber" label="交易号" min-width="170" show-overflow-tooltip />
          <el-table-column prop="type" label="类型" width="80" align="center">
            <template #default="scope">
              <el-tag :type="scope.row.type === 'income' ? 'success' : 'danger'" size="small">
                {{ getTransactionTypeText(scope.row.type) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="category" label="分类" width="110">
            <template #default="scope">
              {{ getCategoryText(scope.row.category) }}
            </template>
          </el-table-column>
          <el-table-column prop="amount" label="金额 (CNY)" width="130" sortable align="right">
            <template #default="scope">
              <span :class="scope.row.type === 'income' ? 'amount-income' : 'amount-expense'">
                {{ formatCurrency(scope.row.amount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="counterparty" label="交易对方" min-width="140" show-overflow-tooltip />
          <el-table-column prop="description" label="描述" min-width="180" show-overflow-tooltip />
          <el-table-column prop="referenceNumber" label="参考单号" width="120" show-overflow-tooltip />
          <el-table-column label="记账凭证" width="120" align="center">
            <template #default="{ row }">
              <el-link
                v-if="row.glEntryId || row.voucherId"
                type="primary"
                underline="never"
                @click.stop="openVoucherDetail(row)"
                title="穿透查看关联记账凭证"
              >
                {{ row.voucherDisplayNumber || row.voucherNumber || row.voucherEntryNumber || '查看凭证' }}
              </el-link>
              <span v-else class="text-gray-300">-</span>
            </template>
          </el-table-column>
          <el-table-column label="审核状态" width="95" align="center">
            <template #default="scope">
              <el-tag :type="getAuditStatusType(scope.row.status)" size="small">
                {{ getAuditStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页现金流汇总：</span>
        <span>收入合计 <strong class="text-success">{{ formatCurrency(pageTotals.income) }}</strong></span>
        <span>支出合计 <strong class="text-danger">{{ formatCurrency(pageTotals.expense) }}</strong></span>
        <span>本页净额 <strong>{{ formatCurrency(pageTotals.net) }}</strong></span>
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
          :total="Math.max(total, 0)"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
      :show-close="!saveLoading"
      :title="dialogTitle"
      mode="form"
      width="600px"
    >
      <el-form
        ref="transactionFormRef"
        :model="transactionForm"
        :rules="transactionRules"
        label-width="100px"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="交易类型" prop="type">
              <el-radio-group v-model="transactionForm.type" @change="handleTypeChange">
                <el-radio label="income">收入</el-radio>
                <el-radio label="expense">支出</el-radio>
              </el-radio-group>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="交易日期" prop="transactionDate">
              <el-date-picker
                v-model="transactionForm.transactionDate"
                type="date"
                placeholder="选择日期"
                format="YYYY-MM-DD"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="金额" prop="amount">
              <el-input-number
                v-model="transactionForm.amount"
                :precision="2"
                :step="100"
                :min="0.01"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="分类" prop="category">
              <el-select v-model="transactionForm.category" placeholder="请选择" class="w-full">
                <template v-if="transactionForm.type === 'income'">
                  <el-option label="销售收入" value="sales" />
                  <el-option label="其他收入" value="other_income" />
                </template>
                <template v-else>
                  <el-option label="办公费用" value="office" />
                  <el-option label="差旅费" value="travel" />
                  <el-option label="餐饮费" value="meal" />
                  <el-option label="其他支出" value="other_expense" />
                </template>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="交易对方" prop="counterparty">
          <el-input v-model="transactionForm.counterparty" placeholder="请输入交易对方" />
        </el-form-item>

        <el-form-item label="描述" prop="description">
          <el-input
            v-model="transactionForm.description"
            type="textarea"
            :rows="3"
            placeholder="请输入交易描述"
          />
        </el-form-item>

        <el-form-item label="凭证号" prop="referenceNumber">
          <el-input v-model="transactionForm.referenceNumber" placeholder="请输入凭证号" />
        </el-form-item>

        <el-divider>辅助核算</el-divider>
        <p v-if="cashOptionsLoading" role="status">正在加载辅助核算选项…</p>
        <template v-else-if="cashOptionsError">
          <el-alert :title="cashOptionsError" type="error" :closable="false" />
          <el-button size="small" @click="loadCashOptions">重新加载</el-button>
        </template>
        <template v-else-if="cashOptions">
          <p class="journal-hint">{{ auxiliaryHint }}</p>
          <el-row :gutter="20">
            <el-col v-for="field in auxiliarySelectFields" :key="field.key" :span="12">
              <el-form-item :label="field.label" :prop="field.key" :required="auxiliaryRequired(field.flag)">
                <el-select v-model="transactionForm[field.key]" filterable clearable class="w-full" :placeholder="`选择${field.label}`">
                  <el-option
                    v-if="transactionForm[field.key] && !cashOptions[field.options].some(option => String(option.id) === String(transactionForm[field.key]))"
                    :value="transactionForm[field.key]"
                    :label="`原${field.label} #${transactionForm[field.key]}`"
                  />
                  <el-option v-for="option in cashOptions[field.options]" :key="option.id" :value="option.id" :label="auxiliaryOptionLabel(option, field)" />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="员工" prop="employeeId" :required="auxiliaryRequired('hasEmployee')">
                <el-select v-model="employeeSelection" filterable clearable class="w-full" placeholder="选择员工">
                  <el-option v-if="employeeSelection && !cashOptions.employees.some(option => employeeOptionValue(option) === employeeSelection)" :value="employeeSelection" :label="`原员工 #${transactionForm.employeeId} (${transactionForm.employeeSource || 'user'})`" />
                  <el-option v-for="option in cashOptions.employees" :key="employeeOptionValue(option)" :value="employeeOptionValue(option)" :label="option.realName || option.username || option.name" />
                </el-select>
              </el-form-item>
            </el-col>
          </el-row>
          <el-form-item label="项目名称" prop="projectName" :required="auxiliaryRequired('hasProject')">
            <el-input v-model="transactionForm.projectName" maxlength="200" show-word-limit placeholder="填写实际项目名称" />
          </el-form-item>
        </template>
      </el-form>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button
            v-permission="transactionForm.id ? 'finance:cash:update' : 'finance:cash:create'"
            type="primary"
            @click="saveTransaction"
            :loading="saveLoading"
            :disabled="!cashAuxiliaryReady"
          >
            确定
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 导入对话框 -->
    <AppDialog
      v-model="importDialogVisible"
      :close-on-click-modal="!importLoading"
      :close-on-press-escape="!importLoading"
      :show-close="!importLoading"
      title="导入现金交易数据"
      mode="form"
      width="500px"
    >
      <el-upload
        ref="uploadRef"
        class="import-upload"
        drag
        action="#"
        :auto-upload="false"
        :file-list="importFileList"
        :on-change="handleFileChange"
        :before-remove="handleFileRemove"
        accept=".xlsx,.xls,.csv"
      >
        <el-icon class="el-icon--upload"><UploadFilled /></el-icon>
        <div class="el-upload__text">
          将文件拖到此处，或<em>点击上传</em>
        </div>
        <template #tip>
          <div class="el-upload__tip">
            只能上传 xlsx/xls/csv 文件，且不超过 10MB
          </div>
        </template>
      </el-upload>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="importDialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:cash:create'"
            type="primary"
            @click="importTransactions"
            :loading="importLoading"
          >
            导入
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 查看交易详情对话框（所有操作内置在单据内部） -->
    <AppDialog
      v-model="viewDialogVisible"
      title="现金交易详情"
      :detail-navigation="cashTransactionViewNavigation"
      mode="view"
      content-width="wide"
      width="820px"
    >
      <template #header>
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">现金交易详情</span>
            <span v-if="currentTransactionIndex >= 0 && transactionList.length > 0" class="dialog-page-tag">
              第 {{ currentTransactionIndex + 1 }} / {{ transactionList.length }} 笔
            </span>
            <el-tag :type="getAuditStatusType(currentTransaction.status)" size="small">
              {{ getAuditStatusText(currentTransaction.status) }}
            </el-tag>
          </div>
        </div>
      </template>

      <div class="transaction-detail-header">
        <div class="detail-item">
          <span class="label">交易日期：</span>
          <span class="value">{{ formatDate(currentTransaction.transactionDate) }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易号：</span>
          <span class="value">{{ currentTransaction.transactionNumber || '-' }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易类型：</span>
          <el-tag :type="currentTransaction.type === 'income' ? 'success' : 'danger'" size="small">
            {{ getTransactionTypeText(currentTransaction.type) }}
          </el-tag>
        </div>
        <div class="detail-item">
          <span class="label">审核状态：</span>
          <el-tag :type="getAuditStatusType(currentTransaction.status)" size="small">
            {{ getAuditStatusText(currentTransaction.status) }}
          </el-tag>
        </div>
      </div>

      <el-descriptions :column="2" border class="mt-20">
        <el-descriptions-item label="交易金额">
          <span :class="currentTransaction.type === 'income' ? 'amount-income' : 'amount-expense'">
            {{ formatCurrency(currentTransaction.amount) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="交易对方">{{ currentTransaction.counterparty || '-' }}</el-descriptions-item>
        <el-descriptions-item label="交易分类">{{ getCategoryText(currentTransaction.category) }}</el-descriptions-item>
        <el-descriptions-item label="参考单号">{{ currentTransaction.referenceNumber || '-' }}</el-descriptions-item>
        <el-descriptions-item label="记账凭证">
          <el-link
            v-if="currentTransaction.glEntryId || currentTransaction.voucherId"
            type="primary"
            underline="never"
            @click.stop="openVoucherDetail(currentTransaction)"
          >
            {{ currentTransaction.voucherDisplayNumber || currentTransaction.voucherNumber || currentTransaction.voucherEntryNumber || '查看凭证' }}
          </el-link>
          <span v-else class="text-gray-400">未生成凭证</span>
        </el-descriptions-item>
        <el-descriptions-item label="交易描述" :span="2">{{ currentTransaction.description || '-' }}</el-descriptions-item>
      </el-descriptions>

      <template #footer>
        <div class="dialog-footer flex justify-between items-center w-full">
          <div class="footer-left flex items-center gap-2">
            <el-button
              v-permission="'finance:cash:view'"
              size="small"
              :icon="Printer"
              @click="printCashStatement"
            >
              打印
            </el-button>
            <el-button
              v-if="currentTransaction.glEntryId || currentTransaction.voucherId"
              type="primary"
              plain
              size="small"
              @click="openVoucherDetail(currentTransaction)"
            >
              查看记账凭证
            </el-button>
          </div>
          <div class="footer-right flex items-center gap-2">
            <el-button
              v-if="['draft', 'rejected'].includes(currentTransaction.status || 'draft')"
              v-permission="'finance:cash:update'"
              size="small"
              type="warning"
              :icon="Edit"
              :disabled="actionPending"
            @click="editTransaction(currentTransaction)"
            >
              编辑
            </el-button>
            <el-button
              v-if="['draft', 'rejected'].includes(currentTransaction.status || 'draft')"
              v-permission="'finance:cash:update'"
              size="small"
              type="success"
              :icon="Promotion"
              :disabled="actionPending"
            @click="submitForAudit(currentTransaction)"
            >
              提交审核
            </el-button>
            <el-button
              v-if="currentTransaction.status === 'pending' || currentTransaction.status === 'reviewed'"
              v-permission="'finance:cash:approve'"
              size="small"
              type="info"
              :icon="Check"
              :disabled="actionPending"
            @click="handleAudit(currentTransaction)"
            >
              审核
            </el-button>
            <el-button
              v-if="currentTransaction.status === 'approved'"
              v-permission="'finance:cash:approve'"
              size="small"
              type="danger"
              :loading="voidingId === currentTransaction.id"
              :disabled="actionPending"
            @click="voidTransaction(currentTransaction)"
            >
              作废冲销
            </el-button>
            <el-button
              v-if="['draft', 'rejected'].includes(currentTransaction.status || 'draft')"
              v-permission="'finance:cash:delete'"
              size="small"
              type="danger"
              plain
              :disabled="actionPending"
            @click="deleteTransaction(currentTransaction)"
            >
              删除
            </el-button>
            <el-button size="small" @click="viewDialogVisible = false">关闭</el-button>
          </div>
        </div>
      </template>
    </AppDialog>

    <!-- 穿透查看记账凭证弹窗（对标 A3 财务数据链） -->
    <VoucherDetailModal
      v-model="voucherModalVisible"
      :voucher-id="selectedVoucherId"
    />
  </div>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'

import VoucherDetailModal from '../gl/entries/VoucherDetailModal.vue';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { formatDate } from '@/utils/helpers/dateUtils';
import { getApprovalStatusColor, getApprovalStatusText } from '@/constants/systemConstants';
import { formatCurrency, formatLocalDate } from '@/utils/format';

import { ref, reactive, onMounted, onActivated, onBeforeUnmount, nextTick, computed } from 'vue';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { UploadFilled, Plus, Edit, Promotion, Check, Printer, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import printService from '@/services/printService';
import { parseResponseData } from '@/utils/responseParser';

// 数据加载状态
const loading = ref(false);
const saveLoading = ref(false);
const voidingId = ref(null);
const actionPending = ref(false);
const transactionTableRef = ref(null);
const selectedTransaction = ref(null);

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize(10));
const currentPage = ref(1);

// 对话框状态
const voucherModalVisible = ref(false);
const selectedVoucherId = ref(null);
const openVoucherDetail = (row) => {
  if (!row) return;
  selectedVoucherId.value = row.glEntryId || row.voucherId || null;
  voucherModalVisible.value = true;
};

const dialogVisible = ref(false);
const dialogTitle = ref('新增现金交易');
const importDialogVisible = ref(false);
const viewDialogVisible = ref(false);
const currentTransaction = ref({});

// 表单相关
const transactionFormRef = ref(null);
const uploadRef = ref(null);
const cashOptions = ref(null);
const cashOptionsLoading = ref(false);
const cashOptionsError = ref('');
let cashOptionsSequence = 0;

const auxiliarySelectFields = [
  { key: 'departmentId', label: '部门', flag: 'hasDepartment', options: 'departments', name: 'departmentName' },
  { key: 'costCenterId', label: '成本中心', options: 'costCenters', name: 'costCenterName' },
  { key: 'customerId', label: '客户', flag: 'hasCustomer', options: 'customers', name: 'customerName' },
  { key: 'supplierId', label: '供应商', flag: 'hasSupplier', options: 'suppliers', name: 'supplierName' },
];
const auxiliaryOptionLabel = (option, field) => option[field.name] || option.name || option.code || `#${option.id}`;
const employeeOptionValue = option => `${option.employeeSource || 'user'}:${option.id}`;
const employeeSelection = computed({
  get: () => transactionForm.employeeId ? `${transactionForm.employeeSource || 'user'}:${transactionForm.employeeId}` : '',
  set: value => {
    const [source, id] = String(value || '').split(':');
    transactionForm.employeeId = id ? Number(id) : null;
    transactionForm.employeeSource = id ? source : null;
  },
});
const selectedCashAccounts = computed(() => {
  const accounts = cashOptions.value?.accounts;
  let contra;
  if (transactionForm.type === 'income') {
    contra = accounts?.income?.[['sales', 'sales_income'].includes(transactionForm.category) ? 'sales' : 'otherIncome'];
  } else {
    const key = { purchase_expense: 'purchaseExpense', finance_fee: 'financeFee' }[transactionForm.category] || 'default';
    contra = accounts?.expense?.[key];
  }
  return [accounts?.cash, contra];
});
const cashAuxiliaryReady = computed(() => !cashOptionsLoading.value && !cashOptionsError.value && selectedCashAccounts.value.every(account => account?.id));
const auxiliaryRequired = flag => Boolean(flag) && selectedCashAccounts.value.some(account => [true, 1, '1', 'true'].includes(account?.[flag]));
const auxiliaryHint = computed(() => {
  const required = [...auxiliarySelectFields, { label: '员工', flag: 'hasEmployee' }, { label: '项目名称', flag: 'hasProject' }]
    .filter(field => auxiliaryRequired(field.flag)).map(field => field.label);
  if (!cashAuxiliaryReady.value) return '当前现金或对方科目未配置，请联系财务管理员检查科目映射。';
  return required.length ? `当前现金及对方科目要求填写：${required.join('、')}。` : '当前现金及对方科目无必填辅助项，可按实际业务选填。';
});
const loadCashOptions = async () => {
  const sequence = ++cashOptionsSequence;
  cashOptions.value = null;
  cashOptionsLoading.value = true;
  cashOptionsError.value = '';
  try {
    const response = await financeApi.cashTransactions.getOptions();
    if (sequence !== cashOptionsSequence || !dialogVisible.value) return;
    const data = parseResponseData(response, {});
    if (!data?.accounts || !['departments', 'costCenters', 'customers', 'suppliers', 'employees'].every(key => Array.isArray(data[key]))) {
      throw new Error('现金辅助核算选项不完整，请重新加载');
    }
    cashOptions.value = data;
  } catch (error) {
    if (sequence !== cashOptionsSequence || !dialogVisible.value) return;
    cashOptionsError.value = getApiErrorMessage(error, '加载现金辅助核算选项失败，请重试');
  } finally {
    if (sequence === cashOptionsSequence) cashOptionsLoading.value = false;
  }
};
onBeforeUnmount(() => { cashOptionsSequence += 1; });

// 导入相关
const importLoading = ref(false);
const importFileList = ref([]);

// 数据列表与导航
const transactionList = ref([]);
const {
  previousItem: previousViewTransaction,
  nextItem: nextViewTransaction,
  hasPrevious: hasPreviousViewTransaction,
  hasNext: hasNextViewTransaction,
  setCurrentItem: setCurrentViewTransaction,
} = useListDetailNavigation(transactionList);

const currentTransactionIndex = computed(() => {
  if (!currentTransaction.value?.id) return -1;
  return transactionList.value.findIndex(item => item.id === currentTransaction.value.id);
});

// 交易统计
const transactionStats = reactive({
  totalCount: 0,
  totalIncome: 0,
  totalExpense: 0,
  netAmount: 0,
});

// 本页动态汇总合计
const pageTotals = computed(() => {
  let income = 0;
  let expense = 0;
  for (const item of transactionList.value) {
    const val = Number(item.amount) || 0;
    if (item.type === 'income') income += val;
    else expense += val;
  }
  return {
    income,
    expense,
    net: income - expense,
  };
});

// 搜索表单
const searchForm = reactive({
  dateRange: null,
  type: '',
  category: '',
});

// 交易表单
const transactionForm = reactive({
  id: null,
  type: 'income',
  transactionDate: formatLocalDate(new Date()),
  amount: 0,
  category: '',
  counterparty: '',
  description: '',
  referenceNumber: '',
  transactionNumber: '',
  departmentId: null,
  costCenterId: null,
  customerId: null,
  supplierId: null,
  employeeId: null,
  employeeSource: null,
  projectId: null,
  projectName: '',
  settlementMethod: null,
  invoiceNumber: null,
});

// 表单验证规则
const transactionRules = computed(() => ({
  type: [
    { required: true, message: '请选择交易类型', trigger: 'change' },
  ],
  transactionDate: [
    { required: true, message: '请选择交易日期', trigger: 'change' },
  ],
  amount: [
    { required: true, message: '请输入金额', trigger: 'blur' },
    { type: 'number', min: 0.01, message: '金额必须大于0', trigger: 'blur' },
  ],
  category: [
    { required: true, message: '请选择分类', trigger: 'change' },
  ],
  description: [
    { required: true, message: '请输入交易描述', trigger: 'blur' },
  ],
  ...Object.fromEntries([...auxiliarySelectFields, { key: 'employeeId', label: '员工', flag: 'hasEmployee' }].map(field => [
    field.key, [{ type: 'any', required: auxiliaryRequired(field.flag), message: `请选择${field.label}`, trigger: 'change' }],
  ])),
  projectName: [{ validator: (_rule, value, callback) => {
    if (auxiliaryRequired('hasProject') && !String(value || '').trim()) return callback(new Error('请填写项目名称'));
    callback();
  }, trigger: 'blur' }, { max: 200, message: '项目名称不能超过200字', trigger: 'blur' }],
}));

const handleTypeChange = () => {
  transactionForm.category = '';
};

// 获取交易类型文本
const getTransactionTypeText = (type) => ({ income: '收入', expense: '支出' })[type] || type;

// 获取分类文本
const getCategoryText = (category) => {
  const categoryMap = {
    sales: '销售收入',
    other_income: '其他收入',
    office: '办公费用',
    travel: '差旅费',
    meal: '餐饮费',
    other_expense: '其他支出',
  };
  return categoryMap[category] || category;
};

// 获取审核状态类型
const getAuditStatusType = (status) => {
  return getApprovalStatusColor(status);
};

// 获取审核状态文本
const getAuditStatusText = (status) => status === 'void' ? '已作废' : getApprovalStatusText(status) || '草稿';

const handleRowSelect = (row) => {
  if (row) selectedTransaction.value = row;
};

const handleRowClick = (row) => {
  handleRowSelect(row);
};

const searchTransactions = () => {
  currentPage.value = 1;
  loadTransactions();
};

// 重置搜索
const resetSearch = () => {
  searchForm.dateRange = null;
  searchForm.type = '';
  searchForm.category = '';
  searchTransactions();
};

// 显示新增对话框
const showAddDialog = async () => {
  dialogTitle.value = '新增现金交易';
  resetTransactionForm();
  dialogVisible.value = true;
  void loadCashOptions();
  await nextTick();
  transactionFormRef.value?.clearValidate();
};

// 重置表单
const resetTransactionForm = () => {
  transactionForm.id = null;
  transactionForm.type = 'income';
  transactionForm.transactionDate = formatLocalDate(new Date());
  transactionForm.amount = 0;
  transactionForm.category = '';
  transactionForm.counterparty = '';
  transactionForm.description = '';
  transactionForm.referenceNumber = '';
  transactionForm.transactionNumber = '';
  Object.assign(transactionForm, { departmentId: null, costCenterId: null, customerId: null, supplierId: null, employeeId: null, employeeSource: null, projectId: null, projectName: '', settlementMethod: null, invoiceNumber: null });
};

// 编辑交易
const editTransaction = async (row) => {
  dialogTitle.value = '编辑现金交易';
  resetTransactionForm();
  Object.assign(transactionForm, {
    ...row,
    amount: parseFloat(row.amount) || 0,
  });
  dialogVisible.value = true;
  void loadCashOptions();
  await nextTick();
  transactionFormRef.value?.clearValidate();
};

// 查看交易详情
const handleView = (row) => {
  currentTransaction.value = { ...row };
  selectedTransaction.value = row;
  setCurrentViewTransaction(row);
  viewDialogVisible.value = true;
};

const handleViewPrevious = () => {
  if (!actionPending.value && !saveLoading.value && previousViewTransaction.value) handleView(previousViewTransaction.value);
};

const handleViewNext = () => {
  if (!actionPending.value && !saveLoading.value && nextViewTransaction.value) handleView(nextViewTransaction.value);
};

const cashTransactionViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewTransaction.value,
  hasNext: hasNextViewTransaction.value,
  loading: actionPending.value || saveLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

// 提交审核
const submitForAudit = async (row) => {
  if (!row?.id || actionPending.value || batchBusy.value || !['draft', 'rejected'].includes(row.status || 'draft')) return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      '确定要提交该交易进行审核吗？',
      '提交审核',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning',
      }
    );

    await financeApi.cashTransactions.submit(row.id);
    row.status = 'pending';
    ElMessage.success('已提交审核');
    loadTransactions();
    if (viewDialogVisible.value && currentTransaction.value.id === row.id) {
      currentTransaction.value.status = 'pending';
    }
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('提交审核失败:', error);
      ElMessage.error('提交失败: ' + (getApiErrorMessage(error, '未知错误')));
    }
  } finally {
    actionPending.value = false;
  }
};

// 审核操作
const handleAudit = (row) => {
  if (!row?.id || actionPending.value || batchBusy.value || !['pending', 'reviewed'].includes(row.status)) return;
  actionPending.value = true;
  ElMessageBox.prompt('请输入审核意见(选填)', '审核', {
    confirmButtonText: '通过',
    cancelButtonText: '驳回',
    distinguishCancelAndClose: true,
    inputPlaceholder: '审核意见',
    beforeClose: async (action, instance, done) => {
      if (instance.confirmButtonLoading || instance.cancelButtonLoading) return;
      if (action === 'close') {
        done();
        return;
      }

      const remark = instance.inputValue;
      const isApprove = action === 'confirm';

      try {
        instance.confirmButtonLoading = true;
        instance.cancelButtonLoading = true;

        if (isApprove) {
          await financeApi.cashTransactions.approve(row.id, { remark });
          row.status = 'approved';
          ElMessage.success('审核通过');
          if (viewDialogVisible.value && currentTransaction.value.id === row.id) {
            currentTransaction.value.status = 'approved';
          }
        } else {
          await financeApi.cashTransactions.reject(row.id, { remark });
          row.status = 'rejected';
          ElMessage.warning('已驳回');
          if (viewDialogVisible.value && currentTransaction.value.id === row.id) {
            currentTransaction.value.status = 'rejected';
          }
        }

        loadTransactions();
        done();
      } catch (error) {
        console.error('审核失败:', error);
        ElMessage.error('审核操作失败: ' + (getApiErrorMessage(error, '未知错误')));
      } finally {
        instance.confirmButtonLoading = false;
        instance.cancelButtonLoading = false;
      }
    },
  }).catch(() => {}).finally(() => { actionPending.value = false; });
};

// 保存交易
const saveTransaction = async () => {
  if (!transactionFormRef.value || saveLoading.value) return;
  if (!cashAuxiliaryReady.value) return ElMessage.warning(cashOptionsError.value || '请先加载完整的现金辅助核算选项');
  saveLoading.value = true;
  try {
    const valid = await transactionFormRef.value.validate().catch(() => false);
    if (!valid) return;
    const data = { ...transactionForm, projectName: String(transactionForm.projectName || '').trim() || null };

    if (data.id) {
      await financeApi.cashTransactions.update(data.id, data);
      ElMessage.success('交易更新成功');
    } else {
      await financeApi.cashTransactions.create(data);
      ElMessage.success('交易创建成功');
    }

    dialogVisible.value = false;
    loadTransactions();
    if (viewDialogVisible.value && currentTransaction.value.id === data.id) {
      handleView(data);
    }
  } catch (error) {
    console.error('保存交易失败:', error);
    ElMessage.error(`保存失败: ${getApiErrorMessage(error, '未知错误')}`);
  } finally {
    saveLoading.value = false;
  }
};

const voidTransaction = async (row) => {
  if (!row?.id || voidingId.value || actionPending.value || batchBusy.value || row.status !== 'approved') return;
  actionPending.value = true;
  voidingId.value = row.id;
  try {
    const { value } = await ElMessageBox.prompt(
      `作废现金交易 ${row.transactionNumber} 将冲销关联凭证，请填写原因。`,
      '作废现金交易',
      {
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        inputPlaceholder: '作废原因',
        inputValidator: (reason) => String(reason || '').trim() ? true : '请填写作废原因',
      }
    );
    await financeApi.cashTransactions.void(row.id, { reason: value.trim() });
    row.status = 'void';
    ElMessage.success('现金交易已作废并冲销凭证');
    if (viewDialogVisible.value && currentTransaction.value.id === row.id) {
      currentTransaction.value.status = 'void';
    }
    await loadTransactions();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '作废失败'));
  } finally {
    voidingId.value = null;
    actionPending.value = false;
  }
};

// 删除交易
const deleteTransaction = async (row) => {
  if (!row?.id || actionPending.value || batchBusy.value || !['draft', 'rejected'].includes(row.status || 'draft')) return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确定要删除交易 "${row.description}" 吗？`,
      '确认删除',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning',
      }
    );

    await financeApi.cashTransactions.delete(row.id);
    ElMessage.success('交易删除成功');
    if (viewDialogVisible.value && currentTransaction.value.id === row.id) {
      viewDialogVisible.value = false;
    }
    loadTransactions();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('删除交易失败:', error);
      ElMessage.error(`删除失败: ${getApiErrorMessage(error, '未知错误')}`);
    }
  } finally {
    actionPending.value = false;
  }
};

// 加载交易列表
let cashListRequestSeq = 0;
const loadTransactions = async () => {
  const requestSeq = ++cashListRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      ...searchForm,
    };

    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }

    const response = await financeApi.cashTransactions.getList(params);
    if (requestSeq !== cashListRequestSeq) return;
    transactionList.value = response.data?.transactions || [];
    total.value = parseInt(response.data?.total) || 0;

    if (transactionList.value.length > 0) {
      const matching = selectedTransaction.value
        ? transactionList.value.find(t => t.id === selectedTransaction.value.id)
        : null;
      selectedTransaction.value = matching || transactionList.value[0];
      nextTick(() => {
        transactionTableRef.value?.setCurrentRow?.(selectedTransaction.value);
      });
    } else {
      selectedTransaction.value = null;
    }

    loadStats();
  } catch (error) {
    if (requestSeq !== cashListRequestSeq) return;
    console.error('获取交易列表失败:', error);
    ElMessage.error('获取交易列表失败: ' + (getApiErrorMessage(error, '未知错误')));
  } finally {
    if (requestSeq === cashListRequestSeq) {
      loading.value = false;
    }
  }
};

// 加载统计数据
const loadStats = async () => {
  try {
    const statsParams = {};
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      statsParams.startDate = searchForm.dateRange[0];
      statsParams.endDate = searchForm.dateRange[1];
    }
    if (searchForm.type) statsParams.type = searchForm.type;
    if (searchForm.category) statsParams.category = searchForm.category;
    const response = Object.keys(statsParams).length
      ? await financeApi.cashTransactions.getStats(statsParams)
      : await financeApi.cashTransactions.getStats();
    if (response.data) {
      Object.assign(transactionStats, response.data);
    }
  } catch (error) {
    console.error('获取统计数据失败:', error);
  }
};

// 显示导入对话框
const showImportDialog = () => {
  importDialogVisible.value = true;
  importFileList.value = [];
};

// 文件变化处理
const handleFileChange = (file, fileList) => {
  importFileList.value = fileList.slice(-1);
};

// 文件移除处理
const handleFileRemove = () => {
  importFileList.value = [];
};

// 导入数据
const importTransactions = async () => {
  if (importLoading.value) return;
  if (importFileList.value.length === 0) {
    ElMessage.warning('请选择要导入的文件');
    return;
  }

  const formData = new FormData();
  formData.append('file', importFileList.value[0].raw);

  importLoading.value = true;
  try {
    await financeApi.cashTransactions.import(formData);
    ElMessage.success('导入成功');
    importDialogVisible.value = false;
    loadTransactions();
  } catch (error) {
    console.error('导入失败:', error);
    ElMessage.error('导入失败: ' + (getApiErrorMessage(error, '未知错误')));
  } finally {
    importLoading.value = false;
  }
};

// 导出数据
const exportTransactions = async () => {
  try {
    const params = {
      ...searchForm,
    };

    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }

    const response = await financeApi.cashTransactions.export(params);
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `现金交易记录_${formatLocalDate(new Date())}.xlsx`;
    link.click();
    URL.revokeObjectURL(link.href);
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出失败:', error);
    ElMessage.error('导出失败: ' + (getApiErrorMessage(error, '未知错误')));
  }
};

// 打印收支明细单
const printCashStatement = async () => {
  try {
    const list = transactionList.value;
    if (!list || list.length === 0) {
      ElMessage.warning('当前没有可打印的现金交易数据');
      return;
    }

    const items = list.map((item, index) => {
      const amountText = formatCurrency(item.amount);
      return {
        index: index + 1,
        transactionDate: formatDate(item.transactionDate),
        referenceNumber: item.referenceNumber || item.transactionNumber || '-',
        counterparty: item.counterparty || '-',
        description: item.description || '-',
        incomeAmount: item.type === 'income' ? amountText : '-',
        expenseAmount: item.type === 'expense' ? amountText : '-',
        balance: item.balance !== null && item.balance !== undefined ? formatCurrency(item.balance) : '—',
      };
    });

    const printData = {
      printDate: formatLocalDate(new Date()),
      totalIncome: formatCurrency(transactionStats.totalIncome),
      totalExpense: formatCurrency(transactionStats.totalExpense),
      finalBalance: formatCurrency(transactionStats.netAmount),
      netAmount: formatCurrency(transactionStats.netAmount),
      totalCount: transactionStats.totalCount,
      items,
    };

    if (printService && typeof printService.previewByDefaultTemplate === 'function') {
      await printService.previewByDefaultTemplate('finance', 'cash_statement', printData);
    } else if (printService && typeof printService.generateByDefaultTemplate === 'function') {
      const html = await printService.generateByDefaultTemplate('finance', 'cash_statement', printData);
      await printService.previewDocument(html);
    } else {
      window.print();
    }
  } catch (error) {
    console.error('打印现金收支表失败:', error);
    ElMessage.error('打印失败: ' + (getApiErrorMessage(error, '未知错误')));
  }
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadTransactions();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadTransactions();
};

let activatedOnce = false;

onMounted(() => {
  loadTransactions();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadTransactions();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(transactionList, transactionTableRef)
const batchActions = createFinanceBatchActions('cashTransactions', financeApi)
</script>

<style scoped>
.cash-transactions-container {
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

.text-success {
  color: var(--color-success, #67c23a);
}

.text-danger {
  color: var(--color-danger, #f56c6c);
}

.journal-card {
  margin-bottom: 20px;
}

/* 序时簿工具栏与样式（对标 Entries.vue） */
.cash-transactions-container .journal-toolbar,
.journal-heading,
.journal-actions,
.journal-selection,
.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.cash-transactions-container .journal-toolbar {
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

.cash-transactions-container :deep(.journal-table.el-table) {
  border-radius: 0;
  font-variant-numeric: tabular-nums;
  --erp-table-fixed-current-bg: var(--color-primary);
}

.cash-transactions-container :deep(.journal-table .el-table__header th.el-table__cell) {
  padding: 4px 0 !important;
  font-size: 12px !important;
  font-weight: 500 !important;
  color: var(--color-text-primary) !important;
}

.cash-transactions-container :deep(.journal-table .el-table__body td.el-table__cell) {
  padding: 2px 0 !important;
  font-size: 12px !important;
  color: var(--color-primary-text, var(--color-primary)) !important;
  transition: none !important;
}

.cash-transactions-container :deep(.journal-table .cell) {
  padding: 0 6px;
  line-height: 24px;
}

.cash-transactions-container :deep(.journal-table .el-table__row) {
  cursor: pointer;
}

.cash-transactions-container :deep(.journal-table .el-table__body tr.current-row > td.el-table__cell) {
  background: var(--color-primary) !important;
  color: var(--color-on-primary) !important;
}

.amount-income {
  color: var(--color-success, #67c23a);
  font-weight: 600;
}

.amount-expense {
  color: var(--color-danger, #f56c6c);
  font-weight: 600;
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

.transaction-detail-header {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
  padding: 16px;
  background: var(--color-bg-hover, #f8f9fa);
  border-radius: 6px;
}

.transaction-detail-header .detail-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.transaction-detail-header .label {
  color: var(--color-text-secondary);
  font-size: 13px;
}

.transaction-detail-header .value {
  color: var(--color-text-primary);
  font-weight: 500;
}

.dialog-footer {
  width: 100%;
}

.import-upload {
  text-align: center;
}
</style>
