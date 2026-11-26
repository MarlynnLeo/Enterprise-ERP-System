<template>
  <div class="create-page" :inert="submitting" :aria-busy="submitting || prefilling">
    <NavBar :title="approvalMode ? '申请付款审批' : '新建付款'" left-arrow @click-left="router.back()" />

    <VanForm class="form-body" @submit="submitForm" :disabled="submitting || submitted || prefilling" :inert="submitting || submitted || prefilling">
      <p v-if="prefilling" class="approval-feedback" role="status">正在加载关联发票与审批…</p>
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

      <CellGroup inset :title="approvalMode ? '申请信息' : '付款信息'">
        <Field v-if="approvalMode" v-model="form.approvalNo" label="审批单号" placeholder="留空自动生成" maxlength="100" />
        <Field v-if="!approvalMode" v-model="form.paymentDate" label="付款日期" type="date" :rules="[{ required: true, message: '请选择付款日期' }]" />
        <Field :model-value="form.currencyCode" label="结算币种" readonly />
        <Field v-model="form.amount" :label="approvalMode ? '申请金额' : '付款金额'" type="number" placeholder="请输入金额" :rules="[{ required: true, message: '请输入金额' }]" />
        <Field v-if="form.currencyCode === 'USD'" :model-value="invoiceRateText" label="发票确认汇率" readonly />
        <Field v-if="form.currencyCode === 'USD'" :model-value="baseAmountText" label="本位币参考金额" readonly />
        <div v-if="form.currencyCode === 'USD'" class="rate-confirmation">
          <Checkbox v-model="form.rateConfirmed">已核对并确认按此发票汇率付款</Checkbox>
          <p>{{ approvalMode ? '金额按美元填写，审批使用服务端核定的人民币金额。' : '金额按美元填写，须选择美元银行账户；仅支持发票确认汇率。' }}</p>
        </div>
        <Field v-if="!approvalMode" :model-value="paymentMethodText" label="支付方式" readonly is-link @click="showMethodSheet = true" />
        <Field v-if="!approvalMode && form.paymentMethod !== 'cash'" :model-value="selectedAccountText" label="付款账户"
          placeholder="请选择付款账户" readonly is-link @click="openAccountSheet"
          :rules="[{ required: true, message: '请选择付款账户' }]" />
        <Field v-if="!approvalMode" v-model="form.referenceNumber" label="参考号" placeholder="选填" />
        <Field v-model="form.notes" label="备注" type="textarea" rows="3" autosize placeholder="选填" />
      </CellGroup>

      <CellGroup inset title="付款审批">
        <p v-if="approvalLoading" class="approval-feedback" role="status">正在核对付款审批条件…</p>
        <div v-else-if="approvalError" class="approval-feedback" role="alert">
          <p>{{ approvalError }}</p>
          <VanButton plain size="small" @click="refreshApproval">重新核对</VanButton>
        </div>
        <template v-else-if="approvalContext">
          <Field :model-value="formatMoney(approvalContext.baseAmount, 'CNY')" label="核定人民币金额" readonly />
          <p class="approval-feedback">{{ approvalContext.required ? `本次付款需要独立审核；审批阈值为 ${formatMoney(approvalContext.threshold, 'CNY')}。` : '本次付款无需大额付款审批。' }}</p>
          <Field v-if="!approvalMode && approvalContext.required" :model-value="selectedApprovalText" label="已审核审批"
            placeholder="请选择同发票、同金额且未使用的审批" readonly is-link @click="openApprovalSheet" />
          <VanButton v-if="!approvalMode && approvalContext.required && auth.hasPermission(apApprovalCreatePermissions)"
            plain size="small" class="approval-link" @click="openApprovalCreate">申请付款审批</VanButton>
          <p v-if="approvalMode" class="approval-feedback">提交后为待审核申请；申请人与审核人必须不同。</p>
        </template>
        <p v-else class="approval-feedback">请选择有效发票并填写金额，核对审批条件。</p>
      </CellGroup>

      <div class="submit-bar">
        <VanButton round block type="primary" native-type="submit" :loading="submitting" :disabled="submitted || prefilling" v-permission="submitPermission">{{ approvalMode ? '提交审批申请' : '保存付款' }}</VanButton>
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
    <Popup v-model:show="showApprovalSheet" position="bottom" round class="selection-picker">
      <NavBar title="选择已审核付款审批" right-text="关闭" @click-right="showApprovalSheet = false" />
      <Search v-model="approvalKeyword" placeholder="搜索审批单号" @search="searchApprovals" @clear="searchApprovals" />
      <div class="selection-options">
        <Cell v-for="item in approvalChoices" :key="item.id" :title="item.approvalNo || `审批 ${item.id}`"
          :label="item.supplierName || '供应商'" :value="formatMoney(item.amount, 'CNY')" is-link @click="selectApproval(item)" />
        <Empty v-if="!approvalLoading && !approvalChoices.length && !approvalError" description="暂无匹配的已审核且未使用审批" />
        <VanButton v-if="approvalError" block plain @click="refreshApproval">加载失败，点击重试</VanButton>
        <VanButton v-else-if="!approvalsFinished" block plain :loading="approvalLoading" @click="loadMoreApprovals">加载更多</VanButton>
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
  import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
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
  import { apApprovalCreatePermissions, matchesAPApproval, positiveApprovalId } from '@/utils/apPaymentApproval'
  import { useAPPaymentApprovalContext } from './useAPPaymentApprovalContext'

  const props = defineProps({ approvalMode: { type: Boolean, default: false } })
  const approvalMode = computed(() => props.approvalMode)
  const router = useRouter()
  const auth = useAuthStore()
  const submitPermission = computed(() => approvalMode.value ? apApprovalCreatePermissions : 'finance:ap:pay')
  const submitting = ref(false)
  const submitted = ref(false)
  const prefilling = ref(false)
  let disposed = false
  onBeforeUnmount(() => { disposed = true })
  const showInvoiceSheet = ref(false)
  const showMethodSheet = ref(false)
  const showAccountSheet = ref(false)
  const showApprovalSheet = ref(false)
  const selectedInvoice = ref(null)
  const selectedAccount = ref(null)
  const invoiceKeyword = ref('')
  const accountKeyword = ref('')
  const approvalKeyword = ref('')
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
    notes: '',
    approvalNo: ''
  })
  const { markSaved } = useUnsavedChanges(form, { busy: submitting })
  const sessionKey = () => `${auth.userId ?? auth.user?.id ?? ''}:${auth.getSessionGeneration?.() ?? ''}`
  const pagePath = () => router.currentRoute?.value?.path || ''
  const active = () => !disposed && !submitted.value && auth.hasPermission(submitPermission.value)
    && (!pagePath() || pagePath() === (approvalMode.value ? '/finance/ap/payment-approvals/create' : '/finance/ap/payments/create'))
  const approval = useAPPaymentApprovalContext({ form, selectedInvoice, auth, active })
  const { context: approvalContext, choices: approvalChoices, selected: selectedApproval,
    loading: approvalLoading, error: approvalError, finished: approvalsFinished,
    refresh: refreshApproval, loadMore: loadMoreApprovals } = approval
  const selectedApprovalText = computed(() => selectedApproval.value
    ? `${selectedApproval.value.approvalNo || `审批 ${selectedApproval.value.id}`} · ${formatFinanceMoney(selectedApproval.value.amount, 'CNY')}` : '')
  const searchApprovals = () => approval.search(approvalKeyword.value)
  const openApprovalSheet = () => {
    if (submitting.value || submitted.value || prefilling.value || !active() || !approvalContext.value?.required) return
    approvalKeyword.value = ''
    showApprovalSheet.value = true
    approval.search('')
  }
  const selectApproval = item => {
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    approval.select(item)
    if (Number(selectedApproval.value?.id) === Number(item.id)) showApprovalSheet.value = false
  }
  const openApprovalCreate = () => {
    if (submitting.value || submitted.value || prefilling.value || !active() || !auth.hasPermission(apApprovalCreatePermissions)) return
    router.push({ path: '/finance/ap/payment-approvals/create', query: { invoiceId: String(form.invoiceId), amount: String(form.amount) } })
  }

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
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    showInvoiceSheet.value = true
    searchInvoices()
  }

  const applyInvoice = (invoice) => {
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
  const selectInvoice = invoice => {
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    applyInvoice(invoice)
  }
  const openAccountSheet = () => {
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    showAccountSheet.value = true
    searchAccounts()
  }
  const selectAccount = (account) => {
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    if (!settlementAccountMatches(account, form.currencyCode)) return showToast(`请选择可用的 ${form.currencyCode} 付款账户`)
    selectedAccount.value = account
    form.bankAccountId = account.id
    showAccountSheet.value = false
  }

  const selectMethod = (action) => {
    if (submitting.value || submitted.value || prefilling.value || !active()) return
    if (form.currencyCode === 'USD' && action.value === 'cash') return showToast('美元付款须使用美元银行账户')
    form.paymentMethod = action.value
    if (action.value === 'cash') {
      form.bankAccountId = ''
      selectedAccount.value = null
    }
  }

  const submitForm = async () => {
    if (submitting.value || submitted.value || prefilling.value || disposed) return
    if (!auth.hasPermission(submitPermission.value)) return showToast(approvalMode.value ? '当前账号无权申请付款审批' : '当前账号无权创建付款')
    if (!active()) return
    if (!form.invoiceId) return showToast('请选择或填写应付发票')
    if (!validSettlementAmount(form.amount)) return showToast('付款金额必须大于0且最多保留两位小数')
    const balance = Number(selectedInvoice.value?.balanceAmount)
    if (!Number.isFinite(balance) || balance <= 0) return showToast('发票余额无效，请重新选择发票')
    if (Number(form.amount) > balance) return showToast('付款金额不能超过发票未付余额')
    if (form.currencyCode === 'USD' && (!form.exchangeRate || Number(form.exchangeRate) !== validInvoiceRate(selectedInvoice.value))) return showToast('发票确认汇率无效，请先核对发票')
    if (form.currencyCode === 'USD' && !form.rateConfirmed) return showToast('请核对并确认发票汇率')
    if (!approvalMode.value && form.currencyCode === 'USD' && form.paymentMethod === 'cash') return showToast('美元付款须使用美元银行账户')
    if (!approvalMode.value && form.paymentMethod !== 'cash' && !form.bankAccountId) return showToast('请选择付款账户')
    if (!approvalMode.value && form.paymentMethod !== 'cash' && !settlementAccountMatches(selectedAccount.value, form.currencyCode)) return showToast(`请选择可用的 ${form.currencyCode} 付款账户`)
    if (approvalMode.value && form.approvalNo.trim().length > 100) return showToast('审批单号最多100个字符')

    submitting.value = true
    showInvoiceSheet.value = false
    showAccountSheet.value = false
    showMethodSheet.value = false
    showApprovalSheet.value = false
    const submittedForm = JSON.parse(JSON.stringify(form))
    const session = sessionKey()
    const path = pagePath()
    const current = () => !disposed && session === sessionKey() && path === pagePath()
      && auth.hasPermission(submitPermission.value)
    const kind = approvalMode.value ? '付款审批申请' : '付款'
    try {
      const checked = approvalMode.value ? { context: await refreshApproval() } : await approval.verify()
      if (!current() || JSON.stringify(form) !== JSON.stringify(submittedForm)) return
      if (!checked.context) throw new Error(approvalError.value || '付款审批校验失败，请重新核对')
      const response = approvalMode.value ? await financeApi.createAPPaymentApproval({
        approvalNo: submittedForm.approvalNo.trim() || undefined,
        invoiceIds: [Number(submittedForm.invoiceId)],
        supplierId: checked.context.supplierId,
        amount: checked.context.baseAmount,
        remark: submittedForm.notes.trim() || undefined
      }) : await financeApi.createAPPayment({
        invoiceId: Number(submittedForm.invoiceId),
        paymentDate: submittedForm.paymentDate,
        amount: Number(submittedForm.amount),
        currencyCode: submittedForm.currencyCode,
        exchangeRate: Number(submittedForm.exchangeRate),
        paymentMethod: submittedForm.paymentMethod,
        bankAccountId: submittedForm.paymentMethod === 'cash' ? undefined : Number(submittedForm.bankAccountId),
        referenceNumber: submittedForm.referenceNumber || undefined,
        notes: submittedForm.notes || undefined,
        approvalId: checked.approvalId
      })
      if (!current()) return
      const id = extractApiData(response, {})?.id
      submitted.value = true
      showToast({ type: 'success', message: approvalMode.value ? '付款审批申请已提交，等待独立审核' : '付款已创建' })
      markSaved(submittedForm)
      submitting.value = false
      if (approvalMode.value) await router.replace(id ? `/finance/ap/payment-approvals/${id}` : '/finance/ap/payment-approvals')
      else if (auth.hasPermission('finance:ap:view')) await router.replace(id ? `/finance/ap/payments/${id}` : '/finance/ap/payments')
      else await router.replace('/finance')
    } catch (error) {
      if (current()) showToast(submitted.value
        ? approvalMode.value ? `${kind}已创建，页面跳转失败，请从审批列表查看` : '付款已创建，页面跳转失败，请从付款列表查看'
        : getApiErrorMessage(error, approvalMode.value ? '提交付款审批失败' : '创建付款失败'))
    } finally {
      submitting.value = false
    }
  }

  onMounted(async () => {
    const query = router.currentRoute?.value?.query || {}
    if (!positiveApprovalId(query.invoiceId) || !active()) return
    const session = sessionKey()
    const path = pagePath()
    const current = () => active() && session === sessionKey() && path === pagePath()
    prefilling.value = true
    try {
      const shouldPrefillApproval = !approvalMode.value && positiveApprovalId(query.approvalId)
      const [invoiceResult, approvalDetailResult] = await Promise.allSettled([
        financeApi.getAPInvoice(query.invoiceId),
        shouldPrefillApproval ? financeApi.getAPPaymentApprovalById(query.approvalId) : Promise.resolve(null)
      ])
      if (!current()) return
      if (invoiceResult.status === 'rejected') throw invoiceResult.reason
      const invoice = extractApiData(invoiceResult.value, null)
      if (Number(invoice?.id) !== Number(query.invoiceId)) throw new Error('关联发票不存在或数据不完整')
      applyInvoice(invoice)
      if (validSettlementAmount(query.amount) && Number(query.amount) <= Number(invoice.balanceAmount)) form.amount = String(query.amount)
      const value = await refreshApproval()
      if (!current()) return
      if (!value) throw new Error(approvalError.value || '付款审批条件加载失败')
      if (shouldPrefillApproval && value.required) {
        if (approvalDetailResult.status === 'rejected') throw approvalDetailResult.reason
        const record = extractApiData(approvalDetailResult.value, null)
        if (Number(record?.id) !== Number(query.approvalId) || !matchesAPApproval(record, value)) throw new Error('关联审批与当前付款不匹配，请核对付款金额后重新选择')
        approval.select(record)
      }
      markSaved(form)
    } catch (error) { if (current()) showToast(getApiErrorMessage(error, '关联发票或审批加载失败，请重新选择')) }
    finally { if (!disposed) prefilling.value = false }
  })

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
  .approval-feedback { color: var(--text-secondary); padding: 10px 16px; margin: 0; font-size: 13px; line-height: 1.6; }
  .approval-feedback p { margin: 0 0 8px; }
  .approval-link { margin: 0 16px 12px; }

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
