<!--
/**
 * EquipmentMonitoring.vue
 * @description 前端界面组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="module-page equipment-monitoring-container">
    <!-- 页面标题 -->
    <PageHeader title="设备监控" subtitle="实时监控生产设备运行状态">
      <template #actions>
        <el-button @click="refreshData" :loading="loading">
          <el-icon><Refresh /></el-icon> 刷新
        </el-button>
      </template>
    </PageHeader>

    <!-- 统计卡片 -->
    <el-row :gutter="20" class="stats-cards statistics-row">
      <el-col :xs="6" :sm="6" :md="6" :lg="6" :xl="6">
        <el-card class="stat-card online">
          <div class="stat-content">
            <div class="stat-icon">
              <el-icon><Monitor /></el-icon>
            </div>
            <div class="stat-info">
              <div class="stat-value">{{ statistics.onlineCount || 0 }}</div>
              <div class="stat-label">在线设备</div>
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :xs="6" :sm="6" :md="6" :lg="6" :xl="6">
        <el-card class="stat-card offline">
          <div class="stat-content">
            <div class="stat-icon">
              <el-icon><Warning /></el-icon>
            </div>
            <div class="stat-info">
              <div class="stat-value">{{ statistics.offlineCount || 0 }}</div>
              <div class="stat-label">离线设备</div>
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :xs="6" :sm="6" :md="6" :lg="6" :xl="6">
        <el-card class="stat-card alarm">
          <div class="stat-content">
            <div class="stat-icon">
              <el-icon><Bell /></el-icon>
            </div>
            <div class="stat-info">
              <div class="stat-value">{{ statistics.alarmCount || 0 }}</div>
              <div class="stat-label">活跃报警</div>
            </div>
          </div>
        </el-card>
      </el-col>

      <el-col :xs="12" :sm="6" :md="6" :lg="6" :xl="6">
        <el-card class="stat-card maintenance">
          <div class="stat-content">
            <div class="stat-icon">
              <el-icon><Tools /></el-icon>
            </div>
            <div class="stat-info">
              <div class="stat-value">{{ statistics.maintenanceCount || 0 }}</div>
              <div class="stat-label">维护中</div>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>

    <!-- 设备列表 -->
    <el-card class="data-card journal-card">
      <template #header>
        <div class="card-header">
          <span>设备列表</span>
        </div>
      </template>

      <!-- 筛选条件 -->
      <div class="filter-section">
        <FinanceQueryCard
          :model="filters"
          :loading="loading"
          @search="handleSearch"
          @reset="resetFilters"
        >
          <template #basic>
          <el-form-item label="设备类型">
            <el-select  v-model="filters.equipment_type" placeholder="全部类型" clearable>
              <el-option label="生产设备" value="production" />
              <el-option label="检测设备" value="testing" />
              <el-option label="包装设备" value="packaging" />
              <el-option label="运输设备" value="transport" />
              <el-option label="辅助设备" value="auxiliary" />
            </el-select>
          </el-form-item>
          </template>
          <template #advanced>
          <el-form-item label="设备状态">
            <el-select  v-model="filters.status" placeholder="全部状态" clearable>
              <el-option label="在线" value="normal" />
              <el-option label="离线" value="offline" />
              <el-option label="维护中" value="maintenance" />
              <el-option label="故障维修" value="repair" />
              <el-option label="空闲" value="idle" />
            </el-select>
          </el-form-item>
          </template>
        </FinanceQueryCard>
      </div>

      <!-- 设备表格 -->
      <BusinessTable ref="tableRef" title="设备监控" :loading="loading"
        :data="equipmentList"
        :batch-actions="batchActions"
        :batch-refresh="refreshData"
        :batch-loading="statusChanging"
        v-loading="loading"
        stripe
        border
        class="table-row-click cursor-pointer"
        @row-open="(row, column, event) => handleTableRowView(row, column, event, () => viewDetail(row))">
        <el-table-column prop="equipmentCode" label="设备编码" width="120" />
        <el-table-column prop="equipmentName" label="设备名称" min-width="150" />
        <el-table-column prop="equipmentType" label="设备类型" width="100">
          <template #default="{ row }">
            <el-tag :type="getEquipmentTypeTagType(row.equipmentType)">
              {{ getEquipmentTypeText(row.equipmentType) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getStatusTagType(row.status)">
              {{ getStatusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="model" label="型号" width="120" />
        <el-table-column prop="manufacturer" label="制造商" width="120" />
        <el-table-column prop="ipAddress" label="IP地址" width="120" />
        <el-table-column prop="updatedAt" label="最后更新" width="160">
          <template #default="{ row }">
            {{ formatDateTime(row.updatedAt) }}
          </template>
        </el-table-column>
        <template #actions="{ row }">

            <el-button size="small" @click.stop="viewRealTimeData(row)">
              实时数据
            </el-button>
            <el-dropdown v-permission="'production:equipment:update'" @command="(command) => handleStatusChange(row, command)" @click.stop>
              <el-button size="small">
                状态 <el-icon><ArrowDown /></el-icon>
              </el-button>
              <template #dropdown>
                <el-dropdown-menu>
                  <el-dropdown-item command="normal">设为在线</el-dropdown-item>
                  <el-dropdown-item command="offline">设为离线</el-dropdown-item>
                  <el-dropdown-item command="maintenance">设为维护</el-dropdown-item>
                  <el-dropdown-item command="repair">设为故障维修</el-dropdown-item>
                  <el-dropdown-item command="idle">设为空闲</el-dropdown-item>
                </el-dropdown-menu>
              </template>
            </el-dropdown>
          </template>
      </BusinessTable>

      <!-- 分页 -->
      <div class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :page-sizes="PAGE_SIZE_OPTIONS"
          :total="pagination.total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handleCurrentChange"
        />
      </div>
    </el-card>

    <!-- 设备详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      :loading="detailLoading || detailRefreshing"
      title="设备详情"
      mode="view"
      content-width="wide"
      :detail-source="tableRef"
      :detail-record="selectedEquipment"
      :detail-loading="statusChanging || realTimeDialogVisible"
    >
      <EquipmentDetail
        v-if="selectedEquipment"
        :key="selectedEquipment.id"
        :equipment-id="selectedEquipment.id"
        :initial-data="detailSnapshot.equipment"
        :initial-health="detailSnapshot.health"
        :active="detailDialogVisible"
        @loading="detailRefreshing = $event"
        @close="detailDialogVisible = false"
      />
    </AppDialog>

    <!-- 实时数据对话框 -->
    <AppDialog
      v-model="realTimeDialogVisible"
      :loading="realTimeLoading"
      title="实时数据监控"
      mode="view"
      content-width="wide"
      :before-close="handleRealTimeClose"
    >
      <EquipmentRealTimeData
        v-if="realTimeEquipment"
        :key="realTimeEquipment.id"
        :equipment-id="realTimeEquipment.id"
        :equipment-name="realTimeEquipment.equipmentName"
        :initial-data="realTimeSnapshot"
        :active="realTimeDialogVisible"
        @close="realTimeDialogVisible = false"
      />
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { handleTableRowView } from '@/utils/tableRowView'
import { parsePaginatedData, parseResponseData } from '@/utils/responseParser';

import { ref, reactive, onMounted, onUnmounted, onDeactivated, watch } from 'vue'
import { useDialogLoadSession } from '@/composables/useDialogLoadSession'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { getApiErrorMessage } from '@/utils/errorHandler'
import {
  Monitor, Warning, Bell, Tools, Refresh, ArrowDown
} from '@element-plus/icons-vue'
import EquipmentDetail from './components/EquipmentDetail.vue'
import EquipmentRealTimeData from './components/EquipmentRealTimeData.vue'
import { equipmentMonitoringAPI } from '@/api/modules/business/equipmentMonitoring'
import { formatDateTime } from '@/utils/helpers/dateUtils'
// 响应式数据
const loading = ref(false)
const statusChanging = ref(false)
const equipmentStatusOptions = [
  { value: 'normal', label: '在线' }, { value: 'offline', label: '离线' },
  { value: 'maintenance', label: '维护' }, { value: 'repair', label: '故障维修' },
  { value: 'idle', label: '空闲' }
]
const batchActions = [{
  key: 'status', label: '修改状态', permission: 'production:equipment:update',
  fields: [
    { key: 'status', label: '设备状态', type: 'select', required: true, options: equipmentStatusOptions },
    { key: 'reason', label: '变更原因', type: 'textarea' }
  ],
  validate: values => equipmentStatusOptions.some(option => option.value === values.status) ? '' : '请选择有效的设备状态',
  execute: (row, values) => equipmentMonitoringAPI.updateEquipmentStatus(row.id, {
    status: values.status, reason: values.reason?.trim() || ''
  }),
  onComplete: ({ successes }) => {
    if (detailDialogVisible.value && successes.some(result => String(result.row.id) === String(selectedEquipment.value?.id))) detailDialogVisible.value = false
  }
}]
const tableRef = ref(null)
const equipmentList = ref([])
const statistics = ref({})
const selectedEquipment = ref(null)
const realTimeEquipment = ref(null)
const detailDialogVisible = ref(false)
const realTimeDialogVisible = ref(false)
const { loading: detailLoading, begin: beginDetail } = useDialogLoadSession(detailDialogVisible)
const { loading: realTimeLoading, begin: beginRealTime } = useDialogLoadSession(realTimeDialogVisible)
const detailRefreshing = ref(false)
const detailSnapshot = ref({ equipment: {}, health: {} })
const realTimeSnapshot = ref({})
let detailHasContent = false
let realTimeHasContent = false
watch(detailDialogVisible, open => { if (!open) detailHasContent = false }, { flush: 'sync' })
watch(realTimeDialogVisible, open => { if (!open) realTimeHasContent = false }, { flush: 'sync' })

// 筛选条件
const filters = reactive({
  equipment_type: '',
  status: ''
})

// 分页
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20),
  total: 0
})

// 自动刷新定时器
let refreshTimer = null
let listRequest = 0

// 方法
const fetchEquipmentList = async () => {
  const request = ++listRequest
  try {
    loading.value = true
    const params = {
      ...filters,
      page: pagination.page,
      pageSize: pagination.pageSize
    }

    const response = await equipmentMonitoringAPI.getEquipmentList(params)
    if (request !== listRequest) return
    // 使用统一解析器
    const { list, total } = parsePaginatedData(response, { enableLog: false })
    equipmentList.value = list
    pagination.total = total
  } catch (error) {
    if (request === listRequest) ElMessage.error(`获取设备列表失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    if (request === listRequest) loading.value = false
  }
}

const fetchStatistics = async () => {
  try {
    const response = await equipmentMonitoringAPI.getStatistics()
    // axios拦截器已自动解包ResponseHandler格式
    const stats = parseResponseData(response, {})

    // 确保 statusDistribution 和 alarmDistribution 是数组
    const statusDistribution = Array.isArray(stats.statusDistribution) ? stats.statusDistribution : []
    const alarmDistribution = Array.isArray(stats.alarmDistribution) ? stats.alarmDistribution : []

    // 处理统计数据
    statistics.value = {
      onlineCount: statusDistribution.find(s => s.status === 'normal')?.count || 0,
      offlineCount: statusDistribution.find(s => s.status === 'offline')?.count || 0,
      maintenanceCount: statusDistribution.find(s => s.status === 'maintenance')?.count || 0,
      alarmCount: alarmDistribution.reduce((sum, alarm) => sum + (alarm.count || 0), 0)
    }
  } catch (error) {
    console.error('获取统计数据失败:', error)
  }
}

const refreshData = async () => {
  await Promise.all([
    fetchEquipmentList(),
    fetchStatistics()
  ])
}

const handleSearch = () => {
  pagination.page = 1
  fetchEquipmentList()
}

const resetFilters = () => {
  filters.equipment_type = ''
  filters.status = ''
  pagination.page = 1
  fetchEquipmentList()
}

const handleSizeChange = (size) => {
  pagination.pageSize = size
  pagination.page = 1
  fetchEquipmentList()
}

const handleCurrentChange = (page) => {
  pagination.page = page
  fetchEquipmentList()
}

const viewDetail = async (equipment) => {
  if (statusChanging.value || realTimeDialogVisible.value) return
  const session = beginDetail()
  if (!session) return
  try {
    const [detail, health] = await Promise.all([
      equipmentMonitoringAPI.getEquipmentDetail(equipment.id),
      equipmentMonitoringAPI.getEquipmentHealth(equipment.id)
    ])
    if (!session.isCurrent()) return
    detailSnapshot.value = { equipment: parseResponseData(detail, {}), health: parseResponseData(health, {}) }
    selectedEquipment.value = equipment
    detailHasContent = true
  } catch (error) {
    if (session.isCurrent()) {
      if (!detailHasContent) detailDialogVisible.value = false
      ElMessage.error(`获取设备详情失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  } finally { session.finish() }
}

const viewRealTimeData = async (equipment) => {
  const session = beginRealTime()
  if (!session) return
  try {
    const response = await equipmentMonitoringAPI.getEquipmentRealTimeData(equipment.id, '1h')
    if (!session.isCurrent()) return
    realTimeSnapshot.value = parseResponseData(response, {})
    realTimeEquipment.value = equipment
    realTimeHasContent = true
  } catch (error) {
    if (session.isCurrent()) {
      if (!realTimeHasContent) realTimeDialogVisible.value = false
      ElMessage.error(`获取实时数据失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  } finally { session.finish() }
}

const handleRealTimeClose = () => {
  realTimeDialogVisible.value = false
}

const handleStatusChange = async (equipment, newStatus) => {
  if (statusChanging.value) return
  statusChanging.value = true
  try {
    const { value: reason } = await ElMessageBox.prompt(
      `确定要将设备 ${equipment.equipmentName} 状态改为 ${getStatusText(newStatus)} 吗？`,
      '状态变更',
      {
        inputPlaceholder: '请输入变更原因（可选）',
        inputType: 'textarea'
      }
    )

    await equipmentMonitoringAPI.updateEquipmentStatus(equipment.id, {
      status: newStatus,
      reason: reason || ''
    })

    ElMessage.success('设备状态更新成功')
    if (String(selectedEquipment.value?.id) === String(equipment.id)) detailDialogVisible.value = false
    await refreshData()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error(`更新设备状态失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  } finally { statusChanging.value = false }
}

import { getEquipmentStatusText, getEquipmentStatusColor, getAssetTypeText } from '@/constants/systemConstants'

// 工具方法
const getStatusText = (status) => {
  return getEquipmentStatusText(status)
}

const getStatusTagType = (status) => {
  return getEquipmentStatusColor(status)
}

const getEquipmentTypeText = (type) => getAssetTypeText(type) || type

const getEquipmentTypeTagType = (type) => {
  const typeMap = {
    production: 'success',
    testing: 'warning',
    packaging: 'info',
    transport: '',
    auxiliary: 'info'
  }
  return typeMap[type] || ''
}

// 生命周期
onMounted(() => {
  refreshData()

  // 设置自动刷新
  refreshTimer = setInterval(() => {
    refreshData()
  }, 30000) // 30秒刷新一次
})

onUnmounted(() => {
  listRequest++
  if (refreshTimer) {
    clearInterval(refreshTimer)
  }
})
onDeactivated(() => { detailDialogVisible.value = false; realTimeDialogVisible.value = false })
</script>

<style scoped>
.stats-cards {
  margin-bottom: var(--spacing-lg);
}

.stat-card {
  border: 1px solid var(--color-border-lighter);
  box-shadow: var(--shadow-sm);
  transition: border-color 0.2s ease, background-color 0.2s ease;
}

.stat-card:hover {
  border-color: var(--color-border-light);
  background: var(--color-bg-section);
  box-shadow: var(--shadow-sm);
  transform: none !important;
}

.stat-card.online {
  border-left: 4px solid var(--color-success);
}

.stat-card.offline {
  border-left: 4px solid var(--color-text-secondary);
}

.stat-card.alarm {
  border-left: 4px solid var(--color-danger);
}

.stat-card.maintenance {
  border-left: 4px solid var(--color-warning);
}

.stat-content {
  display: flex;
  align-items: center;
}

.stat-icon {
  width: 48px;
  height: 48px;
  flex: 0 0 48px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 22px;
  margin-right: 16px;
  color: var(--color-on-primary);
}

.stat-card.online .stat-icon {
  background: var(--color-success);
}

.stat-card.offline .stat-icon {
  background: var(--color-text-secondary);
}

.stat-card.alarm .stat-icon {
  background: var(--color-danger);
}

.stat-card.maintenance .stat-icon {
  background: var(--color-warning);
}

.stat-info {
  flex: 1;
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.filter-section {
  margin-bottom: var(--spacing-lg);
  padding: 16px;
  background-color: var(--color-bg-hover);
  border-radius: var(--radius-sm);
}

.filter-form {
  margin-bottom: 0;
}

/* 响应式设计 */
@media (max-width: 768px) {
  .stats-cards {
    margin-bottom: 15px;
  }

  .filter-form {
    display: block;
  }

  .filter-form .el-form-item {
    display: block;
    margin-bottom: 10px;
  }
}


:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
