import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import WorkStations from '@/views/production/WorkStations.vue'
import AssemblyBoard from '@/views/production/AssemblyBoard.vue'
import ProfileTodos from '@/views/auth/components/ProfileTodos.vue'
import Notifications from '@/views/system/Notifications.vue'
import Departments from '@/views/system/Departments.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  stations: { getList: vi.fn(), getLines: vi.fn(), getStatus: vi.fn(), create: vi.fn(), update: vi.fn() },
  assembly: { getBoard: vi.fn(), getTaskSteps: vi.fn(), startStep: vi.fn(), completeStep: vi.fn(), skipStep: vi.fn(), generateSteps: vi.fn() },
  todo: { getAllTodos: vi.fn(), getTodo: vi.fn(), getAvailableUsers: vi.fn(), toggleTodoStatus: vi.fn(), updateTodo: vi.fn(), deleteTodo: vi.fn() },
  notifications: { getNotifications: vi.fn(), getUnreadCount: vi.fn(), markAsRead: vi.fn(), deleteNotification: vi.fn() },
  departments: { getDepartments: vi.fn(), getUsersList: vi.fn(), updateDepartmentStatus: vi.fn(), deleteDepartment: vi.fn() },
  error: vi.fn(), confirm: vi.fn(), push: vi.fn()
}))
vi.mock('@/api/assembly', () => ({ workStationApi: mocks.stations, assemblyExecutionApi: mocks.assembly }))
vi.mock('@/api/production', () => ({ productionApi: { getProductionTasks: async () => ({ data: [] }) } }))
vi.mock('@/api/productionAssist', () => ({ productionAssistApi: {} }))
vi.mock('@/api', () => ({ todoApi: mocks.todo, systemApi: mocks.departments }))
vi.mock('@/api/notification', () => ({ default: mocks.notifications }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error, success: vi.fn(), warning: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const Slot = { template: '<div><slot name="header"/><slot/><slot name="footer"/></div>' }
const Button = { props: ['loading', 'disabled'], emits: ['click'], template: '<button :disabled="loading || disabled" @click="$emit(\'click\', $event)"><slot/></button>' }
const Table = defineComponent({
  props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', (props.data || []).map(row => h('div', {
    'data-record': row.id ?? row.taskId,
    onClick: event => emit('row-click', row, {}, event),
    onDblclick: event => emit('row-dblclick', row, {}, event)
  }, row.name || row.title || row.taskCode || row.stepName)))
})
const todo = id => ({ id, title: `待办${id}`, description: `说明${id}`, completed: false, priority: 2 })
const step = (id, taskId = 1) => ({ id, taskId, stepName: `工序${id}`, status: 'pending', materials: [] })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
const mountPage = async (Page, file) => {
  const source = readFileSync(resolve(process.cwd(), `src/views/${file}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(Page, { global: {
    config: { warnHandler() {} }, components: { AppDialog, BusinessTable },
    directives: { loading() {}, permission() {} },
    stubs: {
      ...stubs, AppDialog: false, BusinessTable: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElCard: Slot, ElRow: Slot, ElCol: Slot, ElForm: Slot, ElFormItem: Slot,
      ElDescriptions: Slot, ElDescriptionsItem: Slot, ElTag: Slot, ElIcon: Slot,
      ElTabs: Slot, ElTabPane: Slot, TableRowActions: Slot,
      ElTable: Table, ElButton: Button
    }
  } })
  await flushPromises()
}
const dialog = title => wrapper.findAllComponents(AppDialog).find(item => item.props('title') === title && item.props('modelValue'))
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
beforeEach(() => {
  for (const group of [mocks.stations, mocks.assembly, mocks.todo, mocks.notifications, mocks.departments]) {
    Object.values(group).forEach(fn => fn.mockReset().mockResolvedValue({ data: {} }))
  }
  mocks.error.mockClear()
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.stations.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.stations.getLines.mockResolvedValue({ data: [{ lineCode: 'A', lineName: '一线' }] })
  mocks.stations.getStatus.mockResolvedValue({ data: [{ id: 3, code: 'WS-A', name: '工位A', currentStatus: 'busy', currentTaskCode: 'TASK-3', currentStepName: '装配' }] })
  mocks.assembly.getBoard.mockResolvedValue({ data: { stations: [], taskProgress: [1, 2].map(taskId => ({ taskId, taskCode: `TASK-${taskId}` })) } })
  mocks.assembly.getTaskSteps.mockImplementation(async taskId => ({ data: { steps: [step(taskId * 10 + 1, taskId), step(taskId * 10 + 2, taskId)] } }))
  mocks.todo.getAllTodos.mockResolvedValue({ data: [todo(1), todo(2)] })
  mocks.todo.getTodo.mockImplementation(async id => ({ data: todo(id) }))
  mocks.todo.getAvailableUsers.mockResolvedValue({ data: [] })
  mocks.notifications.getNotifications.mockResolvedValue({ data: { list: [1, 2].map(id => ({ id, title: `通知${id}`, content: `内容${id}`, isRead: false })), total: 2 } })
  mocks.notifications.getUnreadCount.mockResolvedValue({ data: { count: 2 } })
  mocks.departments.getDepartments.mockResolvedValue({ data: [1, 2].map(id => ({ id, code: `DEPT-${id}`, name: `机构${id}`, status: 1, parentId: null })) })
  mocks.departments.getUsersList.mockResolvedValue({ data: [] })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('work station form and API fields', () => {
  test('shows camelCase station status and resets all editable fields for a new station', async () => {
    await mountPage(WorkStations, 'production/WorkStations')
    expect(wrapper.get('.station-card').classes()).toContain('busy')
    expect(wrapper.get('.station-info').text()).toContain('TASK-3')
    wrapper.vm.openDialog({ id: 3, lineCode: 'OLD', lineName: '旧线', sortOrder: 8 })
    wrapper.vm.openDialog()
    expect(wrapper.vm.form).toMatchObject({ lineCode: '', lineName: '', sortOrder: 0 })
  })
  test('sends the displayed station values to the service for create and update', async () => {
    await mountPage(WorkStations, 'production/WorkStations')
    wrapper.vm.openDialog({ id: 3, code: 'WS-A', name: '工位A', lineCode: 'A', lineName: '一线', stationType: 'test', capacity: 2, sortOrder: 9 })
    await wrapper.vm.handleSave()
    expect(mocks.stations.update).toHaveBeenCalledWith(3, expect.objectContaining({ line_code: 'A', line_name: '一线', station_type: 'test', capacity: 2, sort_order: 9 }))
    wrapper.vm.openDialog()
    Object.assign(wrapper.vm.form, { code: 'WS-B', name: '工位B', lineCode: 'B', stationType: 'pack' })
    await wrapper.vm.handleSave()
    expect(mocks.stations.create).toHaveBeenCalledWith(expect.objectContaining({ line_code: 'B', station_type: 'pack', sort_order: 0 }))
  })
})

describe('assembly detail navigation', () => {
  test('navigates tasks and steps, then executes the currently displayed step', async () => {
    await mountPage(AssemblyBoard, 'production/AssemblyBoard')
    await wrapper.get('[data-record="1"]').trigger('dblclick')
    await flushPromises()
    expect(dialog('任务工序执行').findAll('.app-dialog__navigation')).toHaveLength(1)
    await button(dialog('任务工序执行'), '下一条').trigger('click')
    await flushPromises()
    expect(mocks.assembly.getTaskSteps).toHaveBeenLastCalledWith(2)
    await wrapper.get('[data-record="21"]').trigger('dblclick')
    await flushPromises()
    expect(dialog('工序作业要求').findAll('.app-dialog__navigation')).toHaveLength(1)
    await button(dialog('工序作业要求'), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentStep.id).toBe(22)
    await button(dialog('工序作业要求'), '开始').trigger('click')
    await flushPromises()
    expect(mocks.assembly.startStep).toHaveBeenCalledExactlyOnceWith(22, {})
    expect(wrapper.vm.stepInfoVisible).toBe(false)
  })
  test('ignores earlier responses and ignores a response after closing the task detail', async () => {
    await mountPage(AssemblyBoard, 'production/AssemblyBoard')
    const old = deferred()
    mocks.assembly.getTaskSteps.mockReturnValueOnce(old.promise)
    const pending = wrapper.vm.viewTaskSteps(1)
    await wrapper.vm.viewTaskSteps(2)
    old.resolve({ data: { steps: [step(11)] } })
    await pending
    expect(wrapper.vm.taskSteps[0].taskId).toBe(2)
    const closing = deferred()
    mocks.assembly.getTaskSteps.mockReturnValueOnce(closing.promise)
    const closingRequest = wrapper.vm.viewTaskSteps(1)
    wrapper.vm.stepsVisible = false
    await nextTick()
    closing.resolve({ data: { steps: [step(11)] } })
    await closingRequest
    expect(wrapper.vm.stepsVisible).toBe(false)
    // Keep the last complete task through the closing animation; the late
    // response must neither replace it nor reopen the dialog.
    expect(wrapper.vm.taskSteps[0].taskId).toBe(2)
  })

  test('a failed new assembly session cannot reveal a task retained from the closing animation', async () => {
    await mountPage(AssemblyBoard, 'production/AssemblyBoard')
    await wrapper.vm.viewTaskSteps(1)
    wrapper.vm.stepsVisible = false
    const pending = deferred()
    mocks.assembly.getTaskSteps.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
    const old = wrapper.vm.viewTaskSteps(2)
    await wrapper.vm.viewTaskSteps(3)
    expect(wrapper.vm.stepsVisible).toBe(false)
    pending.resolve({ data: { steps: [step(21, 2)] } }); await old
    expect(wrapper.vm.stepsVisible).toBe(false)
    expect(wrapper.vm.taskSteps[0].taskId).toBe(1)
  })
})

describe('personal and notification details', () => {
  test('todo navigation and footer actions follow the second record', async () => {
    await mountPage(ProfileTodos, 'auth/components/ProfileTodos')
    await wrapper.get('[data-record="1"]').trigger('dblclick')
    await flushPromises()
    expect(dialog('待办详情').findAll('.app-dialog__navigation')).toHaveLength(1)
    await button(dialog('待办详情'), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.selectedTodo.id).toBe(2)
    await button(dialog('待办详情'), '完成').trigger('click')
    await flushPromises()
    expect(mocks.todo.toggleTodoStatus).toHaveBeenCalledExactlyOnceWith(2)
    expect(wrapper.vm.detailVisible).toBe(false)
  })
  test('editing a todo from its detail closes the detail before opening its form', async () => {
    await mountPage(ProfileTodos, 'auth/components/ProfileTodos')
    await wrapper.vm.openTodoDetail(todo(2))
    await flushPromises()
    await button(dialog('待办详情'), '编辑').trigger('click')
    await flushPromises()
    expect(wrapper.vm.detailVisible).toBe(false)
    expect(wrapper.vm.dialogVisible).toBe(true)
    expect(wrapper.vm.editingTodo.id).toBe(2)
  })
  test('notification detail navigation and deletion use the current notification', async () => {
    await mountPage(Notifications, 'system/Notifications')
    wrapper.vm.handleGotoLink(wrapper.vm.notifications[0])
    await nextTick()
    expect(button(dialog('通知1'), '上一条').element.disabled).toBe(true)
    await button(dialog('通知1'), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentNotification.id).toBe(2)
    expect(button(dialog('通知2'), '下一条').element.disabled).toBe(true)
    await button(dialog('通知2'), '删除').trigger('click')
    await flushPromises()
    expect(mocks.notifications.deleteNotification).toHaveBeenCalledExactlyOnceWith(2)
    expect(wrapper.vm.detailDialogVisible).toBe(false)
  })
})

describe('department journal details', () => {
  test('navigates the current journal and changes the displayed department status', async () => {
    await mountPage(Departments, 'system/Departments')
    await wrapper.get('[data-record="1"]').trigger('dblclick')
    await flushPromises()
    expect(dialog('查看机构详情').findAll('.app-dialog__navigation')).toHaveLength(1)
    await button(dialog('查看机构详情'), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.departmentForm.id).toBe(2)
    expect(wrapper.vm.selectedDepartment.id).toBe(2)
    await button(dialog('查看机构详情'), '禁用').trigger('click')
    await flushPromises()
    expect(mocks.departments.updateDepartmentStatus).toHaveBeenCalledExactlyOnceWith(2, { status: 0 })
    expect(wrapper.vm.dialogVisible).toBe(false)
  })
  test('locks record navigation while the department confirmation is pending', async () => {
    await mountPage(Departments, 'system/Departments')
    await wrapper.vm.handleView(wrapper.vm.rawFlatDepartments[0])
    await flushPromises()
    const confirmation = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const action = wrapper.vm.handleDelete(wrapper.vm.rawFlatDepartments[0])
    await nextTick()
    expect(button(dialog('查看机构详情'), '下一条').element.disabled).toBe(true)
    wrapper.vm.detailNavigation.next()
    expect(wrapper.vm.departmentForm.id).toBe(1)
    confirmation.reject('cancel')
    await action
    expect(mocks.departments.deleteDepartment).not.toHaveBeenCalled()
    expect(wrapper.vm.dialogVisible).toBe(true)
  })
})
