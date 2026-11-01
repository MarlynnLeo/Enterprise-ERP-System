import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import IncomingInspection from '@/views/quality/IncomingInspection.vue'
import FirstArticleInspection from '@/views/quality/FirstArticleInspection.vue'
import IncomingDetailDialog from '@/views/quality/components/DetailDialog.vue'
import FirstArticleViewDialog from '@/views/quality/components/FirstArticleViewDialog.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  incomingList: vi.fn(), incomingDetail: vi.fn(), rework: vi.fn(), firstList: vi.fn(), firstDetail: vi.fn(),
  print: vi.fn(), preview: vi.fn(), error: vi.fn(), success: vi.fn(), warning: vi.fn(),
  allowed: true, denied: new Set()
}))
vi.mock('@/api', () => ({ qualityApi: {
  getIncomingInspections: mocks.incomingList, getIncomingInspection: mocks.incomingDetail,
  getIncomingInspectionStats: async () => ({ data: {} }), getReworkStatusByInspectionIds: mocks.rework,
  getInspectionItems: async () => ({ data: [] })
}, baseDataApi: {}, purchaseApi: {} }))
vi.mock('@/api/quality', () => ({ qualityApi: {
  getFirstArticleInspections: mocks.firstList, getFirstArticleInspection: mocks.firstDetail,
  getFirstArticleStats: async () => ({ data: {} })
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ isAdmin: false, hasPermission: () => mocks.allowed }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/AttachmentUpload.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/services/printService', () => ({ default: { generateByDefaultTemplate: mocks.print, previewDocument: mocks.preview } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))

const slot = { template: '<div><slot /></div>' }
const button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>'
}
const table = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', { class: 'test-table' }, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.itemName || row.productName)))
})
const sources = ['IncomingInspection.vue', 'FirstArticleInspection.vue', 'components/DetailDialog.vue', 'components/FirstArticleViewDialog.vue']
const generatedStubs = Object.fromEntries(sources.flatMap(path => [...readFileSync(
  resolve(process.cwd(), 'src/views/quality', path), 'utf8'
).matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
  match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
])))
const global = {
  components: { AppDialog, BusinessTable },
  directives: { loading() {}, permission(element, binding) {
    const permissions = Array.isArray(binding.value) ? binding.value : [binding.value]
    if (permissions.every(value => mocks.denied.has(value))) element.style.display = 'none'
  } },
  stubs: {
    ...generatedStubs, AppDialog, BusinessTable: false, DetailDialog: false, ViewDialog: false,
    CreateInspectionDialog: true, InspectDialog: true, ReviewDialog: true, ReportDialog: true,
    CreateDialog: true, RulesDialog: true,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>' },
    ElTable: table, ElButton: button, ElCard: slot, ElDescriptions: slot, ElDescriptionsItem: slot,
    ElTag: slot, ElRow: slot, ElCol: slot
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const makeRow = (id, status = 'pending') => ({
  id, status, firstArticleResult: status, inspectionNo: `INS-${id}`, itemName: `物料${id}`,
  productName: `产品${id}`, itemSpecs: '型号 A', supplierName: '供应商 A', quantity: 10,
  items: [{ id: id + 10, itemName: `检验项目${id}`, standard: '外观完好', actualValue: '完好', result: 'passed' }]
})
let wrapper
let records
const actions = () => wrapper.find('.app-dialog__record-actions')
const detail = () => wrapper.findAllComponents(AppDialog).find(dialog => dialog.props('mode') === 'view')
const detailButton = label => detail().findAll('button').find(item => item.text().trim() === label)
const openPage = async (component, record = records[0]) => {
  wrapper = mount(component, { global })
  await flushPromises()
  await wrapper.vm.handleView(record)
  await flushPromises()
}
beforeEach(() => {
  for (const value of Object.values(mocks)) if (typeof value?.mockReset === 'function') value.mockReset()
  mocks.allowed = true
  mocks.denied.clear()
  records = [makeRow(1), makeRow(2, 'passed')]
  for (const mock of [mocks.incomingList, mocks.firstList]) {
    mock.mockImplementation(async () => ({ data: { list: structuredClone(records), total: 2 } }))
  }
  for (const mock of [mocks.incomingDetail, mocks.firstDetail]) {
    mock.mockImplementation(async id => ({ data: structuredClone(records.find(row => row.id === id)) }))
  }
  mocks.rework.mockResolvedValue({ data: { 1: { allowReinspection: true, reinspectionId: 702,
    reinspectionStatus: 'pending', hasNcp: true, hasRework: true, reworkStatus: 'completed' } } })
  mocks.print.mockResolvedValue('<p>检验报告</p>')
  mocks.preview.mockResolvedValue()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => { wrapper?.unmount(); wrapper = null; await flushPromises() })

describe('incoming inspection detail operations', () => {
  test('reuses current record actions and has one boundary-aware navigation pair', async () => {
    wrapper = mount(IncomingInspection, { global })
    await flushPromises()
    await wrapper.get('[data-row-id="1"]').trigger('dblclick')
    await flushPromises()
    expect(mocks.incomingDetail).toHaveBeenCalledTimes(1)
    expect(detail().props('detailSource')).toBeTruthy()
    expect(detail().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(actions().text()).toBe('检验')
    expect(detailButton('去检验')).toBeUndefined()
    expect(detailButton('上一条').element.disabled).toBe(true)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.id).toBe(2)
    expect(actions().text()).toBe('打印')
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(wrapper.findComponent(BusinessTable).vm.selectedRow.id).toBe(2)
    expect(mocks.incomingDetail.mock.calls.map(call => call[0])).toEqual([1, 2])
  })

  test('keeps loaded content and restores its actions and navigation after a failed request', async () => {
    await openPage(IncomingInspection)
    const pending = deferred()
    mocks.incomingDetail.mockReturnValueOnce(pending.promise)
    await detailButton('下一条').trigger('click')
    expect(wrapper.findAll('.app-dialog__record-actions button')).toHaveLength(0)
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.id).toBe(1)
    expect(detailButton('上一条').element.disabled).toBe(true)
    pending.reject(new Error('无权读取检验单'))
    await flushPromises()
    expect(mocks.error).toHaveBeenCalledWith('无权读取检验单')
    expect(actions().text()).toBe('检验')
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(false)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.id).toBe(2)
  })

  test.each(['resolve', 'reject'])('ignores an old %s after switching to another record', async settle => {
    await openPage(IncomingInspection)
    const pending = deferred()
    mocks.incomingDetail.mockReturnValueOnce(pending.promise)
    wrapper.vm.handleView(records[1])
    await nextTick()
    wrapper.vm.handleView(records[0])
    await flushPromises()
    pending[settle](settle === 'resolve' ? { data: records[1] } : new Error('过期详情失败'))
    await flushPromises()
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.id).toBe(1)
    expect(actions().text()).toBe('检验')
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('keeps the viewed source record when a separate reinspection form opens', async () => {
    records[0] = makeRow(1, 'failed')
    await openPage(IncomingInspection)
    expect(actions().text()).toContain('复检')
    await detailButton('复检').trigger('click')
    expect(wrapper.vm.currentRow.id).toBe(702)
    expect(wrapper.vm.currentDetailRow.id).toBe(1)
    expect(wrapper.vm.reviewDialogVisible).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(true)
    wrapper.vm.handleView(records[1])
    wrapper.vm.handleInspect(records[1])
    expect(wrapper.vm.currentRow.id).toBe(702)
    expect(wrapper.vm.currentDetailRow.id).toBe(1)
  })

  test('refreshes the open detail and status-sensitive operations after inspection', async () => {
    await openPage(IncomingInspection)
    await detailButton('检验').trigger('click')
    expect(wrapper.vm.inspectDialogVisible).toBe(true)
    records[0].status = 'passed'
    await wrapper.vm.handleInspectionSuccess()
    await flushPromises()
    expect(wrapper.vm.inspectDialogVisible).toBe(false)
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.status).toBe('passed')
    expect(actions().text()).toBe('打印')
    expect(mocks.incomingDetail.mock.calls.map(call => call[0])).toEqual([1, 1])
  })

  test('blocks report reentry and ignores a report resolved after the detail closes', async () => {
    await openPage(IncomingInspection, records[1])
    const pending = deferred()
    mocks.incomingDetail.mockReturnValueOnce(pending.promise)
    const print = wrapper.vm.handlePrint(records[1])
    await nextTick()
    expect(detailButton('上一条').element.disabled).toBe(true)
    await wrapper.vm.handlePrint(records[1])
    expect(mocks.incomingDetail).toHaveBeenCalledTimes(2)
    await detailButton('关闭').trigger('click')
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection.id).toBe(2)
    detail().vm.$emit('closed')
    expect(wrapper.findComponent(IncomingDetailDialog).vm.inspection).toBeNull()
    pending.resolve({ data: records[1] })
    await print
    expect(wrapper.vm.reportDialogVisible).toBe(false)
    expect(wrapper.vm.reportLoading).toBe(false)
  })

  test('preserves source permissions when rendering operations inside the detail', async () => {
    records[0] = makeRow(1, 'failed')
    mocks.allowed = false
    mocks.denied.add('quality:nonconforming:view')
    await openPage(IncomingInspection)
    expect(detailButton('复检')).toBeUndefined()
    expect(detailButton('不良处置').isVisible()).toBe(false)
    wrapper.vm.handleReview(records[0])
    expect(wrapper.vm.reviewDialogVisible).toBe(false)
  })
})

describe('first article detail operations', () => {
  test('shows the saved standard and remarks while an unjudged item stays pending', async () => {
    records[0].items = [{ id: 11, itemName: '外观', standard: '无划伤', remark: '灯光下观察', result: null }]
    await openPage(FirstArticleInspection)
    const view = wrapper.findComponent(FirstArticleViewDialog)
    expect(view.vm.inspectionItems[0]).toMatchObject({ standardValue: '无划伤', note: '灯光下观察', result: 'pending' })
  })

  test('loads each record once and switches both its items and available actions', async () => {
    await openPage(FirstArticleInspection)
    expect(mocks.firstDetail).toHaveBeenCalledExactlyOnceWith(1)
    expect(detail().props('detailSource')).toBeTruthy()
    expect(actions().text()).toBe('检验')
    expect(wrapper.findComponent(FirstArticleViewDialog).vm.inspectionItems[0].itemName).toBe('检验项目1')
    expect(detailButton('上一条').element.disabled).toBe(true)
    expect(detail().findAll('button').filter(item => item.text() === '下一条')).toHaveLength(1)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentViewInspection.id).toBe(2)
    expect(wrapper.findComponent(FirstArticleViewDialog).vm.inspectionItems[0].itemName).toBe('检验项目2')
    expect(actions().text()).toBe('打印')
    expect(detailButton('下一条').element.disabled).toBe(true)
    expect(mocks.firstDetail.mock.calls).toEqual([[1], [2]])
  })

  test('retains the displayed first article and restores navigation after failure', async () => {
    await openPage(FirstArticleInspection)
    const pending = deferred()
    mocks.firstDetail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleView(records[1])
    await nextTick()
    expect(wrapper.findAll('.app-dialog__record-actions button')).toHaveLength(0)
    expect(detailButton('上一条').element.disabled).toBe(true)
    pending.reject(new Error('读取首检失败'))
    await request
    await nextTick()
    expect(wrapper.vm.currentViewInspection.id).toBe(1)
    expect(actions().text()).toBe('检验')
    expect(detailButton('上一条').element.disabled).toBe(true)
    await detailButton('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentViewInspection.id).toBe(2)
  })

  test.each(['resolve', 'reject'])('ignores an old %s after close and immediate reopen', async settle => {
    await openPage(FirstArticleInspection)
    const pending = deferred()
    mocks.firstDetail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleView(records[1])
    wrapper.vm.showViewDialog = false
    expect(wrapper.vm.currentViewInspection.id).toBe(1)
    expect(wrapper.vm.viewLoading).toBe(false)
    await wrapper.vm.handleView(records[0])
    pending[settle](settle === 'resolve' ? { data: records[1] } : new Error('过期详情失败'))
    await request
    expect(wrapper.vm.currentViewInspection.id).toBe(1)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('closes a pending inspection lookup with its detail and leaves a failed inspection form closed', async () => {
    await openPage(FirstArticleInspection)
    const pending = deferred()
    mocks.firstDetail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleInspect(records[0])
    await nextTick()
    expect(detailButton('下一条').element.disabled).toBe(true)
    wrapper.vm.handleView(records[1])
    expect(wrapper.vm.currentViewRecord.id).toBe(1)
    await detailButton('关闭').trigger('click')
    pending.resolve({ data: records[0] })
    await request
    expect(wrapper.vm.showInspectDialog).toBe(false)
    expect(wrapper.vm.inspectLoading).toBe(false)
    mocks.firstDetail.mockRejectedValueOnce(new Error('无权读取首检单'))
    await wrapper.vm.handleInspect(records[0])
    expect(wrapper.vm.showInspectDialog).toBe(false)
    expect(mocks.error).toHaveBeenCalledWith('无权读取首检单')
  })

  test('refreshes the open detail after inspection and blocks navigation until the form closes', async () => {
    await openPage(FirstArticleInspection)
    await detailButton('检验').trigger('click')
    await flushPromises()
    expect(wrapper.vm.showInspectDialog).toBe(true)
    expect(detailButton('下一条').element.disabled).toBe(true)
    records[0].firstArticleResult = 'passed'
    await wrapper.vm.handleInspectSuccess()
    await nextTick()
    expect(wrapper.vm.currentViewInspection.firstArticleResult).toBe('passed')
    expect(actions().text()).toBe('打印')
    expect(detailButton('下一条').element.disabled).toBe(false)
    expect(mocks.firstDetail.mock.calls).toEqual([[1], [1], [1]])
  })

  test('disables navigation while printing and discards a preview after the detail closes', async () => {
    await openPage(FirstArticleInspection, records[1])
    const pending = deferred()
    mocks.print.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handlePrint(records[1])
    await flushPromises()
    expect(detailButton('上一条').element.disabled).toBe(true)
    await wrapper.vm.handlePrint(records[1])
    expect(mocks.print).toHaveBeenCalledTimes(1)
    await detailButton('关闭').trigger('click')
    pending.resolve('<p>旧打印内容</p>')
    await request
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(wrapper.vm.printLoading).toBe(false)
  })

  test('preserves the list permission directive for detail operations', async () => {
    mocks.denied.add('quality:inspections:update')
    await openPage(FirstArticleInspection)
    expect(detailButton('检验').isVisible()).toBe(false)
  })
})

describe.each([
  { component: IncomingInspection, api: mocks.incomingDetail, record: 'currentDetailRow', visible: 'detailDialogVisible' },
  { component: FirstArticleInspection, api: mocks.firstDetail, record: 'currentViewInspection', visible: 'showViewDialog' }
])('$component.__name cached page detail cleanup', config => {
  test('failed new requests do not display content from the previous closed session', async () => {
    await openPage(config.component)
    wrapper.vm[config.visible] = false
    await nextTick()
    const pending = deferred()
    config.api.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    wrapper.vm.handleView(records[1])
    await nextTick()
    wrapper.vm.handleView(makeRow(3))
    await flushPromises()
    expect(wrapper.vm[config.visible]).toBe(false)
    pending.resolve({ data: records[1] })
    await flushPromises()
    expect(wrapper.vm[config.visible]).toBe(false)
    wrapper.vm.handleView(records[1])
    await flushPromises()
    expect(wrapper.vm[config.visible]).toBe(true)
  })

  test('does not retain or reopen a request after its cached page leaves', async () => {
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(config.component) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(config.component).vm
    const pending = deferred()
    config.api.mockReturnValueOnce(pending.promise)
    const request = vm.handleView(records[0])
    await nextTick()
    visible.value = false
    await nextTick()
    pending.resolve({ data: records[0] })
    await request
    await flushPromises()
    expect(vm[config.record]).toBeNull()
    expect(vm[config.visible]).toBe(false)
  })
})
