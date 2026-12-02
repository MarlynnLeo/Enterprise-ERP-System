<template>
  <div class="module-page tax-returns-container">
    <PageHeader title="纳税申报" subtitle="增值税与所得税等纳税申报管理" />

    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="申报类型">
          <el-select v-model="searchForm.returnType" placeholder="请选择" clearable>
            <el-option label="增值税" value="增值税" />
            <el-option label="企业所得税" value="企业所得税" />
            <el-option label="个人所得税" value="个人所得税" />
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="申报状态">
          <el-select v-model="searchForm.status" placeholder="请选择" clearable>
            <el-option label="草稿" value="草稿" />
            <el-option label="已申报" value="已申报" />
            <el-option label="已缴纳" value="已缴纳" />
            <el-option label="已作废" value="已作废" />
          </el-select>
        </el-form-item>

        <el-form-item label="申报年份">
          <el-date-picker
            v-model="searchForm.year"
            type="year"
            placeholder="请选择年份"
            value-format="YYYY"

          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ returnStats.totalCount }}</div>
        <div class="stat-label">申报记录总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ returnStats.draftCount }}</div>
        <div class="stat-label">草稿待申报</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">{{ formatAmount(returnStats.totalPayable) }}</div>
        <div class="stat-label">累计应纳税额</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatAmount(returnStats.totalPaid) }}</div>
        <div class="stat-label">已缴纳税额总计</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>纳税申报序时台账</strong>
          <TableInteractionHelp content="序时管理企业增值税、所得税申报记录与税款缴纳流转。单击行选中申报单，双击查看申报详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:tax:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="handleCreate"
            >
              新增申报
            </el-button>
            <el-button
              v-if="selectedReturn"
              size="small"
              :icon="View"
              @click="handleView(selectedReturn)"
            >
              查看详情
            </el-button>
            <el-button
              v-if="selectedReturn && selectedReturn.status === '草稿'"
              v-permission="'finance:tax:update'"
              type="success"
              plain
              size="small"
              :icon="Check"
              :disabled="operationBusy"
              @click="handleSubmit(selectedReturn)"
            >
              提交申报
            </el-button>
            <el-button
              v-if="selectedReturn && selectedReturn.status === '已申报' && Number(selectedReturn.taxPaid || 0) === 0"
              v-permission="'finance:tax:update'"
              type="info"
              plain
              size="small"
              :icon="RefreshLeft"
              :disabled="operationBusy"
              @click="handleReopen(selectedReturn)"
            >
              撤回申报
            </el-button>
            <el-button
              v-if="selectedReturn && selectedReturn.status === '已申报'"
              v-permission="'finance:tax:pay'"
              type="warning"
              plain
              size="small"
              :icon="Money"
              :disabled="operationBusy || !!getPaymentUnavailableReason(selectedReturn)"
              :title="getPaymentUnavailableReason(selectedReturn)"
              @click="handlePay(selectedReturn)"
            >
              缴纳税款
            </el-button>
            <el-button
              v-if="selectedReturn && selectedReturn.status === '已缴纳'"
              v-permission="'finance:tax:pay'"
              type="danger"
              plain
              size="small"
              :icon="CircleClose"
              :disabled="operationBusy"
              @click="handleVoidPayment(selectedReturn)"
            >
              作废缴纳
            </el-button>
            <el-button
              v-if="selectedReturn && selectedReturn.status === '草稿'"
              v-permission="'finance:tax:delete'"
              type="danger"
              plain
              size="small"
              :icon="Delete"
              :disabled="operationBusy"
              @click="handleDelete(selectedReturn)"
            >
              删除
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
            :loading="loading || operationBusy"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || operationBusy) || busy" @click="loadData">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedReturn">
            <span>期间：<strong>{{ selectedReturn.returnPeriod }}</strong></span>
            <span>
              类型：
              <el-tag :type="getReturnTypeColor(selectedReturn.returnType)" size="small">
                {{ selectedReturn.returnType }}
              </el-tag>
            </span>
            <span>
              应纳税额：
              <strong class="text-danger">
                {{ formatAmount(selectedReturn.returnType === '增值税' ? selectedReturn.taxPayable : selectedReturn.incomeTaxPayable) }}
              </strong>
            </span>
            <span>已缴税额：<strong class="text-success">{{ formatAmount(selectedReturn.taxPaid || 0) }}</strong></span>
            <span>缴纳日期：<strong>{{ selectedReturn.paymentDate || '未缴纳' }}</strong></span>
            <span>
              状态：
              <el-tag :type="getStatusType(selectedReturn.status)" size="small">
                {{ selectedReturn.status }}
              </el-tag>
            </span>
            <span v-if="selectedReturn.status === '已申报' && getPaymentUnavailableReason(selectedReturn)" class="journal-hint text-warning">
              {{ getPaymentUnavailableReason(selectedReturn) }}
            </span>
          </template>
          <span class="journal-count">共 {{ pagination.total }} 条申报记录</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="taxReturnTableRef"
          :data="tableData"
          v-loading="loading"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          :height="tableHeight"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column type="index" label="序号" width="60" />
          <el-table-column prop="returnPeriod" label="申报期间" width="120" align="center" />
          <el-table-column prop="returnType" label="申报类型" width="120" align="center">
            <template #default="{ row }">
              <el-tag :type="getReturnTypeColor(row.returnType)" size="small">
                {{ row.returnType }}
              </el-tag>
            </template>
          </el-table-column>

          <!-- 增值税相关列 -->
          <el-table-column v-if="searchForm.returnType === '增值税' || !searchForm.returnType" prop="salesAmount" label="销售额" width="120" align="right">
            <template #default="{ row }">
              {{ row.returnType === '增值税' ? formatAmount(row.salesAmount) : '-' }}
            </template>
          </el-table-column>
          <el-table-column v-if="searchForm.returnType === '增值税' || !searchForm.returnType" prop="salesOutputTax" label="销项税额" width="120" align="right">
            <template #default="{ row }">
              {{ row.returnType === '增值税' ? formatAmount(row.salesOutputTax) : '-' }}
            </template>
          </el-table-column>
          <el-table-column v-if="searchForm.returnType === '增值税' || !searchForm.returnType" prop="purchaseInputTax" label="进项税额" width="120" align="right">
            <template #default="{ row }">
              {{ row.returnType === '增值税' ? formatAmount(row.purchaseInputTax) : '-' }}
            </template>
          </el-table-column>

          <!-- 企业所得税相关列 -->
          <el-table-column v-if="searchForm.returnType === '企业所得税' || !searchForm.returnType" prop="totalRevenue" label="营业收入" width="120" align="right">
            <template #default="{ row }">
              {{ row.returnType === '企业所得税' ? formatAmount(row.totalRevenue) : '-' }}
            </template>
          </el-table-column>
          <el-table-column v-if="searchForm.returnType === '企业所得税' || !searchForm.returnType" prop="taxableIncome" label="应纳税所得额" width="140" align="right">
            <template #default="{ row }">
              {{ row.returnType === '企业所得税' ? formatAmount(row.taxableIncome) : '-' }}
            </template>
          </el-table-column>

          <!-- 通用列 -->
          <el-table-column prop="taxPayable" label="应纳税额" width="120" align="right">
            <template #default="{ row }">
              <span class="text-danger font-weight-700">
                {{ formatAmount(row.returnType === '增值税' ? row.taxPayable : row.incomeTaxPayable) }}
              </span>
            </template>
          </el-table-column>

          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="{ row }">
              <el-tag :type="getStatusType(row.status)" size="small">
                {{ row.status }}
              </el-tag>
            </template>
          </el-table-column>

          <el-table-column prop="declarationDate" label="申报日期" width="120" align="center" />
          <el-table-column prop="paymentDate" label="缴纳日期" width="120" align="center" />
          <el-table-column prop="creatorName" label="创建人" width="100" align="center" />

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页申报汇总：</span>
        <span>本页记录 <strong>{{ pageTotals.count }} 条</strong></span>
        <span>应纳税额合计 <strong>{{ formatAmount(pageTotals.totalPayable) }}</strong></span>
        <span>已缴税额合计 <strong>{{ formatAmount(pageTotals.totalPaid) }}</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>

    <!-- 新增申报对话框 -->
    <AppDialog
      v-model="createDialogVisible"
      :close-on-click-modal="!createLoading"
      :close-on-press-escape="!createLoading"
      :show-close="!createLoading"
      title="新增纳税申报"
      mode="form"
      width="650px"
    >
      <el-form :model="createForm" :rules="createRules" ref="createFormRef" label-width="120px">
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="申报类型" prop="returnType">
              <el-select v-model="createForm.returnType" placeholder="请选择" class="w-full" @change="handleTypeChange">
                <el-option label="增值税" value="增值税" />
                <el-option label="企业所得税" value="企业所得税" />
                <el-option label="个人所得税" value="个人所得税" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="申报期间" prop="returnPeriod">
              <el-date-picker v-model="createForm.returnPeriod" type="month" placeholder="选择期间" value-format="YYYY-MM" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>

        <!-- 增值税表单 -->
        <template v-if="createForm.returnType === '增值税'">
          <el-alert title="提交时按已认证销项、本期已抵扣进项和上期留抵自动计算。首次申报或旧版数据衔接时，请填写经税务资料核对的期初留抵；已有连续申报时自动承接上期余额。" type="info" :closable="false" />
          <el-form-item label="期初留抵">
            <el-input-number v-model="createForm.openingInputCredit" :precision="2" :min="0" class="w-full" />
          </el-form-item>
          <el-form-item label="期初核对依据">
            <el-input v-model="createForm.openingCreditNote" type="textarea" :maxlength="500" placeholder="首次或旧版衔接必填，例如上期申报表日期及留抵金额；无留抵也需确认。" />
          </el-form-item>
        </template>

        <!-- 个人所得税表单 -->
        <template v-if="createForm.returnType === '个人所得税'">
          <el-divider content-position="left">个人所得税数据</el-divider>
          <el-form-item label="应纳个税额">
            <el-input-number v-model="createForm.incomeTaxPayable" :precision="2" :min="0" class="w-full" />
          </el-form-item>
        </template>

        <!-- 企业所得税表单 -->
        <template v-if="createForm.returnType === '企业所得税'">
          <el-divider content-position="left">企业所得税数据</el-divider>
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="营业收入">
                <el-input-number v-model="createForm.totalRevenue" :precision="2" :min="0" class="w-full" @change="calcIncomeTax" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="营业成本">
                <el-input-number v-model="createForm.totalCost" :precision="2" :min="0" class="w-full" @change="calcIncomeTax" />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="期间费用">
                <el-input-number v-model="createForm.totalExpense" :precision="2" :min="0" class="w-full" @change="calcIncomeTax" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="应纳税所得额">
                <el-input-number v-model="createForm.taxableIncome" :precision="2" class="w-full" disabled />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="税率(%)">
                <el-input-number v-model="createForm.incomeTaxRate" :precision="1" :min="0" :max="100" class="w-full" @change="calcIncomeTax" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="应纳所得税额">
                <el-input-number v-model="createForm.incomeTaxPayable" :precision="2" class="w-full" disabled />
              </el-form-item>
            </el-col>
          </el-row>
        </template>

        <el-form-item label="备注">
          <el-input v-model="createForm.remark" type="textarea" :rows="2" placeholder="选填" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="createDialogVisible = false" :disabled="createLoading">取消</el-button>
        <el-button v-permission="'finance:tax:create'" type="primary" @click="submitCreate" :loading="createLoading">确认创建</el-button>
      </template>
        </AppDialog>

    <!-- 缴纳税款对话框 -->
    <AppDialog
      v-model="payDialogVisible"
      :close-on-click-modal="!payLoading"
      :close-on-press-escape="!payLoading"
      :show-close="!payLoading"
      title="缴纳税款"
      mode="form"
      width="520px"
    >
      <el-form :model="payForm" label-width="110px" :disabled="payLoading">
        <el-form-item label="申报期间">
          <span>{{ currentPayRow?.returnPeriod || '-' }}</span>
        </el-form-item>
        <el-form-item label="申报类型">
          <span>{{ currentPayRow?.returnType || '-' }}</span>
        </el-form-item>
        <el-form-item label="缴纳金额">
          <strong>{{ formatAmount(payAmount) }}</strong>
        </el-form-item>
        <el-form-item v-if="payAmount !== null && payAmount > 0" label="付款账户" required>
          <el-select v-model="payForm.bankAccountId" placeholder="请选择人民币银行账户" filterable class="w-full">
            <el-option
              v-for="account in bankAccounts"
              :key="account.id"
              :label="`${account.accountName}（${numericAmount(account.balance) === null ? '余额未展示' : `余额 ${formatAmount(account.balance)}`}） · CNY`"
              :value="account.id"
              :disabled="numericAmount(account.balance) !== null && numericAmount(payAmount) !== null && numericAmount(account.balance) < numericAmount(payAmount)"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="缴纳日期" required>
          <el-date-picker v-model="payForm.paymentDate" type="date" value-format="YYYY-MM-DD" class="w-full" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="payDialogVisible = false" :disabled="payLoading">取消</el-button>
        <el-button v-permission="'finance:tax:pay'" type="primary" @click="confirmPay" :loading="payLoading">确认缴纳</el-button>
      </template>
        </AppDialog>

    <!-- 查看详情对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="纳税申报详情"
      mode="view"
      content-width="wide"
      :detail-navigation="taxReturnDetailNavigation"
      :loading="viewLoading"
      :detail-loading="loading || viewLoading || operationBusy"
      :detail-record="viewData"
    >
      <el-descriptions :column="2" border>
        <el-descriptions-item label="申报期间">{{ viewData.returnPeriod }}</el-descriptions-item>
        <el-descriptions-item label="申报类型">
          <el-tag :type="getReturnTypeColor(viewData.returnType)">{{ viewData.returnType }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="状态">
          <el-tag :type="getStatusType(viewData.status)">{{ viewData.status }}</el-tag>
        </el-descriptions-item>
        <el-descriptions-item label="创建人">{{ viewData.creatorName || '-' }}</el-descriptions-item>
      </el-descriptions>

      <el-alert
        v-if="viewData.status === '已申报' && getPaymentUnavailableReason(viewData)"
        :title="getPaymentUnavailableReason(viewData)"
        type="warning"
        :closable="false"
        show-icon
      />

      <!-- 增值税详情 -->
      <template v-if="viewData.returnType === '增值税'">
        <el-divider content-position="left">增值税数据</el-divider>
        <el-descriptions :column="2" border>
          <el-descriptions-item label="销售额">{{ formatAmount(viewData.salesAmount) }}</el-descriptions-item>
          <el-descriptions-item label="销项税额">{{ formatAmount(viewData.salesOutputTax) }}</el-descriptions-item>
          <el-descriptions-item label="采购额">{{ formatAmount(viewData.purchaseAmount) }}</el-descriptions-item>
          <el-descriptions-item label="进项税额">{{ formatAmount(viewData.purchaseInputTax) }}</el-descriptions-item>
          <el-descriptions-item label="本期抵扣额">{{ formatAmount(viewData.inputTaxDeduction) }}</el-descriptions-item>
          <el-descriptions-item label="期初留抵">{{ formatAmount(viewData.openingInputCredit) }}</el-descriptions-item>
          <el-descriptions-item label="期末留抵">{{ formatAmount(viewData.closingInputCredit) }}</el-descriptions-item>
          <el-descriptions-item label="留抵核对依据" :span="2">{{ viewData.openingCreditNote || '承接上期申报' }}</el-descriptions-item>
          <el-descriptions-item label="应纳税额">
            <span class="text-danger font-weight-700">{{ formatAmount(viewData.taxPayable) }}</span>
          </el-descriptions-item>
        </el-descriptions>
      </template>

      <!-- 企业所得税详情 -->
      <template v-if="viewData.returnType === '企业所得税'">
        <el-divider content-position="left">企业所得税数据</el-divider>
        <el-descriptions :column="2" border>
          <el-descriptions-item label="营业收入">{{ formatAmount(viewData.totalRevenue) }}</el-descriptions-item>
          <el-descriptions-item label="营业成本">{{ formatAmount(viewData.totalCost) }}</el-descriptions-item>
          <el-descriptions-item label="期间费用">{{ formatAmount(viewData.totalExpense) }}</el-descriptions-item>
          <el-descriptions-item label="应纳税所得额">{{ formatAmount(viewData.taxableIncome) }}</el-descriptions-item>
          <el-descriptions-item label="税率">{{ formatTaxRate(viewData.incomeTaxRate) }}</el-descriptions-item>
          <el-descriptions-item label="应纳所得税额">
            <span class="text-danger font-weight-700">{{ formatAmount(viewData.incomeTaxPayable) }}</span>
          </el-descriptions-item>
        </el-descriptions>
      </template>

      <el-divider content-position="left">申报流程</el-divider>
      <el-descriptions :column="2" border>
        <el-descriptions-item label="申报日期">{{ viewData.declarationDate || '未申报' }}</el-descriptions-item>
        <el-descriptions-item label="缴纳日期">{{ viewData.paymentDate || '未缴纳' }}</el-descriptions-item>
        <el-descriptions-item label="创建时间" :span="2">{{ viewData.createdAt || '-' }}</el-descriptions-item>
        <el-descriptions-item label="备注" :span="2">{{ viewData.remark || '无' }}</el-descriptions-item>
      </el-descriptions>

      <template #footer>
        <el-button
          v-if="viewData?.status === '草稿'"
          v-permission="'finance:tax:update'"
          type="success"
          :disabled="operationBusy || viewLoading"
            @click="handleSubmit(viewData)"
        >
          提交申报
        </el-button>
        <el-button
          v-if="viewData?.status === '已申报' && Number(viewData.taxPaid || 0) === 0"
          v-permission="'finance:tax:update'"
          type="info"
          :disabled="operationBusy || viewLoading"
            @click="handleReopen(viewData)"
        >
          撤回申报
        </el-button>
        <el-button
          v-if="viewData?.status === '已申报'"
          v-permission="'finance:tax:pay'"
          type="warning"
          :disabled="operationBusy || viewLoading || !!getPaymentUnavailableReason(viewData)"
          :title="getPaymentUnavailableReason(viewData)"
            @click="handlePay(viewData)"
        >
          缴纳税款
        </el-button>
        <el-button
          v-if="viewData?.status === '已缴纳'"
          v-permission="'finance:tax:pay'"
          type="danger"
          :disabled="operationBusy || viewLoading"
            @click="handleVoidPayment(viewData)"
        >
          作废缴纳
        </el-button>
        <el-button
          v-if="viewData?.status === '草稿'"
          v-permission="'finance:tax:delete'"
          type="danger"
          :disabled="operationBusy || viewLoading"
            @click="handleDelete(viewData)"
        >
          删除
        </el-button>
        <el-button @click="viewDialogVisible = false">关闭</el-button>
      </template>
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
import { ref, reactive, onMounted, onActivated, computed, nextTick, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatAmount, formatLocalDate } from '@/utils/format'
import { Plus, Check, Money, Delete, View, Refresh, RefreshLeft, CircleClose } from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import { useFinanceStore } from '@/stores/finance';
import { loadSettlementBankAccounts } from '../components/loadSettlementBankAccounts';
import { isActiveBaseCurrencyBank, baseCurrencyBankError } from '../components/baseCurrencyBankAccounts';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';


const financeStore = useFinanceStore();
// 企业所得税率（百分比整数，如 25.0 = 25%），从 financeConfig.tax.incomeTaxRate 转换
const defaultIncomeTaxRatePercent = computed(() => financeStore.isLoaded
  ? (financeStore.taxConfig.incomeTaxRate ?? 0.25) * 100
  : 25.0
);
// 搜索表单
const searchForm = reactive({
  returnType: '',
  status: '',
  year: ''
});

const loading = ref(false);
const showAdvancedSearch = ref(false);
const createLoading = ref(false);
const tableData = ref([]);
const taxReturnTableRef = ref(null);
const selectedReturn = ref(null);
const actionPending = ref(false);
const operationBusy = computed(() => actionPending.value || payLoading.value || createLoading.value);

// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(),
  total: 0
});

// 统计卡片指标
const returnStats = computed(() => {
  const list = tableData.value || [];
  let draftCount = 0;
  let totalPayable = 0;
  let totalPaid = 0;
  list.forEach(item => {
    const payable = item.returnType === '增值税' ? Number(item.taxPayable || 0) : Number(item.incomeTaxPayable || 0);
    totalPayable += payable;
    totalPaid += Number(item.taxPaid || 0);
    if (item.status === '草稿') {
      draftCount += 1;
    }
  });
  return {
    totalCount: pagination.total || list.length,
    draftCount,
    totalPayable,
    totalPaid
  };
});

// 本页动态合计
const pageTotals = computed(() => {
  const list = tableData.value || [];
  return list.reduce((acc, row) => {
    acc.count += 1;
    const payable = row.returnType === '增值税' ? Number(row.taxPayable || 0) : Number(row.incomeTaxPayable || 0);
    acc.totalPayable += payable;
    acc.totalPaid += Number(row.taxPaid || 0);
    return acc;
  }, { count: 0, totalPayable: 0, totalPaid: 0 });
});

// 行交互
const handleRowSelect = (row) => {
  selectedReturn.value = row || null;
};

const handleRowClick = (row) => {
  selectedReturn.value = row || null;
};

const handleRowDblClick = (row) => {
  selectedReturn.value = row || null;
  if (row) {
    handleView(row);
  }
};

// 新增申报相关
const createDialogVisible = ref(false);
const createFormRef = ref(null);
const createForm = reactive({
  returnType: '增值税',
  returnPeriod: '',
  // 增值税字段
  salesAmount: 0,
  salesOutputTax: 0,
  purchaseAmount: 0,
  purchaseInputTax: 0,
  inputTaxDeduction: 0,
  openingInputCredit: 0,
  openingCreditNote: '',
  taxPayable: 0,
  // 企业所得税字段
  totalRevenue: 0,
  totalCost: 0,
  totalExpense: 0,
  taxableIncome: 0,
  incomeTaxRate: defaultIncomeTaxRatePercent.value,
  incomeTaxPayable: 0,
  remark: ''
});

const createRules = {
  returnType: [{ required: true, message: '请选择申报类型', trigger: 'change' }],
  returnPeriod: [{ required: true, message: '请选择申报期间', trigger: 'change' }]
};

// 查看详情相关
const viewDialogVisible = ref(false);
const viewData = ref({});
let detailLoadedForSession = false;
const viewLoading = ref(false);
const detailRequests = usePageRequestScope({
  onLeave: () => { viewDialogVisible.value = false }
});
watch(viewDialogVisible, visible => {
  if (!visible) {
    detailRequests.start('detail');
    viewLoading.value = false;
    detailLoadedForSession = false;
  }
}, { flush: 'sync' });
const {
  previousItem: previousTaxReturn,
  nextItem: nextTaxReturn,
  hasPrevious: hasPreviousTaxReturn,
  hasNext: hasNextTaxReturn,
  setCurrentItem: setCurrentTaxReturn,
} = useListDetailNavigation(tableData)
const taxReturnDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousTaxReturn.value,
  hasNext: hasNextTaxReturn.value,
  loading: loading.value || viewLoading.value || operationBusy.value,
  previous: () => previousTaxReturn.value && handleView(previousTaxReturn.value),
  next: () => nextTaxReturn.value && handleView(nextTaxReturn.value),
}))

// 缴税相关
const payDialogVisible = ref(false);
const payLoading = ref(false);
const currentPayRow = ref(null);
const bankAccounts = ref([]);
const payForm = reactive({
  bankAccountId: null,
  paymentDate: ''
});
const payAmount = computed(() => getTaxPaymentAmount(currentPayRow.value));

// 表格高度
const tableHeight = computed(() => window.innerHeight - 320);

// 格式化金额 - 已统一使用 @/utils/format 导入
const isBlankAmount = (value) => value === null || value === undefined || value === '';
const numericAmount = (value) => {
  if (isBlankAmount(value)) return null;
  const number = Number(value);
  return Number.isNaN(number) ? null : number;
};
const getTaxPaymentAmount = (row) => {
  if (!row) return null;
  return numericAmount(row.returnType === '增值税' ? row.taxPayable : row.incomeTaxPayable || row.taxPayable);
};
const getPaymentUnavailableReason = (row) => {
  if (row?.returnType && row.returnType !== '增值税' && getTaxPaymentAmount(row) > 0) {
    return '当前自动缴纳仅支持增值税，正数所得税暂不支持自动缴纳；零额申报可继续办理。';
  }
  return '';
};
const formatTaxRate = (value) => {
  const number = numericAmount(value);
  return number === null ? '-' : `${number}%`;
};

// 获取申报类型颜色
const getReturnTypeColor = (type) => {
  const colorMap = {
    '增值税': 'success',
    '企业所得税': 'warning',
    '个人所得税': 'info'
  };
  return colorMap[type] || 'info';
};

// 获取状态类型
const getStatusType = (status) => {
  const typeMap = {
    '草稿': 'info',
    '已申报': 'warning',
    '已缴纳': 'success',
    '已作废': 'danger'
  };
  return typeMap[status] || 'info';
};

// 计算企业所得税
const calcIncomeTax = () => {
  const revCents = Math.round((Number(createForm.totalRevenue) || 0) * 100);
  const costCents = Math.round((Number(createForm.totalCost) || 0) * 100);
  const expCents = Math.round((Number(createForm.totalExpense) || 0) * 100);
  const taxableCents = Math.max(0, revCents - costCents - expCents);
  createForm.taxableIncome = taxableCents / 100;
  createForm.incomeTaxPayable = Math.round((taxableCents * (Number(createForm.incomeTaxRate) || 0)) / 100) / 100;
};

// 申报类型切换时重置金额
const handleTypeChange = () => {
  createForm.salesAmount = 0;
  createForm.salesOutputTax = 0;
  createForm.purchaseAmount = 0;
  createForm.purchaseInputTax = 0;
  createForm.inputTaxDeduction = 0;
  createForm.openingInputCredit = 0;
  createForm.openingCreditNote = '';
  createForm.taxPayable = 0;
  createForm.totalRevenue = 0;
  createForm.totalCost = 0;
  createForm.totalExpense = 0;
  createForm.taxableIncome = 0;
  createForm.incomeTaxRate = defaultIncomeTaxRatePercent.value;
  createForm.incomeTaxPayable = 0;
};

// 加载数据
let taxReturnsRequestSeq = 0;
const loadData = async () => {
  const requestSeq = ++taxReturnsRequestSeq;
  loading.value = true;
  void financeStore.loadSettings(); // 与申报列表并行拉取配置，消除首屏串行等待

  try {
    const params = {
      returnType: searchForm.returnType,
      status: searchForm.status,
      year: searchForm.year,
      limit: pagination.pageSize,
      offset: (pagination.page - 1) * pagination.pageSize
    };

    // 移除空参数
    Object.keys(params).forEach(key => {
      if (params[key] === '' || params[key] === null || params[key] === undefined) {
        delete params[key];
      }
    });

    const response = await financeApi.tax.getReturns(params);
    if (requestSeq !== taxReturnsRequestSeq) return;

    // axiosInstance 已经解包了 ResponseHandler 响应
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

    if (selectedReturn.value) {
      const found = tableData.value.find(item => item.id === selectedReturn.value.id);
      selectedReturn.value = found || null;
    }
  } catch (error) {
    if (requestSeq !== taxReturnsRequestSeq) return;
    console.error('加载纳税申报列表失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载数据失败'));
  } finally {
    if (requestSeq === taxReturnsRequestSeq) {
      loading.value = false;
    }
  }
};

// 搜索
const handleSearch = () => {
  pagination.page = 1;
  loadData();
};

// 重置
const handleReset = () => {
  searchForm.returnType = '';
  searchForm.status = '';
  searchForm.year = '';
  pagination.page = 1;
  loadData();
};

// 新增申报
const handleCreate = async () => {
  // 重置表单
  createForm.returnType = '增值税';
  handleTypeChange();
  createForm.returnPeriod = '';
  createForm.remark = '';
  createDialogVisible.value = true;
  await nextTick();
  createFormRef.value?.clearValidate();
};

// 提交创建
const submitCreate = async () => {
  if (createLoading.value || !createFormRef.value) return;
  createLoading.value = true;
  try {
    if (!(await createFormRef.value.validate().catch(() => false))) return;
      await financeApi.tax.createReturn({ ...createForm });
      ElMessage.success('纳税申报创建成功');
      createDialogVisible.value = false;
      await loadData();
  } catch (error) {
      console.error('创建申报失败:', error);
      ElMessage.error(getApiErrorMessage(error, '创建失败'));
  } finally {
    createLoading.value = false;
  }
};

// 查看详情
const handleView = async (row) => {
  if (operationBusy.value || !row?.id) return;
  const isCurrent = detailRequests.start('detail');
  if (!isCurrent()) return;
  viewLoading.value = true;
  viewDialogVisible.value = true;
  try {
    const response = await financeApi.tax.getReturn(row.id);
    if (!isCurrent()) return;
    const data = response.data;
    if (!data?.id || String(data.id) !== String(row.id)) throw new Error('申报详情与当前记录不一致');
    viewData.value = { ...data };
    setCurrentTaxReturn(row);
    detailLoadedForSession = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取申报详情失败:', error);
    ElMessage.error(getApiErrorMessage(error, '获取详情失败'));
    if (!detailLoadedForSession) viewDialogVisible.value = false;
  } finally {
    if (isCurrent()) viewLoading.value = false;
  }
};

const refreshOpenReturn = async (row) => {
  if (!viewDialogVisible.value || String(viewData.value.id) !== String(row.id)) return;
  const isCurrent = detailRequests.start('detail');
  viewLoading.value = true;
  try {
    const response = await financeApi.tax.getReturn(row.id);
    if (!isCurrent()) return;
    const data = response.data;
    if (!data?.id || String(data.id) !== String(row.id)) throw new Error('申报详情与当前记录不一致');
    Object.assign(row, data);
    viewData.value = { ...data };
  } catch (error) {
    if (!isCurrent()) return;
    viewDialogVisible.value = false;
    ElMessage.error(`操作已完成，详情刷新失败：${getApiErrorMessage(error, '请稍后重试')}；请重新打开申报详情核对`);
  } finally {
    if (isCurrent()) viewLoading.value = false;
  }
};

// 提交申报
const handleReopen = async (row) => {
  if (operationBusy.value || !row?.id || row.status !== '已申报' || Number(row.taxPaid || 0) !== 0) return;
  actionPending.value = true;
  try {
    const { value } = await ElMessageBox.prompt('撤回后可重新提交，系统会按已认证及已抵扣税票重算税额。请填写原因。', '撤回申报', { inputValidator: value => Boolean(value?.trim()) || '请填写撤回原因' });
    await financeApi.tax.reopenReturn(row.id, { reason: value });
    row.status = '草稿';
    ElMessage.success('申报已撤回');
    await Promise.all([loadData(), refreshOpenReturn(row)]);
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '撤回失败')); }
  finally { actionPending.value = false; }
};
const handleSubmit = async (row) => {
  if (operationBusy.value || !row?.id || row.status !== '草稿') return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认提交 ${row.returnPeriod} 的${row.returnType}申报吗？`,
      '确认提交',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );

    let opening = {};
    if (row.returnType === '增值税' && row.openingInputCredit == null) {
      const { value: amount } = await ElMessageBox.prompt('请按税务资料确认期初留抵金额，无留抵填 0。', '确认历史留抵', {
        inputPattern: /^\d+(\.\d{1,2})?$/, inputErrorMessage: '请输入非负金额，最多两位小数'
      });
      const { value: note } = await ElMessageBox.prompt('请填写上期申报表或首次启用核对依据。', '留抵核对依据', {
        inputValidator: value => Boolean(value?.trim()) && value.trim().length <= 500 || '请填写 1–500 字核对依据'
      });
      opening = { openingInputCredit: Number(amount), openingCreditNote: note.trim() };
    }
    await financeApi.tax.submitReturn(row.id, {
      ...opening,
      declarationDate: formatLocalDate(new Date())
    });
    row.status = '已申报';

    ElMessage.success('申报提交成功');
    await Promise.all([loadData(), refreshOpenReturn(row)]);
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('提交申报失败:', error);
      ElMessage.error(getApiErrorMessage(error, '提交失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

const loadBankAccounts = async () => {
  bankAccounts.value = [];
  bankAccounts.value = (await loadSettlementBankAccounts({ getBankAccounts: financeApi.tax.getPaymentAccounts })).filter(isActiveBaseCurrencyBank);
};

// 缴纳税款
const handlePay = async (row) => {
  if (operationBusy.value || !row?.id || (row.status && row.status !== '已申报')) return;
  const unavailableReason = getPaymentUnavailableReason(row);
  if (unavailableReason) {
    ElMessage.warning(unavailableReason);
    return;
  }
  try {
    currentPayRow.value = row;
    payForm.paymentDate = formatLocalDate(new Date());
    payForm.bankAccountId = null;

    await loadBankAccounts();

    if (payAmount.value === null) {
      ElMessage.warning('当前用户无权查看税额，无法执行缴税');
      return;
    }

    const availableAccount = bankAccounts.value.find(account => {
      const balance = numericAmount(account.balance);
      return balance === null || balance >= payAmount.value;
    });
    payForm.bankAccountId = availableAccount?.id || null;
    payDialogVisible.value = true;
  } catch (error) {
    console.error('打开缴税窗口失败:', error);
    ElMessage.error(getApiErrorMessage(error, '打开缴税窗口失败'));
  }
};

const confirmPay = async () => {
  if (operationBusy.value || !currentPayRow.value) return;
  const unavailableReason = getPaymentUnavailableReason(currentPayRow.value);
  if (unavailableReason) {
    ElMessage.warning(unavailableReason);
    return;
  }
  if (payAmount.value === null) {
    ElMessage.warning('当前用户无权查看税额，无法执行缴税');
    return;
  }
  if (payAmount.value > 0 && baseCurrencyBankError(bankAccounts.value, payForm.bankAccountId)) {
    ElMessage.warning('请选择可用的人民币银行账户');
    return;
  }
  if (!payForm.paymentDate) {
    ElMessage.warning('请选择缴纳日期');
    return;
  }

  payLoading.value = true;
  const row = currentPayRow.value;
  const paymentData = { paymentDate: payForm.paymentDate, bank_account_id: payForm.bankAccountId };
  try {
    await ElMessageBox.confirm(
      `确认缴纳 ${currentPayRow.value.returnPeriod} 的${currentPayRow.value.returnType} ${formatAmount(payAmount.value)} 元吗？`,
      '确认缴纳',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'warning'
      }
    );

    const response = await financeApi.tax.payReturn(row.id, paymentData);
    row.status = '已缴纳';

    ElMessage.success(response?._message || '税款缴纳成功');
    payDialogVisible.value = false;
    await Promise.all([loadData(), loadBankAccounts(), refreshOpenReturn(row)]);
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('缴纳税款失败:', error);
      ElMessage.error(getApiErrorMessage(error, '缴纳失败'));
    }
  } finally {
    payLoading.value = false;
  }
};

const handleVoidPayment = async (row) => {
  if (operationBusy.value || !row?.id || row.status !== '已缴纳') return;
  actionPending.value = true;
  try {
    const { value } = await ElMessageBox.prompt(
      `确定作废 ${row.returnPeriod} ${row.returnType} 的缴税记录吗？将冲销银行流水与会计凭证。`,
      '作废税款缴纳',
      {
        confirmButtonText: '确认作废',
        cancelButtonText: '取消',
        inputPattern: /\S+/,
        inputErrorMessage: '请填写作废原因',
        type: 'warning',
      }
    );
    await financeApi.tax.voidReturnPayment(row.id, { void_reason: value });
    row.status = '已申报';
    row.taxPaid = 0;
    ElMessage.success('税款缴纳已作废');
    await Promise.all([loadData(), refreshOpenReturn(row)]);
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '作废失败'));
    }
  } finally {
    actionPending.value = false;
  }
};

// 删除申报
const handleDelete = async (row) => {
  if (operationBusy.value || !row?.id || row.status !== '草稿') return;
  actionPending.value = true;
  try {
    await ElMessageBox.confirm(
      `确认删除 ${row.returnPeriod} 的${row.returnType}申报吗？此操作不可恢复。`,
      '确认删除',
      {
        confirmButtonText: '确认',
        cancelButtonText: '取消',
        type: 'error'
      }
    );

    await financeApi.tax.deleteReturn(row.id);
    ElMessage.success('删除成功');
    if (viewDialogVisible.value && String(viewData.value?.id) === String(row.id)) {
      viewDialogVisible.value = false;
      viewData.value = {};
    }
    loadData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('删除申报失败:', error);
      ElMessage.error(getApiErrorMessage(error, '删除失败'));
    }
  } finally {
    actionPending.value = false;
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
let activatedOnce = false;
onMounted(() => {
  loadData();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadData();
  }
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(tableData, taxReturnTableRef)
const batchActions = createFinanceBatchActions('taxReturns', financeApi)
</script>

<style scoped>
.tax-returns-container {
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

.search-card {
  margin-bottom: 20px;
}

.search-form {
  display: flex;
  flex-wrap: wrap;
}

.table-card {
  background: var(--color-bg-base);
}
</style>
