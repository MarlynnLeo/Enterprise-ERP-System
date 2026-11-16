import { reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { mount, shallowMount, flushPromises } from '@vue/test-utils'
import { Button, Loading } from 'vant'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useAuthStore } from '@/stores/auth'
import Inbound from '@/views/inventory/InboundDetail.vue'
import Outbound from '@/views/inventory/OutboundDetail.vue'
import Transfer from '@/views/inventory/TransferDetail.vue'
import Check from '@/views/inventory/CheckDetail.vue'
import TransferList from '@/views/inventory/Transfer.vue'
import CheckList from '@/views/inventory/Check.vue'

const mocks = vi.hoisted(() => ({
  api: Object.fromEntries(['getInboundDetail', 'updateInboundStatus', 'getOutboundDetail', 'updateOutboundStatus', 'cancelOutbound', 'deleteOutbound', 'getTransferDetail', 'updateTransferStatus', 'getCheckDetail', 'updateCheckStatus', 'submitCheckResult', 'adjustInventory', 'getTransferList', 'getCheckList', 'getCheckStatistics'].map(key => [key, vi.fn()])),
  finance: {
    inventoryPostings: {
      getBySource: vi.fn(),
      approve: vi.fn(),
      reject: vi.fn(),
    },
  },
  toast: vi.fn(), confirm: vi.fn(), push: vi.fn(), back: vi.fn(),
}))
vi.mock('@/api', () => ({
  default: { defaults: { headers: { common: {} } } },
  inventoryApi: mocks.api,
  financeApi: mocks.finance,
}))
vi.mock('vant', async original => ({ ...await original(), showToast: mocks.toast, showConfirmDialog: mocks.confirm }))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({ push: mocks.push, back: mocks.back }) }))
vi.mock('@/components/icons/index.vue', () => ({ default: { template: '<span />' } }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const cases = [
  { kind: 'inbound', component: Inbound, read: 'getInboundDetail', write: 'updateInboundStatus', method: 'handleConfirm', label: '确认入库', status: 'draft' },
  { kind: 'outbound', component: Outbound, read: 'getOutboundDetail', write: 'updateOutboundStatus', method: 'handleConfirm', label: '确认出库', status: 'draft' },
  { kind: 'transfer', component: Transfer, read: 'getTransferDetail', write: 'updateTransferStatus', method: 'handleSubmit', label: '提交审批', status: 'draft' },
  { kind: 'check', component: Check, read: 'getCheckDetail', write: 'submitCheckResult', method: 'handleUpdateStatus', label: '完成盘点', status: 'in_progress', args: ['pending'] },
]
let wrapper, route, records
const record = (id, status = 'draft') => ({
  id, status, inboundNo: `DOC${id}`, outboundNo: `DOC${id}`, transferNo: `DOC${id}`, checkNo: `DOC${id}`,
  fromLocationName: '原料仓', toLocationName: '成品仓', checkDate: '2026-10-25', checkType: 'full',
  items: [{ id: 90, materialId: 3, materialCode: 'M3', materialName: '物料三', bookQuantity: 10, actualQuantity: 8, quantity: 10, stockQuantity: 20, unitName: '件' }],
})
beforeEach(() => {
  Object.values(mocks.api).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  Object.values(mocks.finance.inventoryPostings).forEach(mock => mock.mockReset().mockResolvedValue({ data: {} }))
  mocks.confirm.mockReset().mockResolvedValue(undefined)
  mocks.toast.mockReset(); mocks.push.mockReset(); mocks.back.mockReset()
  route = reactive({ params: { id: '1' } })
  records = { 1: record(1), 2: record(2) }
  for (const entry of cases) mocks.api[entry.read].mockImplementation(async id => ({ data: structuredClone(records[id]) }))
  mocks.api.getTransferList.mockResolvedValue({ data: { list: [record(1, 'pending')], total: 1 } })
  mocks.api.getCheckList.mockResolvedValue({ data: { list: [record(1)], total: 1 } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())
async function open(entry) {
  records[1].status = entry.status
  wrapper = mount(entry.component, { global: {
    components: { VanButton: Button, VanLoading: Loading },
    directives: { permission: (el, binding) => { el.dataset.permission = binding.value } },
  } })
  await flushPromises()
}
async function click(label) {
  const button = wrapper.findAll('button').find(item => item.text() === label)
  expect(button).toBeDefined()
  await button.trigger('click')
}
const invoke = entry => wrapper.vm[entry.method](...(entry.args || []))

test.each(cases)('$kind action locks before confirmation, releases on close and retries once', async entry => {
  await open(entry)
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  await click(entry.label)
  await invoke(entry)
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  expect(mocks.api[entry.write]).not.toHaveBeenCalled()
  expect(wrapper.vm.submitting).toBe(true)
  confirmation.reject('close'); await flushPromises()
  expect(mocks.toast).not.toHaveBeenCalled()
  expect(wrapper.vm.submitting).toBe(false)
  await click(entry.label); await flushPromises()
  expect(mocks.api[entry.write]).toHaveBeenCalledTimes(1)
  expect(wrapper.vm.submitting).toBe(false)
})

test.each(cases)('$kind route change while confirming cannot act on either newly selected or previous document', async entry => {
  await open(entry)
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  const running = invoke(entry)
  route.params.id = '2'; await flushPromises()
  expect(wrapper.text()).toContain('DOC2')
  confirmation.resolve(); await running
  expect(mocks.api[entry.write]).not.toHaveBeenCalled()
  expect(mocks.back).not.toHaveBeenCalled()
})

test.each(cases)('$kind route loads ignore stale data and errors without stopping the newer loading state', async entry => {
  await open(entry)
  const older = deferred(), newer = deferred()
  mocks.api[entry.read].mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  route.params.id = '2'; await flushPromises()
  route.params.id = '1'; await flushPromises()
  older.reject(new Error('旧详情失败')); await flushPromises()
  expect(wrapper.vm.loading).toBe(true)
  expect(mocks.toast).not.toHaveBeenCalled()
  newer.resolve({ data: records[1] }); await flushPromises()
  expect(wrapper.vm.loading).toBe(false)
  expect(wrapper.text()).toContain('DOC1')
  expect(wrapper.text()).not.toContain('DOC2')
})

test('pending transfer displays its warehouse names and executes through financial approval', async () => {
  await open({ ...cases[2], status: 'pending' })
  expect(wrapper.text()).toContain('原料仓')
  expect(wrapper.text()).toContain('成品仓')
  await click('执行调拨'); await flushPromises()
  expect(mocks.api.updateTransferStatus).toHaveBeenCalledExactlyOnceWith(1, 'completed')
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('待财务审核') }))
})

test.each(cases.slice(0, 2))('$kind displays a recorded zero and reports completion as awaiting financial approval', async entry => {
  records[1].items[0].actualQuantity = 0
  await open({ ...entry, status: 'confirmed' })
  expect(wrapper.find('.detail-value.highlight').text()).toBe('0 件')
  await click(entry.kind === 'inbound' ? '完成入库' : '完成出库'); await flushPromises()
  expect(mocks.api[entry.write]).toHaveBeenCalledExactlyOnceWith(1, 'completed')
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('待财务审核') }))
})

test('partial outbound exposes cancellation permission and retains the document after a failed forced reversal', async () => {
  await open({ ...cases[1], status: 'partial_completed' })
  expect(wrapper.findAll('button').find(item => item.text() === '撤销出库').attributes('data-permission')).toBe('inventory:outbound:cancel')
  mocks.api.cancelOutbound.mockRejectedValueOnce({ response: { data: { code: 'NEED_CONFIRM', data: { needConfirm: true }, message: '生产中，需确认' } } })
  mocks.api.cancelOutbound.mockRejectedValueOnce({ response: { data: { message: '财务期间已关闭' } } })
  await click('撤销出库'); await flushPromises()
  expect(mocks.api.cancelOutbound.mock.calls).toEqual([[1, false], [1, true]])
  expect(mocks.toast).toHaveBeenCalledWith('财务期间已关闭')
  expect(wrapper.vm.submitting).toBe(false)
  expect(wrapper.text()).toContain('DOC1')
})

test('outbound reversal reports a pending request without claiming stock has already changed', async () => {
  await open({ ...cases[1], status: 'completed' })
  await click('撤销出库'); await flushPromises()
  expect(mocks.toast).toHaveBeenCalledWith(expect.objectContaining({ message: '反审核申请已提交，待财务审批后冲销库存' }))
  expect(wrapper.text()).toContain('已完成')
})

test.each([
  { component: TransferList, read: 'getTransferList', load: 'loadList', filter: 'switchStatus', list: 'transferList', action: 'changeStatus', write: 'updateTransferStatus' },
  { component: CheckList, read: 'getCheckList', load: 'loadCheckList', filter: 'filterByStatus', list: 'checkList', action: 'updateStatus', write: 'updateCheckStatus' },
])('$read ignores a previous filter response, prevents duplicate page loads and locks row actions', async entry => {
  wrapper = shallowMount(entry.component, { global: { renderStubDefaultSlot: true, directives: { permission: () => {} } } })
  await flushPromises()
  const older = deferred(), newer = deferred()
  mocks.api[entry.read].mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  wrapper.vm[entry.filter]('draft')
  await wrapper.vm[entry.load]()
  wrapper.vm[entry.filter]('pending')
  await wrapper.vm[entry.load]()
  older.resolve({ data: { list: [record(2)], total: 1 } }); await flushPromises()
  expect(wrapper.vm.loading).toBe(true)
  newer.resolve({ data: { list: [record(3, 'pending')], total: 1 } }); await flushPromises()
  expect(wrapper.vm[entry.list].map(row => row.id)).toEqual([3])
  expect(mocks.api[entry.read]).toHaveBeenCalledTimes(3)
  const confirmation = deferred()
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  const running = wrapper.vm[entry.action](wrapper.vm[entry.list][0], 'cancelled')
  await wrapper.vm[entry.action](wrapper.vm[entry.list][0], 'cancelled')
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  confirmation.resolve(); await running
  expect(mocks.api[entry.write]).toHaveBeenCalledTimes(1)
})

describe('InboundDetail finance posting review', () => {
  const mountInboundWithAuth = async ({ user, permissions, postingPayload }) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const authStore = useAuthStore(pinia)
    authStore.user = user
    authStore.permissions = permissions
    authStore.permissionsLoaded = true

    mocks.api.getInboundDetail.mockResolvedValue({ data: record(1, 'completed') })
    mocks.finance.inventoryPostings.getBySource.mockResolvedValue({ data: postingPayload })

    wrapper = mount(Inbound, {
      global: {
        plugins: [pinia],
        components: { VanButton: Button, VanLoading: Loading },
        directives: { permission: (el, binding) => { el.dataset.permission = binding.value } },
      },
    })
    await flushPromises()
  }

  test('blocks approve/reject under separation-of-duties when operator equals business actor', async () => {
    await mountInboundWithAuth({
      user: { id: 10, username: 'warehouse_user', realName: '仓管员' },
      permissions: ['finance:inventory:view', 'finance:inventory:approve'],
      postingPayload: {
        movement: {
          id: 88,
          postingNo: 'POST-88',
          financeStatus: 'pending',
          businessApprovedById: 10,
          businessApprovedBy: '仓管员',
        },
      },
    })
    expect(wrapper.text()).toContain('POST-88')
    expect(wrapper.text()).toContain('制单/业务审核人与财务审核人必须分离')
    const approveBtn = wrapper.findAll('button').find(b => b.text() === '财务审核')
    expect(approveBtn.attributes('disabled')).toBeDefined()
  })

  test('independent finance user approves and rejects inbound posting via mobile UI', async () => {
    await mountInboundWithAuth({
      user: { id: 20, username: 'finance_user', realName: '财务审核员' },
      permissions: ['finance:inventory:view', 'finance:inventory:approve'],
      postingPayload: {
        movement: {
          id: 88,
          postingNo: 'POST-88',
          financeStatus: 'pending',
          businessApprovedById: 10,
          businessApprovedBy: '仓管员',
        },
      },
    })

    await click('财务审核')
    await flushPromises()
    expect(mocks.finance.inventoryPostings.approve).toHaveBeenCalledWith(88)
    expect(mocks.toast).toHaveBeenCalledWith({ type: 'success', message: '财务审核通过，已确认入账' })

    mocks.finance.inventoryPostings.getBySource.mockResolvedValue({
      data: {
        movement: {
          id: 88,
          postingNo: 'POST-88',
          financeStatus: 'pending',
          businessApprovedById: 10,
          businessApprovedBy: '仓管员',
        },
      },
    })
    await click('驳回')
    await flushPromises()
    await wrapper.find('textarea').setValue('单价需财务复核')
    await click('确认驳回')
    await flushPromises()
    expect(mocks.finance.inventoryPostings.reject).toHaveBeenCalledWith(88, { remark: '单价需财务复核' })
  })
})
