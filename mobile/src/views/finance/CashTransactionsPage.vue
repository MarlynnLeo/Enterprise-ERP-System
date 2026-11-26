<!--
/**
 * CashTransactions.vue - 现金交易
 * @date 2026-04-15
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadData"
    :show-add="false"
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

  defineOptions({ name: 'FinanceCashTransactions' })

  const router = useRouter()
  const auth = useAuthStore()
  const openCreate = () => {
    if (auth.hasPermission('finance:cash:create')) router.push('/finance/cash/cash-transactions/create')
  }

  const pageConfig = computed(() => ({
    title: '现金交易',
    headerActions: [{ icon: 'plus', label: '新建现金交易', action: 'add', permission: 'finance:cash:create' }],
    searchPlaceholder: '搜索交易描述',
    fields: {
      id: 'id',
      title: (item) => item.description || '现金交易',
      subtitle: (item) => item.transactionNumber || '',
      icon: 'cash',
      details: [
        { label: '交易金额', field: item => formatFinanceMoney(item.amount, financeCurrency(item)) },
        { label: '交易日期', field: 'transactionDate', format: 'date' },
        { label: '交易类型', field: item => ({ income: '收入', expense: '支出' }[item.type] || item.transactionType || item.type || '—') }
      ]
    }
  }))

  const loadData = async (params) => {
    return await financeApi.getCashTransactions(params)
  }

  const handleItemClick = (item) => {
    router.push(`/finance/cash/cash-transactions/${item.id}`)
  }
</script>
