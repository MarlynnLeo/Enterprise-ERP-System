<template>
  <div class="module-page page-container">
    <PageHeader title="员工技能矩阵" subtitle="管理员工技能认证与技能矩阵">
      <template #actions>
<el-button @click="viewMode = viewMode === 'list' ? 'matrix' : 'list'">
            {{ viewMode === 'list' ? '矩阵视图' : '列表视图' }}
          </el-button>
          <el-button type="primary" v-permission="'hr:skills:create'" @click="openForm()">新增技能</el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard v-if="viewMode === 'list'" :model="filters" :loading="loading" @search="handleSearch" @reset="resetSearch">
      <template #basic>
        <el-form-item label="关键字">
          <el-input v-model="filters.keyword" placeholder="搜索员工/技能" clearable @clear="handleSearch" />
        </el-form-item>
      </template>
      <template #advanced>
        <el-form-item label="技能类别">
          <el-select v-model="filters.skillCategory" placeholder="全部类别" clearable @change="handleSearch">
            <el-option v-for="c in categories" :key="c" :label="c" :value="c" />
          </el-select>
        </el-form-item>
        <el-form-item label="技能等级">
          <el-select v-model="filters.level" placeholder="全部等级" clearable @change="handleSearch">
            <el-option label="初学" value="beginner" />
            <el-option label="中级" value="intermediate" />
            <el-option label="高级" value="advanced" />
            <el-option label="专家" value="expert" />
          </el-select>
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card journal-card">
      <!-- 列表视图 -->
      <template v-if="viewMode === 'list'">
        <BusinessTable title="员工技能矩阵" :loading="loading" :data="tableData" v-loading="loading" border stripe :batch-actions="batchActions" :batch-loading="saving" :batch-refresh="fetchData">
          <el-table-column prop="employeeName" label="员工姓名" width="120" />
          <el-table-column prop="departmentName" label="部门" width="120" />
          <el-table-column prop="skillName" label="技能名称" min-width="150" />
          <el-table-column prop="skillCategory" label="类别" width="100">
            <template #default="{ row }"><el-tag size="small" type="info">{{ row.skillCategory }}</el-tag></template>
          </el-table-column>
          <el-table-column prop="level" label="等级" width="80">
            <template #default="{ row }">
              <el-tag size="small" :type="levelTag[row.level]">{{ levelLabel[row.level] }}</el-tag>
            </template>
          </el-table-column>
          <el-table-column prop="certifiedDate" label="认证日期" width="110" />
          <el-table-column prop="expiryDate" label="到期日期" width="110">
            <template #default="{ row }">
              <span :class="isExpired(row.expiryDate) ? 'text-danger' : ''">{{ row.expiryDate || '-' }}</span>
            </template>
          </el-table-column>
          <template #actions="{ row }">
              <el-button type="primary" size="small" v-permission="'hr:skills:update'" @click="openForm(row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button type="danger" size="small" v-permission="'hr:skills:delete'" @click="handleDelete(row.id)">
                <el-icon><Delete /></el-icon> 删除
              </el-button>
            </template>
        </BusinessTable>

        <div class="pagination-container">
          <el-pagination :page-sizes="PAGE_SIZE_OPTIONS" v-model:current-page="page" v-model:page-size="pageSize" :total="total" layout="total, sizes, prev, pager, next, jumper" @size-change="handleSearch" @current-change="fetchData" />
        </div>
      </template>

      <!-- 矩阵视图 -->
      <template v-if="viewMode === 'matrix'">
        <div v-loading="matrixLoading" class="matrix-container">
          <el-table class="journal-table" :data="matrixData.employees" border stripe v-if="matrixData.employees?.length">
            <el-table-column type="selection" width="45" fixed="left" />
            <el-table-column prop="employeeName" label="员工" width="120" fixed />
            <el-table-column prop="departmentName" label="部门" width="100" fixed />
            <el-table-column v-for="skill in matrixData.skills" :key="skill" :label="skill" min-width="100" align="center">
              <template #default="{ row }">
                <template v-if="row.skills[skill]">
                  <el-tag
                    size="small"
                    :type="row.skills[skill].expired ? 'danger' : levelTag[row.skills[skill].level]"
                    :effect="row.skills[skill].expired ? 'dark' : 'light'"
                  >
                    {{ levelLabel[row.skills[skill].level] }}
                    <span v-if="row.skills[skill].expired"> ⚠</span>
                  </el-tag>
                </template>
                <span v-else class="skill-empty">—</span>
              </template>
            </el-table-column>
          </el-table>
          <EmptyState v-if="!matrixData.employees?.length && !matrixLoading" description="暂无技能数据" />
        </div>
      </template>
    </el-card>

    <!-- 新增/编辑对话框 -->
    <AppDialog
      v-model="formVis"
      :title="editId ? '编辑技能' : '新增技能'"
      mode="form"
      width="550px"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      :before-close="done => { if (!saving) done() }"
    >
      <el-form :model="form" label-width="100px" :disabled="saving">
        <el-form-item label="员工" required v-if="!editId">
          <el-select
            v-model="form.userId"
            filterable
            remote
            clearable
            reserve-keyword
            placeholder="输入姓名/账号搜索员工"
            :remote-method="searchEmployeeUsers"
            :loading="searchingUsers"
            class="w-full"
          >
            <el-option
              v-for="user in userOptions"
              :key="user.id"
              :label="`${user.realName || user.username}${user.department ? ` (${user.department})` : ''}`"
              :value="user.id"
            />
          </el-select>
        </el-form-item>
        <el-form-item label="技能名称" required>
          <el-input v-model="form.skillName" placeholder="如：SMT焊接、电装装配" />
        </el-form-item>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="技能类别" required>
              <el-input v-model="form.skillCategory" placeholder="如：装配、检验" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="技能等级" required>
              <el-select v-model="form.level" class="w-full">
                <el-option label="初学" value="beginner" />
                <el-option label="中级" value="intermediate" />
                <el-option label="高级" value="advanced" />
                <el-option label="专家" value="expert" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="认证日期">
              <el-date-picker v-model="form.certifiedDate" value-format="YYYY-MM-DD" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="到期日期">
              <el-date-picker v-model="form.expiryDate" value-format="YYYY-MM-DD" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-form-item label="证书编号"><el-input v-model="form.certificateNo" /></el-form-item>
        <el-form-item label="备注"><el-input v-model="form.remark" type="textarea" :rows="2" /></el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="formVis = false">取消</el-button>
        <el-button
          type="primary"
          v-permission="editId ? 'hr:skills:update' : 'hr:skills:create'"
          @click="submitForm"
          :loading="saving"
        >确定</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, onMounted, onActivated, onBeforeUnmount, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Edit, Delete } from '@element-plus/icons-vue'
import { employeeSkillApi } from '@/api/productionAssist'
import { searchUserOptions } from '@/utils/optionLoaders'
import { createDebouncedRemoteSearch } from '@/utils/debouncedSearch'
import dayjs from 'dayjs'

const viewMode = ref('list')
const loading = ref(false)
const matrixLoading = ref(false)
const saving = ref(false)
const page = ref(1)
const pageSize = ref(getThemeDefaultPageSize(20))
const total = ref(0)
const tableData = ref([])
const categories = ref([])
const userOptions = ref([])
const searchingUsers = ref(false)
const formVis = ref(false)
const editId = ref(null)
const matrixData = ref({ employees: [], skills: [] })

let userSearchSeq = 0
const executeUserSearch = async (query = '') => {
  const seq = ++userSearchSeq
  searchingUsers.value = true
  try {
    const list = await searchUserOptions(String(query || '').trim(), { pageSize: 50 })
    if (!disposed && seq === userSearchSeq) userOptions.value = list
  } catch {
    if (!disposed && seq === userSearchSeq) userOptions.value = []
  } finally {
    if (seq === userSearchSeq) searchingUsers.value = false
  }
}
const searchEmployeeUsers = createDebouncedRemoteSearch(executeUserSearch)

const filters = ref({ keyword: '', skillCategory: '', level: '' })

const form = ref({
  userId: '', skillName: '', skillCategory: '', level: 'beginner',
  certifiedDate: null, expiryDate: null, certificateNo: '', remark: '',
})

const levelLabel = { beginner: '初学', intermediate: '中级', advanced: '高级', expert: '专家' }
const levelTag = { beginner: 'info', intermediate: 'primary', advanced: 'warning', expert: 'success' }

const isExpired = (date) => Boolean(date) && dayjs(date).isBefore(dayjs(), 'day')
let listRequest = 0, matrixRequest = 0
let disposed = false
onBeforeUnmount(() => { disposed = true; listRequest++; matrixRequest++ })

const fetchData = async () => {
  const request = ++listRequest
  loading.value = true
  tableData.value = []
  try {
    const res = await employeeSkillApi.getList({ page: page.value, pageSize: pageSize.value, ...filters.value })
    if (disposed || request !== listRequest) return
    const data = res.data || res
    tableData.value = data.list || []
    total.value = data.total || 0
  } catch { if (!disposed && request === listRequest) ElMessage.error('加载失败') }
  finally { if (request === listRequest) loading.value = false }
}

const handleSearch = () => {
  page.value = 1
  return fetchData()
}

const resetSearch = () => {
  filters.value = { keyword: '', skillCategory: '', level: '' }
  return handleSearch()
}

const fetchCategories = async () => {
  try {
    const res = await employeeSkillApi.getCategories()
    categories.value = res.data || res || []
  } catch { /* silent */ }
}

const fetchMatrix = async () => {
  const request = ++matrixRequest
  matrixLoading.value = true
  matrixData.value = { employees: [], skills: [] }
  try {
    const res = await employeeSkillApi.getMatrix()
    if (disposed || request !== matrixRequest) return
    matrixData.value = res.data || res || { employees: [], skills: [] }
  } catch { if (!disposed && request === matrixRequest) ElMessage.error('加载矩阵失败') }
  finally { if (request === matrixRequest) matrixLoading.value = false }
}

watch(viewMode, (v) => { if (v === 'matrix') fetchMatrix() })

const openForm = (row) => {
  if (saving.value) return
  if (row) {
    editId.value = row.id
    form.value = { ...row }
  } else {
    editId.value = null
    form.value = { userId: '', skillName: '', skillCategory: '', level: 'beginner', certifiedDate: null, expiryDate: null, certificateNo: '', remark: '' }
    if (!userOptions.value.length) void executeUserSearch('')
  }
  formVis.value = true
}

const submitForm = async () => {
  if (saving.value) return
  if (!form.value.skillName?.trim()) return ElMessage.warning('请填写技能名称')
  if (!form.value.skillCategory?.trim()) return ElMessage.warning('请填写技能类别')
  if (!editId.value && (!Number.isSafeInteger(Number(form.value.userId)) || Number(form.value.userId) <= 0)) return ElMessage.warning('请选择员工')
  if (form.value.certifiedDate && form.value.expiryDate && form.value.expiryDate < form.value.certifiedDate) return ElMessage.warning('到期日期不能早于认证日期')
  saving.value = true
  try {
    const payload = { ...form.value, skillName: form.value.skillName.trim(), skillCategory: form.value.skillCategory.trim() }
    if (editId.value) {
      await employeeSkillApi.update(editId.value, payload)
    } else {
      await employeeSkillApi.create(payload)
    }
    ElMessage.success(editId.value ? '更新成功' : '创建成功')
    formVis.value = false
    fetchData()
    fetchCategories()
  } catch (err) { ElMessage.error(getApiErrorMessage(err, '操作失败')) }
  finally { saving.value = false }
}

const handleDelete = async (id) => {
  if (saving.value) return
  saving.value = true
  try {
    await ElMessageBox.confirm('确定删除此技能记录？', '确认')
    await employeeSkillApi.delete(id)
    ElMessage.success('删除成功')
    fetchData()
  } catch (error) { if (error !== 'cancel' && error !== 'close') ElMessage.error('删除失败') }
  finally { saving.value = false }
}

let activatedMounted = false
onMounted(() => { activatedMounted = true; fetchData(); fetchCategories() })
onActivated(() => {
  if (!activatedMounted) return
  fetchData()
  if (viewMode.value === 'matrix') fetchMatrix()
})
const batchActions = [
  { key: 'delete', label: '删除', type: 'danger', permission: 'hr:skills:delete', execute: row => employeeSkillApi.delete(row.id) }
]
</script>

<style scoped>
.matrix-container { overflow-x: auto; }
.skill-empty {
  color: var(--color-text-placeholder, var(--color-text-secondary, var(--el-text-color-placeholder)));
}
</style>
