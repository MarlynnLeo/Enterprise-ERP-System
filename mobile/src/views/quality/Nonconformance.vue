<template>
  <UniversalListPage :config="pageConfig" :api-function="loadList" @item-click="handleItemClick" />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { qualityApi } from '@/api'

  const router = useRouter()
  const route = useRoute()

  const pageConfig = computed(() => ({
    title: '不合格品处理',
    searchPlaceholder: '搜索编号或物料名称',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待处理', value: 'pending' },
      { label: '处理中', value: 'processing' },
      { label: '已完成', value: 'completed' },
      { label: '已关闭', value: 'closed' }
    ],
    fields: {
      id: 'id',
      title: 'ncpNo',
      subtitle: 'materialName',
      icon: 'warning-o',
      status: 'status',
      details: [
        { label: '规格型号', field: (item) => item.materialSpecs || '--' },
        { label: '严重程度', field: (item) => ({ critical: '致命', major: '严重', minor: '轻微' })[item.severity] || item.severity || '--' },
        { label: '数量', field: (item) => `${item.quantity ?? 0} ${item.unit || '个'}` },
        { label: '处置方式', field: (item) => ({ return: '退货', rework: '返工', scrap: '报废', concession: '让步接收', use_as_is: '让步接收', replacement: '换货', pending: '待决定' })[item.disposition] || item.disposition || '--' },
        { label: '创建时间', field: (item) => item.createdAt ? item.createdAt.substring(0, 10) : '--' }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            pending: { text: '待处理', color: 'warning' },
            processing: { text: '处理中', color: 'primary' },
            completed: { text: '已完成', color: 'success' },
            closed: { text: '已关闭', color: 'default' }
          }
        }
      ]
    },
    detailRoute: '/quality/nonconformance/:id'
  }))

  const loadList = async (params) => {
    const apiParams = { ...params, inspectionId: route.query.inspectionId || undefined }
    if (!params.status || params.status === 'all') {
      delete apiParams.status
    }
    return qualityApi.getNonconformanceRecords(apiParams)
  }

  const handleItemClick = (item) => {
    router.push(`/quality/nonconformance/${item.id}`)
  }
</script>

<style lang="scss" scoped>
</style>
