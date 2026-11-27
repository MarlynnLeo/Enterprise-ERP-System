<!--
/**
 * AssetInventory.vue
 * @description 固定资产盘点序时簿管理页面
 * @date 2026-10-21
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page asset-inventory-container">
    <PageHeader title="资产盘点" subtitle="管理固定资产盘点任务与盘点结果">
      <template #actions>
        <el-button v-permission="'finance:assets:create'" type="primary" :icon="Plus" @click="showAddDialog">新建盘点</el-button>
        <el-button :icon="Refresh" :disabled="loading" @click="loadInventories">刷新</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard
      :model="searchForm"
      :loading="loading"
      @search="searchInventories"
      @reset="resetSearch"
    >
      <template #basic>
        <el-form-item label="盘点状态">
          <el-select v-model="searchForm.status" placeholder="选择状态" clearable>
            <el-option label="进行中" value="进行中"></el-option>
            <el-option label="已完成" value="已完成"></el-option>
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <!-- 4联统计指标卡片（对标 Entries.vue 序时簿风格） -->
    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inventoryStats.totalCount }}</div>
        <div class="stat-label">盘点单总数</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-primary">{{ inventoryStats.inProgressCount }}</div>
        <div class="stat-label">进行中任务</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value text-success">{{ inventoryStats.completedCount }}</div>
        <div class="stat-label">已完成任务</div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-value">{{ inventoryStats.totalAssetsCount }}</div>
        <div class="stat-label">累计涉及资产项</div>
      </el-card>
    </div>

    <!-- 序时簿主体卡片 -->
    <el-card class="data-card journal-card" shadow="never">
      <!-- 序时簿工具栏 -->
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>资产盘点序时台账</strong>
          <TableInteractionHelp content="管理资产账实核对任务与盘点盈亏报告。单击行选中任务，双击快速打开盘点执行与报告" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="列表操作" tabindex="0">
          <div v-if="checkedRows.length < 2 && !batchBusy" class="journal-actions">
            <el-button
              v-permission="'finance:assets:create'"
              type="primary"
              size="small"
              :icon="Plus"
              @click="showAddDialog"
            >
              新建盘点
            </el-button>
            <el-button
              v-if="selectedInventory"
              type="primary"
              plain
              size="small"
              :icon="View"
              @click="viewDetail(selectedInventory)"
            >
              {{ selectedInventory.status === '进行中' ? '去盘点执行' : '查看盘点报告' }}
            </el-button>
            <el-button
              size="small"
              :icon="Refresh"
              :disabled="loading"
              @click="loadInventories"
            >
              刷新
            </el-button>
          </div>
          <BatchActionBar
            v-show="checkedRows.length > 1"
            :rows="checkedRows"
            :actions="batchActions"
            :refresh="loadInventories"
            :loading="loading || inventoryBusy || submitLoading"
            @complete="handleBatchComplete"
            @busy-change="onBatchBusyChange"
          >
            <template #default="{ busy }">
              <span>已勾选 {{ checkedRows.length }} 条</span>
              <el-button size="small" :disabled="(loading || inventoryBusy || submitLoading) || busy" @click="loadInventories">刷新</el-button>
            </template>
          </BatchActionBar>
        </div>
        <div tabindex="0" class="journal-selection" aria-live="polite">
          <template v-if="selectedInventory">
            <span>盘点单号：<strong>{{ selectedInventory.inventoryNo }}</strong></span>
            <span>标题：<strong>{{ selectedInventory.title }}</strong></span>
            <span>总资产数：<strong>{{ selectedInventory.totalItems }} 项</strong></span>
            <span>
              状态：
              <el-tag :type="selectedInventory.status === '已完成' ? 'success' : 'warning'" size="small">
                {{ selectedInventory.status }}
              </el-tag>
            </span>
            <span v-if="selectedInventory.status === '已完成'">
              相符：<strong class="text-success">{{ selectedInventory.matchedItems || 0 }}</strong>
              <span v-if="selectedInventory.surplusItems" class="ml-sm text-warning">盈: {{ selectedInventory.surplusItems }}</span>
              <span v-if="selectedInventory.shortageItems" class="ml-sm text-danger">亏: {{ selectedInventory.shortageItems }}</span>
            </span>
          </template>
          <span class="journal-count">共 {{ total }} 笔</span>
        </div>
      </div>

      <!-- 表格（彻底移除可见操作列） -->
      <div class="table-container">
        <el-table
          ref="inventoryTableRef"
          :data="inventoryList"
          class="journal-table table-row-click w-full"
          border
          stripe
          highlight-current-row
          v-loading="loading"
          @current-change="handleRowSelect"
          @row-click="handleRowClick"
          @row-dblclick="handleRowDblClick"
          @selection-change="onBatchSelectionChange"
        >
          <el-table-column type="selection" width="45" fixed="left"  :selectable="() => !loading && !batchBusy" />
          <template #empty>
            <EmptyState description="暂无盘点任务" />
          </template>
          <el-table-column prop="inventoryNo" label="盘点单号" width="160"></el-table-column>
          <el-table-column prop="title" label="盘点标题" min-width="200"></el-table-column>
          <el-table-column prop="status" label="状态" width="100">
            <template #default="scope">
              <el-tag :type="scope.row.status === '已完成' ? 'success' : 'warning'">
                {{ scope.row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="totalItems" label="总资产数" width="100"></el-table-column>
          <el-table-column label="盘点进度/结果" width="220">
            <template #default="scope">
              <template v-if="scope.row.status === '已完成'">
                <span class="text-success" v-if="scope.row.matchedItems">一致: {{ scope.row.matchedItems }}</span>
                <span class="text-warning ml-sm" v-if="scope.row.surplusItems">盈: {{ scope.row.surplusItems }}</span>
                <span class="text-danger ml-sm" v-if="scope.row.shortageItems">亏: {{ scope.row.shortageItems }}</span>
              </template>
              <template v-else>
                已盘: {{ Number(scope.row.matchedItems || 0) + Number(scope.row.surplusItems || 0) + Number(scope.row.shortageItems || 0) }} / {{ scope.row.totalItems }}
              </template>
            </template>
          </el-table-column>
          <el-table-column prop="createdAt" label="创建时间" width="160">
            <template #default="scope">
              {{ formatDate(scope.row.createdAt) }}
            </template>
          </el-table-column>

        </el-table>
      </div>

      <!-- 动态合计栏 -->
      <div class="journal-totals">
        <span>当前页盘点任务：<strong>{{ pageTotals.count }} 笔</strong></span>
        <span>涉及总资产数：<strong>{{ pageTotals.totalItems }} 项</strong></span>
        <span>盘点相符项：<strong>{{ pageTotals.matchedItems }} 项</strong></span>
        <span>存在差异项：<strong>{{ pageTotals.diffItems }} 项</strong></span>
      </div>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="currentPage"
          v-model:page-size="pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          :total="total"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 新建盘点对话框 -->
    <AppDialog
      v-model="dialogVisible"
      title="新建盘点单"
      mode="form"
      :close-on-click-modal="!submitLoading"
      :close-on-press-escape="!submitLoading"
      :show-close="!submitLoading"
      width="500px"
    >
      <el-form :model="form" :rules="rules" ref="formRef" label-width="100px">
        <el-form-item label="盘点标题" prop="title">
          <el-input v-model="form.title" placeholder="如：2023年终固定资产盘点"></el-input>
        </el-form-item>
        <el-form-item label="备注说明" prop="notes">
          <el-input type="textarea" v-model="form.notes" :rows="3" placeholder="可选填"></el-input>
        </el-form-item>
      </el-form>
      <div style="margin: 10px 0 0 100px; color: var(--color-text-secondary); font-size: 13px;">
        <el-icon><InfoFilled /></el-icon> 将自动把所有在用、闲置的资产加入盘点范围
      </div>
      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="submitLoading" @click="dialogVisible = false">取消</el-button>
          <el-button v-permission="'finance:assets:create'" type="primary" @click="submitCreate" :loading="submitLoading">确认创建</el-button>
        </span>
      </template>
    </AppDialog>

    <!-- 盘点详情对话框 (简化版,也可单独做页面) -->
    <AppDialog
      v-model="detailVisible"
      :title="detailData.status === '进行中' ? '资产盘点执行' : '资产盘点报告'"
      mode="view"
      :close-on-click-modal="!inventoryBusy"
      :close-on-press-escape="!inventoryBusy"
      :show-close="!inventoryBusy"
      content-width="wide"
      :detail-navigation="inventoryDetailNavigation"
      :detail-loading="detailLoading || completeLoading"
      :detail-record="detailData"
      @closed="!detailVisible && (detailData = {})"
    >
      <div v-if="detailData.id" class="detail-layout">
        <div class="header-info">
          <el-descriptions :column="3" border>
            <el-descriptions-item label="盘点单号">{{ detailData.inventoryNo }}</el-descriptions-item>
            <el-descriptions-item label="标题">{{ detailData.title }}</el-descriptions-item>
            <el-descriptions-item label="状态">
              <el-tag :type="detailData.status === '已完成' ? 'success' : 'warning'">
                {{ detailData.status }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="盘点总计">
              共 {{ detailData.items?.length || 0 }} 项
            </el-descriptions-item>
            <el-descriptions-item label="备注说明" :span="2">{{ detailData.notes || '无' }}</el-descriptions-item>
          </el-descriptions>
        </div>

        <div style="margin: 15px 0;">
          <el-radio-group v-model="itemFilter" size="small">
            <el-radio-button value="all">全部</el-radio-button>
            <el-radio-button value="未盘点">未盘点</el-radio-button>
            <el-radio-button value="盘点相符">盘点相符</el-radio-button>
            <el-radio-button value="盘盈">盘盈</el-radio-button>
            <el-radio-button value="盘亏">盘亏</el-radio-button>
          </el-radio-group>
        </div>

        <el-table :data="filteredItems" data-no-auto-sort border height="400" :aria-busy="detailLoading">
          <el-table-column prop="assetCode" label="资产编号" width="220"></el-table-column>
          <el-table-column prop="assetName" label="资产名称" min-width="200"></el-table-column>
          <el-table-column prop="categoryName" label="类别" width="110"></el-table-column>
          <el-table-column prop="department" label="部门" width="100"></el-table-column>
          <el-table-column prop="bookQuantity" label="账面数量" width="100"></el-table-column>
          <el-table-column label="实盘数量" width="100">
            <template #default="scope">
              <span v-if="detailData.status === '已完成'">{{ scope.row.actualQuantity !== null ? scope.row.actualQuantity : '-' }}</span>
              <el-input-number
                v-else
                v-permission="'finance:assets:update'"
                v-model="scope.row.editValue"
                :disabled="scope.row.saving || completeLoading"
                :min="0"
                controls-position="right"
                class="w-full"
                size="small"
                @change="(val) => handleQuantityChange(scope.row, val)"
              ></el-input-number>
            </template>
          </el-table-column>
          <el-table-column label="盘点状态" width="120">
            <template #default="scope">
              <el-tag :type="getItemStatusType(scope.row.status)">
                {{ scope.row.status }}
              </el-tag>
            </template>
          </el-table-column>
          <el-table-column label="备注说明" min-width="150">
            <template #default="scope">
              <span v-if="detailData.status === '已完成'">{{ scope.row.notes || '-' }}</span>
              <el-input v-else v-permission="'finance:assets:update'" :disabled="scope.row.saving || completeLoading" v-model="scope.row.editNotes" size="small" placeholder="差异说明..." @blur="saveItemNotes(scope.row)"></el-input>
            </template>
          </el-table-column>
          <el-table-column label="操作" min-width="100" fixed="right" v-if="detailData.status === '进行中'" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
            <template #default="scope">
              <el-button
                v-permission="'finance:assets:update'"
                type="success"
                size="small"
                v-if="scope.row.status === '未盘点' && scope.row.editValue === undefined"
                :loading="scope.row.saving"
                :disabled="completeLoading"
                @click="fastMatch(scope.row)"
              >
                <el-icon><Check /></el-icon> 账实相符
              </el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <template #footer>
        <span class="dialog-footer">
          <el-button :disabled="inventoryBusy" @click="detailVisible = false">关闭</el-button>
          <el-button
            v-permission="'finance:assets:update'"
            type="primary"
            v-if="detailData.status === '进行中'"
            @click="completeInventory"
            :loading="completeLoading"
            :disabled="detailLoading || detailData.items?.some(item => item.saving)"
          >
            完成盘点提交
          </el-button>
        </span>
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
import { Plus, InfoFilled, Check, View, Refresh } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { financeApi } from '@/api/finance'
import { parsePaginatedData, parseDataObject } from '@/utils/responseParser'
import { formatDate } from '@/utils/helpers/formatters'
import { formatLocalDate } from '@/utils/format'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

const inventoryTableRef = ref(null)
const selectedInventory = ref(null)

const loading = ref(false)
const inventoryList = ref([])

// 搜索栏
const searchForm = reactive({
  status: ''
})

// 分页
const currentPage = ref(1)
const pageSize = ref(getThemeDefaultPageSize(10))
const total = ref(0)

const inventoryStats = computed(() => {
  const rows = inventoryList.value || []
  return {
    totalCount: total.value || rows.length,
    inProgressCount: rows.filter(r => r.status === '进行中').length,
    completedCount: rows.filter(r => r.status === '已完成').length,
    totalAssetsCount: rows.reduce((sum, r) => sum + (Number(r.totalItems) || 0), 0)
  }
})

const pageTotals = computed(() => {
  const rows = inventoryList.value || []
  return {
    count: rows.length,
    totalItems: rows.reduce((sum, r) => sum + (Number(r.totalItems) || 0), 0),
    matchedItems: rows.reduce((sum, r) => sum + (Number(r.matchedItems) || 0), 0),
    diffItems: rows.reduce((sum, r) => sum + (Number(r.surplusItems || 0) + Number(r.shortageItems || 0)), 0)
  }
})

function handleRowSelect(row) {
  selectedInventory.value = row || null
}

function handleRowClick(row) {
  selectedInventory.value = row || null
}

function handleRowDblClick(row) {
  if (row) {
    viewDetail(row)
  }
}

// 列表查询
let inventoryListRequestSeq = 0
const loadInventories = async () => {
  const requestSeq = ++inventoryListRequestSeq
  loading.value = true
  try {
    const params = {
      page: currentPage.value,
      limit: pageSize.value,
      status: searchForm.status
    }
    const response = await financeApi.assetInventory.getList(params)
    if (requestSeq !== inventoryListRequestSeq) return
    const { list, total: totalCount } = parsePaginatedData(response, { enableLog: false })
    inventoryList.value = list
    total.value = totalCount
    if (selectedInventory.value) {
      selectedInventory.value = inventoryList.value.find(item => item.id === selectedInventory.value.id) || null
    }
  } catch {
    if (requestSeq !== inventoryListRequestSeq) return
    ElMessage.error('加载盘点列表失败')
  } finally {
    if (requestSeq === inventoryListRequestSeq) loading.value = false
  }
}

const searchInventories = () => {
  currentPage.value = 1
  loadInventories()
}

const resetSearch = () => {
  searchForm.status = ''
  currentPage.value = 1
  loadInventories()
}

const handleSizeChange = (val) => {
  pageSize.value = val
  currentPage.value = 1
  loadInventories()
}

const handleCurrentChange = (val) => {
  currentPage.value = val
  loadInventories()
}

// 新建盘点
const dialogVisible = ref(false)
const submitLoading = ref(false)
const formRef = ref(null)
const form = reactive({
  title: '',
  notes: ''
})
const rules = {
  title: [{ required: true, message: '请输入盘点标题', trigger: 'blur' }]
}

const showAddDialog = () => {
  if (formRef.value) formRef.value.resetFields()
  form.title = `固定资产盘点-${formatLocalDate(new Date()).replace(/-/g, '')}`
  form.notes = ''
  dialogVisible.value = true
}

const submitCreate = async () => {
  if (!formRef.value || submitLoading.value) return
  submitLoading.value = true
  try {
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) return
      try {
        await financeApi.assetInventory.create({ ...form })
        ElMessage.success('盘点单创建成功')
        dialogVisible.value = false
        loadInventories()
      } catch (err) {
        ElMessage.error(getApiErrorMessage(err, '创建失败，可能存在未完成的盘点单'))
      }
  } finally {
    submitLoading.value = false
  }
}

// 盘点详情
const detailVisible = ref(false)
const detailLoading = ref(false)
const detailData = ref({})
let detailLoadedForSession = false
const itemFilter = ref('all')
const completeLoading = ref(false)
const inventoryBusy = computed(() => completeLoading.value || detailData.value.items?.some(item => item.saving))
let detailRequestId = 0
const detailRequests = usePageRequestScope({ onLeave: () => { detailVisible.value = false } })
watch(detailVisible, visible => {
  if (!visible) { detailRequestId++; detailLoading.value = false; detailLoadedForSession = false }
}, { flush: 'sync' })

const {
  previousItem: previousInventory,
  nextItem: nextInventory,
  hasPrevious: hasPreviousInventory,
  hasNext: hasNextInventory,
  setCurrentItem: setCurrentInventory,
} = useListDetailNavigation(inventoryList)
const inventoryDetailNavigation = computed(() => ({
  // 进行中任务允许直接编辑盘点数量，切换前需完成当前任务，避免丢失未提交输入。
  hasPrevious: detailData.value.status !== '进行中' && hasPreviousInventory.value,
  hasNext: detailData.value.status !== '进行中' && hasNextInventory.value,
  loading: detailLoading.value || completeLoading.value,
  previous: () => previousInventory.value && viewDetail(previousInventory.value),
  next: () => nextInventory.value && viewDetail(nextInventory.value),
}))

const getItemStatusType = (status) => {
  switch(status) {
    case '盘点相符': return 'success'
    case '盘盈': return 'warning'
    case '盘亏': return 'danger'
    default: return 'info'
  }
}

const filteredItems = computed(() => {
  if (!detailData.value.items) return []
  if (itemFilter.value === 'all') return detailData.value.items
  return detailData.value.items.filter(item => item.status === itemFilter.value)
})

const viewDetail = async (row) => {
  if (!row?.id || completeLoading.value || detailData.value.items?.some(item => item.saving)) return
  const requestId = ++detailRequestId
  const inActivation = detailRequests.start('inventory')
  const isCurrent = () => inActivation() && requestId === detailRequestId
  detailLoading.value = true
  detailVisible.value = true

  try {
    const res = await financeApi.assetInventory.getDetail(row.id)
    if (!isCurrent()) return
    const data = parseDataObject(res, { enableLog: false })

    // 初始化编辑状态
    if (data.status === '进行中' && data.items) {
      data.items.forEach(item => {
        item.editValue = item.actualQuantity != null ? item.actualQuantity : undefined
        item.editNotes = item.notes || ''
      })
    }

    detailData.value = data
    itemFilter.value = 'all'
    setCurrentInventory(row)
    detailLoadedForSession = true
  } catch {
    if (!isCurrent()) return
    ElMessage.error('加载详情失败')
    if (!detailLoadedForSession) detailVisible.value = false
  } finally {
    if (isCurrent()) detailLoading.value = false
  }
}

// 快速设为账实相符
const fastMatch = async (row) => {
  await updateItem(row, row.bookQuantity, '盘点相符', row.editNotes)
}

// 手动输入实盘数量
const handleQuantityChange = async (row, val) => {
  if (val === undefined || val === null) return

  let status = '盘点相符'
  if (val > row.bookQuantity) status = '盘盈'
  else if (val < row.bookQuantity) status = '盘亏'

  await updateItem(row, val, status, row.editNotes)
}

// 保存备注
const saveItemNotes = async (row) => {
  if (row.editValue !== undefined && row.editValue !== null) {
    let status = '盘点相符'
    if (row.editValue > row.bookQuantity) status = '盘盈'
    else if (row.editValue < row.bookQuantity) status = '盘亏'

    await updateItem(row, row.editValue, status, row.editNotes)
  }
}

// 统一下发单条更新
const updateItem = async (row, actualQty, status, notes) => {
  if (row.saving || completeLoading.value || detailData.value.status !== '进行中') return
  if (!Number.isFinite(Number(actualQty)) || Number(actualQty) < 0) {
    ElMessage.warning('实盘数量必须为非负数')
    return
  }
  row.saving = true
  try {
    await financeApi.assetInventory.updateItem(detailData.value.id, row.id, {
      actual_quantity: actualQty,
      status: status,
      notes: notes
    })
    row.actualQuantity = actualQty
    row.editValue = actualQty
    row.status = status
    row.notes = notes
  } catch (error) {
    row.editValue = row.actualQuantity ?? undefined
    ElMessage.error(getApiErrorMessage(error, '更新明细记录失败'))
  } finally {
    row.saving = false
  }
}

// 完成盘点提交
const completeInventory = async () => {
  if (completeLoading.value || detailLoading.value || detailData.value.status !== '进行中' || detailData.value.items?.some(item => item.saving)) return
  const uncounted = (detailData.value.items || []).filter(item => item.status === '未盘点')
  if (uncounted.length > 0) {
    return ElMessage.warning(`还有 ${uncounted.length} 项资产未录入实盘数据`)
  }

  completeLoading.value = true
  try {
  await ElMessageBox.confirm('确认完成盘点？提交后将不可修改实盘数据并自动计算盈亏。', '操作提示', {
    type: 'warning'
  })
      await financeApi.assetInventory.complete(detailData.value.id)
      ElMessage.success('盘点完成')
      detailVisible.value = false
      loadInventories()
  } catch (err) {
    if (err === 'cancel' || err === 'close') return
    ElMessage.error(getApiErrorMessage(err, '完成盘点失败'))
  } finally {
    completeLoading.value = false
  }
}

let activatedOnce = false
onMounted(() => {
  loadInventories()
  activatedOnce = true
})

onActivated(() => {
  if (activatedOnce) {
    loadInventories()
  }
})

const { checkedRows, batchBusy, onBatchSelectionChange, onBatchBusyChange, handleBatchComplete } = useFinanceBatchSelection(inventoryList, inventoryTableRef)
const batchActions = createFinanceBatchActions('assetInventory', financeApi)
</script>

<style scoped>
.text-danger { color: var(--el-color-danger); }
.text-warning { color: var(--el-color-warning); }
.text-success { color: var(--el-color-success); }
.ml-sm { margin-left: 8px; }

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
