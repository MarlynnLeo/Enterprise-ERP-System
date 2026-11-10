import { defineComponent, h, ref, watch } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Departments from '@/views/system/Departments.vue'
import Notifications from '@/views/system/Notifications.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import { financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => ({
  departments: [], notifications: [],
  getDepartments: vi.fn(), deleteDepartment: vi.fn(), getNotifications: vi.fn(), deleteNotification: vi.fn(),
}))
vi.mock('@/api', () => ({ systemApi: {
  getDepartments: state.getDepartments, deleteDepartment: state.deleteDepartment,
  getUsersList: async () => ({ data: [] }),
} }))
vi.mock('@/api/notification', () => ({ default: {
  getNotifications: state.getNotifications, deleteNotification: state.deleteNotification,
  getUnreadCount: async () => ({ data: { count: 3 } }),
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissions: ['*'], permissionsLoaded: true,
  hasPermission: () => true, hasChildPermission: () => false }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn(async () => true) } }))

const NativeTable = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['selection-change', 'current-change'],
  setup(props, { emit, expose }) {
    const selected = ref([])
    const select = (row, checked) => {
      selected.value = checked ? [...selected.value.filter(item => item !== row), row] : selected.value.filter(item => item !== row)
      emit('selection-change', selected.value)
    }
    const clear = () => { selected.value = []; emit('selection-change', []) }
    expose({ clearSelection: clear, setCurrentRow: row => emit('current-change', row), toggleRowSelection: select })
    watch(() => props.data, clear)
    return () => h('div', { 'data-table': '' }, (props.data || []).map(row => h('div', { 'data-row': row.id }, [
      h('input', { type: 'checkbox', checked: selected.value.includes(row), onChange: e => select(row, e.target.checked) }),
      h('button', { 'data-current': row.id, onClick: () => emit('current-change', row) }, row.name || row.label),
      row.message,
    ])))
  },
})
const NativeCheckbox = defineComponent({ props: ['modelValue', 'disabled'], emits: ['change'],
  setup: (props, { emit, slots }) => () => h('label', [h('input', { type: 'checkbox', checked: props.modelValue,
    disabled: props.disabled, onChange: e => emit('change', e.target.checked) }), slots.default?.()]),
})
const NativeButton = defineComponent({ props: ['disabled', 'loading'], emits: ['click'],
  setup: (props, { emit, slots }) => () => h('button', { disabled: props.disabled || props.loading,
    onClick: event => emit('click', event) }, slots.default?.()),
})
let wrapper
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia()], components: { BatchActionBar },
    config: { warnHandler() {} }, directives: { permission() {}, loading() {} },
    stubs: { ...financeStubs, ElTable: NativeTable, ElCheckbox: NativeCheckbox, ElButton: NativeButton,
      ElTabs: { template: '<div><slot/></div>' }, ElTabPane: true, FinanceQueryCard: true, EmptyState: true },
  } })
  await flushPromises()
}
const button = (scope, label) => scope.findAll('button').find(node => node.text().trim().startsWith(label))
const runDelete = async () => {
  const bar = wrapper.getComponent(BatchActionBar)
  await button(bar, '批量删除').trigger('click')
  await button(bar, '确认删除').trigger('click')
  await flushPromises()
  return bar
}
beforeEach(() => {
  vi.clearAllMocks()
  state.departments = [1, 2, 3].map(id => ({ id, name: `机构${id}`, code: `D${id}`, status: 0, parentId: null }))
  state.notifications = [1, 2, 3].map(id => ({ id, title: `通知${id}`, type: 'system', isRead: false }))
  state.getDepartments.mockImplementation(async () => ({ data: state.departments.map(row => ({ ...row })) }))
  state.getNotifications.mockImplementation(async () => ({ data: { list: state.notifications.map(row => ({ ...row })), total: state.notifications.length } }))
  for (const [key, method] of [['departments', 'deleteDepartment'], ['notifications', 'deleteNotification']]) {
    state[method].mockImplementation(async id => {
      if (id === 2) throw new Error('该记录暂时不能删除')
      state[key] = state[key].filter(row => row.id !== id)
      return { data: {} }
    })
  }
})
afterEach(() => wrapper?.unmount())

describe('系统原生列表的批量选择与结果', () => {
  test('机构单勾选覆盖之前的当前行，工具栏删除只处理勾选机构', async () => {
    await open(Departments)
    await wrapper.get('.journal-card [data-current="1"]').trigger('click')
    await wrapper.get('.journal-card [data-row="3"] input').setValue(true)
    expect(wrapper.vm.selectedDepartment.id).toBe(3)
    await button(wrapper.get('.journal-actions'), '删除').trigger('click')
    await flushPromises()
    expect(state.deleteDepartment).toHaveBeenCalledExactlyOnceWith(3)
  })

  test('机构批量删除后重新勾选最新失败记录，翻页清除旧选择', async () => {
    await open(Departments)
    for (const checkbox of wrapper.findAll('.journal-card [data-row] input')) await checkbox.setValue(true)
    const bar = await runDelete()
    expect(state.deleteDepartment.mock.calls).toEqual([[1], [2], [3]])
    expect(bar.props('rows').map(row => row.id)).toEqual([2])
    expect(wrapper.get('.journal-card [data-row="2"] input').element.checked).toBe(true)
    expect(wrapper.vm.selectedDepartment.id).toBe(2)
    wrapper.vm.currentPage = 2
    await flushPromises()
    expect(bar.props('rows')).toEqual([])
  })

  test('通知批量删除后保留失败记录的复选框，成功记录不会再次执行', async () => {
    await open(Notifications)
    await wrapper.get('.journal-toolbar .journal-actions input').setValue(true)
    const bar = await runDelete()
    expect(state.deleteNotification.mock.calls).toEqual([[1], [2], [3]])
    expect(bar.props('rows').map(row => row.id)).toEqual([2])
    expect(wrapper.get('.notification-item input').element.checked).toBe(true)
    state.deleteNotification.mockResolvedValue({ data: {} })
    await button(bar, '重试失败项').trigger('click')
    await button(bar, '确认删除').trigger('click')
    await flushPromises()
    expect(state.deleteNotification.mock.calls).toEqual([[1], [2], [3], [2]])
    expect(bar.props('rows')).toEqual([])
  })
})
