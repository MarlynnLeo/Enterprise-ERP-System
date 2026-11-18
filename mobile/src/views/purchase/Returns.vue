<!--
/**
 * Returns.vue - 采购退货列表
 * @description 采购退货管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadReturns"
    :show-add="false"
    list-title="采购退货列表"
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

  const tryGetAuthStore = () => {
    try {
      return useAuthStore()
    } catch {
      return null
    }
  }

  const router = useRouter()
  const authStore = tryGetAuthStore()
  const canViewPrice = computed(() => canViewPurchaseCosts(authStore))

  const pageConfig = computed(() => ({
    title: '采购退货',
    searchPlaceholder: '搜索退货单号或供应商',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '草稿', value: 'draft' },
      { label: '已确认', value: 'confirmed' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    fields: {
      id: 'id',
      title: 'supplierName',
      subtitle: 'returnNo',
      icon: 'exchange',
      details: [
        { label: '退货金额', field: (item) => formatMaskedPrice(item.totalAmount, canViewPrice.value) },
        { label: '退货日期', field: 'returnDate', type: 'date' },
        { label: '退货原因', field: 'reason' }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            draft: { text: '草稿', color: 'default' },
            confirmed: { text: '已确认', color: 'primary' },
            completed: { text: '已完成', color: 'success' },
            cancelled: { text: '已取消', color: 'default' }
          }
        }
      ]
    }
  }))

  const loadReturns = async (params) => {
    const apiParams = { ...params }
    apiParams.returnNo = params.search || undefined
    delete apiParams.search
    if (!apiParams.status || apiParams.status === 'all') delete apiParams.status

    const response = await purchaseApi.getReturns(apiParams)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/purchase/returns/${item.id}`)
  }
</script>
