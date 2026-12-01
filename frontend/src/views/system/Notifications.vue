<!--
/**
 * Notifications.vue
 * @description 通知列表页面
 * @date 2025-11-03
 */
-->
<template>
  <div class="module-page notifications-container">
    <PageHeader title="通知中心" subtitle="查看系统通知与消息">
      <template #actions>
<el-button type="primary" :icon="Check" :loading="mutationBusy" @click="handleMarkAllRead" v-if="unreadCount > 0">全部标记为已读</el-button>
      </template>
    </PageHeader>

    <div class="statistics-row">
      <el-card class="stat-card" shadow="hover">
        <div class="stat-icon stat-icon--primary">
          <el-icon :size="24"><Bell /></el-icon>
        </div>
        <div class="stat-info">
          <div class="stat-value">{{ allCount }}</div>
          <div class="stat-label">全部通知</div>
        </div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-icon stat-icon--danger">
          <el-icon :size="24"><Message /></el-icon>
        </div>
        <div class="stat-info">
          <div class="stat-value">{{ unreadCount }}</div>
          <div class="stat-label">未读通知</div>
        </div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-icon stat-icon--info">
          <el-icon :size="24"><InfoFilled /></el-icon>
        </div>
        <div class="stat-info">
          <div class="stat-value">{{ systemCount }}</div>
          <div class="stat-label">系统通知</div>
        </div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-icon stat-icon--success">
          <el-icon :size="24"><Document /></el-icon>
        </div>
        <div class="stat-info">
          <div class="stat-value">{{ businessCount }}</div>
          <div class="stat-label">业务通知</div>
        </div>
      </el-card>
      <el-card class="stat-card" shadow="hover">
        <div class="stat-icon stat-icon--warning">
          <el-icon :size="24"><Warning /></el-icon>
        </div>
        <div class="stat-info">
          <div class="stat-value">{{ warningCount }}</div>
          <div class="stat-label">预警通知</div>
        </div>
      </el-card>
    </div>

    <!-- 筛选栏 -->
    <el-card class="filter-card">
      <el-tabs v-model="activeTab" @tab-change="handleTabChange">
        <el-tab-pane label="全部" name="all"></el-tab-pane>
        <el-tab-pane label="未读" name="unread"></el-tab-pane>
        <el-tab-pane label="系统通知" name="system"></el-tab-pane>
        <el-tab-pane label="业务通知" name="business"></el-tab-pane>
        <el-tab-pane label="预警通知" name="warning"></el-tab-pane>
      </el-tabs>
    </el-card>

    <!-- 通知列表 -->
    <el-card class="list-card journal-card">
      <div class="journal-toolbar">
        <div class="journal-heading">
          <strong>通知列表</strong>
          <TableInteractionHelp content="勾选可多选；单条通知可查看详情、标记已读或删除，勾选两条及以上后在操作栏批量处理。" />
        </div>
        <div class="journal-actions" role="toolbar" aria-label="通知列表操作">
          <el-checkbox :model-value="allSelected" :indeterminate="indeterminate" :disabled="loading || mutationBusy" @change="toggleAllSelection">全选本页</el-checkbox>
          <BatchActionBar v-show="checkedRows.length > 1" :rows="checkedRows" :actions="batchActions" :refresh="refreshBatchNotifications" :loading="loading || mutationBusy" @busy-change="mutationBusy = $event" @complete="handleBatchComplete" />
        </div>
        <div class="journal-selection" aria-live="polite">
          <span v-if="checkedRows.length">已勾选 {{ checkedRows.length }} 条通知</span>
          <el-button v-if="checkedRows.length" text :disabled="loading || mutationBusy" @click="clearSelection">取消选择</el-button>
          <span class="journal-count">本页 {{ notifications.length }} 条通知</span>
        </div>
      </div>
      <div class="notification-list" v-loading="loading">
        <div
          v-for="notification in notifications"
          :key="notification.id"
          class="notification-item"
          :class="{ 'unread': !notification.isRead, 'cursor-pointer': checkedRows.length > 0 }"
          @click="checkedRows.length && handleRowSelectionClick(notification, $event)"
        >
          <el-checkbox :model-value="isRowSelected(notification)" :disabled="loading || mutationBusy" :aria-label="`选择通知 ${notification.title}`" @change="value => toggleRowSelection(notification, value)" />
          <div class="notification-icon">
            <el-icon :size="32" :color="getNotificationColor(notification.type)">
              <component :is="getNotificationIcon(notification.type)" />
            </el-icon>
          </div>
          <div class="notification-content">
            <div class="notification-header">
              <div class="notification-title">
                {{ notification.title }}
                <el-tag
                  v-if="notification.priority === 2"
                  type="danger"
                  size="small"
                  effect="dark"
                >
                  紧急
                </el-tag>
                <el-tag
                  v-else-if="notification.priority === 1"
                  type="warning"
                  size="small"
                >
                  重要
                </el-tag>
              </div>
              <div class="notification-time">{{ formatTime(notification.createdAt) }}</div>
            </div>
            <div class="notification-text">{{ notification.content }}</div>
            <div class="notification-footer">
              <el-tag :type="getTypeTag(notification.type)" size="small">
                {{ getTypeText(notification.type) }}
              </el-tag>
              <div v-if="checkedRows.length < 2" class="notification-actions">
                <el-button
                  v-if="!notification.isRead"
                  link
                  type="primary"
                  size="small"
                  @click="handleMarkRead(notification.id)"
                  :disabled="mutationBusy"
                >
                  标记已读
                </el-button>
                <el-button
                  link
                  type="success"
                  size="small"
                  @click="handleGotoLink(notification)"
                >
                  查看详情
                </el-button>
                <el-button
                  link
                  type="danger"
                  size="small"
                  @click="handleDelete(notification.id)"
                  :disabled="mutationBusy"
                >
                  删除
                </el-button>
              </div>
            </div>
          </div>
        </div>

        <!-- 空状态 -->
        <EmptyState
          v-if="!loading && notifications.length === 0"
          description="暂无通知" />
      </div>

      <!-- 分页 -->
      <div v-if="total > 0" class="pagination-container">
        <el-pagination
          v-model:current-page="pagination.page"
          v-model:page-size="pagination.pageSize"
          :total="total"
          :page-sizes="PAGE_SIZE_OPTIONS"
          layout="total, sizes, prev, pager, next, jumper"
          @size-change="handleSizeChange"
          @current-change="handlePageChange"
        />
      </div>
    </el-card>

    <!-- 通知详情对话框 -->
    <AppDialog
      v-model="detailDialogVisible"
      :title="currentNotification?.title || '通知详情'"
      mode="view"
      content-width="wide"
      :detail-navigation="detailNavigation"
      :detail-loading="mutationBusy || loading"
    >
      <div class="notification-detail" v-if="currentNotification">
        <div class="detail-header">
          <el-tag :type="getTypeTag(currentNotification.type)" size="large">
            {{ getTypeText(currentNotification.type) }}
          </el-tag>
          <el-tag
            v-if="currentNotification.priority === 2"
            type="danger"
            size="large"
            effect="dark"
            class="ml-sm"
          >
            紧急
          </el-tag>
          <el-tag
            v-else-if="currentNotification.priority === 1"
            type="warning"
            size="large"
            class="ml-sm"
          >
            重要
          </el-tag>
          <span class="detail-time">{{ formatTime(currentNotification.createdAt) }}</span>
        </div>
        <el-divider />
        <div class="detail-content">
          <p>{{ currentNotification.content }}</p>
        </div>
      </div>
      <template #record-actions>
        <el-button v-if="currentNotification?.link" type="primary" @click="gotoNotificationLink">
          <el-icon><Link /></el-icon> 前往查看
        </el-button>
        <el-button v-if="currentNotification" type="danger" :disabled="mutationBusy" @click="handleDelete(currentNotification.id)">删除</el-button>
      </template>
      <template #footer>
        <el-button @click="detailDialogVisible = false">关闭</el-button>
        <el-button
          v-if="currentNotification && !currentNotification.isRead"
          type="primary"
          :loading="mutationBusy"
          @click="handleMarkReadAndClose"
        >
          标记已读并关闭
        </el-button>
      </template>
    </AppDialog>
  </div>
</template>

<script setup>
import { PAGE_SIZE_OPTIONS } from '@/config/pagination'
import { getThemeDefaultPageSize } from '@/utils/themePageSize'
import { computed, ref, reactive, onBeforeUnmount, onMounted, nextTick } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { Bell, Message, InfoFilled, Document, Check, Warning, Link } from '@element-plus/icons-vue'
import notificationApi from '@/api/notification'
import TableInteractionHelp from '@/components/common/TableInteractionHelp.vue'
import { useNativeTableSelection } from '@/composables/useNativeTableSelection'
import { parseResponseData } from '@/utils/responseParser'
import { resolveNotificationLocation } from '@/utils/notificationNavigation'
import {
  getNotificationIcon,
  getNotificationColor,
  getTypeTag,
  getTypeText,
  formatNotificationTime as formatTime,
  WARNING_TYPES,
} from '@/utils/notificationHelper'

const router = useRouter()

// 数据
const loading = ref(false)
const mutationBusy = ref(false)
let listVersion = 0
let statsVersion = 0
const notifications = ref([])
const {
  selectedRows: checkedRows, allSelected, indeterminate, isRowSelected,
  toggleAllSelection, toggleRowSelection, clearSelection, handleRowSelectionClick
} = useNativeTableSelection(notifications)
const total = ref(0)
const allCount = ref(0)
const unreadCount = ref(0)
const systemCount = ref(0)
const businessCount = ref(0)
const warningCount = ref(0)
const activeTab = ref('all')
const pagination = reactive({
  page: 1,
  pageSize: getThemeDefaultPageSize(20)
})

// 详情对话框
const detailDialogVisible = ref(false)
const currentNotification = ref(null)
const detailNavigation = computed(() => {
  const index = notifications.value.findIndex(row => String(row.id) === String(currentNotification.value?.id))
  const navigate = offset => {
    if (mutationBusy.value || loading.value || index < 0) return
    const row = notifications.value[index + offset]
    if (row) handleGotoLink(row)
  }
  return {
    hasPrevious: index > 0,
    hasNext: index >= 0 && index < notifications.value.length - 1,
    previous: () => navigate(-1),
    next: () => navigate(1)
  }
})

// 方法
const loadNotifications = async () => {
  const version = ++listVersion
  try {
    loading.value = true
    const params = {
      page: pagination.page,
      pageSize: pagination.pageSize
    }

    if (activeTab.value === 'unread') {
      params.isRead = false
    } else if (activeTab.value === 'warning') {
      params.type = WARNING_TYPES
    } else if (activeTab.value !== 'all') {
      params.type = activeTab.value
    }

    const res = await notificationApi.getNotifications(params)
    if (version !== listVersion) return
    const responseData = parseResponseData(res)
    notifications.value = responseData.list || []
    total.value = Number(responseData.total) || 0
  } catch {
    if (version !== listVersion) return
    notifications.value = []
    total.value = 0
    ElMessage.error('加载通知失败')
  } finally {
    if (version === listVersion) loading.value = false
  }
}

const loadStats = async () => {
  const version = ++statsVersion
  try {
    const [unreadRes, allRes, systemRes, businessRes, warningRes] = await Promise.all([
      notificationApi.getUnreadCount(),
      notificationApi.getNotifications({ pageSize: 1 }),
      notificationApi.getNotifications({ type: 'system', pageSize: 1 }),
      notificationApi.getNotifications({ type: 'business', pageSize: 1 }),
      notificationApi.getNotifications({ type: WARNING_TYPES, pageSize: 1 })
    ])
    if (version !== statsVersion) return
    const unreadData = parseResponseData(unreadRes)
    unreadCount.value = Number(unreadData.count) || 0
    allCount.value = Number(parseResponseData(allRes).total) || 0
    const systemData = parseResponseData(systemRes)
    systemCount.value = Number(systemData.total) || 0

    const businessData = parseResponseData(businessRes)
    businessCount.value = Number(businessData.total) || 0

    const warningData = parseResponseData(warningRes)
    warningCount.value = Number(warningData.total) || 0
  } catch {
    // 静默失败
  }
}

const handleTabChange = () => {
  pagination.page = 1
  loadNotifications()
}

const handleSizeChange = () => {
  pagination.page = 1
  loadNotifications()
}

const handlePageChange = () => {
  loadNotifications()
}

const handleMarkRead = async (id) => {
  if (mutationBusy.value) return false
  mutationBusy.value = true
  try {
    await notificationApi.markAsRead(id)
    if (String(currentNotification.value?.id) === String(id)) currentNotification.value.isRead = true
    notifications.value = notifications.value.map(row => String(row.id) === String(id) ? { ...row, isRead: true } : row)
    await loadNotifications()
    await loadStats()
    ElMessage.success('标记成功')
    return true
  } catch {
    ElMessage.error('标记失败')
    return false
  } finally {
    mutationBusy.value = false
  }
}

const handleMarkAllRead = async () => {
  if (mutationBusy.value) return
  mutationBusy.value = true
  try {
    await notificationApi.markAllAsRead()
    notifications.value = notifications.value.map(row => ({ ...row, isRead: true }))
    if (currentNotification.value) currentNotification.value.isRead = true
    await loadNotifications()
    await loadStats()
    ElMessage.success('全部已标记为已读')
  } catch {
    ElMessage.error('操作失败')
  } finally {
    mutationBusy.value = false
  }
}

const handleDelete = async (id) => {
  if (mutationBusy.value) return
  mutationBusy.value = true
  try {
    await ElMessageBox.confirm('确定要删除这条通知吗？', '提示', {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning'
    })
    await notificationApi.deleteNotification(id)
    notifications.value = notifications.value.filter(row => String(row.id) !== String(id))
    if (String(currentNotification.value?.id) === String(id)) detailDialogVisible.value = false
    if (!notifications.value.length && pagination.page > 1) pagination.page -= 1
    await loadNotifications()
    await loadStats()
    ElMessage.success('删除成功')
  } catch (error) {
    if (error !== 'cancel' && error !== 'close') {
      ElMessage.error('删除失败')
    }
  } finally {
    mutationBusy.value = false
  }
}

// 显示通知详情对话框
const handleGotoLink = (notification) => {
  currentNotification.value = notification
  detailDialogVisible.value = true
}

// 跳转到通知关联链接
const gotoNotificationLink = () => {
  const location = resolveNotificationLocation(currentNotification.value)
  if (location) {
    detailDialogVisible.value = false
    router.push(location)
  }
}

// 标记已读并关闭对话框
const handleMarkReadAndClose = async () => {
  if (currentNotification.value) {
    const id = currentNotification.value.id
    const success = await handleMarkRead(id)
    if (success && String(currentNotification.value?.id) === String(id)) detailDialogVisible.value = false
  }
}

// 类型映射函数已统一到 @/utils/notificationHelper.js
// getNotificationIcon, getNotificationColor, getTypeTag, getTypeText, formatTime 均从那里导入

// 生命周期
onMounted(() => {
  loadNotifications()
  loadStats()
})
onBeforeUnmount(() => { listVersion += 1; statsVersion += 1 })
const refreshBatchNotifications = () => Promise.all([loadNotifications(), loadStats()])
const handleBatchComplete = async ({ results = [] } = {}) => {
  await nextTick()
  const remainingIds = new Set(results.filter(result => result.status !== 'success').map(result => String(result.row.id)))
  clearSelection()
  for (const row of notifications.value) {
    if (remainingIds.has(String(row.id))) toggleRowSelection(row, true)
  }
}
const batchActions = [
  { key: 'read', label: '标记已读', type: 'success', canRun: row => !row.isRead, execute: row => notificationApi.markAsRead(row.id) },
  { key: 'delete', label: '删除', type: 'danger', execute: row => notificationApi.deleteNotification(row.id) }
]
</script>

<style scoped>
.header-card {
  margin-bottom: 20px;
}

.title-section h2 {
  margin: 0 0 5px 0;
  font-size: 20px;
  color: var(--color-text-primary);
}

.subtitle {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.notifications-container {
  padding: 20px;
}

.page-header h2 {
  margin: 0;
  font-size: 24px;
  font-weight: 600;
}

.filter-card {
  margin-bottom: 20px;
}

.list-card {
  min-height: 400px;
}

.notification-list {
  min-height: 300px;
}

.notification-item {
  display: flex;
  padding: 20px;
  border-bottom: 1px solid var(--el-border-color-lighter);
  transition: background-color 0.3s, border-color 0.3s, color 0.3s, box-shadow 0.3s, opacity 0.3s, transform 0.3s;
}

.notification-item:hover {
  background-color: var(--el-fill-color-light);
}

.notification-item.unread {
  background-color: color-mix(in srgb, var(--color-primary) 5%, transparent);
  border-left: 4px solid var(--el-color-primary);
}

.notification-icon {
  margin-right: 16px;
  flex-shrink: 0;
}

.notification-content {
  flex: 1;
  min-width: 0;
}

.notification-header {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 8px;
}

.notification-title {
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
  flex-wrap: wrap;
}

.notification-time {
  font-size: 13px;
  color: var(--el-text-color-placeholder);
  white-space: nowrap;
}

.notification-text {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  margin-bottom: 12px;
  line-height: 1.6;
}

.notification-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  justify-content: space-between;
  align-items: center;
}

.notification-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

/* 详情对话框样式 */
.notification-detail {
  padding: 10px 0;
}

.detail-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}

.detail-time {
  margin-left: auto;
  font-size: 14px;
  color: var(--el-text-color-placeholder);
}

.detail-content {
  font-size: 15px;
  line-height: 1.8;
  color: var(--el-text-color-primary);
}

.detail-content p {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (max-width: 600px) {
  .notification-item { padding: 12px 0; }
  .notification-icon { margin-right: 10px; }
  .notification-title { flex-basis: 100%; }
}

.detail-meta {
  margin-top: 10px;
}

.meta-label {
  font-size: 14px;
  color: var(--el-text-color-secondary);
  margin-bottom: 10px;
}
</style>
