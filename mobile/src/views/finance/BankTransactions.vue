<!--
/**
 * BankTransactions.vue - 银行交易记录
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

  defineOptions({ name: 'FinanceBankTransactions' })

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '银行交易',
    searchPlaceholder: '搜索交易描述',
    filterField: 'transactionType',
    filterParam: 'transactionType',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '存款', value: '存款' },
      { label: '取款', value: '取款' },
      { label: '转入', value: '转入' },
      { label: '转出', value: '转出' },
      { label: '利息', value: '利息' },
      { label: '费用', value: '费用' }
    ],
    fields: {
      id: 'id',
      title: (item) => item.relatedParty || '银行交易',
      subtitle: (item) => `${item.transactionNumber || ''} · ${item.accountName || ''}`,
      icon: 'exchange',
      details: [
        { label: '交易金额', field: item => formatFinanceMoney(item.amount, financeCurrency(item)) },
        { label: '交易日期', field: 'transactionDate', format: 'date' },
        { label: '交易类型', field: 'transactionType' }
      ],
      status: {
        field: 'isReconciled',
        map: {
          1: { text: '已对账', class: 'status-success' },
          0: { text: '未对账', class: 'status-warning' },
          true: { text: '已对账', class: 'status-success' },
          false: { text: '未对账', class: 'status-warning' }
        }
      }
    }
  }))

  const loadData = async (params) => {
    return await financeApi.getBankTransactions(params)
  }

  const handleItemClick = (item) => {
    router.push(`/finance/cash/bank-transactions/${item.id}`)
  }
</script>
