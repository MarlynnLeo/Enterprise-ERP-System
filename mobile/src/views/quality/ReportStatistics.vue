<template>
  <div class="page-container">
    <NavBar title="质量统计" left-arrow @click-left="$router.go(-1)" />
    <PullRefresh v-model="refreshing" @refresh="fetchAllData">
      <div class="page-body">
        <Loading v-if="loading" size="24px" vertical style="padding:40px 0">加载中...</Loading>
        <template v-else>
          <!-- 概览卡片 -->
          <div class="stat-cards">
            <div class="stat-card" v-for="item in overviewCards" :key="item.label">
              <div class="stat-value" :style="{ color: item.color }">{{ item.value }}</div>
              <div class="stat-label">{{ item.label }}</div>
            </div>
          </div>

          <!-- 处置方式分布 -->
          <CellGroup inset title="处置方式分布">
            <Cell v-for="row in dispositionList" :key="row.label" :title="row.label">
              <template #value>
                <div class="bar-row">
                  <div class="bar-fill" :style="{ width: row.percent + '%', background: row.color }"></div>
                  <span class="bar-num">{{ row.count }}</span>
                </div>
              </template>
            </Cell>
            <Cell v-if="dispositionList.length === 0" title="暂无数据" />
          </CellGroup>

          <!-- 成本分析 -->
          <CellGroup inset title="质量成本分析">
            <Cell title="返工成本" :label="`${costData.reworkCount || 0} 次返工`" :value="formatCostCell(costData.reworkCost)" value-class="cost-blue" />
            <Cell title="报废成本" :label="`${costData.scrapCount || 0} 次报废`" :value="formatCostCell(costData.scrapCost)" value-class="cost-red" />
            <Cell title="总质量成本" :value="formatCostCell(costData.totalCost)" value-class="cost-bold" />
          </CellGroup>

          <!-- 供应商质量排名 -->
          <CellGroup inset title="供应商质量排名">
            <Cell
              v-for="(s, i) in supplierList"
              :key="i"
              :title="`${i+1}. ${s.supplierName || '--'}`"
              :value="`不合格 ${s.ncpCount || 0} 件`"
              :label="s.passRate != null ? `合格率 ${s.passRate}%` : (s.totalDefectQuantity != null ? `缺陷数量 ${s.totalDefectQuantity}` : '')"
            />
            <Cell v-if="supplierList.length === 0" title="暂无数据" />
          </CellGroup>

          <!-- 物料缺陷排名 -->
          <CellGroup inset title="物料缺陷排名 TOP10">
            <Cell v-for="(m, i) in materialList" :key="i" :title="`${i+1}. ${m.materialName || '--'}`" :value="`${m.ncpCount || 0} 件`" :label="m.materialCode || ''" />
            <Cell v-if="materialList.length === 0" title="暂无数据" />
          </CellGroup>
        </template>
      </div>
    </PullRefresh>
  </div>
</template>

<script setup>
  import { ref, computed, onMounted } from 'vue'
  import { NavBar, CellGroup, Cell, Loading, PullRefresh } from 'vant'
  import { qualityApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { extractApiData } from '@/utils/apiHelper'
  import {
    canViewInventoryValues,
    canViewPurchaseCosts,
    formatMaskedPrice
  } from '@/utils/priceVisibility'

  const tryGetAuthStore = () => {
    try {
      return useAuthStore()
    } catch {
      return null
    }
  }

  const authStore = tryGetAuthStore()
  const canViewCost = computed(
    () => canViewPurchaseCosts(authStore) || canViewInventoryValues(authStore)
  )

  const loading = ref(true)
  const refreshing = ref(false)
  const overviewCards = ref([])
  const dispositionList = ref([])
  const costData = ref({})
  const supplierList = ref([])
  const materialList = ref([])

  const dispositionLabels = { return: '退货', rework: '返工', scrap: '报废', use_as_is: '让步接收', pending: '待处理', replacement: '换货' }
  const dispositionColors = {
    return: 'var(--color-error)',
    rework: 'var(--color-warning)',
    scrap: 'var(--text-tertiary)',
    use_as_is: 'var(--color-success)',
    pending: 'var(--color-primary)',
    replacement: 'var(--color-info)'
  }

  const formatCostCell = (v) => formatMaskedPrice(v ?? 0, canViewCost.value)

  const fetchAllData = async () => {
    try {
      const [ovRes, dispRes, costRes, supRes, matRes] = await Promise.allSettled([
        qualityApi.getStatisticsOverview(),
        qualityApi.getDispositionStatistics(),
        qualityApi.getCostAnalysis(),
        qualityApi.getSupplierQualityAnalysis(),
        qualityApi.getMaterialDefectAnalysis()
      ])

      // 概览（纯 camelCase，语义色走主题对比度安全 Token）
      const ov = ovRes.status === 'fulfilled' ? extractApiData(ovRes.value, {}) : {}
      overviewCards.value = [
        { label: '不合格品总数', value: ov.totalNcp ?? 0, color: 'var(--color-primary-text)' },
        { label: '待处理', value: ov.pendingCount ?? 0, color: 'var(--color-warning-text)' },
        { label: '退货', value: ov.returnCount ?? 0, color: 'var(--color-error-text)' },
        { label: '返工', value: ov.reworkCount ?? 0, color: 'var(--color-warning-text)' },
        { label: '报废', value: ov.scrapCount ?? 0, color: 'var(--text-secondary)' },
        { label: '让步接收', value: ov.useAsIsCount ?? 0, color: 'var(--color-success-text)' }
      ]

      // 处置分布
      const dispArr = dispRes.status === 'fulfilled' ? (extractApiData(dispRes.value)) : []
      const arr = Array.isArray(dispArr) ? dispArr : []
      const maxCount = Math.max(...arr.map(d => d.count || 0), 1)
      dispositionList.value = arr.map(d => ({
        label: dispositionLabels[d.disposition] || d.disposition,
        count: d.count || 0,
        percent: Math.round(((d.count || 0) / maxCount) * 100),
        color: dispositionColors[d.disposition] || 'var(--color-primary)'
      }))

      // 成本
      costData.value = costRes.status === 'fulfilled' ? extractApiData(costRes.value) : {}

      // 供应商
      const supData = supRes.status === 'fulfilled' ? extractApiData(supRes.value) : []
      supplierList.value = (Array.isArray(supData) ? supData : []).slice(0, 10)

      // 物料
      const matData = matRes.status === 'fulfilled' ? extractApiData(matRes.value) : []
      materialList.value = (Array.isArray(matData) ? matData : []).slice(0, 10)
    } catch { /* 静默 */ } finally {
      loading.value = false
      refreshing.value = false
    }
  }

  onMounted(fetchAllData)
</script>

<style lang="scss" scoped>
  .page-container { min-height: 100%; background: var(--bg-primary); }
  .page-body { padding: 8px 12px var(--app-bottom-space); }
  .stat-cards {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 0;
    margin-bottom: 12px;
    background: var(--bg-secondary);
    border: 1px solid var(--surface-border, var(--border-subtle));
    border-radius: var(--radius-md);
    overflow: hidden;
  }
  .stat-card {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    background: var(--bg-secondary);
    border-right: 1px solid var(--surface-border, var(--border-subtle));
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
    padding: 10px 8px;
    text-align: center;
  }
  .stat-card:nth-child(3n) { border-right: 0; }
  .stat-card:nth-last-child(-n + 3) { border-bottom: 0; }
  .stat-value {
    font-family: var(--font-mono);
    font-variant-numeric: tabular-nums;
    font-size: 1.125rem;
    font-weight: 600;
    line-height: 1.3;
  }
  .stat-label { font-size: 0.6875rem; color: var(--text-secondary); margin-top: 2px; }

  .bar-row { display: flex; align-items: center; gap: 6px; min-width: 120px; }
  .bar-fill { height: 14px; border-radius: 7px; min-width: 4px; transition: width 0.3s; }
  .bar-num { font-size: 0.75rem; font-weight: 600; font-family: var(--font-mono); color: var(--text-primary); }

  :deep(.cost-blue) { color: var(--color-primary-text) !important; font-weight: 600; }
  :deep(.cost-red) { color: var(--color-error-text) !important; font-weight: 600; }
  :deep(.cost-orange) { color: var(--color-warning-text) !important; font-weight: 600; }
  :deep(.cost-bold) { color: var(--text-primary) !important; font-weight: 700; font-size: 1rem; }
</style>
