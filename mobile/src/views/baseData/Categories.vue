<!--
/**
 * Categories.vue - 分类管理列表
 * @description 物料分类管理页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadCategories"
    :show-add="false"
    list-title="分类列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { baseDataApi } from '@/api'
  import { extractApiList, filterByKeyword } from '@/utils/apiHelper'
  import { flattenTree } from '@/utils/treeData'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '分类管理',
    showDataYear: false,
    searchPlaceholder: '搜索分类名称',
    fields: {
      id: 'id',
      title: 'name',
      subtitle: 'code',
      icon: 'label-o',
      details: [
        { label: '分类编码', field: 'code' },
        { label: '上级分类', field: 'parentName' },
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

  const loadCategories = async (params) => {
    const response = await baseDataApi.getCategories()
    const all = filterByKeyword(flattenTree(extractApiList(response)), params.search, ['name', 'code', 'parentName'])
    const start = (params.page - 1) * params.pageSize
    return { data: { list: all.slice(start, start + params.pageSize), total: all.length } }
  }

  const handleItemClick = item => router.push(`/basedata/categories/${item.id}`)
</script>
