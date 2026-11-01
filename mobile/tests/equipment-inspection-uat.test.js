import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, showToast } from 'vant'
import CreateCheck from '@/views/equipment/CreateCheck.vue'
import { permission } from '@/directives/permission'

const state = vi.hoisted(() => ({ auth: null, list: vi.fn(), save: vi.fn(), go: vi.fn() }))
vi.mock('@/api', () => ({ equipmentApi: { getList: state.list, addInspection: state.save } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ go: state.go }) }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn() }))
const equipment = { id: 7, code: 'EQ-7', name: '主轴设备' }
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
let wrapper
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const input = async (label, value) => { await field(label).get('input,textarea').setValue(value); await flushPromises() }
const click = async text => {
  const button = wrapper.findAll('button').find(item => item.text() === text)
  expect(button).toBeDefined()
  await button.trigger('click'); await flushPromises()
}
const open = async () => {
  wrapper = mount(CreateCheck, { attachTo: document.body, global: { directives: { permission } } })
  await flushPromises()
  await wrapper.get('.van-cell--clickable').trigger('click')
  await flushPromises()
  await wrapper.get('.eq-item').trigger('click')
  await flushPromises()
}
beforeEach(() => {
  state.auth = reactive({ user: { realName: '李工' }, permissionsLoaded: true, permissions: ['production:equipment:update'],
    hasPermission(value) { return this.permissions.includes(value) }, hasChildPermission: () => false })
  state.list.mockReset().mockResolvedValue({ data: { list: [equipment] } })
  state.save.mockReset().mockResolvedValue({ data: { id: 11 } })
  state.go.mockReset()
  showToast.mockClear()
})
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = '' })
describe('real Vant equipment inspection buttons', () => {
  test('a selected device submits valid date and operator from actual fields', async () => {
    await open()
    await input('检查日期', '2026-09-20')
    await input('检查内容', '检查主轴')
    await click('提交点检')
    expect(state.save).toHaveBeenCalledWith(7, expect.objectContaining({ inspectionDate: '2026-09-20', inspector: '李工', inspectionItems: '检查主轴', result: 'pass' }))
    expect(state.go).toHaveBeenCalledWith(-1)
    expect(wrapper.text()).toContain('点检已提交，返回')
  })
  test('double click and device changes are blocked during submission; a completed form cannot save twice', async () => {
    await open()
    const pending = deferred()
    state.save.mockReturnValueOnce(pending.promise)
    const button = wrapper.findAll('button').find(item => item.text() === '提交点检')
    await button.trigger('click')
    await button.trigger('click')
    await wrapper.vm.pickEquipment({ id: 8, name: '另一设备' })
    expect(state.save).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.selectedEquipment.id).toBe(7)
    pending.resolve({ data: { id: 11 } }); await flushPromises()
    await wrapper.vm.handleSubmit()
    expect(state.save).toHaveBeenCalledTimes(1)
  })
  test('failed write preserves fields and a deliberate retry succeeds', async () => {
    await open()
    await input('检查人', '王工')
    state.save.mockRejectedValueOnce(new Error('网络中断'))
    await click('提交点检')
    expect(field('检查人').get('input').element.value).toBe('王工')
    expect(showToast).toHaveBeenCalledWith('网络中断')
    await click('提交点检')
    expect(state.save).toHaveBeenCalledTimes(2)
  })
  test.each([['检查人', ' '], ['检查日期', '2099-01-01'], ['下次检查', '2026-01-01']])('invalid %s blocks the real submit button', async (label, value) => {
    await open(); await input(label, value); await click('提交点检')
    expect(state.save).not.toHaveBeenCalled()
  })
  test('a failed result requires the visible abnormal explanation', async () => {
    await open()
    await wrapper.findAll('.van-radio').find(item => item.text() === '不合格').trigger('click')
    await click('提交点检')
    expect(state.save).not.toHaveBeenCalled()
    await input('异常情况', '主轴异响')
    await click('提交点检')
    expect(state.save).toHaveBeenCalledWith(7, expect.objectContaining({ result: 'fail', abnormalItems: '主轴异响' }))
  })
  test('revoked permission hides the submit button and blocks the handler', async () => {
    await open()
    state.auth.permissions = []; await flushPromises()
    expect(wrapper.findAll('button').find(item => item.text() === '提交点检').isVisible()).toBe(false)
    await wrapper.vm.handleSubmit()
    expect(state.save).not.toHaveBeenCalled()
  })
  test('load failure has a retry button and renders real equipment codes when recovered', async () => {
    state.list.mockRejectedValueOnce(new Error('offline'))
    wrapper = mount(CreateCheck, { global: { directives: { permission } } }); await flushPromises()
    await wrapper.get('.van-cell--clickable').trigger('click'); await flushPromises()
    await click('重新加载设备')
    expect(wrapper.get('.eq-code').text()).toBe('EQ-7')
  })
})
