import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, shallowMount } from '@vue/test-utils'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { Button, Cell, Field, Picker, Search } from 'vant'
import TaskDetail from '@/views/production/TaskDetail.vue'
import { productionApi, inventoryApi } from '@/api'
import client from '@/api/client'
import { productionApi as productionClient } from '@/api/modules/production'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({ useRoute: () => ({ params: { id: '7' } }), useRouter: () => ({ push: vi.fn(), back: vi.fn() }) }))
vi.mock('@/api', () => ({
  default: { defaults: { headers: { common: {} } }, get: vi.fn(), post: vi.fn(), put: vi.fn() },
  productionApi: { getProductionTask: vi.fn(), createMaterialRequest: vi.fn() },
  inventoryApi: { getWarehouses: vi.fn(), getMaterialsList: vi.fn(), createOutbound: vi.fn(), createInbound: vi.fn() }
}))
vi.mock('@/api/client', () => ({ default: { post: vi.fn() }, resetCsrfToken: vi.fn() }))
vi.mock('@/composables/useTheme', () => ({ resetThemeForSession: vi.fn() }))
vi.mock('vant', async importOriginal => ({ ...await importOriginal(), showToast: vi.fn() }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline })
  return { promise, resolve, reject }
}
const field = (wrapper, label) => wrapper.findAllComponents(Field).find(component => component.props('label') === label)
const receipt = { outboundId: 101, outboundNo: 'OUT-101', inboundId: 102, inboundNo: 'IN-102', status: 'draft' }

describe('mobile material applications use one recoverable atomic request', () => {
  let wrapper, pinia, auth
  const mountTask = async () => {
    wrapper = shallowMount(TaskDetail, { global: { plugins: [pinia], renderStubDefaultSlot: true, directives: { permission: {} } } })
    await flushPromises()
  }
  const chooseMaterial = async (label, name) => {
    field(wrapper, label).vm.$emit('click')
    await flushPromises()
    const search = wrapper.findComponent(Search)
    search.vm.$emit('update:modelValue', 'MAT')
    search.vm.$emit('search')
    await flushPromises()
    wrapper.findAllComponents(Cell).find(cell => cell.props('title') === name).vm.$emit('click')
    await flushPromises()
  }
  const fillExchange = async () => {
    wrapper.findAllComponents(Button).find(button => button.text() === '申请换料').vm.$emit('click')
    await flushPromises()
    await chooseMaterial('退下物料', '原物料')
    await chooseMaterial('换上物料', '新物料')
    field(wrapper, '数量').vm.$emit('update:modelValue', '3')
    field(wrapper, '原因').vm.$emit('update:modelValue', '来料不良')
    wrapper.findComponent(Picker).vm.$emit('confirm', { selectedOptions: [{ text: '退料仓', value: 1 }] })
    await flushPromises()
  }
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    pinia = createPinia()
    setActivePinia(pinia)
    auth = useAuthStore()
    auth.user = { id: 1, username: 'operator' }
    auth.permissions = ['*']
    auth.permissionsLoaded = true
    productionApi.getProductionTask.mockResolvedValue({ data: { id: 7, code: 'PT-7', quantity: 10, status: 'in_progress' } })
    productionApi.createMaterialRequest.mockReset().mockResolvedValue({ data: receipt })
    inventoryApi.getWarehouses.mockResolvedValue({ data: [{ id: 1, name: '退料仓' }] })
    inventoryApi.getMaterialsList.mockResolvedValue({ data: { list: [
      { id: 11, name: '原物料', code: 'MAT-11', unitId: 2 }, { id: 22, name: '新物料', code: 'MAT-22', unitId: 2 }
    ] } })
  })
  afterEach(() => { wrapper?.unmount(); disposePinia(pinia) })

  it('a lost response freezes the payload and a page remount retries the same server idempotency key', async () => {
    const first = deferred()
    productionApi.createMaterialRequest.mockReturnValueOnce(first.promise)
    await mountTask()
    await fillExchange()
    const submission = wrapper.vm.submitMaterialRequest()
    await flushPromises()
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest).toHaveBeenCalledTimes(1)
    const [taskId, payload, key] = productionApi.createMaterialRequest.mock.calls[0]
    expect(taskId).toBe(7)
    expect(payload).toEqual({ requestType: 'exchange', toMaterialId: 22, fromMaterialId: 11,
      toUnitId: 2, fromUnitId: 2, quantity: 3, returnLocationId: 1, reason: '来料不良', remark: '' })
    expect(key).toMatch(/^material-request:/)
    expect(inventoryApi.createOutbound).not.toHaveBeenCalled()
    expect(inventoryApi.createInbound).not.toHaveBeenCalled()
    first.reject(new Error('Network Error'))
    await submission
    await flushPromises()
    expect(field(wrapper, '数量').props('disabled')).toBe(true)
    expect(wrapper.text()).toContain('核对并继续原申请')
    wrapper.unmount()
    await mountTask()
    expect(wrapper.text()).toContain('申请结果待核对')
    await wrapper.vm.openMaterialRequest('exchange')
    field(wrapper, '数量').vm.$emit('update:modelValue', '99')
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest.mock.calls[1].slice(0, 3)).toEqual([7, payload, key])
    expect(wrapper.text()).toContain('OUT-101')
    expect(wrapper.text()).toContain('IN-102')
    expect(wrapper.text()).toContain('库存尚未变更')
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(storageKey => storageKey.startsWith('material-request:pending:'))).toBe(false)
  })

  it('only an explicit rollback lets the user edit and issue a new application key', async () => {
    productionApi.createMaterialRequest.mockRejectedValueOnce({ response: { status: 400, data: {
      errorCode: 'VALIDATION_ERROR', message: '物料暂不可用', data: { transactionCommitted: false }
    } } })
    await mountTask()
    await fillExchange()
    await wrapper.vm.submitMaterialRequest()
    const oldKey = productionApi.createMaterialRequest.mock.calls[0][2]
    expect(field(wrapper, '数量').props('disabled')).toBe(false)
    field(wrapper, '数量').vm.$emit('update:modelValue', '4')
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest.mock.calls[1][1].quantity).toBe(4)
    expect(productionApi.createMaterialRequest.mock.calls[1][2]).not.toBe(oldKey)
  })

  it('an idempotency conflict remains locked even if the error also carries a rollback flag', async () => {
    productionApi.createMaterialRequest.mockRejectedValueOnce({ response: { status: 409, data: {
      errorCode: 'IDEMPOTENCY_CONFLICT', message: '原申请已存在', data: { transactionCommitted: false }
    } } })
    await mountTask()
    await fillExchange()
    await wrapper.vm.submitMaterialRequest()
    expect(field(wrapper, '数量').props('disabled')).toBe(true)
    const key = productionApi.createMaterialRequest.mock.calls[0][2]
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest.mock.calls[1][2]).toBe(key)
  })

  it('new sessions remove their pending records without deleting unrelated browser storage', async () => {
    productionApi.createMaterialRequest.mockRejectedValueOnce(new Error('Network Error'))
    await mountTask()
    await fillExchange()
    await wrapper.vm.submitMaterialRequest()
    sessionStorage.setItem('unrelated-feature', 'keep')
    auth.clearClientSession()
    expect(sessionStorage.getItem('unrelated-feature')).toBe('keep')
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(key => key.startsWith('material-request:'))).toBe(false)
  })

  it('refuses submission when reading the pending session fails instead of generating another idempotency key', async () => {
    await mountTask()
    await fillExchange()
    const session = sessionStorage.getItem('material-request:session')
    const original = Storage.prototype.getItem
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (key) {
      if (key === 'material-request:session') throw new DOMException('Pending session unavailable', 'SecurityError')
      return original.call(this, key)
    })
    try {
      await wrapper.vm.submitMaterialRequest()
      expect(productionApi.createMaterialRequest).not.toHaveBeenCalled()
      expect(inventoryApi.createOutbound).not.toHaveBeenCalled()
      expect(inventoryApi.createInbound).not.toHaveBeenCalled()
    } finally {
      read.mockRestore()
    }
    expect(sessionStorage.getItem('material-request:session')).toBe(session)
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(key => key.startsWith('material-request:pending:'))).toBe(false)
  })

  it('refuses submission when the stable pending request cannot be saved before sending', async () => {
    await mountTask()
    await fillExchange()
    const original = Storage.prototype.setItem
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (key, value) {
      if (String(key).startsWith('material-request:pending:')) throw new DOMException('Pending request storage full', 'QuotaExceededError')
      return original.call(this, key, value)
    })
    try {
      await wrapper.vm.submitMaterialRequest()
      expect(productionApi.createMaterialRequest).not.toHaveBeenCalled()
      expect(inventoryApi.createOutbound).not.toHaveBeenCalled()
      expect(inventoryApi.createInbound).not.toHaveBeenCalled()
    } finally {
      write.mockRestore()
    }
  })

  it.each(['0', '-1', 'NaN', 'Infinity'])('blocks invalid quantity %s before persisting or sending an application', async quantity => {
    await mountTask()
    await fillExchange()
    field(wrapper, '数量').vm.$emit('update:modelValue', quantity)
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest).not.toHaveBeenCalled()
    expect(Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).some(key => key.startsWith('material-request:pending:'))).toBe(false)
  })

  it('the production API marks the atomic endpoint idempotent and preserves the supplied key across retries', () => {
    const signal = new AbortController().signal
    productionClient.createMaterialRequest(7, { requestType: 'exchange', quantity: 3 }, 'same-request-key', { signal, headers: { 'X-Test': 'yes' } })
    expect(client.post).toHaveBeenCalledWith('/production/tasks/7/material-requests', { requestType: 'exchange', quantity: 3 }, {
      signal, idempotent: true, headers: { 'X-Test': 'yes', 'Idempotency-Key': 'same-request-key' }
    })
    expect(() => productionClient.createMaterialRequest(7, {}, '')).toThrow('申请重试标识无效')
  })

  it('defective supplement submits defectiveReturn with isolation returnLocationId and verifies both outbound and inbound draft receipts', async () => {
    await mountTask()
    wrapper.findAllComponents(Button).find(button => button.text() === '申请补料').vm.$emit('click')
    await flushPromises()
    await chooseMaterial('补料物料', '新物料')
    field(wrapper, '数量').vm.$emit('update:modelValue', '2')
    field(wrapper, '原因').vm.$emit('update:modelValue', '来料不良')
    const { Switch } = await import('vant')
    wrapper.findComponent(Switch).vm.$emit('update:modelValue', true)
    await flushPromises()
    wrapper.findComponent(Picker).vm.$emit('confirm', { selectedOptions: [{ text: '退料仓', value: 1 }] })
    await flushPromises()
    await wrapper.vm.submitMaterialRequest()
    expect(productionApi.createMaterialRequest).toHaveBeenCalledTimes(1)
    expect(productionApi.createMaterialRequest.mock.calls[0][1]).toEqual({
      requestType: 'supplement',
      toMaterialId: 22,
      fromMaterialId: null,
      toUnitId: 2,
      fromUnitId: null,
      quantity: 2,
      returnLocationId: 1,
      defectiveReturn: true,
      reason: '来料不良',
      remark: ''
    })
    expect(wrapper.text()).toContain('OUT-101')
    expect(wrapper.text()).toContain('IN-102')
  })
})
