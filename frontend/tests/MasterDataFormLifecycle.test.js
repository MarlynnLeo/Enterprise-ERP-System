import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import CustomerForm from '@/views/baseData/components/CustomerFormDialog.vue'
import SupplierForm from '@/views/baseData/components/SupplierFormDialog.vue'
import MaterialForm from '@/views/baseData/components/MaterialFormDialog.vue'
import BomForm from '@/views/baseData/components/BomFormDialog.vue'

const mocks = vi.hoisted(() => ({
  validate: vi.fn(),
  customer: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  supplier: { create: vi.fn(), update: vi.fn() },
  material: { create: vi.fn(), update: vi.fn(), attachments: vi.fn(), upload: vi.fn(), detail: vi.fn(), code: vi.fn(), previous: vi.fn() },
  bom: { create: vi.fn(), update: vi.fn(), list: vi.fn() },
  upload: vi.fn(),
  message: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() },
}))
vi.mock('@/api/baseData', () => ({ baseDataApi: { createCustomer: mocks.customer.create, updateCustomer: mocks.customer.update, getCustomers: mocks.customer.list } }))
vi.mock('@/api/supplier', () => ({ supplierApi: { createSupplier: mocks.supplier.create, updateSupplier: mocks.supplier.update } }))
vi.mock('@/api/material', () => ({ materialApi: {
  createMaterial: mocks.material.create, updateMaterial: mocks.material.update,
  getMaterialAttachments: mocks.material.attachments, uploadMaterialAttachment: mocks.material.upload,
  getMaterial: mocks.material.detail, getNextMaterialCode: mocks.material.code, getLatestMaterialByCategory: mocks.material.previous,
} }))
vi.mock('@/api/bom', () => ({ bomApi: { createBom: mocks.bom.create, updateBom: mocks.bom.update, getBoms: mocks.bom.list } }))
vi.mock('@/api/common', () => ({ commonApi: { uploadFile: mocks.upload } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({ loadSettings() {}, defaultVATRate: 13, vatRateOptions: [13], formatTaxRate: value => `${value}%` }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks.message }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn().mockResolvedValue('confirm') } }))

const Dialog = defineComponent({
  props: ['modelValue', 'showClose', 'closeOnClickModal', 'closeOnPressEscape'],
  emits: ['update:modelValue', 'close'],
  template: '<section v-if="modelValue"><slot/><footer><slot name="footer"/></footer></section>',
})
const Form = defineComponent({
  props: ['model', 'disabled'],
  setup(_props, { expose, slots }) {
    expose({ validate: (...args) => mocks.validate(...args), resetFields() {}, clearValidate() {} })
    return () => h('form', {}, slots.default?.())
  },
})
const Button = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
const Slot = { template: '<div><slot/></div>' }
const deferred = () => {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const definitions = [
  { kind: 'customer', Component: CustomerForm, file: 'CustomerFormDialog' },
  { kind: 'supplier', Component: SupplierForm, file: 'SupplierFormDialog' },
  { kind: 'material', Component: MaterialForm, file: 'MaterialFormDialog' },
  { kind: 'bom', Component: BomForm, file: 'BomFormDialog' },
]
const record = (id = 7) => ({
  id, code: `TEST-${id}`, name: `审计资料${id}`, status: 0,
  contactPerson: '测试联系人', contactPhone: '0912345678', remark: '保留输入',
  productId: id + 10, productCode: `PRODUCT-${id}`, version: 'V1.1', categoryId: 2, unitId: 1, materialType: 'raw',
  details: [{ id: 71, materialId: 27, materialCode: 'MAT-27', quantity: 2, baseQuantity: 1, unitId: 1, unitName: '个' }],
})
let wrapper
const button = label => wrapper.findAll('button').find(item => item.text().trim() === label)
const open = async (definition, editData = record()) => {
  const source = readFileSync(resolve(process.cwd(), `src/views/baseData/components/${definition.file}.vue`), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)]
    .map(match => [match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true]))
  wrapper = mount(definition.Component, {
    props: { modelValue: true, editData, productCategoryOptions: [{ id: 1, code: '10', children: [{ id: 2, code: '1001' }] }] },
    global: { config: { warnHandler() {} }, stubs: { ...stubs, AppDialog: Dialog, ElForm: Form, ElButton: Button, ElFormItem: Slot, ElRow: Slot, ElCol: Slot } },
  })
  await flushPromises()
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.validate.mockResolvedValue(true)
  for (const definition of definitions) {
    mocks[definition.kind].create.mockResolvedValue({ data: { id: 100 } })
    mocks[definition.kind].update.mockResolvedValue({ data: { id: 7 } })
  }
  mocks.material.attachments.mockResolvedValue({ data: [] })
  mocks.material.detail.mockResolvedValue({ data: { unitId: 1 } })
  mocks.material.code.mockResolvedValue({ data: { nextSequence: 1 } })
  mocks.material.previous.mockResolvedValue({ data: null })
  mocks.material.upload.mockResolvedValue({})
  mocks.bom.list.mockResolvedValue({ data: { list: [] } })
  mocks.upload.mockResolvedValue({ data: { url: '/uploads/test-bom.pdf' } })
})
afterEach(() => wrapper?.unmount())

describe.each(definitions)('$kind dialog form lifecycle', definition => {
  test('locks validation, inputs and close before the first await, then retains a failed save for one retry', async () => {
    await open(definition)
    const validation = deferred(), request = deferred()
    mocks.validate.mockReturnValueOnce(validation.promise)
    mocks[definition.kind].update.mockReturnValueOnce(request.promise)
    const saving = wrapper.vm.submitForm()
    await wrapper.vm.submitForm()
    await nextTick()
    wrapper.vm.handleClose()
    wrapper.findComponent(Dialog).vm.$emit('update:modelValue', false)
    expect(wrapper.vm.submitting).toBe(true)
    expect(wrapper.findComponent(Form).props('disabled')).toBe(true)
    expect(wrapper.findComponent(Dialog).props()).toMatchObject({ showClose: false, closeOnClickModal: false, closeOnPressEscape: false })
    expect(button('取消').element.disabled).toBe(true)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(mocks.validate).toHaveBeenCalledTimes(1)
    validation.resolve(true)
    await flushPromises()
    expect(mocks[definition.kind].update).toHaveBeenCalledTimes(1)
    await wrapper.vm.submitForm()
    request.reject(new Error('网络暂时中断'))
    await saving
    expect(wrapper.vm.submitting).toBe(false)
    expect(wrapper.vm.form.remark).toBe('保留输入')
    expect(wrapper.emitted('success')).toBeUndefined()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.vm.submitForm()
    expect(mocks[definition.kind].update).toHaveBeenCalledTimes(2)
    expect(wrapper.emitted('success')).toHaveLength(1)
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  test('failed validation releases the lock without a write or a false server error', async () => {
    await open(definition)
    mocks.validate.mockRejectedValueOnce({ name: [{ message: '必填' }] })
    await wrapper.vm.submitForm()
    expect(mocks[definition.kind].update).not.toHaveBeenCalled()
    expect(mocks[definition.kind].create).not.toHaveBeenCalled()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(wrapper.vm.submitting).toBe(false)
    expect(wrapper.vm.form.id).toBe(7)
  })

  test('an old validation cannot save another record or release its pending validation lock', async () => {
    await open(definition)
    const oldValidation = deferred(), newValidation = deferred()
    mocks.validate.mockReturnValueOnce(oldValidation.promise).mockReturnValueOnce(newValidation.promise)
    const oldSave = wrapper.vm.submitForm()
    await wrapper.setProps({ modelValue: false, editData: null })
    await wrapper.setProps({ modelValue: true, editData: record(8) })
    const newSave = wrapper.vm.submitForm()
    oldValidation.resolve(true)
    await oldSave
    expect(wrapper.vm.submitting).toBe(true)
    expect(mocks[definition.kind].update).not.toHaveBeenCalled()
    expect(wrapper.vm.form.id).toBe(8)
    newValidation.resolve(true)
    await newSave
    expect(mocks[definition.kind].update).toHaveBeenCalledExactlyOnceWith(8, expect.any(Object))
  })

  test.each(['success', 'failure'])('late %s from another record cannot close, reset or unlock the current save', async outcome => {
    await open(definition)
    const oldRequest = deferred(), newRequest = deferred()
    mocks[definition.kind].update.mockReturnValueOnce(oldRequest.promise).mockReturnValueOnce(newRequest.promise)
    const oldSave = wrapper.vm.submitForm()
    await flushPromises()
    await wrapper.setProps({ editData: record(8) })
    const newSave = wrapper.vm.submitForm()
    await flushPromises()
    if (outcome === 'success') oldRequest.resolve({})
    else oldRequest.reject(new Error('旧请求失败'))
    await oldSave
    expect(wrapper.vm.form.id).toBe(8)
    expect(wrapper.vm.submitting).toBe(true)
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(mocks.message.error).not.toHaveBeenCalled()
    expect(mocks.message.success).not.toHaveBeenCalled()
    newRequest.resolve({})
    await newSave
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    expect(wrapper.emitted('success')).toHaveLength(1)
  })
})

test.each(definitions.slice(0, 2))('$kind read-only dialog cannot submit programmatically', async definition => {
  await open(definition)
  await wrapper.setProps({ readonly: true })
  await wrapper.vm.submitForm()
  expect(mocks.validate).not.toHaveBeenCalled()
  expect(mocks[definition.kind].update).not.toHaveBeenCalled()
})

test('BOM keeps its lock during unit preparation and discards preparation after another record opens', async () => {
  const data = record()
  data.details[0].unitId = null
  await open(definitions[3], data)
  const unit = deferred()
  mocks.material.detail.mockReturnValueOnce(unit.promise)
  const saving = wrapper.vm.submitForm()
  await flushPromises()
  await wrapper.vm.submitForm()
  wrapper.vm.addDetail()
  wrapper.vm.addSubDetailForRow(wrapper.vm.form.details[0])
  expect(wrapper.vm.form.details).toHaveLength(1)
  expect(wrapper.vm.submitting).toBe(true)
  expect(mocks.material.detail).toHaveBeenCalledTimes(1)
  for (const label of ['添加', '删除', '子件', '取消']) expect(button(label).element.disabled).toBe(true)
  await wrapper.setProps({ editData: record(8) })
  unit.resolve({ data: { unitId: 99 } })
  await saving
  expect(mocks.bom.update).not.toHaveBeenCalled()
  expect(wrapper.vm.form.details[0].unitId).toBe(1)
})

test('BOM version collision retries only once with the new version and one uploaded file', async () => {
  await open(definitions[3], null)
  Object.assign(wrapper.vm.form, { productId: 17, version: 'V1.1', details: record().details, attachment: new File(['bom'], 'bom.pdf', { type: 'application/pdf' }) })
  mocks.bom.list.mockResolvedValueOnce({ data: { list: [{ version: 'V1.2' }] } }).mockResolvedValueOnce({ data: { list: [{ version: 'V1.3' }] } })
  mocks.bom.create.mockRejectedValueOnce(new Error('uk_product_version Duplicate entry')).mockResolvedValueOnce({})
  await wrapper.vm.submitForm()
  expect(mocks.bom.create.mock.calls.map(call => call[0].version)).toEqual(['V1.3', 'V1.4'])
  expect(mocks.bom.create.mock.calls.every(call => call[0].attachment === '/uploads/test-bom.pdf')).toBe(true)
  expect(mocks.upload).toHaveBeenCalledTimes(1)
  expect(wrapper.emitted('success')).toHaveLength(1)
})

test('an old product version lookup cannot replace the current product version', async () => {
  await open(definitions[3], null)
  const oldVersion = deferred(), currentVersion = deferred()
  mocks.bom.list.mockReturnValueOnce(oldVersion.promise).mockReturnValueOnce(currentVersion.promise)
  wrapper.vm.form.productId = 17
  const first = wrapper.vm.handleProductChange(17)
  wrapper.vm.form.productId = 18
  const second = wrapper.vm.handleProductChange(18)
  oldVersion.resolve({ data: { list: [{ version: 'V9.9' }] } })
  await first
  expect(wrapper.vm.form.version).toBe('V1.1')
  currentVersion.resolve({ data: { list: [{ version: 'V1.2' }] } })
  await second
  expect(wrapper.vm.form.version).toBe('V1.3')
})

test('late material attachment results cannot replace files in the next material form', async () => {
  const oldFiles = deferred(), currentFiles = deferred()
  mocks.material.attachments.mockReturnValueOnce(oldFiles.promise).mockReturnValueOnce(currentFiles.promise)
  await open(definitions[2])
  await wrapper.setProps({ editData: record(8) })
  oldFiles.resolve({ data: [{ fileName: 'old.pdf', url: '/old.pdf' }] })
  await flushPromises()
  expect(wrapper.vm.attachmentFileList).toEqual([])
  currentFiles.resolve({ data: [{ fileName: 'new.pdf', url: '/new.pdf' }] })
  await flushPromises()
  expect(wrapper.vm.attachmentFileList).toEqual([{ name: 'new.pdf', url: '/new.pdf' }])
})

test.each(['customer', 'material'])('%s automatic code does not overwrite a manually entered code', async kind => {
  const definition = definitions.find(item => item.kind === kind)
  await open(definition, null)
  wrapper.vm.form.categoryId = 2
  const lookup = deferred()
  mocks[kind === 'customer' ? 'customer' : 'material'][kind === 'customer' ? 'list' : 'code'].mockReturnValueOnce(lookup.promise)
  const generating = kind === 'customer' ? wrapper.vm.generateCode() : wrapper.vm.regenerateMaterialCode()
  wrapper.vm.form.code = 'MANUAL-20261025'
  lookup.resolve(kind === 'customer' ? { data: { total: 5, list: [] } } : { data: { nextSequence: 9 } })
  await generating
  expect(wrapper.vm.form.code).toBe('MANUAL-20261025')
})
