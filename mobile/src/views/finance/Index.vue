<!--
/**
 * Index.vue - 财务管理
 * @description 财务管理首页 — 仅定义业务数据，布局由 ModuleIndexPage 统一控制
 * @date 2025-12-27
 * @version 3.0.0
 */
-->
<template>
  <ModuleIndexPage
    title="财务管理"
    :stats="statsCards"
    :actions="quickActions"
    :groups="moduleGroups"
    add-permission="finance:entries:view"
    @back="router.back()"
    @add="navigateTo('/finance/gl/entries')"
    @navigate="navigateTo"
  >
    <template #stats-feedback>
      <div v-if="statisticsStatus" class="statistics-feedback" role="status">
        <span>{{ statisticsStatus }}</span>
        <Button v-if="statisticsErrors.length" size="small" plain :loading="statisticsLoading" @click="retryStatistics">重试统计</Button>
      </div>
    </template>
  </ModuleIndexPage>
</template>

<script setup>
  import { ref, computed, onMounted, onBeforeUnmount, onActivated, onDeactivated } from 'vue'
  import { Button } from 'vant'
  import { useRouter } from 'vue-router'

  import ModuleIndexPage from '@/components/common/ModuleIndexPage.vue'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { extractApiData } from '@/utils/apiHelper'
  import { getMutationRevision, runFreshRead } from '@/utils/apiReadCache'
  import { normalizeBalanceSheet, normalizeIncomeStatement } from '@/utils/financeReports'
  import { apApprovalReadPermissions } from '@/utils/apPaymentApproval'
  import dayjs from 'dayjs'

  defineOptions({ name: 'FinanceIndex' })

  const router = useRouter()
  const authStore = useAuthStore()

  // ---- 统计数据 ----
  const statistics = ref({
    totalAssets: null,
    totalRevenue: null,
    totalExpense: null,
    netProfit: null
  })
  const statisticsLoading = ref(false)
  const statisticsErrors = ref([])
  const canViewStatistics = computed(() => authStore.hasPermission('finance:reports:view'))
  const statisticsStatus = computed(() => !canViewStatistics.value ? '当前账号无财务报表查看权限'
    : statisticsLoading.value ? '正在加载财务统计…'
      : statisticsErrors.value.join('；'))
  let statisticsSequence = 0

  // 智能缩写金额：亿 / 万 / 原值
  const formatShortMoney = (amount) => {
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) return '—'
    const num = Number(amount)
    if (Math.abs(num) >= 1e8) return '¥' + (num / 1e8).toFixed(2) + '亿'
    if (Math.abs(num) >= 1e4) return '¥' + (num / 1e4).toFixed(1) + '万'
    return '¥' + num.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
  }

  const statsCards = computed(() => !canViewStatistics.value ? [] : [
    {
      label: '总资产',
      value: formatShortMoney(statistics.value.totalAssets),
      icon: 'book-open',
      color: 'bg-blue'
    },
    {
      label: '本月收入',
      value: formatShortMoney(statistics.value.totalRevenue),
      icon: 'cash',
      color: 'bg-green'
    },
    {
      label: '本月成本费用',
      value: formatShortMoney(statistics.value.totalExpense),
      icon: 'credit-card',
      color: 'bg-orange'
    },
    {
      label: '净利润',
      value: formatShortMoney(statistics.value.netProfit),
      icon: 'chart-trending-o',
      color: 'bg-purple'
    }
  ])

  // ---- 快捷操作 ----
  const quickActions = ref([
    { label: '新建收款', path: '/finance/ar/receipts/create', icon: 'cash', permission: 'finance:ar:receive' },
    { label: '新建付款', path: '/finance/ap/payments/create', icon: 'credit-card', permission: 'finance:ap:pay' },
    { label: '费用报销', path: '/finance/expenses/create', icon: 'notes', permission: 'finance:expenses:create' },
    { label: '付款审批', path: '/finance/ap/payment-approvals', icon: 'receipt', permission: apApprovalReadPermissions },
    { label: '现金登记', path: '/finance/cash/cash-transactions/create', icon: 'coin', permission: 'finance:cash:create' }
  ])

  // ---- 功能模块 ----
  // 会计期间/关账为 PC L4（见 MOBILE_PRODUCT_LAYER.md），移动端不提供入口
  const glModules = ref([
    {
      title: '会计科目',
      desc: '科目设置与查询',
      path: '/finance/gl/accounts',
      icon: 'book-open',
      permission: 'finance:accounts:view'
    },
    {
      title: '会计凭证',
      desc: '凭证查询（编制请用 PC）',
      path: '/finance/gl/entries',
      icon: 'notes',
      permission: 'finance:entries:view',
      badge: 0
    }
  ])
  const arModules = ref([
    {
      title: '应收账款',
      desc: '客户应收管理',
      path: '/finance/ar/invoices',
      icon: 'coin',
      permission: 'finance:ar:view'
    },
    {
      title: '收款管理',
      desc: '收款登记与核销',
      path: '/finance/ar/receipts',
      icon: 'cash',
      permission: 'finance:ar:view'
    },
    {
      title: '账龄分析',
      desc: '应收账龄统计',
      path: '/finance/ar/aging',
      icon: 'chart-trending-o',
      permission: 'finance:reports:view'
    }
  ])
  const apModules = ref([
    {
      title: '应付账款',
      desc: '供应商应付管理',
      path: '/finance/ap/invoices',
      icon: 'receipt',
      permission: 'finance:ap:view'
    },
    {
      title: '付款管理',
      desc: '付款登记与核销',
      path: '/finance/ap/payments',
      icon: 'credit-card',
      permission: 'finance:ap:view'
    },
    {
      title: '账龄分析',
      desc: '应付账龄统计',
      path: '/finance/ap/aging',
      icon: 'chart-trending-o',
      permission: 'finance:reports:view'
    },
    {
      title: '付款审批',
      desc: '申请、独立审核及付款使用',
      path: '/finance/ap/payment-approvals',
      icon: 'receipt',
      permission: apApprovalReadPermissions
    }
  ])
  const cashModules = ref([
    {
      title: '银行账户',
      desc: '账户信息管理',
      path: '/finance/cash/accounts',
      icon: 'bank',
      permission: 'finance:cash:view'
    },
    {
      title: '银行交易',
      desc: '银行流水管理',
      path: '/finance/cash/bank-transactions',
      icon: 'exchange',
      permission: 'finance:cash:view'
    },
    {
      title: '现金交易',
      desc: '现金流水管理',
      path: '/finance/cash/cash-transactions',
      icon: 'cash',
      permission: 'finance:cash:view'
    },
    {
      title: '银行对账',
      desc: '对账单核对',
      path: '/finance/cash/reconciliation',
      icon: 'clipboard-check',
      permission: 'finance:cash:reconcile'
    },
    {
      title: '出纳报表',
      desc: '出纳月报表',
      path: '/finance/reports/cash-flow',
      icon: 'chart-bar',
      permission: 'finance:reports:view'
    }
  ])
  const reportModules = ref([
    {
      title: '资产负债表',
      desc: '资产负债状况',
      path: '/finance/reports/balance-sheet',
      icon: 'chart-trending-o',
      permission: 'finance:reports:view'
    },
    {
      title: '利润表',
      desc: '收入支出分析',
      path: '/finance/reports/income-statement',
      icon: 'chart-bar',
      permission: 'finance:reports:view'
    }
  ])

  const moduleGroups = computed(() => [
    { title: '总账管理', icon: 'document-text', color: 'text-blue-400', items: glModules.value },
    { title: '应收管理', icon: 'coin', color: 'text-green-400', items: arModules.value },
    { title: '应付管理', icon: 'credit-card', color: 'text-orange-400', items: apModules.value },
    { title: '出纳管理', icon: 'bank', color: 'text-purple-400', items: cashModules.value },
    { title: '费用报销', icon: 'notes', color: 'text-orange-400', items: [{ title: '费用报销', desc: '报销填报、进项税拆分与审批', path: '/finance/expenses', icon: 'notes', permission: 'finance:expenses:view' }] },
    { title: '固定资产', icon: 'briefcase', color: 'text-blue-400', items: [{ title: '固定资产', desc: '资产价值与折旧查询', path: '/finance/assets/list', icon: 'briefcase', permission: 'finance:assets:view' }] },
    { title: '财务报表', icon: 'chart-pie', color: 'text-pink-400', items: reportModules.value }
  ])

  // ---- 路由跳转 ----
  const navigateTo = (path) => {
    if (!path) {
      /* Feature Unlocked */ return
    }
    router.push(path)
  }

  // ---- 加载数据 ----
  const getFinanceStatistics = async () => {
    if (!canViewStatistics.value) return
    const sequence = ++statisticsSequence
    statisticsLoading.value = true
    statisticsErrors.value = []
    statistics.value = { totalAssets: null, totalRevenue: null, totalExpense: null, netProfit: null }
    const today = dayjs()
    const [balanceRes, incomeRes] = await Promise.allSettled([
      financeApi.getBalanceSheet({ reportDate: today.format('YYYY-MM-DD'), unit: 1 }),
      financeApi.getIncomeStatement({ startDate: today.startOf('month').format('YYYY-MM-DD'), endDate: today.format('YYYY-MM-DD'), unit: 1 })
    ])
    if (sequence !== statisticsSequence) return
    try {
      if (balanceRes.status !== 'fulfilled') throw balanceRes.reason
      statistics.value.totalAssets = normalizeBalanceSheet(extractApiData(balanceRes.value)).summary.totalAssets
    } catch { statisticsErrors.value.push('总资产统计加载失败') }
    try {
      if (incomeRes.status !== 'fulfilled') throw incomeRes.reason
      const income = normalizeIncomeStatement(extractApiData(incomeRes.value)).summary
      Object.assign(statistics.value, { totalRevenue: income.totalRevenue, totalExpense: income.totalExpense, netProfit: income.netProfit })
    } catch { statisticsErrors.value.push('本月经营统计加载失败') }
    statisticsLoading.value = false
  }

  const retryStatistics = () => runFreshRead(() => getFinanceStatistics())

  let deactivatedAtRevision = null
  onDeactivated(() => {
    deactivatedAtRevision = getMutationRevision()
  })
  onActivated(() => {
    if (deactivatedAtRevision !== null && deactivatedAtRevision !== getMutationRevision()) {
      deactivatedAtRevision = null
      void runFreshRead(() => getFinanceStatistics())
    }
  })

  onMounted(() => {
    getFinanceStatistics()
  })
  onBeforeUnmount(() => { statisticsSequence++ })
</script>

<style scoped>
.statistics-feedback { display: flex; align-items: center; justify-content: space-between; gap: 12px; color: var(--text-secondary); font-size: 13px; }
</style>
