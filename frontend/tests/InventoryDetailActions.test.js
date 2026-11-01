import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import InventoryInbound from '@/views/inventory/InventoryInbound.vue'
import InventoryOutbound from '@/views/inventory/InventoryOutbound.vue'
import InventoryCheck from '@/views/inventory/InventoryCheck.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import { runBatchOperation } from '@/utils/batchOperations'

const mocks = vi.hoisted(() => ({
  inboundList: vi.fn(), inboundDetail: vi.fn(), inboundStats: vi.fn(), updateInbound: vi.fn(),
  outboundList: vi.fn(), outboundDetail: vi.fn(), updateOutbound: vi.fn(),
  checkList: vi.fn(), checkDetail: vi.fn(), checkStats: vi.fn(), updateCheck: vi.fn(),
  deleteCheck: vi.fn(), adjustCheck: vi.fn(), confirm: vi.fn(),
  generatePrint: vi.fn(), previewPrint: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(),
  hasPermission: vi.fn()
}))
vi.mock('@/api', () => ({
  inventoryApi: {
    getInboundList: mocks.inboundList, getInboundDetail: mocks.inboundDetail, getInboundStatistics: mocks.inboundStats,
    updateInboundStatus: mocks.updateInbound, getOutboundList: mocks.outboundList, getOutbound: mocks.outboundDetail,
    updateOutboundStatus: mocks.updateOutbound, getCheckList: mocks.checkList, getCheckDetail: mocks.checkDetail,
    getCheckStatistics: mocks.checkStats, updateCheckStatus: mocks.updateCheck,
    deleteCheck: mocks.deleteCheck, adjustInventory: mocks.adjustCheck,
    getWarehouseLocations: async () => ({ data: [] })
  },
  baseDataApi: { getMaterials: async () => ({ data: [] }), getUnits: async () => ({ data: [] }) },
  productionApi: { getProductionTasks: async () => ({ data: [] }) },
  systemApi: { getDepartments: async () => ({ data: [] }) }
}))
vi.mock('@/services/axiosInstance', () => ({ api: {}, fastApi: {} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  user: { id: 7 }, hasPermission: mocks.hasPermission, canViewInventoryApproval: false
}) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ groups: {}, getOptions: () => [], fetchDictionary: async () => {} }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadLocationOptions: async () => [] }))
vi.mock('@/utils/searchConfig', () => ({ SEARCH_CONFIG: {}, searchMaterials: async () => [], mapMaterialData: value => value }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/services/printService', () => ({ default: {
  generateByDefaultTemplate: mocks.generatePrint, previewDocument: mocks.previewPrint
} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const slot = { template: '<div><slot /></div>' }
const button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>'
}
const global = {
  components: { AppDialog, BusinessTable },
  directives: { loading: () => {}, permission: (el, binding) => { el.setAttribute('data-permission', binding.value) } },
  stubs: {
    PageHeader: true, FinanceQueryCard: true, EmptyState: true, InventoryApprovalPanel: true, InventoryBatchApproval: true,
    TableRowActions: slot, ElCard: slot, ElDescriptions: slot, ElDescriptionsItem: slot, ElTag: slot,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>' },
    ElButton: button, ElDropdownItem: button,
    ElDropdown: { template: '<div><slot /><slot name="dropdown" /></div>' }, ElDropdownMenu: slot,
    ElPopconfirm: { name: 'ElPopconfirm', props: ['title'], emits: ['confirm'], template: '<div><slot name="reference" /></div>' },
    ElTable: { template: '<div><slot /></div>' }, ElTableColumn: true, ElPagination: true,
    ElForm: true, ElFormItem: true, ElInput: true, ElAutocomplete: true, ElInputNumber: true,
    ElSelect: true, ElOption: true, ElDatePicker: true, ElDivider: true, ElIcon: true, ElTooltip: true,
    ElRow: slot, ElCol: slot, ElAlert: true, ElRadioGroup: true, ElRadioButton: true, ElRadio: true
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const pages = [
  { name: 'inbound', component: InventoryInbound, list: mocks.inboundList, detail: mocks.inboundDetail,
    open: (vm, id) => vm.handleView(id), record: 'currentInbound', loading: 'viewLoading', navigation: 'inboundViewNavigation' },
  { name: 'outbound', component: InventoryOutbound, list: mocks.outboundList, detail: mocks.outboundDetail,
    open: (vm, id) => vm.handleView({ id }), record: 'currentOutbound', loading: 'viewLoading', navigation: 'outboundViewNavigation' },
  { name: 'check', component: InventoryCheck, list: mocks.checkList, detail: mocks.checkDetail,
    open: (vm, id) => vm.viewCheck(id), record: 'checkDetail', loading: 'detailLoading', navigation: 'checkViewNavigation' }
]
let wrapper
let records
const actions = () => wrapper.find('.app-dialog__record-actions')
const viewDialog = () => wrapper.findAllComponents(AppDialog).find(dialog => /^(入库单|出库单|盘点单)详情$/.test(dialog.props('title')))
const buttonNamed = name => wrapper.findAll('button').find(item => item.text() === name)
const openPage = async config => {
  wrapper = mount(config.component, { global })
  await flushPromises()
  await config.open(wrapper.vm, 1)
  await nextTick()
}

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.hasPermission.mockReturnValue(true)
  records = [
    { id: 1, inboundNo: 'IN-1', outboundNo: 'OUT-1', checkNo: 'CHECK-1', status: 'draft', items: [] },
    { id: 2, inboundNo: 'IN-2', outboundNo: 'OUT-2', checkNo: 'CHECK-2', status: 'confirmed', items: [] }
  ]
  for (const config of pages) {
    config.list.mockImplementation(async () => ({ data: { list: structuredClone(records), total: records.length } }))
    config.detail.mockImplementation(async id => ({ data: structuredClone(records.find(row => row.id === id)) }))
  }
  mocks.inboundStats.mockResolvedValue({ data: {} })
  mocks.checkStats.mockResolvedValue({ data: {} })
  mocks.confirm.mockResolvedValue()
  mocks.generatePrint.mockResolvedValue('<p>打印</p>')
  mocks.previewPrint.mockResolvedValue()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('inventory batch API contracts', () => {
  test('confirms every draft through the transactional single-document endpoint', async () => {
    await openPage(pages[1])
    mocks.updateOutbound.mockResolvedValue({ data: {} })
    const action = wrapper.vm.batchActions.find(item => item.key === 'confirm')
    const results = await runBatchOperation({ rows: [{ id: 1, status: 'draft' }, { id: 2, status: 'draft' },
      { id: 3, status: 'completed' }], action })
    expect(mocks.updateOutbound.mock.calls).toEqual([[1, 'confirmed'], [2, 'confirmed']])
    expect(results.map(result => result.status)).toEqual(['success', 'success', 'skipped'])
    expect(mocks.confirm).not.toHaveBeenCalled()
  })

  test('requires status-update permission for cancellation and includes rejected outbound resubmission', async () => {
    await openPage(pages[1])
    const cancel = wrapper.vm.batchActions.find(item => item.key === 'cancel')
    mocks.hasPermission.mockImplementation(permission => permission !== 'inventory:outbound:update')
    expect(cancel.visible()).toBe(false)
    mocks.hasPermission.mockReturnValue(true)
    mocks.updateOutbound.mockResolvedValue({ data: {} })
    const resubmit = wrapper.vm.batchActions.find(item => item.key === 'resubmit')
    const results = await runBatchOperation({ action: resubmit, rows: [
      { id: 1, status: 'partial_completed', financeStatus: 'rejected' },
      { id: 2, status: 'completed', financeStatus: 'approved' }
    ] })
    expect(mocks.updateOutbound).toHaveBeenCalledExactlyOnceWith(1, 'completed')
    expect(results.map(result => result.status)).toEqual(['success', 'skipped'])
  })

  test('adjusts the checked submitted inventory counts after checking their latest status', async () => {
    records[0].status = 'pending'
    records[1].status = 'completed'
    await openPage(pages[2])
    mocks.adjustCheck.mockResolvedValue({ data: {} })
    const action = wrapper.vm.batchActions.find(item => item.key === 'adjust')
    expect(action.permission).toBe('inventory:stock:adjust')
    const prepared = await Promise.all([{ id: 1, status: 'pending' }, { id: 2, status: 'pending' }].map(action.prepare))
    const results = await runBatchOperation({ rows: prepared, action })
    expect(mocks.adjustCheck).toHaveBeenCalledExactlyOnceWith(1)
    expect(results.map(result => result.status)).toEqual(['success', 'skipped'])
    expect(mocks.confirm).not.toHaveBeenCalled()
  })
})

describe.each(pages)('$name detail actions', config => {
  test('does not expose a previous record when a newer initial request fails after reopening', async () => {
    await openPage(config)
    wrapper.vm.viewDialogVisible = false
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const old = config.open(wrapper.vm, 2)
    config.detail.mockRejectedValueOnce(new Error('读取失败'))
    await config.open(wrapper.vm, 3)
    await nextTick()
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm[config.loading]).toBe(false)
    expect(wrapper.vm[config.record].id).toBe(1)
    pending.resolve({ data: records[1] })
    await old
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm[config.record].id).toBe(1)
  })

  test('uses the list actions without a duplicate view action and preserves their current status', async () => {
    await openPage(config)
    expect(viewDialog().props('detailSource')).toBeTruthy()
    expect(actions().text()).toContain('编辑')
    expect(actions().text()).not.toContain('详情')
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[config.record].id).toBe(2)
    const table = wrapper.findComponent(BusinessTable)
    expect(table.find('.journal-selection').text()).toContain('2')
  })

  test.each(['resolve', 'reject'])('ignores old %s after synchronous close and reopen', async settle => {
    await openPage(config)
    const old = deferred()
    config.detail.mockReturnValueOnce(old.promise)
    const request = config.open(wrapper.vm, 2)
    wrapper.vm.viewDialogVisible = false
    expect(wrapper.vm[config.loading]).toBe(false)
    expect(wrapper.vm[config.record].id).toBe(1)
    await config.open(wrapper.vm, 1)
    old[settle](settle === 'resolve' ? { data: records[1] } : new Error('旧详情失败'))
    await request
    expect(wrapper.vm[config.record].id).toBe(1)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('hides actions during loading and restores the displayed record after a failed request', async () => {
    await openPage(config)
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const request = config.open(wrapper.vm, 2)
    await nextTick()
    expect(actions().exists()).toBe(false)
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    pending.reject(new Error('当前详情失败'))
    await request
    await nextTick()
    expect(wrapper.vm[config.record].id).toBe(1)
    expect(actions().exists()).toBe(true)
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm[config.record].id).toBe(2)
  })

  test('ignores a detail response after leaving a cached page', async () => {
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(config.component) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(config.component).vm
    const pending = deferred()
    config.detail.mockReturnValueOnce(pending.promise)
    const request = config.open(vm, 1)
    visible.value = false
    await nextTick()
    pending.resolve({ data: records[0] })
    await request
    expect(vm[config.record].id).toBeFalsy()
    expect(vm[config.loading]).toBe(false)
    expect(vm.viewDialogVisible).toBe(false)
  })
})

describe('inventory detail mutations', () => {
  test('refreshes inbound detail actions after confirming the current record and blocks navigation during the update', async () => {
    await openPage(pages[0])
    const pending = deferred()
    mocks.updateInbound.mockReturnValueOnce(pending.promise)
    const confirm = actions().findAllComponents({ name: 'ElPopconfirm' }).find(component => component.props('title').includes('确认'))
    confirm.vm.$emit('confirm')
    await nextTick()
    expect(mocks.updateInbound).toHaveBeenCalledWith(1, { newStatus: 'confirmed' })
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.inboundViewNavigation.next()
    expect(mocks.inboundDetail).toHaveBeenCalledTimes(1)
    records[0].status = 'confirmed'
    pending.resolve({ data: {} })
    await flushPromises()
    expect(wrapper.vm.currentInbound.status).toBe('confirmed')
    expect(actions().text()).toContain('完成')
    expect(actions().text()).not.toContain('确认')
  })

  test('blocks detail navigation during inbound printing and outbound editing', async () => {
    await openPage(pages[0])
    const pending = deferred()
    mocks.generatePrint.mockReturnValueOnce(pending.promise)
    const print = wrapper.vm.handlePrintInbound()
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.inboundViewNavigation.next()
    expect(wrapper.vm.currentInbound.id).toBe(1)
    pending.resolve('<p>打印</p>')
    await print
    wrapper.unmount()
    await openPage(pages[1])
    wrapper.vm.dialogVisible = true
    await nextTick()
    wrapper.vm.outboundViewNavigation.next()
    expect(wrapper.vm.currentOutbound.id).toBe(1)
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
  })

  test('refreshes the current check after starting it and closes its detail after deletion', async () => {
    await openPage(pages[2])
    mocks.updateCheck.mockImplementation(async () => { records[0].status = 'in_progress'; return { data: {} } })
    await buttonNamed('开始盘点').trigger('click')
    await flushPromises()
    expect(wrapper.vm.checkDetail.status).toBe('in_progress')
    expect(actions().text()).toContain('提交盘点结果')
    expect(actions().text()).toContain('编辑')
    mocks.deleteCheck.mockResolvedValue({ data: {} })
    await wrapper.vm.deleteCheck(1)
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.checkDetail.id).toBe(1)
  })

  test('keeps stock adjustment permission and ignores a pending adjustment lookup when the detail closes', async () => {
    records[0].status = 'pending'
    await openPage(pages[2])
    expect(buttonNamed('调整库存').attributes('data-permission')).toBe('inventory:stock:adjust')
    mocks.hasPermission.mockImplementation(permission => permission !== 'inventory:stock:adjust')
    await wrapper.vm.adjustInventory(1)
    expect(mocks.checkDetail).toHaveBeenCalledTimes(1)
    mocks.hasPermission.mockReturnValue(true)
    const pending = deferred()
    mocks.checkDetail.mockReturnValueOnce(pending.promise)
    const lookup = wrapper.vm.adjustInventory(1)
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.viewDialogVisible = false
    pending.resolve({ data: records[0] })
    await lookup
    expect(wrapper.vm.adjustDialogVisible).toBe(false)
    expect(wrapper.vm.adjustmentLoading).toBe(false)
  })
})
