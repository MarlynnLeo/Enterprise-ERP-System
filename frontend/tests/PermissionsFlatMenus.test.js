import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { reactive } from 'vue'
import { createPinia } from 'pinia'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { ElTree } from 'element-plus/es/components/tree/index'
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import BusinessTable from '@/components/common/BusinessTable.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import Permissions from '@/views/system/Permissions.vue'

const mocks = vi.hoisted(() => ({ direct: vi.fn(), menus: vi.fn(), rolePermissions: vi.fn(), update: vi.fn(), confirm: vi.fn(), auth: null }))
vi.mock('@/api', () => ({ systemApi: {
  getRoles: async () => ({ data: { list: [], total: 0 } }),
  getMenusDirect: mocks.direct, getMenus: mocks.menus, getRolePermissions: mocks.rolePermissions,
  updateRolePermissions: mocks.update
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => mocks.auth }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: {
  error: vi.fn(), warning: vi.fn(), success: vi.fn()
} }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('element-plus/es/components/loading/index', () => ({ ElLoading: { service: () => ({ close() {} }) } }))

const Slot = { template: '<div><slot /></div>' }
const Button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>'
}
const global = {
  components: { BusinessTable, AppDialog, ElTable, ElTableColumn, ElTree, ElCheckbox },
  stubs: {
    BusinessTable: false, AppDialog: false, ElTable, ElTableColumn, ElTree, ElCheckbox,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>' },
    PageHeader: true, EmptyState: true, ElCard: Slot, ElButton: Button, ElTag: Slot, ElIcon: true,
    ElDescriptions: Slot, ElDescriptionsItem: Slot, ElForm: Slot, ElFormItem: Slot,
    ElRadioGroup: true, ElRadioButton: true, ElPagination: true, ElInput: true,
    ElTooltip: Slot, ElPopover: true, ElPopconfirm: true, ElTreeSelect: true,
    ElSwitch: true, ElInputNumber: true, ElRadio: true,
    ElAlert: { props: ['title'], template: '<aside>{{ title }}</aside>' }
  },
  directives: { loading() {}, permission() {} }
}
const menuData = () => [
  { id: '1', parentId: 0, name: '生产目录', type: 0, sort: 1, status: 1, hasChildren: true,
    children: [{ id: '2', name: '任务菜单', type: 1, sort: 2, status: 1, path: '/production/task',
      children: [{ id: '3', name: '任务操作', type: 2, sort: 3, status: 1, permission: 'production:task:update' }] }] },
  { id: '2', parentId: '1', name: '任务菜单', type: 1, sort: 2, status: 1, path: '/production/task' },
  { id: '9', parentId: 99, name: '独立菜单', type: 1, sort: 9, status: 1 }
]
let wrapper
const openMenus = async () => {
  wrapper = mount(Permissions, { global: { ...global, plugins: [createPinia()] } })
  await flushPromises()
  wrapper.vm.activeTab = 'menus'
  await flushPromises()
  return wrapper.getComponent(BusinessTable)
}
beforeEach(() => {
  vi.clearAllMocks()
  mocks.direct.mockReset().mockResolvedValue({ data: menuData() })
  mocks.menus.mockReset().mockResolvedValue({ data: { data: menuData() } })
  mocks.rolePermissions.mockResolvedValue({ data: [3] })
  mocks.confirm.mockReset().mockResolvedValue(true)
  mocks.update.mockReset().mockResolvedValue({})
  mocks.auth = reactive({ generation: 0, allowed: ['*'],
    getSessionGeneration() { return this.generation },
    hasPermission(code) { return this.allowed.includes('*') || this.allowed.includes(code) },
    fetchUserProfile: vi.fn(async () => true), fetchUserPermissions: vi.fn(async () => true)
  })
})
afterEach(() => wrapper?.unmount())

test.each(['direct', 'fallback'])('all menus from %s data remain visible and selectable without table expansion', async source => {
  if (source === 'fallback') mocks.direct.mockRejectedValueOnce(new Error('direct unavailable'))
  const table = await openMenus()
  expect(wrapper.vm.menuList.map(row => row.id)).toEqual([1, 2, 3, 9])
  expect(wrapper.vm.menuList.map(row => row.parentId)).toEqual([0, 1, 2, 99])
  expect(wrapper.vm.menuList.every(row => !('children' in row) && !('hasChildren' in row))).toBe(true)
  expect(table.findAll('.el-table__body tbody tr')).toHaveLength(4)
  expect(table.find('.el-table__expand-icon').exists()).toBe(false)
  expect(table.find('.el-table__expand-column').exists()).toBe(false)
  expect(table.text()).toContain('上级菜单')
  expect(table.text()).toContain('菜单 #99')
  await table.get('thead .el-checkbox__original').setValue(true)
  await vi.waitFor(() => expect(table.vm.selectedRows.map(row => row.id)).toEqual([1, 2, 3, 9]))
  await table.get('thead .el-checkbox__original').setValue(false)
  await vi.waitFor(() => expect(table.vm.selectedRows).toEqual([]))
  await table.findAll('.el-table__body tbody tr')[2].trigger('dblclick')
  await flushPromises()
  expect(wrapper.get('[data-dialog="查看菜单"]').text()).toContain('任务菜单')
  expect(wrapper.vm.menuTree[0].children[0].children[0].id).toBe(3)
})

test('permission assignment keeps its hierarchy and expand/collapse controls', async () => {
  await openMenus()
  await wrapper.vm.handleRolePermission({ id: 7, name: '测试角色' })
  await flushPromises()
  const tree = wrapper.vm.permissionTreeRef
  expect(tree.getNode(1).childNodes[0].data.id).toBe(2)
  expect(tree.getNode(2).childNodes[0].data.id).toBe(3)
  expect(tree.getNode(3).checked).toBe(true)
  const fold = wrapper.findAll('button').find(item => item.text().trim() === '全部折叠')
  const expand = wrapper.findAll('button').find(item => item.text().trim() === '全部展开')
  expect(fold).toBeDefined()
  expect(expand).toBeDefined()
  await fold.trigger('click')
  await flushPromises()
  expect(tree.getNode(1).expanded).toBe(false)
  await expand.trigger('click')
  await flushPromises()
  expect(tree.getNode(1).expanded).toBe(true)
  expect(tree.getNode(2).expanded).toBe(true)
  expect(tree.getNode(3).checked).toBe(true)
})

const assignmentMenus = () => [
  { id: 1, parentId: 0, name: '生产目录', type: 0, status: 1, permission: 'production' },
  { id: 2, parentId: 1, name: '任务菜单', type: 1, status: 1, permission: 'production:tasks' },
  { id: 3, parentId: 2, name: '查看', type: 2, status: 1, permission: 'production:tasks:view' },
  { id: 4, parentId: 2, name: '创建', type: 2, status: 1, permission: 'production:tasks:create' },
  { id: 5, parentId: 2, name: '删除', type: 2, status: 1, permission: 'production:tasks:delete' }
]
const openAssignment = async checked => {
  mocks.direct.mockResolvedValue({ data: assignmentMenus() })
  mocks.rolePermissions.mockResolvedValue({ data: checked })
  await openMenus()
  await wrapper.vm.handleRolePermission({ id: 7, name: '测试角色' })
  await flushPromises()
  return wrapper.vm.permissionTreeRef
}
const saveAssignment = async () => {
  await wrapper.vm.saveRolePermission()
  await flushPromises()
}

test.each([{ checked: [2] }, { checked: [1, 2, 3] }])('existing parent grants $checked do not select sibling action grants on expand or reopen', async ({ checked }) => {
  let tree = await openAssignment(checked)
  expect(tree.getCheckedKeys()).toEqual(checked)
  wrapper.vm.expandAll()
  await flushPromises()
  expect(tree.getCheckedKeys()).toEqual(checked)
  expect(tree.getNode(4).checked).toBe(false)
  expect(tree.getNode(5).checked).toBe(false)
  await saveAssignment()
  expect(mocks.update).toHaveBeenLastCalledWith(7, expect.objectContaining({ menuIds: checked }))
  await wrapper.vm.handleRolePermission({ id: 7, name: '测试角色' })
  await flushPromises()
  tree = wrapper.vm.permissionTreeRef
  expect(tree.getCheckedKeys()).toEqual(checked)
})

test.each([3, 4])('leaf grant %s and server half-check metadata never become parent grants', async grantId => {
  const tree = await openAssignment({ checkedKeys: [grantId], halfCheckedKeys: [1, 2] })
  expect(tree.getNode(grantId).checked).toBe(true)
  expect(tree.getNode(2).checked).toBe(false)
  expect(tree.getNode(grantId === 3 ? 4 : 3).checked).toBe(false)
  await saveAssignment()
  expect(mocks.update).toHaveBeenCalledWith(7, expect.objectContaining({ menuIds: [grantId] }))
})

test('checking a parent does not grant children; the module shortcut explicitly selects every grantable item', async () => {
  const tree = await openAssignment([])
  tree.setChecked(2, true)
  wrapper.vm.handleTreeCheck()
  expect(tree.getCheckedKeys()).toEqual([2])
  wrapper.vm.toggleModuleCheck(wrapper.vm.menuTree[0])
  await flushPromises()
  expect(tree.getCheckedKeys()).toEqual([1, 2, 3, 4, 5])
  await saveAssignment()
  expect(mocks.update).toHaveBeenCalledWith(7, expect.objectContaining({ menuIds: [1, 2, 3, 4, 5] }))
})

test('the module shortcut cannot add permissions outside the operator grants, while existing excess grants can be removed', async () => {
  mocks.auth.allowed = ['system:permissions:manage', 'production:tasks:view']
  const tree = await openAssignment([5])
  expect(tree.getNode(4).disabled).toBe(true)
  expect(tree.getNode(5).disabled).toBe(false)
  tree.setChecked(5, false)
  wrapper.vm.handleTreeCheck()
  await flushPromises()
  expect(tree.getNode(5).disabled).toBe(true)
  wrapper.vm.toggleModuleCheck(wrapper.vm.menuTree[0])
  await flushPromises()
  expect(tree.getCheckedKeys()).toEqual([3])
  await saveAssignment()
  expect(mocks.update).toHaveBeenCalledWith(7, expect.objectContaining({ menuIds: [3], uncheckedIds: [5] }))
})

test.each(['revocation', 'account switch'])('a pending confirmation cannot write after %s', async kind => {
  const tree = await openAssignment([3])
  let confirm
  mocks.confirm.mockReturnValueOnce(new Promise(resolve => { confirm = resolve }))
  await wrapper.vm.saveRolePermission()
  if (kind === 'revocation') mocks.auth.allowed = []
  else mocks.auth.generation++
  confirm(true)
  await flushPromises()
  expect(mocks.update).not.toHaveBeenCalled()
  expect(tree.getCheckedKeys()).toEqual([3])
})

test('a backend 403 preserves unsaved selections and keeps the assignment editor open', async () => {
  const tree = await openAssignment([3])
  tree.setChecked(4, true)
  wrapper.vm.handleTreeCheck()
  mocks.update.mockRejectedValueOnce(Object.assign(new Error('禁止超范围授权'), { response: { status: 403 } }))
  await saveAssignment()
  expect(wrapper.vm.permissionDialogVisible).toBe(true)
  expect(wrapper.vm.permissionSaveLoading).toBe(false)
  expect(tree.getCheckedKeys()).toEqual([3, 4])
  await saveAssignment()
  expect(mocks.update).toHaveBeenCalledTimes(2)
  expect(wrapper.vm.permissionDialogVisible).toBe(false)
})

test('a failed role-permission load clears its loading state and a subsequent opening can retry', async () => {
  await openAssignment([3])
  mocks.rolePermissions.mockRejectedValueOnce(new Error('授权读取失败'))
  await wrapper.vm.handleRolePermission({ id: 8, name: '待重试角色' })
  expect(wrapper.vm.permissionDialogVisible).toBe(false)
  expect(wrapper.vm.permissionLoading).toBe(false)
  expect(wrapper.vm.currentRole).toBeNull()
  expect(wrapper.vm.selectedMenuIds).toEqual([])
  mocks.rolePermissions.mockResolvedValueOnce({ data: [4] })
  await wrapper.vm.handleRolePermission({ id: 8, name: '待重试角色' })
  await flushPromises()
  expect(wrapper.vm.permissionLoading).toBe(false)
  expect(wrapper.vm.permissionDialogVisible).toBe(true)
  expect(wrapper.vm.currentRole.id).toBe(8)
  expect(wrapper.vm.permissionTreeRef.getCheckedKeys()).toEqual([4])
})

test('an older failed permission request cannot clear the newer role loading state', async () => {
  await openAssignment([3])
  let rejectOld, resolveCurrent
  mocks.rolePermissions.mockReturnValueOnce(new Promise((_resolve, reject) => { rejectOld = reject }))
    .mockReturnValueOnce(new Promise(resolve => { resolveCurrent = resolve }))
  const old = wrapper.vm.handleRolePermission({ id: 8, name: '旧请求' })
  const current = wrapper.vm.handleRolePermission({ id: 9, name: '当前请求' })
  rejectOld(new Error('旧请求失败'))
  await old
  expect(wrapper.vm.permissionDialogVisible).toBe(true)
  expect(wrapper.vm.permissionLoading).toBe(true)
  resolveCurrent({ data: [4] })
  await current
  await flushPromises()
  expect(wrapper.vm.permissionLoading).toBe(false)
  expect(wrapper.vm.currentRole.id).toBe(9)
  expect(wrapper.vm.permissionTreeRef.getCheckedKeys()).toEqual([4])
})
