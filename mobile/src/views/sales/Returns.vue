<!--
/**
 * Returns.vue
 * @description 移动端应用文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="page-container">
    <NavBar title="销售退货" left-arrow @click-left="onClickLeft">
      <template #right>
        <DataYearPicker compact />
      </template>
    </NavBar>

    <div class="content-container">
      <!-- 搜索栏 -->
      <div class="search-section">
        <Search
          v-model="searchValue"
          placeholder="搜索退货单号或客户名称"
          @search="onSearch"
          shape="round"
        />
      </div>

      <!-- 横向滑动筛选标签 -->
      <div class="filter-scroll-wrapper">
        <div class="filter-scroll">
          <div
            v-for="(tab, index) in statusTabs"
            :key="index"
            class="filter-chip"
            :class="{ active: activeTab === index }"
            @click="switchTab(index)"
          >
            <span class="chip-text">{{ tab.label }}</span>
          </div>
        </div>
      </div>

      <!-- 退货单列表 -->
      <PullRefresh v-model="refreshing" @refresh="onRefresh">
        <List
          v-model:loading="loading"
          v-model:error="error"
          error-text="加载失败，点击重试"
          :finished="finished"
          finished-text="没有更多数据了"
          @load="loadMore"
        >
          <div v-if="returnList.length === 0 && !loading" class="empty-state">
            <Empty description="暂无销售退货单" />
          </div>

          <div
            v-for="returnItem in returnList"
            :key="returnItem.id"
            class="global-list-card"
            @click="viewReturnDetail(returnItem.id)"
          >
            <div class="list-header">
              <span class="list-id">{{ returnItem.returnNo }}</span>
              <Tag :type="getReturnStatusType(returnItem.status)" size="medium">
                {{ getReturnStatusText(returnItem.status) }}
              </Tag>
            </div>

            <div class="list-subtitle" v-if="returnItem.orderNo">
              关联订单: {{ returnItem.orderNo }}
            </div>

            <div class="list-title">{{ returnItem.customerName }}</div>

            <div class="list-details">
              <div class="list-row">
                <span class="label">退货日期:</span>
                <span class="value">{{ formatDate(returnItem.returnDate) }}</span>
              </div>
              <div class="list-row" v-if="returnItem.totalAmount">
                <span class="label">退货金额:</span>
                <span class="value amount">{{ displayAmount(returnItem.totalAmount) }}</span>
              </div>
              <div class="list-row" v-if="returnItem.returnReason">
                <span class="label">退货原因:</span>
                <span class="value">{{ returnItem.returnReason }}</span>
              </div>
              <div class="list-row" v-if="returnItem.contactPerson">
                <span class="label">联系人:</span>
                <span class="value">{{ returnItem.contactPerson }}</span>
              </div>
            </div>

            <div class="list-details" v-if="returnItem.items && returnItem.items.length > 0">
              <div class="list-section-title">退货物料 ({{ returnItem.items.length }}项)</div>
              <div
                v-for="(item, index) in returnItem.items.slice(0, 2)"
                :key="index"
                class="list-row"
              >
                <span class="label" style="color:var(--text-primary)">{{ item.materialName }}</span>
                <span class="value">{{ item.quantity }} {{ item.unitName || '' }}</span>
              </div>
              <div v-if="returnItem.items.length > 2" class="list-row" style="justify-content:center;margin-top:8px;">
                <span class="label">还有 {{ returnItem.items.length - 2 }} 项...</span>
              </div>
            </div>

            <div class="list-actions">
              <Button
                size="small"
                type="primary"
                plain
                @click.stop="viewReturnDetail(returnItem.id)"
              >
                查看详情
              </Button>
              <Button
                v-if="returnItem.status === 'draft'"
                v-permission="'sales:returns:update'"
                size="small"
                type="success"
                plain
                @click.stop="confirmReturn(returnItem)"
              >
                确认退货
              </Button>
              <Button
                v-if="returnItem.status === 'pending'"
                v-permission="'sales:returns:update'"
                size="small"
                type="warning"
                plain
                @click.stop="processReturn(returnItem)"
              >
                处理退货
              </Button>
            </div>
          </div>
        </List>
      </PullRefresh>
    </div>
  </div>
</template>

<script setup>
  defineOptions({ name: 'SalesReturns' })
  import { computed, ref, onActivated } from 'vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Search,
    Empty,
    Tag,
    PullRefresh,
    List,
    Button,
    showToast,
    showConfirmDialog
  } from 'vant'
  import { salesApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { canViewMaterialPrices, formatMaskedPrice } from '@/utils/priceVisibility'
  import { usePagination } from '@/composables/usePagination'
  import { formatAmount, formatDate } from '@/utils/format'
  import { SALES_RETURN_STATUS, getDictText } from '@/constants/dict'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const router = useRouter()
  const authStore = useAuthStore()
  const canViewPrice = computed(() => canViewMaterialPrices(authStore.hasPermission))
  const displayAmount = (amount) =>
    formatMaskedPrice(amount, canViewPrice.value, (value) => `¥${formatAmount(value)}`)
  const searchValue = ref('')
  const activeTab = ref(0)

  // 状态标签
  const statusTabs = [
    { label: '全部', value: '' },
    { label: '草稿', value: 'draft' },
    { label: '待处理', value: 'pending' },
    { label: '已审核', value: 'approved' },
    { label: '已完成', value: 'completed' },
    { label: '已拒绝', value: 'rejected' },
    { label: '已取消', value: 'cancelled' }
  ]

  // 初始化分页 Hook
  const {
    list: returnList,
    loading,
    finished,
    error,
    refreshing,
    onLoad,
    onRefresh
  } = usePagination(salesApi.getSalesReturns, { immediate: true })

  // 返回上一页
  const onClickLeft = () => router.back()

  const reloadData = () => {
    onRefresh({
      search: searchValue.value || undefined,
      status: statusTabs[activeTab.value].value || undefined
    })
  }

  let activatedOnce = false
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    reloadData()
  })

  // 搜索
  const onSearch = (val) => {
    searchValue.value = val
    reloadData()
  }

  // 切换标签
  const switchTab = (index) => {
    activeTab.value = index
    reloadData()
  }

  // 初次挂载或标签搜索时传递参数
  const loadMore = () => {
    onLoad({
      search: searchValue.value || undefined,
      status: statusTabs[activeTab.value].value || undefined
    })
  }

  // 获取退货单状态类型
  const getReturnStatusType = (status) => {
    const statusMap = {
      draft: 'default',
      pending: 'warning',
      approved: 'primary',
      completed: 'success',
      rejected: 'danger',
      cancelled: 'default'
    }
    return statusMap[status] || 'default'
  }

  // 获取退货单状态文本
  const getReturnStatusText = (status) => getDictText(SALES_RETURN_STATUS, status, status)

  // 查看详情
  const viewReturnDetail = (id) => router.push(`/sales/returns/${id}`)

  // 确认退单
  const confirmReturn = async (returnItem) => {
    try {
      await showConfirmDialog({
        title: '确认退单',
        message: `确定要提交退单 ${returnItem.returnNo || returnItem.returnCode} 吗？`
      })

      await salesApi.updateSalesReturnStatus(returnItem.id, 'pending')
      showToast('退单已提交')
      returnItem.status = 'pending'
    } catch (error) {
      if (error !== 'cancel') {
        showToast(getApiErrorMessage(error, '提交失败'))
      }
    }
  }

  // 处理退单
  const processReturn = async (returnItem) => {
    try {
      await showConfirmDialog({
        title: '处理退货',
        message: `确定要处理退单 ${returnItem.returnNo || returnItem.returnCode} 吗？`
      })

      await salesApi.updateSalesReturnStatus(returnItem.id, 'approved')
      showToast('退单已开始处理')
      returnItem.status = 'approved'
    } catch (error) {
      if (error !== 'cancel') {
        showToast(getApiErrorMessage(error, '处理失败'))
      }
    }
  }
</script>

<style lang="scss" scoped>
  .page-container {
    display: flex;
    flex-direction: column;
    height: 100%;
    background: var(--bg-primary);
  }
  .content-container {
    flex: 1;
    overflow-y: auto;
    -webkit-overflow-scrolling: touch;
    padding: 0 12px;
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

/* 业务自定义CSS已移除，列表由全局.list-*托管 */
</style>
