<!--
/**
 * Expenses.vue
 * @description 费用台账页面
 * @date 2026-01-17
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page expenses-container">
    <!-- 页面标题 -->
    <PageHeader title="费用台账" subtitle="管理日常费用录入与审批">
      <template #actions>
        <el-button
          v-permission="'finance:expenses:update'"
          @click="handleSyncDingtalk"
          :loading="syncing"
          :disabled="operationBusy || batchBusy"
        >
          <el-icon><Refresh /></el-icon> 同步钉钉审批
        </el-button>
        <el-button v-permission="'finance:expenses:create'" type="primary" @click="handleAdd">
          <el-icon><Plus /></el-icon> 新增费用
        </el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.totalCount || 0 }}</div>
        <div class="stat-label">总费用笔数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-warning">{{ stats.pendingCount || 0 }}</div>
        <div class="stat-label">待审批</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ stats.approvedCount || 0 }}</div>
        <div class="stat-label">已审批</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ formatMoney(stats.paidAmount) }}</div>
        <div class="stat-label">已付款总额</div>
      </el-card>
    </div>

    <!-- 搜索筛选 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      @update:expanded="showAdvancedSearch = $event"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="费用类型">
          <el-cascader
            v-model="searchForm.categoryId"
            :options="categoryTree"
            :props="{ value: 'id', label: 'name', checkStrictly: true, emitPath: false }"
            placeholder="全部类型"
            clearable
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="全部状态" clearable>
            <el-option label="草稿" value="draft" />
            <el-option label="待审批" value="pending" />
            <el-option label="已审批" value="approved" />
            <el-option label="已驳回" value="rejected" />
            <el-option label="已付款" value="paid" />
            <el-option label="已取消" value="cancelled" />
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="日期范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
        <el-form-item label="关键词">
          <el-input v-model="searchForm.keyword" placeholder="标题/编号/收款方" clearable />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>费用报销序时簿</strong>
          <TableInteractionHelp content="序时管理日常费用录入与全生命周期审批，单击选中行，双击查看详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              type="primary"
              size="small"
              :icon="Plus"
              v-permission="'finance:expenses:create'"
              @click="handleAdd"
            >
              新增费用
            </el-button>
            <el-button size="small" :disabled="!selectedExpense" @click="handleView(selectedExpense)">
              查看详情
            </el-button>
            <el-button
              v-if="selectedExpense && ['draft', 'rejected'].includes(selectedExpense.status)"
              v-permission="'finance:expenses:update'"
              size="small"
              type="warning"
              plain
              :icon="Edit"
              :disabled="operationBusy"
              @click="handleEdit(selectedExpense)"
            >
              编辑
            </el-button>
            <el-button
              v-if="selectedExpense && ['draft', 'rejected'].includes(selectedExpense.status)"
              v-permission="'finance:expenses:update'"
              size="small"
              type="success"
              plain
              :icon="Promotion"
              :disabled="operationBusy"
              @click="handleSubmit(selectedExpense)"
            >
              提交
            </el-button>
            <el-button
              v-if="selectedExpense && selectedExpense.status === 'pending'"
              v-permission="'finance:expenses:approve'"
              size="small"
              type="success"
              plain
              :icon="Check"
              :disabled="operationBusy"
              @click="handleApprove(selectedExpense)"
            >
              审批
            </el-button>
            <el-button
              v-if="selectedExpense && selectedExpense.status === 'approved'"
              v-permission="'finance:expenses:pay'"
              size="small"
              type="primary"
              plain
              :icon="Wallet"
              :disabled="operationBusy"
              @click="handlePay(selectedExpense)"
            >
              付款
            </el-button>
            <el-button
              v-if="selectedExpense && selectedExpense.status === 'paid'"
              v-permission="'finance:expenses:pay'"
              size="small"
              type="danger"
              plain
              :icon="CircleClose"
              :disabled="operationBusy"
              @click="handleVoidPayment(selectedExpense)"
            >
              作废付款
            </el-button>
            <el-button
              v-if="
                selectedExpense &&
                ['draft', 'pending', 'approved', 'rejected'].includes(selectedExpense.status)
              "
              v-permission="'finance:expenses:update'"
              size="small"
              type="info"
              plain
              :icon="Close"
              :disabled="operationBusy"
              @click="handleCancelExpense(selectedExpense)"
            >
              取消
            </el-button>
            <el-button
              v-if="
                selectedExpense && ['draft', 'rejected', 'cancelled'].includes(selectedExpense.status)
              "
              v-permission="'finance:expenses:delete'"
              size="small"
              type="danger"
              plain
              :icon="Delete"
              :disabled="operationBusy"
              @click="handleDelete(selectedExpense)"
            >
              删除
            </el-button>
            <el-button
              v-permission="'finance:expenses:update'"
              size="small"
              :loading="syncing"
              :icon="Refresh"
              @click="handleSyncDingtalk"
            >
              同步钉钉审批
            </el-button>
            <el-button size="small" :icon="Refresh" :disabled="loading" @click="fetchExpenses">
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="refreshFinanceBatch"
            :loading="loading || operationBusy"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button
                size="small"
                :disabled="loading || operationBusy || busy"
                @click="refreshFinanceBatch"
                >刷新</el-button
              >
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedExpense">
            <span
              >已选单据：<strong>{{
                selectedExpense.expenseNumber || `ID:${selectedExpense.id}`
              }}</strong></span
            >
            <span>标题：{{ selectedExpense.title }}</span>
            <span>类别：{{ selectedExpense.categoryName || '-' }}</span>
            <span
              >金额：<strong class="text-primary">{{
                formatMoney(selectedExpense.amount)
              }}</strong></span
            >
            <span v-if="selectedExpense.payee">收款方：{{ selectedExpense.payee }}</span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedExpense.status)" size="small">
                {{ getStatusText(selectedExpense.status) }}
              </el-tag>
            </span>
            <span
              v-if="selectedExpense.voucherDisplayNumber || selectedExpense.voucherEntryNumber"
              class="journal-hint"
            >
              关联凭证：{{
                selectedExpense.voucherDisplayNumber || selectedExpense.voucherEntryNumber
              }}
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 笔费用记录</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <TableSkeleton v-if="loading && expenseList.length === 0" />
        <el-table
          v-show="!(loading && expenseList.length === 0)"
          ref="expenseTableRef"
          :data="expenseList"
          stripe
          border
          highlight-current-row
          v-loading="loading"
          class="journal-table table-row-click w-full"
          show-overflow-tooltip
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column
            type="selection"
            width="45"
            fixed="left"
            :selectable="() => !loading && !batchBusy"
          />
          <template #empty>
            <EmptyState description="暂无费用数据" />
          </template>
          <el-table-column prop="expenseDate" label="费用日期" width="110">
            <template #default="{ row }">
              {{ formatDate(row.expenseDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="expenseNumber" label="审批编码" width="180" />
          <el-table-column prop="categoryName" label="费用类型" width="150">
            <template #default="{ row }">
              <span
                >{{ row.parentCategoryName ? row.parentCategoryName + ' / ' : ''
                }}{{ row.categoryName }}</span
              >
            </template>
          </el-table-column>
          <el-table-column prop="title" label="费用标题" min-width="180" show-overflow-tooltip />
          <el-table-column prop="amount" label="金额" width="120" align="right">
            <template #default="{ row }">
              <span class="amount-text">{{ formatMoney(row.amount) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="payee" label="收款方" width="140" show-overflow-tooltip />
          <el-table-column prop="createdByName" label="创建人" width="100" />
          <el-table-column label="记账凭证" min-width="120" align="center">
            <template #default="{ row }">
              <el-link
                v-if="row.glEntryId"
                type="primary"
                underline="never"
                @click.stop="openVoucherDetail(row)"
                title="穿透查看费用报销记账凭证"
              >
                {{ row.voucherDisplayNumber || row.voucherEntryNumber || '查看凭证' }}
              </el-link>
              <span v-else class="text-gray-300">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="{ row }">
              <el-tag :type="getStatusType(row.status)" size="small">{{
                getStatusText(row.status)
              }}</el-tag>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页费用汇总：</span>
        <span
          >本页笔数 <strong>{{ expenseList.length }} 笔</strong></span
        >
        <span
          >报销金额合计
          <strong class="text-primary">{{ formatMoney(pageTotalAmount) }}</strong></span
        >
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="fetchExpenses"
        />
      </div>
    </el-card>

    <!-- 新增/编辑/查看对话框（所有操作内置在单据内部） -->
    <AppDialog
      v-model="dialogVisible"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      :title="dialogMode === 'add' ? '新增费用' : dialogMode === 'edit' ? '编辑费用' : '费用详情'"
      :mode="dialogMode === 'view' ? 'view' : 'form'"
      width="820px"
      content-width="wide"
      :close-on-click-modal="false"
      :detail-navigation="dialogMode === 'view' ? expenseViewNavigation : null"
      :loading="expenseLoading"
    >
      <template #header v-if="dialogMode === 'view'">
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">费用详情</span>
            <span v-if="currentExpenseIndex >= 0 && expenseList.length > 0" class="dialog-page-tag">
              第 {{ currentExpenseIndex + 1 }} / {{ expenseList.length }} 笔
            </span>
            <el-tag :type="getStatusType(expenseForm.status)" size="small">
              {{ getStatusText(expenseForm.status) }}
            </el-tag>
          </div>
        </div>
      </template>

      <el-form
        :model="expenseForm"
        :rules="expenseRules"
        ref="expenseFormRef"
        label-width="100px"
        :disabled="dialogMode === 'view' || saving"
      >
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="费用编号">
              <el-input v-model="expenseForm.expenseNumber" disabled placeholder="保存时自动生成" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="费用类型" prop="categoryId">
              <el-cascader
                v-model="expenseForm.categoryId"
                :options="categoryTree"
                :props="{ value: 'id', label: 'name', emitPath: false }"
                placeholder="选择费用类型"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="费用标题" prop="title">
          <el-input v-model="expenseForm.title" placeholder="请输入费用标题" />
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="金额" prop="amount">
              <el-input-number
                v-model="expenseForm.amount"
                :precision="2"
                :min="0.01"
                :controls="false"
                placeholder="请输入金额"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="费用日期" prop="expenseDate">
              <el-date-picker
                v-model="expenseForm.expenseDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="收款方">
              <el-input v-model="expenseForm.payee" placeholder="收款方/供应商名称" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="发票号码">
              <el-input v-model="expenseForm.invoiceNumber" placeholder="相关发票号码" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="费用说明">
          <el-input
            v-model="expenseForm.description"
            type="textarea"
            :rows="3"
            placeholder="请输入费用说明"
          />
        </el-form-item>

        <!-- 审批信息（仅查看模式显示） -->
        <template v-if="dialogMode === 'view' && expenseForm.status !== 'draft'">
          <el-divider content-position="left">审批信息</el-divider>
          <el-descriptions :column="2" border>
            <el-descriptions-item label="状态">
              <el-tag :type="getStatusType(expenseForm.status)">{{
                getStatusText(expenseForm.status)
              }}</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="提交人">{{
              expenseForm.submittedByName || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="提交时间">{{
              expenseForm.submittedAt || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="审批人">{{
              expenseForm.approvedByName || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="审批时间">{{
              expenseForm.approvedAt || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="审批备注">{{
              expenseForm.approvalRemark || '-'
            }}</el-descriptions-item>
          </el-descriptions>
        </template>

        <template v-if="dialogMode === 'view' && expenseForm.status === 'paid'">
          <el-divider content-position="left">付款信息</el-divider>
          <el-descriptions :column="2" border>
            <el-descriptions-item label="付款日期">{{
              formatDate(expenseForm.paidAt)
            }}</el-descriptions-item>
            <el-descriptions-item label="付款账户">{{
              expenseForm.paymentBankAccountName || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="银行流水">{{
              expenseForm.paymentTransactionNumber || '-'
            }}</el-descriptions-item>
            <el-descriptions-item label="总账凭证">{{
              expenseForm.paymentVoucherNumber || '-'
            }}</el-descriptions-item>
          </el-descriptions>
        </template>
      </el-form>
      <template #footer>
        <div
          v-if="dialogMode === 'view'"
          class="dialog-footer flex justify-between items-center w-full"
        >
          <div class="footer-left flex items-center gap-2">
            <el-button size="small" :icon="Printer" @click="handlePrintExpense(expenseForm)">
              打印报销单
            </el-button>
            <el-button
              v-if="expenseForm.glEntryId"
              type="primary"
              plain
              size="small"
              @click="openVoucherDetail(expenseForm)"
            >
              查看记账凭证
            </el-button>
          </div>
          <div class="footer-right flex items-center gap-2">
            <el-button
              v-if="['draft', 'rejected'].includes(expenseForm.status)"
              v-permission="'finance:expenses:update'"
              size="small"
              type="warning"
              :icon="Edit"
              :disabled="operationBusy"
              @click="handleEdit(expenseForm)"
            >
              编辑
            </el-button>
            <el-button
              v-if="['draft', 'rejected'].includes(expenseForm.status)"
              v-permission="'finance:expenses:update'"
              size="small"
              type="success"
              :icon="Promotion"
              :disabled="operationBusy"
              @click="handleSubmit(expenseForm)"
            >
              提交
            </el-button>
            <el-button
              v-if="expenseForm.status === 'pending'"
              v-permission="'finance:expenses:approve'"
              size="small"
              type="success"
              :icon="Check"
              :disabled="operationBusy"
              @click="handleApprove(expenseForm)"
            >
              审批
            </el-button>
            <el-button
              v-if="expenseForm.status === 'approved'"
              v-permission="'finance:expenses:pay'"
              size="small"
              type="primary"
              :icon="Wallet"
              :disabled="operationBusy"
              @click="handlePay(expenseForm)"
            >
              付款
            </el-button>
            <el-button
              v-if="expenseForm.status === 'paid'"
              v-permission="'finance:expenses:pay'"
              size="small"
              type="danger"
              :icon="CircleClose"
              :disabled="operationBusy"
              @click="handleVoidPayment(expenseForm)"
            >
              作废付款
            </el-button>
            <el-button
              v-if="['draft', 'pending', 'approved', 'rejected'].includes(expenseForm.status)"
              v-permission="'finance:expenses:update'"
              size="small"
              type="info"
              :icon="Close"
              :disabled="operationBusy"
              @click="handleCancelExpense(expenseForm)"
            >
              取消
            </el-button>
            <el-button
              v-if="['draft', 'rejected', 'cancelled'].includes(expenseForm.status)"
              v-permission="'finance:expenses:delete'"
              size="small"
              type="danger"
              :icon="Delete"
              :disabled="operationBusy"
              @click="handleDelete(expenseForm)"
            >
              删除
            </el-button>
            <el-button size="small" @click="dialogVisible = false">关闭</el-button>
          </div>
        </div>
        <div v-else class="dialog-footer">
          <el-button @click="dialogVisible = false" :disabled="saving">取消</el-button>
          <el-button
            v-permission="expenseForm.id ? 'finance:expenses:update' : 'finance:expenses:create'"
            type="primary"
            @click="handleSave"
            :loading="saving"
            >保存</el-button
          >
          <el-button
            v-permission="expenseForm.id ? 'finance:expenses:update' : 'finance:expenses:create'"
            type="success"
            @click="handleSaveAndSubmit"
            :loading="saving"
            >保存并提交</el-button
          >
        </div>
      </template>
    </AppDialog>

    <!-- 审批对话框 -->
    <AppDialog
      v-model="approveDialogVisible"
      :close-on-click-modal="!approving"
      :close-on-press-escape="!approving"
      :show-close="!approving"
      title="费用审批"
      mode="form"
      width="500px"
    >
      <el-form :model="approveForm" label-width="80px">
        <el-form-item label="费用编号">
          <el-input :model-value="currentExpense?.expenseNumber" disabled />
        </el-form-item>
        <el-form-item label="费用标题">
          <el-input :model-value="currentExpense?.title" disabled />
        </el-form-item>
        <el-form-item label="金额">
          <el-input :model-value="formatMoney(currentExpense?.amount)" disabled />
        </el-form-item>
        <el-form-item label="审批意见">
          <el-input
            v-model="approveForm.remark"
            type="textarea"
            :rows="3"
            placeholder="请输入审批意见（可选）"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="approveDialogVisible = false" :disabled="approving">取消</el-button>
        <el-button
          v-permission="'finance:expenses:approve'"
          type="danger"
          @click="handleApproveAction('reject')"
          :loading="approving"
          >驳回</el-button
        >
        <el-button
          v-permission="'finance:expenses:approve'"
          type="success"
          @click="handleApproveAction('approve')"
          :loading="approving"
          >通过</el-button
        >
      </template>
    </AppDialog>

    <!-- 付款对话框 -->
    <AppDialog
      v-model="payDialogVisible"
      :loading="payOptionsLoading"
      :close-on-click-modal="!paying"
      :close-on-press-escape="!paying"
      :show-close="!paying"
      title="费用付款"
      mode="form"
      width="500px"
    >
      <el-form
        :model="payForm"
        :rules="payRules"
        ref="payFormRef"
        label-width="100px"
        :disabled="paying"
      >
        <el-form-item label="费用编号">
          <el-input :model-value="currentExpense?.expenseNumber" disabled />
        </el-form-item>
        <el-form-item label="付款金额">
          <el-input :model-value="formatMoney(currentExpense?.amount)" disabled />
        </el-form-item>
        <el-form-item label="付款账户" prop="bankAccountId">
          <el-select v-model="payForm.bankAccountId" placeholder="选择付款账户" class="w-full">
            <el-option
              v-for="account in bankAccounts"
              :key="account.id"
              :label="account.accountName || account.accountCode || '未命名科目'"
              :value="account.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="成本中心" prop="costCenterId">
          <el-select
            v-model="payForm.costCenterId"
            placeholder="选择费用归属成本中心"
            clearable
            class="w-full"
          >
            <el-option
              v-for="center in costCenters"
              :key="center.id"
              :label="center.name"
              :value="center.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="付款日期" prop="paymentDate">
          <el-date-picker
            v-model="payForm.paymentDate"
            type="date"
            value-format="YYYY-MM-DD"
            placeholder="选择付款日期"
            class="w-full"
          />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="payDialogVisible = false" :disabled="paying">取消</el-button>
        <el-button
          v-permission="'finance:expenses:pay'"
          type="primary"
          @click="handlePayAction"
          :loading="paying"
          >确认付款</el-button
        >
      </template>
    </AppDialog>

    <!-- 穿透查看记账凭证弹窗（对标 A3 财务数据链） -->
    <VoucherDetailModal v-model="voucherModalVisible" :voucher-id="selectedVoucherId" />
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import TableSkeleton from '@/components/common/TableSkeleton.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue';
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection';
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { getThemeDefaultPageSize } from '@/utils/themePageSize';
import { formatLocalDate, formatDisplayDate as formatDate } from '@/utils/format';
import { ref, reactive, computed, onMounted, onActivated, nextTick, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { getApiErrorMessage } from '@/utils/errorHandler';
import {
  Plus,
  Refresh,
  Edit,
  Promotion,
  Check,
  Wallet,
  CircleClose,
  Close,
  Delete,
  Printer,
} from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import VoucherDetailModal from '../gl/entries/VoucherDetailModal.vue';
import { parseDataObject, parseListData, parsePaginatedData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import printService from '@/services/printService';
import {
  isActiveBaseCurrencyBank,
  baseCurrencyBankError,
} from '../components/baseCurrencyBankAccounts';
import { loadSettlementBankAccounts } from '../components/loadSettlementBankAccounts';

// 响应式数据
const loading = ref(false);
const saving = ref(false);
const approving = ref(false);
const syncing = ref(false);
const paying = ref(false);
const actionPending = ref(false);
const expenseLoading = ref(false);
const payOptionsLoading = ref(false);
const operationBusy = computed(
  () =>
    actionPending.value ||
    saving.value ||
    approving.value ||
    paying.value ||
    expenseLoading.value ||
    payOptionsLoading.value ||
    syncing.value
);
const updateExpenseStatus = (row, status) => {
  row.status = status;
  if (selectedExpense.value?.id === row.id) selectedExpense.value.status = status;
  if (expenseForm.id === row.id) expenseForm.status = status;
};
const expenseList = ref([]);
const expenseTableRef = ref(null);
const selectedExpense = ref(null);
const voucherModalVisible = ref(false);
const selectedVoucherId = ref(null);
const openVoucherDetail = (row) => {
  if (!row) return;
  selectedVoucherId.value = row.glEntryId || null;
  voucherModalVisible.value = true;
};
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(20));
const showAdvancedSearch = ref(false);
const categoryTree = ref([]);
const bankAccounts = ref([]);
const costCenters = ref([]);
const stats = ref({});

const {
  previousItem: previousExpense,
  nextItem: nextExpense,
  hasPrevious: hasPreviousExpense,
  hasNext: hasNextExpense,
  setCurrentItem: setCurrentExpenseItem,
} = useListDetailNavigation(expenseList);

const handleViewPrevious = () => {
  if (previousExpense.value) {
    handleView(previousExpense.value);
  }
};

const handleViewNext = () => {
  if (nextExpense.value) {
    handleView(nextExpense.value);
  }
};

const expenseViewNavigation = computed(() => ({
  hasPrevious: hasPreviousExpense.value,
  hasNext: hasNextExpense.value,
  loading: loading.value || operationBusy.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

const currentExpenseIndex = computed(() => {
  if (!expenseForm.id) return -1;
  return expenseList.value.findIndex((item) => item.id === expenseForm.id);
});

const pageTotalAmount = computed(() => {
  return expenseList.value.reduce((sum, item) => sum + Number(item.amount || 0), 0);
});

const handleRowSelect = (row) => {
  selectedExpense.value = row;
};
const handleRowClick = (row) => {
  selectedExpense.value = row;
};
const handleRowDblClick = (row) => {
  selectedExpense.value = row;
  handleView(row);
};

const handlePrintExpense = async (row) => {
  try {
    const html = await printService.generateByDefaultTemplate('finance', 'expense_claim', {
      expenseNumber: row.expenseNumber,
      title: row.title,
      categoryName: row.categoryName,
      amount: formatMoney(row.amount),
      expenseDate: formatDate(row.expenseDate),
      payee: row.payee,
      createdByName: row.createdByName,
      description: row.description,
      status: getStatusText(row.status),
    });
    printService.previewDocument(html);
  } catch {
    ElMessage.info(`准备打印报销单：${row.expenseNumber || row.title}`);
  }
};

// 搜索表单
const searchForm = reactive({
  categoryId: null,
  status: '',
  dateRange: null,
  keyword: '',
});

// 对话框
const dialogVisible = ref(false);
const dialogMode = ref('add'); // add, edit, view
const expenseFormRef = ref(null);
const expenseForm = reactive({
  id: null,
  expenseNumber: '',
  categoryId: null,
  title: '',
  amount: null,
  expenseDate: '',
  payee: '',
  invoiceNumber: '',
  description: '',
  status: 'draft',
});

const expenseRules = {
  categoryId: [{ required: true, message: '请选择费用类型', trigger: 'change' }],
  title: [{ required: true, message: '请输入费用标题', trigger: 'blur' }],
  amount: [
    { required: true, message: '请输入金额', trigger: 'blur' },
    { type: 'number', min: 0.01, message: '金额必须大于0', trigger: 'change' },
  ],
  expenseDate: [{ required: true, message: '请选择费用日期', trigger: 'change' }],
};

// 审批对话框
const approveDialogVisible = ref(false);
const currentExpense = ref(null);
const approveForm = reactive({
  remark: '',
});

// 付款对话框
const payDialogVisible = ref(false);
const dialogRequests = usePageRequestScope({
  onLeave: () => {
    dialogVisible.value = false;
    payDialogVisible.value = false;
  },
});
watch(
  dialogVisible,
  (visible) => {
    if (!visible) {
      dialogRequests.start('expense');
      expenseLoading.value = false;
    }
  },
  { flush: 'sync' }
);
watch(
  payDialogVisible,
  (visible) => {
    if (!visible) {
      dialogRequests.start('pay');
      payOptionsLoading.value = false;
    }
  },
  { flush: 'sync' }
);
const payFormRef = ref(null);
const payForm = reactive({
  bankAccountId: null,
  costCenterId: null,
  paymentDate: formatLocalDate(new Date()),
});
const payRules = {
  bankAccountId: [{ required: true, message: '请选择付款账户', trigger: 'change' }],
  paymentDate: [{ required: true, message: '请选择付款日期', trigger: 'change' }],
};

// 格式化函数
const formatAmount = (value) => {
  if (value === null || value === undefined || value === '') return '-';
  const amount = Number(value);
  if (Number.isNaN(amount)) return '-';
  return amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};
const formatMoney = (value) => {
  const formatted = formatAmount(value);
  return formatted === '-' ? '-' : `¥${formatted}`;
};

const getStatusType = (status) => {
  const map = {
    draft: 'info',
    pending: 'warning',
    approved: 'success',
    rejected: 'danger',
    paid: '',
    cancelled: 'info',
  };
  return map[status] || 'info';
};

const getStatusText = (status) => {
  const map = {
    draft: '草稿',
    pending: '待审批',
    approved: '已审批',
    rejected: '已驳回',
    paid: '已付款',
    cancelled: '已取消',
  };
  return map[status] || status;
};

// 数据获取
let expensesRequestSeq = 0;
const fetchExpenses = async () => {
  const requestSeq = ++expensesRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
    };
    if (searchForm.categoryId) params.categoryId = searchForm.categoryId;
    if (searchForm.status) params.status = searchForm.status;
    if (searchForm.dateRange?.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    if (searchForm.keyword) params.keyword = searchForm.keyword;

    const res = await financeApi.getExpenses(params);
    if (requestSeq !== expensesRequestSeq) return;
    const pageData = parsePaginatedData(res, { enableLog: false });
    expenseList.value = pageData.list;
    total.value = pageData.total;
    if (selectedExpense.value?.id) {
      selectedExpense.value =
        expenseList.value.find((item) => item.id === selectedExpense.value.id) ||
        expenseList.value[0] ||
        null;
    } else if (expenseList.value.length > 0) {
      selectedExpense.value = expenseList.value[0];
    } else {
      selectedExpense.value = null;
    }
    if (dialogVisible.value && dialogMode.value === 'view' && expenseForm.id) {
      const refreshed = expenseList.value.find((item) => item.id === expenseForm.id);
      if (refreshed) {
        Object.assign(expenseForm, refreshed);
      }
    }
  } catch (error) {
    if (requestSeq !== expensesRequestSeq) return;
    console.error('获取费用列表失败:', error);
  } finally {
    if (requestSeq === expensesRequestSeq) {
      loading.value = false;
    }
  }
};

const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  fetchExpenses();
};

const fetchCategories = async () => {
  try {
    const res = await financeApi.getExpenseCategories({ tree: 'true' });
    categoryTree.value = parseListData(res, { enableLog: false });
  } catch (error) {
    console.error('获取费用类型失败:', error);
  }
};

const fetchStats = async () => {
  try {
    const res = await financeApi.getExpenseStats();
    const data = parseDataObject(res, { enableLog: false }) || {};
    stats.value = data.overview || {};
  } catch (error) {
    console.error('获取统计数据失败:', error);
  }
};

// 搜索
const handleSearch = () => {
  currentPage.value = 1;
  fetchExpenses();
};

const handleReset = () => {
  searchForm.categoryId = null;
  searchForm.status = '';
  searchForm.dateRange = null;
  searchForm.keyword = '';
  handleSearch();
};

// 新增费用
const handleAdd = async () => {
  dialogRequests.start('expense');
  expenseLoading.value = false;
  dialogMode.value = 'add';
  Object.assign(expenseForm, {
    id: null,
    expenseNumber: '',
    categoryId: null,
    title: '',
    amount: null,
    expenseDate: formatLocalDate(new Date()),
    payee: '',
    invoiceNumber: '',
    description: '',
    status: 'draft',
  });
  dialogVisible.value = true;
  await nextTick();
  expenseFormRef.value?.clearValidate();
};

// 查看
const handleView = async (row) => {
  return loadExpenseDialog(row, 'view');
};

// 编辑
const handleEdit = async (row) => {
  return loadExpenseDialog(row, 'edit');
};

const loadExpenseDialog = async (row, mode) => {
  if (!row?.id || operationBusy.value) return;
  const isCurrent = dialogRequests.start('expense');
  const wasOpen = dialogVisible.value;
  expenseLoading.value = true;
  if (!wasOpen) dialogMode.value = mode;
  dialogVisible.value = true;
  try {
    const res = await financeApi.getExpense(row.id);
    if (!isCurrent()) return;
    const data = { ...(parseDataObject(res, { enableLog: false }) || {}) };
    if (data.amount) data.amount = parseFloat(data.amount);
    Object.keys(expenseForm).forEach((key) => {
      delete expenseForm[key];
    });
    Object.assign(expenseForm, data);
    dialogMode.value = mode;
    setCurrentExpenseItem(row);
    selectedExpense.value = row;
    await nextTick();
    if (isCurrent()) expenseFormRef.value?.clearValidate();
  } catch (error) {
    if (!isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '获取费用详情失败'));
    if (!wasOpen) dialogVisible.value = false;
  } finally {
    if (isCurrent()) expenseLoading.value = false;
  }
};

// 保存
const handleSave = async () => {
  if (saving.value || !expenseFormRef.value) return;
  saving.value = true;
  try {
    if (!(await expenseFormRef.value.validate().catch(() => false))) return;

    const data = {
      categoryId: expenseForm.categoryId,
      title: expenseForm.title,
      amount: expenseForm.amount,
      expenseDate: expenseForm.expenseDate,
      payee: expenseForm.payee,
      invoiceNumber: expenseForm.invoiceNumber,
      description: expenseForm.description,
    };

    if (dialogMode.value === 'add') {
      await financeApi.createExpense(data);
    } else {
      await financeApi.updateExpense(expenseForm.id, data);
    }

    ElMessage.success(dialogMode.value === 'add' ? '创建成功' : '更新成功');
    dialogVisible.value = false;
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(`保存失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    saving.value = false;
  }
};

// 保存并提交
const handleSaveAndSubmit = async () => {
  if (saving.value || !expenseFormRef.value) return;
  saving.value = true;
  try {
    if (!(await expenseFormRef.value.validate().catch(() => false))) return;

    const data = {
      categoryId: expenseForm.categoryId,
      title: expenseForm.title,
      amount: expenseForm.amount,
      expenseDate: expenseForm.expenseDate,
      payee: expenseForm.payee,
      invoiceNumber: expenseForm.invoiceNumber,
      description: expenseForm.description,
    };

    let expenseId = expenseForm.id;
    if (dialogMode.value === 'add') {
      const res = await financeApi.createExpense(data);
      const createdExpense = parseDataObject(res, { enableLog: false }) || {};
      expenseId = createdExpense.id;
      if (expenseId) {
        expenseForm.id = expenseId;
        expenseForm.expenseNumber = createdExpense.expenseNumber || expenseForm.expenseNumber;
        dialogMode.value = 'edit';
      }
    } else {
      await financeApi.updateExpense(expenseForm.id, data);
    }

    if (!expenseId) {
      throw new Error('保存成功但未返回费用ID，无法提交审批');
    }

    // 提交审批
    await financeApi.submitExpense(expenseId);
    ElMessage.success('已保存并提交审批');
    dialogVisible.value = false;
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(`操作失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    saving.value = false;
  }
};

// 提交审批
const handleSubmit = async (row) => {
  if (!row?.id || operationBusy.value || !['draft', 'rejected'].includes(row.status)) return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm('确定要提交该费用进行审批吗？', '提交确认', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'info',
    });

    await financeApi.submitExpense(row.id);
    updateExpenseStatus(row, 'pending');
    ElMessage.success('已提交审批');
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`提交失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    actionPending.value = false;
  }
};

// 审批
const handleApprove = (row) => {
  currentExpense.value = row;
  approveForm.remark = '';
  approveDialogVisible.value = true;
};

const handleApproveAction = async (action) => {
  if (operationBusy.value || !currentExpense.value?.id) return;
  const expense = currentExpense.value;
  approving.value = true;
  try {
    await financeApi.approveExpense(expense.id, {
      action,
      remark: approveForm.remark,
    });
    updateExpenseStatus(expense, action === 'approve' ? 'approved' : 'rejected');
    ElMessage.success(action === 'approve' ? '审批通过' : '已驳回');
    approveDialogVisible.value = false;
    fetchExpenses();
    fetchStats();
  } catch (error) {
    ElMessage.error(`操作失败：${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    approving.value = false;
  }
};

// 付款
const handlePay = async (row) => {
  if (operationBusy.value || !row?.id || row.status !== 'approved') return;
  const isCurrent = dialogRequests.start('pay');
  const wasOpen = payDialogVisible.value;
  payOptionsLoading.value = true;
  payDialogVisible.value = true;
  try {
    const [response, accounts] = await Promise.all([
      financeApi.cost.getCostCenterOptions(),
      loadSettlementBankAccounts(
        { getBankAccounts: financeApi.getExpensePaymentAccounts },
        isCurrent
      ),
    ]);
    if (!isCurrent()) return;
    costCenters.value = parseListData(response, { enableLog: false });
    bankAccounts.value = accounts.filter(isActiveBaseCurrencyBank);
    currentExpense.value = row;
    payForm.bankAccountId = null;
    payForm.costCenterId = null;
    payForm.paymentDate = formatLocalDate(new Date());
    await nextTick();
    if (isCurrent()) payFormRef.value?.clearValidate();
  } catch (error) {
    if (!isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '获取付款选项失败'));
    if (!wasOpen) payDialogVisible.value = false;
  } finally {
    if (isCurrent()) payOptionsLoading.value = false;
  }
};

const handlePayAction = async () => {
  if (operationBusy.value || !payFormRef.value || !currentExpense.value?.id) return;
  const expense = currentExpense.value;
  paying.value = true;
  try {
    if (!(await payFormRef.value.validate().catch(() => false))) return;
    if (baseCurrencyBankError(bankAccounts.value, payForm.bankAccountId)) {
      ElMessage.warning('请选择可用的人民币银行账户');
      return;
    }
    const paymentData = {
      bankAccountId: payForm.bankAccountId,
      costCenterId: payForm.costCenterId,
      paymentDate: payForm.paymentDate,
    };
    await ElMessageBox.confirm(
      `确认支付费用「${expense.title || expense.expenseNumber}」吗？`,
      '确认付款',
      { type: 'warning', confirmButtonText: '确认付款', cancelButtonText: '取消' }
    );
    await financeApi.payExpense(expense.id, paymentData);
    updateExpenseStatus(expense, 'paid');
    ElMessage.success('付款成功');
    payDialogVisible.value = false;
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`付款失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    paying.value = false;
  }
};

// 作废已付款
const handleVoidPayment = async (row) => {
  if (!row?.id || operationBusy.value || row.status !== 'paid') return;
  actionPending.value = true;
  try {
    const { value } = await ElMessageBox.prompt('请填写作废原因', '作废费用付款', {
      confirmButtonText: '确认作废',
      cancelButtonText: '取消',
      inputPattern: /\S+/,
      inputErrorMessage: '作废原因不能为空',
      type: 'warning',
    });
    await financeApi.voidExpensePayment(row.id, { voidReason: value });
    updateExpenseStatus(row, 'approved');
    ElMessage.success('费用付款已作废');
    if (dialogVisible.value && expenseForm.id === row.id) {
      expenseForm.status = 'approved';
    }
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`作废失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    actionPending.value = false;
  }
};

// 取消费用
const handleCancelExpense = async (row) => {
  if (
    !row?.id ||
    operationBusy.value ||
    !['draft', 'pending', 'approved', 'rejected'].includes(row.status)
  )
    return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm('确定要取消该费用记录吗？', '取消确认', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    });

    await financeApi.cancelExpense(row.id);
    updateExpenseStatus(row, 'cancelled');
    ElMessage.success('费用已取消');
    if (dialogVisible.value && expenseForm.id === row.id) {
      expenseForm.status = 'cancelled';
    }
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`取消失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    actionPending.value = false;
  }
};

// 删除
const handleDelete = async (row) => {
  if (!row?.id || operationBusy.value || !['draft', 'rejected', 'cancelled'].includes(row.status))
    return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm('确定要删除该费用记录吗？', '删除确认', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    });

    await financeApi.deleteExpense(row.id);
    ElMessage.success('删除成功');
    if (dialogVisible.value && expenseForm.id === row.id) {
      dialogVisible.value = false;
    }
    fetchExpenses();
    fetchStats();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`删除失败：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    actionPending.value = false;
  }
};

// 同步钉钉审批
const handleSyncDingtalk = async () => {
  if (operationBusy.value || batchBusy.value) return;
  syncing.value = true;
  try {
    const res = await financeApi.importDingtalkExpenses({ days: 3 });
    const data = parseDataObject(res, { enableLog: false }) || {};
    ElMessage.success(
      `同步完成：新增${data.imported || 0}条，更新${data.updated || 0}条，跳过${data.skipped || 0}条`
    );
    fetchExpenses();
    fetchStats();
  } catch (error) {
    ElMessage.error(`同步失败：${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    syncing.value = false;
  }
};

// 初始化
let activatedOnce = false;
onMounted(() => {
  fetchCategories();
  fetchExpenses();
  fetchStats();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    refreshFinanceBatch();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } =
  useFinanceBatchSelection(expenseList, expenseTableRef);
const batchActions = createFinanceBatchActions('expenses', financeApi);
const refreshFinanceBatch = () => Promise.all([fetchExpenses(), fetchStats()]);
</script>

<style scoped>
.expenses-container {
  padding: 20px;
}

.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0;
  font-size: 20px;
  color: var(--el-text-color-primary);
}

.subtitle {
  margin: 5px 0 0;
  color: var(--el-text-color-secondary);
  font-size: 14px;
}

.stats-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 20px;
  margin-bottom: 20px;
}

.stat-card {
  --el-card-padding: 16px;
}

.stat-content {
  display: flex;
  align-items: center;
  gap: 16px;
}

.stat-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 24px;
}

.stat-icon.total {
  background: var(--color-primary);
  color: var(--color-on-primary);
}

.stat-icon.pending {
  background: var(--color-warning);
  color: var(--color-on-primary);
}

.stat-icon.approved {
  background: var(--color-success);
  color: var(--color-on-primary);
}

.stat-icon.paid {
  background: var(--color-text-secondary);
  color: var(--color-on-primary);
}

.stat-info {
  flex: 1;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.search-card {
  margin-bottom: 20px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.data-card {
  --el-card-padding: 20px;
}

.amount-text {
  font-weight: 500;
  color: var(--el-color-danger);
}

/* 序时簿容器与工具栏样式 */
.journal-card {
  margin-top: 16px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background-color: var(--el-fill-color-light, #f8fafc);
  border: 1px solid var(--el-border-color-lighter, #ebeef5);
  border-radius: 4px;
  margin-bottom: 12px;
}

.journal-heading {
  display: flex;
  align-items: center;
  gap: 12px;
}

.journal-heading strong {
  font-size: 15px;
  color: var(--el-text-color-primary, #303133);
}

.journal-hint {
  font-size: 13px;
  color: var(--el-text-color-secondary, #909399);
}

.journal-actions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.journal-selection {
  display: flex;
  align-items: center;
  gap: 16px;
  padding: 8px 16px;
  background-color: var(--el-color-primary-light-9, #ecf5ff);
  border: 1px dashed var(--el-color-primary-light-5, #a0cfff);
  border-radius: 4px;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-selection strong {
  color: var(--el-color-primary, #409eff);
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary, #909399);
}

.journal-totals {
  display: flex;
  align-items: center;
  gap: 20px;
  padding: 12px 16px;
  background-color: var(--el-fill-color-lighter, #fafafa);
  border-top: 1px solid var(--el-border-color-lighter, #ebeef5);
  font-size: 13px;
  margin-top: 12px;
}

.journal-pagination-note {
  margin-left: auto;
  color: var(--el-text-color-placeholder, #c0c4cc);
}

.dialog-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
}

.dialog-header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.dialog-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary, #303133);
}

.dialog-page-tag {
  font-size: 12px;
  color: var(--el-text-color-secondary, #909399);
  background-color: var(--el-fill-color-light, #f5f7fa);
  padding: 2px 8px;
  border-radius: 4px;
}

.dialog-header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.pagination-container {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}

@media (max-width: 1200px) {
  .stats-row {
    grid-template-columns: repeat(2, 1fr);
  }
}

@media (max-width: 768px) {
  .stats-row {
    grid-template-columns: 1fr;
  }

  .header-content {
    flex-direction: column;
    align-items: flex-start;
    gap: 15px;
  }
}
</style>
