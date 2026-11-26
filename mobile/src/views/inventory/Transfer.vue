<!--
/**
 * Transfer.vue
 * @description 库存调拨列表页面 — 与生产任务页面统一风格
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <div class="transfer-page">
    <NavBar title="库存调拨" left-arrow @click-left="router.back()">
      <template #right>
        <div class="mobile-nav-actions">
          <DataYearPicker compact />
          <Icon v-permission="'inventory:transfer:create'" name="plus" size="18" @click="router.push('/inventory/transfer/create')" />
        </div>
      </template>
    </NavBar>

    <div class="content-wrapper">
      <!-- 统计概览 -->
      <div class="stats-banner">
        <div class="stat-item">
          <span class="stat-num">{{ transferStats.total }}</span>
          <span class="stat-label">全部</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num draft">{{ transferStats.draft }}</span>
          <span class="stat-label">草稿</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num accent">{{
            transferStats.pendingCount + transferStats.approvedCount
          }}</span>
          <span class="stat-label">审批中</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num success">{{ transferStats.completedCount }}</span>
          <span class="stat-label">已完成</span>
        </div>
      </div>

      <!-- 搜索栏 -->
      <div class="search-section">
        <Search
          v-model="searchValue"
          placeholder="搜索调拨单号"
          @search="onSearch"
          @clear="onSearch"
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
            <span v-if="getChipCount(tab.value)" class="chip-badge">{{
              getChipCount(tab.value)
            }}</span>
          </div>
        </div>
      </div>

      <!-- 调拨单列表 -->
      <div class="list-area">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <Empty v-if="filteredList.length === 0 && !loading" description="暂无调拨记录" />
          <List
            v-model:loading="loading"
            :finished="finished"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="(item, index) in filteredList"
              :key="item.id"
              class="order-card"
              :style="{ animationDelay: `${index * 0.03}s` }"
              @click="router.push(`/inventory/transfer/${item.id}`)"
            >
              <div class="card-accent" :class="getStatusAccent(item.status)"></div>
              <div class="card-body">
                <div class="card-top">
                  <div class="code-area">
                    <span class="order-code">{{ item.transferNo }}</span>
                    <span class="status-tag" :class="getStatusAccent(item.status)">{{
                      getStatusText(item.status)
                    }}</span>
                  </div>
                  <div class="order-qty" v-if="item.itemCount">
                    {{ item.itemCount }}<span class="qty-unit">项</span>
                  </div>
                </div>

                <!-- 调拨路线 -->
                <div class="transfer-route">
                  <span class="route-from">{{ item.fromLocationName || '—' }}</span>
                  <Icon name="arrow" size="14" color="var(--text-tertiary)" />
                  <span class="route-to">{{ item.toLocationName || '—' }}</span>
                </div>

                <div class="card-meta">
                  <span class="meta-item" v-if="item.transferDate">{{ item.transferDate }}</span>
                  <span class="meta-item" v-if="item.creatorName">{{ item.creatorName }}</span>
                </div>

                <div
                  class="card-bottom"
                  v-if="item.remarks || item.remark || ['draft', 'pending', 'approved'].includes(item.status)"
                >
                  <div class="remark-text" v-if="item.remarks || item.remark">{{ item.remarks || item.remark }}</div>
                  <div class="card-actions" @click.stop>
                    <div
                      v-if="item.status === 'draft'"
                      v-permission="'inventory:transfer:update'"
                      class="action-btn confirm"
                      @click="changeStatus(item, 'pending')"
                    >
                      提交审批
                    </div>
                    <div
                      v-if="['pending', 'approved'].includes(item.status)"
                      v-permission="'inventory:transfer:update'"
                      class="action-btn complete"
                      @click="changeStatus(item, 'completed')"
                    >
                      执行调拨
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>
    </div>
  </div>
</template>

<script setup>
  defineOptions({ name: 'InventoryTransfer' })
  import { ref, reactive, computed, onMounted, onActivated, onBeforeUnmount } from 'vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Search,
    Icon,
    Empty,
    PullRefresh,
    List,
    showToast,
    showConfirmDialog
  } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { inventoryApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const searchValue = ref('')
  const refreshing = ref(false)
  const loading = ref(false)
  const finished = ref(false)
  const transferList = ref([])
  const transferStats = ref({
    total: 0,
    draft: 0,
    pendingCount: 0,
    approvedCount: 0,
    completedCount: 0,
    cancelledCount: 0
  })
  const activeStatus = ref('')
  const actionLoadingId = ref(null)
  let listGeneration = 0
  let statsRequestSeq = 0
  let activatedOnce = false
  let listRequestRunning = false
  onBeforeUnmount(() => { listGeneration += 1; statsRequestSeq += 1 })

  const statusTabs = [
    { label: '全部', value: '', icon: 'apps' },
    { label: '草稿', value: 'draft', icon: 'clipboard-check' },
    { label: '待审批', value: 'pending', icon: 'cog' },
    { label: '已批准', value: 'approved', icon: 'badge-check' },
    { label: '已完成', value: 'completed', icon: 'badge-check' },
    { label: '已取消', value: 'cancelled', icon: 'shield' }
  ]

  const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

  const getChipCount = (s) => {
    const stats = transferStats.value
    if (!s) return stats.total
    const keyMap = {
      draft: 'draft',
      pending: 'pendingCount',
      approved: 'approvedCount',
      completed: 'completedCount',
      cancelled: 'cancelledCount'
    }
    return stats[keyMap[s]] || 0
  }
  const getStatusText = (s) =>
    ({
      draft: '草稿',
      pending: '待审核',
      approved: '已审核',
      completed: '已完成',
      reversed: '已冲销',
      cancelled: '已取消',
      in_transit: '运输中',
      rejected: '已拒绝'
    })[s] || s
  const getStatusAccent = (s) =>
    ({
      draft: 'status-draft',
      pending: 'status-pending',
      approved: 'status-approved',
      completed: 'status-completed',
      reversed: 'status-cancelled',
      cancelled: 'status-cancelled',
      in_transit: 'status-approved',
      rejected: 'status-cancelled'
    })[s] || 'status-default'

  const filteredList = computed(() => {
    let r = transferList.value
    if (activeStatus.value) r = r.filter((i) => i.status === activeStatus.value)
    if (searchValue.value) {
      const kw = searchValue.value.toLowerCase()
      r = r.filter((i) => ((i.transferNo || '')).toLowerCase().includes(kw))
    }
    return r
  })

  const onSearch = () => {
    listGeneration += 1
    listRequestRunning = false
    transferList.value = []
    pagination.page = 1
    finished.value = false
    loadList()
  }
  const switchStatus = (v) => {
    activeStatus.value = v
    onSearch()
  }
  const loadTransferStats = async () => {
    const seq = ++statsRequestSeq
    try {
      const res = await inventoryApi.getTransferStatistics()
      if (seq !== statsRequestSeq) return
      const data = extractApiData(res, {})
      transferStats.value = {
        total: Number(data.total || 0),
        draft: Number(data.draft || 0),
        pendingCount: Number(data.pendingCount || 0),
        approvedCount: Number(data.approvedCount || 0),
        completedCount: Number(data.completedCount || 0),
        cancelledCount: Number(data.cancelledCount || 0)
      }
    } catch (e) {
      if (seq !== statsRequestSeq) return
      console.error('获取调拨统计失败:', e)
    }
  }

  const onRefresh = () => {
    refreshing.value = true
    loadTransferStats()
    onSearch()
  }
  const onLoad = () => loadList()

  const loadList = async () => {
    if (listRequestRunning) return
    const request = listGeneration
    listRequestRunning = true
    loading.value = true
    try {
      const params = {
        page: pagination.page,
        limit: pagination.pageSize,
        transferNo: searchValue.value || undefined,
        status: activeStatus.value || undefined
      }
      const res = await inventoryApi.getTransferList(params)
      if (request !== listGeneration) return
      let items = res.data?.list || res.data?.items || res.data?.rows || []
      const ids = new Set(transferList.value.map((i) => i.id))
      transferList.value.push(...items.filter((i) => !ids.has(i.id)))
      pagination.total = res.data?.total || items.length
      finished.value = transferList.value.length >= pagination.total || items.length === 0
      pagination.page++
    } catch (e) {
      if (request !== listGeneration) return
      console.error('获取调拨单列表失败:', e)
      showToast(getApiErrorMessage(e, '获取调拨单列表失败'))
      finished.value = true
    } finally {
      if (request === listGeneration) {
        listRequestRunning = false
        loading.value = false
        refreshing.value = false
      }
    }
  }

  const changeStatus = async (item, newStatus) => {
    if (actionLoadingId.value !== null) return
    actionLoadingId.value = item.id
    const labels = { pending: '提交审批', completed: '执行调拨' }
    try {
      await showConfirmDialog({
        title: labels[newStatus],
        message: `确定要${labels[newStatus]}调拨单 ${item.transferNo} 吗？`
      })
      await inventoryApi.updateTransferStatus(item.id, newStatus)
      showToast(newStatus === 'completed' ? '调拨已提交，待财务审核后更新正式库存' : '操作成功')
      item.status = newStatus
      await loadTransferStats()
    } catch (e) {
      if (e !== 'cancel' && e !== 'close') showToast(getApiErrorMessage(e, '操作失败'))
    } finally {
      actionLoadingId.value = null
    }
  }

  onMounted(() => {
    loadTransferStats()
    loadList()
  })
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    loadTransferStats()
    onSearch()
  })
</script>

<style lang="scss" scoped>
  .transfer-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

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
      &.draft {
        color: var(--text-secondary);
      }
      &.accent {
        color: var(--color-primary-text);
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

  .search-section {
    padding: 4px 0;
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
    transition: background-color 0.25s, border-color 0.25s, color 0.25s, box-shadow 0.25s, opacity 0.25s, transform 0.25s;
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
      background: rgba(59, 130, 246, 0.1);
      border-color: var(--color-primary);
      color: var(--color-primary-text);
      .chip-badge {
        background: var(--color-primary);
        color: var(--text-primary);
      }
    }
  }

  .list-area {
    padding-top: 4px;
  }
  .order-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: 12px;
    margin-bottom: 10px;
    overflow: hidden;
    border: 1px solid var(--surface-border, var(--border-subtle));
    animation: fadeInUp 0.35s ease-out both;
    &:active {
      transform: scale(0.98);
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

  .card-accent {
    width: 4px;
    flex-shrink: 0;
    &.status-draft {
      background: linear-gradient(180deg, var(--text-secondary), var(--text-disabled));
    }
    &.status-pending {
      background: linear-gradient(180deg, var(--color-warning), var(--color-warning));
    }
    &.status-approved {
      background: linear-gradient(180deg, var(--color-primary), var(--color-accent));
    }
    &.status-completed {
      background: linear-gradient(180deg, var(--color-success), var(--ds-green-strong));
    }
    &.status-cancelled {
      background: linear-gradient(180deg, var(--color-danger), var(--color-danger));
    }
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
  }
  .order-code {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
  }
  .status-tag {
    display: inline-flex;
    padding: 1px 8px;
    border-radius: 10px;
    font-size: 0.625rem;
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
  .order-qty {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-secondary);
    .qty-unit {
      font-size: 0.625rem;
      opacity: 0.7;
    }
  }

  .transfer-route {
    display: flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 8px;
    .route-from,
    .route-to {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--color-primary-text);
    }
  }

  .card-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-bottom: 4px;
  }
  .meta-item {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .card-bottom {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--surface-border, var(--border-subtle));
  }
  .remark-text {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    flex: 1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    margin-right: 8px;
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
      &.confirm {
        background: rgba(59, 130, 246, 0.1);
        color: var(--color-primary-text);
      }
      &.complete {
        background: rgba(16, 185, 129, 0.1);
        color: var(--color-success-text);
      }
    }
  }
</style>
