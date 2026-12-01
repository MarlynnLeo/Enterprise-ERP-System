<template>
  <div class="module-page budget-edit-container">
    <PageHeader :title="isEdit ? '编辑预算' : '新增预算'" subtitle="预算方案基本信息与科目明细">
      <template #actions>
        <el-button :disabled="saving" @click="handleCancel">{{ saved ? '返回' : '取消' }}</el-button>
        <el-button
          v-permission="isEdit ? 'finance:budgets:update' : 'finance:budgets:create'"
          type="primary"
          @click="handleSave"
          :loading="saving"
          :disabled="!formReady || saved"
        >保存</el-button>
      </template>
    </PageHeader>

    <el-card class="data-card" shadow="never">
      <template #header>
        <div class="card-header">
          <span>预算表单</span>
        </div>
      </template>

      <el-alert v-if="loadError" :title="loadError" type="error" :closable="false" />
      <el-alert v-if="saved" title="预算已保存" type="success" :closable="false" />
      <el-button v-if="saved" @click="router.push('/finance/budget/list')">查看已保存预算</el-button>
      <el-button v-if="loadError" @click="initializeForm">重新加载</el-button>
      <el-form :disabled="!formReady || saving || saved" :model="formData" :rules="rules" ref="formRef" label-width="120px">
        <el-row :gutter="20">
          <el-col :xs="24" :sm="12">
            <el-form-item label="预算名称" prop="budgetName">
              <el-input v-model="formData.budgetName" placeholder="请输入预算名称" />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="预算年度" prop="budgetYear">
              <el-date-picker
                v-model="formData.budgetYear"
                type="year"
                placeholder="选择年度"
                value-format="YYYY"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :xs="24" :sm="12">
            <el-form-item label="预算类型" prop="budgetType">
              <el-select v-model="formData.budgetType" placeholder="请选择" class="w-full">
                <el-option v-for="item in dictStore.getOptions('budget_type')" :key="item.value" :label="item.label" :value="item.value" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="部门" prop="departmentId">
              <el-select v-model="formData.departmentId" placeholder="请选择部门" clearable class="w-full">
                <el-option
                  v-for="dept in departments"
                  :key="dept.id"
                  :label="dept.name"
                  :value="dept.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-row :gutter="20">
          <el-col :xs="24" :sm="12">
            <el-form-item label="开始日期" prop="startDate">
              <el-date-picker
                v-model="formData.startDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :xs="24" :sm="12">
            <el-form-item label="结束日期" prop="endDate">
              <el-date-picker
                v-model="formData.endDate"
                type="date"
                placeholder="选择日期"
                value-format="YYYY-MM-DD"
                class="w-full"
              />
            </el-form-item>
          </el-col>
        </el-row>

        <el-form-item label="预算说明">
          <el-input
            v-model="formData.description"
            type="textarea"
            :rows="3"
            placeholder="请输入预算说明"
          />
        </el-form-item>

        <el-divider content-position="center">预算明细</el-divider>

        <el-button v-permission="isEdit ? 'finance:budgets:update' : 'finance:budgets:create'" type="primary" @click="handleAddDetail" style="margin-bottom: 10px">添加明细</el-button>

        <el-table :data="formData.details" border class="journal-table w-full">
          <el-table-column label="会计科目" width="200">
            <template #default="{ row }">
              <el-select v-model="row.accountId" placeholder="请选择" filterable>
                <el-option
                  v-for="account in accounts"
                  :key="account.id"
                  :label="`${account.accountCode} - ${account.accountName}`"
                  :value="account.id"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="部门" width="150">
            <template #default="{ row }">
              <el-select  v-model="row.departmentId" placeholder="请选择" clearable>
                <el-option
                  v-for="dept in departments"
                  :key="dept.id"
                  :label="dept.name"
                  :value="dept.id"
                />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="预算金额" width="150">
            <template #default="{ row }">
              <el-input-number
                v-model="row.budgetAmount"
                :precision="2"
                :min="0"
                controls-position="right"
                class="w-full"
              />
            </template>
          </el-table-column>
          <el-table-column label="预警阈值(%)" width="120">
            <template #default="{ row }">
              <el-input-number
                v-model="row.warningThreshold"
                :precision="2"
                :min="0"
                :max="100"
                controls-position="right"
                class="w-full"
              />
            </template>
          </el-table-column>
          <el-table-column label="说明" min-width="200">
            <template #default="{ row }">
              <el-input v-model="row.description" placeholder="请输入说明" />
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="80" fixed="right" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="{ $index }">
              <el-button v-permission="isEdit ? 'finance:budgets:update' : 'finance:budgets:create'" type="danger" size="small" @click="handleDeleteDetail($index)">删除</el-button>
            </template>
          </el-table-column>
        </el-table>

        <div style="margin-top: 20px; text-align: right">
          <span style="font-size: 16px; font-weight: bold">
            预算总额: {{ formatAmount(totalAmount) }}
          </span>
        </div>
      </el-form>
    </el-card>
  </div>
</template>

<script setup>
import { useDictionaryStore } from '@/stores/dictionary'
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index';
import { useRouter, useRoute } from 'vue-router';
import { financeApi } from '@/api/finance';
import { formatAmount } from '@/utils/format'
import { loadDepartmentOptions } from '@/utils/optionLoaders';
import { getApiErrorMessage } from '@/utils/errorHandler'

const dictStore = useDictionaryStore()

const router = useRouter();
const route = useRoute();

const isEdit = computed(() => !!route.params.id);
const formRef = ref(null);
const saving = ref(false);
const saved = ref(false);
const loadedIdentity = ref(null);
const loadError = ref('');
const budgetIdentity = computed(() => ['budget-create', 'budget-edit'].includes(route.name)
  ? (route.params.id ? String(route.params.id) : 'new') : null);
const formReady = computed(() => budgetIdentity.value !== null && loadedIdentity.value === budgetIdentity.value);
let loadVersion = 0;

// 表单数据
const formData = reactive({
  budgetName: '',
  budgetYear: new Date().getFullYear().toString(),
  budgetType: '年度预算',
  departmentId: null,
  startDate: '',
  endDate: '',
  totalAmount: 0,
  status: '草稿',
  description: '',
  details: []
});

// 验证规则
const rules = {
  budgetName: [{ required: true, message: '请输入预算名称', trigger: 'blur' }],
  budgetYear: [{ required: true, message: '请选择预算年度', trigger: 'change' }],
  budgetType: [{ required: true, message: '请选择预算类型', trigger: 'change' }],
  startDate: [{ required: true, message: '请选择开始日期', trigger: 'change' }],
  endDate: [{ required: true, message: '请选择结束日期', trigger: 'change' }]
};

// 部门列表
const departments = ref([]);

// 会计科目列表
const accounts = ref([]);

// 计算总金额
const totalAmount = computed(() => {
  const sumCents = formData.details.reduce(
    (sum, item) => sum + Math.round((parseFloat(item.budgetAmount) || 0) * 100),
    0
  );
  return sumCents / 100;
});

// 获取部门列表
const fetchDepartments = async () => {
  try {
    departments.value = await loadDepartmentOptions();
  } catch (error) {
    console.error('获取部门列表失败:', error);
  }
};

// 获取会计科目列表
const fetchAccounts = async () => {
  try {
    const response = await financeApi.accounts.getList();
    accounts.value = response.data?.accounts || response.data || [];
  } catch (error) {
    console.error('获取会计科目列表失败:', error);
  }
};

// 添加明细
const handleAddDetail = () => {
  if (saving.value || saved.value) return;
  formData.details.push({
    accountId: null,
    departmentId: null,
    budgetAmount: 0,
    warningThreshold: 80.00,
    description: ''
  });
};

// 删除明细
const handleDeleteDetail = (index) => {
  if (saving.value || saved.value) return;
  formData.details.splice(index, 1);
};

// 保存
const handleSave = async () => {
  if (saving.value || saved.value || !formReady.value) return;
  const identity = loadedIdentity.value;
  const version = loadVersion;
  saving.value = true;
  try {
    if (!(await formRef.value.validate().catch(() => false))) return;
    if (!formReady.value || version !== loadVersion || identity !== budgetIdentity.value) return;

    if (formData.startDate > formData.endDate) {
      ElMessage.warning('预算开始日期不能晚于结束日期');
      return;
    }

    if (formData.details.length === 0) {
      ElMessage.warning('请至少添加一条预算明细');
      return;
    }

    // 验证明细
    const detailKeys = new Set();
    for (let i = 0; i < formData.details.length; i++) {
      const detail = formData.details[i];
      if (!detail.accountId) {
        ElMessage.warning(`第 ${i + 1} 行明细未选择会计科目`);
        return;
      }
      if (!Number.isFinite(Number(detail.budgetAmount)) || Number(detail.budgetAmount) <= 0) {
        ElMessage.warning(`第 ${i + 1} 行明细预算金额必须大于0`);
        return;
      }
      if (detail.warningThreshold != null && (detail.warningThreshold === '' || !Number.isFinite(Number(detail.warningThreshold)) || Number(detail.warningThreshold) < 0 || Number(detail.warningThreshold) > 100)) {
        ElMessage.warning(`第 ${i + 1} 行明细预警阈值必须在0到100之间`);
        return;
      }
      const key = `${detail.accountId}:${detail.departmentId || 'all'}`;
      if (detailKeys.has(key)) {
        ElMessage.warning(`第 ${i + 1} 行明细与前面行的科目和部门重复`);
        return;
      }
      detailKeys.add(key);
    }

    // 更新总金额
    formData.totalAmount = totalAmount.value;

    const requestData = {
      budget: {
        budgetName: formData.budgetName,
        budgetYear: parseInt(formData.budgetYear),
        budgetType: formData.budgetType,
        departmentId: formData.departmentId,
        startDate: formData.startDate,
        endDate: formData.endDate,
        totalAmount: formData.totalAmount,
        description: formData.description
      },
      details: formData.details.map(detail => ({ ...detail }))
    };

    let response;
    if (identity !== 'new') {
      response = await financeApi.budgets.update(identity, requestData);
    } else {
      response = await financeApi.budgets.create(requestData);
    }

    if (response && version === loadVersion && identity === budgetIdentity.value) {
      saved.value = true;
      ElMessage.success(identity !== 'new' ? '更新成功' : '创建成功');
      try { await router.push('/finance/budget/list'); }
      catch { ElMessage.warning('预算已保存，页面跳转失败，请点击查看已保存预算'); }
    }
  } catch (error) {
    if (version === loadVersion && error.name !== 'ValidationError') {
      console.error('保存失败:', error);
      ElMessage.error(getApiErrorMessage(error, '保存失败'));
    }
  } finally {
    saving.value = false;
  }
};

// 取消
const handleCancel = () => {
  if (saving.value) return;
  router.back();
};

// 格式化金额 - 已统一使用 @/utils/format 导入

const initializeForm = async () => {
  const identity = budgetIdentity.value;
  const version = ++loadVersion;
  saved.value = false;
  loadedIdentity.value = null;
  loadError.value = '';
  if (identity === null) return;
  Object.assign(formData, {
    budgetName: '', budgetYear: String(new Date().getFullYear()), budgetType: '年度预算',
    departmentId: null, startDate: '', endDate: '', totalAmount: 0,
    status: '草稿', description: '', details: [],
  });
  try {
    if (identity !== 'new') {
      const response = await financeApi.budgets.getDetail(identity);
      if (version !== loadVersion || identity !== budgetIdentity.value) return;
      const budget = response.data;
      if (!budget || String(budget.id) !== identity) throw new Error('预算详情与当前单据不一致');
      Object.assign(formData, {
        budgetName: budget.budgetName, budgetYear: budget.budgetYear?.toString(),
        budgetType: budget.budgetType, departmentId: budget.departmentId,
        startDate: budget.startDate, endDate: budget.endDate,
        totalAmount: budget.totalAmount, status: budget.status,
        description: budget.description, details: budget.details || [],
      });
    }
    if (version !== loadVersion || identity !== budgetIdentity.value) return;
    loadedIdentity.value = identity;
    await nextTick();
    if (version === loadVersion) formRef.value?.clearValidate();
  } catch (error) {
    if (version === loadVersion) loadError.value = getApiErrorMessage(error, '获取预算详情失败，请重新加载');
  }
};
watch(budgetIdentity, initializeForm, { immediate: true, flush: 'sync' });
onMounted(async () => { await Promise.allSettled([fetchDepartments(), fetchAccounts()]); });
onBeforeUnmount(() => { loadVersion++; });
</script>

<style scoped>
.budget-edit-container {
  padding: 20px;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
