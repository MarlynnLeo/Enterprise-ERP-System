import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import BusinessTypes from '@/views/system/BusinessTypes.vue'
import Permissions from '@/views/system/Permissions.vue'
import TechnicalCommunication from '@/views/system/TechnicalCommunication.vue'
import Users from '@/views/system/Users.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  dictionaryList: vi.fn(), dictionaryStatus: vi.fn(), dictionaryDelete: vi.fn(),
  roleList: vi.fn(), roleStatus: vi.fn(), menuList: vi.fn(), menuStatus: vi.fn(), menuDelete: vi.fn(),
  rolePermissions: vi.fn(), userList: vi.fn(), userDetail: vi.fn(), userStatus: vi.fn(),
  userPassword: vi.fn(), userUnlock: vi.fn(),
  communicationList: vi.fn(), communicationDetail: vi.fn(), communicationDelete: vi.fn(),
  interaction: vi.fn(), recipients: vi.fn(), like: vi.fn(), favorite: vi.fn(), comment: vi.fn(),
  confirm: vi.fn(), prompt: vi.fn(), error: vi.fn(), allowed: true
}))
vi.mock('@/api', () => ({ systemApi: {
  getBusinessTypes: mocks.dictionaryList, getBusinessTypeGroups: async () => ({ data: [] }),
  updateBusinessType: mocks.dictionaryStatus, deleteBusinessType: mocks.dictionaryDelete,
  getRoles: mocks.roleList, updateRoleStatus: mocks.roleStatus, getMenusDirect: mocks.menuList,
  updateMenuStatus: mocks.menuStatus, deleteMenu: mocks.menuDelete, getRolePermissions: mocks.rolePermissions,
  getUsers: mocks.userList, getUser: mocks.userDetail, updateUserStatus: mocks.userStatus,
  resetUserPassword: mocks.userPassword, unlockUserLogin: mocks.userUnlock,
  getDepartmentsList: async () => ({ data: [{ id: 3, name: '生产部' }] }),
  getRolesList: async () => ({ data: [{ id: 5, name: '文员' }] })
} }))
vi.mock('@/api/technicalCommunication', () => ({ default: {
  getCommunications: mocks.communicationList, getCommunicationDetail: mocks.communicationDetail,
  getUserInteraction: mocks.interaction, markAsRead: async () => ({}), getRecipients: mocks.recipients,
  deleteCommunication: mocks.communicationDelete, toggleLike: mocks.like,
  toggleFavorite: mocks.favorite, addComment: mocks.comment
} }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [], fetchDictionary: async () => {} }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => mocks.allowed }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: mocks.error, warning: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm, prompt: mocks.prompt } }))
vi.mock('element-plus/es/components/loading/index', () => ({ ElLoading: { service: () => ({ close() {} }) } }))

const TableStub = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', {}, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.name || row.title)))
})
const SlotStub = { template: '<div><slot/></div>' }
const ButtonStub = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
const FormStub = defineComponent({
  setup: (_, { expose, slots }) => {
    expose({ resetFields() {}, clearValidate() {}, validate: async callback => callback ? callback(true) : true })
    return () => h('form', {}, slots.default?.())
  }
})
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const ids = kind => kind === 'menu' ? [11, 12] : [1, 2]
const record = (id, kind) => ({
  id, name: `记录${id}`, realName: `姓名${id}`, username: `user${id}`, code: `DOC-${id}`,
  title: `通讯${id}`, description: `完整说明${id}`, content: `<p>完整正文${id}</p>`,
  groupCode: 'custom_group', tagType: 'info', isSystem: 0, status: kind === 'communication' ? 'published' : 0,
  parentId: 0, type: 1, sort: id, category: 'update', visibility: 'public', comments: [],
  likeCount: 0, favoriteCount: 0, loginLocked: true, roles: [{ id: 5 }],
  email: `user${id}@example.com`, departmentId: 3, signatureCode: 'A'
})
const pages = [
  { kind: 'dictionary', Page: BusinessTypes, file: 'BusinessTypes', title: '查看字典项', form: 'form', view: 'handleView', visible: 'dialogVisible' },
  { kind: 'role', Page: Permissions, file: 'Permissions', title: '查看角色', form: 'roleForm', view: 'handleViewRole', visible: 'roleDialogVisible' },
  { kind: 'menu', Page: Permissions, file: 'Permissions', title: '查看菜单', form: 'menuForm', view: 'handleViewMenu', visible: 'menuDialogVisible' },
  { kind: 'user', Page: Users, file: 'Users', title: '查看用户', form: 'userForm', view: 'handleView', visible: 'dialogVisible' },
  { kind: 'communication', Page: TechnicalCommunication, file: 'TechnicalCommunication', title: '查看即时通讯', form: 'form', data: 'viewData', view: 'handleView', visible: 'dialogVisible' }
]
let wrapper
let rows
const clone = value => JSON.parse(JSON.stringify(value))
beforeEach(() => {
  mocks.allowed = true
  rows = Object.fromEntries(['dictionary', 'role', 'menu', 'user', 'communication'].map(kind => [kind, ids(kind).map(id => record(id, kind))]))
  mocks.dictionaryList.mockImplementation(async () => ({ data: clone(rows.dictionary) }))
  mocks.roleList.mockImplementation(async () => ({ data: { list: clone(rows.role), total: 2 } }))
  mocks.menuList.mockImplementation(async () => ({ data: clone(rows.menu) }))
  mocks.userList.mockImplementation(async () => ({ data: { list: clone(rows.user), total: 2 } }))
  mocks.communicationList.mockImplementation(async () => ({ data: { list: clone(rows.communication).map(item => {
    delete item.content
    delete item.attachments
    return item
  }), total: 2 } }))
  mocks.userDetail.mockImplementation(async id => ({ data: clone(rows.user.find(row => row.id === id)) }))
  mocks.communicationDetail.mockImplementation(async id => ({ data: clone(rows.communication.find(row => row.id === id)) }))
  for (const kind of ['dictionary', 'role', 'menu', 'user']) {
    mocks[`${kind}Status`].mockImplementation(async (id, data) => Object.assign(rows[kind].find(row => row.id === id), data))
  }
  mocks.interaction.mockResolvedValue({ data: { liked: false, favorited: false } })
  mocks.recipients.mockResolvedValue({ data: { recipients: [], departments: [] } })
  mocks.rolePermissions.mockResolvedValue({ data: [11] })
  mocks.confirm.mockResolvedValue(true)
  mocks.prompt.mockResolvedValue({ value: 'new-password' })
  for (const action of ['dictionaryDelete', 'menuDelete', 'communicationDelete', 'userPassword', 'userUnlock', 'like', 'favorite', 'comment']) mocks[action].mockResolvedValue({})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
const mountPage = async page => {
  const source = readFileSync(resolve(process.cwd(), `src/views/system/${page.file}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(page.Page, { global: {
    config: { warnHandler: () => {} }, components: { AppDialog, BusinessTable },
    directives: { loading() {}, permission: { mounted(element) { if (!mocks.allowed) element.style.display = 'none' } } },
    stubs: {
      ...stubs, teleport: true, AppDialog: false, BusinessTable: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElButton: ButtonStub, ElTable: TableStub, ElCard: SlotStub, ElDescriptions: SlotStub,
      ElDescriptionsItem: SlotStub, ElIcon: true, ElTag: SlotStub,
      ElForm: FormStub, ElFormItem: SlotStub,
      ElPopconfirm: { emits: ['confirm'], template: '<div data-popconfirm @click="$emit(\'confirm\')"><slot name="reference"/></div>' }
    }
  } })
  await flushPromises()
  if (page.kind === 'menu') {
    wrapper.vm.activeTab = 'menus'
    await nextTick()
  }
}
const detail = page => wrapper.get(`[data-dialog="${page.title}"]`)
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const open = async page => {
  await mountPage(page)
  await wrapper.get(`.business-journal [data-row-id="${ids(page.kind)[0]}"]`).trigger('dblclick')
  await flushPromises()
}

describe.each(pages)('$file / $kind detail actions', page => {
  test('uses one navigation set and edits the record reached by next', async () => {
    await open(page)
    expect(detail(page).findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(detail(page), '上一条').element.disabled).toBe(true)
    expect(button(detail(page), '下一条').element.disabled).toBe(false)
    expect(button(detail(page), '编辑')).toBeDefined()
    await button(detail(page), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.data || page.form].id).toBe(ids(page.kind)[1])
    expect(button(detail(page), '下一条').element.disabled).toBe(true)
    expect(button(detail(page), '上一条').element.disabled).toBe(false)
    await button(detail(page), '编辑').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.form].id).toBe(ids(page.kind)[1])
    if (page.kind === 'communication') expect(wrapper.vm.form.content).toBe('<p>完整正文2</p>')
    expect(wrapper.find('.app-dialog__navigation').exists()).toBe(false)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  })

  test('detail operations preserve permission visibility', async () => {
    mocks.allowed = false
    await open(page)
    expect(button(detail(page), '编辑').element.style.display).toBe('none')
    expect(button(detail(page), '下一条').element.disabled).toBe(false)
  })
})

describe.each([pages[3], pages[4]])('$file asynchronous detail navigation', page => {
  test('failed overlapping initial requests cannot expose a previously closed record', async () => {
    await open(page)
    wrapper.vm[page.visible] = false
    const pending = deferred()
    mocks[`${page.kind}Detail`].mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = wrapper.vm[page.view](record(2, page.kind))
    await wrapper.vm[page.view](record(3, page.kind))
    expect(wrapper.vm[page.visible]).toBe(false)
    pending.resolve({ data: record(2, page.kind) })
    await older
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.vm[page.data || page.form].id).toBe(1)
    await wrapper.vm[page.view](record(2, page.kind))
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(wrapper.vm[page.data || page.form].id).toBe(2)
  })

  test('disables navigation and removes operations while loading, then recovers from a failed next', async () => {
    await open(page)
    const pending = deferred()
    mocks[`${page.kind}Detail`].mockReturnValueOnce(pending.promise)
    await button(detail(page), '下一条').trigger('click')
    expect(button(detail(page), '上一条').element.disabled).toBe(true)
    expect(button(detail(page), '下一条').element.disabled).toBe(true)
    expect(button(detail(page), '编辑')).toBeUndefined()
    button(detail(page), '下一条').element.click()
    expect(mocks[`${page.kind}Detail`]).toHaveBeenCalledTimes(2)
    pending.reject(new Error('读取失败'))
    await flushPromises()
    expect(wrapper.vm[page.data || page.form].id).toBe(1)
    expect(button(detail(page), '编辑')).toBeDefined()
    await button(detail(page), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.data || page.form].id).toBe(2)
  })

  test('ignores stale responses and does not reopen after closing a pending request', async () => {
    await mountPage(page)
    const pending = deferred()
    mocks[`${page.kind}Detail`].mockReturnValueOnce(pending.promise)
    const oldRequest = wrapper.vm[page.view](record(1, page.kind))
    await wrapper.vm[page.view](record(2, page.kind))
    pending.reject(new Error('旧请求失败'))
    await oldRequest
    expect(wrapper.vm[page.data || page.form].id).toBe(2)
    expect(mocks.error).not.toHaveBeenCalled()
    const closing = deferred()
    mocks[`${page.kind}Detail`].mockReturnValueOnce(closing.promise)
    const request = wrapper.vm[page.view](record(1, page.kind))
    await nextTick()
    await button(detail(page), '关闭').trigger('click')
    closing.resolve({ data: record(1, page.kind) })
    await request
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.vm[page.data || page.form].id).toBe(2)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  })
})

describe('system detail state changes', () => {
  test('read-only communication details retain tags and clear them when navigating to an untagged record', async () => {
    mocks.allowed = false
    rows.communication[0].tags = ['工艺变更', '生产交接']
    rows.communication[1].tags = []
    const page = pages[4]
    await open(page)
    expect(button(detail(page), '编辑').element.style.display).toBe('none')
    expect(detail(page).get('[aria-label="通讯标签"]').text()).toContain('工艺变更')
    expect(detail(page).get('[aria-label="通讯标签"]').text()).toContain('生产交接')
    await button(detail(page), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.viewData.id).toBe(2)
    expect(detail(page).find('[aria-label="通讯标签"]').exists()).toBe(false)
  })

  test('a failed new permission session cannot reveal the previous role assignments', async () => {
    await mountPage(pages[1])
    await wrapper.vm.handleRolePermission(record(1, 'role'))
    wrapper.vm.permissionDialogVisible = false
    const pending = deferred()
    mocks.rolePermissions.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = wrapper.vm.handleRolePermission(record(2, 'role'))
    expect(wrapper.vm.currentRole).toBeNull()
    expect(wrapper.vm.selectedMenuIds).toEqual([])
    await wrapper.vm.handleRolePermission(record(3, 'role'))
    expect(wrapper.vm.permissionDialogVisible).toBe(false)
    pending.resolve({ data: [12] })
    await older
    expect(wrapper.vm.permissionDialogVisible).toBe(false)
    expect(wrapper.vm.currentRole).toBeNull()
    expect(wrapper.vm.selectedMenuIds).toEqual([])
    await wrapper.vm.handleRolePermission(record(2, 'role'))
    expect(wrapper.vm.permissionDialogVisible).toBe(true)
    expect(wrapper.vm.currentRole.id).toBe(2)
  })

  test('user status uses one confirmation and cancellation keeps the account unchanged', async () => {
    await open(pages[3])
    const action = button(detail(pages[3]), '启用')
    expect(action.element.closest('[data-popconfirm]')).toBeNull()
    mocks.confirm.mockRejectedValueOnce('cancel')
    await action.trigger('click')
    await flushPromises()
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.userStatus).not.toHaveBeenCalled()
    expect(wrapper.vm.userForm.status).toBe(0)
    expect(wrapper.vm.statusLoading).toBe(false)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('user status locks before confirmation and sends one request for the chosen user', async () => {
    await open(pages[3])
    const confirmation = deferred(), saving = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    mocks.userStatus.mockReturnValueOnce(saving.promise)
    const first = wrapper.vm.handleToggleStatus(wrapper.vm.detailRecord)
    await wrapper.vm.handleToggleStatus(wrapper.vm.detailRecord)
    expect(wrapper.vm.statusLoading).toBe(true)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.userStatus).not.toHaveBeenCalled()
    confirmation.resolve('confirm')
    await flushPromises()
    expect(mocks.userStatus).toHaveBeenCalledExactlyOnceWith(1, { status: 1 })
    expect(button(detail(pages[3]), '下一条').attributes('disabled')).toBeDefined()
    await button(detail(pages[3]), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.userForm.id).toBe(1)
    saving.resolve({})
    await first
    expect(wrapper.vm.userForm.id).toBe(1)
    expect(wrapper.vm.userForm.status).toBe(1)
    expect(wrapper.vm.statusLoading).toBe(false)
    await button(detail(pages[3]), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.userForm.id).toBe(2)
    expect(wrapper.vm.userForm.status).toBe(0)
    expect(wrapper.vm.userList.find(user => user.id === 1).status).toBe(1)
  })

  test('a failed user status request preserves status and releases the operation lock', async () => {
    await open(pages[3])
    mocks.userStatus.mockRejectedValueOnce(new Error('状态更新失败'))
    await wrapper.vm.handleToggleStatus(wrapper.vm.detailRecord)
    expect(mocks.confirm).toHaveBeenCalledTimes(1)
    expect(mocks.userStatus).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.userForm.status).toBe(0)
    expect(wrapper.vm.statusLoading).toBe(false)
    expect(mocks.error).toHaveBeenCalledTimes(1)
  })

  test.each([pages[0], pages[1], pages[2], pages[3]])('$kind status action refreshes detail fields and allowed actions', async page => {
    await open(page)
    const label = page.kind === 'menu' ? '显示' : '启用'
    await button(detail(page), label).trigger('click')
    await flushPromises()
    expect(mocks[`${page.kind}Status`]).toHaveBeenCalledWith(ids(page.kind)[0], { status: 1 })
    expect(wrapper.vm[page.form].status).toBe(1)
    expect(button(detail(page), '编辑')).toBeUndefined()
  })

  test.each([pages[0], pages[2], pages[4]])('$kind deletes the next record and closes its detail', async page => {
    await open(page)
    await button(detail(page), '下一条').trigger('click')
    await flushPromises()
    await button(detail(page), '删除').trigger('click')
    await flushPromises()
    expect(mocks[`${page.kind}Delete`]).toHaveBeenCalledExactlyOnceWith(ids(page.kind)[1])
    expect(wrapper.vm[page.visible]).toBe(false)
  })

  test('role permission assignment closes its detail and preserves the chosen role', async () => {
    const page = pages[1]
    await open(page)
    await button(detail(page), '下一条').trigger('click')
    await button(detail(page), '分配权限').trigger('click')
    await flushPromises()
    expect(wrapper.vm.roleDialogVisible).toBe(false)
    expect(wrapper.vm.permissionDialogVisible).toBe(true)
    expect(wrapper.vm.currentRole.id).toBe(2)
    expect(mocks.rolePermissions).toHaveBeenCalledExactlyOnceWith(2)
    expect(wrapper.find('.app-dialog__navigation').exists()).toBe(false)
  })

  test('permission assignment can be cancelled before opening and ignores its late role response', async () => {
    await mountPage(pages[1])
    const pending = deferred()
    mocks.rolePermissions.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleRolePermission(record(1, 'role'))
    await nextTick()
    expect(wrapper.find('[data-dialog="分配权限"]').exists()).toBe(false)
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    await wrapper.vm.handleRolePermission(record(2, 'role'))
    pending.resolve({ data: [11] })
    await request
    expect(wrapper.vm.currentRole.id).toBe(2)
    expect(wrapper.vm.treeRenderFlag).toBe(true)
    expect(wrapper.vm.permissionLoading).toBe(false)
  })

  test('user password and unlock actions operate on the displayed next user', async () => {
    const page = pages[3]
    await open(page)
    await button(detail(page), '下一条').trigger('click')
    await flushPromises()
    await button(detail(page), '重置密码').trigger('click')
    await flushPromises()
    expect(mocks.userPassword).toHaveBeenCalledExactlyOnceWith(2, { password: 'new-password' })
    await button(detail(page), '解除锁定').trigger('click')
    await flushPromises()
    expect(mocks.userUnlock).toHaveBeenCalledExactlyOnceWith(2)
    expect(button(detail(page), '解除锁定')).toBeUndefined()
  })

  test('communication interactions from a prior record cannot change the current record', async () => {
    const page = pages[4]
    await open(page)
    const pending = deferred()
    mocks.like.mockReturnValueOnce(pending.promise)
    const action = wrapper.vm.handleToggleLike()
    await wrapper.vm.handleView(record(2, 'communication'))
    pending.resolve({})
    await action
    expect(mocks.like).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.vm.viewData.id).toBe(2)
    expect(wrapper.vm.viewData.likeCount).toBe(0)
    expect(wrapper.vm.userLiked).toBe(false)
    const comment = deferred()
    mocks.comment.mockReturnValueOnce(comment.promise)
    wrapper.vm.commentContent = '第二条评论'
    const sending = wrapper.vm.handleAddComment()
    await wrapper.vm.handleView(record(1, 'communication'))
    comment.resolve({})
    await sending
    expect(mocks.comment).toHaveBeenCalledExactlyOnceWith(2, { content: '第二条评论' })
    expect(wrapper.vm.viewData.id).toBe(1)
    expect(wrapper.vm.comments).toEqual([])
    expect(mocks.communicationDetail.mock.calls).toEqual([[1], [2], [1]])
  })

  test('editing a communication from its summary list fetches full content and current recipients', async () => {
    const page = pages[4]
    rows.communication[0].visibility = 'private'
    mocks.recipients.mockResolvedValueOnce({ data: {
      recipients: [{ recipientType: 'cc', userId: 7 }], departments: [{ departmentId: 9 }]
    } })
    await mountPage(page)
    await wrapper.get('.business-journal [data-row-id="1"]').trigger('click')
    await button(wrapper.get('.business-table__actions'), '编辑').trigger('click')
    await flushPromises()
    expect(mocks.communicationDetail).toHaveBeenCalledExactlyOnceWith(1)
    expect(wrapper.vm.form).toMatchObject({ id: 1, content: '<p>完整正文1</p>', visibility: 'private' })
    expect(wrapper.vm.selectedRecipients).toEqual({ users: [7], departments: [9] })
    await wrapper.vm.handleEdit(rows.communication[1])
    await nextTick()
    expect(wrapper.vm.form.id).toBe(2)
    expect(wrapper.vm.selectedRecipients).toEqual({ users: [], departments: [] })
    expect(wrapper.find('.app-dialog__navigation').exists()).toBe(false)
  })
})
