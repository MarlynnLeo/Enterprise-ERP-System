import './helpers/registerBusinessTable'
import { defineComponent, h } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import SalesQuotations from '@/views/sales/SalesQuotations.vue'
import OutsourcedProcessing from '@/views/purchase/OutsourcedProcessing.vue'
import PurchaseReturns from '@/views/purchase/PurchaseReturns.vue'
import ReceiptDialog from '@/views/purchase/ReceiptDialog.vue'

const mocks = vi.hoisted(() => ({ validate: vi.fn(), create: vi.fn(), update: vi.fn(), list: vi.fn(), options: vi.fn(),
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }))
vi.mock('@/api', () => ({
  salesApi: { getQuotations: mocks.list, getQuotationStatistics: async () => ({ data: {} }), createQuotation: mocks.create, updateQuotation: mocks.update },
  purchaseApi: { outsourcedProcessing: { getList: mocks.list, create: mocks.create, update: mocks.update },
    getReturns: mocks.list, getReceipts: mocks.list, createReturn: mocks.create, updateReturn: mocks.update }, baseDataApi: { getWarehouses: mocks.options, getSuppliers: mocks.options },
}))
vi.mock('@/api/purchase', () => ({ purchaseApi: { outsourcedReceipts: { create: mocks.create, update: mocks.update } } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('vue-router', async original => ({ ...await original(), useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/components/inventory/InventoryApprovalPanel.vue', () => ({ default: { template: '<div/>' } }))
vi.mock('@/services/printService', () => ({ default: {} }))
vi.mock('@/utils/optionLoaders', () => ({
  loadCustomerOptions: mocks.options, searchCustomerOptions: mocks.options,
  loadCustomerPageOptions: mocks.options, searchCustomerPageOptions: mocks.options,
  loadMaterialPageOptions: mocks.options, searchMaterialPageOptions: mocks.options,
  loadOutsourcedMaterialOptions: mocks.options, loadOutsourcedSupplierOptions: mocks.options,
  searchOutsourcedMaterialOptions: mocks.options, searchOutsourcedSupplierOptions: mocks.options,
  loadOutsourcedReceiptProcessingOptions: mocks.options, searchOutsourcedReceiptProcessingOptions: mocks.options,
}))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))

const Slot = { template: '<div><slot/><slot name="actions"/><slot name="header"/><slot name="footer"/></div>' }
const Form = defineComponent({ setup(_props, { expose, slots }) {
  expose({ validate: mocks.validate, clearValidate() {}, resetFields() {} })
  return () => h('div', slots.default?.())
} })
const global = { directives: { loading() {}, permission() {} }, stubs: {
  PageHeader: Slot, FinanceQueryCard: Slot, BatchActionBar: true, AppDialog: { props: ['modelValue'], template: '<div v-if="modelValue"><slot/><slot name="footer"/></div>' },
  ElForm: Form, ElFormItem: Slot, ElRow: Slot, ElCol: Slot, ElCard: Slot, ElButton: Slot,
  ElInput: true, ElInputNumber: true, ElSelect: true, ElOption: true, ElDatePicker: true,
  ElTable: true, ElTableColumn: true, ElPagination: true, ElIcon: true, ElDivider: true,
  ElAlert: true, ElEmpty: true, EmptyState: true, ElTag: true, ElDescriptions: true,
  ElDescriptionsItem: true, ElTooltip: Slot, ElPopconfirm: true, ElSteps: true, ElStep: true,
} }
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
let wrapper
beforeEach(() => {
  vi.resetAllMocks()
  mocks.validate.mockResolvedValue(true)
  mocks.options.mockResolvedValue([])
  mocks.list.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.create.mockResolvedValue({ data: { id: 1 } })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

const cases = [
  { name: 'quotation', component: SalesQuotations, open: 'showCreateDialog', submit: 'submitQuotation', form: 'quotationForm', visible: 'dialogVisible', busy: 'quotationSaving',
    data: { customerId: 1, validityDate: '2026-11-30', items: [{ productId: 2, quantity: 3, unitPrice: 4 }] }, lines: 'items' },
  { name: 'outsourced processing', component: OutsourcedProcessing, open: 'handleAddProcessing', submit: 'handleProcessingSubmit', form: 'processingForm', visible: 'processingDialogVisible', busy: 'processing',
    data: { supplierId: 1, processingDate: '2026-10-31', expectedDeliveryDate: '2026-11-30', materials: [{ materialId: 1, quantity: 2 }], products: [{ productId: 2, quantity: 3, unitPrice: 4, totalPrice: 999 }] }, lines: 'products' },
]
describe.each(cases)('$name submit integrity', page => {
  const prepare = async () => {
    wrapper = mount(page.component, { global })
    await flushPromises()
    wrapper.vm[page.open]()
    await flushPromises()
    Object.assign(wrapper.vm[page.form], structuredClone(page.data))
  }
  test('locks before asynchronous validation and preserves input on failed save', async () => {
    await prepare()
    const validation = deferred(), request = deferred()
    mocks.validate.mockReturnValueOnce(validation.promise)
    mocks.create.mockReturnValueOnce(request.promise)
    const saving = wrapper.vm[page.submit]()
    await wrapper.vm[page.submit]()
    wrapper.vm[page.open]()
    expect(mocks.validate).toHaveBeenCalledTimes(1)
    expect(wrapper.vm[page.busy]).toBe(true)
    validation.resolve(true)
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    await wrapper.vm[page.submit]()
    request.reject(new Error('保存失败'))
    await saving
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(wrapper.vm[page.form][page.lines][0].quantity).toBe(3)
    expect(wrapper.vm[page.busy]).toBe(false)
    await wrapper.vm[page.submit]()
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(wrapper.vm[page.visible]).toBe(false)
  })
  test.each(['empty', 'missing-product', 'zero-quantity', 'infinite-quantity', 'negative-price', 'blank-price'])('rejects %s before writing', async problem => {
    await prepare()
    const model = wrapper.vm[page.form], row = model[page.lines][0]
    if (problem === 'empty') model[page.lines] = []
    if (problem === 'missing-product') row.productId = ''
    if (problem === 'zero-quantity') row.quantity = 0
    if (problem === 'infinite-quantity') row.quantity = Infinity
    if (problem === 'negative-price') row.unitPrice = -1
    if (problem === 'blank-price') row.unitPrice = ''
    await wrapper.vm[page.submit]()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.message.error).toHaveBeenCalledTimes(1)
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(wrapper.vm[page.busy]).toBe(false)
  })
  test('does not misreport validation rejection as a network failure', async () => {
    await prepare()
    mocks.validate.mockRejectedValueOnce({ supplierId: '必填' })
    await wrapper.vm[page.submit]()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(wrapper.vm[page.busy]).toBe(false)
  })
})

test('outsourced processing recalculates line totals from quantity and unit price', async () => {
  wrapper = mount(OutsourcedProcessing, { global })
  await flushPromises()
  wrapper.vm.handleAddProcessing()
  await flushPromises()
  Object.assign(wrapper.vm.processingForm, structuredClone(cases[1].data))
  await wrapper.vm.handleProcessingSubmit()
  expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({ products: [expect.objectContaining({ totalPrice: 12 })] }))
})

describe.each(['purchase return', 'outsourced receipt'])('%s validation lock', kind => {
  const prepare = async () => {
    const isReturn = kind === 'purchase return'
    wrapper = mount(isReturn ? PurchaseReturns : ReceiptDialog, { global, props: isReturn ? {} : { visible: true, mode: 'create' } })
    await flushPromises()
    if (isReturn) wrapper.vm.showAddDialog()
    await flushPromises()
    const model = isReturn ? wrapper.vm.returnDialog.form : wrapper.vm.receiptForm
    Object.assign(model, { receiptId: 1, processingId: 1, supplierId: 1, operator: '测试',
      items: [{ materialId: 2, productId: 2, actualQuantity: 3, returnQuantity: 3, returnableQuantity: 5,
        expectedQuantity: 5, receivedQuantity: 5, returnReason: '质量原因', price: 4, unitPrice: 4 }] })
    return { isReturn, model, save: () => isReturn ? wrapper.vm.submitReturn() : wrapper.vm.handleSubmit(), busy: () => isReturn ? wrapper.vm.submitLoading : wrapper.vm.processing }
  }
  test('blocks a second save during validation and keeps failed input', async () => {
    const form = await prepare(), validation = deferred(), request = deferred()
    mocks.validate.mockReturnValueOnce(validation.promise)
    mocks.create.mockReturnValueOnce(request.promise)
    const saving = form.save()
    await form.save()
    expect(mocks.validate).toHaveBeenCalledTimes(1)
    expect(form.busy()).toBe(true)
    validation.resolve(true)
    await flushPromises()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    request.reject(new Error('保存失败'))
    await saving
    expect(form.busy()).toBe(false)
    expect(form.model.items).toHaveLength(1)
    expect(mocks.message.success).not.toHaveBeenCalled()
  })
  test('releases the save lock after invalid input', async () => {
    const form = await prepare()
    mocks.validate.mockRejectedValueOnce({ operator: '必填' })
    await form.save()
    expect(form.busy()).toBe(false)
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
  })
  test('rejects a nonfinite quantity before sending', async () => {
    const form = await prepare()
    form.model.items[0][form.isReturn ? 'returnQuantity' : 'actualQuantity'] = Infinity
    await form.save()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(form.busy()).toBe(false)
  })
})
