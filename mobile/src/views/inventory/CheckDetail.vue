<!--
/**
 * CheckDetail.vue
 * @description 盘点单详情页面 — 暗色主题统一风格
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="盘点单详情" left-arrow @click-left="router.push('/inventory/check')" />

    <div class="content-wrapper" v-if="!loading && detail.id">
      <!-- 状态卡片 -->
      <div class="status-banner">
        <div class="status-icon-wrap" :class="getStatusAccent(detail.status)">
          <Icon :name="getStatusIcon(detail.status)" size="1.5rem" />
        </div>
        <div class="status-main">
          <div class="status-top-row">
            <span class="status-tag" :class="getStatusAccent(detail.status)">{{
              getStatusText(detail.status)
            }}</span>
            <span class="order-date" v-if="detail.checkDate">{{ detail.checkDate }}</span>
          </div>
          <span class="order-no">{{ detail.checkNo }}</span>
        </div>
      </div>

      <!-- 基本信息 -->
      <div class="section-header">基本信息</div>
      <div class="info-card">
        <div class="info-row">
          <span class="info-label">盘点类型</span>
          <span class="info-value">{{ getCheckTypeText(detail.checkType) }}</span>
        </div>
        <div class="info-row" v-if="detail.locationName || detail.warehouse">
          <span class="info-label">仓库/库区</span>
          <span class="info-value">{{ detail.locationName || detail.warehouse }}</span>
        </div>
        <div class="info-row">
          <span class="info-label">创建人</span>
          <span class="info-value">{{ detail.creatorName || detail.creator || '—' }}</span>
        </div>
        <div class="info-row" v-if="['pending', 'completed'].includes(detail.status)">
          <span class="info-label">盘点结果</span>
          <span class="info-value" :class="getResultClass(totalDifference)">
            {{ getResultText(totalDifference) }}
          </span>
        </div>
        <div class="info-row" v-if="detail.description">
          <span class="info-label">描述</span>
          <span class="info-value remark">{{ detail.description }}</span>
        </div>
        <div class="info-row" v-if="detail.remarks">
          <span class="info-label">备注</span>
          <span class="info-value remark">{{ detail.remarks }}</span>
        </div>
      </div>

      <!-- 物料明细 -->
      <div class="section-header">
        物料明细
        <span class="section-count">{{ detail.items ? detail.items.length : 0 }}</span>
      </div>

      <div v-if="!detail.items || detail.items.length === 0" class="empty-items">
        <Empty description="暂无物料明细" />
      </div>

      <div
        v-for="(item, index) in detail.items"
        :key="item.id || index"
        class="material-card"
        :style="{ animationDelay: `${index * 0.05}s` }"
      >
        <div class="card-accent" :class="getDiffAccent(item.bookQuantity, item.actualQuantity)"></div>
        <div class="card-body">
          <div class="mat-header">
            <div class="mat-title-area">
              <span class="mat-name">{{ item.materialName || '未知物料' }}</span>
              <span class="mat-code">{{ item.materialCode || '' }}</span>
            </div>
            <span class="diff-badge" :class="getDiffAccent(item.bookQuantity, item.actualQuantity)">
              {{ getDiffText(item.bookQuantity, item.actualQuantity) }}
            </span>
          </div>
          <div class="mat-details">
            <div class="detail-cell">
              <span class="detail-label">账面数量</span>
              <span class="detail-value">{{ item.bookQuantity ?? '—' }} {{ item.unitName || '' }}</span>
            </div>
            <div class="detail-cell">
              <span class="detail-label">实盘数量</span>
              <span class="detail-value highlight"
                >{{ item.actualQuantity ?? '未录入' }} {{ item.unitName || '' }}</span
              >
            </div>
          </div>
          <div class="mat-remark" v-if="item.remarks">
            <span class="remark-label">备注:</span> {{ item.remarks }}
          </div>
        </div>
      </div>
    </div>

    <!-- 加载中 -->
    <div class="loading-container" v-else-if="loading">
      <Loading size="24px" vertical color="var(--color-accent)">加载中...</Loading>
    </div>
    <!-- 空状态 -->
    <div class="empty-container" v-else>
      <Empty description="未找到盘点单信息" />
    </div>

    <!-- 底部操作栏 -->
    <div
      class="bottom-bar"
      v-permission="['inventory:check:update', 'inventory:stock:adjust']"
      v-if="
        detail.id &&
        (detail.status === 'draft' || detail.status === 'in_progress' || detail.status === 'pending')
      "
    >
      <template v-if="detail.status === 'draft'">
        <VanButton
          v-permission="'inventory:check:update'"
          type="default"
          round
          size="small"
          @click="router.push(`/inventory/check/${detail.id}/edit`)"
          style="flex: 1"
          >编辑</VanButton
        >
        <VanButton
          v-permission="'inventory:check:update'"
          type="primary"
          round
          size="small"
          @click="handleUpdateStatus('in_progress')"
          :loading="submitting"
          style="flex: 1"
          >开始盘点</VanButton
        >
      </template>
      <VanButton
        v-if="detail.status === 'in_progress'"
        v-permission="'inventory:check:update'"
        type="default"
        round
        size="small"
        @click="router.push(`/inventory/check/${detail.id}/edit`)"
        style="flex: 1"
        >录入实盘</VanButton
      >
      <VanButton
        v-if="detail.status === 'in_progress'"
        v-permission="'inventory:check:update'"
        type="primary"
        round
        size="small"
        style="flex: 1"
        :loading="submitting"
        @click="handleUpdateStatus('pending')"
        >完成盘点</VanButton
      >
      <VanButton
        v-if="detail.status === 'pending' && hasDifference && quantitiesComplete"
        v-permission="'inventory:stock:adjust'"
        type="warning"
        round
        block
        :loading="submitting"
        @click="handleAdjust"
        >调整库存</VanButton
      >
      <VanButton
        v-if="detail.status === 'pending' && !hasDifference && quantitiesComplete"
        v-permission="'inventory:check:update'"
        type="success"
        round
        block
        :loading="submitting"
        @click="handleUpdateStatus('completed')"
        >确认完成</VanButton
      >
    </div>
  </div>
</template>

<script setup>
  import { ref, computed, watch, onBeforeUnmount } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import {
    NavBar,
    Icon,
    Empty,
    Loading,
    Button as VanButton,
    showToast,
    showConfirmDialog
  } from 'vant'
  import { inventoryApi } from '@/api'
  import { buildCheckResultItems, checkItemDifference } from '@/utils/inventoryCheck'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const route = useRoute()
  const loading = ref(true)
  const submitting = ref(false)
  const detail = ref({})
  let detailRequest = 0
  let disposed = false
  const isCurrentOrder = id => !disposed && String(route.params.id) === String(id)

  const itemDifferences = computed(() => (detail.value.items || []).map(checkItemDifference))
  const quantitiesComplete = computed(() =>
    itemDifferences.value.length > 0 && itemDifferences.value.every((value) => value !== null)
  )
  const totalDifference = computed(() => quantitiesComplete.value
    ? itemDifferences.value.reduce((sum, value) => sum + value, 0)
    : null)
  const hasDifference = computed(() =>
    itemDifferences.value.some((value) => value !== null && Math.abs(value) > 0.000001)
  )

  const loadDetail = async () => {
    const id = route.params.id
    const request = ++detailRequest
    const isCurrent = () => isCurrentOrder(id) && request === detailRequest
    loading.value = true
    detail.value = {}
    try {
      const res = await inventoryApi.getCheckDetail(id)
      if (!isCurrent()) return
      detail.value = res?.data || {}
    } catch (e) {
      if (!isCurrent()) return
      console.error('获取盘点单详情失败:', e)
      showToast('加载失败')
    } finally {
      if (isCurrent()) loading.value = false
    }
  }

  const getStatusText = (s) =>
    ({
      draft: '草稿',
      in_progress: '进行中',
      pending: '待审核',
      completed: '已完成',
      cancelled: '已取消'
    })[s] || s
  const getStatusIcon = (s) =>
    ({ draft: 'edit', in_progress: 'clock-o', pending: 'todo-list', completed: 'checked', cancelled: 'close' })[s] ||
    'info-o'
  const getStatusAccent = (s) =>
    ({
      draft: 'status-draft',
      in_progress: 'status-progress',
      pending: 'status-progress',
      completed: 'status-completed',
      cancelled: 'status-cancelled'
    })[s] || ''
  const getCheckTypeText = (t) =>
    ({ cycle: '周期盘点', random: '随机盘点', full: '全面盘点', special: '专项盘点' })[t] ||
    t ||
    '—'
  const getResultText = (v) => v === null ? '实盘未完成' : !v
    ? (hasDifference.value ? '存在差异（净差异 0）' : '无差异')
    : v > 0 ? `盘盈 +${v}` : `盘亏 ${v}`
  const getResultClass = (v) => (!v ? '' : v > 0 ? 'text-profit' : 'text-loss')
  const getDiffText = (book, actual) => {
    const d = checkItemDifference({ bookQuantity: book, actualQuantity: actual })
    if (d === null) return '实盘未完成'
    return d > 0 ? `+${d}` : `${d}`
  }
  const getDiffAccent = (book, actual) => {
    const d = checkItemDifference({ bookQuantity: book, actualQuantity: actual })
    if (d === null) return 'accent-neutral'
    return d > 0 ? 'accent-green' : d < 0 ? 'accent-red' : 'accent-neutral'
  }

  const handleUpdateStatus = async (newStatus) => {
    if (submitting.value || loading.value || !detail.value?.id) return
    const id = detail.value.id
    submitting.value = true
    try {
      const resultItems = ['pending', 'completed'].includes(newStatus)
        ? buildCheckResultItems(detail.value.items) : null
      if (newStatus === 'completed' && hasDifference.value) {
        showToast('盘点存在差异，请先调整库存')
        return
      }
      await showConfirmDialog({
        title: '确认操作',
        message: `确定要将状态更新为"${getStatusText(newStatus)}"吗？`
      })
      if (!isCurrentOrder(id)) return
      if (newStatus === 'pending') {
        await inventoryApi.submitCheckResult(id, { items: resultItems })
      } else {
        await inventoryApi.updateCheckStatus(id, newStatus)
      }
      if (!isCurrentOrder(id)) return
      showToast('状态更新成功')
      await loadDetail()
    } catch (e) {
      if (isCurrentOrder(id) && e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '操作失败'))
    } finally {
      submitting.value = false
    }
  }

  const handleAdjust = async () => {
    if (submitting.value || loading.value || !detail.value?.id) return
    const id = detail.value.id
    submitting.value = true
    try {
      buildCheckResultItems(detail.value.items)
      await showConfirmDialog({ title: '调整库存', message: '确定要根据盘点结果调整库存吗？' })
      if (!isCurrentOrder(id)) return
      await inventoryApi.adjustInventory(id)
      if (!isCurrentOrder(id)) return
      showToast('调整已提交，待财务审核后更新正式库存')
      await loadDetail()
    } catch (e) {
      if (isCurrentOrder(id) && e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '操作失败'))
    } finally {
      submitting.value = false
    }
  }

  watch(() => route.params.id, loadDetail, { immediate: true })
  onBeforeUnmount(() => { disposed = true; detailRequest += 1 })
</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-fixed-control-space);
  }
  .content-wrapper {
    padding: 0 12px var(--app-fixed-control-space);
  }

  .status-banner {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 72px;
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px;
    margin: 8px 0 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }
  .status-icon-wrap {
    width: 48px;
    height: 48px;
    border-radius: 14px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    &.status-draft {
      background: rgba(148, 163, 184, 0.15);
      color: var(--text-secondary);
    }
    &.status-progress {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.status-completed {
      background: rgba(16, 185, 129, 0.12);
      color: var(--color-success-text);
    }
    &.status-cancelled {
      background: rgba(239, 68, 68, 0.1);
      color: var(--color-danger-text);
    }
  }
  .status-main {
    flex: 1;
    min-width: 0;
  }
  .status-top-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
  }
  .status-tag {
    display: inline-flex;
    padding: 2px 10px;
    border-radius: 10px;
    font-size: 0.75rem;
    font-weight: 700;
    &.status-draft {
      background: rgba(148, 163, 184, 0.12);
      color: var(--text-secondary);
    }
    &.status-progress {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.status-completed {
      background: rgba(16, 185, 129, 0.12);
      color: var(--color-success-text);
    }
    &.status-cancelled {
      background: rgba(239, 68, 68, 0.1);
      color: var(--color-danger-text);
    }
  }
  .order-date {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .order-no {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
  }

  .section-header {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.8125rem;
    font-weight: 700;
    color: var(--text-secondary);
    margin: 16px 4px 8px;
  }
  .section-count {
    min-width: 18px;
    height: 18px;
    line-height: 18px;
    text-align: center;
    font-size: 0.625rem;
    font-weight: 700;
    border-radius: 9px;
    background: var(--color-warning);
    color: var(--text-primary);
    padding: 0 5px;
  }

  .info-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 4px 0;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .info-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    padding: 10px 16px;
    &:not(:last-child) {
      border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    }
  }
  .info-label {
    font-size: 0.8125rem;
    color: var(--text-tertiary);
    flex-shrink: 0;
    min-width: 70px;
  }
  .info-value {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-primary);
    text-align: right;
    flex: 1;
    &.remark {
      color: var(--text-secondary);
      font-size: 0.75rem;
    }
    &.text-profit {
      color: var(--color-success-text);
      font-weight: 700;
    }
    &.text-loss {
      color: var(--color-danger-text);
      font-weight: 700;
    }
  }

  .empty-items {
    padding: 30px 0;
  }

  .material-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: 12px;
    margin-bottom: 10px;
    overflow: hidden;
    border: 1px solid var(--surface-border, var(--border-subtle));
    animation: fadeInUp 0.35s ease-out both;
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
  .card-accent {
    width: 4px;
    flex-shrink: 0;
    &.accent-green {
      background: linear-gradient(180deg, var(--color-success), var(--ds-green-strong));
    }
    &.accent-red {
      background: linear-gradient(180deg, var(--color-danger), var(--color-danger));
    }
    &.accent-neutral {
      background: linear-gradient(180deg, var(--text-secondary), var(--text-disabled));
    }
  }
  .card-body {
    flex: 1;
    padding: 12px 14px;
    min-width: 0;
  }
  .mat-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 8px;
  }
  .mat-title-area {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }
  .mat-name {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mat-code {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    font-family: var(--font-ui);
    flex-shrink: 0;
  }
  .diff-badge {
    padding: 2px 10px;
    border-radius: 10px;
    font-size: 0.75rem;
    font-weight: 800;
    flex-shrink: 0;
    font-family: var(--font-ui);
    &.accent-green {
      background: rgba(16, 185, 129, 0.12);
      color: var(--color-success-text);
    }
    &.accent-red {
      background: rgba(239, 68, 68, 0.12);
      color: var(--color-danger-text);
    }
    &.accent-neutral {
      background: rgba(148, 163, 184, 0.1);
      color: var(--text-secondary);
    }
  }
  .mat-details {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 6px;
    padding-top: 8px;
    border-top: 1px solid var(--surface-border, var(--border-subtle));
  }
  .detail-cell {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .detail-label {
    font-size: 0.625rem;
    color: var(--text-tertiary);
  }
  .detail-value {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-primary);
    &.highlight {
      color: var(--color-warning-text);
      font-weight: 700;
    }
  }
  .mat-remark {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px dashed var(--surface-border, var(--border-subtle));
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    .remark-label {
      font-weight: 600;
    }
  }

  .loading-container,
  .empty-container {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 80px 20px;
  }
  .bottom-bar {
    position: fixed;
    bottom: 0;
    left: 0;
    right: 0;
    padding: 12px 16px;
    padding-bottom: var(--app-fixed-control-padding-bottom);
    background: var(--bg-secondary);
    border-top: 1px solid var(--surface-border, var(--border-subtle));
    z-index: 40;
    display: flex;
    gap: 8px;
  }
</style>
