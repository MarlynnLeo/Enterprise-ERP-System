import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defineComponent, h, reactive } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { Button, Field, showConfirmDialog, showToast } from 'vant'
import PartyForm from '@/views/baseData/PartyForm.vue'
import CreateMaterial from '@/views/baseData/CreateMaterial.vue'
import CreateAttendance from '@/views/hr/CreateAttendance.vue'
import Notifications from '@/views/Notifications.vue'
import ChangePassword from '@/views/profile/ChangePassword.vue'
import EditProfile from '@/views/profile/EditProfile.vue'

const state = vi.hoisted(() => ({ route: null, guards: [], back: vi.fn(), push: vi.fn(), replace: vi.fn(), allowed: true,
  auth: { user: { realName: '员工甲', email: 'a@example.com', phone: '13800000000' }, fetchUserProfile: vi.fn(), logout: vi.fn(), updateProfile: vi.fn() },
  base: Object.fromEntries(['getCustomer','getSupplier','createCustomer','createSupplier','updateCustomer','updateSupplier','getMaterial','createMaterial','updateMaterial','getCategories','getUnits','getProductCategoryOptions','getMaterialSources','getInspectionMethods','getLocations','getUsersList','getSuppliersList'].map(name => [name, vi.fn()])),
  hr: Object.fromEntries(['getEmployees','getAttendance','saveAttendanceRecords'].map(name => [name, vi.fn()])),
  system: Object.fromEntries(['getNotifications','markNotificationRead','markAllNotificationsRead','batchDeleteNotifications'].map(name => [name, vi.fn()])),
  authApi: { changePassword: vi.fn(), uploadAvatar: vi.fn() }
}))
vi.mock('@/api', () => ({ baseDataApi: state.base, hrApi: state.hr, systemApi: state.system, authApi: state.authApi }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ ...state.auth, hasPermission: () => state.allowed }) }))
vi.mock('vue-router', () => ({ useRoute: () => state.route, useRouter: () => ({ back: state.back, push: state.push, replace: state.replace }), onBeforeRouteLeave: guard => state.guards.push(guard), onBeforeRouteUpdate: vi.fn() }))
vi.mock('vant', async original => ({ ...await original(), showToast: vi.fn(), showConfirmDialog: vi.fn(), showLoadingToast: vi.fn(() => ({ close: vi.fn() })) }))
const imageStub = defineComponent({ setup(_, { expose }) { expose({ hasPending: () => false, uploadPending: async () => true }); return () => null } })
const listStub = defineComponent({ setup(_, { slots }) { return () => h('div', slots.default?.()) } })
let wrapper
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const open = async (component, props = {}) => { wrapper = mount(component, { props, global: { stubs: { MaterialImages: imageStub, List: listStub, VanIcon: true }, directives: { permission: () => {} }, mocks: { $router: { back: state.back, go: state.back, push: state.push } } } }); await flushPromises() }
const input = label => wrapper.findAllComponents(Field).find(item => item.props('label') === label).find('input')
const button = label => wrapper.findAllComponents(Button).find(item => item.text().trim() === label)
beforeEach(() => {
  state.route = reactive({ params: {}, query: {} }); state.guards = []; state.allowed = true
  for (const group of [state.base, state.hr, state.system, state.authApi, state.auth]) for (const fn of Object.values(group)) if (typeof fn?.mockReset === 'function') fn.mockReset().mockResolvedValue({ data: {} })
  for (const fn of [state.back, state.push, state.replace]) fn.mockReset()
  showToast.mockClear(); showConfirmDialog.mockReset().mockResolvedValue(true)
  for (const name of ['getCategories','getProductCategoryOptions','getMaterialSources','getInspectionMethods','getUsersList']) state.base[name].mockResolvedValue({ data: [] })
  for (const name of ['getUnits','getLocations']) state.base[name].mockResolvedValue({ data: { list: [], total: 0 } })
  state.hr.getEmployees.mockResolvedValue({ data: { list: [{ id: 7, name: '员工甲', employeeNo: 'E7' }], total: 1 } })
  state.hr.getAttendance.mockResolvedValue({ data: { list: [{ employeeId: 7, daysInMonth: 21.75, leaveDays: 2, vacationDays: 1, overtimeHours: 8, fullAttendance: false, remark: '原记录' }], total: 1 } })
  state.system.getNotifications.mockImplementation(async params => ({ data: { list: [{ id: params.priority === 2 ? 2 : 1, title: params.priority === 2 ? '紧急消息' : '普通消息', isRead: 0, priority: params.priority || 0 }], total: 1 } }))
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

test('customer editing prefills camel fields and saves a zero day term using the real Vant form', async () => {
  state.route.params.id = '5'; state.base.getCustomer.mockResolvedValue({ data: { id: 5, name: '客户甲', contactPerson: '王先生', paymentTermDays: 0, creditLimit: 0, status: 0 } })
  await open(PartyForm, { resource: 'customer' })
  expect(input('联系人').element.value).toBe('王先生')
  expect(input('账期（天）').element.value).toBe('0')
  await input('联系人').setValue('李女士')
  await wrapper.get('form').trigger('submit'); await flushPromises()
  expect(state.base.updateCustomer).toHaveBeenCalledExactlyOnceWith('5', expect.objectContaining({ contactPerson: '李女士', paymentTermDays: 0, creditLimit: 0, status: 0 }))
  expect(state.back).toHaveBeenCalledOnce()
  expect(await state.guards[0]()).toBe(true)
})
test('failed customer reads disable saving and permit an explicit retry', async () => {
  state.route.params.id = '5'; state.base.getCustomer.mockRejectedValueOnce(new Error('read failed'))
  await open(PartyForm, { resource: 'customer' })
  expect(button('保存客户').props('disabled')).toBe(true)
  await wrapper.vm.submitForm(); expect(state.base.updateCustomer).not.toHaveBeenCalled()
  state.base.getCustomer.mockResolvedValue({ data: { id: 5, name: '重试客户' } })
  await wrapper.findAll('.van-cell').find(item => item.text().includes('资料读取失败')).trigger('click'); await flushPromises()
  expect(input('客户名称').element.value).toBe('重试客户')
  expect(button('保存客户').props('disabled')).toBe(false)
})
test('supplier validation acquires a lock before awaiting and retains values after an API failure', async () => {
  await open(PartyForm, { resource: 'supplier' }); await input('供应商名称').setValue('供应商甲')
  const pending = deferred(); wrapper.vm.formRef = { validate: vi.fn(() => pending.promise) }
  state.base.createSupplier.mockRejectedValueOnce(new Error('save failed'))
  const first = wrapper.vm.submitForm(), second = wrapper.vm.submitForm()
  expect(wrapper.vm.formRef.validate).toHaveBeenCalledTimes(1)
  pending.resolve(); await Promise.all([first, second]); await flushPromises()
  expect(state.base.createSupplier).toHaveBeenCalledTimes(1)
  expect(input('供应商名称').element.value).toBe('供应商甲')
  expect(state.back).not.toHaveBeenCalled()
  expect(wrapper.vm.submitting).toBe(false)
})
test('late customer reads cannot replace a different record', async () => {
  state.route.params.id = '5'; const old = deferred(); state.base.getCustomer.mockReturnValueOnce(old.promise)
  await open(PartyForm, { resource: 'customer' }); state.base.getCustomer.mockResolvedValueOnce({ data: { id: 6, name: '当前客户' } }); state.route.params.id = '6'; await flushPromises()
  old.resolve({ data: { id: 5, name: '旧客户' } }); await flushPromises()
  expect(input('客户名称').element.value).toBe('当前客户')
})
test('failed material edit reads cannot save a blank replacement', async () => {
  state.route.params.id = '8'; state.base.getMaterial.mockRejectedValue(new Error('read failed'))
  await open(CreateMaterial)
  expect(button('保存').props('disabled')).toBe(true)
  await wrapper.vm.submitForm(); expect(state.base.updateMaterial).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('重新加载物料')
})
test('material selectors retain nested categories and fetch unit pages after the first 100', async () => {
  state.base.getProductCategoryOptions.mockResolvedValue({ data: [{ id: 1, name: '大类', code: 'A', children: [{ id: 2, name: '子类', code: 'A1' }] }] })
  state.base.getUnits.mockImplementation(async ({ page }) => ({ data: { list: page === 1 ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: `单位${index + 1}` })) : [{ id: 101, name: '单位101' }], total: 101 } }))
  await open(CreateMaterial)
  expect(wrapper.vm.productCategoryColumns.map(item => item.value)).toEqual([1, 2])
  expect(wrapper.vm.unitColumns.at(-1)).toEqual({ value: 101, text: '单位101' })
  expect(state.base.getUnits).toHaveBeenCalledTimes(2)
})
test('monthly attendance reads one employee and preserves every untouched monthly counter', async () => {
  await open(CreateAttendance)
  wrapper.vm.pickEmployee({ id: 7, name: '员工甲' }); await flushPromises()
  expect(state.hr.getAttendance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ employeeId: 7, pageSize: 1 }))
  await wrapper.findAllComponents(Field).find(item => item.props('label') === '说明').find('textarea').setValue('已核对月度记录')
  await button('保存月度调整').trigger('click'); await flushPromises()
  expect(state.hr.saveAttendanceRecords).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ records: [expect.objectContaining({ employeeId: 7, leaveDays: 2, vacationDays: 1, overtimeHours: 8, remark: '已核对月度记录' })] }))
  expect(state.back).toHaveBeenCalledOnce(); expect(await state.guards[0]()).toBe(true)
})
test('attendance read failures permit zero writes', async () => {
  state.hr.getAttendance.mockRejectedValue(new Error('read failed')); await open(CreateAttendance)
  wrapper.vm.pickEmployee({ id: 7, name: '员工甲' }); await flushPromises(); await wrapper.vm.handleSubmit()
  expect(state.hr.saveAttendanceRecords).not.toHaveBeenCalled()
  expect(button('保存月度调整').props('disabled')).toBe(true)
})
test('notification urgent and all filters reset the server query and replace the old page', async () => {
  await open(Notifications)
  await wrapper.findAll('.stats-item')[2].trigger('click'); await flushPromises()
  expect(state.system.getNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, priority: 2 }))
  expect(wrapper.find('.message-list').text()).toContain('紧急消息')
  expect(wrapper.find('.message-list').text()).not.toContain('普通消息')
  await wrapper.findAll('.stats-item')[0].trigger('click'); await flushPromises()
  expect(state.system.getNotifications).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1, priority: undefined, isRead: undefined, type: undefined }))
})
test('notification deletion locks before confirmation and uses the selected ID snapshot', async () => {
  await open(Notifications); const confirmation = deferred(); showConfirmDialog.mockReturnValueOnce(confirmation.promise)
  wrapper.vm.selectedMessages = [1]; const first = wrapper.vm.deleteMessages(); const second = wrapper.vm.deleteMessages()
  wrapper.vm.selectedMessages = [2]; confirmation.resolve(); await Promise.all([first, second])
  expect(state.system.batchDeleteNotifications).toHaveBeenCalledExactlyOnceWith([1])
})
test('leaving a pending notification read prevents late navigation', async () => {
  await open(Notifications); const pending = deferred(); state.system.markNotificationRead.mockReturnValueOnce(pending.promise)
  const action = wrapper.vm.viewMessage(wrapper.vm.messages[0]); wrapper.unmount(); wrapper = null; pending.resolve(); await action
  expect(state.push).not.toHaveBeenCalled()
})
test('password changes await logout and prevent duplicate validation and requests', async () => {
  await open(ChangePassword)
  await input('当前密码').setValue('OldPass1!'); await input('新密码').setValue('NewPass2!'); await input('确认密码').setValue('NewPass2!')
  const logout = deferred(); state.auth.logout.mockReturnValueOnce(logout.promise)
  await button('修改密码').trigger('click'); await flushPromises(); await wrapper.vm.handleSave()
  expect(state.authApi.changePassword).toHaveBeenCalledExactlyOnceWith({ currentPassword: 'OldPass1!', newPassword: 'NewPass2!' })
  expect(state.replace).not.toHaveBeenCalled(); logout.resolve(); await flushPromises()
  expect(state.replace).toHaveBeenCalledExactlyOnceWith('/login')
})
test('avatar upload uses FormData and blocks profile saving while upload is pending', async () => {
  await open(EditProfile); const pending = deferred(); state.authApi.uploadAvatar.mockReturnValueOnce(pending.promise)
  const file = new File(['png'], 'avatar.png', { type: 'image/png' })
  const upload = wrapper.vm.handleFileChange({ target: { files: [file] } })
  await wrapper.vm.handleSave()
  expect(state.auth.updateProfile).not.toHaveBeenCalled()
  expect(state.authApi.uploadAvatar.mock.lastCall[0]).toBeInstanceOf(FormData)
  expect(state.authApi.uploadAvatar.mock.lastCall[0].get('avatar').name).toBe('avatar.png')
  pending.resolve({ data: { avatarUrl: '/uploads/avatar.png' } }); await upload
  expect(wrapper.vm.form.avatar).toBe('/uploads/avatar.png')
  expect(state.auth.fetchUserProfile).toHaveBeenCalledOnce()
})
