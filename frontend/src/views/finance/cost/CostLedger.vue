<template>
  <div class="module-page cost-ledger-container">
    <!-- 页面标题 -->
    <PageHeader title="成本明细账" subtitle="多维度成本查询与分析">
      <template #actions>
<el-button v-permission="'finance:cost:export'" type="primary" @click="exportLedger" :loading="exporting">
            <el-icon><Download /></el-icon>
            导出Excel
          </el-button>
      </template>
    </PageHeader>

    <!-- 筛选条件 -->
    <FinanceQueryCard
      :model="filters"
      :expanded="showAdvancedSearch"
      :loading="loading || summaryLoading"
      @update:expanded="showAdvancedSearch = $event"
      @search="loadData"
      @reset="resetFilters"
    >
      <template #basic>
        <el-form-item label="日期范围">
          <el-date-picker v-model="dateRange" type="daterange" range-separator="至"
                          start-placeholder="开始日期" end-placeholder="结束日期"
                          value-format="YYYY-MM-DD"></el-date-picker>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="成本中心">
          <el-select v-model="filters.costCenterId" clearable placeholder="全部">
            <el-option v-for="c in costCenterOptions" :key="c.id" :label="`${c.code} - ${c.name}`" :value="c.id"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="产品">
          <el-select v-model="filters.productId" clearable filterable remote placeholder="搜索产品"
                     :remote-method="debouncedSearchProducts">
            <el-option v-for="p in productOptions" :key="p.id" :label="`${p.code} - ${p.name}`" :value="p.id"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 标签页 -->
    <el-card class="data-card">
      <el-tabs v-model="activeTab" @tab-change="handleTabChange">
        <!-- 明细列表 -->
        <el-tab-pane label="成本明细" name="detail">
          <el-table :data="ledgerList" border v-loading="loading" class="journal-table w-full" @row-dblclick="showDrilldown">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="costDate" label="日期" width="150"></el-table-column>
            <el-table-column prop="taskCode" label="任务编号" width="180">
              <template #default="scope">
                <el-link type="primary">{{ scope.row.taskCode }}</el-link>
              </template>
            </el-table-column>
            <el-table-column prop="productCode" label="产品编码" width="130"></el-table-column>
            <el-table-column prop="productName" label="产品名称" min-width="180"></el-table-column>
            <el-table-column prop="costCenterName" label="成本中心" width="180">
              <template #default="scope">{{ scope.row.costCenterName || '-' }}</template>
            </el-table-column>
            <el-table-column prop="quantity" label="数量" width="120"></el-table-column>
            <el-table-column prop="materialCost" label="材料成本" width="120">
              <template #default="scope">{{ formatCurrency(scope.row.materialCost) }}</template>
            </el-table-column>
            <el-table-column prop="laborCost" label="人工成本" width="120">
              <template #default="scope">{{ formatCurrency(scope.row.laborCost) }}</template>
            </el-table-column>
            <el-table-column prop="overheadCost" label="制造费用" width="120">
              <template #default="scope">{{ formatCurrency(scope.row.overheadCost) }}</template>
            </el-table-column>
            <el-table-column prop="totalCost" label="总成本" width="160">
              <template #default="scope">
                <span class="text-primary font-weight-700">{{ formatCurrency(scope.row.totalCost) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="unitCost" label="单位成本" width="130">
              <template #default="scope">{{ formatCurrency(scope.row.unitCost) }}</template>
            </el-table-column>
          </el-table>
          <div class="pagination-container">
            <el-pagination
              v-model:current-page="pagination.page"
              v-model:page-size="pagination.pageSize"
              :total="pagination.total"
              :page-sizes="PAGE_SIZE_OPTIONS"
              layout="total, sizes, prev, pager, next, jumper"
              @change="loadLedger"
            ></el-pagination>
          </div>
        </el-tab-pane>

        <!-- 按产品汇总 -->
        <el-tab-pane label="按产品汇总" name="product">
          <el-table :data="productSummary" border v-loading="summaryLoading" show-summary class="journal-table w-full">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="dimensionCode" label="产品编码" width="170"></el-table-column>
            <el-table-column prop="dimensionName" label="产品名称" min-width="300"></el-table-column>
            <el-table-column prop="taskCount" label="任务数" width="120"></el-table-column>
            <el-table-column prop="totalQuantity" label="总产量" width="150"></el-table-column>
            <el-table-column prop="materialCost" label="材料成本" width="180">
              <template #default="scope">{{ formatCurrency(scope.row.materialCost) }}</template>
            </el-table-column>
            <el-table-column prop="laborCost" label="人工成本" width="150">
              <template #default="scope">{{ formatCurrency(scope.row.laborCost) }}</template>
            </el-table-column>
            <el-table-column prop="overheadCost" label="制造费用" width="150">
              <template #default="scope">{{ formatCurrency(scope.row.overheadCost) }}</template>
            </el-table-column>
            <el-table-column prop="totalCost" label="总成本" width="160">
              <template #default="scope">
                <span class="font-weight-700">{{ formatCurrency(scope.row.totalCost) }}</span>
              </template>
            </el-table-column>
            <el-table-column prop="avgUnitCost" label="平均单位成本" width="160">
              <template #default="scope">{{ formatCurrency(scope.row.avgUnitCost) }}</template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- 按成本中心汇总 -->
        <el-tab-pane label="按成本中心汇总" name="cost_center">
          <el-table :data="costCenterSummary" border v-loading="summaryLoading" show-summary class="journal-table w-full">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="dimensionCode" label="成本中心编码" width="200"></el-table-column>
            <el-table-column prop="dimensionName" label="成本中心名称" min-width="300"></el-table-column>
            <el-table-column prop="taskCount" label="任务数" width="120"></el-table-column>
            <el-table-column prop="totalQuantity" label="总产量" width="150"></el-table-column>
            <el-table-column prop="materialCost" label="材料成本" width="180">
              <template #default="scope">{{ formatCurrency(scope.row.materialCost) }}</template>
            </el-table-column>
            <el-table-column prop="laborCost" label="人工成本" width="150">
              <template #default="scope">{{ formatCurrency(scope.row.laborCost) }}</template>
            </el-table-column>
            <el-table-column prop="overheadCost" label="制造费用" width="150">
              <template #default="scope">{{ formatCurrency(scope.row.overheadCost) }}</template>
            </el-table-column>
            <el-table-column prop="totalCost" label="总成本" width="200">
              <template #default="scope">
                <span class="font-weight-700">{{ formatCurrency(scope.row.totalCost) }}</span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- 按月份汇总 -->
        <el-tab-pane label="按月份汇总" name="month">
          <el-table :data="monthSummary" border v-loading="summaryLoading" show-summary class="journal-table w-full">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="dimensionName" label="月份" width="200"></el-table-column>
            <el-table-column prop="taskCount" label="任务数" width="150"></el-table-column>
            <el-table-column prop="totalQuantity" label="总产量" width="180"></el-table-column>
            <el-table-column prop="materialCost" label="材料成本" width="200">
              <template #default="scope">{{ formatCurrency(scope.row.materialCost) }}</template>
            </el-table-column>
            <el-table-column prop="laborCost" label="人工成本" width="180">
              <template #default="scope">{{ formatCurrency(scope.row.laborCost) }}</template>
            </el-table-column>
            <el-table-column prop="overheadCost" label="制造费用" width="180">
              <template #default="scope">{{ formatCurrency(scope.row.overheadCost) }}</template>
            </el-table-column>
            <el-table-column prop="totalCost" label="总成本" min-width="200">
              <template #default="scope">
                <span class="font-weight-700">{{ formatCurrency(scope.row.totalCost) }}</span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 钻取详情对话框 -->
    <AppDialog
      v-model="drilldownVisible"
      title="成本钻取详情"
      mode="view"
      content-width="wide"
      :detail-navigation="ledgerDetailNavigation"
      :detail-loading="drilldownLoading"
      :loading="drilldownLoading"
      :detail-record="drilldownData"
    >
      <div v-if="drilldownData" :aria-busy="drilldownLoading">
        <!-- 任务基本信息 -->
        <el-descriptions :column="3" border>
          <el-descriptions-item label="任务编号">{{ drilldownData.task?.code }}</el-descriptions-item>
          <el-descriptions-item label="产品">{{ drilldownData.task?.productName }}</el-descriptions-item>
          <el-descriptions-item label="数量">{{ drilldownData.task?.quantity }}</el-descriptions-item>
          <el-descriptions-item label="成本中心">{{ drilldownData.task?.costCenterName ?? drilldownData.task?.cost_center_name ?? '-' }}</el-descriptions-item>
          <el-descriptions-item label="总成本">
            <span class="text-primary font-weight-700">{{ formatCurrency(drilldownData.task?.actualCost ?? drilldownData.task?.actual_cost) }}</span>
          </el-descriptions-item>
          <el-descriptions-item label="单位成本">{{ formatCurrency(drilldownData.task?.unitCost ?? drilldownData.task?.unit_cost) }}</el-descriptions-item>
        </el-descriptions>

        <!-- 材料消耗明细 -->
        <h4 class="section-heading-gap">材料消耗明细</h4>
        <el-table :data="drilldownData.materials" border size="small" max-height="200" class="w-full">
          <el-table-column prop="materialCode" label="物料编码" width="150"></el-table-column>
          <el-table-column prop="materialName" label="物料名称" min-width="200"></el-table-column>
          <el-table-column prop="quantity" label="消耗数量" width="120"></el-table-column>
          <el-table-column prop="unitCost" label="单价" width="120">
            <template #default="scope">{{ formatCurrency(scope.row.unitCost) }}</template>
          </el-table-column>
          <el-table-column prop="totalCost" label="金额" width="130">
            <template #default="scope">{{ formatCurrency(scope.row.totalCost) }}</template>
          </el-table-column>
        </el-table>

        <!-- 工序工时明细 -->
        <h4 class="section-heading-gap">工序工时明细</h4>
        <el-table :data="drilldownData.processes" border size="small" max-height="200" class="w-full">
          <el-table-column prop="processName" label="工序名称" width="150"></el-table-column>
          <el-table-column label="标准工时" width="120">
            <template #default="scope">
              {{ formatHours(scope.row.standardHours) }}
            </template>
          </el-table-column>
          <el-table-column label="实际工时" width="120">
            <template #default="scope">
              {{ formatHours(scope.row.actualHours) }}
            </template>
          </el-table-column>
          <el-table-column label="效率率" width="120">
            <template #default="scope">
              <el-tag v-if="scope.row.efficiencyRate && scope.row.efficiencyRate > 0"
                      :type="scope.row.efficiencyRate <= 1 ? 'success' : 'danger'" size="small">
                {{ (scope.row.efficiencyRate * 100).toFixed(0) }}%
              </el-tag>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" min-width="100">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" size="small">{{ getStatusText(scope.row.status) }}</el-tag>
            </template>
          </el-table-column>
        </el-table>

        <!-- 关联凭证 -->
        <h4 class="section-heading-gap">关联凭证</h4>
        <el-table :data="drilldownData.vouchers" border size="small" max-height="150" class="w-full">
          <el-table-column prop="entryNumber" label="凭证号" width="150"></el-table-column>
          <el-table-column prop="description" label="摘要" min-width="200"></el-table-column>
          <el-table-column prop="transactionType" label="类型" width="120"></el-table-column>
          <el-table-column prop="entryDate" label="日期" width="120"></el-table-column>
          <el-table-column prop="totalAmount" label="金额" width="130">
            <template #default="scope">{{ formatCurrency(scope.row.totalAmount) }}</template>
          </el-table-column>
        </el-table>
      </div>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { ref, reactive, onMounted, onActivated, computed, watch } from 'vue';
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Download } from '@element-plus/icons-vue';
import { baseDataApi, financeApi } from '@/api';
import { downloadBlobResponse } from '@/utils/blobDownload';
import { formatLocalDate } from '@/utils/format';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { formatCurrency } from '@/utils/helpers/formatters';
import { parseListData, parseResponseData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';

const activeTab = ref('detail');
const loading = ref(false);
const summaryLoading = ref(false);
const drilldownLoading = ref(false);
const drilldownVisible = ref(false);
const exporting = ref(false);
const showAdvancedSearch = ref(false);

// 筛选条件
const dateRange = ref([]);
const filters = reactive({
  costCenterId: null,
  productId: null
});

// 选项数据
const costCenterOptions = ref([]);
const productOptions = ref([]);

// 明细数据
const ledgerList = ref([]);
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
});

// 汇总数据
const productSummary = ref([]);
const costCenterSummary = ref([]);
const monthSummary = ref([]);

// 钻取数据
const drilldownData = ref(null);
let detailLoadedForSession = false;
const detailRequests = usePageRequestScope({ onLeave: () => { drilldownVisible.value = false } });
watch(drilldownVisible, visible => {
  if (!visible) {
    detailRequests.start('detail');
    drilldownLoading.value = false;
    detailLoadedForSession = false;
  }
}, { flush: 'sync' });
const {
  previousItem: previousLedger,
  nextItem: nextLedger,
  hasPrevious: hasPreviousLedger,
  hasNext: hasNextLedger,
  setCurrentItem: setCurrentLedger,
} = useListDetailNavigation(ledgerList, { getItemKey: row => row?.taskId });
const ledgerDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousLedger.value,
  hasNext: hasNextLedger.value,
  loading: drilldownLoading.value,
  previous: () => previousLedger.value && showDrilldown(previousLedger.value),
  next: () => nextLedger.value && showDrilldown(nextLedger.value),
}));

// 加载成本中心选项
const loadCostCenterOptions = async () => {
  try {
    const res = await financeApi.cost.getCostCenterOptions();
    costCenterOptions.value = parseResponseData(res, []);
  } catch (error) {
    console.error('加载成本中心选项失败:', error);
  }
};

// 搜索产品
const searchProducts = async (query) => {
  if (!query || query.length < 2) {
    productOptions.value = [];
    return;
  }
  try {
    const res = await baseDataApi.getMaterials({ keyword: query, pageSize: 20 });
    productOptions.value = parseListData(res, { enableLog: false });
  } catch (error) {
    console.error('搜索产品失败:', error);
  }
};

const debouncedSearchProducts = createDebouncedRemoteSearch(searchProducts);

// 加载数据
const loadData = () => {
  if (activeTab.value === 'detail') {
    loadLedger();
  } else {
    loadSummary(activeTab.value);
  }
};

// 加载明细
let ledgerRequestSeq = 0;
const loadLedger = async () => {
  const requestSeq = ++ledgerRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize,
      costCenterId: filters.costCenterId,
      productId: filters.productId
    };
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0];
      params.endDate = dateRange.value[1];
    }
    const res = await financeApi.cost.getCostLedger(params);
    if (requestSeq !== ledgerRequestSeq) return;
    const data = parseResponseData(res, {});
    ledgerList.value = data.list || [];
    pagination.total = Number(data.total) || 0;
  } catch (error) {
    if (requestSeq !== ledgerRequestSeq) return;
    console.error('加载成本明细失败:', error);
    ElMessage.error('加载成本明细失败');
  } finally {
    if (requestSeq === ledgerRequestSeq) loading.value = false;
  }
};

// 加载汇总
const loadSummary = async (dimension) => {
  summaryLoading.value = true;
  try {
    const params = {
      costCenterId: filters.costCenterId,
      productId: filters.productId
    };
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0];
      params.endDate = dateRange.value[1];
    }
    const res = await financeApi.cost.getCostLedgerSummary(dimension, params);
    const data = parseResponseData(res, []);

    switch (dimension) {
      case 'product':
        productSummary.value = data;
        break;
      case 'cost_center':
        costCenterSummary.value = data;
        break;
      case 'month':
        monthSummary.value = data;
        break;
    }
  } catch (error) {
    console.error('加载汇总失败:', error);
    ElMessage.error('加载汇总失败');
  } finally {
    summaryLoading.value = false;
  }
};

// 切换标签页
const handleTabChange = (tab) => {
  if (tab === 'detail') {
    loadLedger();
  } else {
    loadSummary(tab);
  }
};

// 显示钻取详情
const showDrilldown = async (row) => {
  if (!row?.taskId) return;
  const isCurrent = detailRequests.start('detail');
  if (!isCurrent()) return;
  drilldownVisible.value = true;
  drilldownLoading.value = true;
  try {
    const res = await financeApi.cost.getCostLedgerTask(row.taskId);
    if (!isCurrent()) return;
    drilldownData.value = parseResponseData(res, null);
    setCurrentLedger(row)
    detailLoadedForSession = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('加载钻取详情失败:', error);
    ElMessage.error('加载钻取详情失败');
    if (!detailLoadedForSession) drilldownVisible.value = false;
  } finally {
    if (isCurrent()) drilldownLoading.value = false;
  }
};

// 重置筛选
const resetFilters = () => {
  dateRange.value = [];
  filters.costCenterId = null;
  filters.productId = null;
  pagination.page = 1;
  loadData();
};

// 导出成本明细
const exportLedger = async () => {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const params = {};
    if (dateRange.value && dateRange.value.length === 2) {
      params.startDate = dateRange.value[0];
      params.endDate = dateRange.value[1];
    }
    if (filters.costCenterId) params.costCenterId = filters.costCenterId;
    if (filters.productId) params.productId = filters.productId;

    const response = await financeApi.cost.exportLedger(params);
    downloadBlobResponse(response, `成本台账明细_${formatLocalDate(new Date())}.xlsx`);
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出失败:', error);
    ElMessage.error(getApiErrorMessage(error, '导出失败'));
  } finally {
    exporting.value = false;
  }
};

// 格式化工时
const formatHours = (value) => {
  const num = parseFloat(value);
  if (isNaN(num) || num === 0) return '-';
  return num.toFixed(2) + ' 小时';
};

// 工序状态类型
const getStatusType = (status) => {
  const map = {
    'pending': 'info',
    'in_progress': 'warning',
    'completed': 'success',
    'warehousing': 'success',
    'paused': 'warning'
  };
  return map[status] || 'info';
};

// 工序状态文本
const getStatusText = (status) => {
  const map = {
    'pending': '待开始',
    'in_progress': '进行中',
    'completed': '已完成',
    'warehousing': '已入库',
    'paused': '暂停'
  };
  return map[status] || status;
};

// 初始化
let activatedOnce = false;
onMounted(() => {
  loadCostCenterOptions();
  loadLedger();
  activatedOnce = true;
});

onActivated(() => {
  if (activatedOnce) {
    loadData();
  }
});
</script>

<style scoped>
.cost-ledger-container { padding: 20px; }
.header-card { margin-bottom: 20px; }
.title-section h2 { margin: 0; font-size: 24px; color: var(--color-text-primary); }
.subtitle { margin: 5px 0 0 0; color: var(--color-text-secondary); font-size: 14px; }
.filter-card { margin-bottom: 20px; }
.filter-form { display: flex; flex-wrap: wrap; gap: 10px; }
</style>
