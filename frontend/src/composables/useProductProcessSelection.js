import { ref } from 'vue'
import { baseDataApi } from '@/api/baseData'
import { parseListData } from '@/utils/responseParser'

/** Keep a task's fixed version when the current product version changes. */
export const useProductProcessSelection = (formData) => {
  const processTemplateList = ref([])
  const processTemplateLoading = ref(false)
  const selectedTemplate = ref(null)
  let requestSequence = 0

  const invalidateProcessTemplates = () => {
    requestSequence += 1
    processTemplateLoading.value = false
  }
  const applyProcessSelection = (selection, form = formData.value) => {
    processTemplateList.value = selection?.list || []
    selectedTemplate.value = selection?.selected || null
    form.processTemplateId = selection?.templateId
  }

  const fetchProductProcessTemplates = async (productId, {
    preserveId = null, preserveSelection = false, commit = true, isCurrent = () => true,
  } = {}) => {
    const sequence = ++requestSequence
    const form = formData.value
    const canApply = () => sequence === requestSequence && isCurrent() && (!commit || formData.value === form)
    if (commit) {
      processTemplateList.value = []
      selectedTemplate.value = null
      if (!preserveId) form.processTemplateId = undefined
    }
    processTemplateLoading.value = false
    if (!productId) return { list: [], selected: null, templateId: undefined }
    processTemplateLoading.value = true
    try {
      const response = await baseDataApi.getProcessTemplates({ productId, status: 1, pageSize: 100 })
      if (!canApply()) return
      const active = parseListData(response, { enableLog: false }).filter(template =>
        Number(template.productId) === Number(productId) && Number(template.status) === 1
      )
      let current = active.find(template => Number(template.id) === Number(preserveId))
      if (preserveId && !current) {
        const detailResponse = await baseDataApi.getProcessTemplate(preserveId)
        if (!canApply()) return
        const detail = detailResponse.data
        if (Number(detail?.productId) === Number(productId)) current = detail
      }
      if (!canApply()) return
      const list = current && !active.some(template => Number(template.id) === Number(current.id))
        ? [current, ...active]
        : active
      const selected = preserveId || preserveSelection ? current : active[0]
      // Even a missing historical version must not silently select another route.
      const selection = { list, selected: selected || null, templateId: preserveId || selected?.id || undefined }
      if (commit) applyProcessSelection(selection, form)
      return selection
    } finally {
      if (sequence === requestSequence) processTemplateLoading.value = false
    }
  }

  const selectProcessTemplate = (id) => {
    selectedTemplate.value = processTemplateList.value.find(template => Number(template.id) === Number(id)) || null
  }

  return { processTemplateList, processTemplateLoading, selectedTemplate, fetchProductProcessTemplates, selectProcessTemplate, applyProcessSelection, invalidateProcessTemplates }
}
