<!--
/**
 * Traceability.vue
 * @description 质量追溯管理 — 批次列表页面
 * @date 2026-04-15
 * @version 1.0.0
 */
-->
<template>
  <div class="traceability-page">
    <NavBar title="追溯管理" left-arrow @click-left="$router.go(-1)">
      <template #right>
        <VanIcon name="search" size="18" @click="showSearchPanel = !showSearchPanel" />
      </template>
    </NavBar>

    <div class="content-wrapper">
      <!-- 搜索面板 -->
      <div v-if="showSearchPanel" class="search-section">
        <Search
          v-model="searchKeyword"
          placeholder="搜索物料编码或批次号..."
          @search="handleSearch"
          @clear="handleClear"
        />
      </div>

      <!-- 横向滑动筛选标签 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="tab in filterTabs"
            :key="tab.value"
            class="filter-chip"
            :class="{ active: activeFilter === tab.value }"
            @click="switchFilter(tab.value)"
          >
            <SvgIcon :name="tab.icon" size="14px" />
            <span class="chip-text">{{ tab.label }}</span>
          </div>
        </div>
      </div>

      <!-- 批次列表 -->
      <div class="batch-list">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <!-- 空状态 -->
          <Empty v-if="batches.length === 0 && !loading" description="暂无追溯记录" />

          <List
            v-model:loading="loading"
            :finished="finished"
            :immediate-check="false"
            finished-text="没有更多了"
            @load="loadBatches(false)"
          >
            <!-- 批次卡片 -->
            <div
              v-for="(batch, index) in batches"
              :key="batch.batchNumber + '-' + index"
              class="batch-card"
              @click="viewBatchDetail(batch)"
            >
              <!-- 卡片头部 -->
              <div class="card-header">
                <div
                  class="batch-type-indicator"
                  :class="batch.type === 'product' ? 'type-product' : 'type-material'"
                >
                  {{ batch.type === 'product' ? '成品' : '原料' }}
                </div>
                <div class="batch-time">{{ formatDate(batch.createdAt) }}</div>
              </div>

              <!-- 卡片主体 -->
              <div class="card-body">
                <div class="material-code-row">
                  <span class="material-icon"><SvgIcon :name="batch.type === 'product' ? 'archive' : 'cube'" size="16px" /></span>
                  <span class="material-code">{{ batch.materialCode }}</span>
                </div>
                <div class="batch-number-row">
                  <span class="label">批次号</span>
                  <span class="value">{{ batch.batchNumber }}</span>
                </div>
              </div>

              <!-- 卡片底部：操作提示 -->
              <div class="card-footer">
                <span class="trace-hint">
                  <VanIcon name="guide-o" size="14" />
                  点击查看追溯链路
                </span>
                <VanIcon name="arrow" size="14" color="var(--text-tertiary)" />
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { ref, onMounted, onActivated } from 'vue'
  import { useRouter } from 'vue-router'
  import SvgIcon from '@/components/icons/index.vue'
  import { NavBar, Icon as VanIcon, Search, PullRefresh, List, Empty, showToast } from 'vant'
  import { qualityApi } from '@/api'
  import { extractApiPaginated } from '@/utils/apiHelper'

  const router = useRouter()

  // 响应式数据
  const batches = ref([])
  const loading = ref(false)
  const refreshing = ref(false)
  const finished = ref(false)
  const page = ref(1)
  const pageSize = 20
  const searchKeyword = ref('')
  const activeFilter = ref('all')
  const showSearchPanel = ref(false)

  let traceRequestSeq = 0
  let activatedOnce = false

  // 筛选标签配置
  const filterTabs = ref([
    { label: '全部', value: 'all', icon: 'apps' },
    { label: '原料', value: 'material', icon: 'cube' },
    { label: '成品', value: 'product', icon: 'archive' }
  ])

  // 格式化日期
  const formatDate = (dateStr) => {
    if (!dateStr) return ''
    const date = new Date(dateStr)
    const now = new Date()
    const diffMs = now - date
    const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))

    if (diffDays === 0) return '今天'
    if (diffDays === 1) return '昨天'
    if (diffDays < 7) return `${diffDays}天前`
    return date.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' })
  }

  // 加载批次数据（服务端 keyword / type / 分页）
  const loadBatches = async (reset = false) => {
    if (!reset && (loading.value || finished.value)) return
    const requestSeq = ++traceRequestSeq
    if (reset) {
      page.value = 1
      finished.value = false
    }
    loading.value = true

    try {
      const response = await qualityApi.getTraceabilityRecords({
        page: page.value,
        pageSize,
        keyword: searchKeyword.value.trim() || undefined,
        type: activeFilter.value !== 'all' ? activeFilter.value : undefined
      })
      if (requestSeq !== traceRequestSeq) return

      const { list, total } = extractApiPaginated(response)
      if (reset) {
        batches.value = list
      } else {
        const seen = new Set(batches.value.map((b) => `${b.materialCode}::${b.batchNumber}`))
        batches.value.push(...list.filter((b) => !seen.has(`${b.materialCode}::${b.batchNumber}`)))
      }

      if (list.length < pageSize || (total >= 0 && batches.value.length >= total)) {
        finished.value = true
      } else {
        page.value += 1
      }
    } catch (error) {
      if (requestSeq !== traceRequestSeq) return
      console.error('加载追溯批次失败:', error)
      showToast('加载失败，请重试')
      finished.value = true
    } finally {
      if (requestSeq === traceRequestSeq) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  const switchFilter = (val) => {
    if (activeFilter.value === val) return
    activeFilter.value = val
    loadBatches(true)
  }

  // 下拉刷新
  const onRefresh = () => {
    refreshing.value = true
    loadBatches(true)
  }

  // 搜索
  const handleSearch = () => {
    loadBatches(true)
  }

  const handleClear = () => {
    searchKeyword.value = ''
    loadBatches(true)
  }

  // 查看批次详情 — 跳转到追溯详情页
  const viewBatchDetail = (batch) => {
    router.push({
      path: '/quality/traceability/detail',
      query: {
        materialCode: batch.materialCode,
        batchNumber: batch.batchNumber,
        type: batch.type
      }
    })
  }

  onMounted(() => {
    loadBatches(true)
  })

  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    loadBatches(true)
  })
</script>

<style lang="scss" scoped>
  .traceability-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }

  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

  // 搜索区域
  .search-section {
    padding: 8px 0;
    animation: slideDown 0.2s ease-out;
  }

  @keyframes slideDown {
    from {
      opacity: 0;
      transform: translateY(-10px);
    }
    to {
      opacity: 1;
      transform: translateY(0);
    }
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
    transition: background-color 0.25s ease, border-color 0.25s ease, color 0.25s ease, box-shadow 0.25s ease, opacity 0.25s ease, transform 0.25s ease;
    cursor: pointer;
    .chip-text { font-weight: 500; }
    &.active {
      background: var(--color-accent-bg, rgba(59, 130, 246, 0.1));
      border-color: var(--color-accent, var(--color-primary));
      color: var(--color-accent-text, var(--color-primary));
    }
  }

  // 批次列表
  .batch-list {
    padding-top: 8px;
  }

  // 批次卡片
  .batch-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    border: 1px solid var(--van-border-color);
    margin-bottom: 10px;
    overflow: hidden;
    box-shadow: none;
    transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
    animation: fadeInUp 0.35s ease-out both;

    &:active {
      transform: scale(0.98);
      box-shadow: none;
    }

    // 渐进动画
    @for $i from 1 through 20 {
      &:nth-child(#{$i}) {
        animation-delay: #{$i * 0.04}s;
      }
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

  // 卡片头部
  .card-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 10px 14px 0;
  }

  .batch-type-indicator {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 4px 10px;
    border-radius: 20px;
    font-size: 0.6875rem;
    font-weight: 600;
    letter-spacing: 0.5px;
    line-height: 1;
    vertical-align: middle;

    &.type-product {
      background: color-mix(in srgb, var(--color-primary) 15%, transparent);
      color: #4ba8c0;
    }

    &.type-material {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
  }

  .batch-time {
    font-size: 0.75rem;
    color: var(--text-tertiary);
  }

  // 卡片主体
  .card-body {
    padding: 10px 14px;
  }

  .material-code-row {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 8px;

    .material-icon {
      font-size: 1.5rem;
      line-height: 1;
    }

    .material-code {
      font-size: 0.9375rem;
      font-weight: 600;
      color: var(--text-primary);
      word-break: break-all;
    }
  }

  .batch-number-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 6px 10px;
    background: var(--bg-primary);
    border-radius: 8px;

    .label {
      font-size: 0.75rem;
      color: var(--text-tertiary);
      flex-shrink: 0;
    }

    .value {
      font-size: 0.8125rem;
      color: var(--text-secondary);
      font-family: var(--font-ui);
      word-break: break-all;
    }
  }

  // 卡片底部
  .card-footer {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 8px 14px;
    border-top: 1px solid var(--van-border-color);

    .trace-hint {
      display: flex;
      align-items: center;
      gap: 4px;
      font-size: 0.75rem;
      color: var(--text-tertiary);
    }
  }

  // 加载更多
  .loading-more {
    display: flex;
    justify-content: center;
    padding: 20px 0;
  }
</style>
