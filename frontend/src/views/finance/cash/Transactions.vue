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
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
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
        <div tabindex="0" class="journal-selection" aria-live="polite">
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
        <el-table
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
          <el-table-column label="交易类型" width="90" align="center">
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
          <el-table-column label="交易分类" width="100">
            <template #default="scope">
              {{ getCategoryDisplayText(scope.row.category) }}
            </template>
          </el-table-column>
          <el-table-column label="支付方式" width="100">
            <template #default="scope">
              {{ getPaymentMethodDisplayText(scope.row.paymentMethod) }}
            </template>
          </el-table-column>
          <el-table-column label="对账状态" width="95" align="center">
            <template #default="scope">
              <el-tag :type="scope.row.isReconciled ? 'success' : 'info'" size="small">
                {{ scope.row.isReconciled ? '已对账' : '未对账' }}
              </el-tag>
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
    <TransactionViewDialog
      v-model:visible="viewDialogVisible"
      :navigation="transactionViewNavigation"
      :current-transaction="currentTransaction"
      :current-index="currentTransactionIndex"
      :total-count="transactionList.length"
      :action-pending="actionPending"
      :bank-config="bankConfig"
      @print="printBankStatement"
      @jump-invoice="jumpToInvoice"
      @edit="handleEdit"
      @submit-audit="submitForAudit"
      @audit="handleAudit"
      @void="voidTransaction"
      @delete="handleDelete"
    />
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue';
import BatchActionBar from '@/components/common/BatchActionBar.vue';
import TransactionViewDialog from './components/TransactionViewDialog.vue';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination';
import { formatDisplayDate as formatDate } from '@/utils/format';
import { getApiErrorMessage } from '@/utils/errorHandler';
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
import { useCashTransactions } from './composables/useCashTransactions';

const {
  bankConfig,
  loading,
  saveLoading,
  actionPending,
  total,
  pageSize,
  currentPage,
  dialogVisible,
  dialogTitle,
  importDialogVisible,
  viewDialogVisible,
  currentTransaction,
  transactionTableRef,
  selectedTransaction,
  transactionFormRef,
  uploadRef,
  importLoading,
  importFileList,
  importResult,
  transactionList,
  transferRequests,
  transferRequestsLoading,
  transferActionLoading,
  transferTableRef,
  accountOptions,
  currentTransactionIndex,
  pageTotals,
  handleRowSelect,
  handleRowClick,
  handleRowDblClick,
  transactionStats,
  searchForm,
  transactionForm,
  transactionCategoryGroup,
  transactionRules,
  formatCurrency,
  getTransactionTypeText,
  getCategoryDisplayText,
  getPaymentMethodDisplayText,
  getAuditStatusType,
  getAuditStatusText,
  canVoidTransaction,
  approveTransferRequest,
  rejectTransferRequest,
  searchTransactions,
  resetSearch,
  showAddDialog,
  handleView,
  transactionViewNavigation,
  handleEdit,
  handleTypeChange,
  handleDelete,
  saveTransaction,
  submitForAudit,
  handleAudit,
  voidTransaction,
  exportTransactions,
  showImportDialog,
  handleFileChange,
  handleFileRemove,
  handleImport,
  downloadTemplate,
  printBankStatement,
  jumpToInvoice,
  handleSizeChange,
  handleCurrentChange,
  checkedRows,
  batchBusy,
  onBatchSelectionChange,
  onBatchBusyChange,
  handleBatchComplete,
  batchActions,
  transferCheckedRows,
  transferBatchBusy,
  onTransferBatchSelectionChange,
  onTransferBatchBusyChange,
  handleTransferBatchComplete,
  transferBatchActions,
  refreshTransferBatch,
} = useCashTransactions();

defineExpose({
  transactionList,
  handleView,
  handleEdit,
  handleAudit,
  voidTransaction,
  getAuditStatusText,
  actionPending,
  selectedTransaction,
  currentTransaction,
  transactionViewNavigation,
});
</script>
<style scoped src="./transactions.css"></style>
