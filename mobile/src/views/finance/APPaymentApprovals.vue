<template>
  <UniversalListPage :config="pageConfig" :api-function="loadData" :show-add="false"
    @item-click="openDetail" @add="openCreate" />
</template>

<script setup>
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { formatFinanceMoney } from '@/utils/financeCurrency'
  import { apApprovalCreatePermissions, apApprovalReadPermissions, apApprovalStatuses, positiveApprovalId } from '@/utils/apPaymentApproval'

  defineOptions({ name: 'FinanceAPPaymentApprovals' })

  const router = useRouter()
  const auth = useAuthStore()
  const pageConfig = {
    title: '付款审批',
    headerActions: [{ icon: 'plus', label: '申请付款审批', action: 'add', permission: apApprovalCreatePermissions }],
    searchPlaceholder: '搜索审批单号、供应商',
    filterField: 'status',
    filterTabs: [{ label: '全部', value: 'all' }, ...Object.entries(apApprovalStatuses).map(([value, item]) => ({ label: item.text, value }))],
    fields: {
      id: 'id', title: item => item.approvalNo || `审批 ${item.id}`,
      subtitle: item => item.supplierName || '供应商', icon: 'credit-card',
      details: [
        { label: '审批金额（人民币）', field: item => formatFinanceMoney(item.amount, 'CNY') },
        { label: '申请人', field: 'createdByName' },
        { label: '申请时间', field: 'createdAt', format: 'date' },
        { label: '关联付款', field: 'paymentNumber' }
      ],
      status: { field: 'status', map: apApprovalStatuses }
    }
  }
  const loadData = params => {
    const { search, status, ...query } = params
    if (search?.trim()) query.keyword = search.trim()
    if (status && status !== 'all') query.status = status
    return financeApi.getAPPaymentApprovals(query)
  }
  const openCreate = () => {
    if (auth.hasPermission(apApprovalCreatePermissions)) router.push('/finance/ap/payment-approvals/create')
  }
  const openDetail = item => {
    if (positiveApprovalId(item.id) && apApprovalReadPermissions.some(permission => auth.hasPermission(permission))) router.push(`/finance/ap/payment-approvals/${item.id}`)
  }
</script>
