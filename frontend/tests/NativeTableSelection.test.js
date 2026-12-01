import { afterEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElIcon } from 'element-plus/es/components/icon/index'
import SharedPlans from '@/views/dashboard/components/ProductionPlanTable.vue'
import ClassicPlans from '@/views/dashboard/components/classic/ProductionPlanTable.vue'
import SharedTodos from '@/views/dashboard/components/DashboardTodoList.vue'
import ClassicTodos from '@/views/dashboard/components/classic/DashboardTodoList.vue'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ te: () => false, t: key => key }) }))

const plans = Array.from({ length: 12 }, (_, index) => ({
  id: index + 1, studentId: 'PLAN-' + (index + 1), name: '产品' + (index + 1),
  studentType: 'A', protectionId: 20, status: 'in_progress', warningType: '生产中'
}))
const tasks = [
  { id: 1, title: '第一项', type: '待办', date: '2026-10-28', status: '待处理' },
  { id: 2, title: '第二项', type: '待办', date: '2026-10-29', status: '待处理' }
]
const cases = [
  { title: 'shared plans', component: SharedPlans, props: { warningList: plans }, rows: plans, prop: 'warningList' },
  { title: 'classic plans', component: ClassicPlans, props: { warningList: plans }, rows: plans.slice(0, 9), prop: 'warningList' },
  { title: 'shared todos', component: SharedTodos, props: { tasks, tab: 'completed' }, rows: tasks, prop: 'tasks' },
  { title: 'classic todos', component: ClassicTodos, props: { tasks, tab: 'completed' }, rows: tasks, prop: 'tasks' }
]
let wrapper
afterEach(() => { wrapper?.unmount(); document.body.innerHTML = '' })
const open = async item => {
  wrapper = mount(item.component, {
    props: item.props, attachTo: document.body,
    global: { components: { ElIcon } }
  })
  await flushPromises()
}
const selected = () => wrapper.emitted('selection-change')?.at(-1)?.[0] || []
const headerInput = () => wrapper.get('thead .native-table-selection-cell input')
const rowCells = () => wrapper.findAll('tbody .native-table-selection-cell')

describe.each(cases)('$title native multiselect', item => {
  test('selects visible rows, shows partial/all state and clears on data replacement', async () => {
    await open(item)
    expect(wrapper.findAll('tbody tr')).toHaveLength(item.rows.length)
    await rowCells()[1].get('input').setValue(true)
    expect(selected().map(row => row.id)).toEqual([2])
    expect(wrapper.get('thead .el-checkbox__input').classes()).toContain('is-indeterminate')
    expect(wrapper.get('[role="status"]').text()).toBe('已选择 1 项')

    await headerInput().setValue(true)
    expect(selected().map(row => row.id)).toEqual(item.rows.map(row => row.id))
    expect(rowCells().every(cell => cell.get('input').element.checked)).toBe(true)
    expect(wrapper.get('thead .el-checkbox__input').classes()).not.toContain('is-indeterminate')
    await wrapper.get('caption button').trigger('click')
    expect(selected()).toEqual([])
    expect(wrapper.find('caption').exists()).toBe(false)
    expect(headerInput().element.checked).toBe(false)

    await rowCells()[0].get('input').setValue(true)
    await wrapper.setProps({ [item.prop]: item.rows.map(row => ({ ...row })) })
    expect(selected()).toEqual([])
    expect(rowCells().every(cell => !cell.get('input').element.checked)).toBe(true)
  })

  test('checkbox, cell whitespace and keyboard events do not open another record', async () => {
    await open(item)
    const cell = rowCells()[1]
    await cell.trigger('click')
    await cell.trigger('dblclick')
    await cell.get('.el-checkbox').trigger('dblclick')
    await cell.get('input').trigger('keydown', { key: 'Enter' })
    await cell.get('input').trigger('keydown', { key: ' ' })
    await cell.get('input').setValue(true)
    expect(wrapper.emitted('view')).toBeUndefined()
    expect(wrapper.emitted('go-to-all')).toBeUndefined()
    expect(selected().map(row => row.id)).toEqual([2])

    if (item.prop === 'warningList') {
      const row = wrapper.findAll('tbody tr')[1]
      // In selection mode, clicking the row cell toggles selection without opening detail
      await row.findAll('td')[1].trigger('click')
      expect(selected()).toEqual([])
      expect(wrapper.emitted('view')).toBeUndefined()
      // Once selection mode exits, clicking the row cell and pressing Enter open detail
      await row.findAll('td')[1].trigger('click')
      await row.trigger('keydown', { key: 'Enter' })
      expect(wrapper.emitted('view')).toEqual([[2], [2]])
    } else {
      await wrapper.findAll('tbody .todo-action-button')[1].trigger('click')
      expect(wrapper.emitted('view')).toEqual([[2]])
      // Pending/completed may temporarily reuse the same data, but never its selection.
      await wrapper.setProps({ tab: 'pending' })
      expect(selected()).toEqual([])
      expect(wrapper.find('caption').exists()).toBe(false)
    }
  })
})
