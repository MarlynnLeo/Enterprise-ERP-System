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
  import { extractApiList, extractApiTotal, toPagedResponse } from '@/utils/apiHelper'

  defineOptions({ name: 'FinanceARAging' })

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
        { label: '未逾期', field: 'currentAmount', format: 'money', prefix: '¥' },
        { label: '1-30天', field: 'within30Days', format: 'money', prefix: '¥' },
        { label: '31-60天', field: 'within60Days', format: 'money', prefix: '¥' },
        { label: '61-90天', field: 'within90Days', format: 'money', prefix: '¥' },
        { label: '90天以上', field: 'over90Days', format: 'money', prefix: '¥' }
      ]
    }
  }))

  const loadData = async (params) => {
    const { search, ...query } = params
    if (search?.trim()) query.customerName = search.trim()
    const response = await financeApi.getARAging(query)
    return extractApiTotal(response, -1) >= 0 ? response : toPagedResponse(extractApiList(response))
  }

  const handleItemClick = (item) => {
    if (item.customerId) router.push(`/finance/ar/invoices?customerId=${item.customerId}`)
  }
</script>
