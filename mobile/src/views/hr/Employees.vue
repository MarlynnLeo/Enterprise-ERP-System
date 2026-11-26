<!--
/**
 * Employees.vue
 * @description 员工档案
 */
-->
<template>
  <UniversalListPage :config="pageConfig" :api-function="loadEmployees" />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { hrApi } from '@/api'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '员工档案',
    showDataYear: false,
    searchPlaceholder: '搜索员工姓名或工号',

    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '在职', value: 'active' },
      { label: '试用期', value: 'probation' },
      { label: '离职', value: 'left' }
    ],

    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'employeeNo',
      icon: 'contact',
      status: 'employmentStatus',

      details: [
        { label: '部门', field: 'departmentName' },
        { label: '职位', field: 'position' },
        { label: '入职时间', field: 'joinDate', type: 'date' }
      ],

      tags: [
        {
          field: 'employmentStatus',
          type: 'status',
          map: {
            active: { text: '在职', color: 'success' },
            probation: { text: '试用期', color: 'warning' },
            resigned: { text: '离职', color: 'default' },
            left: { text: '离职', color: 'default' }
          }
        }
      ]
    },

    headerActions: [
      { icon: 'plus', label: '新员工入职', action: 'create', permission: 'hr:employees:create', handler: () => router.push('/hr/employees/create') }
    ]
  }))

  const loadEmployees = async (params) => {
    const apiParams = { keyword: params.search, status: params.status, page: params.page, pageSize: params.pageSize }
    if (apiParams.status === 'all') {
      delete apiParams.status
    }
    return await hrApi.getEmployees(apiParams)
  }
</script>
