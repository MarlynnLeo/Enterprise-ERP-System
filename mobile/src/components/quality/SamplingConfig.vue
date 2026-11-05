<template>
  <CellGroup inset title="检验方式与抽样依据">
    <Cell title="全数检验">
      <template #right-icon>
        <Switch
          :model-value="!!inspection.isFullInspection"
          :disabled="!editable"
          size="24"
          @update:model-value="setFull"
        />
      </template>
    </Cell>
    <Field
      v-if="!inspection.isFullInspection"
      label="AQL标准"
      :model-value="inspection.aqlStandardName || inspection.samplingPlan || ''"
      readonly
      :is-link="editable"
      placeholder="请选择抽样标准"
      @click="openAql"
    />
    <Cell
      title="抽样数量"
      :value="
        inspection.isFullInspection ? inspection.quantity : (inspection.sampleQuantity ?? '未配置')
      "
    />
    <Cell
      v-if="!inspection.isFullInspection"
      title="接收 / 拒收数"
      :value="
        'Ac=' +
        (inspection.acceptLimit ?? '未配置') +
        ' / Re=' +
        (inspection.rejectLimit ?? '未配置')
      "
    />
    <Popup :show="showPicker" position="bottom" round @update:show="onPickerChange">
      <Picker title="选择AQL标准" :columns="options" @confirm="selectAql" @cancel="closePicker" />
    </Popup>
  </CellGroup>
</template>
<script setup>
  import { ref, watch } from 'vue'
  import { CellGroup, Cell, Field, Switch, Popup, Picker, showToast } from 'vant'
  import { qualityApi } from '@/api'
  import { usePageRequestScope } from '@/composables/usePageRequestScope'
  import { useQualityInspectionSession } from '@/composables/useQualityInspectionDetailActions'
  import { extractApiList, extractApiTotal } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'

  const props = defineProps({ inspection: { type: Object, required: true }, editable: Boolean })
  const emit = defineEmits(['update:inspection'])
  const showPicker = ref(false)
  const options = ref([])
  const { currentSession, ownsSession, watchSession } = useQualityInspectionSession()
  let pickerIsCurrent = null
  const closePicker = () => {
    requests.invalidate('aql')
    showPicker.value = false
    options.value = []
    pickerIsCurrent = null
  }
  const requests = usePageRequestScope({
    onResume: () => {
      isPageCurrent = requests.start('page')
    },
    onLeave: closePicker
  })
  let isPageCurrent = requests.start('page')
  const canEdit = () => isPageCurrent() && props.editable && ownsSession(currentSession())
  const onPickerChange = (visible) => {
    if (!visible) closePicker()
  }
  watch(
    () => [
      props.inspection.id,
      Number(props.inspection.quantity),
      props.inspection.isFullInspection,
      props.editable
    ],
    closePicker,
    { flush: 'sync' }
  )
  watchSession(closePicker)

  const setFull = (value) => {
    if (!canEdit()) return
    closePicker()
    emit('update:inspection', { ...props.inspection, isFullInspection: value, isAql: !value })
  }

  const openAql = async () => {
    if (!canEdit() || props.inspection.isFullInspection) return
    closePicker()
    const isCurrent = requests.start('aql')
    const owner = currentSession()
    const recordId = String(props.inspection.id ?? '')
    const quantity = Number(props.inspection.quantity)
    const canApply = () =>
      isCurrent() &&
      ownsSession(owner) &&
      canEdit() &&
      String(props.inspection.id ?? '') === recordId &&
      Number(props.inspection.quantity) === quantity &&
      !props.inspection.isFullInspection
    if (!canApply()) return
    try {
      const response = await qualityApi.getAqlStandards({ status: 'active', pageSize: 100 })
      if (!canApply()) return
      const rules = [...extractApiList(response)]
      const total = extractApiTotal(response, rules.length)
      for (let page = 2; rules.length < total; page++) {
        const nextResponse = await qualityApi.getAqlStandards({
          status: 'active',
          pageSize: 100,
          page
        })
        if (!canApply()) return
        const next = extractApiList(nextResponse)
        if (!next.length) break
        rules.push(...next)
      }
      options.value = rules
        .filter(
          (rule) =>
            (Number(rule.batchMin) <= quantity ||
              (quantity === 1 && Number(rule.batchMin) === 2)) &&
            Number(rule.batchMax) >= quantity
        )
        .map((standard) => ({
          text:
            standard.name +
            ' · n=' +
            Math.min(Number(standard.sampleSize), quantity) +
            ' Ac=' +
            standard.acceptLimit +
            '/Re=' +
            standard.rejectLimit,
          value: standard.id,
          standard
        }))
      if (!options.value.length) {
        showToast('当前批量没有适用的 AQL 标准，请先维护')
        return
      }
      pickerIsCurrent = canApply
      showPicker.value = true
    } catch (error) {
      if (canApply()) showToast(getApiErrorMessage(error, '抽样标准加载失败'))
    }
  }

  const selectAql = ({ selectedOptions }) => {
    if (!canEdit() || !showPicker.value || !pickerIsCurrent?.()) return
    const selected = selectedOptions?.[0]
    const option = options.value.find((item) => item.value === selected?.value)
    const rule = option?.standard
    if (!rule) return
    const value = {
      ...props.inspection,
      isFullInspection: false,
      isAql: true,
      aqlStandardId: rule.id,
      aqlStandardName: rule.name,
      sampleQuantity: Math.min(Number(rule.sampleSize), Number(props.inspection.quantity)),
      aqlLevel: rule.aqlLevel,
      acceptLimit: rule.acceptLimit,
      rejectLimit: rule.rejectLimit
    }
    closePicker()
    emit('update:inspection', value)
  }
</script>
