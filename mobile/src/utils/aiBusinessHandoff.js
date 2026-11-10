import { watch } from 'vue'

const FILTER_KEYS = ['keyword', 'search', 'status', 'operator', 'taskId', 'productId', 'materialId', 'locationId',
  'startDate', 'endDate', 'customerId', 'supplierId', 'receiptNo', 'requisitionNo', 'orderNo', 'type', 'result', 'stockStatus', 'materialCode']
const positiveInteger = (value, maximum) => {
  if (!['string', 'number'].includes(typeof value) || String(value).trim() === '') return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) && parsed > 0 && parsed <= maximum ? parsed : undefined
}

/** Preserve only supported business filters, never operation credentials or arbitrary query keys. */
export function getAiBusinessHandoff(query = {}) {
  query = query || {}
  const filters = {}
  for (const key of FILTER_KEYS) {
    const value = query[key]
    if (['string', 'number'].includes(typeof value) && String(value).trim()) filters[key] = String(value).trim().slice(0, 200)
  }
  return { ...filters, page: positiveInteger(query.page, 1000000) || 1,
    pageSize: positiveInteger(query.pageSize ?? query.limit, 100) || 20 }
}

export function watchAiBusinessHandoff(router, apply) {
  const path = router.currentRoute?.value?.path
  let previous = getAiBusinessHandoff(router.currentRoute?.value?.query)
  watch(() => router.currentRoute?.value?.query, query => {
    if (router.currentRoute?.value?.path !== path) return
    const next = getAiBusinessHandoff(query)
    if (JSON.stringify(previous) === JSON.stringify(next)) return
    previous = next
    apply(next)
  }, { deep: true })
}

export function getAiBusinessFilterParams(handoff = {}) {
  return Object.fromEntries(Object.entries(handoff).filter(([key]) =>
    !['page', 'pageSize', 'keyword', 'search', 'status', 'receiptNo', 'requisitionNo', 'orderNo', 'stockStatus'].includes(key)))
}

export function appendAiBusinessHandoff(route, args = {}, pagination = {}) {
  if (!route) return ''
  const hashAt = route.indexOf('#')
  const hash = hashAt < 0 ? '' : route.slice(hashAt)
  const base = hashAt < 0 ? route : route.slice(0, hashAt)
  const queryAt = base.indexOf('?')
  const pathname = queryAt < 0 ? base : base.slice(0, queryAt)
  const params = new URLSearchParams(queryAt < 0 ? '' : base.slice(queryAt + 1))
  const selected = getAiBusinessHandoff(args)
  for (const key of FILTER_KEYS) if (selected[key] !== undefined) params.set(key, selected[key])
  const page = positiveInteger(pagination.page ?? pagination.currentPage ?? args.page, 1000000)
  const pageSize = positiveInteger(pagination.pageSize ?? args.pageSize, 100)
  if (page !== undefined) params.set('page', String(page))
  if (pageSize !== undefined) params.set('pageSize', String(pageSize))
  return `${pathname}${params.size ? `?${params.toString()}` : ''}${hash}`
}
