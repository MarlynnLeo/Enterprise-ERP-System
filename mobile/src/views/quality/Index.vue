<!--
/**
 * Index.vue - 质量管理
 * @description 质量管理首页 — 仅定义业务数据，布局由 ModuleIndexPage 统一控制
 * @date 2025-12-27
 * @version 3.0.0
 */
-->
<template>
  <ModuleIndexPage
    title="质量管理"
    :stats="statsCards"
    :actions="quickActions"
    :groups="moduleGroups"
    :add-permission="addPermission"
    @back="router.back()"
    @add="handleAdd"
    @navigate="navigateTo"
  />
</template>

<script setup>
  import { ref, computed, onMounted } from 'vue'
  import { useRouter } from 'vue-router'
  import ModuleIndexPage from '@/components/common/ModuleIndexPage.vue'
  import { qualityApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()
  const authStore = useAuthStore()

  // ---- 统计数据 ----
  const statistics = ref({
    totalInspections: 0,
    passedInspections: 0,
    failedInspections: 0,
    passRate: 0
  })

  const statsCards = computed(() => [
    {
      label: '总检验数',
      value: String(statistics.value.totalInspections || 0),
      icon: 'badge-check',
      color: 'bg-blue'
    },
    {
      label: '合格数',
      value: String(statistics.value.passedInspections || 0),
      icon: 'badge-check',
      color: 'bg-green'
    },
    {
      label: '不合格数',
      value: String(statistics.value.failedInspections || 0),
      icon: 'close',
      color: 'bg-red'
    },
    {
      label: '合格率',
      value: (statistics.value.passRate || 0) + '%',
      icon: 'chart-trending-o',
      color: 'bg-yellow'
    }
  ])

  const addTargets = [
    { permission: 'quality:incoming:create', path: '/quality/incoming/create' },
    { permission: 'quality:inspections:create', path: '/quality/first-article/create' },
    { permission: 'quality:first-article:create', path: '/quality/first-article/create' },
    { permission: 'quality:process:create', path: '/quality/process/create' },
    { permission: 'quality:final:create', path: '/quality/final/create' }
  ]
  const addPermission = computed(() => addTargets.map((item) => item.permission))
  const handleAdd = () => {
    const target = addTargets.find((item) => authStore.hasPermission(item.permission))
    if (target) router.push(target.path)
  }

  // ---- 快捷操作 ----
  const quickActions = ref([
    {
      label: '来料检验',
      path: '/quality/incoming/create',
      icon: 'cube',
      permission: 'quality:incoming:create',
      gradient: 'linear-gradient(135deg, var(--color-primary) 0%, var(--color-accent) 100%)'
    },
    {
      label: '过程检验',
      path: '/quality/process/create',
      icon: 'clipboard-check',
      permission: 'quality:process:create',
      gradient: 'linear-gradient(135deg, var(--color-success) 0%, var(--color-accent) 100%)'
    },
    {
      label: '成品检验',
      path: '/quality/final/create',
      icon: 'badge-check',
      permission: 'quality:final:create',
      gradient: 'linear-gradient(135deg, var(--color-error) 0%, var(--color-danger) 100%)'
    },
    {
      label: '质量追溯',
      path: '/quality/traceability',
      icon: 'search',
      permission: 'quality:traceability:view',
      gradient: 'linear-gradient(135deg, var(--color-warning) 0%, var(--ds-orange-strong) 100%)'
    }
  ])

  // ---- 功能模块 ----
  const inspectionModules = ref([
    {
      title: '来料检验',
      desc: '原材料质量检验',
      path: '/quality/incoming',
      icon: 'cube',
      permission: 'quality:incoming:view',
      badge: 0
    },
    {
      title: '首件检验',
      desc: '首件试产质量把关',
      path: '/quality/first-article',
      icon: 'clipboard-check',
      permission: ['quality:first-article:view', 'quality:inspections:view'],
      badge: 0
    },
    {
      title: '过程检验',
      desc: '生产过程质量控制',
      path: '/quality/process',
      icon: 'clipboard-check',
      permission: 'quality:process:view',
      badge: 0
    },
    {
      title: '成品检验',
      desc: '最终产品质量检验',
      path: '/quality/final',
      icon: 'badge-check',
      permission: 'quality:final:view',
      badge: 0
    }
  ])
  const templateModules = ref([
    {
      title: '检验模板',
      desc: '检验标准与模板',
      path: '/quality/templates',
      icon: 'document-text',
      permission: 'quality:templates:view'
    },
    {
      title: '质量标准',
      desc: '质量标准管理',
      path: '/quality/standards',
      icon: 'badge-check',
      permission: 'quality:aql:view'
    }
  ])
  const traceabilityModules = ref([
    { title: '返工任务', desc: '返工分配、完成与独立复检', path: '/quality/rework', icon: 'clipboard-check', permission: 'quality:rework:view' },
    {
      title: '质量追溯',
      desc: '产品质量追溯查询',
      path: '/quality/traceability',
      icon: 'search',
      permission: 'quality:traceability:view'
    },
    {
      title: '不合格品处理',
      desc: '不合格品管理',
      path: '/quality/nonconformance',
      icon: 'cube',
      permission: 'quality:nonconforming:view'
    }
  ])
  const reportModules = ref([
    {
      title: '质量统计',
      desc: '质量数据统计分析',
      path: '/quality/reports/statistics',
      icon: 'document-text',
      permission: 'quality:reports:view'
    },
    {
      title: '质量趋势',
      desc: '质量趋势分析',
      path: '/quality/reports/trends',
      icon: 'document-text',
      permission: 'quality:reports:view'
    },
    {
      title: 'SPC控制图',
      desc: '统计过程控制',
      path: '/quality/reports/spc',
      icon: 'document-text',
      permission: 'quality:reports:view'
    }
  ])

  const moduleGroups = computed(() => [
    {
      title: '检验管理',
      icon: 'badge-check',
      color: 'text-blue-400',
      items: inspectionModules.value
    },
    { title: '模板管理', icon: 'cube', color: 'text-green-400', items: templateModules.value },
    { title: '追溯管理', icon: 'search', color: 'text-red-400', items: traceabilityModules.value },
    {
      title: '报表分析',
      icon: 'clipboard-list',
      color: 'text-yellow-400',
      items: reportModules.value
    }
  ])

  // ---- 路由跳转 ----
  const navigateTo = (path) => {
    router.push(path)
  }

  const toNumber = (value) => Number(value || 0)

  // ---- 加载数据 ----
  const loadStatistics = async () => {
    if (!authStore.hasPermission('quality:reports:view')) {
      return
    }

    try {
      const response = await qualityApi.getStatistics()
      const data = response.data || {}
      const groups = [data.incoming || {}, data.process || {}, data.final || {}]
      const total = groups.reduce((sum, item) => sum + toNumber(item.total), 0)
      const passed = groups.reduce((sum, item) => sum + toNumber(item.passed), 0)
      const failed = groups.reduce((sum, item) => sum + toNumber(item.failed), 0)

      statistics.value = {
        totalInspections: total,
        passedInspections: passed,
        failedInspections: failed,
        passRate: total > 0 ? Math.round((passed / total) * 1000) / 10 : 0
      }

      const setBadge = (path, count) => {
        const mod = inspectionModules.value.find((item) => item.path === path)
        if (mod) mod.badge = toNumber(count)
      }
      setBadge('/quality/incoming', data.incoming?.pending)
      setBadge('/quality/first-article', data.firstArticle?.pending ?? data.first_article?.pending)
      setBadge('/quality/process', data.process?.pending)
      setBadge('/quality/final', data.final?.pending)
    } catch (error) {
      console.error('加载质量统计失败:', error)
    }
  }

  onMounted(loadStatistics)
</script>
