<!--
/**
 * Orders.vue - 采购订单
 * @description 采购订单页面 - 使用通用列表组件
 * @date 2025-12-27
 * @version 2.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadOrders"
    :show-add="true"
    add-permission="purchase:orders:create"
    :show-filter="true"
    list-title="采购订单列表"
    @add="handleAdd"
    @filter="handleFilter"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { purchaseApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { canViewMaterialPrices, formatMaskedPrice } from '@/utils/priceVisibility'

  const router = useRouter()
  const authStore = useAuthStore()
  const canViewPrice = computed(() => canViewMaterialPrices((code) => authStore.hasPermission(code)))

  // 页面配置
  const pageConfig = computed(() => ({
    title: '采购订单',
    searchPlaceholder: '搜索订单编号或供应商',
    filterField: 'status',
    filterParam: 'status',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '草稿', value: 'draft' },
      { label: '待审核', value: 'pending' },
      { label: '已审核', value: 'approved' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    stats: [
      { label: '总订单', field: 'total', serverField: 'total', icon: 'shopping-cart', iconClass: 'bg-blue' },
      { label: '待审核', field: 'pending', serverField: 'pendingCount', icon: 'shopping-cart', iconClass: 'bg-yellow' },
      { label: '已完成', field: 'completed', serverField: 'completedCount', icon: 'badge-check', iconClass: 'bg-green' }
    ],
    fields: {
      id: 'id',
      title: 'supplierName',
      subtitle: 'orderNo',
      icon: 'clipboard-check',
      details: [
        { label: '订单金额', field: (item) => formatMaskedPrice(item.totalAmount, canViewPrice.value) },
        { label: '订单日期', field: 'orderDate', format: 'date' },
        { label: '预计到货', field: 'expectedDeliveryDate', format: 'date' }
      ],
      status: {
        field: 'status',
        map: {
          draft: { text: '草稿', class: 'status-draft' },
          pending: { text: '待审核', class: 'status-pending' },
          approved: { text: '已审核', class: 'status-progress' },
          confirmed: { text: '已确认', class: 'status-progress' },
          received: { text: '已收货', class: 'status-progress' },
          inspecting: { text: '检验中', class: 'status-warning' },
          inspected: { text: '已检验', class: 'status-progress' },
          warehousing: { text: '入库中', class: 'status-progress' },
          partial_received: { text: '部分收货', class: 'status-warning' },
          completed: { text: '已完成', class: 'status-completed' },
          rejected: { text: '已驳回', class: 'status-cancelled' },
          cancelled: { text: '已取消', class: 'status-cancelled' }
        }
      }
    },
    detailRoute: '/purchase/orders/:id'
  }))

  // API 函数
  const loadOrders = async (params) => {
    try {
      const response = await purchaseApi.getOrders(params)
      return response
    } catch (error) {
      console.error('加载采购订单失败:', error)
      throw error
    }
  }

  // 事件处理
  const handleAdd = () => {
    router.push('/purchase/orders/create')
  }

  const handleFilter = () => {
    // 筛选功能由 UniversalListPage 内置处理
  }

  const handleItemClick = (item) => {
    router.push(`/purchase/orders/${item.id}`)
  }
</script>
