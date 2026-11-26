import { financeApi } from '@/api/finance'

const MAX_BUDGET_OPTION_PAGES = 50

/** Load every budget option using the server's real pagination contract. */
export const loadBudgetOptions = async (params = {}, { isCurrent = () => true, onPage = () => {} } = {}) => {
  const { page: _page, pageSize: _pageSize, limit: _limit, ...filters } = params
  const rows = new Map()
  let page = 1
  let pageSize = 100
  while (isCurrent() && page <= MAX_BUDGET_OPTION_PAGES) {
    const response = await financeApi.budgets.getList({ ...filters, page, pageSize })
    if (!isCurrent()) return null
    const result = response.data
    if (!Array.isArray(result?.list)) throw new Error('预算列表响应不完整')
    if (page === 1 && Number.isSafeInteger(Number(result.pageSize)) && Number(result.pageSize) > 0) {
      pageSize = Math.min(Number(result.pageSize), 100)
    }
    const previousSize = rows.size
    for (const item of result.list) {
      if (item?.id === undefined || item.id === null) throw new Error('预算选项缺少编号')
      rows.set(String(item.id), item)
    }
    const options = [...rows.values()]
    onPage(options)
    const total = Number(result.total)
    const hasTotal = result.total !== undefined && result.total !== null && Number.isSafeInteger(total) && total >= 0
    if (hasTotal ? rows.size >= total : result.list.length < pageSize) return options
    if (rows.size === previousSize) throw new Error('预算列表分页未返回完整数据')
    page += 1
  }
  return null
}
