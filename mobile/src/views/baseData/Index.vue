<!--
/**
 * Index.vue - 基础数据管理
 * @description 基础数据首页 — 仅定义业务数据，布局由 ModuleIndexPage 统一控制
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <ModuleIndexPage
    title="基础数据"
    :stats="statsCards"
    :actions="quickActions"
    :groups="moduleGroups"
    @back="router.back()"
    @navigate="navigateTo"
  />
</template>

<script setup>
  import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
  import { useRouter } from 'vue-router'
  import ModuleIndexPage from '@/components/common/ModuleIndexPage.vue'
  import { baseDataApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { extractApiTotal } from '@/utils/apiHelper'

  const router = useRouter()
  const authStore = useAuthStore()
  let disposed = false
  onBeforeUnmount(() => { disposed = true })

  // ---- 统计数据 ----
  const statistics = ref({
    totalMaterials: '--',
    totalCustomers: '--',
    totalSuppliers: '--',
    totalLocations: '--'
  })

  const statsCards = computed(() => [
    {
      label: '物料',
      value: String(statistics.value.totalMaterials),
      permission: 'basedata:materials:view',
      icon: 'cube',
      color: 'bg-blue'
    },
    {
      label: '客户',
      value: String(statistics.value.totalCustomers),
      permission: 'basedata:customers:view',
      icon: 'people',
      color: 'bg-green'
    },
    {
      label: '供应商',
      value: String(statistics.value.totalSuppliers),
      permission: 'basedata:suppliers:view',
      icon: 'briefcase',
      color: 'bg-purple'
    },
    {
      label: '仓库',
      value: String(statistics.value.totalLocations),
      permission: 'basedata:locations:view',
      icon: 'home',
      color: 'bg-yellow'
    }
  ].filter(card => authStore.hasPermission(card.permission)))

  // ---- 快捷操作 ----
  const quickActions = ref([
    {
      label: '物料管理',
      path: '/basedata/materials',
      icon: 'cube',
      permission: 'basedata:materials:view',
      gradient: 'linear-gradient(135deg, var(--color-primary) 0%, var(--color-accent) 100%)'
    },
    {
      label: '客户管理',
      path: '/basedata/customers',
      icon: 'people',
      permission: 'basedata:customers:view',
      gradient: 'linear-gradient(135deg, var(--color-success) 0%, var(--ds-green-strong) 100%)'
    },
    {
      label: '供应商管理',
      path: '/basedata/suppliers',
      icon: 'briefcase',
      permission: 'basedata:suppliers:view',
      gradient: 'linear-gradient(135deg, var(--ds-purple) 0%, var(--ds-pink) 100%)'
    },
    {
      label: '仓库管理',
      path: '/basedata/locations',
      icon: 'home',
      permission: 'basedata:locations:view',
      gradient: 'linear-gradient(135deg, var(--module-blue) 0%, var(--ds-cyan-strong) 100%)'
    }
  ])

  // ---- 功能模块 ----
  const materialModules = ref([
    {
      title: '物料管理',
      desc: '查看和管理物料信息',
      path: '/basedata/materials',
      icon: 'cube',
      permission: 'basedata:materials:view'
    },
    {
      title: 'BOM管理',
      desc: '物料清单管理',
      path: '/basedata/boms',
      icon: 'layers',
      permission: 'basedata:boms:view'
    }
  ])

  const partnerModules = ref([
    {
      title: '客户管理',
      desc: '查看和管理客户信息',
      path: '/basedata/customers',
      icon: 'people',
      permission: 'basedata:customers:view'
    },
    {
      title: '供应商管理',
      desc: '查看和管理供应商信息',
      path: '/basedata/suppliers',
      icon: 'briefcase',
      permission: 'basedata:suppliers:view'
    }
  ])

  const configModules = ref([
    {
      title: '单位管理',
      desc: '系统计量单位设置',
      path: '/basedata/units',
      icon: 'completed',
      permission: 'basedata:units:view'
    },
    {
      title: '分类管理',
      desc: '物料与产品分类树',
      path: '/basedata/categories',
      icon: 'cluster-o',
      permission: 'basedata:categories:view'
    },
    {
      title: '仓库/库位管理',
      desc: '仓库和库位设置',
      path: '/basedata/locations',
      icon: 'home',
      permission: 'basedata:locations:view'
    },
    {
      title: '工序模板',
      desc: '生产工序模板管理',
      path: '/basedata/process-templates',
      icon: 'settings',
      permission: ['basedata:process-templates:view', 'basedata:processtemplates:view']
    }
  ])

  const moduleGroups = computed(() => [
    { title: '物料与BOM', icon: 'cube', color: 'text-blue-400', items: materialModules.value },
    { title: '合作伙伴', icon: 'people', color: 'text-green-400', items: partnerModules.value },
    { title: '基础配置', icon: 'settings', color: 'text-purple-400', items: configModules.value }
  ])

  // ---- 路由跳转 ----
  const navigateTo = (path) => {
    router.push(path)
  }

  // ---- 加载数据 ----
  const loadStatistics = async () => {
    const sources = [['totalMaterials', 'materials', 'getMaterials'], ['totalCustomers', 'customers', 'getCustomers'],
      ['totalSuppliers', 'suppliers', 'getSuppliers'], ['totalLocations', 'locations', 'getLocations']]
    await Promise.allSettled(sources.filter(([, resource]) => authStore.hasPermission(`basedata:${resource}:view`)).map(async ([key, , method]) => {
      const result = await baseDataApi[method]({ page: 1, pageSize: 1 })
      const total = extractApiTotal(result, NaN)
      if (!disposed && Number.isFinite(total) && total >= 0) statistics.value[key] = total
    }))
  }

  onMounted(() => {
    loadStatistics()
  })
</script>
