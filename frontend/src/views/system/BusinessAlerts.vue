<template>
  <div class="module-page page-container">
    <!-- 页面头部卡片 -->
    <PageHeader title="业务告警配置" subtitle="配置库存、财务、质量、生产等业务告警规则与检查频率" />

    <!-- 数据表格 -->
    <el-card class="data-card journal-card">
      <BusinessTable title="业务告警配置" :loading="loading" :data="alertList" v-loading="loading" border stripe>
      <el-table-column prop="code" label="告警编码" width="180" />
      <el-table-column prop="name" label="告警名称" min-width="180" />
      <el-table-column prop="category" label="分类" width="80">
        <template #default="{ row }">{{ catLabel[row.category] || row.category }}</template>
      </el-table-column>
      <el-table-column prop="severity" label="级别" width="80">
        <template #default="{ row }">
          <el-tag :type="{ critical:'danger', warning:'warning', info:'info' }[row.severity] || 'info'" size="small">{{ { critical:'严重', warning:'警告', info:'提示' }[row.severity] || row.severity }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="checkIntervalMinutes" label="检查间隔(分)" width="110" />
      <el-table-column prop="isActive" label="状态" width="70">
        <template #default="{ row }"><el-switch :model-value="row.isActive" :disabled="saving || toggling" v-permission="'system:business-alerts:edit'" :active-value="1" :inactive-value="0" @change="value => toggleActive(row, value)" /></template>
      </el-table-column>
      <template #actions="{ row }">
          <div class="table-actions">
            <el-button size="small" :disabled="saving || toggling" v-permission="'system:business-alerts:edit'" @click="openEdit(row)">
              <el-icon><Setting /></el-icon> 配置
            </el-button>
          </div>
        </template>
      </BusinessTable>
    </el-card>

    <AppDialog
      v-model="editVis"
      title="配置告警"
      mode="form"
      width="450px"
      :show-close="!saving"
      :close-on-click-modal="!saving"
      :close-on-press-escape="!saving"
    >
      <el-form :model="editForm" :disabled="saving" label-width="100px">
        <el-form-item label="告警名称"><el-input v-model="editForm.name" /></el-form-item>
        <el-form-item label="级别">
          <el-select v-model="editForm.severity" class="w-full">
            <el-option label="提示" value="info" /><el-option label="警告" value="warning" /><el-option label="严重" value="critical" />
          </el-select>
        </el-form-item>
        <el-form-item label="检查间隔(分)"><el-input-number v-model="editForm.checkIntervalMinutes" :min="1" :precision="0" class="w-full" /></el-form-item>
        <el-form-item label="启用"><el-switch v-model="editForm.isActive" :active-value="1" :inactive-value="0" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="editVis = false">取消</el-button>
        <el-button type="primary" v-permission="'system:business-alerts:edit'" @click="saveEdit" :loading="saving">保存</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { Setting } from '@element-plus/icons-vue'
import { alertApi } from '@/api/enhanced'
import { useAuthStore } from '@/stores/auth'

const loading = ref(false)
const saving = ref(false)
const toggling = ref(false)
const authStore = useAuthStore()
let listVersion = 0
const alertList = ref([])
const editVis = ref(false)
const editForm = ref({})

const catLabel = { inventory:'库存', finance:'财务', contract:'合同', quality:'质量', production:'生产', hr:'人力' }

const fetchList = async () => {
  const version = ++listVersion
  loading.value = true
  try {
    const response = await alertApi.getList()
    if (version === listVersion) alertList.value = response.data || []
  } catch {
    if (version !== listVersion) return
    alertList.value = []
    ElMessage.error('加载失败')
  } finally { if (version === listVersion) loading.value = false }
}

const openEdit = (row) => {
  if (saving.value || toggling.value || !authStore.hasPermission('system:business-alerts:edit')) return
  editForm.value = { ...row }; editVis.value = true
}

const toggleActive = async (row, value) => {
  if (saving.value || toggling.value || !authStore.hasPermission('system:business-alerts:edit')) return
  toggling.value = true
  try {
    await alertApi.update(row.id, { isActive: value })
    row.isActive = value
    if (editForm.value.id === row.id) editForm.value.isActive = value
  } catch { ElMessage.error('更新失败') }
  finally { toggling.value = false }
}

const saveEdit = async () => {
  if (saving.value || toggling.value || !authStore.hasPermission('system:business-alerts:edit')) return
  if (!editForm.value.name?.trim()) return ElMessage.warning('请填写告警名称')
  const interval = Number(editForm.value.checkIntervalMinutes)
  if (!Number.isSafeInteger(interval) || interval < 1) return ElMessage.warning('检查间隔必须是正整数分钟')
  const payload = { ...editForm.value, name: editForm.value.name.trim(), checkIntervalMinutes: interval }
  saving.value = true
  try { await alertApi.update(payload.id, payload); ElMessage.success('保存成功'); editVis.value = false; await fetchList() }
  catch (e) { ElMessage.error(getApiErrorMessage(e, '保存失败')) }
  finally { saving.value = false }
}

onMounted(fetchList)
onBeforeUnmount(() => { listVersion += 1 })
</script>

<style scoped>
</style>
