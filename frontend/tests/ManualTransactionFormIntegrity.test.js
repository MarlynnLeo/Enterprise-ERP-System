import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import ManualTransaction from '@/views/inventory/ManualTransaction.vue'

const mocks = vi.hoisted(() => ({
  create: vi.fn(), exchange: vi.fn(), validate: vi.fn(), confirm: vi.fn(), search: vi.fn(),
  success: vi.fn(), error: vi.fn(), warning: vi.fn()
}))
vi.mock('@/api', () => ({
  inventoryApi: { getManualTransactions: async () => ({ data: { list: [], total: 0 } }), createManualTransaction: mocks.create, createExchange: mocks.exchange },
  baseDataApi: {}, systemApi: { getBusinessTypeDictionary: async () => ({ data: [{ code: 'manual_in', category: 'in' }, { code: 'manual_out', category: 'out' }] }) }
}))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ user: {}, hasPermission: () => true }) }))
vi.mock('@/utils/searchConfig', () => ({ searchMaterials: mocks.search }))
vi.mock('@/utils/optionLoaders', () => ({ loadLocationOptions: async () => [] }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
const slot = { template: '<div><slot/><slot name="footer"/></div>' }
const source = readFileSync(resolve(process.cwd(), 'src/views/inventory/ManualTransaction.vue'), 'utf8')
const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
  match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
]))
const global = {
  config: { warnHandler() {} }, directives: { permission() {}, loading() {} },
  stubs: { ...stubs, ElCard: slot, ElRow: slot, ElCol: slot,
    AppDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot/><slot name="footer"/></section>' },
    ElForm: { methods: { validate: () => mocks.validate() }, template: '<form><slot/></form>' },
    ElFormItem: slot,
    ElButton: { props: ['loading', 'disabled'], emits: ['click'], template: '<button :disabled="loading || disabled" @click="$emit(\'click\')"><slot/></button>' }
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let wrapper
const open = async () => {
  wrapper = mount(ManualTransaction, { global })
  await flushPromises()
  wrapper.vm.handleCreate()
  await flushPromises()
  Object.assign(wrapper.vm.form, { transactionType: 'manual_out', transactionDate: '2026-10-31',
    items: [{ materialId: 1, materialName: '物料甲', locationId: 1, quantity: 3, stockQuantity: 5 }] })
  return wrapper.vm
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.validate.mockResolvedValue(true)
  mocks.create.mockResolvedValue({ data: {} })
  mocks.exchange.mockResolvedValue({ data: { returnTransactionNo: 'R1', issueTransactionNo: 'I1' } })
  mocks.confirm.mockResolvedValue('confirm')
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

test('locks immediately during validation and a failed save preserves the entered document', async () => {
  const vm = await open()
  const pending = deferred()
  mocks.validate.mockReturnValueOnce(pending.promise)
  mocks.create.mockRejectedValueOnce(new Error('offline'))
  const first = vm.handleSubmit()
  await vm.handleSubmit()
  vm.handleCreate()
  expect(vm.form.items[0].quantity).toBe(3)
  expect(mocks.validate).toHaveBeenCalledTimes(1)
  pending.resolve(true)
  await first
  expect(mocks.create).toHaveBeenCalledTimes(1)
  expect(vm.dialogVisible).toBe(true)
  expect(vm.form.items[0].quantity).toBe(3)
  expect(vm.submitting).toBe(false)
})

test('stock-shortage confirmation names the material, keeps one operation, and uses its confirmed snapshot', async () => {
  const vm = await open()
  vm.form.items[0].stockQuantity = 1
  const confirm = deferred()
  mocks.confirm.mockReturnValueOnce(confirm.promise)
  const first = vm.handleSubmit()
  await flushPromises()
  expect(mocks.confirm.mock.calls[0][0]).toContain('物料甲')
  await vm.handleSubmit()
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  vm.form.items[0].quantity = 99
  confirm.resolve('confirm')
  await first
  expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ items: [expect.objectContaining({ quantity: 3 })] }))
})

test('cancelling a stock-shortage confirmation preserves input and sends no write', async () => {
  const vm = await open()
  vm.form.items[0].stockQuantity = 1
  mocks.confirm.mockRejectedValueOnce('cancel')
  await vm.handleSubmit()
  expect(mocks.create).not.toHaveBeenCalled()
  expect(vm.submitting).toBe(false)
  expect(vm.dialogVisible).toBe(true)
  expect(vm.form.items[0].quantity).toBe(3)
})

test.each([{ quantity: Infinity }, { quantity: 'bad' }, { quantity: null }, { materialId: null }])('invalid manual line is not submitted: %j', async changes => {
  const vm = await open()
  Object.assign(vm.form.items[0], changes)
  await vm.handleSubmit()
  expect(mocks.create).not.toHaveBeenCalled()
  expect(vm.dialogVisible).toBe(true)
})

test('material suggestions keep the default warehouse and unit expected by selection', async () => {
  const vm = await open()
  mocks.search.mockResolvedValueOnce([{ id: 2, code: 'M2', name: '物料乙', unitName: '个', locationId: 8 }])
  let suggestions
  await vm.fetchMaterialSuggestions('M2', value => { suggestions = value })
  vm.handleMaterialSelect(suggestions[0], 0)
  expect(vm.form.items[0]).toMatchObject({ materialId: 2, locationId: 8, unitName: '个' })
})

test('exchange locks before validation and retains both sides after a failed request', async () => {
  const vm = await open()
  vm.handleExchange()
  await flushPromises()
  Object.assign(vm.exchangeForm, { transactionDate: '2026-10-31', remark: '更换', return_material_id: 1,
    return_location_id: 1, return_quantity: 2, return_unit_cost: 3,
    issue_material_id: 2, issue_location_id: 1, issue_quantity: 2 })
  const pending = deferred()
  mocks.validate.mockReturnValueOnce(pending.promise)
  mocks.exchange.mockRejectedValueOnce(new Error('offline'))
  const first = vm.handleExchangeSubmit()
  await vm.handleExchangeSubmit()
  vm.handleExchange()
  expect(mocks.validate).toHaveBeenCalledTimes(1)
  pending.resolve(true)
  await first
  expect(mocks.exchange).toHaveBeenCalledTimes(1)
  expect(vm.exchangeDialogVisible).toBe(true)
  expect(vm.exchangeForm).toMatchObject({ return_quantity: 2, issue_quantity: 2, remark: '更换' })
  expect(vm.exchangeSubmitting).toBe(false)
})
