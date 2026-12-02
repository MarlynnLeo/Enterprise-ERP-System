<template>
  <div class="module-page tax-invoices-container">
    <!-- 页面标题头 -->
    <PageHeader title="税务发票" subtitle="由采购和销售业务自动生成，支持票号补录、认证与抵扣">
      <template #actions>
<el-button v-if="canCreateTaxInvoice" type="info" plain @click="handleCreate" :icon="Plus">例外发票录入</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="发票号码">
          <el-input v-model="searchForm.invoiceNumber" placeholder="请输入发票号码" clearable />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="发票类型">
          <el-select v-model="searchForm.invoiceType" placeholder="请选择" clearable>
            <el-option label="进项" value="进项" />
            <el-option label="销项" value="销项" />
          </el-select>
        </el-form-item>

        <el-form-item label="发票状态">
          <el-select v-model="searchForm.status" placeholder="请选择" clearable>
            <el-option label="未认证" value="未认证" />
            <el-option label="已认证" value="已认证" />
            <el-option label="已抵扣" value="已抵扣" />
            <el-option label="已作废" value="已作废" />
          </el-select>
        </el-form-item>

        <el-form-item label="开票日期">
          <el-date-picker
            v-model="dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"

          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ stats.total }}</div>
        <div class="stat-label">发票总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value pending">{{ stats.pending }}</div>
        <div class="stat-label">待认证发票</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value success">{{ formatMoney(stats.inputTax) }}</div>
        <div class="stat-label">进项税额总计</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value warning">{{ formatMoney(stats.outputTax) }}</div>
        <div class="stat-label">销项税额总计</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>税务发票序时台账</strong>
          <TableInteractionHelp content="序时管理进项与销项税务发票、认证与抵扣全生命周期。单击行选中发票，双击查看发票详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-if="canCreateTaxInvoice"
              type="primary"
              size="small"
              :icon="Plus"
              @click="handleCreate"
            >
              例外发票录入
            </el-button>
            <el-button
              v-if="selectedTaxInvoice"
              size="small"
              :icon="View"
              @click="handleCommand('view', selectedTaxInvoice)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && selectedTaxInvoice.status === '未认证'"
              type="success"
              plain
              size="small"
              :icon="Check"
              :disabled="actionPending"
              @click="handleCommand('certify', selectedTaxInvoice)"
            >
              认证发票
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && selectedTaxInvoice.status === '已认证' && selectedTaxInvoice.invoiceType === '进项'"
              type="primary"
              plain
              size="small"
              :icon="Discount"
              :disabled="actionPending"
              @click="handleCommand('deduct', selectedTaxInvoice)"
            >
              抵扣发票
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && selectedTaxInvoice.status === '未认证' && !selectedTaxInvoice.glEntryId"
              type="warning"
              plain
              size="small"
              :icon="EditPen"
              :disabled="actionPending"
              @click="handleCommand('editNumber', selectedTaxInvoice)"
            >
              补录/修改票号
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && canChangeDocumentLink(selectedTaxInvoice) && !selectedTaxInvoice.linkedDocumentNumber"
              type="info"
              plain
              size="small"
              :icon="Link"
              :disabled="actionPending"
              @click="handleCommand('link', selectedTaxInvoice)"
            >
              关联单据
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && canChangeDocumentLink(selectedTaxInvoice) && selectedTaxInvoice.linkedDocumentNumber"
              type="info"
              plain
              size="small"
              :icon="Unlink"
              :disabled="actionPending"
              @click="handleCommand('unlink', selectedTaxInvoice)"
            >
              取消关联
            </el-button>
            <el-button
              v-if="selectedTaxInvoice && canUpdateTaxInvoice && ['未认证', '已认证', '已抵扣'].includes(selectedTaxInvoice.status)"
              type="danger"
              plain
              size="small"
              :icon="Delete"
              :disabled="actionPending"
              @click="handleCommand('void', selectedTaxInvoice)"
            >
              作废发票
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadData"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadData"
            :loading="loading || actionPending || submitting || editNumberSubmitting || linkSubmitting"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || actionPending || submitting || editNumberSubmitting || linkSubmitting) || busy" @click="loadData">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedTaxInvoice">
            <span>已选发票：<strong>{{ selectedTaxInvoice.invoiceNumber }}</strong></span>
            <span>
              类型：
              <el-tag :type="selectedTaxInvoice.invoiceType === '进项' ? 'success' : 'warning'" size="small">
                {{ selectedTaxInvoice.invoiceType }}
              </el-tag>
            </span>
            <span>往来单位：<strong>{{ selectedTaxInvoice.supplierOrCustomerName || '-' }}</strong></span>
            <span>不含税：<strong>{{ formatAmount(selectedTaxInvoice.amountExcludingTax) }}</strong></span>
            <span>税额：<strong class="text-warning">{{ formatAmount(selectedTaxInvoice.taxAmount) }}</strong></span>
            <span>价税合计：<strong class="text-danger">{{ formatAmount(selectedTaxInvoice.totalAmount) }}</strong></span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedTaxInvoice.status)" size="small">
                {{ selectedTaxInvoice.status }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ pagination.total }} 张发票</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <TableSkeleton v-if="loading && tableData.length === 0" />
        <el-table
          v-show="!(loading && tableData.length === 0)"
          ref="taxInvoiceTableRef"
          :data="tableData"
          v-loading="loading"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column type="index" label="序号" width="60" />
          <el-table-column prop="invoiceType" label="类型" width="80" align="center">
            <template #default="{ row }">
              <el-tag :type="row.invoiceType === '进项' ? 'success' : 'warning'" size="small">
                {{ row.invoiceType }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="invoiceNumber" label="发票号码" width="190">
            <template #default="{ row }">
              <template v-if="row.invoiceNumber && row.invoiceNumber.startsWith('待补录-')">
                <span class="text-italic-disabled">
                  <el-icon class="icon-mid-mr2"><Clock /></el-icon>
                  {{ row.invoiceNumber }}
                </span>
              </template>
              <span v-else>{{ row.invoiceNumber }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="invoiceDate" label="开票日期" width="110" align="center" />
          <el-table-column prop="supplierOrCustomerName" label="供应商/客户" min-width="160" show-overflow-tooltip />
          <el-table-column prop="amountExcludingTax" label="不含税金额" width="120" align="right">
            <template #default="{ row }">
              {{ formatAmount(row.amountExcludingTax) }}
            </template>
          </el-table-column>
          <el-table-column prop="taxRate" label="税率" width="90" align="center">
            <template #default="{ row }">
              {{ formatTaxRate(row.taxRate) }}
            </template>
          </el-table-column>
          <el-table-column prop="taxAmount" label="税额" width="110" align="right">
            <template #default="{ row }">
              {{ formatAmount(row.taxAmount) }}
            </template>
          </el-table-column>
          <el-table-column prop="totalAmount" label="价税合计" width="120" align="right">
            <template #default="{ row }">
              <span class="amount-highlight">{{ formatAmount(row.totalAmount) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="{ row }">
              <el-tag :type="getStatusType(row.status)" size="small">
                {{ row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="关联单据" min-width="200" show-overflow-tooltip>
            <template #default="{ row }">
              <template v-if="row.linkedDocumentNumber">
                <el-tag :type="getDocTypeTagType(row.relatedDocumentType)" size="small" effect="plain">
                  {{ getDocTypeLabel(row.relatedDocumentType) }}: {{ row.linkedDocumentNumber }}
                </el-tag>
              </template>
              <span v-else-if="row.relatedDocumentType" class="text-muted-sm">{{ getDocTypeLabel(row.relatedDocumentType) }}</span>
              <span v-else class="text-disabled text-sm">未关联</span>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页发票汇总：</span>
        <span>本页发票 <strong>{{ pageTotals.count }} 张</strong></span>
        <span>不含税金额 <strong>{{ formatAmount(pageTotals.amountExcludingTax) }}</strong></span>
        <span>税额合计 <strong>{{ formatAmount(pageTotals.taxAmount) }}</strong></span>
        <span>价税合计 <strong>{{ formatAmount(pageTotals.totalAmount) }}</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="[...PAGE_SIZE_OPTIONS, 200]"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>

    <!-- 查看详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="发票详情"
      mode="view"
      content-width="wide"
      :detail-navigation="taxInvoiceDetailNavigation"
      :detail-loading="loading"
      :detail-record="currentInvoice"
    >
      <el-descriptions :column="2" border v-if="currentInvoice">
        <el-descriptions-item label="发票类型">
          <el-tag :type="currentInvoice.invoiceType === '销项' ? 'warning' : 'success'">
            {{ currentInvoice.invoiceType }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="发票状态">
          <el-tag :type="getStatusType(currentInvoice.status)">
            {{ getTaxInvoiceStatusText(currentInvoice.status) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="发票号码">{{ currentInvoice.invoiceNumber }}</el-descriptions-item>
        <el-descriptions-item label="发票代码">{{ currentInvoice.invoiceCode || '-' }}</el-descriptions-item>
        <el-descriptions-item label="开票日期">{{ currentInvoice.invoiceDate }}</el-descriptions-item>
        <el-descriptions-item label="税率">{{ formatTaxRate(currentInvoice.taxRate) }}</el-descriptions-item>
        <el-descriptions-item label="供应商/客户" :span="2">{{ currentInvoice.supplierOrCustomerName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="税号">{{ currentInvoice.supplierTaxNumber || '-' }}</el-descriptions-item>
        <el-descriptions-item label="创建人">{{ currentInvoice.creatorName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="不含税金额">
          <span class="detail-amount primary">{{ formatMoney(currentInvoice.amountExcludingTax) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="税额">
          <span class="detail-amount warning">{{ formatMoney(currentInvoice.taxAmount) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="价税合计" :span="2">
          <span class="detail-amount danger large">{{ formatMoney(currentInvoice.totalAmount) }}</span>
        </el-descriptions-item>
        <el-descriptions-item label="认证日期" v-if="currentInvoice.certificationDate">{{ currentInvoice.certificationDate }}</el-descriptions-item>
        <el-descriptions-item label="抵扣日期" v-if="currentInvoice.deductionDate">{{ currentInvoice.deductionDate }}</el-descriptions-item>
        <el-descriptions-item label="关联单据" :span="2" v-if="currentInvoice.linkedDocumentNumber">
          <el-tag :type="getDocTypeTagType(currentInvoice.relatedDocumentType)" size="small" effect="plain" class="mr-sm">
            {{ getDocTypeLabel(currentInvoice.relatedDocumentType) }}
          </el-tag>
          <span class="font-weight-600">{{ currentInvoice.linkedDocumentNumber }}</span>
          <span v-if="currentInvoice.linkedDocumentAmount !== null && currentInvoice.linkedDocumentAmount !== undefined" class="text-primary ml-sm">
            {{ formatMoney(currentInvoice.linkedDocumentAmount) }}
          </span>
          <el-tag
            v-if="currentInvoice.linkedDocumentStatus"
            :type="getLinkedDocStatusColor(currentInvoice.relatedDocumentType, currentInvoice.linkedDocumentStatus)"
            size="small"
            class="ml-sm"
          >
            {{ getLinkedDocStatusText(currentInvoice.relatedDocumentType, currentInvoice.linkedDocumentStatus) }}
          </el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="关联单据" :span="2" v-else-if="currentInvoice.relatedDocumentType">
          {{ getDocTypeLabel(currentInvoice.relatedDocumentType) }} - {{ currentInvoice.relatedDocumentId }}
        </el-descriptions-item>
        <el-descriptions-item label="会计分录ID" v-if="currentInvoice.glEntryId">{{ currentInvoice.glEntryId }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2" v-if="currentInvoice.remark">{{ currentInvoice.remark }}</el-descriptions-item>
        <el-descriptions-item label="创建时间">{{ currentInvoice.createdAt }}</el-descriptions-item>
        <el-descriptions-item label="更新时间">{{ currentInvoice.updatedAt }}</el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <el-button
          v-if="canUpdateTaxInvoice && currentInvoice?.status === '未认证'"
          type="success"
          :disabled="actionPending"
            @click="handleCommand('certify', currentInvoice)"
        >
          认证发票
        </el-button>
        <el-button
          v-if="canUpdateTaxInvoice && currentInvoice?.status === '已认证' && currentInvoice?.invoiceType === '进项'"
          type="primary"
          :disabled="actionPending"
            @click="handleCommand('deduct', currentInvoice)"
        >
          抵扣发票
        </el-button>
        <el-button
          v-if="canUpdateTaxInvoice && currentInvoice?.status === '未认证' && !currentInvoice?.glEntryId"
          type="warning"
          :disabled="actionPending"
            @click="handleCommand('editNumber', currentInvoice)"
        >
          补录/修改发票号
        </el-button>
        <el-button
          v-if="canUpdateTaxInvoice && ['未认证', '已认证', '已抵扣'].includes(currentInvoice?.status)"
          type="danger"
          :disabled="actionPending"
            @click="handleCommand('void', currentInvoice)"
        >
          作废发票
        </el-button>
        <el-button @click="detailDialogVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 新增发票对话框 -->
    <AppDialog
      v-model="createDialogVisible"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      title="例外发票录入"
      mode="form"
      width="650px"
    >
      <el-form :model="createForm" :rules="createRules" ref="createFormRef" label-width="100px" :disabled="submitting">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="发票类型" prop="invoiceType">
              <el-select v-model="createForm.invoiceType" placeholder="请选择" class="w-full" @change="handlePartyTypeChange">
                <el-option label="进项" value="进项" />
                <el-option label="销项" value="销项" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="开票日期" prop="invoiceDate">
              <el-date-picker
                v-model="createForm.invoiceDate"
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
            <el-form-item label="发票号码" prop="invoiceNumber">
              <el-input v-model="createForm.invoiceNumber" placeholder="请输入发票号码" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="发票代码">
              <el-input v-model="createForm.invoiceCode" placeholder="请输入发票代码" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item :label="createForm.invoiceType === '进项' ? '供应商' : '客户'" prop="partyId">
          <el-select
            v-model="createForm.partyId"
            filterable
            remote
            :remote-method="handlePartyRemoteSearch"
            :loading="partyLoading"
            placeholder="请选择真实供应商或客户"
            class="w-full"
            @change="selectParty"
          >
            <el-option v-for="party in partyOptions" :key="party.id" :value="party.id" :label="party.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="税号">
          <el-input v-model="createForm.supplierTaxNumber" placeholder="请输入税号" />
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="不含税金额" prop="amountExcludingTax">
                <el-input-number
                  v-model="createForm.amountExcludingTax"
                  :precision="2"
                  :min="0.01"
                  :controls="false"
                  class="w-full"
                  @change="calculateTax"
              />
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="税率(%)" prop="taxRate">
              <el-select v-model="createForm.taxRate" class="w-full" @change="calculateTax">
                <el-option v-for="rate in taxRatePercentOptions" :key="rate" :label="`${rate}%`" :value="rate" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="税额">
              <el-input-number
                v-model="createForm.taxAmount"
                :precision="2"
                :controls="false"
                disabled
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="价税合计">
          <el-input-number
            v-model="createForm.totalAmount"
            :precision="2"
            :controls="false"
            disabled
            class="w-full"
          />
        </el-form-item>
        <el-form-item label="备注">
          <el-input v-model="createForm.remark" type="textarea" :rows="2" placeholder="请输入备注" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialogVisible = false" :disabled="submitting">取消</el-button>
        <el-button v-if="canCreateTaxInvoice" type="primary" @click="submitCreate" :loading="submitting">确认</el-button>
      </template>
        </AppDialog>

    <!-- 关联 AP/AR 单据对话框 -->
    <AppDialog
      v-model="linkDialogVisible"
      :close-on-click-modal="!linkSubmitting"
      :close-on-press-escape="!linkSubmitting"
      :show-close="!linkSubmitting"
      title="关联 AP/AR 单据"
      :loading="linkLoading"
      mode="form"
      width="600px"
    >
      <el-form :model="linkForm" label-width="100px" :disabled="linkSubmitting">
        <el-form-item label="单据类型">
          <el-radio-group v-model="linkForm.documentType" @change="handleLinkTypeChange">
            <el-radio value="ap_invoice">应付发票 (AP)</el-radio>
            <el-radio value="ar_invoice">应收发票 (AR)</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item label="搜索单据">
          <el-input
            v-model="linkForm.keyword"
            placeholder="输入发票号或供应商/客户名搜索"
            clearable
            @input="debounceSearchDocuments"
            class="mb-12"
          />
          <el-table
            :data="availableDocuments"
            :aria-busy="linkLoading"
            border
            stripe
            max-height="300"
            @row-click="selectLinkDocument"
            highlight-current-row
            class="cursor-pointer"
          >
            <el-table-column prop="invoiceNumber" label="发票号" width="160" />
            <el-table-column :label="linkForm.documentType === 'ap_invoice' ? '供应商' : '客户'" min-width="150" show-overflow-tooltip>
              <template #default="{ row }">
                {{ linkForm.documentType === 'ap_invoice' ? (row.supplierName ?? row.supplier_name ?? '-') : (row.customerName ?? row.customer_name ?? '-') }}
              </template>
            </el-table-column>
            <el-table-column prop="totalAmount" label="金额" width="120">
              <template #default="{ row }">
                {{ formatMoney(row.totalAmount) }}
              </template>
            </el-table-column>
            <el-table-column prop="status" label="状态" width="90">
              <template #default="{ row }">
                <el-tag :type="getLinkedDocStatusColor(linkForm.documentType, row.status)" size="small">
                  {{ getLinkedDocStatusText(linkForm.documentType, row.status) }}
                </el-tag>
              </template>
            </el-table-column>
          </el-table>
          <div v-if="linkForm.selectedId" class="selected-link-box">
            已选择: {{ linkForm.selectedNumber }}
          </div>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="linkDialogVisible = false" :disabled="linkSubmitting">取消</el-button>
        <el-button v-if="canUpdateTaxInvoice" type="primary" @click="submitLink" :loading="linkSubmitting" :disabled="!linkForm.selectedId || linkLoading">确认关联</el-button>
      </template>
        </AppDialog>

    <!-- 编辑发票号对话框 -->
    <AppDialog
      v-model="editNumberDialogVisible"
      :close-on-click-modal="!editNumberSubmitting"
      :close-on-press-escape="!editNumberSubmitting"
      :show-close="!editNumberSubmitting"
      title="编辑发票号码"
      mode="form"
      width="480px"
    >
      <el-alert
        title="请输入供应商/客户提供的真实增值税发票号码"
        type="info"
        :closable="false"
        show-icon
        class="mb-md"
      />
      <el-form label-width="80px">
        <el-form-item label="发票号码">
          <el-input
            v-model="editNumberForm.invoiceNumber"
            placeholder="请输入真实发票号码"
            clearable
            maxlength="100"
            @keyup.enter="submitEditInvoiceNumber" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="editNumberDialogVisible = false" :disabled="editNumberSubmitting">取消</el-button>
        <el-button v-if="canUpdateTaxInvoice" type="primary" @click="submitEditInvoiceNumber" :loading="editNumberSubmitting">确认</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import TableSkeleton from '@/components/common/TableSkeleton.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { ref, reactive, computed, onMounted, onActivated, onBeforeUnmount, nextTick } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatAmount, formatLocalDate } from '@/utils/format'
import {
  getTaxInvoiceStatusText,
  getTaxInvoiceStatusColor,
  getFinanceInvoiceStatusText,
  getFinanceInvoiceStatusColor,
  getPurchaseReceiptStatusText,
  getPurchaseReceiptStatusColor,
  getInboundOutboundStatusText,
  getInboundOutboundStatusColor,
  getSalesReturnStatusText,
  getSalesReturnStatusColor,
  getPurchaseReturnStatusText,
  getPurchaseReturnStatusColor
} from '@/constants/systemConstants'
import { Plus, View, Check, Discount, Delete, Clock, Link, CircleClose as Unlink, EditPen, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import { useAuthStore } from '@/stores/auth';
import { useFinanceStore } from '@/stores/finance';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { parseListData } from '@/utils/responseParser';


const authStore = useAuthStore();
const financeStore = useFinanceStore();
const canCreateTaxInvoice = computed(() => authStore.hasPermission('finance:tax:create'));
const canUpdateTaxInvoice = computed(() => authStore.hasPermission('finance:tax:update'));

// 税务发票使用百分比整数制（13 = 13%），需从 financeStore 的小数制转换
const taxRatePercentOptions = computed(() =>
  financeStore.vatRateOptions.map(rate => Math.round(rate * 100))
);
const defaultTaxRatePercent = computed(() =>
  Math.round(financeStore.defaultVATRate * 100)
);

// 搜索表单
const searchForm = reactive({
  invoiceType: '',
  status: '',
  invoiceNumber: ''
});

const dateRange = ref([]);
const showAdvancedSearch = ref(false);
const loading = ref(false);
const tableData = ref([]);
const taxInvoiceTableRef = ref(null);
const selectedTaxInvoice = ref(null);
const actionPending = ref(false);

// 统计数据
const stats = reactive({
  total: 0,
  pending: 0,
  inputTax: 0,
  outputTax: 0
});

// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(),
  total: 0
});

// 本页动态合计
const pageTotals = computed(() => {
  const list = tableData.value || [];
  return list.reduce((acc, row) => {
    acc.count += 1;
    acc.amountExcludingTax += Number(row.amountExcludingTax || 0);
    acc.taxAmount += Number(row.taxAmount || 0);
    acc.totalAmount += Number(row.totalAmount || 0);
    return acc;
  }, { count: 0, amountExcludingTax: 0, taxAmount: 0, totalAmount: 0 });
});

// 行选择与交互
const handleRowSelect = (row) => {
  selectedTaxInvoice.value = row || null;
};

const handleRowClick = (row) => {
  selectedTaxInvoice.value = row || null;
};

const handleRowDblClick = (row) => {
  selectedTaxInvoice.value = row || null;
  if (row) {
    handleCommand('view', row);
  }
};

// 查看详情对话框
const detailDialogVisible = ref(false);
const currentInvoice = ref(null);
const {
  previousItem: previousTaxInvoice,
  nextItem: nextTaxInvoice,
  hasPrevious: hasPreviousTaxInvoice,
  hasNext: hasNextTaxInvoice,
  setCurrentItem: setCurrentTaxInvoice,
} = useListDetailNavigation(tableData)
const taxInvoiceDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousTaxInvoice.value,
  hasNext: hasNextTaxInvoice.value,
  loading: loading.value,
  previous: () => previousTaxInvoice.value && handleView(previousTaxInvoice.value),
  next: () => nextTaxInvoice.value && handleView(nextTaxInvoice.value),
}))

// 新增发票对话框
const createDialogVisible = ref(false);
const createFormRef = ref(null);
const submitting = ref(false);
const createForm = reactive({
  invoiceType: '进项',
  invoiceDate: formatLocalDate(new Date()),
  invoiceNumber: '',
  invoiceCode: '',
  supplierOrCustomerName: '',
  partyId: null,
  supplierId: null,
  customerId: null,
  supplierTaxNumber: '',
  amountExcludingTax: 0,
  taxRate: defaultTaxRatePercent.value,
  taxAmount: 0,
  totalAmount: 0,
  remark: ''
});

const validatePositiveAmount = (_rule, value, callback) => {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount <= 0) {
    callback(new Error('请输入大于0的金额'));
    return;
  }
  callback();
};

const createRules = {
  invoiceType: [{ required: true, message: '请选择发票类型', trigger: 'change' }],
  invoiceDate: [{ required: true, message: '请选择开票日期', trigger: 'change' }],
  invoiceNumber: [{ required: true, message: '请输入发票号码', trigger: 'blur' }],
  partyId: [{ required: true, message: '请选择真实供应商或客户', trigger: 'change' }],
  amountExcludingTax: [{ validator: validatePositiveAmount, trigger: 'blur' }],
  taxRate: [{ required: true, message: '请选择税率', trigger: 'change' }]
};

const partyOptions = ref([]);
const partyLoading = ref(false);
let partySearchSequence = 0;
let partySearchTimer = null;
const handlePartyRemoteSearch = (keyword = '') => {
  clearTimeout(partySearchTimer);
  partySearchTimer = setTimeout(() => {
    void searchPartyOptions(keyword);
  }, 250);
};
const searchPartyOptions = async (keyword = '') => {
  const sequence = ++partySearchSequence;
  const invoiceType = createForm.invoiceType;
  partyLoading.value = true;
  try {
    const response = await financeApi.tax.getPartyOptions({ invoiceType, keyword, page: 1, limit: 50 });
    if (sequence !== partySearchSequence || invoiceType !== createForm.invoiceType) return;
    const options = parseListData(response, { enableLog: false });
    const selected = partyOptions.value.find(party => String(party.id) === String(createForm.partyId));
    partyOptions.value = selected && !options.some(party => String(party.id) === String(selected.id)) ? [selected, ...options] : options;
  } catch (error) {
    if (sequence !== partySearchSequence) return;
    partyOptions.value = partyOptions.value.filter(party => String(party.id) === String(createForm.partyId));
    ElMessage.error(getApiErrorMessage(error, '加载供应商/客户失败，请重新搜索重试'));
  } finally {
    if (sequence === partySearchSequence) partyLoading.value = false;
  }
};
const selectParty = id => {
  const party = partyOptions.value.find(item => String(item.id) === String(id));
  createForm.supplierId = createForm.invoiceType === '进项' && party ? party.id : null;
  createForm.customerId = createForm.invoiceType === '销项' && party ? party.id : null;
  createForm.supplierOrCustomerName = party?.name || '';
  createForm.supplierTaxNumber = party?.taxNumber || '';
};
const handlePartyTypeChange = () => {
  createForm.partyId = null;
  selectParty(null);
  partyOptions.value = [];
  searchPartyOptions();
};

// 计算税额
// 注意：税务发票模块的 tax_rate 使用百分比整数制（13 表示 13%）
// 与采购/销售模块的小数制（0.13 表示 13%）不同，跨模块传值时需转换
const calculateTax = () => {
  const amountCents = Math.round((Number(createForm.amountExcludingTax) || 0) * 100);
  const rate = Number(createForm.taxRate) || 0;
  const taxCents = Math.round((amountCents * rate) / 100);
  createForm.taxAmount = taxCents / 100;
  createForm.totalAmount = (amountCents + taxCents) / 100;
};

// 格式化金额 - 已统一使用 @/utils/format 导入
const isBlankAmount = (value) => value === null || value === undefined || value === '';
const formatMoney = (value) => {
  const formatted = formatAmount(value);
  return formatted === '-' ? '-' : `¥${formatted}`;
};
const formatTaxRate = (value) => {
  if (isBlankAmount(value)) return '-';
  const rate = Number(value);
  if (Number.isNaN(rate)) return '-';
  return `${rate}%`;
};

// 获取状态类型
const getStatusType = (status) => getTaxInvoiceStatusColor(status);

// 按关联单据所属业务域解析单据状态文本与颜色
const getLinkedDocStatusText = (docType, status) => {
  if (!status) return '-';
  if (docType === 'ap_invoice') return getFinanceInvoiceStatusText(status, 'ap');
  if (docType === 'ar_invoice') return getFinanceInvoiceStatusText(status, 'ar');
  if (docType === 'purchase_receipt' || docType === '采购入库单' || docType === '采购收货单') {
    return getPurchaseReceiptStatusText(status);
  }
  if (docType === 'sales_outbound' || docType === '销售出库单') {
    return getInboundOutboundStatusText(status);
  }
  if (docType === 'sales_return' || docType === '销售退货单') {
    return getSalesReturnStatusText(status);
  }
  if (docType === 'purchase_return' || docType === '采购退货单') {
    return getPurchaseReturnStatusText(status);
  }
  return getFinanceInvoiceStatusText(status, 'ap');
};

const getLinkedDocStatusColor = (docType, status) => {
  if (!status) return 'info';
  if (docType === 'ap_invoice' || docType === 'ar_invoice') return getFinanceInvoiceStatusColor(status);
  if (docType === 'purchase_receipt' || docType === '采购入库单' || docType === '采购收货单') {
    return getPurchaseReceiptStatusColor(status);
  }
  if (docType === 'sales_outbound' || docType === '销售出库单') {
    return getInboundOutboundStatusColor(status);
  }
  if (docType === 'sales_return' || docType === '销售退货单') {
    return getSalesReturnStatusColor(status);
  }
  if (docType === 'purchase_return' || docType === '采购退货单') {
    return getPurchaseReturnStatusColor(status);
  }
  return getFinanceInvoiceStatusColor(status);
};

// 获取关联单据类型标签
const getDocTypeLabel = (type) => {
  const labelMap = {
    ap_invoice: '应付发票',
    ar_invoice: '应收发票',
    purchase_receipt: '采购入库',
    sales_outbound: '销售出库',
    sales_return: '销售退货',
    purchase_return: '采购退货',
    // 历史中文 type（兼容旧数据）
    采购入库单: '采购入库',
    采购收货单: '采购入库',
    销售出库单: '销售出库',
    销售退货单: '销售退货',
    采购退货单: '采购退货'
  };
  return labelMap[type] || type || '未知';
};

// 获取关联单据类型 Tag 颜色（与发票类型颜色一致：进项=绿色，销项=黄色）
const getDocTypeTagType = (type) => {
  const typeMap = {
    ap_invoice: 'warning',
    ar_invoice: 'success',
    purchase_receipt: 'success',
    sales_outbound: 'warning',
    sales_return: 'warning',
    purchase_return: 'success',
    采购入库单: 'success',
    采购收货单: 'success',
    销售出库单: 'warning',
    销售退货单: 'warning',
    采购退货单: 'success'
  };
  return typeMap[type] || 'info';
};

const canChangeDocumentLink = (row) => {
  return row.status === '未认证' && !row.glEntryId && !row.originalTaxInvoiceId;
};

// 加载数据
const loadData = async () => {
  loading.value = true;
  // 配置与主列表并行拉取，避免 settings/options 串行阻塞首屏 Loading 与表格渲染
  void financeStore.loadSettings();

  try {
    const params = {
      invoiceType: searchForm.invoiceType,
      status: searchForm.status,
      invoiceNumber: searchForm.invoiceNumber,
      start_date: dateRange.value?.[0],
      end_date: dateRange.value?.[1],
      limit: pagination.pageSize,
      offset: (pagination.page - 1) * pagination.pageSize
    };

    // 移除空参数
    Object.keys(params).forEach(key => {
      if (params[key] === '' || params[key] === null || params[key] === undefined) {
        delete params[key];
      }
    });

    const response = await financeApi.tax.getInvoices(params);
    const data = response.data;

    if (Array.isArray(data)) {
      tableData.value = data;
      pagination.total = data.length;
    } else if (data && Array.isArray(data.list)) {
      tableData.value = data.list;
      pagination.total = data.total ?? data.list.length;
    } else {
      tableData.value = [];
      pagination.total = 0;
    }

    if (selectedTaxInvoice.value) {
      const found = tableData.value.find(item => item.id === selectedTaxInvoice.value.id);
      selectedTaxInvoice.value = found || null;
    }
    if (currentInvoice.value?.id) {
      const found = tableData.value.find(item => item.id === currentInvoice.value.id);
      if (found) currentInvoice.value = found;
    }

    // 计算统计数据
    if (data?.stats) {
      Object.assign(stats, {
        total: Number(data.stats.total), pending: Number(data.stats.pending),
        inputTax: Number(data.stats.inputTax), outputTax: Number(data.stats.outputTax),
      });
    } else calculateStats();
  } catch (error) {
    console.error('加载税务发票列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载数据失败'));
  } finally {
    loading.value = false;
  }
};

// 计算统计数据
const calculateStats = () => {
  stats.total = tableData.value.length;
  stats.pending = tableData.value.filter(item => item.status === '未认证').length;
  const inputTaxRows = tableData.value.filter(item => item.invoiceType === '进项' && item.status !== '已作废');
  const outputTaxRows = tableData.value.filter(item => item.invoiceType === '销项' && item.status !== '已作废');
  stats.inputTax = inputTaxRows.some(item => isBlankAmount(item.taxAmount))
    ? null
    : inputTaxRows.reduce((sum, item) => sum + parseFloat(item.taxAmount), 0);
  stats.outputTax = outputTaxRows.some(item => isBlankAmount(item.taxAmount))
    ? null
    : outputTaxRows.reduce((sum, item) => sum + parseFloat(item.taxAmount), 0);
};

// 搜索
const handleSearch = () => {
  pagination.page = 1;
  loadData();
};

// 重置
const handleReset = () => {
  searchForm.invoiceType = '';
  searchForm.status = '';
  searchForm.invoiceNumber = '';
  dateRange.value = [];
  pagination.page = 1;
  loadData();
};

// 新增发票
const handleCreate = async () => {
  // 重置表单
  Object.assign(createForm, {
    invoiceType: '进项',
    invoiceDate: formatLocalDate(new Date()),
    invoiceNumber: '',
    invoiceCode: '',
    supplierOrCustomerName: '',
    partyId: null,
    supplierId: null,
    customerId: null,
    supplierTaxNumber: '',
    amountExcludingTax: 0,
    taxRate: defaultTaxRatePercent.value,
    taxAmount: 0,
    totalAmount: 0,
    remark: ''
  });
  createDialogVisible.value = true;
  partyOptions.value = [];
  searchPartyOptions();
  await nextTick();
  createFormRef.value?.clearValidate();
  await nextTick();
  createFormRef.value?.clearValidate();
};

// 提交新增
const submitCreate = async () => {
  if (submitting.value || !createFormRef.value) return;
  submitting.value = true;
  try {
    if (!(await createFormRef.value.validate().catch(() => false))) return;

    const { partyId: _partyId, ...payload } = createForm;
    await financeApi.tax.createInvoice(payload);

    ElMessage.success('发票创建成功');
    createDialogVisible.value = false;
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== false) {
      console.error('创建发票失败:', error);
      ElMessage.error(getApiErrorMessage(error, '创建失败'));
    }
  } finally {
    submitting.value = false;
  }
};

// 处理下拉菜单命令
const handleCommand = (command, row) => {
  switch (command) {
    case 'view':
      handleView(row);
      break;
    case 'certify':
      handleCertify(row);
      break;
    case 'deduct':
      handleDeduct(row);
      break;
    case 'void':
      handleVoid(row);
      break;
    case 'link':
      handleLink(row);
      break;
    case 'unlink':
      handleUnlink(row);
      break;
    case 'editNumber':
      handleEditInvoiceNumber(row);
      break;
  }
};

// 查看详情
const handleView = (row) => {
  if (!row?.id) return;
  setCurrentTaxInvoice(row)
  currentInvoice.value = row;
  detailDialogVisible.value = true;
};

// 认证发票
const handleCertify = async (row) => {
  if (actionPending.value || !row?.id || !canUpdateTaxInvoice.value || row.status !== '未认证') return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认认证发票 ${row.invoiceNumber} 吗？`,
      '确认认证',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );

    await financeApi.tax.certifyInvoice(row.id, {
      certificationDate: formatLocalDate(new Date())
    });
    row.status = '已认证';

    ElMessage.success('发票认证成功');
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('认证发票失败:', error);
      ElMessage.error(getApiErrorMessage(error, '认证失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

// 抵扣发票
const handleDeduct = async (row) => {
  if (actionPending.value || !row?.id || !canUpdateTaxInvoice.value || row.status !== '已认证' || row.invoiceType !== '进项') return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认抵扣发票 ${row.invoiceNumber} 吗？`,
      '确认抵扣',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );

    await financeApi.tax.deductInvoice(row.id, {
      deductionDate: formatLocalDate(new Date())
    });
    row.status = '已抵扣';

    ElMessage.success('发票抵扣成功');
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('抵扣发票失败:', error);
      ElMessage.error(getApiErrorMessage(error, '抵扣失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

// 作废发票
const handleVoid = async (row) => {
  if (actionPending.value || !row?.id || !canUpdateTaxInvoice.value || !['未认证', '已认证', '已抵扣'].includes(row.status)) return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认作废发票 ${row.invoiceNumber} 吗？此操作不可恢复。`,
      '确认作废',
      {
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        type: 'error'
      }
    );

    await financeApi.tax.voidInvoice(row.id);
    row.status = '已作废';

    ElMessage.success('发票已作废');
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('作废发票失败:', error);
      ElMessage.error(getApiErrorMessage(error, '作废失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

// 编辑发票号
const editNumberDialogVisible = ref(false);
const editNumberForm = reactive({ id: null, invoiceNumber: '' });
const editNumberSubmitting = ref(false);

const handleEditInvoiceNumber = (row) => {
  editNumberForm.id = row.id;
  editNumberForm.invoiceNumber = row.invoiceNumber?.startsWith('待补录-') ? '' : (row.invoiceNumber || '');
  editNumberDialogVisible.value = true;
};

const submitEditInvoiceNumber = async () => {
  if (editNumberSubmitting.value || !editNumberForm.id || !canUpdateTaxInvoice.value) return;
  if (!editNumberForm.invoiceNumber.trim()) {
    ElMessage.warning('请输入发票号码');
    return;
  }
  try {
    editNumberSubmitting.value = true;
    await financeApi.tax.updateInvoiceNumber(editNumberForm.id, {
      invoiceNumber: editNumberForm.invoiceNumber.trim()
    });
    ElMessage.success('发票号码更新成功');
    editNumberDialogVisible.value = false;
    loadData();
  } catch (error) {
    console.error('更新发票号码失败:', error);
    ElMessage.error(getApiErrorMessage(error, '更新失败'));
  } finally {
    editNumberSubmitting.value = false;
  }
};

// 分页变化
const handleSizeChange = (size) => {
  pagination.pageSize = size;
  pagination.page = 1;
  loadData();
};

const handlePageChange = (page) => {
  pagination.page = page;
  loadData();
};

// 初始化
onMounted(() => {
  loadData();
});
let activatedOnce = false;
onActivated(() => {
  if (activatedOnce) loadData();
  activatedOnce = true;
});

// ==================== 关联 AP/AR 单据 ====================

const linkDialogVisible = ref(false);
const linkLoading = ref(false);
const linkSubmitting = ref(false);
const availableDocuments = ref([]);
const linkingInvoiceId = ref(null);
const linkForm = reactive({
  documentType: 'ap_invoice',
  keyword: '',
  selectedId: null,
  selectedNumber: ''
});

// 防抖搜索
let searchTimer = null;
let documentSearchSequence = 0;
const debounceSearchDocuments = () => {
  clearTimeout(searchTimer);
  documentSearchSequence += 1;
  linkForm.selectedId = null;
  linkForm.selectedNumber = '';
  availableDocuments.value = [];
  searchTimer = setTimeout(() => searchAvailableDocuments(), 300);
};
onBeforeUnmount(() => { clearTimeout(searchTimer); clearTimeout(partySearchTimer); documentSearchSequence += 1; partySearchSequence += 1; });

// 搜索可关联单据
const searchAvailableDocuments = async () => {
  const sequence = ++documentSearchSequence;
  linkForm.selectedId = null;
  linkForm.selectedNumber = '';
  linkLoading.value = true;
  try {
    const type = linkForm.documentType === 'ap_invoice' ? 'ap' : 'ar';
    const response = await financeApi.tax.getAvailableDocuments({ type, keyword: linkForm.keyword });
    if (sequence !== documentSearchSequence) return;
    availableDocuments.value = parseListData(response, { enableLog: false });
  } catch (error) {
    if (sequence !== documentSearchSequence) return;
    console.error('搜索单据失败:', error);
    availableDocuments.value = [];
  } finally {
    if (sequence === documentSearchSequence) linkLoading.value = false;
  }
};

// 切换单据类型
const handleLinkTypeChange = () => {
  linkForm.selectedId = null;
  linkForm.selectedNumber = '';
  availableDocuments.value = [];
  searchAvailableDocuments();
};

// 选择单据
const selectLinkDocument = (row) => {
  linkForm.selectedId = row.id;
  linkForm.selectedNumber = row.invoiceNumber;
};

// 打开关联对话框
const handleLink = (row) => {
  linkingInvoiceId.value = row.id;
  // 根据发票类型预选单据类型：进项→AP，销项→AR
  linkForm.documentType = row.invoiceType === '进项' ? 'ap_invoice' : 'ar_invoice';
  linkForm.keyword = '';
  linkForm.selectedId = null;
  linkForm.selectedNumber = '';
  availableDocuments.value = [];
  linkDialogVisible.value = true;
  searchAvailableDocuments();
};

// 提交关联
const submitLink = async () => {
  if (!linkForm.selectedId || linkSubmitting.value || linkLoading.value || !canUpdateTaxInvoice.value) return;
  linkSubmitting.value = true;
  try {
    await financeApi.tax.linkInvoice(linkingInvoiceId.value, {
      documentType: linkForm.documentType,
      document_id: linkForm.selectedId
    });
    ElMessage.success('关联成功');
    linkDialogVisible.value = false;
    loadData();
  } catch (error) {
    console.error('关联失败:', error);
    ElMessage.error(getApiErrorMessage(error, '关联失败'));
  } finally {
    linkSubmitting.value = false;
  }
};

// 取消关联
const handleUnlink = async (row) => {
  if (actionPending.value || !row?.id || !canUpdateTaxInvoice.value || !canChangeDocumentLink(row)) return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认取消发票 ${row.invoiceNumber} 与 ${row.linkedDocumentNumber} 的关联吗？`,
      '取消关联',
      { confirmButtonText: '确认', cancelButtonText: '取消', type: 'warning' }
    );
    await financeApi.tax.unlinkInvoice(row.id);
    ElMessage.success('已取消关联');
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('取消关联失败:', error);
      ElMessage.error(getApiErrorMessage(error, '操作失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(tableData, taxInvoiceTableRef)
const batchActions = createFinanceBatchActions('taxInvoices', financeApi, { canChangeDocumentLink })
</script>

<style scoped>
.tax-invoices-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 0;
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

.search-card {
  margin-bottom: 16px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.stats-row {
  margin-bottom: 16px;
}

.stat-card:hover {
  border-color: var(--color-border-light);
  background: var(--color-bg-section);
  box-shadow: 0 2px 8px color-mix(in srgb, var(--ds-black) 5%, transparent);
  transform: none !important;
}

.stat-content {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.stat-info {
  flex: 1;
}

.stat-label {
  font-size: 14px;
  color: var(--color-text-secondary);
  margin-bottom: 8px;
}

.stat-value {
  font-size: 24px;
  font-weight: 600;
  color: var(--color-text-primary);
}

.stat-value.pending {
  color: var(--color-warning);
}

.stat-value.success {
  color: var(--color-success);
}

.stat-value.warning {
  color: var(--color-warning);
}

.stat-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 48px;
  font-size: 22px;
  opacity: 1;
  color: var(--color-on-primary);
}

.stat-icon.total {
  background: var(--color-primary);
}

.stat-icon.pending {
  background: var(--color-warning);
}

.stat-icon.success {
  background: var(--color-success);
}

.stat-icon.warning {
  background: var(--color-warning);
}


.amount-highlight {
  font-weight: 600;
  color: var(--color-primary);
}

.detail-amount {
  font-weight: bold;
}

.detail-amount.primary {
  color: var(--color-primary);
}

.detail-amount.warning {
  color: var(--color-warning);
}

.detail-amount.danger {
  color: var(--color-danger);
}

.detail-amount.large {
  font-size: 18px;
}
</style>
