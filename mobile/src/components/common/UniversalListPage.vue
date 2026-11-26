<!--
/**
 * UniversalListPage.vue - 通用列表页面组件
 * @description 根据配置自动渲染列表页面 — 统一卡片风格
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <div class="universal-page">
    <NavBar
      :title="config.title || listTitle || $route.meta?.title || '数据列表'"
      left-arrow
      @click-left="goBack"
    >
      <template #right>
        <div v-if="headerActions.length" class="nav-actions">
          <button
            type="button"
            :aria-label="action.label || action.action || '操作'"
            v-for="action in headerActions"
            :key="action.action || action.label || action.icon"
            class="nav-action"
            @click="handleHeaderAction(action)"
            v-permission="action.permission || ''"
          >
            <SvgIcon :name="action.icon || 'plus'" size="1.125rem" aria-hidden="true" />
          </button>
        </div>
      </template>
    </NavBar>

    <div class="page-body">
      <!-- 统计概览 — 横排统计条 -->
      <div class="stats-banner" v-if="statsData && statsData.length > 0">
        <template v-for="(stat, idx) in statsData" :key="stat.label">
          <div class="stat-item">
            <span class="stat-num" :class="stat.iconClass">{{ stat.value }}</span>
            <span class="stat-label">{{ stat.label }}</span>
          </div>
          <div v-if="idx < statsData.length - 1" class="stat-divider"></div>
        </template>
      </div>

      <!-- 搜索与数据年度栏 -->
      <div v-if="config.searchPlaceholder || showFilter || showDataYearPicker" class="search-section">
        <Search
          v-if="config.searchPlaceholder || showFilter"
          v-model="searchValue"
          class="search-section__input"
          :placeholder="config.searchPlaceholder || '搜索...'"
        />
        <div v-else class="search-section__spacer"></div>
        <DataYearPicker v-if="showDataYearPicker" compact />
      </div>

      <!-- 横向滑动筛选标签 -->
      <div v-if="filterTabs.length > 0" class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="tab in filterTabs"
            :key="tab.value"
            class="filter-chip"
            :class="{ active: activeTag === tab.value }"
            @click="handleFilterTab(tab.value)"
          >
            <span class="chip-text">{{ tab.label }}</span>
            <span v-if="getTabCount(tab.value)" class="chip-badge">{{
              getTabCount(tab.value)
            }}</span>
          </div>
        </div>
      </div>

      <!-- 列表 -->
      <div class="list-area">
        <!-- 骨架屏（首屏加载时显示） -->
        <div v-if="initialLoading" class="skeleton-list">
          <div v-for="i in 3" :key="i" class="skeleton-card">
            <div class="skeleton-accent"></div>
            <div class="skeleton-body">
              <div class="skeleton-line title"></div>
              <div class="skeleton-line subtitle"></div>
              <div class="skeleton-line detail"></div>
            </div>
          </div>
        </div>

        <PullRefresh v-else v-model="refreshing" @refresh="onRefresh">
          <Empty
            v-if="filteredItems.length === 0 && !loading && !error"
            :description="emptyYearDescription"
          >
            <Button
              v-if="showDataYearPicker && !isAllDataYears"
              size="small"
              plain
              type="primary"
              class="empty-year-action"
              @click="handleViewAllYears"
            >
              查看全部年度
            </Button>
          </Empty>

          <List
            v-model:loading="loading"
            v-model:error="error"
            error-text="加载失败，点击重试"
            :finished="finished"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="(item, index) in filteredItems"
              :key="getItemKey(item, index)"
              class="list-card"
              @click="handleItemClick(item)"
            >
              <!-- 左侧色条 -->
              <div class="card-accent" :class="getAccentColor(item)"></div>

              <!-- 卡片主体 -->
              <div class="card-body">
                <!-- 第一行: 标题 + 状态标签 -->
                <div class="card-top">
                  <div class="title-area">
                    <div v-if="getIconName(item)" class="item-icon" :class="getAccentColor(item)">
                      <SvgIcon :name="getIconName(item)" size="0.875rem" />
                    </div>
                    <span class="item-title">{{ getFieldValue(item, config.fields.title) }}</span>
                  </div>
                  <template v-if="config.fields.tags && config.fields.tags.length">
                    <span
                      v-for="tag in config.fields.tags"
                      :key="tag.field"
                      class="status-tag"
                      :class="getTagClass(item, tag)"
                      >{{ getTagText(item, tag) }}</span
                    >
                  </template>
                  <template v-else-if="config.fields.status">
                    <span class="status-tag" :class="getStatusAccent(item)">{{
                      getStatusText(item)
                    }}</span>
                  </template>
                </div>

                <!-- 第二行: 副标题 -->
                <div class="item-subtitle" v-if="config.fields.subtitle">
                  {{ getFieldValue(item, config.fields.subtitle) }}
                </div>

                <!-- 进度条 -->
                <div v-if="config.fields.progress" class="progress-section">
                  <div class="progress-bar">
                    <div
                      class="progress-fill"
                      :class="'fill-' + getProgressLevel(item)"
                      :style="{ width: getProgressValue(item) + '%' }"
                    ></div>
                  </div>
                  <span class="progress-text">{{ Math.round(getProgressValue(item)) }}%</span>
                </div>

                <!-- 详细信息网格 -->
                <div v-if="config.fields.details" class="detail-grid">
                  <div
                    v-for="(detail, dIdx) in config.fields.details"
                    :key="dIdx"
                    class="detail-item"
                  >
                    <span class="detail-label">{{ detail.label }}</span>
                    <span class="detail-value">{{ formatDetailValue(item, detail) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </List>
        </PullRefresh>
      </div>
    </div>

    <!-- 回到顶部 -->
    <BackTop bottom="80" right="16" />
  </div>
</template>

<script setup>
  import { ref, computed, watch, onMounted, onActivated, onDeactivated, getCurrentInstance } from 'vue'
  import { useRouter } from 'vue-router'
  import { NavBar, Search, PullRefresh, List, Empty, Button, BackTop } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { ALL_DATA_YEARS, isAllDataYears, selectedDataYear, setDataYear } from '@/utils/dataYear'
  import dayjs from 'dayjs'
  import { useDebouncedRef } from '@/composables/useDebounce'
  import { usePagination } from '@/composables/usePagination'
  import { getMutationRevision, runFreshRead } from '@/utils/apiReadCache'
  import { getAiBusinessHandoff, getAiBusinessFilterParams, watchAiBusinessHandoff } from '@/utils/aiBusinessHandoff'

  const props = defineProps({
    config: { type: Object, required: true },
    apiFunction: { type: Function, required: true },
    showAdd: { type: Boolean, default: undefined },
    addPermission: { type: String, default: '' },
    showFilter: { type: Boolean, default: false },
    listTitle: { type: String, default: '' }
  })

  const emit = defineEmits(['add', 'filter', 'item-click', 'item-more', 'header-action'])

  const instance = getCurrentInstance()
  const router = useRouter()
  let handoff = getAiBusinessHandoff(router.currentRoute?.value?.query)
  let handoffFilters = getAiBusinessFilterParams(handoff)
  const searchValue = ref(handoff.keyword || handoff.search || handoff.orderNo || '')
  const debouncedSearch = useDebouncedRef(searchValue, 300)  // 搜索防抖 300ms
  const activeTag = ref(handoff.status || 'all')
  const {
    list: items, loading, finished, refreshing, error, initialized,
    total: totalCount, payload, onLoad: loadNextPage, onRefresh: refreshPage, pageSize: queryPageSize,
  } = usePagination(params => props.apiFunction(params), {
    immediate: false,
    initialPage: handoff.page, initPageSize: handoff.pageSize,
    getItemKey: item => item?.[props.config.fields.id] ?? item?.id ?? item?._id,
  })
  const initialLoading = computed(() => !initialized.value)
  const statistics = computed(() => calculateStatistics(items.value, payload.value))

  // 筛选标签 — 优先使用 config.filterTabs，其次 config.tags
  const filterTabs = computed(() => props.config.filterTabs || props.config.tags || [])
  const showDataYearPicker = computed(() => props.config.showDataYear !== false)
  const emptyYearDescription = computed(() =>
    showDataYearPicker.value && !isAllDataYears.value
      ? `暂无 ${selectedDataYear.value} 年数据`
      : '暂无数据'
  )
  const handleViewAllYears = () => setDataYear(ALL_DATA_YEARS)
  const showDefaultAdd = computed(() => props.showAdd ?? Boolean(instance?.vnode?.props?.onAdd))
  const hasItemClickListener = computed(() => Boolean(instance?.vnode?.props?.onItemClick))

  const headerActions = computed(() => {
    const configuredActions = props.config.headerActions || []
    if (configuredActions.length > 0) return configuredActions
    if (!showDefaultAdd.value) return []
    return [
      {
        icon: 'plus',
        label: '新增',
        action: 'add',
        permission: props.addPermission
      }
    ]
  })

  // 统计数据
  const statsData = computed(() => {
    if (!props.config.stats) return []
    return props.config.stats.map((stat) => ({
      label: stat.label,
      value: (statistics.value[stat.field] || 0).toString() + (stat.suffix || ''),
      icon: stat.icon,
      iconClass: stat.iconClass
    }))
  })

  // A business-type filter can differ from the status badge (for example bank reconciliation).
  const filterField = computed(() => props.config.filterField ||
    props.config.fields.status?.field || props.config.fields.status)

  const getTabCount = (value) => {
    if (value === 'all') return totalCount.value > 0 ? totalCount.value : items.value.length
    if (filterField.value) {
      const field = filterField.value
      const values = props.config.filterAliases?.[value] || [value]
      return items.value.filter((i) => values.includes(i[field])).length
    }
    return 0
  }

  // 过滤后的列表（客户端筛选已加载的数据）
  const filteredItems = computed(() => {
    let filtered = items.value
    if (activeTag.value !== 'all') {
      filtered = filtered.filter((item) => {
        if (filterField.value) {
          const field = filterField.value
          const values = props.config.filterAliases?.[activeTag.value] || [activeTag.value]
          return values.includes(item[field])
        }
        return true
      })
    }
    return filtered
  })

  // 搜索词变化时重新加载（服务端搜索）
  let routeSearch = null
  watch(debouncedSearch, value => {
    if (routeSearch === value) { routeSearch = null; return }
    routeSearch = null
    loadData(true)
  })

  const handleFilterTab = (value) => {
    if (activeTag.value === value) return
    activeTag.value = value
    emit('filter', value)
    loadData(true)
  }

  // 获取字段值
  const getFieldValue = (item, field) => {
    if (typeof field === 'function') return field(item)
    return item?.[field] ?? ''
  }

  const getItemKey = (item, index) => {
    const idField = props.config.fields.id
    const id = idField ? item?.[idField] : undefined
    return id ?? item?.id ?? item?._id ?? index
  }

  // 获取图标名称
  const getIconName = (item) => {
    if (!props.config.fields.icon) return null
    if (typeof props.config.fields.icon === 'function') return props.config.fields.icon(item)
    return props.config.fields.icon
  }

  // 色条颜色 — 基于状态
  const accentMap = {
    draft: 'accent-gray',
    pending: 'accent-gray',
    confirmed: 'accent-blue',
    allocated: 'accent-blue',
    preparing: 'accent-yellow',
    material_issuing: 'accent-yellow',
    material_issued: 'accent-yellow',
    in_progress: 'accent-yellow',
    in_production: 'accent-yellow',
    in_procurement: 'accent-yellow',
    ready_to_ship: 'accent-blue',
    shortage: 'accent-red',
    partial_shipped: 'accent-blue',
    shipped: 'accent-blue',
    delivered: 'accent-green',
    inspection: 'accent-purple',
    warehousing: 'accent-blue',
    processing: 'accent-yellow',
    completed: 'accent-green',
    cancelled: 'accent-red',
    paused: 'accent-red',
    active: 'accent-blue',
    inactive: 'accent-gray',
    approved: 'accent-green',
    rejected: 'accent-red',
    posted: 'accent-green',
    voided: 'accent-gray',
    received: 'accent-green',
    passed: 'accent-green',
    failed: 'accent-red',
    overdue: 'accent-red',
    partial: 'accent-yellow',
    closed: 'accent-gray',
    // 中文状态（财务模块使用）
    '草稿': 'accent-gray',
    '已确认': 'accent-blue',
    '部分付款': 'accent-yellow',
    '已付款': 'accent-green',
    '已逾期': 'accent-red',
    '已取消': 'accent-gray',
    '部分收款': 'accent-yellow',
    '已收款': 'accent-green',
    '正常': 'accent-blue',
    '已作废': 'accent-gray'
  }
  const getAccentColor = (item) => {
    if (props.config.fields.status) {
      const field =
        typeof props.config.fields.status === 'string'
          ? props.config.fields.status
          : props.config.fields.status.field
      return accentMap[item[field]] || 'accent-blue'
    }
    return 'accent-blue'
  }

  // 状态相关
  const getStatusAccent = (item) => {
    if (!props.config.fields.status) return ''
    const field =
      typeof props.config.fields.status === 'string'
        ? props.config.fields.status
        : props.config.fields.status.field
    return 'st-' + (item[field] || 'default')
  }
  const getStatusText = (item) => {
    if (!props.config.fields.status) return ''
    const status =
      item[
        typeof props.config.fields.status === 'string'
          ? props.config.fields.status
          : props.config.fields.status.field
      ]
    const map = props.config.fields.status.map
    return map ? map[status]?.text || status : status
  }

  // Tag 相关
  const getTagClass = (item, tag) => {
    if (!tag.map) return ''
    const val = item[tag.field]
    const entry = tag.map[val]
    if (!entry) return ''
    return 'tag-' + (entry.color || 'default')
  }
  const getTagText = (item, tag) => {
    if (!tag.map) return item[tag.field] || ''
    const val = item[tag.field]
    const entry = tag.map[val]
    return entry ? entry.text : val || ''
  }

  // 格式化详情值
  const formatDetailValue = (item, detail) => {
    let value
    if (typeof detail.field === 'function') {
      value = detail.field(item)
    } else {
      value = item[detail.field]
    }
    if (value === undefined || value === null) value = ''

    const fmt = detail.format || detail.type
    if (fmt === 'date' && value) return (detail.prefix || '') + dayjs(value).format('YYYY-MM-DD')
    if (fmt === 'datetime' && value)
      return (detail.prefix || '') + dayjs(value).format('YYYY-MM-DD HH:mm')
    if (fmt === 'money' && value !== '') {
      const num = Number(value)
      const formatted = isNaN(num)
        ? value
        : num.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
      return (detail.prefix || '') + formatted
    }

    if (detail.prefix) value = detail.prefix + value
    if (detail.suffix) {
      if (typeof detail.suffix === 'string' && detail.suffix.startsWith('_')) {
        value = value + ' ' + (item[detail.suffix] || '')
      } else {
        value = value + ' ' + detail.suffix
      }
    }
    return value === '' ? '—' : value
  }

  // 进度相关
  const getProgressValue = (item) => {
    if (!props.config.fields.progress) return 0
    if (props.config.fields.progress.calculate)
      return props.config.fields.progress.calculate(item).percent || 0
    const current = item[props.config.fields.progress.field] || 0
    const total = item[props.config.fields.progress.total] || 1
    return Math.min((current / total) * 100, 100)
  }
  const getProgressLevel = (item) => {
    if (!props.config.fields.progress) return 'good'
    if (props.config.fields.progress.calculate)
      return props.config.fields.progress.calculate(item).level || 'good'
    const p = getProgressValue(item)
    if (p >= 100) return 'good'
    if (p >= 50) return 'medium'
    return 'low'
  }

  const queryParams = () => {
    const hasFilterAlias = !!props.config.filterAliases?.[activeTag.value]
    return {
      ...handoffFilters,
      search: debouncedSearch.value || undefined,
      keyword: debouncedSearch.value || undefined,
      [props.config.filterParam || 'status']: activeTag.value !== 'all' && !hasFilterAlias ? activeTag.value : undefined,
    }
  }
  const loadData = (refresh = false) => refresh
    ? refreshPage(queryParams())
    : loadNextPage(queryParams())

  const calculateStatistics = (data, responseData = {}) => {
    const stats = {}
    if (!props.config.stats) return stats
    const serverStats = responseData?.statistics
    props.config.stats.forEach((stat) => {
      const serverKey = stat.serverField || stat.field
      if (serverStats && serverStats[serverKey] !== undefined && serverStats[serverKey] !== null) {
        stats[stat.field] = Number(serverStats[serverKey]) || 0
      } else if (stat.field === 'total' || stat.field === 'totalMaterials') {
        stats[stat.field] = totalCount.value > 0 ? totalCount.value : (responseData.total || data.length)
      } else if (stat.field === 'lowStock') {
        stats.lowStock = data.filter((i) => {
          const q = i.quantity || 0
          const m = i.minStock || 0
          return m > 0 && q <= m
        }).length
      } else if (stat.field === 'active') {
        stats.active = data.filter((i) => i.status === 'active').length
      } else if (props.config.fields.status) {
        const field =
          typeof props.config.fields.status === 'string'
            ? props.config.fields.status
            : props.config.fields.status.field
        stats[stat.field] = data.filter((i) => i[field] === stat.field).length
      }
    })
    return stats
  }

  const goBack = () => router.back()
  const handleAdd = () => emit('add')
  const handleHeaderAction = (action = {}) => {
    if (typeof action.handler === 'function') {
      action.handler(action)
      return
    }
    if (action.path || action.route) {
      router.push(action.path || action.route)
      return
    }
    if (action.action === 'add' || action.action === 'create') {
      handleAdd()
      return
    }
    emit('header-action', action)
  }
  const handleItemClick = (item) => {
    if (hasItemClickListener.value) {
      emit('item-click', item)
      return
    }

    if (props.config.detailRoute) {
      const idField = props.config.fields.id
      const id = idField ? item?.[idField] : undefined
      const routeId = id ?? item?.id ?? item?._id
      if (routeId !== undefined && routeId !== null) {
        const route = props.config.detailRoute.replace(':id', routeId)
        router.push(route)
      }
    }
    emit('item-click', item)
  }

  const onLoad = () => loadData()
  const onRefresh = () => runFreshRead(() => loadData(true))
  watchAiBusinessHandoff(router, next => {
    handoff = next
    handoffFilters = getAiBusinessFilterParams(next)
    routeSearch = next.keyword || next.search || next.orderNo || ''
    searchValue.value = routeSearch
    activeTag.value = next.status || 'all'
    queryPageSize.value = next.pageSize
    void refreshPage({ ...queryParams(), keyword: searchValue.value || undefined, search: searchValue.value || undefined }, next.page)
  })
  let deactivatedAtRevision = null
  onDeactivated(() => {
    deactivatedAtRevision = getMutationRevision()
  })
  onActivated(() => {
    if (deactivatedAtRevision !== null && deactivatedAtRevision !== getMutationRevision()) {
      deactivatedAtRevision = null
      void runFreshRead(() => loadData(true))
    }
  })
  onMounted(onLoad)
</script>

<style lang="scss" scoped>
  .universal-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: 0;
  }
  .page-body {
    padding: 0 12px var(--app-bottom-space);
  }

  .nav-actions {
    display: inline-flex;
    align-items: center;
    gap: 12px;
  }

  .nav-action {
    padding: 0;
    border: 0;
    background: transparent;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    color: var(--text-primary);
  }

  // ========== 统计概览 — 经典紧凑横排摘要条 ==========
  .stats-banner {
    display: flex;
    align-items: center;
    justify-content: space-around;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
    min-height: 58px;
    padding: 10px 8px;
    margin: 8px 0 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }
  .stat-item {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
  }
  .stat-num {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 1.125rem;
    font-weight: 600;
    line-height: 1.3;
    color: var(--text-primary);
    &.bg-blue {
      color: var(--ds-blue-text);
    }
    &.bg-purple {
      color: var(--ds-purple-text);
    }
    &.bg-green {
      color: var(--ds-green-text);
    }
    &.bg-red {
      color: var(--ds-red-text);
    }
    &.bg-yellow {
      color: var(--ds-yellow-text);
    }
    &.bg-orange {
      color: var(--ds-orange-text);
    }
  }
  .stat-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .stat-divider {
    width: 1px;
    height: 28px;
    background: var(--van-border-color, var(--surface-border));
  }

  // ========== 搜索 ==========
  .search-section {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 0;

    .search-section__input {
      flex: 1;
      min-width: 0;
      padding-left: 0;
      padding-right: 0;
    }

    .search-section__spacer {
      flex: 1;
    }
  }

  // ========== 横向滑动筛选 ==========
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
    border-radius: var(--radius-sm);
    background: var(--bg-secondary);
    border: 1.5px solid var(--surface-border);
    white-space: nowrap;
    flex-shrink: 0;
    font-size: 0.8125rem;
    color: var(--text-secondary);
    transition:
      color var(--transition-base),
      background-color var(--transition-base),
      border-color var(--transition-base);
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
      background: var(--surface-border);
      color: var(--text-secondary);
      padding: 0 4px;
    }
    &.active {
      background: var(--color-accent-bg, var(--ds-blue-bg));
      border-color: var(--color-accent, var(--ds-blue));
      color: var(--color-accent-text, var(--ds-blue));
      .chip-badge {
        background: var(--color-accent, var(--ds-blue));
        color: var(--color-on-accent);
      }
    }
  }

  // ========== 列表卡片 ==========
  .list-area {
    padding-top: 4px;
  }
  .list-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
    margin-bottom: 8px;
    overflow: hidden;
    border: 1px solid var(--surface-border);
    box-shadow: none;
    transition:
      transform var(--transition-base),
      border-color var(--transition-base);
    animation: fadeInUp 0.35s ease-out both;
    cursor: pointer;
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
    width: 3px;
    flex-shrink: 0;
    &.accent-blue {
      background: var(--ds-blue);
    }
    &.accent-green {
      background: var(--ds-green);
    }
    &.accent-yellow {
      background: var(--ds-yellow);
    }
    &.accent-red {
      background: var(--ds-red);
    }
    &.accent-gray {
      background: var(--ds-gray);
    }
    &.accent-purple {
      background: var(--ds-purple);
    }
  }

  .card-body {
    flex: 1;
    padding: 10px 12px;
    min-width: 0;
  }

  .card-top {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 2px;
  }
  .title-area {
    display: flex;
    align-items: center;
    gap: 8px;
    min-width: 0;
    flex: 1;
  }
  .item-icon {
    width: 32px;
    height: 32px;
    border-radius: var(--radius-sm);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    &.accent-blue {
      background: var(--ds-blue-bg);
      color: var(--ds-blue-text);
    }
    &.accent-green {
      background: var(--ds-green-bg);
      color: var(--ds-green-text);
    }
    &.accent-yellow {
      background: var(--ds-yellow-bg);
      color: var(--ds-yellow-text);
    }
    &.accent-red {
      background: var(--ds-red-bg);
      color: var(--ds-red-text);
    }
    &.accent-gray {
      background: var(--ds-gray-bg);
      color: var(--ds-gray-text);
    }
    &.accent-purple {
      background: var(--ds-purple-bg);
      color: var(--ds-purple-text);
    }
  }
  .item-title {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  // 状态标签
  .status-tag {
    padding: 2px 10px;
    border-radius: var(--radius-sm);
    font-size: 0.625rem;
    font-weight: 700;
    flex-shrink: 0;
    &.st-draft,
    &.st-pending,
    &.tag-default {
      background: var(--ds-gray-bg);
      color: var(--ds-gray-text);
    }
    &.st-confirmed,
    &.st-allocated,
    &.st-ready_to_ship,
    &.st-partial_shipped,
    &.st-shipped,
    &.tag-info {
      background: var(--ds-blue-bg);
      color: var(--ds-blue-text);
    }
    &.st-preparing,
    &.st-material_issuing,
    &.st-material_issued,
    &.st-in_progress,
    &.st-in_production,
    &.st-in_procurement,
    &.st-processing,
    &.tag-warning {
      background: var(--ds-yellow-bg);
      color: var(--ds-yellow-text);
    }
    &.st-inspection,
    &.st-warehousing {
      background: var(--ds-purple-bg);
      color: var(--ds-purple-text);
    }
    &.st-completed,
    &.st-delivered,
    &.tag-success,
    &.st-active {
      background: var(--ds-green-bg);
      color: var(--ds-green-text);
    }
    &.st-cancelled,
    &.st-inactive {
      background: var(--ds-gray-bg);
      color: var(--ds-gray-text);
    }
    &.st-paused,
    &.st-shortage,
    &.st-rejected,
    &.st-overdue,
    &.st-failed,
    &.tag-danger {
      background: var(--ds-red-bg);
      color: var(--ds-red-text);
    }
    &.st-approved,
    &.st-posted,
    &.st-received,
    &.st-passed,
    &.tag-primary {
      background: var(--ds-blue-bg);
      color: var(--ds-blue-text);
    }
    &.st-voided,
    &.st-closed {
      background: var(--ds-gray-bg);
      color: var(--ds-gray-text);
    }
  }

  .item-subtitle {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    margin-bottom: 4px;
    font-family: var(--font-ui);
  }

  // 进度条
  .progress-section {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-bottom: 6px;
  }
  .progress-bar {
    flex: 1;
    height: 6px;
    background: var(--surface-border);
    border-radius: 3px;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    border-radius: 3px;
    transition: width 0.3s;
    &.fill-good {
      background: var(--ds-green);
    }
    &.fill-medium {
      background: var(--ds-yellow);
    }
    &.fill-low {
      background: var(--ds-red);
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

  // 详情网格
  .detail-grid {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    margin-top: 4px;
    padding-top: 6px;
    border-top: 1px solid var(--surface-border);
  }
  .detail-item {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .detail-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .detail-value {
    font-size: 0.75rem;
    font-weight: 600;
    color: var(--text-primary);
  }

  // ========== 骨架屏 ==========
  .skeleton-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 4px;
  }
  .skeleton-card {
    display: flex;
    background: var(--bg-secondary);
    border-radius: var(--radius-md);
    overflow: hidden;
    border: 1px solid var(--surface-border);
  }
  .skeleton-accent {
    width: 3px;
    flex-shrink: 0;
    background: var(--surface-border);
  }
  .skeleton-body {
    flex: 1;
    padding: 14px 12px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .skeleton-line {
    height: 12px;
    border-radius: var(--radius-sm);
    background: var(--bg-tertiary);
    animation: skeletonPulse 1.5s infinite ease-in-out;
    &.title {
      width: 60%;
      height: 14px;
    }
    &.subtitle {
      width: 40%;
    }
    &.detail {
      width: 80%;
    }
  }
  @keyframes skeletonPulse {
    0%,
    100% {
      opacity: 1;
    }
    50% {
      opacity: 0.55;
    }
  }
</style>
