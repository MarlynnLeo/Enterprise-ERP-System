<template>
  <div class="module-page attendance-container">
    <PageHeader title="考勤月表" subtitle="考勤导入、钉钉同步与月度汇总">
      <template #actions>
        <el-button v-permission="'hr:attendance:update'" @click="rulesDialogVisible = true">
          <el-icon><Setting /></el-icon> 规则设置
        </el-button>
        <el-upload
          :auto-upload="false" :show-file-list="false" :disabled="syncing || importing" accept=".xlsx,.xls"
          :on-change="handleFileSelected">
          <el-button type="warning" :disabled="syncing" :loading="importing" v-permission="'hr:attendance:update'"><el-icon><Upload /></el-icon> 导入Excel</el-button>
        </el-upload>
        <el-button type="success" :loading="syncing" :disabled="importing" v-permission="'hr:attendance:update'" @click="handleSyncDingtalk">
          <el-icon><Refresh /></el-icon> 钉钉拉取
        </el-button>
      </template>
    </PageHeader>

    <FinanceQueryCard :model="searchForm" :loading="loading" @search="handleSearch" @reset="handleReset">
      <template #basic>
        <el-form-item label="考勤月份">
          <el-date-picker
            v-model="searchForm.period"
            type="month"
            value-format="YYYY-MM"
            placeholder="选择考勤月份"
            :clearable="false"
          />
        </el-form-item>
      </template>
    </FinanceQueryCard>

    <el-card class="data-card" shadow="never">
      <template #header>
        <div class="card-header">
          <span>{{ period }} 月考勤明细</span>
        </div>
      </template>

      <el-table :data="tableData" border v-loading="loading" height="calc(100vh - 250px)" class="w-full journal-table" size="small">
        <el-table-column type="selection" width="45" fixed="left" />
        <el-table-column prop="departmentName" label="部门" width="80" fixed />
        <el-table-column prop="name" label="姓名" width="70" fixed />
        <el-table-column label="出勤天数">
          <el-table-column prop="fullWorkDays" label="全勤天数" width="75" />
          <el-table-column prop="actualWorkDays" label="在勤天数" width="75" />
          <el-table-column prop="absentFromPosition" label="不在职天" width="75" />
        </el-table-column>
        <el-table-column label="请假">
          <el-table-column prop="personalLeaveDays" label="事假天数" width="75" />
          <el-table-column prop="sickLeaveDays" label="病假天数" width="75" />
          <el-table-column prop="totalLeaveDays" label="天数合计" width="75" class-name="subtotal-col" />
        </el-table-column>
        <el-table-column prop="publicHolidayDays" label="公休天数" width="75" />
        <el-table-column label="违规">
          <el-table-column prop="lateCount" label="迟到次数" width="75" />
          <el-table-column prop="missingPunchCount" label="缺卡次数" width="75" />
          <el-table-column prop="totalViolationCount" label="次数合计" width="75" class-name="subtotal-col" />
        </el-table-column>
        <el-table-column label="加班">
          <el-table-column prop="seriousLateOvertime" label="严重迟到/上加班" width="100" />
          <el-table-column prop="normalOvertime" label="正常晚" width="70" />
          <el-table-column prop="saturdayOvertime" label="周六" width="60" />
          <el-table-column prop="weekendOvertime" label="周末" width="60" />
        </el-table-column>
        <el-table-column prop="fullAttendance" label="全勤" width="60">
          <template #default="{ row }">
            <el-tag :type="row.fullAttendance ? 'success' : 'info'" size="small">
              {{ row.fullAttendance ? '是' : '否' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column prop="remark" label="备注" min-width="120" show-overflow-tooltip />
      </el-table>
      <div class="pagination-container">
        <el-pagination v-model:current-page="pagination.current" v-model:page-size="pagination.pageSize" :total="pagination.total"
          :page-sizes="PAGE_SIZE_OPTIONS" layout="total, sizes, prev, pager, next, jumper" @current-change="fetchAttendance" @size-change="handleSizeChange" />
      </div>
    </el-card>

    <!-- 考勤规则配置弹窗 -->
    <AppDialog
      v-model="rulesDialogVisible"
      title="考勤规则配置"
      mode="form"
      :loading="rulesLoading"
      width="750px"
      :close-on-click-modal="false"
      :close-on-press-escape="!rulesSaving"
      :show-close="!rulesSaving"
      :before-close="done => { if (!rulesSaving) done() }"
    >
      <div :aria-busy="rulesLoading">
        <div v-for="(group, groupName) in groupedRules" :key="groupName" class="mb-20">
          <el-divider content-position="left">{{ groupName }}</el-divider>
          <div v-for="rule in group" :key="rule.id" class="rule-item">
            <div class="rule-header">
              <span class="rule-name">{{ rule.ruleName }}</span>
            </div>
            <div class="rule-body">
              <div class="rule-values">
                <template v-for="(val, key) in parseRuleValue(rule.ruleValue)" :key="key">
                  <div v-if="key !== 'desc'" class="rule-field">
                    <label>{{ fieldLabel(key) }}：</label>
                    <el-input-number
                      v-if="typeof val === 'number'"
                      :model-value="val"
                      @change="v => editRuleField(rule, key, v)"
                      :disabled="rulesSaving"
                      :controls="false" size="small" class="form-control-100" />
                    <el-switch
                      v-else-if="typeof val === 'boolean'"
                      :model-value="val"
                      @change="v => editRuleField(rule, key, v)"
                      :disabled="rulesSaving"
                      size="small" />
                    <el-input
                      v-else :model-value="val"
                      @change="v => editRuleField(rule, key, v)"
                      :disabled="rulesSaving"
                      size="small" class="form-control-md" />
                  </div>
                </template>
              </div>
              <div class="rule-desc">
                <el-input
                  v-model="rule.description" size="small" placeholder="规则说明"
                  :disabled="rulesSaving"
                  class="w-full" />
              </div>
            </div>
          </div>
        </div>
      </div>
      <template #footer>
        <el-button :disabled="rulesSaving" @click="rulesDialogVisible = false">关闭</el-button>
        <el-button type="primary" :disabled="rulesLoading || rulesList.length === 0" :loading="rulesSaving" v-permission="'hr:attendance:update'" @click="saveAllRules">保存所有规则</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, reactive, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { hrApi } from '@/api/hr'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Refresh, Upload, Setting } from '@element-plus/icons-vue'
import dayjs from 'dayjs'
import { parseListData } from '@/utils/responseParser'
import { usePaginatedFetching } from '@/composables/useDataFetching'
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'

const period = ref(dayjs().format('YYYY-MM'))
const searchForm = reactive({ period: period.value })
const { data: tableData, loading, pagination, fetchData: fetchAttendancePage, handleSizeChange } = usePaginatedFetching(
  query => hrApi.getAttendance(period.value, query), { errorMessage: '获取考勤失败' }
)
const syncing = ref(false)
const importing = ref(false)

// 规则相关
const rulesDialogVisible = ref(false)
const rulesLoading = ref(false)
const rulesSaving = ref(false)
const rulesList = ref([])
const authStore = useAuthStore()
let rulesVersion = 0
onBeforeUnmount(() => { rulesVersion += 1 })

const fetchAttendance = async () => {
  if (!period.value) return
  tableData.value = []
  return fetchAttendancePage()
}

const handleSearch = () => {
  if (!searchForm.period) return
  period.value = searchForm.period
  pagination.current = 1
  return fetchAttendance()
}

const handleReset = () => {
  searchForm.period = dayjs().format('YYYY-MM')
  return handleSearch()
}

// Excel 导入
const handleFileSelected = async (uploadFile) => {
  if (importing.value || syncing.value) return
  if (!period.value) return ElMessage.warning('请先选择月份')
  const selectedPeriod = period.value
  importing.value = true
  try {
    await ElMessageBox.confirm(
      `即将导入 ${uploadFile.name} 到 ${selectedPeriod} 月考勤表，已有数据将被覆盖。确认？`,
      'Excel 导入', { type: 'warning' }
    )
    const formData = new FormData()
    formData.append('file', uploadFile.raw)
    formData.append('period', selectedPeriod)
    const res = await hrApi.importAttendanceExcel(formData)
    ElMessage.success(res._message || res.data?.message || res.message || '导入成功')
    fetchAttendance()
  } catch (error) {
    if (!['cancel', 'close'].includes(error)) ElMessage.error(getApiErrorMessage(error, '导入失败'))
  } finally {
    importing.value = false
  }
}

// 钉钉同步
const handleSyncDingtalk = async () => {
  if (syncing.value || importing.value) return
  if (!period.value) return ElMessage.warning('请先选择月份')
  const selectedPeriod = period.value
  syncing.value = true
  try {
    await ElMessageBox.confirm(
      `即将从钉钉拉取 ${selectedPeriod} 月全员打卡记录，确认执行？`,
      '钉钉考勤同步', { type: 'warning' }
    )
    const res = await hrApi.syncAttendanceDingtalk(selectedPeriod)
    ElMessage.success(res._message || res.data?.message || res.message || '考勤同步完成')
    fetchAttendance()
  } catch (error) {
    if (!['cancel', 'close'].includes(error)) ElMessage.error(getApiErrorMessage(error, '考勤同步失败'))
  } finally {
    syncing.value = false
  }
}

// --- 规则管理 ---
const fetchRules = async () => {
  const version = ++rulesVersion
  rulesLoading.value = true
  try {
    const res = await hrApi.getAttendanceRules()
    if (version !== rulesVersion || !rulesDialogVisible.value) return
    rulesList.value = parseListData(res).map(r => ({
      ...r,
      _editValue: typeof r.ruleValue === 'string' ? JSON.parse(r.ruleValue) : r.ruleValue
    }))
  } catch {
    if (version !== rulesVersion || !rulesDialogVisible.value) return
    ElMessage.error('获取规则失败')
  } finally {
    if (version === rulesVersion) rulesLoading.value = false
  }
}

const groupedRules = computed(() => {
  const groups = {}
  for (const r of rulesList.value) {
    const g = r.ruleGroup || '通用'
    if (!groups[g]) groups[g] = []
    groups[g].push(r)
  }
  return groups
})

const parseRuleValue = (val) => {
  if (typeof val === 'object') return val
  try { return JSON.parse(val) } catch { return {} }
}

const fieldLabel = (key) => {
  const map = {
    days: '天数', fine: '罚款(元)', amount: '金额(元)',
    min_minutes: '最短(分钟)', max_minutes: '最长(分钟)',
    count: '次数', cancel: '取消满勤', unit: '单位', treatment: '处理方式'
  }
  return map[key] || key
}

const editRuleField = (rule, key, val) => {
  if (rulesSaving.value) return
  if (!rule._editValue) rule._editValue = parseRuleValue(rule.ruleValue)
  rule._editValue[key] = val
  rule.ruleValue = JSON.stringify(rule._editValue)
}

const saveAllRules = async () => {
  if (rulesSaving.value || rulesLoading.value || !rulesDialogVisible.value || !rulesList.value.length || !authStore.hasPermission('hr:attendance:update')) return
  rulesSaving.value = true
  try {
    const rules = rulesList.value.map(rule => ({ id: rule.id, ruleValue: JSON.stringify(rule._editValue), description: rule.description }))
    await hrApi.updateAttendanceRules(rules)
    ElMessage.success('所有规则保存成功')
    rulesDialogVisible.value = false
  } catch (error) {
    ElMessage.error(getApiErrorMessage(error, '保存规则失败'))
  } finally {
    rulesSaving.value = false
  }
}

// 弹窗打开时加载规则
watch(rulesDialogVisible, (v) => { if (v) fetchRules(); else { rulesVersion += 1; rulesLoading.value = false } })

onMounted(() => {
  fetchAttendance()
})
</script>

<style scoped>
.attendance-container .card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.attendance-container .header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}
.subtotal-col {
  background-color: var(--ds-yellow-bg) !important;
  font-weight: bold;
}

.rule-item {
  background: var(--color-bg-section);
  border-radius: 8px;
  padding: 12px 16px;
  margin-bottom: 10px;
  border: 1px solid var(--color-border-lighter);
}
.rule-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}
.rule-name {
  font-weight: 600;
  font-size: 14px;
  color: var(--color-text-primary);
}
.rule-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rule-values {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  align-items: center;
}
.rule-field {
  display: flex;
  align-items: center;
  gap: 4px;
}
.rule-field label {
  font-size: 13px;
  color: var(--color-text-regular);
  white-space: nowrap;
}
.rule-desc {
  margin-top: 4px;
}
</style>
