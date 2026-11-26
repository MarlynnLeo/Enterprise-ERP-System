<!--
/**
 * Quotations.vue - 销售报价单列表
 * @description 销售报价单管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadQuotations"
    :show-add="false"
    list-title="报价单列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { salesApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { canViewMaterialPrices, formatMaskedPrice } from '@/utils/priceVisibility'

  const router = useRouter()
  const authStore = useAuthStore()
  const canViewPrice = computed(() => canViewMaterialPrices((code) => authStore.hasPermission(code)))

  const pageConfig = computed(() => ({
    title: '报价管理',
    searchPlaceholder: '搜索报价单号或客户',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '草稿', value: 'draft' },
      { label: '已发送', value: 'sent' },
      { label: '已接受', value: 'accepted' },
      { label: '已转单', value: 'converted' }
    ],
    fields: {
      id: 'id',
      title: 'customerName',
      subtitle: (item) => item.quotationNo || '-',
      icon: 'document-text',
      details: [
        { label: '报价金额', field: (item) => formatMaskedPrice(item.totalAmount, canViewPrice.value) },
        { label: '有效期至', field: 'validityDate', type: 'date' },
        { label: '报价日期', field: 'createdAt', type: 'date' }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            draft: { text: '草稿', color: 'default' },
            sent: { text: '已发送', color: 'warning' },
            accepted: { text: '已接受', color: 'success' },
            rejected: { text: '已拒绝', color: 'danger' },
            expired: { text: '已过期', color: 'danger' },
            cancelled: { text: '已取消', color: 'default' },
            converted: { text: '已转单', color: 'info' }
          }
        }
      ]
    }
  }))

  const loadQuotations = async (params) => {
    const response = await salesApi.getSalesQuotations(params)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/sales/quotations/${item.id}`)
  }
</script>
