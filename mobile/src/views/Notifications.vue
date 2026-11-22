<!--
/**
 * Notifications.vue
 * @description 移动端应用文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="notifications-page">
    <NavBar title="消息通知" left-arrow @click-left="$router.go(-1)">
      <template #right>
        <div class="nav-right-btns">
          <Icon name="chat-o" size="20" @click="$router.push('/chat')" />

        </div>
      </template>
    </NavBar>

    <div class="content-container">
      <!-- 消息统计 -->
      <div class="message-stats">
        <div class="stats-item" @click="filterByType('all')">
          <div class="stats-number">{{ totalCount }}</div>
          <div class="stats-label">当前筛选总数</div>
        </div>
        <div class="stats-item" @click="filterByType('unread')">
          <div class="stats-number unread">{{ unreadCount }}</div>
          <div class="stats-label">已加载未读</div>
        </div>
        <div class="stats-item" @click="filterByType('urgent')">
          <div class="stats-number urgent">{{ urgentCount }}</div>
          <div class="stats-label">已加载紧急</div>
        </div>
      </div>

      <!-- 消息类型筛选 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="filter in messageFilters"
            :key="filter.key"
            class="filter-chip"
            :class="{ active: activeFilter === filter.key }"
            @click="selectFilter(filter.key)"
          >
            <Icon :name="filter.icon" size="14" />
            <span class="chip-text">{{ filter.label }}</span>
          </div>
        </div>
      </div>

      <!-- 操作栏 -->
      <div class="action-bar" v-if="filteredMessages.length > 0">
        <div class="action-left">
          <Checkbox :disabled="batchBusy" v-model="selectAll" @change="handleSelectAll">全选</Checkbox>
        </div>
        <div class="action-right">
          <Button size="small" type="default" @click="markAsRead" :disabled="batchBusy || selectedMessages.length === 0">
            标记已读
          </Button>
          <Button
            v-permission="'system:notifications:delete'"
            size="small"
            type="danger"
            @click="deleteMessages"
            :disabled="batchBusy || selectedMessages.length === 0"
          >
            删除
          </Button>
        </div>
      </div>

      <!-- 消息列表 -->
      <div class="message-list">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <List
            v-model:loading="loading"
            v-model:error="error"
            error-text="加载失败，点击重试"
            :finished="finished"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="message in filteredMessages"
              :key="message.id"
              class="message-item"
              :class="{ unread: !message.read, selected: selectedMessages.includes(message.id) }"
              @click="viewMessage(message)"
            >
              <div class="message-checkbox" @click.stop>
                <Checkbox :disabled="batchBusy" v-model="selectedMessages" :name="message.id" />
              </div>

              <div class="message-icon">
                <Icon :name="getMessageIcon(message.type)" size="20" :color="getMessageColor(message.type)" />
                <div class="priority-badge" v-if="message.priority === 'urgent'"></div>
              </div>

              <div class="message-content">
                <div class="message-header">
                  <div class="message-title">{{ message.title }}</div>
                  <div class="message-time">{{ formatTime(message.createdAt) }}</div>
                </div>

                <div class="message-body">
                  <div class="message-text">{{ message.content }}</div>
                  <div class="message-meta" v-if="message.meta">
                    <div class="meta-item" v-for="(value, key) in message.meta" :key="key">
                      <span class="meta-label">{{ key }}:</span>
                      <span class="meta-value">{{ value }}</span>
                    </div>
                  </div>
                </div>

                <div class="message-actions" v-if="message.actions">
                  <Button
                    v-for="action in message.actions"
                    :key="action.key"
                    size="mini"
                    :type="action.type || 'default'"
                    @click.stop="handleAction(message, action)"
                  >
                    {{ action.label }}
                  </Button>
                </div>
              </div>

              <div class="message-status">
                <div class="read-indicator" v-if="!message.read"></div>
                <Icon name="arrow" size="12" color="var(--text-disabled)" />
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>

      <!-- 空状态 -->
      <div class="empty-messages" v-if="filteredMessages.length === 0 && !loading && !error">
        <Empty description="暂无消息">
          <Button type="primary" size="small" @click="onRefresh">
            刷新
          </Button>
        </Empty>
      </div>
    </div>


  </div>
</template>

<script setup>
// KeepAlive 需要组件名称
defineOptions({ name: 'Notifications' })

import { ref, computed, watch, onMounted, onActivated, onBeforeUnmount } from 'vue';
import { useRouter } from 'vue-router';
import {
  NavBar, Icon, Checkbox, Button, PullRefresh, List, Empty,
  showToast, showConfirmDialog
} from 'vant';
import { systemApi } from '@/api';
import { navigateMobileDeepLink } from '@/utils/deepLink';
import { usePagination } from '@/composables/usePagination';
import { useNotificationSummary } from '@/composables/useNotificationSummary';
import { extractApiPaginated } from '@/utils/apiHelper';

const router = useRouter();

const selectedMessages = ref([]);
const selectAll = ref(false);
const activeFilter = ref('all');
const batchBusy = ref(false);
let disposed = false;
onBeforeUnmount(() => { disposed = true; });
const { list: messages, loading, finished, refreshing, error, total: responseTotal,
  onLoad: loadPage, onRefresh: resetPage } = usePagination(async params => {
    const parsed = extractApiPaginated(await systemApi.getNotifications(params), { totalFallback: -1 });
    const list = parsed.list.map(item => {
      let meta = item.meta || item.metadata;
      if (typeof meta === 'string') { try { meta = JSON.parse(meta); } catch { meta = null; } }
      return { ...item, type: item.type === 'alert' ? 'exception' : item.type,
        read: [true, 1, '1'].includes(item.read ?? item.isRead),
        priority: item.priority === 'urgent' || Number(item.priority) === 2 ? 'urgent' : 'normal',
        meta, actions: item.actions || meta?.actions };
    });
    return { data: { list, total: parsed.total } };
  }, { immediate: false });
const messageFilters = computed(() => [
  { key: 'all', label: '全部', icon: 'records' },
  { key: 'task', label: '任务', icon: 'todo-list-o' },
  { key: 'approval', label: '审批', icon: 'passed' },
  { key: 'exception', label: '异常', icon: 'warning-o' },
  { key: 'system', label: '系统', icon: 'setting-o' }
]);
const totalCount = computed(() => responseTotal.value >= 0 ? responseTotal.value : '--');
const unreadCount = computed(() => messages.value.filter(m => !m.read).length);
const urgentCount = computed(() => messages.value.filter(m => m.priority === 'urgent').length);
const filteredMessages = computed(() => [...messages.value]);

// 获取消息图标
const getMessageIcon = (type) => {
  const iconMap = {
    'task': 'todo-list-o',
    'approval': 'passed',
    'exception': 'warning-o',
    'system': 'setting-o'
  };
  return iconMap[type] || 'bell';
};

// 获取消息颜色
const getMessageColor = (type) => {
  const colorMap = {
    'task': '#5E7BF6',
    'approval': 'var(--color-success)',
    'exception': 'var(--color-error)',
    'system': 'var(--color-warning)'
  };
  return colorMap[type] || 'var(--text-disabled)';
};

// 格式化时间
const formatTime = (timestamp) => {
  const date = new Date(timestamp);
  const now = new Date();
  const diff = now - date;

  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return `${Math.floor(diff / 60000)}分钟前`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)}小时前`;
  if (diff < 604800000) return `${Math.floor(diff / 86400000)}天前`;
  return date.toLocaleDateString('zh-CN');
};

const query = () => ({
  type: activeFilter.value === 'exception' ? 'exception,alert' : ['all', 'unread', 'urgent'].includes(activeFilter.value) ? undefined : activeFilter.value,
  isRead: activeFilter.value === 'unread' ? false : undefined,
  priority: activeFilter.value === 'urgent' ? 2 : undefined
});
const loadMessages = (refresh = false) => refresh ? resetPage(query()) : loadPage(query());
const onLoad = () => loadMessages();
const onRefresh = () => loadMessages(true);
const selectFilter = filter => {
  if (batchBusy.value) return;
  const next = filter || 'all';
  if (next === activeFilter.value) return;
  activeFilter.value = next;
};
const filterByType = selectFilter;
watch(activeFilter, () => { selectedMessages.value = []; selectAll.value = false; loadMessages(true); });
const handleSelectAll = checked => { if (!batchBusy.value) selectedMessages.value = checked ? filteredMessages.value.map(item => item.id) : []; };
const viewMessage = async message => {
  if (batchBusy.value) return;
  batchBusy.value = true;
  try {
    if (!message.read) { await systemApi.markNotificationRead(message.id); if (!disposed) { message.read = true; void refreshNotificationSummary({ force: true }); } }
  } catch { if (!disposed) showToast('标记已读失败，可在详情中重试'); }
  finally { batchBusy.value = false; }
  if (!disposed) router.push(`/system/notifications/${message.id}`);
};

const resolveMessageTarget = (message) => {
  const type =
    message.sourceType ||
    message.relatedType ||
    message.bizType ||
    (message.type === 'approval' ? 'approval' : message.type === 'task' ? 'task' : null);
  const id =
    message.sourceId ||
    message.relatedId ||
    message.bizId ||
    message.meta?.taskId ||
    message.meta?.instanceId ||
    message.meta?.任务ID ||
    message.meta?.订单ID;
  const link = message.link || message.actionUrl || message.meta?.link;
  return { type, id, link };
};

const handleAction = async (message, action) => {
  if (disposed || batchBusy.value) return;
  try {
    switch (action.key) {
      case 'view': {
        const { type, id, link } = resolveMessageTarget(message);
        if (type || link) {
          navigateMobileDeepLink(router, showToast, type, id, { link });
        } else {
          router.push(`/system/notifications/${message.id}`);
        }
        break;
      }
      case 'complete': {
        const taskId = message.sourceId || message.meta?.任务ID || message.meta?.taskId;
        if (taskId) router.push(`/production/tasks/${taskId}`);
        else router.push('/production/tasks');
        showToast('请在任务详情核对并完成任务');
        break;
      }
      case 'approve':
      case 'reject': {
        // 审批必须走审批中心（含节点/SoD 校验），禁止仅 toast 假成功
        const instanceId =
          message.sourceId ||
          message.relatedId ||
          message.meta?.instanceId ||
          message.meta?.workflowInstanceId;
        if (instanceId) {
          router.push({
            path: '/workflow/approvals',
            query: { instanceId: String(instanceId), action: action.key },
          });
        } else {
          router.push('/workflow/approvals');
          showToast('请在审批中心处理');
        }
        if (!message.read) {
          try {
            await systemApi.markNotificationRead(message.id);
            if (!disposed) {
              message.read = true;
              void refreshNotificationSummary({ force: true });
            }
          } catch {
            /* 忽略已读失败 */
          }
        }
        break;
      }
      case 'purchase':
        router.push('/purchase/orders/create');
        break;
      default: {
        const { type, id, link } = resolveMessageTarget(message);
        if (type || link) {
          navigateMobileDeepLink(router, showToast, type, id, { link });
        } else {
          router.push(`/system/notifications/${message.id}`);
        }
      }
    }
  } catch { if (!disposed) showToast('操作失败，请重试'); }
};

const { refreshNotificationSummary } = useNotificationSummary();

const markAsRead = async () => {
  if (batchBusy.value || !selectedMessages.value.length) return;
  const ids = [...selectedMessages.value];
  batchBusy.value = true;
  try {
    await systemApi.markAllNotificationsRead(ids);
    if (disposed) return;
    selectedMessages.value = []; selectAll.value = false;
    await loadMessages(true);
    void refreshNotificationSummary({ force: true });
    if (!disposed) showToast('已标记为已读');
  } catch { if (!disposed) showToast('标记失败，请重试'); }
  finally { batchBusy.value = false; }
};
const deleteMessages = async () => {
  if (batchBusy.value || !selectedMessages.value.length) return;
  const ids = [...selectedMessages.value];
  batchBusy.value = true;
  try {
    await showConfirmDialog({ title: '确认删除', message: `确定要删除选中的 ${ids.length} 条消息吗？` });
    if (disposed) return;
    await systemApi.batchDeleteNotifications(ids);
    if (disposed) return;
    selectedMessages.value = []; selectAll.value = false;
    await loadMessages(true);
    void refreshNotificationSummary({ force: true });
    if (!disposed) showToast('删除成功');
  } catch (error) { if (!disposed && !['cancel', 'close'].includes(error)) showToast('删除失败，请重试'); }
  finally { batchBusy.value = false; }
};
let activated = false;
onMounted(() => loadMessages(true));
onActivated(() => { if (activated) loadMessages(true); activated = true; });
</script>

<style lang="scss" scoped>
.notifications-page {
  min-height: 100%;
  background-color: var(--bg-primary);
}

.nav-right-btns {
  display: flex;
  align-items: center;
  gap: 14px;
}

.content-container {
  padding: 12px;
}

.message-stats {
  display: flex;
  background: var(--bg-secondary);
  border-radius: 12px;
  padding: 16px;
  margin-bottom: 12px;
  box-shadow: none;

  .stats-item {
    flex: 1;
    text-align: center;
    cursor: pointer;

    .stats-number {
      font-size: 24px;
      font-weight: 600;
      color: var(--text-primary);
      margin-bottom: 4px;

      &.unread {
        color: var(--module-red-text);
      }

      &.urgent {
        color: var(--module-orange-text);
      }
    }

    .stats-label {
      font-size: 12px;
      color: var(--text-secondary);
    }
  }
}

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
  transition:
    color 0.25s ease,
    background-color 0.25s ease,
    border-color 0.25s ease;
  cursor: pointer;
  .chip-text { font-weight: 500; }
  &.active {
    background: var(--color-accent-bg, rgba(59, 130, 246, 0.1));
    border-color: var(--color-accent, var(--color-primary));
    color: var(--color-accent-text, var(--color-primary));
  }
}

.action-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--bg-secondary);
  padding: 12px 16px;
  border-radius: 8px;
  margin-bottom: 12px;

  .action-right {
    display: flex;
    gap: 8px;
  }
}

.message-list {
  .message-item {
    display: flex;
    align-items: flex-start;
    background: var(--bg-secondary);
    border-radius: 8px;
    padding: 16px;
    margin-bottom: 8px;
    box-shadow: none;
    transition: background-color 0.2s, border-color 0.2s, transform 0.2s;

    &.unread {
      border-left: 3px solid var(--color-primary);
    }

    &.selected {
      background-color: var(--bg-secondary);
    }

    .message-checkbox {
      margin-right: 12px;
      padding-top: 2px;
    }

    .message-icon {
      position: relative;
      margin-right: 12px;
      padding-top: 2px;

      .priority-badge {
        position: absolute;
        top: -2px;
        right: -2px;
        width: 8px;
        height: 8px;
        background-color: var(--module-red);
        border-radius: 50%;
      }
    }

    .message-content {
      flex: 1;

      .message-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;

        .message-title {
          font-size: 14px;
          font-weight: 500;
          color: var(--text-primary);
        }

        .message-time {
          font-size: 12px;
          color: var(--text-secondary);
        }
      }

      .message-body {
        margin-bottom: 8px;

        .message-text {
          font-size: 13px;
          color: var(--text-secondary);
          line-height: 1.4;
          margin-bottom: 8px;
        }

        .message-meta {
          display: flex;
          flex-wrap: wrap;
          gap: 12px;

          .meta-item {
            font-size: 12px;

            .meta-label {
              color: var(--text-secondary);
            }

            .meta-value {
              color: var(--text-primary);
              margin-left: 4px;
            }
          }
        }
      }

      .message-actions {
        display: flex;
        gap: 8px;
      }
    }

    .message-status {
      display: flex;
      align-items: center;
      margin-left: 8px;
      padding-top: 2px;

      .read-indicator {
        width: 8px;
        height: 8px;
        background-color: var(--color-primary);
        border-radius: 50%;
        margin-right: 8px;
      }
    }
  }
}

.empty-messages {
  padding: 60px 20px;
  text-align: center;
}

.settings-dialog {
  height: 100%;
  display: flex;
  flex-direction: column;

  .dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 16px;
    border-bottom: 1px solid var(--van-border-color);
    font-size: 16px;
    font-weight: 600;
  }

  .dialog-content {
    flex: 1;
    overflow-y: auto;

    .setting-section {
      margin-bottom: 20px;

      .section-title {
        font-size: 14px;
        font-weight: 600;
        color: var(--text-primary);
        padding: 16px;
        background-color: var(--bg-primary);
      }
    }
  }

  .dialog-actions {
    padding: 16px;
    border-top: 1px solid var(--van-border-color);
  }
}
</style>
