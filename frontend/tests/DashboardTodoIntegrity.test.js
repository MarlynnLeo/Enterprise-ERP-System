import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useTodos } from '@/views/dashboard/composables/useTodos'
const state = vi.hoisted(() => ({ load: vi.fn(), authenticated: true, error: vi.fn() }))
vi.mock('@/api/user', () => ({ todoApi: { getDashboardSummary: state.load } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ get isAuthenticated() { return state.authenticated } }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: state.error } }))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
const data = id => ({ data: { pending: [{ id, title: '任务' + id, deadline: '2026-10-25' }], completed: [], calendar: [{ id, deadline: '2026-10-25' }], counts: { pending: id, completed: 0 } } })
let wrapper
let todos
beforeEach(() => {
  state.authenticated = true; state.load.mockReset().mockResolvedValue(data(1)); state.error.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  wrapper = mount(defineComponent({ setup() { todos = useTodos(); return () => h('div') } }))
})
afterEach(() => wrapper?.unmount())
describe('dashboard todo calendar contracts', () => {
  test('moves October 31 to November, without overflowing into December', async () => {
    todos.currentDate.value = new Date(2026, 9, 31)
    await todos.changeMonth(1)
    expect(todos.currentDate.value.getMonth()).toBe(10)
    expect(state.load).toHaveBeenCalledWith({ year: 2026, month: 11 })
  })
  test('late month responses cannot overwrite the latest tasks or totals', async () => {
    const old = deferred(); state.load.mockReturnValueOnce(old.promise)
    const request = todos.loadUserTodos()
    state.load.mockResolvedValueOnce(data(2)); await todos.changeMonth(1)
    old.resolve(data(99)); await request
    expect(todos.pendingTasks.value[0].id).toBe(2)
    expect(todos.pendingTotal.value).toBe(2)
  })
  test('a failed load clears stale calendar markers and counters together', async () => {
    await todos.loadUserTodos()
    state.load.mockRejectedValueOnce(new Error('offline')); await todos.loadUserTodos()
    expect(todos.todos.value).toEqual([]); expect(todos.pendingTasks.value).toEqual([])
    expect(todos.pendingTotal.value).toBe(0); expect(todos.completedTotal.value).toBe(0)
    expect(todos.calendarDays.value.some(day => day.hasEvents)).toBe(false)
    expect(state.error).toHaveBeenCalled()
  })
  test('unmount invalidates the pending user summary', async () => {
    const late = deferred(); state.load.mockReturnValueOnce(late.promise)
    const request = todos.loadUserTodos(); wrapper.unmount()
    late.resolve(data(9)); await request
    expect(todos.pendingTasks.value).toEqual([])
  })
})
