<!--
/**
 * APPayments.vue - 付款管理
 * @description 付款记录管理页面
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
  import { apApprovalReadPermissions } from '@/utils/apPaymentApproval'

  defineOptions({ name: 'FinanceAPPayments' })

  const router = useRouter()
  const auth = useAuthStore()
  const openCreate = () => {
    if (auth.hasPermission('finance:ap:pay')) router.push('/finance/ap/payments/create')
  }

  const pageConfig = computed(() => ({
    title: '付款管理',
    headerActions: [
      { icon: 'plus', label: '新建付款', action: 'add', permission: 'finance:ap:pay' },
      { icon: 'receipt', label: '付款审批', path: '/finance/ap/payment-approvals', permission: apApprovalReadPermissions }
    ],
    searchPlaceholder: '搜索付款单号或供应商',
    fields: {
      id: 'id',
      title: (item) => item.supplierName || '未知供应商',
      subtitle: (item) =>
        `${item.paymentNumber || ''} · ${item.invoiceNumber || ''}`,
      icon: 'credit-card',
      details: [
        {
          label: '付款金额',
          field: item => formatFinanceMoney(item.amount ?? item.totalAmount, financeCurrency(item))
        },
        {
          label: '付款日期',
          field: (item) => item.paymentDate,
          format: 'date'
        },
        { label: '支付方式', field: (item) => item.paymentMethod }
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

  const loadData = async (params) => {
    const { search, ...query } = params
    if (search?.trim()) query.keyword = search.trim()
    return await financeApi.getAPPayments(query)
  }

  const handleItemClick = (item) => {
    router.push(`/finance/ap/payments/${item.id}`)
  }
</script>
