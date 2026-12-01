<template>
  <div class="module-page page-container">
    <PageHeader title="工位管理" subtitle="管理装配产线和工位，查看工位实时状态">
      <template #actions>
<el-button type="primary" v-permission="'production:stations:create'" @click="openDialog()">
            <el-icon><Plus /></el-icon> 新增工位
          </el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard :model="filters" :loading="loading" @search="handleSearch" @reset="resetSearch">
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="filters.keyword" placeholder="编号/名称" clearable @clear="handleSearch" />
        </el-form-item>
        <el-form-item label="产线">
          <el-select v-model="filters.lineCode" placeholder="全部产线" clearable @change="handleSearch">
            <el-option v-for="l in lines" :key="l.lineCode" :label="l.lineName || l.lineCode" :value="l.lineCode" />
          </el-select>
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="类型">
          <el-select v-model="filters.stationType" placeholder="全部类型" clearable @change="handleSearch">
            <el-option label="装配" value="assembly" />
            <el-option label="测试" value="test" />
            <el-option label="包装" value="pack" />
            <el-option label="其他" value="other" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card journal-card">
      <!-- 工位状态概览 -->
      <div class="station-overview" v-if="statusList.length">
        <div v-for="s in statusList" :key="s.id" class="station-card" :class="s.currentStatus">
          <div class="station-code">{{ s.code }}</div>
          <div class="station-name">{{ s.name }}</div>
          <el-tag :type="s.currentStatus === 'busy' ? 'danger' : 'success'" size="small">
            {{ s.currentStatus === 'busy' ? '忙碌' : '空闲' }}
          </el-tag>
          <div class="station-info" v-if="s.currentStatus === 'busy'">
            <div>{{ s.currentTaskCode }}</div>
            <div>{{ s.currentStepName }}</div>
            <div>{{ s.currentOperator }}</div>
          </div>
        </div>
      </div>

      <!-- 工位列表 -->
      <BusinessTable title="工位管理" :loading="loading" :data="list" v-loading="loading" border stripe
        :batch-actions="batchActions" :batch-refresh="refreshStations" :batch-loading="saving">
        <el-table-column prop="code" label="工位编号" width="120" />
        <el-table-column prop="name" label="工位名称" width="150" />
        <el-table-column prop="lineName" label="产线" width="120">
          <template #default="{ row }">{{ row.lineName || row.lineCode || '-' }}</template>
        </el-table-column>
        <el-table-column prop="stationType" label="类型" width="90">
          <template #default="{ row }">
            <el-tag size="small">{{ typeMap[row.stationType] || row.stationType }}</el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="capacity" label="容量" width="70" align="center" />
        <el-table-column prop="equipmentName" label="关联设备" width="150">
          <template #default="{ row }">{{ row.equipmentName || '-' }}</template>
        </el-table-column>
        <el-table-column prop="isActive" label="状态" width="80" align="center">
          <template #default="{ row }">
            <el-tag :type="row.isActive ? 'success' : 'info'" size="small">
              {{ row.isActive ? '启用' : '停用' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="sortOrder" label="排序" width="70" align="center" />
        <template #actions="{ row }">
            <el-button type="primary" size="small" v-permission="'production:stations:update'" @click="openDialog(row)">
              <el-icon><Edit /></el-icon> 编辑
            </el-button>
            <el-popconfirm title="确定删除?" @confirm="handleDelete(row.id)">
              <template #reference>
                <el-button type="danger" size="small" v-permission="'production:stations:delete'">
                  <el-icon><Delete /></el-icon> 删除
                </el-button>
              </template>
            </el-popconfirm>
          </template>
      </BusinessTable>

      <div v-if="total > 0" class="pagination-container">
        <el-pagination :page-sizes="PAGE_SIZE_OPTIONS"
          v-model:current-page="page" v-model:page-size="pageSize" :total="total"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSearch"
          @current-change="loadList"
        />
      </div>
    </el-card>

    <!-- 新增/编辑弹窗 -->
    <AppDialog
      v-model="dialogVisible"
      :title="editId ? '编辑工位' : '新增工位'"
      mode="form"
      width="520px"
    >
      <el-form :model="form" label-width="90px">
        <el-form-item label="工位编号" required>
          <el-input v-model="form.code" placeholder="如 WS-A01" />
        </el-form-item>
        <el-form-item label="工位名称" required>
          <el-input v-model="form.name" placeholder="如 底盘装配工位" />
        </el-form-item>
        <el-form-item label="产线编号">
          <el-input v-model="form.lineCode" placeholder="如 LINE-01" />
        </el-form-item>
        <el-form-item label="产线名称">
          <el-input v-model="form.lineName" placeholder="如 一号产线" />
        </el-form-item>
        <el-form-item label="工位类型">
          <el-select v-model="form.stationType" class="w-full">
            <el-option label="装配" value="assembly" />
            <el-option label="测试" value="test" />
            <el-option label="包装" value="pack" />
            <el-option label="其他" value="other" />
          </el-select>
        </el-form-item>
        <el-form-item label="操作人容量">
          <el-input-number v-model="form.capacity" :min="1" :max="10" />
        </el-form-item>
        <el-form-item label="关联设备">
          <el-select v-model="form.equipmentId" clearable filterable placeholder="可选，选择关联设备" class="w-full">
            <el-option
              v-for="eq in equipmentOptions"
              :key="eq.id"
              :label="`${eq.code ? eq.code + ' - ' : ''}${eq.name}`"
              :value="eq.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="启用状态">
          <el-switch v-model="form.isActive" :active-value="1" :inactive-value="0" />
        </el-form-item>
        <el-form-item label="排序">
          <el-input-number v-model="form.sortOrder" :min="0" />
        </el-form-item>
        <el-form-item label="描述">
          <el-input v-model="form.description" type="textarea" :rows="2" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button
          type="primary"
          v-permission="editId ? 'production:stations:update' : 'production:stations:create'"
          @click="handleSave"
          :loading="saving"
        >保存</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { parseListData } from '@/utils/responseParser'
import { ref, reactive, onMounted, onActivated } from 'vue'
import { Plus, Edit, Delete } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { workStationApi } from '../../api/assembly'
import { equipmentApi } from '@/api'

const typeMap = { assembly: '装配', test: '测试', pack: '包装', other: '其他' }

const loading = ref(false)
const saving = ref(false)
const list = ref([])
const total = ref(0)
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const lines = ref([])
const statusList = ref([])
const equipmentOptions = ref([])
const filters = reactive({ lineCode: '', stationType: '', keyword: '' })
const batchActions = [{
  key: 'delete', label: '删除', type: 'danger', permission: 'production:stations:delete',
  execute: row => workStationApi.delete(row.id)
}]

const dialogVisible = ref(false)
const editId = ref(null)
const emptyForm = () => ({
  code: '', name: '', lineCode: '', lineName: '', equipmentId: null,
  stationType: 'assembly', capacity: 1, isActive: 1, sortOrder: 0, description: ''
})
const form = reactive(emptyForm())

const loadList = async () => {
  loading.value = true
  try {
    const { data } = await workStationApi.getList({
      page: page.value, pageSize: pageSize.value,
      ...filters
    })
    list.value = data?.data?.list || data?.list || []
    total.value = data?.data?.total || data?.total || 0
  } catch {
    ElMessage.error('加载失败')
  } finally {
    loading.value = false
  }
}

const handleSearch = () => {
  page.value = 1
  return loadList()
}

const resetSearch = () => {
  Object.assign(filters, { lineCode: '', stationType: '', keyword: '' })
  return handleSearch()
}

const loadLines = async () => {
  try {
    lines.value = parseListData(await workStationApi.getLines(), { enableLog: false })
  } catch {}
}

const loadStatus = async () => {
  try {
    statusList.value = parseListData(await workStationApi.getStatus(), { enableLog: false })
  } catch {}
}

const refreshStations = () => Promise.all([loadList(), loadStatus()])

const loadEquipments = async () => {
  try {
    const res = await equipmentApi.getEquipmentList({ page: 1, pageSize: 100 })
    equipmentOptions.value = parseListData(res, { enableLog: false })
  } catch {}
}

const openDialog = (row) => {
  if (saving.value) return
  editId.value = row?.id || null
  Object.assign(
    form,
    emptyForm(),
    row
      ? {
          ...row,
          equipmentId: row.equipmentId ?? null,
          isActive: row.isActive === undefined || row.isActive === null ? 1 : (Number(row.isActive) === 1 || row.isActive === true ? 1 : 0)
        }
      : {}
  )
  dialogVisible.value = true
}

const handleSave = async () => {
  if (saving.value) return
  if (!form.code || !form.name) return ElMessage.warning('请填写编号和名称')
  saving.value = true
  try {
    const payload = {
      code: form.code, name: form.name,
      line_code: form.lineCode, line_name: form.lineName,
      station_type: form.stationType, capacity: form.capacity,
      equipment_id: form.equipmentId || null,
      is_active: form.isActive,
      sort_order: form.sortOrder,
      description: form.description
    }
    if (editId.value) {
      await workStationApi.update(editId.value, payload)
    } else {
      await workStationApi.create(payload)
    }
    ElMessage.success('保存成功')
    dialogVisible.value = false
    loadList()
    loadStatus()
    loadLines()
  } catch (e) {
    ElMessage.error(getApiErrorMessage(e, '保存失败'))
  } finally {
    saving.value = false
  }
}

const handleDelete = async (id) => {
  if (saving.value) return
  saving.value = true
  try {
    await workStationApi.delete(id)
    ElMessage.success('删除成功')
    await Promise.all([loadList(), loadStatus()])
  } catch (e) {
    ElMessage.error(getApiErrorMessage(e, '删除失败'))
  } finally {
    saving.value = false
  }
}

let initialized = false
onMounted(() => {
  initialized = true
  loadList()
  loadLines()
  loadStatus()
  loadEquipments()
})
onActivated(() => {
  if (!initialized) return
  loadList()
  loadStatus()
})
</script>

<style scoped>
.station-overview {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 20px;
  padding: 16px;
  background: var(--el-fill-color-lighter, var(--color-bg-section));
  border-radius: 8px;
}
.station-card {
  min-width: 140px;
  padding: 12px 16px;
  background: var(--color-bg-base);
  border-radius: 8px;
  border: 2px solid var(--color-border-lighter, var(--el-border-color-lighter));
  text-align: center;
  transition: all 0.3s;
}
.station-card.busy {
  border-color: var(--el-color-danger-light-3, var(--color-danger-light-3, var(--color-danger)));
  background: var(--el-color-danger-light-9);
}
.station-card.idle {
  border-color: var(--el-color-success-light-3, var(--color-success-light-3, var(--color-success)));
  background: var(--el-color-success-light-9);
}
.station-code {
  font-size: 16px;
  font-weight: 700;
  margin-bottom: 4px;
}
.station-name {
  font-size: 13px;
  color: var(--color-text-regular);
  margin-bottom: 8px;
}
.station-info {
  margin-top: 8px;
  font-size: 12px;
  color: var(--color-text-secondary);
  line-height: 1.6;
}
</style>
