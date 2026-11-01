import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import ProcessInspection from '@/views/quality/ProcessInspection.vue'
import FinalInspection from '@/views/quality/FinalInspection.vue'
import NonconformingProducts from '@/views/quality/NonconformingProducts.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'

const mocks = vi.hoisted(() => ({
  processList: vi.fn(), processDetail: vi.fn(), punchList: vi.fn(), punch: vi.fn(), processUpdate: vi.fn(),
  finalList: vi.fn(), finalDetail: vi.fn(), finalUpdate: vi.fn(), rework: vi.fn(),
  ncpList: vi.fn(), ncpDetail: vi.fn(), ncpDisposition: vi.fn(), ncpDelete: vi.fn(), ncpConcession: vi.fn(),
  print: vi.fn(), preview: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn()
}))
vi.mock('@/api/quality', () => ({ qualityApi: {
  getProcessInspections: mocks.processList, getProcessInspection: mocks.processDetail,
  getProcessInspectionStats: async () => ({ data: {} }), getProcessInspectionPunchList: mocks.punchList,
  punchProcessInspection: mocks.punch, updateProcessInspection: mocks.processUpdate
} }))
vi.mock('@/api', () => ({ qualityApi: {
  getFinalInspections: mocks.finalList, getFinalInspection: mocks.finalDetail,
  getFinalInspectionStats: async () => ({ data: {} }), updateFinalInspection: mocks.finalUpdate,
  getReworkStatusByInspectionIds: mocks.rework
}, productionApi: { getProductionTasks: async () => ({ data: [] }) }, purchaseApi: {} }))
vi.mock('@/api/production', () => ({ productionApi: {
  getProductionTasks: async () => ({ data: [] }), getProductionProcesses: async () => ({ data: [] })
} }))
vi.mock('@/api/nonconformingProductApi', () => ({ default: {
  getList: mocks.ncpList, getDetails: mocks.ncpDetail, getStatistics: async () => ({ data: {} }),
  updateDisposition: mocks.ncpDisposition, deleteNcp: mocks.ncpDelete, applyConcession: mocks.ncpConcession
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  userId: 7, realName: '检验员', user: { realName: '检验员' }, hasPermission: () => true
}) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ groups: {}, getOptions: () => [], fetchDictionary: async () => {} }) }))
vi.mock('@/utils/optionLoaders', () => ({ searchSupplierOptions: async () => [] }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/AttachmentUpload.vue', () => ({ default: { template: '<div />' } }))
vi.mock('@/services/printService', () => ({ default: { generateByDefaultTemplate: mocks.print, previewDocument: mocks.preview } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: async () => {} } }))

const slot = { template: '<div><slot /></div>' }
const button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>'
}
const global = {
  config: { warnHandler: () => {} }, components: { AppDialog, BusinessTable },
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: true, FinanceQueryCard: true, EmptyState: true, AttachmentUpload: true,
    RulesDialog: true, InspectionSamplingFields: true,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>' },
    ElButton: button, ElCard: slot, ElDescriptions: slot, ElDescriptionsItem: slot,
    ElTable: { template: '<div><slot /></div>' }, ElTableColumn: true, ElPagination: true,
    ElTag: slot, ElTimeline: slot, ElTimelineItem: slot, ElRow: slot, ElCol: slot,
    ElForm: true, ElFormItem: true, ElInput: true, ElSelect: true, ElOption: true,
    ElDatePicker: true, ElInputNumber: true, ElRadioGroup: true, ElRadio: true, ElIcon: true,
    ElDivider: true, ElAlert: true, ElUpload: true, ElTooltip: true
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const pages = [
  { name: 'process', component: ProcessInspection, list: mocks.processList, detail: mocks.processDetail,
    record: 'viewData', visible: 'viewDialogVisible', loading: 'viewLoading', navigation: 'processInspectionViewNavigation', action: '巡检' },
  { name: 'final', component: FinalInspection, list: mocks.finalList, detail: mocks.finalDetail,
    record: 'currentInspection', visible: 'viewDialogVisible', loading: 'viewLoading', navigation: 'finalInspectionViewNavigation', action: '检验' },
  { name: 'ncp', component: NonconformingProducts, list: mocks.ncpList, detail: mocks.ncpDetail,
    record: 'currentNcp', visible: 'detailsDialogVisible', loading: 'detailsLoading', navigation: 'ncpViewNavigation', action: '处理决策' }
]
let wrapper
let records
const actions = () => wrapper.find('.app-dialog__record-actions')
const detailDialog = () => wrapper.findAllComponents(AppDialog).find(dialog => /^(检验单详情|不合格品详情)/.test(dialog.props('title')))
const buttonNamed = label => wrapper.findAll('button').find(button => button.text() === label)
const openPage = async config => {
  wrapper = mount(config.component, { global })
  await flushPromises()
  await wrapper.vm.handleView({ id: 1 })
  await nextTick()
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  records = [1, 2].map(id => ({ id, inspectionNo: `INS-${id}`, ncpNo: `NCP-${id}`,
    status: 'pending', quantity: 10, punchCount: 1, isFullInspection: true,
    qualifiedQuantity: 10, unqualifiedQuantity: 0,
    items: [{ id: 11, itemName: '外观', actualValue: '完好', result: 'passed' }] }))
  for (const config of pages) {
    config.list.mockImplementation(async () => ({ data: { list: structuredClone(records), total: 2 } }))
    config.detail.mockImplementation(async id => ({ data: structuredClone(records.find(row => row.id === id)) }))
  }
  mocks.punchList.mockResolvedValue({ data: { list: [] } })
  mocks.rework.mockResolvedValue({ data: {} })
  mocks.print.mockResolvedValue('<p>检验报告</p>')
  mocks.preview.mockResolvedValue()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe.each(pages)('$name current detail actions', config => {
  test('failed overlapping initial requests cannot reveal a record from the closed session', async () => {
    await openPage(config)
    wrapper.vm[config.visible] = false
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('当前失败'))
    const older = wrapper.vm.handleView({ id: 2 })
    await wrapper.vm.handleView({ id: 3 })
    expect(wrapper.vm[config.visible]).toBe(false)
    pending.resolve({ data: records[1] })
    await older
    expect(wrapper.vm[config.visible]).toBe(false)
    expect(wrapper.vm[config.record].id).toBe(1)
    await wrapper.vm.handleView({ id: 2 })
    expect(wrapper.vm[config.record].id).toBe(2)
  })

  test('uses the source operations and synchronizes previous/next with the selected list record', async () => {
    await openPage(config)
    expect(detailDialog().props('detailSource')).toBeTruthy()
    expect(actions().text()).toContain(config.action)
    expect(actions().text()).not.toContain('查看详情')
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[config.record].id).toBe(2)
    expect(wrapper.findComponent(BusinessTable).find('.journal-selection').text()).toContain('2')
  })

  test.each(['resolve', 'reject'])('ignores an old %s after immediate close and reopen', async settle => {
    await openPage(config)
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm.handleView({ id: 2 })
    wrapper.vm[config.visible] = false
    expect(wrapper.vm[config.loading]).toBe(false)
    expect(wrapper.vm[config.record]?.id).toBe(1)
    await wrapper.vm.handleView({ id: 1 })
    pending[settle](settle === 'resolve' ? { data: records[1] } : new Error('迟到失败'))
    await old
    expect(wrapper.vm[config.record].id).toBe(1)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('retains the displayed record and restores its operations after a failed detail load', async () => {
    await openPage(config)
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleView({ id: 2 })
    await nextTick()
    expect(wrapper.findAll('.app-dialog__record-actions button')).toHaveLength(0)
    expect(wrapper.vm[config.record].id).toBe(1)
    pending.reject(new Error('读取失败'))
    await request
    await nextTick()
    expect(actions().text()).toContain(config.action)
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[config.record].id).toBe(2)
  })

  test('does not write a detail response after the cached page leaves', async () => {
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(config.component) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(config.component).vm
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const request = vm.handleView({ id: 1 })
    visible.value = false
    await nextTick()
    pending.resolve({ data: records[0] })
    await request
    expect(vm[config.record]?.id).toBeFalsy()
    expect(vm[config.visible]).toBe(false)
    expect(vm[config.loading]).toBe(false)
  })
})

describe('inspection execution while viewing a record', () => {
  test('refreshes the current process inspection and patrol history after punching', async () => {
    await openPage(pages[0])
    const pending = deferred()
    mocks.punch.mockReturnValueOnce(pending.promise)
    const punch = wrapper.vm.handlePunchIn(wrapper.vm.viewData)
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.processInspectionViewNavigation.next()
    expect(wrapper.vm.viewData.id).toBe(1)
    records[0].punchCount = 2
    mocks.punchList.mockResolvedValueOnce({ data: { list: [{ inspectorName: '检验员', punchType: 'patrol' }] } })
    pending.resolve({ data: {} })
    await punch
    expect(wrapper.vm.viewData.punchCount).toBe(2)
    expect(wrapper.vm.punchRecords).toHaveLength(1)
  })

  test('ignores patrol records that finish after closing and reopening a different inspection', async () => {
    await openPage(pages[0])
    const pending = deferred()
    mocks.punchList.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm.handleView({ id: 1 })
    await flushPromises()
    wrapper.vm.viewDialogVisible = false
    await wrapper.vm.handleView({ id: 2 })
    pending.resolve({ data: { list: [{ inspectorName: '旧检验记录' }] } })
    await old
    expect(wrapper.vm.viewData.id).toBe(2)
    expect(wrapper.vm.punchRecords).toEqual([])
  })

  test.each([pages[0], pages[1]])('$name does not reopen a result editor when its detail closes during the lookup', async config => {
    await openPage(config)
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const lookup = config.name === 'process' ? wrapper.vm.handleJudge(wrapper.vm.viewData)
      : wrapper.vm.handleInspect(wrapper.vm.currentInspection)
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.viewDialogVisible = false
    pending.resolve({ data: records[0] })
    await lookup
    expect(config.name === 'process' ? wrapper.vm.judgeDialogVisible : wrapper.vm.inspectDialogVisible).toBe(false)
  })

  test('blocks record navigation while generating a final inspection report and while its preview is open', async () => {
    records[0].status = 'passed'
    await openPage(pages[1])
    const pending = deferred()
    mocks.print.mockReturnValueOnce(pending.promise)
    const print = wrapper.vm.handlePrint(wrapper.vm.currentInspection)
    await flushPromises()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.finalInspectionViewNavigation.next()
    expect(wrapper.vm.currentInspection.id).toBe(1)
    pending.resolve('<p>报告</p>')
    await print
    expect(wrapper.vm.reportDialogVisible).toBe(true)
    expect(mocks.preview).toHaveBeenCalledWith('<p>报告</p>')
    wrapper.vm.reportDialogVisible = false
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
  })

  test('does not open a report or generate a print after its source detail closes', async () => {
    records[0].status = 'passed'
    await openPage(pages[1])
    const pending = deferred()
    mocks.finalDetail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handlePrint(wrapper.vm.currentInspection)
    wrapper.vm.viewDialogVisible = false
    pending.resolve({ data: records[0] })
    await request
    expect(wrapper.vm.reportDialogVisible).toBe(false)
    expect(mocks.print).not.toHaveBeenCalled()
  })

  test('ignores a generated report when the operator closes its preview during generation', async () => {
    records[0].status = 'passed'
    await openPage(pages[1])
    const pending = deferred()
    mocks.print.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handlePrint(wrapper.vm.currentInspection)
    await flushPromises()
    expect(wrapper.vm.reportDialogVisible).toBe(true)
    wrapper.vm.reportDialogVisible = false
    pending.resolve('<p>已关闭报告</p>')
    await request
    expect(mocks.preview).not.toHaveBeenCalled()
  })

  test('refreshes NCP decision operations after saving and closes the deleted current record', async () => {
    await openPage(pages[2])
    await buttonNamed('处理决策').trigger('click')
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.ncpViewNavigation.next()
    expect(wrapper.vm.currentNcp.id).toBe(1)
    Object.assign(wrapper.vm.disposeForm, { disposition: 'rework', disposition_reason: '重新加工', responsible_party: 'internal' })
    mocks.ncpDisposition.mockImplementation(async () => { records[0].status = 'processing'; return { data: {} } })
    await wrapper.vm.submitDisposition()
    await nextTick()
    expect(wrapper.vm.currentNcp.status).toBe('processing')
    expect(actions().text()).toContain('完成处理')
    expect(actions().text()).not.toContain('删除')
    mocks.ncpDelete.mockResolvedValue({ data: {} })
    await wrapper.vm.handleDelete({ id: 1 })
    expect(wrapper.vm.detailsDialogVisible).toBe(false)
    expect(wrapper.vm.currentNcp.id).toBe(1)
    detailDialog().vm.$emit('closed')
    expect(wrapper.vm.currentNcp).toBeNull()
  })
})
