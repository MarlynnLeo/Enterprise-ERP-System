<!--
/**
 * Transactions.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page transactions-container">
    <PageHeader title="银行流水" subtitle="管理银行收支记录">
      <template #actions>
        <el-button
          v-permission="'finance:cash:create'"
          type="primary"
          :icon="Plus"
          @click="showAddDialog"
          >新增交易</el-button
        >
        <el-button v-permission="'finance:cash:export'" type="success" @click="exportTransactions"
          >导出数据</el-button
        >
        <el-button v-permission="'finance:cash:create'" type="warning" @click="showImportDialog"
          >导入数据</el-button
        >
        <el-button
          v-permission="'finance:cash:view'"
          type="primary"
          plain
          @click="printBankStatement"
          >打印</el-button
        >
      </template>
    </PageHeader>

    <el-card
      v-permission="'finance:cash:approve'"
      class="data-card transfer-approval-card"
      shadow="never"
    >
      <template #header>
        <div class="approval-card-header">
          <span>待审核资金调拨</span>
          <el-button
            v-permission="'finance:cash:approve'"
            type="primary"
            text
            :icon="Refresh"
            :loading="transferRequestsLoading"
            :disabled="transferBatchBusy"
            @click="loadTransferRequests"
            >刷新</el-button
          >
        </div>
      </template>
      <BatchActionBar
        v-show="transferCheckedRows.length > 1"
        :rows="transferCheckedRows"
        :actions="transferBatchActions"
        :refresh="refreshTransferBatch"
        :loading="
          transferRequestsLoading ||
          !!transferActionLoading ||
          actionPending ||
          saveLoading ||
          importLoading ||
          batchBusy
        "
        @complete="handleTransferBatchComplete"
        @busy-change="onTransferBatchBusyChange"
      />
      <el-table
        ref="transferTableRef"
        :data="transferRequests"
        row-key="id"
        border
        class="journal-table w-full"
        v-loading="transferRequestsLoading"
        size="small"
        @selection-change="onTransferBatchSelectionChange"
      >
        <el-table-column
          type="selection"
          width="45"
          fixed="left"
          :selectable="
            () =>
              !transferRequestsLoading &&
              !transferActionLoading &&
              !actionPending &&
              !saveLoading &&
              !importLoading &&
              !transferBatchBusy &&
              !batchBusy
          "
        />
        <template #empty>
          <EmptyState description="暂无待审核资金调拨" />
        </template>
        <el-table-column prop="transactionNumber" label="调拨单号" min-width="150" />
        <el-table-column label="源账户" min-width="150">
          <template #default="{ row }">{{ row.fromAccountName || row.fromAccountId }}</template>
        </el-table-column>
        <el-table-column label="目标账户" min-width="150">
          <template #default="{ row }">{{ row.toAccountName || row.toAccountId }}</template>
        </el-table-column>
        <el-table-column prop="amount" label="金额" width="120">
          <template #default="{ row }">{{ formatCurrency(row.amount) }}</template>
        </el-table-column>
        <el-table-column prop="transactionDate" label="调拨日期" width="115" />
        <el-table-column prop="createdByName" label="申请人" width="110" />
        <el-table-column prop="description" label="说明" min-width="180" show-overflow-tooltip />
        <el-table-column
          v-if="transferCheckedRows.length < 2 && !transferBatchBusy && !batchBusy"
          label="操作"
          width="170"
          fixed="right"
          class-name="operation-column"
          header-class-name="operation-column-header"
        >
          <template #default="{ row }">
            <el-button
              v-permission="'finance:cash:approve'"
              type="success"
              size="small"
              :loading="transferActionLoading === row.id"
              @click="approveTransferRequest(row)"
              >通过并过账</el-button
            >
            <el-button
              v-permission="'finance:cash:approve'"
              type="danger"
              size="small"
              :loading="transferActionLoading === row.id"
              @click="rejectTransferRequest(row)"
              >驳回</el-button
            >
          </template>
        </el-table-column>
      </el-table>
    </el-card>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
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
            <el-option
              v-for="type in bankConfig.transactionTypes"
              :key="type.value"
              :label="type.label"
              :value="type.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="交易账户">
          <el-select v-model="searchForm.accountId" placeholder="选择账户" clearable>
            <el-option
              v-for="item in accountOptions"
              :key="item.id"
              :label="item.accountName"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 交易统计信息 (4联卡片对标 Entries.vue) -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">
          {{ formatCurrency(transactionStats.totalIncome) }}
        </div>
        <div class="stat-label">总收入</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">
          {{ formatCurrency(transactionStats.totalExpense) }}
        </div>
        <div class="stat-label">总支出</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(transactionStats.netAmount) }}</div>
        <div class="stat-label">净额</div>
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
          <strong>银行流水序时簿</strong>
          <TableInteractionHelp content="序时记录银行账户收支流水，单击选中行，双击查看详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div
            v-if="checkedRows.length < 2 && !batchBusy && !transferBatchBusy"
            class="journal-actions"
          >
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
              v-if="
                selectedTransaction &&
                ['draft', 'rejected'].includes(selectedTransaction.status || 'draft') &&
                !selectedTransaction.isReconciled
              "
              v-permission="'finance:cash:update'"
              size="small"
              type="warning"
              plain
              :icon="Edit"
              :disabled="actionPending"
              @click="handleEdit(selectedTransaction)"
            >
              编辑
            </el-button>
            <el-button
              v-if="
                selectedTransaction &&
                ['draft', 'rejected'].includes(selectedTransaction.status || 'draft') &&
                !selectedTransaction.isReconciled
              "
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
              v-if="
                selectedTransaction &&
                (selectedTransaction.status === 'pending' ||
                  selectedTransaction.status === 'reviewed')
              "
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
              v-if="canVoidTransaction(selectedTransaction)"
              v-permission="'finance:cash:approve'"
              size="small"
              type="danger"
              plain
              :loading="actionPending"
              @click="voidTransaction(selectedTransaction)"
            >
              作废冲销
            </el-button>
            <el-button
              v-if="
                selectedTransaction &&
                ['draft', 'rejected'].includes(selectedTransaction.status || 'draft') &&
                !selectedTransaction.isReconciled
              "
              v-permission="'finance:cash:delete'"
              size="small"
              type="danger"
              plain
              :icon="Delete"
              :disabled="actionPending"
              @click="handleDelete(selectedTransaction)"
            >
              删除
            </el-button>
            <el-button
              v-permission="'finance:cash:export'"
              size="small"
              type="success"
              plain
              @click="exportTransactions"
            >
              导出
            </el-button>
            <el-button
              v-permission="'finance:cash:create'"
              size="small"
              type="warning"
              plain
              @click="showImportDialog"
            >
              导入
            </el-button>
            <el-button
              v-permission="'finance:cash:view'"
              size="small"
              type="primary"
              plain
              :icon="Printer"
              @click="printBankStatement"
            >
              打印
            </el-button>
            <el-button size="small" :icon="Refresh" :disabled="loading" @click="loadTransactions">
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadTransactions"
            :loading="
              loading ||
              actionPending ||
              saveLoading ||
              importLoading ||
              !!transferActionLoading ||
              transferBatchBusy
            "
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button
                size="small"
                :disabled="
                  loading ||
                  actionPending ||
                  saveLoading ||
                  importLoading ||
                  !!transferActionLoading ||
                  transferBatchBusy ||
                  busy
                "
                @click="loadTransactions"
                >刷新</el-button
              >
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedTransaction">
            <span
              >已选单据：<strong>{{
                selectedTransaction.transactionNumber || `ID:${selectedTransaction.id}`
              }}</strong></span
            >
            <span
              >账户：<strong>{{ selectedTransaction.accountName || '-' }}</strong></span
            >
            <span v-if="selectedTransaction.relatedParty || selectedTransaction.counterparty"
              >对方：{{ selectedTransaction.relatedParty || selectedTransaction.counterparty }}</span
            >
            <span>
              类型：
              <el-tag
                :type="
                  selectedTransaction.type === 'income'
                    ? 'success'
                    : selectedTransaction.type === 'expense'
                      ? 'danger'
                      : 'info'
                "
                size="small"
              >
                {{ getTransactionTypeText(selectedTransaction.type) }}
              </el-tag>
            </span>
            <span>
              金额：
              <strong
                :class="
                  selectedTransaction.type === 'income'
                    ? 'positive-value'
                    : selectedTransaction.type === 'expense'
                      ? 'negative-value'
                      : ''
                "
              >
                {{ formatCurrency(selectedTransaction.amount) }}
              </strong>
            </span>
            <span>
              审核状态：
              <el-tag :type="getAuditStatusType(selectedTransaction.status)" size="small">
                {{ getAuditStatusText(selectedTransaction.status) }}
              </el-tag>
            </span>
            <span>
              对账：
              <el-tag :type="selectedTransaction.isReconciled ? 'success' : 'info'" size="small">
                {{ selectedTransaction.isReconciled ? '已对账' : '未对账' }}
              </el-tag>
            </span>
            <span v-if="selectedTransaction.relatedInvoiceNumber" class="journal-hint">
              关联发票：{{ selectedTransaction.relatedInvoiceNumber }}
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 笔流水记录</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <TableSkeleton v-if="loading && transactionList.length === 0" />
        <el-table
          v-show="!(loading && transactionList.length === 0)"
          ref="transactionTableRef"
          :data="transactionList"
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
            <EmptyState description="暂无交易数据" />
          </template>
          <el-table-column prop="transactionNumber" label="交易单号" min-width="170" />
          <el-table-column prop="transactionDate" label="交易日期" width="110">
            <template #default="scope">
              {{ formatDate(scope.row.transactionDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="accountName" label="交易账户" min-width="120"></el-table-column>
          <el-table-column prop="type" label="交易类型" width="90" align="center">
            <template #default="scope">
              <el-tag
                :type="
                  scope.row.type === 'income'
                    ? 'success'
                    : scope.row.type === 'expense'
                      ? 'danger'
                      : 'info'
                "
                size="small"
              >
                {{ getTransactionTypeText(scope.row.type) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="amount" label="交易金额" width="130" align="right">
            <template #default="scope">
              <span
                :class="[
                  scope.row.type === 'income'
                    ? 'positive-value'
                    : scope.row.type === 'expense'
                      ? 'negative-value'
                      : '',
                ]"
              >
                {{ formatCurrency(scope.row.amount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="relatedParty" label="交易对方" min-width="140"></el-table-column>
          <el-table-column label="关联发票" min-width="120">
            <template #default="scope">
              <el-link
                v-if="scope.row.relatedInvoiceId"
                type="primary"
                @click.stop="jumpToInvoice(scope.row)"
                underline="never"
              >
                {{ scope.row.relatedInvoiceNumber || scope.row.referenceNumber || '查看发票' }}
              </el-link>
              <span v-else class="text-gray">-</span>
            </template>
          </el-table-column>
          <el-table-column prop="description" label="交易描述" min-width="180"></el-table-column>
          <el-table-column prop="category" label="交易分类" width="100">
            <template #default="scope">
              {{ getCategoryDisplayText(scope.row.category) }}
            </template>
          </el-table-column>
          <el-table-column prop="paymentMethod" label="支付方式" width="100">
            <template #default="scope">
              {{ getPaymentMethodDisplayText(scope.row.paymentMethod) }}
            </template>
          </el-table-column>
          <el-table-column prop="isReconciled" label="对账状态" width="95" align="center">
            <template #default="scope">
              <el-tag :type="scope.row.isReconciled ? 'success' : 'info'" size="small">
                {{ scope.row.isReconciled ? '已对账' : '未对账' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="审核状态" width="95" align="center">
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
        <span>本页流水汇总：</span>
        <span
          >收入合计
          <strong class="positive-value">{{ formatCurrency(pageTotals.income) }}</strong></span
        >
        <span
          >支出合计
          <strong class="negative-value">{{ formatCurrency(pageTotals.expense) }}</strong></span
        >
        <span
          >本页净额 <strong>{{ formatCurrency(pageTotals.net) }}</strong></span
        >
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

    <!-- 添加/编辑交易对话框 -->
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
        :model="transactionForm"
        :rules="transactionRules"
        ref="transactionFormRef"
        label-width="100px"
      >
        <el-form-item label="交易类型" prop="type">
          <el-radio-group v-model="transactionForm.type" @change="handleTypeChange">
            <el-radio
              v-for="type in bankConfig.transactionTypes"
              :key="type.value"
              :value="type.value"
              :disabled="Boolean(transactionForm.id) && type.value === 'transfer'"
              >{{ type.label }}</el-radio
            >
          </el-radio-group>
        </el-form-item>

        <el-form-item label="交易日期" prop="transactionDate">
          <el-date-picker
            v-model="transactionForm.transactionDate"
            type="date"
            placeholder="选择交易日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>

        <el-form-item
          :label="transactionForm.type === 'transfer' ? '源账户' : '交易账户'"
          prop="accountId"
        >
          <el-select v-model="transactionForm.accountId" placeholder="请选择账户" class="w-full">
            <el-option
              v-for="item in accountOptions"
              :key="item.id"
              :label="item.accountName"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>

        <el-form-item
          v-if="transactionForm.type === 'transfer'"
          label="目标账户"
          prop="targetAccountId"
        >
          <el-select
            v-model="transactionForm.targetAccountId"
            placeholder="请选择目标账户"
            class="w-full"
          >
            <el-option
              v-for="item in accountOptions.filter((acc) => acc.id !== transactionForm.accountId)"
              :key="item.id"
              :label="item.accountName"
              :value="item.id"
            ></el-option>
          </el-select>
        </el-form-item>

        <el-form-item label="交易金额" prop="amount">
          <el-input-number
            v-model="transactionForm.amount"
            :precision="2"
            :step="100"
            class="w-full"
          ></el-input-number>
        </el-form-item>

        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="交易分类" prop="category">
              <el-select v-model="transactionForm.category" placeholder="请选择分类" class="w-full">
                <el-option-group v-if="transactionCategoryGroup === 'income'" label="收入类别">
                  <el-option
                    v-for="cat in bankConfig.transactionCategories?.income || []"
                    :key="cat.value"
                    :label="cat.label"
                    :value="cat.value"
                  />
                </el-option-group>
                <el-option-group v-if="transactionCategoryGroup === 'expense'" label="支出类别">
                  <el-option
                    v-for="cat in bankConfig.transactionCategories?.expense || []"
                    :key="cat.value"
                    :label="cat.label"
                    :value="cat.value"
                  />
                </el-option-group>
                <el-option-group v-if="transactionCategoryGroup === 'transfer'" label="转账类别">
                  <el-option
                    v-for="cat in bankConfig.transactionCategories?.transfer || []"
                    :key="cat.value"
                    :label="cat.label"
                    :value="cat.value"
                  />
                </el-option-group>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="支付方式" prop="paymentMethod">
              <el-select
                v-model="transactionForm.paymentMethod"
                placeholder="请选择支付方式"
                class="w-full"
              >
                <el-option
                  v-for="method in bankConfig.paymentMethods"
                  :key="method.value"
                  :label="method.label"
                  :value="method.value"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="交易对方" prop="counterparty">
          <el-input
            v-model="transactionForm.counterparty"
            placeholder="请输入交易对方名称"
          ></el-input>
        </el-form-item>

        <el-form-item label="交易描述" prop="description">
          <el-input
            v-model="transactionForm.description"
            type="textarea"
            :rows="2"
            placeholder="请输入交易描述"
          ></el-input>
        </el-form-item>

        <el-form-item label="参考号" prop="referenceNumber">
          <el-input
            v-model="transactionForm.referenceNumber"
            placeholder="请输入参考号/单据号"
          ></el-input>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="dialogVisible = false">取消</el-button>
          <el-button
            v-permission="transactionForm.id ? 'finance:cash:update' : 'finance:cash:create'"
            type="primary"
            @click="saveTransaction"
            :loading="saveLoading"
            >确认</el-button
          >
        </span>
      </template>
    </AppDialog>
    <!-- 导入数据对话框 -->
    <AppDialog
      v-model="importDialogVisible"
      :close-on-click-modal="!importLoading"
      :close-on-press-escape="!importLoading"
      :show-close="!importLoading"
      title="导入交易数据"
      mode="form"
      width="600px"
    >
      <div class="import-content">
        <el-alert title="导入说明" type="info" :closable="false" show-icon>
          <template #default>
            <p>1. 请先下载模板文件，按照模板格式填写数据</p>
            <p>2. 支持Excel(.xlsx)和CSV(.csv)格式文件</p>
            <p>3. 文件大小不超过10MB</p>
            <p>4. 必填字段：交易日期、账户名称、交易类型、交易金额</p>
          </template>
        </el-alert>
        <div class="upload-area mt-20">
          <el-upload
            ref="uploadRef"
            :auto-upload="false"
            :on-change="handleFileChange"
            :on-remove="handleFileRemove"
            :limit="1"
            :file-list="importFileList"
            accept=".xlsx,.xls,.csv"
            drag
          >
            <el-icon class="el-icon--upload"><upload-filled /></el-icon>
            <div class="el-upload__text">将文件拖到此处，或<em>点击上传</em></div>
            <template #tip>
              <div class="el-upload__tip">只能上传xlsx/xls/csv文件，且不超过10MB</div>
            </template>
          </el-upload>
        </div>
        <div v-if="importResult" class="import-result mt-20">
          <el-alert
            :title="importResult.message"
            :type="importResult.success ? 'success' : 'error'"
            :closable="false"
            show-icon
          >
            <template #default>
              <div v-if="importResult.data">
                <p>总记录数: {{ importResult.data.summary?.totalRecords || 0 }}</p>
                <p>成功导入: {{ importResult.data.summary?.successCount || 0 }}</p>
                <p>失败记录: {{ importResult.data.summary?.errorCount || 0 }}</p>
                <div v-if="importResult.data.errors && importResult.data.errors.length > 0">
                  <p class="mt-10 font-weight-700">错误详情:</p>
                  <ul class="error-list">
                    <li v-for="(error, index) in importResult.data.errors" :key="index">
                      {{ getApiErrorMessage(error, '导入失败') }}
                    </li>
                  </ul>
                </div>
              </div>
            </template>
          </el-alert>
        </div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button type="info" @click="downloadTemplate">下载模板</el-button>
          <el-button @click="importDialogVisible = false">取消</el-button>
          <el-button
            v-permission="'finance:cash:create'"
            type="success"
            @click="handleImport"
            :loading="importLoading"
            :disabled="importFileList.length === 0"
          >
            开始导入
          </el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 查看交易详情对话框（所有操作内置在单据内部办理） -->
    <AppDialog
      v-model="viewDialogVisible"
      title="银行流水详情"
      :detail-navigation="transactionViewNavigation"
      mode="view"
      content-width="wide"
      width="820px"
    >
      <template #header>
        <div class="dialog-header">
          <div class="dialog-header-left">
            <span class="dialog-title">银行流水详情</span>
            <span
              v-if="currentTransactionIndex >= 0 && transactionList.length > 0"
              class="dialog-page-tag"
            >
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
          <span class="label">交易单号：</span>
          <span class="value">{{ currentTransaction.transactionNumber || '-' }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易账户：</span>
          <span class="value">{{ currentTransaction.accountName || '-' }}</span>
        </div>
        <div class="detail-item">
          <span class="label">交易类型：</span>
          <el-tag
            :type="
              currentTransaction.type === 'income'
                ? 'success'
                : currentTransaction.type === 'expense'
                  ? 'danger'
                  : 'info'
            "
            size="small"
          >
            {{ getTransactionTypeText(currentTransaction.type) }}
          </el-tag>
        </div>
      </div>

      <el-descriptions :column="2" border class="mt-20">
        <el-descriptions-item label="交易金额">
          <span
            :class="
              currentTransaction.type === 'income'
                ? 'positive-value'
                : currentTransaction.type === 'expense'
                  ? 'negative-value'
                  : ''
            "
          >
            {{ formatCurrency(currentTransaction.amount) }}
          </span>
        </el-descriptions-item>
        <el-descriptions-item label="交易对方">{{
          currentTransaction.relatedParty || currentTransaction.counterparty || '-'
        }}</el-descriptions-item>
        <el-descriptions-item label="交易分类">{{
          getCategoryDisplayText(currentTransaction.category)
        }}</el-descriptions-item>
        <el-descriptions-item label="支付方式">{{
          getPaymentMethodDisplayText(currentTransaction.paymentMethod)
        }}</el-descriptions-item>
        <el-descriptions-item label="参考号">{{
          currentTransaction.referenceNumber || '-'
        }}</el-descriptions-item>
        <el-descriptions-item label="关联发票">
          <el-link
            v-if="currentTransaction.relatedInvoiceId"
            type="primary"
            @click="jumpToInvoice(currentTransaction)"
          >
            {{ currentTransaction.relatedInvoiceNumber || '查看关联发票' }}
          </el-link>
          <span v-else>-</span>
        </el-descriptions-item>
        <el-descriptions-item label="对账状态">
          <el-tag :type="currentTransaction.isReconciled ? 'success' : 'info'" size="small">
            {{ currentTransaction.isReconciled ? '已对账' : '未对账' }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="审核状态">
          <el-tag :type="getAuditStatusType(currentTransaction.status)" size="small">
            {{ getAuditStatusText(currentTransaction.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="交易描述" :span="2">{{
          currentTransaction.description || '-'
        }}</el-descriptions-item>
      </el-descriptions>

      <template #footer>
        <div class="dialog-footer flex justify-between items-center w-full">
          <div class="footer-left flex items-center gap-2">
            <el-button
              v-permission="'finance:cash:view'"
              size="small"
              :icon="Printer"
              @click="printBankStatement"
            >
              打印
            </el-button>
            <el-button
              v-if="currentTransaction.relatedInvoiceId"
              type="primary"
              plain
              size="small"
              @click="jumpToInvoice(currentTransaction)"
            >
              查看发票
            </el-button>
          </div>
          <div class="footer-right flex items-center gap-2">
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
              v-permission="'finance:cash:update'"
              size="small"
              type="warning"
              :icon="Edit"
              :disabled="actionPending"
              @click="handleEdit(currentTransaction)"
            >
              编辑
            </el-button>
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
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
              v-if="
                currentTransaction.status === 'pending' || currentTransaction.status === 'reviewed'
              "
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
              v-if="canVoidTransaction(currentTransaction)"
              v-permission="'finance:cash:approve'"
              size="small"
              type="danger"
              :loading="actionPending"
              @click="voidTransaction(currentTransaction)"
            >
              作废冲销
            </el-button>
            <el-button
              v-if="
                ['draft', 'rejected'].includes(currentTransaction.status || 'draft') &&
                !currentTransaction.isReconciled
              "
              v-permission="'finance:cash:delete'"
              size="small"
              type="danger"
              :icon="Delete"
              :disabled="actionPending"
              @click="handleDelete(currentTransaction)"
            >
              删除
            </el-button>
            <el-button size="small" @click="viewDialogVisible = false">关闭</el-button>
          </div>
        </div>
      </template>
    </AppDialog>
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
import { parsePaginatedData, parseListData, parseDataObject, parseResponseData } from '@/utils/responseParser';
import { ref, reactive, onMounted, onActivated, nextTick, computed } from 'vue';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import {
  Plus,
  UploadFilled,
  Edit,
  Promotion,
  Check,
  Delete,
  Refresh,
  Printer,
} from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { useFinanceStore } from '@/stores/finance';
import { storeToRefs } from 'pinia';
import { useRoute, useRouter } from 'vue-router';
import printService from '@/services/printService';
import { downloadBlobResponse } from '@/utils/blobDownload';
import { loadExcelJS } from '@/utils/lazyVendors';
import { getApiErrorMessage } from '@/utils/errorHandler';

// 权限store
const authStore = useAuthStore();
const route = useRoute();
const router = useRouter();
const financeStore = useFinanceStore();
const { bankConfig } = storeToRefs(financeStore);
// 权限计算属性

// 数据加载状态
const loading = ref(false);
const saveLoading = ref(false);
const actionPending = ref(false);
// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize());
const currentPage = ref(1);
// 对话框状态
const dialogVisible = ref(false);
const dialogTitle = ref('新增交易');
const importDialogVisible = ref(false);
const viewDialogVisible = ref(false);
const currentTransaction = ref({});
const transactionTableRef = ref(null);
const selectedTransaction = ref(null);
// 表单相关
const transactionFormRef = ref(null);
const uploadRef = ref(null);
// 导入相关
const importLoading = ref(false);
const importFileList = ref([]);
const importResult = ref(null);
// 数据列表
const transactionList = ref([]);
const transferRequests = ref([]);
const transferRequestsLoading = ref(false);
const transferActionLoading = ref(null);
const transferTableRef = ref(null);
const {
  previousItem: previousViewTransaction,
  nextItem: nextViewTransaction,
  hasPrevious: hasPreviousViewTransaction,
  hasNext: hasNextViewTransaction,
  setCurrentItem: setCurrentViewTransaction,
} = useListDetailNavigation(transactionList);
const accountOptions = ref([]);

const currentTransactionIndex = computed(() => {
  if (!currentTransaction.value?.id) return -1;
  return transactionList.value.findIndex((item) => item.id === currentTransaction.value.id);
});

const pageTotals = computed(() => {
  let income = 0;
  let expense = 0;
  for (const tx of transactionList.value) {
    const amount = Number(tx.amount || 0);
    if (tx.type === 'income') {
      income += amount;
    } else if (tx.type === 'expense') {
      expense += amount;
    }
  }
  return {
    income,
    expense,
    net: income - expense,
  };
});

const handleRowSelect = (row) => {
  selectedTransaction.value = row;
};
const handleRowClick = (row) => {
  selectedTransaction.value = row;
};
const handleRowDblClick = (row) => {
  selectedTransaction.value = row;
  handleView(row);
};
// 交易统计
const transactionStats = reactive({
  totalCount: 0,
  totalIncome: 0,
  totalExpense: 0,
  netAmount: 0,
  avgAmount: 0,
});
// 搜索表单
const searchForm = reactive({
  dateRange: null,
  type: '',
  accountId: '',
});
// 交易表单
const transactionForm = reactive({
  id: null,
  type: 'income',
  originalTransactionType: '',
  transactionDate: formatLocalDate(new Date()),
  accountId: null,
  targetAccountId: null,
  amount: 0,
  category: '',
  paymentMethod: 'bank_transfer',
  counterparty: '',
  description: '',
  referenceNumber: '',
  transactionNumber: '',
});
const transactionCategoryGroup = computed(() => mapTransactionTypeToFrontend(transactionForm.type));
// 表单验证规则
const transactionRules = {
  type: [{ required: true, message: '请选择交易类型', trigger: 'change' }],
  transactionDate: [{ required: true, message: '请选择交易日期', trigger: 'change' }],
  accountId: [{ required: true, message: '请选择账户', trigger: 'change' }],
  targetAccountId: [{ required: true, message: '请选择目标账户', trigger: 'change' }],
  amount: [
    { required: true, message: '请输入交易金额', trigger: 'blur' },
    { type: 'number', min: 0.01, message: '金额必须大于0', trigger: 'blur' },
  ],
  category: [{ required: true, message: '请选择交易分类', trigger: 'change' }],
  paymentMethod: [{ required: true, message: '请选择支付方式', trigger: 'change' }],
  counterparty: [{ required: true, message: '请输入交易对方', trigger: 'blur' }],
};
// 格式化货币
// formatCurrency 已统一引用公共实现;
// 金额格式化
const formatCurrency = (value) => {
  if (value === null || value === undefined) return '¥0.00';
  const num = parseFloat(value);
  if (isNaN(num)) return '¥0.00';
  return num.toLocaleString('zh-CN', { style: 'currency', currency: 'CNY' });
};
// 获取交易类型文本
const getTransactionTypeText = (type) =>
  bankConfig.value.transactionTypes.find((option) => option.value === type)?.label || type || '-';
// 获取分类显示文本
const getCategoryDisplayText = (category) => {
  const categoryMap = {
    sales_income: '销售收入',
    investment_income: '投资收益',
    interest_income: '利息收入',
    other_income: '其他收入',
    purchase_expense: '采购支出',
    salary_expense: '工资支出',
    rent_expense: '租金支出',
    utility_expense: '水电费',
    office_expense: '办公费用',
    other_expense: '其他支出',
    internal_transfer: '内部转账',
    fund_allocation: '资金调拨',
  };
  const configured = Object.values(bankConfig.value.transactionCategories || {})
    .flat()
    .find((option) => option.value === category);
  return configured?.label || categoryMap[category] || category || '-';
};
// 获取支付方式显示文本
const getPaymentMethodDisplayText = (method) => {
  const methodMap = {
    cash: '现金',
    bank_transfer: '银行转账',
    check: '支票',
    credit_card: '信用卡',
    electronic_payment: '电子支付',
    other: '其他',
  };
  return (
    bankConfig.value.paymentMethods.find((option) => option.value === method)?.label ||
    methodMap[method] ||
    method ||
    '-'
  );
};
// 加载交易列表（与统计并发请求，消除列表返回后再查统计的串行阻塞）
let bankTransactionsRequestSeq = 0;
const loadTransactions = async () => {
  const requestSeq = ++bankTransactionsRequestSeq;
  loading.value = true;
  const statsTask = loadTransactionsStats();
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      accountId: searchForm.accountId,
      transactionType: searchForm.type,
    };
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    const response = await financeApi.bankTransactions.getList(params);
    if (requestSeq !== bankTransactionsRequestSeq) return;
    // 使用统一的响应解析工具
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    // API 已 camel（toBankTransactionApi）
    transactionList.value = list.map((item) => {
      let formattedDate = item.transactionDate;
      if (formattedDate && typeof formattedDate === 'string' && formattedDate.includes('T')) {
        formattedDate = formattedDate.split('T')[0];
      }
      const result = {
        id: item.id,
        transactionNumber: item.transactionNumber,
        transactionDate: formattedDate,
        accountName: item.accountName,
        accountId: item.bankAccountId,
        type: mapTransactionTypeToFrontend(item.transactionType),
        amount: parseFloat(item.amount),
        counterparty: item.relatedParty || '',
        relatedParty: item.relatedParty || '',
        description: item.description || '',
        category: item.transactionCategory || '',
        transactionType: item.transactionType,
        paymentMethod:
          item.paymentMethod || getPaymentMethodFromDescription(item.description || ''),
        referenceNumber: item.referenceNumber || '',
        isReconciled: item.isReconciled || false,
        relatedInvoiceId: item.relatedInvoiceId,
        relatedInvoiceType: item.relatedInvoiceType,
        relatedInvoiceNumber: item.relatedInvoiceNumber || null,
        status: item.status || 'draft',
      };
      return result;
    });
    total.value = totalCount;
    if (selectedTransaction.value?.id) {
      selectedTransaction.value =
        transactionList.value.find((item) => item.id === selectedTransaction.value.id) ||
        transactionList.value[0] ||
        null;
    } else if (transactionList.value.length > 0) {
      selectedTransaction.value = transactionList.value[0];
    } else {
      selectedTransaction.value = null;
    }
    if (viewDialogVisible.value && currentTransaction.value?.id) {
      const refreshedCurrent = transactionList.value.find(
        (item) => item.id === currentTransaction.value.id
      );
      if (refreshedCurrent) {
        currentTransaction.value = refreshedCurrent;
      }
    }
    await statsTask;
  } catch (error) {
    if (requestSeq !== bankTransactionsRequestSeq) return;
    console.error('加载交易列表失败:', error);
    ElMessage.error('加载交易列表失败');
    transactionList.value = [];
    total.value = 0;
    await statsTask.catch((statsError) => {
      console.error('加载统计数据失败:', statsError);
      resetTransactionStats();
    });
  } finally {
    if (requestSeq === bankTransactionsRequestSeq) {
      loading.value = false;
    }
  }
};
// 加载账户选项
const loadAccountOptions = async () => {
  try {
    const response = await financeApi.getBankAccounts({ pageSize: 200 });
    const parsed = parsePaginatedData(response, { enableLog: false });
    accountOptions.value = parsed.list.length ? parsed.list : parseListData(response, { enableLog: false });
    if (parsed.total > accountOptions.value.length) {
      ElMessage.warning(`银行账户数量超过 ${accountOptions.value.length} 个，部分账户未完整展示，请联系管理员检查`);
    }
  } catch (error) {
    console.error('加载账户列表失败:', error);
    ElMessage.error('加载账户列表失败');
    accountOptions.value = [];
  }
};
// 加载交易统计
const loadTransactionsStats = async () => {
  try {
    const params = {};
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    if (searchForm.accountId) {
      params.accountId = searchForm.accountId;
    }
    if (searchForm.type) {
      params.transactionType = searchForm.type;
    }
    const response = await financeApi.getCashFlowStatistics(params);
    // 使用统一的响应解析工具
    const stats = parseDataObject(response, { enableLog: false });
    if (stats && stats.summary) {
      // 更新统计数据，确保所有值都是有效数字
      transactionStats.totalCount = stats.summary.totalCount || 0;
      transactionStats.totalIncome =
        typeof stats.summary.totalIncome === 'number' ? stats.summary.totalIncome : 0;
      transactionStats.totalExpense =
        typeof stats.summary.totalExpense === 'number' ? stats.summary.totalExpense : 0;
      transactionStats.netAmount =
        typeof stats.summary.netAmount === 'number' ? stats.summary.netAmount : 0;
      transactionStats.avgAmount =
        transactionStats.totalCount > 0
          ? (Math.abs(transactionStats.totalIncome) + Math.abs(transactionStats.totalExpense)) /
            transactionStats.totalCount
          : 0;
    } else {
      // 后端未返回摘要数据，重置为0
      resetTransactionStats();
    }
  } catch (error) {
    console.error('加载交易统计失败:', error);
    // 请求失败，重置统计
    resetTransactionStats();
  }
};
// 重置统计数据
const resetTransactionStats = () => {
  transactionStats.totalCount = 0;
  transactionStats.totalIncome = 0;
  transactionStats.totalExpense = 0;
  transactionStats.netAmount = 0;
  transactionStats.avgAmount = 0;
};
let activatedOnce = false;
onMounted(() => {
  if (route.query.accountId) {
    const parsedId = Number(route.query.accountId);
    searchForm.accountId =
      Number.isFinite(parsedId) && parsedId > 0 ? parsedId : String(route.query.accountId);
  }
  loadTransactions();
  loadAccountOptions();
  loadTransferRequests();
  financeStore.loadSettings();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadTransactions();
    loadTransferRequests();
  }
});

const loadTransferRequests = async () => {
  if (!authStore.hasPermission('finance:cash:approve')) return;
  transferRequestsLoading.value = true;
  try {
    const response = await financeApi.bankTransactions.getTransferRequests({
      status: 'pending',
      page: 1,
      limit: 50,
    });
    transferRequests.value = parsePaginatedData(response, { enableLog: false }).list;
  } catch (error) {
    console.error('加载资金调拨申请失败:', error);
    transferRequests.value = [];
    ElMessage.error('加载资金调拨申请失败');
  } finally {
    transferRequestsLoading.value = false;
  }
};

const approveTransferRequest = async (row) => {
  if (!row?.id || transferActionLoading.value || transferBatchBusy.value || batchBusy.value) return;
  transferActionLoading.value = row.id;
  try {
    await ElMessageBox.confirm(
      `确认通过资金调拨 ${row.transactionNumber} 吗？通过后将立即更新两个账户余额并生成总账凭证。`,
      '审核资金调拨',
      { type: 'warning' }
    );
    await financeApi.bankTransactions.approveTransfer(row.id);
    ElMessage.success('资金调拨已审核并过账');
    await Promise.all([loadTransferRequests(), loadTransactions()]);
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '审核资金调拨失败'));
  } finally {
    transferActionLoading.value = null;
  }
};

const rejectTransferRequest = async (row) => {
  if (!row?.id || transferActionLoading.value || transferBatchBusy.value || batchBusy.value) return;
  transferActionLoading.value = row.id;
  try {
    const { value: reason } = await ElMessageBox.prompt(
      `请输入驳回 ${row.transactionNumber} 的原因。`,
      '驳回资金调拨',
      {
        confirmButtonText: '确认驳回',
        cancelButtonText: '取消',
        inputPlaceholder: '驳回原因（必填）',
        inputValidator: (value) => (String(value || '').trim() ? true : '请填写驳回原因'),
        inputErrorMessage: '请填写驳回原因',
      }
    );
    await financeApi.bankTransactions.rejectTransfer(row.id, { reason: reason.trim() });
    ElMessage.success('资金调拨申请已驳回');
    await loadTransferRequests();
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    ElMessage.error(getApiErrorMessage(error, '驳回资金调拨失败'));
  } finally {
    transferActionLoading.value = null;
  }
};
// 搜索交易
const searchTransactions = () => {
  currentPage.value = 1;
  loadTransactions();
};
// 重置搜索条件
const resetSearch = () => {
  searchForm.dateRange = null;
  searchForm.type = '';
  searchForm.accountId = '';
  searchTransactions();
};
// 新增交易
const showAddDialog = async () => {
  dialogTitle.value = '新增交易';
  resetTransactionForm();
  dialogVisible.value = true;
  await nextTick();
  transactionFormRef.value?.clearValidate();
};
// 查看交易详情
const handleView = (row) => {
  currentTransaction.value = row;
  setCurrentViewTransaction(row);
  viewDialogVisible.value = true;
};

const handleViewPrevious = () => {
  if (!actionPending.value && !saveLoading.value && previousViewTransaction.value)
    handleView(previousViewTransaction.value);
};

const handleViewNext = () => {
  if (!actionPending.value && !saveLoading.value && nextViewTransaction.value)
    handleView(nextViewTransaction.value);
};

const transactionViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewTransaction.value,
  hasNext: hasNextViewTransaction.value,
  loading: actionPending.value || saveLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));
// 编辑交易
const handleEdit = async (row) => {
  dialogTitle.value = '编辑交易';
  resetTransactionForm();
  try {
    const response = await financeApi.bankTransactions.getDetail(row.id);
    const transaction = parseDataObject(response, { enableLog: false });
    if (!transaction?.id) throw new Error('交易记录不存在或已删除');
    Object.assign(transactionForm, {
      id: transaction.id,
      type: mapTransactionTypeToFrontend(transaction.transactionType),
      originalTransactionType: transaction.transactionType,
      transactionDate: transaction.transactionDate,
      accountId: transaction.bankAccountId,
      amount: Number(transaction.amount),
      category: transaction.transactionCategory || '',
      paymentMethod:
        transaction.paymentMethod || getPaymentMethodFromDescription(transaction.description || ''),
      counterparty: transaction.relatedParty || '',
      description: transaction.description || '',
      referenceNumber: transaction.referenceNumber || '',
      transactionNumber: transaction.transactionNumber,
    });
    dialogVisible.value = true;
    await nextTick();
    transactionFormRef.value?.clearValidate();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '获取交易详情失败'));
  }
};
// 重置交易表单
const resetTransactionForm = () => {
  transactionForm.id = null;
  transactionForm.type = 'income';
  transactionForm.originalTransactionType = '';
  transactionForm.transactionDate = formatLocalDate(new Date());
  transactionForm.accountId = null;
  transactionForm.targetAccountId = null;
  transactionForm.amount = 0;
  transactionForm.category = '';
  transactionForm.paymentMethod = 'bank_transfer';
  transactionForm.counterparty = '';
  transactionForm.description = '';
  transactionForm.referenceNumber = '';
  transactionForm.transactionNumber = '';

  transactionFormRef.value?.clearValidate();
};
// 处理类型变化
const handleTypeChange = () => {
  // 重置与交易类型相关的字段
  transactionForm.category = '';
  transactionForm.targetAccountId = null;
};
// 删除交易
const handleDelete = async (row) => {
  if (
    !row?.id ||
    actionPending.value ||
    batchBusy.value ||
    transferBatchBusy.value ||
    !['draft', 'rejected'].includes(row.status || 'draft')
  )
    return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm('确认要删除该交易记录吗？此操作不可恢复！', '警告', {
      confirmButtonText: '确认',
      cancelButtonText: '取消',
      type: 'warning',
    });
    await financeApi.bankTransactions.delete(row.id);
    ElMessage.success('删除成功');
    if (viewDialogVisible.value && currentTransaction.value?.id === row.id) {
      viewDialogVisible.value = false;
    }
    await loadTransactions();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close')
      ElMessage.error(getApiErrorMessage(error, '删除交易失败'));
  } finally {
    actionPending.value = false;
  }
};
// 保存交易
const saveTransaction = async () => {
  if (!transactionFormRef.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    const valid = await transactionFormRef.value.validate().catch(() => false);
    if (!valid) return;
    const transactionType = mapTransactionType(transactionForm.type, transactionForm.originalTransactionType);
    const isNewTransfer = transactionForm.type === 'transfer' && !transactionForm.id;
    if (!isNewTransfer && !['存款', '取款', '转入', '转出', '利息', '费用'].includes(transactionType)) {
      ElMessage.warning('请选择明确的银行收支类型');
      return;
    }
    if (!transactionForm.transactionNumber) {
      transactionForm.transactionNumber = `TX${Date.now()}${crypto.randomUUID().slice(0, 8)}`;
    }
    const data = {
      bankAccountId: transactionForm.accountId,
      transactionDate: formatDate(transactionForm.transactionDate),
      transactionType,
      transactionNumber: transactionForm.transactionNumber,
      amount: Number(transactionForm.amount),
      description: transactionForm.description.trim(),
      referenceNumber: transactionForm.referenceNumber || '',
      relatedParty: transactionForm.counterparty || '',
      category: transactionForm.category,
      paymentMethod: transactionForm.paymentMethod,
    };
    if (transactionForm.id) {
      await financeApi.bankTransactions.update(transactionForm.id, data);
    } else if (transactionForm.type === 'transfer') {
      await financeApi.bankTransactions.createTransfer({
        transactionNumber: data.transactionNumber,
        fromAccountId: transactionForm.accountId,
        toAccountId: transactionForm.targetAccountId,
        transactionDate: data.transactionDate,
        amount: data.amount,
        description: data.description,
        referenceNumber: data.referenceNumber,
      });
    } else {
      await financeApi.bankTransactions.create(data);
    }
    ElMessage.success(
      transactionForm.type === 'transfer'
        ? '资金调拨已提交，待独立审核'
        : '保存成功，待审核通过后入账'
    );
    dialogVisible.value = false;
    await Promise.all([loadTransactions(), loadTransferRequests()]);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存交易失败'));
  } finally {
    saveLoading.value = false;
  }
};
// 映射交易类型到后端支持的类型
const mapTransactionType = (type, originalType = '') => {
  const typeMap = {
    income: '存款',
    deposit: '存款',
    收入: '存款',
    expense: '取款',
    withdrawal: '取款',
    支出: '取款',
    transfer_in: '转入',
    transfer_out: '转出',
    interest: '利息',
    fee: '费用',
    transfer: '转账',
  };
  const original = typeof originalType === 'string' ? originalType.trim() : '';
  const canonicalOriginal = typeMap[original.toLowerCase()] || original;
  if (
    ['income', 'expense'].includes(type) &&
    ['存款', '取款', '转入', '转出', '利息', '费用'].includes(canonicalOriginal) &&
    mapTransactionTypeToFrontend(canonicalOriginal) === type
  ) return canonicalOriginal;
  const value = typeof type === 'string' ? type.trim() : '';
  return typeMap[value.toLowerCase()] || value;
};
// 映射后端交易类型到前端类型
const mapTransactionTypeToFrontend = (backendType) => {
  const typeMap = {
    // 中文类型映射
    存款: 'income',
    转入: 'income',
    利息: 'income',
    收入: 'income',
    取款: 'expense',
    转出: 'expense',
    费用: 'expense',
    支出: 'expense',
    // 英文类型保持不变
    income: 'income',
    expense: 'expense',
    transfer: 'transfer',
    transfer_in: 'income',
    transfer_out: 'expense',
    deposit: 'income',
    withdrawal: 'expense',
    interest: 'income',
    fee: 'expense',
  };

  const value = typeof backendType === 'string' ? backendType.trim() : '';
  return typeMap[value.toLowerCase()] || value;
};
// 从描述中提取交易分类
// 从描述中提取支付方式
const getPaymentMethodFromDescription = (description) => {
  // 支付方式映射
  const methodPatterns = [
    { pattern: /(现金|cash)/i, method: 'cash' },
    { pattern: /(银行转账|bank transfer)/i, method: 'bank_transfer' },
    { pattern: /(支票|check)/i, method: 'check' },
    { pattern: /(信用卡|credit card)/i, method: 'credit_card' },
    {
      pattern: /(电子支付|electronic payment|支付宝|微信|alipay|wechat)/i,
      method: 'electronic_payment',
    },
  ];

  // 查找匹配的支付方式
  for (const { pattern, method } of methodPatterns) {
    if (pattern.test(description)) {
      return method;
    }
  }

  return '';
};
// 标记交易为已对账
// 取消交易对账
// 审核权限
// 获取审核状态样式
const getAuditStatusType = (status) => {
  const map = {
    draft: 'info',
    pending: 'warning',
    reviewed: 'primary',
    approved: 'success',
    rejected: 'danger',
    void: 'info',
  };
  return map[status] || 'info';
};
// 获取审核状态文本
const getAuditStatusText = (status) => {
  const map = {
    draft: '草稿',
    pending: '待审核',
    reviewed: '已初审',
    approved: '已批准',
    rejected: '已驳回',
    void: '已作废',
  };
  return map[status] || '草稿';
};
// 提交审核
const submitForAudit = async (row) => {
  if (
    !row?.id ||
    actionPending.value ||
    batchBusy.value ||
    transferBatchBusy.value ||
    !['draft', 'rejected'].includes(row.status || 'draft')
  )
    return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm('确定要提交该交易进行审核吗?', '提交审核', {
      type: 'info',
    });
    await financeApi.bankTransactions.submit(row.id, {
      userId: authStore.user?.id || 0,
    });
    row.status = 'pending';

    ElMessage.success('提交审核成功');
    loadTransactions();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('提交审核失败:', error);
      ElMessage.error(getApiErrorMessage(error, '提交审核失败'));
    }
  } finally {
    actionPending.value = false;
  }
};
// 审核操作
const handleAudit = (row) => {
  if (
    !row?.id ||
    actionPending.value ||
    batchBusy.value ||
    transferBatchBusy.value ||
    !['pending', 'reviewed'].includes(row.status)
  )
    return;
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
      const status = action === 'confirm' ? 'approved' : 'rejected';

      try {
        instance.confirmButtonLoading = true;
        instance.cancelButtonLoading = true;

        const response = await financeApi.bankTransactions.audit(row.id, {
          status,
          remark,
          auditorId: authStore.user?.id || 0,
        });
        row.status = status;

        const responseData = parseDataObject(response, { enableLog: false });
        if (status === 'approved' && responseData?.newBalance !== undefined) {
          ElMessage.success(`审核通过，账户余额: ${formatCurrency(responseData.newBalance)}`);
        } else {
          ElMessage.success(status === 'rejected' ? '已驳回' : '审核通过');
        }
        loadTransactions();
        done();
      } catch (error) {
        console.error('审核失败:', error);
        ElMessage.error(getApiErrorMessage(error, '审核操作失败'));
      } finally {
        instance.confirmButtonLoading = false;
        instance.cancelButtonLoading = false;
      }
    },
  })
    .catch((action) => {
      // 驳回逻辑在beforeClose中处理了，这里只需捕获取消
      if (action === 'cancel') {
        // 驳回按钮点击也会触发cancel，但已经在beforeClose处理
      }
    })
    .finally(() => {
      actionPending.value = false;
    });
};
const canVoidTransaction = (row) =>
  Boolean(row?.id) &&
  row.status === 'approved' &&
  !row.isReconciled &&
  !row.relatedInvoiceId &&
  !['税费', '资产处置', 'ar_settlement', 'ap_settlement', 'fund_allocation'].includes(
    row.category
  ) &&
  !['转入', '转出', '转账', 'transfer', 'transfer_in', 'transfer_out'].includes(
    row.transactionType || row.type
  ) &&
  !String(row.transactionNumber || '').endsWith('-VOID');

const voidTransaction = async (row) => {
  if (actionPending.value || batchBusy.value || transferBatchBusy.value || !canVoidTransaction(row))
    return;
  actionPending.value = true;
  try {
    const { value } = await ElMessageBox.prompt(
      `作废手工银行流水 ${row.transactionNumber} 将冲销关联凭证，请填写原因。业务生成流水须通过原业务单据撤销。`,
      '作废银行交易',
      {
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        type: 'warning',
        inputValidator: (reason) => Boolean(String(reason || '').trim()) || '请填写作废原因',
      }
    );
    await financeApi.bankTransactions.audit(row.id, { status: 'void', remark: value.trim() });
    row.status = 'void';
    if (currentTransaction.value?.id === row.id) currentTransaction.value.status = 'void';
    ElMessage.success('银行交易已作废并冲销凭证');
    await loadTransactions();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close')
      ElMessage.error(getApiErrorMessage(error, '作废失败'));
  } finally {
    actionPending.value = false;
  }
};
// 导出交易数据
const exportingTransactions = ref(false);
const exportTransactions = async () => {
  if (exportingTransactions.value) return;
  exportingTransactions.value = true;
  try {
    const params = {};
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    if (searchForm.accountId) {
      params.accountId = searchForm.accountId;
    }
    if (searchForm.type) {
      params.transactionType = searchForm.type;
    }

    const response = await financeApi.bankTransactions.export(params);
    downloadBlobResponse(response, `银行交易记录_${formatLocalDate(new Date())}.xlsx`);
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出银行交易记录失败:', error);
    ElMessage.error(getApiErrorMessage(error, '导出银行交易记录失败'));
  } finally {
    exportingTransactions.value = false;
  }
};
// 显示导入对话框
const showImportDialog = () => {
  importDialogVisible.value = true;
  importFileList.value = [];
  importResult.value = null;
};
// 处理文件选择
const handleFileChange = (file, fileList) => {
  importFileList.value = fileList;
  importResult.value = null;
};
// 处理文件移除
const handleFileRemove = (file, fileList) => {
  importFileList.value = fileList;
  importResult.value = null;
};
// 执行导入
const handleImport = async () => {
  if (importLoading.value) return;
  if (importFileList.value.length === 0) {
    ElMessage.warning('请先选择要导入的文件');
    return;
  }
  importLoading.value = true;
  importResult.value = null;
  try {
    const formData = new FormData();
    formData.append('file', importFileList.value[0].raw);
    const response = await financeApi.bankTransactions.import(formData);
    // 拦截器已解包，response.data 就是业务数据
    // 如果业务失败，拦截器会抛出错误
    importResult.value = response.data;
    ElMessage.success(response._message || '导入成功');
    // 刷新交易列表
    loadTransactions();
  } catch (error) {
    console.error('导入失败:', error);
    importResult.value = {
      success: false,
      message: getApiErrorMessage(error, '导入失败'),
      data: null,
    };
    ElMessage.error(getApiErrorMessage(error, '导入失败'));
  } finally {
    importLoading.value = false;
  }
};
// 下载模板
const downloadTemplate = async () => {
  // 创建模板数据
  const templateData = [
    {
      交易日期: '2025-01-01',
      账户名称: '工商银行基本户',
      交易类型: '存款',
      交易金额: 10000.0,
      交易对方: '客户A',
      交易描述: '销售收入',
      参考号: 'REF001',
    },
    {
      交易日期: '2025-01-02',
      账户名称: '工商银行基本户',
      交易类型: '取款',
      交易金额: 5000.0,
      交易对方: '供应商B',
      交易描述: '采购付款',
      参考号: 'REF002',
    },
  ];
  // 使用动态导入 ExcelJS 库
  try {
    const ExcelJS = await loadExcelJS();
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('银行交易模板');
    // 设置列
    worksheet.columns = [
      { header: '交易日期', key: 'date', width: 12 },
      { header: '账户名称', key: 'account', width: 20 },
      { header: '交易类型', key: 'type', width: 10 },
      { header: '交易金额', key: 'amount', width: 15 },
      { header: '交易对方', key: 'counterparty', width: 20 },
      { header: '交易描述', key: 'description', width: 30 },
      { header: '参考号', key: 'reference', width: 15 },
    ];
    // 添加模板数据
    templateData.forEach((row) => {
      worksheet.addRow(row);
    });
    // 生成并下载文件
    const buffer = await workbook.xlsx.writeBuffer();
    const blob = new Blob([buffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = '银行交易导入模板.xlsx';
    link.click();
    window.URL.revokeObjectURL(url);
  } catch (error) {
    console.error('下载模板失败:', error);
    ElMessage.error('下载模板失败');
  }
};
// 打印银行存款日记账
const printBankStatement = async () => {
  try {
    // 获取当前筛选条件下的所有交易数据
    const params = {
      accountId: searchForm.accountId,
      transactionType: searchForm.type,
    };
    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }
    const response = await financeApi.bankTransactions.getPrintData(params);
    const printReport = parseResponseData(response, {});
    if (!Array.isArray(printReport.list) || !['account_balance', 'selected_net'].includes(printReport.balanceMode) || !printReport.summary) {
      throw new Error('银行打印数据未提供有效汇总，请稍后重试');
    }
    const printData = printReport.list;
    const summary = printReport.summary;
    const hasAccountBalance = printReport.balanceMode === 'account_balance';
    const currencyTotals = Array.isArray(summary.totalsByCurrency) ? summary.totalsByCurrency : [];
    const isMultiCurrency = currencyTotals.length > 1;
    const formatAmount = (value) => {
      if (value == null || String(value).trim() === '' || !Number.isFinite(Number(value))) return '—';
      return Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    };
    const formatTotals = (field) => currencyTotals.length
      ? currencyTotals.map((entry) => `${entry.currencyCode || '未知币种'} ${formatAmount(entry[field])}`).join('；')
      : formatAmount(summary[field]);
    const unknownDirectionCount = currencyTotals.reduce((total, entry) => total + (Number(entry.unknownDirectionCount) || 0), 0);
    const account = printReport.account;
    const currencyLabel = summary.currencyCode || account?.currencyCode || (isMultiCurrency ? '多币种，分别汇总' : '币种未提供');
    const scopeLabel = hasAccountBalance
      ? `账户日记账；期初余额：${formatAmount(summary.openingBalance)}`
      : '当前筛选流水；账户余额暂不可用';
    const unknownLabel = unknownDirectionCount ? `；含${unknownDirectionCount}笔未识别收支，仅汇总已识别流水` : '';
    const accountName = `${account?.accountName || '全部账户'}（${currencyLabel}；${scopeLabel}${unknownLabel}）`;
    const accountNumber = account?.accountNumber || '';

    const items = printData.map((item, index) => {
      const formatRowAmount = (amount) => isMultiCurrency
        ? `${item.currencyCode || '未知币种'} ${formatAmount(amount)}`
        : formatAmount(amount);
      const unknownDescription = item.direction === 'unknown'
        ? `（未识别收支：${item.transactionType || '空值'}；原金额：${item.currencyCode || '未知币种'} ${formatAmount(item.amount)}）`
        : '';
      return {
        index: index + 1,
        transactionDate: item.transactionDate,
        counterparty: item.relatedParty || '',
        referenceNumber: item.referenceNumber || '',
        description: `${item.description || ''}${unknownDescription}`,
        incomeAmount: item.direction === 'income' ? formatRowAmount(item.incomeAmount) : '-',
        expenseAmount: item.direction === 'expense' ? formatRowAmount(item.expenseAmount) : '-',
        balance: hasAccountBalance ? formatRowAmount(item.balance) : '—',
      };
    });

    const html = await printService.generateByDefaultTemplate('finance', 'bank_statement', {
      accountName,
      accountNumber,
      printDate: new Date().toLocaleDateString('zh-CN'),
      totalIncome: formatTotals('totalIncome'),
      totalExpense: formatTotals('totalExpense'),
      finalBalance: hasAccountBalance
        ? formatAmount(summary.closingBalance)
        : `—（筛选净额：${formatTotals('selectedNetAmount')}）`,
      openingBalance: hasAccountBalance ? formatAmount(summary.openingBalance) : '—',
      selectedNetAmount: formatTotals('selectedNetAmount'),
      startDate: summary.startDate || '',
      endDate: summary.endDate || '',
      balanceMode: printReport.balanceMode,
      items,
    });

    printService.previewDocument(html);
    ElMessage.success(`准备打印 ${printData.length} 条交易记录`);
  } catch (error) {
    console.error('打印失败:', error);
    ElMessage.error('打印失败: ' + getApiErrorMessage(error, '未知错误'));
  }
};
// 跳转到关联发票
const jumpToInvoice = (row) => {
  if (!row.relatedInvoiceType || !row.relatedInvoiceId) {
    ElMessage.warning('未找到关联发票信息');
    return;
  }

  if (row.relatedInvoiceType === 'AR') {
    // 跳转到应收发票页面
    router.push({
      path: '/finance/ar/invoices',
      query: { invoiceId: row.relatedInvoiceId },
    });
  } else if (row.relatedInvoiceType === 'AP') {
    // 跳转到应付发票页面
    router.push({
      path: '/finance/ap/invoices',
      query: { invoiceId: row.relatedInvoiceId },
    });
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

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } =
  useFinanceBatchSelection(transactionList, transactionTableRef);
const batchActions = createFinanceBatchActions('bankTransactions', financeApi, {
  canVoidTransaction,
});
const {
  checkedRows: transferCheckedRows,
  batchBusy: transferBatchBusy,
  onBatchSelectionChange: onTransferBatchSelectionChange,
  onBatchBusyChange: onTransferBatchBusyChange,
  handleBatchComplete: handleTransferBatchComplete,
} = useFinanceBatchSelection(transferRequests, transferTableRef);
const transferBatchActions = createFinanceBatchActions('bankTransfers', financeApi);
const refreshTransferBatch = () => Promise.all([loadTransferRequests(), loadTransactions()]);
</script>
<style scoped>
.transfer-approval-card {
  margin-bottom: 20px;
}
.approval-card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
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
.action-buttons {
  display: flex;
  gap: 10px;
}
.negative-value {
  color: var(--color-danger);
}
.positive-value {
  color: var(--color-success);
}
/* 交易详情头部 */
.transaction-detail-header {
  display: flex;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.transaction-detail-header .detail-item {
  margin-right: 30px;
  margin-bottom: 10px;
}
.transaction-detail-header .label {
  font-weight: bold;
  margin-right: 8px;
  color: var(--color-text-regular);
}
.transaction-detail-header .value {
  color: var(--color-text-primary);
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
</style>
