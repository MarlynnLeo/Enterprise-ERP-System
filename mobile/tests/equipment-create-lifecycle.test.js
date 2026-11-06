import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { showToast } from 'vant'
import CreateEquipment from '@/views/equipment/CreateEquipment.vue'
import Types from '@/views/equipment/Types.vue'
import CreateCheck from '@/views/equipment/CreateCheck.vue'
import CreateRepair from '@/views/equipment/CreateRepair.vue'
import CreateMaintenance from '@/views/equipment/CreateMaintenance.vue'

const state = vi.hoisted(() => ({ auth: null, back: vi.fn(), guards: [], validate: vi.fn(),
  api: { createEquipment: vi.fn(), createType: vi.fn(), getTypes: vi.fn(), getList: vi.fn(), addInspection: vi.fn(), addRepair: vi.fn(), addMaintenance: vi.fn() }
}))
vi.mock('@/api', () => ({ equipmentApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: state.back }), onBeforeRouteLeave: guard => state.guards.push(guard), onBeforeRouteUpdate: vi.fn() }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn(), showConfirmDialog: vi.fn().mockResolvedValue(undefined) }))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const ValidationForm = defineComponent({ setup(_, { expose, slots }) { expose({ validate: (...args) => state.validate(...args) }); return () => h('form', slots.default?.()) } })
const open = component => {
  wrapper = shallowMount(component, { global: { renderStubDefaultSlot: true, stubs: { Form: ValidationForm, 'van-form': ValidationForm }, directives: { permission: () => {} } } })
  return wrapper
}
beforeEach(() => {
  state.auth = reactive({ user: { realName: '设备操作员' }, allowed: true, generation: 0, getSessionGeneration() { return this.generation }, hasPermission() { return this.allowed } })
  state.guards = []; state.back.mockReset().mockResolvedValue(undefined); showToast.mockReset()
  state.validate.mockReset().mockResolvedValue()
  for (const fn of Object.values(state.api)) fn.mockReset().mockResolvedValue({ data: { id: 7 } })
  state.api.getList.mockResolvedValue({ data: { list: [{ id: 7, name: '设备甲', code: 'EQ-7' }], total: 1 } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('mobile equipment creation ownership', () => {
  test('saves canonical camel fields, validates before one request and completes only once', async () => {
    open(CreateEquipment)
    Object.assign(wrapper.vm.form, { code: ' EQ-7 ', name: ' 设备甲 ', responsiblePerson: '张工', purchaseDate: '2026-11-06', inspectionDate: '2026-11-06', nextInspectionDate: '2026-11-07' })
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const first = wrapper.vm.handleSubmit(), second = wrapper.vm.handleSubmit()
    expect(state.validate).toHaveBeenCalledTimes(1)
    expect(await state.guards[0]()).toBe(false)
    wrapper.vm.form.name = '程序外改变'
    validation.resolve(); await Promise.all([first, second])
    expect(state.api.createEquipment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'EQ-7', name: '设备甲', responsiblePerson: '张工', purchaseDate: '2026-11-06', inspectionDate: '2026-11-06', nextInspectionDate: '2026-11-07' }))
    expect(Object.keys(state.api.createEquipment.mock.lastCall[0]).some(key => key.includes('_'))).toBe(false)
    await wrapper.vm.handleSubmit()
    expect(state.api.createEquipment).toHaveBeenCalledTimes(1)
    expect(state.back).toHaveBeenCalledTimes(1)
    expect(await state.guards[0]()).toBe(true)
  })

  test.each(['invalid', 'reversed'])('rejects %s inspection dates with zero writes', async mode => {
    open(CreateEquipment); Object.assign(wrapper.vm.form, { code: 'EQ-7', name: '设备甲', inspectionDate: mode === 'invalid' ? '2026-02-30' : '2026-11-06', nextInspectionDate: '2026-11-05' })
    await wrapper.vm.handleSubmit()
    expect(state.api.createEquipment).not.toHaveBeenCalled()
    expect(wrapper.vm.submitting).toBe(false)
  })

  test.each(['leave', 'account', 'permission'])('does not create an equipment after %s during asynchronous validation', async action => {
    open(CreateEquipment); Object.assign(wrapper.vm.form, { code: 'EQ-7', name: '设备甲' })
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const pending = wrapper.vm.handleSubmit()
    if (action === 'leave') { wrapper.unmount(); wrapper = null }
    if (action === 'account') state.auth.generation++
    if (action === 'permission') state.auth.allowed = false
    validation.resolve(); await pending
    expect(state.api.createEquipment).not.toHaveBeenCalled()
    expect(state.back).not.toHaveBeenCalled()
  })

  test('retains a completed equipment if returning to the list fails', async () => {
    state.back.mockRejectedValueOnce(new Error('navigation failure'))
    open(CreateEquipment); Object.assign(wrapper.vm.form, { code: 'EQ-7', name: '设备甲' })
    await wrapper.vm.handleSubmit(); await wrapper.vm.handleSubmit()
    expect(wrapper.vm.completed).toBe(true)
    expect(state.api.createEquipment).toHaveBeenCalledTimes(1)
    expect(showToast).toHaveBeenCalledWith('设备已创建，请返回查看台账')
  })

  test.each(['cancel', 'leave', 'account'])('a category creation cancelled by %s cannot write after validation', async action => {
    open(Types); wrapper.vm.openCreatePopup(); Object.assign(wrapper.vm.form, { code: 'CNC', name: '数控设备' })
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const pending = wrapper.vm.handleCreate(); await wrapper.vm.handleCreate()
    expect(state.validate).toHaveBeenCalledTimes(1)
    if (action === 'cancel') wrapper.vm.showCreatePopup = false
    if (action === 'leave') { wrapper.unmount(); wrapper = null }
    if (action === 'account') state.auth.generation++
    validation.resolve(); await pending
    expect(state.api.createType).not.toHaveBeenCalled()
  })

  test('failed category creation keeps input retryable while pending work cannot reopen the editor', async () => {
    open(Types); wrapper.vm.openCreatePopup(); Object.assign(wrapper.vm.form, { code: 'CNC', name: '数控设备' })
    const request = deferred(); state.api.createType.mockReturnValueOnce(request.promise)
    const pending = wrapper.vm.handleCreate(); await flushPromises(); wrapper.vm.openCreatePopup()
    expect(wrapper.vm.form.code).toBe('CNC')
    request.reject(new Error('保存类别失败')); await pending
    expect(wrapper.vm.showCreatePopup).toBe(true)
    expect(wrapper.vm.form.name).toBe('数控设备')
    await wrapper.vm.handleCreate()
    expect(state.api.createType).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.showCreatePopup).toBe(false)
    expect(wrapper.vm.listKey).toBe(1)
  })

  test.each([CreateCheck, CreateRepair, CreateMaintenance])('equipment selector in each form loads all server pages', async component => {
    state.api.getList.mockImplementation(async ({ page }) => ({ data: { list: [{ id: page, name: `设备${page}`, code: `EQ-${page}` }], total: 3 } }))
    open(component); await flushPromises()
    expect(wrapper.vm.equipments.map(item => item.id)).toEqual([1, 2, 3])
    expect(state.api.getList).toHaveBeenCalledTimes(3)
  })

  test('an inspection save cannot navigate after leaving its page', async () => {
    open(CreateCheck); await flushPromises(); wrapper.vm.pickEquipment(wrapper.vm.equipments[0])
    const request = deferred(); state.api.addInspection.mockReturnValueOnce(request.promise)
    const pending = wrapper.vm.handleSubmit(); wrapper.unmount(); wrapper = null
    request.resolve({ data: { id: 1 } }); await pending
    expect(state.back).not.toHaveBeenCalled()
  })
})
