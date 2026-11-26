<!--
/**
 * Customers.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page base-data-list-page">
    <PageHeader :title="$t('page.baseData.customers.title')" subtitle="管理客户基础信息">
      <template #actions>
<el-button v-if="canCreate" type="primary" :icon="Plus" @click="handleAdd">{{ $t('page.baseData.customers.add') }}</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item :label="$t('page.baseData.customers.customerName')">
          <el-input  v-model="searchForm.name" :placeholder="$t('page.baseData.customers.customerNamePlaceholder')" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item :label="$t('page.baseData.customers.customerCode')">
          <el-input  v-model="searchForm.code" :placeholder="$t('page.baseData.customers.customerCodePlaceholder')" clearable ></el-input>
        </el-form-item>
        <el-form-item label="客户类型">
          <el-select v-model="searchForm.customer_type" placeholder="全部类型" clearable>
            <el-option value="direct" label="直销客户"></el-option>
            <el-option value="distributor" label="经销商"></el-option>
            <el-option value="retail" label="零售客户"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item :label="$t('common.status')">
          <el-select  v-model="searchForm.status" :placeholder="$t('page.baseData.materials.statusPlaceholder')" clearable>
            <el-option :value="1" :label="$t('page.baseData.materials.enabled')"></el-option>
            <el-option :value="0" :label="$t('page.baseData.materials.disabled')"></el-option>
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
          <el-button v-if="canExport" type="success" @click="handleExport">
            <el-icon><Download /></el-icon> {{ $t('common.export') }}
          </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.total : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.customers.totalCustomers') }}（{{ $t('common.allDataScope') }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.active : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.customers.activeCustomers') }}（{{ $t('common.allDataScope') }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.inactive : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.customers.inactiveCustomers') }}（{{ $t('common.allDataScope') }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.totalCredit : '—' }} {{ $t('common.currency') }}</div>
        <div class="stat-label">{{ $t('page.baseData.customers.creditLimit') }}（{{ $t('common.allDataScope') }}）</div>
      </el-card>
    </div>

    <!-- 表格区域 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="detailTableRef" :title="$t('page.baseData.customers.title')" :loading="loading" :batch-actions="batchActions" :batch-loading="detailActionLoading" :batch-refresh="refreshCustomers"
        v-loading="loading"
        :data="tableData"
        border
        class="table-row-click w-full"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <template #empty>
          <EmptyState description="暂无客户数据" />
        </template>
        <el-table-column prop="code" :label="$t('page.baseData.customers.customerCode')" width="100">
          <template #default="scope">
            <span>{{ scope.row.code || '-' }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="name" :label="$t('page.baseData.customers.customerName')" min-width="250">
          <template #default="scope">
            <el-tooltip :content="scope.row.name" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.name }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="customerType" label="类型" width="110">
          <template #default="scope">
            <el-tag :type="scope.row.customerType === 'distributor' ? 'warning' : (scope.row.customerType === 'retail' ? 'success' : 'info')">
              {{ scope.row.customerType === 'distributor' ? '经销商' : (scope.row.customerType === 'retail' ? '零售客户' : '直销客户') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="contactPerson" :label="$t('page.baseData.customers.contact')" width="90"></el-table-column>
        <el-table-column prop="contactPhone" :label="$t('page.baseData.customers.phone')" width="120">
          <template #default="scope">
            {{ scope.row.contactPhone || scope.row.phone || '—' }}
          </template>
        </el-table-column>
        <el-table-column prop="paymentTermDays" label="账期(天)" width="90">
          <template #default="scope">
            {{ scope.row.paymentTermDays != null ? scope.row.paymentTermDays : '—' }}
          </template>
        </el-table-column>
        <el-table-column prop="email" :label="$t('user.email')" min-width="160">
          <template #default="scope">
            <el-tooltip :content="scope.row.email" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.email }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="status" :label="$t('common.status')" width="80">
          <template #default="scope">
            <el-tag :type="scope.row.status === 1 ? 'success' : 'danger'">
              {{ scope.row.status === 1 ? $t('page.baseData.materials.enabled') : $t('page.baseData.materials.disabled') }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="creditLimit" :label="$t('page.baseData.customers.creditLimit')" width="90"></el-table-column>
        <el-table-column prop="address" :label="$t('page.baseData.customers.address')" min-width="200">
          <template #default="scope">
            <el-tooltip :content="scope.row.address" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.address }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="150">
          <template #default="scope">
            <el-tooltip :content="scope.row.remark" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.remark }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <template #actions="scope">
            <el-popconfirm
              v-if="canUpdate"
              :title="scope.row.status === 1 ? '确定要禁用该客户吗？' : '确定要启用该客户吗？'"
              @confirm="handleToggleStatus(scope.row)"
              :confirm-button-type="scope.row.status === 1 ? 'warning' : 'success'"
            >
              <template #reference>
                <el-button
                  size="small"
                  :type="scope.row.status === 1 ? 'warning' : 'success'">
                  <el-icon><Switch /></el-icon> {{ scope.row.status === 1 ? '禁用' : '启用' }}
                </el-button>
              </template>
            </el-popconfirm>

            <template v-if="scope.row.status !== 1">
              <el-button
                v-if="canUpdate"
                size="small"
                type="primary"
                @click="handleEdit(scope.row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm
                v-if="canDelete"
                title="确定要删除该客户吗？此操作无法恢复。"
                @confirm="handleDelete(scope.row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button size="small" type="danger">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
            </template>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next, jumper"
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :total="Math.max(parseInt(total) || 0, 0)"
          :page-sizes="PAGE_SIZE_OPTIONS"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <CustomerFormDialog
      v-model="dialogVisible"
      :editData="currentEditData"
      :title="dialogTitle"
      :readonly="dialogReadonly"
      :detail-navigation="dialogReadonly ? customerViewNavigation : null"
      :detail-source="dialogReadonly ? detailTableRef : null"
      :detail-loading="loading || detailActionLoading"
      @success="refreshCustomers"
    />
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { parsePaginatedData, parseResponseData } from '@/utils/responseParser'
import { normalizeCustomerStatus } from '@/utils/customerStatus'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import CustomerFormDialog from './components/CustomerFormDialog.vue';

import { ref, reactive, onMounted, computed } from 'vue';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { ElMessage } from 'element-plus/es/components/message/index'
import { baseDataApi } from '@/api/baseData';
import { Plus, Edit, Delete, Download, Switch } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { getApiErrorMessage } from '@/utils/errorHandler'
import { canMaintainMaterialPrices } from '@/utils/priceVisibility';
// 权限store
const authStore = useAuthStore();
const canCreate = computed(() => authStore.hasPermission('basedata:customers:create'));
const canUpdate = computed(() => authStore.hasPermission('basedata:customers:update'));
const canDelete = computed(() => authStore.hasPermission('basedata:customers:delete'));
const canExport = computed(() =>
  authStore.hasPermission('basedata:customers:export') &&
  canMaintainMaterialPrices((code) => authStore.hasPermission(code))
);

// 权限计算属性

// 数据加载状态
const loading = ref(false);
const detailTableRef = ref(null);
const detailActionLoading = ref(false);

// 表格数据
const tableData = ref([]);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(10));
const {
  previousItem: previousViewCustomer,
  nextItem: nextViewCustomer,
  hasPrevious: hasPreviousViewCustomer,
  hasNext: hasNextViewCustomer,
  setCurrentItem: setCurrentViewCustomer
} = useListDetailNavigation(tableData);

// 统计数据
const statsAvailable = ref(false);
const pageRequests = usePageRequestScope({ onResume: () => Promise.allSettled([fetchStats(), fetchData()]) });
const stats = reactive({
  total: 0,
  active: 0,
  inactive: 0,
  totalCredit: 0
});

// 搜索表单
const searchForm = reactive({
  code: '',
  name: '',
  customer_type: '',
  status: ''
});

// 对话框控制
const dialogVisible = ref(false);
const dialogTitle = ref('新增客户');
const currentEditData = ref(null);
const dialogReadonly = ref(false);

// 初始化
onMounted(() => {
  // 初始化时加载第一页数据
  currentPage.value = 1;
  fetchStats(); // 获取全量统计数据
  fetchData();
});

// 导出数据
const handleExport = async () => {
  try {
    const response = await baseDataApi.exportCustomers({
      code: searchForm.code,
      name: searchForm.name,
      customer_type: searchForm.customer_type,
      customerType: searchForm.customer_type,
      status: searchForm.status
    });
    // 处理文件下载
    const url = window.URL.createObjectURL(new Blob([response.data]));
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', '客户列表.xlsx');
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
    ElMessage.success('导出成功');
  } catch {
    ElMessage.error('导出失败');
  }
};

// 获取统计数据（调用后端聚合接口，避免全量加载）
const fetchStats = async () => {
  const isCurrent = pageRequests.start('stats');
  if (!isCurrent()) return;
  statsAvailable.value = false;
  try {
    const response = await baseDataApi.getCustomerStats();
    if (!isCurrent()) return;
    const data = parseResponseData(response, {});
    stats.total = Number(data.total) || 0;
    stats.active = Number(data.active) || 0;
    stats.inactive = Number(data.inactive) || 0;
    if (data.totalCredit === '***') {
      stats.totalCredit = '***';
    } else {
      const creditVal = Number(data.totalCredit || 0);
      stats.totalCredit = Number.isFinite(creditVal) ? creditVal.toFixed(2) : '0.00';
    }
    statsAvailable.value = true;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取客户统计数据失败:', error);
  }
};

// 获取客户列表
const fetchData = async () => {
  const isCurrent = pageRequests.start('list');
  if (!isCurrent()) return;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      ...searchForm
    };

    // 移除空值参数
    Object.keys(params).forEach(key => {
      if (params[key] === '' || params[key] === null || params[key] === undefined) {
        delete params[key];
      }
    });

    const response = await baseDataApi.getCustomers(params);
    if (!isCurrent()) return;

    // 使用统一解析器
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    tableData.value = list.map(customer => ({ ...customer, status: normalizeCustomerStatus(customer.status) }));
    total.value = totalCount;

    // 确保total不为0，以显示分页
    if (total.value === 0 && tableData.value.length > 0) {
      total.value = tableData.value.length;
    }

    // 注意：统计数据由 fetchStats() 独立获取全量数据计算，不再使用当前页数据
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取客户列表失败:', error);
    ElMessage.error('获取客户列表失败');
    tableData.value = [];
    total.value = 0;
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

const refreshCustomers = async () => {
  await Promise.all([fetchData(), fetchStats()]);
};

// 搜索
const handleSearch = () => {
  currentPage.value = 1;
  fetchData();
};

// 重置搜索
const resetSearch = () => {
  Object.keys(searchForm).forEach(key => {
    searchForm[key] = '';
  });
  currentPage.value = 1;
  fetchData();
};

// 分页相关
const handleSizeChange = (val) => {
  pageSize.value = val;
  currentPage.value = 1; // 重置到第一页
  fetchData();
};

const handleCurrentChange = (val) => {
  currentPage.value = val;
  // 强制执行数据获取，不使用缓存
  fetchData();
};

// 新增客户
const handleAdd = () => {
  dialogTitle.value = '新增客户';
  currentEditData.value = null;
  dialogReadonly.value = false;
  dialogVisible.value = true;
};

const handleView = (row) => {
  dialogTitle.value = '查看客户';
  currentEditData.value = { ...row };
  dialogReadonly.value = true;
  setCurrentViewCustomer(row);
  dialogVisible.value = true;
};

const handleViewPrevious = () => {
  if (!loading.value && !detailActionLoading.value && previousViewCustomer.value) handleView(previousViewCustomer.value);
};

const handleViewNext = () => {
  if (!loading.value && !detailActionLoading.value && nextViewCustomer.value) handleView(nextViewCustomer.value);
};

const customerViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewCustomer.value,
  hasNext: hasNextViewCustomer.value,
  loading: loading.value || detailActionLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}));

// 编辑客户
const handleEdit = (row) => {
  dialogTitle.value = '编辑客户';
  currentEditData.value = { ...row };
  dialogReadonly.value = false;
  dialogVisible.value = true;
};

// 删除客户
const handleDelete = async (row) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await baseDataApi.deleteCustomer(row.id);
    ElMessage.success('删除成功');
    if (dialogReadonly.value && String(currentEditData.value?.id) === String(row.id)) dialogVisible.value = false;
    await refreshCustomers();
  } catch (error) {
    console.error('删除客户失败:', error);

    // 提取更详细的错误信息
    let errorMessage = '删除客户失败';

    if (error.response) {
      const apiMessage = getApiErrorMessage(error, '')
      if (apiMessage) {
        errorMessage = `删除失败: ${apiMessage}`;
      } else if (error.response.status === 500) {
        errorMessage = '服务器内部错误，该客户可能已被其他数据引用，无法删除';
      } else if (error.response.status === 404) {
        errorMessage = '客户不存在或已被删除';
      } else if (error.response.status === 403) {
        errorMessage = '您没有权限删除此客户';
      }
    } else if (error.request) {
      errorMessage = '服务器无响应，请检查网络连接';
    }

    ElMessage.error(errorMessage);
  } finally {
    detailActionLoading.value = false;
  }
};

// 切换启用/禁用状态
const handleToggleStatus = async (row) => {
  if (detailActionLoading.value) return;
  const currentStatus = row.status;
  const newStatus = currentStatus === 1 ? 0 : 1;
  const action = newStatus === 1 ? '启用' : '禁用';

  detailActionLoading.value = true;
  try {
    await baseDataApi.updateCustomer(row.id, { status: newStatus });
    ElMessage.success(`${action}成功`);
    await refreshCustomers();
    if (dialogVisible.value && dialogReadonly.value && String(currentEditData.value?.id) === String(row.id)) {
      currentEditData.value = { ...row, status: newStatus, ...tableData.value.find(item => String(item.id) === String(row.id)) };
    }
  } catch (error) {
    console.error(`${action}客户失败:`, error);
    ElMessage.error(getApiErrorMessage(error, `${action}客户失败`));
  } finally {
    detailActionLoading.value = false;
  }
};

const batchActions = [
  { key: 'enable', label: '启用', type: 'success', permission: 'basedata:customers:update', canRun: row => row.status !== 1, execute: row => baseDataApi.updateCustomer(row.id, { status: 1 }) },
  { key: 'disable', label: '禁用', type: 'warning', permission: 'basedata:customers:update', canRun: row => row.status === 1, execute: row => baseDataApi.updateCustomer(row.id, { status: 0 }) },
  { key: 'delete', label: '删除', type: 'danger', permission: 'basedata:customers:delete', canRun: row => row.status !== 1, execute: row => baseDataApi.deleteCustomer(row.id) }
]
</script>

<style scoped>
.ellipsis-cell {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}

/* 优化表格内容显示 */
:deep(.el-table .cell) {
  word-break: break-word;
  line-height: 1.5;
}
</style>
