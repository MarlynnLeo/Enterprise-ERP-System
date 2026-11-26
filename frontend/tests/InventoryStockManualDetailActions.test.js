import { getExposedInstance } from './helpers/componentPublicInstance'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import InventoryStock from '@/views/inventory/InventoryStock.vue'
import ManualTransaction from '@/views/inventory/ManualTransaction.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import { ElForm, ElFormItem } from 'element-plus/es/components/form/index'

const mocks = vi.hoisted(() => ({
  stocks: vi.fn(), stockStats: vi.fn(), records: vi.fn(), batches: vi.fn(), purchases: vi.fn(), sales: vi.fn(),
  manualList: vi.fn(), manualDetail: vi.fn(), approve: vi.fn(), remove: vi.fn(),
  push: vi.fn(), confirm: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn()
}))
vi.mock('@/api', () => ({
  inventoryApi: {
    getStocks: mocks.stocks, getStockStatistics: mocks.stockStats,
    getMaterialRecords: mocks.records, getBatchInventory: mocks.batches,
    getPurchaseHistory: mocks.purchases, getSalesHistory: mocks.sales,
    getLocations: async () => ({ data: [] }), getManualTransactions: mocks.manualList,
    getManualTransaction: mocks.manualDetail, approveManualTransaction: mocks.approve,
    deleteManualTransaction: mocks.remove
  },
  baseDataApi: { getCategories: async () => ({ data: [] }) },
  systemApi: { getBusinessTypeDictionary: async () => ({ data: [] }) }
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: {}, realName: '经办人', hasPermission: () => true }) }))
vi.mock('@/utils/searchConfig', () => ({ searchMaterials: async () => [] }))
vi.mock('@/utils/optionLoaders', () => ({
  fetchAllOptionPages: async () => [],
  loadLocationOptions: async () => [],
}))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: mocks.push }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const adapter = defineComponent({
  name: 'BusinessTable', props: ['data', 'loading', 'rowKey'],
  setup(props, { slots, expose }) {
    const keyOf = row => typeof props.rowKey === 'function' ? props.rowKey(row) : row?.id
    const record = row => row == null ? null : props.data.find(item => String(keyOf(item)) === String(keyOf(row))) || row
    expose({
      getDetailRecord: record, getDetailKey: keyOf,
      hasRecordActions: () => Boolean(slots.actions),
      renderRecordActions: row => props.loading ? null : slots.actions?.({ row: record(row) }),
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
  components: { AppDialog, BusinessTable: adapter },
  directives: { loading: () => {}, permission: () => {} },
  stubs: {
    PageHeader: true, FinanceQueryCard: true, EmptyState: true, InventoryApprovalPanel: true,
    InventoryStockAdd: true, ElCard: slot, ElRow: slot, ElCol: slot, ElTabs: slot, ElTabPane: slot,
    ElDescriptions: slot, ElDescriptionsItem: slot, ElTag: slot, ElIcon: true,
    ElDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot /><slot name="footer" /></section>' },
    ElButton: button, ElDropdown: true, ElDropdownMenu: true, ElDropdownItem: true,
    ElTable: true, ElTableColumn: true, ElPagination: true, ElCollapse: true, ElCollapseItem: true,
    ElForm: true, ElFormItem: true, ElInput: true, ElSelect: true, ElOption: true,
    ElDatePicker: true, ElInputNumber: true, ElTooltip: true, ElAlert: true, ElDivider: true
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
let stockRows
let manualRows
const actions = () => wrapper.find('.app-dialog__record-actions')
const buttonNamed = text => wrapper.findAll('button').find(button => button.text() === text)
const dialog = title => wrapper.findAllComponents(AppDialog).find(item => item.props('title') === title)
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  stockRows = [
    { materialId: 10, materialCode: 'M-10', materialName: '低库存物料', locationId: 1, quantity: 1, minStock: 2 },
    { materialId: 10, materialCode: 'M-10', materialName: '低库存物料', locationId: 2, quantity: 8, minStock: 2 }
  ]
  manualRows = [
    { id: 1, transactionNo: 'MT-1', approvalStatus: 'pending', items: [] },
    { id: 2, transactionNo: 'MT-2', approvalStatus: 'pending', items: [] }
  ]
  mocks.stocks.mockImplementation(async () => ({ data: { list: structuredClone(stockRows), total: 2 } }))
  mocks.stockStats.mockResolvedValue({ data: {} })
  mocks.records.mockImplementation(async (materialId, { locationId }) => ({ data: [{ materialId, locationId, documentNo: `DOC-${locationId}` }] }))
  mocks.batches.mockImplementation(async ({ materialId, locationId }) => ({ data: [{ materialId, locationId, batchNumber: `B-${locationId}` }] }))
  mocks.purchases.mockResolvedValue({ data: { list: [{ receiptNo: 'PR-1' }], total: 1 } })
  mocks.sales.mockResolvedValue({ data: { list: [{ outboundNo: 'SO-1' }], total: 1 } })
  mocks.manualList.mockImplementation(async () => ({ data: { items: structuredClone(manualRows), total: 2 } }))
  mocks.manualDetail.mockImplementation(async transactionNo => ({ data: structuredClone(manualRows.find(row => row.transactionNo === transactionNo)) }))
  mocks.confirm.mockResolvedValue()
  mocks.remove.mockResolvedValue({ data: {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

test('validates exchange material, quantity and cost fields before submission', async () => {
  wrapper = mount(ManualTransaction, {
    global: {
      ...global,
      components: { ...global.components, ElForm, ElFormItem },
      stubs: { ...global.stubs, ElForm: false, ElFormItem: false }
    }
  })
  await flushPromises()
  wrapper.vm.exchangeDialogVisible = true
  Object.assign(wrapper.vm.exchangeForm, { transactionDate: '2026-10-25', remark: '更换规格' })
  await nextTick()
  const exchangeDialog = dialog('物料调货')
  expect(exchangeDialog.props('mode')).toBe('form')
  const form = exchangeDialog.findComponent(ElForm)
  const missing = await getExposedInstance(form).validate().catch(errors => errors)
  expect(Object.keys(missing).sort()).toEqual([
    'issue_material_id', 'issue_quantity', 'return_material_id', 'return_quantity', 'return_unit_cost'
  ])

  Object.assign(wrapper.vm.exchangeForm, {
    return_material_id: 10, return_quantity: 2, return_unit_cost: 0,
    issue_material_id: 20, issue_quantity: 2
  })
  await nextTick()
  const invalidCost = await getExposedInstance(form).validate().catch(errors => errors)
  expect(Object.keys(invalidCost)).toEqual(['return_unit_cost'])
  wrapper.vm.exchangeForm.return_unit_cost = 1.25
  await nextTick()
  await expect(getExposedInstance(form).validate()).resolves.toBe(true)
})

describe('stock detail source and parallel lookups', () => {
  const open = async () => {
    wrapper = mount(InventoryStock, { global })
    await flushPromises()
    await wrapper.vm.handleViewDetail(wrapper.vm.tableData[0])
    await nextTick()
  }

  test('shows the displayed stock action and navigates by material plus location', async () => {
    await open()
    expect(dialog('库存明细').props('detailSource')).toBeTruthy()
    expect(actions().text()).toContain('申购')
    expect(actions().text()).not.toContain('查看详情')
    wrapper.vm.currentBatchFilter = 'B-1'
    wrapper.vm.purchasePagination.currentPage = 5
    await buttonNamed('下一条').trigger('click')
    await flushPromises()
    expect(wrapper.vm.currentDetail.locationId).toBe(2)
    expect(actions().text()).not.toContain('申购')
    expect(wrapper.vm.currentBatchFilter).toBe('')
    expect(wrapper.vm.purchasePagination.currentPage).toBe(1)
    expect(wrapper.vm.batchInventory[0].locationId).toBe(2)
  })

  test('uses the displayed record when applying for purchase and closes its details', async () => {
    await open()
    await buttonNamed('申购').trigger('click')
    expect(mocks.push).toHaveBeenCalledWith(expect.objectContaining({
      path: '/purchase/requisitions', query: expect.objectContaining({ materialId: 10, current_stock: 1 })
    }))
    expect(wrapper.vm.detailDialogVisible).toBe(false)
    expect(wrapper.vm.currentDetail.materialId).toBe(10)
  })

  test('combines the checked low-stock materials into one editable purchase request', async () => {
    await open()
    wrapper.vm.handleBatchQuickPurchase([
      stockRows[0],
      { ...stockRows[0], locationId: 3, quantity: 0.5 },
      stockRows[1],
      { materialId: 20, materialCode: 'M-20', materialName: '第二物料', quantity: 2, minStock: 6, unit: '件' }
    ])
    expect(mocks.push).toHaveBeenCalledTimes(1)
    const target = mocks.push.mock.calls[0][0]
    expect(target.path).toBe('/purchase/requisitions')
    expect(target.query.source).toBe('quick_purchase')
    expect(JSON.parse(target.query.materials)).toEqual([
      { materialId: 10, materialCode: 'M-10', materialName: '低库存物料', quantity: 2.5, unit: '' },
      { materialId: 20, materialCode: 'M-20', materialName: '第二物料', quantity: 4, unit: '件' }
    ])
    expect(wrapper.vm.detailDialogVisible).toBe(false)
  })

  test.each(['resolve', 'reject'])('ignores every old parallel %s after close and immediate reopen', async settle => {
    await open()
    const old = [deferred(), deferred(), deferred(), deferred()]
    mocks.records.mockReturnValueOnce(old[0].promise)
    mocks.batches.mockReturnValueOnce(old[1].promise)
    mocks.purchases.mockReturnValueOnce(old[2].promise)
    mocks.sales.mockReturnValueOnce(old[3].promise)
    const request = wrapper.vm.handleViewDetail(wrapper.vm.tableData[0])
    wrapper.vm.detailDialogVisible = false
    expect(wrapper.vm.detailLoading).toBe(false)
    expect(wrapper.vm.purchaseLoading).toBe(false)
    expect(wrapper.vm.salesLoading).toBe(false)
    await wrapper.vm.handleViewDetail(wrapper.vm.tableData[1])
    old.forEach(pending => pending[settle](settle === 'resolve' ? { data: [{ stale: true }] } : new Error('旧记录失败')))
    await request
    expect(wrapper.vm.currentDetail.locationId).toBe(2)
    expect(wrapper.vm.detailRecords[0].locationId).toBe(2)
    expect(wrapper.vm.batchInventory[0].locationId).toBe(2)
    expect(wrapper.vm.purchaseHistory).toEqual([{ receiptNo: 'PR-1' }])
    expect(wrapper.vm.salesHistory).toEqual([{ outboundNo: 'SO-1' }])
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('retains the newest history page and its loading indicator when older pagination finishes', async () => {
    await open()
    const first = deferred(), second = deferred()
    mocks.purchases.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    wrapper.vm.purchasePagination.currentPage = 2
    const request1 = wrapper.vm.loadPurchaseHistory(10)
    wrapper.vm.purchasePagination.currentPage = 3
    const request2 = wrapper.vm.loadPurchaseHistory(10)
    first.resolve({ data: { list: [{ receiptNo: 'OLD' }], total: 10 } })
    await request1
    expect(wrapper.vm.purchaseLoading).toBe(true)
    second.resolve({ data: { list: [{ receiptNo: 'NEW' }], total: 11 } })
    await request2
    expect(wrapper.vm.purchaseHistory).toEqual([{ receiptNo: 'NEW' }])
    expect(wrapper.vm.purchasePagination.total).toBe(11)
  })
})

describe('manual transaction current record actions', () => {
  const open = async () => {
    wrapper = mount(ManualTransaction, { global })
    await flushPromises()
    await wrapper.vm.handleView(wrapper.vm.tableData[0])
    await nextTick()
  }

  test('reuses approval and deletion actions and refreshes them after approval', async () => {
    await open()
    expect(dialog('出入库单详情').props('detailSource')).toBeTruthy()
    expect(actions().text()).toContain('审核')
    expect(actions().text()).toContain('删除')
    expect(actions().text()).not.toContain('查看详情')
    await buttonNamed('审核').trigger('click')
    expect(wrapper.vm.approvalForm.transactionNo).toBe('MT-1')
    expect(buttonNamed('下一条').attributes('disabled')).toBeDefined()
    mocks.approve.mockImplementation(async () => { manualRows[0].approvalStatus = 'approved'; return { data: {} } })
    await wrapper.vm.handleApproveConfirm()
    await nextTick()
    expect(mocks.approve).toHaveBeenCalledWith(1, { action: 'approve', remark: '' })
    expect(wrapper.vm.currentRecord.approvalStatus).toBe('approved')
    expect(actions().text()).not.toContain('审核')
    expect(actions().text()).not.toContain('删除')
    expect(buttonNamed('下一条').attributes('disabled')).toBeUndefined()
  })

  test('closes and clears a deleted current transaction', async () => {
    await open()
    await wrapper.vm.handleDelete(wrapper.vm.currentRecord)
    expect(mocks.remove).toHaveBeenCalledWith('MT-1')
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.currentRecord.transactionNo).toBe('MT-1')
  })

  test.each(['resolve', 'reject'])('ignores an old detail %s after synchronous close and reopen', async settle => {
    await open()
    const old = deferred()
    mocks.manualDetail.mockReturnValueOnce(old.promise)
    const request = wrapper.vm.handleView(wrapper.vm.tableData[1])
    await nextTick()
    expect(actions().exists()).toBe(false)
    wrapper.vm.viewDialogVisible = false
    expect(wrapper.vm.viewLoading).toBe(false)
    await wrapper.vm.handleView(wrapper.vm.tableData[0])
    old[settle](settle === 'resolve' ? { data: manualRows[1] } : new Error('旧记录失败'))
    await request
    expect(wrapper.vm.currentRecord.transactionNo).toBe('MT-1')
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('blocks navigation during approval and invalidates pending details when a cached page leaves', async () => {
    const visible = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, {
      default: () => visible.value ? h(ManualTransaction) : null
    }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(ManualTransaction).vm
    await vm.handleView(vm.tableData[0])
    vm.handleApprove(vm.currentRecord)
    vm.handleViewNext()
    expect(vm.currentRecord.transactionNo).toBe('MT-1')
    vm.approvalDialogVisible = false
    const pending = deferred()
    mocks.manualDetail.mockReturnValueOnce(pending.promise)
    const request = vm.handleView(vm.tableData[1])
    visible.value = false
    await nextTick()
    expect(vm.viewLoading).toBe(false)
    pending.resolve({ data: manualRows[1] })
    await request
    expect(vm.currentRecord.transactionNo).toBe('MT-1')
    expect(vm.viewDialogVisible).toBe(false)
  })
})
