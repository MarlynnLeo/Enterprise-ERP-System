import { defineComponent, h, KeepAlive, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import ProductionTask from '@/views/production/ProductionTask.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  code: vi.fn(), plans: vi.fn(), templates: vi.fn(), historical: vi.fn(), material: vi.fn(),
  departments: vi.fn(), calculate: vi.fn(), conflicts: vi.fn(), error: vi.fn(), warning: vi.fn(),
}))
vi.mock('@/api', () => ({ productionApi: {
  getProductionPlans: mocks.plans, getProductionTasks: async () => ({ data: { list: [], total: 0 } }),
  generateTaskCode: mocks.code, calculateSchedule: mocks.calculate, checkScheduleConflicts: mocks.conflicts,
}, baseDataApi: { getMaterial: mocks.material }, financeApi: {}, inventoryApi: {} }))
vi.mock('@/api/baseData', () => ({ baseDataApi: { getProcessTemplates: mocks.templates, getProcessTemplate: mocks.historical } }))
vi.mock('@/utils/optionLoaders', () => ({ loadDepartmentOptions: mocks.departments }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: { id: 1 }, hasPermission: () => true }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error, warning: mocks.warning } }))
vi.mock('@/services/printService', () => ({ default: {} }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const plan = id => ({ id, productId: id + 10, productName: `产品${id}`, quantity: id * 10 })
const record = id => ({ id, code: `TASK-${id}`, ...plan(id), planId: id,
  processTemplateId: (id + 10) * 10, startDate: '2026-10-26 08:00', manager: '生产二组', remarks: `备注${id}` })
let wrapper
const global = {
  config: { warnHandler() {} }, components: { AppDialog }, directives: financeDirectives,
  stubs: { ...financeStubs, AppDialog: false, teleport: true, BusinessTable: true,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
  },
}
const open = async () => {
  wrapper = mount(ProductionTask, { global })
  await flushPromises()
  return wrapper.vm
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.code.mockResolvedValue({ data: { code: 'NEW-TASK' } })
  mocks.plans.mockResolvedValue({ data: [plan(1), plan(2), plan(3)] })
  mocks.templates.mockImplementation(async ({ productId }) => ({ data: { list: [{ id: productId * 10, productId, status: 1 }] } }))
  mocks.material.mockResolvedValue({ data: { productionGroupId: 2 } })
  mocks.departments.mockResolvedValue([{ id: 1, name: '生产部' }, { id: 2, name: '生产二组', parentId: 1 }])
  mocks.calculate.mockImplementation(async ({ productId }) => ({ data: { totalMinutes: productId, totalHours: '1', estimatedEndTime: '2026-10-26 09:00' } }))
  mocks.conflicts.mockResolvedValue({ data: { hasConflict: false, conflicts: [] } })
})
afterEach(() => wrapper?.unmount())

test('editing presents the complete form only after its schedule and conflicts are ready', async () => {
  const vm = await open()
  const pending = deferred()
  mocks.conflicts.mockReturnValueOnce(pending.promise)
  const request = vm.handleEdit(record(1))
  await flushPromises()
  expect(vm.formPreparing).toBe(true)
  expect(vm.formData.id).toBeUndefined()
  expect(wrapper.find('[data-dialog="编辑生产任务"]').exists()).toBe(false)
  pending.resolve({ data: { hasConflict: true, conflicts: [{ taskCode: 'OTHER', overlapMinutes: 12 }] } })
  await request
  await flushPromises()
  expect(vm.formData).toMatchObject({ id: 1, productId: 11, processTemplateId: 110, manager: '生产二组' })
  expect(vm.scheduleInfo.totalMinutes).toBe(11)
  expect(vm.conflictInfo.conflicts[0].taskCode).toBe('OTHER')
  expect(wrapper.find('[data-dialog="编辑生产任务"]').exists()).toBe(true)
})

test('a cancelled task number request cannot replace or reopen a newer form', async () => {
  const vm = await open()
  const pending = deferred()
  mocks.code.mockReturnValueOnce(pending.promise)
  const old = vm.showCreateModal()
  await flushPromises()
  await wrapper.get('.app-dialog__cancel-pending').trigger('click')
  await vm.handleEdit(record(2))
  pending.resolve({ data: { code: 'STALE-CODE' } })
  await old
  expect(vm.formData.id).toBe(2)
  expect(vm.formData.code).toBe('TASK-2')
  expect(vm.modalTitle).toBe('编辑生产任务')
})

test.each(['resolve', 'reject'])('an old historical template %s cannot change a new task form', async settle => {
  const vm = await open()
  const pending = deferred()
  mocks.historical.mockReturnValueOnce(pending.promise)
  const old = vm.handleEdit({ ...record(1), processTemplateId: 999 })
  await flushPromises()
  await vm.showCreateModal()
  pending[settle](settle === 'resolve' ? { data: { id: 999, productId: 11, status: 0 } } : new Error('旧版本失败'))
  await old
  expect(vm.formData.code).toBe('NEW-TASK')
  expect(vm.formData.processTemplateId).toBeUndefined()
  expect(vm.processTemplateList).toEqual([])
  expect(vm.originalTaskProcess.taskId).toBeNull()
  expect(mocks.error).not.toHaveBeenCalled()
})

test('a late material production group cannot overwrite the newly selected task', async () => {
  const vm = await open()
  const pending = deferred()
  mocks.material.mockReturnValueOnce(pending.promise)
  const old = vm.handleEdit({ ...record(1), manager: '' })
  await flushPromises()
  await vm.handleEdit({ ...record(2), manager: '固定组' })
  pending.resolve({ data: { productionGroupId: 2 } })
  await old
  expect(vm.formData).toMatchObject({ id: 2, productId: 12, manager: '固定组', processTemplateId: 120 })
  expect(vm.scheduleInfo.totalMinutes).toBe(12)
})

test('a cancelled schedule response cannot replace a reopened form', async () => {
  const vm = await open()
  const pending = deferred()
  mocks.calculate.mockReturnValueOnce(pending.promise)
  const old = vm.handleEdit(record(1))
  await flushPromises()
  vm.handleModalCancel()
  await vm.showCreateModal()
  pending.resolve({ data: { totalMinutes: 999, estimatedEndTime: '2099-01-01' } })
  await old
  expect(vm.formData.code).toBe('NEW-TASK')
  expect(vm.scheduleInfo.totalMinutes).toBe(0)
  expect(mocks.conflicts).not.toHaveBeenCalled()
})

test('changing plans keeps late template and default-group results out of the latest selection', async () => {
  const vm = await open()
  await vm.showCreateModal()
  const pending = deferred()
  mocks.templates.mockReturnValueOnce(pending.promise)
  const old = vm.handlePlanChange(1)
  await vm.handlePlanChange(2)
  pending.resolve({ data: { list: [{ id: 110, productId: 11, status: 1 }] } })
  await old
  expect(vm.formData).toMatchObject({ planId: 2, productId: 12, processTemplateId: 120, manager: '生产二组' })
  expect(vm.processTemplateList.map(row => row.id)).toEqual([120])
  expect(vm.planPreparing).toBe(false)
})

test.each(['unmounted', 'deactivated'])('initialization cannot reopen after the page is %s', async leave => {
  const shown = ref(true)
  wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => shown.value ? h(ProductionTask) : null }) }), { global })
  await flushPromises()
  const vm = wrapper.findComponent(ProductionTask).vm
  const pending = deferred()
  mocks.code.mockReturnValueOnce(pending.promise)
  const request = vm.showCreateModal()
  if (leave === 'unmounted') wrapper.unmount()
  else { shown.value = false; await flushPromises() }
  pending.resolve({ data: { code: 'LATE' } })
  await request
  expect(vm.formData.code).toBe('')
  expect(vm.formPreparing).toBe(false)
  if (leave === 'deactivated') expect(vm.modalVisible).toBe(false)
})
