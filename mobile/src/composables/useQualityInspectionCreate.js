import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { showToast, showLoadingToast, closeToast } from 'vant'
import { qualityApi } from '@/api'
import { extractApiList, extractApiData, extractApiTotal } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { usePageRequestScope } from '@/composables/usePageRequestScope'

/** Shared inspection selection and write ownership; source queries stay with each page. */
export function useQualityInspectionCreate({
  inspectionType,
  fetchSources,
  createInspection,
  successMessage,
  errorContext,
  initialFields = {},
  buildExtraPayload = () => ({}),
  listPath = '/quality/' + inspectionType
}) {
  const router = useRouter()

  // 表单数据（纯 camel，后端 qualityInspectionMap.fromApi）
  const form = ref({
    batchNo: '',
    productName: '',
    productCode: '',
    productSpecs: '',
    referenceNo: '',
    quantity: '',
    unit: '件',
    plannedDate: '',
    note: '',
    ...initialFields
  })

  const sourceOptions = ref([])
  const templateOptions = ref([])
  const templateName = ref('')
  const showSourcePicker = ref(false)
  const showTemplatePicker = ref(false)
  const showDatePicker = ref(false)
  const submitting = ref(false)
  const submitCompleted = ref(false)
  let navigationTimer
  let toastVisible = false

  const cancelNavigation = () => {
    if (navigationTimer !== undefined) clearTimeout(navigationTimer)
    navigationTimer = undefined
  }
  const closePageToast = () => {
    if (!toastVisible) return
    toastVisible = false
    closeToast()
  }
  const notify = (message) => {
    showToast(message)
    toastVisible = true
  }
  const requests = usePageRequestScope({
    onLeave: () => {
      showSourcePicker.value = false
      showTemplatePicker.value = false
      showDatePicker.value = false
      cancelNavigation()
      closePageToast()
      // The request is still running. Its lock is released only when it settles.
    }
  })

  const closeSources = () => {
    requests.invalidate('sources')
    showSourcePicker.value = false
  }
  const closeTemplates = () => {
    requests.invalidate('templates')
    requests.invalidate('template')
    showTemplatePicker.value = false
  }
  const onSourcePickerChange = (visible) => {
    if (!visible) closeSources()
  }
  const onTemplatePickerChange = (visible) => {
    if (!visible) closeTemplates()
  }

  const openSources = async () => {
    if (submitting.value || submitCompleted.value) return
    const isCurrent = requests.start('sources')
    if (!isCurrent()) return
    try {
      const response = await fetchSources({ pageSize: 100 })
      if (!isCurrent()) return
      const tasks = [...extractApiList(response)]
      const total = extractApiTotal(response, tasks.length)
      for (let page = 2; tasks.length < total; page++) {
        const nextResponse = await fetchSources({ pageSize: 100, page })
        if (!isCurrent()) return
        const next = extractApiList(nextResponse)
        if (!next.length) break
        tasks.push(...next)
      }
      sourceOptions.value = tasks.map((task) => ({
        text: (task.code || task.taskNo) + ' · ' + (task.productName || task.materialName || '') + ((task.specification || task.productSpecs) ? ` (${task.specification || task.productSpecs})` : ''),
        value: task.id,
        task
      }))
      if (!sourceOptions.value.length) {
        notify('暂无可用生产任务')
        return
      }
      showSourcePicker.value = true
    } catch (error) {
      if (isCurrent()) notify(getApiErrorMessage(error, '生产任务加载失败'))
    }
  }

  const loadTemplates = async (productId, isCurrent) => {
    try {
      const response = await qualityApi.getInspectionTemplates({
        materialType: productId,
        inspectionType,
        status: 'active',
        includeGeneral: true,
        pageSize: 100
      })
      if (!isCurrent()) return
      templateOptions.value = extractApiList(response).map((template) => ({
        text: template.name || template.templateName,
        value: template.id
      }))
      if (!templateOptions.value.some((option) => option.value === form.value.templateId)) {
        form.value.templateId = null
        templateName.value = ''
      }
      if (!templateOptions.value.length) {
        notify('未找到适用的检验模板，请先维护检验项目')
      } else {
        showTemplatePicker.value = true
      }
    } catch (error) {
      if (isCurrent()) notify(getApiErrorMessage(error, '检验模板加载失败'))
    }
  }

  const openTemplates = async () => {
    if (submitting.value || submitCompleted.value) return
    const isCurrent = requests.start('templates')
    if (!isCurrent()) return
    if (!form.value.productId) {
      notify('请先选择生产任务')
      return
    }
    requests.invalidate('template')
    showTemplatePicker.value = false
    await loadTemplates(form.value.productId, isCurrent)
  }

  const selectSource = async ({ selectedOptions }) => {
    if (submitting.value || submitCompleted.value) return
    const task = selectedOptions?.[0]?.task
    if (!task) return
    const isCurrent = requests.start('templates')
    if (!isCurrent()) return
    requests.invalidate('sources')
    requests.invalidate('template')
    const productId = task.productId || task.materialId
    Object.assign(form.value, {
      referenceId: task.id,
      referenceNo: task.code || task.taskNo,
      productId,
      productName: task.productName || task.materialName,
      productCode: task.productCode || task.materialCode || '',
      productSpecs: task.productSpecs || task.specification || task.specs || '',
      batchNo: task.batchNo || form.value.batchNo,
      unit: task.unit || '件',
      quantity: task.completedQuantity || task.quantity || '',
      templateId: null
    })
    templateName.value = ''
    templateOptions.value = []
    showSourcePicker.value = false
    showTemplatePicker.value = false
    await loadTemplates(productId, isCurrent)
  }

  const selectTemplate = async ({ selectedOptions }) => {
    if (submitting.value || submitCompleted.value) return
    const selected = selectedOptions?.[0]
    const option = templateOptions.value.find((candidate) => candidate.value === selected?.value)
    if (!option) return
    const isCurrent = requests.start('template')
    if (!isCurrent()) return
    form.value.templateId = null
    templateName.value = ''
    try {
      const response = await qualityApi.getInspectionTemplate(option.value)
      if (!isCurrent()) return
      const template = extractApiData(response, null)
      if (!(template?.items || template?.inspectionItems || []).length) {
        notify('模板没有检验项目，请先维护')
        return
      }
      form.value.templateId = option.value
      templateName.value = option.text
      closeTemplates()
    } catch (error) {
      if (isCurrent()) notify(getApiErrorMessage(error, '检验模板加载失败'))
    }
  }

  // 当前日期
  const today = new Date()
  const currentDate = ref([
    today.getFullYear().toString(),
    (today.getMonth() + 1).toString().padStart(2, '0'),
    today.getDate().toString().padStart(2, '0')
  ])

  const openDatePicker = () => {
    if (submitting.value || submitCompleted.value || !requests.start('date')()) return
    showDatePicker.value = true
  }
  const onDateConfirm = ({ selectedValues }) => {
    if (submitting.value || submitCompleted.value || !requests.start('date')()) return
    form.value.plannedDate = selectedValues.join('-')
    showDatePicker.value = false
  }
  const returnToList = () => {
    if (!requests.start('navigation')()) return
    cancelNavigation()
    router.replace(listPath)
  }

  const onSubmit = async () => {
    if (submitting.value || submitCompleted.value) return
    const isCurrent = requests.start('submit')
    if (!isCurrent()) return
    if (!Number.isFinite(Number(form.value.quantity)) || Number(form.value.quantity) <= 0) {
      notify('检验数量必须大于0')
      return
    }
    if (!form.value.referenceId || !form.value.productId) {
      notify('请选择有效的生产任务和产品')
      return
    }
    if (!form.value.templateId) {
      notify('请选择适用的检验模板')
      return
    }
    closeSources()
    closeTemplates()
    requests.invalidate('date')
    showDatePicker.value = false
    submitting.value = true
    showLoadingToast({ message: '提交中...', forbidClick: true })
    toastVisible = true

    try {
      const data = {
        referenceId: form.value.referenceId,
        productId: form.value.productId,
        sourceType: 'production',
        templateId: form.value.templateId,
        inspectionType,
        batchNo: form.value.batchNo,
        productName: form.value.productName,
        productCode: form.value.productCode,
        referenceNo: form.value.referenceNo || undefined,
        ...buildExtraPayload(form.value),
        quantity: Number(form.value.quantity),
        unit: form.value.unit,
        plannedDate: form.value.plannedDate,
        note: form.value.note || undefined,
        status: 'pending'
      }

      await createInspection(data)
      // Remember a confirmed write even if its original page activation has ended.
      submitCompleted.value = true
      if (!isCurrent()) return
      closePageToast()
      notify(successMessage)
      navigationTimer = setTimeout(() => {
        navigationTimer = undefined
        if (isCurrent()) router.replace(listPath)
      }, 500)
    } catch (error) {
      if (!isCurrent()) return
      closePageToast()
      console.error(errorContext + ':', error)
      notify(getApiErrorMessage(error, '创建失败，请重试'))
    } finally {
      submitting.value = false
    }
  }

  return {
    form,
    sourceOptions,
    templateOptions,
    templateName,
    showSourcePicker,
    showTemplatePicker,
    showDatePicker,
    submitting,
    submitCompleted,
    currentDate,
    openSources,
    openTemplates,
    selectSource,
    selectTemplate,
    closeSources,
    closeTemplates,
    onSourcePickerChange,
    onTemplatePickerChange,
    openDatePicker,
    onDateConfirm,
    returnToList,
    onSubmit
  }
}
