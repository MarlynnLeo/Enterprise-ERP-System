<template>
  <div class="module-page equipment-record-page">
    <PageHeader :title="title" subtitle="设备台账与记录查询">
      <template #actions>
        <el-button v-if="createKind && canCreate" type="primary" :icon="Plus" @click="createVisible = true">{{ createLabel }}</el-button>
        <el-button :icon="Refresh" @click="loadData">刷新</el-button>
      </template>
    </PageHeader>
    <FinanceQueryCard :model="query" :loading="loading" @search="handleSearch" @reset="resetSearch">
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="query.search" clearable placeholder="搜索设备编号、名称或记录内容" />
        </el-form-item>
      </template>
      <template v-if="statusOptions.length" #advanced>
        <el-form-item label="状态">
          <el-select v-model="query.status" clearable placeholder="全部状态">
            <el-option
              v-for="option in statusOptions"
              :key="option.value"
              :label="option.label"
              :value="option.value"
            />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>
    <el-card class="data-card journal-card" shadow="never">
      <template #header>
        <div class="page-header">
          <span class="text-regular">筛选与列表</span>
        </div>
      </template>

      <BusinessTable :title="title" :loading="loading" :openable="!!recordKind" @row-open="openRecord" v-loading="loading" :data="rows" border stripe>
        <el-table-column v-for="column in columns" :key="column.prop" :prop="column.prop" :label="column.label" :min-width="column.minWidth || 120">
          <template #default="{ row }">
            <el-tag v-if="column.type === 'status'" :type="getStatusTag(row[column.prop])">
              {{ formatStatus(row[column.prop]) }}
            </el-tag>
            <span v-else>{{ formatCell(row, column) }}</span>
          </template>
        </el-table-column>
        <template v-if="recordKind" #actions="{ row }"><el-button link type="primary" @click="openRecord(row)">查看 / 处理</el-button></template>
      </BusinessTable>

      <div class="pagination-container">
        <el-pagination
          v-model:current-page="query.page"
          v-model:page-size="query.pageSize"
          background
          layout="total, sizes, prev, pager, next, jumper"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="total"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>
    <EquipmentRecordCreate v-if="createKind" v-model="createVisible" :kind="createKind" @saved="handleSearch" />
    <EquipmentRecordEditor v-if="recordKind" v-model="editorVisible" :record="selectedRecord" :kind="recordKind" :detail-navigation="detailNavigation" @saved="loadData" />
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Plus, Refresh } from '@element-plus/icons-vue'
import { equipmentApi } from '@/api'
import EquipmentRecordEditor from './EquipmentRecordEditor.vue'
import EquipmentRecordCreate from './EquipmentRecordCreate.vue'
import { useAuthStore } from '@/stores/auth'
import { useListDetailNavigation } from '@/composables/useListDetailNavigation'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

const props = defineProps({
  recordKind: { type: String, default: '' },
  title: {
    type: String,
    required: true
  },
  apiMethod: {
    type: String,
    required: true
  },
  columns: {
    type: Array,
    required: true
  },
  statusOptions: {
    type: Array,
    default: () => []
  },
  statusLabels: {
    type: Object,
    default: () => ({})
  }
})

const loading = ref(false)
const authStore = useAuthStore()
const createVisible = ref(false)
const createKind = computed(() => props.recordKind || (props.apiMethod === 'getInspections' ? 'inspection' : ''))
const canCreate = computed(() => authStore.hasPermission('production:equipment:update'))
const createLabel = computed(() => ({ maintenance: '登记保养计划', failure: '登记故障', inspection: '登记点检' }[createKind.value]))
const editorVisible = ref(false)
const selectedRecord = ref(null)
const rows = ref([])
const { previousItem, nextItem, hasPrevious, hasNext, setCurrentItem } = useListDetailNavigation(rows)
const openRecord = row => { if (!row) return; setCurrentItem(row); selectedRecord.value = row; editorVisible.value = true }
const detailNavigation = computed(() => ({ hasPrevious: hasPrevious.value, hasNext: hasNext.value, loading: loading.value, previous: () => { if (!loading.value) openRecord(previousItem.value) }, next: () => { if (!loading.value) openRecord(nextItem.value) } }))
const total = ref(0)
const query = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  search: '',
  status: ''
})

const extractData = (response) => {
  const data = response?.data || response || {}
  return {
    list: data.list || data.rows || data.data || (Array.isArray(data) ? data : []),
    total: data.total || data.count || (Array.isArray(data) ? data.length : 0)
  }
}

const loadData = async () => {
  const request = equipmentApi[props.apiMethod]
  if (typeof request !== 'function') {
    ElMessage.error('设备数据接口未配置')
    return
  }

  const isCurrent = recordRequests.start('list')
  if (!isCurrent()) return
  loading.value = true
  try {
    const response = await request({
      page: query.page,
      pageSize: query.pageSize,
      search: query.search || undefined,
      status: query.status || undefined
    })
    if (!isCurrent()) return
    const data = extractData(response)
    rows.value = data.list
    total.value = data.total
  } catch (error) {
    if (!isCurrent()) return
    console.error('加载设备记录失败:', error)
    ElMessage.error('加载设备记录失败')
  } finally {
    if (isCurrent()) loading.value = false
  }
}
const recordRequests = usePageRequestScope({
  onLeave: () => { loading.value = false },
  onResume: () => { void loadData() }
})

const handleSearch = () => {
  query.page = 1
  return loadData()
}

const resetSearch = () => {
  query.search = ''
  query.status = ''
  return handleSearch()
}

const handleSizeChange = () => {
  return handleSearch()
}

const handlePageChange = () => {
  loadData()
}

const formatDate = (value) => {
  if (!value) return '-'
  return String(value).slice(0, 10)
}

const formatCell = (row, column) => {
  const value = row[column.prop]
  if (column.labels) return column.labels[value] || value || '-'
  if (column.type === 'date') return formatDate(value)
  if (column.type === 'money') return value === null || value === undefined ? '-' : Number(value).toFixed(2)
  return value ?? '-'
}

const formatStatus = (status) => {
  return props.statusLabels[status] || status || '-'
}

const getStatusTag = (status) => {
  const success = ['normal', 'completed', 'resolved', 'pass', 'active']
  const warning = ['maintenance', 'planned', 'pending', 'in_progress', 'diagnosing', 'repairing', 'conditional_pass']
  const danger = ['fail', 'failed', 'repair', 'abnormal', 'scrapped', 'overdue', 'reported', 'unresolved']
  if (success.includes(status)) return 'success'
  if (warning.includes(status)) return 'warning'
  if (danger.includes(status)) return 'danger'
  return 'info'
}

onMounted(loadData)
</script>

<style scoped>
/* 间距交给 .module-page / .data-card */

.page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.page-header h3 {
  margin: 0;
  font-size: 18px;
}

.toolbar {
  display: grid;
  grid-template-columns: minmax(220px, 1fr) 180px auto;
  gap: 12px;
  margin-bottom: 16px;
}

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 16px;
}

@media (max-width: 768px) {
  .equipment-record-page {
    padding: 12px;
  }

  .toolbar {
    grid-template-columns: 1fr;
  }
}
</style>
