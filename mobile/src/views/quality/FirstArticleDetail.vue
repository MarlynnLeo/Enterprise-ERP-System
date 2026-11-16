<template>
  <div class="detail-page">
    <NavBar title="首件检验详情" left-arrow @click-left="router.back()" />

    <div v-if="loading" class="loading-container">
      <Loading type="spinner" size="24px">加载中...</Loading>
    </div>

    <div v-else-if="loadError" class="error-container">
      <Empty :description="loadError" />
      <div class="error-actions">
        <VanButton type="primary" size="small" @click="loadDetail">重新加载</VanButton>
        <VanButton plain size="small" @click="router.back()">返回</VanButton>
      </div>
    </div>

    <div v-else-if="inspection" class="content-container">
      <div class="status-card">
        <div class="status-badge" :class="badgeClass">
          {{ getResultText(inspection.firstArticleResult) }}
        </div>
        <div class="inspection-no">{{ inspection.inspectionNo }}</div>
        <div class="production-flag">
          {{ inspection.productionCanContinue ? '允许继续生产' : '生产等待首检闭环' }}
        </div>
      </div>

      <CellGroup inset title="基本信息">
        <Cell title="产品名称" :value="inspection.productName || inspection.itemName || '—'" />
        <Cell title="产品编码" :value="inspection.productCode || '—'" />
        <Cell title="产品型号" :value="inspection.itemSpecs || inspection.productSpecs || '—'" />
        <Cell title="关联工单" :value="inspection.taskCode || inspection.referenceNo || '—'" />
        <Cell title="批次号" :value="inspection.batchNo || '—'" />
        <Cell
          title="首检数量"
          :value="`${inspection.firstArticleQty ?? inspection.quantity ?? 0} ${inspection.unit || '件'}`"
        />
        <Cell title="生产数量" :value="inspection.productionQuantity ?? '—'" />
        <Cell title="检验标准" :value="inspectionBasisLabel(inspection)" />
        <Cell title="抽样数量" :value="`${inspectionSampleCount(inspection)}`" />
        <Cell
          title="计划日期"
          :value="inspection.plannedDate ? dayjs(inspection.plannedDate).format('YYYY-MM-DD') : '—'"
        />
        <Cell title="检验员" :value="inspection.inspectorName || inspection.inspector || '—'" />
        <Cell v-if="!canEdit && inspection.note" title="备注/放行依据" :value="inspection.note" />
      </CellGroup>

      <SamplingConfig
        :inspection="inspection"
        :editable="canEdit && !submitting"
        @update:inspection="inspection = $event"
      />

      <InspectionItems
        v-model="inspectItems"
        :editable="canEdit && !submitting"
      />

      <CellGroup v-if="canEdit" inset title="首件判定结果">
        <Field label="首检判定" readonly>
          <template #input>
            <RadioGroup
              v-model="form.firstArticleResult"
              direction="horizontal"
              @change="onResultChange"
            >
              <Radio name="passed">合格</Radio>
              <Radio name="failed">不合格</Radio>
              <Radio name="conditional">有条件放行</Radio>
            </RadioGroup>
          </template>
        </Field>
        <Cell v-if="form.firstArticleResult === 'conditional'" title="允许继续生产">
          <template #right-icon>
            <Switch v-model="form.productionCanContinue" size="24" :disabled="submitting" />
          </template>
        </Cell>
        <Field
          v-model="form.qualifiedQuantity"
          type="number"
          label="合格数量"
          placeholder="请输入合格数量"
          :disabled="submitting"
          @update:model-value="syncUnqualified"
        />
        <Field
          :model-value="form.unqualifiedQuantity"
          readonly
          label="不合格数量"
        />
        <Field
          v-model="form.note"
          type="textarea"
          rows="2"
          autosize
          :label="isConditionalRelease ? '放行依据' : '备注'"
          :required="isConditionalRelease"
          :placeholder="isConditionalRelease ? '请填写允许继续生产的依据和限制条件' : '选填备注'"
          :disabled="submitting"
        />
      </CellGroup>

      <div class="action-section">
        <VanButton
          v-if="canEdit"
          type="primary"
          block
          round
          :loading="submitting"
          @click="handleSubmitResult"
        >提交首检结果</VanButton>

        <VanButton
          v-if="showNonconformanceButton"
          v-permission="'quality:nonconforming:view'"
          type="danger"
          plain
          block
          round
          @click="router.push(`/quality/nonconformance?inspectionId=${inspection.id}`)"
        >查看不合格品记录</VanButton>
      </div>
    </div>
  </div>
</template>

<script setup>
  import { ref, reactive, computed, watch, nextTick, onMounted } from 'vue'
  import { useRouter, useRoute } from 'vue-router'
  import dayjs from 'dayjs'
  import {
    NavBar,
    CellGroup,
    Cell,
    Field,
    RadioGroup,
    Radio,
    Switch,
    Button as VanButton,
    Loading,
    Empty,
    showToast,
    showConfirmDialog
  } from 'vant'
  import { qualityApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import SamplingConfig from '@/components/quality/SamplingConfig.vue'
  import InspectionItems from '@/components/quality/InspectionItems.vue'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { buildInspectionItemPayload } from '@/utils/inspectionItemPayload'
  import {
    normalizeQualityItems,
    validateQualityItems,
    samplingPayload,
    validateSampling,
    inspectionBasisLabel,
    inspectionSampleCount
  } from '@/utils/qualityForm'

  const router = useRouter()
  const route = useRoute()
  const authStore = useAuthStore()

  const loading = ref(true)
  const loadError = ref('')
  const submitting = ref(false)
  const inspection = ref(null)
  const inspectItems = ref([])
  let initializing = false

  const form = reactive({
    firstArticleResult: 'pending',
    productionCanContinue: false,
    qualifiedQuantity: 0,
    unqualifiedQuantity: 0,
    note: ''
  })

  const totalInspectionQty = computed(() =>
    Number(inspection.value?.quantity ?? inspection.value?.firstArticleQty ?? 0)
  )

  const canUpdatePermission = computed(() =>
    authStore.hasPermission('quality:first-article:update') ||
    authStore.hasPermission('quality:inspections:update')
  )

  const canEdit = computed(() => {
    if (!canUpdatePermission.value || !inspection.value) return false
    const result = inspection.value.firstArticleResult || 'pending'
    return (
      result === 'pending' ||
      result === 'failed' ||
      (result === 'conditional' && !inspection.value.productionCanContinue)
    )
  })

  const isConditionalRelease = computed(
    () => form.firstArticleResult === 'conditional' && form.productionCanContinue
  )

  const showNonconformanceButton = computed(() => {
    const result = inspection.value?.firstArticleResult
    return result === 'failed' || (result === 'conditional' && !inspection.value?.productionCanContinue)
  })

  const badgeClass = computed(() => {
    const result = inspection.value?.firstArticleResult || 'pending'
    return {
      passed: 'completed',
      conditional: 'in-progress',
      failed: 'failed',
      pending: 'pending'
    }[result] || 'pending'
  })

  const getResultText = (result) => ({
    pending: '待检验',
    passed: '合格',
    conditional: '有条件放行',
    failed: '不合格'
  }[result] || result || '待检验')

  const syncUnqualified = () => {
    const total = totalInspectionQty.value
    const good = Number(form.qualifiedQuantity)
    if (!Number.isFinite(good) || total <= 0) return
    const clamped = Math.max(0, Math.min(total, good))
    form.qualifiedQuantity = clamped
    form.unqualifiedQuantity = Math.max(0, Number((total - clamped).toFixed(4)))
  }

  const onResultChange = (result) => {
    const total = totalInspectionQty.value
    if (result === 'passed') {
      form.productionCanContinue = true
      form.qualifiedQuantity = total
      form.unqualifiedQuantity = 0
    } else if (result === 'failed') {
      form.productionCanContinue = false
      form.qualifiedQuantity = 0
      form.unqualifiedQuantity = total
    }
  }

  watch(
    () => inspectItems.value.map((item) => item.result),
    (results) => {
      if (initializing || !canEdit.value || !results.length) return
      if (form.firstArticleResult === 'conditional') return
      if (results.some((r) => r === 'failed')) {
        onResultChange('failed')
        form.firstArticleResult = 'failed'
      } else if (results.every((r) => r === 'passed')) {
        onResultChange('passed')
        form.firstArticleResult = 'passed'
      }
    }
  )

  const loadDetail = async () => {
    const id = route.params.id
    if (!id) return
    initializing = true
    loading.value = true
    loadError.value = ''
    try {
      const response = await qualityApi.getFirstArticleInspection(id)
      const data = extractApiData(response, null)
      if (!data?.id) {
        loadError.value = '未找到首件检验单'
        inspection.value = null
        return
      }
      inspection.value = data
      inspectItems.value = normalizeQualityItems(data.items || data.inspectionItems || [])
      const total = Number(data.quantity ?? data.firstArticleQty ?? 0)
      const currentResult = data.firstArticleResult || 'pending'
      form.firstArticleResult = currentResult === 'pending' ? 'passed' : currentResult
      form.productionCanContinue =
        currentResult === 'passed'
          ? true
          : currentResult === 'failed'
            ? false
            : Boolean(data.productionCanContinue)
      form.qualifiedQuantity =
        data.qualifiedQuantity ?? (form.firstArticleResult === 'passed' ? total : 0)
      form.unqualifiedQuantity =
        data.unqualifiedQuantity ?? Math.max(0, Number((total - Number(form.qualifiedQuantity || 0)).toFixed(4)))
      form.note = data.note || ''
    } catch (error) {
      loadError.value = getApiErrorMessage(error, '加载首件检验详情失败')
    } finally {
      loading.value = false
      await nextTick()
      initializing = false
    }
  }

  const handleSubmitResult = async () => {
    if (!canEdit.value || submitting.value || !inspection.value) return
    if (!['passed', 'failed', 'conditional'].includes(form.firstArticleResult)) {
      showToast('请选择有效的首检判定结果')
      return
    }
    if (!inspectItems.value.length) {
      showToast('当前检验单没有检验项目，请先维护检验模板')
      return
    }
    const itemError = validateQualityItems(inspectItems.value)
    if (itemError) {
      showToast(itemError)
      return
    }
    const samplingError = validateSampling(inspection.value)
    if (samplingError) {
      showToast(samplingError)
      return
    }
    if (
      form.firstArticleResult === 'passed' &&
      inspectItems.value.some((item) => item.result === 'failed')
    ) {
      showToast('存在不合格检验项目，不能判定为合格')
      return
    }
    const total = totalInspectionQty.value
    const good = Number(form.qualifiedQuantity)
    const bad = Number(form.unqualifiedQuantity)
    if (
      !(total > 0) ||
      !Number.isFinite(good) ||
      !Number.isFinite(bad) ||
      good < 0 ||
      bad < 0 ||
      Math.abs(good + bad - total) > 0.000001
    ) {
      showToast('合格与不合格数量之和必须等于首检数量')
      return
    }
    const note = String(form.note || '').trim()
    if (form.firstArticleResult === 'conditional' && form.productionCanContinue && !note) {
      showToast('允许继续生产时必须填写放行依据')
      return
    }

    try {
      await showConfirmDialog({
        title: '提交首检结果',
        message: `确认提交首检判定「${getResultText(form.firstArticleResult)}」？`,
        confirmButtonColor: 'var(--color-primary)'
      })
    } catch {
      return
    }

    submitting.value = true
    try {
      const productionCanContinue =
        form.firstArticleResult === 'passed'
          ? true
          : form.firstArticleResult === 'failed'
            ? false
            : Boolean(form.productionCanContinue)
      await qualityApi.updateFirstArticleResult(inspection.value.id, {
        firstArticleResult: form.firstArticleResult,
        productionCanContinue,
        qualifiedQuantity: good,
        unqualifiedQuantity: bad,
        inspectorId: authStore.user?.id || undefined,
        inspectorName:
          authStore.user?.realName || authStore.user?.username || authStore.user?.name || undefined,
        note: note || undefined,
        ...samplingPayload(inspection.value),
        items: inspectItems.value.map(buildInspectionItemPayload)
      })
      showToast('首检结果已提交')
      await loadDetail()
    } catch (error) {
      showToast({ message: getApiErrorMessage(error, '提交首检结果失败'), duration: 5000 })
    } finally {
      submitting.value = false
    }
  }

  onMounted(loadDetail)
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
  }
  .status-badge {
    padding: 4px 12px;
    border-radius: 4px;
    font-size: 0.875rem;
    font-weight: 500;
    margin-bottom: 8px;
    &.pending {
      background: rgba(255, 170, 0, 0.15);
      color: #ffaa00;
    }
    &.in-progress {
      background: rgba(94, 123, 246, 0.15);
      color: #5e7bf6;
    }
    &.completed {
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
  .production-flag {
    margin-top: 6px;
    font-size: 0.75rem;
    color: var(--van-text-color-2);
  }
  .action-section {
    display: flex;
    flex-direction: column;
    gap: 10px;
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
