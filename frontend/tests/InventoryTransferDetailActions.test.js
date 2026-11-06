import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import InventoryTransfer from '@/views/inventory/InventoryTransfer.vue'
import InventoryTransaction from '@/views/inventory/InventoryTransaction.vue'
import AppDialog from '@/components/ui/AppDialog.vue'

const mocks = vi.hoisted(() => ({
  transferList: vi.fn(), transferDetail: vi.fn(), transferStats: vi.fn(), updateTransfer: vi.fn(),
  deleteTransfer: vi.fn(), saveTransfer: vi.fn(), transactions: vi.fn(), confirm: vi.fn(), success: vi.fn(), error: vi.fn(),
  createTransfer: vi.fn(), materialStock: vi.fn(), batchStock: vi.fn(), warning: vi.fn(),
  generatePrint: vi.fn(), previewPrint: vi.fn()
}))
vi.mock('@/api', () => ({ inventoryApi: {
  getTransferList: mocks.transferList, getTransferDetail: mocks.transferDetail,
  getTransferStatistics: mocks.transferStats, updateTransferStatus: mocks.updateTransfer,
  deleteTransfer: mocks.deleteTransfer, updateTransfer: mocks.saveTransfer, createTransfer: mocks.createTransfer,
  getMaterialStock: mocks.materialStock, getBatchMaterialStock: mocks.batchStock, getLocations: async () => ({ data: [] })
} }))
vi.mock('@/api/inventory', () => ({ inventoryApi: { getTransactions: mocks.transactions } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: {}, realName: '经办人', hasPermission: () => true }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [], fetchDictionary: async () => {} }) }))
vi.mock('@/utils/searchConfig', () => ({ SEARCH_CONFIG: {}, searchMaterials: async () => [], mapMaterialData: value => value }))
vi.mock('@/utils/optionLoaders', () => ({ loadLocationOptions: async () => [] }))
vi.mock('@/utils/echartsCore', () => ({ echarts: {} }))
vi.mock('@/services/printService', () => ({ default: {
  generateByDefaultTemplate: mocks.generatePrint, previewDocument: mocks.previewPrint
} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const keyOf = row => row?.id ?? row?.transactionId ?? row?.transactionNo
const tableAdapter = defineComponent({
  name: 'BusinessTable',
  props: ['data', 'loading'],
  setup(props, { slots, expose }) {
    expose({
      getDetailRecord: row => row == null ? null : props.data.find(item => String(keyOf(item)) === String(keyOf(row))) || row,
      getDetailKey: keyOf,
      hasRecordActions: () => Boolean(slots.actions),
      renderRecordActions: row => props.loading ? null : slots.actions?.({ row }),
      setCurrentRow: vi.fn()
    })
    return () => h('div', slots.default?.())
  }
})
const slot = { template: '<div><slot /></div>' }
const button = {
  props: ['disabled', 'loading'], emits: ['click'],
  template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot /></button>'
}
const global = {
  components: { AppDialog, BusinessTable: tableAdapter },
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: true, FinanceQueryCard: true, EmptyState: true, InventoryApprovalPanel: true,
    TableRowActions: slot, ElCard: slot, ElTabs: slot, ElTabPane: slot, ElDescriptions: slot,
    ElDescriptionsItem: slot, ElTag: slot, ElIcon: true, ElRow: slot, ElCol: slot,
    ElDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot /><slot name="footer" /></section>' },
    ElButton: button, ElDropdownItem: button,
    ElDropdown: { template: '<div><slot /><slot name="dropdown" /></div>' },
    ElDropdownMenu: slot, ElTable: true, ElTableColumn: true, ElPagination: true,
    ElForm: defineComponent({ setup(_, { expose }) {
      expose({ validate: async () => {}, resetFields: () => {} })
      return () => h('form')
    } }),
    ElFormItem: true, ElInput: true, ElSelect: true, ElOption: true,
    ElDatePicker: true, ElInputNumber: true, ElTooltip: true, ElAlert: true, ElDivider: true
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
let records
const currentActions = () => wrapper.find('.app-dialog__record-actions')
const detailDialog = () => wrapper.findAllComponents(AppDialog).find(dialog => dialog.props('mode') === 'view')
const buttonNamed = text => wrapper.findAll('button').find(item => item.text() === text)
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  records = [
    { id: 1, transferNo: 'TR-1', status: 'draft', items: [] },
    { id: 2, transferNo: 'TR-2', status: 'pending', items: [] }
  ]
  mocks.transferList.mockImplementation(async () => ({ data: { list: structuredClone(records), total: records.length } }))
  mocks.transferDetail.mockImplementation(async id => ({ data: structuredClone(records.find(row => row.id === id)) }))
  mocks.transferStats.mockResolvedValue({ data: {} })
  mocks.createTransfer.mockResolvedValue({ data: {} })
  mocks.materialStock.mockResolvedValue({ data: { quantity: 5 } })
  mocks.batchStock.mockResolvedValue({ data: [] })
  mocks.transactions.mockResolvedValue({ data: { list: [
    { transactionNo: 'IT-1', transactionType: 'inbound', quantity: 2, beforeQuantity: 0, afterQuantity: 2 },
    { transactionNo: 'IT-2', transactionType: 'outbound', quantity: 1, beforeQuantity: 2, afterQuantity: 1 }
  ], total: 2 } })
  mocks.confirm.mockResolvedValue()
  mocks.generatePrint.mockResolvedValue('<p>打印</p>')
  mocks.previewPrint.mockResolvedValue()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('transfer current record actions', () => {
  const open = async () => {
    wrapper = mount(InventoryTransfer, { global })
    await flushPromises()
    await wrapper.vm.viewTransfer(1)
    await flushPromises()
  }

  test('does not expose a previous transfer after reopening and replacing a pending request with a failed one', async () => {
    await open()
    wrapper.vm.viewDialogVisible = false
    const pending = deferred()
    mocks.transferDetail.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm.viewTransfer(2)
    mocks.transferDetail.mockRejectedValueOnce(new Error('详情失败'))
    await wrapper.vm.viewTransfer(3)
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    pending.resolve({ data: records[1] })
    await old
    expect(wrapper.vm.transferDetail.id).toBe(1)
    expect(wrapper.vm.viewDialogVisible).toBe(false)
  })

  test('reuses status actions for the displayed record and refreshes them after a successful change', async () => {
    await open()
    expect(detailDialog().props('detailSource')).toBeTruthy()
    expect(currentActions().text()).toContain('提交调拨单')
    expect(currentActions().text()).toContain('编辑')
    expect(currentActions().text()).not.toContain('查看详情')
    const update = deferred()
    mocks.updateTransfer.mockReturnValueOnce(update.promise)
    await buttonNamed('提交调拨单').trigger('click')
    await flushPromises()
    expect(mocks.updateTransfer).toHaveBeenCalledWith(1, 'pending')
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    records[0].status = 'pending'
    update.resolve({ data: {} })
    await flushPromises()
    expect(wrapper.vm.transferDetail.status).toBe('pending')
    expect(currentActions().text()).toContain('完成调拨')
    expect(currentActions().text()).not.toContain('提交调拨单')
    expect(currentActions().text()).not.toContain('编辑')
  })

  test.each(['resolve', 'reject'])('clears loading synchronously on close and ignores an old %s after immediate reopen', async settle => {
    await open()
    const old = deferred()
    mocks.transferDetail.mockReturnValueOnce(old.promise)
    const request = wrapper.vm.viewTransfer(2)
    wrapper.vm.viewDialogVisible = false
    expect(wrapper.vm.detailLoading).toBe(false)
    expect(wrapper.vm.transferDetail.id).toBe(1)
    await wrapper.vm.viewTransfer(1)
    old[settle](settle === 'resolve' ? { data: records[1] } : new Error('旧详情失败'))
    await request
    expect(wrapper.vm.transferDetail.id).toBe(1)
    expect(wrapper.vm.detailLoading).toBe(false)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('hides actions during loading and retains the displayed transfer on failure', async () => {
    await open()
    const pending = deferred()
    mocks.transferDetail.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.viewTransfer(2)
    await nextTick()
    expect(currentActions().exists()).toBe(false)
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    pending.reject(new Error('获取失败'))
    await request
    await nextTick()
    expect(wrapper.vm.transferDetail.id).toBe(1)
    expect(currentActions().exists()).toBe(true)
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.transferDetail.id).toBe(2)
  })

  test('blocks navigation while editing or printing the displayed transfer', async () => {
    await open()
    wrapper.vm.transferDialogVisible = true
    await nextTick()
    const calls = mocks.transferDetail.mock.calls.length
    wrapper.vm.handleViewNext()
    expect(mocks.transferDetail).toHaveBeenCalledTimes(calls)
    wrapper.vm.transferDialogVisible = false
    const pending = deferred()
    mocks.generatePrint.mockReturnValueOnce(pending.promise)
    const print = wrapper.vm.printTransfer(1)
    await flushPromises()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    pending.resolve('<p>打印</p>')
    await print
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
  })

  test('refreshes the displayed transfer after saving its editor', async () => {
    await open()
    wrapper.vm.dialogType = 'edit'
    wrapper.vm.transferDialogVisible = true
    await nextTick()
    Object.assign(wrapper.vm.transferForm, {
      id: 1, transfer_date: '2026-10-24', from_location_id: 1, to_location_id: 2,
      remark: '调整调拨备注', items: [{ materialId: 8, quantity: 1, availableStock: 2 }]
    })
    mocks.saveTransfer.mockImplementation(async () => {
      records[0].remarks = '调整调拨备注'
      return { data: {} }
    })
    await wrapper.vm.submitTransferForm()
    expect(mocks.saveTransfer).toHaveBeenCalledWith(1, expect.objectContaining({ remarks: '调整调拨备注' }))
    expect(wrapper.vm.transferDetail.remarks).toBe('调整调拨备注')
    expect(wrapper.vm.transferDialogVisible).toBe(false)
  })

  test('closes deleted current records and clears a pending detail when its cached page leaves', async () => {
    await open()
    mocks.deleteTransfer.mockResolvedValue({ data: {} })
    await wrapper.vm.deleteTransfer(1)
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.transferDetail.id).toBe(1)
    wrapper.unmount()
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(InventoryTransfer) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(InventoryTransfer).vm
    const pending = deferred()
    mocks.transferDetail.mockReturnValueOnce(pending.promise)
    const request = vm.viewTransfer(2)
    visible.value = false
    await nextTick()
    expect(vm.detailLoading).toBe(false)
    pending.resolve({ data: records[1] })
    await request
    expect(vm.transferDetail.id).toBeUndefined()
    expect(vm.viewDialogVisible).toBe(false)
  })
})

describe('transfer form and list workflow integrity', () => {
  const open = async () => {
    wrapper = mount(InventoryTransfer, { global })
    await flushPromises()
  }
  const prepareForm = async () => {
    await wrapper.vm.openTransferDialog()
    await nextTick()
    Object.assign(wrapper.vm.transferForm, {
      from_location_id: 1, to_location_id: 2,
      items: [{ materialId: 8, materialName: '部件甲', quantity: 1, availableStock: 5 }]
    })
    wrapper.vm.materialOptions = [{ id: 8, code: 'MAT-8', name: '部件甲', unitId: 3, unitName: '个' }]
  }

  test('material selection carries the canonical stock and unit into a saved transfer', async () => {
    await open()
    await prepareForm()
    wrapper.vm.transferForm.items[0].availableStock = 0
    await wrapper.vm.handleMaterialChange(8, 0)
    expect(wrapper.vm.transferForm.items[0]).toMatchObject({ availableStock: 5, unitId: 3, unitName: '个' })
    await wrapper.vm.submitTransferForm()
    expect(mocks.createTransfer).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      items: [expect.objectContaining({ materialId: 8, quantity: 1, unitId: 3 })]
    }))
  })

  test.each(['removed', 'material', 'location', 'closed'])('late single-material stock does not alter a %s row session', async mode => {
    await open()
    await prepareForm()
    const old = deferred()
    mocks.materialStock.mockReturnValueOnce(old.promise)
    const request = wrapper.vm.handleMaterialChange(8, 0)
    const row = wrapper.vm.transferForm.items[0]
    if (mode === 'removed') wrapper.vm.removeTransferItem(0)
    if (mode === 'material') row.materialId = 9
    if (mode === 'location') wrapper.vm.transferForm.from_location_id = 2
    if (mode === 'closed') wrapper.vm.transferDialogVisible = false
    old.resolve({ data: { quantity: 99 } })
    await expect(request).resolves.toBeUndefined()
    expect(row.availableStock).toBe(0)
    expect(mocks.error).not.toHaveBeenCalled()
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  test.each(['resolve', 'reject'])('a cancelled duplicate cannot overwrite or close the next editor on %s', async settle => {
    await open()
    const old = deferred()
    mocks.transferDetail.mockReturnValueOnce(old.promise)
    const duplicate = wrapper.vm.duplicateTransfer(1)
    await flushPromises()
    wrapper.vm.transferDialogVisible = false
    await wrapper.vm.openTransferDialog()
    wrapper.vm.transferForm.remark = '下一次新建'
    old[settle](settle === 'resolve' ? { data: { ...records[0], remarks: '旧副本' } } : new Error('旧副本失败'))
    await duplicate
    expect(wrapper.vm.transferForm.remark).toBe('下一次新建')
    expect(wrapper.vm.transferDialogVisible).toBe(true)
    expect(wrapper.vm.editLoading).toBe(false)
    expect(mocks.error).not.toHaveBeenCalled()
    expect(mocks.success).not.toHaveBeenCalled()
  })

  test('only the newest query changes the list and clears its loading state', async () => {
    await open()
    const old = deferred(), current = deferred()
    mocks.transferList.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
    const first = wrapper.vm.loadTransferList()
    wrapper.vm.pagination.current = 2
    const second = wrapper.vm.loadTransferList()
    old.resolve({ data: { list: [{ id: 90, transferNo: '旧页' }], total: 90 } })
    await first
    expect(wrapper.vm.loading).toBe(true)
    expect(wrapper.vm.transferList).toEqual(records)
    current.resolve({ data: { list: [{ id: 91, transferNo: '第二页' }], total: 91 } })
    await second
    expect(wrapper.vm.transferList[0].id).toBe(91)
    expect(wrapper.vm.pagination.total).toBe(91)
    expect(wrapper.vm.loading).toBe(false)
  })

  test.each([0, -1, '', Number.NaN, Number.POSITIVE_INFINITY])('refuses invalid transfer quantity %s before writing', async quantity => {
    await open()
    await prepareForm()
    wrapper.vm.transferForm.items[0].quantity = quantity
    await wrapper.vm.submitTransferForm()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('有效的正数'))
    expect(wrapper.vm.submitting).toBe(false)
  })

  test('locks a submission before asynchronous validation to prevent two creates', async () => {
    await open()
    await prepareForm()
    const validation = deferred()
    wrapper.vm.transferFormRef.validate = vi.fn(() => validation.promise)
    const first = wrapper.vm.submitTransferForm()
    const second = wrapper.vm.submitTransferForm()
    validation.resolve(true)
    await Promise.all([first, second])
    expect(mocks.createTransfer).toHaveBeenCalledTimes(1)
  })

  test('a rejected required-field validation sends no write or misleading server failure toast', async () => {
    await open()
    await prepareForm()
    wrapper.vm.transferFormRef.validate = vi.fn().mockRejectedValue({ from_location_id: [{ message: '请选择源库位' }] })
    await wrapper.vm.submitTransferForm()
    expect(mocks.createTransfer).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
    expect(wrapper.vm.transferDialogVisible).toBe(true)
    expect(wrapper.vm.submitting).toBe(false)
  })

  test('a failed statistics request never invents global counts from the current page', async () => {
    await open()
    const prior = { total: 400, draft: 50, pendingCount: 25, approvedCount: 15, completedCount: 300, cancelledCount: 10 }
    wrapper.vm.transferStats = prior
    mocks.transferStats.mockRejectedValueOnce(new Error('统计不可用'))
    await wrapper.vm.loadTransferStats()
    expect(wrapper.vm.transferStats).toEqual(prior)
    expect(wrapper.vm.statisticsError).toBeTruthy()
    await nextTick()
    expect(wrapper.findAll('.stat-value').every(card => card.text() === '—')).toBe(true)
  })
})

describe('read-only inventory transaction details', () => {
  test('uses the table source and supports previous/next for records identified by transaction number', async () => {
    wrapper = mount(InventoryTransaction, { global })
    await flushPromises()
    wrapper.vm.showTransactionDetail(wrapper.vm.transactionList[0])
    await nextTick()
    expect(detailDialog().props('detailSource')).toBeTruthy()
    expect(detailDialog().props('detailRecord').transactionNo).toBe('IT-1')
    expect(currentActions().exists()).toBe(false)
    expect(buttonNamed('上一条').attributes('disabled')).toBeDefined()
    await buttonNamed('下一条').trigger('click')
    expect(wrapper.vm.currentTransaction.transactionNo).toBe('IT-2')
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    expect(mocks.transactions).toHaveBeenCalledTimes(1)
  })

  test('blocks record switching during a list refresh', async () => {
    wrapper = mount(InventoryTransaction, { global })
    await flushPromises()
    wrapper.vm.showTransactionDetail(wrapper.vm.transactionList[0])
    await nextTick()
    wrapper.vm.loading = true
    await nextTick()
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    wrapper.vm.handleViewNext()
    expect(wrapper.vm.currentTransaction.transactionNo).toBe('IT-1')
  })
})
