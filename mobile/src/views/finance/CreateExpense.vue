<template>
  <div class="create-page">
    <NavBar title="发起费用报销" left-arrow @click-left="router.back()" />
    <Form class="form-body" @submit="handleSubmit">
      <CellGroup inset title="报销信息">
        <Field
          :model-value="selectedCategoryLabel"
          is-link
          readonly
          required
          label="费用类型"
          placeholder="点击选择费用类型"
          @click="showCategoryPicker = true"
        />
        <Field
          v-model="form.title"
          required
          label="报销事由"
          maxlength="100"
          placeholder="如：华东客户拜访差旅费"
        />
        <Field
          v-model="form.expenseDate"
          required
          label="费用日期"
          placeholder="YYYY-MM-DD"
        />
        <Field
          v-model="form.amount"
          required
          type="number"
          label="价税总额"
          placeholder="输入报销总金额（元）"
        />
        <Field
          v-model="form.taxAmount"
          type="number"
          label="专票进项税"
          placeholder="选填，专票可抵扣税额（元）"
        />
        <Field
          v-model="form.advanceOffsetAmount"
          type="number"
          label="冲抵备用金"
          placeholder="选填，冲抵前期借款金额（元）"
        />
        <Field
          v-model="form.payee"
          label="收款人"
          maxlength="50"
          placeholder="默认当前报销人"
        />
        <Field
          v-model="form.invoiceNumber"
          label="发票号码"
          maxlength="80"
          placeholder="选填增值税发票号"
        />
        <Field
          v-model="form.description"
          type="textarea"
          rows="3"
          autosize
          maxlength="300"
          label="费用说明"
          placeholder="补充明细说明"
        />
      </CellGroup>

      <div class="submit-actions">
        <VanButton
          block
          round
          type="primary"
          native-type="submit"
          :loading="saving"
          :disabled="saving"
        >
          保存并提交审批
        </VanButton>
      </div>
    </Form>

    <Popup v-model:show="showCategoryPicker" position="bottom" round>
      <Picker
        :columns="categoryColumns"
        @confirm="onCategoryConfirm"
        @cancel="showCategoryPicker = false"
      />
    </Popup>
  </div>
</template>

<script setup>
  import { computed, onMounted, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import {
    Button as VanButton,
    CellGroup,
    Field,
    Form,
    NavBar,
    Picker,
    Popup,
    showSuccessToast,
    showToast
  } from 'vant'
  import dayjs from 'dayjs'
  import { financeApi } from '@/api'
  import { extractApiData } from '@/utils/apiHelper'

  defineOptions({ name: 'FinanceCreateExpense' })

  const router = useRouter()
  const saving = ref(false)
  const showCategoryPicker = ref(false)
  const categories = ref([])

  const form = reactive({
    categoryId: null,
    title: '',
    expenseDate: dayjs().format('YYYY-MM-DD'),
    amount: '',
    taxAmount: '',
    advanceOffsetAmount: '',
    payee: '',
    invoiceNumber: '',
    description: ''
  })

  const categoryColumns = computed(() =>
    categories.value.map(cat => ({ text: cat.name, value: cat.id }))
  )

  const selectedCategoryLabel = computed(() => {
    const found = categories.value.find(c => Number(c.id) === Number(form.categoryId))
    return found ? found.name : ''
  })

  const onCategoryConfirm = ({ selectedOptions }) => {
    const picked = selectedOptions?.[0]
    if (picked) form.categoryId = picked.value
    showCategoryPicker.value = false
  }

  const loadCategories = async () => {
    try {
      const res = await financeApi.getExpenseCategories({ status: 1 })
      const raw = extractApiData(res)
      categories.value = Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : []
    } catch {
      categories.value = []
    }
  }

  const handleSubmit = async () => {
    if (!form.categoryId) return showToast('请选择费用类型')
    if (!form.title.trim()) return showToast('请填写报销事由')
    const amount = Number(form.amount)
    if (!Number.isFinite(amount) || amount <= 0) return showToast('请输入大于0的报销金额')
    const taxAmount = form.taxAmount ? Number(form.taxAmount) : 0
    const advanceOffsetAmount = form.advanceOffsetAmount ? Number(form.advanceOffsetAmount) : 0
    if (taxAmount < 0 || taxAmount > amount) return showToast('进项税额不能超过报销总额')
    if (advanceOffsetAmount < 0 || advanceOffsetAmount > amount) {
      return showToast('冲抵备用金不能超过报销总额')
    }

    saving.value = true
    try {
      const createRes = await financeApi.createExpense({
        categoryId: form.categoryId,
        title: form.title.trim(),
        expenseDate: form.expenseDate,
        amount,
        taxAmount,
        advanceOffsetAmount,
        payee: form.payee.trim() || undefined,
        invoiceNumber: form.invoiceNumber.trim() || undefined,
        description: form.description.trim() || undefined
      })
      const created = extractApiData(createRes)
      if (created?.id) {
        await financeApi.submitExpense(created.id, { useDingtalk: false })
      }
      showSuccessToast('费用报销已提交审批')
      router.replace('/finance/expenses')
    } catch (error) {
      showToast(error?.response?.data?.message || error?.message || '提交报销失败')
    } finally {
      saving.value = false
    }
  }

  onMounted(() => {
    loadCategories()
  })
</script>

<style scoped>
  .create-page {
    min-height: 100%;
    background: var(--bg-primary);
    padding-bottom: var(--app-bottom-space);
  }
  .form-body {
    padding: 12px 0;
  }
  .submit-actions {
    padding: 16px;
  }
</style>
