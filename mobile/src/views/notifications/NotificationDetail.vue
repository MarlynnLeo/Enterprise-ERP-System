<!--
/**
 * NotificationDetail.vue - 消息详情
 * @description 消息通知详情查看页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <div class="notification-detail-page">
    <NavBar title="消息详情" left-arrow @click-left="$router.go(-1)" />

    <div v-if="loading" class="loading-container">
      <Loading size="24" />
      <span>加载中...</span>
    </div>

    <div v-else-if="notification" class="content-container">
      <!-- 消息头部 -->
      <div class="detail-header">
        <div class="type-badge" :class="notification.type">
          <Icon :name="getTypeIcon(notification.type)" size="20" />
        </div>
        <div class="header-info">
          <div class="detail-title">{{ notification.title }}</div>
          <div class="detail-meta">
            <span>{{ notification.sender || '系统通知' }}</span>
            <span class="separator">·</span>
            <span>{{ formatTime(notification.createdAt) }}</span>
          </div>
        </div>
      </div>

      <!-- 消息正文 -->
      <div class="detail-body">
        <div class="message-content">{{ notification.content || notification.message || '暂无详细内容' }}</div>
      </div>

      <!-- 关联信息 -->
      <div v-if="notification.sourceType || notification.relatedType" class="related-info">
        <Cell
          :title="getRelatedLabel(notification.sourceType || notification.relatedType)"
          :value="notification.sourceId || notification.relatedId"
          is-link
          @click="navigateToRelated"
        />
      </div>

      <!-- 操作按钮 -->
      <div class="detail-actions">
        <Button v-if="!notification.isRead" type="primary" block round :loading="actionBusy" @click="markAsRead">
          标记为已读
        </Button>
        <Button
          v-permission="'system:notifications:delete'"
          type="default"
          block
          round
          :disabled="actionBusy"
          @click="deleteNotification"
        >
          删除消息
        </Button>
      </div>
    </div>

    <div v-else class="empty-container">
      <Empty :description="loadError ? '加载失败，请重试' : '消息不存在或已被删除'">
        <Button v-if="loadError" type="primary" @click="loadNotification">重试</Button>
      </Empty>
    </div>
  </div>
</template>

<script setup>
  import { ref, watch, onBeforeUnmount } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { NavBar, Icon, Cell, Button, Loading, Empty, showToast, showConfirmDialog } from 'vant'
  import { systemApi } from '@/api'
  import { navigateMobileDeepLink } from '@/utils/deepLink'
  import { extractApiData } from '@/utils/apiHelper'

  const route = useRoute()
  const router = useRouter()

  const loading = ref(true)
  const notification = ref(null)
  const loadError = ref(false)
  const actionBusy = ref(false)
  let requestId = 0
  let disposed = false
  onBeforeUnmount(() => { disposed = true; requestId++ })

  const getTypeIcon = (type) => {
    const icons = {
      system: 'setting-o',
      approval: 'todo-list-o',
      alert: 'warning-o',
      task: 'calendar-o',
      message: 'chat-o'
    }
    return icons[type] || 'bell'
  }

  const getRelatedLabel = (type) => {
    const labels = {
      order: '关联订单',
      sales_order: '关联销售订单',
      purchase_order: '关联采购订单',
      task: '关联任务',
      production_task: '关联生产任务',
      production_plan: '关联生产计划',
      inspection: '关联检验',
      incoming_inspection: '关联来料检验',
      process_inspection: '关联过程检验',
      final_inspection: '关联成品检验',
      nonconformance: '关联不合格',
      approval: '关联审批',
      workflow: '关联审批',
      workflow_instance: '关联审批',
      material: '关联物料',
      inventory_inbound: '关联入库单',
      inventory_outbound: '关联出库单',
      ar_invoice: '关联应收发票',
      ap_invoice: '关联应付发票',
      equipment: '关联设备',
      leave: '关联请假',
    }
    return labels[type] || labels[String(type || '').toLowerCase()] || '关联内容'
  }

  const formatTime = (dateStr) => {
    if (!dateStr) return ''
    const d = new Date(dateStr)
    if (isNaN(d.getTime())) return dateStr
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  }

  const loadNotification = async () => {
    const request = ++requestId
    const id = route.params.id
    notification.value = null
    loadError.value = false
    loading.value = true
    try {
      const response = await systemApi.getNotificationDetail(id)
      if (disposed || request !== requestId) return
      notification.value = extractApiData(response, null)
    } catch {
      if (disposed || request !== requestId) return
      loadError.value = true
      notification.value = null
    } finally {
      if (request === requestId) loading.value = false
    }
  }

  const markAsRead = async () => {
    if (actionBusy.value || loading.value || !notification.value?.id) return
    const current = notification.value
    const request = requestId
    actionBusy.value = true
    try {
      await systemApi.markNotificationRead(current.id)
      if (disposed || request !== requestId) return
      current.isRead = true
      showToast('已标记为已读')
    } catch { if (!disposed && request === requestId) showToast('操作失败') }
    finally { actionBusy.value = false }
  }

  const deleteNotification = async () => {
    if (actionBusy.value || loading.value || !notification.value?.id) return
    const current = notification.value
    const request = requestId
    actionBusy.value = true
    try {
      await showConfirmDialog({ title: '删除消息', message: '确定删除当前消息吗？' })
      if (disposed || request !== requestId) return
      await systemApi.deleteNotification(current.id)
      if (disposed || request !== requestId) return
      showToast('已删除')
      router.back()
    } catch (error) { if (!disposed && request === requestId && !['cancel', 'close'].includes(error)) showToast('删除失败') }
    finally { actionBusy.value = false }
  }

  const navigateToRelated = () => {
    const n = notification.value
    if (!n) return
    const type = n.sourceType || n.relatedType || n.bizType || n.entityType
    const id = n.sourceId || n.relatedId || n.bizId || n.entityId
    const link = n.link || n.actionUrl || n.url || n.meta?.link
    navigateMobileDeepLink(router, showToast, type, id, {
      link,
      linkParams: n.linkParams ?? n.link_params
    })
  }

  watch(() => route.params.id, loadNotification, { immediate: true })
</script>

<style scoped>
  .notification-detail-page {
    min-height: 100%;
    background-color: var(--bg-primary);
  }

  .loading-container {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    padding: 60px 0;
    gap: 12px;
    color: var(--text-secondary);
  }

  .content-container {
    padding: 16px;
  }

  .detail-header {
    display: flex;
    align-items: flex-start;
    gap: 12px;
    margin-bottom: 20px;
  }

  .type-badge {
    padding: 10px;
    border-radius: 12px;
    background: var(--bg-secondary);
  }
  .type-badge.system { color: var(--color-info-text); }
  .type-badge.approval { color: var(--color-warning-text); }
  .type-badge.alert { color: var(--color-error-text); }
  .type-badge.task { color: var(--color-success-text); }

  .header-info {
    flex: 1;
  }

  .detail-title {
    font-size: 1.125rem;
    font-weight: 600;
    color: var(--text-primary);
    margin-bottom: 6px;
    line-height: 1.4;
  }

  .detail-meta {
    font-size: 0.8rem;
    color: var(--text-secondary);
  }
  .detail-meta .separator {
    margin: 0 6px;
  }

  .detail-body {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 16px;
    margin-bottom: 16px;
  }

  .message-content {
    font-size: 0.9375rem;
    color: var(--text-primary);
    line-height: 1.6;
    white-space: pre-wrap;
  }

  .related-info {
    margin-bottom: 16px;
    border-radius: 12px;
    overflow: hidden;
  }

  .detail-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
    margin-top: 24px;
  }

  .empty-container {
    padding: 60px 0;
  }
</style>
