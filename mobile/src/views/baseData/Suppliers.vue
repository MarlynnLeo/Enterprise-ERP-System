<!--
/**
 * Suppliers.vue - 供应商管理
 * @description 供应商管理页面 - 使用通用列表组件
 * @date 2025-12-27
 * @version 2.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadSuppliers"
    :show-add="true"
    add-permission="basedata:suppliers:create"
    :show-filter="true"
    list-title="供应商列表"
    @add="handleAdd"
    @filter="handleFilter"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { baseDataApi } from '@/api'


  const router = useRouter()

  // 页面配置
  const pageConfig = computed(() => ({
    title: '供应商管理',
    showDataYear: false,
    searchPlaceholder: '搜索供应商名称或联系人',
    filterField: 'status',
    tags: [
      { label: '全部', value: 'all' },
      { label: '启用', value: 1 },
      { label: '停用', value: 0 }
    ],
    stats: [
      { label: '总供应商', field: 'total', icon: 'office-building', iconClass: 'bg-blue' }
    ],
    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'contactPerson',
      icon: 'bank',
      details: [
        { label: '联系电话', field: 'contactPhone' },
        { label: '地址', field: 'address' },
        { label: '账期（天）', field: 'paymentTermDays' }
      ]
    },
    detailRoute: '/basedata/suppliers/:id'
  }))

  // API 函数
  const loadSuppliers = async (params) => {
    try {
      const response = await baseDataApi.getSuppliers(params)
      return response
    } catch (error) {
      console.error('加载供应商列表失败:', error)
      throw error
    }
  }

  // 事件处理
  const handleAdd = () => {
    router.push('/basedata/suppliers/create')
  }

  const handleFilter = () => {
    // 筛选功能由 UniversalListPage 内置处理
  }

  const handleItemClick = (item) => {
    router.push(`/basedata/suppliers/${item.id}`)
  }
</script>
