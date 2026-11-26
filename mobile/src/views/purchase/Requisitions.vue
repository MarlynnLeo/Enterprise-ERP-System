<!--
/**
 * Requisitions.vue
 * @description 移动端应用文件
  * @date 2025-08-27
 * @version 1.0.0
 */
-->
<template>
  <div class="unified-page">
    <NavBar title="采购申请" left-arrow @click-left="onClickLeft">
      <template #right>
        <div class="mobile-nav-actions">
          <DataYearPicker compact />
          <Icon v-permission="'purchase:requisitions:create'" name="plus" size="18" @click="createRequisition" />
        </div>
      </template>
    </NavBar>

    <div class="content-container">
      <!-- 搜索栏 -->
      <div class="search-section">
        <Search
          v-model="searchValue"
          placeholder="搜索申请单号或申请人"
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

      <!-- 申请单列表 -->
      <PullRefresh v-model="refreshing" @refresh="onRefresh">
        <List
          v-model:loading="loading"
          :finished="finished"
          finished-text="没有更多数据了"
          @load="onLoad"
        >
          <div v-if="requisitionList.length === 0 && !loading" class="empty-state">
            <Empty description="暂无采购申请" />
          </div>

          <div
            v-for="requisition in requisitionList"
            :key="requisition.id"
            class="global-list-card"
            @click="viewRequisitionDetail(requisition.id)"
          >
            <div class="list-header">
              <span class="list-id">{{ requisition.requisitionNumber || requisition.requisitionCode }}</span>
              <Tag :type="requisition.isFullyOrdered ? 'success' : getRequisitionStatusType(requisition.status)" size="medium">
                {{ requisition.isFullyOrdered ? '已生成订单' : requisition.isPartiallyOrdered ? '部分生成订单' : getRequisitionStatusText(requisition.status) }}
              </Tag>
            </div>

            <div class="list-title">申请人: {{ requisition.requesterName || requisition.realName || requisition.requester }}</div>

            <div class="list-details">
              <div class="list-row">
                <span class="label">申请日期:</span>
                <span class="value">{{ formatDate(requisition.requestDate) }}</span>
              </div>
              <div class="list-row" v-if="requisition.materialsCount">
                <span class="label">物料数量:</span>
                <span class="value">{{ requisition.materialsCount }} 项</span>
              </div>
              <div class="list-row" v-if="requisition.totalAmount">
                <span class="label">预估金额:</span>
                <span class="value amount">{{ displayAmount(requisition.totalAmount) }}</span>
              </div>
              <div class="list-row" v-if="requisition.remarks">
                <span class="label">备注:</span>
                <span class="value">{{ requisition.remarks }}</span>
              </div>
            </div>

            <div class="list-actions">
              <Button
                size="small"
                type="primary"
                plain
                @click.stop="viewRequisitionDetail(requisition.id)"
              >
                查看详情
              </Button>
              <Button
                v-if="canSubmitRequisition(requisition)"
                v-permission="'purchase:requisitions:update'"
                size="small"
                type="success"
                plain
                :loading="submittingIds.includes(requisition.id)"
                @click.stop="submitRequisition(requisition)"
              >
                {{ requisition.isPartiallyOrdered ? '生成剩余订单' : '提交并生成采购订单' }}
              </Button>
              <Button
                v-if="requisition.status === 'completed' || requisition.isFullyOrdered || requisition.isPartiallyOrdered"
                v-permission="'purchase:orders:view'"
                size="small"
                type="warning"
                plain
                @click.stop="viewGeneratedOrders"
              >
                查看订单
              </Button>
            </div>
          </div>
        </List>
      </PullRefresh>
    </div>
  </div>
</template>

<script setup>
  defineOptions({ name: 'PurchaseRequisitions' })
  import { ref, reactive, computed, onMounted, onActivated, onBeforeUnmount } from 'vue'
  import DataYearPicker from '@/components/common/DataYearPicker.vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    Search,
    Icon,
    Empty,
    Tag,
    PullRefresh,
    List,
    Button,
    showToast
  } from 'vant'
  import { purchaseApi } from '@/api'
  import dayjs from 'dayjs'
  import { useAuthStore } from '@/stores/auth'
  import { canViewMaterialPrices, formatMaskedPrice } from '@/utils/priceVisibility'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { getAiBusinessHandoff, getAiBusinessFilterParams, watchAiBusinessHandoff } from '@/utils/aiBusinessHandoff'

  const authStore = useAuthStore()
  const canViewPrice = computed(() => canViewMaterialPrices((code) => authStore.hasPermission(code)))
  const displayAmount = (amount) => formatMaskedPrice(amount, canViewPrice.value, (value) => `¥${formatAmount(value)}`)

  const formatDate = (d) => (d ? dayjs(d).format('YYYY-MM-DD') : '—')

  const router = useRouter()
  let handoff = getAiBusinessHandoff(router.currentRoute?.value?.query)
  let handoffFilters = getAiBusinessFilterParams(handoff)
  const searchValue = ref(handoff.keyword || handoff.requisitionNo || '')
  const refreshing = ref(false)
  const loading = ref(false)
  const finished = ref(false)
  const requisitionList = ref([])
  const activeTab = ref(0)
  const submittingIds = ref([])

  // 状态标签
  const statusTabs = [
    { label: '全部', value: '' },
    { label: '草稿', value: 'draft' },
    { label: '待提交', value: 'submitted' },
    { label: '已生成订单', value: 'completed' }
  ]
  activeTab.value = Math.max(0, statusTabs.findIndex(tab => tab.value === handoff.status))

  // 分页参数
  const pagination = reactive({
    page: handoff.page,
    limit: handoff.pageSize,
    total: 0
  })

  // 返回上一页
  const onClickLeft = () => {
    router.back()
  }

  // 创建申请
  const createRequisition = () => {
    router.push('/purchase/requisitions/create')
  }

  // 搜索
  const onSearch = (val) => {
    searchValue.value = val
    resetList()
    loadRequisitionList()
  }

  // 切换标签
  const switchTab = (index) => {
    activeTab.value = index
    resetList()
    loadRequisitionList()
  }

  // 下拉刷新
  const onRefresh = () => {
    resetList()
    loadRequisitionList().finally(() => {
      refreshing.value = false
      showToast('刷新成功')
    })
  }

  // 重置列表
  const resetList = () => {
    requisitionList.value = []
    pagination.page = 1
    finished.value = false
  }

  // 加载更多
  const onLoad = () => {
    loadRequisitionList()
  }

  // 加载申请单列表
  let listRequest = 0
  onBeforeUnmount(() => { listRequest++ })
  const loadRequisitionList = async () => {
    const request = ++listRequest

    loading.value = true
    try {
      const params = {
        ...handoffFilters,
        page: pagination.page,
        pageSize: pagination.limit,
        requisitionNo: searchValue.value || undefined,
        keyword: searchValue.value || undefined,
        status: statusTabs[activeTab.value].value || undefined
      }

      const response = await purchaseApi.getRequisitions(params)
      if (request !== listRequest) return

      if (response.data && (response.data.list || response.data.items || response.data.rows)) {
        const dataItems = response.data.list || response.data.items || response.data.rows
        requisitionList.value = [...requisitionList.value, ...dataItems]
        pagination.total = response.data.total || 0
        finished.value = (pagination.page - 1) * pagination.limit + dataItems.length >= pagination.total || dataItems.length === 0
      } else {
        finished.value = true
      }

      pagination.page++
    } catch (error) {
      if (request !== listRequest) return
      console.error('获取采购申请列表失败:', error)
      showToast('获取采购申请列表失败')
      finished.value = true
    } finally {
      if (request === listRequest) loading.value = false
    }
  }

  // 获取申请状态类型
  const getRequisitionStatusType = (status) => {
    const statusMap = {
      draft: 'default',
      submitted: 'primary',
      pending: 'primary',
      approved: 'primary',
      rejected: 'primary',
      completed: 'success'
    }
    return statusMap[status] || 'default'
  }

  // 获取申请状态文本
  const getRequisitionStatusText = (status) => {
    const statusMap = {
      draft: '草稿',
      submitted: '待提交',
      pending: '待提交',
      approved: '待提交',
      rejected: '待提交',
      completed: '已生成订单',
      cancelled: '已取消'
    }
    return statusMap[status] || status
  }

  // 格式化金额
  const formatAmount = (amount) => {
    if (!amount) return '0.00'
    return parseFloat(amount).toFixed(2)
  }

  // 查看申请详情
  const viewRequisitionDetail = (id) => {
    router.push(`/purchase/requisitions/${id}`)
  }

  // 提交申请
  const canSubmitRequisition = (requisition) => !requisition.isFullyOrdered &&
    ['draft', 'submitted', 'pending', 'approved', 'rejected', 'completed'].includes(requisition.status)

  const submitRequisition = async (requisition) => {
    if (!canSubmitRequisition(requisition) || submittingIds.value.includes(requisition.id)) return
    submittingIds.value.push(requisition.id)
    try {
      await purchaseApi.updateRequisitionStatus(requisition.id, 'submitted')
      showToast('已提交并生成采购订单')
      resetList()
      await loadRequisitionList()
    } catch (error) {
      showToast(getApiErrorMessage(error, '提交申请失败'))
    } finally {
      submittingIds.value = submittingIds.value.filter(id => id !== requisition.id)
    }
  }

  // 查看提交时自动生成的采购订单
  const viewGeneratedOrders = () => {
    router.push('/purchase/orders')
  }

  let activatedOnce = false
  onMounted(() => {
    loadRequisitionList()
  })
  onActivated(() => {
    if (!activatedOnce) {
      activatedOnce = true
      return
    }
    resetList()
    loadRequisitionList()
  })
  watchAiBusinessHandoff(router, next => {
    handoff = next
    handoffFilters = getAiBusinessFilterParams(next)
    searchValue.value = next.keyword || next.requisitionNo || ''
    activeTab.value = Math.max(0, statusTabs.findIndex(tab => tab.value === next.status))
    requisitionList.value = []
    pagination.page = next.page
    pagination.limit = next.pageSize
    finished.value = false
    void loadRequisitionList()
  })
</script>

<style lang="scss" scoped>
  .unified-page {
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
