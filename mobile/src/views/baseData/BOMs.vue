<!--
/**
 * BOMs.vue - BOM管理列表
 * @description BOM物料清单管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadBoms"
    :show-add="false"
    list-title="BOM列表"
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
    title: 'BOM管理',
    showDataYear: false,
    searchPlaceholder: '搜索BOM名称或编码',
    stats: [
      { label: '总BOM数', field: 'total', icon: 'cog', iconClass: 'bg-blue' }
    ],
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '已审核', value: 'approved' },
      { label: '草稿', value: 'draft' }
    ],
    fields: {
      id: 'id',
      title: (item) => item.productName || item.product_name || '未命名产品',
      subtitle: (item) => item.productCode || item.product_code || '',
      icon: 'cog',
      details: [
        { label: '产品编码', field: (item) => item.productCode || item.product_code || '—' },
        { label: '版本', field: 'version' },
        {
          label: '组件数',
          field: (item) => {
            const count = item.details?.length ?? item.componentCount ?? item.component_count ?? 0
            return `${count} 项 (点击查看清单)`
          }
        },
        { label: '规格型号', field: (item) => item.productSpecs || item.product_specs || '—' }
      ],
      tags: [
        {
          field: 'approved',
          type: 'status',
          map: {
            1: { text: '已审核', color: 'success' },
            0: { text: '草稿', color: 'default' },
            true: { text: '已审核', color: 'success' },
            false: { text: '草稿', color: 'default' }
          }
        }
      ]
    },
    detailRoute: '/basedata/boms/:id'
  }))

  const loadBoms = async (params = {}) => {
    const query = { ...params }
    if (query.status === 'approved') {
      query.approved = 'true'
      delete query.status
    } else if (query.status === 'draft') {
      query.approved = 'false'
      delete query.status
    } else if (query.status === 'all') {
      delete query.status
    }
    const response = await baseDataApi.getBoms(query)
    return response
  }

  const handleItemClick = (item) => {
    if (item?.id) {
      router.push(`/basedata/boms/${item.id}`)
    }
  }
</script>
