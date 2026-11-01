export const financeCurrency = record => String(record?.currencyCode ?? record?.currency ?? 'CNY').trim().toUpperCase()

export const formatFinanceMoney = (value, currency = 'CNY') => {
  if (value === null || value === undefined || value === '' || !Number.isFinite(Number(value))) return '—'
  const code = String(currency || 'CNY').toUpperCase()
  const prefix = code === 'CNY' ? '¥' : code === 'USD' ? 'US$' : `${code} `
  return prefix + Number(value).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export const settlementAccountMatches = (account, currency) => {
  const active = account?.isActive ?? account?.is_active
  return Boolean(account?.id) && ![false, 0, '0', 'false'].includes(active) && financeCurrency(account) === currency
}

export const validInvoiceRate = invoice => {
  if (financeCurrency(invoice) === 'CNY') return 1
  const rate = invoice?.exchangeRate
  const value = Number(rate)
  if (rate === null || rate === undefined || rate === '' || !Number.isFinite(value) || value <= 0) return null
  return value
}

export const validSettlementAmount = value => {
  const amount = Number(value)
  return value !== '' && Number.isFinite(amount) && amount > 0 && Math.abs(amount * 100 - Math.round(amount * 100)) < 0.000001
}
