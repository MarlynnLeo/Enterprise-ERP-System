<!--
/**
 * Departments.vue
 * @description 组织架构/部门管理
 */
-->
<template>
  <UniversalListPage :config="pageConfig" :api-function="loadDepartments" @item-click="item => router.push(`/hr/departments/${item.id}`)" />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { systemApi } from '@/api'
  import { extractApiList, filterByKeyword } from '@/utils/apiHelper'
  import { flattenTree } from '@/utils/treeData'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '部门管理',
    showDataYear: false,
    searchPlaceholder: '搜索部门名称',

    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'cluster-o',

      details: [
        { label: '负责人', field: 'managerName' },
        { label: '部门人数', field: 'userCount', suffix: '人' },
        { label: '联系电话', field: 'phone' }
      ]
    },

    headerActions: [
      { icon: 'plus', label: '新增部门', action: 'create', permission: 'system:departments:create', handler: () => router.push('/hr/departments/create') }
    ]
  }))

  const loadDepartments = async (params = {}) => {
    const response = await systemApi.getDepartments()
    const rows = filterByKeyword(flattenTree(extractApiList(response)), params.search, ['name', 'code', 'managerName'])
    const start = (params.page - 1) * params.pageSize
    return { data: { list: rows.slice(start, start + params.pageSize), total: rows.length } }
  }
</script>
