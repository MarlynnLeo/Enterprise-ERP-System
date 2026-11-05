import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { flushPromises, shallowMount } from '@vue/test-utils'
import CreateInbound from '@/views/inventory/CreateInbound.vue'
import { useAuthStore } from '@/stores/auth'
import { clearInventoryCreateSession } from '@/utils/inventoryCreateSession'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  warehouses: vi.fn(),
  back: vi.fn()
}))
vi.mock('@/api', () => ({
  default: { defaults: { headers: { common: {} } }, get: vi.fn(), post: vi.fn(), put: vi.fn() },
  inventoryApi: { createInbound: mocks.create, getWarehouses: mocks.warehouses }
}))
vi.mock('@/api/client', () => ({ resetCsrfToken: vi.fn() }))
vi.mock('@/composables/useTheme', () => ({ resetThemeForSession: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({ back: mocks.back, replace: vi.fn() }) }))
vi.mock('vant', async (original) => ({ ...(await original()), showToast: vi.fn() }))

let pinia, page
const mountPage = async () => {
  pinia = createPinia()
  setActivePinia(pinia)
  page = shallowMount(CreateInbound, { global: { plugins: [pinia], renderStubDefaultSlot: true } })
  await flushPromises()
  return page.vm.$.setupState
}
const pendingKeys = () =>
  Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index)).filter(
    (key) => key.startsWith('inventory-create:pending:')
  )

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  clearInventoryCreateSession()
  sessionStorage.setItem('user', JSON.stringify({ id: 1, username: 'operator' }))
  mocks.create
    .mockReset()
    .mockRejectedValueOnce(new Error('Network Error'))
    .mockResolvedValue({ data: { data: { id: 101, inboundNo: 'IN-101' } } })
  mocks.warehouses.mockReset().mockResolvedValue({ data: [{ id: 8, name: '原料仓' }] })
  mocks.back.mockReset()
})
afterEach(() => {
  page?.unmount()
  disposePinia(pinia)
})

it('a new real auth store preserves a valid login’s pending creation across a reload', async () => {
  let formState = await mountPage()
  expect(useAuthStore().userId).toBe(1)
  Object.assign(formState.form, { locationId: 8, locationName: '原料仓' })
  formState.form.items = [{ materialId: 7, materialName: '螺栓', quantity: '2', unitId: 1 }]
  await formState.onSubmit()
  const original = mocks.create.mock.calls[0]
  const loginSession = sessionStorage.getItem('inventory-create:session')
  page.unmount()
  disposePinia(pinia)
  formState = await mountPage()
  expect(useAuthStore().userId).toBe(1)
  expect(sessionStorage.getItem('inventory-create:session')).toBe(loginSession)
  expect(formState.form.items[0].quantity).toBe('2')
  expect(mocks.create).toHaveBeenCalledTimes(1)
  await formState.retrySubmission()
  expect(mocks.create.mock.calls[1]).toEqual(original)
  expect(pendingKeys()).toEqual([])
  expect(mocks.back).toHaveBeenCalledTimes(1)
})

it('real auth session cleanup revokes inventory recovery and preserves unrelated storage', async () => {
  const formState = await mountPage()
  Object.assign(formState.form, { locationId: 8, locationName: '原料仓' })
  formState.form.items = [{ materialId: 7, materialName: '螺栓', quantity: '2', unitId: 1 }]
  await formState.onSubmit()
  expect(pendingKeys()).toHaveLength(1)
  sessionStorage.setItem('unrelated-feature', 'keep')
  useAuthStore().clearClientSession()
  expect(pendingKeys()).toEqual([])
  expect(sessionStorage.getItem('inventory-create:session')).toBeNull()
  expect(sessionStorage.getItem('unrelated-feature')).toBe('keep')
  await formState.retrySubmission()
  expect(mocks.create).toHaveBeenCalledTimes(1)
})
