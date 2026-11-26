<!--
/**
 * InspectDialog.vue
 * @description 检验操作弹窗（最复杂的组件）
 * @date 2026-04-03
 * @version 1.0.0
 *
 * 职责：
 * - AQL 抽样切换与计算
 * - 检验模板自动加载
 * - 测量值输入矩阵（回车跳转、自动平均值、公差判定）
 * - 检验结果提交 + 后续入库单/不合格品流程引导
 */
-->
<template>
  <AppDialog
    v-model="dialogVisible"
    :title="`检验操作 - ${inspectionNo}`"
    mode="form"
    :width="inspectDialogWidth"
    :loading="inspectionLoading"
  >
    <el-form ref="inspectFormRef" :model="inspectForm" :rules="inspectRules" label-width="100px">
      <el-alert
        v-if="inspectionTemplateSource"
        :title="inspectionTemplateSource"
        type="info"
        show-icon
        :closable="false"
        class="mb-md"
      />
      <el-form-item label="检验项目" prop="items">
        <div class="inspection-items">
          <el-table :data="inspectForm.items" border>
            <el-table-column prop="itemName" label="项目" width="120" show-overflow-tooltip />
            <el-table-column prop="standard" label="检验要求/标准" min-width="180" show-overflow-tooltip />
            <el-table-column prop="method" label="检测方法" width="130" show-overflow-tooltip />
            <!-- 标准中有数值约束的项目录入实测数值，其余项目选择 √ / × -->
            <el-table-column label="测量值">
              <el-table-column
                v-for="mIdx in currentSampleSize"
                :key="mIdx"
                :label="`${mIdx}#`"
                width="72"
                align="center"
              >
                <template #default="scope">
                  <el-input
                    v-if="isNumericInspectionItem(scope.row)"
                    :ref="el => setMeasureInputRef(el, scope.$index, mIdx - 1)"
                    v-model="scope.row.measurements[mIdx - 1]"
                    class="measurement-control"
                    size="small"
                    :placeholder="numericMeasurementPlaceholder(scope.row)"
                    inputmode="decimal"
                    @input="calculateAverageValue(scope.row)"
                    @blur="formatMeasureByIndex(scope.row, mIdx - 1); checkNumericStandard(scope.row)"
                    @keydown.enter="handleMeasureEnter(scope.$index, mIdx - 1, $event)"
                  />
                  <el-select
                    v-else
                    v-model="scope.row.measurements[mIdx - 1]"
                    class="measurement-control measurement-choice"
                    :class="{
                      'measurement-choice--passed': scope.row.measurements[mIdx - 1] === '√',
                      'measurement-choice--failed': scope.row.measurements[mIdx - 1] === '×'
                    }"
                    size="small"
                    placeholder=""
                    clearable
                    @change="handleQualitativeMeasurementChange(scope.row)"
                  >
                    <el-option
                      v-for="option in QUALITATIVE_MEASUREMENT_OPTIONS"
                      :key="option.value"
                      :label="option.label"
                      :value="option.value"
                    />
                  </el-select>
                </template>
              </el-table-column>
            </el-table-column>
            <!-- 平均值/范围显示列 -->
            <el-table-column label="范围/平均" width="100">
              <template #default="scope">
                <div class="average-value-display">
                  <span :class="{'value-passed': scope.row.result === 'passed', 'value-failed': scope.row.result === 'failed'}">
                    {{ scope.row.actualValue || '-' }}
                  </span>
                </div>
              </template>
            </el-table-column>
            <el-table-column prop="result" label="结果" width="110">
              <template #default="scope">
                <el-select
                  v-model="scope.row.result"
                  placeholder="结果"
                  size="small"
                  @change="handleResultChange(scope.row)"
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
            <el-table-column prop="remarks" label="备注" min-width="80" show-overflow-tooltip>
              <template #default="scope">
                <el-input v-model="scope.row.remarks" placeholder="备注" size="small" />
              </template>
            </el-table-column>
          </el-table>
        </div>
      </el-form-item>

      <!-- AQL 标准选择区 -->
      <el-alert
        v-if="samplingError"
        :title="samplingError"
        type="warning"
        show-icon
        :closable="false"
        class="mb-md"
      />
      <el-row :gutter="20">
        <el-col :span="8">
          <el-form-item label="AQL 抽样">
            <el-switch v-model="inspectForm.is_aql" @change="handleAqlChange" active-text="启用" />
          </el-form-item>
        </el-col>
        <el-col :span="8" v-if="inspectForm.is_aql">
          <el-form-item label="AQL 级别">
            <el-select v-model="inspectForm.aqlLevel" placeholder="请选择" @change="handleAqlChange" :loading="samplingLoading" class="form-control-100">
              <el-option v-for="lvl in availableAqlLevels" :key="lvl" :label="lvl" :value="lvl" />
            </el-select>
          </el-form-item>
        </el-col>
        <el-col :span="8">
          <el-form-item label="抽样数量">
            <span>{{ inspectForm.sampleQuantity ?? '未记录' }}</span>
          </el-form-item>
        </el-col>
      </el-row>

      <el-row :gutter="20">
        <el-col :span="6">
          <el-form-item label="检验数量" prop="quantity">
            <el-input v-model="inspectForm.quantity" placeholder="请输入检验数量" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="合格数量" prop="qualifiedQuantity">
            <el-input v-model="inspectForm.qualifiedQuantity" @input="handleQualifiedQuantityChange" />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="不合格数量" prop="unqualifiedQuantity">
            <el-input v-model="inspectForm.unqualifiedQuantity" placeholder="自动计算" disabled />
          </el-form-item>
        </el-col>
        <el-col :span="6">
          <el-form-item label="检验员" prop="inspectorName">
            <el-input v-model="inspectForm.inspectorName" placeholder="请输入检验员姓名" />
          </el-form-item>
        </el-col>
      </el-row>

      <el-form-item label="检验日期" prop="inspectionDate">
        <el-date-picker v-model="inspectForm.inspectionDate" type="date" value-format="YYYY-MM-DD" placeholder="选择检验日期" />
      </el-form-item>

      <el-form-item label="备注" prop="note">
        <el-input v-model="inspectForm.note" type="textarea" placeholder="请输入备注信息" :rows="3" />
      </el-form-item>

      <el-form-item label="问题照片/附件">
        <AttachmentUpload
          v-model="inspectForm.attachments"
          business-type="quality_inspection"
          :business-id="inspectForm.id"
          :max-files="20"
          :max-size-m-b="ATTACHMENT_MAX_SIZE_MB"
        />
      </el-form-item>
    </el-form>

    <template #footer>
      <span class="dialog-footer">
        <el-button @click="dialogVisible = false">取消</el-button>
        <el-button v-permission="['quality:incoming:update', 'quality:inspections:update']" type="primary" @click="submitInspection" :loading="submitting" :disabled="inspectionLoading || samplingLoading || (inspectForm.is_aql && !inspectForm.aql_standard_id)">提交检验</el-button>
      </span>
    </template>
    </AppDialog>

  <!-- 模板选择子弹窗 -->
  <TemplateSelectDialog
    v-model:visible="selectTemplateDialogVisible"
    :templates="inspectionTemplates"
    @select="selectTemplate"
    @cancel="handleCancelTemplateSelect"
  />
</template>

<script setup>
import { getApiErrorMessage } from '@/utils/errorHandler'
import { ref, reactive, computed, watch, nextTick, onBeforeUnmount } from 'vue'
import { ElMessage } from 'element-plus/es/components/message/index'
import { ElMessageBox } from 'element-plus/es/components/message-box/index'
import { qualityApi, baseDataApi } from '@/api'
import AttachmentUpload from '@/components/AttachmentUpload.vue'
import { ATTACHMENT_MAX_SIZE_MB } from '@/constants/attachmentUpload'
import { parseListData } from '@/utils/responseParser'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import {
  calculateInspectionStatus,
  validateInspectionItems,
  normalizeInspectionMeasurements,
  getInspectionMeasurementColumnCount,
  MAX_INSPECTION_MEASUREMENT_COLUMNS
} from '@/utils/inspectionHelpers'
import dayjs from 'dayjs'
import TemplateSelectDialog from './TemplateSelectDialog.vue'
import {
  getTemplateItems,
  getTemplateSourceText,
  isGeneralInspectionTemplate,
  resolveEffectiveInspectionTemplates
} from '@/utils/inspectionTemplateResolver'
import {
  QUALITATIVE_MEASUREMENT_OPTIONS,
  isNumericInspectionItem,
  parseInspectionStandard,
  evaluateInspectionMeasurements,
  normalizeQualitativeMeasurementValue,
  summarizeQualitativeMeasurements
} from '@/utils/inspectionMeasurement'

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

const inspectionNo = computed(() => props.row?.inspectionNo || '')

// 表单引用和状态
const inspectFormRef = ref(null)
const submitting = ref(false)
const inspectionLoading = ref(false)
const samplingLoading = ref(false)
const samplingError = ref('')
let samplingRequestId = 0
let inspectionRequestId = 0
const currentSampleSize = ref(MAX_INSPECTION_MEASUREMENT_COLUMNS)
const currentInspectionData = ref(null) // 保存完整检验数据用于后续操作

// 对话框宽度根据测量值数量动态计算
const inspectDialogWidth = computed(() => {
  if (currentSampleSize.value <= 3) return '1000px'
  return 'min(1380px, 96vw)'
})

// 检验表单
const inspectForm = reactive({
  id: '',
  inspectionNo: '',
  quantity: '',
  qualifiedQuantity: '',
  unqualifiedQuantity: '',
  inspectorName: '',
  inspectionDate: dayjs().format('YYYY-MM-DD'),
  items: [],
  note: '',
  attachments: [],
  is_aql: false,
  isFullInspection: false,
  aql_standard_id: null,
  aqlLevel: null,
  sampleQuantity: null,
  acceptLimit: 0,
  rejectLimit: 1
})

// 检验表单验证规则
const inspectRules = {
  quantity: [{ required: true, message: '请输入检验数量', trigger: 'blur' }],
  qualifiedQuantity: [
    { required: true, message: '请输入合格数量', trigger: 'change' },
    {
      validator: (rule, value, callback) => {
        if (value === '' || value === null || value === undefined) callback(new Error('合格数量不能为空'))
        else {
          const qty = parseFloat(value)
          const totalQty = parseFloat(inspectForm.quantity)
          if (isNaN(qty)) callback(new Error('请输入有效的数字'))
          else if (qty < 0) callback(new Error('合格数量不能为负数'))
          else if (qty > totalQty) callback(new Error('合格数量不能大于检验数量'))
          else callback()
        }
      },
      trigger: 'change'
    }
  ],
  inspectorName: [{ required: true, message: '请输入检验员姓名', trigger: 'blur' }],
  inspectionDate: [{ required: true, message: '请选择检验日期', trigger: 'change' }]
}

// AQL 相关
const availableAqlLevels = ref([])
const normalizeAqlLevel = (level) => {
  if (level === null || level === undefined || level === '') return null
  const numericLevel = Number(level)
  return Number.isFinite(numericLevel) && numericLevel > 0 ? String(numericLevel) : String(level).trim()
}

// 模板相关
const inspectionTemplateId = ref(null)
const inspectionTemplateName = ref('')
const inspectionTemplateSource = ref('')
const inspectionTemplates = ref([])
const currentTemplateItems = ref([])
const selectTemplateDialogVisible = ref(false)

// 测量值输入框引用
const measureInputRefs = ref([])

// AQL 标准加载
const fetchAqlStandards = async () => {
  try {
    const res = await qualityApi.getAqlLevels()
    const levels = Array.isArray(res.data) ? res.data : []
    availableAqlLevels.value = [...new Set(levels.map(normalizeAqlLevel).filter(Boolean))].sort((a, b) => Number(a) - Number(b))
  } catch (err) {
    console.error('获取AQL标准失败:', err)
  }
}

// 监听弹窗打开
watch(() => [props.visible, props.row?.id], async ([visible, id]) => {
  const requestId = ++inspectionRequestId
  samplingRequestId += 1
  samplingLoading.value = false
  samplingError.value = ''
  selectTemplateDialogVisible.value = false
  inspectionLoading.value = visible && Boolean(id)
  if (visible && id) {
    await fetchAqlStandards()
    if (requestId !== inspectionRequestId) return
    await loadInspectionData(id, requestId)
    if (requestId === inspectionRequestId) inspectionLoading.value = false
  }
}, { immediate: true })

onBeforeUnmount(() => {
  inspectionRequestId += 1
  samplingRequestId += 1
})

// 加载检验数据
const loadInspectionData = async (id, requestId) => {
  try {
    // 每次打开检验单时先恢复默认的六个测量位；已有值再按实际数量收缩。
    currentSampleSize.value = MAX_INSPECTION_MEASUREMENT_COLUMNS
    measureInputRefs.value = []
    currentTemplateItems.value = []
    inspectionTemplates.value = []
    const response = await qualityApi.getIncomingInspection(id)
    if (requestId !== inspectionRequestId) return
    const respData = response?.data
    const inspectionData = respData?.data || (respData?.id ? respData : null)

    if (!inspectionData) {
      ElMessage.error('获取检验单详情失败')
      dialogVisible.value = false
      return
    }

    currentInspectionData.value = inspectionData
    inspectionTemplateId.value = inspectionData.templateId || null
    inspectionTemplateName.value = inspectionData.templateName || ''
    inspectionTemplateSource.value = inspectionData.templateName ? `已引用模板：${inspectionData.templateName}` : ''

    // 获取物料型号
    if (!inspectionData.specs && inspectionData.materialId) {
      try {
        const materialInfo = await baseDataApi.getMaterial(inspectionData.materialId)
        if (materialInfo?.data?.specs) inspectionData.specs = materialInfo.data.specs
      } catch (error) {
        console.warn('获取物料型号失败:', error)
      }
    }

    if (requestId !== inspectionRequestId) return
    // 填充表单
    inspectForm.id = inspectionData.id
    inspectForm.inspectionNo = inspectionData.inspectionNo
    inspectForm.quantity = inspectionData.quantity ?? ''
    inspectForm.qualifiedQuantity = inspectionData.qualifiedQuantity ?? ''
    inspectForm.unqualifiedQuantity = inspectionData.unqualifiedQuantity ?? ''
    inspectForm.inspectorName = authStore.user?.realName || ''
    inspectForm.inspectionDate = dayjs().format('YYYY-MM-DD')
    inspectForm.note = inspectionData.note || ''
    inspectForm.attachments = Array.isArray(inspectionData.attachments) ? inspectionData.attachments : []
    const isAql = inspectionData.isAql ?? inspectionData.is_aql
    inspectForm.is_aql = isAql === true || isAql === 1
    inspectForm.isFullInspection = inspectionData.isFullInspection === true || inspectionData.isFullInspection === 1
    inspectForm.aqlLevel = normalizeAqlLevel(inspectionData.aqlLevel ?? inspectionData.aql_level)
    inspectForm.aql_standard_id = inspectionData.aqlStandardId ?? inspectionData.aql_standard_id ?? null
    inspectForm.sampleQuantity = inspectionData.sampleQuantity ?? null
    inspectForm.acceptLimit = inspectionData.acceptLimit ?? inspectionData.accept_limit ?? 0
    inspectForm.rejectLimit = inspectionData.rejectLimit ?? inspectionData.reject_limit ?? 1

    // 设置检验项
    const hasExistingItems = inspectionData.items && inspectionData.items.length > 0
    if (hasExistingItems) {
      // 已保存的测量值决定当前输入矩阵的列数，避免打开已有记录时退回到 1 列。
      const existingCount = getExistingMeasurementCount(inspectionData.items)
      currentSampleSize.value = existingCount > 0 ? existingCount : MAX_INSPECTION_MEASUREMENT_COLUMNS
      inspectForm.items = mapInspectionItems(inspectionData.items)
    } else {
      await fetchInspectionTemplates(inspectionData.materialId, requestId)
      if (requestId !== inspectionRequestId) return
      if (!currentTemplateItems.value || currentTemplateItems.value.length === 0) {
        inspectForm.items = []
        ElMessage.warning('当前物料未匹配检验模板，请先维护检验模板')
      } else {
        inspectForm.items = mapInspectionItems(currentTemplateItems.value)
      }
    }

    // A saved sampling snapshot is authoritative even before measurements are entered.
    if (inspectForm.is_aql && (!inspectForm.aql_standard_id || inspectForm.sampleQuantity == null)) {
      await handleAqlChange({ preserveMeasurements: true })
    } else if (inspectForm.is_aql) {
      const savedCount = getExistingMeasurementCount(inspectionData.items)
      currentSampleSize.value = Math.min(MAX_INSPECTION_MEASUREMENT_COLUMNS, Math.max(Number(inspectForm.sampleQuantity), savedCount))
      resizeAllMeasurements(currentSampleSize.value)
    }

    measureInputRefs.value = []
  } catch (error) {
    if (requestId !== inspectionRequestId) return
    console.error('获取检验单详情失败:', error)
    ElMessage.error(`获取检验单详情失败：${getApiErrorMessage(error, '请稍后重试')}`)
    dialogVisible.value = false
  }
}

// ===== 模板相关 =====
const fetchInspectionTemplates = async (materialId, requestId) => {
  if (!materialId) return
  try {
    const response = await qualityApi.getTemplates({ material_type: materialId, inspection_type: 'incoming', status: 'active', include_general: true, pageSize: 50, page: 1 })
    if (requestId !== inspectionRequestId) return
    const allTemplates = parseListData(response, { enableLog: false })

    // 后端已按当前物料过滤：专属模板优先，通用模板作为兜底。
    const specificTemplates = allTemplates.filter(t => !isGeneralInspectionTemplate(t))
    const generalTemplates = allTemplates.filter(isGeneralInspectionTemplate)
    const effectiveTemplates = resolveEffectiveInspectionTemplates([...specificTemplates, ...generalTemplates])
    inspectionTemplates.value = effectiveTemplates

    if (
      effectiveTemplates.length === 1 ||
      (effectiveTemplates.length > 0 && effectiveTemplates.every(isGeneralInspectionTemplate))
    ) {
      const tmpl = effectiveTemplates[0]
      inspectionTemplateId.value = tmpl.id
      inspectionTemplateName.value = tmpl.templateName || ''
      inspectionTemplateSource.value = getTemplateSourceText(tmpl)
      currentTemplateItems.value = getTemplateItems(tmpl)
      if (inspectForm.sampleQuantity == null && !inspectForm.isFullInspection) applyTemplateAql(tmpl)
      if (isGeneralInspectionTemplate(tmpl)) ElMessage.info(`已自动使用来料通用模板: ${tmpl.templateName}`)
    } else if (effectiveTemplates.length > 1) {
      selectTemplateDialogVisible.value = true
    } else {
      inspectionTemplateId.value = null
      inspectionTemplateName.value = ''
      inspectionTemplateSource.value = ''
      currentTemplateItems.value = []
    }
  } catch (error) {
    if (requestId !== inspectionRequestId) return
    console.error('获取检验模板失败:', error)
  }
}

const selectTemplate = async (templateId) => {
  inspectionTemplateId.value = templateId
  const selectedTemplate = inspectionTemplates.value.find(t => t.id === templateId)
  if (selectedTemplate) {
    const templateItems = getTemplateItems(selectedTemplate)
    inspectionTemplateName.value = selectedTemplate.templateName || ''
    inspectionTemplateSource.value = getTemplateSourceText(selectedTemplate)
    currentTemplateItems.value = templateItems
    inspectForm.items = mapInspectionItems(templateItems)
    applyTemplateAql(selectedTemplate)
    await handleAqlChange()
  }
  selectTemplateDialogVisible.value = false
  ElMessage.success('检验模板应用成功')
}

const handleCancelTemplateSelect = () => {
  if (!inspectForm.items || inspectForm.items.length === 0) {
    inspectForm.items = []
    ElMessage.warning('未选择检验模板，不能自动生成检验项')
  }
}

const applyTemplateAql = (tmpl) => {
  if (!tmpl) return
  const isAql = tmpl.isAql ?? tmpl.is_aql
  inspectForm.is_aql = isAql === true || isAql === 1
  if (inspectForm.is_aql) inspectForm.isFullInspection = false
  inspectForm.aqlLevel = inspectForm.is_aql ? normalizeAqlLevel(tmpl.aqlLevel) : null
  inspectForm.aql_standard_id = null
  inspectForm.sampleQuantity = null
  inspectForm.acceptLimit = 0
  inspectForm.rejectLimit = 1
}

// ===== AQL 相关 =====
const handleAqlChange = async (options = {}) => {
  const requestId = ++samplingRequestId
  samplingLoading.value = false
  samplingError.value = ''
  inspectForm.aql_standard_id = null
  inspectForm.sampleQuantity = null
  inspectForm.acceptLimit = 0
  inspectForm.rejectLimit = 1
  if (inspectForm.is_aql) {
    inspectForm.isFullInspection = false
    const batchSize = Number(inspectForm.quantity)
    if (!Number.isFinite(batchSize) || batchSize <= 0) {
      samplingError.value = '检验数量必须为大于 0 的有效数字，才能匹配 AQL 标准。'
      return
    }
    if (!inspectForm.aqlLevel) {
      samplingError.value = '请选择 AQL 级别并匹配抽样标准后再提交检验。'
      return
    }
    if (!Number.isFinite(Number(inspectForm.aqlLevel)) || Number(inspectForm.aqlLevel) <= 0) {
      samplingError.value = 'AQL 应为 0.65、1.0 等数值；GB/T 2828.1 和检验水平 II 是方案信息，请选择实际 AQL。'
      return
    }
    samplingLoading.value = true
    try {
      const res = await qualityApi.calculateAqlSampling({ batchSize, aqlLevel: inspectForm.aqlLevel })
      if (requestId !== samplingRequestId) return
      const unwrappedData = res.data || res
      if (unwrappedData.matched === false) {
        samplingError.value = unwrappedData.message || `未配置覆盖批量 ${batchSize}、AQL ${inspectForm.aqlLevel} 的抽样标准，请先在 AQL 抽样标准库中维护。`
        return
      }
      const data = unwrappedData.data || unwrappedData

      const rawSampleSize = Number(data?.sampleSize ?? data?.sample_size)
      // 自动补匹配旧记录的标准时，保留已经录入的测量值。
      const savedCount = options.preserveMeasurements ? getExistingMeasurementCount(inspectForm.items) : 0
      const sampleSize = Math.min(MAX_INSPECTION_MEASUREMENT_COLUMNS, Math.max(rawSampleSize, savedCount))
      const aqlStandardId = data?.aqlStandardId ?? data?.aql_standard_id ?? data?.id ?? data?.aqlStandard?.id
      if (aqlStandardId && Number.isInteger(rawSampleSize) && rawSampleSize > 0 && rawSampleSize <= batchSize) {
        const acceptLimit = data.acceptLimit ?? data.accept_limit ?? 0
        const rejectLimit = data.rejectLimit ?? data.reject_limit ?? 1
        inspectForm.aql_standard_id = aqlStandardId
        inspectForm.sampleQuantity = rawSampleSize
        inspectForm.acceptLimit = acceptLimit
        inspectForm.rejectLimit = rejectLimit
        currentSampleSize.value = sampleSize
        resizeAllMeasurements(sampleSize)
        const measurementText = savedCount > rawSampleSize ? `保留${sampleSize}个已录入测量位` : `录入前${sampleSize}个样本`
        ElMessage.success(`匹配到 AQL 抽样: n=${rawSampleSize}，${measurementText}，Ac=${acceptLimit}, Re=${rejectLimit}`)
      } else {
        samplingError.value = 'AQL 抽样标准缺少有效的标准编号或抽样数量，请检查标准配置。'
      }
    } catch (err) {
      if (requestId !== samplingRequestId) return
      console.error('AQL计算失败:', err)
      samplingError.value = getApiErrorMessage(err, 'AQL 抽样计算失败，请稍后重试。')
    } finally {
      if (requestId === samplingRequestId) samplingLoading.value = false
    }
  } else {
    currentSampleSize.value = MAX_INSPECTION_MEASUREMENT_COLUMNS
    resizeAllMeasurements(MAX_INSPECTION_MEASUREMENT_COLUMNS)
  }
}

const resizeAllMeasurements = (newSize) => {
  newSize = Math.min(MAX_INSPECTION_MEASUREMENT_COLUMNS, Math.max(1, Number(newSize) || 1))
  if (!inspectForm.items) return
  inspectForm.items.forEach(item => {
    if (!item.measurements || !Array.isArray(item.measurements)) {
      item.measurements = Array(newSize).fill('')
    } else {
      const old = item.measurements
      const newArr = Array(newSize).fill('')
      for (let i = 0; i < Math.min(old.length, newSize); i++) newArr[i] = old[i]
      item.measurements = newArr
    }
  })
}

// ===== 测量值相关 =====
const numericMeasurementPlaceholder = (item) => {
  const rule = parseInspectionStandard(item)
  if (!rule || rule.mode !== 'numeric') return ''
  if (rule.operator === 'gte') return `≥${rule.nominal}`
  if (rule.operator === 'gt') return `>${rule.nominal}`
  if (rule.operator === 'lte') return `≤${rule.nominal}`
  if (rule.operator === 'lt') return `<${rule.nominal}`
  if (rule.operator === 'range' || rule.operator === 'tolerance') {
    return `${rule.lowerBound}~${rule.upperBound}`
  }
  if (rule.operator === 'eq') return `=${rule.nominal}`
  return '实测值'
}

const getItemField = (item, ...names) => {
  for (const name of names) {
    if (item?.[name] !== undefined && item?.[name] !== null && item?.[name] !== '') {
      return item[name]
    }
  }
  return null
}

const mapInspectionItems = (items) => {
  const size = Math.min(
    MAX_INSPECTION_MEASUREMENT_COLUMNS,
    Math.max(currentSampleSize.value, getInspectionMeasurementColumnCount(items, MAX_INSPECTION_MEASUREMENT_COLUMNS))
  )
  currentSampleSize.value = size
  return (items || []).map(item => {
    const normalizedItem = {
      ...item,
      type: getItemField(item, 'type', 'itemType', 'item_type') || 'other',
      itemName: getItemField(item, 'itemName', 'item_name', 'name') || '',
      standard: item.standard || item.criteria || item.requirement || '',
      method: getItemField(item, 'method', 'inspectionMethod', 'inspection_method') || '',
      dimensionValue: getItemField(item, 'dimensionValue', 'dimension_value'),
      toleranceUpper: getItemField(item, 'toleranceUpper', 'tolerance_upper'),
      toleranceLower: getItemField(item, 'toleranceLower', 'tolerance_lower'),
      actualValue: getItemField(item, 'actualValue', 'actual_value'),
      remarks: getItemField(item, 'remarks', 'remark', 'comment') || ''
    }
    const numeric = isNumericInspectionItem(normalizedItem)
    const measurements = normalizeInspectionMeasurements(item)
      .map((value) => numeric
        ? value
        : normalizeQualitativeMeasurementValue(value))
    while (measurements.length < size) measurements.push('')
    if (measurements.length > size) measurements.length = size

    const mapped = {
      ...normalizedItem,
      measurements,
      dimension_value: normalizedItem.dimensionValue,
      tolerance_upper: normalizedItem.toleranceUpper,
      tolerance_lower: normalizedItem.toleranceLower,
      actual_value: normalizedItem.actualValue ?? '',
      result: item.result || '',
      isQualified: item.isQualified ?? item.is_qualified ?? null,
      is_qualified: item.isQualified ?? item.is_qualified ?? null
    }

    // 兼容旧记录：只有 actual_value、没有测量子表时，将单个数值放回第一个输入框。
    if (numeric && measurements.every((value) => value === '') &&
        mapped.actual_value !== '' && mapped.actual_value !== '-') {
      const actualText = String(mapped.actual_value).trim()
      if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(actualText)) {
        mapped.measurements[0] = actualText
      }
    }

    if (numeric && measurements.some((value) => value !== '')) {
      const evaluation = evaluateInspectionMeasurements(mapped, measurements)
      if (evaluation.result || !mapped.result) mapped.result = evaluation.result
    } else if (!numeric && measurements.some((value) => value !== '')) {
      const summary = summarizeQualitativeMeasurements(measurements)
      mapped.actualValue = summary.text
      mapped.actual_value = summary.text
      mapped.result = summary.result
    }

    return mapped
  })
}

const getExistingMeasurementCount = (items) => {
  return getInspectionMeasurementColumnCount(items, 0)
}

const setMeasureInputRef = (el, rowIndex, colIndex) => {
  if (!el) return
  if (!measureInputRefs.value[rowIndex]) measureInputRefs.value[rowIndex] = []
  measureInputRefs.value[rowIndex][colIndex] = el
}

const handleMeasureEnter = (rowIndex, colIndex, event) => {
  event.preventDefault()
  if (!measureInputRefs.value[rowIndex]) return

  let nextRowIndex = rowIndex
  let nextColIndex = colIndex + 1
  if (nextColIndex >= currentSampleSize.value) {
    nextColIndex = 0
    nextRowIndex = rowIndex + 1
    if (nextRowIndex >= measureInputRefs.value.length) nextRowIndex = 0
  }

  const nextInput = measureInputRefs.value[nextRowIndex]?.[nextColIndex]
  if (nextInput) {
    nextTick(() => {
      if (nextInput.$el) {
        const inputElement = nextInput.$el.querySelector('input')
        if (inputElement) { inputElement.focus(); inputElement.select() }
      }
    })
  }
}

const formatMeasureByIndex = (item, index) => {
  if (!isNumericInspectionItem(item)) return
  const value = item.measurements[index]
  if (value === null || value === undefined || value === '') return
  item.measurements[index] = String(value).trim()
}

const calculateAverageValue = (item) => {
  if (!isNumericInspectionItem(item)) {
    handleQualitativeMeasurementChange(item)
    return
  }
  if (!item.measurements) return

  const entered = item.measurements.filter((value) => value !== null && value !== undefined && value !== '')
  if (entered.length === 0) {
    item.actualValue = ''
    item.actual_value = ''
    item.result = ''
    item.isQualified = null
    item.is_qualified = null
    return
  }

  const numericValues = entered
    .map((value) => Number(String(value).trim()))
    .filter((value) => Number.isFinite(value))
  if (numericValues.length === entered.length) {
    const formatValue = (value) => String(Number(value.toFixed(3)))
    item.actualValue = numericValues.length > 1
      ? `${formatValue(Math.min(...numericValues))}-${formatValue(Math.max(...numericValues))}`
      : String(entered[0]).trim()
    item.actual_value = item.actualValue
  } else {
    item.actualValue = entered.map((value) => String(value).trim()).join(' / ')
    item.actual_value = item.actualValue
  }

  item._averageValue = numericValues.length > 0
    ? numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length
    : null
  checkNumericStandard(item)
}

const checkNumericStandard = (item) => {
  if (!isNumericInspectionItem(item)) return
  const values = item.measurements || []
  const entered = values.filter((value) => value !== null && value !== undefined && String(value).trim() !== '')
  if (entered.length === 0) {
    item.result = ''
    item.isQualified = null
    item.is_qualified = null
    return
  }

  const evaluation = evaluateInspectionMeasurements(item, entered)
  if (evaluation.evaluations.some((entry) => entry.value === null)) {
    item.result = ''
    item.isQualified = null
    item.is_qualified = null
    return
  }

  // 没有边界的旧尺寸项允许录入数值，但仍由检验员在“结果”列确认。
  if (evaluation.evaluations.some((entry) => entry.qualified === null)) return

  // The measurement slots are not the complete AQL sample. They only determine
  // this item's measurement result, never the lot's Ac/Re acceptance decision.
  const result = evaluation.result
  item.result = result
  item.isQualified = result === 'passed' ? true : result === 'failed' ? false : null
  item.is_qualified = item.isQualified
}

const handleQualitativeMeasurementChange = (item) => {
  const summary = summarizeQualitativeMeasurements(item.measurements)
  item.actualValue = summary.text
  item.actual_value = summary.text
  item.result = summary.result
  item.isQualified = summary.result === 'passed' ? true : summary.result === 'failed' ? false : null
  item.is_qualified = item.isQualified
}

// 定性检验项选择“合格”时，默认所有测量位均为通过。
// 数值型检验项仍需保留实际数值，避免用 √ 覆盖数值标准判定。
const handleResultChange = (item) => {
  if (!item || item.result !== 'passed' || isNumericInspectionItem(item)) return

  item.measurements = Array.from({ length: currentSampleSize.value }, () => '√')
  handleQualitativeMeasurementChange(item)
}

// ===== 数量计算 =====
const handleQualifiedQuantityChange = () => {
  const totalQuantity = parseFloat(inspectForm.quantity) || 0
  const qualifiedQuantity = parseFloat(inspectForm.qualifiedQuantity) || 0
  if (qualifiedQuantity > totalQuantity) {
    ElMessage.warning('合格数量不能超过检验数量')
    inspectForm.qualifiedQuantity = totalQuantity
    inspectForm.unqualifiedQuantity = 0
    return
  }
  inspectForm.unqualifiedQuantity = (totalQuantity - qualifiedQuantity).toFixed(2)
}

// ===== 提交检验 =====
const submitInspection = async () => {
  if (!inspectFormRef.value) return
  if (inspectionLoading.value) return
  if (submitting.value) { ElMessage.warning('正在提交中，请勿重复操作'); return }
  if (samplingLoading.value) { ElMessage.warning('AQL 抽样计算中，请稍候'); return }
  if (inspectForm.is_aql && !inspectForm.aql_standard_id) {
    ElMessage.warning(samplingError.value || '请先匹配有效的 AQL 抽样标准再提交检验。')
    return
  }
  submitting.value = true

  try {
    await inspectFormRef.value.validate()

    // 提交前再计算一次，确保最后一个输入框失焦前的值也参与判定。
    inspectForm.items.forEach((item) => {
      if (isNumericInspectionItem(item)) checkNumericStandard(item)
      else handleQualitativeMeasurementChange(item)
    })

    const finalValidation = validateInspectionItems(inspectForm.items)
    if (!finalValidation.valid) {
      ElMessage.warning(finalValidation.message)
      submitting.value = false
      return
    }

    const good = Number(inspectForm.qualifiedQuantity)
    const bad = Number(inspectForm.unqualifiedQuantity)
    const quantity = Number(inspectForm.quantity)
    if (!(quantity > 0) || good < 0 || bad < 0 || Math.abs(good + bad - quantity) > 0.000001) {
      ElMessage.warning('合格与不合格数量必须等于检验数量')
      return
    }
    if (bad === 0 && calculateInspectionStatus(inspectForm.items) !== 'passed') {
      ElMessage.warning('存在不合格项目，请核实不合格数量')
      return
    }
    const status = bad === 0 ? 'passed' : good > 0 ? 'partial' : 'failed'

    const submitData = {
      id: inspectForm.id,
      inspection_no: inspectForm.inspectionNo,
      items: inspectForm.items.map(item => {
        const mapped = { ...item }
        if (item.measurements && Array.isArray(item.measurements)) {
          const isNumeric = isNumericInspectionItem(item)
          item.measurements.forEach((val, idx) => {
            mapped[`measure_${idx + 1}`] = isNumeric && val !== '' && val !== null && val !== undefined
              ? val
              : null
          })
          mapped.measurements = item.measurements.map((value, index) => ({
            sample_no: index + 1,
            measured_value: value === '' || value === null || value === undefined ? null : value
          }))
        }
        delete mapped._averageValue
        return mapped
      }),
      quantity: inspectForm.quantity,
      qualifiedQuantity: parseFloat(inspectForm.qualifiedQuantity) || 0,
      unqualifiedQuantity: parseFloat(inspectForm.unqualifiedQuantity) || 0,
      inspectorName: inspectForm.inspectorName,
      inspectorId: authStore.userId,
      template_id: inspectionTemplateId.value || currentInspectionData.value?.templateId || null,
      actual_date: dayjs(inspectForm.inspectionDate).format('YYYY-MM-DD'),
      note: inspectForm.note,
      attachments: inspectForm.attachments.map((attachment) => attachment.url || attachment.fileUrl).filter(Boolean),
      status,
      is_aql: inspectForm.is_aql,
      isFullInspection: inspectForm.isFullInspection,
      aql_standard_id: inspectForm.aql_standard_id,
      aqlLevel: inspectForm.aqlLevel,
      sampleQuantity: inspectForm.sampleQuantity,
      accept_limit: inspectForm.acceptLimit,
      reject_limit: inspectForm.rejectLimit
    }

    const response = await qualityApi.updateIncomingInspection(submitData.id, submitData)
    const resultData = response?.data || {}
    const isOutsourcedReceipt = currentInspectionData.value?.sourceType === 'outsourced_receipt'

    ElMessage.success('检验提交成功')

    // 根据结果处理
    const receiptAutoCreated = resultData.receiptAutoCreated === true
    if (status === 'passed') {
      if (isOutsourcedReceipt) ElMessage.success('委外来料检验已完成，请返回委外入库单确认入库（仅合格数量入库）')
      else if (receiptAutoCreated) ElMessage.success('系统已自动创建采购入库单')
      else ElMessage.warning('检验已提交，但后端未返回入库单创建结果，请刷新后确认')
    } else if (status === 'partial') {
      if (isOutsourcedReceipt) {
        ElMessage.success('委外来料检验已完成，合格数量可在委外入库单确认入库；不合格数量已进入质量闭环')
      } else if (receiptAutoCreated) {
        ElMessage.success('系统已自动创建采购入库单（仅合格部分）')
      } else {
        ElMessage.warning('检验已提交，但后端未返回入库单创建结果，请刷新后确认')
      }
      await handlePartialNonconformingOnly(submitData.id, submitData.unqualifiedQuantity)
    } else if (status === 'failed') {
      await handleFailedInspectionResult(submitData.id, submitData.unqualifiedQuantity)
    }

    dialogVisible.value = false
    emit('success')
  } catch (error) {
    console.error('检验提交失败:', error)
    ElMessage.error(`检验提交失败：${getApiErrorMessage(error, '请稍后重试')}`)
  } finally {
    submitting.value = false
  }
}

// ===== 后续流程引导 =====
const handleFailedInspectionResult = async (inspectionId, unqualifiedQty) => {
  try {
    await ElMessageBox.alert(
      `检验完成,全部不合格(${unqualifiedQty})！\n\n系统已自动创建不合格品记录,请选择处理方式：\n• 退货 - 退回供应商\n• 换货 - 要求供应商更换合格品\n• 让步接收 - 降级使用或特殊处理\n• 报废 - 直接报废处理\n\n是否前往不合格品管理页面进行处理?`,
      '全部不合格 - 需要处理', { confirmButtonText: '前往处理', cancelButtonText: '稍后处理', type: 'error', showCancelButton: true }
    ).then(() => { router.push({ path: '/quality/nonconforming', query: { inspection_id: inspectionId } }) })
  } catch (error) {
    if (error === 'cancel') ElMessage.warning('请记得及时处理不合格品,避免影响生产')
  }
}

const handlePartialNonconformingOnly = async (inspectionId, unqualifiedQty) => {
  try {
    await ElMessageBox.confirm(
      `不合格品(${unqualifiedQty})需要处理，是否前往不合格品管理页面?`,
      '提示', { confirmButtonText: '前往处理', cancelButtonText: '稍后处理', type: 'info' }
    )
    router.push({ path: '/quality/nonconforming', query: { inspection_id: inspectionId } })
  } catch {
    ElMessage.info('请记得及时处理不合格品')
  }
}
</script>

<style scoped>
.inspection-items { width: 100%; max-width: 100%; overflow-x: auto; }

.measurement-control { width: 58px; }
:deep(.measurement-control .el-input__wrapper),
:deep(.measurement-choice .el-select__wrapper) { padding-left: 6px; padding-right: 6px; }
:deep(.measurement-choice .el-select__selection) { justify-content: center; }
:deep(.measurement-choice--passed .el-select__selected-item) { color: var(--el-color-success); font-weight: 700; }
:deep(.measurement-choice--failed .el-select__selected-item) { color: var(--el-color-danger); font-weight: 700; }

.average-value-display { text-align: center; font-weight: bold; font-size: 13px; }
.average-value-display .value-passed { color: var(--color-success); }
.average-value-display .value-failed { color: var(--color-danger); }

/* 结果选择器样式 */
:deep(.result-select-passed .el-input__wrapper) { background-color: var(--ds-blue-bg) !important; border-color: var(--color-success) !important; box-shadow: 0 0 0 1px var(--color-success) inset !important; }
:deep(.result-select-passed .el-input__inner) { color: var(--color-success) !important; font-weight: var(--font-weight-bold) !important; }
:deep(.result-select-passed.el-select .el-input.is-focus .el-input__wrapper) { box-shadow: 0 0 0 1px var(--color-success) inset !important; }
:deep(.result-select-failed .el-input__wrapper) { background-color: var(--ds-red-bg) !important; border-color: var(--color-danger) !important; box-shadow: 0 0 0 1px var(--color-danger) inset !important; }
:deep(.result-select-failed .el-input__inner) { color: var(--color-danger) !important; font-weight: var(--font-weight-bold) !important; }
:deep(.result-select-failed.el-select .el-input.is-focus .el-input__wrapper) { box-shadow: 0 0 0 1px var(--color-danger) inset !important; }
</style>
