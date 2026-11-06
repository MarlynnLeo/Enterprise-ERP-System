import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { showToast } from 'vant'
import Login from '@/views/Login.vue'

const state = vi.hoisted(() => ({ generation: 0, route: { query: {} }, login: vi.fn(), replace: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ login: state.login, mustChangePassword: false, getSessionGeneration: () => state.generation }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ replace: state.replace }), useRoute: () => state.route }))
vi.mock('vant', () => ({ showToast: vi.fn() }))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const open = () => { wrapper = shallowMount(Login); wrapper.vm.username = 'unit-user'; wrapper.vm.password = 'unit-test-password'; return wrapper }
const closeSuccessToast = () => showToast.mock.calls.find(([arg]) => arg?.message === '登录成功')?.[0].onClose()
beforeEach(() => { vi.clearAllMocks(); state.generation = 0; state.route.query = {}; state.login.mockResolvedValue(true); state.replace.mockResolvedValue(); })
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.restoreAllMocks() })

describe('mobile login completion', () => {
  test('accepts a confirmed Cookie login when browser storage is denied', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage blocked') })
    open(); await wrapper.get('form').trigger('submit'); await flushPromises(); closeSuccessToast(); await flushPromises()
    expect(state.login).toHaveBeenCalledExactlyOnceWith({ username: 'unit-user', password: 'unit-test-password' })
    expect(state.replace).toHaveBeenCalledWith('/')
    expect(wrapper.vm.failCount).toBe(0)
  })
  test('only one pending login can run even with repeated native submit events', async () => {
    const pending = deferred(); state.login.mockReturnValueOnce(pending.promise)
    open(); await wrapper.get('form').trigger('submit'); await wrapper.get('form').trigger('submit')
    expect(state.login).toHaveBeenCalledTimes(1)
    pending.resolve(true); await flushPromises(); await wrapper.vm.onSubmit()
    expect(state.login).toHaveBeenCalledTimes(1)
  })
  test('a login completing after the view is gone does not show success or navigate', async () => {
    const pending = deferred(); state.login.mockReturnValueOnce(pending.promise)
    open(); const action = wrapper.vm.onSubmit(); wrapper.unmount(); wrapper = null
    pending.resolve(true); await action
    expect(showToast).not.toHaveBeenCalled()
    expect(state.replace).not.toHaveBeenCalled()
  })
  test.each(['leave', 'account'])('an old login toast cannot navigate after %s', async action => {
    open(); await wrapper.vm.onSubmit()
    if (action === 'leave') { wrapper.unmount(); wrapper = null }
    if (action === 'account') state.generation++
    closeSuccessToast(); await flushPromises()
    expect(state.replace).not.toHaveBeenCalled()
  })
  test.each(['//external.test', '/\\external.test', '/login?redirect=/inventory'])('rejects unsafe or self login redirect %s', async redirect => {
    state.route.query.redirect = redirect; open(); await wrapper.vm.onSubmit(); closeSuccessToast(); await flushPromises()
    expect(state.replace).toHaveBeenCalledWith('/')
  })
  test('returns to the requested business path with its filters', async () => {
    state.route.query.redirect = '/inventory/stock?locationId=7'; open(); await wrapper.vm.onSubmit(); closeSuccessToast(); await flushPromises()
    expect(state.replace).toHaveBeenCalledWith('/inventory/stock?locationId=7')
  })
})
