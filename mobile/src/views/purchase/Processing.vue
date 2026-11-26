<!--
/**
 * Processing.vue - 委外加工列表
 * @description 委外加工管理页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadProcessing"
    :show-add="false"
    list-title="委外加工列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { purchaseApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { canViewPurchaseCosts, formatMaskedPrice } from '@/utils/priceVisibility'

  const router = useRouter()
  const authStore = useAuthStore()
  const canViewPrice = computed(() => canViewPurchaseCosts(authStore))

  const pageConfig = computed(() => ({
    title: '委外加工',
    searchPlaceholder: '搜索加工单号或物料',
    filterField: 'status',
    filterParam: 'status',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待发料', value: 'pending' },
      { label: '已确认', value: 'confirmed' },
      { label: '加工中', value: 'in_progress' },
      { label: '已完成', value: 'completed' }
    ],
    fields: {
      id: 'id',
      title: 'supplierName',
      subtitle: 'processingNo',
      icon: 'setting-o',
      details: [
        { label: '加工单号', field: 'processingNo' },
        { label: '加工日期', field: 'processingDate', type: 'date' },
        { label: '预计完成', field: 'expectedDeliveryDate', type: 'date' },
        { label: '加工金额', field: (item) => formatMaskedPrice(item.totalAmount, canViewPrice.value) }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            pending: { text: '待发料', color: 'warning' },
            confirmed: { text: '已确认', color: 'primary' },
            in_progress: { text: '加工中', color: 'primary' },
            completed: { text: '已完成', color: 'success' },
            cancelled: { text: '已取消', color: 'default' }
          }
        }
      ]
    }
  }))

  const loadProcessing = async (params) => {
    const response = await purchaseApi.getProcessing(params)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/purchase/processing/${item.id}`)
  }
</script>
