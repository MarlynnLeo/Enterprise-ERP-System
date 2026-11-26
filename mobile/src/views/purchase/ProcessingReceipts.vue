<!--
/**
 * ProcessingReceipts.vue - 委外入库列表
 * @description 委外入库管理页面
 * @date 2026-04-18
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadReceipts"
    :show-add="false"
    list-title="委外入库列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { purchaseApi } from '@/api'

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '委外入库',
    searchPlaceholder: '搜索入库单号或成品',
    filterField: 'status',
    filterParam: 'status',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '待到货', value: 'pending' },
      { label: '已到货', value: 'arrived' },
      { label: '已确认', value: 'confirmed' },
      { label: '已完成', value: 'completed' },
      { label: '已取消', value: 'cancelled' }
    ],
    fields: {
      id: 'id',
      title: 'supplierName',
      subtitle: 'receiptNo',
      icon: 'logistics',
      details: [
        { label: '入库单号', field: 'receiptNo' },
        { label: '加工单号', field: 'processingNo' },
        { label: '入库仓库', field: 'warehouseName' },
        { label: '入库日期', field: 'receiptDate', type: 'date' }
      ],
      tags: [
        {
          field: 'status',
          type: 'status',
          map: {
            pending: { text: '待到货', color: 'warning' },
            arrived: { text: '已到货', color: 'primary' },
            confirmed: { text: '已确认', color: 'primary' },
            completed: { text: '已完成', color: 'success' },
            cancelled: { text: '已取消', color: 'default' }
          }
        }
      ]
    }
  }))

  const loadReceipts = async (params) => {
    const response = await purchaseApi.getProcessingReceipts(params)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/purchase/processing-receipts/${item.id}`)
  }
</script>
