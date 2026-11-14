<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { handleTableRowView } from '@/utils/tableRowView'
import { formatDate } from '@/utils/helpers/dateUtils'
import { Download, Plus } from '@element-plus/icons-vue'
import { formatQuantity } from '@/utils/helpers/quantity'
import { PRODUCTION_PLAN_STATUS_OPTIONS } from '@/constants/systemConstants'
import { useProductionPlan } from './composables/useProductionPlan'

const {
  planFormKeydown,
  departmentOptions,
  loading,
  planList,
  searchForm,
  pagination,
  modalVisible,
  modalTitle,
  formRef,
  formData,
  planDetailVisible,
  planDetailLoading,
  planAction,
  currentPlan,
  planDetailTableRef,
  planDetailBusy,
  planDetailNavigation,
  planDetailTitle,
  modalLoading,
  planSaving,
  rules,
  planStats,
  searchPlans,
  resetSearch,
  handleSizeChange,
  handleCurrentChange,
  viewPlanDetail,
  handleExport,
  showCreateModal,
  handleProductChange,
  handleModalOk,
  handleModalCancel,
  handleEdit,
  handleDelete,
  handleCancelPlan,
  pushDownDialogVisible,
  pushDownPlan,
  pushDownQuantity,
  pushDownType,
  pushDownResultUnknown,
  pushDownPushedQuantity,
  pushDownRemainingQuantity,
  handlePushDown,
  confirmPushDown,
  updateEndDate,
  disableBeforeStartDate,
  getStatusType,
  getStatusText,
  getStatusClass,
  getPushedQuantity,
  getRemainingQuantity,
  canPushDownPlan,
  canEditPlan,
  canDeletePlan,
  canCancelPlan,
  getLevelTagType,
  getLevelTagClass,
  getSpecification,
  planBatchDialogVisible,
  planBatchOperation,
  planBatchEntries,
  planBatchAttempted,
  planBatchConfig,
  planBatchRunning,
  planBatchTitle,
  planBatchTargets,
  planBatchSummary,
  planBatchStatusText,
  planBatchStatusType,
  openPlanBatch,
  confirmPlanBatch,
  productOptions,
  loadingProducts,
  materialList,
  debouncedSearchProducts,
  handleProductSelectFocus,
  handleSelectVisibleChange,
  handlePasteSearch,
  handleQuantityInput,
  calculateMaterials,
  purchaseRequestStatus,
  handleCreatePurchaseRequest,
  getMaterialRequestStatus,
  shouldShowPurchaseButton,
  hasFormMaterialPurchaseActions,
  hasDetailMaterialPurchaseActions,
  getPurchaseButtonText,
  planBatchLoading,
} = useProductionPlan()

defineExpose({ purchaseRequestStatus })
</script>

<template>
  <div class="module-page production-plan-container"
    v-loading="planDetailLoading && !planDetailVisible"
    element-loading-text="正在加载计划详情">
    <PageHeader title="生产计划" subtitle="统筹产能排期与物料协调">
      <template #actions>
        <el-button type="primary" :icon="Plus" @click="showCreateModal" v-permission="'production:plans:create'">新建生产计划</el-button>
      </template>
    </PageHeader>

    <!-- 搜索区域 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchPlans"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="物料名称">
          <el-input
            v-model="searchForm.keyword"
            placeholder="物料名称"
            clearable
            @keyup.enter="searchPlans"
          />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="时间范围">
          <el-date-picker
            v-model="searchForm.dateRange"
            type="daterange"
            range-separator="至"
            start-placeholder="开始日期"
            end-placeholder="结束日期"
            format="YYYY-MM-DD"
            value-format="YYYY-MM-DD"
            clearable
          />
        </el-form-item>
        <el-form-item label="状态">
          <el-select v-model="searchForm.status" placeholder="状态" clearable>
            <el-option
              v-for="option in PRODUCTION_PLAN_STATUS_OPTIONS"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="分配部门">
          <el-select
            v-model="searchForm.departmentId"
            placeholder="分配部门"
            clearable
            filterable
          >
            <el-option
              v-for="dept in departmentOptions"
              :key="dept.id"
              :label="dept.name"
              :value="dept.id"
            />
          </el-select>
        </el-form-item>
      </template>
      <template #actions>
          <el-button type="success" @click="handleExport" v-permission="'production:plans:export'">
            <el-icon><Download /></el-icon> 导出
          </el-button>
      </template>
    </FinanceQueryCard>

    <!-- 统计信息 -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.total || 0 }}</div>
        <div class="stat-label">计划总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.draft || 0 }}</div>
        <div class="stat-label">草稿</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ (planStats.preparing || 0) + (planStats.materialIssued || 0) }}</div>
        <div class="stat-label">备料/发料</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.inProgress || 0 }}</div>
        <div class="stat-label">生产中</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.inspection || 0 }}</div>
        <div class="stat-label">待检验</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ planStats.completed || 0 }}</div>
        <div class="stat-label">已完成</div>
      </el-card>
    </div>

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable ref="planDetailTableRef" title="生产计划管理" :loading="planDetailBusy"
        :data="planList"
        border
        class="table-row-click w-full"
        v-loading="loading"
        row-key="id"

      @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewPlanDetail(row))">
        <el-table-column prop="code" label="计划编号" width="120"></el-table-column>
        <el-table-column prop="departmentName" label="分配部门" width="110">
          <template #default="{ row }">{{ row.departmentName || '未分配' }}</template>
        </el-table-column>
        <el-table-column prop="contractCode" label="合同编码" width="110">
          <template #default="scope">
            {{ scope.row.contractCode || '-' }}
          </template>
        </el-table-column>
        <el-table-column prop="productCode" label="物料编码" width="130"></el-table-column>
        <el-table-column prop="productName" label="产品名称" width="140"></el-table-column>
        <el-table-column prop="specification" label="型号规格" width="160">
          <template #default="scope">
            <!-- 优先使用specification字段，然后才是specs字段 -->
            <el-tooltip
              v-if="getSpecification(scope.row)"
              class="box-item"
              effect="dark"
              :content="getSpecification(scope.row)"
              placement="top-start"
            >
              <span class="specs-text">{{ getSpecification(scope.row) }}</span>
            </el-tooltip>
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="开始日期" width="100">
          <template #default="scope">
            <template v-if="scope.row.startDate">
              {{ formatDate(scope.row.startDate) }}
            </template>
            <el-tag v-else size="small" type="warning">待排程</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="结束日期" width="100">
          <template #default="scope">
            <template v-if="scope.row.endDate">
              {{ formatDate(scope.row.endDate) }}
            </template>
            <span v-else>—</span>
          </template>
        </el-table-column>
        <el-table-column label="客户交期" width="110">
          <template #default="scope">
            <template v-if="scope.row.deliveryDate">
              <span>{{ formatDate(scope.row.deliveryDate) }}</span>
              <el-tag
                v-if="scope.row.endDate && new Date(scope.row.endDate) > new Date(scope.row.deliveryDate)"
                size="small"
                type="danger"
                class="ml-4"
              >
                超{{ Math.ceil((new Date(scope.row.endDate) - new Date(scope.row.deliveryDate)) / 86400000) }}天
              </el-tag>
              <el-tag
                v-else-if="scope.row.endDate"
                size="small"
                type="success"
                class="ml-4"
              >OK</el-tag>
            </template>
            <span v-else class="text-secondary">—</span>
          </template>
        </el-table-column>
        <el-table-column label="计划数量" width="80">
          <template #default="scope">
            {{ formatQuantity(scope.row.quantity) }}
          </template>
        </el-table-column>
        <el-table-column label="已下推" width="70">
          <template #default="scope">
            <span class="text-success">
              {{ getPushedQuantity(scope.row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="剩余" width="65">
          <template #default="scope">
            <span class="text-primary font-weight-600">
              {{ getRemainingQuantity(scope.row) }}
            </span>
          </template>
        </el-table-column>
        <el-table-column label="状态" width="91">
          <template #default="scope">
            <el-tag
              :type="getStatusType(scope.row.status)"
              :class="getStatusClass(scope.row.status)"
            >
              {{ getStatusText(scope.row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="库存" width="82">
          <template #default="scope">
            <div v-if="scope.row.status !== 'completed'">
              <el-tag v-if="scope.row.materialStockStatus === 'shortage'" type="danger">
                缺料
              </el-tag>
              <el-tag v-else-if="scope.row.materialStockStatus === 'sufficient'" type="success">
                充足
              </el-tag>
              <el-tag v-else type="info">
                未知
              </el-tag>
            </div>
          </template>
        </el-table-column>
        <template #actions="scope">
            <div class="table-actions">

              <el-button
                v-if="canEditPlan(scope.row)"
                size="small"
                type="primary"
                @click="handleEdit(scope.row)"
                v-permission="'production:plans:update'"
              >
                编辑
              </el-button>
              <el-popconfirm
                v-if="canDeletePlan(scope.row)"
                title="确认删除此生产计划？"
                @confirm="handleDelete(scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="danger" v-permission="'production:plans:delete'">删除</el-button>
                </template>
              </el-popconfirm>
              <el-button
                v-if="canPushDownPlan(scope.row)"
                size="small"
                type="success"
                @click="handlePushDown(scope.row)"
                v-permission="'production:plans:pushdown'"
              >
                下推
              </el-button>
              <el-popconfirm
                v-if="canCancelPlan(scope.row)"
                title="确认取消此生产计划？"
                @confirm="handleCancelPlan(scope.row)"
              >
                <template #reference>
                  <el-button size="small" type="warning" v-permission="'production:plans:cancel'">取消</el-button>
                </template>
              </el-popconfirm>
            </div>
          </template>
        <template #batch-actions="{ rows }">
          <el-button
            v-permission="'production:plans:delete'"
            size="small"
            type="danger"
            :disabled="!rows.some(canDeletePlan)"
            @click="openPlanBatch('delete', rows)"
          >批量删除</el-button>
          <el-button
            v-permission="'production:plans:pushdown'"
            size="small"
            type="success"
            :disabled="!rows.some(canPushDownPlan)"
            @click="openPlanBatch('pushdown', rows)"
          >批量下推</el-button>
          <el-button
            v-permission="'production:plans:cancel'"
            size="small"
            type="warning"
            :disabled="!rows.some(canCancelPlan)"
            @click="openPlanBatch('cancel', rows)"
          >批量取消</el-button>
        </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
          :current-page="pagination.currentPage"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :page-size="pagination.pageSize"
          :small="false"
          :disabled="false"
          :background="true"
          layout="total, sizes, prev, pager, next, jumper"
          :total="pagination.total"
        >
        </el-pagination>
      </div>
    </el-card>

    <!-- 对话框 -->
    <AppDialog
      v-model="modalVisible"
      :title="modalTitle"
      mode="form"
      wide
      @close="handleModalCancel"
      :close-on-press-escape="!planSaving"
      :show-close="!planSaving"
      :before-close="done => { if (!planSaving) done() }"
      :loading="modalLoading"
    >
      <div :aria-busy="modalLoading" class="min-h-form">
      <el-form
        ref="formRef"
        :model="formData"
        :rules="rules"
        :disabled="planSaving"
        @submit.prevent="handleModalOk"
        label-width="100px"
        @keydown="planFormKeydown"
      >
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="计划编号" prop="code">
              <el-input
                v-model="formData.code"
                placeholder="请输入计划编号或留空自动生成"
                :disabled="modalTitle === '编辑生产计划'"
                :readonly="modalTitle === '编辑生产计划'"
                class="w-full"
              />
              <small v-if="modalTitle === '编辑生产计划'" class="text-muted">
                编辑模式下不能修改计划编号
              </small>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="计划日期" prop="startDate">
              <el-date-picker
                v-model="formData.startDate"
                type="date"
                placeholder="可选，排程后自动回填"
                class="w-full"
                @change="updateEndDate"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="物料编码" prop="productId">
              <el-select
                v-model="formData.productId"
                placeholder="请选择产品或输入关键词搜索"
                filterable
                remote
                reserve-keyword
                default-first-option
                :remote-method="debouncedSearchProducts"
                :loading="loadingProducts"
                class="w-full"
                @change="handleProductChange"
                @focus="handleProductSelectFocus"
                @visible-change="handleSelectVisibleChange"
                @paste="handlePasteSearch"
                clearable
                no-data-text="没有找到匹配的产品"
                loading-text="搜索中..."
                no-match-text="没有匹配的选项"
              >
                <el-option
                  v-for="product in productOptions"
                  :key="product.id"
                  :label="product.code + ' - ' + product.name"
                  :value="product.id"
                  :disabled="!product.hasBom"
                >
                  <span :class="{ 'no-bom': !product.hasBom }">{{ product.code }} - {{ product.name }}</span>
                  <el-tag v-if="!product.hasBom" type="danger" size="small" class="ml-sm">
                    无BOM
                  </el-tag>
                </el-option>
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="计划名称" prop="name">
              <el-input v-model="formData.name" placeholder="请输入计划名称" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="分配部门" prop="departmentId">
              <el-select v-model="formData.departmentId" placeholder="选择负责部门" filterable clearable class="w-full">
                <el-option
                  v-for="dept in departmentOptions"
                  :key="dept.id"
                  :label="dept.name"
                  :value="dept.id"
                />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="合同编码">
              <el-input v-model="formData.contractCode" placeholder="关联合同编码" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="结束日期" prop="endDate">
              <el-date-picker
                v-model="formData.endDate"
                type="date"
                placeholder="可选，排程后自动回填"
                class="w-full"
                :disabled-date="disableBeforeStartDate"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="客户交期" prop="deliveryDate" :required="modalTitle === '新建生产计划'">
              <el-date-picker
                v-model="formData.deliveryDate"
                type="date"
                placeholder="必填：客户要求的交货日期"
                class="w-full"
              />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="计划数量" prop="quantity">
              <el-input
                v-model="formData.quantity"
                type="text"
                maxlength="20"
                inputmode="decimal"
                class="w-full"
                placeholder="请输入"
                @input="handleQuantityInput"
                @change="calculateMaterials"
              />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="center">原材料需求</el-divider>
        <el-table
          :data="materialList"
          border
          class="w-full"
        >
          <el-table-column label="层级" width="70">
            <template #default="scope">
              <el-tag size="small" :type="getLevelTagType(scope.row.level)" :class="getLevelTagClass(scope.row.level)">L{{ scope.row.level || 1 }}</el-tag>
            </template>
          </el-table-column>

          <el-table-column prop="code" label="物料编码" width="120" />
          <el-table-column label="物料名称" width="180">
            <template #default="scope">
              <el-tooltip
                v-if="scope.row.name"
                class="box-item"
                effect="dark"
                :content="scope.row.name"
                placement="top-start"
              >
                <span class="specs-text text-nowrap">{{ scope.row.name }}</span>
              </el-tooltip>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column label="规格型号" width="276">
            <template #default="scope">
              <el-tooltip
                v-if="getSpecification(scope.row)"
                class="box-item"
                effect="dark"
                :content="getSpecification(scope.row)"
                placement="top-start"
              >
                <span class="specs-text text-nowrap">{{ getSpecification(scope.row) }}</span>
              </el-tooltip>
              <span v-else>-</span>
            </template>
          </el-table-column>
          <el-table-column label="需求" width="80">
            <template #default="scope">
              {{ formatQuantity(scope.row.requiredQuantity || 0) }}
            </template>
          </el-table-column>
          <el-table-column prop="unit" label="单位" width="55" />
          <el-table-column label="当前库存" width="110">
            <template #default="scope">
              <span :class="{ 'text-danger': (scope.row.stockQuantity || 0) < (scope.row.requiredQuantity || 0) }">
                {{ formatQuantity(scope.row.stockQuantity || 0) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column v-if="hasFormMaterialPurchaseActions" label="操作" min-width="80" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="scope">
              <el-button
                v-if="shouldShowPurchaseButton(scope.row) && currentPlan && currentPlan.status !== 'completed'"
                v-permission="'purchase:requisitions:create'"
                :type="getMaterialRequestStatus(scope.row) ? 'success' : 'primary'"
                size="small"
                :disabled="planDetailBusy || modalLoading || getMaterialRequestStatus(scope.row)"
                @click="handleCreatePurchaseRequest(scope.row)"
              >
                {{ getMaterialRequestStatus(scope.row) ? '已申请' : getPurchaseButtonText(scope.row) }}
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="planSaving" @click="handleModalCancel">取消</el-button>
          <el-button
            v-permission="modalTitle === '新建生产计划' ? 'production:plans:create' : 'production:plans:update'"
            type="primary"
            @click="handleModalOk"
            :loading="modalLoading"
          >保存</el-button>
        </span>
      </template>
        </AppDialog>
    <!-- 计划详情对话框 -->
    <AppDialog
      v-model="planDetailVisible"
      :title="planDetailTitle"
      mode="view"
      content-width="wide"
      :detail-navigation="planDetailNavigation"
      :detail-source="planDetailTableRef"
      :detail-record="currentPlan"
      :detail-loading="planDetailBusy"
    >
      <div :aria-busy="planDetailLoading">
        <template v-if="currentPlan">
          <el-descriptions :column="2" border>
            <el-descriptions-item label="计划编号">{{ currentPlan.code }}</el-descriptions-item>
            <el-descriptions-item label="计划名称">{{ currentPlan.name }}</el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag :type="getStatusType(currentPlan.status)" :class="getStatusClass(currentPlan.status)">
                {{ getStatusText(currentPlan.status) }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="产品名称">{{ currentPlan.productName }}</el-descriptions-item>
            <el-descriptions-item label="型号规格">{{ currentPlan.specification || '-' }}</el-descriptions-item>
            <el-descriptions-item label="BOM版本">{{ currentPlan.bomVersion ?? '-' }}</el-descriptions-item>
            <el-descriptions-item label="计划数量">{{ currentPlan.quantity }}</el-descriptions-item>
            <el-descriptions-item label="合同编码">{{ currentPlan.contractCode || '-' }}</el-descriptions-item>
            <el-descriptions-item label="开始日期">{{ currentPlan.startDate || '-' }}</el-descriptions-item>
            <el-descriptions-item label="结束日期">{{ currentPlan.endDate || '-' }}</el-descriptions-item>
            <el-descriptions-item label="已下推数量">{{ currentPlan.pushedQuantity ?? currentPlan.pushed_quantity ?? 0 }}</el-descriptions-item>
            <el-descriptions-item label="库存状态">
              <el-tag v-if="currentPlan.materialStockStatus === 'shortage'" type="danger">缺料</el-tag>
              <el-tag v-else-if="currentPlan.materialStockStatus === 'sufficient'" type="success">充足</el-tag>
              <el-tag v-else type="info">未知</el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="备注" :span="2">{{ currentPlan.remark || '-' }}</el-descriptions-item>
          </el-descriptions>
          <!-- 物料需求 -->
          <div style="display: flex; align-items: center; margin: 20px 0 15px;">
            <div style="flex: 1; border-top: 1px solid var(--el-border-color-light, #e4e7ed);"></div>
            <div style="padding: 0 15px; font-weight: 500; color: var(--el-text-color-regular, #606266);">物料需求</div>
            <div style="flex: 1; border-top: 1px solid var(--el-border-color-light, #e4e7ed);"></div>
          </div>
          <el-table :data="currentPlan.materials || []" border class="w-full" max-height="350">
            <el-table-column label="层级" width="70">
              <template #default="{ row }">
                <el-tag size="small" :type="getLevelTagType(row.level)" :class="getLevelTagClass(row.level)">L{{ row.level || 1 }}</el-tag>
              </template>
            </el-table-column>

            <el-table-column prop="code" label="物料编码" width="130" show-overflow-tooltip>
              <template #default="{ row }">{{ row.code || row.materialCode || '-' }}</template>
            </el-table-column>
            <el-table-column prop="name" label="物料名称" min-width="120" show-overflow-tooltip>
              <template #default="{ row }">{{ row.name || row.materialName || '-' }}</template>
            </el-table-column>
            <el-table-column prop="specification" label="规格" width="200" show-overflow-tooltip />
            <el-table-column label="需求" width="60">
              <template #default="{ row }">{{ formatQuantity(row.requiredQuantity || row.quantity || 0) }}</template>
            </el-table-column>
            <el-table-column label="单位" width="60">
              <template #default="{ row }">{{ row.unitName || row.unit || row.unit_name || '-' }}</template>
            </el-table-column>
            <el-table-column label="库存状态" width="100">
              <template #default="{ row }">
                <el-tag v-if="row.stockStatus === 'sufficient'" type="success" size="small">充足</el-tag>
                <el-tag v-else-if="row.stockStatus === 'shortage'" type="danger" size="small">缺料</el-tag>
                <el-tag v-else type="info" size="small">{{ row.stockStatus || '-' }}</el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="remark" label="备注" min-width="100" show-overflow-tooltip />
            <el-table-column v-if="hasDetailMaterialPurchaseActions" label="操作" min-width="90" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
              <template #default="scope">
                <el-button
                  v-if="shouldShowPurchaseButton(scope.row) && currentPlan && currentPlan.status !== 'completed'"
                  v-permission="'purchase:requisitions:create'"
                  :type="getMaterialRequestStatus(scope.row) ? 'success' : 'primary'"
                  size="small"
                  :disabled="planDetailBusy || modalLoading || getMaterialRequestStatus(scope.row)"
                  @click="handleCreatePurchaseRequest(scope.row)"
                >
                  {{ getMaterialRequestStatus(scope.row) ? '已申请' : getPurchaseButtonText(scope.row) }}
                </el-button>
              </template>
            </el-table-column>
          </el-table>
        </template>
        <EmptyState v-else-if="!planDetailLoading" description="暂无数据" />
      </div>
      <template #footer>
        <el-button @click="planDetailVisible = false">关闭</el-button>
      </template>
    </AppDialog>
    <AppDialog
      v-model="planBatchDialogVisible"
      :title="planBatchTitle"
      mode="form"
      width="1050px"
      :loading="planBatchLoading"
      :show-close="!planBatchRunning"
      :close-on-click-modal="!planBatchRunning"
      :close-on-press-escape="!planBatchRunning"
    >
      <el-alert
        :title="planBatchAttempted
          ? `处理结果：成功 ${planBatchSummary.success} 条，失败 ${planBatchSummary.failed} 条${planBatchSummary.uncertain ? `，待核对 ${planBatchSummary.uncertain} 条` : ''}，跳过 ${planBatchSummary.skipped} 条`
          : `已勾选 ${planBatchSummary.total} 条计划，本次${planBatchConfig.label} ${planBatchTargets.length} 条，跳过 ${planBatchSummary.skipped} 条`"
        :type="planBatchAttempted ? (planBatchSummary.failed || planBatchSummary.uncertain ? 'warning' : 'success') : 'info'"
        :closable="false"
        show-icon
        class="mb-20"
      />
      <el-table :data="planBatchEntries" :row-key="entry => entry.row.id" border size="small">
        <el-table-column label="计划编号" min-width="120">
          <template #default="{ row: entry }">{{ entry.row.code || entry.row.id }}</template>
        </el-table-column>
        <el-table-column label="产品名称" min-width="130">
          <template #default="{ row: entry }">{{ entry.row.productName || '-' }}</template>
        </el-table-column>
        <el-table-column label="计划状态" width="100">
          <template #default="{ row: entry }">{{ getStatusText(entry.row.status) }}</template>
        </el-table-column>
        <el-table-column v-if="planBatchOperation === 'pushdown'" label="剩余数量" width="100">
          <template #default="{ row: entry }">{{ formatQuantity(getRemainingQuantity(entry.row)) }}</template>
        </el-table-column>
        <el-table-column v-if="planBatchOperation === 'pushdown'" label="本次下推数量" width="170">
          <template #default="{ row: entry }">
            <el-input-number
              v-if="entry.result !== 'skipped'"
              v-model="entry.quantity"
              :min="0"
              :max="getRemainingQuantity(entry.row)"
              :step="1"
              :disabled="planBatchRunning || entry.result === 'success'"
              size="small"
              controls-position="right"
              :aria-label="`${entry.row.code || entry.row.id} 下推数量`"
            />
            <span v-else>-</span>
          </template>
        </el-table-column>
        <el-table-column label="处理结果" width="85">
          <template #default="{ row: entry }">
            <el-tag :type="planBatchStatusType(entry)" size="small">{{ planBatchStatusText(entry) }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="说明" min-width="170">
          <template #default="{ row: entry }">{{ entry.message || '-' }}</template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button :disabled="planBatchRunning" @click="planBatchDialogVisible = false">{{ planBatchAttempted ? '关闭' : '取消' }}</el-button>
        <el-button
          v-if="planBatchTargets.length"
          v-permission="planBatchConfig.permission"
          :type="planBatchOperation === 'delete' ? 'danger' : 'primary'"
          :loading="planBatchRunning"
          :disabled="planBatchLoading || planBatchRunning"
          @click="confirmPlanBatch"
        >{{ planBatchAttempted ? `重试失败 ${planBatchTargets.length} 条` : `确认${planBatchConfig.label} ${planBatchTargets.length} 条` }}</el-button>
      </template>
    </AppDialog>
    <!-- 下推数量选择对话框 -->
    <AppDialog
      v-model="pushDownDialogVisible"
      title="下推生产任务"
      mode="form"
      width="500px"
      :loading="planAction === 'pushdown'"
      :show-close="planAction !== 'pushdown'"
      :close-on-click-modal="planAction !== 'pushdown'"
      :close-on-press-escape="planAction !== 'pushdown'"
    >
      <div v-if="pushDownPlan">
        <el-alert v-if="pushDownResultUnknown" title="下推结果未确认，请关闭后刷新核对生产任务，避免重复生成。" type="warning" :closable="false" class="mb-20" />
        <el-alert
          title="计划信息"
          type="info"
          :closable="false"
          class="mb-20"
        >
          <div class="line-height-loose">
            <div><strong>计划编号：</strong>{{ pushDownPlan.code }}</div>
            <div><strong>产品名称：</strong>{{ pushDownPlan.productName }}</div>
            <div><strong>计划数量：</strong>{{ pushDownPlan.quantity }} 只</div>
            <div><strong>已下推：</strong><span class="text-success">{{ pushDownPushedQuantity }} 只</span></div>
            <div><strong>剩余可推：</strong><span class="text-primary font-weight-600">{{ pushDownRemainingQuantity }} 只</span></div>
          </div>
        </el-alert>
        <el-radio-group v-model="pushDownType" :disabled="planAction === 'pushdown'" class="mb-20">
          <el-radio value="full" size="large">
            <span class="text-lg">全部下推（{{ pushDownRemainingQuantity }} 只）</span>
          </el-radio>
          <el-radio value="partial" size="large">
            <span class="text-lg">部分下推</span>
          </el-radio>
        </el-radio-group>
        <el-form v-if="pushDownType === 'partial'" label-width="100px" :disabled="planAction === 'pushdown'">
          <el-form-item label="下推数量">
            <el-input-number
              v-model="pushDownQuantity"
              :min="1"
              :max="pushDownRemainingQuantity"
              :step="1"
              placeholder="请输入数量"
            />
            <span class="ml-sm text-muted">
              / {{ pushDownRemainingQuantity }} 只（剩余）
            </span>
          </el-form-item>
          <el-form-item>
            <el-alert
              type="warning"
              :closable="false"
              show-icon
            >
              <template #title>
                剩余数量将保留在计划中，可稍后继续下推
              </template>
            </el-alert>
          </el-form-item>
        </el-form>
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="planAction === 'pushdown'" @click="pushDownDialogVisible = false">取消</el-button>
          <el-button v-permission="'production:plans:pushdown'" type="primary" @click="confirmPushDown" :loading="loading" :disabled="pushDownResultUnknown">
            确认下推
          </el-button>
        </span>
      </template>
        </AppDialog>
  </div>
</template>
<style scoped>
.text-danger {
  color: var(--color-danger);
}
.task-detail {
  padding: 20px;
}
.specs-text {
  display: inline-block;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.text-nowrap {
  white-space: nowrap;
}
.bom-path-text {
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--color-text-secondary);
}
/* 增强型号规格的显示 */
.el-table .specs-text {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  display: block;
}
/* 确保工具提示有足够的宽度 */
:deep(.el-tooltip__popper) {
  max-width: 500px;
  word-break: break-word;
}
/* 产品搜索选项样式 */
.no-bom {
  color: var(--color-text-secondary) !important;
}
/* 表格单元格内容不换行，超出省略 */
:deep(.el-table .cell) {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 确保表格列宽度限制 */
:deep(.el-table th.el-table__cell),
:deep(.el-table td.el-table__cell) {
  overflow: hidden;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
/* 自定义状态标签颜色 */
/* 生产中 - 深蓝色 */
.status-in-progress {
  --el-tag-bg-color: var(--color-primary) !important;
  --el-tag-border-color: var(--color-primary) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--color-primary) !important;
  border-color: var(--color-primary) !important;
  color: var(--color-on-primary) !important;
}
/* 待检验 - 紫色 */
.status-inspection {
  --inspection-status-color: color-mix(in srgb, var(--color-primary) 60%, var(--color-danger));
  --el-tag-bg-color: var(--inspection-status-color) !important;
  --el-tag-border-color: var(--inspection-status-color) !important;
  --el-tag-text-color: var(--color-on-primary) !important;
  background-color: var(--inspection-status-color) !important;
  border-color: var(--inspection-status-color) !important;
  color: var(--color-on-primary) !important;
}
</style>
