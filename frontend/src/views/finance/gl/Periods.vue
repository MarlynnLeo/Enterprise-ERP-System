<!--
/**
 * Periods.vue
 * @description 会计期间 - 支持批量生成年度月度期间和单个创建
 * @date 2025-08-27
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page periods-container">
    <PageHeader title="会计期间" subtitle="管理会计期间与结转">
      <template #actions>
<el-button v-permission="'finance:periods:create'" type="primary" :icon="Plus" @click="showBatchDialog">批量生成年度期间</el-button>
          <el-button v-permission="'finance:periods:create'" @click="showAddDialog">新增单个期间</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :expanded="showAdvancedSearch"
      :loading="loading"
      @update:expanded="showAdvancedSearch = $event"
      @search="searchPeriods"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="财政年度">
          <el-select v-model="searchForm.fiscalYear" placeholder="选择财政年度" clearable>
            <el-option
              v-for="year in fiscalYears"
              :key="year"
              :label="year"
              :value="year"
            ></el-option>
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="状态">
          <el-select v-model="searchForm.isClosed" placeholder="选择状态" clearable>
            <el-option label="已关闭" :value="true"></el-option>
            <el-option label="未关闭" :value="false"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ periodStats.totalCount }}</div>
        <div class="stat-label">会计期间总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ periodStats.openCount }}</div>
        <div class="stat-label">本页开放期间</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">{{ periodStats.closedCount }}</div>
        <div class="stat-label">本页已关闭期间</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ periodStats.currentYear }}</div>
        <div class="stat-label">当前核算年度</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>会计期间序时台账</strong>
          <TableInteractionHelp content="维护会计年度与核算期间状态，控制凭证记账与关账权限。单击行选中会计期间，双击快速办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:periods:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="showBatchDialog"
            >
              批量生成年度期间
            </el-button>
            <el-button
              v-permission="'finance:periods:create'"
              size="small"
              :icon="Plus"
              @click="showAddDialog"
            >
              新增单个期间
            </el-button>
            <el-button
              v-if="selectedPeriod && isOpenPeriod(selectedPeriod)"
              v-permission="'finance:periods:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              @click="handleEdit(selectedPeriod)"
            >
              编辑期间
            </el-button>
            <el-button
              v-if="selectedPeriod && isOpenPeriod(selectedPeriod)"
              v-permission="'finance:closing:execute'"
              type="danger"
              plain
              size="small"
              :icon="Lock"
              @click="handleClose(selectedPeriod)"
            >
              关闭期间
            </el-button>
            <el-button
              v-if="selectedPeriod && selectedPeriod.isClosed"
              v-permission="'finance:closing:execute'"
              type="success"
              plain
              size="small"
              :icon="Unlock"
              :loading="reopeningId === selectedPeriod.id"
              :disabled="loading || reopeningId !== null || saveLoading"
              @click="handleReopen(selectedPeriod)"
            >
              重新开启
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadPeriods"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadPeriods"
            :loading="loading || saveLoading || reopeningId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saveLoading || reopeningId !== null) || busy" @click="loadPeriods">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedPeriod">
            <span>已选期间：<strong>{{ selectedPeriod.periodName }}</strong></span>
            <span>财政年度：<strong>{{ selectedPeriod.fiscalYear }}</strong></span>
            <span>
              范围：
              <strong>{{ formatDate(selectedPeriod.startDate) }} ~ {{ formatDate(selectedPeriod.endDate) }}</strong>
            </span>
            <span>类型：<strong>{{ selectedPeriod.isAdjusting ? '调整期' : '普通期间' }}</strong></span>
            <span>
              状态：
              <el-tag :type="periodStatusType(selectedPeriod)" size="small">
                {{ periodStatusText(selectedPeriod) }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 个会计期间</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="periodTableRef"
          :data="periodList"
          class="journal-table table-row-click w-full"
          row-key="id"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <el-table-column prop="periodName" label="期间名称" min-width="200" show-overflow-tooltip />
          <el-table-column prop="fiscalYear" label="财政年度" width="120" align="center" />
          <el-table-column prop="startDate" label="开始日期" width="140" align="center">
            <template #default="scope">
              {{ formatDate(scope.row.startDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="endDate" label="结束日期" width="140" align="center">
            <template #default="scope">
              {{ formatDate(scope.row.endDate) }}
            </template>
          </el-table-column>
          <el-table-column prop="isAdjusting" label="期间类型" width="130" align="center">
            <template #default="scope">
              <el-tag type="info" v-if="scope.row.isAdjusting" size="small">调整期</el-tag>
              <span v-else>普通期间</span>
            </template>
          </el-table-column>
          <el-table-column label="状态" width="120" align="center">
            <template #default="scope">
              <el-tag :type="periodStatusType(scope.row)" size="small">
                {{ periodStatusText(scope.row) }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页期间汇总：</span>
        <span>本页期间 <strong>{{ pageTotals.count }} 个</strong></span>
        <span>开放期间 <strong>{{ pageTotals.openCount }} 个</strong></span>
        <span>已关闭期间 <strong>{{ pageTotals.closedCount }} 个</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :total="total"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 批量生成年度期间对话框 -->
    <AppDialog
      v-model="batchDialogVisible"
      title="批量生成年度期间"
      :show-close="!saveLoading"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
      mode="form"
      width="420px"
    >
      <el-form :model="batchForm" :disabled="saveLoading" ref="batchFormRef" label-width="100px" class="period-form">
        <el-form-item label="财政年度" prop="fiscalYear" :rules="[{ required: true, message: '请选择财政年度', trigger: 'change' }]">
          <el-input-number v-model="batchForm.fiscalYear" :min="2000" :max="2100" class="w-full"></el-input-number>
        </el-form-item>
        <el-alert
          type="info"
          :closable="false"
          show-icon
          class="mb-md"
        >
          <template #default>
            将自动生成 <strong>{{ batchForm.fiscalYear }}年1月 ~ {{ batchForm.fiscalYear }}年12月</strong> 共 12 个月度会计期间。已存在的月份将自动跳过。
          </template>
        </el-alert>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="batchDialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:periods:create'" type="primary" @click="batchCreatePeriods" :loading="saveLoading">生成</el-button>
        </span>
      </template>
        </AppDialog>

    <!-- 新增/编辑单个期间对话框 -->
    <AppDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      :show-close="!saveLoading"
      :close-on-click-modal="!saveLoading"
      :close-on-press-escape="!saveLoading"
      mode="form"
      width="500px"
    >
      <el-form :model="periodForm" :disabled="saveLoading" :rules="periodRules" ref="periodFormRef" label-width="100px" class="period-form">
        <el-form-item label="期间名称" prop="periodName">
          <el-input v-model="periodForm.periodName" placeholder="请输入期间名称，如：2026年01月"></el-input>
        </el-form-item>
        <el-form-item label="财政年度" prop="fiscalYear">
          <el-input-number v-model="periodForm.fiscalYear" :min="2000" :max="2100" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="开始日期" prop="startDate">
          <el-date-picker
            v-model="periodForm.startDate"
            type="date"
            placeholder="选择开始日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="结束日期" prop="endDate">
          <el-date-picker
            v-model="periodForm.endDate"
            type="date"
            placeholder="选择结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            class="w-full"
          ></el-date-picker>
        </el-form-item>
        <el-form-item label="期间类型" prop="isAdjusting">
          <el-radio-group v-model="periodForm.isAdjusting">
            <el-radio :value="false">普通期间</el-radio>
            <el-radio :value="true">调整期</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="saveLoading" @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="periodForm.id ? 'finance:periods:update' : 'finance:periods:create'" type="primary" @click="savePeriod" :loading="saveLoading">确认</el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { formatDate } from '@/utils/helpers/dateUtils'

import { ref, reactive, computed, onActivated, onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, Edit, Lock, Unlock, Refresh } from '@element-plus/icons-vue';
import { financeApi } from '@/api';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { isClosedPeriod, isOpenPeriod } from '@/utils/helpers/periodUtils';


// 数据加载状态
const loading = ref(false);
let listVersion = 0;
const saveLoading = ref(false);
const reopeningId = ref(null);
const showAdvancedSearch = ref(false);
const router = useRouter();

// 分页相关
const total = ref(0);
const pageSize = ref(getThemeDefaultPageSize(20));
const currentPage = ref(1);

// 表单相关
const dialogVisible = ref(false);
const dialogTitle = ref('新增会计期间');
const periodFormRef = ref(null);
const batchDialogVisible = ref(false);
const batchFormRef = ref(null);

// 会计期间列表
const periodList = ref([]);
const periodTableRef = ref(null);
const selectedPeriod = ref(null);
const periodStatusType = period => isClosedPeriod(period) ? 'danger' : isOpenPeriod(period) ? 'success' : 'info';
const periodStatusText = period => isClosedPeriod(period) ? '已关闭' : isOpenPeriod(period) ? '未关闭' : '状态未知';

// 统计卡片指标
const periodStats = computed(() => {
  const list = periodList.value || [];
  let openCount = 0;
  let closedCount = 0;
  list.forEach(p => {
    if (isClosedPeriod(p)) closedCount += 1;
    else if (isOpenPeriod(p)) openCount += 1;
  });
  return {
    totalCount: total.value || list.length,
    openCount,
    closedCount,
    currentYear: searchForm.fiscalYear || new Date().getFullYear()
  };
});

// 本页动态合计
const pageTotals = computed(() => {
  const list = periodList.value || [];
  return list.reduce((acc, p) => {
    acc.count += 1;
    if (isClosedPeriod(p)) acc.closedCount += 1;
    else if (isOpenPeriod(p)) acc.openCount += 1;
    return acc;
  }, { count: 0, closedCount: 0, openCount: 0 });
});

// 行选择与双击交互
const handleRowSelect = (row) => {
  selectedPeriod.value = row || null;
};
const handleRowClick = (row) => {
  selectedPeriod.value = row || null;
};
const handleRowDblClick = (row) => {
  selectedPeriod.value = row || null;
  if (!row) return;
  if (isOpenPeriod(row)) {
    handleEdit(row);
  }
};

// 搜索表单
const searchForm = reactive({
  fiscalYear: new Date().getFullYear(),
  isClosed: ''
});

// 会计期间表单（单个创建/编辑）
const periodForm = reactive({
  id: null,
  periodName: '',
  fiscalYear: new Date().getFullYear(),
  startDate: '',
  endDate: '',
  isAdjusting: false,
  isClosed: false
});

// 批量创建表单
const batchForm = reactive({
  fiscalYear: new Date().getFullYear(),
});

// 可选财政年度
const fiscalYears = computed(() => {
  const years = new Set();
  const currentYear = new Date().getFullYear();

  // 添加当前年度及历史/未来跨度年度
  for (let offset = -5; offset <= 3; offset += 1) {
    years.add(currentYear + offset);
  }

  // 添加期间列表中的年度
  if (periodList.value && Array.isArray(periodList.value)) {
    periodList.value.forEach(period => {
      if (period && period.fiscalYear) {
        years.add(period.fiscalYear);
      }
    });
  }

  return Array.from(years).sort((a, b) => b - a); // 降序排列
});

// 表单验证规则
const periodRules = {
  periodName: [
    { required: true, message: '请输入期间名称', trigger: 'blur' },
    { min: 1, max: 50, message: '长度在1到50个字符', trigger: 'blur' }
  ],
  fiscalYear: [
    { required: true, message: '请输入财政年度', trigger: 'blur' }
  ],
  startDate: [
    { required: true, message: '请选择开始日期', trigger: 'change' }
  ],
  endDate: [
    { required: true, message: '请选择结束日期', trigger: 'change' },
    {
      validator: (rule, value, callback) => {
        if (value && periodForm.startDate && new Date(value) < new Date(periodForm.startDate)) {
          callback(new Error('结束日期不能早于开始日期'));
        } else {
          callback();
        }
      },
      trigger: 'change'
    }
  ]
};

// 加载会计期间列表
const loadPeriods = async () => {
  const version = ++listVersion;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      fiscalYear: searchForm.fiscalYear,
      isClosed: searchForm.isClosed
    };
    const response = await financeApi.periods.getList(params);
    if (version !== listVersion) return;

    // 拦截器已解包，response.data 就是业务数据
    const normalizePeriod = (period) => ({
      id: period.id,
      periodName: period.periodName || '',
      fiscalYear: period.fiscalYear,
      startDate: period.startDate,
      endDate: period.endDate,
      isClosed: isClosedPeriod(period) ? true : isOpenPeriod(period) ? false : null,
      isAdjusting: period.isAdjusting
    })
    const byStart = (a, b) => String(a.startDate || '').localeCompare(String(b.startDate || ''))

    if (Array.isArray(response.data?.periods ?? response.data?.list)) {
      const rows = response.data.periods ?? response.data.list;
      periodList.value = rows.map(normalizePeriod).sort(byStart)
      total.value = response.data.total ?? rows.length;
    } else if (Array.isArray(response.data)) {
      periodList.value = response.data.map(normalizePeriod).sort(byStart)
      total.value = response.data.length;
    } else {
      periodList.value = [];
      total.value = 0;
    }

    if (selectedPeriod.value) {
      const found = periodList.value.find(p => p.id === selectedPeriod.value.id);
      selectedPeriod.value = found || null;
    }
  } catch (error) {
    if (version !== listVersion) return;
    console.error('加载会计期间失败:', error);
    ElMessage.error(getApiErrorMessage(error, '加载会计期间失败'));
    periodList.value = [];
    total.value = 0;
    selectedPeriod.value = null;
  } finally {
    if (version === listVersion) loading.value = false;
  }
};

// 搜索会计期间
const searchPeriods = () => {
  currentPage.value = 1;
  loadPeriods();
};

// 重置搜索条件
const resetSearch = () => {
  searchForm.fiscalYear = new Date().getFullYear();
  searchForm.isClosed = '';
  searchPeriods();
};

// 打开批量生成对话框
const showBatchDialog = () => {
  if (saveLoading.value || reopeningId.value !== null) return;
  batchForm.fiscalYear = new Date().getFullYear();
  batchDialogVisible.value = true;
};

// 批量生成年度期间
const batchCreatePeriods = async () => {
  if (!batchFormRef.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    if (!(await batchFormRef.value.validate().catch(() => false))) return;
    try {
      const year = batchForm.fiscalYear;
      const response = await financeApi.periods.create({
        start_date: `${year}-01-01`,
        end_date: `${year}-12-31`,
        fiscal_year: year,
      });

      const resData = response?.data || response;
      const msg = resData?.message || `成功生成 ${year} 年度会计期间`;
      ElMessage.success(msg);

      if (resData?.skipped?.length > 0) {
        ElMessage.warning({
          message: `以下期间因已存在而跳过：${resData.skipped.join('、')}`,
          duration: 5000,
          showClose: true
        });
      }

      batchDialogVisible.value = false;
      await loadPeriods();
    } catch (error) {
      console.error('批量生成会计期间失败:', error);
      ElMessage.error(getApiErrorMessage(error, '批量生成会计期间失败'));
    }
  } finally {
    saveLoading.value = false;
  }
};

// 新增单个会计期间
const showAddDialog = () => {
  if (saveLoading.value || reopeningId.value !== null) return;
  dialogTitle.value = '新增会计期间';
  resetPeriodForm();
  dialogVisible.value = true;
};

// 编辑会计期间
const handleEdit = (row) => {
  if (!isOpenPeriod(row) || loading.value || saveLoading.value || reopeningId.value !== null) return;
  dialogTitle.value = '编辑会计期间';
  Object.keys(periodForm).forEach(key => {
    periodForm[key] = row[key];
  });
  dialogVisible.value = true;
};

const handleClose = (row) => {
  if (!isOpenPeriod(row) || loading.value || saveLoading.value || reopeningId.value !== null) return;
  router.push({
    name: 'gl-period-closing',
    query: { periodId: row.id }
  });
};

  // 重新开启会计期间
const handleReopen = async (row) => {
  if (!isClosedPeriod(row) || loading.value || reopeningId.value !== null || saveLoading.value) return;
  const periodId = row.id;
  reopeningId.value = periodId;
  try {
    await ElMessageBox.confirm(
    '重新开启会计期间会先检查后续期间是否已关闭，然后清理本期损益结转凭证和期末余额快照。确认要重新开启此期间吗？',
    '警告',
    {
      confirmButtonText: '确认',
      cancelButtonText: '取消',
      type: 'warning'
    }
    );
      const response = await financeApi.periods.reopen(periodId);
      ElMessage.success(response.data?.message || response._message || '会计期间已重新开启');
      row.isClosed = false;
      await loadPeriods();
    } catch (error) {
      if (error === 'cancel' || error === 'close') return;
      console.error('重新开启会计期间失败:', error);
      ElMessage.error(getApiErrorMessage(error, '重新开启会计期间失败'));
    } finally {
      reopeningId.value = null;
    }
};

// 保存会计期间（单个创建/编辑）
const savePeriod = async () => {
  if (!periodFormRef.value || saveLoading.value) return;
  saveLoading.value = true;
  try {
    if (!(await periodFormRef.value.validate().catch(() => false))) return;
      try {
        // 转换字段名以匹配后端API期望的格式
        const periodData = {
          period_name: periodForm.periodName,
          start_date: periodForm.startDate,
          end_date: periodForm.endDate,
          is_adjusting: periodForm.isAdjusting,
          fiscal_year: periodForm.fiscalYear
        };

        if (periodForm.id) {
          // 更新
          await financeApi.periods.update(periodForm.id, periodData);
          ElMessage.success('更新成功');
        } else {
          // 新增
          await financeApi.periods.create(periodData);
          ElMessage.success('添加成功');
        }
        dialogVisible.value = false;
        await loadPeriods();
      } catch (error) {
        console.error('保存会计期间失败:', error);
        ElMessage.error(getApiErrorMessage(error, '保存会计期间失败'));
      }
  } finally {
    saveLoading.value = false;
  }
};

// 重置表单
const resetPeriodForm = () => {
  periodForm.id = null;
  periodForm.periodName = '';
  periodForm.fiscalYear = new Date().getFullYear();
  periodForm.startDate = '';
  periodForm.endDate = '';
  periodForm.isAdjusting = false;
  periodForm.isClosed = false;

  // 清除校验
  if (periodFormRef.value) {
    periodFormRef.value.resetFields();
  }
};

// 分页相关方法
const handleSizeChange = (size) => {
  pageSize.value = size;
  currentPage.value = 1;
  loadPeriods();
};

const handleCurrentChange = (page) => {
  currentPage.value = page;
  loadPeriods();
};

// 页面加载时执行
onMounted(() => {
  loadPeriods();
});
let activatedOnce = false;
onActivated(() => {
  if (activatedOnce) loadPeriods();
  activatedOnce = true;
});
onBeforeUnmount(() => { listVersion += 1; });

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(periodList, periodTableRef)
const batchActions = createFinanceBatchActions('periods', financeApi)
</script>

<style scoped>
/* 序时簿风格统一样式 */
.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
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

.header-actions {
  display: flex;
  gap: 8px;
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

.search-form {
  display: flex;
  flex-wrap: wrap;
}

.period-form {
  width: 100%;
}

.period-form :deep(.el-form-item__content) {
  width: calc(100% - 100px);
}

.period-form :deep(.el-input),
.period-form :deep(.el-input-number),
.period-form :deep(.el-date-picker) {
  width: 100%;
}
</style>
