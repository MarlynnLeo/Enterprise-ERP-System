<!--
/**
 * Depreciation.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page depreciation-container">
    <PageHeader title="折旧管理" subtitle="计算与记录资产折旧">
      <template #actions>
<el-button type="primary" @click="calculateDepreciation" :loading="loading" :disabled="savingDepreciation" v-permission="'finance:assets:execute'">计算折旧</el-button>
          <el-button type="success" @click="confirmBatchDepreciation" :disabled="!hasDepreciation || savingDepreciation || selectedAssets.length === 0" v-permission="'finance:assets:execute'">
            批量计提{{ selectedAssets.length > 0 ? `(${selectedAssets.length})` : '' }}
            <el-icon v-if="savingDepreciation"><Loading /></el-icon>
          </el-button>
          <el-button v-permission="'finance:assets:export'" type="warning" @click="exportData" :disabled="!hasDepreciation">导出数据</el-button>
      </template>
    </PageHeader>

    <!-- 搜索表单 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="calculateDepreciation"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="计提年月" prop="depreciationDate" required>
          <el-date-picker
            v-model="searchForm.depreciationDate"
            type="month"
            placeholder="选择计提年月"
            format="YYYY-MM"
            value-format="YYYY-MM"
            :disabled="savingDepreciation"
          ></el-date-picker>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="资产类别">
          <el-select v-model="searchForm.categoryId" placeholder="选择资产类别" clearable>
            <el-option
              v-for="(item, index) in categoryOptions"
              :key="item.id || 'cat-' + index"
              :label="item.name || '未命名类别'"
              :value="item.id || ''"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="使用部门">
          <el-select v-model="searchForm.department" placeholder="选择使用部门" clearable>
            <el-option
              v-for="(item, index) in departmentOptions"
              :key="item.id || 'dept-' + index"
              :label="item.name || '未命名部门'"
              :value="item.name || ''"
            ></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row" v-if="hasDepreciation">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ depreciationSummary.assetsCount }}</div>
        <div class="stat-label">计提资产数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(depreciationSummary.totalOriginalValue) }}</div>
        <div class="stat-label">资产原值合计</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(depreciationSummary.totalNetValueBefore) }}</div>
        <div class="stat-label">计提前净值</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(depreciationSummary.totalDepreciationAmount) }}</div>
        <div class="stat-label">折旧额合计</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(depreciationSummary.totalNetValueAfter) }}</div>
        <div class="stat-label">计提后净值</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>固定资产折旧序时簿</strong>
          <TableInteractionHelp content="按期间计算并序时计提固定资产折旧，单击行选中，支持单笔及批量计提" />
        </div>
        <div role="toolbar" aria-label="列表操作" tabindex="0" class="journal-actions">
          <el-button
            type="primary"
            size="small"
            :loading="loading"
            :disabled="savingDepreciation"
            v-permission="'finance:assets:execute'"
            @click="calculateDepreciation"
          >
            计算折旧
          </el-button>
          <el-button
            size="small"
            :disabled="loading || savingDepreciation || !selectedAsset || selectedAssets.length > 1"
            @click="openAssetDetail(selectedAsset)"
          >
            查看详情
          </el-button>
          <el-button
            v-if="selectedAssets.length < 2 && selectedAsset && selectedAsset.depreciationAmount > 0 && !selectedAsset.submitted"
            v-permission="'finance:assets:execute'"
            size="small"
            type="success"
            :loading="selectedAsset.submitting"
            :disabled="savingDepreciation"
            @click="submitSingleDepreciation(selectedAsset)"
          >
            单笔计提
          </el-button>
          <el-button
            v-permission="'finance:assets:execute'"
            type="success"
            size="small"
            plain
            :disabled="!hasDepreciation || savingDepreciation || selectedAssets.length === 0"
            @click="confirmBatchDepreciation"
          >
            批量计提{{ selectedAssets.length > 0 ? `(${selectedAssets.length})` : '' }}
            <el-icon v-if="savingDepreciation"><Loading /></el-icon>
          </el-button>
          <el-button
            v-permission="'finance:assets:export'"
            size="small"
            type="warning"
            plain
            :disabled="!hasDepreciation"
            @click="exportData"
          >
            导出数据
          </el-button>
          <el-checkbox
            v-if="hasDepreciation"
            v-model="onlyShowDepreciatingAssets"
            class="ml-2"
            @change="filterAssets"
          >
            只显示需计提资产
          </el-checkbox>
          <el-button
            size="small"
            :icon="Refresh"
            :disabled="loading || savingDepreciation"
            @click="calculateDepreciation"
          >
            刷新
          </el-button>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedAsset">
            <span>已选资产：<strong>{{ selectedAsset.assetCode }}</strong></span>
            <span>名称：<strong>{{ selectedAsset.assetName }}</strong></span>
            <span>原值：<strong>{{ formatCurrency(selectedAsset.originalValue) }}</strong></span>
            <span>计提前净值：<strong>{{ formatCurrency(selectedAsset.netValueBefore) }}</strong></span>
            <span>
              本期折旧：
              <strong :class="selectedAsset.depreciationAmount > 0 ? 'text-danger' : ''">
                {{ formatCurrency(selectedAsset.depreciationAmount) }}
              </strong>
            </span>
            <span>计提后净值：<strong class="text-success">{{ formatCurrency(selectedAsset.netValueAfter) }}</strong></span>
            <span>
              状态：
              <el-tag v-if="selectedAsset.submitted" type="success" size="small" effect="dark">已计提</el-tag>
              <el-tag v-else :type="selectedAsset.depreciationAmount > 0 ? 'warning' : 'info'" size="small">
                {{ selectedAsset.depreciationAmount > 0 ? '需计提' : '无需计提' }}
              </el-tag>
            </span>
          </template>
          <span v-if="!selectedAsset && !hasDepreciation" class="journal-hint">请先选择计提年月并点击“计算折旧”</span>
          <span class="journal-count">共 {{ filteredAssetsList.length }} 项资产</span>
        </div>
      </div>

      <div v-if="!hasDepreciation" class="empty-container">
        <EmptyState description='请选择计提年月并点击"计算折旧"按钮' />
      </div>

      <div v-else class="table-container">
        <el-table
          ref="depTableRef"
          :data="filteredAssetsList"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          :summary-method="getSummaries"
          show-summary
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="openAssetDetail"
          @selection-change="handleSelectionChange"
        >
          <el-table-column type="selection" width="45" :selectable="row => row.depreciationAmount > 0 && !row.submitted"></el-table-column>

          <el-table-column prop="assetCode" label="资产编号" width="180" show-overflow-tooltip></el-table-column>
          <el-table-column prop="assetName" label="资产名称" width="150" show-overflow-tooltip></el-table-column>
          <el-table-column prop="categoryName" label="资产类别" width="110">
            <template #default="scope">
              <span v-if="scope.row.categoryName">{{ scope.row.categoryName }}</span>
              <span v-else-if="scope.row.categoryId || scope.row.categoryId" class="text-muted">未命名类别</span>
              <span v-else class="text-muted">未分类</span>
            </template>
          </el-table-column>
          <el-table-column prop="department" label="使用部门" width="110" show-overflow-tooltip></el-table-column>
          <el-table-column prop="purchaseDate" label="购入日期" width="100"></el-table-column>
          <el-table-column prop="originalValue" label="原值" width="110" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.originalValue) }}
            </template>
          </el-table-column>
          <el-table-column prop="netValueBefore" label="计提前净值" width="110" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.netValueBefore) }}
            </template>
          </el-table-column>
          <el-table-column prop="depreciationAmount" label="折旧额" width="120" align="right">
            <template #default="scope">
              <span :class="{ 'zero-value': scope.row.depreciationAmount <= 0, 'text-danger': scope.row.depreciationAmount > 0 }">
                {{ formatCurrency(scope.row.depreciationAmount) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="netValueAfter" label="计提后净值" width="120" align="right">
            <template #default="scope">
              <span class="text-success">{{ formatCurrency(scope.row.netValueAfter) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="90" align="center">
            <template #default="scope">
              <el-tag :type="getStatusType(scope.row.status)" size="small">
                {{ getStatusText(scope.row.status) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="折旧状态" width="100" align="center">
            <template #default="scope">
              <el-tag
                v-if="scope.row.submitted"
                type="success"
                effect="dark"
                size="small"
              >
                已计提
              </el-tag>
              <el-tag
                v-else
                :type="scope.row.depreciationAmount > 0 ? 'warning' : 'info'"
                :effect="scope.row.depreciationAmount > 0 ? 'dark' : 'plain'"
                size="small"
              >
                {{ scope.row.depreciationAmount > 0 ? '需计提' : '无需计提' }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>
    </el-card>

    <AppDialog
      v-model="assetDetailVisible"
      title="固定资产折旧详情"
      mode="view"
      content-width="wide"
    >
      <el-descriptions v-if="detailAsset" :column="2" border>
        <el-descriptions-item label="资产编号">{{ detailAsset.assetCode || '-' }}</el-descriptions-item>
        <el-descriptions-item label="资产名称">{{ detailAsset.assetName || '-' }}</el-descriptions-item>
        <el-descriptions-item label="预计使用年限">{{ detailAsset.usefulLife ?? '-' }}年</el-descriptions-item>
        <el-descriptions-item label="残值率">{{ detailAsset.salvageRate ?? '-' }}%</el-descriptions-item>
        <el-descriptions-item label="折旧方法">{{ getDepreciationMethodText(detailAsset.depreciationMethod) || '-' }}</el-descriptions-item>
        <el-descriptions-item label="已使用月数">{{ detailAsset.usedMonths ?? '-' }}个月</el-descriptions-item>
        <el-descriptions-item label="存放地点" :span="2">{{ detailAsset.location || '-' }}</el-descriptions-item>
      </el-descriptions>
      <template #footer>
        <el-button @click="assetDetailVisible = false">关闭</el-button>
      </template>
    </AppDialog>

    <!-- 穿透查看记账凭证弹窗（对标 A3 财务数据链） -->
    <VoucherDetailModal
      v-model="voucherModalVisible"
      :voucher-id="selectedVoucherId"
    />

    <!-- 确认对话框 -->
    <AppDialog
      v-model="confirmDialogVisible"
      title="确认折旧计提"
      mode="form"
      :close-on-click-modal="!savingDepreciation"
      :close-on-press-escape="!savingDepreciation"
      :show-close="!savingDepreciation"
      width="500px"
    >
      <div class="confirm-content">
        <p>您确定要为 <strong>{{ pendingSubmitMonth }}</strong> 执行折旧计提操作吗？</p>
        <p>此操作将影响 <strong>{{ pendingSubmitAssets.length }}</strong> 个资产的净值，折旧总额为 <strong>{{ formatCurrency(pendingSubmitTotal) }}</strong>。</p>
        <p>折旧计提操作将自动生成相应的会计凭证。</p>
        <div class="warning-message">注意：此操作执行后不可撤销！</div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="savingDepreciation" @click="confirmDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:execute'" type="primary" @click="submitDepreciation" :loading="savingDepreciation">确认计提</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { parseResponseData } from '@/utils/responseParser';
import { loadAssetCategoryOptions } from './loadAssetCategoryOptions';
import { formatCurrency, formatLocalDate, formatLocalMonth } from '@/utils/format'
import { ref, reactive, computed, onMounted, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { getApiErrorMessage } from '@/utils/errorHandler'
import { Loading, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api/finance';
import VoucherDetailModal from '../gl/entries/VoucherDetailModal.vue';
import { downloadBlobResponse } from '@/utils/blobDownload';
import { loadDepartmentOptions as loadCachedDepartmentOptions } from '@/utils/optionLoaders';
import { useAuthStore } from '@/stores/auth';
import { handleTableRowView } from '@/utils/tableRowView';


// 数据加载状态
const loading = ref(false);
const authStore = useAuthStore();
const showAdvancedSearch = ref(false);
const savingDepreciation = ref(false);
const selectedAsset = ref(null);

const handleRowSelect = (row) => {
  selectedAsset.value = row;
};
const handleRowClick = (row, column, event) => {
  if (loading.value || savingDepreciation.value) return;
  handleTableRowView(row, column, event, () => { selectedAsset.value = row; });
};
const openAssetDetail = (row, column, event) => {
  if (!row || loading.value || savingDepreciation.value) return;
  handleTableRowView(row, column, event, () => {
    detailAsset.value = row;
    assetDetailVisible.value = true;
  });
};
// 对话框状态
const assetDetailVisible = ref(false);
const detailAsset = ref(null);
const confirmDialogVisible = ref(false);
const voucherModalVisible = ref(false);
const selectedVoucherId = ref(null);
// 数据列表
const assetsList = ref([]);
const filteredAssetsList = ref([]);
const categoryOptions = ref([]);
const departmentOptions = ref([]);
const onlyShowDepreciatingAssets = ref(false);
const depreciationSubmitted = ref(false);
const selectedAssets = ref([]);
const depTableRef = ref(null);
const pendingSubmitAssets = ref([]);
const pendingSubmitMonth = ref('');
const calculatedMonth = ref('');
let calculationRequestId = 0;
const getDefaultDepreciationMonth = () => {
  const date = new Date();
  date.setDate(1);
  date.setMonth(date.getMonth() - 1);
  return formatLocalMonth(date);
};

// 搜索表单
const searchForm = reactive({
  // 默认设置为上个月而不是当前月，避免使用未来日期
  depreciationDate: getDefaultDepreciationMonth(),
  categoryId: '',
  department: ''
});
// 折旧汇总数据
const depreciationSummary = reactive({
  assetsCount: 0,
  totalOriginalValue: 0,
  totalNetValueBefore: 0,
  totalDepreciationAmount: 0,
  totalNetValueAfter: 0
});
// 计算属性
const hasDepreciation = computed(() => assetsList.value.length > 0);
const pendingSubmitTotal = computed(() =>
  pendingSubmitAssets.value.reduce((sum, a) => sum + a.depreciationAmount, 0)
);

const resetSearch = () => {
  if (savingDepreciation.value) return;
  searchForm.depreciationDate = getDefaultDepreciationMonth();
  searchForm.categoryId = '';
  searchForm.department = '';
  assetsList.value = [];
  filteredAssetsList.value = [];
  selectedAssets.value = [];
  selectedAsset.value = null;
  assetDetailVisible.value = false;
  detailAsset.value = null;
  pendingSubmitAssets.value = [];
  confirmDialogVisible.value = false;
};
watch(() => [searchForm.depreciationDate, searchForm.categoryId, searchForm.department], () => {
  calculationRequestId += 1;
  loading.value = false;
  assetsList.value = [];
  filteredAssetsList.value = [];
  selectedAssets.value = [];
  selectedAsset.value = null;
  assetDetailVisible.value = false;
  detailAsset.value = null;
  pendingSubmitAssets.value = [];
  confirmDialogVisible.value = false;
  calculatedMonth.value = '';
});
import { getAssetStatusText, getAssetStatusColor } from '@/constants/systemConstants'
// 获取状态类型
const getStatusType = (status) => {
  return getAssetStatusColor(status);
};
// 获取状态文本
const getStatusText = (status) => {
  return getAssetStatusText(status);
};
// 获取折旧方法文本
const getDepreciationMethodText = (method) => {
  const methodMap = {
    straight_line: '直线法',
    double_declining: '双倍余额递减法',
    sum_of_years: '年数总和法',
    no_depreciation: '不计提折旧'
  };
  return methodMap[method] || method;
};
// 计算折旧
const calculateDepreciation = async () => {
  if (loading.value || savingDepreciation.value) return;
  // 验证表单
  if (!searchForm.depreciationDate) {
    ElMessage.warning('请选择计提年月');
    return;
  }

  // 验证日期格式是否正确 (YYYY-MM)
  const datePattern = /^\d{4}-\d{2}$/;
  if (!datePattern.test(searchForm.depreciationDate)) {
    ElMessage.warning('计提年月格式不正确，应为YYYY-MM格式');
    return;
  }

  // 验证计提年月是否在合理范围内
  const [year, month] = searchForm.depreciationDate.split('-').map(Number);
  if (month < 1 || month > 12) {
    ElMessage.warning('计提月份必须在01到12之间');
    return;
  }
  const currentYear = new Date().getFullYear();
  if (year < 2000 || year > currentYear + 10) {
    ElMessage.warning(`计提年月超出合理范围，年份应在2000至${currentYear + 10}之间`);
    return;
  }

  loading.value = true;
  assetsList.value = [];
  filteredAssetsList.value = [];
  depreciationSubmitted.value = false;
  selectedAsset.value = null;
  assetDetailVisible.value = false;
  detailAsset.value = null;
  selectedAssets.value = [];
  pendingSubmitAssets.value = [];
  confirmDialogVisible.value = false;
  const requestId = ++calculationRequestId;
  const requestMonth = searchForm.depreciationDate;

  try {
    ElMessage.info('正在由服务端试算折旧...');
    const response = await financeApi.calculateAssetDepreciation({
      depreciationDate: searchForm.depreciationDate,
      categoryId: searchForm.categoryId || '',
      department: searchForm.department || ''
    });
    const calculatedAssets = parseResponseData(response, []);
    if (requestId !== calculationRequestId) return;
    if (!Array.isArray(calculatedAssets) || calculatedAssets.length === 0) {
      ElMessage.warning('没有找到符合条件的资产');
      loading.value = false;
      return;
    }

    calculatedMonth.value = requestMonth;
    assetsList.value = calculatedAssets;
    depreciationSubmitted.value = calculatedAssets.filter(asset => asset.depreciationAmount > 0).every(asset => asset.submitted);
    filterAssets();
    calculateSummary();

    ElMessage.success(`成功计算${calculatedAssets.length}个资产的折旧`);
  } catch (error) {
    console.error('计算折旧失败:', error);

    // 更详细的错误日志
    if (error.response) {
      const { status, data } = error.response;
      console.error(`服务器返回状态码 ${status}:`, data);
      ElMessage.error(`获取资产数据失败：${getApiErrorMessage(error, '服务器错误')}`);
    } else if (error.request) {
      console.error('未收到服务器响应:', error.request);
      ElMessage.error('服务器未响应，请检查网络连接');
    } else {
      console.error('请求配置错误:', error.message);
      ElMessage.error(`请求错误：${getApiErrorMessage(error, '请稍后重试')}`);
    }
  } finally {
    if (requestId === calculationRequestId) loading.value = false;
  }
};
// 过滤资产列表
const filterAssets = () => {
  if (onlyShowDepreciatingAssets.value) {
    filteredAssetsList.value = assetsList.value.filter(asset => asset.depreciationAmount > 0);
  } else {
    filteredAssetsList.value = assetsList.value;
  }
};
// 计算汇总数据
const calculateSummary = () => {
  depreciationSummary.assetsCount = assetsList.value.length;
  depreciationSummary.totalOriginalValue = assetsList.value.reduce((sum, asset) => sum + asset.originalValue, 0);
  depreciationSummary.totalNetValueBefore = assetsList.value.reduce((sum, asset) => sum + asset.netValueBefore, 0);
  depreciationSummary.totalDepreciationAmount = assetsList.value.reduce((sum, asset) => sum + asset.depreciationAmount, 0);
  depreciationSummary.totalNetValueAfter = assetsList.value.reduce((sum, asset) => sum + asset.netValueAfter, 0);
};
// 处理表格选择变化
const handleSelectionChange = (selection) => {
  selectedAssets.value = selection.filter(a => a.depreciationAmount > 0 && !a.submitted);
};
// 批量确认折旧计提
const confirmBatchDepreciation = () => {
  if (savingDepreciation.value || loading.value) return;
  const eligible = selectedAssets.value.filter(asset => assetsList.value.includes(asset) && Number(asset.depreciationAmount) > 0 && !asset.submitted);
  if (eligible.length === 0 || !calculatedMonth.value) {
    ElMessage.warning('请先勾选需要计提折旧的资产');
    return;
  }
  pendingSubmitAssets.value = [...eligible];
  pendingSubmitMonth.value = calculatedMonth.value;
  confirmDialogVisible.value = true;
};
// 单个资产计提
const submitSingleDepreciation = async (row) => {
  if (savingDepreciation.value || loading.value || row.submitted || row.submitting || !assetsList.value.includes(row) || !calculatedMonth.value) return;
  savingDepreciation.value = true;
  row.submitting = true;
  const month = calculatedMonth.value;
  try {
    await ElMessageBox.confirm(
      `确定要为 ${row.assetName} 计提折旧 ${formatCurrency(row.depreciationAmount)} 吗？`,
      '确认单个计提',
      { type: 'warning' }
    );
    const data = {
      depreciationDate: month,
      assets: [{
        id: row.id,
        depreciationAmount: row.depreciationAmount,
        netValueAfter: row.netValueAfter
      }]
    };

    const response = await financeApi.submitAssetDepreciation(data);
    applyPostingResult(response, [row]);
  } catch (error) {
    if (error === 'cancel' || error === 'close') return;
    console.error('单个折旧计提失败:', error);
    ElMessage.error(getApiErrorMessage(error, `${row.assetName} 折旧计提失败`));
  } finally {
    row.submitting = false;
    savingDepreciation.value = false;
  }
};
const applyPostingResult = (response, requestedAssets) => {
  const result = parseResponseData(response, {});
  const postedIds = new Set((result.records || []).map(record => String(record.assetId)));
  requestedAssets.forEach(asset => { if (postedIds.has(String(asset.id))) asset.submitted = true; });
  const skipped = result.skippedAssets || [];
  if (skipped.length) {
    ElMessage.warning(`已计提 ${postedIds.size} 项，跳过 ${skipped.length} 项：${skipped.map(asset => `${asset.assetName || asset.assetId || '资产'}：${asset.reason || '未处理'}`).join('；')}`);
  } else if (postedIds.size) {
    ElMessage.success(`成功计提 ${postedIds.size} 个资产的折旧`);
  } else {
    ElMessage.warning('服务端未返回已计提资产，请刷新后核对');
  }
  const entryId = result.entry?.entryId;
  if (entryId && authStore.hasPermission('finance:entries:view')) {
    selectedVoucherId.value = entryId;
    ElMessageBox.confirm(`已生成总账凭证 ${result.entry.entryNumber || ''}，是否查看记账凭证？`, '折旧计提完成', {
      confirmButtonText: '查看凭证', cancelButtonText: '关闭', type: 'success',
    }).then(() => { voucherModalVisible.value = true; }).catch(() => {});
  }
  selectedAssets.value = [];
  depTableRef.value?.clearSelection();
  depreciationSubmitted.value = assetsList.value.filter(asset => asset.depreciationAmount > 0).every(asset => asset.submitted);
};
// 提交折旧计提（批量）
const submitDepreciation = async () => {
  if (savingDepreciation.value || loading.value || !confirmDialogVisible.value || !pendingSubmitMonth.value || pendingSubmitMonth.value !== calculatedMonth.value) return;
  const requestedAssets = pendingSubmitAssets.value.filter(asset => assetsList.value.includes(asset) && !asset.submitted && Number(asset.depreciationAmount) > 0);
  if (!requestedAssets.length) return;
  savingDepreciation.value = true;
  try {
    const data = {
      depreciationDate: pendingSubmitMonth.value,
      assets: requestedAssets.map(asset => ({
        id: asset.id,
        depreciationAmount: asset.depreciationAmount,
        netValueAfter: asset.netValueAfter
      }))
    };

    const res = await financeApi.submitAssetDepreciation(data);
    applyPostingResult(res, requestedAssets);
    confirmDialogVisible.value = false;
  } catch (error) {
    console.error('提交折旧计提失败:', error);
    ElMessage.error(getApiErrorMessage(error, '提交折旧计提失败'));
  } finally {
    savingDepreciation.value = false;
  }
};
// 导出数据
const exportingDepreciation = ref(false);
const exportData = async () => {
  if (exportingDepreciation.value) return;
  if (!hasDepreciation.value) {
    ElMessage.warning('请先计算折旧');
    return;
  }

  exportingDepreciation.value = true;
  try {
    const params = {
      depreciationDate: searchForm.depreciationDate,
      ...(searchForm.categoryId ? { categoryId: searchForm.categoryId } : {}),
      ...(searchForm.department ? { department: searchForm.department } : {})
    };
    const response = await financeApi.exportAssetDepreciation(params);
    downloadBlobResponse(
      response,
      `折旧计提_${searchForm.depreciationDate || formatLocalDate(new Date())}.xlsx`
    );
    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出折旧计提失败:', error);
    ElMessage.error(getApiErrorMessage(error, '导出折旧计提失败'));
  } finally {
    exportingDepreciation.value = false;
  }
};
// 表格合计行
const getSummaries = (param) => {
  const { columns } = param;
  const sums = [];

  columns.forEach((column, index) => {
    if (index === 0) {
      sums[index] = '合计';
      return;
    }

    if (['originalValue', 'netValueBefore', 'depreciationAmount', 'netValueAfter'].includes(column.property)) {
      const values = filteredAssetsList.value.map(item => {
        return Number(item[column.property]);
      });

      const sum = values.reduce((prev, curr) => {
        return prev + (isNaN(curr) ? 0 : curr);
      }, 0);

      sums[index] = formatCurrency(sum);
    } else {
      sums[index] = '';
    }
  });

  return sums;
};
// 加载资产类别选项
const loadCategoryOptions = async () => {
  try {
    categoryOptions.value = await loadAssetCategoryOptions(financeApi);
  } catch (error) {
    console.error('加载资产类别列表失败:', error);
    ElMessage.error('加载资产类别列表失败');
    categoryOptions.value = [];
  }
};
// 加载部门选项
const loadDepartmentOptions = async () => {
  try {
    departmentOptions.value = (await loadCachedDepartmentOptions()).filter(item => item);
  } catch (error) {
    console.error('加载部门列表失败:', error);
    ElMessage.error('加载部门列表失败');
    departmentOptions.value = [];
  }
};
// 页面加载时执行
onMounted(() => {
  loadCategoryOptions();
  loadDepartmentOptions();
  // 不自动计算折旧，等用户主动点击按钮
});
</script>
<style scoped>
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
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.empty-container {
  display: flex;
  justify-content: center;
  align-items: center;
  padding: 40px 0;
}
.zero-value {
  color: var(--color-text-secondary);
}
.text-muted {
  color: var(--color-text-secondary);
  font-style: italic;
}
.asset-details {
  padding: 5px 20px;
  background-color: var(--color-bg-section);
}
.confirm-content {
  padding: 10px 0;
}
.warning-message {
  margin-top: 15px;
  padding: 10px;
  background-color: var(--color-danger-light);
  color: var(--color-danger);
  border-radius: var(--radius-sm);
  font-weight: bold;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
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

</style>
