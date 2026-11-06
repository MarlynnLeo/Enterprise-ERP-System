import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { financeApi } from '@/api'
import { extractApiData } from '@/utils/apiHelper'
import { getApiErrorMessage } from '@/utils/errorHandler'
import { financeCurrency, validInvoiceRate, validSettlementAmount } from '@/utils/financeCurrency'
import { matchesAPApproval, positiveApprovalId } from '@/utils/apPaymentApproval'

/** Bind the approval amount and choices to the server's current settlement calculation. */
export function useAPPaymentApprovalContext({ form, selectedInvoice, auth, active }) {
  const context = ref(null)
  const choices = ref([])
  const selected = ref(null)
  const loading = ref(false)
  const error = ref('')
  const finished = ref(true)
  let page = 0
  let keyword = ''
  let sequence = 0
  let disposed = false
  const sessionKey = () => `${auth.userId ?? auth.user?.id ?? ''}:${auth.getSessionGeneration?.() ?? ''}`
  const query = computed(() => {
    const invoice = selectedInvoice.value
    const amount = Number(form.amount)
    const currencyCode = financeCurrency(invoice)
    const exchangeRate = validInvoiceRate(invoice)
    if (!active() || !positiveApprovalId(form.invoiceId) || !positiveApprovalId(invoice?.supplierId)
      || Number(form.invoiceId) !== Number(invoice?.id) || !validSettlementAmount(form.amount)
      || !Number.isFinite(Number(invoice?.balanceAmount)) || amount > Number(invoice.balanceAmount)
      || !['CNY', 'USD'].includes(currencyCode) || currencyCode !== form.currencyCode
      || !exchangeRate || Number(form.exchangeRate) !== exchangeRate) return null
    return { invoiceId: Number(form.invoiceId), supplierId: Number(invoice.supplierId), amount,
      discountAmount: 0, currencyCode, exchangeRate }
  })
  const key = computed(() => query.value ? `${sessionKey()}:${JSON.stringify(query.value)}` : '')
  const validContext = (value, input) => value && Number(value.invoiceId) === input.invoiceId
    && Number(value.supplierId) === input.supplierId && value.currencyCode === input.currencyCode
    && Number(value.amount) === input.amount
    && (value.exchangeRate == null || Number(value.exchangeRate) === input.exchangeRate)
    && (value.approvalCurrencyCode == null || value.approvalCurrencyCode === 'CNY')
    && validSettlementAmount(value.baseAmount) && typeof value.required === 'boolean'
    && Number.isFinite(Number(value.threshold)) && Number(value.threshold) >= 0

  const load = async (nextPage = 1) => {
    const input = query.value && { ...query.value }
    if (!input) return null
    const token = ++sequence
    const owner = key.value
    const session = sessionKey()
    const current = () => !disposed && token === sequence && owner === key.value && session === sessionKey() && active()
    loading.value = true
    error.value = ''
    try {
      const response = await financeApi.getAPPaymentApprovals({ ...input, status: 'approved', unused: true,
        keyword: keyword || undefined, page: nextPage, pageSize: 20 })
      if (!current()) return null
      const data = extractApiData(response, null)
      if (!validContext(data?.context, input) || !Array.isArray(data?.list)
        || !Number.isSafeInteger(Number(data.total)) || Number(data.total) < 0) {
        throw new Error('付款审批校验数据不完整，请重试')
      }
      context.value = data.context
      if (!matchesAPApproval(selected.value, context.value)) selected.value = null
      const records = data.list.filter(record => matchesAPApproval(record, context.value))
      choices.value = nextPage === 1 ? records : [...choices.value, ...records.filter(record => !choices.value.some(item => Number(item.id) === Number(record.id)))]
      page = nextPage
      const pageSize = Number(data.pageSize) > 0 ? Number(data.pageSize) : 20
      finished.value = data.list.length === 0 || nextPage * pageSize >= Number(data.total)
      return context.value
    } catch (cause) {
      if (current()) {
        if (nextPage === 1) { context.value = null; choices.value = []; selected.value = null }
        error.value = getApiErrorMessage(cause, '付款审批校验失败，请重试')
      }
      return null
    } finally { if (current()) loading.value = false }
  }
  const refresh = () => load(1)
  const loadMore = () => loading.value || finished.value ? Promise.resolve(null) : load(page + 1)
  const search = value => { keyword = String(value || '').trim(); return refresh() }
  const select = record => {
    if (!loading.value && !error.value && matchesAPApproval(record, context.value)) selected.value = record
  }
  const verify = async () => {
    const owner = key.value
    const session = sessionKey()
    const id = selected.value?.id
    const value = await refresh()
    if (!value || !owner || owner !== key.value || session !== sessionKey() || !active()) throw new Error(error.value || '付款条件已变化，请重新核对')
    if (!value.required) return { context: value, approvalId: undefined }
    if (!positiveApprovalId(id)) throw new Error('请选择已审核且未使用的付款审批')
    const response = await financeApi.getAPPaymentApprovalById(id)
    if (disposed || owner !== key.value || session !== sessionKey() || !active()) throw new Error('付款条件已变化，请重新核对')
    const record = extractApiData(response, null)
    if (Number(record?.id) !== Number(id) || !matchesAPApproval(record, context.value)) {
      selected.value = null
      throw new Error('付款审批已变化或与本次付款不匹配，请重新选择')
    }
    selected.value = record
    return { context: context.value, approvalId: Number(record.id) }
  }
  // Invalidate synchronously, then fetch once after a picker finishes its batch of form changes.
  watch(key, () => {
    sequence += 1
    context.value = null; choices.value = []; selected.value = null
    loading.value = false; error.value = ''; finished.value = true; page = 0; keyword = ''
  }, { flush: 'sync' })
  watch(key, value => { if (value && !loading.value) refresh() }, { immediate: true })
  onBeforeUnmount(() => { disposed = true; sequence += 1 })
  return { context, choices, selected, loading, error, finished, refresh, loadMore, search, select, verify }
}
