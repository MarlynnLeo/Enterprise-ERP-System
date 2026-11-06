import { extractApiPaginated } from './apiHelper'

// List search endpoints can return prefix matches or paginate an exact match.
// Never use the first search hit as the identity of a scanned business record.
export async function findExactScanMatch(fetchPage, code, { field = 'code', filter = 'code', isCurrent = () => true } = {}) {
  const scannedCode = String(code ?? '').trim()
  if (!scannedCode) return null
  const pageSize = 100
  const seenPages = new Set()
  let received = 0

  for (let page = 1; isCurrent(); page++) {
    const response = await fetchPage({ [filter]: scannedCode, page, pageSize })
    if (!isCurrent()) return null
    const { list: items, total, pageSize: actualPageSize } = extractApiPaginated(response, { totalFallback: -1 })
    const match = items.find((item) => String(item?.[field] ?? '').trim() === scannedCode)
    if (match) return match

    received += items.length
    const pageKey = JSON.stringify(items.map((item) => [item.id, item[field]]))
    if (
      items.length === 0 ||
      (Number.isFinite(total) && total >= 0 ? received >= total : items.length < (Number(actualPageSize) || pageSize)) ||
      seenPages.has(pageKey)
    ) return null
    seenPages.add(pageKey)
  }
  return null
}
