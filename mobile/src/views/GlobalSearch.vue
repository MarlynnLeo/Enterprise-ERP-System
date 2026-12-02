<!--
/**
 * GlobalSearch.vue
 * @description 移动端应用文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="global-search-page">
    <NavBar title="全局搜索" left-arrow @click-left="$router.go(-1)" />

    <div class="search-container">
      <!-- 搜索框 -->
      <div class="search-header">
        <Search
          v-model="searchKeyword"
          placeholder="搜索物料、客户、订单、任务..."
          show-action
          @search="handleSearch"
          @clear="handleClear"
          @focus="handleFocus"
        >
          <template #action>
            <div @click="handleSearch" class="search-action">搜索</div>
          </template>
        </Search>
      </div>

      <!-- 搜索历史 -->
      <div class="search-history" v-if="!searchKeyword && searchHistory.length > 0">
        <div class="section-header">
          <span class="section-title">搜索历史</span>
          <Button size="mini" type="default" @click="clearHistory">清空</Button>
        </div>
        <div class="history-tags">
          <Tag
            v-for="(item, index) in searchHistory"
            :key="index"
            size="medium"
            @click="selectHistory(item)"
          >
            {{ item }}
          </Tag>
        </div>
      </div>

      <!-- 热门搜索 -->
      <div class="hot-search" v-if="!searchKeyword">
        <div class="section-title">常用搜索</div>
        <div class="hot-tags">
          <Tag
            v-for="(item, index) in hotSearches"
            :key="index"
            size="medium"
            type="primary"
            @click="selectHotSearch(item)"
          >
            {{ item }}
          </Tag>
        </div>
      </div>

      <!-- 搜索结果 -->
      <div class="search-results" v-if="searchKeyword && hasSearched">
        <!-- 结果统计 -->
        <div class="result-stats" v-if="totalResults > 0">
          已展示 <span class="stats-number">{{ totalResults }}</span> 条相关结果
        </div>

        <!-- 结果分类标签 -->
        <div class="result-tabs" v-if="totalResults > 0">
          <div
            v-for="category in resultCategories"
            :key="category.key"
            class="result-tab"
            :class="{ active: activeCategory === category.key }"
            @click="selectCategory(category.key)"
          >
            {{ category.label }}
            <span class="tab-count" v-if="category.count > 0">({{ category.count }})</span>
          </div>
        </div>

        <!-- 搜索结果列表 -->
        <div class="result-list" v-if="currentResults.length > 0 || loading || loadError || !finished">
          <PullRefresh v-model="refreshing" @refresh="onRefresh">
            <List
              v-model:loading="loading"
              v-model:error="loadError"
              :finished="finished"
              :immediate-check="false"
              error-text="加载失败，点击重试"
              finished-text="没有更多了"
              @load="onLoad"
            >
              <div
                v-for="(item, index) in currentResults"
                :key="index"
                class="result-item"
                @click="viewDetail(item)"
              >
                <div class="item-header">
                  <div class="item-type">
                    <Icon :name="getTypeIcon(item.type)" size="16" :color="getTypeColor(item.type)" />
                    <span>{{ getTypeLabel(item.type) }}</span>
                  </div>
                  <div class="item-status" v-if="item.status">
                    <div class="status-badge" :class="getStatusClass(item.status, item.type)">
                      {{ getStatusLabel(item.status, item.type) }}
                    </div>
                  </div>
                </div>

                <div class="item-content">
                  <div class="item-title">
                    <span
                      v-for="(segment, segmentIndex) in highlightSegments(item.title)"
                      :key="`title-${index}-${segmentIndex}`"
                      :class="{ highlight: segment.highlight }"
                    >
                      {{ segment.text }}
                    </span>
                  </div>
                  <div class="item-subtitle" v-if="item.subtitle">
                    <span
                      v-for="(segment, segmentIndex) in highlightSegments(item.subtitle)"
                      :key="`subtitle-${index}-${segmentIndex}`"
                      :class="{ highlight: segment.highlight }"
                    >
                      {{ segment.text }}
                    </span>
                  </div>
                  <div class="item-description" v-if="item.description">
                    <span
                      v-for="(segment, segmentIndex) in highlightSegments(item.description)"
                      :key="`description-${index}-${segmentIndex}`"
                      :class="{ highlight: segment.highlight }"
                    >
                      {{ segment.text }}
                    </span>
                  </div>
                </div>

                <div class="item-meta" v-if="item.meta">
                  <div class="meta-item" v-for="(meta, key) in item.meta" :key="key">
                    <span class="meta-label">{{ key }}:</span>
                    <span class="meta-value">{{ meta }}</span>
                  </div>
                </div>
              </div>
            </List>
          </PullRefresh>
        </div>

        <!-- 无结果提示 -->
        <div class="no-results" v-if="hasSearched && !loading && !loadError && finished && totalResults === 0">
          <Empty description="未找到相关结果">
            <div class="empty-actions">
              <Button type="primary" size="small" @click="handleClear">
                重新搜索
              </Button>
            </div>
          </Empty>
        </div>
      </div>

      <!-- 搜索建议 -->
      <div class="search-suggestions" v-if="searchKeyword && !hasSearched && suggestions.length > 0">
        <div class="section-title">搜索建议</div>
        <div class="suggestion-list">
          <div
            v-for="(suggestion, index) in suggestions"
            :key="index"
            class="suggestion-item"
            @click="selectSuggestion(suggestion)"
          >
            <Icon name="search" size="14" color="var(--text-disabled)" />
            <span>
              <span
                v-for="(segment, segmentIndex) in highlightSegments(suggestion)"
                :key="`suggestion-${index}-${segmentIndex}`"
                :class="{ highlight: segment.highlight }"
              >
                {{ segment.text }}
              </span>
            </span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import {
  NavBar, Search, Button, Tag, Icon, PullRefresh, List, Empty,
  showToast, showConfirmDialog
} from 'vant';
import { baseDataApi, salesApi, inventoryApi, productionApi, purchaseApi } from '@/api';
import { navigateMobileDeepLink } from '@/utils/deepLink';
import { extractApiPaginated } from '@/utils/apiHelper';
import { usePageRequestScope } from '@/composables/usePageRequestScope';
import { usePermission } from '@/composables/usePermission';
import {
  getSalesStatusText,
  getSalesStatusColor,
  getPurchaseStatusText,
  getPurchaseStatusColor,
  getProductionStatusText,
  getProductionStatusColor,
  getCommonStatusText,
  getCommonStatusColor
} from '@/constants/systemConstants';

const router = useRouter();
const { authStore, canAccess } = usePermission();
const requestScope = usePageRequestScope({ onLeave: () => clearQuery() });

// 响应式数据
const searchKeyword = ref('');
const searchHistory = ref([]);
const hasSearched = ref(false);
const loading = ref(false);
const finished = ref(true);
const loadError = ref(false);
const refreshing = ref(false);
const activeCategory = ref('all');
const suggestions = ref([]);
const pageSize = 10;
let activeQuery = null;

// 搜索结果
const searchResults = reactive({
  materials: [],
  customers: [],
  suppliers: [],
  orders: [],
  purchase_orders: [],
  tasks: [],
  locations: [],
  boms: []
});

// 热门搜索
const hotSearches = ref([
  '304不锈钢', '客户A', '销售订单', '生产任务',
  '库位A-01', 'BOM清单', '采购订单', '物料清单'
]);

// 结果分类
const resultCategories = ref([
  { key: 'all', label: '全部', count: 0 },
  { key: 'materials', label: '物料', count: 0 },
  { key: 'customers', label: '客户', count: 0 },
  { key: 'suppliers', label: '供应商', count: 0 },
  { key: 'orders', label: '销售订单', count: 0 },
  { key: 'purchase_orders', label: '采购订单', count: 0 },
  { key: 'tasks', label: '任务', count: 0 },
  { key: 'locations', label: '库位', count: 0 },
  { key: 'boms', label: 'BOM', count: 0 }
]);

// 计算属性
const totalResults = computed(() => {
  return Object.values(searchResults).reduce((total, results) => total + results.length, 0);
});

const currentResults = computed(() => {
  if (activeCategory.value === 'all') {
    return Object.values(searchResults).flat();
  }
  return searchResults[activeCategory.value] || [];
});

// 获取类型图标
const getTypeIcon = (type) => {
  const iconMap = {
    'material': 'goods-collect-o',
    'customer': 'friends-o',
    'supplier': 'shop-o',
    'order': 'notes-o',
    'sales_order': 'notes-o',
    'purchase_order': 'orders-o',
    'task': 'todo-list-o',
    'location': 'location-o',
    'bom': 'cluster-o'
  };
  return iconMap[type] || 'records';
};

// 获取类型颜色
const getTypeColor = (type) => {
  const colorMap = {
    'material': '#5E7BF6',
    'customer': 'var(--color-success)',
    'supplier': 'var(--color-warning)',
    'order': 'var(--color-error)',
    'sales_order': 'var(--color-error)',
    'purchase_order': '#FF8A65',
    'task': '#A48BE0',
    'location': '#FFC759',
    'bom': '#FF8A80'
  };
  return colorMap[type] || 'var(--text-disabled)';
};

// 获取类型标签
const getTypeLabel = (type) => {
  const labelMap = {
    'material': '物料',
    'customer': '客户',
    'supplier': '供应商',
    'order': '销售订单',
    'sales_order': '销售订单',
    'purchase_order': '采购订单',
    'task': '任务',
    'location': '库位',
    'bom': 'BOM'
  };
  return labelMap[type] || type;
};

// 按实体所属业务域映射状态样式与标签文本
const BOM_STATUS_LABELS = Object.freeze({
  draft: '草稿',
  approved: '已审核',
  history: '历史版本',
  disabled: '已停用'
});

const COLOR_TO_BADGE_CLASS = Object.freeze({
  success: 'completed',
  primary: 'completed',
  warning: 'pending',
  danger: 'cancelled',
  info: 'inactive'
});

const getStatusClass = (status, type) => {
  if (status === 'active') return 'active';
  if (status === 'inactive' || status === 'history') return 'inactive';
  if (status === 'cancelled' || status === 'rejected') return 'cancelled';
  let color = 'info';
  if (type === 'order' || type === 'sales_order') color = getSalesStatusColor(status);
  else if (type === 'purchase_order') color = getPurchaseStatusColor(status);
  else if (type === 'task') color = getProductionStatusColor(status);
  else color = getCommonStatusColor(status);
  return COLOR_TO_BADGE_CLASS[color] || 'default';
};

const getStatusLabel = (status, type) => {
  if (!status) return '';
  if (type === 'order' || type === 'sales_order') return getSalesStatusText(status);
  if (type === 'purchase_order') return getPurchaseStatusText(status);
  if (type === 'task') return getProductionStatusText(status);
  if (type === 'bom') return BOM_STATUS_LABELS[status] || getCommonStatusText(status);
  return getCommonStatusText(status);
};

// 转义正则特殊字符
const escapeRegExp = (str) => {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

const highlightSegments = (text) => {
  if (!text) return [];

  const source = String(text);
  const keyword = searchKeyword.value;
  if (!keyword) {
    return [{ text: source, highlight: false }];
  }

  const regex = new RegExp(escapeRegExp(keyword), 'gi');
  const segments = [];
  let lastIndex = 0;

  source.replace(regex, (match, offset) => {
    if (offset > lastIndex) {
      segments.push({ text: source.slice(lastIndex, offset), highlight: false });
    }
    segments.push({ text: match, highlight: true });
    lastIndex = offset + match.length;
    return match;
  });

  if (lastIndex < source.length) {
    segments.push({ text: source.slice(lastIndex), highlight: false });
  }

  return segments.length ? segments : [{ text: source, highlight: false }];
};

const masterStatus = status => status === 0 || status === '0' ? 'inactive'
  : status === 1 || status === '1' ? 'active' : status ?? 'active';
const locationPermissions = ['inventory:stock:view', 'inventory:report:view', 'purchase:receipts:view', 'purchase:orders:view'];
const sources = [
  { key: 'materials', permission: 'basedata:materials:view', fetch: params => baseDataApi.getMaterials(params), map: m => ({
    type: 'material', id: m.id, title: m.name, subtitle: m.code,
    description: m.specs || m.specification || '', status: masterStatus(m.status)
  }) },
  { key: 'customers', permission: 'basedata:customers:view', fetch: params => salesApi.getCustomers(params), map: c => ({
    type: 'customer', id: c.id, title: c.name, subtitle: c.code,
    description: c.contactPerson || '', status: masterStatus(c.status)
  }) },
  { key: 'suppliers', permission: 'basedata:suppliers:view', fetch: params => baseDataApi.getSuppliersList(params), map: s => ({
    type: 'supplier', id: s.id, title: s.name, subtitle: s.code,
    description: s.contactPerson || '', status: masterStatus(s.status)
  }) },
  { key: 'orders', permission: 'sales:orders:view', fetch: params => salesApi.getSalesOrders(params), map: o => ({
    type: 'sales_order', id: o.id, title: o.orderNo || '未命名销售订单', subtitle: o.customerName || '',
    description: o.remarks || '', status: o.status ?? 'pending'
  }) },
  { key: 'purchase_orders', permission: 'purchase:orders:view', fetch: params => purchaseApi.getOrders(params), map: o => ({
    type: 'purchase_order', id: o.id, title: o.orderNo || '未命名采购订单', subtitle: o.supplierName || '',
    description: o.remarks || '', status: o.status ?? 'pending'
  }) },
  { key: 'tasks', permission: 'production:tasks:view', fetch: params => productionApi.getTasks(params), map: t => ({
    type: 'task', id: t.id, title: t.code || t.taskNo || '未命名任务', subtitle: t.productName || '',
    description: t.remarks || '', status: t.status ?? 'pending'
  }) },
  { key: 'locations', permission: ['basedata:locations:view', 'basedata:materials:view', ...locationPermissions],
    fetch: params => canAccess(locationPermissions) ? inventoryApi.getLocations(params) : baseDataApi.getLocations(params),
    map: l => ({ type: 'location', id: l.id, title: l.name, subtitle: l.code,
      description: l.warehouseName || '', status: masterStatus(l.status) }) },
  { key: 'boms', permission: 'basedata:boms:view', fetch: params => baseDataApi.getBoms(params), map: b => ({
    type: 'bom', id: b.id, title: b.productName || b.name || b.bomNo || '未命名BOM',
    subtitle: b.productCode || b.materialCode || '', description: b.productSpecs || b.version || b.remarks || '',
    status: b.status === 2 || b.status === '2' ? 'history' : b.approvedBy || b.approved === 1 || b.approved === true ? 'approved' : 'draft'
  }) }
];

const selectedSources = query => query?.sources.filter(source => activeCategory.value === 'all' || source.key === activeCategory.value) || [];
const updateListState = () => {
  const selected = selectedSources(activeQuery);
  finished.value = selected.every(source => source.finished);
  loadError.value = selected.some(source => source.error);
  resultCategories.value.forEach(category => { category.count = category.key === 'all' ? totalResults.value : searchResults[category.key]?.length || 0; });
};

const clearQuery = () => {
  activeQuery = null;
  requestScope.invalidate();
  loading.value = false;
  refreshing.value = false;
  finished.value = true;
  loadError.value = false;
  hasSearched.value = false;
  Object.keys(searchResults).forEach(key => { searchResults[key] = []; });
  resultCategories.value.forEach(category => { category.count = 0; });
};

const loadSearchPages = (query) => {
  if (!query?.isCurrent()) return Promise.resolve();
  if (query.pending) return query.pending;
  const requested = selectedSources(query).filter(source => !source.finished && canAccess(source.permission));
  if (!requested.length) { loading.value = false; refreshing.value = false; updateListState(); return Promise.resolve(); }
  loading.value = true;
  loadError.value = false;
  query.pending = (async () => {
    const results = await Promise.allSettled(requested.map(source => source.fetch({
      keyword: query.keyword, search: query.keyword, page: source.page, pageSize, limit: pageSize
    })));
    if (!query.isCurrent()) return;
    results.forEach((result, index) => {
      const source = requested[index];
      source.error = result.status !== 'fulfilled';
      if (source.error) return;
      const parsed = extractApiPaginated(result.value, { totalFallback: -1 });
      const previous = searchResults[source.key];
      const seen = new Set(previous.map(item => String(item.id)));
      const additions = parsed.list.map(source.map).filter(item => {
        if (item.id == null) return true;
        const key = String(item.id);
        if (seen.has(key)) return false;
        seen.add(key); return true;
      });
      searchResults[source.key] = previous.concat(additions);
      source.received += parsed.list.length;
      source.finished = parsed.list.length === 0 || (source.page > 1 && additions.length === 0) ||
        (Number.isFinite(parsed.total) && parsed.total >= 0
          ? source.received >= parsed.total
          : parsed.list.length < (Number(parsed.pageSize) || pageSize));
      source.page++;
    });
    if (results.some(result => result.status === 'fulfilled')) addToHistory(query.keyword);
  })().catch(() => {
    if (query.isCurrent()) {
      requested.forEach(source => { source.error = true; });
      showToast('搜索失败，请重试');
    }
  }).finally(() => {
    query.pending = null;
    if (query.isCurrent()) {
      loading.value = false;
      refreshing.value = false;
      updateListState();
    }
  });
  return query.pending;
};

// Every result and continuation page belongs to one keyword and login session.
const performSearch = (keyword) => {
  const normalized = String(keyword || '').trim();
  if (!normalized) return Promise.resolve();
  if (activeQuery?.keyword === normalized && activeQuery.pending) return activeQuery.pending;
  clearQuery();
  hasSearched.value = true;
  activeCategory.value = 'all';
  const pageCurrent = requestScope.start('search');
  const generation = authStore.getSessionGeneration?.();
  const query = { keyword: normalized, pending: null,
    sources: sources.filter(source => canAccess(source.permission)).map(source => ({ ...source, page: 1, received: 0, finished: false, error: false })),
    isCurrent: () => pageCurrent() && activeQuery === query && generation === authStore.getSessionGeneration?.()
  };
  activeQuery = query;
  if (!query.sources.length) showToast('当前账号没有可搜索的业务权限');
  return loadSearchPages(query);
};

// 事件处理
const handleSearch = () => {
  if (!searchKeyword.value.trim()) {
    showToast('请输入搜索关键词');
    return;
  }
  performSearch(searchKeyword.value);
};

const handleClear = () => {
  searchKeyword.value = '';
  clearQuery();
  activeCategory.value = 'all';
  Object.keys(searchResults).forEach(key => {
    searchResults[key] = [];
  });
};

const handleFocus = () => {
  // 获取搜索建议
  if (searchKeyword.value) {
    getSuggestions(searchKeyword.value);
  }
};

const selectHistory = (item) => {
  searchKeyword.value = item;
  performSearch(item);
};

const selectHotSearch = (item) => {
  searchKeyword.value = item;
  performSearch(item);
};

const selectSuggestion = (suggestion) => {
  searchKeyword.value = suggestion;
  performSearch(suggestion);
};

const selectCategory = (category) => {
  activeCategory.value = category;
  updateListState();
};

const viewDetail = (item) => {
  if (!item?.type) {
    showToast('无法识别该结果类型');
    return;
  }
  navigateMobileDeepLink(router, showToast, item.type, item.id, {
    link: item.link || item.path,
  });
};

const onRefresh = () => {
  clearQuery();
  const pending = performSearch(searchKeyword.value);
  refreshing.value = !!activeQuery?.pending;
  return pending;
};

const onLoad = () => loadSearchPages(activeQuery);

// 搜索建议（基于搜索历史 + 热门搜索关键词）
const getSuggestions = (keyword) => {
  const history = searchHistory.value;
  const combined = [...history, ...hotSearches.value];
  const unique = [...new Set(combined)];
  suggestions.value = unique.filter(item =>
    item.toLowerCase().includes(keyword.toLowerCase())
  ).slice(0, 5);
};

// 历史记录管理
const addToHistory = (keyword) => {
  const history = searchHistory.value;
  const filtered = history.filter(item => item !== keyword);
  filtered.unshift(keyword);
  const limited = filtered.slice(0, 10);

  try { localStorage.setItem(historyKey(), JSON.stringify(limited)); } catch { /* Memory history remains usable. */ }
  searchHistory.value = limited;
};

const getSearchHistory = () => {
  try {
    const history = JSON.parse(localStorage.getItem(historyKey()));
    return Array.isArray(history) ? history.filter(item => typeof item === 'string').slice(0, 10) : [];
  } catch {
    return [];
  }
};

const historyKey = () => `global_search_history:${authStore.userId ?? authStore.user?.id ?? authStore.username ?? 'session'}`;

const clearHistory = async () => {
  const isCurrent = requestScope.start('history-clear');
  const key = historyKey();
  try {
    await showConfirmDialog({
      title: '确认清空',
      message: '确定要清空搜索历史吗？'
    });

    if (!isCurrent() || key !== historyKey()) return;
    try { localStorage.removeItem(key); } catch { /* Memory history still clears. */ }
    searchHistory.value = [];
    showToast('已清空搜索历史');
  } catch {
    // 用户取消
  }
};

// 监听搜索关键词变化
watch(searchKeyword, (newVal) => {
  clearQuery();
  if (newVal) {
    getSuggestions(newVal);
  } else {
    suggestions.value = [];
    hasSearched.value = false;
  }
}, { flush: 'sync' });

// 初始化
onMounted(() => {
  try { localStorage.removeItem('global_search_history'); } catch { /* Legacy history is no longer read. */ }
  searchHistory.value = getSearchHistory();
});
</script>

<style lang="scss" scoped>
.global-search-page {
  min-height: 100%;
  background-color: var(--bg-primary);
}

.search-container {
  padding: 12px;
}

.search-header {
  margin-bottom: 16px;

  .search-action {
    color: var(--color-primary-text);
    font-size: 14px;
    padding: 0 8px;
  }
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.section-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-primary);
}

.search-history,
.hot-search {
  margin-bottom: 20px;

  .history-tags,
  .hot-tags {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;

    .van-tag {
      margin: 0;
    }
  }
}

.search-results {
  .result-stats {
    font-size: 14px;
    color: var(--text-secondary);
    margin-bottom: 12px;

    .stats-number {
      color: var(--color-primary-text);
      font-weight: 600;
    }
  }

  .result-tabs {
    display: flex;
    background: var(--bg-secondary);
    border-radius: 8px;
    padding: 4px;
    margin-bottom: 12px;
    overflow-x: auto;

    .result-tab {
      flex-shrink: 0;
      padding: 8px 12px;
      font-size: 12px;
      color: var(--text-secondary);
      border-radius: 6px;
      transition: color 0.2s, background-color 0.2s;
      white-space: nowrap;

      &.active {
        background-color: var(--color-primary);
        color: var(--text-primary);
      }

      .tab-count {
        margin-left: 4px;
      }
    }
  }

  .result-list {
    .result-item {
      background: var(--bg-secondary);
      border-radius: 8px;
      padding: 16px;
      margin-bottom: 8px;
      box-shadow: none;

      .item-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;

        .item-type {
          display: flex;
          align-items: center;
          font-size: 12px;
          color: var(--text-secondary);

          span {
            margin-left: 4px;
          }
        }

        .status-badge {
          padding: 2px 6px;
          border-radius: 10px;
          font-size: 10px;
          color: var(--text-primary);

          &.active { background-color: var(--module-green); }
          &.inactive { background-color: var(--text-disabled); }
          &.pending { background-color: var(--module-orange); }
          &.completed { background-color: var(--module-blue); }
          &.cancelled { background-color: var(--module-red); }
        }
      }

      .item-content {
        margin-bottom: 8px;

        .item-title {
          font-size: 14px;
          font-weight: 500;
          color: var(--text-primary);
          margin-bottom: 4px;
        }

        .item-subtitle {
          font-size: 12px;
          color: var(--text-secondary);
          margin-bottom: 4px;
        }

        .item-description {
          font-size: 12px;
          color: var(--text-secondary);
        }
      }

      .item-meta {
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
  }
}

.search-suggestions {
  .suggestion-list {
    background: var(--bg-secondary);
    border-radius: 8px;
    overflow: hidden;

    .suggestion-item {
      display: flex;
      align-items: center;
      padding: 12px 16px;
      border-bottom: 1px solid var(--van-border-color);
      font-size: 14px;
      color: var(--text-primary);

      &:last-child {
        border-bottom: none;
      }

      span {
        margin-left: 8px;
      }
    }
  }
}

.no-results {
  padding: 60px 20px;

  .empty-actions {
    margin-top: 16px;
  }
}

:deep(.highlight) {
  background-color: var(--bg-secondary);
  color: var(--color-warning-text);
  padding: 0 2px;
  border-radius: 2px;
}
</style>
