export const extractApiData = (res, defaultValue = {}) => {
  return res?.data?.data ?? res?.data ?? res ?? defaultValue
}

export const extractApiList = (res) => {
  const data = extractApiData(res, [])
  if (Array.isArray(data)) return data
  const list = data?.list || data?.items || data?.rows || data?.accounts
  if (Array.isArray(list)) return list

  if (data && typeof data === 'object') {
    const nested = data.data
    if (Array.isArray(nested)) return nested
    if (nested && typeof nested === 'object') {
      const nestedArrayKey = Object.keys(nested).find((key) => Array.isArray(nested[key]))
      if (nestedArrayKey) return nested[nestedArrayKey]
    }

    const arrayKey = Object.keys(data).find((key) => Array.isArray(data[key]))
    if (arrayKey) return data[arrayKey]
  }

  return []
}

export const getResponseList = extractApiList

export const toPagedResponse = (list = []) => ({
  data: {
    list,
    total: list.length
  }
})

export const filterByKeyword = (list = [], keyword, fields = []) => {
  const normalizedKeyword = String(keyword || '').trim().toLowerCase()
  if (!normalizedKeyword) return list

  return list.filter((item) =>
    fields.some((field) =>
      String(item?.[field] ?? '').toLowerCase().includes(normalizedKeyword)
    )
  )
}

export const extractApiTotal = (res, fallback = -1) => {
  const data = extractApiData(res)
  const raw = res?.data ?? res
  const candidates = [
    data?.total,
    data?.count,
    data?.pagination?.total,
    raw?.total,
    raw?.count,
    raw?.pagination?.total,
    raw?.data?.total,
    raw?.data?.count,
    raw?.data?.pagination?.total
  ]
  const total = candidates.find((value) => value !== undefined && value !== null)
  return total === undefined ? fallback : Number(total)
}

export const extractApiPaginated = (res, options = {}) => {
  const data = extractApiData(res)
  const list = extractApiList(res)
  const totalFallback = Object.prototype.hasOwnProperty.call(options, 'totalFallback')
    ? options.totalFallback
    : list.length
  const total = extractApiTotal(res, totalFallback)

  return {
    list,
    total,
    page: data?.page,
    pageSize: data?.pageSize || data?.limit,
    payload: data
  }
}

/** Load lookup pages without dropping records after the first server page (bounded by maxPages). */
export async function collectApiPages(fetchPage, params = {}, isCurrent = () => true) {
  const { maxPages: rawMaxPages, ...queryParams } = params || {}
  const maxPages = Math.max(1, Number(rawMaxPages) || 10)
  const pageSize = Number(queryParams.pageSize) || 100
  const rows = []
  const seen = new Set()
  for (let page = 1; page <= maxPages && isCurrent(); page++) {
    const response = await fetchPage({ ...queryParams, page, pageSize, limit: pageSize })
    if (!isCurrent()) return []
    const parsed = extractApiPaginated(response, { totalFallback: -1 })
    const additions = parsed.list.filter(item => {
      const key = item?.id == null ? JSON.stringify(item) : String(item.id)
      if (seen.has(key)) return false
      seen.add(key); return true
    })
    rows.push(...additions)
    if (!parsed.list.length || !additions.length ||
      (Number.isFinite(parsed.total) && parsed.total >= 0
        ? rows.length >= parsed.total
        : parsed.list.length < (Number(parsed.pageSize) || pageSize))) return rows
  }
  return isCurrent() ? rows : []
}
