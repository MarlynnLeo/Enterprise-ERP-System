import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ECNManagement from '@/views/baseData/ECNManagement.vue'
import AnomalyReport from '@/views/production/AnomalyReport.vue'
import EquipmentMonitoring from '@/views/production/EquipmentMonitoring.vue'
import InspectionTemplates from '@/views/quality/InspectionTemplates.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  materials: vi.fn(),
  ecn: { getList: vi.fn(), getById: vi.fn(), updateStatus: vi.fn(), delete: vi.fn() },
  anomaly: { getList: vi.fn(), getStats: vi.fn(), getById: vi.fn(), assign: vi.fn(), resolve: vi.fn(), close: vi.fn() },
  equipment: { getEquipmentList: vi.fn(), getStatistics: vi.fn(), getEquipmentDetail: vi.fn(), getEquipmentHealth: vi.fn(), getEquipmentRealTimeData: vi.fn(), updateEquipmentStatus: vi.fn() },
  quality: { getTemplates: vi.fn(), getTemplate: vi.fn(), getOccupiedMaterials: vi.fn(), getAqlLevels: vi.fn(), getReusableItems: vi.fn(), updateTemplateStatus: vi.fn(), deleteInspectionTemplate: vi.fn(), copyTemplate: vi.fn() },
  confirm: vi.fn(), prompt: vi.fn(), error: vi.fn(), denied: new Set()
}))
vi.mock('@/api', () => ({ ecnApi: mocks.ecn, qualityApi: mocks.quality, baseDataApi: { getMaterials: mocks.materials }, bomApi: {} }))
vi.mock('@/api/productionAssist', () => ({ anomalyReportApi: mocks.anomaly }))
vi.mock('@/api/modules/business/equipmentMonitoring', () => ({ equipmentMonitoringAPI: mocks.equipment }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: {}, hasPermission: () => true }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadUserListOptions: async () => [], searchBomOptions: async () => [] }))
vi.mock('@/utils/searchConfig', () => ({ SEARCH_CONFIG: {}, mapMaterialData: value => value, searchMaterials: async () => [] }))
vi.mock('@/composables/useBusinessApproval', () => ({ useBusinessApproval: () => ({ approvalDialog: { visible: false, row: null }, openApprovalDialog: vi.fn(), handleApproval: vi.fn() }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error, success: vi.fn(), warning: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm, prompt: mocks.prompt } }))

const Slot = { template: '<div><slot name="header"/><slot/><slot name="footer"/></div>' }
const Button = { props: ['loading', 'disabled'], emits: ['click'], template: '<button :disabled="loading || disabled" @click="$emit(\'click\', $event)"><slot/></button>' }
const Table = defineComponent({
  props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, {}, event),
    onDblclick: event => emit('row-dblclick', row, {}, event)
  }, row.code || row.templateCode || row.equipmentName || row.title)))
})
const ecn = (id, status = id === 1 ? 'approved' : 'implementing') => ({ id, code: `ECN-${id}`, title: `变更${id}`, reason: `原因${id}`, status, items: [{ changeType: 'bom_modify', oldValue: '1', newValue: String(id) }] })
const anomaly = id => ({ id, code: `ANDON-${id}`, title: `异常${id}`, status: id === 1 ? 'open' : 'processing', description: `完整经过${id}`, category: 'quality', severity: 'high' })
const equipment = id => ({ id, equipmentName: `设备${id}`, equipmentCode: `EQUIP-${id}`, equipmentType: 'production', status: 'normal', currentData: [] })
const template = (id, status = id === 1 ? 'draft' : 'active') => ({ id, templateCode: `TPL-${id}`, templateName: `模板${id}`, inspectionType: 'incoming', status, isGeneral: true, version: '1', items: [{ itemName: `项目${id}`, standard: '完整', method: '目测' }] })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const pages = [
  { name: 'ECNManagement', path: 'baseData', component: ECNManagement, title: 'ECN详情 - ECN-1', visible: 'formVis', detail: 'formData', open: 'viewDetail', api: mocks.ecn.getById, record: ecn, action: '开始实施' },
  { name: 'AnomalyReport', path: 'production', component: AnomalyReport, title: '异常详情', visible: 'detailVis', detail: 'detail', open: 'viewDetail', api: mocks.anomaly.getById, record: anomaly, action: '指派' },
  { name: 'EquipmentMonitoring', path: 'production', component: EquipmentMonitoring, title: '设备详情', visible: 'detailDialogVisible', detail: 'selectedEquipment', open: 'viewDetail', api: mocks.equipment.getEquipmentDetail, record: equipment, action: '实时数据' },
  { name: 'InspectionTemplates', path: 'quality', component: InspectionTemplates, title: '检验模板详情', visible: 'viewDialogVisible', detail: 'currentTemplate', open: 'handleView', api: mocks.quality.getTemplate, record: template, action: '编辑' }
]
let wrapper
const mountPage = async page => {
  const sources = [`src/views/${page.path}/${page.name}.vue`, 'src/views/production/components/EquipmentDetail.vue']
    .map(path => readFileSync(resolve(process.cwd(), path), 'utf8')).join('\n')
  const stubs = Object.fromEntries([...sources.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
    match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
  ]))
  wrapper = mount(page.component, { global: {
    config: { warnHandler() {} }, components: { AppDialog, BusinessTable },
    stubs: {
      ...stubs, AppDialog: false, BusinessTable: false, EquipmentDetail: false,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      ElTable: Table, ElButton: Button, ElCard: Slot, ElRow: Slot, ElCol: Slot, ElDescriptions: Slot, ElDescriptionsItem: Slot,
      ElForm: Slot, ElFormItem: Slot, ElTag: Slot, ElDivider: Slot, ElTabs: Slot, ElTabPane: Slot,
      ElInput: { props: ['modelValue'], emits: ['update:modelValue'], template: '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)"/>' },
      ElPopconfirm: { emits: ['confirm'], template: '<div><slot name="reference"/><button @click="$emit(\'confirm\')">确认删除</button></div>' },
      EquipmentRealTimeData: { props: ['equipmentId'], template: '<div :data-realtime="equipmentId"/>' }
    },
    directives: { loading() {}, permission(element, binding) { if (mocks.denied.has(binding.value)) element.style.display = 'none' } }
  } })
  await flushPromises()
}
const dialog = () => wrapper.findAllComponents(AppDialog).find(item => item.props('mode') === 'view' && item.props('modelValue'))
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const openDetail = async page => {
  await wrapper.get('.business-table [data-row-id="1"]').trigger('dblclick')
  await flushPromises()
  expect(dialog().props('title')).toBe(page.title)
}
beforeEach(() => {
  mocks.materials.mockReset().mockResolvedValue({ data: { list: [], total: 0 } })
  for (const group of [mocks.ecn, mocks.anomaly, mocks.equipment, mocks.quality]) Object.values(group).forEach(mock => mock.mockReset().mockResolvedValue({ data: null }))
  mocks.denied.clear()
  mocks.error.mockClear()
  mocks.confirm.mockReset().mockResolvedValue('confirm')
  mocks.prompt.mockReset().mockResolvedValue({ value: '7' })
  mocks.ecn.getList.mockResolvedValue({ data: { list: [ecn(1), ecn(2)], total: 2 } })
  mocks.ecn.getById.mockImplementation(async id => ({ data: ecn(id) }))
  mocks.anomaly.getList.mockResolvedValue({ data: { list: [anomaly(1), anomaly(2)], total: 2 } })
  mocks.anomaly.getStats.mockResolvedValue({ data: {} })
  mocks.anomaly.getById.mockImplementation(async id => ({ data: anomaly(id) }))
  mocks.equipment.getEquipmentList.mockResolvedValue({ data: { list: [equipment(1), equipment(2)], total: 2 } })
  mocks.equipment.getStatistics.mockResolvedValue({ data: {} })
  mocks.equipment.getEquipmentDetail.mockImplementation(async id => ({ data: equipment(id) }))
  mocks.equipment.getEquipmentHealth.mockResolvedValue({ data: {} })
  mocks.quality.getTemplates.mockResolvedValue({ data: { list: [template(1), template(2)], total: 2 } })
  mocks.quality.getTemplate.mockImplementation(async id => ({ data: template(id) }))
  mocks.quality.getOccupiedMaterials.mockResolvedValue({ data: {} })
  mocks.quality.getAqlLevels.mockResolvedValue({ data: [] })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe.each(pages)('$name detail controls', page => {
  test('renders one navigation group and original record actions, and follows the current row', async () => {
    await mountPage(page)
    await openDetail(page)
    expect(dialog().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(button(dialog().get('.app-dialog__record-actions'), page.action)).toBeDefined()
    await button(dialog(), '下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[page.detail].id).toBe(2)
    expect(page.api.mock.calls).toEqual([[1], [2]])
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(wrapper.find('.journal-selection').text()).toContain('2')
    wrapper.vm.loading = true
    await nextTick()
    expect(button(dialog(), '上一条').element.disabled).toBe(true)
    expect(dialog().find('.app-dialog__record-actions').exists()).toBe(false)
  })
})

describe.each(pages.filter(page => page.name !== 'EquipmentMonitoring'))('$name detail request lifecycle', page => {
  test('ignores a pending response or error after closing and reopening another record', async () => {
    await mountPage(page)
    await openDetail(page)
    const pending = deferred()
    page.api.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm[page.open](page.record(2))
    await nextTick()
    expect(button(dialog(), '下一条').element.disabled).toBe(true)
    expect(dialog().find('.app-dialog__record-actions').exists()).toBe(false)
    wrapper.vm[page.visible] = false
    await wrapper.vm[page.open](page.record(1))
    pending.reject(new Error('旧请求失败'))
    await request
    expect(wrapper.vm[page.detail].id).toBe(1)
    expect(mocks.error).not.toHaveBeenCalled()
  })
})

test('ECN current state action changes the selected record and closes its old detail', async () => {
  await mountPage(pages[0])
  await openDetail(pages[0])
  await button(dialog(), '下一条').trigger('click')
  await flushPromises()
  await button(dialog().get('.app-dialog__record-actions'), '标记完成').trigger('click')
  await flushPromises()
  expect(mocks.ecn.updateStatus).toHaveBeenCalledExactlyOnceWith(2, 'completed')
  expect(wrapper.vm.formVis).toBe(false)
  // The detail endpoint decides editability; draft forms retain their existing save flow.
  mocks.ecn.getById.mockResolvedValueOnce({ data: ecn(3, 'draft') })
  await wrapper.vm.viewDetail(ecn(3, 'draft'))
  await flushPromises()
  const formDialog = wrapper.findAllComponents(AppDialog).find(item => item.props('modelValue'))
  expect(formDialog.props('mode')).toBe('form')
  expect(formDialog.find('.app-dialog__navigation').exists()).toBe(false)
  expect(button(formDialog, '保存修改')).toBeDefined()
})

test('assigning an anomaly locks navigation through the prompt and closes the stale record after success', async () => {
  await mountPage(pages[1])
  await openDetail(pages[1])
  const prompt = deferred()
  mocks.prompt.mockReturnValueOnce(prompt.promise)
  await button(dialog().get('.app-dialog__record-actions'), '指派').trigger('click')
  await nextTick()
  expect(button(dialog(), '下一条').element.disabled).toBe(true)
  expect(dialog().find('.app-dialog__record-actions').exists()).toBe(false)
  prompt.resolve({ value: '9' })
  await flushPromises()
  expect(mocks.anomaly.assign).toHaveBeenCalledExactlyOnceWith(1, { assigned_to: 9 })
  expect(wrapper.vm.detailVis).toBe(false)
})

test('failed concurrent initial anomaly loads cannot show a previously closed anomaly', async () => {
  await mountPage(pages[1])
  await openDetail(pages[1])
  wrapper.vm.detailVis = false
  const pending = deferred()
  mocks.anomaly.getById.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
  const old = wrapper.vm.viewDetail(anomaly(2))
  await wrapper.vm.viewDetail(anomaly(3))
  expect(wrapper.vm.detailVis).toBe(false)
  pending.resolve({ data: anomaly(2) }); await old
  expect(wrapper.vm.detailVis).toBe(false)
  expect(wrapper.vm.detail.id).toBe(1)
})

test('anomaly resolution keeps form inputs outside record navigation and submits the current ID', async () => {
  await mountPage(pages[1])
  await openDetail(pages[1])
  await button(dialog(), '下一条').trigger('click')
  await flushPromises()
  await button(dialog().get('.app-dialog__record-actions'), '解决').trigger('click')
  await flushPromises()
  const formDialog = wrapper.findAllComponents(AppDialog).find(item => item.props('modelValue'))
  expect(formDialog.props('mode')).toBe('form')
  expect(formDialog.find('.app-dialog__navigation').exists()).toBe(false)
  await formDialog.get('input').setValue('设备校准后恢复')
  await button(formDialog, '确认解决').trigger('click')
  await flushPromises()
  expect(mocks.anomaly.resolve).toHaveBeenCalledExactlyOnceWith(2, { resolution: '设备校准后恢复' })
  expect(wrapper.vm.detailVis).toBe(false)
})

test('equipment prepares its independent child before opening and late old data cannot replace the new device', async () => {
  await mountPage(pages[2])
  const pending = deferred()
  mocks.equipment.getEquipmentDetail.mockReturnValueOnce(pending.promise)
  await openDetail(pages[2])
  expect(dialog().find('[data-dialog="设备详情"]').exists()).toBe(false)
  await wrapper.get('.business-table [data-row-id="2"]').trigger('dblclick')
  await flushPromises()
  expect(dialog().text()).toContain('EQUIP-2')
  pending.resolve({ data: { ...equipment(1), equipmentCode: '迟到的旧设备' } })
  await flushPromises()
  expect(dialog().text()).not.toContain('迟到的旧设备')
  expect(dialog().text()).toContain('EQUIP-2')
  await button(dialog().get('.app-dialog__record-actions'), '实时数据').trigger('click')
  await flushPromises()
  expect(wrapper.find('[data-realtime="2"]').exists()).toBe(true)
  expect(button(dialog(), '上一条').element.disabled).toBe(true)
  wrapper.vm.handleRealTimeClose()
  await nextTick()
  expect(wrapper.vm.selectedEquipment.id).toBe(2)
  expect(button(dialog(), '上一条').element.disabled).toBe(false)
})

test('updating equipment status operates on the current device and closes the detail before list refresh', async () => {
  await mountPage(pages[2])
  await openDetail(pages[2])
  await wrapper.vm.handleStatusChange(wrapper.vm.selectedEquipment, 'maintenance')
  expect(mocks.equipment.updateEquipmentStatus).toHaveBeenCalledExactlyOnceWith(1, { status: 'maintenance', reason: '7' })
  expect(wrapper.vm.detailDialogVisible).toBe(false)
})

test('template detail reuses permissions and a closed async edit never opens its form later', async () => {
  mocks.denied.add('quality:templates:update')
  await mountPage(pages[3])
  await openDetail(pages[3])
  expect(button(dialog().get('.app-dialog__record-actions'), '编辑').isVisible()).toBe(false)
  const pending = deferred()
  mocks.quality.getTemplate.mockReturnValueOnce(pending.promise)
  const request = wrapper.vm.handleEdit(template(1))
  await nextTick()
  expect(button(dialog(), '下一条').element.disabled).toBe(true)
  wrapper.vm.viewDialogVisible = false
  pending.resolve({ data: template(1) })
  await request
  expect(wrapper.vm.dialogVisible).toBe(false)
})

test.each([
  ['activate', '启用', 'updateTemplateStatus', [1, 'active']],
  ['delete', '删除', 'deleteInspectionTemplate', [1]],
  ['copy', '复制', 'copyTemplate', [1, { templateCode: '7' }]]
])('template %s action uses the selected ID and closes its detail on success', async (_command, label, method, args) => {
  await mountPage(pages[3])
  await openDetail(pages[3])
  await button(dialog().get('.app-dialog__record-actions'), label).trigger('click')
  await flushPromises()
  expect(mocks.quality[method]).toHaveBeenCalledExactlyOnceWith(...args)
  expect(wrapper.vm.viewDialogVisible).toBe(false)
})

test('template material picker retains rows and rejects stale searches and responses after closing', async () => {
  await mountPage(pages[3])
  mocks.materials.mockResolvedValueOnce({ data: { list: [{ id: 1, code: 'M1', name: '物料一' }], total: 1 } })
  wrapper.vm.openMaterialPicker()
  await flushPromises()
  expect(wrapper.vm.pickerTableData[0].id).toBe(1)
  const old = deferred()
  mocks.materials.mockReturnValueOnce(old.promise)
  const oldRequest = wrapper.vm.fetchPickerMaterials()
  await nextTick()
  expect(wrapper.vm.pickerTableData[0].id).toBe(1)
  expect(wrapper.findAllComponents(AppDialog).find(dialog => dialog.props('title') === '选择物料').props('loading')).toBe(true)
  mocks.materials.mockResolvedValueOnce({ data: { list: [{ id: 2, code: 'M2', name: '物料二' }], total: 1 } })
  await wrapper.vm.fetchPickerMaterials()
  old.resolve({ data: { list: [{ id: 3, code: 'M3' }], total: 1 } })
  await oldRequest
  expect(wrapper.vm.pickerTableData[0].id).toBe(2)
  expect(wrapper.vm.pickerSelectedRow.id).toBe(2)
  const pending = deferred()
  mocks.materials.mockReturnValueOnce(pending.promise)
  const request = wrapper.vm.fetchPickerMaterials()
  wrapper.vm.materialPickerVisible = false
  pending.resolve({ data: { list: [{ id: 4, code: 'M4' }], total: 1 } })
  await request
  expect(wrapper.vm.materialPickerVisible).toBe(false)
  expect(wrapper.vm.pickerTableData[0].id).toBe(2)
  expect(wrapper.vm.pickerLoading).toBe(false)
})

test('a failed template opening cannot expose the previous session while an older lookup is pending', async () => {
  await mountPage(pages[3])
  await wrapper.vm.handleView(template(1))
  wrapper.vm.viewDialogVisible = false
  const pending = deferred()
  mocks.quality.getTemplate.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
  const older = wrapper.vm.handleView(template(2))
  await wrapper.vm.handleView(template(3))
  expect(wrapper.vm.viewDialogVisible).toBe(false)
  pending.resolve({ data: template(2) })
  await older
  expect(wrapper.vm.viewDialogVisible).toBe(false)
  expect(wrapper.vm.currentTemplate.id).toBe(1)
})

test('template standard searches retain loaded rows and discard a response after cancellation', async () => {
  await mountPage(pages[3])
  mocks.quality.getReusableItems.mockResolvedValueOnce({ data: [{ id: 10, itemName: '外观' }] })
  wrapper.vm.openStandardSelector(0)
  await flushPromises()
  const pending = deferred()
  mocks.quality.getReusableItems.mockReturnValueOnce(pending.promise)
  const request = wrapper.vm.searchStandards()
  await nextTick()
  expect(wrapper.vm.reusableStandards[0].id).toBe(10)
  expect(wrapper.findAllComponents(AppDialog).find(dialog => dialog.props('title') === '选择检验标准').props('loading')).toBe(true)
  wrapper.vm.standardSelectorVisible = false
  pending.resolve({ data: [{ id: 20, itemName: '旧检验项' }] })
  await request
  expect(wrapper.vm.standardSelectorVisible).toBe(false)
  expect(wrapper.vm.reusableStandards[0].id).toBe(10)
  mocks.quality.getReusableItems.mockRejectedValueOnce(new Error('加载失败'))
  wrapper.vm.openStandardSelector(1)
  await flushPromises()
  expect(wrapper.vm.standardSelectorVisible).toBe(false)
})

test('ECN failed overlapping requests distinguish a new opening from an existing loaded session', async () => {
  await mountPage(pages[0])
  await wrapper.vm.viewDetail(ecn(1))
  const refresh = deferred()
  mocks.ecn.getById.mockReturnValueOnce(refresh.promise).mockRejectedValueOnce(new Error('刷新失败'))
  const refreshing = wrapper.vm.viewDetail(ecn(2))
  await wrapper.vm.viewDetail(ecn(3))
  expect(wrapper.vm.formVis).toBe(true)
  expect(wrapper.vm.formData.id).toBe(1)
  refresh.resolve({ data: ecn(2) })
  await refreshing
  wrapper.vm.formVis = false
  const pending = deferred()
  mocks.ecn.getById.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('初次失败'))
  const older = wrapper.vm.viewDetail(ecn(2))
  await wrapper.vm.viewDetail(ecn(3))
  expect(wrapper.vm.formVis).toBe(false)
  pending.resolve({ data: ecn(2) })
  await older
  expect(wrapper.vm.formVis).toBe(false)
  expect(wrapper.vm.formData.id).toBe(1)
})
