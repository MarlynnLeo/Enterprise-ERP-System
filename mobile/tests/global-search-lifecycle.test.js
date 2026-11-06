import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { Search, List, showConfirmDialog, showToast } from 'vant'
import GlobalSearch from '@/views/GlobalSearch.vue'

const state = vi.hoisted(() => ({ auth: null,
  router: { back: vi.fn(), go: vi.fn(), push: vi.fn(), resolve: vi.fn() },
  base: Object.fromEntries(['getMaterials', 'getSuppliersList', 'getBoms', 'getLocations'].map(name => [name, vi.fn()])),
  sales: { getCustomers: vi.fn(), getSalesOrders: vi.fn() }, inventory: { getLocations: vi.fn() },
  purchase: { getOrders: vi.fn() }, production: { getTasks: vi.fn() }
}))
vi.mock('@/api', () => ({ baseDataApi: state.base, salesApi: state.sales, inventoryApi: state.inventory, purchaseApi: state.purchase, productionApi: state.production }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => state.router }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn(), showConfirmDialog: vi.fn() }))

const groups = [state.base, state.sales, state.inventory, state.purchase, state.production]
const response = (list, total = list.length) => ({ data: { list, total } })
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const open = () => { wrapper = shallowMount(GlobalSearch, { global: { renderStubDefaultSlot: true } }); return wrapper }
const search = async keyword => {
  wrapper.findComponent(Search).vm.$emit('update:modelValue', keyword)
  wrapper.findComponent(Search).vm.$emit('search', keyword)
  await flushPromises()
}
beforeEach(() => {
  localStorage.clear()
  state.auth = reactive({ userId: 7, generation: 0, allowed: ['*'],
    hasPermission(permission) { return this.allowed.includes('*') || this.allowed.includes(permission) },
    hasChildPermission: () => false, getSessionGeneration() { return this.generation }
  })
  for (const group of groups) for (const fn of Object.values(group)) fn.mockReset().mockResolvedValue(response([]))
  for (const fn of Object.values(state.router)) fn.mockReset()
  state.router.resolve.mockImplementation(path => ({ path, matched: [{ path }] }))
  showToast.mockReset(); showConfirmDialog.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.restoreAllMocks() })

describe('mobile global business search', () => {
  test('searches only permitted endpoints and preserves a disabled material status', async () => {
    state.auth.allowed = ['basedata:materials:view']
    state.base.getMaterials.mockResolvedValue(response([{ id: 1, code: 'MAT-1', name: '停用物料', status: 0 }]))
    open(); await search('MAT-1')
    expect(state.base.getMaterials).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ keyword: 'MAT-1', search: 'MAT-1', page: 1, pageSize: 10 }))
    expect(state.sales.getCustomers).not.toHaveBeenCalled()
    expect(state.sales.getSalesOrders).not.toHaveBeenCalled()
    expect(state.base.getSuppliersList).not.toHaveBeenCalled()
    expect(state.production.getTasks).not.toHaveBeenCalled()
    expect(wrapper.vm.currentResults[0].status).toBe('inactive')
  })

  test('loads the actual second page with the same keyword', async () => {
    state.auth.allowed = ['basedata:materials:view']
    state.base.getMaterials.mockImplementation(async ({ page }) => response(page === 1
      ? Array.from({ length: 10 }, (_, index) => ({ id: index + 1, code: `MAT-${index + 1}`, name: '物料' }))
      : [{ id: 11, code: 'MAT-11', name: '后页物料' }], 11))
    open(); await search('MAT')
    expect(wrapper.vm.finished).toBe(false)
    wrapper.findComponent(List).vm.$emit('load'); await flushPromises()
    expect(state.base.getMaterials).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2, keyword: 'MAT' }))
    expect(wrapper.vm.currentResults).toHaveLength(11)
    expect(wrapper.vm.currentResults.at(-1).title).toBe('后页物料')
    expect(wrapper.vm.finished).toBe(true)
  })

  test('coalesces repeated load events and stops a server repeating its first page', async () => {
    state.auth.allowed = ['basedata:materials:view']
    const firstPage = response(Array.from({ length: 10 }, (_, id) => ({ id, code: `MAT-${id}` })), 100)
    const next = deferred()
    state.base.getMaterials.mockResolvedValueOnce(firstPage).mockReturnValueOnce(next.promise)
    open(); await search('MAT')
    const a = wrapper.vm.onLoad(), b = wrapper.vm.onLoad()
    expect(state.base.getMaterials).toHaveBeenCalledTimes(2)
    next.resolve(firstPage); await Promise.all([a, b])
    expect(wrapper.vm.currentResults).toHaveLength(10)
    expect(wrapper.vm.finished).toBe(true)
  })

  test('does not drop later results when the server caps pages below the requested size', async () => {
    state.auth.allowed = ['basedata:materials:view']
    state.base.getMaterials.mockImplementation(async ({ page }) => response(
      Array.from({ length: page < 5 ? 2 : 1 }, (_, index) => ({ id: (page - 1) * 2 + index + 1, name: '物料' })), 9
    ))
    open(); await search('物料')
    for (let page = 2; page <= 5; page++) {
      expect(wrapper.vm.finished).toBe(false)
      await wrapper.vm.onLoad()
    }
    expect(wrapper.vm.currentResults).toHaveLength(9)
    expect(state.base.getMaterials).toHaveBeenCalledTimes(5)
    expect(wrapper.vm.finished).toBe(true)
  })

  test('a category switch and refresh keep real loading and restart every source from page one', async () => {
    const old = deferred(), refresh = deferred()
    state.base.getMaterials.mockReturnValueOnce(old.promise).mockReturnValueOnce(refresh.promise)
    open(); await search('1')
    wrapper.vm.selectCategory('materials')
    expect(wrapper.vm.loading).toBe(true)
    const pending = wrapper.vm.onRefresh()
    expect(wrapper.vm.refreshing).toBe(true)
    old.resolve(response([{ id: 1, name: '旧查询' }])); await flushPromises()
    expect(wrapper.vm.loading).toBe(true)
    refresh.resolve(response([{ id: 2, name: '新查询' }])); await pending
    expect(wrapper.vm.currentResults.map(item => item.title)).toEqual(['新查询'])
    expect(wrapper.vm.refreshing).toBe(false)
    expect(state.base.getMaterials.mock.calls.every(([params]) => params.page === 1)).toBe(true)
  })

  test('late results and errors cannot overwrite a newer keyword or spinner', async () => {
    state.auth.allowed = ['basedata:materials:view']
    const old = deferred(), current = deferred()
    state.base.getMaterials.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    open(); await search('旧型号'); await search('新型号')
    old.reject(new Error('旧查询失败')); await flushPromises()
    expect(wrapper.vm.loading).toBe(true)
    expect(wrapper.vm.loadError).toBe(false)
    current.resolve(response([{ id: 2, name: '新型号', code: 'NEW' }])); await flushPromises()
    expect(wrapper.vm.currentResults.map(item => item.title)).toEqual(['新型号'])
    expect(showToast).not.toHaveBeenCalledWith('搜索失败，请重试')
  })

  test.each(['clear', 'edit', 'leave', 'account'])('ignores a pending query after %s', async action => {
    state.auth.allowed = ['basedata:materials:view']
    const pending = deferred(); state.base.getMaterials.mockReturnValueOnce(pending.promise)
    open(); await search('旧型号')
    const vm = wrapper.vm
    if (action === 'clear') wrapper.findComponent(Search).vm.$emit('clear')
    if (action === 'edit') wrapper.findComponent(Search).vm.$emit('update:modelValue', '新输入')
    if (action === 'leave') { wrapper.unmount(); wrapper = null }
    if (action === 'account') state.auth.generation++
    pending.resolve(response([{ id: 1, name: '旧型号' }])); await flushPromises()
    expect(vm.searchResults.materials).toEqual([])
  })

  test('keeps successful modules visible while a failed module can retry', async () => {
    state.base.getMaterials.mockRejectedValueOnce(new Error('物料暂时不可用')).mockResolvedValueOnce(response([{ id: 2, name: '物料恢复' }]))
    state.sales.getSalesOrders.mockResolvedValue(response([{ id: 1, orderNo: 'SO-1' }]))
    open(); await search('1')
    expect(wrapper.vm.currentResults.some(item => item.title === 'SO-1')).toBe(true)
    expect(wrapper.vm.loadError).toBe(true)
    expect(wrapper.find('.no-results').exists()).toBe(false)
    wrapper.findComponent(List).vm.$emit('load'); await flushPromises()
    expect(wrapper.vm.currentResults.map(item => item.title)).toContain('物料恢复')
    expect(wrapper.vm.loadError).toBe(false)
    expect(state.sales.getSalesOrders).toHaveBeenCalledTimes(1)
  })

  test('shows an error rather than an empty search when every service failed', async () => {
    for (const group of groups) for (const fn of Object.values(group)) fn.mockRejectedValue(new Error('网络中断'))
    open(); await search('MODEL')
    expect(wrapper.findComponent(List).props('error')).toBe(true)
    expect(wrapper.find('.no-results').exists()).toBe(false)
  })

  test('uses real task codes and BOM product titles and respects draft approval', async () => {
    state.production.getTasks.mockResolvedValue(response([{ id: 1, code: 'TASK-1', productName: '生产产品' }]))
    state.base.getBoms.mockResolvedValue(response([{ id: 2, productName: 'BOM产品', productCode: 'MAT-2', status: 1, approvedBy: null }]))
    open(); await search('1')
    expect(wrapper.vm.searchResults.tasks[0].title).toBe('TASK-1')
    expect(wrapper.vm.searchResults.boms[0]).toMatchObject({ title: 'BOM产品', subtitle: 'MAT-2', status: 'draft' })
    await wrapper.vm.viewDetail(wrapper.vm.searchResults.boms[0])
    expect(state.router.push).toHaveBeenCalledWith('/basedata/boms/2')
  })

  test('denied storage does not turn a completed search into a failure', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('storage blocked') })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked') })
    state.base.getMaterials.mockResolvedValue(response([{ id: 1, name: '实际物料' }]))
    open(); await search('物料')
    expect(wrapper.vm.currentResults.map(item => item.title)).toContain('实际物料')
    expect(wrapper.vm.searchHistory).toEqual(['物料'])
    expect(wrapper.vm.loadError).toBe(false)
  })

  test('clears account history on an ordinary resolved confirmation and cancels correctly', async () => {
    localStorage.setItem('global_search_history:7', JSON.stringify(['旧搜索']))
    open(); await wrapper.vm.clearHistory()
    expect(wrapper.vm.searchHistory).toEqual([])
    expect(localStorage.getItem('global_search_history:7')).toBeNull()
    wrapper.vm.searchHistory = ['保留搜索']
    showConfirmDialog.mockRejectedValueOnce('cancel')
    await wrapper.vm.clearHistory()
    expect(wrapper.vm.searchHistory).toEqual(['保留搜索'])
  })

  test('ignores malformed or another account history and retires the shared legacy key', () => {
    localStorage.setItem('global_search_history', JSON.stringify(['其他账号']))
    localStorage.setItem('global_search_history:7', JSON.stringify({ malformed: true }))
    localStorage.setItem('global_search_history:8', JSON.stringify(['账号乙']))
    open()
    expect(wrapper.vm.searchHistory).toEqual([])
    expect(localStorage.getItem('global_search_history')).toBeNull()
  })
})
