<!--
/**
 * Reconciliation.vue - 银行对账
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
  import { financeCurrency, formatFinanceMoney } from '@/utils/financeCurrency'

  defineOptions({ name: 'FinanceReconciliation' })

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '银行对账',
    showDataYear: false,
    searchPlaceholder: '搜索交易描述',
    fields: {
      id: 'id',
      title: (item) => item.relatedParty || item.description || '待对账交易',
      subtitle: (item) => `${item.transactionNumber || ''} · ${item.accountName || ''}`,
      icon: 'clipboard-check',
      details: [
        { label: '交易金额', field: item => formatFinanceMoney(item.amount, financeCurrency(item)) },
        { label: '交易日期', field: 'transactionDate', format: 'date' },
        { label: '交易类型', field: 'transactionType' }
      ]
    }
  }))

  const loadData = async (params) => {
    return await financeApi.getReconciliation(params)
  }

  const handleItemClick = (item) => {
    router.push(`/finance/cash/bank-transactions/${item.id}`)
  }
</script>
