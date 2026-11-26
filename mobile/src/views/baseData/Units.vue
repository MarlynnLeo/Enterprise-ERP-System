<!--
/**
 * Units.vue - 单位管理列表
 * @description 计量单位管理页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadUnits"
    :show-add="false"
    list-title="单位列表"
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
    title: '单位管理',
    showDataYear: false,
    searchPlaceholder: '搜索单位名称',
    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'orders-o',
      details: [
        { label: '单位编码', field: 'code' },
        { label: '说明', field: 'remark' }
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

  const loadUnits = async (params) => {
    const response = await baseDataApi.getUnits(params)
    return response
  }

  const handleItemClick = item => router.push(`/basedata/units/${item.id}`)
</script>
