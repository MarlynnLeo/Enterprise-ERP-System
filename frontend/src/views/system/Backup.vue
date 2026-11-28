<template>
  <div class="module-page backup-page">
    <PageHeader title="数据备份" subtitle="数据库备份、下载与恢复前校验">
      <template #actions>
        <el-button :icon="Refresh" @click="loadBackups" :loading="loading">刷新</el-button>
        <el-button
          type="primary"
          :icon="Plus"
          v-permission="'system:backup:create'"
          @click="createBackup"
          :loading="creating"
        >
          手动备份
        </el-button>
      </template>
    </PageHeader>

    <el-alert
      v-if="lastVerification"
      class="verify-alert"
      :type="lastVerification.valid ? 'success' : 'error'"
      :closable="true"
      show-icon
      @close="lastVerification = null"
    >
      <template #title>
        {{ lastVerification.filename }} 校验{{ lastVerification.valid ? '通过' : '未通过' }}
      </template>
      <div class="verify-summary">
        <span>表结构 {{ lastVerification.tableCount }}</span>
        <span>INSERT {{ lastVerification.insertCount }}</span>
        <span>语句 {{ lastVerification.statementCount }}</span>
        <span>SHA256 {{ lastVerification.checksum }}</span>
      </div>
    </el-alert>

    <el-card class="data-card journal-card">
      <BusinessTable title="数据备份" :loading="loading" :data="backups" v-loading="loading" border stripe>

        <el-table-column prop="filename" label="文件名" min-width="220" />
        <el-table-column prop="fileSize" label="大小" width="120">
          <template #default="{ row }">{{ formatSize(row.fileSize) }}</template>
        </el-table-column>
        <el-table-column prop="status" label="状态" width="100">
          <template #default="{ row }">
            <el-tag :type="row.status === 'success' ? 'success' : 'danger'">
              {{ row.status === 'success' ? '成功' : '失败' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="createdAt" label="创建时间" width="180">
          <template #default="{ row }">{{ formatDate(row.createdAt) }}</template>
        </el-table-column>
        <el-table-column prop="checksum" label="校验和" min-width="220" show-overflow-tooltip>
          <template #default="{ row }">{{ row.checksum || '-' }}</template>
        </el-table-column>
        <el-table-column prop="message" label="消息" min-width="240" show-overflow-tooltip>
          <template #default="{ row }">{{ row.message || '-' }}</template>
        </el-table-column>
        <template #actions="{ row }">
            <div class="table-actions">
              <el-button
                size="small"
                type="primary"
                v-permission="'system:backup:view'"
                @click="verifyBackup(row)"
              >
                <el-icon><CircleCheck /></el-icon> 校验
              </el-button>
              <el-button
                size="small"
                type="success"
                v-permission="'system:backup:download'"
                @click="downloadBackup(row)"
              >
                <el-icon><Download /></el-icon> 下载
              </el-button>
            </div>
          </template>
      </BusinessTable>
    </el-card>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { onMounted, onBeforeUnmount, ref } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { CircleCheck, Download, Plus, Refresh } from '@element-plus/icons-vue'
import { systemApi } from '@/api'
import { useAuthStore } from '@/stores/auth'

const backups = ref([])
const loading = ref(false)
const creating = ref(false)
const lastVerification = ref(null)
const authStore = useAuthStore()
let listVersion = 0
let verificationVersion = 0
const downloading = ref(false)

const getPayload = (response) => response?.data?.data ?? response?.data ?? response

const formatSize = (value) => {
  const bytes = Number(value) || 0
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

const formatDate = (value) => {
  if (!value) return '-'
  return new Date(value).toLocaleString()
}

const loadBackups = async () => {
  const version = ++listVersion
  loading.value = true
  try {
    const rows = getPayload(await systemApi.getBackups())
    if (version !== listVersion) return
    backups.value = Array.isArray(rows) ? rows : []
  } catch (error) {
    if (version !== listVersion) return
    backups.value = []
    ElMessage.error(getApiErrorMessage(error, '加载备份列表失败'))
  } finally {
    if (version === listVersion) loading.value = false
  }
}

const createBackup = async () => {
  if (creating.value || !authStore.hasPermission('system:backup:create')) return
  creating.value = true
  try {
    await systemApi.createBackup()
    ElMessage.success('备份创建成功')
    await loadBackups()
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '备份创建失败'))
  } finally {
    creating.value = false
  }
}

const verifyBackup = async (row) => {
  if (!authStore.hasPermission('system:backup:view')) return
  const version = ++verificationVersion
  const filename = row.filename
  lastVerification.value = null
  try {
    const result = getPayload(await systemApi.verifyBackup(filename))
    if (version !== verificationVersion) return
    lastVerification.value = result
    if (lastVerification.value?.valid) {
      ElMessage.success('备份校验通过')
    } else {
      ElMessage.error('备份校验未通过')
    }
  } catch (error) {
    if (version !== verificationVersion) return
    ElMessage.error(getApiErrorMessage(error, '备份校验失败'))
  }
}

const downloadBackup = async (row) => {
  if (downloading.value || !authStore.hasPermission('system:backup:download')) return
  downloading.value = true
  try {
    const response = await systemApi.downloadBackup(row.filename)
    const blob = new Blob([response.data], { type: 'application/sql' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = row.filename
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
    URL.revokeObjectURL(url)
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '下载失败'))
  } finally {
    downloading.value = false
  }
}

onMounted(loadBackups)
onBeforeUnmount(() => { listVersion += 1; verificationVersion += 1 })
</script>

<style scoped>
.verify-alert {
  margin-bottom: 12px;
}

.verify-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  word-break: break-all;
}

.backup-detail {
  display: grid;
  gap: 6px;
  padding: 4px 16px;
  color: var(--el-text-color-regular);
  font-size: 13px;
}
</style>
