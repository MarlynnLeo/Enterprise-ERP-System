<!--
  采购三单匹配（PO – 收货 – 发票）MVP
-->
<template>
  <div class="module-page three-way-match-page">
    <PageHeader
      title="三单匹配"
      subtitle="采购订单 / 入库收货 / 供应商发票数量与金额核对（容差内可确认）"
    >
      <template #actions>
        <el-button
          type="primary"
          :loading="creating"
          v-permission="'finance:ap:create'"
          @click="openCreate"
        >从入库单创建</el-button>
        <el-button :icon="Refresh" @click="loadList">刷新</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard :loading="loading" @search="loadList" @reset="resetFilter">
      <template #basic>
        <el-form-item label="状态">
          <el-select v-model="filter.status" clearable placeholder="全部">
            <el-option label="草稿/已匹配" value="matched" />
            <el-option label="差异" value="variance" />
            <el-option label="已确认" value="confirmed" />
            <el-option label="已取消" value="cancelled" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ matchStats.totalCount }}</div>
        <div class="stat-label">匹配单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ matchStats.pendingCount }}</div>
        <div class="stat-label">待处理/有差异</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ formatCurrency(matchStats.totalReceipt) }}</div>
        <div class="stat-label">收货总金额</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ formatCurrency(matchStats.totalInvoice) }}</div>
        <div class="stat-label">发票总金额</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>三单匹配序时台账</strong>
          <TableInteractionHelp content="核对采购订单、收货入库与应付发票金额一致性。单击行选中匹配单，双击查看明细并办理业务" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              type="primary"
              size="small"
              :icon="Plus"
              v-permission="'finance:ap:create'"
              :loading="creating"
              @click="openCreate"
            >
              新建匹配
            </el-button>
            <el-button
              v-if="selectedMatch"
              size="small"
              :icon="View"
              v-permission="'finance:ap:view'"
              @click="openDetail(selectedMatch)"
            >
              查看明细
            </el-button>
            <el-button
              v-if="selectedMatch && ['matched', 'variance', 'draft'].includes(selectedMatch.status)"
              v-permission="'finance:ap:update'"
              type="warning"
              plain
              size="small"
              :icon="Edit"
              @click="openEdit(selectedMatch)"
            >
              调发票
            </el-button>
            <el-button
              v-if="selectedMatch && (selectedMatch.status === 'matched' || selectedMatch.status === 'variance')"
              v-permission="'finance:ap:update'"
              type="success"
              plain
              size="small"
              :icon="Check"
              :loading="confirmingId === selectedMatch.id"
              :disabled="cancellingId !== null || savingLines"
              @click="confirm(selectedMatch)"
            >
              确认匹配
            </el-button>
            <el-button
              v-if="selectedMatch && ['matched', 'variance', 'confirmed', 'draft'].includes(selectedMatch.status)"
              v-permission="'finance:ap:update'"
              type="danger"
              plain
              size="small"
              :icon="Close"
              :loading="cancellingId === selectedMatch.id"
              :disabled="confirmingId !== null || savingLines"
              @click="cancelMatch(selectedMatch)"
            >
              取消匹配
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadList"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadList"
            :loading="loading || creating || savingLines || confirmingId !== null || cancellingId !== null"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || creating || savingLines || confirmingId !== null || cancellingId !== null) || busy" @click="loadList">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedMatch">
            <span>匹配单号：<strong>{{ selectedMatch.matchNo }}</strong></span>
            <span>入库单：<strong>{{ selectedMatch.receiptNo }}</strong></span>
            <span>供应商：<strong>{{ selectedMatch.supplierName }}</strong></span>
            <span>收货金额：<strong>{{ formatCurrency(selectedMatch.receiptAmount) }}</strong></span>
            <span>发票金额：<strong>{{ formatCurrency(selectedMatch.invoiceAmount) }}</strong></span>
            <span>
              差异金额：
              <strong :class="{ 'text-danger': Math.abs(selectedMatch.amountVariance) > 0.01 }">
                {{ formatCurrency(selectedMatch.amountVariance) }}
              </strong>
            </span>
            <span>
              状态：
              <el-tag :type="statusType(selectedMatch.status)" size="small">
                {{ statusLabel(selectedMatch.status) }}
              </el-tag>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 条匹配单</span>
        </div>
      </div>

      <!-- 主表格（无可见操作列） -->
      <div class="table-container">
        <el-table
          ref="matchTableRef"
          :data="list"
          border
          stripe
          highlight-current-row
          class="journal-table table-row-click w-full"
          v-loading="loading"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无匹配单" />
          </template>
          <el-table-column prop="matchNo" label="匹配单号" min-width="140" />
          <el-table-column prop="receiptNo" label="入库单号" min-width="140" />
          <el-table-column prop="supplierName" label="供应商" min-width="140" show-overflow-tooltip />
          <el-table-column prop="receiptAmount" label="收货金额" width="120" align="right">
            <template #default="{ row }">{{ formatCurrency(row.receiptAmount) }}</template>
          </el-table-column>
          <el-table-column prop="invoiceAmount" label="发票金额" width="120" align="right">
            <template #default="{ row }">{{ formatCurrency(row.invoiceAmount) }}</template>
          </el-table-column>
          <el-table-column prop="amountVariance" label="金额差异" width="110" align="right">
            <template #default="{ row }">
              <span :class="{ 'text-danger': Math.abs(row.amountVariance) > 0.01 }">
                {{ formatCurrency(row.amountVariance) }}
              </span>
            </template>
          </el-table-column>
          <el-table-column prop="status" label="状态" width="100" align="center">
            <template #default="{ row }">
              <el-tag :type="statusType(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>本页匹配汇总：</span>
        <span>本页匹配 <strong>{{ pageTotals.count }} 项</strong></span>
        <span>收货金额合计 <strong>{{ formatCurrency(pageTotals.receiptAmount) }}</strong></span>
        <span>发票金额合计 <strong>{{ formatCurrency(pageTotals.invoiceAmount) }}</strong></span>
        <span>差异金额合计 <strong>{{ formatCurrency(pageTotals.varianceAmount) }}</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-wrapper">
        <el-pagination
          :page-sizes="PAGE_SIZE_OPTIONS"
          v-model:current-page="page"
          v-model:page-size="pageSize"
          :total="total"
          background
          layout="total, sizes, prev, pager, next"
          @size-change="handleSizeChange"
          @current-change="loadList"
        />
      </div>
    </el-card>

    <AppDialog
      v-model="createVisible"
      :show-close="!creating"
      :close-on-press-escape="!creating"
      :close-on-click-modal="!creating"
      title="从入库单创建三单匹配"
      mode="form"
      width="560px"
    >
      <el-form label-width="110px" :disabled="creating">
        <el-form-item label="入库单" required>
          <el-select
            v-model="createForm.receiptId"
            filterable
            remote
            clearable
            :remote-method="debouncedSearchReceipts"
            :loading="receiptLoading"
            placeholder="搜索入库单号 / 供应商"
            class="w-full"
          >
            <el-option
              v-for="r in receiptOptions"
              :key="r.id"
              :label="`${r.receiptNo} · ${r.supplierName || ''} · ${formatSettlementAmount(r.totalAmount ?? 0, r)}`"
              :value="r.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="供应商票号">
          <el-input v-model="createForm.supplierInvoiceNumber" placeholder="可选，便于对账" />
        </el-form-item>
        <el-alert
          type="info"
          :closable="false"
          show-icon
          title="匹配逻辑"
          description="按物料汇总：PO 量价、收货合格量/价、发票量价（默认等于收货）。容差内可确认；开启「强制三单匹配」后须确认才能确认应付发票。"
        />
      </el-form>
      <template #footer>
        <el-button :disabled="creating" @click="createVisible = false">取消</el-button>
        <el-button v-permission="'finance:ap:create'" type="primary" :loading="creating" @click="doCreate">创建</el-button>
      </template>
        </AppDialog>

    <AppDialog
      v-model="detailVisible"
      :show-close="!savingLines"
      :close-on-press-escape="!savingLines"
      :close-on-click-modal="!savingLines"
      title="匹配明细"
      mode="view"
      content-width="wide"
      :detail-navigation="matchDetailNavigation"
      :loading="detailLoading"
      :detail-loading="loading || detailLoading || savingLines"
      :detail-record="detail"
    >
      <el-descriptions v-if="detail" :column="3" border class="mb-md">
        <el-descriptions-item label="匹配单号">{{ detail.matchNo }}</el-descriptions-item>
        <el-descriptions-item label="入库单">{{ detail.receiptNo }}</el-descriptions-item>
        <el-descriptions-item label="供应商">{{ detail.supplierName }}</el-descriptions-item>
        <el-descriptions-item label="状态">{{ statusLabel(detail.status) }}</el-descriptions-item>
        <el-descriptions-item label="结果">{{ detail.matchResult }}</el-descriptions-item>
        <el-descriptions-item label="金额差异">
          {{ formatCurrency(detail.amountVariance) }}
        </el-descriptions-item>
      </el-descriptions>
      <el-table v-if="detail" :data="editMode ? editLines : detail.items || []" data-no-auto-sort border size="small">
        <el-table-column prop="materialCode" label="物料" width="120" />
        <el-table-column prop="materialName" label="名称" min-width="120" />
        <el-table-column prop="poQty" label="PO数量" width="80" />
        <el-table-column prop="receiptQty" label="收货数量" width="80" />
        <el-table-column label="发票数量" width="110">
          <template #default="{ row }">
            <el-input-number
              v-if="editMode"
              v-model="row.invoiceQty"
              :min="0"
              :precision="4"
              :controls="false"
              class="w-full"
              size="small"
            />
            <span v-else>{{ row.invoiceQty }}</span>
          </template>
        </el-table-column>
        <el-table-column label="发票单价" width="110">
          <template #default="{ row }">
            <el-input-number
              v-if="editMode"
              v-model="row.invoicePrice"
              :min="0"
              :precision="6"
              :controls="false"
              class="w-full"
              size="small"
            />
            <span v-else>{{ row.invoicePrice }}</span>
          </template>
        </el-table-column>
        <el-table-column prop="qtyVariance" label="数量差" width="80" />
        <el-table-column prop="amountVariance" label="金额差" width="100">
          <template #default="{ row }">{{ formatCurrency(row.amountVariance) }}</template>
        </el-table-column>
        <el-table-column label="容差内" width="80">
          <template #default="{ row }">
            <el-tag :type="row.withinTolerance ? 'success' : 'danger'" size="small">
              {{ row.withinTolerance ? '是' : '否' }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>
      <template #footer>
        <el-button
          v-if="!editMode && detail && (detail.status === 'matched' || detail.status === 'variance')"
          type="success"
          v-permission="'finance:ap:update'"
          :loading="confirmingId === detail.id"
          @click="confirm(detail)"
        >
          确认匹配
        </el-button>
        <el-button
          v-if="!editMode && detail && ['matched', 'variance', 'draft'].includes(detail?.status)"
          type="warning"
          v-permission="'finance:ap:update'"
          @click="openEdit(detail)"
        >
          调发票
        </el-button>
        <el-button
          v-if="editMode"
          type="primary"
          v-permission="'finance:ap:update'"
          :loading="savingLines"
          @click="saveLines"
        >
          保存发票量价
        </el-button>
        <el-button :disabled="savingLines" @click="detailVisible = false">关闭</el-button>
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
import { ref, reactive, computed, onMounted, onActivated, watch } from 'vue'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Refresh, View, Edit, Check, Close, Plus } from '@element-plus/icons-vue'
import { financeApi } from '@/api/finance'
import { purchaseApi } from '@/api/purchase'
import { formatCurrency } from '@/utils/format'
import { formatSettlementAmount } from '../components/settlementCurrency'
import { parsePaginatedData, parseListData } from '@/utils/responseParser'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

const matchTableRef = ref(null)
const selectedMatch = ref(null)

const loading = ref(false)
const creating = ref(false)
const confirmingId = ref(null)
const cancellingId = ref(null)
const list = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const filter = reactive({ status: '' })
const createVisible = ref(false)
const createForm = reactive({ receiptId: null, supplierInvoiceNumber: '' })
const detailVisible = ref(false)
const detail = ref(null)
let detailLoadedForSession = false
const detailLoading = ref(false)
const editMode = ref(false)
const editLines = ref([])
const savingLines = ref(false)
const detailRequests = usePageRequestScope({
  onLeave: () => { detailVisible.value = false },
})
watch(detailVisible, visible => {
  if (!visible) {
    detailRequests.start('detail')
    detailLoading.value = false
    detailLoadedForSession = false
  }
}, { flush: 'sync' })
const receiptOptions = ref([])
const receiptLoading = ref(false)

const {
  previousItem: previousMatch,
  nextItem: nextMatch,
  hasPrevious: hasPreviousMatch,
  hasNext: hasNextMatch,
  setCurrentItem: setCurrentMatch,
} = useListDetailNavigation(list)
const matchDetailNavigation = computed(() => ({
  hasPrevious: !editMode.value && hasPreviousMatch.value,
  hasNext: !editMode.value && hasNextMatch.value,
  loading: loading.value || detailLoading.value || savingLines.value || confirmingId.value !== null || cancellingId.value !== null,
  previous: () => previousMatch.value && openDetail(previousMatch.value),
  next: () => nextMatch.value && openDetail(nextMatch.value),
}))

const matchStats = computed(() => {
  const rows = list.value || []
  return {
    totalCount: total.value || rows.length,
    pendingCount: rows.filter((r) => r.status === 'variance' || r.status === 'matched').length,
    totalReceipt: rows.reduce((sum, r) => sum + (Number(r.receiptAmount) || 0), 0),
    totalInvoice: rows.reduce((sum, r) => sum + (Number(r.invoiceAmount) || 0), 0),
  }
})

const pageTotals = computed(() => {
  const rows = list.value || []
  return {
    count: rows.length,
    receiptAmount: rows.reduce((sum, r) => sum + (Number(r.receiptAmount) || 0), 0),
    invoiceAmount: rows.reduce((sum, r) => sum + (Number(r.invoiceAmount) || 0), 0),
    varianceAmount: rows.reduce((sum, r) => sum + (Number(r.amountVariance) || 0), 0),
  }
})

function handleRowSelect(row) {
  selectedMatch.value = row || null
}

function handleRowClick(row) {
  selectedMatch.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    openDetail(row)
  }
}

function statusLabel(s) {
  return (
    {
      draft: '草稿',
      matched: '已匹配',
      variance: '有差异',
      confirmed: '已确认',
      cancelled: '已取消',
    }[s] || s
  )
}
function statusType(s) {
  return (
    {
      matched: 'success',
      variance: 'danger',
      confirmed: 'primary',
      cancelled: 'info',
    }[s] || 'info'
  )
}

let listRequestSeq = 0

async function loadList() {
  const requestSeq = ++listRequestSeq
  loading.value = true
  try {
    const res = await financeApi.listThreeWayMatches({
      page: page.value,
      pageSize: pageSize.value,
      status: filter.status || undefined,
    })
    if (requestSeq !== listRequestSeq) return
    const parsed = parsePaginatedData(res, { enableLog: false })
    list.value = parsed.list
    total.value = parsed.total
    if (selectedMatch.value) {
      selectedMatch.value = list.value.find((r) => r.id === selectedMatch.value.id) || null
    }
  } catch (e) {
    if (requestSeq !== listRequestSeq) return
    ElMessage.error(getApiErrorMessage(e, '加载失败'))
  } finally {
    if (requestSeq === listRequestSeq) loading.value = false
  }
}

function handleSizeChange(val) {
  pageSize.value = val
  page.value = 1
  loadList()
}

function resetFilter() {
  filter.status = ''
  page.value = 1
  loadList()
}

async function searchReceipts(keyword = '') {
  receiptLoading.value = true
  try {
    const res = await purchaseApi.getReceipts({
      page: 1,
      pageSize: 30,
      status: 'completed',
      keyword: keyword || undefined,
    })
    const { list: rows } = parsePaginatedData(res, { enableLog: false })
    receiptOptions.value = rows.length ? rows : parseListData(res, { enableLog: false })
  } catch {
    receiptOptions.value = []
  } finally {
    receiptLoading.value = false
  }
}

const debouncedSearchReceipts = createDebouncedRemoteSearch(searchReceipts)

function openCreate() {
  if (creating.value) return
  createForm.receiptId = null
  createForm.supplierInvoiceNumber = ''
  createVisible.value = true
  searchReceipts('')
}

async function doCreate() {
  const id = parseInt(createForm.receiptId, 10)
  if (!id) {
    ElMessage.warning('请选择入库单')
    return
  }
  if (creating.value) return
  creating.value = true
  try {
    await financeApi.createThreeWayMatchFromReceipt(id, {
      supplierInvoiceNumber: createForm.supplierInvoiceNumber || undefined,
    })
    ElMessage.success('匹配单已创建')
    createVisible.value = false
    loadList()
  } catch (e) {
    ElMessage.error(getApiErrorMessage(e, '创建失败'))
  } finally {
    creating.value = false
  }
}

async function openDetail(row) {
  if (!row?.id || detailLoading.value || savingLines.value || confirmingId.value !== null || cancellingId.value !== null) return
  const isCurrent = detailRequests.start('detail')
  detailLoading.value = true
  detailVisible.value = true
  try {
    const res = await financeApi.getThreeWayMatch(row.id)
    if (!isCurrent()) return
    detail.value = res?.data || res
    editMode.value = false
    editLines.value = []
    setCurrentMatch(row)
    detailLoadedForSession = true
  } catch (e) {
    if (!isCurrent()) return
    ElMessage.error(getApiErrorMessage(e, '加载明细失败'))
    if (!detailLoadedForSession) detailVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

async function openEdit(row) {
  if (!row?.id || detailLoading.value || savingLines.value || confirmingId.value !== null || cancellingId.value !== null) return
  const isCurrent = detailRequests.start('detail')
  detailLoading.value = true
  detailVisible.value = true
  try {
    const res = await financeApi.getThreeWayMatch(row.id)
    if (!isCurrent()) return
    detail.value = res?.data || res
    editLines.value = (detail.value.items || []).map((it) => ({
      id: it.id,
      materialId: it.materialId ?? it.material_id,
      materialCode: it.materialCode ?? it.material_code,
      materialName: it.materialName ?? it.material_name,
      poQty: it.poQty ?? it.po_qty,
      receiptQty: it.receiptQty ?? it.receipt_qty,
      invoiceQty: Number(it.invoiceQty ?? it.invoice_qty),
      invoicePrice: Number(it.invoicePrice ?? it.invoice_price),
      qtyVariance: it.qtyVariance ?? it.qty_variance,
      amountVariance: it.amountVariance ?? it.amount_variance,
      withinTolerance: it.withinTolerance ?? it.within_tolerance,
    }))
    editMode.value = true
    setCurrentMatch(row)
    detailLoadedForSession = true
  } catch (e) {
    if (!isCurrent()) return
    ElMessage.error(getApiErrorMessage(e, '加载明细失败'))
    if (!detailLoadedForSession) detailVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

async function saveLines() {
  if (!detail.value?.id || savingLines.value) return
  const targetId = detail.value.id
  if (editLines.value.some(line => !Number.isFinite(line.invoiceQty) || line.invoiceQty < 0 ||
    !Number.isFinite(line.invoicePrice) || line.invoicePrice < 0)) {
    ElMessage.warning('请填写有效的发票数量和单价')
    return
  }
  const isCurrent = detailRequests.start('save')
  savingLines.value = true
  try {
    const res = await financeApi.updateThreeWayMatchLines(targetId, {
      lines: editLines.value.map((l) => ({
        id: l.id,
        material_id: l.materialId,
        invoice_qty: l.invoiceQty,
        invoice_price: l.invoicePrice,
      })),
    })
    if (!isCurrent() || !detailVisible.value || detail.value?.id !== targetId) return
    detail.value = res?.data || res
    editMode.value = false
    ElMessage.success('发票量价已更新，容差已重算')
    loadList()
  } catch (e) {
    if (!isCurrent()) return
    ElMessage.error(getApiErrorMessage(e, '保存失败'))
  } finally {
    if (isCurrent()) savingLines.value = false
  }
}

async function confirm(row) {
  if (!row?.id || confirmingId.value !== null || cancellingId.value !== null || savingLines.value || batchBusy.value) return
  confirmingId.value = row.id
  try {
    let forceVariance = false
    if (row.status === 'variance') {
      await ElMessageBox.confirm(
        `匹配单 ${row.matchNo} 存在超容差差异，是否强制确认？强制后可用于应付确认。`,
        '强制确认',
        { type: 'warning', confirmButtonText: '强制确认', cancelButtonText: '取消' }
      )
      forceVariance = true
    } else {
      await ElMessageBox.confirm(
        `确认匹配单 ${row.matchNo}？确认后可用于应付发票确认。`,
        '确认',
        { type: 'warning' }
      )
    }
    await financeApi.confirmThreeWayMatch(row.id, forceVariance ? { forceVariance: true } : {})
    ElMessage.success('已确认')
    if (detail.value?.id === row.id) detailVisible.value = false
    loadList()
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(getApiErrorMessage(e, '确认失败'))
  } finally {
    confirmingId.value = null
  }
}

async function cancelMatch(row) {
  if (!row?.id || cancellingId.value !== null || confirmingId.value !== null || savingLines.value || batchBusy.value) return
  cancellingId.value = row.id
  try {
    await ElMessageBox.confirm(`取消匹配单 ${row.matchNo}？`, '取消', { type: 'warning' })
    await financeApi.cancelThreeWayMatch(row.id, { reason: '用户取消' })
    ElMessage.success('已取消')
    loadList()
  } catch (e) {
    if (e !== 'cancel' && e !== 'close') ElMessage.error(getApiErrorMessage(e, '取消失败'))
  } finally {
    cancellingId.value = null
  }
}

let activatedOnce = false
onMounted(() => {
  loadList()
  activatedOnce = true
})
onActivated(() => {
  if (activatedOnce) loadList()
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(list, matchTableRef)
const batchActions = createFinanceBatchActions('threeWayMatch', financeApi)
</script>

<style scoped>
.text-danger {
  color: var(--el-color-danger);
  font-weight: 600;
}
.mb-md {
  margin-bottom: 12px;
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

</style>
