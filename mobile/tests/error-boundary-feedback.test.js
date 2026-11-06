import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { Button, showConfirmDialog, showToast } from 'vant'
import ErrorBoundary from '@/components/ErrorBoundary.vue'

const state = vi.hoisted(() => ({ auth: null, back: vi.fn(), push: vi.fn(), report: vi.fn(), reload: vi.fn() }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('@/api', () => ({ systemApi: { reportClientError: state.report } }))
vi.mock('@/utils/staleResources', () => ({ reloadForStaleResources: state.reload }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: state.back, push: state.push }) }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn(), showConfirmDialog: vi.fn() }))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const open = () => {
  wrapper = shallowMount(ErrorBoundary, { global: { renderStubDefaultSlot: true } })
  wrapper.vm.triggerError(new Error('页面资料读取失败'))
  return wrapper
}
const click = async text => {
  wrapper.findAllComponents(Button).find(item => item.text().includes(text)).vm.$emit('click')
  await flushPromises()
}
beforeEach(() => {
  state.auth = reactive({ isAuthenticated: true, profileLoaded: true, generation: 0, getSessionGeneration() { return this.generation } })
  state.report.mockReset().mockResolvedValue({ data: { accepted: true } })
  state.reload.mockReset().mockReturnValue(false)
  state.back.mockReset(); state.push.mockReset()
  showToast.mockReset(); showConfirmDialog.mockReset().mockResolvedValue(undefined)
})
afterEach(() => { wrapper?.unmount(); wrapper = null; vi.restoreAllMocks() })

describe('mobile error feedback and recovery', () => {
  test('reports a real accepted response without URL queries, credentials or form state', async () => {
    open(); await flushPromises(); await click('反馈问题')
    expect(state.report).toHaveBeenCalledExactlyOnceWith({
      type: 'mobile_feedback', message: '页面资料读取失败', name: 'Error', url: '/', source: 'mobile-manual-feedback'
    })
    expect(showToast).toHaveBeenCalledWith('问题反馈已提交')
  })

  test('only shows success after the server response and coalesces repeated feedback', async () => {
    const pending = deferred(); state.report.mockReturnValueOnce(pending.promise)
    open(); await flushPromises(); await click('反馈问题'); await click('反馈问题')
    expect(state.report).toHaveBeenCalledTimes(1)
    expect(showToast).not.toHaveBeenCalledWith('问题反馈已提交')
    pending.resolve({ data: { accepted: true } }); await flushPromises()
    expect(showToast).toHaveBeenCalledWith('问题反馈已提交')
  })

  test('a rejected server response stays retryable and never claims submission', async () => {
    state.report.mockRejectedValueOnce(new Error('反馈暂时不可用'))
    open(); await flushPromises(); await click('反馈问题')
    expect(showToast).toHaveBeenCalledWith('反馈暂时不可用')
    expect(showToast).not.toHaveBeenCalledWith('问题反馈已提交')
    await click('反馈问题')
    expect(state.report).toHaveBeenCalledTimes(2)
    expect(showToast).toHaveBeenCalledWith('问题反馈已提交')
  })

  test('cancelling confirmation performs no request', async () => {
    showConfirmDialog.mockRejectedValueOnce('cancel')
    open(); await flushPromises(); await click('反馈问题')
    expect(state.report).not.toHaveBeenCalled()
    expect(showToast).not.toHaveBeenCalled()
  })

  test.each(['unconfirmed', 'logged-out'])('does not submit a %s session', async mode => {
    if (mode === 'unconfirmed') state.auth.profileLoaded = false
    else state.auth.isAuthenticated = false
    open(); await flushPromises(); await click('反馈问题')
    expect(showConfirmDialog).not.toHaveBeenCalled()
    expect(state.report).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('请登录后再提交问题反馈')
  })

  test.each(['leave', 'account'])('does not submit after %s while confirmation is open', async mode => {
    const pending = deferred(); showConfirmDialog.mockReturnValueOnce(pending.promise)
    open(); await flushPromises(); await click('反馈问题')
    if (mode === 'leave') { wrapper.unmount(); wrapper = null }
    else state.auth.generation++
    pending.resolve(); await flushPromises()
    expect(state.report).not.toHaveBeenCalled()
  })

  test.each(['leave', 'account'])('does not toast a late feedback result after %s', async mode => {
    const pending = deferred(); state.report.mockReturnValueOnce(pending.promise)
    open(); await flushPromises(); await click('反馈问题')
    if (mode === 'leave') { wrapper.unmount(); wrapper = null }
    else state.auth.generation++
    pending.resolve({ data: { accepted: true } }); await flushPromises()
    expect(showToast).not.toHaveBeenCalledWith('问题反馈已提交')
  })

  test('handles non Error throw values and resource recovery remains manual after one attempt', async () => {
    open()
    expect(() => wrapper.vm.triggerError(null)).not.toThrow()
    wrapper.vm.triggerError(new Error('Failed to fetch dynamically imported module'))
    await flushPromises()
    expect(state.reload).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('资源加载失败')
    expect(wrapper.text()).toContain('刷新页面')
  })

  test('retry re-renders the child and preserves a repeated child error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = defineComponent({ setup: () => () => { throw new Error('页面资料读取失败') } })
    wrapper = mount(ErrorBoundary, { slots: { default: () => h(broken) } })
    await flushPromises()
    expect(wrapper.vm.hasError).toBe(true)
    await click('重试')
    expect(wrapper.vm.hasError).toBe(true)
    expect(showToast).not.toHaveBeenCalledWith('重试成功')
  })
})
