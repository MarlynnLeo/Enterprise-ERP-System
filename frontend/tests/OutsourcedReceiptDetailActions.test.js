import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import OutsourcedReceipts from '@/views/purchase/OutsourcedReceipts.vue'
import ReceiptDialog from '@/views/purchase/ReceiptDialog.vue'
import BusinessTable from '@/components/common/BusinessTable.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import { permission } from '@/directives/permission'
import { runBatchOperation } from '@/utils/batchOperations'

const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), update: vi.fn(), error: vi.fn(), receive: vi.fn(), idempotencyKey: vi.fn(),
  allowed: true, records: [] }))
vi.mock('@/api/purchase', () => ({ purchaseApi: { outsourcedReceipts: {
  getList: mocks.list, getDetail: mocks.detail, updateStatus: mocks.update, receiveWithInspection: mocks.receive
} }, createIdempotencyKey: mocks.idempotencyKey }))
vi.mock('@/api/finance', () => ({ financeApi: { inventoryPostings: {
  getBySource: vi.fn(async () => ({ data: {} })),
  get: vi.fn(async () => ({ data: {} }))
} } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({
  hasPermission: () => mocks.allowed, hasChildPermission: () => false,
  permissionsLoaded: true, permissions: [], canViewInventoryApproval: true
}) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('@/composables/useInventoryPostingSourceLink', () => ({ useInventoryPostingSourceLink() {} }))
vi.mock('@/utils/optionLoaders', () => ({
  loadOutsourcedReceiptProcessingOptions: async () => [], searchOutsourcedReceiptProcessingOptions: async () => []
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: {
  success: vi.fn(), error: mocks.error, warning: vi.fn(), info: vi.fn()
} }))

const TableStub = defineComponent({
  name: 'ElTable', props: ['data'], emits: ['row-click', 'row-dblclick'],
  setup: (props, { emit }) => () => h('div', {}, (props.data || []).map(row => h('div', {
    'data-row-id': row.id,
    onClick: event => emit('row-click', row, { property: 'id' }, event),
    onDblclick: event => emit('row-dblclick', row, { property: 'id' }, event)
  }, row.receiptNo)))
})
const ButtonStub = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\', $event)"><slot /></button>' }
const SlotStub = { template: '<div><slot /></div>' }
const row = (id, status = id === 1 ? 'pending' : 'confirmed') => ({ id, status, processingId: id + 10,
  receiptNo: `RECEIPT-${id}`, processingNo: `PROCESS-${id}`, supplierName: `加工厂${id}`,
  arrivalRequired: false, approvalStatus: id === 2 ? 'rejected' : null })
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
beforeEach(() => {
  mocks.allowed = true
  mocks.records = [row(1), row(2)]
  mocks.error.mockClear()
  mocks.receive.mockReset().mockResolvedValue({ data: { successCount: 1 } })
  mocks.idempotencyKey.mockReset().mockImplementation(() => `arrival-key-${mocks.idempotencyKey.mock.calls.length}`)
  mocks.list.mockReset().mockImplementation(async () => ({ data: { list: mocks.records.map(item => ({ ...item })), total: mocks.records.length } }))
  mocks.detail.mockReset().mockImplementation(async id => {
    // These action flags are supplied by the list endpoint, not the detail endpoint.
    const { arrivalRequired: _arrivalRequired, approvalStatus: _approvalStatus, ...record } = mocks.records.find(item => item.id === id) || row(id)
    return { data: { ...record, items: [{ productId: 100 + id, productName: `成品${id}`, expectedQuantity: 2, actualQuantity: 0 }] } }
  })
  mocks.update.mockReset().mockImplementation(async (id, status) => {
    mocks.records = mocks.records.map(item => item.id === id ? { ...item, status } : item)
    return {}
  })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
const mountPage = async () => {
  const stubs = Object.fromEntries(['OutsourcedReceipts', 'ReceiptDialog'].flatMap(file => [...readFileSync(resolve(process.cwd(), `src/views/purchase/${file}.vue`), 'utf8')
    .matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true])))
  delete stubs.AppDialog
  delete stubs.BusinessTable
  wrapper = mount(OutsourcedReceipts, { global: {
    components: { BusinessTable, AppDialog },
    stubs: { ...stubs, ReceiptDialog: false, ElTable: TableStub, ElButton: ButtonStub,
      ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot /><slot name="footer" /></section>' },
      ElCard: SlotStub, ElIcon: SlotStub, ElForm: SlotStub, ElFormItem: SlotStub,
      ElDescriptions: SlotStub, ElDescriptionsItem: SlotStub, ElRow: SlotStub, ElCol: SlotStub,
      InventoryApprovalPanel: { name: 'InventoryApprovalPanel', props: ['sourceId'], emits: ['changed'], template: '<div />' }
    }, directives: { loading() {}, permission }
  } })
  await flushPromises()
}
const detail = () => wrapper.get('[data-dialog="查看委外入库单"]')
const button = (scope, label) => scope.findAll('button').find(item => item.text().trim() === label)
const open = async (id = 1) => {
  await wrapper.get(`.business-journal [data-row-id="${id}"]`).trigger('dblclick')
  await flushPromises()
  return detail()
}

describe('outsourced receipt list details', () => {
  test('a fully arrived receipt is skipped without blocking other selected receipts', async () => {
    await mountPage()
    mocks.detail.mockImplementation(async id => ({ data: {
      ...row(id, 'pending'), arrivalRequired: true,
      items: [{ productId: 100 + id, expectedQuantity: 2, arrivedQuantity: id === 1 ? 2 : 0 }]
    } }))
    const action = wrapper.vm.batchActions.find(item => item.key === 'arrive')
    const rows = await Promise.all([1, 2].map(id => action.prepare(row(id, 'pending'))))
    const results = await runBatchOperation({ rows, action })
    expect(results.map(result => result.status)).toEqual(['skipped', 'success'])
    expect(results[0].message).toContain('已全部到货')
    expect(mocks.receive).toHaveBeenCalledExactlyOnceWith(2, [{ productId: 102, receiveQuantity: 2 }], expect.any(String))
  })

  test('fractional outstanding quantities use the same decimal precision for batch and single arrival', async () => {
    await mountPage()
    mocks.detail.mockResolvedValue({ data: { ...row(1), items: [
      { productId: 101, expectedQuantity: 0.3, arrivedQuantity: 0.1 }
    ] } })
    const action = wrapper.vm.batchActions.find(item => item.key === 'arrive')
    const prepared = await action.prepare(row(1))
    expect(prepared.items[0]).toMatchObject({ pendingQuantity: 0.2, receiveQuantity: 0.2 })
    expect(action.maxQuantity(prepared.items[0])).toBe(prepared.items[0].receiveQuantity)
    await wrapper.vm.handleArrive(row(1))
    expect(wrapper.vm.arrivalForm.items[0]).toMatchObject({ pendingQuantity: 0.2, receiveQuantity: 0.2 })
    await wrapper.vm.confirmArrival()
    expect(mocks.receive).toHaveBeenCalledWith(1, [{ productId: 101, receiveQuantity: 0.2 }], expect.any(String))
  })

  test('single arrival rechecks quantities and permission and ignores repeated confirmation', async () => {
    await mountPage()
    await wrapper.vm.handleArrive(row(1))
    wrapper.vm.arrivalForm.items[0].receiveQuantity = 3
    await wrapper.vm.confirmArrival()
    expect(mocks.receive).not.toHaveBeenCalled()
    wrapper.vm.arrivalForm.items[0].receiveQuantity = 2
    mocks.allowed = false
    await wrapper.vm.confirmArrival()
    expect(mocks.receive).not.toHaveBeenCalled()
    mocks.allowed = true
    const pending = deferred()
    mocks.receive.mockReturnValueOnce(pending.promise)
    const saving = wrapper.vm.confirmArrival()
    await wrapper.vm.confirmArrival()
    expect(mocks.receive).toHaveBeenCalledTimes(1)
    pending.resolve({ data: { successCount: 1 } })
    await saving
  })

  test('reuses the same arrival attempt on uncertain failure and creates a fresh key after success', async () => {
    await mountPage()
    const action = wrapper.vm.batchActions.find(item => item.key === 'arrive')
    const record = { id: 1, items: [{ productId: 101, receiveQuantity: 2 }] }
    mocks.receive.mockRejectedValueOnce(new Error('响应连接断开'))
    await expect(action.execute(record)).rejects.toThrow('响应连接断开')
    await action.execute(record)
    expect(mocks.idempotencyKey).toHaveBeenCalledTimes(1)
    expect(mocks.receive.mock.calls.map(call => call[2])).toEqual(['arrival-key-1', 'arrival-key-1'])
    await action.execute(record)
    expect(mocks.receive.mock.calls[2][2]).toBe('arrival-key-2')
  })

  test('changes the arrival attempt when failed quantities are corrected and isolates each receipt', async () => {
    await mountPage()
    const action = wrapper.vm.batchActions.find(item => item.key === 'arrive')
    mocks.receive.mockRejectedValueOnce(new Error('数量已变化'))
    await expect(action.execute({ id: 1, items: [{ productId: 101, receiveQuantity: 2 }] })).rejects.toThrow()
    await action.execute({ id: 2, items: [{ productId: 102, receiveQuantity: 2 }] })
    await action.execute({ id: 1, items: [{ productId: 101, receiveQuantity: 1 }] })
    expect(mocks.receive.mock.calls.map(call => call[2])).toEqual(['arrival-key-1', 'arrival-key-2', 'arrival-key-3'])
    expect(mocks.receive).toHaveBeenLastCalledWith(1, [{ productId: 101, receiveQuantity: 1 }], 'arrival-key-3')
  })

  test('uses one navigation set and preserves state and approval actions without repeated view buttons', async () => {
    await mountPage()
    await open()
    expect(detail().findAll('button').filter(item => item.text() === '上一条')).toHaveLength(1)
    expect(button(detail(), '上一条').element.disabled).toBe(true)
    expect(button(detail(), '下一条').element.disabled).toBe(false)
    expect(button(detail(), '编辑')).toBeDefined()
    expect(button(detail(), '直接入库')).toBeDefined()
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(mocks.detail).toHaveBeenLastCalledWith(2)
    expect(detail().text()).toContain('RECEIPT-2')
    expect(button(detail(), '下一条').element.disabled).toBe(true)
    expect(button(detail(), '重新提交审批')).toBeDefined()
    expect(button(detail(), '完成入库')).toBeDefined()
    expect(button(detail(), '查看')).toBeUndefined()
    expect(button(detail(), '查看过账')).toBeUndefined()
  })

  test('blocks repeated navigation during loading and discards a closed request after reopening', async () => {
    await mountPage()
    await open()
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    await button(detail(), '下一条').trigger('click')
    expect(button(detail(), '上一条').element.disabled).toBe(true)
    expect(button(detail(), '下一条').element.disabled).toBe(true)
    expect(button(detail(), '编辑')).toBeUndefined()
    button(detail(), '下一条').element.click()
    expect(mocks.detail.mock.calls).toEqual([[1], [2]])
    await button(detail(), '关闭').trigger('click')
    await wrapper.vm.handleViewReceipt(row(1))
    await flushPromises()
    pending.resolve({ data: { ...row(2), receiptNo: 'STALE-RECEIPT', items: [] } })
    await flushPromises()
    expect(detail().text()).toContain('RECEIPT-1')
    expect(detail().text()).not.toContain('STALE-RECEIPT')
    expect(wrapper.findComponent(ReceiptDialog).vm.receiptForm.id).toBe(1)
  })

  test('failed switching preserves the displayed receipt and permits retrying the same target', async () => {
    await mountPage()
    await open()
    mocks.detail.mockRejectedValueOnce(new Error('detail failed'))
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(mocks.error).toHaveBeenCalledWith('获取入库单详情失败')
    expect(detail().text()).toContain('RECEIPT-1')
    expect(wrapper.findComponent(ReceiptDialog).vm.receiptForm.id).toBe(1)
    expect(button(detail(), '下一条').element.disabled).toBe(false)
    await button(detail(), '下一条').trigger('click')
    await flushPromises()
    expect(detail().text()).toContain('RECEIPT-2')
  })

  test('editing the current receipt removes navigation and record actions from the form', async () => {
    await mountPage()
    await open()
    await button(detail(), '编辑').trigger('click')
    await flushPromises()
    const form = wrapper.get('[data-dialog="编辑委外入库单"]')
    expect(wrapper.vm.selectedReceiptId).toBe(1)
    expect(wrapper.vm.receiptDialogMode).toBe('edit')
    expect(form.find('.app-dialog__navigation').exists()).toBe(false)
    expect(form.find('.app-dialog__record-actions').exists()).toBe(false)
    expect(wrapper.findComponent(ReceiptDialog).props('detailSource')).toBeNull()
  })

  test('status actions block repeated submissions and refresh the current receipt and available actions', async () => {
    await mountPage()
    await open()
    const pending = deferred()
    mocks.update.mockReturnValueOnce(pending.promise)
    await button(detail(), '直接入库').trigger('click')
    expect(button(detail(), '下一条').element.disabled).toBe(true)
    expect(button(detail(), '直接入库')).toBeUndefined()
    await wrapper.vm.updateReceiptStatus(row(1), 'confirmed')
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(1, 'confirmed')
    mocks.records[0] = { ...row(1), status: 'confirmed' }
    pending.resolve({})
    await flushPromises()
    expect(wrapper.findComponent(ReceiptDialog).vm.receiptForm.status).toBe('confirmed')
    expect(button(detail(), '直接入库')).toBeUndefined()
    expect(button(detail(), '完成入库')).toBeDefined()
    expect(mocks.detail.mock.calls).toEqual([[1], [1]])
  })

  test('keeps list-only arrival rules and closes read-only navigation before the arrival form opens', async () => {
    mocks.records[0].arrivalRequired = true
    await mountPage()
    await open()
    expect(wrapper.vm.receiptList[0].arrivalRequired).toBe(true)
    expect(button(detail(), '直接入库')).toBeUndefined()
    expect(button(detail(), '编辑')).toBeUndefined()
    await button(detail(), '到货').trigger('click')
    await flushPromises()
    expect(wrapper.vm.receiptDialogVisible).toBe(false)
    const arrival = wrapper.get('[data-dialog="确认到货"]')
    expect(arrival.find('.app-dialog__navigation').exists()).toBe(false)
    expect(wrapper.vm.arrivalForm.receiptId).toBe(1)
  })

  test('permission directives also hide denied mutations inside the detail toolbar', async () => {
    mocks.allowed = false
    await mountPage()
    await open()
    for (const label of ['编辑', '直接入库', '取消']) expect(button(detail(), label).isVisible()).toBe(false)
    expect(button(detail(), '下一条').isVisible()).toBe(true)
  })

  test('a receipt outside the loaded list does not inherit actions from incomplete detail flags', async () => {
    await mountPage()
    await wrapper.vm.handleViewReceipt({ id: 99 })
    await flushPromises()
    expect(detail().text()).toContain('RECEIPT-99')
    expect(detail().find('.app-dialog__record-actions').exists()).toBe(false)
    expect(detail().find('.app-dialog__navigation').exists()).toBe(false)
  })
})
