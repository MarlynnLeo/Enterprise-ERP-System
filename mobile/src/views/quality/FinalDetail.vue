<!--
/**
 * FinalDetail.vue
 * @description 成品检验详情页面
 * @date 2026-04-14
 * @version 1.0.0
 */
-->
<template>
  <div class="detail-page">
    <NavBar title="成品检验详情" left-arrow @click-left="$router.go(-1)" />

    <div class="content-container" v-if="inspection">
      <!-- 状态卡片 -->
      <div class="status-card">
        <div class="status-badge" :class="getStatusClass(inspection.status)">
          {{ getStatusLabel(inspection.status) }}
        </div>
        <div class="inspection-no">
          {{ inspection.inspectionNo }}
        </div>
      </div>

      <!-- 基本信息 -->
      <CellGroup inset title="基本信息">
        <!-- 适配 FQC 特有字段 -->
        <Cell title="关联单号" :value="inspection.referenceNo || '--'" />
        <Cell title="产品名称" :value="inspection.itemName || inspection.productName || '--'" />
        <Cell title="检验标准" :value="inspectionBasisLabel(inspection)" />
        <Cell title="检验日期" :value="formatDate(inspection.actualDate || inspection.createdAt)" />
      </CellGroup>

      <!-- 数量信息 -->
      <CellGroup inset title="数量信息">
        <Cell title="入仓总数" :value="`${inspection.quantity || 0} ${inspection.unit || '件'}`" />
        <Cell
          :title="inspection.isFullInspection ? '全检数量' : '抽检数量'"
          :value="`${inspectionSampleCount(inspection)}`"
        />
      </CellGroup>

      <SamplingConfig
        :inspection="inspection"
        :editable="!submitting && !loading && inspection.status === 'in_progress'"
        @update:inspection="updateSampling"
      />
      <InspectionItems
        v-model="inspectItems"
        :editable="!submitting && !loading && inspection.status === 'in_progress'"
      />
      <!-- 检验结果 -->
      <CellGroup v-if="inspection.status !== 'pending'" inset title="成品检验结论记录入口">
        <Field
          v-model="inspectForm.qualifiedQuantity"
          type="digit"
          label="合格数量"
          placeholder="请输入有效合格数"
          :readonly="submitting || loading || inspection.status !== 'in_progress'"
        />
        <Field
          v-model="inspectForm.unqualifiedQuantity"
          type="digit"
          label="不合格数量"
          placeholder="请输入不合格数"
          :readonly="submitting || loading || inspection.status !== 'in_progress'"
        />
        <Field
          v-model="inspectForm.result"
          is-link
          readonly
          label="综合判定"
          placeholder="请选择"
          @click="
            showResultPicker =
              isPageActive() && !submitting && !loading && inspection.status === 'in_progress'
          "
        />
        <Popup v-model:show="showResultPicker" round position="bottom">
          <Picker
            :columns="resultOptions"
            @cancel="showResultPicker = false"
            @confirm="onResultConfirm"
          />
        </Popup>
        <Cell title="良品率" :value="`${calculatePassRate()}%`" />
      </CellGroup>

      <!-- 备注 -->
      <CellGroup inset title="备注与附件说明">
        <Field
          v-model="inspectForm.note"
          type="textarea"
          rows="2"
          autosize
          label="质检说明"
          placeholder="请输入包装、外观等出厂补充说明"
          :readonly="
            submitting ||
            loading ||
            (inspection.status !== 'in_progress' && inspection.status !== 'pending')
          "
        />
      </CellGroup>

      <div
        v-if="['partial', 'failed'].includes(inspection.status)"
        class="followup-section"
        v-permission="'quality:nonconforming:view'"
      >
        <Button
          block
          @click="
            router.push({ path: '/quality/nonconformance', query: { inspectionId: inspection.id } })
          "
          >查看不合格品处置</Button
        >
      </div>
      <!-- 操作按钮 -->
      <div
        class="action-section"
        v-if="inspection.status === 'pending'"
        v-permission="'quality:final:update'"
      >
        <Button
          round
          block
          type="primary"
          :loading="submitting"
          :disabled="submitting || loading"
          @click="handleStart"
        >
          开始检测(FQC)
        </Button>
      </div>
      <div
        class="action-section"
        v-else-if="inspection.status === 'in_progress'"
        v-permission="'quality:final:update'"
      >
        <Button
          round
          block
          type="success"
          :loading="submitting"
          :disabled="submitting || loading"
          @click="handleComplete"
        >
          提交入库评估并归档
        </Button>
      </div>
    </div>

    <!-- 加载状态 -->
    <div v-else-if="loading" class="loading-container">
      <Loading size="36" vertical>加载中...</Loading>
    </div>

    <div v-else class="error-container">
      <Empty :description="errorMessage || '成品检验记录不存在或已被删除'" />
      <div class="error-actions">
        <Button type="primary" size="small" :loading="loading" @click="loadDetail">重试</Button>
        <Button type="default" size="small" @click="goBack">返回列表</Button>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { ref, reactive, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import {
    NavBar,
    CellGroup,
    Cell,
    Field,
    Button,
    Loading,
    Empty,
    Popup,
    Picker,
    showToast
  } from 'vant'
  import { qualityApi } from '@/api'
  import SamplingConfig from '@/components/quality/SamplingConfig.vue'
  import InspectionItems from '@/components/quality/InspectionItems.vue'
  import { inspectionBasisLabel, inspectionSampleCount } from '@/utils/qualityForm'
  import { useQualityInspectionDetailActions } from '@/composables/useQualityInspectionDetailActions'

  const router = useRouter()
  const inspectItems = ref([])

  const showResultPicker = ref(false)
  const resultOptions = [
    { text: '合格 (Passed)', value: 'passed' },
    { text: '不合格 (Failed)', value: 'failed' },
    { text: '部分合格 (Partial)', value: 'partial' }
  ]

  const inspectForm = reactive({
    qualifiedQuantity: 0,
    unqualifiedQuantity: 0,
    result: '合格 (Passed)',
    resultValue: 'passed',
    note: ''
  })

  watch(
    () => [inspectForm.qualifiedQuantity, inspectForm.unqualifiedQuantity],
    ([good, bad]) => {
      const value = Number(bad) > 0 ? (Number(good) > 0 ? 'partial' : 'failed') : 'passed'
      const option = resultOptions.find((item) => item.value === value)
      inspectForm.result = option.text
      inspectForm.resultValue = value
    }
  )

  const getStatusLabel = (status) => {
    const map = {
      pending: '待检验',
      in_progress: '检验中',
      completed: '已完成',
      passed: '已合格',
      failed: '不合格',
      partial: '部分合格'
    }
    return map[status] || status
  }

  const getStatusClass = (status) => {
    const map = {
      pending: 'pending',
      in_progress: 'in-progress',
      completed: 'completed',
      passed: 'received',
      failed: 'failed'
    }
    return map[status] || 'default'
  }

  const formatDate = (dateStr) => {
    if (!dateStr) return '--'
    return new Date(dateStr).toLocaleDateString('zh-CN')
  }

  const onResultConfirm = ({ selectedOptions }) => {
    if (!isPageActive() || submitting.value || loading.value || !selectedOptions?.[0]) return
    if (selectedOptions[0].value !== inspectForm.resultValue) {
      showToast('综合判定按合格与不合格数量确定，请先核实数量')
      showResultPicker.value = false
      return
    }
    inspectForm.result = selectedOptions[0].text
    inspectForm.resultValue = selectedOptions[0].value
    showResultPicker.value = false
  }

  const calculatePassRate = () => {
    const q = Number(inspectForm.qualifiedQuantity) || 0
    const uq = Number(inspectForm.unqualifiedQuantity) || 0
    const total = q + uq
    if (total === 0) return 0
    return Math.round((q / total) * 100)
  }

  const {
    inspection,
    loading,
    errorMessage,
    submitting,
    loadDetail,
    handleStart,
    handleComplete,
    updateSampling,
    isPageActive
  } = useQualityInspectionDetailActions({
    inspectionType: 'final',
    fetchInspection: (id) => qualityApi.getFinalInspection(id),
    inspectForm,
    inspectItems,
    confirmationMessage: '确定执行成品出厂品质归档吗？',
    completionMessage: '成品检验已记录',
    completionError: '提交失败',
    onLoaded: (data) => {
      const option = resultOptions.find(
        (item) => item.value === (data.status || data.result || 'passed')
      )
      if (option) {
        inspectForm.result = option.text
        inspectForm.resultValue = option.value
      }
    },
    onLeave: () => {
      showResultPicker.value = false
    }
  })

  const goBack = () => router.back()
</script>

<style lang="scss" scoped>
  .detail-page {
    min-height: 100%;
    background-color: var(--van-background-2);
    padding-bottom: var(--app-bottom-space);
  }
  .content-container {
    padding: 12px 0;
  }
  .status-card {
    background: var(--van-background);
    margin: 0 16px 12px;
    padding: 20px;
    border-radius: 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    box-shadow: none;
  }
  .status-badge {
    padding: 4px 12px;
    border-radius: 4px;
    font-size: 0.875rem;
    font-weight: 500;
    margin-bottom: 8px;
    &.pending {
      background: color-mix(in srgb, var(--color-warning) 15%, transparent);
      color: var(--color-warning-text);
    }
    &.in-progress {
      background: color-mix(in srgb, var(--color-primary) 15%, transparent);
      color: var(--color-primary-text);
    }
    &.completed,
    &.received {
      background: color-mix(in srgb, var(--color-success) 15%, transparent);
      color: var(--color-success-text);
    }
    &.failed {
      background: rgba(239, 68, 68, 0.15);
      color: var(--color-error-text);
    }
  }

  .inspection-no {
    font-size: 1.125rem;
    font-weight: bold;
    color: var(--van-text-color);
  }
  .action-section {
    margin: 24px 16px;
  }
  .loading-container {
    display: flex;
    justify-content: center;
    align-items: center;
    height: 60vh;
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
</style>
