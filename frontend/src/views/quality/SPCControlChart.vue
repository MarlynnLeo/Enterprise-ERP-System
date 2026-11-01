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


          <el-input v-model="planKeyword" placeholder="搜索计划" clearable class="mb-md" @keyup.enter="fetchPlans">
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
                <el-button v-permission="'quality:spc:update'" type="success" size="small" @click="showDataInput = true">
                  <el-icon><Edit /></el-icon>录入数据
                </el-button>
                <el-button size="small" @click="fetchChartData">
                  <el-icon><Refresh /></el-icon>刷新
                </el-button>
              </div>
            </div>
          </template>

          <div v-loading="chartLoading">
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

            <EmptyState v-if="!chartData && !chartLoading" description="暂无数据，请先录入测量数据" />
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
    >
      <el-form ref="planFormRef" :model="planForm" :rules="planRules" label-width="100px">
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
            <el-form-item label="子组大小">
              <el-input-number v-model="planForm.subgroupSize" :min="2" :max="10" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="产品名称">
          <el-input v-model="planForm.productName" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="planDialogVisible = false">取消</el-button>
        <el-button v-permission="'quality:spc:update'" type="primary" @click="handlePlanSubmit" :loading="submitting">确认</el-button>
      </template>
        </AppDialog>

    <!-- 数据录入对话框 -->
    <AppDialog
      v-model="showDataInput"
      title="录入SPC测量数据"
      mode="form"
      width="500px"
    >
      <el-form label-width="100px">
        <el-form-item label="子组号">
          <el-input-number v-model="dataForm.subgroupNo" :min="1" class="w-full" />
        </el-form-item>
        <el-form-item :label="`样本${i+1}`" v-for="(_, i) in dataForm.samples" :key="i">
          <el-input-number v-model="dataForm.samples[i].measuredValue" :precision="4" class="w-full" placeholder="实测值" />
        </el-form-item>
        <el-form-item>
          <el-button v-permission="'quality:spc:update'" type="primary" link @click="addSample">+ 添加样本</el-button>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showDataInput = false">取消</el-button>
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

const planLoading = ref(false);
const chartLoading = ref(false);
const submitting = ref(false);
const plans = ref([]);
const selectedPlan = ref(null);
const planKeyword = ref('');
const chartData = ref(null);
const cpkData = ref(null);

const planDialogVisible = ref(false);
const showDataInput = ref(false);
const planFormRef = ref(null);

const planForm = ref({ plan_name: '', characteristic: '', usl: null, lsl: null, target_value: null, subgroup_size: 5, product_name: '' });
const planRules = {
  plan_name: [{ required: true, message: '请输入计划名称', trigger: 'blur' }],
  characteristic: [{ required: true, message: '请输入监控特性', trigger: 'blur' }]
};

const dataForm = reactive({
  subgroupNo: 1,
  samples: Array.from({ length: 5 }, () => ({ measured_value: null }))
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

const fetchPlans = async () => {
  planLoading.value = true;
  try {
    const res = await qualityApi.getSpcPlans({ keyword: planKeyword.value });
    plans.value = (res.data || res)?.list || [];
  } catch { ElMessage.error('获取控制计划失败'); }
  finally { planLoading.value = false; }
};

const selectPlan = (plan) => {
  selectedPlan.value = plan;
  dataForm.subgroupNo = (plan.dataCount || 0) + 1;
  dataForm.samples = Array.from({ length: plan.subgroupSize || 5 }, () => ({ measured_value: null }));
  fetchChartData();
};

const fetchChartData = async () => {
  if (!selectedPlan.value) return;
  chartLoading.value = true;
  try {
    const res = await qualityApi.getSpcChart(selectedPlan.value.id);
    const d = res.data || res;
    chartData.value = d.chart;
    cpkData.value = d.cpk;
  } catch { chartData.value = null; cpkData.value = null; }
  finally { chartLoading.value = false; }
};

const handleAddPlan = () => {
  planForm.value = { plan_name: '', characteristic: '', usl: null, lsl: null, target_value: null, subgroup_size: 5, product_name: '' };
  planDialogVisible.value = true;
};

const handlePlanSubmit = () => {
  planFormRef.value?.validate(async (valid) => {
    if (!valid) return;
    submitting.value = true;
    try {
      await qualityApi.createSpcPlan(planForm.value);
      ElMessage.success('控制计划创建成功');
      planDialogVisible.value = false;
      fetchPlans();
    } catch { ElMessage.error('创建失败'); }
    finally { submitting.value = false; }
  });
};

const addSample = () => { dataForm.samples.push({ measured_value: null }); };

const handleDataSubmit = async () => {
  const validSamples = dataForm.samples.filter(s => s.measuredValue != null);
  if (validSamples.length === 0) { ElMessage.warning('请至少输入一个测量值'); return; }
  submitting.value = true;
  try {
    await qualityApi.addSpcDataPoints({
      plan_id: selectedPlan.value.id,
      subgroupNo: dataForm.subgroupNo,
      samples: validSamples
    });
    ElMessage.success('数据录入成功');
    showDataInput.value = false;
    fetchChartData();
    fetchPlans();
  } catch { ElMessage.error('录入失败'); }
  finally { submitting.value = false; }
};

onMounted(fetchPlans);
</script>

<style scoped>
.spc-container { padding: 20px; }
.card-header { display: flex; flex-wrap: wrap; gap: 12px; justify-content: space-between; align-items: center; }
.spc-plan-column { margin-bottom: 16px; }
.plan-list { max-height: 600px; overflow-y: auto; }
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
