import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import MaterialShortage from '@/views/production/MaterialShortage.vue'

const mocks = vi.hoisted(() => ({ create: vi.fn(), refresh: vi.fn(), warning: vi.fn(), allowed: true }))
vi.mock('@/api', () => ({ productionApi: {}, purchaseApi: { createRequisition: mocks.create } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => mocks.allowed }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/composables/useDataFetching', async () => {
  const { ref, reactive } = await import('vue')
  return { usePaginatedFetching: () => ({
    loading: ref(false), data: ref([]), statistics: ref({}), pagination: reactive({ current: 1, pageSize: 10, total: 0 }),
    fetchData: mocks.refresh, handleSizeChange: vi.fn(), handlePageChange: vi.fn()
  }) }
})
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: {
  success: vi.fn(), error: vi.fn(), warning: mocks.warning
} }))

const shortage = (planId, quantity, extra = {}) => ({ planId, planCode: `PLAN-${planId}`, materialId: 10,
  materialCode: 'MAT-10', materialName: '螺丝', shortageQuantity: quantity, purchaseStatus: 'pending', ...extra })
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
let wrapper
const open = async () => {
  const source = readFileSync(resolve(process.cwd(), 'src/views/production/MaterialShortage.vue'), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)]
    .map(match => [match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true]))
  wrapper = shallowMount(MaterialShortage, { global: { stubs, directives: { permission() {}, loading() {} }, config: { warnHandler() {} } } })
  await flushPromises()
  return wrapper.vm
}
beforeEach(() => {
  mocks.allowed = true
  mocks.create.mockReset().mockImplementation(async payload => ({ data: { id: payload.sourceId, requisitionNumber: `REQ-${payload.sourceId}` } }))
  mocks.refresh.mockReset().mockResolvedValue(undefined)
  mocks.warning.mockClear()
})
afterEach(() => wrapper?.unmount())

describe('material shortage source quantities', () => {
  test('keeps 3 + 5 shortages on separate plans and submits the preview snapshot exactly once', async () => {
    const vm = await open()
    vm.selectedShortages = [shortage(1, 3), shortage(2, 5), shortage(1, 3), shortage(3, 9, { purchaseStatus: 'requested' })]
    vm.handleBatchCreateRequisition()
    expect(vm.confirmMaterialList.map(row => [row.planId, row.editQuantity])).toEqual([[1, 3], [2, 5]])
    vm.selectedShortages = [shortage(9, 99)]
    const pending = deferred()
    mocks.create.mockReturnValueOnce(pending.promise)
    const submitting = vm.confirmSubmitRequisition()
    await flushPromises()
    await vm.confirmSubmitRequisition()
    vm.confirmMaterialList[1].editQuantity = 50
    expect(mocks.create).toHaveBeenCalledTimes(1)
    pending.resolve({ data: { id: 1, requisitionNumber: 'REQ-1' } })
    await submitting
    expect(mocks.create.mock.calls.map(([payload]) => [payload.sourceId, payload.materials[0].quantity])).toEqual([[1, 3], [2, 5]])
    expect(vm.confirmMaterialList.map(row => row.result)).toEqual(['success', 'success'])
    await vm.confirmSubmitRequisition()
    expect(mocks.create).toHaveBeenCalledTimes(2)
  })

  test('continues after a failed source and retries only the failed source', async () => {
    const vm = await open()
    vm.selectedShortages = [shortage(1, 3), shortage(2, 5)]
    vm.handleBatchCreateRequisition()
    mocks.create.mockRejectedValueOnce(new Error('物料已停用'))
    await vm.confirmSubmitRequisition()
    expect(vm.confirmMaterialList.map(row => row.result)).toEqual(['failed', 'success'])
    expect(vm.confirmMaterialList[0].message).toContain('已停用')
    expect(vm.confirmMaterialList[1].message).toContain('REQ-2')
    await vm.confirmSubmitRequisition()
    expect(mocks.create.mock.calls.map(([payload]) => payload.sourceId)).toEqual([1, 2, 1])
    expect(vm.confirmMaterialList.map(row => row.result)).toEqual(['success', 'success'])
  })

  test('validates finite quantities and permission before any batch request', async () => {
    const vm = await open()
    vm.selectedShortages = [shortage(1, 3), shortage(2, 5)]
    vm.handleBatchCreateRequisition()
    vm.confirmMaterialList[1].editQuantity = Infinity
    await vm.confirmSubmitRequisition()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('有效的采购数量'))
    vm.confirmMaterialList[1].editQuantity = 5
    mocks.allowed = false
    await vm.confirmSubmitRequisition()
    expect(mocks.create).not.toHaveBeenCalled()
  })

  test('keeps an uncertain creation for reconciliation and does not retry it', async () => {
    const vm = await open()
    vm.selectedShortages = [shortage(1, 3), shortage(2, 5)]
    vm.handleBatchCreateRequisition()
    mocks.create.mockRejectedValueOnce(Object.assign(new Error('连接中断'), { code: 'ERR_NETWORK' }))
    await vm.confirmSubmitRequisition()
    expect(vm.confirmMaterialList.map(row => row.result)).toEqual(['unknown', 'success'])
    await vm.confirmSubmitRequisition()
    expect(mocks.create).toHaveBeenCalledTimes(2)
  })

  test('normalizes decimal shortages without floating-point tails before requisition submission', async () => {
    const vm = await open()
    vm.selectedShortages = [
      shortage(1, 9390.6 - 6501),
      shortage(2, 0.083333)
    ]
    vm.handleBatchCreateRequisition()
    expect(vm.confirmMaterialList.map(row => row.editQuantity)).toEqual([2889.6, 0.09])
    await vm.confirmSubmitRequisition()
    expect(mocks.create.mock.calls.map(([payload]) => payload.materials[0].quantity)).toEqual([2889.6, 0.09])
  })
})
