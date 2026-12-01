import { reactive } from 'vue'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import OrderDetail from '@/views/purchase/OrderDetail.vue'

const mocks = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), delete: vi.fn(), toast: vi.fn(), confirm: vi.fn(), push: vi.fn(), back: vi.fn() }))
vi.mock('@/api/client', () => ({ default: { get: mocks.get, put: mocks.put, delete: mocks.delete } }))
vi.mock('@/api/modules/baseData', () => ({ baseDataApi: {} }))
vi.mock('@/api', async () => ({ purchaseApi: (await import('@/api/modules/purchase')).purchaseApi }))
vi.mock('vant', async original => ({ ...await original(), showToast: mocks.toast, showConfirmDialog: mocks.confirm }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: mocks.push, back: mocks.back }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper, route, records, approval
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  route = reactive({ params: { id: '1' } })
  records = {
    1: { id: 1, orderNo: 'PO1', status: 'draft', supplierId: 9, supplierName: '供应商一', totalAmount: 100, items: [{ id: 11, materialName: '物料一', quantity: 10, unitPrice: 10, totalPrice: 100 }] },
    2: { id: 2, orderNo: 'PO2', status: 'draft', supplierId: 10, supplierName: '供应商二', totalAmount: 200, items: [{ id: 12, materialName: '物料二', quantity: 10, unitPrice: 20, totalPrice: 200 }] },
  }
  approval = { id: 88, businessType: 'purchase_order', businessId: 1 }
  mocks.get.mockImplementation(async url => ({ data: url === '/workflow/business' ? approval : { ...records[url.split('/').at(-1)] } }))
  mocks.put.mockImplementation(async (url, data) => {
    records[url.split('/').at(-2)].status = data.status
    return { data: {} }
  })
  mocks.confirm.mockResolvedValue(undefined)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
async function open() {
  wrapper = mount(OrderDetail, {
    global: { directives: { permission: (el, binding) => { el.dataset.permission = binding.value } } },
  })
  await flushPromises()
}
async function click(label) {
  const button = wrapper.findAll('button').find(item => item.text() === label)
  expect(button).toBeDefined()
  await button.trigger('click')
}

test('pending order opens its real workflow instance and never sends direct approval or rejection statuses', async () => {
  records[1].status = 'pending'
  await open()
  expect(wrapper.text()).toContain('查看审批流程')
  expect(wrapper.text()).not.toMatch(/批准订单|驳回/)
  const read = deferred()
  mocks.get.mockReturnValueOnce(read.promise)
  await click('查看审批流程')
  await wrapper.vm.openApproval()
  expect(mocks.get).toHaveBeenLastCalledWith('/workflow/business', { params: { businessType: 'purchase_order', businessId: 1 } })
  expect(mocks.get).toHaveBeenCalledTimes(2)
  read.resolve({ data: approval }); await flushPromises()
  expect(mocks.push).toHaveBeenCalledExactlyOnceWith({ path: '/workflow/approvals', query: { instanceId: '88' } })
  expect(mocks.put).not.toHaveBeenCalled()
  expect(mocks.confirm).not.toHaveBeenCalled()
})

test.each([null, { id: 88, businessId: 2 }, { id: 88, businessType: 'sales_order' }])('missing or mismatched approval %j keeps the order available', async instance => {
  records[1].status = 'pending'
  approval = instance
  await open()
  await click('查看审批流程'); await flushPromises()
  expect(mocks.push).not.toHaveBeenCalled()
  expect(mocks.toast).toHaveBeenCalled()
  expect(wrapper.vm.actionLoading).toBe(false)
  expect(wrapper.text()).toContain('PO1')
})

test('submit uses submit permission, locks through confirmation, treats close as cancellation and permits retry', async () => {
  await open()
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  expect(wrapper.findAll('button').find(item => item.text() === '提交审批').attributes('data-permission')).toBe('purchase:orders:submit')
  await click('提交审批')
  await wrapper.vm.submitForApproval()
  await wrapper.vm.deleteOrder()
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  expect(mocks.put).not.toHaveBeenCalled()
  confirmation.reject('close'); await flushPromises()
  expect(mocks.toast).not.toHaveBeenCalled()
  expect(wrapper.vm.actionLoading).toBe(false)
  await click('提交审批'); await flushPromises()
  expect(mocks.put).toHaveBeenCalledExactlyOnceWith('/purchase/orders/1/status', { status: 'pending' })
  expect(wrapper.text()).toContain('查看审批流程')
})

test('failed submit preserves the order, resets the lock and retries', async () => {
  await open()
  mocks.put.mockRejectedValueOnce({ response: { data: { message: '审批配置暂不可用' } } })
  await click('提交审批'); await flushPromises()
  expect(mocks.toast).toHaveBeenCalledWith('审批配置暂不可用')
  expect(wrapper.vm.actionLoading).toBe(false)
  expect(wrapper.text()).toContain('PO1')
  await click('提交审批'); await flushPromises()
  expect(mocks.put).toHaveBeenCalledTimes(2)
})

test.each(['submitForApproval', 'deleteOrder'])('route changes during %s confirmation cannot write another order', async action => {
  await open()
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  const running = wrapper.vm[action]()
  route.params.id = '2'; await flushPromises()
  expect(wrapper.text()).toContain('PO2')
  confirmation.resolve(); await running
  expect(mocks.put).not.toHaveBeenCalled()
  expect(mocks.delete).not.toHaveBeenCalled()
  expect(mocks.back).not.toHaveBeenCalled()
})

test('route detail loads ignore an older result and clear data after a failed new load', async () => {
  const older = deferred(), newer = deferred()
  mocks.get.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  wrapper = mount(OrderDetail, { global: { directives: { permission: () => {} } } })
  route.params.id = '2'; await flushPromises()
  older.resolve({ data: records[1] }); await flushPromises()
  expect(wrapper.vm.loading).toBe(true)
  expect(wrapper.text()).not.toContain('PO1')
  newer.resolve({ data: records[2] }); await flushPromises()
  expect(wrapper.text()).toContain('PO2')
  mocks.get.mockRejectedValueOnce(new Error('详情失败'))
  route.params.id = '1'; await flushPromises()
  expect(wrapper.text()).not.toContain('PO2')
  expect(wrapper.text()).toContain('采购订单不存在或已被删除')
})

test('draft order with zero price disables submission and shows amount hint', async () => {
  records[1] = {
    id: 1,
    orderNo: 'PO-ZERO',
    status: 'draft',
    supplierId: 9,
    supplierName: '供应商一',
    totalAmount: 0,
    items: [{ id: 11, materialName: '螺钉', quantity: 1000, unitPrice: 0, totalPrice: 0 }],
  }
  await open()
  const submitButton = wrapper.findAll('button').find(item => item.text() === '提交审批')
  expect(submitButton.attributes('disabled')).toBeDefined()
  expect(wrapper.text()).toContain('请先编辑订单并填写采购单价/金额后再提交审批')
  await wrapper.vm.submitForApproval()
  expect(mocks.put).not.toHaveBeenCalled()
})

test('late workflow response after route change cannot navigate to the old order approval', async () => {
  records[1].status = 'pending'
  await open()
  const read = deferred()
  mocks.get.mockReturnValueOnce(read.promise)
  await click('查看审批流程')
  route.params.id = '2'; await flushPromises()
  read.resolve({ data: approval }); await flushPromises()
  expect(mocks.push).not.toHaveBeenCalled()
  expect(wrapper.text()).toContain('PO2')
})
