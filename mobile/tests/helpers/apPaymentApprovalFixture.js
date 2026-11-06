/** Transport fixture only; real settlement/transaction coverage is in backend integration tests. */
// Effective grants observed in the isolated AP API check; no AP create, approve or wildcard grant.
export const apPayWithPricePermissions = ['finance:ap:pay', 'finance:price:update', 'finance:price:view', 'finance:payments:create']

export function apApprovalContextResponse(input, { list = [], total = list.length, baseAmount, threshold = 50000, pageSize = 20 } = {}) {
  const base = baseAmount ?? Number((Number(input.amount) * Number(input.exchangeRate || 1)).toFixed(2))
  return { data: { list, total, page: input.page || 1, pageSize,
    context: { invoiceId: Number(input.invoiceId), supplierId: Number(input.supplierId),
      amount: Number(input.amount), discountAmount: Number(input.discountAmount || 0), currencyCode: input.currencyCode,
      exchangeRate: Number(input.exchangeRate), baseAmount: base, approvalCurrencyCode: 'CNY', threshold, required: base > threshold } } }
}
