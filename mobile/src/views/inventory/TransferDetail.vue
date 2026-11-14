<!--
/**
 * TransferDetail.vue
 * @description 调拨单详情页面 — 与出库/入库详情统一风格，字段与后端对齐
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="调拨单详情" left-arrow @click-left="router.back()" />

    <div class="content-wrapper" v-if="detail">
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
            <span class="order-date">{{ formatDate(detail.createdAt) }}</span>
          </div>
          <span class="order-no">{{ detail.transferNo }}</span>
        </div>
      </div>

      <!-- 调拨路线 -->
      <div class="route-card">
        <div class="route-side">
          <span class="route-label">调出仓库</span>
          <span class="route-name from">{{ detail.fromLocationName || '—' }}</span>
        </div>
        <div class="route-arrow">
          <Icon name="arrow" size="20" color="var(--text-tertiary)" />
        </div>
        <div class="route-side">
          <span class="route-label">调入仓库</span>
          <span class="route-name to">{{ detail.toLocationName || '—' }}</span>
        </div>
      </div>

      <!-- 基本信息 -->
      <div class="section-header">基本信息</div>
      <div class="info-card">
        <div class="info-row">
          <span class="info-label">调拨日期</span>
          <span class="info-value">{{ detail.transferDate || '—' }}</span>
        </div>
        <div class="info-row">
          <span class="info-label">创建人</span>
          <span class="info-value">{{ detail.creatorName || detail.creator || '—' }}</span>
        </div>
        <div class="info-row" v-if="detail.remarks || detail.remark">
          <span class="info-label">备注</span>
          <span class="info-value remark">{{ detail.remarks || detail.remark }}</span>
        </div>
      </div>

      <!-- 物料明细 -->
      <div class="section-header">
        物料明细
        <span class="section-count">{{ detail.items ? detail.items.length : 0 }}</span>
      </div>

      <div
        v-for="(item, index) in detail.items"
        :key="item.id || index"
        class="material-card"
        :style="{ animationDelay: `${index * 0.05}s` }"
      >
        <div class="card-accent accent-purple"></div>
        <div class="card-body">
          <div class="material-header">
            <div class="material-title-area">
              <span class="material-name">{{ item.materialName || '未知物料' }}</span>
              <span class="material-code">{{ item.materialCode || '' }}</span>
            </div>
            <span class="material-qty"
              >{{ item.quantity }} <span class="qty-unit">{{ item.unitName || '' }}</span></span
            >
          </div>
          <div class="material-spec" v-if="item.specification">{{ item.specification }}</div>
        </div>
      </div>

      <div v-if="!detail.items || detail.items.length === 0" class="empty-items">
        <Empty description="暂无物料明细" />
      </div>
    </div>

    <!-- 加载中 -->
    <div class="loading-container" v-else-if="loading">
      <Loading size="24px" vertical color="var(--color-accent)">加载中...</Loading>
    </div>
    <!-- 空状态 -->
    <div class="empty-container" v-else>
      <Empty description="未找到调拨单信息" />
      <VanButton size="small" type="primary" plain @click="fetchDetail" style="margin-top: 12px"
        >重试</VanButton
      >
    </div>

    <!-- 底部操作栏 -->
    <div
      class="bottom-bar"
      v-if="detail && ['draft', 'pending', 'approved'].includes(detail.status)"
    >
      <VanButton
        v-if="detail.status === 'draft'"
        v-permission="'inventory:transfer:update'"
        type="primary"
        block
        round
        :loading="submitting"
        @click="handleSubmit"
        >提交审批</VanButton
      >
      <VanButton
        v-if="['pending', 'approved'].includes(detail.status)"
        v-permission="'inventory:transfer:update'"
        type="warning"
        block
        round
        :loading="submitting"
        @click="handleComplete"
        >执行调拨</VanButton
      >
    </div>
  </div>
</template>

<script setup>
  import { ref, watch, onBeforeUnmount } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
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
  import dayjs from 'dayjs'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const route = useRoute()
  const router = useRouter()
  const loading = ref(true)
  const submitting = ref(false)
  const detail = ref(null)
  let detailRequest = 0
  let disposed = false
  const isCurrentOrder = id => !disposed && String(route.params.id) === String(id)

  const fetchDetail = async () => {
    const id = route.params.id
    const request = ++detailRequest
    const isCurrent = () => isCurrentOrder(id) && request === detailRequest
    loading.value = true
    detail.value = null
    try {
      const res = await inventoryApi.getTransferDetail(id)
      if (!isCurrent()) return
      detail.value = res.data || res
    } catch (e) {
      if (!isCurrent()) return
      console.error('获取调拨单详情失败:', e)
      showToast('加载失败')
    } finally {
      if (isCurrent()) loading.value = false
    }
  }

  const formatDate = (d) => (d ? dayjs(d).format('YYYY-MM-DD HH:mm') : '—')
  const getStatusText = (s) =>
    ({
      draft: '草稿',
      pending: '待审批',
      approved: '已批准',
      completed: '已完成',
      cancelled: '已取消'
    })[s] || s
  const getStatusIcon = (s) =>
    ({
      draft: 'edit',
      pending: 'clock-o',
      approved: 'passed',
      completed: 'checked',
      cancelled: 'close'
    })[s] || 'info-o'
  const getStatusAccent = (s) =>
    ({
      draft: 'status-draft',
      pending: 'status-pending',
      approved: 'status-approved',
      completed: 'status-completed',
      cancelled: 'status-cancelled'
    })[s] || ''

  const handleSubmit = async () => {
    if (submitting.value || loading.value || !detail.value?.id) return
    const id = detail.value.id
    submitting.value = true
    try {
      await showConfirmDialog({ title: '提交审批', message: '确定要提交该调拨单审批吗？' })
      if (!isCurrentOrder(id)) return
      await inventoryApi.updateTransferStatus(id, 'pending')
      if (!isCurrentOrder(id)) return
      showToast({ type: 'success', message: '已提交' })
      await fetchDetail()
    } catch (e) {
      if (isCurrentOrder(id) && e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '操作失败'))
    } finally {
      submitting.value = false
    }
  }

  const handleComplete = async () => {
    if (submitting.value || loading.value || !detail.value?.id) return
    const id = detail.value.id
    submitting.value = true
    try {
      await showConfirmDialog({
        title: '执行调拨',
        message: '确认执行该调拨单并提交财务审核？审核通过后将更新正式库存。'
      })
      if (!isCurrentOrder(id)) return
      await inventoryApi.updateTransferStatus(id, 'completed')
      if (!isCurrentOrder(id)) return
      showToast({ type: 'success', message: '调拨已提交，待财务审核后更新正式库存' })
      await fetchDetail()
    } catch (e) {
      if (isCurrentOrder(id) && e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '操作失败'))
    } finally {
      submitting.value = false
    }
  }

  watch(() => route.params.id, fetchDetail, { immediate: true })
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
    &.status-pending {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.status-approved {
      background: rgba(59, 130, 246, 0.12);
      color: var(--color-primary-text);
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
    &.status-pending {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.status-approved {
      background: rgba(59, 130, 246, 0.12);
      color: var(--color-primary-text);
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
    font-family: var(--font-ui);
  }
  .order-no {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
  }

  // 调拨路线卡片
  .route-card {
    display: flex;
    align-items: center;
    min-height: 72px;
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px;
    margin: 8px 0 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }
  .route-side {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 4px;
  }
  .route-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .route-name {
    font-size: 0.9375rem;
    font-weight: 700;
    &.from {
      color: var(--color-danger-text);
    }
    &.to {
      color: var(--color-success-text);
    }
  }
  .route-arrow {
    padding: 0 8px;
    flex-shrink: 0;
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
    background: var(--ds-purple);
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
    &.accent-purple {
      background: linear-gradient(180deg, var(--ds-purple), var(--ds-purple-strong));
    }
  }
  .card-body {
    flex: 1;
    padding: 12px 14px;
    min-width: 0;
  }
  .material-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 4px;
  }
  .material-title-area {
    display: flex;
    align-items: baseline;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }
  .material-name {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .material-code {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    font-family: var(--font-ui);
    flex-shrink: 0;
  }
  .material-qty {
    font-size: 0.875rem;
    font-weight: 800;
    color: var(--module-purple-text);
    flex-shrink: 0;
    font-family: var(--font-ui);
    .qty-unit {
      font-size: 0.625rem;
      font-weight: 500;
      opacity: 0.7;
    }
  }
  .material-spec {
    font-size: 0.75rem;
    color: var(--text-tertiary);
  }

  .empty-items {
    padding: 30px 0;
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
  }
</style>
