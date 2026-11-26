<!--
/**
 * ProcessTemplates.vue - 工序模板列表
 * @description 工序模板管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadTemplates"
    :show-add="false"
    list-title="工序模板列表"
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
    title: '工序模板',
    showDataYear: false,
    searchPlaceholder: '搜索模板名称',
    filterField: 'status',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '已启用', value: 1 },
      { label: '已停用', value: 0 }
    ],
    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'cog',
      details: [
        { label: '模板编码', field: 'code' },
        { label: '工序数', field: item => item.details?.length ?? 0 },
        { label: '适用产品', field: 'productName' }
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

  const loadTemplates = async (params) => {
    const response = await baseDataApi.getProcessTemplates(params)
    return response
  }

  const handleItemClick = item => router.push(`/basedata/process-templates/${item.id}`)
</script>
