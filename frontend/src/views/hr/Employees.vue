<template>
  <div class="module-page employees-container">
    <PageHeader title="员工档案" subtitle="员工档案与薪酬基数设定">
      <template #actions>
        <el-button type="success" :loading="syncing" v-permission="'hr:employees:create'" @click="handleSyncDingtalk">
          <el-icon><Refresh /></el-icon> 钉钉通讯录全量拉取
        </el-button>
        <el-button type="primary" v-permission="'hr:employees:create'" @click="handleAdd"><el-icon><Plus /></el-icon>手动新增</el-button>
      </template>
    </PageHeader>

    <el-card class="data-card journal-card" shadow="never">
      <template #header>
        <div class="card-header flex-between">
          <span>员工列表</span>
        </div>
      </template>

      <BusinessTable title="员工档案" :loading="loading" :data="tableData" border v-loading="loading" height="calc(100vh - 250px)" class="w-full" :batch-actions="batchActions" :batch-loading="saving || syncing" :batch-refresh="fetchEmployees">
        <el-table-column type="index" label="序号" width="55" fixed />
        <el-table-column prop="employeeNo" label="工号" width="240" fixed show-overflow-tooltip />
        <el-table-column prop="name" label="姓名" width="100" fixed />
        <el-table-column prop="departmentName" label="部门" width="100" />
        <el-table-column prop="insuranceType" label="社保类型" width="100" />
        <el-table-column label="薪酬基数">
          <el-table-column prop="baseSalary" label="基本工资" width="100" />
          <el-table-column prop="splitBaseSalary" label="拆分报税基数" width="110" />
        </el-table-column>
        <el-table-column label="补贴设定">
          <el-table-column prop="positionAllowance" label="职位/外补" width="100" />
          <el-table-column prop="housingAllowance" label="房补/交补" width="100" />
          <el-table-column prop="mealAllowance" label="餐补" width="100" />
          <el-table-column prop="overtimeRate" label="加班时薪" width="100" />
        </el-table-column>
        <el-table-column prop="employmentStatus" label="状态" width="100">
          <template #default="{ row }">
            <el-tag
              :type="row.employmentStatus === 'active' ? 'success' : row.employmentStatus === 'probation' ? 'warning' : 'danger'"
              size="small"
            >
              {{ row.employmentStatus === 'active' ? '在职' : row.employmentStatus === 'probation' ? '试用期' : '离职' }}
            </el-tag>
          </template>
        </el-table-column>
        <template #actions="{ row }">
            <div class="table-actions">
              <el-button size="small" @click="handleEdit(row)" v-permission="'hr:employees:update'">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button type="danger" size="small" @click="handleDelete(row)" v-if="row.employmentStatus==='active'" v-permission="'hr:employees:delete'">
                <el-icon><SwitchButton /></el-icon> 离职
              </el-button>
            </div>
          </template>
      </BusinessTable>
      <div class="pagination-container">
        <el-pagination v-model:current-page="pagination.current" v-model:page-size="pagination.pageSize" :total="pagination.total"
          :page-sizes="PAGE_SIZE_OPTIONS" layout="total, sizes, prev, pager, next, jumper" @current-change="fetchEmployees" @size-change="handleSizeChange" />
      </div>
    </el-card>

    <!-- 新增/编辑弹窗 -->
    <AppDialog
      v-model="dialogVisible"
      :title="isEdit ? '编辑员工薪酬' : '手动新增员工'"
      mode="form"
      width="650px"
      :close-on-click-modal="false"
      :close-on-press-escape="!saving"
      :show-close="!saving"
      :before-close="done => { if (!saving) done() }"
    >
      <el-form :model="formData" :rules="formRules" ref="formRef" label-width="110px" :disabled="saving">
        <el-divider content-position="left">基本信息</el-divider>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="姓名" prop="name">
              <el-input v-model="formData.name" :disabled="isEdit" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="工号" prop="employeeNo">
              <el-input v-model="formData.employeeNo" :disabled="isEdit" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="所属部门">
              <el-select v-model="formData.departmentId" placeholder="请选择部门" class="w-full" filterable clearable>
                <el-option v-for="d in departmentList" :key="d.id" :label="d.name" :value="d.id" />
              </el-select>
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="社保类型">
              <el-select v-model="formData.insuranceType" class="w-full">
                <el-option label="有社有公" value="有社有公" />
                <el-option label="有社无公" value="有社无公" />
                <el-option label="无社无公" value="无社无公" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="在职状态">
              <el-select v-model="formData.employmentStatus" class="w-full">
                <el-option label="在职" value="active" />
                <el-option label="试用期" value="probation" />
                <el-option label="离职" value="left" />
              </el-select>
            </el-form-item>
          </el-col>
        </el-row>

        <template v-if="canEditSalary">
        <el-divider content-position="left">薪酬基数</el-divider>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="基本工资">
              <el-input-number v-model="formData.baseSalary" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="拆分报税基数">
              <el-input-number v-model="formData.splitBaseSalary" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>

        <el-divider content-position="left">补贴设定</el-divider>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="职位/外补">
              <el-input-number v-model="formData.positionAllowance" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="房补/交补">
              <el-input-number v-model="formData.housingAllowance" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-row :gutter="20">
          <el-col :span="12">
            <el-form-item label="餐补">
              <el-input-number v-model="formData.mealAllowance" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="加班时薪">
              <el-input-number v-model="formData.overtimeRate" :min="0" :precision="2" :controls="false" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        </template>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="dialogVisible = false">取消</el-button>
        <el-button type="primary" v-permission="isEdit ? 'hr:employees:update' : 'hr:employees:create'" @click="handleSave" :loading="saving">保存</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { hrApi } from '@/api/hr'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Plus, Refresh, Edit, SwitchButton } from '@element-plus/icons-vue'
import { usePaginatedFetching } from '@/composables/useDataFetching'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { loadDepartmentOptions } from '@/utils/optionLoaders'
import { useAuthStore } from '@/stores/auth'

const authStore = useAuthStore()
const SALARY_FIELDS = [
  'baseSalary',
  'splitBaseSalary',
  'positionAllowance',
  'housingAllowance',
  'mealAllowance',
  'overtimeRate',
]
const canEditSalary = computed(() =>
  ['hr:salary:view', 'hr:salary', 'finance:salary:approve'].some((code) =>
    authStore.hasPermission(code)
  )
)
let disposed = false
onBeforeUnmount(() => { disposed = true })

const { data: tableData, loading, pagination, fetchData: fetchEmployeePage, handleSizeChange } = usePaginatedFetching(
  query => hrApi.getEmployees(query), { errorMessage: '获取员工列表失败' }
)
const departmentList = ref([])
const syncing = ref(false)
const saving = ref(false)
const dialogVisible = ref(false)
const isEdit = ref(false)
const formRef = ref(null)

const defaultForm = {
  name: '', employeeNo: '', departmentId: null, insuranceType: '有社有公', employmentStatus: 'active',
  baseSalary: 3070, splitBaseSalary: 1215,
  positionAllowance: 150, housingAllowance: 78.57, mealAllowance: 102.14, overtimeRate: 20
}
const formData = ref({ ...defaultForm })

const formRules = {
  name: [{ required: true, message: '请输入姓名', trigger: 'blur' }],
  employeeNo: [{ required: true, message: '请输入工号', trigger: 'blur' }]
}

const fetchEmployees = () => { tableData.value = []; return fetchEmployeePage() }

const handleAdd = () => {
  if (saving.value || syncing.value || !authStore.hasPermission('hr:employees:create')) return
  isEdit.value = false
  formData.value = { ...defaultForm }
  dialogVisible.value = true
}

const handleEdit = (row) => {
  if (saving.value || syncing.value || !row?.id || !authStore.hasPermission('hr:employees:update')) return
  isEdit.value = true
  formData.value = {
    id: row.id,
    name: row.name,
    employeeNo: row.employeeNo,
    departmentId: row.departmentId || null,
    insuranceType: row.insuranceType || '有社有公',
    employmentStatus: row.employmentStatus || 'active',
    baseSalary: Number(row.baseSalary) || 0,
    splitBaseSalary: Number(row.splitBaseSalary) || 0,
    positionAllowance: Number(row.positionAllowance) || 0,
    housingAllowance: Number(row.housingAllowance) || 0,
    mealAllowance: Number(row.mealAllowance) || 0,
    overtimeRate: Number(row.overtimeRate) || 0
  }
  dialogVisible.value = true
}

const handleSave = async () => {
  if (saving.value || syncing.value || !dialogVisible.value || !formRef.value ||
    !authStore.hasPermission(isEdit.value ? 'hr:employees:update' : 'hr:employees:create')) return
  saving.value = true
  try {
    if (!(await formRef.value.validate().catch(() => false))) return
    if (disposed || !dialogVisible.value || !authStore.hasPermission(isEdit.value ? 'hr:employees:update' : 'hr:employees:create')) return
    const payload = { ...formData.value }
    if (!canEditSalary.value) {
      for (const field of SALARY_FIELDS) delete payload[field]
    }
    if (isEdit.value) {
      await hrApi.updateEmployee(payload.id, payload)
      ElMessage.success('更新成功')
    } else {
      await hrApi.createEmployee(payload)
      ElMessage.success('添加成功')
    }
    dialogVisible.value = false
    fetchEmployees()
  } catch(e) {
    if (e !== 'cancel') ElMessage.error(getApiErrorMessage(e, '操作失败'))
  } finally {
    saving.value = false
  }
}

const handleDelete = async (row) => {
  if (saving.value || syncing.value || !row?.id || row.employmentStatus !== 'active' || !authStore.hasPermission('hr:employees:delete')) return
  saving.value = true
  try {
    await ElMessageBox.confirm(`确定将 ${row.name} 设为离职吗？`, '确认', { type: 'warning' })
    if (disposed || !authStore.hasPermission('hr:employees:delete')) return
    await hrApi.deleteEmployee(row.id)
    ElMessage.success('已设为离职')
    fetchEmployees()
  } catch(e) { if (e !== 'cancel' && e !== 'close') ElMessage.error(getApiErrorMessage(e, '操作失败')) }
  finally { saving.value = false }
}

const handleSyncDingtalk = async () => {
  if (syncing.value || saving.value || !authStore.hasPermission('hr:employees:create')) return
  syncing.value = true
  try {
    await ElMessageBox.confirm('从钉钉全量拉取通讯录成员，自动插入未建档人员。确认执行？', '确认同步', { type: 'warning' })
    if (disposed || !authStore.hasPermission('hr:employees:create')) return
    const res = await hrApi.syncDingtalk()
    ElMessage.success(res._message || res.data?.message || '同步完毕')
    fetchEmployees()
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') ElMessage.error(getApiErrorMessage(error, '同步失败'))
  } finally {
    syncing.value = false
  }
}

onMounted(() => {
  fetchEmployees()
  // 加载部门列表
  loadDepartmentOptions().then(list => {
    departmentList.value = list
  }).catch((error) => {
    console.error('加载部门列表失败:', error)
  })
})
const batchActions = [
  { key: 'leave', label: '设为离职', type: 'danger', permission: 'hr:employees:delete', canRun: row => row.employmentStatus === 'active', execute: row => hrApi.deleteEmployee(row.id) }
]
</script>
