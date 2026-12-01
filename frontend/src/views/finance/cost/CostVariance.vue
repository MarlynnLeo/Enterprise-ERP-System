<template>
  <div class="module-page cost-variance-container">
    <!-- 页面标题 -->
    <PageHeader title="成本差异" subtitle="标准成本与实际成本差异对比 / 效率差异分析" />

    <!-- 主要内容区 -->
    <el-card class="data-card">
      <el-tabs v-model="activeTab">
        <!-- 成本差异 -->
        <el-tab-pane label="成本差异" name="cost">
          <!-- 搜索表单 -->
          <div class="search-form-inline">
            <el-input v-model="searchForm.orderNumber" placeholder="生产订单号" clearable class="form-control-180"></el-input>
            <el-input v-model="searchForm.productName" placeholder="产品名称" clearable class="form-control-180"></el-input>
            <el-select v-model="searchForm.varianceType" placeholder="差异类型" clearable class="form-control-130">
              <el-option label="全部" value=""></el-option>
              <el-option label="有利差异" value="favorable"></el-option>
              <el-option label="不利差异" value="unfavorable"></el-option>
            </el-select>
            <el-button type="primary" @click="loadVarianceData">查询</el-button>
            <el-button @click="resetSearch">重置</el-button>
            <el-button v-permission="'finance:cost:export'" type="success" @click="exportVariance" :loading="exporting">
              <el-icon><Download /></el-icon> 导出
            </el-button>
          </div>

          <!-- 数据表格 -->
          <el-table :data="varianceList" border v-loading="loading" class="journal-table table-row-click w-full mt-15"
      @row-dblclick="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="orderNumber" label="生产订单号" width="160"></el-table-column>
            <el-table-column prop="productName" label="产品名称" min-width="200"></el-table-column>
            <el-table-column prop="quantity" label="数量" width="80"></el-table-column>
            <el-table-column label="标准成本" width="130">
              <template #default="scope">{{ formatCurrency(scope.row.standardCost) }}</template>
            </el-table-column>
            <el-table-column label="实际成本" width="130">
              <template #default="scope">{{ formatCurrency(scope.row.actualCost) }}</template>
            </el-table-column>
            <el-table-column label="总差异" width="120">
              <template #default="scope">
                <span :class="(scope.row.totalVariance ) >= 0 ? 'text-stock-ok font-weight-700' : 'text-stock-low font-weight-700'">
                  {{ formatCurrency(scope.row.totalVariance) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="材料差异" width="120">
              <template #default="scope">
                <span :class="(scope.row.materialVariance ) >= 0 ? 'text-stock-ok' : 'text-stock-low'">
                  {{ formatCurrency(scope.row.materialVariance) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="人工差异" width="120">
              <template #default="scope">
                <span :class="(scope.row.laborVariance ) >= 0 ? 'text-stock-ok' : 'text-stock-low'">
                  {{ formatCurrency(scope.row.laborVariance) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="差异率" width="100">
              <template #default="scope">
                <el-tag :type="getVarianceType(scope.row.varianceRate)" size="small">
                  {{ scope.row.varianceRate || 0 }}%
                </el-tag>
              </template>
            </el-table-column>
          </el-table>

          <div class="pagination-container">
            <el-pagination
              v-model:current-page="pagination.page"
              v-model:page-size="pagination.pageSize"
              :page-sizes="PAGE_SIZE_OPTIONS"
              :total="pagination.total"
              layout="total, sizes, prev, pager, next, jumper"
              @size-change="handleSizeChange"
              @current-change="loadVarianceData"
            />
          </div>
        </el-tab-pane>

        <!-- 效率差异 -->
        <el-tab-pane label="效率差异" name="efficiency">
          <div class="search-form-inline">
            <el-date-picker v-model="effDateRange" type="daterange" range-separator="至"
                            start-placeholder="开始日期" end-placeholder="结束日期" value-format="YYYY-MM-DD"
                            class="form-control-280-mr"></el-date-picker>
            <el-select v-model="effCostCenter" placeholder="成本中心" clearable class="form-control-150-mr">
              <el-option v-for="cc in costCenterOptions" :key="cc.id" :label="cc.name" :value="cc.id"></el-option>
            </el-select>
            <el-button type="primary" @click="loadEfficiencyData">查询</el-button>
          </div>

          <!-- 效率差异汇总 -->
          <el-row :gutter="20" class="row-mt-20">
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">标准工时(小时)</div>
                  <div class="stat-value">{{ effSummary.standardHours.toFixed(2) }}</div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">实际工时(小时)</div>
                  <div class="stat-value">{{ effSummary.actualHours.toFixed(2) }}</div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">效率差异(小时)</div>
                  <div class="stat-value" :class="(effSummary.efficiencyVariance ) >= 0 ? 'text-stock-ok' : 'text-stock-low'">
                    {{ effSummary.efficiencyVariance.toFixed(2) }}
                  </div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">效率率</div>
                  <div class="stat-value" :class="(effSummary.efficiencyRate ) >= 100 ? 'text-stock-ok' : 'text-stock-low'">
                    {{ effSummary.efficiencyRate.toFixed(1) }}%
                  </div>
                </div>
              </el-card>
            </el-col>
          </el-row>

          <!-- 效率差异明细 -->
          <el-table :data="efficiencyList" border v-loading="effLoading" class="journal-table w-full mt-md">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="taskCode" label="任务编号" width="160"></el-table-column>
            <el-table-column prop="productName" label="产品" min-width="180"></el-table-column>
            <el-table-column prop="costCenterName" label="成本中心" width="120"></el-table-column>
            <el-table-column prop="quantity" label="数量" width="80"></el-table-column>
            <el-table-column label="标准工时" width="110">
              <template #default="scope">{{ (scope.row.standardHours || 0).toFixed(2) }} h</template>
            </el-table-column>
            <el-table-column label="实际工时" width="110">
              <template #default="scope">{{ (scope.row.actualHours || 0).toFixed(2) }} h</template>
            </el-table-column>
            <el-table-column label="效率差异" width="110">
              <template #default="scope">
                <span :class="(scope.row.efficiencyVariance ) >= 0 ? 'text-stock-ok font-weight-700' : 'text-stock-low font-weight-700'">
                  {{ (scope.row.efficiencyVariance || 0).toFixed(2) }} h
                </span>
              </template>
            </el-table-column>
            <el-table-column label="效率率" width="100">
              <template #default="scope">
                <el-tag :type="scope.row.efficiencyRate >= 100 ? 'success' : 'danger'" size="small">
                  {{ (scope.row.efficiencyRate || 0).toFixed(0) }}%
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="成本影响" width="120">
              <template #default="scope">
                <span :class="(scope.row.costImpact ) >= 0 ? 'text-stock-ok' : 'text-stock-low'">
                  {{ formatCurrency(scope.row.costImpact) }}
                </span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>

        <!-- 产能利用 -->
        <el-tab-pane label="产能利用" name="capacity">
          <div class="search-form-inline">
            <el-date-picker v-model="capDateRange" type="month" placeholder="选择月份" value-format="YYYY-MM"
                            class="form-control-150-mr"></el-date-picker>
            <el-button type="primary" @click="loadCapacityData">查询</el-button>
          </div>

          <!-- 产能利用汇总 -->
          <el-row :gutter="20" class="row-mt-20">
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">标准产能(工时)</div>
                  <div class="stat-value">{{ capacitySummary.standardCapacity.toFixed(0) }}</div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">实际利用(工时)</div>
                  <div class="stat-value">{{ capacitySummary.actualUsed.toFixed(0) }}</div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">闲置产能(工时)</div>
                  <div class="stat-value text-muted">{{ capacitySummary.idleCapacity.toFixed(0) }}</div>
                </div>
              </el-card>
            </el-col>
            <el-col :span="6">
              <el-card shadow="hover">
                <div class="stat-card">
                  <div class="stat-title">利用率</div>
                  <div class="stat-value" :class="(capacitySummary.utilizationRate ) >= 80 ? 'text-stock-ok' : 'text-stock-low'">
                    {{ capacitySummary.utilizationRate.toFixed(1) }}%
                  </div>
                </div>
              </el-card>
            </el-col>
          </el-row>

          <!-- 按成本中心的产能利用明细 -->
          <el-table :data="capacityList" border v-loading="capLoading" class="journal-table w-full mt-md">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="costCenterName" label="成本中心" width="150"></el-table-column>
            <el-table-column prop="standardCapacity" label="标准产能(h)" width="130"></el-table-column>
            <el-table-column prop="actualUsed" label="实际利用(h)" width="130"></el-table-column>
            <el-table-column prop="idleCapacity" label="闲置产能(h)" width="130"></el-table-column>
            <el-table-column label="利用率" width="140">
              <template #default="scope">
                <el-progress :percentage="Math.min(scope.row.utilizationRate, 100)"
                             :color="scope.row.utilizationRate >= 80 ? 'var(--color-success)' : 'var(--color-danger)'" />
              </template>
            </el-table-column>
            <el-table-column label="闲置成本" width="130">
              <template #default="scope">
                <span class="text-muted">{{ formatCurrency(scope.row.idleCost) }}</span>
              </template>
            </el-table-column>
          </el-table>
        </el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 差异详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="成本差异详情"
      mode="view"
      content-width="wide"
      :detail-navigation="varianceDetailNavigation"
      :detail-loading="loading || detailLoading"
      :loading="detailLoading"
      :detail-record="currentDetail"
    >
      <div v-if="currentDetail">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="生产订单号">{{ currentDetail.orderNumber }}</el-descriptions-item>
          <el-descriptions-item label="产品名称">{{ currentDetail.productName }}</el-descriptions-item>
          <el-descriptions-item label="生产数量">{{ currentDetail.quantity }}</el-descriptions-item>
          <el-descriptions-item label="完工日期">{{ currentDetail.completionDate ?? '-' }}</el-descriptions-item>
        </el-descriptions>

        <el-divider>成本对比</el-divider>

        <el-table :data="currentDetail.comparison" border size="small">
          <el-table-column prop="item" label="成本项目" width="150"></el-table-column>
          <el-table-column label="标准成本" width="150">
            <template #default="scope">{{ formatCurrency(scope.row.standard) }}</template>
          </el-table-column>
          <el-table-column label="实际成本" width="150">
            <template #default="scope">{{ formatCurrency(scope.row.actual) }}</template>
          </el-table-column>
          <el-table-column label="差异金额" width="150">
            <template #default="scope">
              <span :class="(scope.row.variance ) >= 0 ? 'text-stock-ok font-weight-700' : 'text-stock-low font-weight-700'">
                {{ formatCurrency(scope.row.variance) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="差异率" width="120">
            <template #default="scope">
              <el-tag :type="getVarianceType(scope.row.varianceRate)">{{ scope.row.varianceRate }}%</el-tag>
            </template>
          </el-table-column>
          <el-table-column label="差异性质" width="100">
            <template #default="scope">
              <el-tag :type="scope.row.variance >= 0 ? 'success' : 'danger'">
                {{ scope.row.variance >= 0 ? '有利' : '不利' }}
              </el-tag>
            </template>
          </el-table-column>
        </el-table>
      </div>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { ref, reactive, onMounted, onActivated, computed, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Download } from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import { downloadBlobResponse } from '@/utils/blobDownload';
import { formatLocalDate, formatLocalMonth } from '@/utils/format';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { formatCurrency } from '@/utils/helpers/formatters';
import { parsePaginatedData, parseResponseData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

const activeTab = ref('cost');
const loading = ref(false);
const effLoading = ref(false);
const capLoading = ref(false);
const detailDialogVisible = ref(false);
const detailLoading = ref(false);
const exporting = ref(false);

// 搜索表单
const searchForm = reactive({
  orderNumber: '',
  productName: '',
  varianceType: ''
});

// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
});

// 数据列表
const varianceList = ref([]);
const currentDetail = ref(null);
let detailLoadedForSession = false
const detailRequests = usePageRequestScope({ onLeave: () => { detailDialogVisible.value = false } })
watch(detailDialogVisible, visible => {
  if (!visible) {
    detailRequests.start('detail')
    detailLoading.value = false
    detailLoadedForSession = false
  }
}, { flush: 'sync' })
const {
  previousItem: previousVariance,
  nextItem: nextVariance,
  hasPrevious: hasPreviousVariance,
  hasNext: hasNextVariance,
  setCurrentItem: setCurrentVariance,
} = useListDetailNavigation(varianceList)
const varianceDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousVariance.value,
  hasNext: hasNextVariance.value,
  loading: loading.value || detailLoading.value,
  previous: () => previousVariance.value && viewDetail(previousVariance.value),
  next: () => nextVariance.value && viewDetail(nextVariance.value),
}))

// 效率差异数据
const effDateRange = ref([]);
const effCostCenter = ref(null);
const costCenterOptions = ref([]);
const efficiencyList = ref([]);
const effSummary = reactive({
  standardHours: 0,
  actualHours: 0,
  efficiencyVariance: 0,
  efficiencyRate: 100
});

// 产能利用数据
const capDateRange = ref(formatLocalMonth(new Date()));
const capacityList = ref([]);
const capacitySummary = reactive({
  standardCapacity: 0,
  actualUsed: 0,
  idleCapacity: 0,
  utilizationRate: 0
});

// 获取差异类型
const getVarianceType = (rate) => {
  const absRate = Math.abs(rate || 0);
  if (absRate <= 5) return 'success';
  if (absRate <= 10) return 'warning';
  return 'danger';
};

// 加载成本中心选项
const loadCostCenterOptions = async () => {
  try {
    const res = await financeApi.cost.getCostCenterOptions();
    costCenterOptions.value = parseResponseData(res, []);
  } catch {
    costCenterOptions.value = [];
  }
};

// 加载差异数据
let varianceRequestSeq = 0;
const loadVarianceData = async () => {
  const requestSeq = ++varianceRequestSeq;
  loading.value = true;
  try {
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize
    };
    if (searchForm.orderNumber) params.orderNumber = searchForm.orderNumber;
    if (searchForm.productName) params.productName = searchForm.productName;
    if (searchForm.varianceType) params.varianceType = searchForm.varianceType;

    const res = await financeApi.cost.getVariance(params);
    if (requestSeq !== varianceRequestSeq) return;
    const { list, total } = parsePaginatedData(res, { enableLog: false });
    varianceList.value = list;
    pagination.total = Number(total) || 0;
  } catch (error) {
    if (requestSeq !== varianceRequestSeq) return;
    console.error('加载差异数据失败:', error);
    ElMessage.error('加载差异数据失败');
    varianceList.value = [];
  } finally {
    if (requestSeq === varianceRequestSeq) {
      loading.value = false;
    }
  }
};

const handleSizeChange = () => {
  pagination.page = 1;
  loadVarianceData();
};

// 加载效率差异数据
const loadEfficiencyData = async () => {
  effLoading.value = true;
  try {
    const params = {};
    if (effDateRange.value && effDateRange.value.length === 2) {
      params.startDate = effDateRange.value[0];
      params.endDate = effDateRange.value[1];
    }
    if (effCostCenter.value) params.costCenterId = effCostCenter.value;

    const res = await financeApi.cost.getEfficiencyVariance(params);
    const data = parseResponseData(res, {});
    efficiencyList.value = data.list || [];

    // 计算汇总
    let stdTotal = 0, actTotal = 0;
    efficiencyList.value.forEach(r => {
      stdTotal += r.standardHours || 0;
      actTotal += r.actualHours || 0;
    });
    effSummary.standardHours = stdTotal;
    effSummary.actualHours = actTotal;
    effSummary.efficiencyVariance = stdTotal - actTotal;
    effSummary.efficiencyRate = actTotal > 0 ? (stdTotal / actTotal * 100) : 100;
  } catch (error) {
    console.error('加载效率差异失败:', error);
    // 接口失败时保持空数据，避免展示虚构业务指标
    efficiencyList.value = [];
    Object.assign(effSummary, { standardHours: 0, actualHours: 0, efficiencyVariance: 0, efficiencyRate: 100 });
  } finally {
    effLoading.value = false;
  }
};

// 加载产能利用数据
const loadCapacityData = async () => {
  capLoading.value = true;
  try {
    const params = { month: capDateRange.value };
    const res = await financeApi.cost.getCapacityUtilization(params);
    const data = parseResponseData(res, {});
    capacityList.value = data.list || [];

    // 计算汇总
    let stdCap = 0, actUsed = 0;
    capacityList.value.forEach(r => {
      stdCap += r.standardCapacity || 0;
      actUsed += r.actualUsed || 0;
    });
    capacitySummary.standardCapacity = stdCap;
    capacitySummary.actualUsed = actUsed;
    capacitySummary.idleCapacity = stdCap - actUsed;
    capacitySummary.utilizationRate = stdCap > 0 ? (actUsed / stdCap * 100) : 0;
  } catch (error) {
    console.error('加载产能利用失败:', error);
    capacityList.value = [];
    Object.assign(capacitySummary, { standardCapacity: 0, actualUsed: 0, idleCapacity: 0, utilizationRate: 0 });
  } finally {
    capLoading.value = false;
  }
};

// 查看详情
const viewDetail = async (row) => {
  if (!row?.id) return
  const isCurrent = detailRequests.start('detail')
  if (!isCurrent()) return
  detailLoading.value = true
  detailDialogVisible.value = true
  try {
    const taskId = row.id;
    const res = await financeApi.cost.getVarianceDetail(taskId);
    if (!isCurrent()) return
    if (res.data) {
      currentDetail.value = parseResponseData(res);
    } else {
      currentDetail.value = row;
    }
    setCurrentVariance(row)
    detailLoadedForSession = true
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取详情失败:', error);
    ElMessage.error('获取成本差异详情失败，请重试');
    if (!detailLoadedForSession) detailDialogVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
};

// 重置搜索
const resetSearch = () => {
  searchForm.orderNumber = '';
  searchForm.productName = '';
  searchForm.varianceType = '';
  pagination.page = 1;
  loadVarianceData();
};

// 导出成本差异
const exportVariance = async () => {
  if (exporting.value) return;
  exporting.value = true;
  try {
    const params = {};
    if (searchForm.varianceType) params.varianceType = searchForm.varianceType;

    const response = await financeApi.cost.exportVariance(params);
    downloadBlobResponse(response, `成本差异分析_${formatLocalDate(new Date())}.xlsx`);
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出失败:', error);
    ElMessage.error(getApiErrorMessage(error, '导出失败'));
  } finally {
    exporting.value = false;
  }
};

// 页面加载时初始化
let activatedOnce = false;
onMounted(() => {
  loadVarianceData();
  loadCostCenterOptions();
  activatedOnce = true;
});

onActivated(() => {
  if (!activatedOnce) return;
  if (activeTab.value === 'efficiency') {
    loadEfficiencyData();
  } else if (activeTab.value === 'capacity') {
    loadCapacityData();
  } else {
    loadVarianceData();
  }
});
</script>

<style scoped>
.cost-variance-container { padding: 20px; }
.header-card { margin-bottom: 20px; }
.title-section h2 { margin: 0; font-size: 24px; color: var(--color-text-primary); }
.subtitle { margin: 5px 0 0 0; color: var(--color-text-secondary); font-size: 14px; }
.search-form-inline { display: flex; align-items: center; flex-wrap: wrap; }
.stat-card { text-align: center; padding: 10px; }
.stat-title { font-size: 14px; color: var(--color-text-secondary); margin-bottom: 8px; }
.stat-value { font-size: 28px; font-weight: bold; color: var(--color-text-primary); }
</style>
