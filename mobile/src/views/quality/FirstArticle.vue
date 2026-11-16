<template>
  <UniversalListPage :config="pageConfig" :api-function="loadFirstArticle" @item-click="handleItemClick" />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'

  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { qualityApi } from '@/api'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '首件检验',
    searchPlaceholder: '搜索检验单号/批次号/产品',

    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待检验', value: 'pending' },
      { label: '合格', value: 'passed' },
      { label: '有条件放行', value: 'conditional' },
      { label: '不合格', value: 'failed' }
    ],

    fields: {
      id: 'id',
      title: 'inspectionNo',
      subtitle: 'batchNo',
      icon: 'clipboard-check',
      status: 'firstArticleResult',

      details: [
        { label: '产品名称', field: (item) => `${item.productName || item.itemName || '—'}` },
        { label: '产品型号', field: (item) => `${item.productSpecs || item.itemSpecs || '—'}` },
        { label: '关联工单', field: (item) => `${item.taskCode || item.referenceNo || '—'}` },
        { label: '首检数量', field: (item) => `${item.firstArticleQty ?? item.quantity ?? 0} ${item.unit || '件'}` },
        { label: '合格/不合格', field: (item) => `${item.qualifiedQuantity ?? 0} / ${item.unqualifiedQuantity ?? 0}` }
      ],

      tags: [
        {
          field: 'firstArticleResult',
          type: 'status',
          map: {
            pending: { text: '待检验', color: 'warning' },
            passed: { text: '合格', color: 'success' },
            conditional: { text: '有条件放行', color: 'primary' },
            failed: { text: '不合格', color: 'danger' }
          }
        }
      ]
    },

    detailRoute: '/quality/first-article/:id',

    headerActions: [
      {
        icon: 'plus',
        label: '新建首检',
        action: 'create',
        permission: ['quality:first-article:create', 'quality:inspections:create'],
        handler: () => {
          router.push('/quality/first-article/create')
        }
      }
    ]
  }))

  const loadFirstArticle = async (params) => {
    const apiParams = { ...params }
    if (apiParams.search) {
      apiParams.keyword = apiParams.search
      delete apiParams.search
    }
    if (!params.status || params.status === 'all') {
      delete apiParams.status
    }
    return qualityApi.getFirstArticleInspections(apiParams)
  }

  const handleItemClick = (inspection) => {
    router.push(`/quality/first-article/${inspection.id}`)
  }
</script>

<style lang="scss" scoped>
</style>
