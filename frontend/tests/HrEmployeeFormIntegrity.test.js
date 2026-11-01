import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElSelect, ElOption } from 'element-plus'
import Employees from '@/views/hr/Employees.vue'

const mocks = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), sync: vi.fn(), confirm: vi.fn(), success: vi.fn(), error: vi.fn(), allowed: true }))
vi.mock('@/api/hr', () => ({ hrApi: { getEmployees: mocks.list, createEmployee: mocks.create, updateEmployee: mocks.update, deleteEmployee: mocks.remove, syncDingtalk: mocks.sync } }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: async () => [{ id: 4, name: '生产部' }] }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => mocks.allowed }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
const slot = { template: '<div><slot name="actions" /><slot name="header" /><slot /></div>' }
const global = { components: { ElButton, ElForm, ElFormItem, ElInput, ElInputNumber, ElSelect, ElOption },
  directives: { loading: () => {}, permission: () => {} }, stubs: {
    PageHeader: slot, BusinessTable: true, ElTableColumn: true, ElPagination: true,
    AppDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot /><slot name="footer" /></section>' },
    ElCard: slot, ElDivider: slot, ElRow: slot, ElCol: slot, ElIcon: true
  } }
let wrapper
const click = async label => { const target = wrapper.findAll('button').find(item => item.text() === label); expect(target).toBeTruthy(); await target.trigger('click'); await flushPromises() }
const row = { id: 8, name: '员工甲', employeeNo: 'E008', departmentId: 4, insuranceType: '有社无公', employmentStatus: 'active', baseSalary: 3070, splitBaseSalary: 1215, positionAllowance: 150, housingAllowance: 78.57, mealAllowance: 102.14, overtimeRate: 20 }
beforeEach(async () => { Object.values(mocks).forEach(value => { if (typeof value?.mockReset === 'function') value.mockReset() }); mocks.allowed = true; mocks.list.mockResolvedValue({ data: { list: [row], total: 1 } }); mocks.create.mockResolvedValue({}); mocks.update.mockResolvedValue({}); mocks.confirm.mockResolvedValue(); wrapper = mount(Employees, { global }); await flushPromises() })
afterEach(() => { wrapper?.unmount() })

test('creates with the camel salary field through real controls', async () => {
  await click('手动新增')
  const input = label => wrapper.findAllComponents(ElFormItem).find(item => item.props('label') === label).find('input')
  await input('姓名').setValue('新增员工')
  await input('工号').setValue('E009')
  await input('拆分报税基数').setValue('1333')
  await input('拆分报税基数').trigger('change')
  await click('保存')
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: '新增员工', employeeNo: 'E009', splitBaseSalary: 1333 }))
  expect(mocks.create.mock.lastCall[0]).not.toHaveProperty('split_baseSalary')
})
test('prefills and preserves all camel payroll values when editing', async () => {
  wrapper.vm.handleEdit(row)
  await flushPromises()
  const salary = wrapper.findAllComponents(ElFormItem).find(item => item.props('label') === '拆分报税基数')
  expect(salary.find('input').element.value).toBe('1215.00')
  await click('保存')
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith(8, expect.objectContaining(row))
  expect(mocks.update.mock.lastCall[1]).not.toHaveProperty('split_baseSalary')
})
test('holds the lock while validation is pending and prevents duplicate writes', async () => {
  wrapper.vm.handleEdit(row)
  let finish
  wrapper.vm.formRef = { validate: vi.fn(() => new Promise(resolve => { finish = resolve })) }
  const first = wrapper.vm.handleSave()
  const second = wrapper.vm.handleSave()
  expect(wrapper.vm.formRef.validate).toHaveBeenCalledTimes(1)
  finish(true)
  await Promise.all([first, second])
  expect(mocks.update).toHaveBeenCalledTimes(1)
})
test('refuses hidden-dialog saves and revoked permissions', async () => {
  await wrapper.vm.handleSave()
  wrapper.vm.handleEdit(row)
  mocks.allowed = false
  await wrapper.vm.handleSave()
  await wrapper.vm.handleDelete(row)
  await wrapper.vm.handleSyncDingtalk()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(mocks.remove).not.toHaveBeenCalled()
  expect(mocks.sync).not.toHaveBeenCalled()
})
test.each(['cancel', 'close'])('sync %s releases its lock without an error', async reason => {
  mocks.confirm.mockRejectedValueOnce(reason)
  await wrapper.vm.handleSyncDingtalk()
  expect(mocks.sync).not.toHaveBeenCalled()
  expect(mocks.error).not.toHaveBeenCalled()
  expect(wrapper.vm.syncing).toBe(false)
})
