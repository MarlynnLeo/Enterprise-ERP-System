import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ProductionCalendar from '@/views/production/ProductionCalendar.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries(['getCalendars', 'getCalendarOverrides', 'updateCalendar', 'saveCalendarOverrides', 'deleteCalendarOverride', 'setDefaultCalendar', 'recalculateCalendarImpact'].map(name => [name, vi.fn()])),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() }, confirm: vi.fn(),
}))
vi.mock('@/api/production', () => ({ productionApi: mocks.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const shift = { id: 1, name: '白班', isDefault: 1, excludeWeekends: 1, workStart: '09:00:00', workEnd: '18:00:00', breakStart: '12:00:00', breakEnd: '13:00:00', dinnerStart: null, dinnerEnd: null }
const override = { calendarDate: '2026-10-31', isWorkday: 1, workStart: '10:00:00', workEnd: '17:00:00', breakStart: '12:00:00', breakEnd: '12:30:00', label: '加班' }
const pending = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
let wrapper
beforeEach(() => {
  Object.values(mocks.api).forEach(fn => fn.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.message).forEach(fn => fn.mockReset())
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.api.getCalendars.mockResolvedValue({ data: { list: [shift] } })
  mocks.api.getCalendarOverrides.mockResolvedValue({ data: { list: [override] } })
})
afterEach(() => wrapper?.unmount())
async function open() {
  wrapper = mount(ProductionCalendar, { global: {
    stubs: { ...financeStubs, BusinessTable: true, ElTimePicker: financeStubs.ElInput, ElSwitch: true },
    directives: financeDirectives,
  } })
  wrapper.vm.currentYear = 2026
  wrapper.vm.currentMonth = 10
  await flushPromises()
}
async function editShift() {
  await open()
  wrapper.vm.openEdit(shift)
  await flushPromises()
}

test('camelCase calendar responses preserve weekends, working overrides and entered times', async () => {
  await open()
  const saturday = wrapper.vm.calendarCells.find(cell => cell.dateStr === '2026-10-24')
  const overtime = wrapper.vm.calendarCells.find(cell => cell.dateStr === override.calendarDate)
  expect(saturday.isWorkday).toBe(false)
  expect(overtime).toMatchObject({ isWorkday: true, hasOverride: true, work_start: '10:00:00', work_end: '17:00:00' })
  expect(wrapper.vm.defaultCalendarText).toMatchObject({ work_start: '09:00', work_end: '18:00', dinner_start: '', dinner_end: '' })
  wrapper.vm.openDayEdit(overtime)
  expect(wrapper.vm.dayEditForm).toMatchObject({ is_workday: true, work_start: '10:00', work_end: '17:00', break_start: '12:00', break_end: '12:30' })
  await wrapper.vm.handleSaveDay()
  expect(mocks.api.saveCalendarOverrides).toHaveBeenCalledExactlyOnceWith({ overrides: [expect.objectContaining({ calendar_date: '2026-10-31', is_workday: true, work_start: '10:00', break_end: '12:30' })] })
})

test.each(['work_start', 'work_end'])('clearing required %s is blocked before a shift request', async field => {
  await editShift()
  wrapper.vm.editForm[field] = ''
  await wrapper.vm.handleSave()
  expect(mocks.api.updateCalendar).not.toHaveBeenCalled()
  expect(wrapper.vm.editVisible).toBe(true)
  expect(wrapper.vm.saving).toBe(false)
})

test('shift saves lock before validation and keep the same form after an error', async () => {
  await editShift()
  const validation = pending(), request = pending()
  vi.spyOn(wrapper.vm.editFormRef, 'validate').mockReturnValueOnce(validation.promise)
  mocks.api.updateCalendar.mockReturnValueOnce(request.promise)
  const save = wrapper.vm.handleSave()
  await wrapper.vm.handleSave()
  wrapper.vm.openEdit({ ...shift, id: 2, name: '夜班' })
  await wrapper.vm.handleSetDefault({ ...shift, id: 2, isDefault: 0 })
  expect(wrapper.vm.editForm.id).toBe(1)
  expect(wrapper.vm.saving).toBe(true)
  validation.resolve(true); await flushPromises()
  expect(mocks.api.updateCalendar).toHaveBeenCalledTimes(1)
  expect(mocks.api.setDefaultCalendar).not.toHaveBeenCalled()
  expect(mocks.api.updateCalendar.mock.calls[0][1]).not.toBe(wrapper.vm.editForm)
  request.reject(new Error('网络失败')); await save
  expect(wrapper.vm.editVisible).toBe(true)
  expect(wrapper.vm.editForm.name).toBe('白班')
  expect(wrapper.vm.saving).toBe(false)
})

test('closing a shift during async validation cancels its write', async () => {
  await editShift()
  const validation = pending()
  vi.spyOn(wrapper.vm.editFormRef, 'validate').mockReturnValueOnce(validation.promise)
  const save = wrapper.vm.handleSave()
  wrapper.vm.editVisible = false
  validation.resolve(true); await save
  expect(mocks.api.updateCalendar).not.toHaveBeenCalled()
  expect(wrapper.vm.saving).toBe(false)
})

test('day save excludes concurrent save, reset and default mutation and retains failed edits', async () => {
  await open()
  wrapper.vm.openDayEdit(wrapper.vm.calendarCells.find(cell => cell.dateStr === override.calendarDate))
  wrapper.vm.dayEditForm.label = '调整加班时间'
  const request = pending()
  mocks.api.saveCalendarOverrides.mockReturnValueOnce(request.promise)
  const save = wrapper.vm.handleSaveDay()
  await wrapper.vm.handleSaveDay()
  await wrapper.vm.handleResetDay()
  await wrapper.vm.handleSetDefault({ ...shift, id: 2, isDefault: 0 })
  expect(mocks.api.saveCalendarOverrides).toHaveBeenCalledTimes(1)
  expect(mocks.api.deleteCalendarOverride).not.toHaveBeenCalled()
  expect(mocks.api.setDefaultCalendar).not.toHaveBeenCalled()
  request.reject(new Error('保存失败')); await save
  expect(wrapper.vm.dayEditVisible).toBe(true)
  expect(wrapper.vm.dayEditForm.label).toBe('调整加班时间')
})

test('default changes keep their lock while the affected-task confirmation is pending', async () => {
  await open()
  const confirmation = pending()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  mocks.api.setDefaultCalendar.mockResolvedValue({ data: { impact: { summary: { total: 1, reschedulable: 1 }, tasks: [{ taskId: 7, code: 'TASK7', reschedulable: true }] } } })
  const first = wrapper.vm.handleSetDefault({ ...shift, id: 2, isDefault: 0 })
  await flushPromises()
  expect(wrapper.vm.saving).toBe(true)
  await wrapper.vm.handleSetDefault({ ...shift, id: 3, isDefault: 0 })
  expect(mocks.api.setDefaultCalendar).toHaveBeenCalledExactlyOnceWith(2)
  confirmation.reject('cancel'); await first
  expect(mocks.api.recalculateCalendarImpact).not.toHaveBeenCalled()
  expect(wrapper.vm.saving).toBe(false)
})

test('an older month response cannot replace the newly displayed month', async () => {
  await open()
  const old = pending()
  mocks.api.getCalendarOverrides.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ data: { list: [{ ...override, calendarDate: '2026-11-01' }] } })
  const first = wrapper.vm.fetchOverrides()
  wrapper.vm.nextMonth(); await flushPromises()
  old.resolve({ data: { list: [override] } }); await first
  expect(wrapper.vm.overrides.has('2026-11-01')).toBe(true)
  expect(wrapper.vm.overrides.has('2026-10-31')).toBe(false)
})
