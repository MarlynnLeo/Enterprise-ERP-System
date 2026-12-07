import { formatLocalDate } from '@/utils/format'

/** Preserve the selected account, auxiliary dimension and period when drilling into a ledger. */
export function buildVoucherLedgerTarget(item, { entryDate, startDate, endDate } = {}) {
  if (!item?.accountId) return null
  const month = String(entryDate || formatLocalDate(new Date())).slice(0, 7)
  const query = {
    accountId: item.accountId,
    startMonth: String(startDate || month).slice(0, 7),
    endMonth: String(endDate || startDate || month).slice(0, 7),
  }
  const code = String(item.accountCode || '')
  const name = String(item.accountName || '')
  let type = 'general'
  if (item.customerId && (code.startsWith('1122') || name.includes('应收'))) {
    type = 'receivable'
    query.customerId = item.customerId
  } else if (item.supplierId && (code.startsWith('2202') || name.includes('应付'))) {
    type = 'payable'
    query.supplierId = item.supplierId
  } else if (code.startsWith('1001') || name.includes('现金')) {
    type = 'cash'
  } else if (code.startsWith('2221') || name.includes('增值税')) {
    type = 'vat'
  } else if (item.materialId || code.startsWith('1403') || code.startsWith('1405')) {
    type = 'quantity'
    if (item.materialId) query.materialId = item.materialId
  }
  return {
    path: `/finance/reports/ledgers/${type}`,
    query,
    title: name ? `${code ? code + ' ' : ''}${name} 明细账簿` : '明细账簿',
  }
}
