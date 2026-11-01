<!--
/**
 * SupplierDetail.vue - 供应商详情
 * @description 供应商详情页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="供应商详情" left-arrow @click-left="$router.go(-1)" />

    <div class="content-container" v-if="supplier">
      <div class="info-header">
        <div class="avatar-icon"><VanIcon name="shop-o" size="24px" /></div>
        <div class="supplier-name">{{ supplier.name || '--' }}</div>
        <div class="supplier-code">{{ supplier.code || '未设置供应商编码' }}</div>
      </div>

      <CellGroup inset title="基本信息">
        <Cell title="联系人" :value="supplier.contactPerson || '--'" />
        <Cell title="联系电话" :value="supplier.contactPhone || '--'" />
        <Cell title="邮箱" :value="supplier.email || '--'" />
        <Cell title="地址" :value="supplier.address || '--'" />
      </CellGroup>

      <CellGroup inset title="商务信息">
        <Cell title="结算周期" :value="supplier.paymentTermDays != null ? `${supplier.paymentTermDays} 天` : '--'" />
        <Cell
          title="合作状态"
          :value="isActiveStatus(supplier.status) ? '合作中' : '已停用'"
        />
      </CellGroup>

      <CellGroup inset title="其他信息" v-if="supplier.remark || supplier.remarks">
        <Cell :title="supplier.remark || supplier.remarks" />
      </CellGroup>

      <!-- 操作按钮 -->
      <div class="action-section">
        <VanButton
          v-if="supplier.contactPhone"
          round block type="primary" icon="phone-o"
          @click="handleCall"
          style="margin-bottom: 10px"
        >
          拨打电话
        </VanButton>
        <VanButton round block type="default" icon="edit" @click="handleEdit" v-permission="'basedata:suppliers:update'">
          编辑供应商
        </VanButton>
      </div>
    </div>

    <div v-else-if="loading" class="loading-container">
      <Loading size="36" vertical>加载中...</Loading>
    </div>

    <div v-else class="error-container">
      <Empty :description="errorMessage || '供应商不存在或已被删除'" />
      <div class="error-actions">
        <VanButton type="primary" size="small" :loading="loading" @click="loadDetail">重试</VanButton>
        <VanButton type="default" size="small" @click="goBack">返回列表</VanButton>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { useRoute, useRouter } from 'vue-router'
  import { NavBar, CellGroup, Cell, Button as VanButton, Icon as VanIcon, Loading, Empty } from 'vant'
  import { baseDataApi } from '@/api'
  import { useRecordDetail } from '@/composables/useRecordDetail'

  const route = useRoute()
  const router = useRouter()
  const { record: supplier, loading, errorMessage, load: loadDetail } = useRecordDetail(() => route.params.id, id => baseDataApi.getSupplier(id))
  const isActiveStatus = status => [1, '1', 'active'].includes(status)

  const goBack = () => router.back()

  // 拨打电话
  const handleCall = () => {
    const phone = supplier.value?.contactPhone
    if (phone) {
      window.location.href = `tel:${phone}`
    }
  }

  // 编辑供应商
  const handleEdit = () => {
    router.push(`/basedata/suppliers/${supplier.value.id}/edit`)
  }

</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background-color: var(--van-background-2);
  }
  .content-container {
    padding: 12px;
  }
  .info-header {
    background: var(--van-background);
    border-radius: 12px;
    padding: 24px;
    margin-bottom: 12px;
    text-align: center;
    border: 1px solid var(--van-border-color);
  }
  .avatar-icon {
    font-size: 3rem;
    margin-bottom: 8px;
  }
  .supplier-name {
    font-size: 1.25rem;
    font-weight: 700;
    color: var(--van-text-color);
    margin-bottom: 4px;
  }
  .supplier-code {
    font-size: 0.875rem;
    color: var(--van-text-color-2);
  }
  .loading-container {
    display: flex;
    justify-content: center;
    padding: 60px 0;
  }
  .error-container {
    padding: 48px 16px;
    text-align: center;
  }
  .error-actions {
    display: flex;
    justify-content: center;
    gap: 12px;
    margin-top: 16px;
  }
  .action-section {
    padding: 20px 16px;
  }
</style>
