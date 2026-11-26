<template>
  <div class="module-page salary-container">
    <PageHeader title="薪酬核算中心" subtitle="按月核算、确认与导出薪资">
      <template #actions>
        <el-button
          type="warning"
          v-permission="'hr:salary:update'"
          @click="handleCalculate"
          :loading="calcLoading"
          :disabled="loading || salaryBusy"
        >
          <el-icon><Refresh /></el-icon>一键自动核算
        </el-button>
        <el-button
          type="primary"
          v-permission="'finance:salary:approve'"
          @click="handleBatchConfirm"
          :loading="confirmLoading"
          :disabled="loading || salaryBusy || !tableData.some(row => row.status === 'draft')"
        >
          <el-icon><Check /></el-icon>全部确认
        </el-button>
        <el-button
          type="success"
          v-permission="'hr:salary:view'"
          @click="handleExport"
          :loading="exportLoading"
          :disabled="loading || salaryBusy || !tableData.length"
        >
          <el-icon><Download /></el-icon>导出Excel
        </el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard :model="searchForm" :loading="loading" @search="handleSearch" @reset="handleReset">
      <template #basic>
        <el-form-item label="计薪月份">
          <el-date-picker
            v-model="searchForm.period"
            type="month"
            value-format="YYYY-MM"
            placeholder="选择计薪月份"
            :clearable="false"
            :disabled="salaryBusy"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card journal-card" shadow="never">
      <template #header>
        <div class="card-header">
          <span>{{ queryPeriod }} 月工资明细</span>
        </div>
      </template>

      <!-- 主要工资明细表 -->
      <BusinessTable title="薪酬核算中心" :loading="loading" :batch-actions="batchActions" :batch-loading="salaryBusy" :batch-refresh="fetchData"
        :data="tableData"
        border
        v-loading="loading"
        class="w-full"
        height="calc(100vh - 250px)"
      >
        <el-table-column type="index" label="序号" width="60" fixed />
        <el-table-column prop="employeeNo" label="工号" width="100" fixed show-overflow-tooltip />
        <el-table-column prop="employeeName" label="姓名" width="100" fixed />

        <!-- 左侧: 薪酬明细 -->
        <el-table-column label="薪酬计算明细">
          <el-table-column prop="baseSalary" label="基本工资" width="100" />
          <el-table-column prop="dailyWage" label="日工资" width="80" :formatter="fmt" />
          <el-table-column prop="overtimePay" label="加班费" width="90" />
          <el-table-column prop="positionAllowance" label="职位/外补" width="90" />
          <el-table-column prop="housingAllowance" label="房补/交补" width="90" />
          <el-table-column prop="mealAllowance" label="餐补" width="90" />
          <el-table-column prop="fullAttendanceBonus" label="满勤奖" width="80" />
          <el-table-column prop="leaveDeduction" label="缺勤扣款" width="90" />
          <el-table-column prop="grossSalary" label="应发项" width="100" class-name="gross-col" />
          <el-table-column prop="pension" label="扣社保" width="90" />
          <el-table-column prop="housingFund" label="扣公积金" width="90" />
          <el-table-column
            prop="netSalary"
            label="纯实发"
            width="110"
            class-name="net-col"
            fixed="right"
          />
        </el-table-column>

        <el-table-column prop="calculatedByName" label="核算人" width="110" />
        <el-table-column prop="approvedByName" label="财务审核人" width="110" />
        <el-table-column prop="approvedAt" label="审核时间" width="160" />

        <!-- 操作 -->
        <template #actions="{ row }">
            <el-tag v-if="row.status === 'paid'" type="info">已发放</el-tag>
            <el-tag v-else-if="row.status === 'approved'" type="success">已确认</el-tag>
            <el-button
              v-else-if="row.status === 'draft'"
              size="small"
              type="primary"
              v-permission="'finance:salary:approve'"
              :loading="confirmingId === row.id"
              :disabled="loading || salaryBusy"
              @click="handleConfirm(row)"
              >确认</el-button
            >
          </template>
      </BusinessTable>
    </el-card>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, reactive, computed, onMounted, onActivated } from 'vue';
import { hrApi } from '@/api/hr';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Refresh, Download, Check } from '@element-plus/icons-vue';
import dayjs from 'dayjs';
import { parseResponseData } from '@/utils/responseParser';

const queryPeriod = ref(dayjs().format('YYYY-MM'));
const searchForm = reactive({ period: queryPeriod.value });
const tableData = ref([]);
const loading = ref(false);
const calcLoading = ref(false);
const confirmLoading = ref(false);
const exportLoading = ref(false);
const confirmingId = ref(null);
const salaryBusy = computed(() => calcLoading.value || confirmLoading.value || confirmingId.value !== null || exportLoading.value);
let requestVersion = 0;

const fetchData = async () => {
  if (!queryPeriod.value) return;
  const version = ++requestVersion;
  const period = queryPeriod.value;
  try {
    loading.value = true;
    const res = await hrApi.getSalaryRecords(period);
    if (version !== requestVersion || period !== queryPeriod.value) return;
    const rows = parseResponseData(res, []);
    if (!Array.isArray(rows)) throw new Error('薪资数据不完整，请重新查询');
    tableData.value = rows;
  } catch (error) {
    if (version !== requestVersion) return;
    tableData.value = [];
    ElMessage.error(getApiErrorMessage(error, '获取薪资数据失败'));
  } finally {
    if (version === requestVersion) loading.value = false;
  }
};

const handleSearch = () => {
  if (!searchForm.period || salaryBusy.value) return;
  queryPeriod.value = searchForm.period;
  tableData.value = [];
  return fetchData();
};

const handleReset = () => {
  searchForm.period = dayjs().format('YYYY-MM');
  return handleSearch();
};

const handleCalculate = async () => {
  if (loading.value || salaryBusy.value) return;
  const period = queryPeriod.value;
  calcLoading.value = true;
  try {
    await ElMessageBox.confirm(
      `确定要核算 ${period} 月份工资吗？(将覆盖该月所有草稿状态薪资单，已确认的不受影响)`,
      '提示',
      { type: 'warning' }
    );

    const res = await hrApi.calculateSalary(period);
    ElMessage.success(res._message || res.data?.message || '核算成功');
    await fetchData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(getApiErrorMessage(error, '核算失败'));
    }
  } finally {
    calcLoading.value = false;
  }
};

const handleConfirm = async (row) => {
  if (!row?.id || row.status !== 'draft' || loading.value || salaryBusy.value) return;
  confirmingId.value = row.id;
  try {
    await hrApi.confirmSalary(row.id);
    ElMessage.success('账单已确认');
    row.status = 'approved';
    await fetchData();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '确认失败'));
  } finally {
    confirmingId.value = null;
  }
};

// 批量确认当月所有草稿工资单
const handleBatchConfirm = async () => {
  if (loading.value || salaryBusy.value) return;
  const draftCount = tableData.value.filter((r) => r.status === 'draft').length;
  if (draftCount === 0) return ElMessage.info('当前月份没有待确认的工资单');
  const period = queryPeriod.value;
  confirmLoading.value = true;
  try {
    await ElMessageBox.confirm(
      `确定要批量确认 ${period} 月的 ${draftCount} 条草稿工资单吗？确认后不可重新核算。`,
      '批量确认',
      { type: 'warning' }
    );
    const res = await hrApi.batchConfirmSalary(period);
    tableData.value.forEach(row => { if (row.status === 'draft') row.status = 'approved'; });
    ElMessage.success(res._message || res.data?.message || '批量确认成功');
    await fetchData();
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      await fetchData();
      ElMessage.error(`批量确认未全部完成：${getApiErrorMessage(error, '请核对工资单状态')}。请核对已确认项目后重试。`);
    }
  } finally {
    confirmLoading.value = false;
  }
};

// 导出薪酬 Excel
const handleExport = async () => {
  if (loading.value || salaryBusy.value) return;
  const period = queryPeriod.value;
  try {
    if (tableData.value.length === 0) return ElMessage.warning('当前无数据可导出');
    exportLoading.value = true;
    const res = await hrApi.exportSalary(period);
    // 创建下载链接
    const blob = new Blob([res.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `薪酬表_${period}.xlsx`;
    a.click();
    URL.revokeObjectURL(url);
    ElMessage.success('导出成功');
  } catch {
    ElMessage.error('导出失败');
  } finally {
    exportLoading.value = false;
  }
};

const fmt = (row, column, cellValue) => {
  return Number(cellValue).toFixed(2);
};

onMounted(() => {
  fetchData();
});
let activatedOnce = false;
onActivated(() => {
  if (activatedOnce && !salaryBusy.value) fetchData();
  activatedOnce = true;
});
const batchActions = [
  { key: 'confirm', label: '确认', permission: 'finance:salary:approve', canRun: row => row.status === 'draft', execute: row => hrApi.confirmSalary(row.id) }
]
</script>

<style scoped>
.gross-col {
  background-color: var(--ds-yellow-bg) !important;
  font-weight: bold;
}
.net-col {
  background-color: var(--ds-green-bg) !important;
  font-weight: bold;
  color: var(--color-success);
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
</style>
