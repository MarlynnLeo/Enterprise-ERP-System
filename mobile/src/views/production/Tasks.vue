<!--
/**
 * Tasks.vue - 生产任务
 * @description 生产任务管理页面 — 与会计科目同风格卡片设计
 * @date 2026-04-15
 * @version 3.0.0
 */
-->
<template>
  <div class="tasks-page">
    <NavBar title="生产任务" left-arrow @click-left="$router.go(-1)">
      <template #right>
        <div class="mobile-nav-actions">
          <DataYearPicker compact />
          <Icon v-permission="'production:tasks:create'" name="plus" size="18" @click="createTask" />
        </div>
      </template>
    </NavBar>

    <div class="content-wrapper">
      <!-- 统计概览 -->
      <div class="stats-banner">
        <div class="stat-item">
          <span class="stat-num">{{ totalTaskCount }}</span>
          <span class="stat-label">全部任务</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num accent">{{ inProgressCount }}</span>
          <span class="stat-label">进行中</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num success">{{ completedCount }}</span>
          <span class="stat-label">已完成</span>
        </div>
      </div>

      <!-- 搜索栏 -->
      <div class="search-section">
        <Search
          v-model="searchValue"
          placeholder="搜索任务编号或产品名称"
          @search="handleSearch"
          @clear="handleClear"
        />
      </div>

      <!-- 横向滑动筛选标签 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="tab in statusTabs"
            :key="tab.value"
            class="filter-chip"
            :class="{ active: activeStatus === tab.value }"
            @click="switchStatus(tab.value)"
          >
            <SvgIcon :name="tab.icon" size="0.875rem" />
            <span class="chip-text">{{ tab.label }}</span>
            <span v-if="getStatusCount(tab.value)" class="chip-badge">{{
              getStatusCount(tab.value)
            }}</span>
          </div>
        </div>
      </div>

      <!-- 任务列表 -->
      <div class="tasks-list">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <Empty v-if="taskList.length === 0 && !loading" description="暂无任务数据" />

          <List
            v-model:loading="loading"
            v-model:error="error"
            error-text="加载失败，点击重试"
            :finished="finished"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="task in taskList"
              :key="task.id"
              class="task-card"
              @click="viewTaskDetail(task.id)"
            >
              <!-- 左侧色条 -->
              <div class="card-accent" :class="getStatusAccent(task.status)"></div>

              <!-- 卡片主体 -->
              <div class="card-body">
                <!-- 第一行: 任务编号 + 状态 -->
                <div class="card-top">
                  <div class="code-area">
                    <span class="task-code">{{ task.code }}</span>
                    <span class="status-tag" :class="getStatusAccent(task.status)">
                      {{ getStatusText(task.status) }}
                    </span>
                  </div>
                  <div class="task-qty">
                    {{ task.completedQuantity }}/{{ task.quantity }}
                    <span class="qty-unit">{{ task.unit }}</span>
                  </div>
                </div>

                <!-- 第二行: 产品名称 -->
                <div class="task-name">{{ task.productName }}</div>

                <!-- 第三行: 进度条 -->
                <div class="progress-section">
                  <div class="progress-bar">
                    <div
                      class="progress-fill"
                      :class="getProgressClass(task.progressPercent)"
                      :style="{ width: task.progressPercent + '%' }"
                    ></div>
                  </div>
                  <span class="progress-text">{{ task.progressPercent }}%</span>
                </div>

                <!-- 第四行: 信息 + 操作 -->
                <div class="card-bottom">
                  <div class="meta-area">
                    <span class="meta-item" v-if="task.planName">{{ task.planName }}</span>
                    <span class="meta-item">{{ formatDate(task.createdAt) }}</span>
                  </div>
                  <div class="card-actions" @click.stop>
                    <div
                      v-if="canShowIssueAction(task)"
                      class="action-btn issue"
                      @click="viewTaskDetail(task.id)"
                    >
                      发料
                    </div>
                    <div
                      v-if="isSchedulableTask(task)"
                      v-permission="'production:tasks:update'"
                      class="action-btn start"
                      @click="openScheduleDialog(task)"
                    >
                      {{ task.startDate ? '调排程' : '排程' }}
                    </div>
                    <div
                      v-if="isProcessReadyTask(task)"
                      class="action-btn process"
                      @click="openTaskProcess(task)"
                    >
                      工序
                    </div>
                    <div
                      v-if="task.status === 'in_progress'"
                      v-permission="'production:reports:create'"
                      class="action-btn report"
                      @click="reportProgress(task)"
                    >
                      报工
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>
    </div>

    <!-- 报工弹窗 -->
    <Popup v-model:show="showScheduleDialog" position="bottom" :close-on-click-overlay="!scheduling" :close-on-popstate="!scheduling" round>
      <div class="report-dialog">
        <div class="dialog-header">
          <div class="dialog-title">安排排程</div>
          <Icon v-if="!scheduling" name="cross" size="18" @click="showScheduleDialog = false" />
        </div>
        <div class="dialog-content">
          <div class="task-info-card" v-if="scheduleTask">
            <div class="info-row">
              <span class="info-label">任务编号</span>
              <span class="info-value mono">{{ scheduleTask.code }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">产品名称</span>
              <span class="info-value">{{ scheduleTask.productName }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">生产组</span>
              <span class="info-value">{{ scheduleTask.manager || '未分配' }}</span>
            </div>
          </div>
          <Field
            v-model="scheduleStartTime"
            label="起始时间"
            placeholder="YYYY-MM-DD HH:mm"
            :disabled="scheduling"
          />
          <div class="form-actions">
            <VanButton type="default" :disabled="scheduling" @click="showScheduleDialog = false">取消</VanButton>
            <VanButton
              v-permission="'production:tasks:update'"
              type="primary"
              :loading="scheduling"
              @click="submitSchedule"
            >确认排程</VanButton>
          </div>
        </div>
      </div>
    </Popup>

    <!-- 报工弹窗 -->
    <Popup v-model:show="showReportDialog" position="bottom" :close-on-click-overlay="!submitting" :close-on-popstate="!submitting" :style="{ height: '65%' }" round>
      <div class="report-dialog">
        <div class="dialog-header">
          <div class="dialog-title">生产报工</div>
          <Icon v-if="!submitting" name="cross" size="18" @click="showReportDialog = false" />
        </div>
        <div class="dialog-content">
          <div class="task-info-card" v-if="currentTask">
            <div class="info-row">
              <span class="info-label">任务编号</span>
              <span class="info-value mono">{{ currentTask.code }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">产品名称</span>
              <span class="info-value">{{ currentTask.productName }}</span>
            </div>
            <div class="info-row">
              <span class="info-label">计划数量</span>
              <span class="info-value">{{ currentTask.quantity }} {{ currentTask.unit }}</span>
            </div>
          </div>
          <Field
            v-model="reportForm.completedQuantity"
            type="number"
            label="完成数量"
            placeholder="请输入完成数量"
            :rules="[{ required: true, message: '请输入完成数量' }]"
            :disabled="submitting"
          />
          <Field v-model="reportForm.defectiveQuantity" type="number" label="不良数量" placeholder="请输入不良数量（可选）" :disabled="submitting" />
          <ReportProcessSelector v-if="currentTask && showReportDialog" :key="reportSession" ref="processSelectorRef" :task-id="currentTask.id" :disabled="submitting" @change="setReportScope" />
          <VanButton v-if="quotaReloadNeeded" size="small" @click="reloadQuota">重新加载报工额度</VanButton>
          <Field
            v-model="reportForm.remarks"
            type="textarea"
            label="备注"
            placeholder="请输入备注信息"
            rows="3"
            :disabled="submitting"
          />
          <div class="form-actions">
            <VanButton type="default" :disabled="submitting" @click="showReportDialog = false">取消</VanButton>
            <VanButton v-permission="'production:reports:create'" type="primary" @click="submitReport" :loading="submitting" :disabled="!reportScope.ready"
              >提交报工</VanButton
            >
          </div>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  defineOptions({ name: 'ProductionTasks' })
  import { ref, computed, reactive, onMounted, onActivated } from 'vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Icon,
    Search,
    PullRefresh,
    List,
    Empty,
    Popup,
    Field,
    Button as VanButton,
    showToast
  } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { productionApi } from '@/api'
  import dayjs from 'dayjs'
  import { usePagination } from '@/composables/usePagination'
  import { getProductionTaskProgress } from '@/utils/productionTask'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import ReportProcessSelector from './components/ReportProcessSelector.vue'
  import { useAuthStore } from '@/stores/auth'
  import { getAiBusinessHandoff, getAiBusinessFilterParams, watchAiBusinessHandoff } from '@/utils/aiBusinessHandoff'

  const router = useRouter()
  let handoff = getAiBusinessHandoff(router.currentRoute?.value?.query)
  let handoffFilters = getAiBusinessFilterParams(handoff)
  const authStore = useAuthStore()

  // 响应式数据
  const searchValue = ref(handoff.keyword || handoff.search || '')
  const activeStatus = ref(handoff.status || 'all')
  const showReportDialog = ref(false)
  const currentTask = ref(null)
  const submitting = ref(false)
  const showScheduleDialog = ref(false)
  const scheduleTask = ref(null)
  const scheduleStartTime = ref('')
  const scheduling = ref(false)
  const reportScope = ref({ ready: false, processId: null })
  const reportForm = reactive({ completedQuantity: '', defectiveQuantity: '', remarks: '' })
  const reportSession = ref(0)
  const processSelectorRef = ref(null)
  const quotaReloadNeeded = ref(false)
  const setReportScope = scope => {
    if (String(scope.taskId) !== String(currentTask.value?.id)) return
    reportScope.value = scope
    if (scope.ready) quotaReloadNeeded.value = false
  }
  const reloadQuota = () => { if (!submitting.value) processSelectorRef.value?.reload() }

  // 状态标签（含图标）
  const statusTabs = [
    { label: '全部', value: 'all', icon: 'apps' },
    { label: '待开始', value: 'pending', icon: 'clipboard-check' },
    { label: '已分配', value: 'allocated', icon: 'clipboard-check' },
    { label: '已发料', value: 'material_issued', icon: 'clipboard-check' },
    { label: '进行中', value: 'in_progress', icon: 'cog' },
    { label: '已完成', value: 'completed', icon: 'badge-check' },
    { label: '已取消', value: 'cancelled', icon: 'shield' }
  ]

  const {
    list: rawTasks, payload, total, loading, finished, refreshing, error,
    onLoad: loadPage, onRefresh: refreshPages, pageSize: queryPageSize
  } = usePagination(productionApi.getProductionTasks, { immediate: false, initialPage: handoff.page, initPageSize: handoff.pageSize })
  const taskList = computed(() => rawTasks.value.map(task => ({
    ...task,
    code: task.code || task.taskCode || '未命名任务',
    productName: task.productName || '未知产品',
    quantity: task.quantity || 0,
    completedQuantity: task.completedQuantity || 0,
    unit: task.unit || '件',
    progressPercent: getProductionTaskProgress(task)
  })))
  const statistics = computed(() => payload.value.statistics || {})
  const totalTaskCount = computed(() => Number(statistics.value.total ?? Math.max(total.value, 0)))
  const inProgressCount = computed(() => Number(statistics.value.inProgress || 0))
  const completedCount = computed(() => Number(statistics.value.completed || 0))
  const getStatusCount = status => {
    if (status === 'all') return totalTaskCount.value
    const key = status === 'in_progress'
      ? 'inProgress'
      : status === 'material_issued'
        ? 'materialIssued'
        : status
    return Number(statistics.value[key] ?? statistics.value[status] ?? 0)
  }
  const queryParams = () => ({
    ...handoffFilters,
    keyword: searchValue.value.trim() || undefined,
    search: searchValue.value.trim() || undefined,
    status: activeStatus.value === 'all' ? undefined : activeStatus.value
  })
  const onLoad = () => loadPage(queryParams())
  const onRefresh = () => refreshPages(queryParams())
  const switchStatus = status => {
    if (status === activeStatus.value) return
    activeStatus.value = status
    onRefresh()
  }
  const handleSearch = () => onRefresh()
  const handleClear = () => {
    searchValue.value = ''
    onRefresh()
  }
  let activatedOnce = false
  onMounted(onLoad)
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    onRefresh()
  })
  watchAiBusinessHandoff(router, next => {
    handoff = next
    handoffFilters = getAiBusinessFilterParams(next)
    searchValue.value = next.keyword || next.search || ''
    activeStatus.value = next.status || 'all'
    queryPageSize.value = next.pageSize
    void refreshPages(queryParams(), next.page)
  })

  // 获取状态色条类
  const getStatusAccent = (status) => {
    const map = {
      draft: 'status-pending',
      pending: 'status-pending',
      allocated: 'status-pending',
      preparing: 'status-progress',
      material_issuing: 'status-progress',
      material_issued: 'status-progress',
      material_partial_issued: 'status-progress',
      in_progress: 'status-progress',
      inspection: 'status-inspection',
      warehousing: 'status-inspection',
      completed: 'status-completed',
      paused: 'status-cancelled',
      cancelled: 'status-cancelled'
    }
    return map[status] || 'status-default'
  }

  const getStatusText = (status) => {
    const texts = {
      draft: '草稿',
      pending: '待开始',
      allocated: '已分配',
      preparing: '备料中',
      material_issuing: '发料中',
      material_partial_issued: '部分发料',
      material_issued: '已发料',
      in_progress: '生产中',
      inspection: '待检验',
      warehousing: '待入库',
      completed: '已完成',
      paused: '已暂停',
      cancelled: '已取消'
    }
    return texts[status] || status
  }

  const getProgressClass = (percent) => {
    if (percent >= 100) return 'fill-completed'
    if (percent >= 50) return 'fill-good'
    if (percent > 0) return 'fill-medium'
    return 'fill-low'
  }

  const formatDate = (d) => (d ? dayjs(d).format('YYYY-MM-DD') : '')

  const createTask = () => router.push('/production/tasks/create')
  const viewTaskDetail = (id) => router.push(`/production/tasks/${id}`)

  const schedulableStatuses = new Set([
    'pending',
    'allocated',
    'preparing',
    'material_issuing',
    'material_partial_issued',
    'material_issued'
  ])
  const canIssueMaterials = computed(
    () =>
      authStore.hasPermission?.('inventory:outbound:create') &&
      (authStore.hasPermission?.('production:tasks:update') ||
        authStore.hasPermission?.('production:tasks:view'))
  )
  const canShowIssueAction = (task) =>
    Boolean(task) &&
    canIssueMaterials.value &&
    ['pending', 'allocated', 'preparing'].includes(task.status) &&
    Number(task.hasOutboundDocument) !== 1
  const isSchedulableTask = (task) => Boolean(task) && schedulableStatuses.has(task.status)
  const isProcessReadyTask = (task) =>
    Boolean(task) && ['material_issued', 'material_partial_issued', 'in_progress'].includes(task.status)

  const openTaskProcess = (task) => {
    if (!task?.code) return
    router.push({ path: '/production/process', query: { keyword: task.code } })
  }

  const openScheduleDialog = (task) => {
    if (!isSchedulableTask(task) || scheduling.value) return
    scheduleTask.value = { ...task }
    scheduleStartTime.value = task.startDate
      ? `${String(task.startDate).slice(0, 10)} 08:00`
      : `${dayjs().format('YYYY-MM-DD')} 08:00`
    showScheduleDialog.value = true
  }

  const submitSchedule = async () => {
    if (scheduling.value || !scheduleTask.value || !authStore.hasPermission?.('production:tasks:update')) return
    const start = String(scheduleStartTime.value || '').trim()
    if (!start) {
      showToast('请输入排程起始时间')
      return
    }
    scheduling.value = true
    try {
      await productionApi.batchSchedule({
        groups: [
          {
            name: scheduleTask.value.manager || '未分配',
            taskIds: [scheduleTask.value.id]
          }
        ],
        startTime: start
      })
      showToast('排程已更新')
      showScheduleDialog.value = false
      onRefresh()
    } catch (err) {
      console.error('安排排程失败:', err)
      showToast(getApiErrorMessage(err, '安排排程失败'))
    } finally {
      scheduling.value = false
    }
  }

  const reportProgress = (task) => {
    if (submitting.value || !authStore.hasPermission('production:reports:create') || task?.status !== 'in_progress') return
    currentTask.value = { ...task }
    reportSession.value += 1
    reportScope.value = { ready: false, processId: null }
    quotaReloadNeeded.value = false
    reportForm.completedQuantity = ''
    reportForm.defectiveQuantity = ''
    reportForm.remarks = ''
    showReportDialog.value = true
  }

  const submitReport = async () => {
    if (submitting.value || !showReportDialog.value || !currentTask.value || !authStore.hasPermission('production:reports:create')) return
    if (!reportScope.value.ready || String(reportScope.value.taskId) !== String(currentTask.value.id)) { showToast('请先加载报工工序和额度'); return }
    if (!reportForm.completedQuantity) {
      showToast('请输入完成数量')
      return
    }
    const completed = Number(reportForm.completedQuantity)
    const defective = Number(reportForm.defectiveQuantity || 0)
    if (!Number.isFinite(completed) || completed <= 0 || completed > reportScope.value.remainingQuantity + 0.000001) return showToast('完成数量必须大于0且不超过剩余可报工额度')
    if (!Number.isFinite(defective) || defective < 0 || defective > completed) return showToast('不良数量必须在0与完成数量之间')
    submitting.value = true
    const payload = { taskId: currentTask.value.id, processId: reportScope.value.processId, processName: reportScope.value.processName,
      expectedReportedQuantity: reportScope.value.reportedQuantity, completedQuantity: completed, defectiveQuantity: defective, remarks: reportForm.remarks }
    try {
      await productionApi.reportProductionProgress(payload)
      showToast('报工成功')
      showReportDialog.value = false
      try { await onRefresh() } catch { showToast('报工已提交，列表刷新失败，请重新加载') }
    } catch (error) {
      console.error('报工失败:', error)
      showToast(getApiErrorMessage(error, '报工失败'))
      if (showReportDialog.value && (error?.response?.status === 409 || !error?.response)) {
        reportScope.value = { ready: false, processId: null }
        quotaReloadNeeded.value = true
      }
    } finally {
      submitting.value = false
    }
  }

</script>

<style lang="scss" scoped>
  .tasks-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }

  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

  // 统计概览 — 与 Accounts.vue 相同
  .stats-banner {
    display: flex;
    align-items: center;
    justify-content: space-around;
    background: var(--bg-secondary);
    border-radius: 12px;
    min-height: 74px;
    padding: 12px 8px;
    margin: 8px 0 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }

  .stat-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;

    .stat-num {
      font-size: 1.25rem;
      font-weight: 800;
      color: var(--text-primary);
      &.accent {
        color: var(--color-warning-text);
      }
      &.success {
        color: var(--ds-green-strong);
      }
    }
    .stat-label {
      font-size: 0.6875rem;
      color: var(--text-tertiary);
    }
  }

  .stat-divider {
    width: 1px;
    height: 28px;
    background: var(--van-border-color, var(--surface-border));
  }

  // 搜索
  .search-section {
    padding: 4px 0;
  }

  // 横向滑动筛选
  .filter-scroll-wrapper {
    padding: 4px 0 8px;
    overflow: hidden;
  }

  .filter-scroll {
    display: flex;
    gap: 8px;
    overflow-x: auto;
    padding: 2px 0 6px;
    -webkit-overflow-scrolling: touch;
    scrollbar-width: none;
    &::-webkit-scrollbar {
      display: none;
    }
  }

  .filter-chip {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px 14px;
    border-radius: 20px;
    background: var(--bg-secondary);
    border: 1.5px solid var(--surface-border, var(--border-subtle));
    white-space: nowrap;
    flex-shrink: 0;
    font-size: 0.8125rem;
    color: var(--text-secondary);
    transition: background-color 0.25s ease, border-color 0.25s ease, color 0.25s ease, box-shadow 0.25s ease, opacity 0.25s ease, transform 0.25s ease;
    cursor: pointer;

    .chip-text {
      font-weight: 500;
    }
    .chip-badge {
      min-width: 18px;
      height: 18px;
      line-height: 18px;
      text-align: center;
      font-size: 0.625rem;
      font-weight: 700;
      border-radius: 9px;
      background: var(--surface-border, var(--border-subtle));
      color: var(--text-secondary);
      padding: 0 4px;
    }

    &.active {
      background: var(--color-accent-bg, rgba(59, 130, 246, 0.1));
      border-color: var(--color-accent, var(--color-primary));
      color: var(--color-accent-text, var(--color-primary));
      .chip-badge {
        background: var(--color-accent, var(--color-primary));
        color: var(--text-primary);
      }
    }
  }

  // 任务卡片列表
  .tasks-list {
    padding-top: 4px;
  }

  .task-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: 12px;
    margin-bottom: 10px;
    overflow: hidden;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
    transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
    animation: fadeInUp 0.35s ease-out both;

    &:active {
      transform: scale(0.98);
      box-shadow: none;
    }
  }

  @keyframes fadeInUp {
    from {
      opacity: 0;
      transform: translateY(12px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
  }

  // 左侧色条
  .card-accent {
    width: 4px;
    flex-shrink: 0;
    &.status-pending {
      background: linear-gradient(180deg, var(--text-secondary), var(--text-disabled));
    }
    &.status-progress {
      background: linear-gradient(180deg, var(--color-warning), var(--color-warning));
    }
    &.status-inspection {
      background: linear-gradient(180deg, var(--ds-purple), var(--ds-purple-strong));
    }
    &.status-completed {
      background: linear-gradient(180deg, var(--color-success), var(--ds-green-strong));
    }
    &.status-cancelled {
      background: linear-gradient(180deg, var(--color-danger), var(--color-danger));
    }
    &.status-default {
      background: linear-gradient(180deg, var(--text-secondary), var(--text-tertiary));
    }
  }

  // 卡片主体
  .card-body {
    flex: 1;
    padding: 12px 14px;
    min-width: 0;
  }

  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  .code-area {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
  }

  .task-code {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
  }

  .status-tag {
    display: inline-flex;
    align-items: center;
    padding: 1px 8px;
    border-radius: 10px;
    font-size: 0.625rem;
    font-weight: 700;
    letter-spacing: 0.5px;

    &.status-pending {
      background: rgba(148, 163, 184, 0.12);
      color: var(--text-secondary);
    }
    &.status-progress {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.status-inspection {
      background: rgba(168, 85, 247, 0.12);
      color: var(--module-purple-text);
    }
    &.status-completed {
      background: rgba(16, 185, 129, 0.12);
      color: var(--color-success-text);
    }
    &.status-cancelled {
      background: rgba(239, 68, 68, 0.1);
      color: var(--color-danger-text);
    }
    &.status-default {
      background: rgba(107, 114, 128, 0.1);
      color: var(--text-secondary);
    }
  }

  .task-qty {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-secondary);
    font-family: var(--font-ui);
    flex-shrink: 0;
    .qty-unit {
      font-size: 0.625rem;
      opacity: 0.7;
    }
  }

  .task-name {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--text-primary);
    margin-bottom: 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  // 进度条
  .progress-section {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;
  }

  .progress-bar {
    flex: 1;
    height: 6px;
    background: var(--surface-border, var(--border-subtle));
    border-radius: 3px;
    overflow: hidden;
  }

  .progress-fill {
    height: 100%;
    border-radius: 3px;
    transition: width 0.3s ease;
    &.fill-low {
      background: linear-gradient(90deg, var(--color-danger), var(--color-danger));
    }
    &.fill-medium {
      background: linear-gradient(90deg, var(--color-warning), var(--color-warning));
    }
    &.fill-good {
      background: linear-gradient(90deg, var(--color-primary), var(--color-accent));
    }
    &.fill-completed {
      background: linear-gradient(90deg, var(--color-success), var(--ds-green-strong));
    }
  }

  .progress-text {
    font-size: 0.6875rem;
    font-weight: 700;
    color: var(--text-secondary);
    font-family: var(--font-ui);
    min-width: 30px;
    text-align: right;
  }

  // 底部
  .card-bottom {
    display: flex;
    justify-content: space-between;
    align-items: center;
  }

  .meta-area {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .meta-item {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }

  .card-actions {
    display: flex;
    gap: 6px;

    .action-btn {
      padding: 3px 12px;
      border-radius: 8px;
      font-size: 0.6875rem;
      font-weight: 600;
      cursor: pointer;
      transition: background-color 0.2s, border-color 0.2s, color 0.2s, box-shadow 0.2s, opacity 0.2s, transform 0.2s;

      &.start {
        background: rgba(16, 185, 129, 0.1);
        color: var(--color-success-text);
        &:active {
          background: rgba(16, 185, 129, 0.2);
        }
      }
      &.issue {
        background: rgba(245, 158, 11, 0.12);
        color: var(--color-warning-text);
        &:active {
          background: rgba(245, 158, 11, 0.22);
        }
      }
      &.process {
        background: var(--bg-secondary, rgba(128, 128, 128, 0.12));
        color: var(--text-primary);
        &:active {
          opacity: 0.8;
        }
      }
      &.report {
        background: rgba(245, 158, 11, 0.1);
        color: var(--color-warning-text);
        &:active {
          background: rgba(245, 158, 11, 0.2);
        }
      }
    }
  }

  // 报工弹窗
  .report-dialog {
    height: 100%;
    display: flex;
    flex-direction: column;

    .dialog-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 16px;
      border-bottom: 1px solid var(--surface-border, var(--border-subtle));
      .dialog-title {
        font-size: 1rem;
        font-weight: 600;
        color: var(--text-primary);
      }
    }

    .dialog-content {
      flex: 1;
      padding: 16px;
      overflow-y: auto;
    }
  }

  .task-info-card {
    background: var(--bg-primary);
    border-radius: 10px;
    padding: 12px;
    margin-bottom: 14px;
  }

  .info-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 0;
    &:not(:last-child) {
      border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    }
  }

  .info-label {
    font-size: 0.75rem;
    color: var(--text-tertiary);
  }
  .info-value {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-primary);
    &.mono {
      font-family: var(--font-ui);
    }
  }

  .form-actions {
    display: flex;
    gap: 12px;
    margin-top: 20px;
    .van-button {
      flex: 1;
    }
  }
</style>
