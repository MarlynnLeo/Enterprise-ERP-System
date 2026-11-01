import { reactive, ref } from 'vue'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import PurchaseOrders from '@/views/purchase/PurchaseOrders.vue'
import { runBatchOperation } from '@/utils/batchOperations'

const mocks = vi.hoisted(() => ({
  route: null, view: vi.fn(), list: vi.fn(), profile: vi.fn(), operators: vi.fn(),
  suppliers: vi.fn(), settings: vi.fn(), orderDetail: vi.fn(), arrival: vi.fn(),
}))
vi.mock('vue-router', () => ({ useRoute: () => mocks.route }))
vi.mock('@/api', () => ({ purchaseApi: { getOrders: mocks.list, getOrder: mocks.orderDetail } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true, fetchUserProfile: mocks.profile }) }))
vi.mock('@/utils/optionLoaders', () => ({ loadUserListOptions: mocks.operators }))
vi.mock('@/composables/useBusinessApproval', () => ({ useBusinessApproval: () => ({ approvalDialog: { visible: false, row: null } }) }))
vi.mock('@/views/purchase/composables/usePurchaseOrderForm', () => ({ usePurchaseOrderForm: () => ({
  financeStore: { loadSettings: mocks.settings }, suppliers: ref([]), filteredSuppliers: ref([]),
  orderDialog: reactive({ visible: false }), orderForm: reactive({ items: [] }), loadSuppliers: mocks.suppliers,
}) }))
vi.mock('@/views/purchase/composables/usePurchaseOrderActions', () => ({ usePurchaseOrderActions: () => ({
  viewOrder: mocks.view, submitPurchaseArrival: mocks.arrival, orderStats: ref({}), selectedOrders: ref([]), viewData: reactive({}),
  viewDialogVisible: ref(false), receiveForm: reactive({ items: [] }), requisitionViewData: reactive({}), requisitionViewDialog: reactive({ visible: false }),
}) }))
let wrapper
beforeEach(() => {
  vi.clearAllMocks()
  mocks.route = reactive({ path: '/purchase/orders', query: {} })
  mocks.list.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.profile.mockReset().mockResolvedValue(true)
  mocks.operators.mockReset().mockResolvedValue([])
  mocks.suppliers.mockReset().mockResolvedValue(undefined)
  mocks.settings.mockReset().mockResolvedValue(undefined)
})
afterEach(() => wrapper?.unmount())
const open = async query => {
  mocks.route.query = query
  const source = readFileSync(resolve(process.cwd(), 'src/views/purchase/PurchaseOrders.vue'), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)]
    .map(match => [match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true]))
  wrapper = shallowMount(PurchaseOrders, { global: { stubs, mocks: { $t: key => key }, config: { warnHandler() {} }, directives: { permission() {}, loading() {} } } })
  await flushPromises()
}

test('fully arrived orders are skipped while the rest of a selected batch still creates inspections', async () => {
  await open({})
  mocks.orderDetail.mockImplementation(async id => ({ data: {
    id, status: 'confirmed', items: [{ materialId: 100 + id, quantity: 10, receivedQuantity: id === 1 ? 10 : 4 }]
  } }))
  mocks.arrival.mockResolvedValue({ data: { successCount: 1 } })
  const action = wrapper.vm.batchActions.find(item => item.key === 'receive')
  const rows = await Promise.all([1, 2].map(id => action.prepare({ id, status: 'confirmed' })))
  const results = await runBatchOperation({ rows, action })
  expect(results.map(result => result.status)).toEqual(['skipped', 'success'])
  expect(results[0].message).toContain('已全部到货')
  expect(mocks.arrival).toHaveBeenCalledExactlyOnceWith(2, [expect.objectContaining({ receiveQuantity: 6 })])
})

test.each([
  [{ id: '13' }, 13],
  [{ orderId: '14', orderNo: 'PO-14' }, 14],
  [{ id: '15', orderId: '14' }, 15],
  [{ orderId: ['16'] }, 16],
])('opens the record identified by %j', async (query, expected) => {
  await open(query)
  expect(mocks.view).toHaveBeenCalledExactlyOnceWith(expected)
})

test('opens a later related-order link once and ignores invalid IDs or unrelated routes', async () => {
  await open({ orderId: '14' })
  mocks.route.query = { orderId: '17', orderNo: 'PO-17' }
  await flushPromises()
  expect(mocks.view.mock.calls).toEqual([[14], [17]])
  for (const orderId of ['0', '-1', '1.5', 'invalid']) {
    mocks.route.query = { orderId }
    await flushPromises()
  }
  mocks.route.path = '/purchase/receipts'
  mocks.route.query = { orderId: '18' }
  await flushPromises()
  expect(mocks.view.mock.calls).toEqual([[14], [17]])
})

test('loads operators after profile confirmation while independent page data loads in parallel', async () => {
  let resolveProfile
  mocks.profile.mockReturnValueOnce(new Promise(resolve => { resolveProfile = resolve }))
  const operators = [{ id: 2, username: 'buyer', realName: '采购员' }]
  mocks.operators.mockResolvedValueOnce(operators)
  await open({})
  expect(mocks.profile).toHaveBeenCalledExactlyOnceWith(false)
  expect(mocks.list).toHaveBeenCalled()
  expect(mocks.suppliers).toHaveBeenCalledOnce()
  expect(mocks.settings).toHaveBeenCalledOnce()
  expect(mocks.operators).not.toHaveBeenCalled()

  resolveProfile(true)
  await flushPromises()
  expect(mocks.operators).toHaveBeenCalledOnce()
  expect(wrapper.vm.operators).toEqual(operators)
  expect(wrapper.vm.loading).toBe(false)
})

test.each(['failed', 'superseded'])('a %s profile confirmation still finishes independent page initialization', async status => {
  if (status === 'failed') mocks.profile.mockRejectedValueOnce(new Error('资料确认失败'))
  else mocks.profile.mockResolvedValueOnce(false)
  mocks.list.mockResolvedValueOnce({ data: { list: [{ id: 7, orderNo: 'PO-7' }], total: 1 } })
  await open({})
  expect(mocks.operators).not.toHaveBeenCalled()
  expect(mocks.suppliers).toHaveBeenCalledOnce()
  expect(mocks.settings).toHaveBeenCalledOnce()
  expect(wrapper.vm.orderList).toMatchObject([{ id: 7, orderNo: 'PO-7' }])
  expect(wrapper.vm.loading).toBe(false)
})

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
