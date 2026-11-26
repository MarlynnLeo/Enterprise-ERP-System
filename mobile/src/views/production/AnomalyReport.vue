<!--
/**
 * AnomalyReport.vue - 移动端异常上报(Andon)
 * @description 装配异常快速上报与跟踪处理 — 移动端
 * @date 2026-06-23
 */
-->
<template>
  <div class="anomaly-page">
    <NavBar title="异常上报" left-arrow @click-left="$router.go(-1)">
      <template #right>
        <Icon v-if="canCreateAnomaly" name="plus" size="18" @click="showCreate = true" />
      </template>
    </NavBar>

    <div class="content-wrapper">
      <!-- 统计概览 -->
      <div class="stats-banner">
        <div class="stat-item">
          <span class="stat-num danger">{{ stats.open || 0 }}</span>
          <span class="stat-label">待处理</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num accent">{{ stats.processing || 0 }}</span>
          <span class="stat-label">处理中</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num success">{{ stats.resolved || 0 }}</span>
          <span class="stat-label">已解决</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num">{{ stats.closed || 0 }}</span>
          <span class="stat-label">已关闭</span>
        </div>
      </div>

      <!-- 状态筛选 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="tab in statusTabs"
            :key="tab.value"
            class="filter-chip"
            :class="{ active: activeStatus === tab.value }"
            @click="activeStatus = tab.value; loadData(true)"
          >
            <span class="chip-text">{{ tab.label }}</span>
            <span v-if="getCount(tab.value)" class="chip-badge">{{ getCount(tab.value) }}</span>
          </div>
        </div>
      </div>

      <!-- 列表 -->
      <div class="anomaly-list">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <Empty v-if="list.length === 0 && !loading" description="暂无异常记录" />

          <List
            v-model:loading="loading"
            :finished="finished"
            :immediate-check="false"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="(item, index) in list"
              :key="item.id"
              class="anomaly-card"
              :style="{ animationDelay: `${index * 0.03}s` }"
              @click="viewDetail(item)"
            >
              <!-- 左侧色条 -->
              <div class="card-accent" :class="severityAccent(item.severity)"></div>

              <!-- 卡片主体 -->
              <div class="card-body">
                <div class="card-top">
                  <div class="code-area">
                    <span class="item-code">{{ item.code }}</span>
                    <span class="severity-tag" :class="severityAccent(item.severity)">{{ severityLabel[item.severity] }}</span>
                  </div>
                  <span class="status-tag" :class="statusAccent(item.status)">{{ statusLabel[item.status] }}</span>
                </div>
                <div class="item-title">{{ item.title }}</div>
                <div v-if="item.taskCode" class="linked-task">任务：{{ item.taskCode }}</div>
                <div class="card-bottom">
                  <div class="meta-area">
                    <span class="meta-item" v-if="item.reporterName">{{ item.reporterName }}</span>
                    <span class="meta-item">{{ categoryLabel[item.category] || item.category }}</span>
                    <span class="meta-item" v-if="item.location">{{ item.location }}</span>
                  </div>
                  <span class="meta-time">{{ formatTime(item.createdAt) }}</span>
                </div>
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>
    </div>

    <!-- 上报弹窗 -->
    <Popup v-model:show="showCreate" position="bottom" :style="{ height: '85%' }" :close-on-click-overlay="!submitting" round>
      <div class="create-dialog">
        <div class="dialog-header">
          <div class="dialog-title">上报异常</div>
          <VanIcon v-if="!submitting" name="cross" size="18" @click="showCreate = false" />
        </div>
        <div class="dialog-content">
          <Field :model-value="selectedTask?.code || ''" is-link readonly label="关联任务" placeholder="选择生产任务（可选）" :disabled="submitting" @click="openTaskPicker" />
          <div class="task-context">
            <template v-if="selectedTask">
              <div>生产计划：{{ selectedTask.planCode || '-' }}</div>
              <div>产品：{{ [selectedTask.productCode, selectedTask.productName, selectedTask.specification].filter(Boolean).join(' · ') || '-' }}</div>
              <div v-if="selectedTask.processName">工序：{{ selectedTask.processName }}</div>
              <VanButton size="mini" plain :disabled="submitting" @click="selectedTask = null">取消关联</VanButton>
            </template>
            <span v-else>与生产有关的异常请选择任务，车间通用异常可直接上报。</span>
          </div>
          <Field v-model="form.title" label="标题" placeholder="简要描述异常" :disabled="submitting" maxlength="200" required />
          <Field :model-value="categoryLabel[form.category]" is-link readonly label="类别" :disabled="submitting" @click="!submitting && (showCategoryPicker = true)" />
          <Field :model-value="severityLabel[form.severity]" is-link readonly label="严重程度" :disabled="submitting" @click="!submitting && (showSeverityPicker = true)" />
          <Field v-model="form.location" label="位置" placeholder="发生位置/工位" :disabled="submitting" maxlength="100" />
          <Field v-model="form.description" type="textarea" label="描述" placeholder="详细描述异常情况" :disabled="submitting" rows="3" required />
          <div class="image-field">
            <div class="section-title">现场图片</div>
            <AnomalyImages ref="reportImages" :disabled="submitting" />
          </div>
          <div class="form-actions">
            <VanButton block type="primary" @click="submitReport" :loading="submitting">提交上报</VanButton>
          </div>
        </div>
      </div>
    </Popup>

    <Popup v-model:show="showTaskPicker" position="bottom" :style="{ height: '75%' }" round>
      <div class="create-dialog">
        <div class="dialog-header">
          <div class="dialog-title">选择生产任务</div>
          <VanIcon name="cross" size="18" @click="showTaskPicker = false" />
        </div>
        <Search v-model="taskKeyword" placeholder="搜索任务号、生产计划号、产品" show-action @search="loadTaskOptions(true)" @clear="loadTaskOptions(true)">
          <template #action>
            <button type="button" class="task-search-button" @click="loadTaskOptions(true)">搜索</button>
          </template>
        </Search>
        <div class="dialog-content task-options">
          <button v-for="task in taskOptions" :key="task.id" type="button" class="task-option" @click="selectTask(task)">
            <strong>{{ task.code }}</strong>
            <span>生产计划：{{ task.planCode || '-' }}</span>
            <span>{{ [task.productCode, task.productName, task.specification].filter(Boolean).join(' · ') || '未指定产品' }}</span>
            <span v-if="task.processName">工序：{{ task.processName }}</span>
          </button>
          <Loading v-if="taskLoading" class="task-loading" size="20">加载任务中...</Loading>
          <VanButton v-if="taskLoadError" block plain @click="loadTaskOptions(taskOptions.length === 0)">任务加载失败，点击重试</VanButton>
          <Empty v-else-if="!taskLoading && !taskOptions.length" description="未找到生产任务，可更换关键词或不关联任务上报" />
          <VanButton v-if="!taskLoading && !taskLoadError && taskHasMore" block plain @click="loadTaskOptions(false)">加载更多任务</VanButton>
        </div>
      </div>
    </Popup>

    <!-- 类别选择器 -->
    <Popup v-model:show="showCategoryPicker" position="bottom" round>
      <Picker
        :columns="categoryOptions"
        @confirm="onCategoryConfirm"
        @cancel="showCategoryPicker = false"
      />
    </Popup>

    <!-- 严重程度选择器 -->
    <Popup v-model:show="showSeverityPicker" position="bottom" round>
      <Picker
        :columns="severityOptions"
        @confirm="onSeverityConfirm"
        @cancel="showSeverityPicker = false"
      />
    </Popup>

    <!-- 详情弹窗 -->
    <Popup v-model:show="showDetail" position="bottom" :style="{ height: '75%' }" round @closed="closeDetail">
      <Loading v-if="detailLoading" class="task-loading" size="20">详情加载中...</Loading>
      <div class="detail-dialog" v-if="detail">
        <div class="dialog-header">
          <div class="dialog-title">{{ detail.code }}</div>
          <VanIcon name="cross" size="18" @click="showDetail = false" />
        </div>
        <div class="dialog-content detail-content">
          <div class="detail-section">
            <div class="detail-row">
              <span class="detail-label">关联任务</span>
              <span class="detail-value">{{ detail.taskCode || '未关联（车间通用异常）' }}</span>
            </div>
            <template v-if="detail.taskId">
              <div class="detail-row">
                <span class="detail-label">生产计划</span>
                <span class="detail-value">{{ detail.planCode || '-' }}</span>
              </div>
              <div class="detail-row">
                <span class="detail-label">产品</span>
                <span class="detail-value">{{ [detail.productCode, detail.productName, detail.specification].filter(Boolean).join(' · ') || '-' }}</span>
              </div>
              <div v-if="detail.processName" class="detail-row">
                <span class="detail-label">工序</span>
                <span class="detail-value">{{ detail.processName }}</span>
              </div>
            </template>
            <div class="detail-row">
              <span class="detail-label">标题</span>
              <span class="detail-value">{{ detail.title }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">类别</span>
              <span class="detail-value">{{ categoryLabel[detail.category] }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">严重程度</span>
              <span class="severity-tag" :class="severityAccent(detail.severity)">{{ severityLabel[detail.severity] }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">状态</span>
              <span class="status-tag" :class="statusAccent(detail.status)">{{ statusLabel[detail.status] }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">上报人</span>
              <span class="detail-value">{{ detail.reporterName || '-' }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">位置</span>
              <span class="detail-value">{{ detail.location || '-' }}</span>
            </div>
            <div class="detail-row">
              <span class="detail-label">处理人</span>
              <span class="detail-value">{{ detail.assigneeName || '-' }}</span>
            </div>
          </div>
          <div class="detail-section">
            <div class="section-title">异常描述</div>
            <div class="description-text">{{ detail.description }}</div>
          </div>
          <div class="detail-section" v-if="detail.resolution">
            <div class="section-title">解决方案</div>
            <div class="description-text">{{ detail.resolution }}</div>
          </div>
          <div class="detail-section">
            <div class="section-title">现场图片</div>
            <AnomalyImages :images="detail.images || []" :editable="false" />
          </div>

          <!-- 操作按钮 -->
          <div
            class="detail-actions"
            v-if="
              canUpdateAnomaly &&
              (detail.status === 'open' || detail.status === 'processing' || detail.status === 'resolved')
            "
          >
            <template v-if="detail.status === 'open'">
              <Field
                v-model="assignedTo"
                type="digit"
                label="处理人ID"
                placeholder="请输入指派处理人用户ID"
                :disabled="submitting"
              />
              <VanButton
                block
                type="warning"
                @click="handleAssign"
                :loading="submitting"
              >指派处理</VanButton>
            </template>
            <template v-else-if="detail.status === 'processing'">
              <Field
                v-model="resolution"
                type="textarea"
                label="解决方案"
                placeholder="请输入解决方案"
                rows="2"
                :disabled="submitting"
              />
              <VanButton
                block
                type="success"
                @click="handleResolve"
                :loading="submitting"
              >确认解决</VanButton>
            </template>
            <template v-else-if="detail.status === 'resolved'">
              <VanButton
                block
                type="primary"
                plain
                @click="handleClose"
                :loading="submitting"
              >关闭异常</VanButton>
            </template>
          </div>
        </div>
      </div>
    </Popup>
  </div>
</template>

<script setup>
  import { ref, reactive, computed, onMounted } from 'vue'
  import {
    NavBar, Icon, PullRefresh, List, Empty, Popup, Field,
    Button as VanButton, Picker, Icon as VanIcon, Search, Loading, showToast
  } from 'vant'
  import { productionApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import dayjs from 'dayjs'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { extractApiData, extractApiList, extractApiTotal } from '@/utils/apiHelper'
  import { createIdempotencyKey } from '@/utils/idempotency'
  import AnomalyImages from '@/components/AnomalyImages.vue'

  const tryGetAuthStore = () => {
    try {
      return useAuthStore()
    } catch {
      return null
    }
  }

  const authStore = tryGetAuthStore()
  const canCreateAnomaly = computed(() =>
    authStore ? authStore.hasPermission(['production:anomaly', 'production:anomaly:create']) : true
  )
  const canUpdateAnomaly = computed(() =>
    authStore ? authStore.hasPermission(['production:anomaly', 'production:anomaly:update']) : true
  )

  // 状态/标签
  const categoryLabel = { quality: '质量', equipment: '设备', material: '物料', safety: '安全', process: '工艺', other: '其他' }
  const severityLabel = { low: '低', medium: '中', high: '高', critical: '紧急' }
  const statusLabel = { open: '待处理', processing: '处理中', resolved: '已解决', closed: '已关闭' }

  const categoryOptions = Object.entries(categoryLabel).map(([k, v]) => ({ text: v, value: k }))
  const severityOptions = Object.entries(severityLabel).map(([k, v]) => ({ text: v, value: k }))

  const statusTabs = [
    { label: '全部', value: '' },
    { label: '待处理', value: 'open' },
    { label: '处理中', value: 'processing' },
    { label: '已解决', value: 'resolved' },
  ]

  // 数据
  const list = ref([])
  const stats = ref({})
  const loading = ref(false)
  const finished = ref(false)
  const refreshing = ref(false)
  const page = ref(1)
  const activeStatus = ref('')

  const showCreate = ref(false)
  const showDetail = ref(false)
  const showCategoryPicker = ref(false)
  const showSeverityPicker = ref(false)
  const submitting = ref(false)
  const detail = ref(null)
  const detailLoading = ref(false)
  let detailVersion = 0
  const assignedTo = ref('')
  const resolution = ref('')
  let submittedReportFingerprint = ''
  let reportIdempotencyKey = ''
  const reportImages = ref(null)
  const selectedTask = ref(null)
  const showTaskPicker = ref(false)
  const taskKeyword = ref('')
  const taskOptions = ref([])
  const taskLoading = ref(false)
  const taskLoadError = ref(false)
  const taskHasMore = ref(false)
  let taskPage = 1
  let taskVersion = 0

  const form = reactive({
    title: '', category: 'quality', severity: 'medium', location: '', description: '',
  })

  const openTaskPicker = () => {
    if (submitting.value) return
    showTaskPicker.value = true
    loadTaskOptions(true)
  }
  const selectTask = task => {
    selectedTask.value = task
    showTaskPicker.value = false
  }
  const loadTaskOptions = async (reset = false) => {
    if (taskLoading.value && !reset) return
    const version = ++taskVersion
    const requestedPage = reset ? 1 : taskPage
    if (reset) taskOptions.value = []
    taskLoading.value = true
    taskLoadError.value = false
    try {
      const response = await productionApi.getAnomalyTaskOptions({ keyword: taskKeyword.value.trim(), page: requestedPage, pageSize: 20 })
      if (version !== taskVersion) return
      const items = extractApiList(response)
      taskOptions.value = reset ? items : [...taskOptions.value, ...items]
      const total = extractApiTotal(response)
      taskHasMore.value = total < 0 ? items.length === 20 : taskOptions.value.length < total
      taskPage = requestedPage + 1
    } catch {
      if (version === taskVersion) taskLoadError.value = true
    } finally {
      if (version === taskVersion) taskLoading.value = false
    }
  }

  // 样式映射
  const severityAccent = (s) => ({
    low: 'sev-low', medium: 'sev-medium', high: 'sev-high', critical: 'sev-critical'
  }[s] || 'sev-medium')

  const statusAccent = (s) => ({
    open: 'st-open', processing: 'st-processing', resolved: 'st-resolved', closed: 'st-closed'
  }[s] || 'st-open')

  const getCount = (status) => {
    if (!status) return (stats.value.open || 0) + (stats.value.processing || 0) + (stats.value.resolved || 0) + (stats.value.closed || 0)
    return stats.value[status] || 0
  }

  const formatTime = (d) => d ? dayjs(d).format('MM-DD HH:mm') : ''

  let anomalyListVersion = 0

  // 数据加载
  const loadData = async (isRefresh = false) => {
    const version = ++anomalyListVersion
    const requestedPage = isRefresh ? 1 : page.value
    if (isRefresh) {
      list.value = []
      page.value = 1
      finished.value = false
    }
    try {
      const params = { page: requestedPage, pageSize: 20 }
      if (activeStatus.value) params.status = activeStatus.value
      const res = await productionApi.getAnomalies(params)
      if (version !== anomalyListVersion) return
      const data = res.data || res
      const items = data.list || []

      if (isRefresh) {
        list.value = items
      } else {
        const known = new Set(list.value.map((row) => row.id))
        list.value.push(...items.filter((row) => row?.id == null || !known.has(row.id)))
      }
      const total = extractApiTotal(res, -1)
      finished.value =
        items.length === 0 || (total >= 0 ? list.value.length >= total : items.length < 20)
      page.value = requestedPage + 1
    } catch {
      if (version === anomalyListVersion) showToast('加载失败')
    } finally {
      if (version === anomalyListVersion) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  const loadStats = async () => {
    try {
      const res = await productionApi.getAnomalyStats()
      stats.value = res.data || res || {}
    } catch { /* silent */ }
  }

  const onLoad = () => { loading.value = true; loadData() }
  const onRefresh = () => { refreshing.value = true; loadData(true); loadStats() }

  // Picker 回调
  const onCategoryConfirm = ({ selectedOptions }) => {
    form.category = selectedOptions[0].value
    showCategoryPicker.value = false
  }
  const onSeverityConfirm = ({ selectedOptions }) => {
    form.severity = selectedOptions[0].value
    showSeverityPicker.value = false
  }

  // 提交上报
  const submitReport = async () => {
    if (submitting.value || !canCreateAnomaly.value) return
    if (!form.title?.trim()) return showToast('请填写标题')
    if (!form.description?.trim()) return showToast('请填写描述')
    submitting.value = true
    try {
      const images = await reportImages.value.uploadPending()
      const payload = {
        ...form,
        title: form.title.trim(),
        description: form.description.trim(),
        taskId: selectedTask.value?.id || null,
        images
      }
      const fingerprint = JSON.stringify(payload)
      if (fingerprint !== submittedReportFingerprint) {
        submittedReportFingerprint = fingerprint
        reportIdempotencyKey = createIdempotencyKey('anomaly-report')
      }
      await productionApi.createAnomaly({ ...payload, idempotencyKey: reportIdempotencyKey })
      submittedReportFingerprint = ''
      reportIdempotencyKey = ''
      showToast('上报成功')
      showCreate.value = false
      Object.assign(form, { title: '', description: '', location: '', category: 'quality', severity: 'medium' })
      selectedTask.value = null
      reportImages.value.reset()
      loadData(true)
      loadStats()
    } catch (err) {
      showToast(getApiErrorMessage(err, '上报失败'))
    } finally {
      submitting.value = false
    }
  }

  // 查看详情
  const viewDetail = async (item) => {
    const version = ++detailVersion
    detail.value = null
    assignedTo.value = ''
    resolution.value = ''
    showDetail.value = true
    detailLoading.value = true
    try {
      const response = await productionApi.getAnomalyById(item.id)
      if (version === detailVersion && showDetail.value) {
        const loaded = extractApiData(response)
        detail.value = loaded
        const defaultAssignee = loaded?.assignedTo ?? authStore?.user?.id
        assignedTo.value = defaultAssignee ? String(defaultAssignee) : ''
      }
    } catch (err) {
      if (version === detailVersion) {
        showToast(getApiErrorMessage(err, '详情加载失败'))
        showDetail.value = false
      }
    } finally {
      if (version === detailVersion) detailLoading.value = false
    }
  }
  const closeDetail = () => { detailVersion++; detail.value = null; detailLoading.value = false }

  // 指派处理 (open → processing)
  const handleAssign = async () => {
    if (submitting.value || !canUpdateAnomaly.value || !detail.value) return
    const targetUserId = Number(assignedTo.value)
    if (!Number.isSafeInteger(targetUserId) || targetUserId <= 0) {
      return showToast('请输入有效的处理人ID')
    }
    submitting.value = true
    try {
      await productionApi.assignAnomaly(detail.value.id, { assignedTo: targetUserId })
      showToast('已指派处理')
      showDetail.value = false
      loadData(true)
      loadStats()
    } catch (err) {
      showToast(getApiErrorMessage(err, '指派失败'))
    } finally {
      submitting.value = false
    }
  }

  // 解决 (processing → resolved)
  const handleResolve = async () => {
    if (submitting.value || !canUpdateAnomaly.value || !detail.value) return
    if (!resolution.value?.trim()) return showToast('请输入解决方案')
    submitting.value = true
    try {
      await productionApi.resolveAnomaly(detail.value.id, { resolution: resolution.value.trim() })
      showToast('已解决')
      showDetail.value = false
      loadData(true)
      loadStats()
    } catch (err) {
      showToast(getApiErrorMessage(err, '操作失败'))
    } finally {
      submitting.value = false
    }
  }

  // 关闭 (resolved → closed)
  const handleClose = async () => {
    if (submitting.value || !canUpdateAnomaly.value || !detail.value) return
    submitting.value = true
    try {
      await productionApi.closeAnomaly(detail.value.id)
      showToast('异常已关闭')
      showDetail.value = false
      loadData(true)
      loadStats()
    } catch (err) {
      showToast(getApiErrorMessage(err, '关闭失败'))
    } finally {
      submitting.value = false
    }
  }

  onMounted(() => { loadData(true); loadStats() })
</script>

<style lang="scss" scoped>
  .anomaly-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }

  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

  // 统计概览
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
      &.danger { color: var(--color-danger-text); }
      &.accent { color: var(--color-warning-text); }
      &.success { color: var(--ds-green-strong); }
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

  // 筛选标签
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
    &::-webkit-scrollbar { display: none; }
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
    transition: all 0.25s ease;
    cursor: pointer;

    .chip-text { font-weight: 500; }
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

  // 列表卡片
  .anomaly-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: 12px;
    margin-bottom: 10px;
    overflow: hidden;
    border: 1px solid var(--surface-border, var(--border-subtle));
    transition: all 0.2s ease;
    animation: fadeInUp 0.35s ease-out both;

    &:active {
      transform: scale(0.98);
    }
  }

  @keyframes fadeInUp {
    from { opacity: 0; transform: translateY(12px); }
    to { opacity: 1; transform: translateY(0); }
  }

  // 左侧色条（按严重程度）
  .card-accent {
    width: 4px;
    flex-shrink: 0;
    &.sev-low { background: linear-gradient(180deg, var(--text-secondary), var(--text-disabled)); }
    &.sev-medium { background: linear-gradient(180deg, var(--color-warning), var(--color-warning)); }
    &.sev-high { background: linear-gradient(180deg, #f97316, #ea580c); }
    &.sev-critical { background: linear-gradient(180deg, var(--color-danger), #dc2626); }
  }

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

  .item-code {
    font-size: 0.8125rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
  }

  // 严重程度标签
  .severity-tag {
    display: inline-flex;
    padding: 1px 8px;
    border-radius: 10px;
    font-size: 0.625rem;
    font-weight: 700;

    &.sev-low { background: rgba(148, 163, 184, 0.12); color: var(--text-secondary); }
    &.sev-medium { background: rgba(245, 158, 11, 0.12); color: var(--color-warning-text); }
    &.sev-high { background: rgba(249, 115, 22, 0.12); color: #f97316; }
    &.sev-critical { background: rgba(239, 68, 68, 0.15); color: var(--color-danger-text); }
  }

  // 状态标签
  .status-tag {
    display: inline-flex;
    padding: 1px 8px;
    border-radius: 10px;
    font-size: 0.625rem;
    font-weight: 700;

    &.st-open { background: rgba(239, 68, 68, 0.1); color: var(--color-danger-text); }
    &.st-processing { background: rgba(245, 158, 11, 0.12); color: var(--color-warning-text); }
    &.st-resolved { background: rgba(16, 185, 129, 0.12); color: var(--color-success-text); }
    &.st-closed { background: rgba(107, 114, 128, 0.1); color: var(--text-secondary); }
  }

  .item-title {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--text-primary);
    margin-bottom: 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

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

  .meta-time {
    font-size: 0.625rem;
    color: var(--text-disabled);
    font-family: var(--font-ui);
    flex-shrink: 0;
  }

  // 弹窗通用
  .create-dialog, .detail-dialog {
    height: 100%;
    display: flex;
    flex-direction: column;
  }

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
    overflow-y: auto;
    padding-bottom: env(safe-area-inset-bottom, 20px);
  }

  .form-actions {
    padding: 16px;
  }

  .task-context, .image-field {
    padding: 10px 16px;
    color: var(--text-secondary);
    font-size: 0.75rem;
    line-height: 1.6;
  }

  .task-context .van-button { margin-top: 6px; }
  .task-options { padding: 0 16px 20px; }
  .task-option {
    display: flex;
    flex-direction: column;
    gap: 4px;
    width: 100%;
    padding: 12px 0;
    border: 0;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    background: transparent;
    color: var(--text-secondary);
    text-align: left;
    font: inherit;
    font-size: 0.8125rem;
    overflow-wrap: anywhere;
  }
  .task-option strong { color: var(--text-primary); }
  .task-search-button { border: 0; background: transparent; color: var(--text-primary); font: inherit; }
  .task-loading { padding: 20px; text-align: center; }
  .linked-task { color: var(--text-secondary); font-size: 0.75rem; margin-bottom: 8px; }

  // 详情
  .detail-content {
    padding: 0;
  }

  .detail-section {
    padding: 12px 16px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
  }

  .detail-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 0;
  }

  .detail-label {
    font-size: 0.8125rem;
    color: var(--text-tertiary);
    flex-shrink: 0;
  }

  .detail-value {
    font-size: 0.8125rem;
    color: var(--text-primary);
    text-align: right;
    margin-left: 12px;
    overflow-wrap: anywhere;
  }

  .section-title {
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 8px;
  }

  .description-text {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    line-height: 1.5;
    white-space: pre-wrap;
  }

  .detail-actions {
    padding: 12px 16px;
  }
</style>
