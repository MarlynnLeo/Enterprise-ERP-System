<!--
/**
 * Assets.vue - 固定资产
 * @description 固定资产管理页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <UniversalListPage
    :config="pageConfig"
    :api-function="loadAssets"
    :show-add="false"
    list-title="固定资产列表"
    @item-click="handleItemClick"
  />
</template>

<script setup>
  import { computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { formatFinanceMoney } from '@/utils/financeCurrency'

  defineOptions({ name: 'FinanceAssets' })

  const router = useRouter()

  const pageConfig = computed(() => ({
    title: '固定资产',
    showDataYear: false,
    searchPlaceholder: '搜索资产名称或编号',
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '在用', value: 'in_use' },
      { label: '闲置', value: 'idle' },
      { label: '报废', value: 'scrapped' },
      { label: '已处置', value: 'disposed' }
    ],
    fields: {
      id: 'id',
      title: (item) => item.assetName || '',
      subtitle: 'assetCode',
      icon: 'briefcase',
      details: [
        { label: '资产编号', field: 'assetCode' },
        { label: '原值', field: item => formatFinanceMoney(item.originalValue) },
        { label: '净值', field: item => formatFinanceMoney(item.netValue) },
        { label: '使用部门', field: item => item.departmentName || item.department || '—' }
      ],
      status: {
        field: 'status',
        map: {
          in_use: { text: '在用', class: 'status-success' },
          在用: { text: '在用', class: 'status-success' },
          idle: { text: '闲置', class: 'status-warning' },
          闲置: { text: '闲置', class: 'status-warning' },
          scrapped: { text: '报废', class: 'status-danger' },
          报废: { text: '报废', class: 'status-danger' },
          disposed: { text: '已处置', class: 'status-danger' },
          已处置: { text: '已处置', class: 'status-danger' },
          sold: { text: '已出售', class: 'status-danger' },
          已出售: { text: '已出售', class: 'status-danger' },
          transferred: { text: '已转让', class: 'status-danger' },
          已转让: { text: '已转让', class: 'status-danger' },
          donated: { text: '已捐赠', class: 'status-danger' },
          已捐赠: { text: '已捐赠', class: 'status-danger' }
        }
      }
    }
  }))

  const loadAssets = async (params) => {
    const response = await financeApi.getAssets(params)
    return response
  }

  const handleItemClick = (item) => {
    router.push(`/finance/assets/${item.id}`)
  }
</script>
