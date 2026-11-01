<template>
  <div class="create-page" :inert="submitting" :aria-busy="submitting">
    <NavBar title="新建付款" left-arrow @click-left="router.back()" />

    <VanForm class="form-body" @submit="submitForm" :disabled="submitting || submitted" :inert="submitting || submitted">
      <CellGroup inset title="关联发票">
        <Field
          :model-value="selectedInvoiceText"
          label="应付发票"
          placeholder="请选择待付款发票"
          readonly
          is-link
          :rules="[{ required: true, message: '请选择应付发票' }]"
          @click="openInvoiceSheet"
        />
      </CellGroup>

      <CellGroup inset title="付款信息">
        <Field v-model="form.paymentDate" label="付款日期" type="date" :rules="[{ required: true, message: '请选择付款日期' }]" />
        <Field :model-value="form.currencyCode" label="结算币种" readonly />
        <Field v-model="form.amount" label="付款金额" type="number" placeholder="请输入付款金额" :rules="[{ required: true, message: '请输入付款金额' }]" />
        <Field v-if="form.currencyCode === 'USD'" :model-value="invoiceRateText" label="发票确认汇率" readonly />
        <Field v-if="form.currencyCode === 'USD'" :model-value="baseAmountText" label="本位币参考金额" readonly />
        <div v-if="form.currencyCode === 'USD'" class="rate-confirmation">
          <Checkbox v-model="form.rateConfirmed">已核对并确认按此发票汇率付款</Checkbox>
          <p>金额按美元填写，须选择美元银行账户；仅支持发票确认汇率。</p>
        </div>
        <Field :model-value="paymentMethodText" label="支付方式" readonly is-link @click="showMethodSheet = true" />
        <Field v-if="form.paymentMethod !== 'cash'" :model-value="selectedAccountText" label="付款账户"
          placeholder="请选择付款账户" readonly is-link @click="openAccountSheet"
          :rules="[{ required: true, message: '请选择付款账户' }]" />
        <Field v-model="form.referenceNumber" label="参考号" placeholder="选填" />
        <Field v-model="form.notes" label="备注" type="textarea" rows="3" autosize placeholder="选填" />
      </CellGroup>

      <div class="submit-bar">
        <VanButton round block type="primary" native-type="submit" :loading="submitting" :disabled="submitted" v-permission="'finance:ap:pay'">保存付款</VanButton>
      </div>
    </VanForm>

    <Popup v-model:show="showInvoiceSheet" position="bottom" round class="selection-picker">
      <NavBar title="选择待付款发票" right-text="关闭" @click-right="showInvoiceSheet = false" />
      <Search v-model="invoiceKeyword" placeholder="搜索发票号、供应商" @search="searchInvoices" @clear="searchInvoices" />
      <div class="selection-options">
        <Cell v-for="invoice in invoices" :key="invoice.id" :title="invoice.invoiceNumber"
          :label="invoice.supplierName" :value="formatMoney(invoice.balanceAmount, financeCurrency(invoice))" is-link @click="selectInvoice(invoice)" />
        <Empty v-if="invoicesInitialized && !invoicesLoading && !invoices.length && !invoicesError" description="暂无匹配的待付款发票" />
        <VanButton v-if="invoicesError" block plain @click="loadMoreInvoices()">加载失败，点击重试</VanButton>
        <VanButton v-else-if="!invoicesFinished" block plain :loading="invoicesLoading" @click="loadMoreInvoices()">加载更多</VanButton>
      </div>
    </Popup>
    <Popup v-model:show="showAccountSheet" position="bottom" round class="selection-picker">
      <NavBar title="选择付款账户" right-text="关闭" @click-right="showAccountSheet = false" />
      <Search v-model="accountKeyword" placeholder="搜索账户名称" @search="searchAccounts" @clear="searchAccounts" />
      <div class="selection-options">
        <Cell v-for="account in availableAccounts" :key="account.id" :title="account.accountName"
          :label="`${account.bankName || ''} · ${account.accountNumber || ''} · ${financeCurrency(account)}`" is-link @click="selectAccount(account)" />
        <Empty v-if="accountsInitialized && accountsFinished && !accountsLoading && !availableAccounts.length && !accountsError" :description="`暂无可用的 ${form.currencyCode} 付款账户`" />
        <VanButton v-if="accountsError" block plain @click="loadMoreAccounts()">加载失败，点击重试</VanButton>
        <VanButton v-else-if="!accountsFinished" block plain :loading="accountsLoading" @click="loadMoreAccounts()">加载更多</VanButton>
      </div>
    </Popup>
    <ActionSheet v-model:show="showMethodSheet" :actions="paymentMethodActions" cancel-text="取消" close-on-click-action @select="selectMethod" />
  </div>
</template>

<script setup>
  import { computed, onBeforeUnmount, reactive, ref } from 'vue'
  import { useRouter } from 'vue-router'
  import { ActionSheet, Button as VanButton, Cell, CellGroup, Checkbox, Empty, Field, Form as VanForm, NavBar, Popup, Search, showToast } from 'vant'
  import { financeApi } from '@/api'
  import { useAuthStore } from '@/stores/auth'
  import { extractApiData } from '@/utils/apiHelper'
  import { getApiErrorMessage } from '@/utils/errorHandler'
  import { usePagination } from '@/composables/usePagination'
  import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
  import dayjs from 'dayjs'
  import { financeCurrency, formatFinanceMoney, settlementAccountMatches, validInvoiceRate, validSettlementAmount } from '@/utils/financeCurrency'

  const router = useRouter()
  const auth = useAuthStore()
  const submitting = ref(false)
  const submitted = ref(false)
  let disposed = false
  onBeforeUnmount(() => { disposed = true })
  const showInvoiceSheet = ref(false)
  const showMethodSheet = ref(false)
  const showAccountSheet = ref(false)
  const selectedInvoice = ref(null)
  const selectedAccount = ref(null)
  const invoiceKeyword = ref('')
  const accountKeyword = ref('')
  const {
    list: invoices, loading: invoicesLoading, finished: invoicesFinished,
    error: invoicesError, initialized: invoicesInitialized,
    onLoad: loadMoreInvoices, onRefresh: refreshInvoices
  } = usePagination(params => financeApi.getAPInvoices(params), { immediate: false })
  const {
    list: accounts, loading: accountsLoading, finished: accountsFinished,
    error: accountsError, initialized: accountsInitialized,
    onLoad: loadMoreAccounts, onRefresh: refreshAccounts
  } = usePagination(params => financeApi.getAPPaymentAccounts(params), { immediate: false })

  const form = reactive({
    invoiceId: '',
    paymentDate: dayjs().format('YYYY-MM-DD'),
    amount: '',
    currencyCode: 'CNY',
    exchangeRate: 1,
    rateConfirmed: false,
    paymentMethod: 'cash',
    bankAccountId: '',
    referenceNumber: '',
    notes: ''
  })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })

  const paymentMethods = [
    { name: '现金', value: 'cash' },
    { name: '银行转账', value: 'bank_transfer' },
    { name: '支票', value: 'check' },
    { name: '电子支付', value: 'electronic' },
  ]
  const paymentMethodActions = computed(() => paymentMethods.filter(item => form.currencyCode !== 'USD' || item.value !== 'cash'))

  const paymentMethodText = computed(() => paymentMethods.find((item) => item.value === form.paymentMethod)?.name || '现金')
  const availableAccounts = computed(() => accounts.value.filter(account => settlementAccountMatches(account, form.currencyCode)))
  const invoiceRateText = computed(() => validInvoiceRate(selectedInvoice.value) == null ? '汇率缺失，请先核对发票' : `1 USD = ${form.exchangeRate} CNY`)
  const baseAmountText = computed(() => form.exchangeRate && validSettlementAmount(form.amount) ? formatFinanceMoney(Number(form.amount) * Number(form.exchangeRate)) : '—')

  const selectedInvoiceText = computed(() => {
    const invoice = selectedInvoice.value
    if (!invoice) return ''
    return `${invoice.invoiceNumber || invoice.code || '未命名发票'} · ${invoice.supplierName || '供应商'}`
  })

  const formatMoney = formatFinanceMoney

  const selectedAccountText = computed(() => selectedAccount.value
    ? `${selectedAccount.value.accountName} · ${selectedAccount.value.accountNumber || ''} · ${financeCurrency(selectedAccount.value)}` : '')
  const searchInvoices = () => refreshInvoices({ payableOnly: true, keyword: invoiceKeyword.value.trim() || undefined })
  const searchAccounts = () => refreshAccounts({ keyword: accountKeyword.value.trim() || undefined, currencyCode: form.currencyCode })

  const openInvoiceSheet = () => {
    if (submitting.value || submitted.value || disposed) return
    showInvoiceSheet.value = true
    searchInvoices()
  }

  const selectInvoice = (invoice) => {
    if (submitting.value || submitted.value || disposed) return
    const currency = financeCurrency(invoice)
    if (!['CNY', 'USD'].includes(currency)) return showToast('目前仅支持人民币或美元付款')
    selectedInvoice.value = invoice
    form.invoiceId = invoice.id
    form.amount = String(invoice.balanceAmount ?? '')
    form.currencyCode = currency
    form.exchangeRate = validInvoiceRate(invoice)
    form.rateConfirmed = false
    if (currency === 'USD') form.paymentMethod = 'bank_transfer'
    if (!settlementAccountMatches(selectedAccount.value, currency)) {
      selectedAccount.value = null
      form.bankAccountId = ''
    }
    showInvoiceSheet.value = false
  }
  const openAccountSheet = () => {
    if (submitting.value || submitted.value || disposed) return
    showAccountSheet.value = true
    searchAccounts()
  }
  const selectAccount = (account) => {
    if (submitting.value || submitted.value || disposed) return
    if (!settlementAccountMatches(account, form.currencyCode)) return showToast(`请选择可用的 ${form.currencyCode} 付款账户`)
    selectedAccount.value = account
    form.bankAccountId = account.id
    showAccountSheet.value = false
  }

  const selectMethod = (action) => {
    if (submitting.value || submitted.value || disposed) return
    if (form.currencyCode === 'USD' && action.value === 'cash') return showToast('美元付款须使用美元银行账户')
    form.paymentMethod = action.value
    if (action.value === 'cash') {
      form.bankAccountId = ''
      selectedAccount.value = null
    }
  }

  const submitForm = async () => {
    if (submitting.value || submitted.value || disposed) return
    if (!auth.hasPermission('finance:ap:pay')) return showToast('当前账号无权创建付款')
    if (!form.invoiceId) return showToast('请选择或填写应付发票')
    if (!validSettlementAmount(form.amount)) return showToast('付款金额必须大于0且最多保留两位小数')
    const balance = Number(selectedInvoice.value?.balanceAmount)
    if (!Number.isFinite(balance) || balance <= 0) return showToast('发票余额无效，请重新选择发票')
    if (Number(form.amount) > balance) return showToast('付款金额不能超过发票未付余额')
    if (form.currencyCode === 'USD' && (!form.exchangeRate || Number(form.exchangeRate) !== validInvoiceRate(selectedInvoice.value))) return showToast('发票确认汇率无效，请先核对发票')
    if (form.currencyCode === 'USD' && !form.rateConfirmed) return showToast('请核对并确认发票汇率')
    if (form.currencyCode === 'USD' && form.paymentMethod === 'cash') return showToast('美元付款须使用美元银行账户')
    if (form.paymentMethod !== 'cash' && !form.bankAccountId) return showToast('请选择付款账户')
    if (form.paymentMethod !== 'cash' && !settlementAccountMatches(selectedAccount.value, form.currencyCode)) return showToast(`请选择可用的 ${form.currencyCode} 付款账户`)

    submitting.value = true
    showInvoiceSheet.value = false
    showAccountSheet.value = false
    showMethodSheet.value = false
    const submittedForm = JSON.parse(JSON.stringify(form))
    try {
      const response = await financeApi.createAPPayment({
        invoiceId: Number(submittedForm.invoiceId),
        paymentDate: submittedForm.paymentDate,
        amount: Number(submittedForm.amount),
        currencyCode: submittedForm.currencyCode,
        exchangeRate: Number(submittedForm.exchangeRate),
        paymentMethod: submittedForm.paymentMethod,
        bankAccountId: submittedForm.paymentMethod === 'cash' ? undefined : Number(submittedForm.bankAccountId),
        referenceNumber: submittedForm.referenceNumber || undefined,
        notes: submittedForm.notes || undefined
      })
      if (disposed) return
      const id = extractApiData(response, {})?.id
      submitted.value = true
      showToast({ type: 'success', message: '付款已创建' })
      markSaved(submittedForm)
      submitting.value = false
      if (auth.hasPermission('finance:ap:view')) await router.replace(id ? `/finance/ap/payments/${id}` : '/finance/ap/payments')
      else await router.replace('/finance')
    } catch (error) {
      if (!disposed) showToast(submitted.value
        ? '付款已创建，页面跳转失败，请从付款列表查看'
        : getApiErrorMessage(error, '创建付款失败'))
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
  .selection-picker { height: 70vh; display: flex; flex-direction: column; }
  .selection-options { overflow-y: auto; flex: 1; padding-bottom: var(--app-fixed-control-padding-bottom); }
  .rate-confirmation { padding: 12px 16px; font-size: 13px; }
  .rate-confirmation p { color: var(--text-secondary); margin: 8px 0 0; }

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
