import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineComponent, h, nextTick } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import Print from '@/views/system/Print.vue'

const state = vi.hoisted(() => ({
  list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), validate: vi.fn(), confirm: vi.fn(),
  error: vi.fn(), warning: vi.fn(), allowed: true,
}))
vi.mock('@/services/printService', () => ({
  default: { getPrintTemplates: state.list, createPrintTemplate: state.create, updatePrintTemplate: state.update, deletePrintTemplate: state.remove },
  normalizeSystemSettings: () => [],
  normalizePrintData: data => data,
}))
vi.mock('@/api/system', () => ({ systemApi: { getSettings: async () => ({ data: [] }) } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => state.allowed }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { success: vi.fn(), error: state.error, warning: state.warning } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: state.confirm } }))

const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const Slot = { inheritAttrs: false, template: '<div><slot/><slot name="actions"/><slot name="footer"/></div>' }
const Dialog = { props: ['modelValue', 'title', 'showClose', 'closeOnClickModal', 'closeOnPressEscape'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' }
const Form = defineComponent({ setup(_, { slots, expose }) { expose({ validate: state.validate, clearValidate() {} }); return () => h('form', {}, slots.default?.()) } })
const Button = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
let wrapper
const open = async () => {
  const source = readFileSync(resolve(process.cwd(), 'src/views/system/Print.vue'), 'utf8')
  const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true]))
  wrapper = mount(Print, { global: {
    config: { warnHandler() {} }, directives: { loading() {}, permission() {} },
    stubs: { ...stubs, AppDialog: Dialog, ElForm: Form, ElFormItem: Slot, ElRow: Slot, ElCol: Slot, ElRadioGroup: Slot, ElCard: Slot, ElButton: Button, BusinessTable: true },
  } })
  await flushPromises()
  return wrapper.vm
}
beforeEach(() => {
  state.allowed = true
  for (const key of ['list', 'create', 'update', 'remove', 'validate', 'confirm', 'error', 'warning']) state[key].mockReset()
  state.list.mockResolvedValue({ data: { list: [], total: 0 } })
  state.create.mockResolvedValue({}); state.update.mockResolvedValue({}); state.remove.mockResolvedValue({})
  state.validate.mockResolvedValue(true); state.confirm.mockResolvedValue(true)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

describe('print template editor lifecycle', () => {
  test('new after editing clears the old ID, default flag and server fields', async () => {
    const vm = await open()
    vm.openTemplateDialog({ id: 91, name: '旧模板', module: 'sales', templateType: 'sales_order', content: '<p>旧内容</p>', isDefault: 1, paperSize: 'A5', orientation: 'landscape', createdBy: 2 })
    expect(vm.currentTemplate).toMatchObject({ id: 91, is_default: 1, paper_size: 'A5' })
    vm.templateDialogVisible = false; vm.openTemplateDialog(); await nextTick()
    expect(vm.currentTemplate.id).toBeUndefined()
    expect(vm.currentTemplate).toMatchObject({ name: '', is_default: 0, paper_size: 'A4', orientation: 'portrait' })
    expect(vm.currentTemplate.createdBy).toBeUndefined()
    vm.currentTemplate.name = '新模板'
    await vm.savePrintTemplate()
    expect(state.create).toHaveBeenCalledTimes(1); expect(state.update).not.toHaveBeenCalled()
  })
  test('locks before asynchronous validation and sends an immutable save payload', async () => {
    const vm = await open(); vm.openTemplateDialog(); await nextTick()
    vm.currentTemplate.name = '冻结模板'
    const validation = deferred(); state.validate.mockReturnValueOnce(validation.promise)
    const saving = deferred(); state.create.mockReturnValueOnce(saving.promise)
    const request = vm.savePrintTemplate(); await vm.savePrintTemplate(); vm.openTemplateDialog({ id: 99, name: '其他' })
    expect(state.validate).toHaveBeenCalledTimes(1); expect(vm.savingTemplate).toBe(true)
    expect(vm.currentTemplate.name).toBe('冻结模板')
    await nextTick()
    const dialog = wrapper.findComponent(Dialog)
    expect(dialog.props()).toMatchObject({ showClose: false, closeOnClickModal: false, closeOnPressEscape: false })
    validation.resolve(true); await flushPromises()
    vm.currentTemplate.name = '迟到变更'
    expect(state.create.mock.calls[0][0].name).toBe('冻结模板')
    saving.resolve({}); await request
    expect(state.create).toHaveBeenCalledTimes(1); expect(vm.templateDialogVisible).toBe(false)
  })
  test('validation rejection keeps the editor open without a request', async () => {
    const vm = await open(); vm.openTemplateDialog(); await nextTick()
    state.validate.mockRejectedValueOnce({ template_type: ['required'] })
    await vm.savePrintTemplate()
    expect(state.create).not.toHaveBeenCalled(); expect(vm.templateDialogVisible).toBe(true); expect(vm.savingTemplate).toBe(false)
  })
  test('failed saves retain user input and can be retried', async () => {
    const vm = await open(); vm.openTemplateDialog(); await nextTick()
    vm.currentTemplate.content = '<p>保留输入</p>'
    state.create.mockRejectedValueOnce(new Error('保存失败'))
    await vm.savePrintTemplate()
    expect(vm.templateDialogVisible).toBe(true); expect(vm.currentTemplate.content).toBe('<p>保留输入</p>')
    await vm.savePrintTemplate()
    expect(state.create).toHaveBeenCalledTimes(2); expect(vm.templateDialogVisible).toBe(false)
  })
  test('saved templates are not presented as failed when the list refresh fails', async () => {
    const vm = await open(); vm.openTemplateDialog(); await nextTick()
    state.list.mockRejectedValueOnce(new Error('列表不可用'))
    await vm.savePrintTemplate()
    expect(vm.templateDialogVisible).toBe(false); expect(state.create).toHaveBeenCalledTimes(1)
    expect(state.warning).toHaveBeenCalledWith('模板已保存，列表刷新失败，请刷新重试')
  })
  test('closed editors and missing permissions cannot write', async () => {
    const vm = await open(); await vm.savePrintTemplate(); expect(state.validate).not.toHaveBeenCalled()
    state.allowed = false; vm.openTemplateDialog(); expect(vm.templateDialogVisible).toBe(false)
    vm.templateDialogVisible = true; await vm.savePrintTemplate(); await vm.deletePrintTemplate(1)
    expect(state.create).not.toHaveBeenCalled(); expect(state.confirm).not.toHaveBeenCalled()
  })
  test('new searches return to page one and older responses cannot replace the latest list', async () => {
    const vm = await open(); const old = deferred(); state.list.mockReturnValueOnce(old.promise)
    const previous = vm.fetchPrintTemplates()
    vm.templatesQuery.page = 4
    state.list.mockResolvedValueOnce({ data: { list: [{ id: 2, name: '最新', status: 1, isDefault: 0 }], total: 1 } })
    await vm.handleTemplatesSearch()
    old.resolve({ data: { list: [{ id: 1, name: '旧结果' }], total: 1 } }); await previous
    expect(vm.templatesQuery.page).toBe(1); expect(vm.printTemplates.map(row => row.id)).toEqual([2])
  })
  test('delete prevents repeated confirmation dialogs and duplicate requests', async () => {
    const vm = await open(); const confirmation = deferred(); state.confirm.mockReturnValueOnce(confirmation.promise)
    const deletion = vm.deletePrintTemplate(91); await vm.deletePrintTemplate(91)
    expect(state.confirm).toHaveBeenCalledTimes(1); expect(state.remove).not.toHaveBeenCalled()
    confirmation.resolve(true); await deletion; expect(state.remove).toHaveBeenCalledTimes(1)
  })
});
