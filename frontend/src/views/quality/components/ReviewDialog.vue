<!--
/**
 * ReviewDialog.vue
 * @description 复检操作弹窗
 * @date 2026-04-03
 * @version 1.0.0
 *
 * 职责：
 * - 显示原检验结果对比
 * - 复检原因选择
 * - 复检提交 + 后续流程引导
 */
-->
<template>
  <AppDialog
    v-model="dialogVisible"
    :title="`复检操作 - ${inspectionNo}`"
    mode="form"
    content-width="wide"
    :loading="loading"
  >
    <el-alert type="warning" :closable="false" show-icon>
      <p>您正在对不合格检验单进行复检操作，复检后的结果将覆盖原检验结果。</p>
    </el-alert>

    <InspectionSamplingFields v-model="inspectionSampling" :quantity="reviewForm.quantity" />
    <el-form ref="reviewFormRef" :model="reviewForm" :rules="reviewRules" label-width="100px" class="mt-20">
      <el-form-item label="检验项目" prop="items">
        <div class="inspection-items">
          <el-table :data="reviewForm.items" border>
            <el-table-column prop="itemName" label="项目" width="130" show-overflow-tooltip />
            <el-table-column prop="standard" label="检验要求/标准" width="150" show-overflow-tooltip />
            <el-table-column prop="dimensionInfo" label="标准尺寸±公差" width="150" show-overflow-tooltip>
              <template #default="scope">{{ formatDimensionTolerance(scope.row) }}</template>
            </el-table-column>
            <el-table-column prop="result" label="原结果" width="100" show-overflow-tooltip>
              <template #default="scope">
                <el-tag size="small" :type="scope.row.originalResult === 'passed' ? 'success' : 'danger'">
                  {{ scope.row.originalResult === 'passed' ? '合格' : '不合格' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column prop="actualValue" label="实际值" width="120">
              <template #default="scope">
                <el-input
                  v-if="isNumericInspectionItem(scope.row)"
                  :ref="el => setReviewActualValueRef(el, scope.$index)"
                  v-model="scope.row.actualValue"
                  :placeholder="numericReviewPlaceholder(scope.row)"
                  inputmode="decimal"
                  @input="checkNumericStandard(scope.row, false)"
                  @blur="checkNumericStandard(scope.row, true)"
                  @keyup.enter="focusNextReviewActualValue(scope.$index)"
                />
                <el-select
                  v-else
                  v-model="scope.row.actualValue"
                  placeholder="选择"
                  class="qualitative-review-choice"
                  :class="{
                    'measurement-choice--passed': scope.row.actualValue === '√',
                    'measurement-choice--failed': scope.row.actualValue === '×'
                  }"
                  @change="handleQualitativeChange(scope.row)"
                >
                  <el-option v-for="option in QUALITATIVE_MEASUREMENT_OPTIONS" :key="option.value" :label="option.label" :value="option.value" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column prop="result" label="复检结果" width="110">
              <template #default="scope">
                <el-select
                  v-model="scope.row.result"
                  placeholder="选择结果"
                  class="w-full"
                  :class="{
                    'result-select-passed': scope.row.result === 'passed',
                    'result-select-failed': scope.row.result === 'failed'
                  }"
                >
                  <el-option label="合格" value="passed" class="text-success font-weight-700" />
                  <el-option label="不合格" value="failed" class="text-danger font-weight-700" />
                </el-select>
              </template>
            </el-table-column>
            <el-table-column prop="remarks" label="备注" min-width="150" show-overflow-tooltip>
              <template #default="scope">
                <el-input v-model="scope.row.remarks" placeholder="请输入备注" />
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-form-item>

      <el-row :gutter="20">
        <el-col :span="6">
          <el-form-item label="复检数量" prop="quantity">
            <el-input v-model="reviewForm.quantity" placeholder="请输入复检数量" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="合格数量" prop="qualifiedQuantity">
            <el-input v-model="reviewForm.qualifiedQuantity" placeholder="请输入合格数量" type="number" @input="handleReviewQualifiedQuantityChange" />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="不合格数量" prop="unqualifiedQuantity">
            <el-input v-model="reviewForm.unqualifiedQuantity" placeholder="自动计算" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="复检人员" prop="inspectorName">
            <el-input v-model="reviewForm.inspectorName" placeholder="请输入复检人员姓名" />
          </el-form-item>
        </el-col>
      </el-row>

      <el-form-item label="复检日期" prop="inspectionDate">
        <el-date-picker v-model="reviewForm.inspectionDate" type="date" value-format="YYYY-MM-DD" placeholder="选择复检日期" />
      </el-form-item>

      <el-form-item label="复检原因" prop="reviewReason">
        <el-select v-model="reviewForm.reviewReason" placeholder="选择复检原因" class="w-full">
          <el-option label="初检仪器校准有误" value="instrument_error" />
          <el-option label="初检方法不当" value="method_error" />
          <el-option label="供应商申请复检" value="supplier_request" />
          <el-option label="新批次替代" value="new_batch" />
          <el-option label="其他原因" value="other" />
        </el-select>
      </el-form-item>

      <el-form-item label="问题照片/附件">
        <AttachmentUpload
          v-model="reviewForm.attachments"
          business-type="quality_inspection"
          :business-id="props.row?.id"
          :max-files="20"
          :max-size-m-b="ATTACHMENT_MAX_SIZE_MB"
        />
      </el-form-item>

      <el-form-item label="备注" prop="note">
        <el-input v-model="reviewForm.note" type="textarea" placeholder="请输入备注信息" :rows="3" />
      </el-form-item>
    </el-form>

    <template #footer>
      <span class="dialog-footer">
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button v-permission="['quality:incoming:update', 'quality:inspections:update']" type="primary" @click="handleSubmit" :loading="submitting">提交复检</el-button>
      </span>
    </template>
    </AppDialog>
</template>

<script setup>
import InspectionSamplingFields from './InspectionSamplingFields.vue'
import { inspectionSamplingFields, inspectionSamplingPayload, validateInspectionSampling } from '@/utils/inspectionSampling'
const inspectionSampling = ref(inspectionSamplingFields())
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { qualityApi } from '@/api'
import AttachmentUpload from '@/components/AttachmentUpload.vue'
import { ATTACHMENT_MAX_SIZE_MB } from '@/constants/attachmentUpload'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { validateInspectionItems } from '@/utils/inspectionHelpers'
import {
  QUALITATIVE_MEASUREMENT_OPTIONS,
  isNumericInspectionItem,
  parseInspectionStandard,
  compareInspectionMeasurement,
  normalizeQualitativeMeasurementValue
} from '@/utils/inspectionMeasurement'
import dayjs from 'dayjs'

const props = defineProps({
  visible: Boolean,
  row: { type: Object, default: null }
})

const emit = defineEmits(['update:visible', 'success'])
const router = useRouter()
const authStore = useAuthStore()

const dialogVisible = computed({
  get: () => props.visible,
  set: (val) => emit('update:visible', val)
})

const inspectionNo = ref('')

const reviewFormRef = ref(null)
const loading = ref(false)
let loadRequest = 0
const submitting = ref(false)
const reviewActualValueRefs = ref([])

const reviewForm = reactive({
  items: [],
  quantity: '',
  qualifiedQuantity: '',
  unqualifiedQuantity: '',
  inspectorName: '',
  inspectionDate: dayjs().format('YYYY-MM-DD'),
  reviewReason: '',
  note: '',
  attachments: []
})

const readItemField = (item, ...names) => {
  for (const name of names) {
    if (item?.[name] !== undefined && item?.[name] !== null && item?.[name] !== '') return item[name]
  }
  return null
}

// 表单验证规则
const reviewRules = {
  quantity: [{ required: true, message: '请输入复检数量', trigger: 'blur' }],
  qualifiedQuantity: [
    { required: true, message: '请输入合格数量', trigger: 'change' },
    {
      validator: (rule, value, callback) => {
        if (value === '' || value === null || value === undefined) {
          callback(new Error('合格数量不能为空'))
        } else {
          const qty = parseFloat(value)
          const totalQty = parseFloat(reviewForm.quantity)
          if (isNaN(qty)) callback(new Error('请输入有效的数字'))
          else if (qty < 0) callback(new Error('合格数量不能为负数'))
          else if (qty > totalQty) callback(new Error('合格数量不能大于复检数量'))
          else callback()
        }
      },
      trigger: 'change'
    }
  ],
  inspectorName: [{ required: true, message: '请输入复检人员姓名', trigger: 'blur' }],
  inspectionDate: [{ required: true, message: '请选择复检日期', trigger: 'change' }],
  reviewReason: [{ required: true, message: '请选择复检原因', trigger: 'change' }]
}

// 监听弹窗打开时加载数据
watch(() => [props.visible, props.row?.id], async ([visible, id]) => {
  const request = ++loadRequest
  loading.value = visible && Boolean(id)
  const isCurrent = () => request === loadRequest && props.visible && String(props.row?.id) === String(id)
  if (visible && id) {
    try {
      const response = await qualityApi.getIncomingInspection(id)
      if (!isCurrent()) return
      const respData = response?.data
      const inspectionData = respData?.data || (respData?.id ? respData : null)

      if (inspectionData) {
    inspectionSampling.value = inspectionSamplingFields(inspectionData)
        inspectionNo.value = inspectionData.inspectionNo || ''
        reviewForm.quantity = inspectionData.quantity ?? ''
        reviewForm.qualifiedQuantity = inspectionData.qualifiedQuantity ?? 0
        reviewForm.unqualifiedQuantity = inspectionData.unqualifiedQuantity ?? 0
        reviewForm.inspectorName = authStore.user?.realName || ''
        reviewForm.inspectionDate = dayjs().format('YYYY-MM-DD')
        reviewForm.reviewReason = ''
        reviewForm.note = inspectionData.note || ''
        reviewForm.attachments = Array.isArray(inspectionData.attachments) ? inspectionData.attachments : []

        if (inspectionData.items && inspectionData.items.length > 0) {
          reviewForm.items = inspectionData.items.map(item => ({
            ...item,
            itemName: readItemField(item, 'itemName', 'item_name', 'name') || '',
            standard: item.standard || item.criteria || '',
            type: readItemField(item, 'type', 'itemType', 'item_type') || 'other',
            dimensionValue: item.dimensionValue ?? item.dimension_value ?? null,
            toleranceUpper: item.toleranceUpper ?? item.tolerance_upper ?? null,
            toleranceLower: item.toleranceLower ?? item.tolerance_lower ?? null,
            originalResult: item.result,
            actualValue: '',
            result: '',
            remarks: readItemField(item, 'remarks', 'remark') || ''
          }))
        } else {
          ElMessage.warning('没有找到检验项记录，无法进行复检')
          dialogVisible.value = false
          return
        }

        reviewActualValueRefs.value = []
      } else {
        ElMessage.error('获取检验单详情失败')
        dialogVisible.value = false
      }
    } catch (error) {
      if (!isCurrent()) return
      console.error('获取检验单详情失败:', error)
      ElMessage.error(`获取检验单详情失败：${getApiErrorMessage(error, '请稍后重试')}`)
      dialogVisible.value = false
    } finally {
      if (request === loadRequest) loading.value = false
    }
  }
}, { immediate: true })
onBeforeUnmount(() => { loadRequest += 1 })

// 辅助函数
const formatDimensionTolerance = (item) => {
  if (item.dimensionValue === null || item.dimensionValue === undefined || item.dimensionValue === '') return '-'
  const dimensionValue = parseFloat(item.dimensionValue)
  const upper = parseFloat(item.toleranceUpper) || 0
  const lower = Math.abs(parseFloat(item.toleranceLower)) || 0
  if (upper === 0 && lower === 0) return dimensionValue.toFixed(2)
  return `${dimensionValue.toFixed(2)} (+${upper.toFixed(2)}/-${lower.toFixed(2)})`
}

const numericReviewPlaceholder = (item) => {
  const rule = parseInspectionStandard(item)
  if (rule.operator === 'gte') return `≥${rule.nominal}`
  if (rule.operator === 'gt') return `>${rule.nominal}`
  if (rule.operator === 'lte') return `≤${rule.nominal}`
  if (rule.operator === 'lt') return `<${rule.nominal}`
  if (rule.operator === 'range' || rule.operator === 'tolerance') return `${rule.lowerBound}~${rule.upperBound}`
  if (rule.operator === 'eq') return `=${rule.nominal}`
  return '请输入实际值'
}

const checkNumericStandard = (item, showMessage = false) => {
  if (!isNumericInspectionItem(item)) return
  const evaluation = compareInspectionMeasurement(item, item.actualValue)
  item.actual_value = item.actualValue ?? ''
  if (evaluation.qualified === true) {
    item.result = 'passed'
    if (showMessage) ElMessage.success('复检数值符合检验标准')
  } else if (evaluation.qualified === false) {
    item.result = 'failed'
    if (showMessage) ElMessage.warning('复检数值不符合检验标准')
  } else if (String(item.actualValue ?? '').trim() === '') {
    item.result = ''
  }
}

const handleQualitativeChange = (item) => {
  item.actualValue = normalizeQualitativeMeasurementValue(item.actualValue)
  item.actual_value = item.actualValue
  item.result = item.actualValue === '√' ? 'passed' : item.actualValue === '×' ? 'failed' : ''
}

const setReviewActualValueRef = (el, index) => {
  if (el) reviewActualValueRefs.value[index] = el
}

const focusNextReviewActualValue = (currentIndex) => {
  const nextIndex = currentIndex + 1
  if (nextIndex < reviewForm.items.length && reviewActualValueRefs.value[nextIndex]) {
    nextTick(() => { reviewActualValueRefs.value[nextIndex]?.focus() })
  } else {
    ElMessage.success('已完成所有复检项输入')
  }
}

const handleReviewQualifiedQuantityChange = () => {
  const totalQuantity = parseFloat(reviewForm.quantity) || 0
  const qualifiedQuantity = parseFloat(reviewForm.qualifiedQuantity) || 0
  if (qualifiedQuantity > totalQuantity) {
    ElMessage.warning('合格数量不能超过复检数量')
    reviewForm.qualifiedQuantity = totalQuantity
    reviewForm.unqualifiedQuantity = 0
    return
  }
  reviewForm.unqualifiedQuantity = (totalQuantity - qualifiedQuantity).toFixed(2)
}

// 提交复检
const handleSubmit = async () => {
  if (loading.value || submitting.value) return
  if (!reviewFormRef.value) return
  if (submitting.value) {
    ElMessage.warning('正在提交中，请勿重复操作')
    return
  }
  submitting.value = true

  try {
    await reviewFormRef.value.validate()

    reviewForm.items.forEach((item) => {
      if (isNumericInspectionItem(item)) checkNumericStandard(item, false)
      else handleQualitativeChange(item)
    })

    const validation = validateInspectionItems(reviewForm.items)
    if (!validation.valid) {
      ElMessage.warning(validation.message)
      submitting.value = false
      return
    }

    const good = Number(reviewForm.qualifiedQuantity)
    const bad = Number(reviewForm.unqualifiedQuantity)
    if (!(Number(reviewForm.quantity) > 0) || good < 0 || bad < 0 || Math.abs(good + bad - Number(reviewForm.quantity)) > 0.000001) {
      ElMessage.warning('合格与不合格数量必须等于复检数量')
      return
    }
    if (bad === 0 && reviewForm.items.some(item => item.result === 'failed')) {
      ElMessage.warning('存在不合格项目，请核实不合格数量')
      return
    }
    const status = bad === 0 ? 'passed' : good > 0 ? 'partial' : 'failed'

    const samplingError = validateInspectionSampling(inspectionSampling.value, reviewForm.quantity)
    if (samplingError) { ElMessage.warning(samplingError); return }
    const submitData = {
      ...inspectionSamplingPayload(inspectionSampling.value, reviewForm.quantity),
      id: props.row.id,
      inspection_no: inspectionNo.value,
      items: reviewForm.items,
      quantity: reviewForm.quantity,
      qualifiedQuantity: parseFloat(reviewForm.qualifiedQuantity) || 0,
      unqualifiedQuantity: parseFloat(reviewForm.unqualifiedQuantity) || 0,
      inspectorName: reviewForm.inspectorName,
      inspectorId: authStore.userId,
      actual_date: dayjs(reviewForm.inspectionDate).format('YYYY-MM-DD'),
      note: reviewForm.note,
      status: status,
      is_review: true,
      review_date: dayjs(reviewForm.inspectionDate).format('YYYY-MM-DD'),
      review_reason: reviewForm.reviewReason,
      attachments: reviewForm.attachments
        .map((attachment) => attachment.url || attachment.fileUrl)
        .filter(Boolean)
    }

    const response = await qualityApi.updateIncomingInspection(submitData.id, submitData)
    const respData = response?.data
    const isSuccess = respData?.success === true || respData?.id || (respData && !respData.error && !respData.message?.includes('失败'))

    if (isSuccess) {
      ElMessage.success('复检提交成功')

      // 根据结果处理后续流程
      if (status === 'passed') {
        ElMessage.success('复检合格数量已记录，请按收货流程继续入库')
      } else if (status === 'partial') {
        ElMessage.success('复检合格数量已记录，请按收货流程继续入库')
        await handlePartialReviewResult(submitData.id, submitData.qualifiedQuantity, submitData.unqualifiedQuantity)
      } else if (status === 'failed') {
        await handleFailedReviewResult(submitData.id, submitData.unqualifiedQuantity)
      }

      dialogVisible.value = false
      emit('success')
    } else {
      ElMessage.error(getApiErrorMessage(respData, '复检提交失败'))
    }
  } catch (error) {
    console.error('复检提交失败:', error)
    ElMessage.error(`复检提交失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    submitting.value = false
  }
}

// 部分合格处理
const handlePartialReviewResult = async (inspectionId, qualifiedQty, unqualifiedQty) => {
  try {
    await ElMessageBox.confirm(
      `复检完成！合格数量: ${qualifiedQty}, 不合格数量: ${unqualifiedQty}\n\n合格数量已记录，请按收货流程继续入库，不合格部分需要重新处理。\n\n是否前往不合格品管理页面？`,
      '复检部分合格 - 需要处理', { confirmButtonText: '前往处理', cancelButtonText: '稍后处理', type: 'warning', distinguishCancelAndClose: true }
    )
    router.push({ path: '/quality/nonconforming', query: { inspection_id: inspectionId } })
  } catch (error) {
    if (error === 'cancel' || error === 'close') {
      ElMessageBox.alert(`复检已完成。\n\n- 合格部分(${qualifiedQty})已记录，请按收货流程继续入库\n- 不合格部分(${unqualifiedQty})请前往"质量管理 > 不合格品管理"重新处理`, '温馨提示',
        { confirmButtonText: '我知道了', type: 'info' })
    } else {
      ElMessage.error(`处理失败：${getApiErrorMessage(error, '请稍后重试')}`)
    }
  }
}

// 全部不合格处理
const handleFailedReviewResult = async (inspectionId, unqualifiedQty) => {
  try {
    await ElMessageBox.alert(
      `复检完成，仍全部不合格(${unqualifiedQty})！\n\n请重新选择处理方式：\n- 退货 - 退回供应商\n- 换货 - 要求供应商更换合格品\n- 报废 - 直接报废处理\n\n是否前往不合格品管理页面进行处理？`,
      '复检仍不合格 - 需要处理', { confirmButtonText: '前往处理', cancelButtonText: '稍后处理', type: 'error', showCancelButton: true }
    ).then(() => { router.push({ path: '/quality/nonconforming', query: { inspection_id: inspectionId } }) })
  } catch (error) {
    if (error === 'cancel') ElMessage.warning('请尽快处理不合格品')
  }
}
</script>

<style scoped>
.inspection-items { width: 100%; max-width: 100%; overflow: hidden; }

/* 结果选择器样式 - 合格显示绿色 */
:deep(.result-select-passed .el-input__wrapper) { background-color: var(--theme-status-success-bg) !important; border-color: var(--color-success) !important; box-shadow: var(--result-select-success-ring, 0 0 0 1px var(--color-success) inset) !important; }
:deep(.result-select-passed .el-input__inner) { color: var(--color-success) !important; font-weight: var(--font-weight-bold) !important; }
:deep(.result-select-passed.el-select .el-input.is-focus .el-input__wrapper) { box-shadow: var(--result-select-success-ring, 0 0 0 1px var(--color-success) inset) !important; }

/* 结果选择器样式 - 不合格显示红色 */
:deep(.result-select-failed .el-input__wrapper) { background-color: var(--theme-status-danger-bg) !important; border-color: var(--color-danger) !important; box-shadow: var(--result-select-danger-ring, 0 0 0 1px var(--color-danger) inset) !important; }
:deep(.result-select-failed .el-input__inner) { color: var(--color-danger) !important; font-weight: var(--font-weight-bold) !important; }
:deep(.result-select-failed.el-select .el-input.is-focus .el-input__wrapper) { box-shadow: var(--result-select-danger-ring, 0 0 0 1px var(--color-danger) inset) !important; }
</style>
