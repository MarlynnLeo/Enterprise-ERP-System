import { validSettlementAmount } from './financeCurrency'

export const apApprovalReadPermissions = ['finance:ap:view', 'finance:ap:pay', 'finance:ap:create', 'finance:ap:approve']
export const apApprovalCreatePermissions = ['finance:ap:create', 'finance:ap:pay']

export const apApprovalStatuses = {
  pending: { text: '待审核', class: 'status-warning' },
  approved: { text: '已审核', class: 'status-success' },
  rejected: { text: '已驳回', class: 'status-danger' },
  used: { text: '已使用', class: 'status-default' }
}

export const positiveApprovalId = value => /^\d+$/.test(String(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0

/** The HTTP contract is camelCase; invoiceIds may retain JSON from older rows. */
export function apApprovalInvoiceIds(record) {
  let values = record?.invoiceIds
  try { if (typeof values === 'string') values = JSON.parse(values) } catch { return [] }
  if (values != null && !Array.isArray(values)) return []
  const ids = [...(values || []), ...(record?.invoiceId != null ? [record.invoiceId] : [])]
  if (ids.some(id => !positiveApprovalId(id))) return []
  return [...new Set(ids.map(Number))]
}

export function unusedAPApproval(record) {
  return positiveApprovalId(record?.id) && record.status === 'approved'
    && !record.usedAt && !record.paymentId && record.invoicesAvailable !== false
    && positiveApprovalId(record.createdBy) && positiveApprovalId(record.approvedBy)
    && Number(record.createdBy) !== Number(record.approvedBy)
}

const moneyCents = value => {
  if (!validSettlementAmount(value)) return null
  const cents = Math.round(Number(value) * 100)
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

export function matchesAPApproval(record, context) {
  if (!context?.required || !unusedAPApproval(record)) return false
  const ids = apApprovalInvoiceIds(record)
  return ids.length === 1 && ids[0] === Number(context.invoiceId)
    && Number(record.supplierId) === Number(context.supplierId)
    && (record.approvalCurrencyCode == null || record.approvalCurrencyCode === 'CNY')
    && moneyCents(record.amount) != null && moneyCents(record.amount) === moneyCents(context.baseAmount)
}
