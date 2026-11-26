<!--
/**
 * StandardCost.vue
 * @description 标准成本序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page standard-cost-container">
    <!-- 页面标题 -->
    <PageHeader title="标准成本" subtitle="设置和查询产品标准成本，核对材料、人工与制造费用构成">
      <template #actions>
        <el-button v-if="canCalculateCost" v-permission="'finance:cost:execute'" type="primary" :icon="Plus" :disabled="mutationBusy" @click="showCalculateDialog">计算标准成本</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadStandardCosts">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 搜索表单 -->
    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="loadStandardCosts"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="产品名称">
          <el-input v-model="searchForm.productName" placeholder="请输入产品名称" clearable @keyup.enter="loadStandardCosts"></el-input>
        </el-form-item>
        <el-form-item label="产品编码">
          <el-input v-model="searchForm.productCode" placeholder="请输入产品编码" clearable @keyup.enter="loadStandardCosts"></el-input>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ costStats.totalCount }}</div>
        <div class="stat-label">核算产品总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ costStats.activeCount }}</div>
        <div class="stat-label">生效标准成本</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatCurrency(costStats.avgTotalCost) }}</div>
        <div class="stat-label">平均产品总成本</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(costStats.maxUnitCost) }}</div>
        <div class="stat-label">最高单位成本</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>标准成本序时台账</strong>
          <TableInteractionHelp content="产品BOM材料、工时工序与制造费用标准成本核算台账。单击行选中产品成本，双击快速打开BOM与工序成本明细" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy && !overheadBatchBusy" class="journal-actions">
            <el-button
              v-if="canCalculateCost"
              v-permission="'finance:cost:execute'"
              type="primary"
              size="small"
              :icon="Plus"
              :disabled="mutationBusy"
              @click="showCalculateDialog"
            >
              计算标准成本
            </el-button>
            <el-button
              v-if="selectedCost"
              size="small"
              :icon="View"
              @click="viewDetail(selectedCost)"
            >
              查看明细
            </el-button>
            <el-button
              v-if="selectedCost"
              v-permission="'finance:cost:view'"
              type="info"
              plain
              size="small"
              :icon="Setting"
              :disabled="mutationBusy"
              @click="openOverheadConfig(selectedCost)"
            >
              配置专费
            </el-button>
            <el-button
              v-if="selectedCost && canCalculateCost"
              v-permission="'finance:cost:execute'"
              type="warning"
              plain
              size="small"
              :icon="RefreshLeft"
              :loading="recalculatingId === selectedCost.productId"
              :disabled="calculating || savingOverhead || deletingOverheadId !== null"
              @click="recalculate(selectedCost)"
            >
              重新计算
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadStandardCosts"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadStandardCosts"
            :loading="loading || mutationBusy"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || mutationBusy) || busy" @click="loadStandardCosts">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedCost">
            <span>产品编码：<strong>{{ selectedCost.productCode }}</strong></span>
            <span>产品名称：<strong>{{ selectedCost.productName }}</strong></span>
            <span>材料成本：<strong>{{ formatCurrency(selectedCost.materialCost) }}</strong></span>
            <span>人工成本：<strong>{{ formatCurrency(selectedCost.laborCost) }}</strong></span>
            <span>制造费用：<strong>{{ formatCurrency(selectedCost.overheadCost) }}</strong></span>
            <span>总成本：<strong class="text-primary">{{ formatCurrency(selectedCost.totalCost) }}</strong></span>
            <span>单位成本：<strong>{{ formatCurrency(selectedCost.unitCost) }}</strong></span>
            <span>
              状态：
              <el-tag :type="selectedCost.isActive ? 'success' : 'info'" size="small">
                {{ selectedCost.isActive ? '有效' : '失效' }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ pagination.total }} 条核算记录</span>
        </div>
      </div>

      <!-- 数据表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="costTableRef"
          :data="costList"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          class="journal-table table-row-click w-full"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无标准成本数据" />
          </template>
          <el-table-column prop="productCode" label="产品编码" width="140" />
          <el-table-column prop="productName" label="产品名称" min-width="240" show-overflow-tooltip />
          <el-table-column label="材料成本" width="130" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.materialCost) }}
            </template>
          </el-table-column>
          <el-table-column label="人工成本" width="130" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.laborCost) }}
            </template>
          </el-table-column>
          <el-table-column label="制造费用" width="130" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.overheadCost) }}
            </template>
          </el-table-column>
          <el-table-column label="总成本" width="140" align="right">
            <template #default="scope">
              <span class="text-primary font-weight-700">
                {{ formatCurrency(scope.row.totalCost) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="单位成本" width="130" align="right">
            <template #default="scope">
              {{ formatCurrency(scope.row.unitCost) }}
            </template>
          </el-table-column>
          <el-table-column prop="effectiveDate" label="生效日期" width="120" />
          <el-table-column label="状态" width="90" align="center">
            <template #default="scope">
              <el-tag :type="scope.row.isActive ? 'success' : 'info'" size="small">
                {{ scope.row.isActive ? '有效' : '失效' }}
              </el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页标准成本：<strong>{{ pageTotals.count }} 项</strong></span>
        <span>材料成本合计：<strong>{{ formatCurrency(pageTotals.materialCost) }}</strong></span>
        <span>人工成本合计：<strong>{{ formatCurrency(pageTotals.laborCost) }}</strong></span>
        <span>制造费用合计：<strong>{{ formatCurrency(pageTotals.overheadCost) }}</strong></span>
        <span>总成本合计：<strong class="text-primary">{{ formatCurrency(pageTotals.totalCost) }}</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="loadStandardCosts"
        />
      </div>
    </el-card>

    <!-- 计算标准成本对话框 -->
    <AppDialog
      v-model="calculateDialogVisible"
      :show-close="!calculating"
      :close-on-press-escape="!calculating"
      :close-on-click-modal="!calculating"
      title="计算标准成本"
      mode="form"
      width="600px"
    >
      <el-form :model="calculateForm" label-width="100px" :disabled="calculating">
        <el-form-item label="选择产品" required>
          <el-select v-model="calculateForm.productId" placeholder="请选择产品" filterable class="w-full">
            <el-option
              v-for="product in productOptions"
              :key="product.id"
              :label="product.code ? `${product.code} - ${product.name}` : product.name"
              :value="product.id"
            ></el-option>
          </el-select>
        </el-form-item>
        <el-form-item label="计算数量" required>
          <el-input-number v-model="calculateForm.quantity" :min="1" :max="10000" class="w-full"></el-input-number>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="calculating" @click="calculateDialogVisible = false">取消</el-button>
        <el-button v-if="canCalculateCost" v-permission="'finance:cost:execute'" type="primary" @click="calculateStandardCost" :loading="calculating">计算</el-button>
      </template>
    </AppDialog>

    <!-- 成本详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      title="标准成本详情"
      mode="view"
      content-width="wide"
      :detail-navigation="costDetailNavigation"
      :detail-loading="loading || detailLoading"
      :loading="detailLoading"
      :detail-record="currentDetail"
    >
      <div v-if="currentDetail">
        <el-descriptions :column="2" border>
          <el-descriptions-item label="产品编码">{{ currentDetail.productCode }}</el-descriptions-item>
          <el-descriptions-item label="产品名称">{{ currentDetail.productName }}</el-descriptions-item>
          <el-descriptions-item label="材料成本">{{ formatCurrency(currentDetail.material_cost ?? currentDetail.materialCost) }}</el-descriptions-item>
          <el-descriptions-item label="人工成本">{{ formatCurrency(currentDetail.labor_cost ?? currentDetail.laborCost) }}</el-descriptions-item>
          <el-descriptions-item label="制造费用">{{ formatCurrency(currentDetail.overhead_cost ?? currentDetail.overheadCost) }}</el-descriptions-item>
          <el-descriptions-item label="总成本">{{ formatCurrency(currentDetail.total_cost ?? currentDetail.totalCost) }}</el-descriptions-item>
          <el-descriptions-item label="单位成本">{{ formatCurrency(currentDetail.unit_cost ?? currentDetail.unitCost) }}</el-descriptions-item>
          <el-descriptions-item label="生效日期">{{ currentDetail.effectiveDate }}</el-descriptions-item>
        </el-descriptions>

        <el-divider>成本明细</el-divider>

        <el-tabs v-model="activeTab">
          <el-tab-pane label="材料明细" name="material">
            <el-table v-if="currentDetail.material_details?.length > 0" :data="currentDetail.material_details" border size="small">
              <el-table-column prop="materialCode" label="物料编码" width="120"></el-table-column>
              <el-table-column prop="materialName" label="物料名称"></el-table-column>
              <el-table-column prop="quantity" label="用量" width="100">
                <template #default="{row}">{{ Number(row.quantity).toFixed(2) }}</template>
              </el-table-column>
              <el-table-column prop="unitCost" label="单价" width="100">
                <template #default="{row}">{{ formatCurrency(row.unitCost) }}</template>
              </el-table-column>
              <el-table-column prop="totalCost" label="小计" width="120">
                <template #default="{row}">{{ formatCurrency(row.totalCost) }}</template>
              </el-table-column>
            </el-table>
            <EmptyState v-else description="暂无BOM材料数据，请先为该产品配置BOM" :image-size="60" />
          </el-tab-pane>
          <el-tab-pane label="人工明细" name="labor">
            <el-table v-if="currentDetail.labor_details?.length > 0" :data="currentDetail.labor_details" border size="small">
              <el-table-column prop="stepName" label="工序名称"></el-table-column>
              <el-table-column prop="department" label="部门" width="100"></el-table-column>
              <el-table-column prop="standardHours" label="标准工时(小时)" width="130">
                <template #default="{row}">{{ Number(row.standardHours).toFixed(2) }}</template>
              </el-table-column>
              <el-table-column prop="hourlyRate" label="费率(元/时)" width="110">
                <template #default="{row}">{{ formatCurrency(row.hourlyRate) }}</template>
              </el-table-column>
              <el-table-column prop="totalCost" label="小计" width="120">
                <template #default="{row}">{{ formatCurrency(row.totalCost) }}</template>
              </el-table-column>
            </el-table>
            <EmptyState v-else description="暂无工艺模板数据，请先为该产品配置工艺模板" :image-size="60" />
          </el-tab-pane>
          <el-tab-pane label="制造费用" name="overhead">
            <template v-if="currentDetail.overhead_details?.rules?.length > 0">
              <el-table :data="currentDetail.overhead_details.rules" border size="small">
                <el-table-column prop="name" label="制费规则名称"></el-table-column>
                <el-table-column label="分摊基础" width="140">
                  <template #default="{row}">{{ getAllocationBaseLabel(row.allocationBase || 'labor_cost') }}</template>
                </el-table-column>
                <el-table-column prop="base" label="基数数值" width="130">
                  <template #default="{row}">{{ Number(row.base).toFixed(2) }}</template>
                </el-table-column>
                <el-table-column prop="rate" label="计算费率" width="120">
                  <template #default="{row}">{{ Number(row.rate || 0).toFixed(4) }}</template>
                </el-table-column>
                <el-table-column prop="cost" label="分摊金额" width="130">
                  <template #default="{row}">
                    <span class="text-danger font-weight-700">{{ formatCurrency(row.cost) }}</span>
                  </template>
                </el-table-column>
              </el-table>
              <div class="detail-total-row">
                <span class="detail-total-label">制造费用总计:</span>
                <span class="detail-total-amount">{{ formatCurrency(currentDetail.overhead_cost ?? currentDetail.overheadCost) }}</span>
              </div>
            </template>
            <EmptyState v-else description="暂无制造费用明细" :image-size="60" />
            <div class="help-text-mt">
              <p>* 制造费用 = 各专属规则与全局通用规则的累加之和。</p>
              <p>* 单项费用 = 基数数值 × 计算费率。</p>
            </div>
          </el-tab-pane>
        </el-tabs>
      </div>
      <template #record-actions="{ row }">
        <el-button
          v-if="row"
          v-permission="'finance:cost:view'"
          type="info"
          plain
          size="small"
          :icon="Setting"
          @click="detailDialogVisible = false; openOverheadConfig(row)"
        >
          配置专费
        </el-button>
        <el-button
          v-if="row && canCalculateCost"
          v-permission="'finance:cost:execute'"
          type="warning"
          plain
          size="small"
          :icon="RefreshLeft"
          :loading="recalculatingId === row.productId"
          :disabled="calculating || savingOverhead || deletingOverheadId !== null"
          @click="recalculate(row)"
        >
          重新计算
        </el-button>
      </template>
    </AppDialog>

    <!-- 专属制造费用配置对话框 -->
    <AppDialog
      v-model="overheadDialogVisible"
      :show-close="!savingOverhead && deletingOverheadId === null && !overheadBatchBusy"
      :close-on-press-escape="!savingOverhead && deletingOverheadId === null && !overheadBatchBusy"
      :close-on-click-modal="!savingOverhead && deletingOverheadId === null && !overheadBatchBusy"
      title="单品专属制费配置"
      mode="form"
      width="750px"
    >
      <div v-if="currentSelectedProduct" class="mb-md">
        <el-alert :title="`正在为产品 ${currentSelectedProduct.productCode} - ${currentSelectedProduct.productName} 配置专属制造费用`" type="info" :closable="false" show-icon></el-alert>
      </div>

      <div class="flex-between-mb">
        <span class="section-title-line">已配置专属规则</span>
        <el-button v-if="canCreateOverhead" type="primary" size="small" :disabled="mutationBusy || loadingOverheads || overheadBatchBusy" @click="openAddOverheadForm" v-permission="'finance:cost:create'">新增专属费率</el-button>
      </div>

      <BatchActionBar
        v-show="overheadCheckedRows.length > 1"
        :rows="overheadCheckedRows"
        :actions="overheadBatchActions"
        :refresh="refreshOverheadBatch"
        :loading="loadingOverheads || mutationBusy"
        @complete="handleOverheadBatchComplete"
        @busy-change="onOverheadBatchBusyChange"
      />
      <el-table ref="overheadTableRef" :data="productOverheads" row-key="id" border v-loading="loadingOverheads" size="small"
        @selection-change="onOverheadBatchSelectionChange">
        <el-table-column type="selection" width="45" fixed="left" :selectable="() => !loadingOverheads && !mutationBusy && !overheadBatchBusy" />
        <el-table-column prop="name" label="规则名称" />
        <el-table-column label="分摊基础">
          <template #default="scope">{{ getAllocationBaseLabel(scope.row.allocationBase) }}</template>
        </el-table-column>
        <el-table-column prop="rate" label="单品费率">
          <template #default="scope">
            <span class="text-danger font-weight-700">{{ Number(scope.row.rate).toFixed(4) }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="effectiveDate" label="生效日期" width="100">
          <template #default="scope">
            {{ scope.row.effectiveDate ? scope.row.effectiveDate.substring(0, 10) : '' }}
          </template>
        </el-table-column>
        <el-table-column v-if="overheadCheckedRows.length < 2 && !overheadBatchBusy && !batchBusy" label="操作" min-width="100" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="scope">
            <div class="table-actions">
              <el-button size="small" type="danger" :loading="deletingOverheadId === scope.row.id" :disabled="savingOverhead || calculating || recalculatingId !== null" @click="deleteProductOverhead(scope.row)" v-permission="'finance:cost:delete'">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </div>
          </template>
        </el-table-column>
        <template #empty>
          <EmptyState description="暂无专属费率，将使用全局默认费率" :image-size="60" />
        </template>
      </el-table>
    </AppDialog>

    <!-- 新增专属制费（并列 AppDialog，避免嵌套壳） -->
    <AppDialog
      v-model="addOverheadFormVisible"
      :show-close="!savingOverhead"
      :close-on-press-escape="!savingOverhead"
      :close-on-click-modal="!savingOverhead"
      title="新增单品费率"
      mode="form"
      width="500px"
    >
      <el-form :model="overheadForm" label-width="120px" :disabled="savingOverhead">
        <el-form-item label="引用全局模板" required>
          <el-select v-model="overheadForm.templateId" @change="handleTemplateChange" placeholder="选择全局规则模板（如：模具费）" class="w-full">
            <el-option v-for="tpl in globalOverheadTemplates" :key="tpl.id" :label="tpl.name" :value="tpl.id"></el-option>
          </el-select>
          <div class="help-text-sm">引用模板会自动继承规则名称和分摊标准，并赋予该价格最高优先级。</div>
        </el-form-item>
        <el-form-item label="单品专属价格" required>
          <el-input-number v-model="overheadForm.rate" :min="0" :precision="4" :step="1" class="w-full"></el-input-number>
        </el-form-item>
        <el-form-item label="生效日期" required>
          <el-date-picker v-model="overheadForm.effectiveDate" type="date" value-format="YYYY-MM-DD" class="w-full"></el-date-picker>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="savingOverhead" @click="addOverheadFormVisible = false">取消</el-button>
        <el-button v-if="canCreateOverhead" v-permission="'finance:cost:create'" type="primary" @click="saveProductOverhead" :loading="savingOverhead">保存</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'
import { createFinanceBatchActions } from '@/views/finance/composables/financeBatchActions'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { formatLocalDate } from '@/utils/format'
import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, View, Setting, RefreshLeft, Delete, Refresh } from '@element-plus/icons-vue'
import { financeApi, salesApi } from '@/api'
import { formatCurrency } from '@/utils/helpers/formatters'
import { parseListData, parseResponseData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'
import { useAuthStore } from '@/stores/auth'
import { MATERIAL_PRICE_UPDATE_PERMISSIONS } from '@/utils/priceVisibility'

const authStore = useAuthStore()
const canMaintainPrices = computed(() => MATERIAL_PRICE_UPDATE_PERMISSIONS.some(code => authStore.hasPermission(code)))
const canCalculateCost = computed(() => authStore.hasPermission('finance:cost:execute') && canMaintainPrices.value)
const canCreateOverhead = computed(() => authStore.hasPermission('finance:cost:create') && canMaintainPrices.value)

const costTableRef = ref(null)
const selectedCost = ref(null)

const loading = ref(false)
const calculating = ref(false)
const recalculatingId = ref(null)
const calculateDialogVisible = ref(false)
const detailDialogVisible = ref(false)
const detailLoading = ref(false)
const activeTab = ref('material')

// 搜索表单
const searchForm = reactive({
  productName: '',
  productCode: ''
})

// 计算表单
const calculateForm = reactive({
  productId: null,
  quantity: 1
})

// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
})

// 数据列表
const costList = ref([])
const productOptions = ref([])
const currentDetail = ref(null)
let detailLoadedForSession = false
const detailRequests = usePageRequestScope({ onLeave: () => { detailDialogVisible.value = false } })
watch(detailDialogVisible, visible => {
  if (!visible) {
    detailRequests.start('detail')
    detailLoading.value = false
    detailLoadedForSession = false
  }
}, { flush: 'sync' })
const {
  previousItem: previousCost,
  nextItem: nextCost,
  hasPrevious: hasPreviousCost,
  hasNext: hasNextCost,
  setCurrentItem: setCurrentCost,
} = useListDetailNavigation(costList, { getItemKey: row => row?.productId ?? row?.id })
const costDetailNavigation = computed(() => ({
  hasPrevious: hasPreviousCost.value,
  hasNext: hasNextCost.value,
  loading: loading.value || detailLoading.value || mutationBusy.value,
  previous: () => previousCost.value && viewDetail(previousCost.value),
  next: () => nextCost.value && viewDetail(nextCost.value),
}))

// 专属费率弹窗状态
const overheadDialogVisible = ref(false)
const addOverheadFormVisible = ref(false)
const loadingOverheads = ref(false)
const savingOverhead = ref(false)
const deletingOverheadId = ref(null)
const mutationBusy = computed(() => calculating.value || recalculatingId.value !== null || savingOverhead.value || deletingOverheadId.value !== null || overheadBatchBusy.value || batchBusy.value)
const currentSelectedProduct = ref(null)
const productOverheads = ref([])
const globalOverheadTemplates = ref([])

const overheadForm = reactive({
  templateId: null,
  rate: 0,
  effectiveDate: formatLocalDate(new Date())
})

const allocationBases = [
  { value: 'labor_cost', label: '人工成本比例' },
  { value: 'labor_hours', label: '工时费率' },
  { value: 'machine_hours', label: '机时费率' },
  { value: 'quantity', label: '产量费率' },
  { value: 'material_cost', label: '材料成本比例' }
]

const getAllocationBaseLabel = (val) => {
  const hit = allocationBases.find(b => b.value === val)
  return hit ? hit.label : val
}

const costStats = computed(() => {
  const rows = costList.value || []
  const count = rows.length
  const totalCostSum = rows.reduce((sum, r) => sum + (Number(r.totalCost) || 0), 0)
  const maxUnit = rows.reduce((max, r) => Math.max(max, Number(r.unitCost) || 0), 0)
  return {
    totalCount: pagination.total || count,
    activeCount: rows.filter(r => r.isActive).length,
    avgTotalCost: count > 0 ? totalCostSum / count : 0,
    maxUnitCost: maxUnit
  }
})

const pageTotals = computed(() => {
  const rows = costList.value || []
  return {
    count: rows.length,
    materialCost: rows.reduce((sum, r) => sum + (Number(r.materialCost) || 0), 0),
    laborCost: rows.reduce((sum, r) => sum + (Number(r.laborCost) || 0), 0),
    overheadCost: rows.reduce((sum, r) => sum + (Number(r.overheadCost) || 0), 0),
    totalCost: rows.reduce((sum, r) => sum + (Number(r.totalCost) || 0), 0)
  }
})

function handleRowSelect(row) {
  selectedCost.value = row || null
}

function handleRowClick(row) {
  selectedCost.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    viewDetail(row)
  }
}

// 加载标准成本列表
let stdCostListRequestSeq = 0
let activatedOnce = false

const handleSizeChange = () => {
  pagination.page = 1
  loadStandardCosts()
}

const loadStandardCosts = async () => {
  const requestSeq = ++stdCostListRequestSeq
  loading.value = true
  try {
    const response = await financeApi.cost.getStandardCostList({
      page: pagination.page,
      pageSize: pagination.pageSize,
      productName: searchForm.productName || undefined,
      productCode: searchForm.productCode || undefined
    })
    if (requestSeq !== stdCostListRequestSeq) return

    const data = response.data
    costList.value = (data.items || data.list || []).map(row => ({ ...row, isActive: row.isActive === true || row.isActive === 1 || row.isActive === '1' }))
    pagination.total = Number(data.total) || 0
    if (selectedCost.value) {
      selectedCost.value = costList.value.find(c => c.productId === selectedCost.value.productId) || null
    }
  } catch (error) {
    if (requestSeq !== stdCostListRequestSeq) return
    console.error('加载标准成本失败:', error)
    ElMessage.error('加载标准成本失败')
  } finally {
    if (requestSeq === stdCostListRequestSeq) {
      loading.value = false
    }
  }
}

// 加载产品选项
const loadProductOptions = async () => {
  try {
    const response = await salesApi.getProductsList()
    productOptions.value = parseListData(response, { enableLog: false })
  } catch (error) {
    console.error('加载产品列表失败:', error)
    productOptions.value = []
    ElMessage.error(getApiErrorMessage(error, '加载产品列表失败，请重新打开计算窗口重试'))
  }
}

// 显示计算对话框
const showCalculateDialog = () => {
  if (!canCalculateCost.value || mutationBusy.value) return
  calculateForm.productId = null
  calculateForm.quantity = 1
  calculateDialogVisible.value = true
  loadProductOptions()
}

const calculateAndPersistStandardCost = async (productId, quantity = 1) => {
  return financeApi.cost.calculateStandardCost(productId, {
    quantity,
  })
}

// 计算标准成本
const calculateStandardCost = async () => {
  if (!canCalculateCost.value || mutationBusy.value) return
  if (!calculateForm.productId) {
    ElMessage.warning('请选择产品')
    return
  }
  if (!Number.isFinite(calculateForm.quantity) || calculateForm.quantity < 1 || calculateForm.quantity > 10000) {
    ElMessage.warning('计算数量必须在1到10000之间')
    return
  }

  calculating.value = true
  try {
    await calculateAndPersistStandardCost(calculateForm.productId, calculateForm.quantity)
    ElMessage.success('标准成本计算完成')
    calculateDialogVisible.value = false
    loadStandardCosts()
  } catch (error) {
    console.error('计算标准成本失败:', error)
    ElMessage.error(getApiErrorMessage(error, '计算标准成本失败'))
  } finally {
    calculating.value = false
  }
}

// 查看详情
const viewDetail = async (row) => {
  if ((!row?.id && !row?.productId) || mutationBusy.value) return
  const isCurrent = detailRequests.start('detail')
  if (!isCurrent()) return
  detailLoading.value = true
  detailDialogVisible.value = true
  try {
    if (row.productId) {
      const response = await financeApi.cost.getStandardCost(row.productId)
      if (!isCurrent()) return
      const result = parseResponseData(response)

      currentDetail.value = {
        ...row,
        material_details: result?.details?.materials || [],
        labor_details: result?.details?.labor || [],
        overhead_details: result?.details?.overhead || null
      }
    } else {
      currentDetail.value = {
        ...row,
        material_details: [],
        labor_details: [],
        overhead_details: null
      }
    }
    setCurrentCost(row)
    detailLoadedForSession = true
  } catch (error) {
    if (!isCurrent()) return
    console.error('获取成本明细失败:', error)
    ElMessage.error(getApiErrorMessage(error, '获取成本明细失败，请重试'))
    if (!detailLoadedForSession) detailDialogVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

// 重新计算
const recalculate = async (row) => {
  if (!canCalculateCost.value || !row?.productId || mutationBusy.value) return
  recalculatingId.value = row.productId
  try {
    await ElMessageBox.confirm('确定要重新计算该产品的标准成本吗?', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })

    await calculateAndPersistStandardCost(row.productId)
    ElMessage.success('重新计算成功')
    if (currentDetail.value?.productId === row.productId) detailDialogVisible.value = false
    loadStandardCosts()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      console.error('重新计算失败:', error)
      ElMessage.error(getApiErrorMessage(error, '重新计算失败'))
    }
  } finally {
    recalculatingId.value = null
  }
}

// 重置搜索
const resetSearch = () => {
  searchForm.productName = ''
  searchForm.productCode = ''
  loadStandardCosts()
}

// ==================== 专属制费功能 ====================

// 获取全局模板
const fetchGlobalOverheadTemplates = async () => {
  try {
    const res = await financeApi.cost.getAllocationRulesByParams({ is_global: 1 })
    globalOverheadTemplates.value = parseResponseData(res, [])
  } catch (error) {
    console.error('获取全局制费模板失败:', error)
    globalOverheadTemplates.value = []
    ElMessage.error(getApiErrorMessage(error, '获取全局制费模板失败'))
  }
}

// 获取单品专属规则
const loadProductOverheads = async (productId) => {
  productOverheads.value = []
  loadingOverheads.value = true
  try {
    const res = await financeApi.cost.getAllocationRulesByParams({ product_id: productId })
    productOverheads.value = parseResponseData(res, [])
  } catch (error) {
    console.error('获取单品专属记录失败', error)
    ElMessage.error('获取专属记录失败')
  } finally {
    loadingOverheads.value = false
  }
}

// 打开专属配置弹窗
const openOverheadConfig = async (row) => {
  if (!row?.productId || mutationBusy.value || loadingOverheads.value) return
  currentSelectedProduct.value = row
  overheadDialogVisible.value = true
  await loadProductOverheads(row.productId)
}

// 打开增加规则子弹窗
const openAddOverheadForm = async () => {
  if (!canCreateOverhead.value || !currentSelectedProduct.value?.productId || mutationBusy.value || loadingOverheads.value) return
  await fetchGlobalOverheadTemplates()
  overheadForm.templateId = null
  overheadForm.rate = 0
  overheadForm.effectiveDate = formatLocalDate(new Date())
  addOverheadFormVisible.value = true
}

// 监听模板改变，自动填入费率
const handleTemplateChange = (val) => {
  const tpl = globalOverheadTemplates.value.find(t => t.id === val)
  if (tpl) {
    overheadForm.rate = Number(tpl.rate)
  }
}

// 保存单品专属费率
const saveProductOverhead = async () => {
  if (!canCreateOverhead.value || !currentSelectedProduct.value?.productId || mutationBusy.value) return
  if (!overheadForm.templateId) {
    ElMessage.warning('请选择要引用的全局规则模板')
    return
  }

  const template = globalOverheadTemplates.value.find(t => t.id === overheadForm.templateId)
  if (!template) return
  if (!Number.isFinite(overheadForm.rate) || overheadForm.rate < 0) {
    ElMessage.warning('单品专属价格必须为非负数')
    return
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(overheadForm.effectiveDate || '')) {
    ElMessage.warning('请选择生效日期')
    return
  }

  savingOverhead.value = true
  const productId = currentSelectedProduct.value.productId
  try {
    const payload = {
      name: template.name,
      allocationBase: template.allocationBase,
      rate: overheadForm.rate,
      productId,
      productCategory: null,
      costCenterId: template.costCenterId || null,
      priority: 99,
      effectiveDate: overheadForm.effectiveDate,
      isActive: true
    }

    await financeApi.cost.saveAllocationRule(payload)
    ElMessage.success('配置单品专属费率成功')
    addOverheadFormVisible.value = false
    await refreshAfterOverheadChange(productId, '费率已保存')
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存单品专属费率失败'))
  } finally {
    savingOverhead.value = false
  }
}

// 删除单品专属费率
const deleteProductOverhead = async (row) => {
  if (!row?.id || !currentSelectedProduct.value?.productId || mutationBusy.value) return
  deletingOverheadId.value = row.id
  const productId = currentSelectedProduct.value.productId
  try {
    await ElMessageBox.confirm('确定要删除此专属费率吗？删除后将回退使用全局规则。', '提示', {
      type: 'warning'
    })
    await financeApi.cost.deleteAllocationRule(row.id)
    ElMessage.success('删除成功')
    productOverheads.value = productOverheads.value.filter(item => item.id !== row.id)
    await refreshAfterOverheadChange(productId, '费率已删除')
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') {
      ElMessage.error(getApiErrorMessage(e, '删除失败'))
    }
  } finally {
    deletingOverheadId.value = null
  }
}

const refreshAfterOverheadChange = async (productId, successMessage) => {
  await loadProductOverheads(productId)
  if (!canCalculateCost.value) {
    ElMessage.warning(`${successMessage}，请由具备标准成本计算权限的人员重新计算`)
    return
  }
  try {
    await calculateAndPersistStandardCost(productId)
    await loadStandardCosts()
  } catch (error) {
    ElMessage.warning(`${successMessage}，标准成本重算失败，请点击“重新计算”重试：${getApiErrorMessage(error, '计算失败')}`)
  }
}

// 页面加载时初始化
onMounted(() => {
  loadStandardCosts()
})

onActivated(() => {
  if (!activatedOnce) {
    activatedOnce = true
    return
  }
  loadStandardCosts()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(costList, costTableRef, { getKey: row => String(row.productId) })
const batchActions = createFinanceBatchActions('standardCosts', financeApi, { canCalculateCost: () => canCalculateCost.value })
const overheadTableRef = ref(null)
const {
  checkedRows: overheadCheckedRows, batchBusy: overheadBatchBusy,
  onBatchSelectionChange: onOverheadBatchSelectionChange, onBatchBusyChange: onOverheadBatchBusyChange,
  handleBatchComplete: handleOverheadBatchComplete,
} = useFinanceBatchSelection(productOverheads, overheadTableRef)
const overheadBatchActions = createFinanceBatchActions('allocationRules', financeApi)
const refreshOverheadBatch = () => refreshAfterOverheadChange(currentSelectedProduct.value.productId, '费率已批量处理')
</script>

<style scoped>
.standard-cost-container {
  padding: 20px;
}

.font-weight-700 {
  font-weight: 700;
}

.statistics-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 16px;
  margin-bottom: 16px;
}

.stat-card {
  text-align: center;
  padding: 12px 8px;
}

.stat-value {
  font-size: 22px;
  font-weight: 700;
  color: var(--el-text-color-primary);
  line-height: 1.3;
}

.stat-label {
  font-size: 13px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

.journal-card {
  margin-top: 12px;
}

.journal-toolbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
}

.journal-heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.journal-heading strong {
  font-size: 14px;
  color: var(--el-text-color-primary);
}

.journal-hint {
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.journal-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.journal-selection {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  padding: 8px 12px;
  margin-bottom: 10px;
  background-color: var(--el-color-primary-light-9);
  border-radius: 4px;
  font-size: 13px;
  color: var(--el-text-color-regular);
}

.journal-count {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.table-container {
  overflow-x: auto;
}

.journal-table :deep(.el-table__row) {
  cursor: pointer;
}

.journal-totals {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 16px;
  margin-top: 12px;
  padding: 8px 12px;
  background: var(--el-fill-color-lighter);
  border-radius: 4px;
  font-size: 13px;
}

.journal-pagination-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.pagination-container {
  margin-top: 16px;
  display: flex;
  justify-content: flex-end;
}

.detail-total-row {
  margin-top: 12px;
  display: flex;
  justify-content: flex-end;
  gap: 12px;
  font-size: 14px;
}

.detail-total-amount {
  font-weight: 700;
  color: var(--el-color-primary);
}

.help-text-mt {
  margin-top: 12px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.flex-between-mb {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 12px;
}

.section-title-line {
  font-weight: 600;
  font-size: 14px;
}

</style>
