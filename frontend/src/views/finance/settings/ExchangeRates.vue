<!--
/**
 * ExchangeRates.vue
 * @description 多币种外汇汇率序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page page-container">
    <PageHeader title="汇率管理" subtitle="维护各币种与人民币的汇率，支持外币结算与报表折算">
      <template #actions>
        <el-button v-permission="'finance:exchange-rates:update'" type="primary" :disabled="saving || deletingId !== null" :icon="Plus" @click="openForm">新增汇率</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="fetchList">刷新</el-button>
      </template>
    </PageHeader>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.totalCount }}</div>
        <div class="stat-label">汇率记录总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ exchangeStats.currencyCount }}</div>
        <div class="stat-label">覆盖外币币种</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ exchangeStats.apiCount }}</div>
        <div class="stat-label">自动同步汇率</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ exchangeStats.manualCount }}</div>
        <div class="stat-label">手工维护汇率</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>外汇汇率序时台账</strong>
          <TableInteractionHelp content="维护各外币与记账本位币换算比率。单击行选中汇率记录，右上工具栏可快捷删除" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:exchange-rates:update'"
              type="primary"
              size="small"
              :icon="Plus"
              :disabled="saving || deletingId !== null"
              @click="openForm"
            >
              新增汇率
            </el-button>
            <el-popconfirm
              v-if="selectedRate"
              title="确定删除此汇率记录吗？"
              @confirm="handleDelete(selectedRate.id)"
            >
              <template #reference>
                <el-button
                  v-permission="'finance:exchange-rates:update'"
                  type="danger"
                  plain
                  size="small"
                  :icon="Delete"
                  :loading="deletingId === selectedRate.id"
                  :disabled="loading || saving || deletingId !== null"
                >
                  删除汇率
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="fetchList"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="fetchList"
            :loading="loading || saving || deletingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || saving || deletingId !== null) || busy" @click="fetchList">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div class="journal-selection" aria-live="polite">
          <template v-if="selectedRate">
            <span>折算币种：<strong>{{ selectedRate.fromCurrency }} → {{ selectedRate.toCurrency }}</strong></span>
            <span>汇率：<strong>{{ Number(selectedRate.rate).toFixed(6) }}</strong></span>
            <span>生效日期：<strong>{{ selectedRate.effectiveDate }}</strong></span>
            <span>
              来源：
              <el-tag size="small" :type="isAutoSource(selectedRate.source) ? 'success' : 'info'">
                {{ isAutoSource(selectedRate.source) ? '自动获取' : '手工录入' }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 条记录</span>
        </div>
      </div>

      <!-- 数据表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="rateTableRef"
          :data="tableData"
          row-key="id"
          v-loading="loading"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无汇率记录" />
          </template>
          <el-table-column prop="fromCurrency" label="源币种" width="120" />
          <el-table-column prop="toCurrency" label="目标币种" width="120" />
          <el-table-column prop="rate" label="汇率" width="160" align="right">
            <template #default="{ row }">{{ Number(row.rate).toFixed(6) }}</template>
          </el-table-column>
          <el-table-column prop="effectiveDate" label="生效日期" width="140" />
          <el-table-column prop="source" label="来源" width="110" align="center">
            <template #default="{ row }">
              <el-tag size="small" :type="isAutoSource(row.source) ? 'success' : 'info'">
                {{ isAutoSource(row.source) ? '自动' : '手动' }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" min-width="180" />

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页汇率：<strong>{{ pageTotals.count }} 条</strong></span>
        <span>覆盖币种：<strong>{{ pageTotals.currencyCount }} 种</strong></span>
      </div>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="fetchList"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="formVis"
      title="新增汇率"
      mode="form"
      width="400px"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
      :show-close="!saving"
    >
      <el-form :model="form" :disabled="saving" label-width="90px">
        <el-form-item label="源币种" required>
          <el-select v-model="form.fromCurrency" filterable class="w-full">
            <el-option v-for="c in currencies" :key="c" :label="c" :value="c" />
          </el-select>
        </el-form-item>
        <el-form-item label="目标币种"><el-input v-model="form.toCurrency" placeholder="默认 CNY" /></el-form-item>
        <el-form-item label="汇率" required><el-input-number v-model="form.rate" :precision="6" :min="0" class="w-full" /></el-form-item>
        <el-form-item label="生效日期" required><el-date-picker v-model="form.effectiveDate" type="date" value-format="YYYY-MM-DD" class="w-full" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="formVis = false">取消</el-button>
        <el-button v-permission="'finance:exchange-rates:update'" type="primary" @click="handleSave" :loading="saving">保存</el-button>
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
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Plus, Delete, Refresh } from '@element-plus/icons-vue'
import { exchangeRateApi } from '@/api/enhanced'

const rateTableRef = ref(null)
const selectedRate = ref(null)

const loading = ref(false)
const saving = ref(false)
const deletingId = ref(null)
let listVersion = 0
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize())
const total = ref(0)
const tableData = ref([])
const globalStats = ref(null)
const formVis = ref(false)
const form = ref({})

const currencies = ['USD','EUR','GBP','JPY','KRW','HKD','TWD','SGD','AUD','CAD','CHF','THB','MYR','PHP','VND','IDR','INR']
const isAutoSource = (source) => source === 'api' || String(source || '').startsWith('public:')

const exchangeStats = computed(() => {
  if (globalStats.value) {
    return {
      totalCount: Number(globalStats.value.totalCount || 0),
      currencyCount: Number(globalStats.value.currencyCount || 0),
      apiCount: Number(globalStats.value.apiCount || 0),
      manualCount: Number(globalStats.value.manualCount || 0)
    }
  }
  const rows = tableData.value || []
  const uniqueCurrencies = new Set(rows.map(r => r.fromCurrency).filter(Boolean))
  return {
    totalCount: total.value || rows.length,
    currencyCount: uniqueCurrencies.size,
    apiCount: rows.filter(r => isAutoSource(r.source)).length,
    manualCount: rows.filter(r => !isAutoSource(r.source)).length
  }
})

const pageTotals = computed(() => {
  const rows = tableData.value || []
  const uniqueCurrencies = new Set(rows.map(r => r.fromCurrency).filter(Boolean))
  return {
    count: rows.length,
    currencyCount: uniqueCurrencies.size
  }
})

function handleRowSelect(row) {
  selectedRate.value = row || null
}

function handleRowClick(row) {
  selectedRate.value = row || null
}

const handleSizeChange = (size) => {
  pageSize.value = size
  page.value = 1
  void fetchList()
}

const fetchList = async () => {
  const version = ++listVersion
  loading.value = true
  try {
    const res = await exchangeRateApi.getList({ page: page.value, pageSize: pageSize.value })
    if (version !== listVersion) return
    const d = res.data || res
    tableData.value = d.list || []
    total.value = d.total || 0
    globalStats.value = d.stats || null
    if (selectedRate.value) {
      selectedRate.value = tableData.value.find(r => r.id === selectedRate.value.id) || null
    }
  } catch (error) {
    if (version !== listVersion) return
    tableData.value = []
    globalStats.value = null
    selectedRate.value = null
    total.value = 0
    ElMessage.error(getApiErrorMessage(error, '加载失败'))
  } finally {
    if (version === listVersion) loading.value = false
  }
}

const openForm = () => {
  if (saving.value || deletingId.value !== null) return
  form.value = { fromCurrency: 'USD', toCurrency: 'CNY', rate: 0, effectiveDate: '' }
  formVis.value = true
}

const handleSave = async () => {
  if (saving.value || deletingId.value !== null) return
  const { fromCurrency, toCurrency, effectiveDate } = form.value
  const rate = Number(form.value.rate)
  if (!currencies.includes(fromCurrency) || !/^[A-Z]{3}$/.test(toCurrency || '') || fromCurrency === toCurrency
    || !Number.isFinite(rate) || rate <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate || '')) {
    return ElMessage.warning('请选择不同的有效币种，填写大于零的汇率和生效日期')
  }
  saving.value = true
  try {
    await exchangeRateApi.create({ fromCurrency, toCurrency, rate, effectiveDate })
    ElMessage.success('保存成功')
    formVis.value = false
    await fetchList()
  } catch (e) {
    ElMessage.error(getApiErrorMessage(e, '保存失败'))
  } finally {
    saving.value = false
  }
}

const handleDelete = async (id) => {
  if (!id || loading.value || saving.value || deletingId.value !== null) return
  deletingId.value = id
  try {
    await exchangeRateApi.delete(id)
    ElMessage.success('已删除')
    selectedRate.value = null
    if (tableData.value.length === 1 && page.value > 1) page.value -= 1
    await fetchList()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '删除失败'))
  } finally {
    deletingId.value = null
  }
}

onMounted(fetchList)

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(tableData, rateTableRef)
const batchActions = createFinanceBatchActions('exchangeRates', exchangeRateApi)
</script>

<style scoped>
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

</style>
