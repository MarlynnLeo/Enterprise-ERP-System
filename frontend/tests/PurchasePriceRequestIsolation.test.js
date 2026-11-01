import { effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { usePurchaseOrderForm } from '@/views/purchase/composables/usePurchaseOrderForm'

const mocks = vi.hoisted(() => ({
  latest: vi.fn(), batch: vi.fn(),
  message: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn() }),
}))
vi.mock('@/api', () => ({
  purchaseApi: { getLatestPrice: mocks.latest, getLatestPrices: mocks.batch },
  supplierApi: {}, baseDataApi: {}, financeApi: {},
}))
vi.mock('@/utils/searchConfig', () => ({ searchMaterials: vi.fn() }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const price = (value, source = 'supplier_history') => ({ data: { price: value, source, autoFill: true } })
const material = id => ({ id, code: `M${id}`, name: `物料${id}`, taxRate: 0.13 })
const scopes = []
function prepare() {
  const scope = effectScope()
  scopes.push(scope)
  const state = scope.run(() => usePurchaseOrderForm(vi.fn()))
  state.orderDialog.visible = true
  state.orderForm.supplierId = 1
  state.addMaterialRow()
  state.orderForm.items[0].quantity = 3
  return state
}

beforeEach(() => { vi.resetAllMocks(); setActivePinia(createPinia()) })
afterEach(() => { scopes.splice(0).forEach(scope => scope.stop()) })

test('a delayed reference price preserves the user price and calculated total', async () => {
  const state = prepare(), request = deferred()
  mocks.latest.mockReturnValueOnce(request.promise)
  const selecting = state.handleMaterialSelect(material(1), 0)
  const row = state.orderForm.items[0]
  row.price = 12.34
  state.recalculatePrice(row)
  request.resolve(price(10))
  await selecting
  expect(row.price).toBe(12.34)
  expect(state.calculateTotalAmount()).toBe('41.83')
  expect(row.priceSource).toBeNull()
  expect(mocks.message).not.toHaveBeenCalled()
})

test('removing a pending row cannot put its price on the next row', async () => {
  const state = prepare(), request = deferred()
  mocks.latest.mockReturnValueOnce(request.promise)
  const selecting = state.handleMaterialSelect(material(1), 0)
  state.addMaterialRow()
  Object.assign(state.orderForm.items[1], { materialId: 2, quantity: 4, price: 20 })
  state.removeItem(0)
  request.resolve(price(10))
  await selecting
  expect(state.orderForm.items).toHaveLength(1)
  expect(state.orderForm.items[0]).toMatchObject({ materialId: 2, quantity: 4, price: 20 })
})

test('the latest material selection owns the row even when an older request fails', async () => {
  const state = prepare(), older = deferred(), newer = deferred()
  mocks.latest.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
  const first = state.handleMaterialSelect(material(1), 0)
  const second = state.handleMaterialSelect(material(2), 0)
  newer.resolve(price(20))
  await second
  older.reject(new Error('迟到失败'))
  await first
  expect(state.orderForm.items[0]).toMatchObject({ materialId: 2, price: 20, priceSource: 'supplier_history' })
  expect(mocks.message).toHaveBeenCalledTimes(1)
})

test('switching suppliers prevents an old material price from being applied', async () => {
  const state = prepare(), older = deferred(), newer = deferred()
  mocks.latest.mockReturnValueOnce(older.promise)
  mocks.batch.mockReturnValueOnce(newer.promise)
  const first = state.handleMaterialSelect(material(1), 0)
  state.orderForm.supplierId = 2
  const second = state.handleSupplierChange(2)
  newer.resolve({ data: { 1: { price: 22, source: 'supplier_history', autoFill: true } } })
  await second
  older.resolve(price(10))
  await first
  expect(state.orderForm.items[0].price).toBe(22)
})

test('supplier repricing preserves a manual edit made while loading', async () => {
  const state = prepare(), request = deferred()
  Object.assign(state.orderForm.items[0], { materialId: 1, price: 10 })
  mocks.batch.mockReturnValueOnce(request.promise)
  const loading = state.handleSupplierChange(1)
  state.orderForm.items[0].price = 15
  request.resolve({ data: { 1: { price: 20, source: 'supplier_history', autoFill: true } } })
  await loading
  expect(state.orderForm.items[0].price).toBe(15)
  expect(mocks.message.success).not.toHaveBeenCalled()
})

test('closing and reopening a form invalidates pending prices', async () => {
  const state = prepare(), request = deferred()
  mocks.latest.mockReturnValueOnce(request.promise)
  const selecting = state.handleMaterialSelect(material(1), 0)
  state.orderDialog.visible = false
  state.orderDialog.visible = true
  request.resolve(price(10))
  await selecting
  expect(state.orderForm.items[0].price).toBeNull()
  expect(mocks.message).not.toHaveBeenCalled()
})

test('a current price response carries its source metadata and computes tax', async () => {
  const state = prepare()
  mocks.latest.mockResolvedValue({ data: { price: 10, source: 'supplier_metal_range', autoFill: true,
    metalSymbol: 'CU', metalPrice: 80000, metalPriceSchemeId: 5, metalPriceItemId: 8 } })
  await state.handleMaterialSelect(material(1), 0)
  expect(state.orderForm.items[0]).toMatchObject({ price: 10, priceSource: 'supplier_metal_range', metalSymbol: 'CU',
    metalPrice: 80000, metalPriceSchemeId: 5, metalPriceItemId: 8 })
  expect(state.calculateTotalAmount()).toBe('33.90')
})
