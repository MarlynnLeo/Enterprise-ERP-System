import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { createPinia, disposePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { useCustomNav } from '@/views/dashboard/composables/useCustomNav'
import { checkRoutePermission } from '@/views/dashboard/composables/customNavConstants'

const mocks = vi.hoisted(() => ({
  auth: null, menus: null, router: null,
  get: vi.fn(), save: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn()
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }))
vi.mock('@/stores/permissionStore', () => ({ usePermissionStore: () => mocks.menus }))
vi.mock('vue-router', () => ({ useRouter: () => mocks.router }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: key => key }) }))
vi.mock('@/api/user', () => ({ userApi: { getCustomNav: mocks.get, saveCustomNav: mocks.save } }))
vi.mock('@/utils/logger', () => ({ default: { warn: vi.fn() } }))
vi.mock('element-plus', () => ({ ElMessage: { success: mocks.success, warning: mocks.warning, error: mocks.error } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: mocks.success, warning: mocks.warning, error: mocks.error } }))

const orders = '/purchase/orders'
const stock = '/inventory/stock'
const cacheKey = id => `erp_dashboard_custom_nav_${id}`
const cached = id => JSON.parse(localStorage.getItem(cacheKey(id)))
const menuTree = () => [{ path: orders, name: 'Orders' }, { path: stock, name: 'Stock' }]
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
let pinia
const wrappers = []
const createNav = () => {
  let nav
  const wrapper = mount({ setup() { nav = useCustomNav(); return {} }, template: '<div />' }, {
    global: { plugins: [pinia] }
  })
  wrappers.push(wrapper)
  return { nav, wrapper, paths: () => nav.favoriteNavList.value.map(item => item.path) }
}
beforeEach(() => {
  pinia = createPinia()
  mocks.auth = reactive({
    user: { id: 1 }, isAuthenticated: true, permissionsLoaded: true, isAdmin: false,
    permissions: ['purchase:orders', 'inventory:stock'],
    hasPermission(permission) { return this.permissions.includes(permission) },
    hasChildPermission() { return false }
  })
  mocks.menus = reactive({ preparedMenuTree: menuTree() })
  mocks.router = { resolve: path => ({
    name: path === '/missing' ? 'NotFound' : path,
    matched: [{ path }], meta: { permission: path.slice(1).replace('/', ':') }
  }) }
  mocks.get.mockReset().mockResolvedValue({ data: null })
  mocks.save.mockReset().mockImplementation(paths => Promise.resolve({ data: paths }))
})
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  disposePinia(pinia)
  localStorage.clear()
})

describe('custom navigation persistence and session lifecycle', () => {
  test('reorders visible items after a permission removes a hidden editor entry', async () => {
    const state = createNav()
    await flushPromises()
    state.nav.openConfigDialog()
    state.nav.editingPaths.value = [orders, '/missing', stock]
    state.nav.moveDown(0)
    expect(state.nav.editingPaths.value).toEqual([stock, orders])
  })

  test('does not reset the editor when the same account profile refreshes', async () => {
    const state = createNav()
    await flushPromises()
    state.nav.openConfigDialog()
    state.nav.editingPaths.value = [stock]
    mocks.auth.user = { id: 1, realName: 'Updated name' }
    await flushPromises()
    expect(state.nav.dialogVisible.value).toBe(true)
    expect(state.nav.editingPaths.value).toEqual([stock])
    expect(mocks.get).toHaveBeenCalledTimes(1)
  })

  test('retains a cloud configuration until delayed permission menus arrive', async () => {
    mocks.menus.preparedMenuTree = []
    mocks.get.mockResolvedValue({ data: [stock, stock] })
    const state = createNav()
    await flushPromises()
    expect(state.paths()).toEqual([])
    mocks.menus.preparedMenuTree = menuTree()
    await flushPromises()
    expect(state.paths()).toEqual([stock])
    expect(mocks.save).not.toHaveBeenCalled()
  })

  test('treats an empty server configuration as intentional and does not restore defaults', async () => {
    localStorage.setItem(cacheKey(1), JSON.stringify([orders]))
    mocks.get.mockResolvedValue({ data: [] })
    const state = createNav()
    await flushPromises()
    expect(state.paths()).toEqual([])
    expect(cached(1)).toEqual({ paths: [], pending: false })
    expect(mocks.save).not.toHaveBeenCalled()
    mocks.menus.preparedMenuTree = menuTree()
    await flushPromises()
    expect(state.paths()).toEqual([])
  })

  test('migrates an explicitly empty local configuration only when the server is unconfigured', async () => {
    localStorage.setItem(cacheKey(1), '[]')
    createNav()
    await flushPromises()
    expect(mocks.save).toHaveBeenCalledWith([], expect.objectContaining({ signal: expect.any(AbortSignal) }))
  })

  test.each([
    ['selection', [stock], [orders]],
    ['cleared selection', [], [orders]],
    ['pending selection after server reset', [stock], null]
  ])('keeps an offline %s through session recreation and retries before clearing pending', async (_name, paths, cloudPaths) => {
    mocks.get.mockResolvedValueOnce({ data: [orders] }).mockResolvedValueOnce({ data: cloudPaths })
    mocks.save.mockRejectedValueOnce(new Error('offline'))
    const first = createNav()
    await flushPromises()
    first.nav.openConfigDialog()
    first.nav.editingPaths.value = paths
    await first.nav.saveConfig()
    expect(cached(1)).toEqual({ paths, pending: true })
    first.wrapper.unmount()
    disposePinia(pinia)
    pinia = createPinia()

    const retry = deferred()
    mocks.save.mockReturnValueOnce(retry.promise)
    const restored = createNav()
    await flushPromises()
    expect(restored.paths()).toEqual(paths)
    expect(cached(1)).toEqual({ paths, pending: true })
    expect(mocks.save.mock.calls[1][0]).toEqual(paths)
    retry.resolve({ data: paths })
    await flushPromises()
    expect(cached(1)).toEqual({ paths, pending: false })
  })

  test('honors a server reset instead of uploading an already synchronized local snapshot', async () => {
    localStorage.setItem(cacheKey(1), JSON.stringify({ paths: [stock], pending: false }))
    const state = createNav()
    await flushPromises()
    expect(state.paths()).toEqual([orders, stock])
    expect(cached(1)).toEqual({ paths: null, pending: false })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  test('an older successful save cannot clear the pending marker on a newer failed edit', async () => {
    mocks.get.mockResolvedValue({ data: [orders, stock] })
    const firstSave = deferred()
    mocks.save.mockReturnValueOnce(firstSave.promise).mockRejectedValueOnce(new Error('offline'))
    const state = createNav()
    await flushPromises()
    const first = state.nav.directRemoveFavorite(orders)
    await flushPromises()
    const second = state.nav.directRemoveFavorite(stock)
    firstSave.resolve({ data: [stock] })
    await Promise.all([first, second])
    expect(cached(1)).toEqual({ paths: [], pending: true })
  })

  test('a late cloud read cannot overwrite a newer saved edit', async () => {
    const request = deferred()
    mocks.get.mockReturnValue(request.promise)
    const state = createNav()
    state.nav.openConfigDialog()
    state.nav.editingPaths.value = [stock]
    await state.nav.saveConfig()
    request.resolve({ data: [orders] })
    await flushPromises()
    expect(state.paths()).toEqual([stock])
    expect(cached(1)).toEqual({ paths: [stock], pending: false })
  })

  test('ignores an old account response and resets its open editor on account change', async () => {
    const old = deferred()
    mocks.get.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: [stock] })
    const state = createNav()
    state.nav.openConfigDialog()
    mocks.auth.user = { id: 2 }
    expect(state.nav.dialogVisible.value).toBe(false)
    await flushPromises()
    old.resolve({ data: [orders] })
    await flushPromises()
    expect(state.paths()).toEqual([stock])
    expect(cached(2)).toEqual({ paths: [stock], pending: false })
    expect(mocks.get.mock.calls[0][0].signal.aborted).toBe(true)
  })

  test('does not send queued old-account writes using a new account session', async () => {
    mocks.get.mockResolvedValueOnce({ data: [orders, stock] }).mockResolvedValueOnce({ data: [] })
    const pending = deferred()
    mocks.save.mockReturnValueOnce(pending.promise)
    const state = createNav()
    await flushPromises()
    const first = state.nav.directRemoveFavorite(orders)
    await flushPromises()
    const second = state.nav.directRemoveFavorite(stock)
    expect(mocks.save).toHaveBeenCalledTimes(1)
    mocks.auth.user = { id: 2 }
    await flushPromises()
    pending.resolve({ data: [stock] })
    await Promise.all([first, second])
    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(mocks.save.mock.calls[0][1].signal.aborted).toBe(true)
    expect(state.paths()).toEqual([])
    expect(mocks.success).not.toHaveBeenCalled()
  })

  test('reports cloud failure accurately and keeps the editor available for retry', async () => {
    mocks.save.mockRejectedValueOnce(new Error('offline'))
    const state = createNav()
    await flushPromises()
    state.nav.openConfigDialog()
    state.nav.editingPaths.value = [stock, stock]
    await state.nav.saveConfig()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('云端同步失败'))
    expect(state.nav.dialogVisible.value).toBe(true)
    expect(state.nav.saving.value).toBe(false)
    expect(mocks.save.mock.calls[0][0]).toEqual([stock])
    await state.nav.saveConfig()
    expect(state.nav.dialogVisible.value).toBe(false)
    expect(mocks.success).toHaveBeenCalledTimes(1)
  })

  test('shares state without losing the account watcher after its first component unmounts', async () => {
    mocks.get.mockResolvedValueOnce({ data: [orders] }).mockResolvedValueOnce({ data: [stock] })
    const first = createNav()
    const second = createNav()
    await flushPromises()
    expect(mocks.get).toHaveBeenCalledTimes(1)
    first.wrapper.unmount()
    mocks.auth.user = { id: 2 }
    await flushPromises()
    expect(second.paths()).toEqual([stock])
    expect(mocks.get).toHaveBeenCalledTimes(2)
    mocks.auth.isAuthenticated = false
    expect(second.paths()).toEqual([])
  })

  test('immediately hides revoked paths and rejects invalid ordering indexes', async () => {
    mocks.get.mockResolvedValue({ data: [orders, stock] })
    const state = createNav()
    await flushPromises()
    mocks.auth.permissions = ['inventory:stock']
    expect(state.paths()).toEqual([stock])
    state.nav.openConfigDialog()
    state.nav.moveUp(100)
    state.nav.moveDown(-1)
    expect(state.nav.editingPaths.value).toEqual([stock])
    state.nav.toggleSelectMenu(orders)
    expect(state.nav.editingPaths.value).toEqual([stock])
  })

  test('applies effective route permissions and rejects nonexistent routes even for admins', () => {
    const router = { resolve: () => ({ matched: [{ meta: { permission: 'finance' } }], meta: { permission: 'purchase:orders' } }) }
    expect(checkRoutePermission(orders, mocks.auth, router)).toBe(true)
    expect(checkRoutePermission(orders, mocks.auth, router, { permission: ['finance:denied'] })).toBe(false)
    mocks.auth.isAdmin = true
    expect(checkRoutePermission('/missing', mocks.auth, mocks.router)).toBe(false)
    expect(checkRoutePermission(orders, mocks.auth, null)).toBe(false)
  })
})
