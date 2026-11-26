<!--
/**
 * Transaction.vue
 * @description 库存流水报表页面
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <div class="transaction-page">
    <NavBar title="库存流水" left-arrow @click-left="router.back()">
      <template #right>
        <DataYearPicker compact />
      </template>
    </NavBar>

    <div class="content-wrapper">
      <!-- 统计概览 -->
      <div class="stats-banner">
        <div class="stat-item">
          <span class="stat-num">{{ statistics.totalTransactions }}</span>
          <span class="stat-label">总流水</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num in">{{ statistics.inboundCount }}</span>
          <span class="stat-label">入库</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num out">{{ statistics.outboundCount }}</span>
          <span class="stat-label">出库</span>
        </div>
        <div class="stat-divider"></div>
        <div class="stat-item">
          <span class="stat-num transfer">{{ statistics.transferCount }}</span>
          <span class="stat-label">调拨</span>
        </div>
      </div>

      <!-- 搜索栏 -->
      <div class="search-section">
        <Search
          v-model="searchValue"
          placeholder="搜索物料名称/编码"
          @search="onSearch"
          @clear="onSearch"
        />
      </div>

      <!-- 横向滑动筛选标签 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="tab in typeTabs"
            :key="tab.value"
            class="filter-chip"
            :class="{ active: activeType === tab.value }"
            @click="switchType(tab.value)"
          >
            <SvgIcon :name="tab.icon" size="0.875rem" />
            <span class="chip-text">{{ tab.label }}</span>
            <span v-if="getChipCount(tab.value)" class="chip-badge">{{
              getChipCount(tab.value)
            }}</span>
          </div>
        </div>
      </div>

      <!-- 流水列表 -->
      <div class="list-area">
        <PullRefresh v-model="refreshing" @refresh="onRefresh">
          <Empty v-if="transactionList.length === 0 && !loading" description="暂无流水记录" />

          <List
            v-model:loading="loading"
            :finished="finished"
            :immediate-check="false"
            finished-text="没有更多了"
            @load="onLoad"
          >
            <div
              v-for="(item, index) in transactionList"
              :key="item.id"
              class="order-card"
              :style="{ animationDelay: `${index * 0.03}s` }"
            >
              <div class="card-accent" :class="getAccentClass(item.transactionType)"></div>
              <div class="card-body">
                <!-- 第一行: 交易类型 + 数量 -->
                <div class="card-top">
                  <div class="code-area">
                    <div class="type-icon" :class="getAccentClass(item.transactionType)">
                      <Icon :name="getTypeIcon(item.transactionType)" size="14" />
                    </div>
                    <span class="type-text">{{
                      item.transactionTypeText || item.transactionType
                    }}</span>
                  </div>
                  <span class="tx-qty" :class="getQtyClass(item.transactionType)">
                    {{ getQtyPrefix(item.transactionType) }}{{ Math.abs(item.quantity) }}
                  </span>
                </div>

                <!-- 第二行: 物料信息 -->
                <div class="order-title">
                  {{ item.materialName || '-' }}
                  <span class="mat-code">{{ item.materialCode || '' }}</span>
                </div>

                <!-- 第三行: 详细信息 -->
                <div class="card-meta">
                  <span class="meta-item" v-if="item.locationName">
                    <Icon name="location-o" size="12" /> {{ item.locationName }}
                  </span>
                  <span class="meta-item mono" v-if="item.transactionNo || item.referenceNo">
                    {{ item.transactionNo || item.referenceNo }}
                  </span>
                </div>

                <!-- 第四行: 变动前后 + 底部 -->
                <div
                  class="card-bottom"
                  v-if="item.beforeQuantity !== null && item.beforeQuantity !== undefined"
                >
                  <div class="qty-change">
                    <span class="change-before">{{ item.beforeQuantity }}</span>
                    <Icon name="arrow" size="10" color="var(--text-tertiary)" />
                    <span class="change-after">{{ item.afterQuantity }}</span>
                  </div>
                  <div class="bottom-info">
                    <span class="meta-item" v-if="item.operator">{{ item.operator }}</span>
                    <span class="meta-item mono">{{ item.transactionTime || '' }}</span>
                  </div>
                </div>
                <div class="card-bottom" v-else>
                  <div></div>
                  <div class="bottom-info">
                    <span class="meta-item" v-if="item.operator">{{ item.operator }}</span>
                    <span class="meta-item mono">{{ item.transactionTime || '' }}</span>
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
  defineOptions({ name: 'InventoryTransaction' })
  import { ref, reactive, onMounted, onActivated } from 'vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { useRouter } from 'vue-router'
  import { NavBar, Search, Icon, Empty, PullRefresh, List, showToast } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { inventoryApi } from '@/api'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const searchValue = ref('')
  const refreshing = ref(false)
  const loading = ref(false)
  const finished = ref(false)
  const transactionList = ref([])
  const activeType = ref('')

  // 统计数据
  const statistics = reactive({
    totalTransactions: 0,
    inboundCount: 0,
    outboundCount: 0,
    transferCount: 0,
    checkCount: 0
  })

  // 类型筛选标签（含图标）
  const typeTabs = [
    { label: '全部', value: '', icon: 'apps' },
    { label: '入库', value: 'inbound', icon: 'badge-check' },
    { label: '出库', value: 'outbound', icon: 'shield' },
    { label: '调拨', value: 'transfer', icon: 'cog' },
    { label: '盘点', value: 'check', icon: 'clipboard-check' }
  ]

  // 分页参数
  const pagination = reactive({ page: 1, pageSize: 20, total: 0 })

  // 入库类型集合
  const inboundTypes = [
    'inbound',
    'in',
    'purchase_inbound',
    'production_inbound',
    'outsourced_inbound',
    'sales_return',
    'purchase_return',
    'sales_exchange_return',
    'adjustment_in',
    'manual_in',
    'other_inbound',
    'production_return'
  ]

  // 出库类型集合
  const outboundTypes = [
    'outbound',
    'out',
    'sales_outbound',
    'production_outbound',
    'outsourced_outbound',
    'sale',
    'sales_exchange_out',
    'adjustment_out',
    'manual_out',
    'other_outbound'
  ]

  // 调拨类型集合
  const transferTypes = ['transfer', 'transfer_in', 'transfer_out']

  // 获取筛选标签计数
  const getChipCount = (type) => {
    if (!type) return statistics.totalTransactions
    if (type === 'inbound') return statistics.inboundCount
    if (type === 'outbound') return statistics.outboundCount
    if (type === 'transfer') return statistics.transferCount
    if (type === 'check') return statistics.checkCount
    return 0
  }

  // 获取色条颜色类名
  const getAccentClass = (type) => {
    if (inboundTypes.includes(type)) return 'accent-green'
    if (outboundTypes.includes(type)) return 'accent-red'
    if (transferTypes.includes(type)) return 'accent-purple'
    if (type === 'check') return 'accent-yellow'
    return 'accent-blue'
  }

  // 获取类型图标
  const getTypeIcon = (type) => {
    if (inboundTypes.includes(type)) return 'down'
    if (outboundTypes.includes(type)) return 'upgrade'
    if (transferTypes.includes(type)) return 'exchange'
    if (type === 'check') return 'todo-list-o'
    return 'orders-o'
  }

  // 获取数量显示前缀
  const getQtyPrefix = (type) => {
    if (inboundTypes.includes(type)) return '+'
    if (outboundTypes.includes(type)) return '-'
    return ''
  }

  // 获取数量显示样式类
  const getQtyClass = (type) => {
    if (inboundTypes.includes(type)) return 'qty-in'
    if (outboundTypes.includes(type)) return 'qty-out'
    return 'qty-neutral'
  }

  // 搜索
  const onSearch = () => {
    resetAndLoad()
  }
  const switchType = (v) => {
    activeType.value = v
    resetAndLoad()
  }
  const onRefresh = () => {
    refreshing.value = true
    resetAndLoad()
  }
  let listRequestSeq = 0
  const onLoad = () => loadTransactions()
  const resetAndLoad = () => {
    listRequestSeq += 1
    transactionList.value = []
    pagination.page = 1
    pagination.total = 0
    finished.value = false
    loadTransactions()
  }

  // 加载流水记录
  const loadTransactions = async () => {
    const token = ++listRequestSeq
    loading.value = true
    try {
      const params = {
        page: pagination.page,
        pageSize: pagination.pageSize,
        materialName: searchValue.value || undefined,
        transactionType: activeType.value || undefined
      }
      const response = await inventoryApi.getTransactionList(params)
      if (token !== listRequestSeq) return
      let responseData = response.data !== undefined ? response.data : response
      let items =
        responseData.items || responseData.list || (Array.isArray(responseData) ? responseData : [])

      const ids = new Set(transactionList.value.map((i) => i.id))
      transactionList.value.push(...items.filter((i) => !ids.has(i.id)))
      const rawTotal = responseData.total
      const hasTotal = rawTotal !== undefined && rawTotal !== null && Number.isFinite(Number(rawTotal))
      pagination.total = hasTotal ? Number(rawTotal) : transactionList.value.length

      if (responseData.statistics) Object.assign(statistics, responseData.statistics)

      finished.value =
        items.length === 0 ||
        (hasTotal ? transactionList.value.length >= Number(rawTotal) : items.length < pagination.pageSize)
      pagination.page++
    } catch (error) {
      if (token !== listRequestSeq) return
      console.error('获取库存流水失败:', error)
      showToast(getApiErrorMessage(error, '获取库存流水失败'))
      finished.value = true
    } finally {
      if (token === listRequestSeq) {
        loading.value = false
        refreshing.value = false
      }
    }
  }

  let activatedOnce = false
  onMounted(() => loadTransactions())
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    resetAndLoad()
  })
</script>

<style lang="scss" scoped>
  .transaction-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

  // ========== 统计概览 ==========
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
      &.in {
        color: var(--ds-green-strong);
      }
      &.out {
        color: var(--color-danger-text);
      }
      &.transfer {
        color: var(--ds-purple-strong);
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

  // ========== 搜索 ==========
  .search-section {
    padding: 4px 0;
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
    -webkit-overflow-scrolling: touch;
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
    transition: background-color 0.25s ease, border-color 0.25s ease, color 0.25s ease, box-shadow 0.25s ease, opacity 0.25s ease, transform 0.25s ease;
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

  // ========== 流水卡片 ==========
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
    box-shadow: none;
    transition: background-color 0.2s ease, border-color 0.2s ease, color 0.2s ease, box-shadow 0.2s ease, opacity 0.2s ease, transform 0.2s ease;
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
    &.accent-green {
      background: linear-gradient(180deg, var(--color-success), var(--ds-green-strong));
    }
    &.accent-red {
      background: linear-gradient(180deg, var(--color-danger), var(--color-danger));
    }
    &.accent-purple {
      background: linear-gradient(180deg, var(--ds-purple), var(--ds-purple-strong));
    }
    &.accent-yellow {
      background: linear-gradient(180deg, var(--color-warning), var(--color-warning));
    }
    &.accent-blue {
      background: linear-gradient(180deg, var(--color-primary), var(--color-accent));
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
    min-width: 0;
  }

  .type-icon {
    width: 28px;
    height: 28px;
    border-radius: 7px;
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    &.accent-green {
      background: rgba(16, 185, 129, 0.12);
      color: var(--color-success-text);
    }
    &.accent-red {
      background: rgba(239, 68, 68, 0.12);
      color: var(--color-danger-text);
    }
    &.accent-purple {
      background: rgba(168, 85, 247, 0.12);
      color: var(--module-purple-text);
    }
    &.accent-yellow {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
    &.accent-blue {
      background: rgba(59, 130, 246, 0.12);
      color: var(--color-primary-text);
    }
  }

  .type-text {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
  }

  .tx-qty {
    font-size: 1rem;
    font-weight: 800;
    font-family: var(--font-ui);
    flex-shrink: 0;
    &.qty-in {
      color: var(--color-success-text);
    }
    &.qty-out {
      color: var(--color-danger-text);
    }
    &.qty-neutral {
      color: var(--text-primary);
    }
  }

  .order-title {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-secondary);
    margin-bottom: 8px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    .mat-code {
      font-size: 0.6875rem;
      color: var(--text-tertiary);
      font-family: var(--font-ui);
      margin-left: 6px;
    }
  }

  .card-meta {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    margin-bottom: 4px;
  }
  .meta-item {
    display: flex;
    align-items: center;
    gap: 2px;
    font-size: 0.6875rem;
    color: var(--text-tertiary);
    &.mono {
      font-family: var(--font-ui);
    }
  }

  .card-bottom {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--surface-border, var(--border-subtle));
  }

  .qty-change {
    display: flex;
    align-items: center;
    gap: 4px;
    .change-before {
      font-size: 0.75rem;
      color: var(--text-tertiary);
      font-family: var(--font-ui);
    }
    .change-after {
      font-size: 0.75rem;
      font-weight: 600;
      color: var(--text-primary);
      font-family: var(--font-ui);
    }
  }

  .bottom-info {
    display: flex;
    align-items: center;
    gap: 8px;
  }
</style>
