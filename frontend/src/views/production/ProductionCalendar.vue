<!--
/**
 * ProductionCalendar.vue
 * @description 生产日历管理 - 班次配置 + 月历视图
 * @date 2026-06-06
 * @version 2.0.0
 */
-->
<template>
  <div class="module-page production-calendar-container">
    <PageHeader title="生产日历设置" subtitle="维护班次、休息日和临时加班安排，支撑生产排程计算">
      <template #actions>
        <el-button :icon="Refresh" circle @click="refreshAll" :loading="loading" :disabled="saving" aria-label="刷新" />
      </template>
    </PageHeader>

    <el-card class="data-card journal-card">
      <template #header>
        <div class="card-header">
          <span><el-icon><Setting /></el-icon> 默认班次配置</span>
          <el-tag size="small" type="info">排程计算使用默认班次</el-tag>
        </div>
      </template>

      <BusinessTable title="生产日历设置" :loading="loading" :data="calendars" v-loading="loading" border stripe size="small">
        <el-table-column prop="name" label="班次名称" width="120" />
        <el-table-column label="上班" width="90">
          <template #default="{ row }">{{ fmtTime(row.workStart) || '-' }}</template>
        </el-table-column>
        <el-table-column label="下班" width="90">
          <template #default="{ row }">{{ fmtTime(row.workEnd) || '-' }}</template>
        </el-table-column>
        <el-table-column label="午休" width="140">
          <template #default="{ row }">
            {{ row.breakStart ? `${fmtTime(row.breakStart)} ~ ${fmtTime(row.breakEnd)}` : '-' }}
          </template>
        </el-table-column>
        <el-table-column label="晚餐" width="140">
          <template #default="{ row }">
            {{ row.dinnerStart ? `${fmtTime(row.dinnerStart)} ~ ${fmtTime(row.dinnerEnd)}` : '-' }}
          </template>
        </el-table-column>
        <el-table-column label="工时" width="90">
          <template #default="{ row }">
            <el-tag size="small" type="info">{{ calcWorkHours(row) }}h</el-tag>
          </template>
        </el-table-column>
        <el-table-column label="周末" width="90">
          <template #default="{ row }">
            <el-tag :type="row.excludeWeekends ? 'warning' : 'success'" size="small">
              {{ row.excludeWeekends ? '排除' : '不排除' }}
            </el-tag>
          </template>
        </el-table-column>
        <el-table-column label="默认" width="70">
          <template #default="{ row }">
            <el-tag v-if="row.isDefault" type="success" size="small" effect="dark">是</el-tag>
          </template>
        </el-table-column>
        <template v-if="canUpdateCalendar" #actions="{ row }">
            <div class="table-actions">
              <el-button size="small" :disabled="saving" @click="openEdit(row)">
                <el-icon><Edit /></el-icon> 编辑
              </el-button>
              <el-button
                size="small"
                type="success"
                :disabled="!!row.isDefault || saving"
                @click="handleSetDefault(row)"
              >
                <el-icon><Star /></el-icon> 设为默认
              </el-button>
            </div>
          </template>
      </BusinessTable>
    </el-card>

    <el-card class="data-card calendar-section">
      <template #header>
        <div class="card-header">
          <span><el-icon><Calendar /></el-icon> 月度日历</span>
          <div class="month-nav">
            <el-button :icon="ArrowLeft" size="small" aria-label="上个月" @click="prevMonth" />
            <span class="month-label">{{ currentYear }}年{{ currentMonth }}月</span>
            <el-button :icon="ArrowRight" size="small" aria-label="下个月" @click="nextMonth" />
            <el-button size="small" @click="goToday" class="ml-sm">今天</el-button>
          </div>
        </div>
      </template>

      <div v-loading="calendarLoading">
        <div class="calendar-grid">
          <div class="calendar-weekday" v-for="w in weekdays" :key="w">{{ w }}</div>

          <div
            v-for="cell in calendarCells"
            :key="cell.dateStr"
            class="calendar-cell"
            :role="cell.isCurrentMonth && canUpdateCalendar ? 'button' : undefined"
            :tabindex="cell.isCurrentMonth && canUpdateCalendar ? 0 : undefined"
            :aria-label="`${cell.dateStr} ${cell.isWorkday ? '工作日' : '休息日'}${cell.label ? ` ${cell.label}` : ''}`"
            :aria-disabled="saving || calendarLoading"
            :class="{
              'is-other-month': !cell.isCurrentMonth,
              'is-today': cell.isToday,
              'is-workday': cell.isWorkday,
              'is-rest': !cell.isWorkday,
              'is-override': cell.hasOverride,
            }"
            @click="cell.isCurrentMonth && canUpdateCalendar && openDayEdit(cell)"
            @keydown.enter.self.prevent="cell.isCurrentMonth && canUpdateCalendar && openDayEdit(cell)"
            @keydown.space.self.prevent="cell.isCurrentMonth && canUpdateCalendar && openDayEdit(cell)"
          >
            <div class="calendar-cell__day">{{ cell.day }}</div>
            <div class="calendar-cell__info" v-if="cell.isCurrentMonth">
              <template v-if="cell.hasOverride">
                <span v-if="cell.isWorkday" class="cell-badge work">
                  {{ cell.label || '加班' }}
                </span>
                <span v-else class="cell-badge rest">
                  {{ cell.label || '休息' }}
                </span>
              </template>
              <template v-else>
                <span v-if="cell.isWorkday" class="cell-badge default-work">工作日</span>
                <span v-else class="cell-badge default-rest">休息日</span>
              </template>
            </div>
            <div class="calendar-cell__time" v-if="cell.isCurrentMonth && cell.isWorkday && cell.hasOverride">
              {{ fmtTime(cell.work_start) }}-{{ fmtTime(cell.work_end) }}
            </div>
          </div>
        </div>

        <div class="calendar-legend">
          <span class="legend-item"><span class="legend-dot default-work"></span>默认工作日</span>
          <span class="legend-item"><span class="legend-dot default-rest"></span>默认休息日</span>
          <span class="legend-item"><span class="legend-dot override-work"></span>加班或覆盖工作日</span>
          <span class="legend-item"><span class="legend-dot override-rest"></span>放假或覆盖休息日</span>
        </div>
      </div>
    </el-card>

    <AppDialog
      v-model="editVisible"
      :title="`编辑班次 - ${editForm.name || ''}`"
      mode="form"
      width="520px"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      :close-on-click-modal="false"
    >
      <el-form ref="editFormRef" :model="editForm" :rules="formRules" :disabled="saving" label-width="100px">
        <el-form-item label="班次名称" prop="name">
          <el-input v-model="editForm.name" placeholder="如：白班、夜班" />
        </el-form-item>
        <el-divider content-position="left">工作时间</el-divider>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="上班时间" prop="work_start">
              <el-time-picker v-model="editForm.work_start" format="HH:mm" value-format="HH:mm" class="w-full" />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="下班时间" prop="work_end">
              <el-time-picker v-model="editForm.work_end" format="HH:mm" value-format="HH:mm" class="w-full" />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="left">午休时间（可选）</el-divider>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="午休开始">
              <el-time-picker v-model="editForm.break_start" format="HH:mm" value-format="HH:mm" class="w-full" clearable />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="午休结束">
              <el-time-picker v-model="editForm.break_end" format="HH:mm" value-format="HH:mm" class="w-full" clearable />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="left">晚餐休息（可选）</el-divider>
        <el-row :gutter="16">
          <el-col :span="12">
            <el-form-item label="晚餐开始">
              <el-time-picker v-model="editForm.dinner_start" format="HH:mm" value-format="HH:mm" class="w-full" clearable />
            </el-form-item>
          </el-col>
          <el-col :span="12">
            <el-form-item label="晚餐结束">
              <el-time-picker v-model="editForm.dinner_end" format="HH:mm" value-format="HH:mm" class="w-full" clearable />
            </el-form-item>
          </el-col>
        </el-row>
        <el-divider content-position="left">其他设置</el-divider>
        <el-form-item label="排除周末">
          <el-switch v-model="editForm.exclude_weekends" active-text="排除" inactive-text="不排除" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button :disabled="saving" @click="editVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSave">保存</el-button>
      </template>
        </AppDialog>

    <AppDialog
      v-model="dayEditVisible"
      :title="dayEditTitle"
      mode="form"
      width="480px"
      :show-close="!saving"
      :close-on-press-escape="!saving"
      :close-on-click-modal="false"
    >
      <el-form :model="dayEditForm" :disabled="saving" label-width="100px">
        <el-form-item label="日期">
          <el-tag>{{ dayEditForm.calendar_date }}</el-tag>
          <el-tag type="info" class="ml-sm">{{ dayEditForm.weekdayText }}</el-tag>
        </el-form-item>

        <el-form-item label="工作状态">
          <el-radio-group v-model="dayEditForm.is_workday">
            <el-radio-button :value="true">工作日</el-radio-button>
            <el-radio-button :value="false">休息日</el-radio-button>
          </el-radio-group>
        </el-form-item>

        <template v-if="dayEditForm.is_workday">
          <el-divider content-position="left">自定义时间（留空使用默认班次）</el-divider>
          <el-row :gutter="16">
            <el-col :span="12">
              <el-form-item label="上班时间">
                <el-time-picker v-model="dayEditForm.work_start" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.work_start" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="下班时间">
                <el-time-picker v-model="dayEditForm.work_end" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.work_end" />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row :gutter="16">
            <el-col :span="12">
              <el-form-item label="午休开始">
                <el-time-picker v-model="dayEditForm.break_start" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.break_start" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="午休结束">
                <el-time-picker v-model="dayEditForm.break_end" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.break_end" />
              </el-form-item>
            </el-col>
          </el-row>
          <el-row :gutter="16">
            <el-col :span="12">
              <el-form-item label="晚餐开始">
                <el-time-picker v-model="dayEditForm.dinner_start" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.dinner_start" />
              </el-form-item>
            </el-col>
            <el-col :span="12">
              <el-form-item label="晚餐结束">
                <el-time-picker v-model="dayEditForm.dinner_end" format="HH:mm" value-format="HH:mm" class="w-full" clearable :placeholder="defaultCalendarText.dinner_end" />
              </el-form-item>
            </el-col>
          </el-row>
        </template>

        <el-form-item label="备注">
          <el-input v-model="dayEditForm.label" placeholder="如：端午节、周六加班" maxlength="50" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button v-if="dayEditForm.hasOverride" type="danger" @click="handleResetDay" :loading="saving">恢复默认</el-button>
        <div class="flex-1"></div>
        <el-button :disabled="saving" @click="dayEditVisible = false">取消</el-button>
        <el-button type="primary" :loading="saving" @click="handleSaveDay">保存</el-button>
      </template>
        </AppDialog>
  </div>
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, computed, watch } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Refresh, Setting, Calendar, ArrowLeft, ArrowRight, Edit, Star } from '@element-plus/icons-vue'
import { productionApi } from '@/api/production'
import { parseListData } from '@/utils/responseParser'
import { useAuthStore } from '@/stores/auth'
import dayjs from 'dayjs'

const authStore = useAuthStore()
const loading = ref(false)
const saving = ref(false)
const calendarLoading = ref(false)
const calendars = ref([])
let editSession = 0
let overrideRequest = 0

const editVisible = ref(false)
watch(editVisible, () => { editSession++ }, { flush: 'sync' })
const editFormRef = ref(null)
const editForm = ref({
  id: null,
  name: '',
  work_start: '',
  work_end: '',
  break_start: '',
  break_end: '',
  dinner_start: '',
  dinner_end: '',
  exclude_weekends: false,
})
const formRules = {
  name: [{ required: true, message: '请输入班次名称', trigger: 'blur' }],
  work_start: [{ required: true, message: '请选择上班时间', trigger: 'change' }],
  work_end: [{ required: true, message: '请选择下班时间', trigger: 'change' }],
}

const currentYear = ref(dayjs().year())
const currentMonth = ref(dayjs().month() + 1)
const overrides = ref(new Map())
const weekdays = ['一', '二', '三', '四', '五', '六', '日']

const dayEditVisible = ref(false)
const dayEditForm = ref({
  calendar_date: '',
  weekdayText: '',
  is_workday: true,
  work_start: '',
  work_end: '',
  break_start: '',
  break_end: '',
  dinner_start: '',
  dinner_end: '',
  label: '',
  hasOverride: false,
})

const defaultCalendar = computed(() => calendars.value.find(c => c.isDefault) || calendars.value[0] || {})
const canUpdateCalendar = computed(() =>
  authStore.hasPermission('production:calendar:update') ||
  authStore.hasPermission('production:tasks:update')
)

const defaultCalendarText = computed(() => ({
  work_start: fmtTime(defaultCalendar.value.workStart) || '08:00',
  work_end: fmtTime(defaultCalendar.value.workEnd) || '20:00',
  break_start: fmtTime(defaultCalendar.value.breakStart),
  break_end: fmtTime(defaultCalendar.value.breakEnd),
  dinner_start: fmtTime(defaultCalendar.value.dinnerStart),
  dinner_end: fmtTime(defaultCalendar.value.dinnerEnd),
}))

const dayEditTitle = computed(() =>
  `编辑 ${dayEditForm.value.calendar_date}（${dayEditForm.value.weekdayText}）`
)

const calendarCells = computed(() => {
  const cells = []
  const firstDay = dayjs(`${currentYear.value}-${String(currentMonth.value).padStart(2, '0')}-01`)
  const daysInMonth = firstDay.daysInMonth()

  let startDow = firstDay.day() - 1
  if (startDow < 0) startDow = 6

  const prevMonthDate = firstDay.subtract(1, 'month')
  const prevDays = prevMonthDate.daysInMonth()
  for (let i = startDow - 1; i >= 0; i--) {
    const d = prevDays - i
    const dateStr = prevMonthDate.date(d).format('YYYY-MM-DD')
    cells.push({ day: d, dateStr, isCurrentMonth: false, isWorkday: true, isToday: false, hasOverride: false })
  }

  const today = dayjs().format('YYYY-MM-DD')
  const cal = defaultCalendar.value
  for (let d = 1; d <= daysInMonth; d++) {
    const dateDayjs = firstDay.date(d)
    const dateStr = dateDayjs.format('YYYY-MM-DD')
    const dow = dateDayjs.day()

    const override = overrides.value.get(dateStr)
    let isWorkday
    let hasOverride = false
    let label = ''
    let work_start = null
    let work_end = null

    if (override) {
      hasOverride = true
      isWorkday = override.isWorkday === true || Number(override.isWorkday) === 1
      label = override.label || ''
      work_start = override.workStart
      work_end = override.workEnd
    } else {
      isWorkday = !(cal.excludeWeekends && (dow === 0 || dow === 6))
    }

    cells.push({
      day: d,
      dateStr,
      isCurrentMonth: true,
      isToday: dateStr === today,
      isWorkday,
      hasOverride,
      label,
      work_start: work_start || cal.workStart,
      work_end: work_end || cal.workEnd,
    })
  }

  const nextMonthDate = firstDay.add(1, 'month')
  const remaining = 42 - cells.length
  for (let d = 1; d <= remaining; d++) {
    const dateStr = nextMonthDate.date(d).format('YYYY-MM-DD')
    cells.push({ day: d, dateStr, isCurrentMonth: false, isWorkday: true, isToday: false, hasOverride: false })
  }

  return cells
})

function fmtTime(t) {
  return t ? String(t).substring(0, 5) : ''
}

function calcWorkHours(row) {
  if (!row.workStart || !row.workEnd) return '0.0'
  const toMin = (s) => {
    const p = String(s).split(':')
    return Number.parseInt(p[0], 10) * 60 + Number.parseInt(p[1] || 0, 10)
  }
  const total = toMin(row.workEnd) - toMin(row.workStart)
  const brk = row.breakStart && row.breakEnd ? toMin(row.breakEnd) - toMin(row.breakStart) : 0
  const dnr = row.dinnerStart && row.dinnerEnd ? toMin(row.dinnerEnd) - toMin(row.dinnerStart) : 0
  return ((total - brk - dnr) / 60).toFixed(1)
}

const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
const DATE_ONLY_PREFIX = /^(\d{4}-\d{2}-\d{2})/

function getResponseData(response) {
  return response?.data || {}
}

async function handleCalendarImpact(impact) {
  const summary = impact?.summary
  if (!summary || !summary.total) return

  const reschedulableTasks = (impact.tasks || []).filter(task => task.reschedulable)
  if (reschedulableTasks.length === 0) {
    ElMessage.warning(`日历变更影响 ${summary.total} 个任务，但当前没有可自动重排的任务`)
    return
  }

  const blockedText = summary.blocked > 0
    ? `，${summary.blocked} 个任务已有发料、报工、检验或状态锁定，需要人工处理`
    : ''
  const sampleText = reschedulableTasks
    .slice(0, 3)
    .map(task => task.code)
    .filter(Boolean)
    .join('、')

  try {
    await ElMessageBox.confirm(
      `日历变更影响 ${summary.total} 个任务，其中 ${summary.reschedulable} 个可自动重排${blockedText}。${sampleText ? `示例：${sampleText}。` : ''}是否立即重排可调整任务？`,
      '日历影响确认',
      {
        type: 'warning',
        confirmButtonText: '重排可调整任务',
        cancelButtonText: '稍后处理',
      }
    )
  } catch {
    return
  }

  try {
    const res = await productionApi.recalculateCalendarImpact({
      taskIds: reschedulableTasks.map(task => task.taskId),
    })
    const result = getResponseData(res)
    const scheduledCount = result.scheduled?.length || 0
    const skippedCount = result.skipped?.length || 0
    ElMessage.success(`已重排 ${scheduledCount} 个任务${skippedCount ? `，${skippedCount} 个跳过` : ''}`)
    await Promise.all([fetchCalendars(), fetchOverrides()])
  } catch (e) {
    ElMessage.error('重排失败: ' + (getApiErrorMessage(e, '未知错误')))
  }
}

async function fetchCalendars() {
  loading.value = true
  try {
    const res = await productionApi.getCalendars()
    calendars.value = parseListData(res, { enableLog: false })
    return true
  } catch (e) {
    console.error('获取班次列表失败:', e)
    ElMessage.error('获取班次列表失败')
    return false
  } finally {
    loading.value = false
  }
}

async function fetchOverrides() {
  const request = ++overrideRequest
  calendarLoading.value = true
  try {
    const month = `${currentYear.value}-${String(currentMonth.value).padStart(2, '0')}`
    const res = await productionApi.getCalendarOverrides({ month })
    if (request !== overrideRequest) return false
    const list = parseListData(res, { enableLog: false })
    const map = new Map()
    for (const item of list) {
      const dateMatch = typeof item.calendarDate === 'string'
        ? DATE_ONLY_PREFIX.exec(item.calendarDate)
        : null
      const dateKey = dateMatch
        ? dateMatch[1]
        : dayjs(item.calendarDate).format('YYYY-MM-DD')
      if (dateKey) map.set(dateKey, item)
    }
    overrides.value = map
    return true
  } catch (e) {
    if (request !== overrideRequest) return false
    console.error('获取覆盖日期失败:', e)
    ElMessage.error('获取覆盖日期失败')
    return false
  } finally {
    if (request === overrideRequest) calendarLoading.value = false
  }
}

async function refreshAll() {
  if (saving.value) return
  const [calendarsOk, overridesOk] = await Promise.all([fetchCalendars(), fetchOverrides()])
  if (calendarsOk && overridesOk) {
    ElMessage.success('数据已刷新')
  } else {
    ElMessage.warning('部分数据刷新失败')
  }
}

function prevMonth() {
  if (currentMonth.value === 1) {
    currentYear.value--
    currentMonth.value = 12
  } else {
    currentMonth.value--
  }
}

function nextMonth() {
  if (currentMonth.value === 12) {
    currentYear.value++
    currentMonth.value = 1
  } else {
    currentMonth.value++
  }
}

function goToday() {
  currentYear.value = dayjs().year()
  currentMonth.value = dayjs().month() + 1
}

watch([currentYear, currentMonth], () => fetchOverrides())

function openEdit(row) {
  if (!canUpdateCalendar.value || saving.value) return
  editSession++
  editForm.value = {
    id: row.id,
    name: row.name,
    work_start: fmtTime(row.workStart),
    work_end: fmtTime(row.workEnd),
    break_start: row.breakStart ? fmtTime(row.breakStart) : '',
    break_end: row.breakEnd ? fmtTime(row.breakEnd) : '',
    dinner_start: row.dinnerStart ? fmtTime(row.dinnerStart) : '',
    dinner_end: row.dinnerEnd ? fmtTime(row.dinnerEnd) : '',
    exclude_weekends: !!row.excludeWeekends,
  }
  editVisible.value = true
}

async function handleSave() {
  if (saving.value) return
  if (!canUpdateCalendar.value) {
    ElMessage.error('无权维护生产日历')
    return
  }
  if (!editVisible.value || !editFormRef.value) return
  const session = editSession
  saving.value = true
  try {
    if (!(await editFormRef.value.validate().catch(() => false))) return
    if (session !== editSession || !editVisible.value) return
    const payload = { ...editForm.value }
    const res = await productionApi.updateCalendar(payload.id, payload)
    const data = getResponseData(res)
    ElMessage.success('班次配置更新成功')
    if (session === editSession) editVisible.value = false
    await fetchCalendars()
    await fetchOverrides()
    await handleCalendarImpact(data.impact)
  } catch (e) {
    ElMessage.error('更新失败: ' + (getApiErrorMessage(e, '未知错误')))
  } finally {
    saving.value = false
  }
}

async function handleSetDefault(row) {
  if (saving.value || !row?.id || row.isDefault) return
  if (!canUpdateCalendar.value) {
    ElMessage.error('无权维护生产日历')
    return
  }
  saving.value = true
  try {
    const res = await productionApi.setDefaultCalendar(row.id)
    const data = getResponseData(res)
    ElMessage.success(`已将「${row.name}」设为默认班次`)
    await fetchCalendars()
    await handleCalendarImpact(data.impact)
  } catch {
    ElMessage.error('设置默认失败')
  } finally {
    saving.value = false
  }
}

function openDayEdit(cell) {
  if (!canUpdateCalendar.value || saving.value || calendarLoading.value) return
  const dow = dayjs(cell.dateStr).day()
  const override = overrides.value.get(cell.dateStr)

  dayEditForm.value = {
    calendar_date: cell.dateStr,
    weekdayText: weekdayNames[dow],
    is_workday: cell.isWorkday,
    work_start: override?.workStart ? fmtTime(override.workStart) : '',
    work_end: override?.workEnd ? fmtTime(override.workEnd) : '',
    break_start: override?.breakStart ? fmtTime(override.breakStart) : '',
    break_end: override?.breakEnd ? fmtTime(override.breakEnd) : '',
    dinner_start: override?.dinnerStart ? fmtTime(override.dinnerStart) : '',
    dinner_end: override?.dinnerEnd ? fmtTime(override.dinnerEnd) : '',
    label: override?.label || '',
    hasOverride: !!override,
  }
  dayEditVisible.value = true
}

async function handleSaveDay() {
  if (saving.value || !dayEditVisible.value) return
  if (!canUpdateCalendar.value) {
    ElMessage.error('无权维护生产日历')
    return
  }

  saving.value = true
  try {
    const res = await productionApi.saveCalendarOverrides({
      overrides: [{
        calendar_date: dayEditForm.value.calendar_date,
        is_workday: dayEditForm.value.is_workday,
        work_start: dayEditForm.value.work_start || null,
        work_end: dayEditForm.value.work_end || null,
        break_start: dayEditForm.value.break_start || null,
        break_end: dayEditForm.value.break_end || null,
        dinner_start: dayEditForm.value.dinner_start || null,
        dinner_end: dayEditForm.value.dinner_end || null,
        label: dayEditForm.value.label || null,
      }],
    })
    const data = getResponseData(res)
    ElMessage.success(`${dayEditForm.value.calendar_date} 已更新`)
    dayEditVisible.value = false
    await fetchOverrides()
    await handleCalendarImpact(data.impact)
  } catch (e) {
    ElMessage.error('保存失败: ' + (getApiErrorMessage(e, '未知错误')))
  } finally {
    saving.value = false
  }
}

async function handleResetDay() {
  if (saving.value || !dayEditVisible.value || !dayEditForm.value.hasOverride) return
  if (!canUpdateCalendar.value) {
    ElMessage.error('无权维护生产日历')
    return
  }

  saving.value = true
  try {
    const res = await productionApi.deleteCalendarOverride(dayEditForm.value.calendar_date)
    const data = getResponseData(res)
    ElMessage.success(`${dayEditForm.value.calendar_date} 已恢复默认`)
    dayEditVisible.value = false
    await fetchOverrides()
    await handleCalendarImpact(data.impact)
  } catch {
    ElMessage.error('恢复默认失败')
  } finally {
    saving.value = false
  }
}

fetchCalendars()
fetchOverrides()
</script>

<style scoped>
.card-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
}

.card-header span {
  display: flex;
  align-items: center;
  gap: 6px;
  font-weight: 600;
}

.month-nav {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.month-label {
  font-size: 15px;
  font-weight: 700;
  min-width: 100px;
  text-align: center;
  color: var(--color-text-primary);
}

.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 4px;
}

.calendar-weekday {
  text-align: center;
  font-size: 12px;
  font-weight: 600;
  color: var(--color-text-secondary);
  padding: 8px 0;
  border-bottom: 1px solid var(--color-border-lighter);
}

.calendar-cell {
  min-width: 0;
  min-height: 80px;
  padding: 8px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--color-border-lighter);
  transition:
    border-color 0.15s var(--transition-timing),
    background-color 0.15s var(--transition-timing);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.calendar-cell[role="button"] { cursor: pointer; }

.calendar-cell:hover {
  border-color: var(--color-primary);
  box-shadow: 0 0 0 1px var(--color-primary);
}

.calendar-cell.is-other-month {
  opacity: 0.3;
  cursor: default;
}

.calendar-cell.is-other-month:hover {
  border-color: var(--color-border-lighter);
  box-shadow: none;
}

.calendar-cell.is-today {
  border-color: var(--color-primary);
  border-width: 2px;
}

.calendar-cell.is-workday {
  background: color-mix(in srgb, var(--color-success) 6%, var(--color-bg-base));
}

.calendar-cell.is-rest {
  background: color-mix(in srgb, var(--color-border-light) 30%, var(--color-bg-base));
}

.calendar-cell.is-override.is-workday {
  background: color-mix(in srgb, var(--color-warning) 12%, var(--color-bg-base));
  border-color: var(--color-warning);
}

.calendar-cell.is-override.is-rest {
  background: color-mix(in srgb, var(--color-danger) 8%, var(--color-bg-base));
  border-color: var(--color-danger);
}

.calendar-cell__day {
  font-size: 14px;
  font-weight: 700;
  color: var(--color-text-primary);
}

.calendar-cell__info {
  font-size: 11px;
}

.calendar-cell__time {
  font-size: 10px;
  color: var(--color-text-secondary);
  overflow-wrap: anywhere;
}

.cell-badge {
  display: inline-block;
  padding: 0 4px;
  border-radius: 3px;
  font-size: 10px;
  line-height: 16px;
  font-weight: 500;
}

.cell-badge.work {
  background: var(--color-warning);
  color: var(--color-bg-base);
}

.cell-badge.rest {
  background: var(--color-danger);
  color: var(--color-bg-base);
}

.cell-badge.default-work {
  color: var(--color-success);
}

.cell-badge.default-rest {
  color: var(--color-text-secondary);
}

.calendar-legend {
  display: flex;
  gap: 16px;
  padding: 12px 0 4px;
  font-size: 12px;
  color: var(--color-text-secondary);
  flex-wrap: wrap;
}

.legend-item {
  display: flex;
  align-items: center;
  gap: 4px;
}

.legend-dot {
  width: 12px;
  height: 12px;
  border-radius: 3px;
  border: 1px solid var(--color-border-lighter);
}

.legend-dot.default-work {
  background: color-mix(in srgb, var(--color-success) 15%, var(--color-bg-base));
}

.legend-dot.default-rest {
  background: color-mix(in srgb, var(--color-border-light) 40%, var(--color-bg-base));
}

.legend-dot.override-work {
  background: color-mix(in srgb, var(--color-warning) 25%, var(--color-bg-base));
  border-color: var(--color-warning);
}

.legend-dot.override-rest {
  background: color-mix(in srgb, var(--color-danger) 15%, var(--color-bg-base));
  border-color: var(--color-danger);
}

</style>
