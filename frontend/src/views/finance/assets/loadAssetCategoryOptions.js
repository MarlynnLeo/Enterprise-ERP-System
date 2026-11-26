import { parseListData } from '@/utils/responseParser'

const MAX_ASSET_CATEGORY_OPTION_PAGES = 50

export async function loadAssetCategoryOptions(api) {
  const categories = new Map()
  for (let page = 1; page <= MAX_ASSET_CATEGORY_OPTION_PAGES; page += 1) {
    const response = await api.getAssetCategories({ page, limit: 100 })
    const list = parseListData(response, { enableLog: false })
    const previousSize = categories.size
    list.forEach(category => categories.set(String(category.id), category))
    const total = Number(response.pagination?.total ?? response.data?.pagination?.total ?? response.data?.total ?? response.total ?? list.length)
    if (categories.size >= total) return [...categories.values()]
    if (!list.length || categories.size === previousSize) throw new Error('资产类别分页数据不完整，请重新加载')
  }
  return [...categories.values()]
}
