<!--
/**
 * Boms.vue
 * @description 前端界面组件文件 (Refactored)
 * @date 2026-01-23
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page bom-management-container">
    <PageHeader title="BOM管理" subtitle="管理产品物料清单，支持多级BOM结构与版本控制">
      <template #actions>
<el-button v-if="canCreate" type="primary" :icon="Plus" @click="handleAdd">新增BOM</el-button>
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
        <el-form-item label="产品">
          <el-input
            v-model="searchForm.keyword"
            placeholder="请输入产品编码、名称或型号"
            clearable
          />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="版本">
          <el-input  v-model="searchForm.version" placeholder="请输入版本" clearable ></el-input>
        </el-form-item>
        <el-form-item label="状态">
          <el-select  v-model="searchForm.approved" placeholder="请选择审核状态" clearable>
            <el-option :value="true" label="已审核"></el-option>
            <el-option :value="false" label="未审核"></el-option>
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
          <el-dropdown @command="handleMoreCommand">
            <el-button type="primary">
              <el-icon><MoreFilled /></el-icon> 更多
            </el-button>
            <template #dropdown>
              <el-dropdown-menu>
                <el-dropdown-item command="toggleSelect">
                  <el-icon><Select /></el-icon> {{ selectionMode ? '取消选择' : '选择' }}
                </el-dropdown-item>
                <el-dropdown-item v-if="canCreate" command="copyBom"><el-icon><CopyDocument /></el-icon> 复制</el-dropdown-item>
                <el-dropdown-item v-if="canUpdate" command="replaceBom"><el-icon><Files /></el-icon> 替换</el-dropdown-item>
                <el-dropdown-item v-if="canLocateBom" command="locatePart"><el-icon><Position /></el-icon> 定位</el-dropdown-item>
                <el-dropdown-item v-if="canExport" command="exportBom"><el-icon><Download /></el-icon> 导出</el-dropdown-item>
                <el-dropdown-item v-if="canImport" command="importBom"><el-icon><Upload /></el-icon> 导入</el-dropdown-item>
                <el-dropdown-item command="compareBom"><el-icon><Switch /></el-icon> 版本对比</el-dropdown-item>
              </el-dropdown-menu>
            </template>
          </el-dropdown>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <BomStatCards :stats="stats" />

    <!-- 表格区域 -->
    <el-card class="data-card">
      <BomTable
        :batch-actions="batchActions" :batch-loading="detailActionLoading || copyLoading"
        :batch-refresh="fetchData"
        ref="detailTableRef"
        :tableData="tableData"
        :loading="loading"
        :total="total"
        v-model:currentPage="currentPage"
        v-model:pageSize="pageSize"
        :selectionMode="selectionMode"
        :canUpdate="canUpdate"
        :canDelete="canDelete"
        :canApprove="canApprove"

        @view="handleView"
        @edit="handleEdit"
        @upgrade="handleUpgrade"
        @delete="handleDelete"
        @approve="handleApprove"
        @unapprove="handleUnapprove"
        @size-change="handleSizeChange"
        @current-change="fetchData"
        @selection-change="handleSelectionChange"
      />
    </el-card>

    <!-- 新增/编辑对话框 -->
    <BomFormDialog
      v-model="dialogVisible"
      :title="dialogTitle"
      :editData="currentEditBom"
      @success="fetchData"
    />

    <!-- 查看对话框 -->
    <BomViewDialog
      v-model="viewDialogVisible"
      :bomData="currentViewBom"
      :can-locate-bom="canLocateBom"
      :detail-navigation="bomViewNavigation"
      :detail-source="detailTableRef"
      :loading="viewLoading || detailActionLoading || loading"
      @locate="handleLocateMaterial"
    />

    <!-- BOM版本对比弹窗 -->
    <BomCompareDialog
      v-model="compareDialogVisible"
      :bomList="tableData"
    />

    <!-- 零部件定位结果弹窗 -->
    <BomLocateResultsDialog
      v-model="locateDialogVisible"
      :keyword="locateKeyword"
      :results="locateResults"
      :loading="locateLoading"
      :error="locateError"
      :can-export="canExport"
    />

    <!-- 复制BOM选择弹窗 -->
    <AppDialog
      v-model="copyDialogVisible"
      title="复制BOM"
      mode="form"
      width="500px"
    >
      <el-form label-width="100px">
        <el-form-item label="选择源BOM">
          <el-select
            v-model="copySelectedBomId"
            placeholder="请选择要复制的源BOM"
            filterable
            remote
            reserve-keyword
            :remote-method="debouncedLoadCopySourceBomOptions"
            :loading="loadingBomsForCopy"
            no-data-text="没有找到匹配的BOM"
            loading-text="搜索中..."
            class="w-full"
          >
            <el-option
              v-for="bom in copyBomOptions"
              :key="bom.id"
              :label="bom.label"
              :value="bom.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="目标产品" required>
          <el-select
            v-model="copyTargetProductId"
            placeholder="请选择目标产品编码"
            clearable
            filterable
            remote
            reserve-keyword
            :remote-method="debouncedSearchProductsForCopy"
            :loading="loadingProductsForCopy"
            no-data-text="没有找到匹配的产品"
            loading-text="搜索中..."
            class="w-full"
          >
            <el-option
              v-for="item in copyProductOptions"
              :key="item.id"
              :label="`${item.code} - ${item.name}`"
              :value="item.id">
              <span class="option-code">{{ item.code }}</span>
              <span class="option-name">{{ item.name }}</span>
            </el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="版本号" required>
          <el-input v-model="copyTargetVersion" placeholder="请输入版本号" />
        </el-form-item>
        <el-form-item>
          <el-text type="info" size="small">将原BOM配置完全复制给目标产品作为新版本</el-text>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="copyDialogVisible = false">取消</el-button>
        <el-button type="primary" :loading="copyLoading" :disabled="!copySelectedBomId || !copyTargetProductId || !copyTargetVersion" @click="executeCopyBom">确认复制</el-button>
      </template>
        </AppDialog>

  </div>
</template>

<script setup>
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatLocalDate } from '@/utils/format';
import { ref, reactive, onMounted, computed, watch, onDeactivated, onBeforeUnmount } from 'vue';
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch';
import { useRoute } from 'vue-router';
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, MoreFilled, Select, CopyDocument, Files, Position, Download, Upload, Switch } from '@element-plus/icons-vue';
import { useAuthStore } from '@/stores/auth';
import { materialApi, bomApi } from '@/api';
import { parsePaginatedData, parseListData, parseDataObject, parseResponseData } from '@/utils/responseParser';
import { normalizeBomOption, searchBomOptions } from '@/utils/optionLoaders';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { canMaintainMaterialPrices } from '@/utils/priceVisibility';
// 引入新组件
import BomTable from './components/BomTable.vue';
import BomStatCards from './components/BomStatCards.vue';
import BomFormDialog from './components/BomFormDialog.vue';
import BomViewDialog from './components/BomViewDialog.vue';
import BomCompareDialog from './components/BomCompareDialog.vue';
import BomLocateResultsDialog from './components/BomLocateResultsDialog.vue';

const route = useRoute();
const authStore = useAuthStore();
const canCreate = computed(() => authStore.hasPermission('basedata:boms:create'));
const canUpdate = computed(() => authStore.hasPermission('basedata:boms:update'));
const canDelete = computed(() => authStore.hasPermission('basedata:boms:delete'));
const canApprove = computed(() => authStore.hasPermission('basedata:boms:approve'));
const canExport = computed(() =>
  authStore.hasPermission('basedata:boms:export') &&
  canMaintainMaterialPrices((code) => authStore.hasPermission(code))
);
const canImport = computed(() => authStore.hasPermission('basedata:boms:import'));
const canLocateBom = computed(() => authStore.hasPermission('basedata:boms:view'));


// 状态
const loading = ref(false);
const tableData = ref([]);
const total = ref(0);
const currentPage = ref(1);
const pageSize = ref(getThemeDefaultPageSize(10));
const selectionMode = ref(false);
const selectedRows = ref([]);  // 已选中的行
const dialogVisible = ref(false);
const viewDialogVisible = ref(false);
const dialogTitle = ref('新增BOM');
const currentEditBom = ref(null);
const currentViewBom = ref(null);
const detailTableRef = ref(null);
const detailActionLoading = ref(false);
let viewRequest = 0;
const viewLoading = ref(false);
const invalidateView = () => { viewRequest += 1; viewLoading.value = false; };
watch(viewDialogVisible, visible => { if (!visible) invalidateView(); }, { flush: 'sync' });
onDeactivated(() => { viewDialogVisible.value = false; invalidateView(); });
onBeforeUnmount(invalidateView);
const {
  previousItem: previousViewBom,
  nextItem: nextViewBom,
  hasPrevious: hasPreviousViewBom,
  hasNext: hasNextViewBom,
  setCurrentItem: setCurrentViewBom
} = useListDetailNavigation(tableData);
const compareDialogVisible = ref(false);
// 定位弹窗状态
const locateDialogVisible = ref(false);
const locateResults = ref([]);
const locateKeyword = ref('');
const locateLoading = ref(false);
const locateError = ref('');
let locateRequestId = 0;
// 复制弹窗状态
const copyDialogVisible = ref(false);
const copySelectedBomId = ref(null);
const copyTargetProductId = ref(null);
const copyTargetVersion = ref('V1.0');
const copyProductOptions = ref([]);
const loadingProductsForCopy = ref(false);
const copyBomOptions = ref([]);
const loadingBomsForCopy = ref(false);
let sourceBomSearchRequestId = 0;
const copyLoading = ref(false);

const searchForm = reactive({
  keyword: '',
  version: '',
  approved: ''
});

const stats = reactive({
  total: 0,
  active: 0,
  inactive: 0,
  detailsCount: 0,
  totalCost: 0
});

const bomListRequests = usePageRequestScope({
  onLeave: () => { loading.value = false; },
  onResume: () => applyRouteParams({ forceRefresh: true })
});
let editDetailRequestId = 0;

// 数据获取
const fetchData = async () => {
  const isCurrent = bomListRequests.start('list');
  if (!isCurrent()) return;
  loading.value = true;
  try {
    const params = {
      page: currentPage.value,
      pageSize: pageSize.value,
      ...searchForm
    };
    const res = await bomApi.getBoms(params);
    if (!isCurrent()) return;
    const { list, total: t } = parsePaginatedData(res);
    tableData.value = list;
    total.value = t;

    // 更新统计
    fetchStats();
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取BOM列表失败:', error);
    ElMessage.error('获取BOM列表失败');
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

const fetchStats = async () => {
  try {
    const res = await bomApi.getBomStats();
    const statsData = parseDataObject(res);
    if (statsData) {
      Object.assign(stats, statsData);
    }
  } catch {
    // ignore
  }
};

onMounted(() => {
  applyRouteParams();
});

// 操作处理
const handleSearch = () => {
  currentPage.value = 1;
  fetchData();
};

const handleSizeChange = () => {
  currentPage.value = 1;
  fetchData();
};

const resetSearch = () => {
  searchForm.keyword = '';
  searchForm.version = '';
  searchForm.approved = '';
  handleSearch();
};

const handleAdd = () => {
  editDetailRequestId += 1;
  dialogTitle.value = '新增BOM';
  currentEditBom.value = null;
  dialogVisible.value = true;
};

const handleEdit = async (row) => {
  const requestId = ++editDetailRequestId;
  viewDialogVisible.value = false;
  dialogTitle.value = '编辑BOM';
  // 需要获取详情，包括明细
  try {
    const detail = await bomApi.getBom(row.id);
    if (requestId !== editDetailRequestId) return;
    currentEditBom.value = parseDataObject(detail);
    dialogVisible.value = true;
  } catch {
    if (requestId === editDetailRequestId) ElMessage.error('获取详情失败');
  }
};

// 升版操作：先确认并审核当前BOM，再打开编辑（后端自动触发版本升级+历史保留）
const handleUpgrade = async (row) => {
  if (!canUpdate.value || !canApprove.value || detailActionLoading.value) return;
  viewDialogVisible.value = false;
  try {
    await ElMessageBox.confirm(
      '升版会先审核并归档当前草稿版本，然后创建新版本草稿。确认继续吗？',
      'BOM升版确认',
      { confirmButtonText: '确认升版', cancelButtonText: '取消', type: 'warning' }
    );
  } catch {
    return;
  }
  const requestId = ++editDetailRequestId;
  detailActionLoading.value = true;
  try {
    // 先审核当前草稿
    await bomApi.approveBom(row.id);
    ElMessage.success('已审核当前版本，正在进入升版编辑...');
    await fetchData();

    // 审核后再获取详情打开升版编辑（后端检测到已审核状态，会自动走升版分支）
    const detail = await bomApi.getBom(row.id);
    if (requestId !== editDetailRequestId) return;
    const bomData = parseDataObject(detail);
    dialogTitle.value = 'BOM升版';
    currentEditBom.value = bomData;
    dialogVisible.value = true;
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '升版操作失败'));
  } finally {
    detailActionLoading.value = false;
  }
};

const loadViewBom = async (row) => {
  if (!row || viewLoading.value) return false;

  const request = ++viewRequest;
  viewLoading.value = true;
  try {
    let detail = await bomApi.getBom(row.id);
    detail = parseDataObject(detail);
    if (request !== viewRequest) return false;
    if (Array.isArray(detail.detailsTree) && detail.detailsTree.length > 0) {
      detail.details = detail.detailsTree;
    } else if (detail.details) {
      const map = new Map();
      detail.details.forEach(d => {
        d.children = [];
        map.set(d.id, d);
      });
      const tree = [];
      detail.details.forEach(d => {
        if (d.parentId && map.get(d.parentId)) {
          map.get(d.parentId).children.push(d);
        } else {
          tree.push(d);
        }
      });
      detail.details = tree; // 替换为树形
    }

    currentViewBom.value = detail;
    tableData.value = tableData.value.map(item => String(item.id) === String(row.id) ? { ...item, ...detail } : item);
    setCurrentViewBom(row);
    return true;
  } catch {
    if (request === viewRequest) ElMessage.error('获取详情失败');
    return false;
  } finally {
    if (request === viewRequest) viewLoading.value = false;
  }
};

const handleView = async (row) => {
  if (await loadViewBom(row)) viewDialogVisible.value = true;
};

const handleViewPrevious = () => {
  if (!loading.value && !detailActionLoading.value && previousViewBom.value) loadViewBom(previousViewBom.value);
};

const handleViewNext = () => {
  if (!loading.value && !detailActionLoading.value && nextViewBom.value) loadViewBom(nextViewBom.value);
};

const bomViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewBom.value,
  hasNext: hasNextViewBom.value,
  loading: viewLoading.value || loading.value || detailActionLoading.value,
  previous: handleViewPrevious,
  next: handleViewNext
}));

let lastRouteKeyword = '';
let lastRouteVersion = '';

const applyRouteParams = async ({ forceRefresh = false } = {}) => {
  const keyword = String(route.query.keyword || route.query.code || route.query.search || route.query.productCode || '').trim();
  const version = String(route.query.version || '').trim();
  const bomId = route.query.bomId || route.query.id;
  const action = route.query.action;
  let shouldFetch = forceRefresh;

  if (keyword) {
    if (searchForm.keyword !== keyword) {
      searchForm.keyword = keyword;
      currentPage.value = 1;
      shouldFetch = true;
    }
    lastRouteKeyword = keyword;
  } else if (lastRouteKeyword && searchForm.keyword === lastRouteKeyword) {
    searchForm.keyword = '';
    currentPage.value = 1;
    lastRouteKeyword = '';
    shouldFetch = true;
  }

  if (version) {
    if (searchForm.version !== version) {
      searchForm.version = version;
      currentPage.value = 1;
      shouldFetch = true;
    }
    lastRouteVersion = version;
  } else if (lastRouteVersion && searchForm.version === lastRouteVersion) {
    searchForm.version = '';
    currentPage.value = 1;
    lastRouteVersion = '';
    shouldFetch = true;
  }

  if (shouldFetch || !tableData.value.length) {
    await fetchData();
  }

  if (bomId) {
    const targetId = Number(bomId);
    if (Number.isInteger(targetId) && targetId > 0) {
      if (action === 'edit' && canUpdate.value) {
        await handleEdit({ id: targetId });
      } else {
        await handleView({ id: targetId });
      }
    }
  } else if (keyword && tableData.value.length === 1 && route.query.autoOpen === 'true') {
    await handleView(tableData.value[0]);
  }
};

watch(
  () => [route.path, route.query.bomId, route.query.id, route.query.keyword, route.query.code],
  ([path]) => {
    if (path === '/basedata/boms') {
      applyRouteParams();
    }
  }
);


const handleDelete = async (row) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await bomApi.deleteBom(row.id);
    ElMessage.success('删除成功');
    if (String(currentViewBom.value?.id) === String(row.id)) viewDialogVisible.value = false;
    await fetchData();
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '删除失败'));
  } finally {
    detailActionLoading.value = false;
  }
};

const handleApprove = async (row) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await bomApi.approveBom(row.id);
    ElMessage.success('审核成功');
    await fetchData();
    if (viewDialogVisible.value && String(currentViewBom.value?.id) === String(row.id)) await loadViewBom(row);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '审核失败'));
  } finally {
    detailActionLoading.value = false;
  }
};

const handleUnapprove = async (row) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await bomApi.unapproveBom(row.id);
    ElMessage.success('反审成功');
    await fetchData();
    if (viewDialogVisible.value && String(currentViewBom.value?.id) === String(row.id)) await loadViewBom(row);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '反审失败'));
  } finally {
    detailActionLoading.value = false;
  }
};

const handleSelectionChange = (selection) => {
  selectedRows.value = selection;
};

const handleMoreCommand = async (command) => {
  switch (command) {
    case 'toggleSelect':
      selectionMode.value = !selectionMode.value;
      if (!selectionMode.value) {
        selectedRows.value = [];
      }
      break;
    case 'exportBom':
      await handleExportBom();
      break;
    case 'importBom':
      handleImportBom();
      break;
    case 'locatePart':
      await handleLocatePart();
      break;
    case 'copyBom':
      await handleCopyBom();
      break;
    case 'replaceBom':
      await handleReplaceBom();
      break;
    case 'compareBom':
      compareDialogVisible.value = true;
      break;
    default:
      ElMessage.info('未知操作');
  }
};

// 导出BOM
const handleExportBom = async () => {
  try {
    const selectedIds = selectedRows.value
      .map((row) => row.id)
      .filter((id) => id !== undefined && id !== null && id !== '')
      .join(',');

    if (selectionMode.value && !selectedIds) {
      ElMessage.warning('请先选择要导出的BOM');
      return;
    }

    const exportParams = { ...searchForm };
    if (selectedIds) {
      exportParams.ids = selectedIds;
    }

    const response = await bomApi.exportBoms(exportParams);
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `BOM_${formatLocalDate(new Date())}.xlsx`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);
    ElMessage.success('BOM导出成功');
  } catch (error) {
    console.error('导出BOM失败:', error);
    ElMessage.error('导出BOM失败');
  }
};

// 导入BOM
const handleImportBom = () => {
  if (detailActionLoading.value) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.xlsx,.xls';
  input.onchange = async (e) => {
    const file = e.target.files[0];
    if (!file || detailActionLoading.value) return;

    detailActionLoading.value = true;
    try {
      const formData = new FormData();
      formData.append('file', file);
      const response = await bomApi.importBoms(formData);
      const result = parseResponseData(response, {});
      ElMessage.success(`导入完成：成功 ${result.success || 0} 条，失败 ${result.failed || 0} 条`);
      fetchData();
    } catch (error) {
      console.error('导入BOM失败:', error);
      ElMessage.error(getApiErrorMessage(error, '导入BOM失败'));
    } finally {
      detailActionLoading.value = false;
    }
  };
  input.click();
};

// 定位零部件（结果在弹窗中展示）
const locateMaterialCode = async (code) => {
  const keyword = String(code ?? '').trim();
  if (!canLocateBom.value || !keyword) return;

  const requestId = ++locateRequestId;
  locateKeyword.value = keyword;
  locateResults.value = [];
  locateError.value = '';
  locateLoading.value = true;
  locateDialogVisible.value = true;

  try {
    const response = await bomApi.locatePart(keyword);
    if (requestId !== locateRequestId) return;
    locateResults.value = parseListData(response);
  } catch (error) {
    if (requestId !== locateRequestId) return;
    locateError.value = getApiErrorMessage(error, '定位零部件失败，请稍后重试');
  } finally {
    if (requestId === locateRequestId) locateLoading.value = false;
  }
};

const handleLocateMaterial = (row) => locateMaterialCode(row?.materialCode);

const handleLocatePart = async () => {
  try {
    const { value } = await ElMessageBox.prompt('请输入零部件编码', '零部件定位', {
      confirmButtonText: '搜索',
      cancelButtonText: '取消',
      inputPattern: /\S+/,
      inputErrorMessage: '请输入有效的编码'
    });

    await locateMaterialCode(value);
  } catch (error) {
    if (error !== 'cancel') {
      console.error('定位零部件失败:', error);
      ElMessage.error('定位零部件失败');
    }
  }
};

// 搜索供复制BOM的目标产品
const searchProductsForCopy = async (query) => {
  if (query) {
    loadingProductsForCopy.value = true;
    try {
      const res = await materialApi.getMaterials({ keyword: query, page: 1, pageSize: 20 });
      copyProductOptions.value = parseListData(res);
    } catch (error) {
      console.error('搜索产品失败:', error);
      copyProductOptions.value = [];
    } finally {
      loadingProductsForCopy.value = false;
    }
  } else {
    copyProductOptions.value = [];
  }
};

const loadCopySourceBomOptions = async (query = '') => {
  const requestId = ++sourceBomSearchRequestId;
  loadingBomsForCopy.value = true;
  try {
    const options = await searchBomOptions(query);
    if (requestId !== sourceBomSearchRequestId) return;

    const selectedBom = selectedRows.value.find((row) => row.id === copySelectedBomId.value);
    copyBomOptions.value = selectedBom && !options.some((bom) => bom.id === selectedBom.id)
      ? [normalizeBomOption(selectedBom), ...options]
      : options;
  } catch (error) {
    if (requestId === sourceBomSearchRequestId) {
      console.error('搜索源BOM失败:', error);
      copyBomOptions.value = [];
    }
  } finally {
    if (requestId === sourceBomSearchRequestId) {
      loadingBomsForCopy.value = false;
    }
  }
};

const debouncedSearchProductsForCopy = createDebouncedRemoteSearch(searchProductsForCopy);
const debouncedLoadCopySourceBomOptions = createDebouncedRemoteSearch(loadCopySourceBomOptions);

// 复制BOM - 打开选择弹窗
const handleCopyBom = async () => {
  if (tableData.value.length === 0) {
    ElMessage.warning('暂无BOM数据可复制');
    return;
  }
  // 如果已选中行，默认选中第一行
  if (selectedRows.value.length > 0) {
    copySelectedBomId.value = selectedRows.value[0].id;
  } else {
    copySelectedBomId.value = null;
  }
  copyTargetProductId.value = null;
  copyTargetVersion.value = 'V1.0';
  copyProductOptions.value = [];
  copyBomOptions.value = selectedRows.value.length > 0
    ? [normalizeBomOption(selectedRows.value[0])]
    : [];
  copyDialogVisible.value = true;
  await loadCopySourceBomOptions();
};

// 执行复制BOM
const executeCopyBom = async () => {
  if (!copySelectedBomId.value) {
    ElMessage.warning('请选择要复制的源BOM');
    return;
  }
  if (!copyTargetProductId.value) {
    ElMessage.warning('请选择目标产品');
    return;
  }
  if (!copyTargetVersion.value) {
    ElMessage.warning('请输入目标版本号');
    return;
  }

  copyLoading.value = true;
  try {
    const bomId = copySelectedBomId.value;
    // 获取原BOM详情
    const bomResponse = await bomApi.getBom(bomId);
    const bomData = parseDataObject(bomResponse);

    // 创建副本给新产品
    const newBom = {
      product_id: copyTargetProductId.value,
      version: copyTargetVersion.value,
      remark: `复制自 BOM${bomData.productCode || bomData.version ? `（${[bomData.productCode, bomData.version].filter(Boolean).join(' ')}）` : ''}`
    };

    const details = Array.isArray(bomData.details) ? bomData.details.map(d => ({
      id: d.id,
      material_id: d.materialId,
      quantity: d.quantity,
      base_quantity: d.baseQuantity,
      unit_id: d.unitId,
      is_critical: d.isCritical,
      position: d.position,
      remark: d.remark,
      level: d.level || 1,
      parent_id: d.parentId || 0
    })) : [];

    await bomApi.createBom({ ...newBom, details });

    ElMessage.success('BOM复制成功');
    copyDialogVisible.value = false;
    fetchData();
  } catch (error) {
    console.error('复制BOM失败:', error);
    ElMessage.error(getApiErrorMessage(error, '复制BOM失败'));
  } finally {
    copyLoading.value = false;
  }
};

// 替换BOM中的物料
const handleReplaceBom = async () => {
  try {
    const { value: oldCode } = await ElMessageBox.prompt(
      '请输入要被替换的物料编码', '替换物料 (1/2)',
      { confirmButtonText: '下一步', cancelButtonText: '取消' }
    );

    const { value: newCode } = await ElMessageBox.prompt(
      '请输入替换后的物料编码', '替换物料 (2/2)',
      { confirmButtonText: '执行替换', cancelButtonText: '取消' }
    );

    await bomApi.replaceBom({
      oldMaterialCode: oldCode.trim(),
      newMaterialCode: newCode.trim()
    });

    ElMessage.success(`已将物料 "${oldCode}" 替换为 "${newCode}"`);
    fetchData();
  } catch (error) {
    if (error !== 'cancel') {
      console.error('替换物料失败:', error);
      ElMessage.error(getApiErrorMessage(error, '替换物料失败'));
    }
  }
};

const isBatchBomApproved = row => row.approved !== undefined ? Number(row.approved) === 1 : row.approvedBy != null
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'basedata:boms:delete', canRun: row => Number(row.status) !== 2 && !isBatchBomApproved(row), execute: row => bomApi.deleteBom(row.id) },
  { key: 'approve', label: '审核', type: 'success', permission: 'basedata:boms:approve', canRun: row => Number(row.status) !== 2 && !isBatchBomApproved(row), execute: row => bomApi.approveBom(row.id) },
  { key: 'unapprove', label: '反审', type: 'warning', permission: 'basedata:boms:approve', canRun: row => Number(row.status) !== 2 && isBatchBomApproved(row), execute: row => bomApi.unapproveBom(row.id) }
]
</script>
