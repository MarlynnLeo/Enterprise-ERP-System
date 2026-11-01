<template>
  <div class="create-page">
    <NavBar title="月度考勤调整" left-arrow @click-left="router.back()" />

    <div class="content">
      <CellGroup inset title="调整对象">
        <Cell title="员工" is-link :value="selectedEmployeeName" @click="!submitting && (showEmployeePicker = true)" />
        <Field v-model="form.date" :disabled="submitting" label="所属日期" type="date" />
      </CellGroup>

      <CellGroup inset :title="`${getPeriodFromDate(form.date)} 月度汇总（会更新整月记录）`">
        <Cell v-if="recordLoading" title="正在读取现有考勤..." />
        <Cell v-if="recordError" title="读取失败，点击重试" is-link @click="loadExisting" />
        <Field v-model="form.daysInMonth" :disabled="!recordReady || submitting" label="计薪天数" type="number" placeholder="21.75" />
        <Field v-model="form.leaveDays" :disabled="!recordReady || submitting" label="请假天数" type="number" placeholder="0" />
        <Field v-model="form.vacationDays" :disabled="!recordReady || submitting" label="休假天数" type="number" placeholder="0" />
        <Field v-model="form.overtimeHours" :disabled="!recordReady || submitting" label="加班小时" type="number" placeholder="0" />
        <Cell title="全勤">
          <template #value>
            <Switch v-model="form.fullAttendance" :disabled="!recordReady || submitting" size="20" />
          </template>
        </Cell>
        <Field v-model="form.remark" :disabled="!recordReady || submitting" label="说明" type="textarea" rows="3" autosize placeholder="请输入调整原因" />
      </CellGroup>

      <div class="submit-area">
        <Button type="primary" block round :disabled="!recordReady || completed" :loading="submitting" @click="handleSubmit">保存月度调整</Button>
      </div>
    </div>

    <Popup v-model:show="showEmployeePicker" round position="bottom" :style="{ height: '70%' }">
      <div class="picker-panel">
        <Search v-model="keyword" placeholder="搜索员工" @search="fetchEmployees" />
        <div class="picker-list">
          <Cell
            v-for="item in employees"
            :key="item.id"
            :title="item.name"
            :label="`${item.employeeNo || ''} ${item.departmentName || ''}`"
            clickable
            @click="pickEmployee(item)"
          />
           <Empty v-if="employees.length === 0 && !employeeLoading" description="暂无员工" />
           <Button v-if="!employeeFinished || employeeError" block :loading="employeeLoading" @click="loadMoreEmployees">{{ employeeError ? '重试加载' : '加载更多员工' }}</Button>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
import { getBusinessDate } from '@/utils/format'

  import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { Button, Cell, CellGroup, Empty, Field, NavBar, Popup, Search, Switch, showToast } from 'vant'
  import { hrApi } from '@/api'
  import { buildAttendanceRecord, findEmployeeAttendance, getPeriodFromDate } from '@/utils/hrAttendance'
  import { usePagination } from '@/composables/usePagination'
  import { useHrSubmission } from './useHrSubmission'

  const router = useRouter()
  const showEmployeePicker = ref(false)
  const keyword = ref('')
  const selectedEmployee = ref(null)
  const { list: employees, loading: employeeLoading, finished: employeeFinished, error: employeeError,
    onLoad: loadMoreEmployees, onRefresh: refreshEmployees } = usePagination(params => hrApi.getEmployees(params), { immediate: false })
  const recordLoading = ref(false)
  const recordReady = ref(false)
  const recordError = ref(false)
  let recordRequest = 0
  let disposed = false
  onBeforeUnmount(() => { disposed = true; recordRequest++ })

  const form = reactive({
    date: getBusinessDate(),
    daysInMonth: 21.75,
    leaveDays: 0,
    vacationDays: 0,
    overtimeHours: 0,
    fullAttendance: false,
    remark: ''
  })
  const { submitting, completed, submit, markSaved } = useHrSubmission(() => ({ ...form, employeeId: selectedEmployee.value?.id }))

  const selectedEmployeeName = computed(() => selectedEmployee.value?.name || '请选择员工')

  const fetchEmployees = () => refreshEmployees({ keyword: keyword.value.trim() || undefined })

  const pickEmployee = (item) => {
    if (submitting.value) return
    selectedEmployee.value = item
    showEmployeePicker.value = false
  }

  const loadExisting = async () => {
    const request = ++recordRequest
    recordReady.value = false
    recordError.value = false
    recordLoading.value = false
    if (!selectedEmployee.value || !/^\d{4}-\d{2}-\d{2}$/.test(form.date)) return
    recordLoading.value = true
    try {
      const existing = await findEmployeeAttendance(hrApi, selectedEmployee.value.id, getPeriodFromDate(form.date))
      if (disposed || request !== recordRequest) return
      const record = buildAttendanceRecord(selectedEmployee.value.id, existing)
      Object.assign(form, { daysInMonth: record.daysInMonth, leaveDays: record.leaveDays, vacationDays: record.vacationDays,
        overtimeHours: record.overtimeHours, fullAttendance: record.fullAttendance, remark: record.remark })
      recordReady.value = true
      markSaved()
    } catch (error) {
      if (disposed || request !== recordRequest) return
      recordError.value = true
      showToast(error?.message || '读取原考勤失败，请重试')
    } finally { if (request === recordRequest) recordLoading.value = false }
  }
  watch(() => [selectedEmployee.value?.id, getPeriodFromDate(form.date)], loadExisting)

  const handleSubmit = async () => {
    if (submitting.value || completed.value || !recordReady.value) return
    if (!selectedEmployee.value) return showToast('请选择员工')
    if (!form.date) return showToast('请选择所属日期')
    if (!form.remark.trim()) return showToast('请填写调整原因')
    await submit(snapshot => {
      const record = buildAttendanceRecord(snapshot.employeeId, null, snapshot)
      if (!Number.isFinite(record.daysInMonth) || record.daysInMonth <= 0 || record.daysInMonth > 31 ||
        ![record.leaveDays, record.vacationDays, record.overtimeHours].every(value => Number.isFinite(value) && value >= 0)) throw new Error('请填写有效的非负考勤数值，计薪天数须大于0且不超过31')
      return hrApi.saveAttendanceRecords({ period: getPeriodFromDate(snapshot.date), records: [record] })
    }, '月度考勤已保存')
  }

  onMounted(fetchEmployees)
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background: var(--bg-primary);
  }

  .content {
    padding: 12px 0 24px;
  }

  .submit-area {
    padding: 20px 16px;
  }

  .picker-panel {
    height: 100%;
    display: flex;
    flex-direction: column;
  }

  .picker-list {
    flex: 1;
    overflow-y: auto;
  }
</style>
