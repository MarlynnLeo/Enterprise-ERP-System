<template>
  <div class="module-page budget-analysis-container">
    <PageHeader title="预算执行分析" subtitle="预算使用进度与科目执行明细">
      <template #actions>
        <el-button type="primary" :loading="loading" :disabled="!budgetId" @click="fetchAnalysis">刷新</el-button>
        <el-button @click="handleBack">返回</el-button>
      </template>
    </PageHeader>

    <el-card v-if="analysis" class="data-card" shadow="never">
      <template #header>
        <div class="card-header">
          <span>分析报告</span>
          <span>{{ analysis.budget.budgetName || analysis.budget.budgetNo }}</span>
        </div>
      </template>

      <!-- 总体执行情况 -->
      <el-row :gutter="20" class="mb-20 analysis-statistics">
        <el-col :xs="24" :sm="12" :lg="6">
          <el-statistic title="预算总额" :value="analysis.totalBudgetAmount" :precision="2" />
        </el-col>
        <el-col :xs="24" :sm="12" :lg="6">
          <el-statistic title="已使用金额" :value="analysis.totalUsedAmount" :precision="2" />
        </el-col>
        <el-col :xs="24" :sm="12" :lg="6">
          <el-statistic title="剩余金额" :value="analysis.totalRemainingAmount" :precision="2" />
        </el-col>
        <el-col :xs="24" :sm="12" :lg="6">
          <el-statistic title="总体执行率" :value="analysis.overallExecutionRate" suffix="%" />
        </el-col>
      </el-row>

      <!-- 统计信息 -->
      <el-row :gutter="20" class="mb-20 analysis-statistics">
        <el-col :xs="24" :sm="8">
          <el-card shadow="hover">
            <el-statistic title="超预算项目" :value="analysis.statistics?.overBudget || 0">
              <template #suffix>
                <span class="text-danger">项</span>
              </template>
            </el-statistic>
          </el-card>
        </el-col>
        <el-col :xs="24" :sm="8">
          <el-card shadow="hover">
            <el-statistic title="接近预算项目" :value="analysis.statistics?.nearBudget || 0">
              <template #suffix>
                <span class="text-warning">项</span>
              </template>
            </el-statistic>
          </el-card>
        </el-col>
        <el-col :xs="24" :sm="8">
          <el-card shadow="hover">
            <el-statistic title="正常项目" :value="analysis.statistics?.normalBudget || 0">
              <template #suffix>
                <span class="text-success">项</span>
              </template>
            </el-statistic>
          </el-card>
        </el-col>
      </el-row>

      <el-divider content-position="left">明细执行情况</el-divider>

      <!-- 明细表格 -->
      <el-table :data="analysis.details" border stripe class="journal-table w-full">
        <el-table-column type="selection" width="45" fixed="left" />
        <el-table-column prop="accountCode" label="科目代码" width="120" />
        <el-table-column prop="accountName" label="科目名称" width="180" />
        <el-table-column prop="departmentName" label="部门" width="120" />
        <el-table-column prop="budgetAmount" label="预算金额" width="120">
          <template #default="{ row }">
            {{ formatAmount(row.budgetAmount) }}
          </template>
        </el-table-column>
        <el-table-column prop="usedAmount" label="已使用" width="120">
          <template #default="{ row }">
            {{ formatAmount(row.usedAmount) }}
          </template>
        </el-table-column>
        <el-table-column prop="remainingAmount" label="剩余金额" width="120">
          <template #default="{ row }">
            {{ formatAmount(row.remainingAmount) }}
          </template>
        </el-table-column>
        <el-table-column prop="executionRate" label="执行率" width="120">
          <template #default="{ row }">
            <el-progress
              :percentage="Math.max(0, Math.min(row.executionRate ?? 0, 100))"
              :color="getProgressColor(row.executionRate)"
              :stroke-width="12"
              :format="() => row.executionRate === null ? '—' : row.executionRate.toFixed(2) + '%'"
            />
          </template>
        </el-table-column>
        <el-table-column label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getStatusType(row)">
              {{ getStatusText(row) }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
    <EmptyState v-else :description="loading ? '正在加载预算执行分析…' : analysisError || '暂无预算执行分析'">
      <el-button v-if="analysisError && budgetId" type="primary" :loading="loading" @click="fetchAnalysis">重试</el-button>
    </EmptyState>
  </div>
</template>

<script setup>
import { computed, ref, watch, onUnmounted } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useRouter, useRoute } from 'vue-router';
import { financeApi } from '@/api/finance';
import { formatAmount } from '@/utils/format'

const router = useRouter();
const route = useRoute();

const loading = ref(false);
const analysis = ref(null);
const analysisError = ref('');
let requestVersion = 0;
let disposed = false;
const budgetId = computed(() => {
  const text = String(route.params.id ?? '');
  const id = Number(text);
  return /^\d+$/.test(text) && Number.isSafeInteger(id) && id > 0 ? id : null;
});

const asNumber = value => {
  if (!['number', 'string'].includes(typeof value) || String(value).trim() === '' || !Number.isFinite(Number(value))) {
    throw new Error('预算执行分析金额不完整');
  }
  return Number(value);
};

const normalizeAnalysis = (data, id) => {
  if (!data?.budget || !data.statistics || !Array.isArray(data.details)) throw new Error('预算执行分析响应不完整');
  if (data.budget.id !== undefined && Number(data.budget.id) !== id) throw new Error('预算执行分析来源不匹配');
  return {
    ...data,
    ...Object.fromEntries(['overallExecutionRate', 'totalBudgetAmount', 'totalUsedAmount', 'totalRemainingAmount'].map(key => [key, asNumber(data[key])])),
    statistics: Object.fromEntries(['overBudget', 'nearBudget', 'normalBudget'].map(key => [key, asNumber(data.statistics[key])])),
    details: data.details.map(row => {
      const amounts = Object.fromEntries(['budgetAmount', 'usedAmount', 'remainingAmount'].map(key => [key, asNumber(row[key])]));
      const executionRate = row.executionRate === null && amounts.budgetAmount === 0 ? null : asNumber(row.executionRate);
      return { ...row, ...amounts, executionRate };
    })
  };
};

// 获取执行分析
const fetchAnalysis = async () => {
  if (loading.value || disposed) return;
  analysis.value = null;
  analysisError.value = '';
  const id = budgetId.value;
  if (!id) {
    analysisError.value = '预算编号无效，请返回预算列表重新选择';
    return;
  }
  const version = ++requestVersion;
  const isCurrent = () => !disposed && version === requestVersion && budgetId.value === id;
  loading.value = true;
  try {
    const response = await financeApi.budgets.getExecutionAnalysis(id);
    if (!isCurrent()) return;
    analysis.value = normalizeAnalysis(response.data, id);
  } catch (error) {
    if (!isCurrent()) return;
    analysis.value = null;
    analysisError.value = '获取预算执行分析失败，请重试';
    console.error('获取执行分析失败:', error);
    ElMessage.error('获取执行分析失败');
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

// 返回
const handleBack = () => {
  router.back();
};

// 格式化金额 - 已统一使用 @/utils/format 导入

// 获取进度条颜色
const getProgressColor = (percentage) => {
  if (percentage === null) return 'var(--color-info)';
  if (percentage > 100) return 'var(--color-danger)';
  if (percentage >= 80) return 'var(--color-warning)';
  return 'var(--color-success)';
};

// 获取状态类型
const getStatusType = (row) => {
  const rate = row.executionRate;
  if (rate === null) return row.usedAmount > 0 ? 'danger' : 'info';
  if (rate > 100) return 'danger';
  if (rate >= 80) return 'warning';
  return 'success';
};

// 获取状态文本
const getStatusText = (row) => {
  const rate = row.executionRate;
  if (rate === null) return row.usedAmount > 0 ? '无预算支出' : '未设置预算';
  if (rate > 100) return '超支';
  if (rate >= 80) return '接近';
  return '正常';
};

watch(() => route.params.id, () => {
  requestVersion += 1;
  loading.value = false;
  analysis.value = null;
  analysisError.value = '';
  fetchAnalysis();
}, { immediate: true, flush: 'sync' });

onUnmounted(() => {
  disposed = true;
  requestVersion += 1;
});
</script>

<style scoped>
.analysis-statistics {
  row-gap: 20px;
}

.budget-analysis-container {
  padding: 20px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
