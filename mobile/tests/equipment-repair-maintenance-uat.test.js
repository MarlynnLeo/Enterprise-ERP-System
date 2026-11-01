import { reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Field, Form, Search, showToast } from 'vant'
import CreateRepair from '@/views/equipment/CreateRepair.vue'
import CreateMaintenance from '@/views/equipment/CreateMaintenance.vue'
import { permission } from '@/directives/permission'

const state = vi.hoisted(() => ({ auth: null, list: vi.fn(), failure: vi.fn(), maintenance: vi.fn(), go: vi.fn(), back: vi.fn() }))
vi.mock('@/api', () => ({ equipmentApi: { getList: state.list, addFailure: state.failure, addMaintenance: state.maintenance } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => state.auth }))
vi.mock('vue-router', () => ({ useRouter: () => ({ go: state.go, back: state.back }) }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn() }))

const equipment = { id: 7, code: 'EQ-7', name: '主轴设备' }
const otherEquipment = { id: 8, code: 'EQ-8', name: '切割设备' }
const deferred = () => {
  let resolve, reject
  const promise = new Promise((a, b) => { resolve = a; reject = b })
  return { promise, resolve, reject }
}
const forms = [
  { name: '报修', component: CreateRepair, submit: '提交报修', success: '报修已提交，返回', save: state.failure, navigate: state.go, description: '故障描述' },
  { name: '保养', component: CreateMaintenance, submit: '保存计划', success: '保养计划已保存，返回', save: state.maintenance, navigate: state.back, description: '保养说明' }
]
let wrapper
const field = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label)
const input = async (label, value) => {
  await field(label).get('input,textarea').setValue(value)
  await flushPromises()
}
const button = text => wrapper.findAll('button').find(item => item.text() === text)
const click = async text => {
  expect(button(text)).toBeDefined()
  await button(text).trigger('click')
  await flushPromises()
}
const mountForm = async spec => {
  wrapper = mount(spec.component, { attachTo: document.body, global: { directives: { permission } } })
  await flushPromises()
}
const openEquipmentPicker = async () => {
  await wrapper.findAll('.van-cell').find(item => item.text().startsWith('设备')).trigger('click')
  await flushPromises()
}
const ready = async spec => {
  await mountForm(spec)
  await openEquipmentPicker()
  const choice = spec.name === '报修' ? wrapper.get('.eq-item') : wrapper.findAll('.picker-list .van-cell').find(item => item.text().includes(equipment.name))
  await choice.trigger('click')
  await input(spec.description, '主轴异响')
}

beforeEach(() => {
  state.auth = reactive({ user: { realName: ' 李工 ', username: 'engineer' }, permissionsLoaded: true, permissions: ['production:equipment:update'],
    hasPermission(value) { return this.permissions.includes(value) }, hasChildPermission: () => false })
  state.list.mockReset().mockResolvedValue({ data: { list: [{ ...equipment }, { ...otherEquipment }] } })
  state.failure.mockReset().mockResolvedValue({ data: { id: 11 } })
  state.maintenance.mockReset().mockResolvedValue({ data: { id: 12 } })
  state.go.mockReset()
  state.back.mockReset()
  showToast.mockClear()
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined; document.body.innerHTML = '' })

describe.each(forms)('真实 Vant $name表单', spec => {
  test('设备列表读取真实code，保存后保留成功界面与操作锁', async () => {
    await ready(spec)
    expect(wrapper.text()).toContain('EQ-7')
    await click(spec.submit)
    expect(spec.save).toHaveBeenCalledOnce()
    expect(spec.navigate).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain(spec.success)
    expect(field(spec.description).get('textarea').element.disabled).toBe(true)
    await wrapper.vm.handleSubmit()
    expect(spec.save).toHaveBeenCalledOnce()
  })

  test('写入期间防连点、设备/类型切换、字段编辑与页面返回', async () => {
    await ready(spec)
    const pending = deferred()
    spec.save.mockReturnValueOnce(pending.promise)
    const submit = button(spec.submit)
    await submit.trigger('click')
    await submit.trigger('click')
    await flushPromises()
    expect(spec.save).toHaveBeenCalledOnce()
    expect(field(spec.description).get('textarea').element.disabled).toBe(true)
    expect(wrapper.find('.van-nav-bar__left').exists()).toBe(false)
    await wrapper.vm.leave()
    await openEquipmentPicker()
    await wrapper.vm.pickEquipment(otherEquipment)
    expect(wrapper.vm.selectedEquipment.id).toBe(7)
    expect(spec.navigate).not.toHaveBeenCalled()
    if (spec.name === '保养') {
      await wrapper.vm.onTypeConfirm({ selectedOptions: [{ value: 'corrective' }] })
      expect(wrapper.vm.form.maintenanceType).toBe('routine')
      expect(wrapper.vm.showTypePicker).toBe(false)
      expect(wrapper.vm.showEquipmentPicker).toBe(false)
    } else expect(wrapper.vm.showPicker).toBe(false)
    pending.resolve({ data: { id: 11 } })
    await flushPromises()
    await wrapper.vm.handleSubmit()
    expect(spec.save).toHaveBeenCalledOnce()
  })

  test('已保存但返回报错时仍保持成功锁，返回按钮可重试导航', async () => {
    await ready(spec)
    spec.navigate.mockRejectedValueOnce(new Error('路由失败'))
    await click(spec.submit)
    expect(wrapper.text()).toContain(spec.success)
    expect(showToast.mock.calls.at(-1)[0]).toContain(spec.name === '报修' ? '已提交' : '已保存')
    await wrapper.vm.handleSubmit()
    expect(spec.save).toHaveBeenCalledOnce()
    await click(spec.success)
    expect(spec.navigate).toHaveBeenCalledTimes(2)
    expect(spec.save).toHaveBeenCalledOnce()
  })

  test('写入失败显示后端原因、保留输入并允许明确重试', async () => {
    await ready(spec)
    spec.save.mockRejectedValueOnce({ response: { data: { message: '设备已归档，请重新选择' } } })
    await click(spec.submit)
    expect(showToast).toHaveBeenCalledWith('设备已归档，请重新选择')
    expect(field(spec.description).get('textarea').element.value).toBe('主轴异响')
    expect(field(spec.description).get('textarea').element.disabled).toBe(false)
    await click(spec.submit)
    expect(spec.save).toHaveBeenCalledTimes(2)
  })

  test('权限撤销后真实提交按钮隐藏且直接handler也不能写入', async () => {
    await ready(spec)
    state.auth.permissions = []
    await flushPromises()
    expect(button(spec.submit).isVisible()).toBe(false)
    await wrapper.vm.handleSubmit()
    expect(spec.save).not.toHaveBeenCalled()
  })

  test('设备加载失败显示重试且恢复后展示实际设备编码', async () => {
    state.list.mockRejectedValueOnce(new Error('网络中断'))
    await mountForm(spec)
    await openEquipmentPicker()
    expect(wrapper.get('[role="alert"]').text()).toContain('设备加载失败')
    expect(wrapper.find('.van-empty').exists()).toBe(false)
    await click('重新加载设备')
    expect(state.list).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('EQ-7')
  })

  test('旧设备搜索响应不能覆盖新的搜索结果', async () => {
    await mountForm(spec)
    await openEquipmentPicker()
    const first = deferred()
    const second = deferred()
    state.list.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const search = wrapper.findComponent(Search)
    await search.get('input').setValue('旧')
    search.vm.$emit('search')
    await search.get('input').setValue('新')
    search.vm.$emit('search')
    second.resolve({ data: { list: [{ id: 9, code: 'EQ-NEW', name: '新设备' }] } })
    await flushPromises()
    first.resolve({ data: { list: [{ ...equipment }] } })
    await flushPromises()
    expect(wrapper.text()).toContain('EQ-NEW')
    expect(wrapper.text()).not.toContain('EQ-7')
  })

  test('页面卸载后旧保存结果不触发提示或返回', async () => {
    await ready(spec)
    const pending = deferred()
    spec.save.mockReturnValueOnce(pending.promise)
    await click(spec.submit)
    wrapper.unmount()
    wrapper = undefined
    showToast.mockClear()
    pending.resolve({ data: { id: 11 } })
    await flushPromises()
    expect(showToast).not.toHaveBeenCalled()
    expect(spec.navigate).not.toHaveBeenCalled()
  })
})

describe('报修身份与载荷', () => {
  test('采用认证realName并发送当前时间、初始状态与规范字段', async () => {
    await ready(forms[0])
    expect(field('报修人').get('input').element.readOnly).toBe(true)
    await input('故障类型', ' 机械 ')
    await click('提交报修')
    expect(state.failure).toHaveBeenCalledWith(7, {
      failureType: '机械', failureDate: expect.any(String), description: '主轴异响', reportedBy: '李工', repairStatus: 'reported'
    })
    expect(Number.isFinite(new Date(state.failure.mock.calls[0][1].failureDate).getTime())).toBe(true)
  })

  test('实名为空时使用认证username；身份均缺失时阻止报修', async () => {
    state.auth.user = { realName: ' ', username: ' operator ' }
    await ready(forms[0])
    state.failure.mockRejectedValueOnce(new Error('临时失败'))
    await click('提交报修')
    expect(state.failure.mock.calls[0][1].reportedBy).toBe('operator')
    state.auth.user = {}
    await click('提交报修')
    expect(state.failure).toHaveBeenCalledOnce()
    expect(showToast).toHaveBeenCalledWith('无法获取报修人，请重新登录后重试')
  })
})

describe('保养校验与异步边界', () => {
  test.each(['1.234', '100000000', '1e2', '0x10'])('拒绝后端不接受的金额 %s', async cost => {
    await ready(forms[1])
    field('预算费用').vm.$emit('update:modelValue', cost)
    await click('保存计划')
    expect(state.maintenance).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('预算费用最多两位小数且不能超过99999999.99')
  })

  test.each([['', null], ['0', 0], ['99999999.99', 99999999.99]])('可选费用%s保留正确语义', async (rawCost, expectedCost) => {
    await ready(forms[1])
    await input('预算费用', rawCost)
    await input('保养日期', '2099-03-01')
    await click('保存计划')
    expect(state.maintenance).toHaveBeenCalledWith(7, expect.objectContaining({ cost: expectedCost, maintenanceDate: '2099-03-01', nextMaintenanceDate: null, status: 'pending' }))
  })

  test.each(['', '2026-2-01', '2026-02-30'])('严格拒绝无效保养日期%s', async value => {
    await ready(forms[1])
    field('保养日期').vm.$emit('update:modelValue', value)
    await click('保存计划')
    expect(state.maintenance).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('请选择有效的保养日期')
  })

  test.each(['2026-02-30', '2026-01-01'])('拒绝无效或早于本次保养的下次日期%s', async value => {
    await ready(forms[1])
    await input('保养日期', '2026-10-20')
    field('下次保养').vm.$emit('update:modelValue', value)
    await click('保存计划')
    expect(state.maintenance).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('下次保养日期必须有效且不能早于保养日期')
  })

  test('异步validate之前锁定并快照设备和内容，不读取后续变化的form', async () => {
    await ready(forms[1])
    await input('预算费用', '12.50')
    const validation = deferred()
    vi.spyOn(wrapper.findComponent(Form).vm, 'validate').mockReturnValueOnce(validation.promise)
    const submit = button('保存计划')
    await submit.trigger('click')
    await submit.trigger('click')
    expect(state.maintenance).not.toHaveBeenCalled()
    expect(field('预算费用').get('input').element.disabled).toBe(true)
    wrapper.vm.selectedEquipment.id = 8
    field('保养说明').vm.$emit('update:modelValue', '后续变化')
    field('预算费用').vm.$emit('update:modelValue', '99')
    validation.resolve()
    await flushPromises()
    expect(state.maintenance).toHaveBeenCalledOnce()
    expect(state.maintenance).toHaveBeenCalledWith(7, expect.objectContaining({ cost: 12.5, description: '主轴异响' }))
  })

  test('validate等待期间权限撤销不再发送写请求', async () => {
    await ready(forms[1])
    const validation = deferred()
    vi.spyOn(wrapper.findComponent(Form).vm, 'validate').mockReturnValueOnce(validation.promise)
    await button('保存计划').trigger('click')
    state.auth.permissions = []
    validation.resolve()
    await flushPromises()
    expect(state.maintenance).not.toHaveBeenCalled()
    expect(showToast).toHaveBeenCalledWith('没有设备编辑权限')
  })

  test('Vant校验失败显示字段消息并可修改重试', async () => {
    await ready(forms[1])
    vi.spyOn(wrapper.findComponent(Form).vm, 'validate').mockRejectedValueOnce([{ name: 'maintenanceDate', message: '请选择保养日期' }])
    await click('保存计划')
    expect(showToast).toHaveBeenCalledWith('请选择保养日期')
    expect(state.maintenance).not.toHaveBeenCalled()
    await click('保存计划')
    expect(state.maintenance).toHaveBeenCalledOnce()
  })
})
