<!--
/**
 * InventoryCheck.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page inventory-check-container">
    <PageHeader title="库存盘点" subtitle="管理库存盘点与差异处理">
      <template #actions>
<el-button type="primary" :icon="Plus" v-permission="'inventory:check:create'" @click="openCheckDialog()">新建盘点单</el-button>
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
          <el-input v-model="searchForm.materialName" placeholder="物料名称" clearable @keyup.enter="handleSearch"></el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="盘点单号">
          <el-input  v-model="searchForm.checkNo" placeholder="请输入盘点单号" clearable ></el-input>
        </el-form-item>
        <el-form-item label="盘点状态">
          <el-select  v-model="searchForm.status" placeholder="请选择状态" clearable>
            <el-option v-for="item in statusOptions" :key="item.value" :label="item.label" :value="item.value"></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="盘点类型">
          <el-select  v-model="searchForm.checkType" placeholder="请选择盘点类型" clearable>
            <el-option v-for="item in checkTypeOptions" :key="item.value" :label="item.label" :value="item.value"></el-option>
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
    </FinanceQueryCard>

    <el-alert v-if="statisticsError" :title="statisticsError" type="warning" :closable="false" show-icon class="mb-md" />
    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : checkStats.total ?? 0 }}</div>
        <div class="stat-label">盘点单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : checkStats.inProgressCount ?? 0 }}</div>
        <div class="stat-label">进行中盘点</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : checkStats.completedCount ?? 0 }}</div>
        <div class="stat-label">已完成盘点</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : formatReportedMetric(checkStats.accuracyRate, formatPercent) }}</div>
        <div class="stat-label">库存准确率</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ statisticsError ? '—' : formatReportedMetric(checkStats.profitLossAmount, formatCurrency) }}</div>
        <div class="stat-label">盘盈盘亏金额</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="库存盘点管理" :loading="loading" :batch-actions="batchActions" :batch-loading="checkDetailBusy" :batch-refresh="refreshBatchChecks"
        ref="checkTableRef"
        v-loading="loading"
        :data="checkList"
        border
        class="table-row-click w-full"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewCheck(row.id))">
        <el-table-column prop="checkNo" label="盘点单号" min-width="120" show-overflow-tooltip></el-table-column>
        <el-table-column prop="checkDate" label="盘点日期" min-width="110"></el-table-column>
        <el-table-column prop="checkType" label="盘点类型" min-width="110">
          <template #default="scope">
            <el-tag size="small" :type="getCheckTypeType(scope.row.checkType)">
              {{ getCheckTypeText(scope.row.checkType) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="warehouse" label="仓库/库区" min-width="150" show-overflow-tooltip></el-table-column>
        <el-table-column prop="itemCount" label="盘点物料数" min-width="100"></el-table-column>
        <el-table-column prop="status" label="状态" min-width="100">
          <template #default="scope">
            <el-tag :type="getStatusType(scope.row.status)">{{ getStatusText(scope.row.status) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="creatorName" label="创建人" min-width="100">
          <template #default="{ row }">
            {{ row.creatorName || row.creatorRealName || row.creator || '-' }}
          </template>
        </el-table-column>
        <el-table-column label="盘点结果" min-width="100">
          <template #default="scope">
            <span v-if="scope.row.status === 'completed'">
              {{ scope.row.profitLoss > 0 ? '盘盈' : (scope.row.profitLoss < 0 ? '盘亏' : (scope.row.hasDiscrepancy ? '有盈亏差异' : '无差异')) }}
            </span>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <template #actions="scope">
            <TableRowActions>

              <el-button
                size="small"
                v-permission="'inventory:check:update'"
                @click="editCheck(scope.row.id)"
                v-if="['draft', 'in_progress'].includes(scope.row.status)"
              >
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-dropdown v-if="scope.row.status !== 'cancelled' && scope.row.status !== 'completed'" trigger="click" placement="bottom" class="operation-dropdown">
                <el-button size="small" type="success">
                  更多<el-icon class="el-icon--right"><ArrowDown /></el-icon>
                </el-button>
                <template #dropdown>
                  <el-dropdown-menu>
                    <el-dropdown-item v-if="scope.row.status === 'draft' && authStore.hasPermission('inventory:check:update')" @click="updateStatus(scope.row.id, 'in_progress')">开始盘点</el-dropdown-item>
                    <el-dropdown-item v-if="scope.row.status === 'in_progress' && authStore.hasPermission('inventory:check:update')" @click="updateStatus(scope.row.id, 'pending')">提交盘点结果</el-dropdown-item>
                    <el-dropdown-item v-if="['draft', 'in_progress', 'pending'].includes(scope.row.status) && authStore.hasPermission('inventory:check:update')" @click="updateStatus(scope.row.id, 'cancelled')">取消盘点</el-dropdown-item>
                    <el-dropdown-item v-if="scope.row.status === 'draft' && authStore.hasPermission('inventory:check:delete')" @click="deleteCheck(scope.row.id)" divided>删除</el-dropdown-item>
                  </el-dropdown-menu>
                </template>
              </el-dropdown>
              <el-button
                size="small"
                type="warning"
                v-permission="'inventory:stock:adjust'"
                @click="adjustInventory(scope.row.id)"
                v-if="scope.row.status === 'pending'"
              >调整库存</el-button>
            </TableRowActions>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.currentPage"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>
    <!-- 新建/编辑盘点单对话框 -->
    <AppDialog :loading="checkDialogLoading"
      v-model="checkDialogVisible"
      :title="dialogType === 'create' ? '新建盘点单' : '编辑盘点单'"
      mode="form"
      wide
      custom-class="check-dialog"
      :close-on-press-escape="!submitting"
      :show-close="!submitting"
      :before-close="done => { if (!submitting) done() }"
    >
      <div :aria-busy="checkDialogLoading">
      <el-form @submit.prevent="submitCheckForm" ref="checkFormRef" :model="checkForm" :rules="checkRules" :disabled="submitting || checkDialogLoading" label-width="100px">
        <el-row :gutter="20">
          <el-col :span="8">
            <el-form-item label="盘点日期" prop="checkDate">
              <el-date-picker
                v-model="checkForm.checkDate"
                type="date"
                placeholder="选择盘点日期"
                value-format="YYYY-MM-DD"
                :disabled="dialogType === 'edit' && checkForm.status !== 'draft'"
                class="w-full"
              ></el-date-picker>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="盘点类型" prop="checkType">
              <el-select
                v-model="checkForm.checkType"
                :disabled="dialogType === 'edit'"
                placeholder="选择盘点类型"
                class="w-full"
              >
                <el-option
                  v-for="item in checkTypeOptions"
                  :key="item.value"
                  :label="item.label"
                  :value="item.value"
                ></el-option>
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="8">
            <el-form-item label="仓库/库区" prop="warehouseId">
              <el-select
                v-model="checkForm.warehouseId"
                :disabled="dialogType === 'edit'"
                placeholder="选择仓库/库区"
                class="w-full"
                filterable
                @change="handleWarehouseChange"
              >
                <el-option
                  v-for="item in warehouseOptions"
                  :key="item.id"
                  :label="item.name"
                  :value="item.id"
                ></el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="center">物料明细</el-divider>

        <el-alert v-if="dialogType === 'edit'" title="账面数量和盘点范围已固定，可填写实盘数量及备注。" type="info" :closable="false" />
        <div v-if="dialogType === 'create'" class="action-bar">
          <el-radio-group v-model="selectionType" size="small" style="margin-right: 15px;">
            <el-radio-button value="manual" :disabled="['full', 'warehouse'].includes(checkForm.checkType)">手动选择</el-radio-button>
            <el-radio-button value="auto">自动加载</el-radio-button>
          </el-radio-group>

          <template v-if="selectionType === 'manual'">
            <el-button type="primary" @click="addCheckItem" size="small">
              <el-icon><Plus /></el-icon> 添加物料
            </el-button>
          </template>
          <template v-else>
            <el-button type="success" @click="loadWarehouseItems" size="small" :disabled="!checkForm.warehouseId">
              <el-icon><RefreshRight /></el-icon> 加载库存物料
            </el-button>
          </template>
        </div>

        <!-- 物料表格 -->
        <el-table
          :data="checkForm.items"
          border
          style="width: 100%; margin-top: 15px;"
        >
          <el-table-column type="index" label="序号" width="50"></el-table-column>
          <el-table-column label="物料编码" min-width="120">
            <template #default="scope">
              <template v-if="dialogType === 'create' && selectionType === 'manual'">
                <el-select
                  v-model="scope.row.materialId"
                  placeholder="选择或搜索物料"
                  class="w-full"
                  filterable
                  remote
                  reserve-keyword
                  :remote-method="debouncedSearchMaterials"
                  :loading="loadingMaterials"
                  @focus="handleMaterialSelectFocus"
                  @change="(val) => handleMaterialChange(val, scope.$index)"
                >
                  <el-option
                    v-for="item in materialOptions"
                    :key="item.id"
                    :label="`${item.code} - ${item.name}`"
                    :value="item.id"
                  ></el-option>
                </el-select>
              </template>
              <span v-else>{{ scope.row.materialCode }}</span>
            </template>
          </el-table-column>
          <el-table-column label="物料名称" prop="materialName" min-width="140"></el-table-column>
          <el-table-column label="规格型号" prop="specification" min-width="120"></el-table-column>
          <el-table-column label="账面数量" prop="bookQuantity" min-width="100"></el-table-column>
          <el-table-column label="实盘数量" min-width="120">
            <template #default="scope">
              <el-input-number
                v-model="scope.row.actualQuantity"
                :min="0"
                class="w-full"
              ></el-input-number>
            </template>
          </el-table-column>
          <el-table-column label="单位" prop="unitName" min-width="80"></el-table-column>
          <el-table-column label="盈亏数量" min-width="110">
            <template #default="scope">
              <span :class="getDiffClass(scope.row.bookQuantity, scope.row.actualQuantity)">
                {{ getDiff(scope.row.bookQuantity, scope.row.actualQuantity) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="备注" min-width="150">
            <template #default="scope">
              <el-input v-model="scope.row.remarks" placeholder="备注"></el-input>
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="80" v-if="dialogType === 'create' && selectionType === 'manual'" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="scope">
              <el-button
                type="danger"
                size="small"
                circle
                @click="removeCheckItem(scope.$index)" aria-label="移除盘点明细"
              >
                <el-icon><Delete /></el-icon>
              </el-button>
            </template>
          </el-table-column>
        </el-table>

        <el-divider></el-divider>

        <el-form-item label="备注" prop="remarks">
          <el-input
            v-model="checkForm.remarks"
            type="textarea"
            :rows="3"
            placeholder="请输入备注信息"
          ></el-input>
        </el-form-item>
      </el-form>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button :disabled="submitting" @click="checkDialogVisible = false">取消</el-button>
          <el-button v-permission="dialogType === 'create' ? 'inventory:check:create' : 'inventory:check:update'" type="primary" @click="submitCheckForm" :loading="submitting" :disabled="checkDialogLoading || materialStockPending > 0">保存</el-button>
        </div>
      </template>
        </AppDialog>
    <!-- 查看盘点单详情对话框 -->
    <AppDialog
      title="盘点单详情"
      v-model="viewDialogVisible"
      mode="view"
      content-width="wide"
      :detail-navigation="checkViewNavigation"
      :detail-source="checkTableRef"
      :detail-record="checkDetail.id ? checkDetail : null"
      :detail-loading="checkDetailBusy"
    >
      <div :aria-busy="detailLoading">
        <el-descriptions :column="3" border>
          <el-descriptions-item label="盘点单号">{{ checkDetail.checkNo || '-' }}</el-descriptions-item>
          <el-descriptions-item label="盘点日期">{{ checkDetail.checkDate || '-' }}</el-descriptions-item>
          <el-descriptions-item label="状态">
            <el-tag :type="getStatusType(checkDetail.status)">{{ getStatusText(checkDetail.status) }}</el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="盘点类型">
            <el-tag size="small" :type="getCheckTypeType(checkDetail.checkType)">
              {{ getCheckTypeText(checkDetail.checkType) }}
            </el-tag>
          </el-descriptions-item>
          <el-descriptions-item label="仓库/库区">{{ checkDetail.warehouse || '-' }}</el-descriptions-item>
          <el-descriptions-item label="创建人">{{ checkDetail.creatorName || checkDetail.creatorRealName || checkDetail.creator || '-' }}</el-descriptions-item>
          <el-descriptions-item label="备注" :span="3">{{ checkDetail.remarks || '无' }}</el-descriptions-item>
          <template v-if="checkDetail.status === 'completed'">
            <el-descriptions-item label="盘点结果">
              <el-tag :type="checkDetail.profitLoss > 0 ? 'success' : (checkDetail.profitLoss < 0 ? 'danger' : 'info')">
                {{ checkDetail.profitLoss > 0 ? '盘盈' : (checkDetail.profitLoss < 0 ? '盘亏' : (checkDetail.hasDiscrepancy ? '有盈亏差异' : '无差异')) }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="盈亏金额">{{ formatCurrency(checkDetail.profitLossAmount ?? 0) }}</el-descriptions-item>
            <el-descriptions-item label="完成时间">{{ formatDateTime(checkDetail.completedAt || checkDetail.updatedAt) || '-' }}</el-descriptions-item>
          </template>
        </el-descriptions>

        <h3 class="mt-20">物料明细</h3>
        <el-table :data="checkDetail.items || []" border table-layout="fixed" style="width: 100%; margin-top: 10px;">
          <el-table-column type="index" label="序号" width="50"></el-table-column>
          <el-table-column prop="materialCode" label="物料编码" min-width="120"></el-table-column>
          <el-table-column prop="materialName" label="物料名称" min-width="140"></el-table-column>
          <el-table-column prop="specification" label="规格型号" min-width="120"></el-table-column>
          <el-table-column prop="bookQuantity" label="账面数量" min-width="100"></el-table-column>
          <el-table-column prop="actualQuantity" label="实盘数量" min-width="100"></el-table-column>
          <el-table-column prop="unitName" label="单位" min-width="80"></el-table-column>
          <el-table-column label="盈亏数量" min-width="100">
            <template #default="scope">
              <span :class="getDiffClass(scope.row.bookQuantity, scope.row.actualQuantity)">
                {{ getDiff(scope.row.bookQuantity, scope.row.actualQuantity) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="remarks" label="备注" min-width="150"></el-table-column>
        </el-table>

        <InventoryApprovalPanel
          v-if="checkDetail.id || checkDetail.checkNo"
          source-type="check"
          :active="viewDialogVisible && !detailLoading"
          :source-id="checkDetail.id"
          :source-no="checkDetail.checkNo"
          :prefetched="prefetchedCheckApproval"
          @changed="handleCheckApprovalChanged"
        />
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="viewDialogVisible = false">关闭</el-button>
        </div>
      </template>
    </AppDialog>
    <!-- 调整库存确认对话框 -->
    <AppDialog
      v-model="adjustDialogVisible"
      title="库存调整确认"
      mode="form"
      wide
    >
      <div>
        <p>确认要根据盘点结果调整库存吗？</p>
        <p>盘点单号：{{ adjustingCheck.checkNo }}</p>
        <p>盘点结果：<span :class="{ 'profit-text': adjustingCheck.profitLoss > 0, 'loss-text': adjustingCheck.profitLoss < 0 }">{{ adjustingCheck.profitLoss > 0 ? '盘盈' : (adjustingCheck.profitLoss < 0 ? '盘亏' : (adjustingCheck.hasDiscrepancy ? '有盈亏差异' : '无差异')) }}</span></p>
        <p>调整数量：{{ adjustingCheck.itemCount ?? (adjustingCheck.items?.length || 0) }} 种物料</p>
      </div>
      <template #footer>
        <div class="dialog-footer">
          <el-button @click="adjustDialogVisible = false">取消</el-button>
          <el-button type="warning" @click="confirmAdjustInventory" :loading="adjusting">确认调整</el-button>
        </div>
      </template>
        </AppDialog>
  </div>
</template>
<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { parsePaginatedData, parseListData, parseResponseData } from '@/utils/responseParser';
import { useListDetailNavigation } from '@/composables/useListDetailNavigation';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { ref, reactive, onMounted, computed, watch } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import { Plus, ArrowDown, Delete, RefreshRight, Edit } from '@element-plus/icons-vue';
import { inventoryApi, baseDataApi } from '@/api';
import { SEARCH_CONFIG, searchMaterials, mapMaterialData } from '@/utils/searchConfig';
import { getCurrentDate, formatDateTime } from '@/utils/helpers/dateUtils';
import { formatCurrency } from '@/utils/format';
import { useAuthStore } from '@/stores/auth';
import {
  INVENTORY_CHECK_STATUS_OPTIONS,
  getInventoryCheckStatusText,
  getInventoryCheckStatusColor
} from '@/constants/systemConstants';
import TableRowActions from '@/components/common/TableRowActions.vue';
import InventoryApprovalPanel from '@/components/inventory/InventoryApprovalPanel.vue';
import { preloadInventoryApprovalSnapshot } from '@/components/inventory/inventoryApprovalLoader';
// 权限store
const authStore = useAuthStore();
const pageRequests = usePageRequestScope({
  onResume: () => initializePage(),
  onLeave: () => {
    debouncedSearchMaterials.cancel();
    loading.value = false;
    loadingMaterials.value = false;
    checkDialogLoading.value = false;
    viewDialogVisible.value = false;
    checkDialogVisible.value = false;
    adjustDialogVisible.value = false;
    adjustmentLoading.value = false;
  }
});
// 权限计算属性
// 状态选项（使用统一常量）
const statusOptions = INVENTORY_CHECK_STATUS_OPTIONS;
// 盘点类型选项
const checkTypeOptions = [
  { value: 'warehouse', label: '仓库盘点' },
  { value: 'cycle', label: '周期盘点' },
  { value: 'random', label: '随机盘点' },
  { value: 'full', label: '全面盘点' },
  { value: 'special', label: '专项盘点' }
];
// 搜索表单
const searchForm = reactive({
  materialName: '',
  checkNo: '',
  status: '',
  checkType: '',
  date_range: []
});
// 分页配置
const pagination = reactive({
  currentPage: 1,
  pageSize: getThemeDefaultPageSize(10),
  total: 0
});
// 其他状态变量
const loading = ref(false);
const checkTableRef = ref(null);
const checkList = ref([]);
const {
  previousItem: previousViewCheck,
  nextItem: nextViewCheck,
  hasPrevious: hasPreviousViewCheck,
  hasNext: hasNextViewCheck,
  setCurrentItem: setCurrentViewCheck
} = useListDetailNavigation(checkList);
const materialOptions = ref([]); // 物料选项
const warehouseOptions = ref([]); // 仓库/库位选项
const dialogType = ref('create'); // 对话框类型：create-新建，edit-编辑
const checkDialogVisible = ref(false); // 盘点单对话框可见性
const viewDialogVisible = ref(false); // 查看对话框可见性
const adjustDialogVisible = ref(false); // 调整库存对话框可见性
const submitting = ref(false); // 提交中状态
const detailLoading = ref(false); // 详情加载状态
const checkDialogLoading = ref(false); // 盘点单弹窗加载状态
const adjusting = ref(false); // 调整库存状态
const adjustmentLoading = ref(false);
const checkActionBusy = ref(false);
const materialStockPending = ref(0);
const materialStockRequests = new WeakMap();
let detailRequestSequence = 0;
let detailLoadedForSession = false;
const checkDetailBusy = computed(() => loading.value || detailLoading.value ||
  checkDialogLoading.value || checkDialogVisible.value || submitting.value ||
  adjustmentLoading.value || adjustDialogVisible.value || adjusting.value || checkActionBusy.value);
const selectionType = ref('manual'); // 物料选择方式：manual-手动，auto-自动
// 表单引用
const checkFormRef = ref(null);
// 盘点单表单
const checkForm = reactive({
  id: '',
  status: 'draft',
  checkDate: getCurrentDate(),
  checkType: 'cycle',
  warehouseId: '',
  remarks: '',
  items: []
});
// 盘点单详情
const checkDetail = ref({});
const prefetchedCheckApproval = ref(null);
// 正在调整的盘点单
const adjustingCheck = ref({});
// 表单验证规则
const checkRules = {
  checkDate: [{ required: true, message: '请选择盘点日期', trigger: 'change' }],
  checkType: [{ required: true, message: '请选择盘点类型', trigger: 'change' }],
  warehouseId: [{ required: true, message: '请选择仓库/库区', trigger: 'change' }]
};
watch(() => checkForm.checkType, type => {
  if (dialogType.value === 'create' && ['full', 'warehouse'].includes(type)) {
    selectionType.value = 'auto';
    checkForm.items = [];
  }
});
// 盘点单统计数据
const checkStats = ref({
  total: 0,
  inProgressCount: 0,
  completedCount: 0,
  accuracyRate: null,
  profitLossAmount: null
});
const statisticsError = ref('');
const formatReportedMetric = (value, formatter = number => number) => {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '')
    return '—';
  const number = Number(value);
  return Number.isFinite(number) ? formatter(number) : '—';
};
// 获取状态文本
const getStatusText = (status) => {
  return getInventoryCheckStatusText(status) || status || '未知';
};
// 获取状态类型
const getStatusType = (status) => {
  return getInventoryCheckStatusColor(status) || 'info';
};
// 获取盘点类型文本
const getCheckTypeText = (type) => {
  return checkTypeOptions.find(item => item.value === type)?.label || type || '未知';
};
// 获取盘点类型颜色
const getCheckTypeType = (type) => {
  const fallback = {
    warehouse: 'primary',
    cycle: 'info',
    random: 'info',
    full: 'success',
    special: 'warning'
  };
  return fallback[type] || 'info';
};
// 格式化百分比
const formatPercent = (value) => {
  if (value === undefined || value === null) return '0%';
  return `${(value * 100).toFixed(2)}%`;
};
// 计算盈亏数量
const getDiff = (bookQuantity, actualQuantity) => {
  if (bookQuantity == null || actualQuantity == null || actualQuantity === '') return '—';
  const diff = Number((actualQuantity - bookQuantity).toFixed(6));
  return diff > 0 ? `+${diff}` : `${diff}`;
};
// 获取盈亏显示的CSS类
const getDiffClass = (bookQuantity, actualQuantity) => {
  if (bookQuantity == null || actualQuantity == null || actualQuantity === '') return '';

  const diff = actualQuantity - bookQuantity;
  if (diff > 0) return 'profit-text';
  if (diff < 0) return 'loss-text';
  return '';
};
// 查看盘点单
const viewCheck = async (id) => {
  if (!id) return;
  const request = ++detailRequestSequence;
  const keepDetail = detailLoadedForSession;
  const onPage = pageRequests.start('detail');
  if (!onPage()) return;
  const isCurrent = () => onPage() && request === detailRequestSequence && viewDialogVisible.value;
  viewDialogVisible.value = true;
  detailLoading.value = true;
  try {
    const response = await inventoryApi.getCheckDetail(id);
    if (!isCurrent()) return;
    const detailData = parseResponseData(response, {});
    const approvalSnapshot = await preloadInventoryApprovalSnapshot({
      canView: authStore.canViewInventoryApproval,
      user: authStore.user,
      revision: request,
      sourceType: 'check',
      sourceId: detailData?.id,
      sourceNo: detailData?.checkNo,
    });
    if (!isCurrent()) return;
    prefetchedCheckApproval.value = approvalSnapshot;
    checkDetail.value = detailData;
    setCurrentViewCheck({ id });
    detailLoadedForSession = true;
    const row = checkList.value.find(item => String(item.id) === String(id));
    if (row) {
      Object.assign(row, checkDetail.value);
      checkTableRef.value?.setCurrentRow?.(row);
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取盘点单详情失败:', error);
    ElMessage.error('获取盘点单详情失败');
    if (!keepDetail) viewDialogVisible.value = false;
  } finally {
    if (isCurrent()) detailLoading.value = false;
  }
};

watch(viewDialogVisible, visible => {
  if (!visible) { prefetchedCheckApproval.value = null; detailRequestSequence += 1; detailLoading.value = false; detailLoadedForSession = false; }
}, { flush: 'sync' });
watch(checkDialogVisible, visible => {
  if (!visible) { pageRequests.start('editor'); pageRequests.start('warehouseItems'); checkDialogLoading.value = false; }
}, { flush: 'sync' });

const handleViewPrevious = () => {
  if (!checkDetailBusy.value && previousViewCheck.value) viewCheck(previousViewCheck.value.id);
};

const handleViewNext = () => {
  if (!checkDetailBusy.value && nextViewCheck.value) viewCheck(nextViewCheck.value.id);
};

const checkViewNavigation = computed(() => ({
  hasPrevious: hasPreviousViewCheck.value,
  hasNext: hasNextViewCheck.value,
  loading: checkDetailBusy.value,
  previous: handleViewPrevious,
  next: handleViewNext
}));
// 编辑盘点单
const editCheck = async (id) => {
  if (submitting.value || !authStore.hasPermission('inventory:check:update')) return;
  const isCurrent = pageRequests.start('editor');
  if (!isCurrent()) return;
  dialogType.value = 'edit';
  checkDialogVisible.value = true;
  checkDialogLoading.value = true;
  try {
    await fetchMaterials();
    if (!isCurrent()) return;
    await fetchWarehouses();
    if (!isCurrent()) return;

    const response = await inventoryApi.getCheckDetail(id);
    if (!isCurrent()) return;
    const checkData = response.data;

    // 重置表单
    resetCheckForm();

    // 填充表单数据
    checkForm.id = checkData.id;
    checkForm.status = checkData.status;
    checkForm.checkDate = checkData.checkDate;
    checkForm.checkType = checkData.checkType;
    checkForm.warehouseId = checkData.locationId;
    checkForm.remarks = checkData.remarks || '';

    // 填充物料明细
    if (checkData.items && checkData.items.length > 0) {
      checkForm.items = checkData.items.map(item => ({
        id: item.id,
        materialId: item.materialId,
        materialCode: item.materialCode,
        materialName: item.materialName,
        specification: item.specification,
        bookQuantity: item.bookQuantity,
        actualQuantity: item.actualQuantity,
        unitId: item.unitId,
        unitName: item.unitName,
        remarks: item.remarks || ''
      }));
    }

    // 如果已有物料，设置为自动模式
    if (checkForm.items.length > 0) {
      selectionType.value = 'auto';
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取盘点单详情失败:', error);
    ElMessage.error('获取盘点单详情失败');
    checkDialogVisible.value = false;
  } finally {
    if (isCurrent()) checkDialogLoading.value = false;
  }
};
const refreshBatchChecks = () => Promise.all([loadCheckList(), loadCheckStats()]);
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'inventory:check:delete',
    canRun: row => row.status === 'draft', execute: row => inventoryApi.deleteCheck(row.id) },
  { key: 'adjust', label: '调整库存', type: 'warning', permission: 'inventory:stock:adjust',
    canRun: row => row.status === 'pending',
    description: '按每张盘点单已提交的盘盈、盘亏结果调整库存，请核对所选盘点单。',
    prepare: async row => {
      const response = await inventoryApi.getCheckDetail(row.id);
      return response.data || response;
    },
    execute: row => inventoryApi.adjustInventory(row.id) },
  ...[
    { key: 'start', label: '开始盘点', status: 'in_progress', states: ['draft'] },
    { key: 'submit', label: '提交盘点结果', status: 'pending', states: ['in_progress'] },
    { key: 'cancel', label: '取消盘点', status: 'cancelled', states: ['draft', 'in_progress', 'pending'], type: 'warning' }
  ].map(action => ({ ...action, type: action.type || 'success', permission: 'inventory:check:update',
    canRun: row => action.states.includes(row.status), execute: row => inventoryApi.updateCheckStatus(row.id, action.status) }))
];
// 更新盘点单状态
const updateStatus = async (id, status) => {
  if (checkActionBusy.value || !authStore.hasPermission('inventory:check:update')) return;
  checkActionBusy.value = true;
  try {
    await ElMessageBox.confirm(`确定要将盘点单状态更新为"${getStatusText(status)}"吗？`, '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    });

    await inventoryApi.updateCheckStatus(id, status);
    ElMessage.success('状态更新成功');
    await loadCheckList();
    await loadCheckStats();
    if (viewDialogVisible.value && String(checkDetail.value.id) === String(id)) await viewCheck(id);
  } catch (error) {
    if (error !== 'cancel') {
      console.error('更新盘点单状态失败:', error);
      ElMessage.error('更新盘点单状态失败');
    }
  } finally {
    checkActionBusy.value = false;
  }
};
// 删除盘点单
const deleteCheck = async (id) => {
  if (checkActionBusy.value || !authStore.hasPermission('inventory:check:delete')) return;
  checkActionBusy.value = true;
  try {
    await ElMessageBox.confirm('确定要删除该盘点单吗？此操作不可逆。', '警告', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    });

    await inventoryApi.deleteCheck(id);
    ElMessage.success('删除成功');
    if (viewDialogVisible.value && String(checkDetail.value.id) === String(id)) viewDialogVisible.value = false;
    await loadCheckList();
    await loadCheckStats();
  } catch (error) {
    if (error !== 'cancel') {
      console.error('删除盘点单失败:', error);
      ElMessage.error('删除盘点单失败');
    }
  } finally {
    checkActionBusy.value = false;
  }
};
// 处理搜索
const handleSearch = async () => {
  pagination.currentPage = 1;
  await loadCheckList();
};
// 重置搜索
const resetSearch = async () => {
  searchForm.materialName = '';
  searchForm.checkNo = '';
  searchForm.status = '';
  searchForm.checkType = '';
  searchForm.date_range = [];
  await handleSearch();
};
// 处理分页大小变化
const handleSizeChange = async (size) => {
  pagination.pageSize = Number(size);
  pagination.currentPage = 1;
  await loadCheckList();
};
// 处理页码变化
const handleCurrentChange = async (current) => {
  pagination.currentPage = Number(current);
  await loadCheckList();
};
// 打开新建盘点单对话框
const openCheckDialog = async () => {
  if (submitting.value || !authStore.hasPermission('inventory:check:create')) return;
  const isCurrent = pageRequests.start('editor');
  if (!isCurrent()) return;
  dialogType.value = 'create';
  resetCheckForm();
  selectionType.value = 'manual';
  checkDialogVisible.value = true;

  // 加载物料和仓库数据
  try {
    checkDialogLoading.value = true;
    await fetchMaterials();
    if (!isCurrent()) return;
    await fetchWarehouses();
  } catch (error) {
    if (!isCurrent()) return;
    console.error('加载基础数据失败:', error);
    ElMessage.error('加载基础数据失败');
  } finally {
    if (isCurrent()) checkDialogLoading.value = false;
  }
};
// 重置盘点单表单
const resetCheckForm = () => {
  if (checkFormRef.value) {
    checkFormRef.value.resetFields();
  }

  checkForm.id = '';
  checkForm.status = 'draft';
  checkForm.checkDate = getCurrentDate();
  checkForm.checkType = 'cycle';
  checkForm.warehouseId = '';
  checkForm.remarks = '';
  checkForm.items = [];
};
// 添加盘点物料
const addCheckItem = () => {
  if (submitting.value || dialogType.value !== 'create') return;
  checkForm.items.push({
    materialId: '',
    materialCode: '',
    materialName: '',
    specification: '',
    bookQuantity: 0,
    actualQuantity: 0,
    unitName: '',
    remarks: ''
  });
};
// 移除盘点物料
const removeCheckItem = (index) => {
  if (submitting.value || dialogType.value !== 'create') return;
  checkForm.items.splice(index, 1);
};
// 查询结果绑定物料对象和仓库，避免删行、换料或换仓后的旧响应覆盖新输入。
const handleMaterialChange = async (materialId, index) => {
  if (submitting.value || dialogType.value !== 'create') return;
  const item = checkForm.items[index];
  if (!item) return;
  item.materialId = materialId;
  const request = {};
  materialStockRequests.set(item, request);
  const warehouseId = checkForm.warehouseId;
  const material = materialOptions.value.find(m => String(m.id) === String(materialId));
  Object.assign(item, {
    materialCode: material?.code || '', materialName: material?.name || '',
    specification: material?.specification || material?.specs || '', unitId: material?.unitId,
    unitName: material?.unitName || '', bookQuantity: null, actualQuantity: null
  });
  if (!materialId || !warehouseId) return;
  const isCurrent = () => checkDialogVisible.value && checkForm.items.includes(item) &&
    materialStockRequests.get(item) === request && checkForm.warehouseId === warehouseId &&
    String(item.materialId) === String(materialId);
  materialStockPending.value += 1;
  try {
    const response = await inventoryApi.getMaterialStock(materialId, warehouseId);
    if (!isCurrent()) return;
    const data = parseResponseData(response, {});
    const quantity = Number(data.quantity ?? 0);
    if (!Number.isFinite(quantity)) throw new Error('库存数量无效');
    item.bookQuantity = quantity;
    // 查询期间已经手动填写的实盘数量不能被默认值覆盖。
    if (item.actualQuantity == null || item.actualQuantity === '') item.actualQuantity = Math.max(0, quantity);
  } catch (error) {
    if (!isCurrent()) return;
    ElMessage.error(getApiErrorMessage(error, '获取物料库存失败，请重新选择物料后重试'));
  } finally {
    materialStockPending.value -= 1;
  }
};
// 处理仓库变更
const handleWarehouseChange = async () => {
  if (submitting.value || dialogType.value !== 'create') return;
  // 自动加载的范围属于原仓库，切换仓库后必须重新加载。
  if (selectionType.value === 'auto') {
    checkForm.items = [];
    return;
  }
  await Promise.all(checkForm.items.map((item, index) => handleMaterialChange(item.materialId, index)));
};
// 加载仓库物料
const loadWarehouseItems = async () => {
  if (submitting.value || dialogType.value !== 'create') return;
  if (!checkForm.warehouseId) {
    ElMessage.warning('请先选择仓库/库区');
    return;
  }
  const onPage = pageRequests.start('warehouseItems');
  const warehouseId = checkForm.warehouseId;
  const isCurrent = () => onPage() && checkDialogVisible.value && checkForm.warehouseId === warehouseId;
  checkDialogLoading.value = true;
  try {
    const stockItems = [];
    let page = 1;
    let totalPages = 1;
    do {
      const response = await inventoryApi.getStocks({ locationId: warehouseId, page, limit: 100 });
      if (!isCurrent()) return;
      const result = parsePaginatedData(response, { enableLog: false, pageSize: 100 });
      stockItems.push(...result.list);
      totalPages = result.totalPages;
      page += 1;
    } while (page <= totalPages);
    checkForm.items = stockItems.map(item => {
      const quantity = Number(item.quantity ?? 0);
      return {
        materialId: item.materialId || item.id,
        materialCode: item.materialCode || item.code,
        materialName: item.materialName || item.name,
        specification: item.specification || item.specs || '',
        bookQuantity: Number.isFinite(quantity) ? quantity : null,
        actualQuantity: Number.isFinite(quantity) ? Math.max(0, quantity) : null,
        unitId: item.unitId, unitName: item.unitName || '', remarks: ''
      };
    });
    if (checkForm.items.length === 0) ElMessage.warning('所选仓库/库区没有库存物料');
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '加载仓库物料失败'));
  } finally {
    if (onPage()) checkDialogLoading.value = false;
  }
};
// 提交盘点单表单
const submitCheckForm = async () => {
  if (!checkFormRef.value || submitting.value || checkDialogLoading.value || materialStockPending.value > 0 || !checkDialogVisible.value) return;
  const mode = dialogType.value;
  if (!authStore.hasPermission(mode === 'create' ? 'inventory:check:create' : 'inventory:check:update')) return;
  const onPage = pageRequests.start('save');
  const id = checkForm.id;
  const isCurrent = () => onPage() && checkDialogVisible.value && mode === dialogType.value && checkForm.id === id;
  submitting.value = true;
  try {
    let valid;
    try { valid = await checkFormRef.value.validate(); } catch { return; }
    if (valid === false || !isCurrent()) return;
    if (!checkForm.items.length) {
      ElMessage.warning('请添加至少一种物料');
      return;
    }
    const materialIds = new Set();
    for (const [index, item] of checkForm.items.entries()) {
      const materialId = Number(item.materialId);
      if (!Number.isSafeInteger(materialId) || materialId <= 0 || materialIds.has(materialId)) {
        ElMessage.warning(`第${index + 1}行物料未选择或重复`);
        return;
      }
      materialIds.add(materialId);
      const raw = item.actualQuantity;
      if (raw == null || String(raw).trim() === '' || !Number.isFinite(Number(raw)) || Number(raw) < 0) {
        ElMessage.warning(`第${index + 1}行：请输入有效的非负实盘数量，未盘点不能留空保存`);
        return;
      }
      if (item.bookQuantity == null || !Number.isFinite(Number(item.bookQuantity))) {
        ElMessage.warning(`第${index + 1}行：库存尚未加载成功，请重新选择物料后核对`);
        return;
      }
      if (mode === 'edit' && !item.id) {
        ElMessage.warning('盘点范围已固定，请重新打开单据');
        return;
      }
    }
    const formData = {
      checkDate: checkForm.checkDate, checkType: checkForm.checkType,
      locationId: checkForm.warehouseId, remarks: checkForm.remarks,
      items: checkForm.items.map(item => ({
        ...(item.id ? { id: item.id } : {}), materialId: Number(item.materialId),
        bookQuantity: Number(item.bookQuantity), actualQuantity: Number(item.actualQuantity), remarks: item.remarks || ''
      }))
    };
    if (mode === 'create') await inventoryApi.createCheck(formData);
    else await inventoryApi.updateCheck(id, formData);
    ElMessage.success(mode === 'create' ? '盘点单创建成功' : '盘点单更新成功');
    if (isCurrent()) {
      checkDialogVisible.value = false;
      resetCheckForm();
    }
    await Promise.all([loadCheckList(), loadCheckStats()]);
    if (mode === 'edit' && viewDialogVisible.value && String(checkDetail.value.id) === String(id)) await viewCheck(id);
  } catch (error) {
    if (isCurrent()) ElMessage.error(getApiErrorMessage(error, '提交盘点单失败'));
  } finally {
    submitting.value = false;
  }
};
// 调整库存
const adjustInventory = async (id) => {
  if (!id || adjustmentLoading.value || adjusting.value || !authStore.hasPermission('inventory:stock:adjust')) return;
  const onPage = pageRequests.start('adjustment');
  const fromDetail = viewDialogVisible.value && String(checkDetail.value.id) === String(id);
  const detailContext = detailRequestSequence;
  const isCurrent = () => onPage() && (!fromDetail ||
    (viewDialogVisible.value && detailContext === detailRequestSequence && String(checkDetail.value.id) === String(id)));
  adjustmentLoading.value = true;
  try {
    // 获取盘点单详情
    try {
      const response = await inventoryApi.getCheckDetail(id);
      if (!isCurrent()) return;
      if (response && response.data) {
        adjustingCheck.value = response.data;
      } else {
        // 如果API调用失败，使用列表中已有的数据
        adjustingCheck.value = checkList.value.find(item => item.id === id);
      }

      // 打开确认对话框
      adjustDialogVisible.value = true;
    } catch (apiError) {
      if (!isCurrent()) return;
      console.error('获取盘点单详情API错误:', apiError);
      // 如果API调用失败，使用列表中已有的数据
      adjustingCheck.value = checkList.value.find(item => item.id === id);
      if (!adjustingCheck.value) {
        ElMessage.error('获取盘点单详情失败');
        return;
      }
      // 打开确认对话框
      adjustDialogVisible.value = true;
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取盘点单详情失败:', error);
    ElMessage.error('获取盘点单详情失败');
  } finally {
    if (onPage()) adjustmentLoading.value = false;
  }
};
// 确认调整库存
const confirmAdjustInventory = async () => {
  if (adjusting.value || !adjustingCheck.value?.id || !authStore.hasPermission('inventory:stock:adjust')) return;
  const id = adjustingCheck.value.id;
  try {
    adjusting.value = true;

    await inventoryApi.adjustInventory(id);

    ElMessage.success('库存调整成功');
    adjustDialogVisible.value = false;

    // 如果正在查看该盘点单，刷新详情
    if (viewDialogVisible.value && String(checkDetail.value.id) === String(id)) {
      await viewCheck(id);
    }

    await loadCheckList();
    await loadCheckStats();
  } catch (error) {
    console.error('调整库存失败:', error);
    ElMessage.error(getApiErrorMessage(error, '调整库存失败'));
  } finally {
    adjusting.value = false;
  }
};
const handleCheckApprovalChanged = async () => {
  const id = checkDetail.value.id;
  await loadCheckList();
  await loadCheckStats();
  if (id && viewDialogVisible.value && String(checkDetail.value.id) === String(id)) await viewCheck(id);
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
  } catch (error) {
    if (!isCurrent()) return;
    console.error('搜索物料失败:', error);
    materialOptions.value = [];
  } finally {
    if (isCurrent()) loadingMaterials.value = false;
  }
};
const debouncedSearchMaterials = debounce(searchProducts, SEARCH_CONFIG.SEARCH_DEBOUNCE_DELAY || 300);
const handleMaterialSelectFocus = () => {
  if (materialOptions.value.length === 0) {
    debouncedSearchMaterials('');
  }
};
// 获取初始物料列表 (替换原有全量加载)
const fetchMaterials = async () => {
  debouncedSearchMaterials('');
};
// ====== 物料搜索相关 (结束) ======
// 获取仓库列表
const fetchWarehouses = async () => {
  const isCurrent = pageRequests.start('warehouses');
  if (!isCurrent()) return;
  try {
    const response = await inventoryApi.getWarehouseLocations();
    if (!isCurrent()) return;
    warehouseOptions.value = parseListData(response, { enableLog: false });
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取仓库列表失败:', error);
    warehouseOptions.value = [];
  }
};
// 加载盘点单列表
const loadCheckList = async () => {
  const isCurrent = pageRequests.start('list');
  if (!isCurrent()) return;
  loading.value = true;
  try {
    // 构建检索参数
    const params = {
      page: pagination.currentPage,
      limit: pagination.pageSize,
      materialName: searchForm.materialName,
      checkNo: searchForm.checkNo,
      status: searchForm.status,
      checkType: searchForm.checkType
    };

    // 添加日期范围参数
    if (searchForm.date_range && searchForm.date_range.length === 2) {
      params.startDate = searchForm.date_range[0];
      params.endDate = searchForm.date_range[1];
    }

    try {
      // 尝试调用API获取数据
      const response = await inventoryApi.getCheckList(params);
      if (!isCurrent()) return;
      // 使用统一解析器处理分页数据
      const { list, total } = parsePaginatedData(response, { enableLog: false });
      checkList.value = list;
      pagination.total = Number(total);
    } catch (apiError) {
      if (!isCurrent()) return;
      console.error('调用API失败:', apiError);
      checkList.value = [];
      pagination.total = 0;
    }
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取盘点单列表失败:', error);
    ElMessage.error('获取盘点单列表失败');
    checkList.value = [];
    pagination.total = 0;
  } finally {
    if (isCurrent()) loading.value = false;
  }
};
// 加载盘点单统计数据
const loadCheckStats = async () => {
  const isCurrent = pageRequests.start('statistics');
  if (!isCurrent()) return;
  statisticsError.value = '';
  try {
    const response = await inventoryApi.getCheckStatistics();
    if (!isCurrent()) return;
    if (!response?.data || typeof response.data !== 'object' || Array.isArray(response.data))
      throw new Error('统计数据未返回');
    checkStats.value = response.data;
  } catch (error) {
    if (!isCurrent()) return;
    console.error('获取盘点单统计数据失败:', error);
    statisticsError.value = getApiErrorMessage(error, '盘点统计加载失败，请重新查询');
  }
};
// 页面加载完成后执行
const initializePage = async () => {
  const isCurrent = pageRequests.start('initialize');
  if (!isCurrent()) return;
  try {
    // 物料和仓库仅在打开新建/编辑弹窗时加载。
    await loadCheckList();
    if (!isCurrent()) return;
    await loadCheckStats();
  } catch (error) {
    if (!isCurrent()) return;
    console.error('页面初始化失败:', error);
    ElMessage.error('页面初始化失败');
  }
};
onMounted(initializePage);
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
}
.action-bar {
  margin-bottom: 15px;
  display: flex;
  align-items: center;
}
.profit-text {
  color: var(--color-success);
  font-weight: bold;
}
.loss-text {
  color: var(--color-danger);
  font-weight: bold;
}
.operation-btns .el-button {
  margin: 0;
  vertical-align: middle;
}
.operation-dropdown {
  margin-right: 0;
}
.operation-dropdown .el-button {
  margin: 0;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
