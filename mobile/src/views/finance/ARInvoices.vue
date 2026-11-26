<!--
/**
 * ARInvoices.vue - 应收账款
 * @description 应收账款管理页面
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <UniversalListPage
    :key="route.query?.customerId || 'all'"
    :config="pageConfig"
    :api-function="loadInvoices"
    :show-add="false"
    list-title="应收账款"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { financeCurrency, formatFinanceMoney } from '@/utils/financeCurrency'

  defineOptions({ name: 'FinanceARInvoices' })

  const router = useRouter()
  const route = useRoute()

  const pageConfig = computed(() => ({
    title: '应收账款',
    searchPlaceholder: '搜索客户或发票号',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待收款', value: '已确认' },
      { label: '部分收款', value: '部分付款' },
      { label: '已收款', value: '已付款' },
      { label: '逾期', value: '已逾期' }
    ],
    fields: {
      id: 'id',
      title: 'customerName',
      subtitle: (item) => `${item.invoiceNumber || ''} · ${item.invoiceDate || ''}`,
      icon: 'coin',
      details: [
        { label: '发票金额', field: item => formatFinanceMoney(item.totalAmount, financeCurrency(item)) },
        { label: '已收金额', field: item => formatFinanceMoney(item.paidAmount, financeCurrency(item)) },
        { label: '到期日', field: 'dueDate', format: 'date' }
      ],
      status: {
        field: 'status',
        map: {
          草稿: { text: '草稿', class: 'status-default' },
          已确认: { text: '已确认', class: 'status-info' },
          部分付款: { text: '部分收款', class: 'status-warning' },
          已付款: { text: '已收款', class: 'status-success' },
          已逾期: { text: '逾期', class: 'status-danger' },
          pending: { text: '待收款', class: 'status-warning' },
          partial: { text: '部分收款', class: 'status-info' },
          paid: { text: '已收款', class: 'status-success' },
          overdue: { text: '逾期', class: 'status-danger' }
        }
      }
    }
  }))

  const loadInvoices = async (params) => {
    const { search, ...query } = params
    if (search?.trim()) query.keyword = search.trim()
    if (route.query?.customerId) query.customerId = route.query.customerId
    const response = await financeApi.getARInvoices(query)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/finance/ar/invoices/${item.id}`)
  }
</script>
