import { defineComponent, ref } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, afterEach, expect, test, vi } from 'vitest'
import { usePurchaseOrderActions } from '@/views/purchase/composables/usePurchaseOrderActions'
import { useOrderActions } from '@/views/sales/composables/useOrderActions'

const mocks = vi.hoisted(() => ({
  purchase: { getOrder: vi.fn(), getOrderRequisition: vi.fn(), updateOrderStatus: vi.fn(), deleteOrder: vi.fn(), receiveOrderWithInspection: vi.fn(), batchUpdateOrderStatus: vi.fn() },
  sales: { getOrder: vi.fn(), updateOrderStatus: vi.fn(), lockOrder: vi.fn(), unlockOrder: vi.fn() },
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn(), info: vi.fn() },
  confirm: vi.fn(), prompt: vi.fn(), refresh: vi.fn(),
}))
vi.mock('@/api', () => ({ purchaseApi: mocks.purchase, salesApi: mocks.sales }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm, prompt: mocks.prompt, alert: vi.fn() } }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('@/services/axiosInstance', () => ({ api: {}, fastApi: {} }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({}) }))
vi.mock('@/utils/requestOptimizer', () => ({ clearAllRequestCaches: vi.fn() }))
vi.mock('@/composables/useInventoryCheck', () => ({ checkInventory: vi.fn().mockResolvedValue([]) }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const rows = () => [1, 2].map(id => ({ id, orderNo: `O${id}`, supplierId: 9, totalAmount: 30, status: 'draft' }))
const detail = id => ({ data: { id, orderNo: `O${id}`, supplierId: 9, status: 'draft', items: [
  { id: id * 10, materialId: id + 30, quantity: 10, receivedQuantity: 0, price: 3 },
] } })
let wrapper
function openPurchase() {
  wrapper = mount(defineComponent({
    setup() { const orders = ref(rows()); return { ...usePurchaseOrderActions(mocks.refresh, orders), orders } },
    template: `<div>
      <button class="view1" @click="viewOrder(1)">单一</button><button class="view2" @click="viewOrder(2)">单二</button>
      <button class="receive1" @click="openReceiveDialog(orders[0])">到货一</button><button class="receive2" @click="openReceiveDialog(orders[1])">到货二</button>
      <button class="submit" @click="updateStatus(1, 'pending')">提交</button>
      <button class="delete" @click="deleteOrder(1)">删除</button>
      <button class="receive" @click="confirmReceive">确认到货</button><button class="batch" @click="handleBatchSubmit">批量</button>
      <span class="detail">{{ viewData.orderNo }}</span><span class="source">{{ receiveForm.orderNo }}</span>
    </div>`,
  }))
}
function openSales() {
  wrapper = mount(defineComponent({
    setup() { const orders = ref(rows()); return { ...useOrderActions(mocks.refresh, orders), orders } },
    template: `<div>
      <button class="view1" @click="handleView(orders[0])">单一</button><button class="view2" @click="handleView(orders[1])">单二</button>
      <button class="cancel" @click="handleCancel(orders[0])">取消</button><button class="lock" @click="handleLock(orders[0])">锁定</button>
      <button class="unlock" @click="handleUnlock(orders[0])">解锁</button><span class="detail">{{ currentOrder?.orderNo }}</span>
    </div>`,
  }))
}
beforeEach(() => {
  vi.clearAllMocks()
  Object.values(mocks.purchase).forEach(mock => mock.mockReset())
  Object.values(mocks.sales).forEach(mock => mock.mockReset())
  mocks.confirm.mockReset().mockResolvedValue(undefined)
  mocks.prompt.mockReset().mockResolvedValue({ value: '原因' })
  mocks.refresh.mockReset().mockResolvedValue(undefined)
  mocks.purchase.getOrder.mockImplementation(async id => detail(id))
  mocks.purchase.updateOrderStatus.mockResolvedValue({ data: {} })
  mocks.purchase.receiveOrderWithInspection.mockResolvedValue({ data: { successCount: 1 } })
  mocks.sales.lockOrder.mockResolvedValue({ data: {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

test.each(['purchase', 'sales'])('%s detail ignores late responses and preserves loaded content after a failed switch', async kind => {
  const older = deferred(), newer = deferred()
  const api = kind === 'purchase' ? mocks.purchase : mocks.sales
  api.getOrder.mockReset().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  if (kind === 'purchase') openPurchase(); else openSales()
  await wrapper.find('.view1').trigger('click')
  await wrapper.find('.view2').trigger('click')
  older.resolve(detail(1))
  await flushPromises()
  expect(wrapper.find('.detail').text()).toBe('')
  expect(kind === 'purchase' ? wrapper.vm.detailLoading : wrapper.vm.detailsLoading).toBe(true)
  newer.resolve(detail(2))
  await flushPromises()
  expect(wrapper.find('.detail').text()).toBe('O2')
  expect(kind === 'purchase' ? wrapper.vm.detailLoading : wrapper.vm.detailsLoading).toBe(false)
  api.getOrder.mockRejectedValueOnce(new Error('读取失败'))
  await wrapper.find('.view1').trigger('click')
  await flushPromises()
  expect(wrapper.find('.detail').text()).toBe('O2')
})

test.each(['purchase', 'sales'])('%s closing a detail invalidates its pending response and error', async kind => {
  const older = deferred()
  const api = kind === 'purchase' ? mocks.purchase : mocks.sales
  api.getOrder.mockReturnValueOnce(older.promise)
  if (kind === 'purchase') openPurchase(); else openSales()
  await wrapper.find('.view1').trigger('click')
  if (kind === 'purchase') wrapper.vm.viewDialogVisible = false; else wrapper.vm.detailsVisible = false
  older.reject(new Error('迟到错误'))
  await flushPromises()
  expect(mocks.message.error).not.toHaveBeenCalled()
  expect(wrapper.find('.detail').text()).toBe('')
})

test('purchase submit locks before confirmation, prevents cross actions, releases on close and refreshes success once', async () => {
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  openPurchase()
  await wrapper.find('.submit').trigger('click')
  await flushPromises()
  await wrapper.find('.submit').trigger('click')
  await wrapper.find('.delete').trigger('click')
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  expect(mocks.purchase.getOrder).toHaveBeenCalledTimes(1)
  expect(mocks.purchase.deleteOrder).not.toHaveBeenCalled()
  confirmation.reject('close')
  await flushPromises()
  expect(wrapper.vm.actionLoadingId).toBeNull()
  expect(mocks.message.error).not.toHaveBeenCalled()
  expect(mocks.refresh).not.toHaveBeenCalled()
  await wrapper.find('.submit').trigger('click')
  await flushPromises()
  expect(mocks.purchase.updateOrderStatus).toHaveBeenCalledExactlyOnceWith(1, 'pending')
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
})

test('purchase receive source ignores late reads and duplicate submission; failure retains quantities for retry', async () => {
  const older = deferred(), newer = deferred(), save = deferred()
  mocks.purchase.getOrder.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  openPurchase()
  await wrapper.find('.receive1').trigger('click')
  await wrapper.find('.receive2').trigger('click')
  newer.resolve(detail(2)); await flushPromises()
  older.resolve(detail(1)); await flushPromises()
  expect(wrapper.find('.source').text()).toBe('O2')
  wrapper.vm.receiveForm.items[0].receiveQuantity = 4
  mocks.purchase.receiveOrderWithInspection.mockReturnValueOnce(save.promise)
  await wrapper.find('.receive').trigger('click')
  await wrapper.find('.receive').trigger('click')
  await wrapper.find('.receive1').trigger('click')
  expect(mocks.purchase.receiveOrderWithInspection).toHaveBeenCalledExactlyOnceWith(2, [{ materialId: 32, orderItemId: 20, receiveQuantity: 4 }], expect.any(String))
  const attemptKey = mocks.purchase.receiveOrderWithInspection.mock.calls[0][2]
  expect(mocks.purchase.getOrder).toHaveBeenCalledTimes(2)
  save.reject(new Error('保存失败')); await flushPromises()
  expect(wrapper.vm.receiveDialogVisible).toBe(true)
  expect(wrapper.vm.receiveForm.items[0].receiveQuantity).toBe(4)
  expect(wrapper.vm.actionLoadingId).toBeNull()
  await wrapper.find('.receive').trigger('click'); await flushPromises()
  expect(mocks.purchase.receiveOrderWithInspection).toHaveBeenCalledTimes(2)
  expect(mocks.purchase.receiveOrderWithInspection.mock.calls[1][2]).toBe(attemptKey)
  expect(wrapper.vm.receiveDialogVisible).toBe(false)
})

test('arrival attempts are independent per order, preserve failed payload keys and allow new partial arrivals', async () => {
  openPurchase()
  const items = [{ materialId: 31, orderItemId: 10, receiveQuantity: 2 }]
  mocks.purchase.receiveOrderWithInspection.mockRejectedValueOnce(new Error('响应中断'))
  await expect(wrapper.vm.submitPurchaseArrival(1, items)).rejects.toThrow('响应中断')
  const firstKey = mocks.purchase.receiveOrderWithInspection.mock.calls[0][2]
  await wrapper.vm.submitPurchaseArrival(2, [{ materialId: 32, receiveQuantity: 2 }])
  await wrapper.vm.submitPurchaseArrival(1, items)
  expect(mocks.purchase.receiveOrderWithInspection.mock.calls[2][2]).toBe(firstKey)
  expect(mocks.purchase.receiveOrderWithInspection.mock.calls[1][2]).not.toBe(firstKey)
  await wrapper.vm.submitPurchaseArrival(1, items)
  expect(mocks.purchase.receiveOrderWithInspection.mock.calls[3][2]).not.toBe(firstKey)
})

test('purchase batch snapshots confirmed IDs and prevents a second confirmation', async () => {
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  mocks.purchase.batchUpdateOrderStatus.mockResolvedValue({ data: { successCount: 1 } })
  openPurchase()
  wrapper.vm.selectedOrders = [rows()[0]]
  await wrapper.find('.batch').trigger('click')
  wrapper.vm.selectedOrders = [rows()[1]]
  await wrapper.find('.batch').trigger('click')
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  confirmation.resolve(); await flushPromises()
  expect(mocks.purchase.batchUpdateOrderStatus).toHaveBeenCalledExactlyOnceWith([1], 'pending')
  expect(wrapper.vm.batchLoading).toBe(false)
})

test('purchase requisition late response cannot replace a newer requisition', async () => {
  const older = deferred(), newer = deferred()
  mocks.purchase.getOrderRequisition.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  openPurchase()
  const first = wrapper.vm.viewRequisition(1), second = wrapper.vm.viewRequisition(2)
  newer.resolve({ data: { id: 2, materials: [] } }); await second
  older.resolve({ data: { id: 1, materials: [] } }); await first
  expect(wrapper.vm.requisitionViewData.id).toBe(2)
})

test.each(['cancel', 'lock', 'unlock'])('sales %s locks before confirmation and releases on close for retry', async action => {
  const confirmation = deferred()
  const dialog = action === 'lock' ? mocks.prompt : mocks.confirm
  dialog.mockReturnValueOnce(confirmation.promise)
  openSales()
  await wrapper.find(`.${action}`).trigger('click')
  await wrapper.find(`.${action}`).trigger('click')
  await wrapper.find(action === 'cancel' ? '.lock' : '.cancel').trigger('click')
  expect(dialog).toHaveBeenCalledTimes(1)
  expect(wrapper.vm.actionLoadingId).toBe(1)
  confirmation.reject('close'); await flushPromises()
  expect(wrapper.vm.actionLoadingId).toBeNull()
  expect(mocks.message.error).not.toHaveBeenCalled()
  await wrapper.find(`.${action}`).trigger('click'); await flushPromises()
  const write = action === 'cancel' ? mocks.sales.updateOrderStatus : action === 'lock' ? mocks.sales.lockOrder : mocks.sales.unlockOrder
  expect(write).toHaveBeenCalledTimes(1)
  expect(mocks.refresh).toHaveBeenCalledTimes(1)
  expect(wrapper.vm.actionLoadingId).toBeNull()
})

test('business success with refresh failure stays successful and releases the purchase action', async () => {
  mocks.refresh.mockRejectedValueOnce(new Error('刷新失败'))
  openPurchase()
  await wrapper.find('.submit').trigger('click'); await flushPromises()
  expect(mocks.message.success).toHaveBeenCalled()
  expect(mocks.message.error).not.toHaveBeenCalled()
  expect(mocks.message.warning).toHaveBeenCalledWith('操作已成功，列表刷新失败，请手动刷新页面')
  expect(wrapper.vm.actionLoadingId).toBeNull()
})

test.each(['purchase', 'sales'])('%s successful actions reload the open detail with its new status and amount', async kind => {
  const api = mocks[kind]
  let status = 'draft', amount = 30
  api.getOrder.mockImplementation(async id => ({ data: { ...detail(id).data, status, totalAmount: amount } }))
  api.updateOrderStatus.mockImplementation(async () => {
    status = kind === 'purchase' ? 'pending' : 'cancelled'
    amount = 45
    return { data: { status } }
  })
  if (kind === 'purchase') openPurchase(); else openSales()
  await wrapper.find('.view1').trigger('click'); await flushPromises()
  await wrapper.find(kind === 'purchase' ? '.submit' : '.cancel').trigger('click'); await flushPromises()
  const current = kind === 'purchase' ? wrapper.vm.viewData : wrapper.vm.currentOrder
  expect(current.status).toBe(kind === 'purchase' ? 'pending' : 'cancelled')
  expect(current.totalAmount).toBe(45)
  expect(mocks.refresh).toHaveBeenCalledOnce()
})

test.each(['purchase', 'sales'])('%s a detail switched during refresh is not replaced by the prior action', async kind => {
  const refresh = deferred(), api = mocks[kind]
  mocks.refresh.mockReturnValueOnce(refresh.promise)
  api.getOrder.mockImplementation(async id => detail(id))
  api.updateOrderStatus.mockResolvedValue({ data: {} })
  if (kind === 'purchase') openPurchase(); else openSales()
  await wrapper.find('.view1').trigger('click'); await flushPromises()
  await wrapper.find(kind === 'purchase' ? '.submit' : '.cancel').trigger('click'); await flushPromises()
  await wrapper.find('.view2').trigger('click'); await flushPromises()
  refresh.resolve(); await flushPromises()
  const current = kind === 'purchase' ? wrapper.vm.viewData : wrapper.vm.currentOrder
  expect(current.id).toBe(2)
  expect(wrapper.find('.detail').text()).toBe('O2')
})
