<!--
/**
 * Index.vue - 人事管理
 * @description 人事管理首页 — 仅定义业务数据，布局由 ModuleIndexPage 统一控制
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <ModuleIndexPage
    title="人事管理"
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
  import { hrApi } from '@/api'
  import { extractApiTotal } from '@/utils/apiHelper'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()

  const authStore = useAuthStore()
  const employeeCount = ref('--')
  let disposed = false
  onBeforeUnmount(() => { disposed = true })
  const statsCards = computed(() => authStore.hasPermission('hr:employees:view') ? [{
    label: '在职员工', value: String(employeeCount.value), icon: 'friends-o', color: 'bg-blue'
  }] : [])
  onMounted(async () => {
    if (!authStore.hasPermission('hr:employees:view')) return
    try {
      const responses = await Promise.all(['active', 'probation'].map(status => hrApi.getEmployees({ status, page: 1, pageSize: 1 })))
      const totals = responses.map(response => extractApiTotal(response, NaN))
      if (!disposed && totals.every(Number.isFinite)) employeeCount.value = totals.reduce((sum, total) => sum + total, 0)
    } catch { /* unavailable stays -- */ }
  })

  // ---- 快捷操作 ----
  const quickActions = ref([
    {
      label: '员工考勤',
      path: '/hr/attendance',
      icon: 'calendar-o',
      permission: 'hr:attendance',
      gradient: 'linear-gradient(135deg, var(--color-primary) 0%, var(--color-accent) 100%)'
    },
    {
      label: '请假申请',
      path: '/hr/leave/create',
      icon: 'notes-o',
      permission: ['hr:attendance:create', 'hr:attendance:update'],
      gradient: 'linear-gradient(135deg, var(--color-success) 0%, var(--ds-green-strong) 100%)'
    },
    {
      label: '加班申请',
      path: '/hr/overtime/create',
      icon: 'clock-o',
      permission: ['hr:attendance:create', 'hr:attendance:update'],
      gradient: 'linear-gradient(135deg, var(--ds-purple) 0%, var(--ds-pink) 100%)'
    },
    {
      label: '考勤规则与花名册',
      path: '/hr/schedule',
      icon: 'todo-list-o',
      permission: 'hr:attendance',
      gradient: 'linear-gradient(135deg, var(--module-blue) 0%, var(--ds-cyan-strong) 100%)'
    }
  ])

  // ---- 功能模块 ----
  const employeeModules = ref([
    {
      title: '员工档案',
      desc: '员工信息与档案在册',
      path: '/hr/employees',
      icon: 'friends-o',
      permission: 'hr:employees'
    },
    {
      title: '部门管理',
      desc: '公司组织架构',
      path: '/hr/departments',
      icon: 'cluster-o',
      permission: 'system:departments'
    }
  ])

  const attendanceModules = ref([
    {
      title: '考勤记录',
      desc: '员工月度考勤汇总',
      path: '/hr/attendance',
      icon: 'calendar-o',
      permission: 'hr:attendance'
    },
    {
      title: '请假管理',
      desc: '员工请休假审批',
      path: '/hr/leave',
      icon: 'notes-o',
      permission: 'hr:attendance'
    },
    {
      title: '加班管理',
      desc: '员工加班审批',
      path: '/hr/overtime',
      icon: 'clock-o',
      permission: 'hr:attendance'
    }
  ])

  const moduleGroups = computed(() => [
    { title: '组织人事', icon: 'friends-o', color: 'text-blue-400', items: employeeModules.value },
    { title: '时间管理', icon: 'clock-o', color: 'text-green-400', items: attendanceModules.value }
  ])

  // ---- 路由跳转 ----
  const navigateTo = (path) => {
    router.push(path)
  }
</script>
