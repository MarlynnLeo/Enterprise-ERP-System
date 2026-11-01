<!--
/**
 * ARAging.vue - 应收账龄分析
 * @description 客户应收账龄统计
 * @date 2026-04-15
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadData"
    :show-add="false"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { extractApiList, toPagedResponse } from '@/utils/apiHelper'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '应收账龄',
    searchPlaceholder: '搜索客户名称',
    fields: {
      id: 'customerId',
      title: 'customerName',
      subtitle: (item) => item.contactPerson ? `联系人: ${item.contactPerson}` : '客户',
      icon: 'chart-trending-o',
      details: [
        { label: '应收总额', field: 'totalAmount', format: 'money', prefix: '¥' },
        { label: '30天内', field: 'within30Days', format: 'money', prefix: '¥' },
        { label: '当前', field: 'currentAmount', format: 'money', prefix: '¥' }
      ]
    }
  }))

  const loadData = async (params) => {
    const { search, ...query } = params
    if (search?.trim()) query.customerName = search.trim()
    return toPagedResponse(extractApiList(await financeApi.getARAging(query)))
  }

  const handleItemClick = (item) => {
    if (item.customerId) router.push(`/finance/ar/invoices?customerId=${item.customerId}`)
  }
</script>
