<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadData"
    :show-add="false"
    @item-click="openDetail"
    @add="openCreate"
  />
</template>

<script setup>
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { formatFinanceMoney } from '@/utils/financeCurrency'

  defineOptions({ name: 'FinanceExpenses' })

  const router = useRouter()
  const auth = useAuthStore()

  const expenseStatuses = {
    draft: { text: '草稿', type: 'default' },
    pending: { text: '待审批', type: 'warning' },
    approved: { text: '已审批', type: 'primary' },
    paid: { text: '已付款', type: 'success' },
    rejected: { text: '已驳回', type: 'danger' },
    cancelled: { text: '已取消', type: 'default' }
  }

  const pageConfig = {
    title: '费用报销',
    headerActions: [
      {
        icon: 'plus',
        label: '发起报销',
        action: 'add',
        permission: 'finance:expenses:create'
      }
    ],
    searchPlaceholder: '搜索报销单号、标题或报销人',
    filterField: 'status',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待审批', value: 'pending' },
      { label: '已审批', value: 'approved' },
      { label: '已付款', value: 'paid' },
      { label: '草稿', value: 'draft' }
    ],
    fields: {
      id: 'id',
      title: item => item.title || item.expenseNumber || `报销 ${item.id}`,
      subtitle: item => `${item.expenseNumber || ''} · ${item.categoryName || '日常费用'}`,
      icon: 'notes',
      details: [
        { label: '报销总额', field: item => formatFinanceMoney(item.amount, 'CNY') },
        { label: '费用日期', field: 'expenseDate', format: 'date' },
        { label: '报销人', field: item => item.payee || item.createdByName || '—' }
      ],
      status: { field: 'status', map: expenseStatuses }
    }
  }

  const loadData = params => {
    const { search, status, ...query } = params
    if (search?.trim()) query.keyword = search.trim()
    if (status && status !== 'all') query.status = status
    return financeApi.getExpenses(query)
  }

  const openCreate = () => {
    if (auth.hasPermission('finance:expenses:create')) {
      router.push('/finance/expenses/create')
    }
  }

  const openDetail = item => {
    if (item?.id && auth.hasPermission('finance:expenses:view')) {
      router.push(`/finance/expenses/${item.id}`)
    }
  }
</script>
