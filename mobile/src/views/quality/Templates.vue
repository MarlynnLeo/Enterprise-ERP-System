<!--
/**
 * Templates.vue - 检验模板列表
 * @description 质量检验模板管理页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadTemplates"
    :show-add="false"
    list-title="检验模板列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { qualityApi } from '@/api'

  const pageConfig = computed(() => ({
    title: '检验模板',
    showDataYear: false,
    searchPlaceholder: '搜索模板名称或编码',
    filterField: 'inspectionType',
    filterParam: 'inspectionType',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '来料检验', value: 'incoming' },
      { label: '过程检验', value: 'process' },
      { label: '成品检验', value: 'final' },
      { label: '首件检验', value: 'first_article' }
    ],
    fields: {
      id: 'id',
      title: 'templateName',
      subtitle: 'templateCode',
      icon: 'description',
      details: [
        { label: '模板编码', field: 'templateCode' },
        {
          label: '检验类型',
          field: (item) =>
            ({
              incoming: '来料检验',
              process: '过程检验',
              final: '成品检验',
              first_article: '首件检验'
            }[item.inspectionType] || item.inspectionType || '—')
        },
        {
          label: '检验项数',
          field: (item) =>
            (Array.isArray(item.inspectionItems)
              ? item.inspectionItems
              : item.InspectionItems || []
            ).length,
          suffix: '项'
        },
        { label: '更新时间', field: 'updatedAt', type: 'date' }
      ],
      tags: [
        {
          field: 'inspectionType',
          type: 'status',
          map: {
            incoming: { text: '来料检验', color: 'primary' },
            process: { text: '过程检验', color: 'warning' },
            final: { text: '成品检验', color: 'success' },
            first_article: { text: '首件检验', color: 'default' }
          }
        },
        {
          field: 'status',
          type: 'status',
          map: {
            active: { text: '启用', color: 'success' },
            inactive: { text: '停用', color: 'default' }
          }
        }
      ]
    }
  }))

  const loadTemplates = async (params) => {
    const response = await qualityApi.getInspectionTemplates(params)
    return response
  }

  const handleItemClick = () => {
    // 模板详情 — 可在后续开发
  }
</script>
