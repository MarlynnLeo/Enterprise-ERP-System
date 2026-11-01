<template>
  <div class="create-page">
    <NavBar title="新建现金交易" left-arrow @click-left="router.back()" />

    <VanForm class="form-body" @submit="submitForm" :disabled="submitting || submitted" :inert="submitting || submitted">
      <CellGroup inset title="交易信息">
        <Field :model-value="typeText" label="交易类型" readonly is-link @click="!submitting && !submitted && (showTypeSheet = true)" />
        <Field :model-value="categoryText" label="交易分类" readonly is-link @click="!submitting && !submitted && (showCategorySheet = true)" />
        <Field v-model="form.transactionDate" label="交易日期" type="date" :rules="[{ required: true, message: '请选择交易日期' }]" />
        <Field v-model="form.amount" label="金额" type="number" placeholder="请输入金额" :rules="[{ required: true, message: '请输入金额' }]" />
        <Field v-model="form.counterparty" label="交易对方" placeholder="选填" />
        <Field v-model="form.referenceNumber" label="凭证号" placeholder="选填" />
        <Field v-model="form.description" label="交易说明" type="textarea" rows="3" autosize placeholder="请输入交易说明" :rules="[{ required: true, message: '请输入交易说明' }]" />
      </CellGroup>

      <CellGroup inset title="辅助核算">
        <Cell v-if="optionsLoading" title="正在加载辅助核算选项…" role="status" />
        <template v-else-if="optionsError">
          <Cell :title="optionsError" />
          <VanButton block plain @click="loadCashOptions">重新加载</VanButton>
        </template>
        <template v-else-if="cashOptions">
          <Cell :title="auxiliaryHint" />
          <Field v-for="field in auxiliaryFields" :key="field.key"
            :model-value="auxiliaryText(field)" :label="field.label" readonly is-link
            :required="auxiliaryRequired(field.flag)" :placeholder="`选择${field.label}`"
            :rules="[{ validator: () => !auxiliaryRequired(field.flag) || Boolean(form[field.key]), message: `请选择${field.label}` }]"
            @click="openAuxiliarySheet(field)" />
          <Field v-model="form.projectName" label="项目名称" maxlength="200" placeholder="填写实际项目名称"
            :required="auxiliaryRequired('hasProject')"
            :rules="[{ validator: value => !auxiliaryRequired('hasProject') || Boolean(String(value || '').trim()), message: '请填写项目名称' }]" />
        </template>
      </CellGroup>

      <div class="submit-bar">
        <VanButton round block type="primary" native-type="submit" :loading="submitting" :disabled="!auxiliaryReady || submitted" v-permission="'finance:cash:create'">保存交易</VanButton>
      </div>
    </VanForm>

    <ActionSheet v-model:show="showTypeSheet" :actions="typeActions" cancel-text="取消" close-on-click-action @select="selectType" />
    <ActionSheet v-model:show="showCategorySheet" :actions="categoryActions" cancel-text="取消" close-on-click-action @select="selectCategory" />
    <ActionSheet v-model:show="showAuxiliarySheet" :title="`选择${activeAuxiliaryField?.label || ''}`" :actions="auxiliaryActions" cancel-text="取消" close-on-click-action @select="selectAuxiliary" />
  </div>
</template>

<script setup>
  import { extractApiData } from '@/utils/apiHelper'
  import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
  import { useRouter } from 'vue-router'
  import { ActionSheet, Button as VanButton, Cell, CellGroup, Field, Form as VanForm, NavBar, showToast } from 'vant'
  import { financeApi } from '@/api'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import dayjs from 'dayjs'
  import { validSettlementAmount } from '@/utils/financeCurrency'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
  import { useAuthStore } from '@/stores/auth'

  const router = useRouter()
  const auth = useAuthStore()
  const submitting = ref(false)
  const submitted = ref(false)
  const showTypeSheet = ref(false)
  const showCategorySheet = ref(false)
  const showAuxiliarySheet = ref(false)
  const activeAuxiliaryField = ref(null)
  const cashOptions = ref(null)
  const optionsLoading = ref(false)
  const optionsError = ref('')
  let optionsSequence = 0
  let disposed = false
  onBeforeUnmount(() => { disposed = true; optionsSequence += 1 })

  const form = reactive({
    type: 'income',
    category: 'sales',
    transactionDate: dayjs().format('YYYY-MM-DD'),
    amount: '',
    counterparty: '',
    description: '',
    referenceNumber: '',
    departmentId: null,
    costCenterId: null,
    employeeId: null,
    employeeSource: null,
    customerId: null,
    supplierId: null,
    projectName: ''
  })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })

  const auxiliaryFields = [
    { key: 'departmentId', label: '部门', flag: 'hasDepartment', options: 'departments', name: 'departmentName' },
    { key: 'costCenterId', label: '成本中心', options: 'costCenters', name: 'costCenterName' },
    { key: 'employeeId', label: '员工', flag: 'hasEmployee', options: 'employees', name: 'realName' },
    { key: 'customerId', label: '客户', flag: 'hasCustomer', options: 'customers', name: 'customerName' },
    { key: 'supplierId', label: '供应商', flag: 'hasSupplier', options: 'suppliers', name: 'supplierName' }
  ]
  const selectedCashAccounts = computed(() => {
    const accounts = cashOptions.value?.accounts
    const contra = form.type === 'income'
      ? accounts?.income?.[form.category === 'sales' ? 'sales' : 'otherIncome']
      : accounts?.expense?.default
    return [accounts?.cash, contra]
  })
  const auxiliaryReady = computed(() => !optionsLoading.value && !optionsError.value && selectedCashAccounts.value.every(account => account?.id))
  const auxiliaryRequired = flag => Boolean(flag) && selectedCashAccounts.value.some(account => [true, 1, '1', 'true'].includes(account?.[flag]))
  const auxiliaryHint = computed(() => {
    if (!auxiliaryReady.value) return '当前现金或对方科目未配置，请联系财务管理员检查科目映射。'
    const required = [...auxiliaryFields, { label: '项目名称', flag: 'hasProject' }]
      .filter(field => auxiliaryRequired(field.flag)).map(field => field.label)
    return required.length ? `当前科目要求填写：${required.join('、')}。` : '当前科目无必填辅助项，可按实际业务选填。'
  })
  const auxiliaryOptionLabel = (option, field) => option[field.name] || option.name || option.username || option.code || `#${option.id}`
  const auxiliaryText = field => {
    const option = cashOptions.value?.[field.options]?.find(item => String(item.id) === String(form[field.key]))
    return option ? auxiliaryOptionLabel(option, field) : ''
  }
  const auxiliaryActions = computed(() => {
    const field = activeAuxiliaryField.value
    if (!field) return []
    return [
      { name: '清空选择', value: null },
      ...(cashOptions.value?.[field.options] || []).map(option => ({ name: auxiliaryOptionLabel(option, field), value: option.id, employeeSource: option.employeeSource || 'user' }))
    ]
  })
  const openAuxiliarySheet = field => {
    if (submitting.value || submitted.value || disposed || !auxiliaryReady.value) return
    activeAuxiliaryField.value = field
    showAuxiliarySheet.value = true
  }
  const selectAuxiliary = action => {
    if (submitting.value || submitted.value || disposed || !activeAuxiliaryField.value) return
    form[activeAuxiliaryField.value.key] = action.value
    if (activeAuxiliaryField.value.key === 'employeeId') form.employeeSource = action.value ? action.employeeSource : null
    showAuxiliarySheet.value = false
  }
  const loadCashOptions = async () => {
    const sequence = ++optionsSequence
    optionsLoading.value = true
    optionsError.value = ''
    cashOptions.value = null
    try {
      const response = await financeApi.getCashTransactionOptions()
      if (disposed || sequence !== optionsSequence) return
      const data = extractApiData(response, {})
      if (!data?.accounts || !['departments', 'costCenters', 'employees', 'customers', 'suppliers'].every(key => Array.isArray(data[key]))) {
        throw new Error('现金辅助核算选项不完整，请重新加载')
      }
      cashOptions.value = data
    } catch (error) {
      if (disposed || sequence !== optionsSequence) return
      optionsError.value = getApiErrorMessage(error, '加载现金辅助核算选项失败，请重试')
    } finally {
      if (!disposed && sequence === optionsSequence) optionsLoading.value = false
    }
  }
  onMounted(loadCashOptions)

  const typeActions = [
    { name: '收入', value: 'income' },
    { name: '支出', value: 'expense' }
  ]

  const categoryOptions = {
    income: [
      { name: '销售收入', value: 'sales' },
      { name: '其他收入', value: 'other_income' }
    ],
    expense: [
      { name: '办公支出', value: 'office' },
      { name: '差旅支出', value: 'travel' },
      { name: '餐饮支出', value: 'meal' },
      { name: '其他支出', value: 'other_expense' }
    ]
  }

  const categoryActions = computed(() => categoryOptions[form.type])
  const typeText = computed(() => typeActions.find((item) => item.value === form.type)?.name)
  const categoryText = computed(() => categoryActions.value.find((item) => item.value === form.category)?.name)

  watch(
    () => form.type,
    () => {
      if (!categoryActions.value.some((item) => item.value === form.category)) {
        form.category = categoryActions.value[0].value
      }
    }
  )

  const selectType = (action) => {
    if (submitting.value || submitted.value || disposed) return
    form.type = action.value
  }

  const selectCategory = (action) => {
    if (submitting.value || submitted.value || disposed) return
    form.category = action.value
  }

  const submitForm = async () => {
    if (submitting.value || submitted.value || disposed) return
    if (!auth.hasPermission('finance:cash:create')) return showToast('当前账号无权创建现金交易')
    if (!validSettlementAmount(form.amount)) return showToast('金额必须大于0且最多保留两位小数')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.transactionDate) || !dayjs(form.transactionDate).isValid() || dayjs(form.transactionDate).format('YYYY-MM-DD') !== form.transactionDate) return showToast('请选择有效交易日期')
    if (!form.description.trim()) return showToast('请输入交易说明')
    if (!auxiliaryReady.value) return showToast(optionsError.value || '请先加载完整的现金辅助核算选项')
    const missing = auxiliaryFields.find(field => auxiliaryRequired(field.flag) && !form[field.key])
    if (missing) return showToast(`请选择${missing.label}`)
    if (auxiliaryRequired('hasProject') && !form.projectName.trim()) return showToast('请填写项目名称')

    submitting.value = true
    showTypeSheet.value = false
    showCategorySheet.value = false
    showAuxiliarySheet.value = false
    const snapshot = JSON.parse(JSON.stringify(form))
    try {
      const response = await financeApi.createCashTransaction({
        type: form.type,
        transactionDate: form.transactionDate,
        amount: Number(form.amount),
        category: form.category,
        counterparty: form.counterparty || undefined,
        description: form.description.trim(),
        referenceNumber: form.referenceNumber || undefined,
        departmentId: form.departmentId,
        costCenterId: form.costCenterId,
        employeeId: form.employeeId,
        employeeSource: form.employeeSource,
        customerId: form.customerId,
        supplierId: form.supplierId,
        projectName: form.projectName.trim() || null
      })
      const id = extractApiData(response, {})?.id
      if (disposed) return
      submitted.value = true
      markSaved(snapshot)
      showToast({ type: 'success', message: '现金交易已创建' })
      submitting.value = false
      if (auth.hasPermission('finance:cash:view')) await router.replace(id ? `/finance/cash/cash-transactions/${id}` : '/finance/cash/cash-transactions')
      else await router.replace('/finance')
    } catch (error) {
      if (!disposed) showToast(submitted.value ? '现金交易已创建，页面跳转失败，请从现金交易列表查看' : getApiErrorMessage(error, '创建现金交易失败'))
    } finally {
      submitting.value = false
    }
  }
</script>

<style lang="scss" scoped>
  .create-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-fixed-control-space);
  }

  .form-body {
    padding: 12px 0;
  }

  .submit-bar {
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    padding: 10px 16px var(--app-fixed-control-padding-bottom);
    background: var(--bg-primary);
    border-top: 1px solid var(--surface-border);
  }
</style>
