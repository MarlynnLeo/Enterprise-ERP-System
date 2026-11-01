import { defineComponent, effectScope } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { flushPromises, mount } from '@vue/test-utils'
import { ElForm, ElFormItem } from 'element-plus/es/components/form/index'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { useOrderForm } from '@/views/sales/composables/useOrderForm'
import { usePurchaseOrderForm } from '@/views/purchase/composables/usePurchaseOrderForm'

const mocks = vi.hoisted(() => ({
  sales: { createOrder: vi.fn(), updateOrder: vi.fn(), getOrder: vi.fn() },
  purchase: { createOrder: vi.fn(), updateOrder: vi.fn(), getOrder: vi.fn(), getLatestPrices: vi.fn() },
  suppliers: vi.fn(), customer: vi.fn(), materials: vi.fn(), materialsByIds: vi.fn(), checkInventory: vi.fn(), confirm: vi.fn(), refresh: vi.fn(),
  message: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api', () => ({
  salesApi: mocks.sales, purchaseApi: mocks.purchase,
  supplierApi: { getSupplierOptions: mocks.suppliers }, baseDataApi: { getCustomer: mocks.customer, getMaterials: mocks.materials, getMaterialsByIds: mocks.materialsByIds }, financeApi: {},
}))
vi.mock('@/utils/optionLoaders', () => ({ loadCustomerPageOptions: vi.fn(), searchCustomerPageOptions: vi.fn() }))
vi.mock('@/utils/searchConfig', () => ({ searchMaterials: vi.fn() }))
vi.mock('@/composables/useInventoryCheck', () => ({ checkInventory: mocks.checkInventory }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('element-plus/es/components/loading/index', () => ({ ElLoading: { service: () => ({ close() {} }) } }))

const pending = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const scopes = []
const wrappers = []
const detail = (kind, id) => ({ data: {
  id, orderNo: `${kind}-${id}`, customerId: 1, supplierId: 1, customerName: '客户',
  deliveryDate: '2026-10-26', orderDate: '2026-10-25', expectedDeliveryDate: '2026-10-26',
  status: 'draft', items: [{ materialId: id, quantity: 2, unitPrice: 10, price: 10, taxRate: 0 }],
} })
function prepare(kind, customState) {
  const scope = effectScope()
  scopes.push(scope)
  const state = customState || scope.run(() => kind === 'sales'
    ? useOrderForm(mocks.refresh, vi.fn()) : usePurchaseOrderForm(mocks.refresh))
  const sales = kind === 'sales'
  const model = sales ? state.form : state.orderForm
  Object.assign(model, {
    customerId: 1, supplierId: 1, deliveryDate: '2026-10-26', orderDate: '2026-10-25',
    expectedDeliveryDate: '2026-10-26', remark: '保留输入', notes: '保留输入',
    items: [{ materialId: 1, quantity: 2, unitPrice: 10, price: 10, taxRate: 0 }],
  })
  const validate = vi.fn().mockResolvedValue(true)
  if (sales) {
    state.dialogVisible.value = true
    state.formRef.value = { validate }
  } else {
    state.orderDialog.visible = true
    state.orderFormRef.value = { validate }
  }
  return {
    state, model, validate, api: mocks[kind],
    save: sales ? state.handleSubmit : state.submitOrderForm,
    edit: id => sales ? state.handleEdit({ id }) : state.openOrderDialog(id),
    add: sales ? state.handleAdd : state.handleCreate,
    visible: () => sales ? state.dialogVisible.value : state.orderDialog.visible,
    close: () => { if (sales) state.dialogVisible.value = false; else state.orderDialog.visible = false },
    busy: () => sales ? state.formSaving.value : state.orderDialog.saving,
    loading: () => sales ? state.dialogLoading.value : state.orderDialog.loading,
    number: () => sales ? state.form.id : state.orderForm.orderNumber,
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  setActivePinia(createPinia())
  mocks.checkInventory.mockResolvedValue([])
  mocks.confirm.mockResolvedValue('confirm')
  mocks.suppliers.mockResolvedValue({ data: [{ id: 1, name: '供应商' }] })
  mocks.customer.mockResolvedValue({ data: { id: 1, name: '客户' } })
  mocks.refresh.mockResolvedValue(undefined)
  for (const kind of ['sales', 'purchase']) {
    mocks[kind].createOrder.mockResolvedValue({ data: { id: 10 } })
    mocks[kind].updateOrder.mockResolvedValue({ data: { id: 10 } })
    mocks[kind].getOrder.mockImplementation(async id => detail(kind, id))
  }
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount())
  scopes.splice(0).forEach(scope => scope.stop())
})

describe.each(['sales', 'purchase'])('%s order form', kind => {
  test('locks validation and saving, retains failed input and retries exactly once', async () => {
    const form = prepare(kind), validation = pending(), request = pending()
    form.validate.mockReturnValueOnce(validation.promise)
    form.api.createOrder.mockReturnValueOnce(request.promise)
    const first = form.save()
    await form.save()
    await form.add()
    await form.edit(2)
    expect(form.busy()).toBe(true)
    expect(form.model.items[0].materialId).toBe(1)
    expect(form.validate).toHaveBeenCalledTimes(1)
    validation.resolve(true)
    await flushPromises()
    expect(form.api.createOrder).toHaveBeenCalledTimes(1)
    await form.save()
    request.reject(new Error('网络断开'))
    await first
    expect(form.visible()).toBe(true)
    expect(form.busy()).toBe(false)
    expect(form.model.items).toHaveLength(1)
    expect(form.model.items[0].quantity).toBe(2)
    expect(mocks.message.success).not.toHaveBeenCalled()
    await form.save()
    expect(form.api.createOrder).toHaveBeenCalledTimes(2)
    expect(form.visible()).toBe(false)
  })

  test('validation errors retain the form without a false network error', async () => {
    const form = prepare(kind)
    form.validate.mockRejectedValue({ deliveryDate: [{ message: '必填' }] })
    await form.save()
    expect(form.api.createOrder).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(form.busy()).toBe(false)
    expect(form.visible()).toBe(true)
  })

  test('a failed list refresh does not describe a committed order as a failed save', async () => {
    const form = prepare(kind)
    mocks.refresh.mockRejectedValueOnce(new Error('列表失败'))
    await form.save()
    expect(form.api.createOrder).toHaveBeenCalledTimes(1)
    expect(mocks.message.success).toHaveBeenCalledTimes(1)
    expect(mocks.message.warning).toHaveBeenCalledWith(expect.stringContaining('订单已保存'))
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(form.visible()).toBe(false)
  })

  test('older edit responses cannot overwrite the newer order or release its loading state', async () => {
    const form = prepare(kind), older = pending(), newer = pending()
    form.api.getOrder.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise)
    const first = form.edit(1)
    await flushPromises()
    const second = form.edit(2)
    await flushPromises()
    older.resolve(detail(kind, 1))
    await first
    expect(form.loading()).toBe(true)
    newer.resolve(detail(kind, 2))
    await second
    expect(form.number()).toBe(kind === 'sales' ? 2 : 'purchase-2')
    expect(form.model.items[0].materialId).toBe(2)
    expect(form.loading()).toBe(false)
  })

  test('closing an edit ignores the late error and does not reopen the form', async () => {
    const form = prepare(kind), read = pending()
    form.api.getOrder.mockReturnValueOnce(read.promise)
    const opening = form.edit(2)
    await flushPromises()
    form.close()
    read.reject(new Error('迟到错误'))
    await opening
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(form.visible()).toBe(false)
    expect(form.loading()).toBe(false)
  })

  test('a failed edit cannot submit a previously opened order or become a create operation', async () => {
    const form = prepare(kind)
    await form.edit(1)
    form.api.getOrder.mockRejectedValueOnce(new Error('无法读取第二张单'))
    await form.edit(2)
    expect(form.visible()).toBe(false)
    expect(form.model.items).toEqual([])
    await form.save()
    expect(form.api.createOrder).not.toHaveBeenCalled()
    expect(form.api.updateOrder).not.toHaveBeenCalled()
  })

  test.each(['missing-material', 'infinite-quantity', 'negative-quantity', 'infinite-price', 'negative-price'])('rejects invalid line: %s', async problem => {
    const form = prepare(kind), line = form.model.items[0]
    if (problem === 'missing-material') form.model.items.push({ quantity: 2, unitPrice: 5, price: 5 })
    if (problem === 'infinite-quantity') line.quantity = Infinity
    if (problem === 'negative-quantity') line.quantity = -1
    if (problem === 'infinite-price') line.price = line.unitPrice = Infinity
    if (problem === 'negative-price') line.price = line.unitPrice = -1
    await form.save()
    expect(form.api.createOrder).not.toHaveBeenCalled()
    expect(mocks.message.error).toHaveBeenCalledTimes(1)
    expect(form.busy()).toBe(false)
  })
})

test('sales locks during inventory confirmation and releases a cancelled confirmation', async () => {
  const form = prepare('sales'), confirmation = pending()
  mocks.checkInventory.mockResolvedValue([{ materialName: '产品', quantity: 2, currentStock: 0 }])
  mocks.confirm.mockReturnValueOnce(confirmation.promise)
  const first = form.save()
  await flushPromises()
  await form.save()
  expect(mocks.checkInventory).toHaveBeenCalledTimes(1)
  expect(mocks.confirm).toHaveBeenCalledTimes(1)
  confirmation.reject('cancel')
  await first
  expect(form.api.createOrder).not.toHaveBeenCalled()
  expect(form.visible()).toBe(true)
  expect(form.busy()).toBe(false)
  expect(mocks.message.error).not.toHaveBeenCalled()
})

test('sales validates its required delivery date with the native form before creating an order', async () => {
  let state
  const wrapper = mount(defineComponent({
    components: { ElForm, ElFormItem },
    setup() {
      state = useOrderForm(mocks.refresh, vi.fn())
      state.dialogVisible.value = true
      Object.assign(state.form, { customerId: 1, deliveryDate: '', items: [{ materialId: 1, quantity: 2, unitPrice: 10 }] })
      return state
    },
    template: '<el-form ref="formRef" :model="form" :rules="rules"><el-form-item prop="deliveryDate" /></el-form>',
  }))
  wrappers.push(wrapper)
  await state.handleSubmit()
  await flushPromises()
  await vi.waitFor(() => expect(wrapper.text()).toContain('请选择交付日期'))
  expect(mocks.sales.createOrder).not.toHaveBeenCalled()
  expect(mocks.checkInventory).not.toHaveBeenCalled()
  state.form.deliveryDate = '2026-10-26'
  await state.handleSubmit()
  expect(mocks.sales.createOrder).toHaveBeenCalledTimes(1)
})

describe('sales material entry integrity', () => {
  test.each(['missing', 'failed'])('a %s lookup preserves the typed code instead of selecting an old suggestion', async outcome => {
    const { state, model } = prepare('sales')
    model.items[0] = { code: 'NEW', quantity: 2 }
    state.filteredProducts.value = [{ id: 99, code: 'OLD', name: '旧物料' }]
    if (outcome === 'failed') mocks.materials.mockRejectedValueOnce(new Error('查询失败'))
    else mocks.materials.mockResolvedValueOnce({ data: [] })
    await state.handleMaterialEnter(0)
    expect(model.items[0]).toEqual({ code: 'NEW', quantity: 2 })
  })

  test.each(['remove', 'replace', 'edit-code', 'close'])('a late lookup cannot overwrite a row after %s', async action => {
    const { state, model, close } = prepare('sales'), request = pending()
    model.items = [{ code: 'NEW', quantity: 2 }, { code: 'OTHER', quantity: 3 }]
    mocks.materials.mockReturnValueOnce(request.promise)
    const loading = state.handleMaterialEnter(0)
    if (action === 'remove') model.items.splice(0, 1)
    if (action === 'replace') model.items = [{ code: 'NEXT', quantity: 4 }]
    if (action === 'edit-code') model.items[0].code = 'CHANGED'
    if (action === 'close') close()
    request.resolve({ data: [{ id: 20, code: 'NEW', name: '新物料', price: 10 }] })
    await loading
    expect(model.items.every(row => !row.materialId)).toBe(true)
  })

  test('editing a selected material code clears its old identity before save', async () => {
    const { state, model, save } = prepare('sales')
    Object.assign(model.items[0], { code: 'OLD', materialCode: 'OLD', materialName: '旧物料' })
    state.handleMaterialInput('NEW', 0)
    expect(model.items[0]).toMatchObject({ code: 'NEW', materialId: '', materialName: '', unitPrice: null })
    await save()
    expect(mocks.sales.createOrder).not.toHaveBeenCalled()
  })
})

test('purchase price recalculation keeps an empty quantity empty', () => {
  const { state, model } = prepare('purchase')
  Object.assign(model.items[0], { quantity: null, price: 10 })
  state.recalculatePrice(model.items[0])
  expect(model.items[0]).toMatchObject({ quantity: null, totalPrice: null, taxAmount: null })
})

test('purchase Enter does not select a stale suggestion for another code', () => {
  const { state, model } = prepare('purchase')
  model.items = [{ materialDisplay: 'NEW', quantity: 2 }]
  state.filteredProducts.value = [{ id: 99, code: 'OLD', name: '旧物料' }]
  state.handleMaterialEnter(0)
  expect(model.items[0].materialId).toBeUndefined()
})

test('closing the purchase requisition merge confirmation leaves current lines untouched', async () => {
  const { state, model } = prepare('purchase')
  state.selectedMaterials.value = [{ materialId: 9, quantity: 5, requisitionId: 3 }]
  mocks.confirm.mockRejectedValueOnce('close')
  await state.confirmMaterialSelection()
  expect(model.items).toEqual([expect.objectContaining({ materialId: 1, quantity: 2 })])
  expect(model.requisitionId).toBeNull()
  expect(state.orderDialog.saving).toBe(false)
  expect(mocks.message.error).not.toHaveBeenCalled()
})

test('purchase requisition merge uses a selection snapshot and adds numeric quantities', async () => {
  const { state, model } = prepare('purchase'), request = pending()
  model.items[0].quantity = '2'
  state.selectedMaterials.value = [{ materialId: 1, quantity: 5, requisitionId: 3 }]
  mocks.materialsByIds.mockReturnValueOnce(request.promise)
  mocks.purchase.getLatestPrices.mockResolvedValue({ data: {} })
  const adding = state.confirmMaterialSelection()
  await flushPromises()
  state.selectedMaterials.value = [{ materialId: 99, quantity: 100, requisitionId: 9 }]
  await state.confirmMaterialSelection()
  expect(mocks.materialsByIds).toHaveBeenCalledTimes(1)
  request.resolve({ data: [] })
  await adding
  expect(model.items).toEqual([expect.objectContaining({ materialId: 1, quantity: 7, taxRate: 0 })])
  expect(model.requisitionId).toBe(3)
  expect(state.orderDialog.saving).toBe(false)
})
