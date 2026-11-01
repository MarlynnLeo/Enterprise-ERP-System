<!--
/**
 * Accounts.vue
 * @description 会计科目列表 - UniversalListPage 统一风格
 * @date 2026-04-17
 * @version 2.0.0
 */
-->
<template>
  <div class="accounts-page">
  <UniversalListPage
    :key="listVersion"
    :config="pageConfig"
    :api-function="loadAccounts"
    @item-click="handleItemClick"
    @add="openCreate"
  />

  <AccountFormPopup v-model:show="showCreateDialog" @saved="listVersion += 1" />
  </div>
</template>

<script setup>
  import { ref, computed } from 'vue'
  import { useRouter } from 'vue-router'
  import UniversalListPage from '@/components/common/UniversalListPage.vue'
  import { financeApi } from '@/api'
  import { extractApiList, filterByKeyword, toPagedResponse } from '@/utils/apiHelper'
  import AccountFormPopup from './AccountFormPopup.vue'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()

  const auth = useAuthStore()
  const showCreateDialog = ref(false)
  const listVersion = ref(0)
  const openCreate = () => {
    if (auth.hasPermission('finance:accounts:create')) showCreateDialog.value = true
  }

  // 页面配置
  const pageConfig = computed(() => ({
    title: '会计科目',
    searchPlaceholder: '搜索科目代码或名称',

    // 筛选标签
    filterTabs: [
      { label: '全部', value: 'all' },
      { label: '资产', value: '资产' },
      { label: '负债', value: '负债' },
      { label: '权益', value: '所有者权益' },
      { label: '成本', value: '成本' },
      { label: '收入', value: '收入' },
      { label: '费用', value: '费用' }
    ],

    // 字段映射
    fields: {
      id: 'id',
      title: 'accountName',
      subtitle: 'accountCode',
      icon: 'document-text',
      status: 'accountType',

      // 详情字段 — 只保留最关键信息（API camel）
      details: [
        { label: '币种', field: item => item.currencyCode || 'CNY' },
        { label: '状态', field: (item) => item.isActive ? '启用' : '停用' }
      ],

      // 标签
      tags: [
        {
          field: 'accountType',
          type: 'status',
          map: {
            '资产': { text: '资产', color: 'primary' },
            '负债': { text: '负债', color: 'danger' },
            '所有者权益': { text: '权益', color: 'success' },
            '成本': { text: '成本', color: 'warning' },
            '收入': { text: '收入', color: 'primary' },
            '费用': { text: '费用', color: 'warning' }
          }
        }
      ]
    },

    // 详情路由
    detailRoute: '/finance/gl/accounts/:id',

    // 右上角按钮
    headerActions: [
      {
        icon: 'plus',
        label: '新建科目',
        action: 'add',
        permission: 'finance:accounts:create'
      }
    ]
  }))

  // 加载科目数据
  const loadAccounts = async (params) => {
    // The account endpoint accepts separate name/code filters. Fetch the chart once
    // for an OR search so a code or a name matches consistently across pages.
    const { search, status, ...query } = params
    if (search?.trim()) {
      const accounts = extractApiList(await financeApi.getAccounts())
      const matched = filterByKeyword(accounts, search, ['accountCode', 'accountName'])
      return toPagedResponse(status && status !== 'all' ? matched.filter(item => item.accountType === status) : matched)
    }
    if (status && status !== 'all') query.accountType = status
    return financeApi.getAccounts(query)
  }

  // 处理项目点击
  const handleItemClick = (account) => {
    router.push(`/finance/gl/accounts/${account.id}`)
  }

</script>
