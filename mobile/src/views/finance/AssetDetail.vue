<!--
/**
 * AssetDetail.vue - 固定资产详情
 * @description 展示固定资产的完整信息
 * @date 2026-04-15
 * @version 1.0.0
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="资产详情" left-arrow @click-left="$router.go(-1)" />

    <div class="detail-body" v-if="asset">
      <!-- 头部卡片 -->
      <div class="hero-card">
        <div class="hero-icon">
          <SvgIcon name="briefcase" size="1.5rem" />
        </div>
        <div class="hero-info">
          <div class="hero-title">{{ asset.assetName }}</div>
          <div class="hero-sub">{{ asset.assetCode || '—' }}</div>
        </div>
        <div class="hero-status" :class="statusClass">{{ statusText }}</div>
      </div>

      <!-- 价值卡片 -->
      <div class="amount-card">
        <div class="amount-row">
          <div class="amount-item">
            <span class="amount-label">资产原值</span>
            <span class="amount-value primary">{{ formatFinanceMoney(asset.originalValue) }}</span>
          </div>
          <div class="amount-item">
            <span class="amount-label">累计折旧</span>
            <span class="amount-value warning"
              >{{ formatFinanceMoney(asset.accumulatedDepreciation) }}</span
            >
          </div>
        </div>
        <div class="amount-row">
          <div class="amount-item">
            <span class="amount-label">净值</span>
            <span class="amount-value success">{{ formatFinanceMoney(asset.netValue) }}</span>
          </div>
          <div class="amount-item">
            <span class="amount-label">残值率</span>
            <span class="amount-value">{{ asset.salvageRate == null ? '—' : `${asset.salvageRate}%` }}</span>
          </div>
        </div>
      </div>

      <!-- 基本信息 -->
      <div class="info-section">
        <div class="section-title">基本信息</div>
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">资产编号</span>
            <span class="info-value mono">{{ asset.assetCode || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">资产类别</span>
            <span class="info-value">{{ asset.categoryName || asset.assetType || asset.category || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">使用部门</span>
            <span class="info-value">{{ asset.departmentName || asset.department || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">存放位置</span>
            <span class="info-value">{{ asset.location || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">购入日期</span>
            <span class="info-value">{{ formatDate(asset.purchaseDate) }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">使用年限</span>
            <span class="info-value">{{ asset.usefulLife ?? '—' }} 年</span>
          </div>
          <div class="info-item">
            <span class="info-label">折旧方法</span>
            <span class="info-value">{{ asset.depreciationMethod || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">状态</span>
            <span class="info-value" :class="statusClass">{{ statusText }}</span>
          </div>
          <div class="info-item full" v-if="asset.description || asset.notes">
            <span class="info-label">说明</span>
            <span class="info-value">{{ asset.description || asset.notes }}</span>
          </div>
        </div>
      </div>
    </div>

    <div class="loading-state" v-else-if="loading">
      <Loading size="24px" /><span>加载中...</span>
    </div>
    <Empty v-else :description="errorMessage || '记录不存在'"><Button plain type="primary" @click="loadDetail">重新加载</Button></Empty>
  </div>
</template>

<script setup>
  import { computed } from 'vue'
  import { useRoute } from 'vue-router'
  import { NavBar, Loading, Empty, Button } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { financeApi } from '@/api'
  import { useFinanceDetail } from './useFinanceDetail'
  import dayjs from 'dayjs'
  import { formatFinanceMoney } from '@/utils/financeCurrency'

  const route = useRoute()
  const { record: asset, loading, errorMessage, reload: loadDetail } = useFinanceDetail(route, id => financeApi.getAssetById(id), { scope: path => /^\/finance\/assets\/\d+$/.test(path) })

  const formatDate = (d) => (d ? dayjs(d).format('YYYY-MM-DD') : '—')
  const statusMap = {
    in_use: { text: '在用', cls: 'success' },
    在用: { text: '在用', cls: 'success' },
    idle: { text: '闲置', cls: 'warning' },
    闲置: { text: '闲置', cls: 'warning' },
    scrapped: { text: '报废', cls: 'danger' },
    报废: { text: '报废', cls: 'danger' },
    disposed: { text: '已处置', cls: 'danger' }, sold: { text: '已出售', cls: 'danger' },
    transferred: { text: '已转让', cls: 'danger' }, donated: { text: '已捐赠', cls: 'danger' }
  }
  const statusText = computed(
    () => statusMap[asset.value?.status]?.text || asset.value?.status || '—'
  )
  const statusClass = computed(() => statusMap[asset.value?.status]?.cls || 'default')

</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .detail-body {
    padding: 12px;
    display: flex;
    flex-direction: column;
    gap: 12px;
  }

  .hero-card {
    display: flex;
    align-items: center;
    gap: 12px;
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .hero-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(168, 85, 247, 0.1);
    color: var(--module-purple-text);
    flex-shrink: 0;
  }
  .hero-info {
    flex: 1;
  }
  .hero-title {
    font-size: 1.0625rem;
    font-weight: 700;
    color: var(--text-primary);
  }
  .hero-sub {
    font-size: 0.75rem;
    color: var(--text-tertiary);
    margin-top: 2px;
    font-family: var(--font-ui);
  }
  .hero-status {
    padding: 4px 12px;
    border-radius: 12px;
    font-size: 0.6875rem;
    font-weight: 700;
    flex-shrink: 0;
    &.success {
      background: rgba(16, 185, 129, 0.1);
      color: var(--color-success-text);
    }
    &.warning {
      background: rgba(245, 158, 11, 0.1);
      color: var(--color-warning-text);
    }
    &.danger {
      background: rgba(239, 68, 68, 0.1);
      color: var(--color-danger-text);
    }
    &.default {
      background: rgba(107, 114, 128, 0.1);
      color: var(--text-secondary);
    }
  }

  .amount-card {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .amount-row {
    display: flex;
    gap: 12px;
  }
  .amount-item {
    flex: 1;
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .amount-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .amount-value {
    font-size: 1rem;
    font-weight: 700;
    color: var(--text-primary);
    font-family: var(--font-ui);
    &.primary {
      color: var(--color-primary-text);
    }
    &.success {
      color: var(--color-success-text);
    }
    &.warning {
      color: var(--color-warning-text);
    }
    &.danger {
      color: var(--color-danger-text);
    }
  }

  .info-section {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
  .section-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;
  }
  .info-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 14px;
  }
  .info-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    &.full {
      grid-column: span 2;
    }
  }
  .info-label {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }
  .info-value {
    font-size: 0.8125rem;
    font-weight: 500;
    color: var(--text-primary);
    &.mono {
      font-family: var(--font-ui);
    }
  }

  .loading-state {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 12px;
    padding-top: 40vh;
    color: var(--text-tertiary);
  }
</style>
