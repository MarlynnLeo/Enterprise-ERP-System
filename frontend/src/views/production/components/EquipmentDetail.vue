<!--
/**
 * EquipmentDetail.vue
 * @description Vue组件文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="equipment-detail" :aria-busy="loading" :inert="loading || !active ? true : undefined">
    <el-row :gutter="20">
      <!-- 基本信息 -->
      <el-col :span="12">
        <el-card title="基本信息">
          <template #header>
            <span>基本信息</span>
          </template>
          <el-descriptions :column="1" border>
            <el-descriptions-item label="设备编码">
              {{ equipment.code || equipment.equipmentCode || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="设备名称">
              {{ equipment.name || equipment.equipmentName || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="设备类型">
              <el-tag :type="getEquipmentTypeTagType(equipment.model || equipment.equipmentType)">
                {{ equipment.model || getEquipmentTypeText(equipment.equipmentType) || '-' }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="当前状态">
              <el-tag :type="getStatusTagType(equipment.status)">
                {{ getStatusText(equipment.status) }}
              </el-tag>
            </el-descriptions-item>
            <el-descriptions-item label="设备型号">
              {{ equipment.model || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="制造商">
              {{ equipment.manufacturer || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="安装位置">
              {{ equipment.location || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="规格参数">
              {{ equipment.specs || '-' }}
            </el-descriptions-item>
            <el-descriptions-item label="责任人">
              {{ equipment.responsiblePerson || '-' }}
            </el-descriptions-item>
          </el-descriptions>
        </el-card>
      </el-col>
      <!-- 健康状态 -->
      <el-col :span="12">
        <el-card title="健康状态">
          <template #header>
            <span>健康状态</span>
          </template>
          <div class="health-status">
            <div class="health-score">
              <el-progress
                type="circle"
                :percentage="healthData.healthScore || 0"
                :color="getHealthColor(healthData.healthScore)"
                :width="120"
              >
                <template #default="{ percentage }">
                  <span class="percentage-value">{{ percentage }}%</span>
                  <span class="percentage-label">健康度</span>
                </template>
              </el-progress>
            </div>
            <div class="health-info">
              <div class="health-status-item">
                <span class="label">健康状态:</span>
                <el-tag :type="getHealthStatusTagType(healthData.healthStatus)">
                  {{ getHealthStatusText(healthData.healthStatus) }}
                </el-tag>
              </div>
              <div class="health-status-item">
                <span class="label">活跃报警:</span>
                <span class="value">{{ healthData.activeAlarmsCount || 0 }} 个</span>
              </div>
              <div class="health-status-item">
                <span class="label">最后更新:</span>
                <span class="value">{{ formatDateTime(healthData.lastUpdated) }}</span>
              </div>
              <div v-if="healthData.issues && healthData.issues.length > 0" class="health-issues">
                <span class="label">问题:</span>
                <div class="issues-list">
                  <el-tag
                    v-for="issue in healthData.issues"
                    :key="issue"
                    type="warning"
                    size="small"
                    style="margin: 2px;"
                  >
                    {{ issue }}
                  </el-tag>
                </div>
              </div>
            </div>
          </div>
        </el-card>
      </el-col>
    </el-row>
    <!-- 当前参数数据 -->
    <el-card title="当前参数数据" class="mt-20">
      <template #header>
        <div class="card-header">
          <span>当前参数数据</span>
          <el-button @click="refreshCurrentData" :loading="refreshing">
            <el-icon><Refresh /></el-icon>
            刷新
          </el-button>
        </div>
      </template>

      <el-table :data="equipment.currentData" stripe border class="journal-table w-full">
        <el-table-column prop="parameterName" label="参数名称" width="150" />
        <el-table-column prop="parameterCode" label="参数代码" width="120" />
        <el-table-column label="当前值" width="120">
          <template #default="{ row }">
            <span v-if="row.value !== null">{{ row.value }}</span>
            <span v-else-if="row.textValue">{{ row.textValue }}</span>
            <span v-else class="no-data">无数据</span>
          </template>
        </el-table-column>
        <el-table-column prop="unit" label="单位" width="80" />
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="getDataStatusTagType(row.status)">
              {{ getDataStatusText(row.status) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="timestamp" label="更新时间" width="160">
          <template #default="{ row }">
            {{ row.timestamp ? formatDateTime(row.timestamp) : '-' }}
          </template>
        </el-table-column>
      </el-table>
    </el-card>
    <!-- 活跃报警 -->
    <el-card title="活跃报警" class="mt-20" v-if="equipment.activeAlarms && equipment.activeAlarms.length > 0">
      <template #header>
        <span>活跃报警</span>
      </template>

      <el-table :data="equipment.activeAlarms" stripe border class="journal-table w-full">
        <el-table-column prop="alarmLevel" label="级别" width="100">
          <template #default="{ row }">
            <el-tag :type="getAlarmLevelTagType(row.alarmLevel)">
              {{ getAlarmLevelText(row.alarmLevel) }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="alarmMessage" label="报警信息" min-width="200" />
        <el-table-column prop="currentValue" label="当前值" width="100" />
        <el-table-column prop="thresholdValue" label="阈值" width="100" />
        <el-table-column prop="occurredAt" label="发生时间" width="160">
          <template #default="{ row }">
            {{ formatDateTime(row.occurredAt) }}
          </template>
        </el-table-column>
        <el-table-column label="操作" min-width="150" align="left" header-align="left" class-name="operation-column" header-class-name="operation-column-header">
          <template #default="{ row }">
            <el-button size="small" v-permission="'production:equipment:update'" @click="acknowledgeAlarm(row.id)">
              确认
            </el-button>
            <el-button size="small" type="success" v-permission="'production:equipment:update'" @click="resolveAlarm(row)">
              解决
            </el-button>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>
<script setup>
import {
  getEquipmentStatusText,
  getEquipmentStatusColor,
  getAssetTypeText,
  getCommonStatusText,
  getCommonStatusColor,
} from '@/constants/systemConstants'
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import { parseResponseData } from '@/utils/responseParser'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { Refresh } from '@element-plus/icons-vue'
import { equipmentMonitoringAPI } from '@/api/modules/business/equipmentMonitoring'
import { formatDateTime } from '@/utils/helpers/dateUtils'
// Props
const props = defineProps({
  initialData: { type: Object, default: null },
  initialHealth: { type: Object, default: null },
  active: { type: Boolean, default: true },
  equipmentId: {
    type: [String, Number],
    required: true
  }
})
// Emits
const emit = defineEmits(['close', 'loading'])
// 响应式数据
const loading = ref(false)
const refreshing = ref(false)
const equipment = ref(props.initialData || {})
const healthData = ref(props.initialHealth || {})
let requestVersion = 0
const invalidate = () => { requestVersion += 1; loading.value = false; refreshing.value = false }
watch(() => props.initialData, data => { if (data) { invalidate(); equipment.value = data } })
watch(() => props.initialHealth, data => { if (data) healthData.value = data })
watch(() => props.active, active => { if (!active) invalidate() }, { flush: 'sync' })
watch(loading, value => emit('loading', value), { flush: 'sync' })
onBeforeUnmount(invalidate)
// 方法
const refreshCurrentData = async () => {
  if (!props.active) return
  const request = ++requestVersion
  const isCurrent = () => request === requestVersion && props.active
  try {
    loading.value = true
    refreshing.value = true
    const [detailRes, healthRes] = await Promise.allSettled([
      equipmentMonitoringAPI.getEquipmentDetail(props.equipmentId),
      equipmentMonitoringAPI.getEquipmentHealth(props.equipmentId)
    ])
    if (!isCurrent()) return
    if (detailRes.status === 'fulfilled') {
      equipment.value = parseResponseData(detailRes.value, {})
    }
    if (healthRes.status === 'fulfilled') {
      healthData.value = parseResponseData(healthRes.value, {})
    }
    const failed = [detailRes, healthRes].find(result => result.status === 'rejected')
    if (failed) ElMessage.error(`设备数据未全部更新：${getApiErrorMessage(failed.reason, '请重试')}`)
  } catch (error) {
    if (isCurrent()) ElMessage.error(`获取设备详情失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    if (isCurrent()) { loading.value = false; refreshing.value = false }
  }
}
const acknowledgeAlarm = async (alarmId) => {
  try {
    const { value: note } = await ElMessageBox.prompt(
      '确认此报警，请输入备注信息（可选）',
      '确认报警',
      {
        inputPlaceholder: '备注信息',
        inputType: 'textarea'
      }
    )
    await equipmentMonitoringAPI.acknowledgeAlarm(alarmId, note || '')
    ElMessage.success('报警确认成功')
    await refreshCurrentData()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(`确认报警失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  }
}
const resolveAlarm = async (alarm) => {
  try {
    const { value: resolutionNote } = await ElMessageBox.prompt(
      `解决报警: ${alarm.alarmMessage || ''}`,
      '解决报警',
      {
        inputPlaceholder: '请输入解决方案和处理结果',
        inputType: 'textarea',
        inputValidator: (value) => {
          if (!value || value.trim() === '') {
            return '请输入解决说明'
          }
          return true
        }
      }
    )
    await equipmentMonitoringAPI.resolveAlarm(alarm.id, resolutionNote)
    ElMessage.success('报警解决成功')
    await refreshCurrentData()
  } catch (error) {
    if (error !== 'cancel') {
      ElMessage.error(`解决报警失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  }
}
// 工具方法
const getStatusText = (status) => getEquipmentStatusText(status) || getCommonStatusText(status) || status
const getStatusTagType = (status) => getEquipmentStatusColor(status) || getCommonStatusColor(status) || ''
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
const getHealthColor = (score) => {
  if (score >= 80) return 'var(--color-success)'
  if (score >= 60) return 'var(--color-warning)'
  return 'var(--color-danger)'
}
const getHealthStatusText = (status) => getCommonStatusText(status) || status
const getHealthStatusTagType = (status) => getCommonStatusColor(status) || ''
const getDataStatusText = (status) => getCommonStatusText(status) || status
const getDataStatusTagType = (status) => getCommonStatusColor(status) || ''
const getAlarmLevelText = (level) => {
  const levelMap = {
    info: '信息',
    warning: '警告',
    alarm: '报警',
    critical: '严重'
  }
  return levelMap[level] || level
}
const getAlarmLevelTagType = (level) => {
  const typeMap = {
    info: 'info',
    warning: 'warning',
    alarm: 'danger',
    critical: 'danger'
  }
  return typeMap[level] || ''
}
// 生命周期
onMounted(() => { if (!props.initialData) refreshCurrentData() })
</script>
<style scoped>
.equipment-detail {
  padding: 20px;
}
.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.health-status {
  display: flex;
  align-items: center;
  gap: var(--spacing-lg);
}
.health-score {
  flex-shrink: 0;
}
.percentage-value {
  display: block;
  font-size: 16px;
  font-weight: bold;
}
.percentage-label {
  display: block;
  font-size: 12px;
  color: var(--color-text-secondary);
}
.health-info {
  flex: 1;
}
.health-status-item {
  margin-bottom: 8px;
  display: flex;
  align-items: center;
}
.health-status-item .label {
  width: 80px;
  color: var(--color-text-regular);
  font-size: 14px;
}
.health-status-item .value {
  color: var(--color-text-primary);
  font-size: 14px;
}
.health-issues {
  margin-top: 10px;
}
.health-issues .label {
  display: block;
  margin-bottom: 5px;
  color: var(--color-text-regular);
  font-size: 14px;
}
.issues-list {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.no-data {
  color: var(--color-text-placeholder);
  font-style: italic;
}
:deep(.el-table__cell) {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
