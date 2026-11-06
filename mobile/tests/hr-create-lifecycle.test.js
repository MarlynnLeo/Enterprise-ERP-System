import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { reactive } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { Cell, showToast } from 'vant'
import CreateEmployee from '@/views/hr/CreateEmployee.vue'
import CreateDepartment from '@/views/hr/CreateDepartment.vue'

const state = vi.hoisted(() => ({ auth: null, back: vi.fn(), guards: [], departments: vi.fn(), createEmployee: vi.fn(), createDepartment: vi.fn() }))
vi.mock('@/api', () => ({ systemApi: { getDepartments: state.departments, createDepartment: state.createDepartment }, hrApi: { createEmployee: state.createEmployee } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: state.back }), onBeforeRouteLeave: guard => state.guards.push(guard), onBeforeRouteUpdate: vi.fn() }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn(), showConfirmDialog: vi.fn().mockResolvedValue(undefined) }))
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
const open = component => {
  wrapper = shallowMount(component, { global: { renderStubDefaultSlot: true } })
  wrapper.vm.formRef = { validate: vi.fn().mockResolvedValue() }
  return wrapper
}
beforeEach(() => {
  state.auth = reactive({ generation: 0, getSessionGeneration() { return this.generation } })
  state.guards = []; state.back.mockReset().mockResolvedValue(undefined); showToast.mockReset()
  state.departments.mockReset().mockResolvedValue({ data: [{ id: 1, name: '总部', children: [{ id: 2, name: '子部门', code: 'SUB' }] }] })
  state.createEmployee.mockReset().mockResolvedValue({ data: { id: 7 } }); state.createDepartment.mockReset().mockResolvedValue({ data: { id: 2 } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('mobile HR form lookup and submission', () => {
  test.each([CreateEmployee, CreateDepartment])('nested departments survive tree responses and failed lookup can retry', async component => {
    state.departments.mockRejectedValueOnce(new Error('部门读取失败'))
    open(component); await flushPromises()
    expect(wrapper.vm.departmentError).toBe(true)
    expect(wrapper.findAllComponents(Cell).some(item => item.props('title') === '部门读取失败，点击重试')).toBe(true)
    await wrapper.vm.fetchDepartments()
    expect(wrapper.vm.departments.map(item => item.id)).toEqual([1, 2])
    expect(wrapper.vm.departmentError).toBe(false)
  })

  test.each([['employee', CreateEmployee], ['department', CreateDepartment]])('a %s uses its nested department selection and completes only once', async (kind, component) => {
    open(component); await flushPromises()
    if (kind === 'employee') {
      Object.assign(wrapper.vm.form, { employeeNo: ' E7 ', name: ' 员工甲 ', baseSalary: '0', splitBaseSalary: '0' })
      wrapper.vm.pickDepartment(wrapper.vm.departments[1])
    } else {
      Object.assign(wrapper.vm.form, { code: ' SUB2 ', name: ' 部门甲 ' })
      wrapper.vm.pickParent(wrapper.vm.departments[1])
    }
    const validation = deferred(); wrapper.vm.formRef.validate.mockReturnValueOnce(validation.promise)
    const first = wrapper.vm.handleSubmit(), second = wrapper.vm.handleSubmit()
    expect(await state.guards[0]()).toBe(false)
    validation.resolve(); await Promise.all([first, second])
    const api = kind === 'employee' ? state.createEmployee : state.createDepartment
    expect(api).toHaveBeenCalledTimes(1)
    expect(api.mock.lastCall[0]).toMatchObject(kind === 'employee'
      ? { employeeNo: 'E7', name: '员工甲', departmentId: 2, baseSalary: 0, splitBaseSalary: 0 }
      : { code: 'SUB2', name: '部门甲', parentId: 2 })
    await wrapper.vm.handleSubmit()
    expect(api).toHaveBeenCalledTimes(1)
    expect(await state.guards[0]()).toBe(true)
  })

  test.each([['employee', 'leave', CreateEmployee], ['employee', 'account', CreateEmployee], ['department', 'leave', CreateDepartment], ['department', 'account', CreateDepartment]])('pending %s validation cannot save after %s', async (kind, mode, component) => {
    open(component)
    Object.assign(wrapper.vm.form, kind === 'employee' ? { employeeNo: 'E7', name: '员工甲' } : { code: 'SUB', name: '部门甲' })
    const validation = deferred(); wrapper.vm.formRef.validate.mockReturnValueOnce(validation.promise)
    const pending = wrapper.vm.handleSubmit()
    if (mode === 'leave') { wrapper.unmount(); wrapper = null }
    else state.auth.generation++
    validation.resolve(); await pending
    expect(kind === 'employee' ? state.createEmployee : state.createDepartment).not.toHaveBeenCalled()
    expect(state.back).not.toHaveBeenCalled()
  })

  test('a successful save remains completed if navigation fails', async () => {
    state.back.mockRejectedValueOnce(new Error('Navigation failed'))
    open(CreateEmployee); Object.assign(wrapper.vm.form, { employeeNo: 'E7', name: '员工甲' })
    await wrapper.vm.handleSubmit(); await wrapper.vm.handleSubmit()
    expect(state.createEmployee).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.completed).toBe(true)
    expect(showToast).toHaveBeenCalledWith('保存已完成，请返回列表查看')
  })
})
