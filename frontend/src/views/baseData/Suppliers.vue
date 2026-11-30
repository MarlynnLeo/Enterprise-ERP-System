<!--
/**
 * Suppliers.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page base-data-list-page">
    <PageHeader :title="$t('page.baseData.suppliers.title')" subtitle="管理供应商基础信息">
      <template #actions>
<el-button v-if="canCreate" type="primary" :icon="Plus" @click="handleAdd">{{ $t('page.baseData.suppliers.add') }}</el-button>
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
        <el-form-item :label="$t('page.baseData.suppliers.supplierName')">
          <el-input  v-model="searchForm.name" :placeholder="$t('page.baseData.suppliers.supplierNamePlaceholder')" clearable ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item :label="$t('page.baseData.suppliers.supplierCode')">
          <el-input  v-model="searchForm.code" :placeholder="$t('page.baseData.suppliers.supplierCodePlaceholder')" clearable ></el-input>
        </el-form-item>
        <el-form-item :label="$t('common.status')">
          <el-select  v-model="searchForm.status" :placeholder="$t('page.baseData.materials.statusPlaceholder')" clearable>
            <el-option :value="1" :label="$t('page.baseData.materials.enabled')"></el-option>
            <el-option :value="0" :label="$t('page.baseData.materials.disabled')"></el-option>
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
          <el-button v-if="canImport" type="warning" @click="handleImport">
            <el-icon><Upload /></el-icon> 导入
          </el-button>
          <el-button v-if="canExport" type="success" @click="handleExport">
            <el-icon><Download /></el-icon> {{ $t('common.export') }}
          </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.total : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.suppliers.totalSuppliers') }}（{{ $t('common.currentFilterScope') }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.active : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.suppliers.activeSuppliers') }}（{{ $t('common.currentPageScope') }}）</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value" :title="statsAvailable ? '' : $t('common.statisticsUnavailable')">{{ statsAvailable ? stats.inactive : '—' }}</div>
        <div class="stat-label">{{ $t('page.baseData.suppliers.inactiveSuppliers') }}（{{ $t('common.currentPageScope') }}）</div>
      </el-card>
    </div>

    <!-- 表格区域 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="detailTableRef" :title="$t('page.baseData.suppliers.title')" :loading="loading" :batch-actions="batchActions" :batch-loading="detailActionLoading || uploading" :batch-refresh="fetchData"
        v-loading="loading"
        :data="tableData"
        border
        class="table-row-click w-full"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleView(row))">
        <template #empty>
          <EmptyState description="暂无供应商数据" />
        </template>
        <el-table-column prop="code" label="供应商编码" width="100">
          <template #default="scope">
            {{ scope.row.code || scope.row.supplierCode }}
          </template>
        </el-table-column>
        <el-table-column prop="name" label="供应商名称" min-width="250">
          <template #default="scope">
            <el-tooltip :content="scope.row.name || scope.row.supplierName" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.name || scope.row.supplierName }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="contactPerson" label="联系人" width="120">
          <template #default="scope">
            {{ scope.row.contactPerson || scope.row.contact || scope.row.contactPerson || '无' }}
          </template>
        </el-table-column>
        <el-table-column prop="contactPhone" label="联系电话" width="120">
          <template #default="scope">
            {{ scope.row.contactPhone || scope.row.phone || scope.row.contactPhone || '无' }}
          </template>
        </el-table-column>
        <el-table-column prop="paymentTermDays" label="账期(天)" width="90">
          <template #default="scope">
            {{ scope.row.paymentTermDays != null ? scope.row.paymentTermDays : '—' }}
          </template>
        </el-table-column>
        <el-table-column prop="email" label="电子邮箱" min-width="180">
          <template #default="scope">
            <el-tooltip :content="scope.row.email || '无'" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.email || '无' }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="80">
          <template #default="scope">
            <el-tag :type="(scope.row.status || scope.row.isActive) === 1 ? 'success' : 'danger'">
              {{ (scope.row.status || scope.row.isActive) === 1 ? '启用' : '禁用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="address" label="地址" min-width="200">
          <template #default="scope">
            <el-tooltip :content="scope.row.address || '无'" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.address || '无' }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="150">
          <template #default="scope">
            <el-tooltip :content="scope.row.remark || scope.row.remarks" placement="top" :show-after="500">
              <span class="ellipsis-cell">{{ scope.row.remark || scope.row.remarks }}</span>
            </el-tooltip>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">
              <el-popconfirm
                v-if="canUpdate && (scope.row.status || scope.row.isActive) !== 1"
                title="确定要启用该供应商吗？"
                @confirm="handleToggleStatus(scope.row, 1)"
              >
                <template #reference>
                  <el-button size="small" type="success">
                    <el-icon><Switch /></el-icon> 启用
                  </el-button>
                </template>
              </el-popconfirm>
              <el-popconfirm
                v-if="canUpdate && (scope.row.status || scope.row.isActive) === 1"
                title="确定要禁用该供应商吗？"
                @confirm="handleToggleStatus(scope.row, 0)"
                confirm-button-type="warning"
              >
                <template #reference>
                  <el-button size="small" type="warning">
                    <el-icon><Switch /></el-icon> 禁用
                  </el-button>
                </template>
              </el-popconfirm>
              <el-button
                v-if="canUpdate && canMaintainMetalPrice"
                size="small"
                type="success"
                @click="openMetalPriceDialog(scope.row)">
                区间报价
              </el-button>

<el-button
                v-if="canUpdate && (scope.row.status || scope.row.isActive) !== 1"
                size="small"
                type="primary"
                @click="handleEdit(scope.row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-popconfirm
                v-if="canDelete && (scope.row.status || scope.row.isActive) !== 1"
                title="确定要删除该供应商吗？此操作无法恢复。"
                @confirm="handleDelete(scope.row)"
                confirm-button-type="danger"
              >
                <template #reference>
                  <el-button size="small" type="danger">
                    <el-icon><Delete /></el-icon> 删除
                  </el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          background
          layout="total, sizes, prev, pager, next, jumper"
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :total="total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <SupplierFormDialog
      v-model="dialogVisible"
      :editData="currentEditData"
      :title="dialogTitle"
      :readonly="dialogReadonly"
      :detail-navigation="dialogReadonly ? supplierViewNavigation : null"
      :detail-source="dialogReadonly ? detailTableRef : null"
      :detail-loading="loading || detailActionLoading"
      @success="fetchData"
    />

    <SupplierMetalPriceDialog
      v-model="metalPriceDialogVisible"
      :supplier="metalPriceSupplier"
    />

    <!-- 导入对话框 -->
    <AppDialog
      v-model="importDialogVisible"
      title="导入供应商"
      mode="form"
      width="500px"
    >
      <div class="mb-20">
        <el-button type="primary" @click="downloadTemplate">
          <el-icon><Download /></el-icon> 下载模板
        </el-button>
      </div>

      <el-upload
        ref="uploadRef"
        :auto-upload="false"
        :on-change="handleFileChange"
        :show-file-list="true"
        :limit="1"
        accept=".xlsx,.xls"
        drag
      >
        <el-icon class="el-icon--upload"><Upload /></el-icon>
        <div class="el-upload__text">
          将文件拖到此处，或<em>点击上传</em>
        </div>
        <template #tip>
          <div class="el-upload__tip">
            只能上传 xlsx/xls 文件，且不超过 10MB
          </div>
        </template>
      </el-upload>

      <template #footer>
        <span class="dialog-footer">
          <el-button @click="importDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="handleUpload" :loading="uploading">
            {{ uploading ? '导入中...' : '确定导入' }}
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { handleTableRowView } from '@/utils/tableRowView'
import { parsePaginatedData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import SupplierFormDialog from './components/SupplierFormDialog.vue';
import SupplierMetalPriceDialog from './components/SupplierMetalPriceDialog.vue';

import { ref, reactive, onMounted, computed } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { supplierApi } from '@/api/supplier';
import { Plus, Edit, Delete, Download, Upload, Switch } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { canMaintainMaterialPrices } from '@/utils/priceVisibility';
// 权限store
const authStore = useAuthStore();
const canCreate = computed(() => authStore.hasPermission('basedata:suppliers:create'));
const canUpdate = computed(() => authStore.hasPermission('basedata:suppliers:update'));
const canDelete = computed(() => authStore.hasPermission('basedata:suppliers:delete'));
const canImport = computed(() => authStore.hasPermission('basedata:suppliers:import'));
const canExport = computed(() => authStore.hasPermission('basedata:suppliers:export'));
const canMaintainMetalPrice = computed(() => canMaintainMaterialPrices((code) => authStore.hasPermission(code)));
const metalPriceDialogVisible = ref(false);
const metalPriceSupplier = ref(null);
const openMetalPriceDialog = (row) => {
  if (dialogReadonly.value) dialogVisible.value = false;
  metalPriceSupplier.value = row;
  metalPriceDialogVisible.value = true;
};

// 权限计算属性

// 数据加载状态
const loading = ref(false);
const pageRequests = usePageRequestScope({ onResume: () => fetchData() });
const statsAvailable = ref(false);
const detailTableRef = ref(null);
const detailActionLoading = ref(false);

// 表格数据
const tableData = ref([]);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(10));
const {
  previousItem: previousViewSupplier,
  nextItem: nextViewSupplier,
  hasPrevious: hasPreviousViewSupplier,
  hasNext: hasNextViewSupplier,
  setCurrentItem: setCurrentViewSupplier
} = useListDetailNavigation(tableData);

// 统计数据
const stats = reactive({
  total: 0,
  active: 0,
  inactive: 0
});

// 搜索表单
const searchForm = reactive({
  code: '', // 对应后端的 supplierCode
  name: '', // 对应后端的 supplierName
  status: '' // 状态保持不变
});

// 对话框控制
const dialogVisible = ref(false);
const dialogTitle = ref('新增供应商');
const currentEditData = ref(null);
const dialogReadonly = ref(false);

// 导入相关
const importDialogVisible = ref(false);
const uploading = ref(false);
const uploadRef = ref(null);
const selectedFile = ref(null);

// 初始化
onMounted(() => {
  fetchData();
});

// 导出数据
const handleExport = async () => {
  try {
    const response = await supplierApi.exportSuppliers({
      code: searchForm.code,
      name: searchForm.name,
      status: searchForm.status
    });
    // 处理文件下载
    const url = window.URL.createObjectURL(new Blob([response.data]));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', '供应商列表.xlsx');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      window.URL.revokeObjectURL(url);
    }
    ElMessage.success('导出成功');
  } catch {
    ElMessage.error('导出失败');
  }
};

// 获取供应商列表（服务端分页+搜索）
const fetchData = async () => {
  const isCurrent = pageRequests.start('list');
  if (!isCurrent()) return;
  loading.value = true;
  statsAvailable.value = false;
  try {
    // 构建请求参数，支持服务端分页和搜索
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value
    };

    // 添加搜索条件
    if (searchForm.code) params.code = searchForm.code;
    if (searchForm.name) params.name = searchForm.name;
    if (searchForm.status !== '') params.status = searchForm.status;

    const response = await supplierApi.getSuppliers(params);
    if (!isCurrent()) return;

    // 使用统一解析器
    const { list: sourceList, total: totalCount } = parsePaginatedData(response, { enableLog: false });
    total.value = totalCount;

    // 标准化数据字段（保持纯 camelCase SSOT，保留账期）
    tableData.value = sourceList.map(item => ({
      id: item.id,
      code: item.code || item.supplierCode || '',
      name: item.name || item.supplierName || '',
      contactPerson: item.contactPerson || item.contact || '',
      contactPhone: item.contactPhone || item.phone || '',
      paymentTermDays: item.paymentTermDays ?? 30,
      email: item.email || '',
      address: item.address || '',
      status: item.status !== undefined ? Number(item.status) : (item.isActive !== undefined ? Number(item.isActive) : 1),
      remark: item.remark || item.remarks || ''
    }));

    // 总数覆盖当前筛选，启停数量仅覆盖服务器返回的本页。
    stats.total = totalCount;
    stats.active = tableData.value.filter(item => Number(item.status) === 1).length;
    stats.inactive = tableData.value.filter(item => Number(item.status) === 0).length;
    statsAvailable.value = true;

  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取供应商列表失败:', error);
    if (error.response) {
      console.error('错误响应:', error.response.status, error.response.data);
    }
    ElMessage.error('获取供应商列表失败');
    tableData.value = [];
    total.value = 0;
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

// 搜索（服务端搜索）
const handleSearch = () => {
  currentPage.value = 1;
  fetchData();
};

// 重置搜索
const resetSearch = () => {
  searchForm.code = '';
  searchForm.name = '';
  searchForm.status = '';
  currentPage.value = 1;
  fetchData();
};

// 分页相关（服务端分页）
const handleSizeChange = (val) => {
  pageSize.value = val;
  currentPage.value = 1;
  fetchData();
};

const handleCurrentChange = (val) => {
  currentPage.value = val;
  fetchData();
};

// 新增供应商
const handleAdd = () => {
  dialogTitle.value = '新增供应商';
  currentEditData.value = null;
  dialogReadonly.value = false;
  dialogVisible.value = true;
};

const handleView = (row) => {
  dialogTitle.value = '查看供应商';
  currentEditData.value = { ...row };
  dialogReadonly.value = true;
  setCurrentViewSupplier(row);
  dialogVisible.value = true;
};

const handleViewPrevious = () => {
  if (!loading.value && !detailActionLoading.value && previousViewSupplier.value) handleView(previousViewSupplier.value);
};

const handleViewNext = () => {
  if (!loading.value && !detailActionLoading.value && nextViewSupplier.value) handleView(nextViewSupplier.value);
};

const supplierViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewSupplier.value,
  hasNext: hasNextViewSupplier.value,
  loading: loading.value || detailActionLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}));

// 编辑供应商
const handleEdit = (row) => {
  dialogTitle.value = '编辑供应商';
  currentEditData.value = { ...row };
  dialogReadonly.value = false;
  dialogVisible.value = true;
};

// 删除供应商
const handleDelete = async (row) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await supplierApi.deleteSupplier(row.id);
    ElMessage.success('删除成功');
    if (dialogReadonly.value && String(currentEditData.value?.id) === String(row.id)) dialogVisible.value = false;
    await fetchData();
  } catch (error) {
    console.error('删除供应商失败:', error);
    ElMessage.error('删除供应商失败');
  } finally {
    detailActionLoading.value = false;
  }
};

// 切换启用/禁用状态
const handleToggleStatus = async (row, newStatus) => {
  if (detailActionLoading.value) return;
  const action = newStatus === 1 ? '启用' : '禁用';
  detailActionLoading.value = true;
  try {
    await supplierApi.updateSupplier(row.id, { status: newStatus });
    ElMessage.success(`${action}成功`);
    await fetchData();
    if (dialogVisible.value && dialogReadonly.value && String(currentEditData.value?.id) === String(row.id)) {
      currentEditData.value = { ...row, status: newStatus, ...tableData.value.find(item => String(item.id) === String(row.id)) };
    }
  } catch (error) {
    console.error(`${action}供应商失败:`, error);
    ElMessage.error(getApiErrorMessage(error, `${action}供应商失败`));
  } finally {
    detailActionLoading.value = false;
  }
};

// 导入相关方法
const handleImport = () => {
  importDialogVisible.value = true;
};

const downloadTemplate = async () => {
  try {
    const response = await supplierApi.downloadSupplierTemplate();
    const url = window.URL.createObjectURL(new Blob([response.data]));
    try {
      const link = document.createElement('a');
      link.href = url;
      link.setAttribute('download', '供应商导入模板.xlsx');
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } finally {
      window.URL.revokeObjectURL(url);
    }
    ElMessage.success('模板下载成功');
  } catch (error) {
    console.error('下载模板失败:', error);
    ElMessage.error('下载模板失败');
  }
};

const handleFileChange = (file) => {
  selectedFile.value = file.raw;
};

const handleUpload = async () => {
  if (!selectedFile.value) {
    ElMessage.warning('请选择要导入的文件');
    return;
  }

  uploading.value = true;
  try {
    const formData = new FormData();
    formData.append('file', selectedFile.value);

    const response = await supplierApi.importSuppliers(formData);

    // 拦截器已解包，response.data 就是业务数据
    // 如果业务失败，拦截器会抛出错误
    const result = response.data || {};
    const importedCount = Number(result.success ?? result.successCount ?? 0);
    const failedCount = Number(result.failed ?? 0);
    const errorItems = result.errorList || result.errors || [];
    if (failedCount > 0 || errorItems.length > 0) {
      ElMessage.warning(`导入完成：成功 ${importedCount} 条，失败 ${failedCount || errorItems.length} 条`);
    } else {
      ElMessage.success(`导入成功！成功导入 ${importedCount} 条记录`);
    }
    importDialogVisible.value = false;
    selectedFile.value = null;
    if (uploadRef.value) {
      uploadRef.value.clearFiles();
    }
    fetchData(); // 刷新数据
  } catch (error) {
    console.error('导入失败:', error);
    ElMessage.error('导入失败: ' + (getApiErrorMessage(error, '未知错误')));
  } finally {
    uploading.value = false;
  }
};
const batchActions = [
  { key: 'enable', label: '启用', type: 'success', permission: 'basedata:suppliers:update', canRun: row => (row.status || row.isActive) !== 1, execute: row => supplierApi.updateSupplier(row.id, { status: 1 }) },
  { key: 'disable', label: '禁用', type: 'warning', permission: 'basedata:suppliers:update', canRun: row => (row.status || row.isActive) === 1, execute: row => supplierApi.updateSupplier(row.id, { status: 0 }) },
  { key: 'delete', label: '删除', type: 'danger', permission: 'basedata:suppliers:delete', canRun: row => (row.status || row.isActive) !== 1, execute: row => supplierApi.deleteSupplier(row.id) }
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
