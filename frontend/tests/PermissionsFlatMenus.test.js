import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { ElTable, ElTableColumn } from 'element-plus/es/components/table/index'
import { ElTree } from 'element-plus/es/components/tree/index'
import { ElCheckbox } from 'element-plus/es/components/checkbox/index'
import BusinessTable from '@/components/common/BusinessTable.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import Permissions from '@/views/system/Permissions.vue'

const mocks = vi.hoisted(() => ({ direct: vi.fn(), menus: vi.fn(), rolePermissions: vi.fn() }))
vi.mock('@/api', () => ({ systemApi: {
  getRoles: async () => ({ data: { list: [], total: 0 } }),
  getMenusDirect: mocks.direct, getMenus: mocks.menus, getRolePermissions: mocks.rolePermissions
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: {
  error: vi.fn(), warning: vi.fn(), success: vi.fn()
} }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))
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
  wrapper = mount(Permissions, { global })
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
