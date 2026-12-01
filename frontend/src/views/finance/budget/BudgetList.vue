<template>
  <div class="module-page budget-list-container">
    <PageHeader title="预算列表" subtitle="管理预算方案、审批状态与执行周期">
      <template #actions>
<el-button v-permission="'finance:budgets:create'" type="primary" @click="handleCreate">新增预算</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="handleSearch"
      @reset="handleReset"
    >
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="searchForm.keyword" placeholder="预算编号/名称" clearable />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="预算年度">
          <el-date-picker
            v-model="searchForm.budget_year"
            type="year"
            placeholder="选择年度"
            value-format="YYYY"
          />
        </el-form-item>
        <el-form-item label="预算类型">
          <el-select v-model="searchForm.budget_type" placeholder="请选择" clearable>
            <el-option v-for="item in dictStore.getOptions('budget_type')" :key="item.value" :label="item.label" :value="item.value" />
          </el-select>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="请选择" clearable>
            <el-option
              v-for="item in BUDGET_STATUS_OPTIONS"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ budgetStats.totalCount }}</div>
        <div class="stat-label">{{ serverStats ? '筛选预算方案总数' : '本页预算方案数' }}</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ budgetStats.executingCount }}</div>
        <div class="stat-label">{{ serverStats ? '筛选执行中方案' : '本页执行中方案' }}</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatAmount(budgetStats.totalAmount) }}</div>
        <div class="stat-label">{{ serverStats ? '筛选预算总额汇总' : '本页预算总额' }}</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatAmount(budgetStats.usedAmount) }}</div>
        <div class="stat-label">{{ serverStats ? '筛选已使用预算总计' : '本页已使用预算' }}</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>预算管理序时台账</strong>
          <TableInteractionHelp content="序时管理年度/项目预算方案编制、审批流转与执行监控。单击行选中预算，双击查看预算详情并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions" role="toolbar" aria-label="预算操作">
            <el-button
              v-permission="'finance:budgets:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="handleCreate"
            >
              新增预算
            </el-button>
            <el-button
              size="small"
              :icon="View"
              :disabled="loading || !!budgetAction || !selectedBudget"
              @click="handleView(selectedBudget)"
            >
              查看详情
            </el-button>
            <el-button
              v-permission="'finance:budgets:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'draft')"
              @click="handleEdit(selectedBudget)"
            >
              编辑
            </el-button>
            <el-popconfirm
              title="确定要提交审批吗？"
              @confirm="handleSubmit(selectedBudget)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:budgets:update'"
                  type="success"
                  plain
                  size="small"
                  :icon="Upload"
                  :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'draft')"
                  :loading="budgetAction === 'submit'"
                >
                  提交审批
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              v-permission="'finance:budgets:approve'"
              type="success"
              size="small"
              :icon="Check"
              :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'pending_approval')"
              :loading="budgetAction === 'approve'"
              @click="handleApprove(selectedBudget)"
            >
              审批
            </el-button>
            <el-popconfirm
              title="确定要启动预算执行吗？"
              @confirm="handleStart(selectedBudget)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:budgets:update'"
                  type="primary"
                  plain
                  size="small"
                  :icon="VideoPlay"
                  :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'approved')"
                  :loading="budgetAction === 'start'"
                >
                  启动执行
                </el-button>
              </template>
            </el-popconfirm>
            <el-popconfirm
              title="确定要关闭预算吗？"
              @confirm="handleClose(selectedBudget)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:budgets:update'"
                  type="info"
                  plain
                  size="small"
                  :icon="CircleClose"
                  :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'executing')"
                  :loading="budgetAction === 'close'"
                >
                  关闭
                </el-button>
              </template>
            </el-popconfirm>
            <el-popconfirm
              title="确定要删除该预算吗？"
              confirm-button-type="danger"
              @confirm="handleDelete(selectedBudget)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:budgets:delete'"
                  type="danger"
                  plain
                  size="small"
                  :icon="Delete"
                  :disabled="loading || !!budgetAction || !selectedBudget || !isBudgetStatus(selectedBudget.status, 'draft')"
                  :loading="budgetAction === 'delete'"
                >
                  删除
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="fetchData"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="fetchData"
            :loading="loading || !!budgetAction"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || !!budgetAction) || busy" @click="fetchData">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <span v-if="selectedBudget" class="journal-selected-summary" :title="selectedBudgetSummary">
            已选预算：<strong>{{ selectedBudget.budgetNo }}</strong>
            · {{ selectedBudget.budgetName }} · {{ getStatusText(selectedBudget.status) }}
          </span>
          <span class="journal-count">共 {{ pagination.total }} 个预算方案</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="budgetTableRef"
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
          <template #empty>
            <EmptyState description="暂无预算数据" />
          </template>
          <el-table-column prop="budgetNo" label="预算编号" width="140" />
          <el-table-column prop="budgetName" label="预算名称" min-width="180" show-overflow-tooltip />
          <el-table-column prop="budgetYear" label="预算年度" width="100" align="center" />
          <el-table-column prop="budgetType" label="预算类型" width="100" align="center" />
          <el-table-column prop="departmentName" label="部门" width="120" show-overflow-tooltip />
          <el-table-column prop="totalAmount" label="预算总额" width="130" align="right">
            <template #default="{ row }">
              {{ formatAmount(row.totalAmount) }}
            </template>
          </el-table-column>
          <el-table-column prop="usedAmount" label="已使用" width="130" align="right">
            <template #default="{ row }">
              {{ formatAmount(row.usedAmount) }}
            </template>
          </el-table-column>
          <el-table-column label="执行率" width="110">
            <template #default="{ row }">
              <el-progress
                :percentage="Math.min(Math.max(calculateExecutionRate(row), 0), 100)"
                :color="getProgressColor(calculateExecutionRate(row))"
                :stroke-width="10"
                :format="() => `${calculateExecutionRate(row)}%`"
              />
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="{ row }">
              <el-tag :type="getStatusType(row.status)" size="small">{{ getStatusText(row.status) }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="creatorName" label="创建人" width="100" align="center" />
          <el-table-column prop="createdAt" label="创建时间" width="160" align="center" />

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页预算汇总：</span>
        <span>本页预算 <strong>{{ pageTotals.count }} 项</strong></span>
        <span>预算总额 <strong>{{ formatAmount(pageTotals.totalAmount) }}</strong></span>
        <span>已使用总计 <strong>{{ formatAmount(pageTotals.usedAmount) }}</strong></span>
        <span>平均执行率 <strong>{{ pageTotals.avgRate }}%</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="pagination.total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="fetchData"
        />
      </div>
    </el-card>
  </div>
</template>
<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { useDictionaryStore } from '@/stores/dictionary'
import { ref, reactive, computed, onMounted, onActivated } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { useRouter } from 'vue-router';
import { financeApi } from '@/api/finance';
import {
  BUDGET_STATUS_OPTIONS,
  getBudgetStatusColor,
  getBudgetStatusText,
  normalizeBudgetStatusCode
} from '@/constants/systemConstants';
import { formatAmount } from '@/utils/format'
import { Edit, Upload, Check, VideoPlay, CircleClose, Delete, Plus, View, Refresh } from '@element-plus/icons-vue'
import { getApiErrorMessage } from '@/utils/errorHandler'


const dictStore = useDictionaryStore()
const router = useRouter();
const showAdvancedSearch = ref(false);
// 搜索表单
const searchForm = reactive({
  budget_year: '',
  budget_type: '',
  status: '',
  keyword: ''
});
// 表格数据
const tableData = ref([]);
const serverStats = ref(null);
const budgetTableRef = ref(null);
const selectedBudget = ref(null);
const loading = ref(false);
const budgetAction = ref('');
let listVersion = 0;
// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
});

// 统计卡片指标
const budgetStats = computed(() => {
  if (serverStats.value) return serverStats.value;
  const list = tableData.value || [];
  let executingCount = 0;
  let totalAmount = 0;
  let usedAmount = 0;
  list.forEach(item => {
    totalAmount += Number(item.totalAmount || 0);
    usedAmount += Number(item.usedAmount || 0);
    if (isBudgetStatus(item.status, 'executing')) {
      executingCount += 1;
    }
  });
  return {
    totalCount: list.length,
    executingCount,
    totalAmount,
    usedAmount
  };
});

// 本页动态合计
const pageTotals = computed(() => {
  const list = tableData.value || [];
  const res = list.reduce((acc, row) => {
    acc.count += 1;
    acc.totalAmount += Number(row.totalAmount || 0);
    acc.usedAmount += Number(row.usedAmount || 0);
    return acc;
  }, { count: 0, totalAmount: 0, usedAmount: 0 });
  const avgRate = res.totalAmount > 0 ? Math.round((res.usedAmount / res.totalAmount) * 100) : 0;
  return {
    ...res,
    avgRate
  };
});

// 行交互
const handleRowSelect = (row) => {
  selectedBudget.value = row || null;
};

const handleRowClick = (row) => {
  selectedBudget.value = row || null;
};

const handleRowDblClick = (row) => {
  selectedBudget.value = row || null;
  if (row) {
    handleView(row);
  }
};

const handleSizeChange = () => {
  pagination.page = 1;
  fetchData();
};

// 获取数据
const fetchData = async () => {
  const version = ++listVersion;
  loading.value = true;
  try {
    const response = await financeApi.budgets.getList({
      ...searchForm,
      page: pagination.page,
      pageSize: pagination.pageSize
    });
    if (version !== listVersion) return;
    // unwrapResponse拦截器已解包，response.data 直接是 { list, total, ... }
    const result = response.data;
    const rows = result?.list ?? result;
    if (!Array.isArray(rows)) throw new Error('预算列表响应不完整');
    tableData.value = rows;
    const summary = result?.summary;
    const fields = ['totalCount', 'executingCount', 'totalAmount', 'usedAmount'];
    serverStats.value = summary && fields.every(key => summary[key] !== null && summary[key] !== undefined && Number.isFinite(Number(summary[key])))
      ? Object.fromEntries(fields.map(key => [key, Number(summary[key])])) : null;
    pagination.total = result.total || 0;
    if (selectedBudget.value) {
      const found = tableData.value.find(item => item.id === selectedBudget.value.id);
      selectedBudget.value = found || null;
    }
  } catch (error) {
    if (version !== listVersion) return;
    selectedBudget.value = null;
    tableData.value = [];
    serverStats.value = null;
    pagination.total = 0;
    console.error('获取预算列表失败:', error);
    ElMessage.error('获取预算列表失败');
  } finally {
    if (version === listVersion) loading.value = false;
  }
};
// 搜索
const handleSearch = () => {
  pagination.page = 1;
  fetchData();
};
// 重置
const handleReset = () => {
  searchForm.budget_year = '';
  searchForm.budget_type = '';
  searchForm.status = '';
  searchForm.keyword = '';
  handleSearch();
};
// 新增
const handleCreate = () => {
  router.push('/finance/budget/edit');
};
// 查看
const handleView = (row) => {
  router.push(`/finance/budget/detail/${row.id}`);
};
// 编辑
const handleEdit = (row) => {
  router.push(`/finance/budget/edit/${row.id}`);
};
const getErrorMessage = (error, fallback) => {
  return getApiErrorMessage(error, fallback);
};

// 提交审批
const runBudgetAction = async (row, action, expectedStatus, request, message, nextStatus) => {
  if (!row?.id || loading.value || budgetAction.value || !isBudgetStatus(row.status, expectedStatus)) return;
  budgetAction.value = action;
  try {
    await request(row.id);
    if (nextStatus) row.status = nextStatus;
    selectedBudget.value = null;
    ElMessage.success(message);
    await fetchData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getErrorMessage(error, `${message.replace('成功', '')}失败`));
    }
  } finally {
    budgetAction.value = '';
  }
};
const handleSubmit = row => runBudgetAction(row, 'submit', 'draft', id => financeApi.budgets.submit(id), '提交成功', 'pending_approval');
// 审批
const handleApprove = async (row) => {
  if (!row?.id || loading.value || budgetAction.value || !isBudgetStatus(row.status, 'pending_approval')) return;
  budgetAction.value = 'approve';
  try {
    let approved = true;
    try {
      await ElMessageBox.confirm('请选择预算审批结果，关闭弹窗则不执行操作。', '预算审批', {
        confirmButtonText: '通过', cancelButtonText: '驳回', distinguishCancelAndClose: true,
        closeOnClickModal: false, closeOnPressEscape: false, type: 'warning'
      });
    } catch (action) {
      if (action === 'close') return;
      if (action !== 'cancel') throw action;
      approved = false;
    }
    await financeApi.budgets.approve(row.id, { approved });
    row.status = approved ? 'approved' : 'draft';
    selectedBudget.value = null;
    ElMessage.success(approved ? '审批通过' : '已驳回');
    await fetchData();
  } catch (error) {
    if (error !== 'close') {
      ElMessage.error(getErrorMessage(error, '审批失败'));
    }
  } finally {
    budgetAction.value = '';
  }
};
// 启动执行
const handleStart = row => runBudgetAction(row, 'start', 'approved', id => financeApi.budgets.start(id), '启动成功', 'executing');
// 关闭
const handleClose = row => runBudgetAction(row, 'close', 'executing', id => financeApi.budgets.close(id), '关闭成功', 'closed');
// 删除
const handleDelete = row => runBudgetAction(row, 'delete', 'draft', id => financeApi.budgets.delete(id), '删除成功', 'deleted');
// 格式化金额 - 已统一使用 @/utils/format 导入
// 计算执行率
const calculateExecutionRate = (row) => {
  if (!row.totalAmount || Number(row.totalAmount) === 0) return 0;
  const used = Number(row.usedAmount) || 0;
  const total = Number(row.totalAmount);
  const rate = Math.round((used / total) * 100);
  return isNaN(rate) ? 0 : rate;
};
// 获取进度条颜色
const getProgressColor = (percentage) => {
  if (percentage >= 100) return 'var(--color-danger)';
  if (percentage >= 80) return 'var(--color-warning)';
  return 'var(--color-success)';
};
const getStatusText = (status) => getBudgetStatusText(status) || status;
const isBudgetStatus = (status, expected) => normalizeBudgetStatusCode(status) === expected;
// 获取状态类型
const getStatusType = (status) => {
  return getBudgetStatusColor(status);
};
const selectedBudgetSummary = computed(() => {
  const row = selectedBudget.value;
  if (!row) return '';
  return [
    `预算：${row.budgetNo} ${row.budgetName}`,
    `年度：${row.budgetYear}`,
    `部门：${row.departmentName || '-'}`,
    `预算总额：${formatAmount(row.totalAmount)}`,
    `已使用：${formatAmount(row.usedAmount)}`,
    `执行率：${calculateExecutionRate(row)}%`,
    `状态：${getStatusText(row.status)}`
  ].join('；');
});
onMounted(() => {
  fetchData();
});
let activatedOnce = false;
onActivated(() => {
  if (activatedOnce) fetchData();
  activatedOnce = true;
});

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(tableData, budgetTableRef)
const batchActions = createFinanceBatchActions('budgets', financeApi, { isBudgetStatus })
</script>
<style scoped>
.budget-list-container {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
  gap: 16px;
  margin-bottom: 0;
}

.stat-card {
  min-width: 0;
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
  flex-direction: column;
  align-items: stretch;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 4px;
  margin-bottom: 12px;
  gap: 12px;
}

.journal-heading {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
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
  width: 100%;
}

.journal-actions :deep(.el-button) {
  flex-shrink: 0;
}

.journal-selection {
  display: flex;
  flex-wrap: nowrap;
  gap: 16px;
  align-items: center;
  padding: 8px 12px;
  background: var(--color-primary-light-9, #f0f7ff);
  border-left: 4px solid var(--el-color-primary);
  border-radius: 0 4px 4px 0;
  margin-bottom: 12px;
  font-size: 13px;
}

.journal-selected-summary {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  line-height: 24px;
}

.journal-count {
  margin-left: auto;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  flex-shrink: 0;
  white-space: nowrap;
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

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.search-form {
  margin-bottom: 20px;
}
</style>
