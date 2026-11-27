<!--
/**
 * OutsourcedReceipts.vue
 * @description 前端界面组件文件
 * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page outsourced-receipts-container">
    <PageHeader title="外委入库" subtitle="管理委外入库单据">
      <template #actions>
        <el-button
          type="primary"
          :icon="Plus"
          @click="handleCreateReceipt"
          v-permission="'purchase:processing-receipts:create'"
        >
          新建委外入库单
        </el-button>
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
        <el-form-item label="物料名称">
          <el-input v-model="searchForm.keyword" placeholder="物料名称" clearable></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="供应商">
          <el-input v-model="searchForm.supplierName" placeholder="请输入供应商名称" clearable></el-input>
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option
              v-for="item in statusOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="日期范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ receiptStats.total || 0 }}</div>
        <div class="stat-label">入库单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ receiptStats.pendingCount || 0 }}</div>
        <div class="stat-label">待确认</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ receiptStats.arrivedCount || 0 }}</div>
        <div class="stat-label">待检验</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ receiptStats.confirmedCount || 0 }}</div>
        <div class="stat-label">已确认</div>
      </el-card>
    </div>

    <!-- 委外入库单列表 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="receiptTableRef" title="委外入库管理" :loading="loading" :batch-actions="batchActions" :batch-loading="detailActionLoading || arrivalDialogLoading" :batch-refresh="fetchReceiptList"
        :data="receiptList"
        border
        class="table-row-click w-full"
        v-loading="loading"
        @row-open="(row, column, event) => handleTableRowView(row, column, event, () => handleViewReceipt(row))"
      >
        <el-table-column prop="receiptNo" label="入库单号" min-width="150" />
        <el-table-column prop="processingNo" label="加工单号" min-width="150" />
        <el-table-column prop="receiptDate" label="入库日期" min-width="120">
          <template #default="{ row }">
            {{ formatDate(row.receiptDate) }}
          </template>
        </el-table-column>
        <el-table-column prop="supplierName" label="加工厂" min-width="180" />
        <el-table-column prop="warehouseName" label="入库仓库" min-width="120" />
        <el-table-column prop="operator" label="操作员" min-width="100" />
        <el-table-column prop="status" label="状态" min-width="90">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">
              {{ getStatusLabel(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <template #actions="scope">
            <el-button
              v-if="['confirmed', 'completed'].includes(scope.row.status) && scope.row.approvalStatus === 'rejected'"
              size="small" type="warning" v-permission="'purchase:processing-receipts:edit'"
              @click.stop="updateReceiptStatus(scope.row, scope.row.status)"
            >重新提交审批</el-button>
            <el-button
              v-if="!scope.detail && authStore.canViewInventoryApproval && scope.row.approvalStatus"
              size="small"
              type="warning"
              @click.stop="handleViewReceipt(scope.row)"
            >
              查看过账
            </el-button>
            <el-button
              v-if="scope.row.status === 'pending' && !scope.row.arrivalRequired"
              size="small"
              type="primary"
              @click.stop="handleEditReceipt(scope.row)"
              v-permission="'purchase:processing-receipts:edit'"
            >
              编辑
            </el-button>
            <el-button
              v-if="
                ['pending', 'arrived'].includes(scope.row.status) &&
                scope.row.arrivalRequired
              "
              size="small"
              type="success"
              v-permission="'purchase:processing-receipts:edit'"
              @click.stop="handleArrive(scope.row)"
            >
              {{ scope.row.status === 'arrived' ? '继续到货' : '到货' }}
            </el-button>
            <el-button
              v-if="scope.row.status === 'pending' && !scope.row.arrivalRequired"
              size="small"
              type="success"
              v-permission="'purchase:processing-receipts:edit'"
              @click.stop="updateReceiptStatus(scope.row, 'confirmed')"
            >
              直接入库
            </el-button>
            <el-button
              v-if="scope.row.status === 'pending'"
              size="small"
              type="danger"
              v-permission="'purchase:processing-receipts:edit'"
              @click.stop="updateReceiptStatus(scope.row, 'cancelled')"
            >
              取消
            </el-button>
            <el-button
              v-if="scope.row.status === 'arrived'"
              size="small"
              type="success"
              v-permission="'purchase:processing-receipts:edit'"
              @click.stop="updateReceiptStatus(scope.row, 'confirmed')"
            >
              确认入库
            </el-button>
            <el-button
              v-if="scope.row.status === 'confirmed'"
              size="small"
              type="success"
              v-permission="'purchase:processing-receipts:edit'"
              @click.stop="updateReceiptStatus(scope.row, 'completed')"
            >
              完成入库
            </el-button>
            <el-button
              v-if="!scope.detail && ['arrived', 'confirmed', 'completed', 'cancelled'].includes(scope.row.status)"
              size="small"
              type="info"
              @click.stop="handleViewReceipt(scope.row)"
            >
              查看
            </el-button>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
          :hide-on-single-page="false"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        ></el-pagination>
      </div>
    </el-card>

    <!-- 入库单对话框 -->
    <ReceiptDialog
      ref="receiptDialogRef"
      v-model:visible="receiptDialogVisible"
      :mode="receiptDialogMode"
      :processing-id="selectedProcessingId"
      :receipt-id="selectedReceiptId"
      :detail-source="receiptDetailSource"
      :detail-loading="loading || detailActionLoading || arrivalDialogLoading"
      @loaded="handleReceiptLoaded"
      @success="fetchReceiptList"
    />

    <!-- 到货并自动生成来料检验单 -->
    <AppDialog :loading="arrivalDialogLoading"
      v-model="arrivalDialogVisible"
      title="确认到货"
      mode="form"
      width="1200px"
      :close-on-click-modal="false"
    >
      <div :aria-busy="arrivalDialogLoading">
        <el-alert
          title="提示"
          type="info"
          :closable="false"
          class="mb-20"
        >系统会按本次到货数量自动生成来料检验单；检验完成并合格后，才可以确认入库。</el-alert>
        <el-descriptions :column="3" border class="mb-20">
          <el-descriptions-item label="入库单号">{{ arrivalForm.receiptNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="加工单号">{{ arrivalForm.processingNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="加工厂">{{ arrivalForm.supplierName || '-' }}</el-descriptions-item>
        </el-descriptions>
        <el-table :data="arrivalForm.items" data-no-auto-sort border class="w-full" max-height="420px">
          <el-table-column type="index" label="序号" width="55" align="center" />
          <el-table-column prop="productCode" label="成品编码" width="130" show-overflow-tooltip />
          <el-table-column prop="productName" label="成品名称" min-width="150" show-overflow-tooltip />
          <el-table-column prop="specification" label="规格" min-width="130" show-overflow-tooltip />
          <el-table-column prop="unit" label="单位" width="60" align="center" />
          <el-table-column label="应到货" width="85" align="right">
            <template #default="{ row }">{{ formatQuantity(row.expectedQuantity) }}</template>
          </el-table-column>
          <el-table-column label="已到货" width="85" align="right">
            <template #default="{ row }">{{ formatQuantity(row.arrivedQuantity) }}</template>
          </el-table-column>
          <el-table-column label="待到货" width="85" align="right">
            <template #default="{ row }">{{ formatQuantity(row.pendingQuantity) }}</template>
          </el-table-column>
          <el-table-column label="本次到货" width="125" align="center">
            <template #default="{ row }">
              <el-input-number
                v-model="row.receiveQuantity"
                :min="0"
                :max="row.pendingQuantity"
                :precision="2"
                :step="1"
                controls-position="right"
                size="small"
                class="w-full"
                :disabled="row.pendingQuantity <= 0"
                @change="handleArrivalQuantityChange(row)"
              />
            </template>
          </el-table-column>
        </el-table>
        <div class="mt-20 text-right">
          <el-text type="primary" size="large">
            本次到货总数量：{{ formatQuantity(totalArrivalQuantity()) }}
          </el-text>
        </div>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button @click="arrivalDialogVisible = false">取消</el-button>
          <el-button
            type="primary"
            :loading="arrivalDialogLoading"
            v-permission="'purchase:processing-receipts:edit'"
            @click="confirmArrival"
          >确认到货</el-button>
        </span>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { useInventoryPostingSourceLink } from '@/composables/useInventoryPostingSourceLink'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { useRoute } from 'vue-router';
import { handleTableRowView } from '@/utils/tableRowView'
import { formatDate } from '@/utils/helpers/dateUtils'
import { ref, reactive, computed, watch, onMounted, onActivated, onDeactivated, onBeforeUnmount } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { Plus } from '@element-plus/icons-vue'
import { purchaseApi, createIdempotencyKey } from '@/api/purchase';
import { useAuthStore } from '@/stores/auth';

import ReceiptDialog from './ReceiptDialog.vue';
import {
  OUTSOURCED_STATUS_OPTIONS,
  getOutsourcedStatusText,
  getOutsourcedStatusColor
} from '@/constants/systemConstants';

const route = useRoute();
const authStore = useAuthStore();

// 状态选项（使用统一常量）
const statusOptions = OUTSOURCED_STATUS_OPTIONS;

// 获取状态类型（使用统一常量）
const getStatusType = (status) => {
  return getOutsourcedStatusColor(status);
};

// 获取状态标签（使用统一常量）
const getStatusLabel = (status) => {
  return getOutsourcedStatusText(status);
};

// 搜索表单
const searchForm = reactive({
  keyword: '',
  supplierName: '',
  status: '',
  dateRange: []
});

// 入库单列表数据
const receiptList = ref([]);
const loading = ref(false);
const receiptTableRef = ref(null);
const receiptDialogRef = ref(null);
const detailActionLoading = ref(false);

// 分页数据
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
});

// 统计数据
const receiptStats = reactive({
  total: 0,
  pendingCount: 0,
  arrivedCount: 0,
  confirmedCount: 0,
  cancelledCount: 0
});

// 对话框相关状态
const receiptDialogVisible = ref(false);
const receiptDialogMode = ref('view');
const selectedReceiptId = ref(null);
const selectedProcessingId = ref(null);
const receiptDetailSource = computed(() => receiptDialogMode.value === 'view' && receiptList.value.some(row => String(row.id) === String(selectedReceiptId.value))
  ? receiptTableRef.value : null);

// 到货对话框
const arrivalDialogVisible = ref(false);
const arrivalDialogLoading = ref(false);
let arrivalAttempt = null;
const batchArrivalAttempts = new Map();
let arrivalRequest = 0;
const invalidateArrivalRequest = () => { arrivalRequest += 1; arrivalDialogLoading.value = false; };
watch(arrivalDialogVisible, visible => { if (!visible) invalidateArrivalRequest(); }, { flush: 'sync' });
const arrivalForm = reactive({
  receiptId: null,
  receiptNo: '',
  processingNo: '',
  supplierName: '',
  items: []
});

// 新建入库单
const handleCreateReceipt = () => {
  selectedReceiptId.value = null;
  selectedProcessingId.value = null;
  receiptDialogMode.value = 'create';
  receiptDialogVisible.value = true;
};

// 获取入库单列表
const fetchReceiptList = async () => {
  loading.value = true;
  try {
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize,
      keyword: searchForm.keyword,
      supplierName: searchForm.supplierName,
      status: searchForm.status
    };

    if (searchForm.dateRange && searchForm.dateRange.length === 2) {
      params.startDate = searchForm.dateRange[0];
      params.endDate = searchForm.dateRange[1];
    }

    const response = await purchaseApi.outsourcedReceipts.getList(params);

    // 拦截器已解包，response.data 就是业务数据
    const rawList = response.data?.list || response.data || [];
    receiptList.value = (Array.isArray(rawList) ? rawList : []).map((item) => ({
      ...item,
      approvalStatus: item.approvalStatus ?? item.approval_status ?? null,
      approvalDocumentId: item.approvalDocumentId ?? item.approval_document_id ?? null,
      // 后端 CASE 字段在不同驱动/旧接口中可能是 0/1、字符串或布尔值；
      // 不能直接 Boolean('0')，否则待到货按钮会被错误显示。
      arrivalRequired: ['1', 1, true].includes(item.arrivalRequired ?? item.arrival_required)
    }));

    // 确保分页总数正确设置为数字类型
    if (response.data?.total !== undefined) {
      pagination.total = Number(response.data.total) || 0;
    } else if (receiptList.value.length > 0) {
      pagination.total = receiptList.value.length;
    } else {
      pagination.total = 0;
    }

    // 更新统计数据
    Object.assign(receiptStats, response.data?.statistics || {});
  } catch (error) {
    console.error('获取委外入库列表失败:', error);
    ElMessage.error('获取委外入库列表失败');
  } finally {
    loading.value = false;
  }
};

// 搜索处理
const handleSearch = () => {
  pagination.page = 1;
  fetchReceiptList();
};

// 重置搜索
const resetSearch = () => {
  Object.keys(searchForm).forEach(key => {
    if (key === 'dateRange') {
      searchForm[key] = [];
    } else {
      searchForm[key] = '';
    }
  });
  pagination.page = 1;
  fetchReceiptList();
};

// 分页处理
const handleSizeChange = (val) => {
  pagination.page = 1;
  pagination.pageSize = val;
  fetchReceiptList();
};

const handleCurrentChange = (val) => {
  pagination.page = val;
  fetchReceiptList();
};

// 查看委外入库单
const handleViewReceipt = (row) => {
  if (detailActionLoading.value || arrivalDialogLoading.value) return;
  if (receiptDialogVisible.value && receiptDialogMode.value === 'view' && String(selectedReceiptId.value) === String(row.id)) {
    return receiptDialogRef.value?.reload();
  }
  selectedReceiptId.value = row.id;
  selectedProcessingId.value = row.processingId;
  receiptDialogMode.value = 'view';
  receiptDialogVisible.value = true;
};

const handleReceiptLoaded = (record) => {
  receiptList.value = receiptList.value.map(row => String(row.id) === String(record.id) ? { ...row, ...record } : row);
};

// 编辑委外入库单
const handleEditReceipt = (row) => {
  selectedReceiptId.value = row.id;
  selectedProcessingId.value = row.processingId;
  receiptDialogMode.value = 'edit';
  receiptDialogVisible.value = true;
};

const formatQuantity = (value) => Number(value || 0).toFixed(2);
const pendingArrivalQuantity = item => Math.max(0, Number((
  Number(item.expectedQuantity || 0) - Number(item.arrivedQuantity ?? item.actualQuantity ?? 0)
).toFixed(2)));

const totalArrivalQuantity = () => arrivalForm.items.reduce(
  (sum, item) => sum + Number(item.receiveQuantity || 0),
  0
);

const handleArrivalQuantityChange = (row) => {
  let quantity = Number(row.receiveQuantity || 0);
  if (!Number.isFinite(quantity) || quantity < 0) quantity = 0;
  if (quantity > Number(row.pendingQuantity || 0)) {
    quantity = Number(row.pendingQuantity || 0);
    ElMessage.warning(`到货数量不能超过待到货数量 ${formatQuantity(row.pendingQuantity)}`);
  }
  row.receiveQuantity = Number(quantity.toFixed(2));
};

const handleArrive = async (row) => {
  if (detailActionLoading.value || arrivalDialogLoading.value) return;
  if (receiptDialogMode.value === 'view') receiptDialogVisible.value = false;
  arrivalAttempt = null;
  arrivalDialogVisible.value = true;
  const request = ++arrivalRequest;
  arrivalDialogLoading.value = true;
  try {
    const response = await purchaseApi.outsourcedReceipts.getDetail(row.id);
    if (request !== arrivalRequest || !arrivalDialogVisible.value) return;
    const data = response.data || response;
    arrivalForm.receiptId = data.id || row.id;
    arrivalForm.receiptNo = data.receiptNo || row.receiptNo || '';
    arrivalForm.processingNo = data.processingNo || row.processingNo || '';
    arrivalForm.supplierName = data.supplierName || row.supplierName || '';
    arrivalForm.items = (data.items || []).map((item) => {
      const expectedQuantity = Number(item.expectedQuantity || 0);
      const arrivedQuantity = Number(item.arrivedQuantity ?? item.actualQuantity ?? 0);
      const pendingQuantity = pendingArrivalQuantity(item);
      return {
        ...item,
        expectedQuantity,
        arrivedQuantity,
        pendingQuantity,
        receiveQuantity: Number(pendingQuantity.toFixed(2))
      };
    });
    if (!arrivalForm.items.some((item) => item.pendingQuantity > 0)) {
      ElMessage.info('该入库单所有成品已全部到货');
      arrivalDialogVisible.value = false;
    }
  } catch (error) {
    if (request !== arrivalRequest || !arrivalDialogVisible.value) return;
    console.error('打开到货对话框失败:', error);
    ElMessage.error(`打开到货对话框失败: ${getApiErrorMessage(error, '未知错误')}`);
    arrivalDialogVisible.value = false;
  } finally {
    if (request === arrivalRequest) arrivalDialogLoading.value = false;
  }
};

const confirmArrival = async () => {
  if (!arrivalDialogVisible.value || arrivalDialogLoading.value || detailActionLoading.value ||
    !authStore.hasPermission('purchase:processing-receipts:edit')) return;
  if (arrivalForm.items.some(item => !Number.isFinite(Number(item.receiveQuantity)) ||
    Number(item.receiveQuantity) < 0 || Number(item.receiveQuantity) > item.pendingQuantity)) {
    ElMessage.warning('到货数量必须在 0 和待到货数量之间');
    return;
  }
  const items = arrivalForm.items
    .filter((item) => Number(item.receiveQuantity || 0) > 0)
    .map((item) => ({
      productId: item.productId,
      receiveQuantity: Number(item.receiveQuantity || 0)
    }));
  if (items.length === 0) {
    ElMessage.warning('请至少填写一个成品的到货数量');
    return;
  }

  const payload = JSON.stringify({ receiptId: arrivalForm.receiptId, items });
  if (arrivalAttempt?.payload !== payload) {
    arrivalAttempt = { payload, key: createIdempotencyKey(`outsourced-arrival:${arrivalForm.receiptId}`) };
  }
  arrivalDialogLoading.value = true;
  try {
    const response = await purchaseApi.outsourcedReceipts.receiveWithInspection(
      arrivalForm.receiptId,
      items,
      arrivalAttempt.key
    );
    const result = response.data || response || {};
    ElMessage.success(`到货成功，已生成 ${result.successCount || 0} 张来料检验单`);
    arrivalDialogVisible.value = false;
    await fetchReceiptList();
  } catch (error) {
    console.error('确认到货失败:', error);
    ElMessage.error(`到货失败: ${getApiErrorMessage(error, '未知错误')}`);
  } finally {
    arrivalDialogLoading.value = false;
  }
};

const batchActions = [
  { key: 'arrive', label: '到货下推检验单', type: 'primary', permission: 'purchase:processing-receipts:edit',
    retrySafe: true,
    canRun: row => ['pending', 'arrived'].includes(row.status) && Boolean(row.arrivalRequired) && !row._batchArrivalEmpty,
    skipReason: row => row._batchArrivalEmpty ? '入库单明细已全部到货，无需再次下推' : '当前单据不需要到货下推',
    prepare: async row => {
      const response = await purchaseApi.outsourcedReceipts.getDetail(row.id)
      const data = response.data || response
      const items = (data.items || []).map(item => {
        const pendingQuantity = pendingArrivalQuantity(item)
        return { ...item, pendingQuantity, receiveQuantity: Number(pendingQuantity.toFixed(2)) }
      }).filter(item => item.pendingQuantity > 0)
      return { ...data, items, _batchArrivalEmpty: items.length === 0 }
    },
    quantityItems: row => row.items || [], quantityKey: 'receiveQuantity', maxQuantity: item => item.pendingQuantity,
    execute: async row => {
      const items = row.items.filter(item => Number(item.receiveQuantity) > 0)
        .map(item => ({ productId: item.productId, receiveQuantity: Number(item.receiveQuantity) }));
      const payload = JSON.stringify(items);
      const receiptKey = String(row.id);
      let attempt = batchArrivalAttempts.get(receiptKey);
      if (attempt?.payload !== payload) {
        attempt = { payload, key: createIdempotencyKey(`outsourced-arrival:${row.id}`) };
        batchArrivalAttempts.set(receiptKey, attempt);
      }
      const response = await purchaseApi.outsourcedReceipts.receiveWithInspection(row.id, items, attempt.key);
      batchArrivalAttempts.delete(receiptKey);
      return response;
    } },
  { key: 'confirm', label: '确认入库', type: 'success', permission: 'purchase:processing-receipts:edit',
    canRun: row => row.status === 'arrived' || (row.status === 'pending' && !row.arrivalRequired),
    execute: row => purchaseApi.outsourcedReceipts.updateStatus(row.id, 'confirmed') },
  { key: 'complete', label: '完成入库', type: 'success', permission: 'purchase:processing-receipts:edit',
    canRun: row => row.status === 'confirmed', execute: row => purchaseApi.outsourcedReceipts.updateStatus(row.id, 'completed') },
  { key: 'cancel', label: '取消', type: 'warning', permission: 'purchase:processing-receipts:edit',
    canRun: row => row.status === 'pending', execute: row => purchaseApi.outsourcedReceipts.updateStatus(row.id, 'cancelled') },
  { key: 'resubmit', label: '重新提交审批', type: 'warning', permission: 'purchase:processing-receipts:edit',
    canRun: row => ['confirmed', 'completed'].includes(row.status) && row.approvalStatus === 'rejected',
    execute: row => purchaseApi.outsourcedReceipts.updateStatus(row.id, row.status) }
];
// 更新入库单状态
const updateReceiptStatus = async (row, status) => {
  if (detailActionLoading.value) return;
  detailActionLoading.value = true;
  try {
    await purchaseApi.outsourcedReceipts.updateStatus(row.id, status);
    ElMessage.success('入库单状态更新成功');
    await fetchReceiptList();
    if (receiptDialogVisible.value && receiptDialogMode.value === 'view' && String(selectedReceiptId.value) === String(row.id)) {
      await receiptDialogRef.value?.reload?.();
    }
  } catch (error) {
    console.error('更新入库单状态失败:', error);
    ElMessage.error('更新入库单状态失败: ' + (getApiErrorMessage(error, '未知错误')));
  } finally {
    detailActionLoading.value = false;
  }
};

// 页面加载时获取数据
let outsourcedReceiptsActivatedOnce = false;
onMounted(() => {
  fetchReceiptList();
  if (route.query.processingId) {
    selectedProcessingId.value = Number(route.query.processingId);
    receiptDialogMode.value = 'create';
    receiptDialogVisible.value = true;
  }
});
onActivated(() => {
  if (!outsourcedReceiptsActivatedOnce) {
    outsourcedReceiptsActivatedOnce = true;
    return;
  }
  fetchReceiptList();
});

useInventoryPostingSourceLink({
  path: '/purchase/processing-receipts',
  sourceTypes: ["outsourced_processing_receipt"],
  open: ({ id }) => handleViewReceipt({ id }),
  setSearch: (sourceNo) => { searchForm.keyword = sourceNo },
})
onDeactivated(() => {
  receiptDialogVisible.value = false;
  arrivalDialogVisible.value = false;
  invalidateArrivalRequest();
});
onBeforeUnmount(invalidateArrivalRequest);
</script>

<style scoped>
.statistics-row {
  display: flex;
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  flex: 1;
}

.stat-value {
  font-size: 24px;
  font-weight: bold;
  color: var(--color-primary-text);
  margin-bottom: 8px;
}

.stat-label {
  font-size: 14px;
  color: var(--color-text-secondary);
}

.pagination-container {
  margin-top: 20px;
  display: flex;
  justify-content: flex-end;
}
</style>
