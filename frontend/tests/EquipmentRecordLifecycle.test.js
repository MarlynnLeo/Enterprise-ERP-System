import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import Editor from '@/views/equipment/components/EquipmentRecordEditor.vue'
import RecordPage from '@/views/equipment/components/EquipmentRecordPage.vue'
import Creator from '@/views/equipment/components/EquipmentRecordCreate.vue'

const mocks = vi.hoisted(() => ({
  updateMaintenance: vi.fn(),
  updateFailure: vi.fn(),
  getMaintenances: vi.fn(),
  getEquipmentList: vi.fn(),
  createMaintenance: vi.fn(),
  createFailure: vi.fn(),
  createInspection: vi.fn(),
  hasPermission: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/api', () => ({ equipmentApi: mocks }))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({ hasPermission: mocks.hasPermission, user: { realName: '张工' } }),
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('@/utils/themePageSize', () => ({ getThemeDefaultPageSize: () => 20 }))
let wrapper
const record = {
  id: 31,
  equipmentId: 8,
  equipmentName: '设备甲',
  status: 'in_progress',
  maintenancePerson: '张工',
  maintenanceDate: '2026-10-01',
  description: '原计划',
  cost: 10,
}
const mount = (props = {}) => {
  wrapper = shallowMount(Editor, {
    props: { modelValue: true, record, kind: 'maintenance', ...props },
    global: {
      config: { warnHandler: () => {} },
      renderStubDefaultSlot: true,
      stubs: { AppDialog: { template: '<div><slot /><slot name="footer" /></div>' } },
    },
  })
  wrapper.vm.$.setupState.formRef = { validate: async () => true }
  return wrapper
}
test('closing preserves entered evidence until the next opening', async () => {
  mount()
  wrapper.vm.form.result = '待保存的执行结果'
  await wrapper.setProps({ modelValue: false })
  expect(wrapper.vm.form.result).toBe('待保存的执行结果')
  await wrapper.setProps({ modelValue: true, record: { ...record, remarks: '重新读取结果' } })
  expect(wrapper.vm.form.result).toBe('重新读取结果')
})
beforeEach(() => {
  vi.clearAllMocks()
  mocks.hasPermission.mockReturnValue(true)
  mocks.updateMaintenance.mockResolvedValue({ data: {} })
  mocks.updateFailure.mockResolvedValue({ data: {} })
  mocks.getMaintenances.mockResolvedValue({ data: { list: [record], total: 1 } })
  mocks.getEquipmentList.mockResolvedValue({ data: { list: [{ id: 8, code: 'EQ8', name: '设备甲' }], total: 1 } })
  mocks.createMaintenance.mockResolvedValue({ data: { id: 41 } })
  mocks.createFailure.mockResolvedValue({ data: { id: 42 } })
  mocks.createInspection.mockResolvedValue({ data: { id: 43 } })
})
afterEach(() => wrapper?.unmount())

describe('desktop equipment processing', () => {
  test('viewing an incomplete historical record does not invent completion evidence', () => {
    mount({ record: { id: 31, status: 'completed' } })
    expect(wrapper.vm.form).toMatchObject({ person: '', completedDate: '', cost: undefined })
  })
  test('finishes the selected original maintenance record and preserves its plan description', async () => {
    mount()
    Object.assign(wrapper.vm.form, {
      result: '更换滤芯后试运行通过',
      completedDate: '2026-10-01',
      partsReplaced: '滤芯',
      cost: 12.5,
    })
    await wrapper.vm.submit()
    expect(mocks.updateMaintenance).toHaveBeenCalledWith(
      31,
      expect.objectContaining({
        status: 'completed',
        expectedStatus: 'in_progress',
        maintenancePerson: '张工',
        remarks: '更换滤芯后试运行通过',
        cost: 12.5,
        completedDate: '2026-10-01',
      })
    )
    expect(mocks.updateMaintenance.mock.calls[0][1]).not.toHaveProperty('description')
    expect(record.description).toBe('原计划')
    expect(wrapper.emitted('saved')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')[0]).toEqual([false])
  })
  test('failure repair form submits canonical repair fields to the same failure ID', async () => {
    mount({
      kind: 'failure',
      record: { id: 42, equipmentId: 8, status: 'repairing', resolvedBy: '李工' },
    })
    Object.assign(wrapper.vm.form, { result: '更换电源后试机通过', cost: 100, downtimeHours: 2 })
    await wrapper.vm.submit()
    expect(mocks.updateFailure).toHaveBeenCalledWith(42, {
      repairStatus: 'resolved',
      expectedStatus: 'repairing',
      resolvedBy: '李工',
      resolution: '更换电源后试机通过',
      repairCost: 100,
      downtimeHours: 2,
      remarks: '',
    })
  })
  test('waits for in-flight save and keeps edits visible when save fails', async () => {
    let reject
    mocks.updateMaintenance.mockReturnValueOnce(
      new Promise((resolve, fail) => {
        reject = fail
      })
    )
    mount()
    wrapper.vm.form.result = '保留这一段执行结果'
    const first = wrapper.vm.submit()
    await wrapper.vm.submit()
    wrapper.vm.close(false)
    expect(mocks.updateMaintenance).toHaveBeenCalledOnce()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    reject(new Error('网络中断'))
    await first
    expect(wrapper.vm.form.result).toBe('保留这一段执行结果')
    expect(wrapper.emitted('saved')).toBeUndefined()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(mocks.error).toHaveBeenCalledWith('网络中断')
  })
  test('blocks missing completion evidence before calling API', async () => {
    mount()
    await wrapper.vm.submit()
    expect(mocks.updateMaintenance).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('请填写执行人和处理结果')
  })
  test('refuses a next maintenance date before the original plan when starting execution', async () => {
    mount({ record: { ...record, status: 'pending', maintenanceDate: '2026-10-01' } })
    wrapper.vm.form.nextMaintenanceDate = '2026-09-30'
    await wrapper.vm.submit()
    expect(mocks.updateMaintenance).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('下次保养日期不能早于本次保养日期')
    expect(wrapper.vm.form.nextMaintenanceDate).toBe('2026-09-30')
    expect(wrapper.emitted('saved')).toBeUndefined()
  })
  test('allows the next maintenance date to equal the original business date', async () => {
    mount({ record: { ...record, status: 'pending', maintenanceDate: '2026-10-01T00:00:00.000Z' } })
    wrapper.vm.form.nextMaintenanceDate = '2026-10-01'
    await wrapper.vm.submit()
    expect(mocks.updateMaintenance).toHaveBeenCalledExactlyOnceWith(31, expect.objectContaining({
      status: 'in_progress', expectedStatus: 'pending', nextMaintenanceDate: '2026-10-01'
    }))
  })
  test('refuses the next maintenance date before the recorded completion date', async () => {
    mount()
    Object.assign(wrapper.vm.form, { result: '保养执行完成', completedDate: '2026-10-02', nextMaintenanceDate: '2026-10-01' })
    await wrapper.vm.submit()
    expect(mocks.updateMaintenance).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('下次保养日期不能早于完成日期')
  })
  test.each([
    ['readonly', false, 'in_progress'],
    ['terminal', true, 'completed'],
  ])('%s records cannot be changed', async (_, permission, status) => {
    mocks.hasPermission.mockReturnValue(permission)
    mount({ record: { ...record, status, remarks: '已执行' } })
    await wrapper.vm.submit()
    expect(wrapper.vm.canEdit).toBe(false)
    expect(mocks.updateMaintenance).not.toHaveBeenCalled()
  })
  test('list opens its original record in the editor', async () => {
    wrapper = shallowMount(RecordPage, {
      props: {
        title: '保养记录',
        apiMethod: 'getMaintenances',
        columns: [],
        recordKind: 'maintenance',
      },
      global: { config: { warnHandler: () => {} }, stubs: { ElTable: true, ElTableColumn: true } },
    })
    await flushPromises()
    wrapper.vm.openRecord(wrapper.vm.rows[0])
    await flushPromises()
    const editor = wrapper.findComponent(Editor)
    expect(editor.props()).toMatchObject({ modelValue: true, record: { id: 31, equipmentId: 8 } })
    editor.vm.$emit('saved')
    await flushPromises()
    expect(mocks.getMaintenances).toHaveBeenCalledTimes(2)
  })
  test('detail navigation follows the current list and inspection details remain read only', async () => {
    mocks.getMaintenances.mockResolvedValueOnce({ data: { list: [record, { ...record, id: 32 }], total: 2 } })
    wrapper = shallowMount(RecordPage, { props: { title: '保养记录', apiMethod: 'getMaintenances', columns: [], recordKind: 'maintenance' }, global: { config: { warnHandler: () => {} } } })
    await flushPromises()
    wrapper.vm.openRecord(wrapper.vm.rows[0])
    expect(wrapper.vm.detailNavigation.hasPrevious).toBe(false)
    expect(wrapper.vm.detailNavigation.hasNext).toBe(true)
    wrapper.vm.detailNavigation.next()
    expect(wrapper.vm.selectedRecord.id).toBe(32)
    expect(wrapper.vm.detailNavigation.hasPrevious).toBe(true)
    expect(wrapper.vm.detailNavigation.hasNext).toBe(false)
    wrapper.unmount()
    mount({ kind: 'inspection', record: { id: 43, status: 'pass', inspector: '张工', inspectionItems: '外观与安全检查', abnormalItems: '', actionTaken: '正常', nextInspectionDate: '2026-11-01' } })
    expect(wrapper.vm.canEdit).toBe(false)
    expect(wrapper.text()).toContain('外观与安全检查')
    expect(wrapper.text()).toContain('2026-11-01')
    await wrapper.vm.submit()
    expect(mocks.updateFailure).not.toHaveBeenCalled()
  })
})

const mountCreator = async (kind = 'maintenance') => {
  wrapper = shallowMount(Creator, {
    props: { modelValue: true, kind },
    global: { config: { warnHandler: () => {} }, renderStubDefaultSlot: true, stubs: {
      AppDialog: { template: '<div><slot /><slot name="footer" /></div>' },
      ElForm: { template: '<form><slot /></form>', methods: { validate: async () => true, clearValidate: () => {} } },
    } },
  })
  await flushPromises()
  Object.assign(wrapper.vm.form, { equipmentId: 8, description: '真实操作记录', type: kind === 'maintenance' ? 'routine' : '日常检查' })
}

describe('equipment record registration', () => {
  test.each([
    ['maintenance', 'createMaintenance', { status: 'pending', maintenanceType: 'routine', description: '真实操作记录' }],
    ['failure', 'createFailure', { repairStatus: 'reported', failureType: '日常检查', description: '真实操作记录' }],
    ['inspection', 'createInspection', { result: 'pass', inspectionType: '日常检查', inspectionItems: '真实操作记录' }],
  ])('registers %s through its actual API contract', async (kind, method, expected) => {
    await mountCreator(kind)
    await wrapper.vm.submit()
    expect(mocks[method]).toHaveBeenCalledWith(8, expect.objectContaining(expected))
    expect(wrapper.emitted('saved')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')[0]).toEqual([false])
  })
  test('requires abnormal evidence for a failed inspection', async () => {
    await mountCreator('inspection')
    wrapper.vm.form.result = 'fail'
    await wrapper.vm.submit()
    expect(mocks.createInspection).not.toHaveBeenCalled()
    expect(mocks.error).toHaveBeenCalledWith('请填写异常情况')
  })
  test('prevents duplicate registration and closing while saving, then preserves a failed form', async () => {
    let reject
    mocks.createMaintenance.mockReturnValueOnce(new Promise((resolve, fail) => { reject = fail }))
    await mountCreator()
    const pending = wrapper.vm.submit()
    await flushPromises()
    await wrapper.vm.submit()
    wrapper.vm.close(false)
    expect(mocks.createMaintenance).toHaveBeenCalledOnce()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    reject(new Error('登记暂时失败'))
    await pending
    expect(wrapper.vm.form.description).toBe('真实操作记录')
    expect(wrapper.emitted('saved')).toBeUndefined()
  })
  test('uses the server permission for registering equipment records', async () => {
    mocks.hasPermission.mockReturnValue(false)
    await mountCreator()
    await wrapper.vm.submit()
    expect(mocks.hasPermission).toHaveBeenCalledWith('production:equipment:update')
    expect(mocks.createMaintenance).not.toHaveBeenCalled()
  })
})
