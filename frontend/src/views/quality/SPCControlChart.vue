<template>
  <div class="module-page spc-container">
    <PageHeader title="SPC 控制计划" subtitle="过程能力与控制图分析">
      <template #actions>
        <el-button v-permission="'quality:spc:update'" type="primary" size="small" @click="handleAddPlan">
                <el-icon><Plus /></el-icon>新增
              </el-button>
      </template>
    </PageHeader>

    <el-row :gutter="16">
      <!-- 左侧：控制计划列表 -->
      <el-col :xs="24" :md="8" class="spc-plan-column">
        <el-card class="data-card">


          <el-input v-model="planKeyword" placeholder="搜索计划" clearable class="mb-md" @keyup.enter="fetchPlans" @clear="fetchPlans">
            <template #prefix><el-icon><Search /></el-icon></template>
          </el-input>

          <div v-loading="planLoading" class="plan-list">
            <div v-for="plan in plans" :key="plan.id"
              class="plan-item" :class="{ active: selectedPlan?.id === plan.id }"
              role="button" tabindex="0" :aria-pressed="selectedPlan?.id === plan.id"
              @keydown.enter.self.prevent="selectPlan(plan)"
              @keydown.space.self.prevent="selectPlan(plan)"
              @click="selectPlan(plan)">
              <div class="plan-name">{{ plan.planName }}</div>
              <div class="plan-meta">
                <span>{{ plan.characteristic }}</span>
                <el-tag size="small" :type="plan.isActive ? 'success' : 'info'">{{ plan.isActive ? '启用' : '停用' }}</el-tag>
              </div>
              <div class="plan-detail">
                {{ plan.productName || '-' }} | 数据点: {{ plan.dataCount || 0 }}
              </div>
            </div>
            <EmptyState v-if="!planLoading && plans.length === 0" description="暂无控制计划" :image-size="80" />
            <div v-if="planTotal > 0" class="plan-pagination">
              <span>已显示 {{ plans.length }} / {{ planTotal }} 个计划</span>
              <el-button v-if="plans.length < planTotal" link :loading="planLoading" @click="loadMorePlans">加载更多</el-button>
            </div>
          </div>
        </el-card>
      </el-col>

      <!-- 右侧：控制图 + CPK -->
      <el-col :xs="24" :md="16">
        <el-card v-if="selectedPlan" class="data-card">
          <template #header>
            <div class="card-header">
              <div>
                <span class="text-lg font-weight-600">{{ selectedPlan.planName }}</span>
                <span class="ml-sm text-muted text-md">{{ selectedPlan.characteristic }}</span>
              </div>
              <div>
                <el-button v-permission="'quality:spc:update'" type="success" size="small" :disabled="submitting || chartLoading || !!chartError || !selectedPlan.isActive" @click="openDataInput">
                  <el-icon><Edit /></el-icon>录入数据
                </el-button>
                <el-button size="small" @click="fetchChartData">
                  <el-icon><Refresh /></el-icon>刷新
                </el-button>
              </div>
            </div>
          </template>

          <div v-loading="chartLoading">
            <el-alert v-if="chartError" :title="chartError" type="error" :closable="false" show-icon class="mb-md" />
            <!-- CPK 指标卡片 -->
            <el-row :gutter="16" class="cpk-row" v-if="cpkData">
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value" :class="cpkClass(cpkData.cpk)">{{ cpkData.cpk ?? 'N/A' }}</div>
                  <div class="cpk-label">CPK</div>
                </div>
              </el-col>
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value">{{ cpkData.cp ?? 'N/A' }}</div>
                  <div class="cpk-label">CP</div>
                </div>
              </el-col>
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value">{{ cpkData.mean ?? 'N/A' }}</div>
                  <div class="cpk-label">均值 (X̄)</div>
                </div>
              </el-col>
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value">{{ cpkData.stddev ?? 'N/A' }}</div>
                  <div class="cpk-label">标准差 (σ)</div>
                </div>
              </el-col>
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value">{{ cpkData.n || 0 }}</div>
                  <div class="cpk-label">样本数</div>
                </div>
              </el-col>
              <el-col :xs="12" :sm="8" :lg="4">
                <div class="cpk-card">
                  <div class="cpk-value" :class="cpkClass(cpkData.cpk)">
                    {{ cpkLevel(cpkData.cpk) }}
                  </div>
                  <div class="cpk-label">能力评级</div>
                </div>
              </el-col>
            </el-row>

            <!-- X-bar 图 -->
            <div v-if="chartData?.xbarChart" class="chart-section">
              <h4>X̄ 均值控制图</h4>
              <div class="chart-info">
                UCL={{ chartData.xbarChart.ucl }} | CL={{ chartData.xbarChart.cl }} | LCL={{ chartData.xbarChart.lcl }}
              </div>
              <el-table class="journal-table" :data="chartData.xbarChart.data" border size="small" max-height="200">
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="subgroup" label="子组#" width="80" />
                <el-table-column prop="value" label="X̄ 值">
                  <template #default="scope">
                    <span
                      class="control-value"
                      :class="{ 'control-value--alarm': isXbarOutOfControl(scope.row.value) }"
                    >
                      {{ scope.row.value }}
                    </span>
                  </template>
                </el-table-column>
              </el-table>
            </div>

            <!-- R 图 -->
            <div v-if="chartData?.rChart" class="chart-section">
              <h4>R 极差控制图</h4>
              <div class="chart-info">
                UCL={{ chartData.rChart.ucl }} | CL={{ chartData.rChart.cl }} | LCL={{ chartData.rChart.lcl }}
              </div>
              <el-table class="journal-table" :data="chartData.rChart.data" border size="small" max-height="200">
                <el-table-column type="selection" width="45" fixed="left" />
                <el-table-column prop="subgroup" label="子组#" width="80" />
                <el-table-column prop="value" label="R 值">
                  <template #default="scope">
                    <span
                      class="control-value"
                      :class="{ 'control-value--alarm': isROutOfControl(scope.row.value) }"
                    >
                      {{ scope.row.value }}
                    </span>
                  </template>
                </el-table-column>
              </el-table>
            </div>

            <EmptyState v-if="!chartData && !chartLoading && !chartError" description="暂无数据，请先录入测量数据" />
          </div>
        </el-card>

        <el-card v-else class="data-card">
          <EmptyState description="请从左侧选择一个控制计划" />
        </el-card>
      </el-col>
    </el-row>

    <!-- 新增控制计划对话框 -->
    <AppDialog
      v-model="planDialogVisible"
      title="新增控制计划"
      mode="form"
      width="550px"
      :show-close="!submitting"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
    >
      <el-form ref="planFormRef" :model="planForm" :rules="planRules" :disabled="submitting" label-width="100px">
        <el-form-item label="计划名称" prop="planName">
          <el-input v-model="planForm.planName" placeholder="如: 外径尺寸控制" />
        </el-form-item>
        <el-form-item label="监控特性" prop="characteristic">
          <el-input v-model="planForm.characteristic" placeholder="如: 外径Φ" />
        </el-form-item>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="规格上限" prop="usl">
              <el-input-number v-model="planForm.usl" :precision="4" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="规格下限" prop="lsl">
              <el-input-number v-model="planForm.lsl" :precision="4" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="目标值">
              <el-input-number v-model="planForm.targetValue" :precision="4" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="子组大小" prop="subgroupSize">
              <el-input-number v-model="planForm.subgroupSize" :min="2" :max="10" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="产品名称">
          <el-input v-model="planForm.productName" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="planDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:spc:update'" type="primary" @click="handlePlanSubmit" :loading="submitting">确认</el-button>
      </template>
        </AppDialog>

    <!-- 数据录入对话框 -->
    <AppDialog
      v-model="showDataInput"
      title="录入SPC测量数据"
      mode="form"
      width="500px"
      :show-close="!submitting"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
    >
      <el-form :disabled="submitting" label-width="100px">
        <el-form-item label="子组号">
          <el-input-number v-model="dataForm.subgroupNo" :min="1" class="w-full" />
        </el-form-item>
        <el-form-item :label="`样本${i+1}`" v-for="(_, i) in dataForm.samples" :key="i">
          <el-input-number v-model="dataForm.samples[i].measuredValue" :precision="4" class="w-full" placeholder="实测值" />
        </el-form-item>
        <el-form-item>
          <el-button v-permission="'quality:spc:update'" type="primary" link :disabled="submitting || dataForm.samples.length >= selectedPlan?.subgroupSize" @click="addSample">+ 添加样本</el-button>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="submitting" @click="showDataInput = false">取消</el-button>
        <el-button v-permission="'quality:spc:update'" type="primary" @click="handleDataSubmit" :loading="submitting">提交</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { ref, reactive, onMounted } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { Plus, Search, Edit, Refresh } from '@element-plus/icons-vue';
import { qualityApi } from '@/api/quality';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { getApiErrorMessage } from '@/utils/errorHandler';
import { parsePaginatedData } from '@/utils/responseParser';

const planLoading = ref(false);
const chartLoading = ref(false);
const submitting = ref(false);
const plans = ref([]);
const selectedPlan = ref(null);
const planKeyword = ref('');
const planTotal = ref(0);
const planPage = ref(1);
const planPageSize = ref(20);
let loadedPlanKeyword = '';
const chartData = ref(null);
const cpkData = ref(null);
const chartError = ref('');
const pageRequests = usePageRequestScope({
  onResume: () => { void fetchPlans(); if (selectedPlan.value) void fetchChartData(); },
  onLeave: () => {
    planLoading.value = false;
    chartLoading.value = false;
    submitting.value = false;
    planDialogVisible.value = false;
    showDataInput.value = false;
  },
});

const planDialogVisible = ref(false);
const showDataInput = ref(false);
const planFormRef = ref(null);

const emptyPlan = () => ({ planName: '', characteristic: '', usl: null, lsl: null, targetValue: null, subgroupSize: 5, productName: '' });
const planForm = ref(emptyPlan());
const planRules = {
  planName: [{ required: true, whitespace: true, message: '请输入计划名称', trigger: 'blur' }],
  characteristic: [{ required: true, whitespace: true, message: '请输入监控特性', trigger: 'blur' }],
  subgroupSize: [{ validator: (_rule, value, done) => {
    const size = Number(value);
    done(Number.isInteger(size) && size >= 2 && size <= 10 ? undefined : new Error('子组大小必须为2到10的整数'));
  }, trigger: 'change' }],
};

const dataForm = reactive({
  subgroupNo: 1,
  samples: Array.from({ length: 5 }, () => ({ measuredValue: null }))
});

const cpkClass = (cpk) => {
  if (cpk == null) return 'text-muted'
  if (cpk >= 1.67) return 'text-success'
  if (cpk >= 1.33) return 'text-primary'
  if (cpk >= 1.0) return 'text-warning'
  return 'text-danger'
}

const cpkLevel = (cpk) => {
  if (cpk == null) return '-';
  if (cpk >= 1.67) return '优秀';
  if (cpk >= 1.33) return '良好';
  if (cpk >= 1.0) return '一般';
  return '不足';
};

const isXbarOutOfControl = (value) => {
  const limits = chartData.value?.xbarChart;
  return Boolean(limits && (value > limits.ucl || value < limits.lcl));
};

const isROutOfControl = (value) => {
  const limits = chartData.value?.rChart;
  return Boolean(limits && value > limits.ucl);
};

const fetchPlans = async ({ append = false } = {}) => {
  if (append && planLoading.value) return;
  const isCurrent = pageRequests.start('plan-list');
  if (!isCurrent()) return;
  const keyword = planKeyword.value.trim();
  const extend = append && keyword === loadedPlanKeyword;
  const page = extend ? planPage.value + 1 : 1;
  planLoading.value = true;
  try {
    const res = await qualityApi.getSpcPlans({ keyword, page, pageSize: planPageSize.value });
    if (!isCurrent()) return;
    const result = parsePaginatedData(res, { pageSize: planPageSize.value });
    plans.value = extend
      ? [...new Map([...plans.value, ...result.list].map(plan => [plan.id, plan])).values()]
      : result.list;
    planTotal.value = result.total;
    planPage.value = page;
    planPageSize.value = result.pageSize;
    loadedPlanKeyword = keyword;
  } catch (error) { if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '获取控制计划失败')); }
  finally { if (isCurrent()) planLoading.value = false; }
};
const loadMorePlans = () => plans.value.length < planTotal.value ? fetchPlans({ append: true }) : undefined;

const selectPlan = (plan) => {
  if (submitting.value) return;
  selectedPlan.value = plan;
  chartData.value = null;
  cpkData.value = null;
  chartError.value = '';
  showDataInput.value = false;
  dataForm.subgroupNo = 1;
  dataForm.samples = Array.from({ length: plan.subgroupSize || 5 }, () => ({ measuredValue: null }));
  return fetchChartData();
};

const fetchChartData = async () => {
  if (!selectedPlan.value) return;
  const isPageCurrent = pageRequests.start('chart');
  if (!isPageCurrent()) return;
  const planId = selectedPlan.value.id;
  const isCurrent = () => isPageCurrent() && selectedPlan.value?.id === planId;
  chartLoading.value = true;
  chartError.value = '';
  try {
    const res = await qualityApi.getSpcChart(planId);
    if (!isCurrent()) return;
    const d = res.data || res;
    chartData.value = d.chart;
    cpkData.value = d.cpk;
    if (d.plan?.id === planId) selectedPlan.value = { ...selectedPlan.value, ...d.plan };
    if (!showDataInput.value) {
      const subgroups = [d.chart?.xbarChart?.data || [], d.chart?.rChart?.data || []]
        .flat().map(row => Number(row.subgroup)).filter(value => Number.isSafeInteger(value) && value > 0);
      dataForm.subgroupNo = subgroups.reduce((maximum, value) => Math.max(maximum, value), 0) + 1;
    }
  } catch (error) {
    if (!isCurrent()) return;
    chartData.value = null;
    cpkData.value = null;
    chartError.value = getApiErrorMessage(error, '控制图加载失败，请重新查询');
  }
  finally { if (isCurrent()) chartLoading.value = false; }
};

const handleAddPlan = () => {
  if (submitting.value) return;
  planForm.value = emptyPlan();
  planDialogVisible.value = true;
};

const handlePlanSubmit = async () => {
  if (!planFormRef.value || submitting.value || !planDialogVisible.value) return;
  const isCurrent = pageRequests.start('plan-write');
  if (!isCurrent()) return;
  submitting.value = true;
  try {
    let valid;
    try { valid = await planFormRef.value.validate(); } catch { return; }
    if (!valid || !isCurrent() || !planDialogVisible.value) return;
    const payload = { ...planForm.value, planName: planForm.value.planName.trim(), characteristic: planForm.value.characteristic.trim() };
    await qualityApi.createSpcPlan(payload);
    if (!isCurrent()) return;
    ElMessage.success('控制计划创建成功');
    planDialogVisible.value = false;
    await fetchPlans();
  } catch (error) { if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '创建失败')); }
  finally { if (isCurrent()) submitting.value = false; }
};

const openDataInput = () => {
  if (!selectedPlan.value || submitting.value || chartLoading.value || chartError.value || !selectedPlan.value.isActive) return;
  showDataInput.value = true;
};
const addSample = () => {
  if (!submitting.value && dataForm.samples.length < Number(selectedPlan.value?.subgroupSize))
    dataForm.samples.push({ measuredValue: null });
};

const handleDataSubmit = async () => {
  if (submitting.value || chartLoading.value || chartError.value || !showDataInput.value) return;
  const plan = selectedPlan.value;
  if (!plan || !Number.isSafeInteger(Number(plan.id)) || Number(plan.id) <= 0) return;
  if (!plan.isActive) { ElMessage.warning('停用的控制计划不能录入数据'); return; }
  if (dataForm.samples.some(sample => sample.measuredValue == null || String(sample.measuredValue).trim() === '' || !Number.isFinite(Number(sample.measuredValue)))) {
    ElMessage.warning('每个样本都必须填写有效数字'); return;
  }
  if (dataForm.samples.length !== Number(plan.subgroupSize)) {
    ElMessage.warning(`样本数必须等于控制计划的子组大小（${plan.subgroupSize}个）`); return;
  }
  if (!Number.isSafeInteger(Number(dataForm.subgroupNo)) || Number(dataForm.subgroupNo) <= 0) {
    ElMessage.warning('子组号必须为正整数'); return;
  }
  const isCurrent = pageRequests.start('data-write');
  if (!isCurrent()) return;
  submitting.value = true;
  try {
    await qualityApi.addSpcDataPoints({
      planId: Number(plan.id),
      subgroupNo: Number(dataForm.subgroupNo),
      samples: dataForm.samples.map(sample => ({ measuredValue: Number(sample.measuredValue) })),
    });
    if (!isCurrent()) return;
    ElMessage.success('数据录入成功');
    showDataInput.value = false;
    await Promise.allSettled([fetchChartData(), fetchPlans()]);
  } catch (error) { if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '录入失败')); }
  finally { if (isCurrent()) submitting.value = false; }
};

onMounted(fetchPlans);
</script>

<style scoped>
.spc-container { padding: 20px; }
.card-header { display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; align-items: center; }
.spc-plan-column { margin-bottom: 16px; }
.plan-list { max-height: 600px; overflow-y: auto; }
.plan-pagination { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 0 0; color: var(--color-text-secondary); font-size: 12px; }
.plan-item { padding: 12px; border: 1px solid var(--color-border-lighter); border-radius: var(--radius-sm); margin-bottom: 8px; cursor: pointer; transition: background-color var(--transition-base), border-color var(--transition-base), color var(--transition-base), box-shadow var(--transition-base), opacity var(--transition-base), transform var(--transition-base); }
.plan-item:hover { border-color: var(--color-primary); background: var(--color-bg-hover); }
.plan-item.active { border-color: var(--color-primary); background: var(--theme-status-success-bg); }
.plan-name { font-weight: 600; font-size: 14px; margin-bottom: 4px; }
.plan-meta { display: flex; justify-content: space-between; align-items: center; font-size: 12px; color: var(--color-text-regular); }
.plan-detail { font-size: 12px; color: var(--color-text-secondary); margin-top: 4px; }
.cpk-row { margin-bottom: 20px; }
.cpk-card { text-align: center; padding: 12px 8px; background: var(--color-bg-hover); border-radius: var(--radius-sm); }
.cpk-value { font-size: 22px; font-weight: 700; }
.cpk-label { font-size: 12px; color: var(--color-text-secondary); margin-top: 4px; }
.chart-section { margin-top: 20px; }
.chart-section h4 { margin-bottom: 8px; color: var(--color-text-primary); }
.chart-info { font-size: 12px; color: var(--color-text-secondary); margin-bottom: 8px; }
.control-value { color: var(--color-text-primary); font-weight: 400; }
.control-value--alarm { color: var(--color-danger); font-weight: 700; }
</style>
