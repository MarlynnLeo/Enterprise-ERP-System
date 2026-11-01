import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Workflow from '@/views/system/WorkflowManagement.vue'
import Rules from '@/views/system/NotificationRules.vue'
import Notifications from '@/views/system/Notifications.vue'
import Backup from '@/views/system/Backup.vue'
import Alerts from '@/views/system/BusinessAlerts.vue'
import Documents from '@/views/system/DocumentManagement.vue'
import BusinessTypes from '@/views/system/BusinessTypes.vue'
import Communication from '@/views/system/TechnicalCommunication.vue'
import Sales from '@/views/dataoverview/SalesDashboard.vue'
import Purchase from '@/views/dataoverview/PurchaseDashboard.vue'
import Inventory from '@/views/dataoverview/InventoryDashboard.vue'
import Users from '@/views/system/Users.vue'
import Departments from '@/views/system/Departments.vue'
import Permissions from '@/views/system/Permissions.vue'
import CodingRules from '@/views/system/CodingRules.vue'
import Attendance from '@/views/hr/Attendance.vue'

const state = vi.hoisted(() => {
  const methods = names => Object.fromEntries(names.split(' ').map(name => [name, vi.fn()]))
  return {
    allowed: true, confirm: vi.fn(), error: vi.fn(), warning: vi.fn(), validate: vi.fn(), upload: vi.fn(),
    workflow: methods('getTemplates getTemplateById createTemplate updateTemplate deleteTemplate'),
    rules: methods('getRules getSupportedEvents getRecipientOptions getResponsibilities previewRecipients updateResponsibility createRule updateRule deleteRule toggleActive sendTest'),
    notification: methods('getNotifications getUnreadCount markAsRead markAllAsRead deleteNotification'),
    system: methods('getRolesList getBackups createBackup verifyBackup downloadBackup getBusinessTypes getBusinessTypeGroups createBusinessType updateBusinessType deleteBusinessType getUsers getUser createUser getDepartments getDepartmentsList getDepartmentsTree getDepartmentTree createDepartment getRoles getMenusDirect getMenus createRole createMenu'),
    alerts: methods('getList update'), documents: methods('getList create delete download'), coding: methods('getList create update delete getSequences resetSequence'),
    communication: methods('getCommunications getCommunicationDetail getUserInteraction getRecipients markAsRead createCommunication updateCommunication deleteCommunication'),
    sales: methods('getSalesStatistics getSalesTrend getOrders'), purchase: methods('getDashboardStatistics getOrders'), inventory: methods('getDashboardSummary'),
    hr: methods('getAttendance getAttendanceRules updateAttendanceRules')
  }
})
vi.mock('@/api', () => ({ systemApi: state.system, salesApi: state.sales, purchaseApi: state.purchase, inventoryApi: state.inventory }))
vi.mock('@/api/system', () => ({ systemApi: state.system }))
vi.mock('@/api/workflow', () => ({ workflowApi: state.workflow }))
vi.mock('@/api/notificationRule', () => ({ notificationRuleApi: state.rules }))
vi.mock('@/api/notification', () => ({ notificationApi: state.notification, default: state.notification }))
vi.mock('@/api/enhanced', () => ({ alertApi: state.alerts, documentApi: state.documents, codingRuleApi: state.coding }))
vi.mock('@/api/common', () => ({ commonApi: { uploadFile: state.upload } }))
vi.mock('@/api/technicalCommunication', () => ({ default: state.communication }))
vi.mock('@/api/hr', () => ({ hrApi: state.hr }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => state.allowed }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [], fetchDictionary: async () => {} }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }), onBeforeRouteLeave: vi.fn(), onBeforeRouteUpdate: vi.fn() }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), info: vi.fn(), error: state.error, warning: state.warning } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: state.confirm } }))
vi.mock('@/utils/chartCore', () => ({ default: class { destroy() {} } }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const Slot = { inheritAttrs: false, template: '<div><slot/><slot name="actions"/><slot name="header"/><slot name="footer"/></div>' }
const Dialog = { inheritAttrs: false, props: ['modelValue', 'title', 'showClose', 'closeOnClickModal', 'closeOnPressEscape'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="record-actions"/><slot name="footer"/></section>' }
const Button = { inheritAttrs: false, props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
const Form = defineComponent({ inheritAttrs: false, setup(_, { expose, slots }) { expose({ validate: state.validate, clearValidate() {}, resetFields() {} }); return () => h('div', {}, slots.default?.()) } })
const Table = defineComponent({ props: ['data'], setup(props, { slots }) { return () => h('div', {}, [slots.default?.(), ...(props.data || []).map(row => h('div', { 'data-id': row.id }, slots.actions?.({ row })))]) } })
let wrapper
beforeEach(() => {
  state.allowed = true
  for (const group of ['workflow', 'rules', 'notification', 'system', 'alerts', 'documents', 'coding', 'communication', 'sales', 'purchase', 'inventory', 'hr']) {
    Object.values(state[group]).forEach(fn => fn.mockReset().mockResolvedValue({ data: { list: [], total: 0 } }))
  }
  state.confirm.mockReset().mockResolvedValue(true)
  state.validate.mockReset().mockResolvedValue(true)
  state.error.mockReset(); state.warning.mockReset(); state.upload.mockReset()
  state.system.getRolesList.mockResolvedValue({ data: [] })
  state.system.getBusinessTypes.mockResolvedValue({ data: [] })
  state.system.getBusinessTypeGroups.mockResolvedValue({ data: [] })
  for (const method of ['getDepartments', 'getDepartmentsList', 'getDepartmentsTree', 'getDepartmentTree', 'getMenusDirect', 'getMenus']) state.system[method].mockResolvedValue({ data: [] })
  state.system.getBackups.mockResolvedValue({ data: [] })
  state.rules.getSupportedEvents.mockResolvedValue({ data: [] })
  state.rules.getRecipientOptions.mockResolvedValue({ data: { permissions: [], roles: [], departments: [], users: [] } })
  state.rules.getResponsibilities.mockResolvedValue({ data: [{ code: 'finance', name: '财务', recipientType: 'role', recipientConfig: [3] }] })
  state.notification.getUnreadCount.mockResolvedValue({ data: { count: 1 } })
  state.coding.getSequences.mockResolvedValue({ data: [] })
  state.alerts.getList.mockResolvedValue({ data: [] })
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
})

describe('attendance rule batch save', () => {
  const stored = [{ id: 1, ruleName: '满勤奖', ruleValue: '{"amount":100}' }, { id: 2, ruleName: '迟到次数', ruleValue: '{"count":3}' }]
  test('submits one immutable batch and blocks a second click during saving', async () => {
    const vm = await open(Attendance, 'hr/Attendance')
    state.hr.getAttendanceRules.mockResolvedValueOnce({ data: stored })
    vm.rulesDialogVisible = true; await flushPromises()
    vm.editRuleField(vm.rulesList[0], 'amount', 0)
    const pending = deferred(); state.hr.updateAttendanceRules.mockReturnValueOnce(pending.promise)
    const request = vm.saveAllRules(); await vm.saveAllRules()
    vm.editRuleField(vm.rulesList[0], 'amount', 999)
    expect(state.hr.updateAttendanceRules).toHaveBeenCalledTimes(1)
    expect(state.hr.updateAttendanceRules.mock.calls[0][0]).toEqual([
      { id: 1, ruleValue: '{"amount":0}', description: undefined }, { id: 2, ruleValue: '{"count":3}', description: undefined }
    ])
    expect(vm.rulesList[0]._editValue.amount).toBe(0)
    pending.resolve({}); await request; expect(vm.rulesDialogVisible).toBe(false)
  })
  test('a rejected batch keeps edited values for retry and reports the server reason', async () => {
    const vm = await open(Attendance, 'hr/Attendance')
    state.hr.getAttendanceRules.mockResolvedValueOnce({ data: stored })
    vm.rulesDialogVisible = true; await flushPromises()
    vm.editRuleField(vm.rulesList[0], 'amount', 50)
    state.hr.updateAttendanceRules.mockRejectedValueOnce(new Error('规则保存失败'))
    await vm.saveAllRules()
    expect(vm.rulesDialogVisible).toBe(true); expect(vm.rulesList[0]._editValue.amount).toBe(50)
    expect(state.error).toHaveBeenCalled()
    await vm.saveAllRules(); expect(vm.rulesDialogVisible).toBe(false)
  })
  test('a closed editor or revoked permission cannot write', async () => {
    const vm = await open(Attendance, 'hr/Attendance')
    vm.rulesList = [{ id: 1, _editValue: { amount: 1 } }]
    await vm.saveAllRules(); expect(state.hr.updateAttendanceRules).not.toHaveBeenCalled()
    vm.rulesDialogVisible = true; state.allowed = false; await vm.saveAllRules()
    expect(state.hr.updateAttendanceRules).not.toHaveBeenCalled()
  })
})
afterEach(() => { wrapper?.unmount(); wrapper = undefined })
const open = async (component, file) => {
  const source = readFileSync(resolve(process.cwd(), 'src/views/' + file + '.vue'), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1].replace(/(^|-)(\w)/g, (_, _dash, letter) => letter.toUpperCase()), Slot]))
  wrapper = mount(component, { global: { config: { warnHandler() {} }, directives: { permission() {}, loading() {} }, stubs: {
    ...stubs, AppDialog: Dialog, BusinessTable: Table, ElForm: Form, ElButton: Button, ElTableColumn: true,
    ElPopconfirm: { emits: ['confirm'], template: '<span @click="$emit(\'confirm\')"><slot name="reference"/></span>' },
    ElAlert: { props: ['title'], template: '<div role="alert">{{ title }}<slot name="title"/><slot/></div>' },
    ElPagination: true, ElInput: true, ElSelect: true, ElSwitch: true, ElInputNumber: true, ElRadioGroup: true
  } } })
  await flushPromises()
  return wrapper.vm
}
const button = (text, scope = wrapper) => scope.findAll('button').find(item => item.text().trim() === text)
const rule = (id = undefined) => ({ id, name: '逾期通知', eventType: 'ar.overdue', recipientType: 'role', recipientConfig: [3], titleTemplate: '应收逾期', contentTemplate: '请核对', isActive: 1 })
const template = (id = 1) => ({ id, code: 'WF', name: '采购审批', businessType: 'purchase_order', nodes: [{ nodeName: '主管审批', nodeType: 'approval', approverType: 'role', approverIds: '["purchase_manager"]' }] })

describe('workflow template actions', () => {
  test('failed overlapping detail openings cannot expose the previous closed workflow', async () => {
    const vm = await open(Workflow, 'system/WorkflowManagement')
    state.workflow.getTemplateById.mockResolvedValueOnce({ data: template(1) })
    await vm.viewTemplate({ id: 1 })
    vm.detailVis = false
    const pending = deferred()
    state.workflow.getTemplateById.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = vm.viewTemplate({ id: 2 })
    await vm.viewTemplate({ id: 3 })
    expect(vm.detailVis).toBe(false)
    pending.resolve({ data: template(2) })
    await older
    expect(vm.detailVis).toBe(false)
    expect(vm.detail.id).toBe(1)
    state.workflow.getTemplateById.mockResolvedValueOnce({ data: template(2) })
    await vm.viewTemplate({ id: 2 })
    expect(vm.detailVis).toBe(true)
    expect(vm.detail.id).toBe(2)
  })

  test('does not open an incomplete editor when detail loading fails', async () => {
    const vm = await open(Workflow, 'system/WorkflowManagement')
    state.workflow.getTemplateById.mockRejectedValueOnce(new Error('offline'))
    await vm.openTemplateForm({ id: 1, name: '摘要' })
    expect(vm.formVis).toBe(false)
    expect(state.error).toHaveBeenCalled()
    expect(state.workflow.updateTemplate).not.toHaveBeenCalled()
    expect(Object.keys(vm.btLabel).sort()).toEqual(['contract', 'ecn', 'hr_leave', 'hr_overtime', 'purchase_order'])
  })
  test('preserves start/end, manager/self assignment and timeout configuration when editing', async () => {
    const vm = await open(Workflow, 'system/WorkflowManagement')
    const data = template()
    data.nodes = [
      { nodeName: '开始', nodeType: 'start' },
      { nodeName: '主管', nodeType: 'approval', approverType: 'manager', multiApproveType: 'all', timeoutHours: 24, timeoutAction: 'notify', allowSelfApproval: 1 },
      { nodeName: '结束', nodeType: 'end' }
    ]
    state.workflow.getTemplateById.mockResolvedValueOnce({ data })
    await vm.openTemplateForm({ id: 1 })
    await vm.saveTemplate()
    expect(state.workflow.updateTemplate).toHaveBeenCalledWith(1, expect.objectContaining({ nodes: expect.arrayContaining([
      expect.objectContaining({ nodeType: 'start' }),
      expect.objectContaining({ approverType: 'manager', timeoutHours: 24, allowSelfApproval: true }),
      expect.objectContaining({ nodeType: 'end' })
    ]) }))
  })
  test('saving locks the editor and sends one immutable request', async () => {
    const vm = await open(Workflow, 'system/WorkflowManagement')
    await vm.openTemplateForm()
    Object.assign(vm.form, template(undefined)); delete vm.form.id
    vm.form.nodes[0].approverRoleCodes = ['purchase_manager']
    const pending = deferred(); state.workflow.createTemplate.mockReturnValueOnce(pending.promise)
    await button('保存').trigger('click')
    expect(button('取消').element.disabled).toBe(true)
    await vm.saveTemplate(); await vm.openTemplateForm({ id: 2 })
    expect(state.workflow.createTemplate).toHaveBeenCalledTimes(1)
    expect(state.workflow.getTemplateById).not.toHaveBeenCalled()
    pending.resolve({}); await flushPromises()
    expect(vm.formVis).toBe(false)
  })
})

describe('notification rules recipient identity and mutations', () => {
  test('older previews cannot replace a newer recipient range, including type changes', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    vm.openForm(); Object.assign(vm.form, rule())
    const old = deferred(); state.rules.previewRecipients.mockReturnValueOnce(old.promise)
    const request = vm.previewRecipients()
    vm.form.recipientConfig = [4]
    state.rules.previewRecipients.mockResolvedValueOnce({ data: { count: 2 } })
    await vm.previewRecipients(); old.resolve({ data: { count: 90 } }); await request
    expect(vm.preview.count).toBe(2)
    const late = deferred(); state.rules.previewRecipients.mockReturnValueOnce(late.promise)
    const stale = vm.previewRecipients(); vm.onRecipientTypeChange()
    late.resolve({ data: { count: 90 } }); await stale
    expect(vm.preview).toBeNull()
  })
  test('recipient preview tolerates omitted optional warnings and recipient lists', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    vm.openForm(); Object.assign(vm.form, rule())
    state.rules.previewRecipients.mockResolvedValueOnce({ data: { count: 2, totalActiveUsers: 4 } })
    await vm.previewRecipients(); await nextTick()
    expect(vm.preview).toMatchObject({ count: 2, warnings: [], recipients: [] })
    expect(wrapper.get('[role="alert"]').text()).toContain('预计发送给 2 人')
    vm.openResponsibilityDialog()
    state.rules.previewRecipients.mockResolvedValueOnce({ data: { count: 3 } })
    await vm.previewResponsibility(); await nextTick()
    expect(vm.responsibilityPreview).toMatchObject({ count: 3, warnings: [], recipients: [] })
    expect(wrapper.text()).toContain('责任范围包含 3 名启用用户')
  })
  test('a double save creates once and cannot switch to another rule while saving', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    vm.openForm(); Object.assign(vm.form, rule())
    const pending = deferred(); state.rules.createRule.mockReturnValueOnce(pending.promise)
    await nextTick()
    await button('保存').trigger('click'); await vm.saveRule(); vm.openForm(rule(8))
    expect(state.rules.createRule).toHaveBeenCalledTimes(1)
    expect(vm.form.id).toBeUndefined()
    expect(button('取消').element.disabled).toBe(true)
    pending.resolve({}); await flushPromises()
  })
  test('responsibility selection stays bound to the saved code and prevents duplicate writes', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    vm.openResponsibilityDialog()
    const pending = deferred(); state.rules.updateResponsibility.mockReturnValueOnce(pending.promise)
    const request = vm.saveResponsibility(); await vm.saveResponsibility(); vm.selectResponsibility('other')
    expect(state.rules.updateResponsibility).toHaveBeenCalledTimes(1)
    expect(state.rules.updateResponsibility).toHaveBeenCalledWith('finance', expect.objectContaining({ recipientConfig: [3] }))
    pending.resolve({}); await request
  })
  test('test-send is locked before confirmation and cancellation remains quiet', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    const pending = deferred(); state.confirm.mockReturnValueOnce(pending.promise)
    const request = vm.sendTest(1); await vm.sendTest(1)
    expect(state.confirm).toHaveBeenCalledTimes(1)
    pending.reject('close'); await request
    expect(state.rules.sendTest).not.toHaveBeenCalled()
    expect(state.error).not.toHaveBeenCalled()
  })
  test('handlers reject mutation without permission', async () => {
    const vm = await open(Rules, 'system/NotificationRules')
    Object.assign(vm.form, rule()); state.allowed = false
    await vm.saveRule(); await vm.toggleActive(1, true); await vm.deleteRule(1); await vm.sendTest(1)
    expect(state.rules.createRule).not.toHaveBeenCalled(); expect(state.rules.toggleActive).not.toHaveBeenCalled()
    expect(state.rules.deleteRule).not.toHaveBeenCalled(); expect(state.confirm).not.toHaveBeenCalled()
  })
})

describe('backup validation and notification recovery', () => {
  test('backup creation is guarded before the first await', async () => {
    const vm = await open(Backup, 'system/Backup')
    const pending = deferred(); state.system.createBackup.mockReturnValueOnce(pending.promise)
    const request = vm.createBackup(); await vm.createBackup()
    expect(state.system.createBackup).toHaveBeenCalledTimes(1)
    pending.resolve({}); await request
  })
  test('backup validation uses the current camel case HTTP summary and discards stale files', async () => {
    const vm = await open(Backup, 'system/Backup')
    const pending = deferred(); state.system.verifyBackup.mockReturnValueOnce(pending.promise)
    const old = vm.verifyBackup({ filename: 'A.sql' })
    state.system.verifyBackup.mockResolvedValueOnce({ data: { valid: true, filename: 'B.sql', tableCount: 3, insertCount: 4, statementCount: 7 } })
    await vm.verifyBackup({ filename: 'B.sql' })
    pending.resolve({ data: { valid: false, filename: 'A.sql' } }); await old; await nextTick()
    expect(vm.lastVerification.filename).toBe('B.sql')
    expect(wrapper.text()).toContain('3')
  })
  test('failed mark-as-read leaves the notification open for retry', async () => {
    const vm = await open(Notifications, 'system/Notifications')
    vm.currentNotification = { id: 1, title: '通知', isRead: false }; vm.detailDialogVisible = true
    state.notification.markAsRead.mockRejectedValueOnce(new Error('offline'))
    await vm.handleMarkReadAndClose()
    expect(vm.detailDialogVisible).toBe(true); expect(vm.currentNotification.isRead).toBe(false)
    await vm.handleMarkReadAndClose()
    expect(vm.detailDialogVisible).toBe(false)
  })
  test('closing delete confirmation is quiet and does not issue deletion', async () => {
    const vm = await open(Notifications, 'system/Notifications')
    state.confirm.mockRejectedValueOnce('close'); await vm.handleDelete(1)
    expect(state.error).not.toHaveBeenCalled(); expect(state.notification.deleteNotification).not.toHaveBeenCalled()
  })
  test('a filtered page total cannot replace the all-notification statistic', async () => {
    const vm = await open(Notifications, 'system/Notifications')
    state.notification.getNotifications.mockResolvedValue({ data: { list: [], total: 50 } })
    await vm.loadStats()
    state.notification.getNotifications.mockResolvedValueOnce({ data: { list: [{ id: 1 }], total: 2 } })
    vm.activeTab = 'unread'; await vm.loadNotifications()
    expect(vm.total).toBe(2); expect(vm.allCount).toBe(50)
  })
  test('late unread statistics cannot overwrite a newer refresh', async () => {
    const vm = await open(Notifications, 'system/Notifications')
    const old = deferred(); state.notification.getUnreadCount.mockReturnValueOnce(old.promise)
    const request = vm.loadStats()
    state.notification.getUnreadCount.mockResolvedValueOnce({ data: { count: 0 } })
    await vm.loadStats(); old.resolve({ data: { count: 99 } }); await request
    expect(vm.unreadCount).toBe(0)
  })
})

describe('coding sequence retention and request identity', () => {
  test('three way matching preset supplies a daily APM rule without issuing a number', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    vm.openForm()
    vm.form.businessType = 'ap_match'
    vm.handlePresetSelect('ap_match')
    expect(vm.form).toMatchObject({ businessType: 'ap_match', name: '采购三单匹配', prefix: 'APM', dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, resetCycle: 'daily' })
    expect(vm.livePreview).toMatch(/^APM\d{6}001$/)
    expect(state.coding.create).not.toHaveBeenCalled()
    expect(state.coding.resetSequence).not.toHaveBeenCalled()
  })
  test('issued sequences cannot be reset from the UI or handler', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    state.coding.getSequences.mockResolvedValueOnce({ data: [{ id: 1, currentValue: 8 }] })
    await vm.openSequences({ businessType: 'purchase_order' }); await vm.handleResetSeq(); await nextTick()
    expect(button('重置全部序列').element.disabled).toBe(true)
    expect(state.coding.resetSequence).not.toHaveBeenCalled()
    expect(state.warning).toHaveBeenCalled()
  })
  test('switching sequence types discards a late previous response', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    const old = deferred(); state.coding.getSequences.mockReturnValueOnce(old.promise)
    const request = vm.openSequences({ businessType: 'purchase_order' })
    state.coding.getSequences.mockResolvedValueOnce({ data: [{ id: 2, currentValue: 7 }] })
    await vm.openSequences({ businessType: 'sales_order' })
    old.resolve({ data: [{ id: 1, currentValue: 99 }] }); await request
    expect(vm.seqType).toBe('sales_order'); expect(vm.sequences[0].id).toBe(2)
  })
  test('failed sequence reads offer a retry and cannot be mistaken for unused sequences', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    state.coding.getSequences.mockRejectedValueOnce(new Error('offline'))
    await vm.openSequences({ businessType: 'purchase_order' }); await vm.handleResetSeq(); await nextTick()
    expect(vm.seqError).toBeTruthy(); expect(state.coding.resetSequence).not.toHaveBeenCalled()
    await vm.openSequences({ businessType: 'purchase_order' }); expect(vm.seqError).toBe('')
  })
  test('delete is locked before confirmation and closing confirmation stays quiet', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    const pending = deferred(); state.confirm.mockReturnValueOnce(pending.promise)
    const request = vm.handleDelete({ id: 1 }); await vm.handleDelete({ id: 1 })
    expect(state.confirm).toHaveBeenCalledTimes(1)
    pending.reject('close'); await request
    expect(state.coding.delete).not.toHaveBeenCalled(); expect(state.error).not.toHaveBeenCalled()
  })
  test('late lists cannot replace newer rules and handlers recheck permission', async () => {
    const vm = await open(CodingRules, 'system/CodingRules')
    const old = deferred(); state.coding.getList.mockReturnValueOnce(old.promise)
    const request = vm.fetchList()
    state.coding.getList.mockResolvedValueOnce({ data: { list: [{ id: 2 }], total: 1 } }); await vm.fetchList()
    old.resolve({ data: { list: [{ id: 1 }], total: 1 } }); await request
    expect(vm.tableData[0].id).toBe(2)
    state.allowed = false; vm.openForm(); await vm.handleDelete({ id: 2 }); await vm.openSequences({ businessType: 'x' })
    expect(vm.formVis).toBe(false); expect(state.confirm).not.toHaveBeenCalled(); expect(state.coding.getSequences).not.toHaveBeenCalled()
  })
})

describe('alert and document settings', () => {
  test('a failed switch preserves the original state and sends only the changed field', async () => {
    const vm = await open(Alerts, 'system/BusinessAlerts')
    const row = { id: 1, name: '库存告警', isActive: 1, checkIntervalMinutes: 30 }
    state.alerts.update.mockRejectedValueOnce(new Error('offline'))
    await vm.toggleActive(row, 0)
    expect(row.isActive).toBe(1)
    expect(state.alerts.update).toHaveBeenCalledWith(1, { isActive: 0 })
  })
  test.each([0, 0.5, NaN])('rejects invalid interval %s before saving', async interval => {
    const vm = await open(Alerts, 'system/BusinessAlerts')
    vm.openEdit({ id: 1, name: '告警', checkIntervalMinutes: interval }); await vm.saveEdit()
    expect(state.alerts.update).not.toHaveBeenCalled(); expect(state.warning).toHaveBeenCalled()
  })
  test('document upload freezes file metadata, blocks form switching and reuses a successful upload on retry', async () => {
    const vm = await open(Documents, 'system/DocumentManagement')
    vm.openForm(); vm.form.name = '图纸A'
    const file = new File(['A'], 'A.pdf', { type: 'application/pdf' })
    vm.onFileChange({ name: 'A.pdf', size: 1, raw: file })
    const pending = deferred(); state.upload.mockReturnValueOnce(pending.promise)
    state.documents.create.mockRejectedValueOnce(new Error('metadata failed'))
    const request = vm.handleSave(); await vm.handleSave(); vm.openForm()
    pending.resolve({ data: { url: '/uploads/A.pdf' } }); await request
    expect(state.documents.create).toHaveBeenCalledWith(expect.objectContaining({ name: '图纸A', file_name: 'A.pdf', file_size: 1, file_type: 'application/pdf', file_url: '/uploads/A.pdf' }))
    expect(vm.formVis).toBe(true)
    await vm.handleSave()
    expect(state.upload).toHaveBeenCalledTimes(1); expect(vm.formVis).toBe(false)
  })
})

describe.each([
  ['dictionary', BusinessTypes, 'system/BusinessTypes', 'handleCreate', 'handleSubmit', () => state.system.createBusinessType],
  ['communication', Communication, 'system/TechnicalCommunication', 'handleCreate', 'handleSubmit', () => state.communication.createCommunication]
])('%s validation lock', (_kind, component, file, create, submit, api) => {
  test('locks before async validation so double clicks cannot create twice', async () => {
    const vm = await open(component, file)
    vm[create]()
    if (file.includes('Technical')) { vm.form.visibility = 'private'; vm.selectedRecipients = { users: [7], departments: [] } }
    await nextTick()
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const request = vm[submit](); await vm[submit](); vm[create]()
    expect(state.validate).toHaveBeenCalledTimes(1); expect(vm.submitting).toBe(true)
    validation.resolve(true); await request
    expect(api()).toHaveBeenCalledTimes(1)
  })
})

describe('overview business facts and request identity', () => {
  test('inventory refresh exposes failures and keeps the last successful snapshot', async () => {
    state.inventory.getDashboardSummary.mockResolvedValueOnce({ data: { marker: 'real' } })
    const vm = await open(Inventory, 'dataoverview/InventoryDashboard')
    const timestamp = vm.lastUpdated
    state.inventory.getDashboardSummary.mockRejectedValueOnce(new Error('offline'))
    await vm.loadData(); await nextTick()
    expect(vm.dashboardData.marker).toBe('real'); expect(vm.lastUpdated).toBe(timestamp)
    expect(wrapper.get('[role="alert"]').text()).toContain('库存概览加载失败')
    await button('刷新').trigger('click'); await flushPromises()
    expect(vm.loadError).toBe('')
  })
  test('fulfilled orders do not invent payment status or a missing date', async () => {
    state.sales.getOrders.mockResolvedValueOnce({ data: { list: [{ id: 1, status: 'completed' }, { id: 2, status: 'delivered', paymentStatus: 'partial' }], total: 2 } })
    const vm = await open(Sales, 'dataoverview/SalesDashboard')
    expect(vm.recentOrders[0]).toMatchObject({ paymentStatus: null, orderDate: null })
    expect(vm.getPaymentStatusText(vm.recentOrders[0].paymentStatus)).toBe('-')
    expect(vm.recentOrders[1].paymentStatus).toBe('partial')
  })
  test('partial sales failure is visible, keeps the previous timestamp and offers refresh', async () => {
    const vm = await open(Sales, 'dataoverview/SalesDashboard')
    const previous = vm.lastUpdated
    state.sales.getSalesStatistics.mockRejectedValueOnce(new Error('offline'))
    await button('刷新').trigger('click'); await flushPromises()
    expect(vm.lastUpdated).toBe(previous); expect(wrapper.get('[role="alert"]').text()).toContain('销售统计加载失败')
    await button('刷新').trigger('click'); await flushPromises()
    expect(vm.loadError).toBe('')
  })
  test('late purchase statistics cannot overwrite the selected time range', async () => {
    const vm = await open(Purchase, 'dataoverview/PurchaseDashboard')
    const old = deferred(); state.purchase.getDashboardStatistics.mockReturnValueOnce(old.promise)
    const request = vm.loadData()
    state.purchase.getDashboardStatistics.mockResolvedValueOnce({ data: { marker: 'new', trendData: [], categoryDistribution: [] } })
    vm.timeRange = '12'; await nextTick(); await flushPromises()
    old.resolve({ data: { marker: 'old' } }); await request
    expect(vm.rawStats.marker).toBe('new')
  })
})

describe.each([
  ['users', Users, 'system/Users', 'showAddDialog', 'saveUser', 'saveLoading', 'userForm', 'createUser', 'handleEdit'],
  ['departments', Departments, 'system/Departments', 'showAddDialog', 'saveDepartment', 'saveLoading', 'departmentForm', 'createDepartment', 'handleEdit'],
  ['roles', Permissions, 'system/Permissions', 'showAddRoleDialog', 'saveRole', 'roleSaveLoading', 'roleForm', 'createRole', 'handleEditRole'],
  ['menus', Permissions, 'system/Permissions', 'showAddMenuDialog', 'saveMenu', 'menuSaveLoading', 'menuForm', 'createMenu', 'handleEditMenu']
])('%s editor identity', (_label, component, file, create, save, busy, form, method, edit) => {
  test('validation keeps the original form and rejects switching or duplicate save', async () => {
    const vm = await open(component, file)
    vm[create](); await nextTick()
    vm[form].name = '原始记录'
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const request = vm[save](); await vm[save](); vm[create](); await vm[edit]({ id: 22, name: '其他记录' })
    expect(vm[busy]).toBe(true); expect(vm[form].name).toBe('原始记录')
    validation.resolve(true); await request
    expect(state.system[method]).toHaveBeenCalledTimes(1)
    expect(state.system[method]).toHaveBeenCalledWith(expect.objectContaining({ name: '原始记录' }))
  })
})
