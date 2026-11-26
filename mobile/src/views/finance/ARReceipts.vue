<!--
/**
 * ARReceipts.vue - 收款管理
 * @description 收款记录管理页面 - 使用 UniversalListPage
 * @date 2026-04-15
 * @version 2.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadReceipts"
    :show-add="false"
    list-title="收款管理"
    @item-click="handleItemClick"
    @add="openCreate"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { financeCurrency, formatFinanceMoney } from '@/utils/financeCurrency'

  defineOptions({ name: 'FinanceARReceipts' })

  const router = useRouter()
  const auth = useAuthStore()
  const openCreate = () => {
    if (auth.hasPermission('finance:ar:receive')) router.push('/finance/ar/receipts/create')
  }

  const pageConfig = computed(() => ({
    title: '收款管理',
    headerActions: [{ icon: 'plus', label: '新建收款', action: 'add', permission: 'finance:ar:receive' }],
    searchPlaceholder: '搜索收款单号或客户',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '正常', value: 'normal' },
      { label: '已作废', value: 'void' }
    ],
    fields: {
      id: 'id',
      title: 'customerName',
      subtitle: (item) => `${item.receiptNumber || ''} · ${item.invoiceNumber || ''}`,
      icon: 'coin',
      details: [
        { label: '收款金额', field: item => formatFinanceMoney(item.totalAmount, financeCurrency(item)) },
        { label: '收款日期', field: 'receiptDate', format: 'date' },
        { label: '支付方式', field: 'paymentMethod' }
      ],
      status: {
        field: 'status',
        map: {
          normal: { text: '正常', class: 'status-success' },
          void: { text: '已作废', class: 'status-danger' },
          正常: { text: '正常', class: 'status-success' },
          已作废: { text: '已作废', class: 'status-danger' }
        }
      }
    }
  }))

  const loadReceipts = async (params) => {
    const { search, ...query } = params
    if (search?.trim()) query.keyword = search.trim()
    const response = await financeApi.getARReceipts(query)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/finance/ar/receipts/${item.id}`)
  }
</script>
