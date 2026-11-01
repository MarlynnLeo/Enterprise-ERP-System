<!--
/**
 * BOMDetail.vue - BOM物料清单详情
 * @description 展示BOM基础信息及物料清单明细
 * @date 2026-04-20
 * @version 1.0.0
 */
-->
<template>
  <div class="bom-detail-page">
    <NavBar title="BOM详情" left-arrow @click-left="goBack" />

    <div v-if="loading" class="state-container">
      <Loading size="28px" vertical color="var(--color-primary)">加载BOM详情中...</Loading>
    </div>

    <div v-else-if="bom" class="content-body">
      <!-- 头部概览卡片 -->
      <div class="hero-card">
        <div class="hero-icon">
          <SvgIcon name="cog" size="1.75rem" />
        </div>
        <div class="hero-main">
          <div class="hero-title">{{ bom.productName || bom.product_name || '未命名产品' }}</div>
          <div class="hero-sub">产品编码：{{ bom.productCode || bom.product_code || '—' }}</div>
        </div>
        <div class="hero-tags">
          <Tag :type="isApproved ? 'success' : 'default'" round size="medium">
            {{ isApproved ? '已审核' : '草稿' }}
          </Tag>
          <Tag v-if="bom.version" type="primary" plain round size="medium">
            版本 {{ bom.version }}
          </Tag>
        </div>
      </div>

      <!-- 基本信息 -->
      <div class="detail-card info-card">
        <div class="card-header">
          <span class="card-title">基本信息</span>
        </div>
        <div class="info-grid">
          <div class="info-item">
            <span class="info-label">产品名称</span>
            <span class="info-value">{{ bom.productName || bom.product_name || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">产品编码</span>
            <span class="info-value mono">{{ bom.productCode || bom.product_code || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">规格型号</span>
            <span class="info-value">{{ bom.productSpecs || bom.product_specs || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">BOM版本</span>
            <span class="info-value">{{ bom.version || '—' }}</span>
          </div>
          <div class="info-item">
            <span class="info-label">组件总数</span>
            <span class="info-value highlight">{{ totalComponents }} 项物料</span>
          </div>
          <div class="info-item">
            <span class="info-label">创建人</span>
            <span class="info-value">{{ bom.createdBy || bom.created_by || '—' }}</span>
          </div>
          <div class="info-item full-width" v-if="bom.createdAt">
            <span class="info-label">创建时间</span>
            <span class="info-value">{{ formatTime(bom.createdAt) }}</span>
          </div>
          <div class="info-item full-width" v-if="bom.remark">
            <span class="info-label">备注说明</span>
            <span class="info-value">{{ bom.remark }}</span>
          </div>
        </div>
      </div>

      <!-- BOM物料清单 -->
      <div class="section-container">
        <div class="section-header">
          <div class="section-title-wrap">
            <span class="section-title">物料清单</span>
            <span class="section-badge">{{ totalComponents }} 项</span>
          </div>
        </div>

        <!-- 组件搜索过滤 -->
        <div v-if="totalComponents > 0" class="search-box">
          <Search
            v-model="searchKeyword"
            placeholder="搜索物料名称、编码或规格"
            :clearable="true"
            shape="round"
          />
        </div>

        <!-- 物料卡片列表 -->
        <div v-if="filteredDetails.length > 0" class="components-list">
          <div
            v-for="(item, index) in filteredDetails"
            :key="item.id || index"
            class="component-card"
          >
            <div class="comp-header">
              <div class="comp-title-area">
                <span class="comp-index">{{ index + 1 }}</span>
                <span class="comp-name">{{ item.materialName || item.material_name || '未命名物料' }}</span>
              </div>
              <div class="comp-badges">
                <Tag v-if="isCritical(item)" type="danger" size="small">关键件</Tag>
                <Tag v-if="item.level && item.level > 1" type="primary" plain size="small">
                  L{{ item.level }}
                </Tag>
              </div>
            </div>

            <div class="comp-code">编码: {{ item.materialCode || item.material_code || '—' }}</div>

            <div class="comp-body">
              <div class="comp-row">
                <span class="comp-label">规格型号:</span>
                <span class="comp-value">{{ item.materialSpecs || item.specs || '—' }}</span>
              </div>
              <div class="comp-row highlight-row">
                <span class="comp-label">标准用量:</span>
                <span class="comp-value usage">
                  {{ formatQuantity(item.quantity) }} {{ item.unitName || item.unit || '件' }}
                  <span v-if="item.baseQuantity && item.baseQuantity != 1" class="comp-base">
                    (基数: {{ item.baseQuantity }})
                  </span>
                </span>
              </div>
              <div class="comp-row" v-if="item.position">
                <span class="comp-label">位号:</span>
                <span class="comp-value">{{ item.position }}</span>
              </div>
              <div class="comp-row" v-if="item.remark">
                <span class="comp-label">备注:</span>
                <span class="comp-value text-muted">{{ item.remark }}</span>
              </div>
            </div>
          </div>
        </div>

        <!-- 清单搜索为空 -->
        <div v-else-if="totalComponents > 0" class="empty-state">
          <Empty description="未找到匹配的物料" image-size="64" />
        </div>

        <!-- BOM无明细 -->
        <div v-else class="empty-state">
          <Empty description="该BOM暂无物料清单明细" image-size="64" />
        </div>
      </div>
    </div>

    <div v-else class="state-container">
      <Empty description="BOM不存在或已被删除" />
    </div>
  </div>
</template>

<script setup>
  import { ref, computed, onMounted } from 'vue'
  import { useRoute, useRouter } from 'vue-router'
  import { NavBar, Loading, Empty, Tag, Search, showToast } from 'vant'
  import SvgIcon from '@/components/icons/index.vue'
  import { baseDataApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'
  import dayjs from 'dayjs'

  const route = useRoute()
  const router = useRouter()

  const loading = ref(true)
  const bom = ref(null)
  const searchKeyword = ref('')

  const isApproved = computed(() => {
    if (!bom.value) return false
    return bom.value.approved === 1 || bom.value.approved === true || Boolean(bom.value.approvedBy || bom.value.approved_by)
  })

  const detailsList = computed(() => {
    return Array.isArray(bom.value?.details) ? bom.value.details : []
  })

  const totalComponents = computed(() => detailsList.value.length)

  const filteredDetails = computed(() => {
    const list = detailsList.value
    const kw = searchKeyword.value.trim().toLowerCase()
    if (!kw) return list
    return list.filter((item) => {
      const name = String(item.materialName || item.material_name || '').toLowerCase()
      const code = String(item.materialCode || item.material_code || '').toLowerCase()
      const specs = String(item.materialSpecs || item.specs || '').toLowerCase()
      return name.includes(kw) || code.includes(kw) || specs.includes(kw)
    })
  })

  const isCritical = (item) => {
    return item.isCritical === 1 || item.isCritical === true || item.is_critical === 1 || item.is_critical === true
  }

  const formatQuantity = (val) => {
    if (val === undefined || val === null || val === '') return '0'
    const num = Number(val)
    return isNaN(num) ? val : num
  }

  const formatTime = (time) => {
    if (!time) return '—'
    return dayjs(time).format('YYYY-MM-DD HH:mm')
  }

  const goBack = () => router.back()

  const fetchDetail = async () => {
    const id = route.params.id
    if (!id) return
    loading.value = true
    try {
      const response = await baseDataApi.getBom(id)
      bom.value = extractApiData(response, null)
    } catch (error) {
      console.error('获取BOM详情失败:', error)
      showToast('获取BOM详情失败')
    } finally {
      loading.value = false
    }
  }

  onMounted(fetchDetail)
</script>

<style lang="scss" scoped>
  .bom-detail-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: 24px;
    display: flex;
    flex-direction: column;
  }

  .state-container {
    padding: 60px 0;
    display: flex;
    justify-content: center;
    align-items: center;
  }

  .content-body {
    padding: 12px;
  }

  // ========== 头部卡片 ==========
  .hero-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 16px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    display: flex;
    align-items: center;
    gap: 12px;
    margin-bottom: 12px;
  }

  .hero-icon {
    width: 44px;
    height: 44px;
    border-radius: 12px;
    background: var(--ds-blue-bg, rgba(59, 130, 246, 0.12));
    color: var(--ds-blue-text, #3b82f6);
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
  }

  .hero-main {
    flex: 1;
    min-width: 0;
  }

  .hero-title {
    font-size: 1.0625rem;
    font-weight: 700;
    color: var(--text-primary);
    line-height: 1.4;
    word-break: break-all;
  }

  .hero-sub {
    font-size: 0.8125rem;
    color: var(--text-secondary);
    margin-top: 4px;
    word-break: break-all;
  }

  .hero-tags {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 6px;
    flex-shrink: 0;
  }

  // ========== 基本信息卡片 ==========
  .detail-card {
    background: var(--bg-secondary);
    border-radius: 12px;
    padding: 14px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    margin-bottom: 16px;
  }

  .card-header {
    padding-bottom: 8px;
    margin-bottom: 10px;
    border-bottom: 1px solid var(--surface-border, var(--border-subtle));
  }

  .card-title {
    font-size: 0.875rem;
    font-weight: 700;
    color: var(--text-primary);
  }

  .info-grid {
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    gap: 10px 12px;
  }

  .info-item {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;

    &.full-width {
      grid-column: 1 / -1;
    }
  }

  .info-label {
    font-size: 0.75rem;
    color: var(--text-tertiary);
  }

  .info-value {
    font-size: 0.875rem;
    font-weight: 500;
    color: var(--text-primary);
    word-break: break-all;

    &.mono {
      font-family: var(--font-mono, monospace);
    }

    &.highlight {
      color: var(--color-primary, #3b82f6);
      font-weight: 700;
    }
  }

  // ========== BOM物料清单区 ==========
  .section-container {
    margin-top: 4px;
  }

  .section-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;
  }

  .section-title-wrap {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .section-title {
    font-size: 0.9375rem;
    font-weight: 700;
    color: var(--text-primary);
  }

  .section-badge {
    font-size: 0.75rem;
    padding: 2px 8px;
    border-radius: 10px;
    background: var(--ds-blue-bg, rgba(59, 130, 246, 0.12));
    color: var(--ds-blue-text, #3b82f6);
    font-weight: 600;
  }

  .search-box {
    margin-bottom: 10px;

    :deep(.van-search) {
      padding: 0;
      background: transparent;
    }

    :deep(.van-search__content) {
      background: var(--bg-secondary);
      border: 1px solid var(--surface-border, var(--border-subtle));
      border-radius: 8px;
    }
  }

  .components-list {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .component-card {
    background: var(--bg-secondary);
    border-radius: 10px;
    padding: 12px;
    border: 1px solid var(--surface-border, var(--border-subtle));
    transition: transform var(--transition-base, 0.2s);
  }

  .comp-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    margin-bottom: 4px;
  }

  .comp-title-area {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
  }

  .comp-index {
    width: 20px;
    height: 20px;
    line-height: 20px;
    text-align: center;
    background: var(--surface-border, #e5e7eb);
    color: var(--text-secondary);
    font-size: 0.6875rem;
    font-weight: 700;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .comp-name {
    font-size: 0.9375rem;
    font-weight: 600;
    color: var(--text-primary);
    word-break: break-all;
  }

  .comp-badges {
    display: flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }

  .comp-code {
    font-size: 0.75rem;
    color: var(--text-tertiary);
    font-family: var(--font-mono, monospace);
    margin-bottom: 8px;
    padding-bottom: 6px;
    border-bottom: 1px dashed var(--surface-border, var(--border-subtle));
  }

  .comp-body {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .comp-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    font-size: 0.8125rem;

    &.highlight-row {
      background: var(--bg-primary);
      padding: 6px 8px;
      border-radius: 6px;
    }
  }

  .comp-label {
    color: var(--text-secondary);
    flex-shrink: 0;
  }

  .comp-value {
    color: var(--text-primary);
    text-align: right;
    word-break: break-all;

    &.usage {
      color: var(--color-primary, #3b82f6);
      font-weight: 700;
      font-size: 0.875rem;
    }

    &.text-muted {
      color: var(--text-tertiary);
      font-size: 0.75rem;
    }
  }

  .comp-base {
    font-size: 0.6875rem;
    font-weight: normal;
    color: var(--text-tertiary);
    margin-left: 4px;
  }

  .empty-state {
    padding: 30px 0;
    background: var(--bg-secondary);
    border-radius: 10px;
    border: 1px solid var(--surface-border, var(--border-subtle));
  }
</style>
