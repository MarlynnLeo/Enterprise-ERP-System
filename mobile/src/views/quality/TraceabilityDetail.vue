<!--
/**
 * TraceabilityDetail.vue
 * @description 批次追溯详情页面 — 展示完整追溯链路
 * @date 2026-04-15
 * @version 1.0.0
 */
-->
<template>
  <div class="trace-detail-page">
    <NavBar title="追溯详情" left-arrow @click-left="$router.go(-1)" />

    <div class="content-wrapper">
      <!-- 加载状态 -->
      <div v-if="loading" class="loading-state">
        <Loading type="spinner" size="28" color="var(--color-accent)">正在追溯中...</Loading>
      </div>

      <template v-else-if="traceData">
        <!-- 批次摘要卡片 -->
        <div class="summary-card">
          <div class="summary-header">
            <div
              class="summary-icon"
              :class="resolvedBatchType === 'product' ? 'icon-product' : 'icon-material'"
            >
              <SvgIcon :name="resolvedBatchType === 'product' ? 'archive' : 'cube'" size="24px" />
            </div>
            <div class="summary-info">
              <div class="summary-title">{{ summaryInfo.materialCode || materialCode }}</div>
              <div class="summary-subtitle">{{ summaryInfo.batchNumber || batchNumber }}</div>
            </div>
            <div
              class="summary-badge"
              :class="resolvedBatchType === 'product' ? 'badge-product' : 'badge-material'"
            >
              {{ resolvedBatchType === 'product' ? '成品' : '原料' }}
            </div>
          </div>

          <!-- 基础信息网格 -->
          <div
            v-if="
              summaryInfo.materialName ||
              summaryInfo.specification ||
              currentStockQty !== undefined ||
              summaryInfo.supplierName
            "
            class="info-grid"
          >
            <div class="info-item" v-if="summaryInfo.materialName">
              <span class="info-label">物料名称</span>
              <span class="info-value">{{ summaryInfo.materialName }}</span>
            </div>
            <div class="info-item" v-if="summaryInfo.specification">
              <span class="info-label">规格</span>
              <span class="info-value">{{ summaryInfo.specification }}</span>
            </div>
            <div class="info-item" v-if="currentStockQty !== undefined && currentStockQty !== null">
              <span class="info-label">当前库存</span>
              <span class="info-value highlight"
                >{{ currentStockQty }} {{ summaryInfo.unit || '' }}</span
              >
            </div>
            <div class="info-item" v-if="summaryInfo.supplierName">
              <span class="info-label">供应商</span>
              <span class="info-value">{{ summaryInfo.supplierName }}</span>
            </div>
          </div>
        </div>

        <!-- BOM 组件（成品追溯时显示） -->
        <div
          v-if="bomComponents.length > 0"
          class="section-card"
        >
          <div class="section-title">
            <span class="section-icon"><SvgIcon name="list_alt" size="18px" /></span>
            <span>原料组成</span>
            <span class="section-count">{{ bomComponents.length }}</span>
          </div>
          <div class="bom-list">
            <div v-for="(comp, idx) in bomComponents" :key="idx" class="bom-item">
              <div class="bom-main">
                <span class="bom-name">{{ comp.rawMaterialName || comp.rawMaterialCode }}</span>
                <span class="bom-qty">{{ comp.consumedQuantity }} {{ comp.unit || '' }}</span>
              </div>
              <div class="bom-meta">
                <span v-if="comp.rawMaterialBatch" class="bom-batch"
                  >批次: {{ comp.rawMaterialBatch }}</span
                >
                <span v-if="comp.supplierName" class="bom-supplier">{{ comp.supplierName }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 追溯链路 -->
        <div v-if="traceSteps.length > 0" class="section-card">
          <div class="section-title">
            <span class="section-icon"><SvgIcon name="account_tree" size="18px" /></span>
            <span>追溯链路</span>
            <span class="section-count">{{ traceSteps.length }}</span>
          </div>
          <div class="timeline">
            <div v-for="(step, idx) in traceSteps" :key="idx" class="timeline-item">
              <div class="timeline-dot" :class="getStepTypeClass(step.stepType)"></div>
              <div class="timeline-content">
                <div class="step-header">
                  <span class="step-type-badge" :class="getStepTypeClass(step.stepType)">
                    {{ getStepTypeLabel(step.stepType) }}
                  </span>
                  <span class="step-time">{{ formatDateTime(step.createdAt) }}</span>
                </div>
                <div class="step-body">
                  <div class="step-ref" v-if="step.referenceNo">{{ step.referenceNo }}</div>
                  <div class="step-remark" v-if="step.remarks">{{ step.remarks }}</div>
                  <div class="step-qty" v-if="step.quantity">
                    数量: <strong>{{ step.quantity }}</strong>
                  </div>
                  <div class="step-product" v-if="step.productName">
                    产品: {{ step.productName }} ({{ step.productCode }})
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- 批次流水记录 -->
        <div
          v-if="batchTransactions.length > 0"
          class="section-card"
        >
          <div class="section-title">
            <span class="section-icon"><SvgIcon name="receipt_long" size="18px" /></span>
            <span>流水记录</span>
            <span class="section-count">{{ batchTransactions.length }}</span>
          </div>
          <div class="transaction-list">
            <div v-for="(tx, idx) in batchTransactions" :key="idx" class="tx-item">
              <div class="tx-row">
                <span class="tx-type" :class="tx.quantity > 0 ? 'tx-in' : 'tx-out'">
                  {{ tx.quantity > 0 ? '入库' : '出库' }}
                </span>
                <span class="tx-qty" :class="tx.quantity > 0 ? 'qty-positive' : 'qty-negative'">
                  {{ tx.quantity > 0 ? '+' : '' }}{{ tx.quantity }}
                </span>
              </div>
              <div class="tx-meta">
                <span v-if="tx.referenceNo">{{ tx.referenceNo }}</span>
                <span v-if="tx.locationName">{{ tx.locationName }}</span>
                <span>{{ formatDateTime(tx.createdAt) }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 空链路提示 -->
        <div
          v-if="
            !traceSteps.length &&
            !bomComponents.length &&
            !batchTransactions.length
          "
          class="empty-chain"
        >
          <Empty description="暂无追溯链路数据" />
        </div>
      </template>

      <!-- 错误状态 -->
      <div v-else-if="errorMsg" class="error-state">
        <Empty image="error" :description="errorMsg">
          <template #default>
            <Button plain type="primary" size="small" @click="loadTraceData">重试</Button>
          </template>
        </Empty>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { ref, computed, onMounted } from 'vue'
  import { useRoute } from 'vue-router'
  import { NavBar, Loading, Empty, Button } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { qualityApi } from '@/api'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const route = useRoute()

  const loading = ref(false)
  const traceData = ref(null)
  const errorMsg = ref('')

  // 从 query 中获取参数
  const materialCode = route.query.materialCode || ''
  const batchNumber = route.query.batchNumber || ''
  const batchType = route.query.type || 'material'
  const resolvedBatchType = computed(() => traceData.value?.type || batchType)
  const summaryInfo = computed(() => traceData.value?.batchInfo || traceData.value || {})
  const currentStockQty = computed(() => summaryInfo.value.currentQuantity ?? summaryInfo.value.currentStock)
  const bomComponents = computed(() => traceData.value?.bomComponents || [])
  const traceSteps = computed(() => traceData.value?.steps || [])
  const batchTransactions = computed(
    () => traceData.value?.transactionHistory || traceData.value?.batchTransactions || []
  )

  // 步骤类型标签
  const getStepTypeLabel = (type) => {
    const map = {
      PURCHASE_IN: '采购入库',
      PRODUCTION_IN: '生产入库',
      PRODUCTION_OUT: '生产领料',
      SALES_OUT: '销售出库',
      TRANSFER: '调拨',
      ADJUSTMENT: '调整',
      RETURN_IN: '退货入库'
    }
    return map[type] || type || '流转'
  }

  // 步骤类型样式
  const getStepTypeClass = (type) => {
    if (['PURCHASE_IN', 'PRODUCTION_IN', 'RETURN_IN'].includes(type)) return 'step-in'
    if (['SALES_OUT', 'PRODUCTION_OUT'].includes(type)) return 'step-out'
    return 'step-neutral'
  }

  // 格式化日期时间
  const formatDateTime = (dateStr) => {
    if (!dateStr) return ''
    const d = new Date(dateStr)
    return d.toLocaleDateString('zh-CN', {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    })
  }

  // 加载追溯数据
  const loadTraceData = async () => {
    if (!materialCode || !batchNumber) {
      errorMsg.value = '缺少物料编码或批次号'
      return
    }

    loading.value = true
    errorMsg.value = ''

    try {
      const response = await qualityApi.traceBatch(materialCode, batchNumber)
      const respData = response.data || response

      // 解析响应
      if (respData.success === false) {
        errorMsg.value = getApiErrorMessage(respData, '追溯失败')
        return
      }

      traceData.value = respData.data || respData
    } catch (error) {
      console.error('追溯查询失败:', error)
      errorMsg.value = getApiErrorMessage(error, '追溯查询失败，请重试')
    } finally {
      loading.value = false
    }
  }

  onMounted(() => {
    loadTraceData()
  })
</script>

<style lang="scss" scoped>
  .trace-detail-page {
    min-height: 100%;
    background-color: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }

  .content-wrapper {
    padding: 0 12px var(--app-bottom-space);
  }

  // 加载状态
  .loading-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 60vh;
  }

  // 错误状态
  .error-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 60vh;
  }

  // 摘要卡片
  .summary-card {
    min-height: 72px;
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px;
    margin-bottom: 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }

  .summary-header {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 14px;
  }

  .summary-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.5rem;

    &.icon-product {
      background: color-mix(in srgb, var(--color-primary) 12%, transparent);
    }

    &.icon-material {
      background: rgba(245, 158, 11, 0.12);
    }
  }

  .summary-info {
    flex: 1;
    min-width: 0;

    .summary-title {
      font-size: 1rem;
      font-weight: 700;
      color: var(--text-primary);
      word-break: break-all;
    }

    .summary-subtitle {
      font-size: 0.75rem;
      color: var(--text-secondary);
      margin-top: 2px;
      font-family: var(--font-ui);
      word-break: break-all;
    }
  }

  .summary-badge {
    flex-shrink: 0;
    padding: 3px 10px;
    border-radius: 20px;
    font-size: 0.6875rem;
    font-weight: 600;

    &.badge-product {
      background: color-mix(in srgb, var(--color-primary) 15%, transparent);
      color: #4ba8c0;
    }

    &.badge-material {
      background: rgba(245, 158, 11, 0.12);
      color: var(--color-warning-text);
    }
  }

  // 信息网格
  .info-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    background: var(--bg-primary);
    border-radius: 10px;
    padding: 12px;
  }

  .info-item {
    display: flex;
    flex-direction: column;
    gap: 2px;

    .info-label {
      font-size: 0.6875rem;
      color: var(--text-tertiary);
    }

    .info-value {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);

      &.highlight {
        color: var(--color-accent-text);
      }
    }
  }

  // 分区卡片
  .section-card {
    background: var(--bg-secondary);
    border-radius: 14px;
    padding: 14px 16px;
    margin-bottom: 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    box-shadow: none;
  }

  .section-title {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
    margin-bottom: 12px;

    .section-icon {
      font-size: 1.125rem;
    }

    .section-count {
      margin-left: auto;
      background: var(--color-accent-bg);
      color: var(--color-accent-text);
      font-size: 0.6875rem;
      font-weight: 600;
      padding: 1px 8px;
      border-radius: 10px;
    }
  }

  // BOM 列表
  .bom-list {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }

  .bom-item {
    padding: 10px 12px;
    background: var(--bg-primary);
    border-radius: 10px;

    .bom-main {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 4px;

      .bom-name {
        font-size: 0.875rem;
        font-weight: 600;
        color: var(--text-primary);
      }

      .bom-qty {
        font-size: 0.8125rem;
        font-weight: 600;
        color: var(--color-accent-text);
      }
    }

    .bom-meta {
      display: flex;
      gap: 12px;
      font-size: 0.6875rem;
      color: var(--text-tertiary);

      .bom-batch {
        font-family: var(--font-ui);
      }
    }
  }

  // 时间线
  .timeline {
    position: relative;
    padding-left: 20px;

    &::before {
      content: '';
      position: absolute;
      left: 6px;
      top: 8px;
      bottom: 8px;
      width: 2px;
      background: var(--surface-border, var(--border-subtle));
      border-radius: 1px;
    }
  }

  .timeline-item {
    position: relative;
    padding-bottom: 16px;

    &:last-child {
      padding-bottom: 0;
    }
  }

  .timeline-dot {
    position: absolute;
    left: -16px;
    top: 4px;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 2px solid var(--bg-secondary);
    z-index: 1;

    &.step-in {
      background: var(--color-success);
    }

    &.step-out {
      background: var(--color-error);
    }

    &.step-neutral {
      background: var(--color-info);
    }
  }

  .timeline-content {
    background: var(--bg-primary);
    border-radius: 10px;
    padding: 10px 12px;
  }

  .step-header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }

  .step-type-badge {
    padding: 2px 8px;
    border-radius: 6px;
    font-size: 0.6875rem;
    font-weight: 600;

    &.step-in {
      background: var(--color-success-bg);
      color: var(--color-success-text);
    }

    &.step-out {
      background: var(--color-error-bg);
      color: var(--color-error-text);
    }

    &.step-neutral {
      background: var(--color-info-bg);
      color: var(--color-info-text);
    }
  }

  .step-time {
    font-size: 0.6875rem;
    color: var(--text-tertiary);
  }

  .step-body {
    .step-ref {
      font-size: 0.8125rem;
      font-weight: 600;
      color: var(--text-primary);
      margin-bottom: 2px;
    }

    .step-remark,
    .step-qty,
    .step-product {
      font-size: 0.75rem;
      color: var(--text-secondary);
    }
  }

  // 流水记录
  .transaction-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .tx-item {
    padding: 8px 12px;
    background: var(--bg-primary);
    border-radius: 8px;

    .tx-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 4px;

      .tx-type {
        font-size: 0.75rem;
        font-weight: 600;
        padding: 1px 6px;
        border-radius: 4px;

        &.tx-in {
          background: var(--color-success-bg);
          color: var(--color-success-text);
        }

        &.tx-out {
          background: var(--color-error-bg);
          color: var(--color-error-text);
        }
      }

      .tx-qty {
        font-size: 0.875rem;
        font-weight: 700;
        font-family: var(--font-ui);

        &.qty-positive {
          color: var(--color-success-text);
        }
        &.qty-negative {
          color: var(--color-error-text);
        }
      }
    }

    .tx-meta {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      font-size: 0.6875rem;
      color: var(--text-tertiary);
    }
  }

  // 空链路
  .empty-chain {
    padding: 40px 0;
  }
</style>
