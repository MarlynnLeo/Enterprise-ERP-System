<template>
  <div
    :class="[
      'app-container',
      {
        'is-pwa-standalone': isStandalone,
        'has-tabbar': showTabbar
      }
    ]"
  >
    <ErrorBoundary class="app-boundary">
      <main ref="appMainRef" class="app-main" role="main">
        <RouterView v-slot="{ Component, route: viewRoute }">
          <component
            v-if="viewRoute.meta?.allowGuest"
            :is="Component"
            :key="viewRoute.path"
          />
          <KeepAlive v-else :key="pageSessionKey" :include="keepAlivePages" :max="8">
            <component :is="Component" :key="`${viewRoute.path}:${selectedDataYear}:${getRouteCacheVersion(viewRoute.path)}`" />
          </KeepAlive>
        </RouterView>
      </main>

      <footer v-show="showTabbar" class="app-tabbar-shell" aria-label="底部导航">
        <Tabbar class="app-tabbar" route :fixed="false" :safe-area-inset-bottom="false">
          <TabbarItem name="Home" to="/" icon="home-o" replace>首页</TabbarItem>
          <TabbarItem v-if="canScan" name="Scan" to="/scan" icon="scan" replace>扫码</TabbarItem>
          <!-- 扫码和通知中间的圆形 AI 按钮 -->
          <TabbarItem class="ai-tabbar-item" @click="openAiChat">
            <template #icon>
              <div class="ai-circle-btn">
                <div class="ai-circle-inner">
                  <svg class="ai-circle-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.2" d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                </div>
              </div>
            </template>
            <span class="ai-circle-text">AI</span>
          </TabbarItem>
          <TabbarItem v-if="canViewNotifications" name="Notifications" to="/system/notifications" icon="bell" replace :badge="notificationTabBadge">通知</TabbarItem>
          <TabbarItem name="Profile" to="/profile" icon="user-o" replace>我的</TabbarItem>
        </Tabbar>
      </footer>
    </ErrorBoundary>
    <!-- 全局 AI 智能助理抽屉对话框（首次打开后按需挂载，避免启动预下载 AI 与 Markdown 依赖） -->
    <AiChatDialog v-if="aiEverOpened" v-model:visible="aiChatVisible" />
  </div>
</template>

<script setup>
  import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { Tabbar, TabbarItem } from 'vant'
  import { useAuthStore } from './stores/auth'
  import { useKeyboardScroll } from './composables/useKeyboardScroll'
  import { useNotificationSummary } from './composables/useNotificationSummary'
  import { getPwaViewportState, onPwaViewportChange } from './utils/pwaViewport'
  import { SCAN_PERMISSIONS } from './constants/systemConstants'
  import { selectedDataYear } from './utils/dataYear'
  import ErrorBoundary from './components/ErrorBoundary.vue'
  const AiChatDialog = defineAsyncComponent(() => import('./components/AiChatDialog.vue'))

  const aiEverOpened = ref(false)
  const aiChatVisible = ref(false)
  const openAiChat = () => {
    aiEverOpened.value = true
    aiChatVisible.value = true
  }

  const route = useRoute()
  const authStore = useAuthStore()
  const pwaState = ref(getPwaViewportState())

  const keepAlivePages = [
    'Home',
    'Notifications',
    'InventoryCheck',
    'InventoryReport',
    'InventoryStock',
    'InventoryTransaction',
    'InventoryTransfer',
    'ProductionTasks',
    'ProductionReportHistory',
    'PurchaseReceipts',
    'PurchaseRequisitions',
    'SalesOutbound',
    'SalesReturns',
    'WorkflowApprovals',
    'FinanceIndex',
    'FinanceAccounts',
    'FinanceEntries',
    'FinanceARInvoices',
    'FinanceARReceipts',
    'FinanceARAging',
    'FinanceAPInvoices',
    'FinanceAPPayments',
    'FinanceAPPaymentApprovals',
    'FinanceAPAging',
    'FinanceAssets',
    'FinanceCashAccounts',
    'FinanceBankTransactions',
    'FinanceCashTransactions',
    'FinanceReconciliation',
    'FinanceBalanceSheet',
    'FinanceIncomeStatement',
    'FinanceCashFlowReport'
  ]
  const tabbarRouteNames = new Set(['Home', 'Scan', 'Notifications', 'Profile'])
  const pageSessionKey = computed(() => JSON.stringify([
    authStore.user?.id,
    authStore.isAuthenticated,
    authStore.getSessionGeneration(),
    authStore.permissionsLoaded,
    [...authStore.permissions].sort(),
    selectedDataYear.value
  ]))
  watch(pageSessionKey, () => { aiChatVisible.value = false }, { flush: 'sync' })

  const isStandalone = computed(() => pwaState.value.isStandalone)
  // 扫码 Tab 与路由权限对齐，避免无业务权限仍露出入口
  const canScan = computed(() => {
    return SCAN_PERMISSIONS.some((p) => authStore.hasPermission(p))
  })
  const canViewNotifications = computed(() => {
    return (
      authStore.hasPermission('system:notifications') ||
      authStore.hasChildPermission('system:notifications')
    )
  })
  const showTabbar = computed(() => {
    if (!authStore.isAuthenticated) return false
    if (route.meta?.hideTabbar) return false
    if (route.meta?.showTabbar) return true
    return tabbarRouteNames.has(route.name)
  })

  const router = useRouter()
  const appMainRef = ref(null)
  const scrollPositions = new Map()
  const routeCacheVersions = ref({})
  const MUTATION_ROUTE_PATTERN = /(\/create|\/new|\/edit)(\/|$)/i
  const {
    notificationTabBadge,
    refreshNotificationSummary,
    resetNotificationSummary
  } = useNotificationSummary()

  let stopViewportSync = null
  let removeBeforeRouteHook = null
  let removeAfterRouteHook = null
  let socketInitTimer = null
  let boundSocket = null
  let disposed = false

  const getRouteCacheVersion = (path) => routeCacheVersions.value[path] || 0
  const invalidateMutationParentCache = (toRoute, fromRoute) => {
    const fromPath = String(fromRoute?.path || '')
    const toPath = String(toRoute?.path || '')
    if (!fromPath || !toPath || !MUTATION_ROUTE_PATTERN.test(fromPath)) return
    const next = { ...routeCacheVersions.value }
    next[toPath] = (next[toPath] || 0) + 1
    routeCacheVersions.value = next
    scrollPositions.delete(`${toPath}:${selectedDataYear.value}`)
  }

  const getScrollKey = (targetRoute) => `${targetRoute?.path || ''}:${selectedDataYear.value}`
  const findScrollableChild = () => appMainRef.value?.firstElementChild || null

  const saveCurrentScroll = (fromRoute) => {
    const key = getScrollKey(fromRoute)
    const el = findScrollableChild()
    if (key && el && typeof el.scrollTop === 'number') {
      scrollPositions.set(key, el.scrollTop)
    }
  }

  const restoreRouteScroll = async (toRoute) => {
    const key = getScrollKey(toRoute)
    const savedTop = scrollPositions.get(key)
    if (typeof savedTop !== 'number' || savedTop <= 0) return
    await nextTick()
    if (disposed) return
    const el = findScrollableChild()
    if (el) el.scrollTop = savedTop
  }

  const handleRealtimeNotification = () => {
    if (disposed || !authStore.isAuthenticated || !canViewNotifications.value) return
    void refreshNotificationSummary({ force: true })
  }

  const clearRealtimeNotifications = () => {
    if (socketInitTimer !== null) {
      clearTimeout(socketInitTimer)
      socketInitTimer = null
    }
    if (boundSocket) {
      boundSocket.off?.('notification:new', handleRealtimeNotification)
      boundSocket = null
    }
  }

  const syncNotificationRealtime = () => {
    clearRealtimeNotifications()
    if (disposed || !authStore.isAuthenticated) {
      resetNotificationSummary()
      return
    }
    if (canViewNotifications.value || authStore.hasPermission('system:workflow:use')) {
      void refreshNotificationSummary()
    }
    if (!canViewNotifications.value || typeof window === 'undefined') return
    socketInitTimer = setTimeout(() => {
      socketInitTimer = null
      if (disposed || !authStore.isAuthenticated || !canViewNotifications.value) return
      import('@/composables/useSocket')
        .then(({ getSocket }) => {
          if (disposed || !authStore.isAuthenticated || !canViewNotifications.value) return
          const sock = getSocket()
          boundSocket = sock
          sock.off?.('notification:new', handleRealtimeNotification)
          sock.on?.('notification:new', handleRealtimeNotification)
        })
        .catch(() => {})
    }, 1500)
  }

  watch(pageSessionKey, () => {
    scrollPositions.clear()
    routeCacheVersions.value = {}
    syncNotificationRealtime()
  }, { flush: 'sync' })

  useKeyboardScroll()

  onMounted(() => {
    stopViewportSync = onPwaViewportChange((nextState) => {
      pwaState.value = nextState
    })
    removeBeforeRouteHook = router?.beforeEach?.((to, from) => {
      saveCurrentScroll(from)
      invalidateMutationParentCache(to, from)
    })
    removeAfterRouteHook = router?.afterEach?.((to) => {
      void restoreRouteScroll(to)
    })
    syncNotificationRealtime()
  })

  onBeforeUnmount(() => {
    disposed = true
    stopViewportSync?.()
    removeBeforeRouteHook?.()
    removeAfterRouteHook?.()
    clearRealtimeNotifications()
    scrollPositions.clear()
  })
</script>

<style lang="scss">
  @use '@/assets/styles/variables.scss' as *;

  :root {
    --app-viewport-height: 100dvh;
    --app-shell-height: var(--app-viewport-height);
    --app-width: 100%;
    --safe-area-top: env(safe-area-inset-top, 0px);
    --safe-area-right: env(safe-area-inset-right, 0px);
    --safe-area-bottom: env(safe-area-inset-bottom, 0px);
    --safe-area-left: env(safe-area-inset-left, 0px);
    --app-shell-width: 100%;
    --app-page-x: 12px;
    --app-tabbar-height: var(--van-tabbar-height, 56px);
    --app-tabbar-border-top: 1px solid var(--van-border-color, var(--surface-border));
    --app-tabbar-background: var(--van-tabbar-background, var(--bg-secondary));
    --app-scroll-bottom-space: calc(12px + var(--safe-area-bottom));
    --app-safe-bottom-space: var(--app-scroll-bottom-space);
    --app-fixed-bottom-space: max(12px, var(--safe-area-bottom));
    --app-fixed-control-height: 68px;
    --app-fixed-control-space: calc(var(--app-fixed-control-height) + var(--safe-area-bottom));
    --app-fixed-control-padding-bottom: calc(12px + var(--safe-area-bottom));
    --app-bottom-space: var(--app-scroll-bottom-space);
  }

  html {
    width: 100%;
    height: 100%;
    min-height: -webkit-fill-available;
    background-color: var(--bg-primary);
  }

  html,
  body,
  #app {
    width: 100%;
    height: 100%;
    min-height: 100%;
    min-height: var(--app-shell-height);
    margin: 0;
    padding: 0;
    overflow-x: hidden;
    background-color: var(--bg-primary);
    color: var(--text-primary);
  }

  body {
    font-family: var(--font-sans);
    min-height: -webkit-fill-available;
    overflow: hidden;
    overscroll-behavior: none;
    -webkit-text-size-adjust: 100%;
  }

  #app {
    height: 100%;
    height: var(--app-shell-height);
    min-height: -webkit-fill-available;
    overflow: hidden;
    background-color: var(--bg-primary);
  }

  .app-container {
    width: 100%;
    max-width: var(--app-shell-width);
    height: 100%;
    height: var(--app-shell-height);
    min-height: 100%;
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    overflow: hidden;
    position: relative;
    isolation: isolate;
    -webkit-overflow-scrolling: touch;
    overscroll-behavior-y: contain;
    background-color: var(--bg-primary);
    color: var(--text-primary);
  }

  .app-container.is-pwa-standalone {
    padding: 0;
  }

  .app-boundary {
    width: 100%;
    min-height: 0;
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
  }

  .app-main {
    width: 100%;
    min-height: 0;
    flex: 1 1 auto;
    position: relative;
    overflow: hidden;
    overscroll-behavior-y: contain;
    background-color: var(--bg-primary);
  }

  .app-main > * {
    height: 100%;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
  }

  .page-container {
    display: flex;
    flex-direction: column;
    min-height: 0;
    position: relative;
    background-color: var(--bg-primary);
    color: var(--text-primary);
  }

  .home-page,
  .module-page,
  .universal-page,
  .universal-list-page,
  .page-container,
  .profile-page {
    min-height: 0;
  }

  .content-container {
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    padding-bottom: var(--app-bottom-space);
    background-color: var(--bg-primary);
  }

  .text-center {
    text-align: center;
  }

  .flex {
    display: flex;
  }

  .justify-between {
    justify-content: space-between;
  }

  .align-center {
    align-items: center;
  }

  .p-xs {
    padding: $padding-xs;
  }

  .mt-xs {
    margin-top: $margin-xs;
  }

  .profit-text {
    color: var(--color-success);
  }

  .loss-text {
    color: var(--color-error);
  }

  .app-container.has-tabbar .app-tabbar-shell {
    flex: 0 0 var(--app-tabbar-height);
    width: 100%;
    height: var(--app-tabbar-height);
    min-height: var(--app-tabbar-height);
    box-sizing: border-box;
    display: block;
    padding: 0;
    z-index: 100;
    background: var(--app-tabbar-background);
    border-top: var(--app-tabbar-border-top);
    overflow: visible;
  }

  .app-container.has-tabbar .app-tabbar-shell::after {
    display: none;
  }

  .app-container.has-tabbar .app-tabbar {
    position: relative;
    width: 100%;
    height: var(--app-tabbar-height);
    min-height: var(--app-tabbar-height);
    box-sizing: border-box;
    display: flex;
    padding: 0;
    border: 0;
    background: transparent;
    z-index: 1;
    overflow: visible;
  }

  .app-container.has-tabbar .app-tabbar .van-tabbar-item {
    flex: 1 1 0;
    width: auto;
    min-width: 0;
    height: 100%;
    overflow: visible;
  }

  .app-container.has-tabbar .app-tabbar .van-tabbar-item--active {
    background: transparent;
  }

  /* 居中圆形 AI 按钮（高位悬浮凸起，全局无截断） */
  .app-container.has-tabbar .app-tabbar .ai-tabbar-item {
    cursor: pointer;
    overflow: visible;
    position: relative;
    z-index: 10;

    .van-tabbar-item__icon {
      margin-bottom: 2px;
      overflow: visible;
    }

    .ai-circle-btn {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      margin-top: -6px;
      z-index: 10;
      transition: transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);

      &:active {
        transform: scale(0.95);
      }

      .ai-circle-inner {
        width: 36px;
        height: 36px;
        border-radius: 10px;
        background: var(--color-primary, #2563eb);
        display: flex;
        align-items: center;
        justify-content: center;
        color: #ffffff;
        box-shadow: none;
        border: 2px solid var(--app-tabbar-background, var(--bg-secondary));

        .ai-circle-icon {
          width: 18px;
          height: 18px;
        }
      }
    }

    .ai-circle-text {
      font-size: 11px;
      color: var(--text-secondary, #475569);
      font-weight: 500;
      line-height: 1;
    }
  }


  .app-container :where(
    .page-container,
    .create-page,
    .detail-page,
    .home-page,
    .module-page,
    .universal-page,
    .universal-list-page,
    .profile-page,
    .about-page,
    .chat-page,
    .chat-container,
    .notifications-page,
    .notification-page,
    .global-search-page,
    .theme-page,
    .scroll-container,
    .main-scroll
  ) {
    box-sizing: border-box;
  }

  .app-container :where(
    .page-container,
    .create-page,
    .detail-page,
    .record-page,
    .home-page,
    .module-page,
    .universal-page,
    .universal-list-page,
    .profile-page,
    .about-page,
    .chat-page,
    .notifications-page,
    .notification-page,
    .notification-detail-page,
    .global-search-page,
    .theme-page,
    .theme-settings,
    .scan-page,
    .unified-page,
    .accounts-page,
    .customer-detail-page,
    .equipment-detail-page,
    .material-detail,
    .order-detail-page,
    .create-order-page,
    .create-plan-page,
    .create-receipt-page,
    .transfer-page,
    .transaction-page,
    .stock-page,
    .check-page,
    .report-page,
    .report-history-page,
    .tasks-page,
    .dashboard-page,
    .config-page,
    .system-page,
    .users-page,
    .traceability-page,
    .trace-detail-page
  ) {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }

  .app-container :where(
    .content-container,
    .page-body,
    .module-body,
    .main-scroll,
    .scroll-container,
    .page-content,
    .search-container,
    .content-wrapper,
    .detail-body,
    .report-body,
    .report-list,
    .conversation-list,
    .message-area,
    .contacts-list
  ) {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    -webkit-overflow-scrolling: touch;
  }

  .app-container :where(
    .about-page,
    .theme-settings,
    .create-page,
    .detail-page,
    .record-page,
    .material-detail,
    .customer-detail-page,
    .equipment-detail-page,
    .order-detail-page,
    .create-order-page,
    .create-plan-page,
    .create-receipt-page,
    .transfer-page,
    .transaction-page,
    .stock-page,
    .check-page,
    .report-page,
    .report-history-page,
    .dashboard-page,
    .config-page,
    .system-page,
    .users-page,
    .traceability-page,
    .trace-detail-page
  ) > .content {
    flex: 1 1 auto;
    min-height: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    -webkit-overflow-scrolling: touch;
  }

  /* ===================================================
   * 全局列表卡片样式系统 (.global-list-card)
   * 被 Requisitions、Receipts、Returns、Outbound 等页面共用
   * =================================================== */
  .global-list-card {
    background: var(--bg-card, var(--bg-secondary, #fff));
    border-radius: 12px;
    margin: 8px 0;
    padding: 16px;
    border: 1px solid var(--surface-border, #e2e8f0);
    box-shadow: none;
    cursor: pointer;
    transition: border-color 0.15s ease, transform 0.15s cubic-bezier(0.22, 1, 0.36, 1);
    -webkit-tap-highlight-color: transparent;
    position: relative;
    overflow: hidden;
  }

  .global-list-card:active {
    transform: scale(0.99);
    background: var(--bg-tertiary, #f1f5f9);
  }

  /* 卡片头部：编号 + 状态标签 */
  .global-list-card .list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 8px;
    gap: 8px;
  }

  .global-list-card .list-id {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-primary);
    letter-spacing: 0;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 卡片副标题（关联单号等） */
  .global-list-card .list-subtitle {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    margin-bottom: 4px;
  }

  /* 卡片主标题（公司名、供应商名等） */
  .global-list-card .list-title {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--text-primary);
    margin-bottom: 10px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* 明细小节标题（入库物料/退货物料等） */
  .global-list-card .list-section-title {
    font-size: 0.8125rem;
    font-weight: 600;
    color: var(--text-secondary);
    margin-bottom: 6px;
  }

  /* 明细信息区域 */
  .global-list-card .list-details {
    background: var(--bg-primary, rgba(0, 0, 0, 0.02));
    border-radius: 8px;
    padding: 8px 10px;
    margin-bottom: 10px;
  }

  /* 明细行 */
  .global-list-card .list-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 3px 0;
    gap: 8px;
    font-size: 0.8125rem;
  }

  .global-list-card .list-row + .list-row {
    border-top: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.05));
  }

  .global-list-card .list-row .label {
    color: var(--text-secondary);
    flex-shrink: 0;
    white-space: nowrap;
  }

  .global-list-card .list-row .value {
    color: var(--text-primary);
    text-align: right;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
  }

  .global-list-card .list-row .value.amount {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    color: var(--text-primary);
    font-weight: 600;
  }

  /* 操作按钮区域 */
  .global-list-card .list-actions {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 10px;
    padding-top: 10px;
    border-top: 1px solid var(--border-subtle, rgba(0, 0, 0, 0.06));
  }

  /* 空状态 */
  .empty-state {
    padding: 40px 0;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .mobile-nav-actions {
    display: inline-flex;
    align-items: center;
    gap: 10px;
  }

</style>
