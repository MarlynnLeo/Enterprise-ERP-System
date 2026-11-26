<!--
/**
 * Locations.vue - 库位管理列表
 * @description 库位管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadLocations"
    :show-add="false"
    list-title="库位列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { baseDataApi } from '@/api'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '库位管理',
    showDataYear: false,
    searchPlaceholder: '搜索库位名称或编码',
    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'location',
      details: [
        { label: '库位编码', field: 'code' },
        { label: '所属仓库', field: 'warehouseName' },
        { label: '库位类型', field: 'type' }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            1: { text: '启用', color: 'success' },
            0: { text: '停用', color: 'default' }
          }
        }
      ]
    }
  }))

  const loadLocations = async (params) => {
    const response = await baseDataApi.getLocations(params)
    return response
  }

  const handleItemClick = item => router.push(`/basedata/locations/${item.id}`)
</script>
