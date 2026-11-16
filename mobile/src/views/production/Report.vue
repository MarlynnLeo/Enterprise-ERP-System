<!--
/**
 * Report.vue - 生产报工
 * @description 统一卡片风格
 * @date 2026-04-15
 * @version 3.0.0
 */
-->
<template>
  <div class="report-page">
    <NavBar title="生产报工" :left-arrow="!submitting" @click-left="leave" />

    <div class="content-wrapper">
      <!-- 选择任务 -->
      <div class="info-section">
        <div class="section-title">选择任务</div>
        <Field
          v-model="selectedTaskName"
          is-link
          readonly
          :disabled="submitting || submitted"
          placeholder="请选择生产任务"
          @click="openTaskPicker"
        />
      </div>

      <!-- 任务信息 -->
      <div class="info-section" v-if="selectedTask">
        <div class="section-title">任务信息</div>
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">任务编号</span
            ><span class="info-value mono">{{ selectedTask.code || selectedTask.taskCode }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">产品名称</span
            ><span class="info-value">{{
              selectedTask.productName
            }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">规格型号</span
            ><span class="info-value">{{ selectedTask.specification || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">计划数量</span
            ><span class="info-value highlight"
              >{{ selectedTask.quantity ?? selectedTask.plannedQuantity }}
              {{ selectedTask.unitName || selectedTask.unit || '件' }}</span
            >
          </div>
          <div class="info-item">
            <span class="info-label">已完成</span
            ><span class="info-value">{{ selectedTask.completedQuantity || 0 }}</span>
          </div>
        </div>
      </div>

      <!-- 报工表单 -->
      <div class="info-section">
        <div class="section-title">报工信息</div>
        <CellGroup inset>
          <ReportProcessSelector v-if="selectedTask" ref="processSelectorRef" :task-id="selectedTask.id" :disabled="submitting || submitted" @change="setReportScope" />
          <Field v-if="quotaReloadNeeded" readonly label="报工额度" model-value="请先核对已报记录，再重新加载额度" @click="reloadQuota" />
          <VanButton v-if="quotaReloadNeeded" size="small" @click="reloadQuota">重新加载报工额度</VanButton>
          <Field
            v-model="reportForm.completedQuantity"
            type="number"
            label="完成数量"
            placeholder="请输入本次完成数量"
            :rules="[{ required: true }]"
            :disabled="submitting || submitted"
          />
          <Field
            v-model="reportForm.defectiveQuantity"
            type="number"
            label="不良数量"
            placeholder="请输入不良品数量（可选）"
            :disabled="submitting || submitted"
          />
          <Field
            v-model="reportForm.remarks"
            type="textarea"
            label="备注"
            placeholder="请输入备注"
            rows="3"
            :disabled="submitting || submitted"
          />
        </CellGroup>
      </div>

      <!-- 提交按钮 -->
      <div class="action-bar">
        <VanButton v-if="!submitted" v-permission="'production:reports:create'" type="primary" block round :loading="submitting" :disabled="!reportScope.ready" @click="submitReport"
          >提交报工</VanButton
        >
        <VanButton v-else type="primary" block round @click="leave">报工已提交，返回</VanButton>
      </div>
    </div>

    <!-- 任务选择器 -->
    <Popup v-model:show="showTaskPicker" position="bottom" :style="{ height: '60%' }" round>
      <div class="picker-header">
        <span class="picker-title">选择任务</span>
        <Icon name="cross" size="18" @click="showTaskPicker = false" />
      </div>
      <div class="picker-list">
        <div
          v-for="task in taskList"
          :key="task.id"
          class="picker-item"
          :class="{ active: selectedTask?.id === task.id }"
          @click="selectTask(task)"
        >
          <div class="picker-item-title">{{ task.productName }}</div>
          <div class="picker-item-sub">
            {{ task.code || task.taskCode }}<template v-if="task.specification"> · {{ task.specification }}</template> · {{ task.quantity ?? task.plannedQuantity }}
            {{ task.unitName || task.unit || '件' }}
          </div>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { ref, reactive, onMounted } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { NavBar, Field, CellGroup, Popup, Button as VanButton, Icon, showToast } from 'vant'
  import { productionApi } from '@/api'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { useAuthStore } from '@/stores/auth'
  import ReportProcessSelector from './components/ReportProcessSelector.vue'

  const router = useRouter()
  const route = useRoute()
  const authStore = useAuthStore()
  const taskList = ref([])
  const selectedTask = ref(null)
  const selectedTaskName = ref('')
  const showTaskPicker = ref(false)
  const submitting = ref(false)
  const submitted = ref(false)
  const quotaReloadNeeded = ref(false)
  const processSelectorRef = ref(null)
  const reportScope = ref({ ready: false, processId: null })
  const reportForm = reactive({ completedQuantity: '', defectiveQuantity: '', remarks: '' })
  const leave = () => { if (!submitting.value) router.go(-1) }
  const openTaskPicker = () => { if (!submitting.value && !submitted.value) showTaskPicker.value = true }
  const setReportScope = scope => {
    if (String(scope.taskId) !== String(selectedTask.value?.id)) return
    reportScope.value = scope
    if (scope.ready) quotaReloadNeeded.value = false
  }
  const reloadQuota = () => { if (!submitting.value && !submitted.value) processSelectorRef.value?.reload() }

  const selectTask = (task) => {
    if (submitting.value || submitted.value) return
    if (task.status !== 'in_progress') {
      showToast('仅生产中的任务可以报工')
      return
    }
    selectedTask.value = task
    reportScope.value = { ready: false, processId: null }
    quotaReloadNeeded.value = false
    reportForm.completedQuantity = ''
    reportForm.defectiveQuantity = ''
    selectedTaskName.value = `${task.code || task.taskCode} - ${task.productName}`
    showTaskPicker.value = false
  }

  const loadTasks = async () => {
    try {
      const response = await productionApi.getProductionTasks({
        page: 1,
        pageSize: 100,
        status: 'in_progress'
      })
      let tasks = response.data?.items || response.data?.list || response.data || response.items || response.list || []
      taskList.value = Array.isArray(tasks) ? tasks : []
    } catch (e) {
      console.error('加载任务失败:', e)
    }
  }

  const loadRouteTask = async () => {
    const taskId = route.params.id || route.query.taskId
    if (!taskId) return

    try {
      const response = await productionApi.getProductionTask(taskId)
      const task = response.data || response
      if (task?.id) {
        selectTask(task)
        taskList.value = [task, ...taskList.value.filter((item) => item.id !== task.id)]
      }
    } catch (e) {
      console.error('加载报工任务失败:', e)
    }
  }

  const submitReport = async () => {
    if (submitting.value || submitted.value || !authStore.hasPermission('production:reports:create')) return
    if (!selectedTask.value) {
      showToast('请选择任务')
      return
    }
    if (!reportForm.completedQuantity) {
      showToast('请输入完成数量')
      return
    }
    if (!reportScope.value.ready || String(reportScope.value.taskId) !== String(selectedTask.value.id)) { showToast('请先加载报工工序和额度'); return }
    const completed = Number(reportForm.completedQuantity)
    const defective = Number(reportForm.defectiveQuantity || 0)
    if (!Number.isFinite(completed) || completed <= 0 || completed > reportScope.value.remainingQuantity + 0.000001) return showToast('完成数量必须大于0且不超过剩余可报工额度')
    if (!Number.isFinite(defective) || defective < 0 || defective > completed) return showToast('不良数量必须在0与完成数量之间')
    submitting.value = true
    showTaskPicker.value = false
    const payload = {
      taskId: selectedTask.value.id, processId: reportScope.value.processId, processName: reportScope.value.processName,
      expectedReportedQuantity: reportScope.value.reportedQuantity,
      completedQuantity: completed, defectiveQuantity: defective, remarks: reportForm.remarks
    }
    try {
      await productionApi.reportProductionProgress(payload)
      submitted.value = true
      showToast('报工成功')
      router.go(-1)
    } catch (e) {
      console.error('报工失败:', e)
      showToast(submitted.value ? '报工已提交，请返回查看记录' : getApiErrorMessage(e, '报工失败'))
      if (!submitted.value && (e?.response?.status === 409 || !e?.response)) {
        reportScope.value = { ready: false, processId: null }
        quotaReloadNeeded.value = true
      }
    } finally {
      submitting.value = false
    }
  }

  onMounted(async () => {
    await loadTasks()
    await loadRouteTask()
  })
</script>

<style lang="scss" scoped>
  .report-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .content-wrapper {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .info-section {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .section-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;
  }
  .info-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 14px;
  }
  .info-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .info-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .info-value {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-primary);
    &.mono {
      font-family: var(--font-ui);
    }
    &.highlight {
      color: var(--color-primary-text);
      font-weight: 700;
    }
  }

  .action-bar {
    margin-top: 8px;
  }

  .picker-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
  }
  .picker-title {
    font-size: 1rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .picker-list {
    padding: 8px 16px;
    overflow-y: auto;
  }
  .picker-item {
    padding: 12px;
    border-radius: 10px;
    margin-bottom: 6px;
    cursor: pointer;
    border: 1px solid var(--surface-border, var(--border-subtle));
    transition: background-color 0.2s, border-color 0.2s, color 0.2s, box-shadow 0.2s, opacity 0.2s, transform 0.2s;
    &:active {
      transform: scale(0.98);
    }
    &.active {
      border-color: var(--color-primary);
      background: rgba(59, 130, 246, 0.05);
    }
  }
  .picker-item-title {
    font-size: 0.875rem;
    font-weight: 600;
    color: var(--text-primary);
  }
  .picker-item-sub {
    font-size: 0.75rem;
    color: var(--text-tertiary);
    margin-top: 4px;
  }
</style>
