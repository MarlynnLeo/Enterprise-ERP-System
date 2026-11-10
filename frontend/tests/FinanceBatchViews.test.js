import { defineComponent, h, provide, ref, toRef, watch } from 'vue'
import { createPinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ExpenseCategories from '@/views/finance/expenses/ExpenseCategories.vue'
import ThreeWayMatch from '@/views/finance/ap/ThreeWayMatch.vue'
import BatchActionBar from '@/components/common/BatchActionBar.vue'
import permissionPlugin from '@/directives/permission'
import { financeStubs } from './helpers/financeFormHarness'

const state = vi.hoisted(() => ({
  categories: [], matches: [],
  api: { getExpenseCategories: vi.fn(), deleteExpenseCategory: vi.fn(), updateExpenseCategory: vi.fn(),
    accounts: { getOptions: vi.fn() }, listThreeWayMatches: vi.fn(), confirmThreeWayMatch: vi.fn(), cancelThreeWayMatch: vi.fn() },
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api', () => ({ financeApi: state.api, purchaseApi: {} }))
vi.mock('@/api/finance', () => ({ financeApi: state.api }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ permissions: ['*'], permissionsLoaded: true,
  hasPermission: () => true, hasChildPermission: () => false }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: state.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn(), alert: vi.fn() } }))

// Match the native table's selection and current-row API used by the finance
// toolbar; the columns reuse the real interaction adapter from finance tests.
const NativeTable = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['selection-change', 'row-click', 'row-dblclick', 'current-change'],
  setup(props, { emit, expose, slots }) {
    const selected = ref([])
    const select = (row, checked) => {
      selected.value = checked ? [...selected.value.filter(item => item !== row), row] : selected.value.filter(item => item !== row)
      emit('selection-change', selected.value)
    }
    const clear = () => { selected.value = []; emit('selection-change', []) }
    provide('financeTestTable', { rows: toRef(props, 'data'), selected, select,
      selectCurrent: row => emit('current-change', row), view: row => emit('row-dblclick', row) })
    expose({ clearSelection: clear, setCurrentRow: row => emit('current-change', row), toggleRowSelection: select })
    watch(() => props.data, clear)
    return () => h('div', { 'data-table': '' }, slots.default?.())
  },
})
const NativeButton = defineComponent({
  name: 'ElButton', props: ['disabled', 'loading'], emits: ['click'],
  setup: (props, { emit, slots }) => () => h('button', { type: 'button', disabled: props.disabled || props.loading,
    onClick: event => emit('click', event) }, slots.default?.()),
})
const button = (scope, text) => scope.findAll('button').find(node => node.text().trim().startsWith(text))
let wrapper
beforeEach(() => {
  state.categories = [{ id: 1, code: 'TRAVEL', name: '差旅', status: 1 }, { id: 2, code: 'TOOLS', name: '工具', status: 1 }]
  state.matches = [{ id: 1, matchNo: 'M-1', status: 'matched' }, { id: 2, matchNo: 'M-2', status: 'variance' }, { id: 3, matchNo: 'M-3', status: 'matched' }]
  state.api.accounts.getOptions.mockResolvedValue({ data: [] })
  state.api.getExpenseCategories.mockImplementation(async () => ({ data: state.categories.map(row => ({ ...row })) }))
  state.api.listThreeWayMatches.mockImplementation(async () => ({ data: { list: state.matches.map(row => ({ ...row })), total: state.matches.length } }))
})
afterEach(() => wrapper?.unmount())
const open = async component => {
  wrapper = mount(component, { global: { plugins: [createPinia(), permissionPlugin],
    stubs: { ...financeStubs, ElTable: NativeTable, ElButton: NativeButton, ElSwitch: true }, directives: { loading() {} } } })
  await flushPromises()
  return wrapper
}

describe('财务原生列表勾选到批量 API', () => {
  test('单选同步行，多选删除一次确认、一次刷新；结果保留并仅重试失败项', async () => {
    state.api.deleteExpenseCategory.mockImplementation(async id => {
      if (id === 2) throw new Error('类型已有费用记录')
      state.categories = state.categories.filter(row => row.id !== id)
      return { data: {} }
    })
    await open(ExpenseCategories)
    const checks = wrapper.get('.journal-card').findAll('[data-column="selection"] input')
    await checks[0].setValue(true)
    expect(wrapper.vm.selectedCategory.id).toBe(1)
    await checks[1].setValue(true)
    const bar = wrapper.getComponent(BatchActionBar)
    expect(bar.props('rows').map(row => row.id)).toEqual([1, 2])
    expect(wrapper.get('.journal-toolbar > .journal-actions').findAll('.journal-actions').filter(node => node.isVisible())).toHaveLength(1)
    await button(bar, '批量删除类型').trigger('click')
    expect(state.api.deleteExpenseCategory).not.toHaveBeenCalled()
    await button(bar, '确认删除类型').trigger('click')
    await flushPromises()
    expect(state.api.deleteExpenseCategory.mock.calls).toEqual([[1], [2]])
    expect(state.api.getExpenseCategories).toHaveBeenCalledTimes(2)
    expect(bar.text()).toContain('成功 1 条，失败 1 条')
    expect(bar.find('[data-dialog]').exists()).toBe(true)
    expect(bar.props('rows').map(row => row.id)).toEqual([2])
    expect(wrapper.get('[data-column="selection"] input').element.checked).toBe(true)
    state.api.deleteExpenseCategory.mockImplementation(async id => {
      state.categories = state.categories.filter(row => row.id !== id)
      return { data: {} }
    })
    await button(bar, '重试失败项').trigger('click')
    await button(bar, '确认删除类型').trigger('click')
    await flushPromises()
    expect(state.api.deleteExpenseCategory.mock.calls).toEqual([[1], [2], [2]])
    expect(state.api.getExpenseCategories).toHaveBeenCalledTimes(3)
    expect(bar.text()).toContain('成功 2 条，失败 0 条')
  })

  test('普通批量三单匹配不会强制确认差异，跳过项仍留在勾选中', async () => {
    state.api.confirmThreeWayMatch.mockImplementation(async id => {
      state.matches.find(row => row.id === id).status = 'confirmed'
      return { data: {} }
    })
    await open(ThreeWayMatch)
    for (const checkbox of wrapper.get('.journal-card').findAll('[data-column="selection"] input')) await checkbox.setValue(true)
    const bar = wrapper.getComponent(BatchActionBar)
    await button(bar, '批量确认匹配').trigger('click')
    await button(bar, '确认确认匹配').trigger('click')
    await flushPromises()
    expect(state.api.confirmThreeWayMatch.mock.calls).toEqual([[1, {}], [3, {}]])
    expect(state.api.listThreeWayMatches).toHaveBeenCalledTimes(2)
    expect(bar.text()).toContain('成功 2 条，失败 0 条，跳过 1 条')
    expect(bar.props('rows').map(row => row.id)).toEqual([2])
  })
})
