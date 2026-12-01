<!--
/**
 * InventoryTransfer.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page inventory-transfer-container">
    <PageHeader title="库存调拨" subtitle="管理库存调拨与转移">
      <template #actions>
        <el-button type="primary" :icon="Plus" v-permission="'inventory:transfer:create'" @click="openTransferDialog()">新建调拨单</el-button>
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
          <el-input
            v-model="searchForm.materialName"
            placeholder="物料名称"
            clearable
            @keyup.enter="handleSearch"
          ></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="调拨单号">
          <el-input
            v-model="searchForm.transfer_no"
            placeholder="请输入调拨单号"
            clearable
          ></el-input>
        </el-form-item>
        <el-form-item label="调拨状态">
          <el-select v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option
              v-for="item in statusOptions"
              :key="item.value"
              :label="item.label"
              :value="item.value"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="日期范围">
          <el-date-picker
            v-model="searchForm.date_range"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            value-format="YYYY-MM-DD"
          ></el-date-picker>
        </el-form-item>
      </template>
      <template #actions>
        <el-dropdown @command="handleBatchCommand" v-permission="['inventory:transfer:export', 'inventory:transfer:view', 'inventory:transfer:delete']">
          <el-button type="primary">
            批量操作<el-icon class="el-icon--right"><ArrowDown /></el-icon>
          </el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item v-if="authStore.hasPermission('inventory:transfer:export')" command="export">
                <el-icon><Download /></el-icon> 导出调拨单
              </el-dropdown-item>
              <el-dropdown-item v-if="authStore.hasPermission('inventory:transfer:view')" command="print">
                <el-icon><Printer /></el-icon> 批量打印
              </el-dropdown-item>
              <el-dropdown-item v-if="authStore.hasPermission('inventory:transfer:delete')" command="delete" divided>
                <el-icon><Delete /></el-icon> 批量删除
              </el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
      </template>
    </FinanceQueryCard>

    <el-alert v-if="statisticsError" :title="statisticsError" type="warning" :closable="false" show-icon class="mb-md" />
    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.total ?? 0 }}</div>
        <div class="stat-label">调拨单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.draft ?? 0 }}</div>
        <div class="stat-label">草稿调拨单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.pendingCount ?? 0 }}</div>
        <div class="stat-label">待完成调拨单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.approvedCount ?? 0 }}</div>
        <div class="stat-label">历史已审核调拨单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.completedCount ?? 0 }}</div>
        <div class="stat-label">已完成调拨单</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : transferStats.cancelledCount ?? 0 }}</div>
        <div class="stat-label">已取消调拨单</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="库存调拨管理" :loading="loading" :batch-actions="batchActions" :batch-loading="transferDetailBusy" :batch-refresh="refreshBatchTransfers"
        ref="transferTableRef"
        v-loading="loading"
        :data="transferList"
        border
        class="table-row-click w-full"
        @selection-change="handleSelectionChange"
        @row-open="
          (row, column, event) => handleTableRowView(row, column, event, () => viewTransfer(row.id))
        "
      >
        <template #empty>
          <EmptyState description="暂无调拨单数据" />
        </template>
        <el-table-column type="selection" width="55"></el-table-column>
        <el-table-column
          prop="transferNo"
          label="调拨单号"
          min-width="100"
          show-overflow-tooltip
        ></el-table-column>
        <el-table-column prop="transferDate" label="调拨日期" min-width="100">
          <template #default="scope">
            {{ formatDate(scope.row.transferDate) }}
          </template>
        </el-table-column>
        <el-table-column
          prop="fromLocationName"
          label="源库位"
          min-width="120"
          show-overflow-tooltip
        ></el-table-column>
        <el-table-column
          prop="toLocationName"
          label="目标库位"
          min-width="120"
          show-overflow-tooltip
        ></el-table-column>
        <el-table-column prop="itemCount" label="物料种类" min-width="100"></el-table-column>
        <el-table-column prop="status" label="状态" min-width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{
              getStatusText(scope.row.status)
            }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="creatorName" label="创建人" min-width="100">
          <template #default="scope">
            {{ scope.row.creatorName || scope.row.creator || '未知' }}
          </template>
        </el-table-column>
        <template #actions="scope">
            <TableRowActions>
              <el-dropdown
                v-if="scope.row.status !== 'cancelled' && scope.row.status !== 'completed'"
                trigger="click"
                placement="bottom-end"
                class="operation-dropdown"
              >
                <el-button size="small" type="primary">
                  更多<el-icon class="el-icon--right"><ArrowDown /></el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:update') && scope.row.status === 'draft'"
                      @click="updateStatus(scope.row.id, 'pending')"
                    >
                      <el-icon><Check /></el-icon>提交调拨单
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:update') && ['pending', 'approved'].includes(scope.row.status)"
                      @click="updateStatus(scope.row.id, 'completed')"
                    >
                      <el-icon><Finished /></el-icon>完成调拨
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:update') && ['draft', 'pending', 'approved'].includes(scope.row.status)"
                      @click="updateStatus(scope.row.id, 'cancelled')"
                    >
                      <el-icon><Close /></el-icon>取消调拨
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:delete') && scope.row.status === 'draft'"
                      @click="deleteTransfer(scope.row.id)"
                      divided
                    >
                      <el-icon><Delete /></el-icon>删除调拨单
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:create') && scope.row.status === 'draft'"
                      @click="duplicateTransfer(scope.row.id)"
                    >
                      <el-icon><CopyDocument /></el-icon>复制调拨单
                    </el-dropdown-item>
                    <el-dropdown-item
                      v-if="authStore.hasPermission('inventory:transfer:view')"
                      @click="printTransfer(scope.row.id)"
                    >
                      <el-icon><Printer /></el-icon>打印调拨单
                    </el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>

              <el-button
                size="small"
                @click="editTransfer(scope.row.id)"
                v-if="scope.row.status === 'draft'"
                v-permission="'inventory:transfer:update'"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
            </TableRowActions>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          @update:page-size="handleSizeChange"
          @update:current-page="handleCurrentChange"
          :currentPage="pagination.current"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :pageSize="pagination.size"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 新建/编辑调拨单对话框 -->
    <AppDialog :loading="editLoading"
      v-model="transferDialogVisible"
      :title="dialogType === 'create' ? '新建调拨单' : '编辑调拨单'"
      mode="form"
      wide
      :show-close="!submitting"
      :close-on-click-modal="!submitting"
      :close-on-press-escape="!submitting"
    >
      <div :aria-busy="editLoading">
        <el-form
          :model="transferForm"
          :rules="transferRules"
          :disabled="submitting || editLoading"
          ref="transferFormRef"
          label-width="100px"
        >
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="调拨日期" prop="transfer_date">
                <el-date-picker
                  v-model="transferForm.transfer_date"
                  type="date"
                  placeholder="选择调拨日期"
                  value-format="YYYY-MM-DD"
                  class="w-full"
                />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="源库位" prop="from_location_id">
                <el-select
                  v-model="transferForm.from_location_id"
                  placeholder="选择源库位"
                  class="w-full"
                  filterable
                  @change="handleFromLocationChange"
                >
                  <el-option
                    v-for="item in locationOptions"
                    :key="item.id"
                    :label="item.name"
                    :value="item.id"
                  />
                </el-select>
              </el-form-item>
            </el-col>
          </el-row>

          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="目标库位" prop="to_location_id">
                <el-select
                  v-model="transferForm.to_location_id"
                  placeholder="选择目标库位"
                  class="w-full"
                  filterable
                >
                  <el-option
                    v-for="item in locationOptions.filter(
                      (loc) => loc.id !== transferForm.from_location_id
                    )"
                    :key="item.id"
                    :label="item.name"
                    :value="item.id"
                  />
                </el-select>
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="操作人" prop="creator">
                <el-input
                  v-model="transferForm.creator"
                  placeholder="系统自动填充当前用户姓名"
                  readonly
                />
              </el-form-item>
            </el-col>
          </el-row>

          <el-form-item label="备注">
            <el-input
              v-model="transferForm.remark"
              type="textarea"
              :rows="2"
              placeholder="请输入备注"
            />
          </el-form-item>

          <el-divider>调拨明细</el-divider>

          <div class="table-toolbar">
            <el-button type="primary" @click="addTransferItem">
              <el-icon><Plus /></el-icon>添加物料
            </el-button>
          </div>

          <el-table :data="transferForm.items" border class="w-full">
            <el-table-column label="物料" min-width="200">
              <template #default="{ row, $index }">
                <el-select
                  v-model="row.materialId"
                  placeholder="请选择或输入关键字搜索"
                  class="w-full"
                  filterable
                  remote
                  reserve-keyword
                  :remote-method="debouncedSearchMaterials"
                  :loading="loadingMaterials"
                  @focus="handleMaterialSelectFocus"
                  @change="(value) => handleMaterialChange(value, $index)"
                  clearable
                >
                  <el-option
                    v-for="item in materialOptions"
                    :key="item.id"
                    :label="`${item.code} - ${item.name}`"
                    :value="item.id"
                  />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column label="规格型号" width="150">
              <template #default="{ row }">
                <span>{{ row.specification || '-' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="数量" width="150">
              <template #default="{ row }">
                <el-input
                  v-model="row.quantity"
                  placeholder="请输入数量"
                  type="number"
                  :min="0.01"
                  :max="row.availableStock ?? 0"
                  step="0.01"
                  class="w-full"
                />
              </template>
            </el-table-column>
            <el-table-column label="单位" width="120">
              <template #default="{ row }">
                <span>{{ row.unitName || '-' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="库存数量" width="120">
              <template #default="{ row }">
                <span>{{ row.availableStock ?? '—' }}</span>
              </template>
            </el-table-column>
            <el-table-column label="备注" min-width="150">
              <template #default="{ row }">
                <el-input v-model="row.remark" placeholder="请输入备注" />
              </template>
            </el-table-column>
            <el-table-column
              label="操作"
              min-width="80"
              fixed="right"
              align="left"
              header-align="left"
              class-name="operation-column"
              header-class-name="operation-column-header"
            >
              <template #default="{ $index }">
                <el-button
                  type="danger"
                  size="small"
                  @click="removeTransferItem($index)"
                  v-permission="'inventory:transfer:update'"
                >
                  删除
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </el-form>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="submitting" @click="transferDialogVisible = false">取消</el-button>
          <el-button type="primary" @click="submitTransferForm" :loading="submitting" :disabled="editLoading || materialStockPending > 0"
            >确定</el-button
          >
        </span>
      </template>
    </AppDialog>

    <!-- 查看调拨单详情对话框 -->
    <AppDialog
      v-model="viewDialogVisible"
      title="调拨单详情"
      mode="view"
      content-width="wide"
      :detail-navigation="transferViewNavigation"
      :detail-source="transferTableRef"
      :detail-record="transferDetail.id ? transferDetail : null"
      :detail-loading="transferDetailBusy"
    >
      <div :aria-busy="detailLoading" id="print-section">
        <el-descriptions :column="3" border>
          <el-descriptions-item label="调拨单号">{{
            transferDetail.transferNo || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="调拨日期">{{
            formatDate(transferDetail.transferDate) || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(transferDetail.status)">{{
              getStatusText(transferDetail.status)
            }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="源库位">{{
            transferDetail.fromLocationName || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="目标库位">{{
            transferDetail.toLocationName || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="创建人">{{
            transferDetail.creator || '-'
          }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="3">{{
            transferDetail.remarks || '无'
          }}</el-descriptions-item>
        </el-descriptions>

        <h3 class="mt-20">物料明细</h3>
        <el-table :data="transferDetail.items || []" border table-layout="fixed" style="width: 100%; margin-top: 10px">
          <el-table-column type="index" label="序号" width="50"></el-table-column>
          <el-table-column
            prop="materialCode"
            label="物料编码"
            min-width="150"
            show-overflow-tooltip
          ></el-table-column>
          <el-table-column
            prop="materialName"
            label="物料名称"
            min-width="160"
            show-overflow-tooltip
          ></el-table-column>
          <el-table-column
            prop="specification"
            label="规格型号"
            min-width="140"
            show-overflow-tooltip
          ></el-table-column>
          <el-table-column prop="quantity" label="调拨数量" min-width="100"></el-table-column>
          <el-table-column prop="unitName" label="单位" min-width="80"></el-table-column>
          <el-table-column prop="remarks" label="备注" min-width="150"></el-table-column>
        </el-table>
        <InventoryApprovalPanel
          v-if="Boolean(transferDetail.id)"
          source-type="transfer"
          :active="viewDialogVisible && !detailLoading"
          :source-id="transferDetail.id"
          :source-no="transferDetail.transferNo || ''"
          :prefetched="prefetchedTransferApproval"
          @changed="handleTransferApprovalChanged"
        />
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button v-if="canResubmitTransfer" type="warning" :disabled="transferDetailBusy && !resubmittingTransfer" :loading="resubmittingTransfer" @click="handleResubmitTransfer('completed')">重新提交审核</el-button>
          <el-button @click="viewDialogVisible = false">关闭</el-button>
        </div>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { useDialogLoadSession } from '@/composables/useDialogLoadSession';
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView';
import { ref, reactive, onMounted, onBeforeUnmount, onDeactivated, watch, computed } from 'vue';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { ElMessage } from 'element-plus/es/components/message/index';
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import {
  Plus,
  ArrowDown,
  Delete,
  Check,
  Finished,
  Close,
  CopyDocument,
  Printer,
  Download,
  Edit,
} from '@element-plus/icons-vue';
import { inventoryApi, baseDataApi } from '@/api';
import { getCurrentDate } from '@/utils/helpers/dateUtils';
import { formatDate } from '@/utils/helpers/formatters';
import { getTransferStatusText, getTransferStatusColor } from '@/constants/systemConstants';
import TableRowActions from '@/components/common/TableRowActions.vue';
import { useAuthStore } from '@/stores/auth';
import { useDictionaryStore } from '@/stores/dictionary';
import { parseListData, parsePaginatedData } from '@/utils/responseParser';
import { SEARCH_CONFIG, searchMaterials, mapMaterialData } from '@/utils/searchConfig';
import printService from '@/services/printService';
import { getApiErrorMessage } from '@/utils/errorHandler'
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue';
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader';

// 权限store
const authStore = useAuthStore();
const dictionaryStore = useDictionaryStore();
const BATCH_STOCK_QUERY_LIMIT = 50;
const chunkArray = (items, size) => {
  const chunks = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
};

// 权限计算属性
// 状态选项（使用统一常量）
const statusOptions = computed(() => {
  const configured = dictionaryStore.getOptions('transfer_status');
  return configured.length > 0
    ? configured
    : ['draft', 'pending', 'approved', 'completed', 'reversed', 'cancelled'].map((value) => ({
        value,
        label: getTransferStatusText(value),
      }));
});

// 状态映射函数（使用统一常量）
const getStatusText = (status) => {
  return getTransferStatusText(status) || status || '未知';
};

// 搜索表单
const searchForm = reactive({
  materialName: '',
  transfer_no: '',
  status: '',
  date_range: [],
});

// 分页配置
const pagination = reactive({
  current: 1,
  size: getThemeDefaultPageSize(),
  total: 0,
});

// 其他状态变量
const loading = ref(false);
const pageRequests = usePageRequestScope({
  onResume: () => initializePage(),
  onLeave: () => {
    debouncedSearchMaterials.cancel();
    loading.value = false;
    loadingMaterials.value = false;
    materialStockLoads.clear();
    submitting.value = false;
    transferDialogVisible.value = false;
    viewDialogVisible.value = false;
  },
});
const materialStockLoads = reactive(new Set());
const materialStockPending = computed(() => materialStockLoads.size);
const transferTableRef = ref(null);
const transferList = ref([]);
const {
  previousItem: previousViewTransfer,
  nextItem: nextViewTransfer,
  hasPrevious: hasPreviousViewTransfer,
  hasNext: hasNextViewTransfer,
  setCurrentItem: setCurrentViewTransfer,
} = useListDetailNavigation(transferList);
const materialOptions = ref([]); // 物料选项
const locationOptions = ref([]); // 库位选项
const dialogType = ref('create'); // 对话框类型：create-新建，edit-编辑
const transferDialogVisible = ref(false); // 调拨单对话框可见性
const viewDialogVisible = ref(false); // 查看对话框可见性
const submitting = ref(false); // 提交中状态
const detailLoading = ref(false); // 详情加载状态
let detailRequestSequence = 0;
let detailLoadedForSession = false;
const resubmittingTransfer = ref(false);
const editLoading = ref(false); // 编辑加载状态
const transferEditor = useDialogLoadSession(transferDialogVisible, editLoading);
onDeactivated(() => { transferDialogVisible.value = false; transferEditor.invalidate(); });
const transferActionBusy = ref(false);
const printLoading = ref(false);
const transferDetailBusy = computed(() => detailLoading.value || loading.value ||
  editLoading.value || transferDialogVisible.value || submitting.value ||
  resubmittingTransfer.value || transferActionBusy.value || printLoading.value);

// 表单引用
const transferFormRef = ref(null);

// 调拨单表单
const transferForm = reactive({
  id: '',
  transfer_date: getCurrentDate(),
  from_location_id: '',
  to_location_id: '',
  creator: authStore.realName || '系统用户', // 使用当前登录用户的真实姓名
  remark: '',
  items: [],
});

// 调拨单详情
const transferDetail = ref({});
const prefetchedTransferApproval = ref(null);

const normalizeTransferItemForForm = (item = {}) => ({
  id: item.id,
  materialId: item.materialId ?? item.material_id ?? '',
  materialName: item.materialName ?? item.material_name ?? '',
  materialCode: item.materialCode ?? item.material_code ?? '',
  specification: item.specification ?? item.specs ?? '',
  quantity: item.quantity ?? 0,
  unitId: item.unitId ?? item.unit_id ?? '',
  unitName: item.unitName ?? item.unit_name ?? '',
  availableStock: item.availableStock ?? item.available_stock ?? 0,
  remark: item.remarks ?? item.remark ?? '',
});

const fillTransferForm = (transferData = {}, { duplicate = false } = {}) => {
  transferForm.id = duplicate ? '' : transferData.id ?? '';
  transferForm.transfer_date = duplicate
    ? getCurrentDate()
    : transferData.transferDate ?? transferData.transfer_date ?? getCurrentDate();
  transferForm.from_location_id =
    transferData.fromLocationId ?? transferData.from_location_id ?? '';
  transferForm.to_location_id = transferData.toLocationId ?? transferData.to_location_id ?? '';
  const remark = transferData.remarks ?? transferData.remark ?? '';
  transferForm.remark = duplicate ? `${remark} (复制)` : remark;
  transferForm.items = Array.isArray(transferData.items)
    ? transferData.items.map(normalizeTransferItemForForm)
    : [];
};

// 表单验证规则
const transferRules = {
  transfer_date: [{ required: true, message: '请选择调拨日期', trigger: 'change' }],
  from_location_id: [{ required: true, message: '请选择源库位', trigger: 'change' }],
  to_location_id: [{ required: true, message: '请选择目标库位', trigger: 'change' }],
};

// 调拨单统计数据
const transferStats = ref({
  total: 0,
  draft: 0,
  pendingCount: 0,
  approvedCount: 0,
  completedCount: 0,
  cancelledCount: 0,
});
const statisticsError = ref('');

// 状态映射函数已在上面定义，确保没有重复定义

// 获取状态类型（使用统一常量）
const getStatusType = (status) => {
  return getTransferStatusColor(status);
};

// 查看调拨单
const viewTransfer = async (id) => {
  if (!id) return;
  const request = ++detailRequestSequence;
  const keepDetail = detailLoadedForSession;
  viewDialogVisible.value = true;
  detailLoading.value = true;
  try {
    const response = await inventoryApi.getTransferDetail(id);
    if (request !== detailRequestSequence || !viewDialogVisible.value) return;
    // 拦截器已解包，response.data 就是业务数据
    const nextDetail = { ...response.data, items: response.data?.items || [] };
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'transfer',
      sourceId: nextDetail?.id,
      sourceNo: nextDetail?.transferNo || '',
    });
    if (request !== detailRequestSequence || !viewDialogVisible.value) return;
    prefetchedTransferApproval.value = approvalSnapshot;
    transferDetail.value = nextDetail;
    setCurrentViewTransfer({ id });
    detailLoadedForSession = true;
    const row = transferList.value.find((item) => String(item.id) === String(id));
    if (row) {
      Object.assign(row, transferDetail.value);
      transferTableRef.value?.setCurrentRow?.(row);
    }
  } catch (error) {
    if (request !== detailRequestSequence || !viewDialogVisible.value) return;
    console.error('获取调拨单详情失败:', error);
    ElMessage.error('获取调拨单详情失败');
    if (!keepDetail) viewDialogVisible.value = false;
  } finally {
    if (request === detailRequestSequence) detailLoading.value = false;
  }
};

const clearTransferDetail = () => {
  prefetchedTransferApproval.value = null;
  detailLoadedForSession = false;
  detailRequestSequence += 1;
  detailLoading.value = false;
};
watch(viewDialogVisible, visible => { if (!visible) clearTransferDetail(); }, { flush: 'sync' });
onBeforeUnmount(clearTransferDetail);
onDeactivated(() => { viewDialogVisible.value = false; clearTransferDetail(); });

const handleViewPrevious = () => {
  if (!transferDetailBusy.value && previousViewTransfer.value) viewTransfer(previousViewTransfer.value.id);
};

const handleViewNext = () => {
  if (!transferDetailBusy.value && nextViewTransfer.value) viewTransfer(nextViewTransfer.value.id);
};

const transferViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewTransfer.value,
  hasNext: hasNextViewTransfer.value,
  loading: transferDetailBusy.value,
  previous: handleViewPrevious,
  next: handleViewNext,
}));

const mergeMaterialOptionsFromItems = (items = []) => {
  const existingIds = new Set(materialOptions.value.map((m) => String(m.id)));
  const extra = [];
  for (const item of items || []) {
    const id = item?.materialId;
    if (!id || existingIds.has(String(id))) continue;
    existingIds.add(String(id));
    extra.push({
      id,
      code: item.materialCode || '',
      name: item.materialName || `物料#${id}`,
      specs: item.specification || item.specs || '',
      unitId: item.unitId ?? item.unit_id ?? '',
      unitName: item.unitName || '',
    });
  }
  if (extra.length > 0) {
    materialOptions.value = [...extra, ...materialOptions.value];
  }
};

// 编辑调拨单
const editTransfer = async (id) => {
  if (!authStore.hasPermission('inventory:transfer:update')) {
    ElMessage.warning('您没有编辑调拨单的权限');
    return;
  }
  const session = transferEditor.begin();
  if (!session) return;
  dialogType.value = 'edit';
  try {
    await fetchMaterials();
    await fetchLocations();
    if (!session.isCurrent()) return;

    const response = await inventoryApi.getTransferDetail(id);
    if (!session.isCurrent()) return;
    // 拦截器已解包，response.data 就是业务数据
    const transferData = response.data;

    // 重置表单
    resetTransferForm();

    mergeMaterialOptionsFromItems(transferData?.items);
    fillTransferForm(transferData);
    await handleFromLocationChange();
  } catch (error) {
    if (!session.isCurrent()) return;
    console.error('获取调拨单详情失败:', error);
    ElMessage.error('获取调拨单详情失败');
    transferDialogVisible.value = false;
  } finally {
    session.finish();
  }
};

const refreshBatchTransfers = () => Promise.all([loadTransferList(), loadTransferStats()]);
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'inventory:transfer:delete',
    canRun: row => row.status === 'draft', executeBatch: rows => inventoryApi.batchDeleteTransfers(rows.map(row => row.id)) },
  ...[
    { key: 'submit', label: '提交调拨单', status: 'pending', states: ['draft'] },
    { key: 'complete', label: '完成调拨', status: 'completed', states: ['pending', 'approved'] },
    { key: 'cancel', label: '取消调拨', status: 'cancelled', states: ['draft', 'pending', 'approved'], type: 'warning' }
  ].map(action => ({ ...action, type: action.type || 'success', permission: 'inventory:transfer:update',
    canRun: row => action.states.includes(row.status), execute: row => inventoryApi.updateTransferStatus(row.id, action.status) })),
  { key: 'resubmit', label: '重新提交财务审核', type: 'warning', permission: 'inventory:transfer:update',
    canRun: row => row.status === 'completed' && row.financeStatus === 'rejected',
    execute: row => inventoryApi.updateTransferStatus(row.id, 'completed') }
];
// 更新调拨单状态
const updateStatus = async (id, status) => {
  if (!authStore.hasPermission('inventory:transfer:update')) {
    ElMessage.warning('您没有更新调拨单状态的权限');
    return;
  }
  if (transferActionBusy.value) return;
  transferActionBusy.value = true;
  try {
    await ElMessageBox.confirm(`确定要将调拨单状态更新为"${getStatusText(status)}"吗？`, '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    });

    await inventoryApi.updateTransferStatus(id, status);
    ElMessage.success('状态更新成功');
    await loadTransferList();
    loadTransferStats();
    if (viewDialogVisible.value && String(transferDetail.value.id) === String(id)) await viewTransfer(id);
  } catch (error) {
    if (error !== 'cancel') {
      console.error('更新调拨单状态失败:', error);
      ElMessage.error('更新调拨单状态失败');
    }
  } finally {
    transferActionBusy.value = false;
  }
};

const canResubmitTransfer = computed(() =>
  viewDialogVisible.value && !detailLoading.value && Boolean(transferDetail.value?.id) &&
  authStore.hasPermission('inventory:transfer:update') && transferDetail.value.status === 'completed' &&
  transferDetail.value.financeStatus === 'rejected'
);

const handleResubmitTransfer = async (status = 'completed') => {
  if (status !== 'completed' || !canResubmitTransfer.value || resubmittingTransfer.value) return;
  const id = transferDetail.value.id;
  resubmittingTransfer.value = true;
  try {
    await inventoryApi.updateTransferStatus(id, 'completed');
    ElMessage.success('已重新提交财务审核');
    if (transferDetail.value.id === id) transferDetail.value.financeStatus = 'pending';
    await loadTransferList();
    if (viewDialogVisible.value && transferDetail.value.id === id) await viewTransfer(id);
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '重新提交审核失败'));
  } finally {
    resubmittingTransfer.value = false;
  }
};

const handleTransferApprovalChanged = async () => {
  const id = transferDetail.value.id;
  await loadTransferList();
  await loadTransferStats();
  if (id && viewDialogVisible.value && transferDetail.value.id === id) await viewTransfer(id);
};

// 删除调拨单
const deleteTransfer = async (id) => {
  if (!authStore.hasPermission('inventory:transfer:delete')) {
    ElMessage.warning('您没有删除调拨单的权限');
    return;
  }
  if (transferActionBusy.value) return;
  transferActionBusy.value = true;
  try {
    await ElMessageBox.confirm('确定要删除该调拨单吗？此操作不可逆。', '警告', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
    });

    await inventoryApi.deleteTransfer(id);
    ElMessage.success('删除成功');
    if (viewDialogVisible.value && String(transferDetail.value.id) === String(id)) viewDialogVisible.value = false;
    await loadTransferList();
    loadTransferStats();
  } catch (error) {
    if (error !== 'cancel') {
      console.error('删除调拨单失败:', error);
      ElMessage.error('删除调拨单失败');
    }
  } finally {
    transferActionBusy.value = false;
  }
};

// 处理搜索
const handleSearch = async () => {
  pagination.current = 1;
  await loadTransferList();
  loadTransferStats(); // 重新计算统计数据
};

// 重置搜索
const resetSearch = async () => {
  searchForm.materialName = '';
  searchForm.transfer_no = '';
  searchForm.status = '';
  searchForm.date_range = [];
  await handleSearch();
};

// 处理分页大小变化
const handleSizeChange = async (size) => {
  pagination.size = size;
  pagination.current = 1;
  await loadTransferList();
  // 分页变化时不重新计算统计数据，统计数据应该基于全部数据
};

// 处理页码变化
const handleCurrentChange = async (current) => {
  pagination.current = current;
  await loadTransferList();
  // 分页变化时不重新计算统计数据，统计数据应该基于全部数据
};

// 打开新建调拨单对话框
const openTransferDialog = async () => {
  const session = transferEditor.begin();
  if (!session) return;
  dialogType.value = 'create';
  resetTransferForm();

  try {
    // 异步加载基础数据
    await Promise.all([fetchMaterials(), fetchLocations()]);
  } catch (error) {
    if (!session.isCurrent()) return;
    console.error('加载基础数据失败:', error);
    ElMessage.error('加载基础数据失败，可能需要重新登录');
  } finally {
    session.finish();
  }
};

// 重置调拨单表单
const resetTransferForm = () => {
  if (transferFormRef.value) {
    transferFormRef.value.resetFields();
  }

  transferForm.id = '';
  transferForm.transfer_date = getCurrentDate();
  transferForm.from_location_id = '';
  transferForm.to_location_id = '';
  transferForm.creator = authStore.realName || '系统用户'; // 重置时也使用当前用户姓名
  transferForm.remark = '';
  transferForm.items = [];
};

// 添加调拨物料
const addTransferItem = () => {
  transferForm.items.push({
    materialId: '',
    materialName: '',
    materialCode: '',
    specification: '',
    quantity: 1,
    unitId: '',
    unitName: '',
    availableStock: 0,
    remark: '',
  });
};

// 移除调拨物料
const removeTransferItem = (index) => {
  transferForm.items.splice(index, 1);
};

// 处理物料变更
const handleMaterialChange = async (materialId, index) => {
  const item = transferForm.items[index];
  if (!item) return;
  const isPageCurrent = pageRequests.start(item);
  const locationId = transferForm.from_location_id;
  const isCurrent = () => isPageCurrent() && transferDialogVisible.value &&
    transferForm.items.includes(item) && String(item.materialId) === String(materialId) &&
    transferForm.from_location_id === locationId;
  item.availableStock = 0;
  if (!materialId || !isCurrent()) return;

  const material = materialOptions.value.find((m) => String(m.id) === String(materialId));
  if (material) {
    item.materialName = material.name;
    item.materialCode = material.code;
    item.specification = material.specs || material.specification || '';
    item.unitId = material.unitId ?? material.unit_id ?? '';
    item.unitName = material.unitName || '';

    // 获取该物料在源库位的库存
    if (locationId) {
      const stockLoad = Symbol('material-stock');
      materialStockLoads.add(stockLoad);
      try {
        const response = await inventoryApi.getMaterialStock(materialId, locationId);
        if (!isCurrent()) return;
        const quantity = Number(response.data?.quantity ?? response.data?.stockQuantity ?? 0);
        item.availableStock = Number.isFinite(quantity) && quantity >= 0 ? quantity : 0;
        if (item.availableStock === 0) ElMessage.warning('所选库位没有该物料库存');
      } catch (error) {
        if (!isCurrent()) return;
        console.error('获取物料库存失败:', error);
        ElMessage.error(getApiErrorMessage(error, '获取物料库存失败，请重试'));
      } finally {
        materialStockLoads.delete(stockLoad);
      }
    }
  }
};

// 处理源库位变更
const handleFromLocationChange = async () => {
  const items = transferForm.items;
  const locationId = transferForm.from_location_id;
  const isPageCurrent = pageRequests.start('source-stock');
  const isCurrent = () => isPageCurrent() && transferDialogVisible.value &&
    transferForm.items === items && transferForm.from_location_id === locationId;
  if (!isCurrent()) return;
  const rows = items.map(item => ({ item, materialId: item.materialId, isCurrent: pageRequests.start(item) }));
  for (const { item } of rows) item.availableStock = 0;
  // 清空目标库位
  if (transferForm.to_location_id === transferForm.from_location_id) {
    transferForm.to_location_id = '';
  }

  // 更新已选物料的库存数量
  if (transferForm.items.length > 0 && transferForm.from_location_id) {
    const stockLoad = Symbol('source-stock');
    materialStockLoads.add(stockLoad);
    try {
      const queries = rows
        .filter((row) => row.materialId)
        .map((row) => ({
          materialId: row.materialId,
          locationId,
        }));
      const stockResults = [];
      for (const chunk of chunkArray(queries, BATCH_STOCK_QUERY_LIMIT)) {
        const response = await inventoryApi.getBatchMaterialStock(chunk);
        if (!isCurrent()) return;
        stockResults.push(...(response.data || []));
      }
      const stockMap = new Map(
        stockResults.map((stock) => [
          Number(stock.materialId),
          Number(stock.quantity || stock.stockQuantity || 0),
        ])
      );
      for (const { item, materialId, isCurrent: isRowCurrent } of rows) {
        if (isRowCurrent() && items.includes(item) && item.materialId === materialId)
          item.availableStock = stockMap.get(Number(materialId)) || 0;
      }
    } catch (error) {
      if (!isCurrent()) return;
      console.error('获取物料库存失败:', error);
      ElMessage.error(getApiErrorMessage(error, '获取物料库存失败，请重试'));
    } finally {
      materialStockLoads.delete(stockLoad);
    }
  }
};

// 提交调拨单表单
const submitTransferForm = async () => {
  if (!transferFormRef.value || submitting.value || editLoading.value || materialStockPending.value) return;
  const isCurrent = pageRequests.start('submit');
  if (!isCurrent() || !transferDialogVisible.value) return;
  submitting.value = true;

  try {
    let valid;
    try { valid = await transferFormRef.value.validate(); }
    catch { return; }
    if (valid === false || !isCurrent() || !transferDialogVisible.value) return;

    // 检查物料列表
    if (transferForm.items.length === 0) {
      ElMessage.warning('请添加至少一种物料');
      return;
    }

    // 检查每个物料是否已选择
    for (let i = 0; i < transferForm.items.length; i++) {
      const item = transferForm.items[i];
      if (!item.materialId) {
        ElMessage.warning(`第${i + 1}行物料未选择`);
        return;
      }

      const quantity = Number(item.quantity);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        ElMessage.warning(`第${i + 1}行调拨数量必须为有效的正数`);
        return;
      }

      // 检查调拨数量是否超过库存
      if (!Number.isFinite(Number(item.availableStock)) || quantity > Number(item.availableStock)) {
        ElMessage.warning(`${item.materialName}的调拨数量超过可用库存`);
        return;
      }
    }

    // 检查源库位和目标库位是否相同
    if (transferForm.from_location_id === transferForm.to_location_id) {
      ElMessage.warning('源库位和目标库位不能相同');
      return;
    }

    // 准备提交数据
    const formData = {
      transferDate: transferForm.transfer_date,
      fromLocationId: transferForm.from_location_id,
      toLocationId: transferForm.to_location_id,
      remarks: transferForm.remark,
      items: transferForm.items.map((item) => ({
        ...(item.id ? { id: item.id } : {}),
        materialId: item.materialId,
        quantity: Number(item.quantity),
        ...(item.unitId ? { unitId: item.unitId } : {}),
        remarks: item.remark ?? item.remarks ?? '',
      })),
      status: 'draft',
    };

    // 提交表单
    const updatedTransferId = dialogType.value === 'edit' ? transferForm.id : null;
    if (dialogType.value === 'create') {
      await inventoryApi.createTransfer(formData);
      if (!isCurrent()) return;
      ElMessage.success('调拨单创建成功');
    } else {
      await inventoryApi.updateTransfer(transferForm.id, formData);
      if (!isCurrent()) return;
      ElMessage.success('调拨单更新成功');
    }

    // 关闭对话框并刷新列表
    transferDialogVisible.value = false;
    resetTransferForm();
    await loadTransferList();
    loadTransferStats();
    if (updatedTransferId && viewDialogVisible.value && String(transferDetail.value.id) === String(updatedTransferId)) {
      await viewTransfer(updatedTransferId);
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('提交调拨单失败:', error);

    ElMessage.error(`提交失败: ${getApiErrorMessage(error, '请稍后重试')}`);
  } finally {
    if (isCurrent()) submitting.value = false;
  }
};

// ====== 物料搜索相关 (开始) ======
const loadingMaterials = ref(false);

// 防抖函数
import { debounce } from 'lodash-es';
const searchProducts = async (query) => {
  const isCurrent = pageRequests.start('materials');
  if (!isCurrent()) return;
  loadingMaterials.value = true;
  try {
    const results = await searchMaterials(baseDataApi, query);
    if (isCurrent()) {
      materialOptions.value = results.map(mapMaterialData);
    }
  } catch {
    if (isCurrent()) materialOptions.value = [];
  } finally {
    if (isCurrent()) loadingMaterials.value = false;
  }
};

const debouncedSearchMaterials = debounce(
  searchProducts,
  SEARCH_CONFIG.SEARCH_DEBOUNCE_DELAY || 300
);

const handleMaterialSelectFocus = () => {
  if (materialOptions.value.length === 0) {
    debouncedSearchMaterials('');
  }
};

// 获取初始物料列表 (替换原有全量的)
const fetchMaterials = async () => {
  debouncedSearchMaterials('');
};
// ====== 物料搜索相关 (结束) ======

// 获取库位列表
const fetchLocations = async () => {
  const isCurrent = pageRequests.start('locations');
  if (!isCurrent()) return;
  try {
    const response = await inventoryApi.getLocations({ status: 1 }); // 只获取启用的库位
    if (!isCurrent()) return;
    locationOptions.value = parseListData(response, { enableLog: false });
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取库位列表失败:', error);
    locationOptions.value = [];
  }
};

// 加载调拨单统计数据
const loadTransferStats = async () => {
  const isCurrent = pageRequests.start('statistics');
  if (!isCurrent()) return;
  statisticsError.value = '';
  try {
    const params = {
      materialName: searchForm.materialName,
      transferNo: searchForm.transfer_no,
      status: searchForm.status,
    };
    if (searchForm.date_range && searchForm.date_range.length === 2) {
      params.startDate = searchForm.date_range[0];
      params.endDate = searchForm.date_range[1];
    }
    // 调用专门的统计API，基于全部筛选数据计算统计信息
    const response = await inventoryApi.getTransferStatistics(params);
    if (!isCurrent()) return;
    if (response.data) {
      transferStats.value = {
        total: response.data.total || 0,
        draft: response.data.draft || 0,
        pendingCount: response.data.pendingCount || 0,
        approvedCount: response.data.approvedCount || 0,
        completedCount: response.data.completedCount || 0,
        cancelledCount: response.data.cancelledCount || 0,
      };
    } else throw new Error('统计数据未返回');
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取调拨单统计数据失败:', error);
    statisticsError.value = getApiErrorMessage(error, '调拨统计加载失败，请重新查询');
  }
};

// 加载调拨单列表数据
const loadTransferList = async () => {
  const isCurrent = pageRequests.start('list');
  if (!isCurrent()) return;
  loading.value = true;
  try {
    // 构建查询参数
    const params = {
      page: pagination.current,
      limit: pagination.size,
      materialName: searchForm.materialName,
      transferNo: searchForm.transfer_no,
      status: searchForm.status,
    };

    // 添加日期范围参数
    if (searchForm.date_range && searchForm.date_range.length === 2) {
      params.startDate = searchForm.date_range[0];
      params.endDate = searchForm.date_range[1];
    }

    // 调用API获取数据
    const response = await inventoryApi.getTransferList(params);
    if (!isCurrent()) return;
    const { list, total } = parsePaginatedData(response);

    transferList.value = list;
    pagination.total = total;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取调拨单列表失败:', error);
    ElMessage.error('获取调拨单列表失败');
  } finally {
    if (isCurrent()) loading.value = false;
  }
};

// 复制调拨单
const duplicateTransfer = async (id) => {
  if (!authStore.hasPermission('inventory:transfer:create')) {
    ElMessage.warning('您没有创建调拨单的权限');
    return;
  }
  const session = transferEditor.begin();
  if (!session) return;
  dialogType.value = 'create';
  try {
    await fetchMaterials();
    await fetchLocations();
    if (!session.isCurrent()) return;

    const response = await inventoryApi.getTransferDetail(id);
    if (!session.isCurrent()) return;
    // 拦截器已解包，response.data 就是业务数据
    const transferData = response.data;

    // 重置表单
    resetTransferForm();

    mergeMaterialOptionsFromItems(transferData?.items);
    fillTransferForm(transferData, { duplicate: true });
    await handleFromLocationChange();
    if (!session.isCurrent()) return;

    ElMessage.success('已创建调拨单副本，请检查并保存');
  } catch (error) {
    if (!session.isCurrent()) return;
    console.error('复制调拨单失败:', error);
    ElMessage.error('复制调拨单失败');
    transferDialogVisible.value = false;
  } finally {
    session.finish();
  }
};

// 打印调拨单
const printTransfer = async (id) => {
  if (printLoading.value) return;
  printLoading.value = true;
  try {
    const response = await inventoryApi.getTransferDetail(id);
    const detail = response.data;

    const html = await printService.generateByDefaultTemplate('inventory', 'transfer', {
      ...detail,
      transfer_date: formatDate(detail.transferDate) || '-',
      from_location_name: detail.fromLocationName || detail.fromLocation || '-',
      to_location_name: detail.toLocationName || detail.toLocation || '-',
      status: getStatusText(detail.status) || '-',
      operator: detail.operator || detail.creator || '',
      remark: detail.remark || detail.remarks || '',
      print_time: new Date().toLocaleString(),
      items: (detail.items || []).map((item, index) => ({
        index: index + 1,
        material_code: item.materialCode || '-',
        material_name: item.materialName || '-',
        specification: item.specification || item.specs || '-',
        quantity: item.quantity ?? '-',
        unit_name: item.unitName || item.unit || '-',
        remark: item.remark || item.remarks || '',
      })),
    });

    printService.previewDocument(html);
  } catch (error) {
    console.error('打印调拨单失败:', error);
    ElMessage.error('打印调拨单失败');
  } finally {
    printLoading.value = false;
  }
};

// 页面初始化
const initializePage = async () => {
  const isCurrent = pageRequests.start('initialize');
  if (!isCurrent()) return;
  await dictionaryStore.fetchDictionary();
  if (!isCurrent()) return;
  try {
    // 先加载调拨单列表
    await loadTransferList();
    if (!isCurrent()) return;
    // 在列表数据加载完成后计算统计数据
    loadTransferStats();

    // 加载基础数据（物料和库位）
    await fetchMaterials();
    await fetchLocations();
  } catch (error) {
    if (!isCurrent()) return;
    console.error('页面初始化失败:', error);
    ElMessage.error('页面初始化失败，请刷新重试');
  }
};
onMounted(initializePage);

// 处理选择变化
const selectedTransfers = ref([]);
const handleSelectionChange = (selected) => {
  selectedTransfers.value = selected;
};

// 批量操作处理
const handleBatchCommand = async (command) => {
  if (selectedTransfers.value.length === 0) {
    ElMessage.warning('请先选择要操作的调拨单');
    return;
  }

  if (command === 'export') {
    if (!authStore.hasPermission('inventory:transfer:export')) {
      ElMessage.warning('您没有导出调拨单的权限');
      return;
    }
    // 导出选中的调拨单
    await exportSelectedTransfers();
  } else if (command === 'print') {
    if (!authStore.hasPermission('inventory:transfer:view')) {
      ElMessage.warning('您没有查看/打印调拨单的权限');
      return;
    }
    // 批量打印选中的调拨单
    await batchPrintTransfers();
  } else if (command === 'delete') {
    if (!authStore.hasPermission('inventory:transfer:delete')) {
      ElMessage.warning('您没有删除调拨单的权限');
      return;
    }
    // 批量删除选中的调拨单
    await batchDeleteTransfers();
  }
};

// 导出选中的调拨单
const exportSelectedTransfers = async () => {
  try {
    const ids = selectedTransfers.value.map((item) => item.id);
    const transferNos = selectedTransfers.value.map((item) => item.transferNo).join(', ');

    ElMessage.info(`正在导出 ${selectedTransfers.value.length} 个调拨单: ${transferNos}`);

    // 调用导出API
    const response = await inventoryApi.exportTransfers(ids);

    // 处理二进制文件下载
    const blob = new Blob([response.data], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `调拨单导出_${new Date().getTime()}.xlsx`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.URL.revokeObjectURL(url);

    ElMessage.success('导出成功');
  } catch (error) {
    console.error('导出调拨单失败:', error);
    ElMessage.error('导出调拨单失败: ' + (getApiErrorMessage(error, '未知错误')));
  }
};

// 批量打印调拨单 - 使用打印中心默认模板
const batchPrintTransfers = async () => {
  if (selectedTransfers.value.length > 5) {
    ElMessage.warning('一次最多只能打印5个调拨单');
    return;
  }

  try {
    ElMessage.info('正在准备打印...');

    const ids = selectedTransfers.value.map((item) => item.id);
    const response = await inventoryApi.getTransferDetails(ids);
    const transferDetails = parseListData(response, { enableLog: false });

    const pages = [];
    for (const detail of transferDetails) {
      const page = await printService.generateByDefaultTemplate('inventory', 'transfer', {
        ...detail,
        transfer_date: formatDate(detail.transferDate) || '-',
        from_location_name: detail.fromLocationName || detail.fromLocation || '-',
        to_location_name: detail.toLocationName || detail.toLocation || '-',
        status: getStatusText(detail.status) || '-',
        operator: detail.operator || detail.creator || '',
        remark: detail.remark || detail.remarks || '',
        print_time: new Date().toLocaleString(),
        items: (detail.items || []).map((item, index) => ({
          index: index + 1,
          material_code: item.materialCode || '-',
          material_name: item.materialName || '-',
          specification: item.specification || item.specs || '-',
          quantity: item.quantity ?? '-',
          unit_name: item.unitName || item.unit || '-',
          remark: item.remark || item.remarks || '',
        })),
      });

      pages.push(page);
    }

    printService.previewDocument(pages.join('<div class="page-break"></div>'));
  } catch (error) {
    console.error('批量打印调拨单失败:', error);
    ElMessage.error('批量打印调拨单失败');
  }
};

// 批量删除调拨单
const batchDeleteTransfers = async () => {
  // 筛选出可以删除的调拨单（草稿状态）
  const deletableTransfers = selectedTransfers.value.filter((item) => item.status === 'draft');

  if (deletableTransfers.length === 0) {
    ElMessage.warning('选中的调拨单中没有可删除的项（只能删除草稿状态的调拨单）');
    return;
  }

  try {
    await ElMessageBox.confirm(
      `确定要删除选中的 ${deletableTransfers.length} 个草稿调拨单吗？此操作不可逆。`,
      '警告',
      {
        confirmButtonText: '确定',
        cancelButtonText: '取消',
        type: 'warning',
      }
    );

    const ids = deletableTransfers.map((item) => item.id);

    try {
      await inventoryApi.batchDeleteTransfers(ids);
    } catch (error) {
      console.error('批量删除调拨单失败:', error);
      ElMessage.error('批量删除失败: ' + (getApiErrorMessage(error, '未知错误')));
      return;
    }

    ElMessage.success(`成功删除 ${deletableTransfers.length} 个调拨单`);
    await loadTransferList();
    loadTransferStats();
  } catch (error) {
    if (error !== 'cancel') {
      console.error('批量删除调拨单失败:', error);
      ElMessage.error('批量删除调拨单失败');
    }
  }
};
</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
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
  width: calc(100% - 120px);
}

/* 主区域管理样式删除 */

/* 物料选择下拉框样式优化 */
.el-select .el-input {
  width: 100%;
}

.el-select-dropdown__item {
  height: auto;
  line-height: 1.4;
  padding: 8px 20px;
}

/* 物料编码显示样式 */
.material-code-display {
  font-family: var(--font-ui);
  font-size: 12px;
  color: var(--color-text-regular);
  word-break: break-all;
  margin-top: 4px;
  padding: 2px 4px;
  background-color: var(--color-bg-hover);
  border-radius: 3px;
}

/* 表格列宽度优化 */
.el-table .cell {
  word-break: break-word;
}

/* 下拉选项样式 */
.material-option {
  display: flex;
  justify-content: space-between;
  align-items: center;
  width: 100%;
  min-height: 24px;
}

.material-option .code {
  font-weight: bold;
  color: var(--color-primary);
  font-family: var(--font-ui);
  font-size: 13px;
  min-width: 80px;
  flex-shrink: 0;
}

.material-option .name {
  color: var(--color-text-secondary);
  font-size: 12px;
  margin-left: 8px;
  flex: 1;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 200px;
}

/* 确保下拉框选项有足够的宽度 */
.el-select-dropdown {
  min-width: 300px !important;
}

.el-select-dropdown__item {
  padding: 8px 12px !important;
  line-height: 1.4 !important;
  height: auto !important;
}

.operation-dropdown {
  margin-right: 0;
}

.batch-actions {
  position: absolute;
  right: 20px;
  top: 20px;
}

.table-toolbar {
  margin-bottom: 10px;
}

:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
