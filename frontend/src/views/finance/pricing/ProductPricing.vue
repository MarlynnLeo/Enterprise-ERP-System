<!--
/**
 * ProductPricing.vue
 * @description 产品销售定价序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page pricing-container">
    <!-- Header -->
    <PageHeader title="产品定价" subtitle="管理产品BOM成本与销售定价">
      <template #actions>
        <el-button v-permission="'finance:pricing:export'" type="primary" @click="pricing.handleExport" :loading="pricing.exporting.value">
          <el-icon><Download /></el-icon>
          导出
        </el-button>
        <el-button v-permission="'finance:pricing:update'" type="primary" @click="settingsVisible = true">
          <el-icon><Setting /></el-icon> 定价设置
        </el-button>
        <el-button :icon="Refresh" :disabled="pricing.loading.value" @click="pricing.fetchData">刷新</el-button>
      </template>
    </PageHeader>

    <!-- Search -->
    <FinanceQueryCard
      :expanded="showAdvancedSearch"
      :loading="pricing.loading.value"
      @update:expanded="showAdvancedSearch = $event"
      @search="pricing.handleSearch"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="产品名称/编码">
          <el-input
            v-model="pricing.searchQuery.value"
            placeholder="请输入产品名称或编码"
            clearable
            @keyup.enter="pricing.handleSearch"
          >
            <template #prefix>
              <el-icon><Search /></el-icon>
            </template>
          </el-input>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="筛选">
          <el-select v-model="pricing.filterType.value" placeholder="全部" clearable>
            <el-option label="低成本加成率" value="low_margin" />
            <el-option label="成本变动" value="cost_variance" />
            <el-option label="未定价" value="no_pricing" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ pricingStats.totalCount }}</div>
        <div class="stat-label">定价产品总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ pricingStats.pricedCount }}</div>
        <div class="stat-label">本页已定价产品数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-danger">{{ pricingStats.lowMarginCount }}</div>
        <div class="stat-label">本页低成本加成率预警品</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ pricingStats.avgMargin }}%</div>
        <div class="stat-label">本页平均成本加成率</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>产品销售定价序时台账</strong>
          <TableInteractionHelp content="管理产品BOM核算成本、成本加成率与建议售价。单击行选中产品，双击快速打开定价策略抽屉" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="pricingCheckedRows.length < 2" class="journal-actions">
            <el-button
              v-if="selectedProduct"
              v-permission="'finance:pricing:update'"
              type="primary"
              size="small"
              :icon="Edit"
              @click="openPricingDrawer(selectedProduct)"
            >
              调整定价
            </el-button>
            <el-button
              v-if="selectedProduct"
              type="success"
              plain
              size="small"
              :icon="List"
              @click="bom.handleViewBom(selectedProduct, 'preview', pricing.currentProduct)"
            >
              BOM成本明细
            </el-button>
            <el-button
              v-if="selectedProduct"
              type="info"
              plain
              size="small"
              :icon="Clock"
              @click="bom.handleHistory(selectedProduct)"
            >
              变动历史
            </el-button>
            <el-button
              v-permission="'finance:pricing:update'"
              size="small"
              :icon="Setting"
              @click="settingsVisible = true"
            >
              定价设置
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="pricing.loading.value"
              @click="pricing.fetchData"
            >
              刷新
            </el-button>
          </div>
          <div v-else class="journal-actions">
            <span>已勾选 {{ pricingCheckedRows.length }} 种产品；请逐种核对成本与售价后调整定价。</span>
          </div>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedProduct && pricingCheckedRows.length < 2">
            <span>产品编码：<strong>{{ selectedProduct.productCode }}</strong></span>
            <span>产品名称：<strong>{{ selectedProduct.productName }}</strong></span>
            <span>规格型号：<strong>{{ selectedProduct.productSpecs || '-' }}</strong></span>
            <span>成本价：<strong>{{ formatPrice(selectedProduct.costPrice) }}</strong></span>
            <span>建议售价：<strong class="text-primary font-weight-700">{{ formatPrice(selectedProduct.suggestedPrice) }}</strong></span>
            <span>
              成本加成率：
              <el-tag :type="getMarginColor(selectedProduct.profitMargin)" size="small">
                {{ formatPercent(selectedProduct.profitMargin) }}
              </el-tag>
            </span>
            <span>生效日期：<strong>{{ formatDate(selectedProduct.effectiveDate) }}</strong></span>
          </template>
          <span class="journal-count">共 {{ pricing.total.value }} 个产品</span>
        </div>
      </div>

      <!-- 主表格（彻底移除可见操作列） -->
      <div class="table-container">
        <TableSkeleton v-if="pricing.loading.value && pricing.tableData.value.length === 0" />
        <el-table
          v-show="!(pricing.loading.value && pricing.tableData.value.length === 0)"
          ref="pricingTableRef"
          :data="pricing.tableData.value"
          row-key="productId"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          v-loading="pricing.loading.value"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onPricingSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left" />
          <template #empty>
            <EmptyState description="暂无产品定价数据" />
          </template>
          <el-table-column prop="productCode" label="产品编码" width="130" />
          <el-table-column prop="productName" label="产品名称" min-width="180" show-overflow-tooltip />
          <el-table-column prop="productSpecs" label="规格型号" width="150" show-overflow-tooltip />
          <el-table-column prop="costPrice" label="成本价" width="130" align="right">
            <template #default="{ row }">
              <span>{{ formatPrice(row.costPrice) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="suggestedPrice" label="建议售价" width="130" align="right">
            <template #default="{ row }">
              <span class="suggested-price">{{ formatPrice(row.suggestedPrice) }}</span>
            </template>
          </el-table-column>
          <el-table-column prop="profitMargin" label="成本加成率" width="120" align="center">
            <template #default="{ row }">
              <el-tag :type="getMarginColor(row.profitMargin)">
                {{ formatPercent(row.profitMargin) }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="effectiveDate" label="生效日期" width="130">
            <template #default="{ row }">
              {{ formatDate(row.effectiveDate) }}
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页产品：<strong>{{ pageTotals.count }} 个</strong></span>
        <span>已定价数：<strong>{{ pageTotals.pricedCount }} 个</strong></span>
        <span>低成本加成率品：<strong class="text-danger">{{ pageTotals.lowMarginCount }} 个</strong></span>
      </div>

      <!-- Pagination -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pricing.currentPage.value"
          v-model:page-size="pricing.pageSize.value"
          :total="pricing.total.value"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="pricing.handleSearch"
          @current-change="pricing.fetchData"
        />
      </div>
    </el-card>

    <!-- Pricing Drawer -->
    <AppDialog v-model="pricing.drawerVisible.value" title="产品定价设置" mode="form" width="650px" :loading="pricing.drawerLoading.value"
      :show-close="!pricing.submitting.value" :close-on-press-escape="!pricing.submitting.value" :close-on-click-modal="false">
      <div :aria-busy="pricing.drawerLoading.value" :inert="pricing.submitting.value" class="drawer-content">
        <el-descriptions :column="1" border class="mb-4">
          <el-descriptions-item label="产品编码">{{ pricing.currentProduct.value.code }}</el-descriptions-item>
          <el-descriptions-item label="产品名称">{{ pricing.currentProduct.value.name }}</el-descriptions-item>
          <el-descriptions-item label="规格型号">{{ pricing.currentProduct.value.specs }}</el-descriptions-item>
        </el-descriptions>

        <el-divider content-position="left">成本核算</el-divider>

        <div
          class="cost-section"
          @click="pricing.costType.value === 'bom' && pricing.pricingForm.productId ? openBomPriceDialog() : null"
        >
          <div class="cost-icon">
            <el-icon><Money /></el-icon>
          </div>
          <div class="cost-info">
            <div class="cost-label-row">
              <span class="label-text">{{ costTypeText }}</span>
            </div>
            <div class="cost-value-row">
              <span class="amount">{{ formatPrice(pricing.pricingForm.costPrice) }}</span>
            </div>
          </div>
          <div class="cost-actions">
            <el-button type="primary" link :loading="pricing.recalculating.value" @click.stop="pricing.recalculateCost">
              <el-icon class="mr-1"><Refresh /></el-icon> 重新计算
            </el-button>
            <el-divider direction="vertical" />
            <el-button v-if="pricing.costType.value === 'bom'" type="primary" link @click.stop="openBomPriceDialog">
              <el-icon class="mr-1"><List /></el-icon> 查看明细
            </el-button>
          </div>
        </div>

        <el-divider content-position="left">定价策略</el-divider>

        <el-form :model="pricing.pricingForm" :disabled="pricing.submitting.value || pricing.recalculating.value" label-position="top" :rules="pricing.rules" ref="formRef">
          <el-row :gutter="20">
            <el-col :span="12">
              <el-form-item label="目标成本加成率 (%)" prop="profitMargin">
                <el-input-number
                  v-model="pricing.pricingForm.profitMargin"
                  :precision="2"
                  :step="1"
                  @change="() => pricing.handleMarginChange(calculateAdjustedCost)"
                  class="w-full"
                />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="建议售价 (¥)" prop="suggestedPrice">
                <el-input-number
                  v-model="pricing.pricingForm.suggestedPrice"
                  :precision="2"
                  :min="0"
                  @change="() => pricing.handlePriceChange(calculateAdjustedCost)"
                  class="w-full"
                />
              </el-form-item>
            </el-col>
          </el-row>
          <p class="text-secondary">
            成本加成率 =（售价－调整后成本）÷ 调整后成本 × 100%。包材等参与成本的策略计入调整后成本；重新计算成本会保留售价并更新加成率。
          </p>

          <!-- 策略字段选择 -->
          <el-form-item label="策略字段">
            <el-select
              v-model="strategy.selectedFieldIds.value"
              multiple
              filterable
              clearable
              collapse-tags
              collapse-tags-tooltip
              :max-collapse-tags="2"
              placeholder="选择要应用的策略字段"
              class="w-full"
              @change="handleStrategyFieldsSelect"
            >
              <el-option
                v-for="field in strategy.availableFields.value"
                :key="field.id"
                :label="`${field.fieldLabel} (${field.unit})`"
                :value="field.id"
              />
            </el-select>
          </el-form-item>

          <!-- 选中字段值输入(紧凑布局) -->
          <el-form-item v-if="strategy.selectedFieldIds.value.length > 0" label="策略字段值">
            <el-row :gutter="12" class="strategy-fields-grid">
              <el-col :xs="24" :sm="12" v-for="fieldId in strategy.selectedFieldIds.value" :key="fieldId">
                <div class="strategy-field-compact">
                  <span class="field-name" :title="strategy.getFieldById(fieldId).fieldLabel">{{ strategy.getFieldById(fieldId).fieldLabel }}</span>
                  <el-input-number
                    v-model="strategy.getFieldById(fieldId).value"
                    :precision="2"
                    :min="0"
                    :step="1"
                    size="small"
                    controls-position="right"
                    @change="handleStrategyValueChange"
                  />
                  <span class="field-unit">{{ strategy.getFieldById(fieldId).unit }}</span>
                </div>
              </el-col>
            </el-row>
          </el-form-item>

          <el-form-item label="生效日期" prop="effectiveDate">
            <el-date-picker
              v-model="pricing.pricingForm.effectiveDate"
              type="date"
              placeholder="选择生效日期"
              class="w-full"
              value-format="YYYY-MM-DD"
              :disabled-date="date => date.getTime() > new Date().setHours(23, 59, 59, 999)"
            />
            <span class="text-secondary">未来调价请在生效当天保存。</span>
          </el-form-item>

          <el-form-item label="定价备注">
            <el-input
              v-model="pricing.pricingForm.remarks"
              type="textarea"
              :rows="3"
              placeholder="请输入备注信息"
            />
          </el-form-item>
        </el-form>
      </div>

      <template #footer>
        <el-button :disabled="pricing.submitting.value" @click="pricing.drawerVisible.value = false">取消</el-button>
        <el-button v-permission="'finance:pricing:update'" type="primary" :disabled="pricing.drawerLoading.value || pricing.recalculating.value" @click="handleSubmitPricing" :loading="pricing.submitting.value">保存定价</el-button>
      </template>
    </AppDialog>

    <!-- BOM Preview Dialog -->
    <BomPreviewDialog
      v-if="bomPreviewEverOpened"
      v-model="bom.bomVisible.value"
      :loading="bom.bomLoading.value"
      :data="bom.bomData.value"
      :product="pricing.currentProduct.value"
      :mode="bom.bomDialogMode.value"
      @adjust="(row) => bom.openPriceAdjustDialog(row, pricing.pricingForm.productId, bom.bomData.value?.bom?.id)"
      @history="(row) => bom.viewPriceHistory(row, pricing.pricingForm.productId)"
    />

    <!-- BOM Price Dialog -->
    <BomPriceDialog
      v-if="bomPriceEverOpened"
      v-model="bom.bomPriceDialogVisible.value"
      :loading="bom.bomPriceLoading.value"
      :data="bom.bomPriceData.value"
      @adjust="(row) => bom.openPriceAdjustDialog(row, pricing.pricingForm.productId, bom.bomPriceData.value?.bom?.id)"
      @history="(row) => bom.viewPriceHistory(row, pricing.pricingForm.productId)"
    />

    <!-- Price Adjust Dialog -->
    <PriceAdjustDialog
      v-if="priceAdjustEverOpened"
      v-model="bom.priceAdjustDialogVisible.value"
      :form="bom.priceAdjustForm"
      :submitting="bom.priceAdjustSubmitting.value"
      @update:form="updatePriceAdjustForm"
      @save="() => bom.savePriceAdjustment(pricing.pricingForm.productId)"
    />

    <!-- Price History Dialog -->
    <PriceHistoryDialog
      v-if="priceHistoryEverOpened"
      v-model="bom.priceHistoryDialogVisible.value"
      :loading="bom.priceHistoryLoading.value"
      :history="bom.priceHistory.value"
      :material-name="bom.currentHistoryMaterial.value"
    />

    <!-- Pricing History Dialog -->
    <PricingHistoryDialog
      v-if="pricingHistoryEverOpened"
      v-model="bom.historyVisible.value"
      :loading="bom.historyLoading.value"
      :history="bom.historyData.value"
    />

    <!-- Settings Drawer -->
    <SettingsDrawer
      v-if="settingsEverOpened"
      v-model="settingsVisible"
      v-model:active-tab="settingsActiveTab"
      :form="pricing.settingsForm"
      :strategy-fields="strategy.fieldsList.value"
      :fields-loading="strategy.fieldsLoading.value"
      :fields-mutating="strategy.submitting.value"
      :saving="pricing.savingSettings.value"
      :refresh-fields="refreshStrategyFields"
      @update:form="updatePricingSettingsForm"
      @save="handleSaveSettings"
      @reset="pricing.resetSettings"
      @add-field="strategy.handleAdd"
      @edit-field="strategy.handleEdit"
      @delete-field="strategy.handleDelete"
      @toggle-field="strategy.handleToggle"
    />

    <!-- Strategy Field Dialog -->
    <AppDialog
      v-model="strategy.dialogVisible.value"
      :title="strategy.form.id ? '编辑策略字段' : '新增策略字段'"
      mode="form"
      width="500px"
      :show-close="!strategy.submitting.value"
      :close-on-press-escape="!strategy.submitting.value"
      :close-on-click-modal="false"
    >
      <el-form :model="strategy.form" :disabled="strategy.submitting.value" label-width="100px" ref="strategyFormRef" :rules="strategy.rules">
        <el-form-item label="显示标签" prop="fieldLabel">
          <el-input v-model="strategy.form.fieldLabel" placeholder="如:模具摊销费" />
        </el-form-item>
        <el-form-item label="字段名" prop="fieldName">
          <el-input v-model="strategy.form.fieldName" placeholder="如:mold_amortization" :disabled="!!strategy.form.id" />
          <div class="form-tip">只能包含英文字母、数字和下划线</div>
        </el-form-item>
        <el-form-item label="字段类型" prop="fieldType">
          <el-select v-model="strategy.form.fieldType" class="w-full">
            <el-option label="金额" value="amount" />
            <el-option label="百分比" value="percentage" />
          </el-select>
        </el-form-item>
        <el-form-item label="单位" prop="unit">
          <el-input v-model="strategy.form.unit" placeholder="如:元/件、%等" />
        </el-form-item>
        <el-form-item label="参与成本">
          <el-switch v-model="strategy.form.isAdditive" :active-value="1" :inactive-value="0" />
          <div class="form-tip">开启后，该字段的数值将计入成本计算</div>
        </el-form-item>
        <el-form-item label="排序" prop="sortOrder">
          <el-input-number v-model="strategy.form.sortOrder" :min="0" :max="999" class="w-full" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="strategy.form.description" type="textarea" :rows="3" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="strategy.submitting.value" @click="strategy.dialogVisible.value = false">取消</el-button>
        <el-button v-permission="strategy.form.id ? 'finance:pricing:update' : 'finance:pricing:create'" type="primary" @click="handleSaveStrategyField" :loading="strategy.submitting.value">保存</el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import TableSkeleton from '@/components/common/TableSkeleton.vue'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { ref, onMounted, onActivated, watch, computed, defineAsyncComponent } from 'vue'
import { Search, Refresh, List, Download, Setting, Money, Edit, Clock } from '@element-plus/icons-vue'

// Utils
import { formatNumber } from '@/utils/format'
import { formatDate } from '@/utils/helpers/dateUtils'

// Composables
import { usePricing } from './composables/usePricing'
import { useBomAdjustment } from './composables/useBomAdjustment'
import { useStrategyFields } from './composables/useStrategyFields'
import { useFinanceBatchSelection } from '@/views/finance/composables/useFinanceBatchSelection'

// Components
const BomPreviewDialog = defineAsyncComponent(() => import('./components/BomPreviewDialog.vue'))
const BomPriceDialog = defineAsyncComponent(() => import('./components/BomPriceDialog.vue'))
const PriceAdjustDialog = defineAsyncComponent(() => import('./components/PriceAdjustDialog.vue'))
const PriceHistoryDialog = defineAsyncComponent(() => import('./components/PriceHistoryDialog.vue'))
const PricingHistoryDialog = defineAsyncComponent(() => import('./components/PricingHistoryDialog.vue'))
const SettingsDrawer = defineAsyncComponent(() => import('./components/SettingsDrawer.vue'))

const pricingTableRef = ref(null)
const selectedProduct = ref(null)

// ========== Composables ==========
const pricing = usePricing()
const { checkedRows: pricingCheckedRows, onBatchSelectionChange: onPricingSelectionChange } = useFinanceBatchSelection(() => pricing.tableData.value, pricingTableRef)
const bom = useBomAdjustment()
const strategy = useStrategyFields()
const refreshStrategyFields = () => Promise.all([strategy.loadFields(), strategy.loadAvailableFields()])

// ========== 设置 ==========
const settingsVisible = ref(false)
const bomPreviewEverOpened = ref(false)
const bomPriceEverOpened = ref(false)
const priceAdjustEverOpened = ref(false)
const priceHistoryEverOpened = ref(false)
const pricingHistoryEverOpened = ref(false)
const settingsEverOpened = ref(false)
watch(() => bom.bomVisible.value, (visible) => { if (visible) bomPreviewEverOpened.value = true }, { immediate: true })
watch(() => bom.bomPriceDialogVisible.value, (visible) => { if (visible) bomPriceEverOpened.value = true }, { immediate: true })
watch(() => bom.priceAdjustDialogVisible.value, (visible) => { if (visible) priceAdjustEverOpened.value = true }, { immediate: true })
watch(() => bom.priceHistoryDialogVisible.value, (visible) => { if (visible) priceHistoryEverOpened.value = true }, { immediate: true })
watch(() => bom.historyVisible.value, (visible) => { if (visible) pricingHistoryEverOpened.value = true }, { immediate: true })
watch(settingsVisible, (visible) => { if (visible) settingsEverOpened.value = true }, { immediate: true })
const settingsActiveTab = ref('thresholds')
const showAdvancedSearch = ref(false)

const resetSearch = () => {
  pricing.searchQuery.value = ''
  pricing.filterType.value = ''
  pricing.handleSearch()
}

// ========== Computed ==========
const costTypeText = computed(() => {
  if (!pricing.costComplete.value) return '成本明细不完整'
  return { bom: '已审核BOM成本', purchase: '采购成本', frozen_standard: '冻结标准成本', none: '缺少有效成本' }[pricing.costType.value] || '缺少有效成本'
})

const getMarginColor = (margin) => {
  if (margin === null || margin === undefined || margin === '') return 'info'
  if (margin < pricing.settingsForm.lowMarginThreshold) return 'danger'
  if (margin < pricing.settingsForm.lowMarginThreshold * 2) return 'warning'
  return 'success'
}

const formatPrice = (value) => {
  const formatted = formatNumber(value)
  return formatted === '-' ? '-' : `¥${formatted}`
}

const formatPercent = (value) => {
  const formatted = formatNumber(value)
  return formatted === '-' ? '-' : `${formatted}%`
}

const pricingStats = computed(() => {
  const rows = pricing.tableData.value || []
  const count = rows.length
  const priced = rows.filter(r => r.id != null)
  const lowMargin = rows.filter(r => r.profitMargin !== null && r.profitMargin !== undefined && r.profitMargin < pricing.settingsForm.lowMarginThreshold)
  const marginSum = priced.reduce((sum, r) => sum + (Number(r.profitMargin) || 0), 0)
  return {
    totalCount: pricing.total.value || count,
    pricedCount: priced.length,
    lowMarginCount: lowMargin.length,
    avgMargin: priced.length > 0 ? (marginSum / priced.length).toFixed(1) : 0
  }
})

const pageTotals = computed(() => {
  const rows = pricing.tableData.value || []
  const priced = rows.filter(r => r.id != null)
  const lowMargin = rows.filter(r => r.profitMargin !== null && r.profitMargin !== undefined && r.profitMargin < pricing.settingsForm.lowMarginThreshold)
  return {
    count: rows.length,
    pricedCount: priced.length,
    lowMarginCount: lowMargin.length
  }
})

function handleRowSelect(row) {
  selectedProduct.value = row || null
}

function handleRowClick(row) {
  selectedProduct.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    openPricingDrawer(row)
  }
}

// ========== 策略字段计算 ==========
const calculateAdjustedCost = () => {
  return strategy.calculateAdjustedCost(pricing.pricingForm.costPrice)
}

// 策略字段选择变更时触发
const handleStrategyFieldsSelect = (selectedIds) => {
  strategy.handleFieldsChange(selectedIds)
  handleStrategyValueChange()
}

const handleStrategyValueChange = () => {
  if (pricing.pricingForm.profitMargin > 0) {
    pricing.handleMarginChange(calculateAdjustedCost)
  } else if (pricing.pricingForm.suggestedPrice > 0) {
    pricing.handlePriceChange(calculateAdjustedCost)
  }
}

// ========== 事件处理 ==========
const formRef = ref(null)
const strategyFormRef = ref(null)

const openPricingDrawer = (row) => {
  pricing.handleEdit(row, strategy.availableFields, strategy.selectedFieldIds)
}

const openBomPriceDialog = () => {
  bom.handleViewBomPrice(pricing.pricingForm.productId)
}

const updatePriceAdjustForm = (nextForm) => {
  Object.assign(bom.priceAdjustForm, nextForm)
}

const updatePricingSettingsForm = (nextForm) => {
  Object.assign(pricing.settingsForm, nextForm)
}

const handleSubmitPricing = async () => {
  pricing.formRef.value = formRef.value
  const selectedStrategies = strategy.getSelectedStrategies()
  await pricing.submitPricing(selectedStrategies)
}

const handleSaveSettings = async () => {
  if (await pricing.saveSettings()) settingsVisible.value = false
}

const handleSaveStrategyField = async () => {
  strategy.formRef.value = strategyFormRef.value
  await strategy.save()
}

// ========== Watchers ==========
watch(settingsVisible, (newVal) => {
  if (newVal && settingsActiveTab.value === 'strategy-fields') {
    strategy.loadFields()
  }
})

watch(settingsActiveTab, (newTab) => {
  if (newTab === 'strategy-fields' && settingsVisible.value) {
    strategy.loadFields()
  }
})

// ========== Lifecycle ==========
let activatedOnce = false
onMounted(() => {
  pricing.loadSettings()
  pricing.fetchData()
  strategy.loadAvailableFields()
  activatedOnce = true
})

onActivated(() => {
  if (activatedOnce) {
    pricing.fetchData()
  }
})
</script>

<style scoped>
.pricing-container {
  padding: 20px;
}

.suggested-price {
  font-weight: 700;
  color: var(--el-color-primary);
}

.font-weight-700 {
  font-weight: 700;
}

.pagination-container {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

.drawer-content {
  padding: 20px;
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

/* Cost Section Styles */
.cost-section {
  display: flex;
  align-items: center;
  margin-bottom: 24px;
  padding: 20px 24px;
  background-color: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter);
  border-radius: 8px;
  cursor: pointer;
  transition: all 0.3s;
}

.cost-section:hover {
  border-color: var(--el-color-primary-light-5);
}

.cost-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  background: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
  display: flex;
  justify-content: center;
  align-items: center;
  font-size: 24px;
  margin-right: 20px;
}

.cost-info {
  flex: 1;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.cost-label-row {
  display: flex;
  align-items: center;
  margin-bottom: 6px;
  font-size: 14px;
  color: var(--el-text-color-secondary);
}

.cost-label-row .label-text {
  margin-right: 8px;
}

.cost-value-row {
  display: flex;
  align-items: baseline;
  color: var(--el-text-color-primary);
}

.cost-value-row .amount {
  font-size: 30px;
  font-weight: bold;
}

.cost-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-left: 20px;
  border-left: 1px solid var(--el-border-color-lighter);
}

.strategy-fields-grid {
  width: 100%;
  margin-bottom: 8px;
}

.strategy-field-compact {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 10px;
  background: var(--el-fill-color-light);
  border-radius: 6px;
  margin-bottom: 8px;
}

.strategy-field-compact .field-name {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--el-text-color-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.strategy-field-compact .field-unit {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
  min-width: 24px;
  white-space: nowrap;
}

.strategy-field-compact :deep(.el-input-number) {
  flex: 0 0 112px;
  width: 112px;
}

.form-tip {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-top: 4px;
}

</style>
