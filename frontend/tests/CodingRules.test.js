import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { flushPromises, mount, shallowMount } from '@vue/test-utils'
import { ElForm, ElFormItem } from 'element-plus/es/components/form/index'
import { ElInputNumber } from 'element-plus/es/components/input-number/index'
import { ElInput } from 'element-plus/es/components/input/index'
import CodingRules from '@/views/system/CodingRules.vue'

const mocks = vi.hoisted(() => ({ getList: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), getSequences: vi.fn(), resetSequence: vi.fn(), hasPermission: vi.fn(), confirm: vi.fn(), success: vi.fn(), warning: vi.fn(), error: vi.fn(), leave: vi.fn(), routeUpdate: vi.fn() }))
vi.mock('@/api/enhanced', () => ({ codingRuleApi: mocks }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: mocks.hasPermission }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))
vi.mock('vue-router', () => ({ onBeforeRouteLeave: mocks.leave, onBeforeRouteUpdate: mocks.routeUpdate }))

let wrapper
const mountRules = async (renderForm = false) => {
  wrapper = shallowMount(CodingRules, {
    global: {
      directives: { loading: () => {}, permission: () => {} },
      stubs: { ...Object.fromEntries([
        'PageHeader', 'FinanceQueryCard', 'AppDialog', 'EmptyState', 'ElButton', 'ElTag',
        'ElForm', 'ElFormItem', 'ElInput', 'ElInputNumber', 'ElSelect', 'ElOption', 'ElCard',
        'ElTable', 'ElTableColumn', 'ElIcon', 'ElRow', 'ElCol', 'ElSwitch', 'ElDrawer',
        'ElDescriptions', 'ElDescriptionsItem', 'ElPopconfirm',
      ].map(name => [name, true])), AppDialog: renderForm ? { template: '<div><slot /></div>' } : true },
    },
  })
  await flushPromises()
  if (renderForm) wrapper.vm.$.setupState.formRef = { validate: async () => true }
}

const rule = overrides => ({
  id: 5, businessType: 'purchase_order', name: '采购编号', prefix: 'PO', dateFormat: 'YYMMDD',
  separator: '', sequenceLength: 3, resetCycle: 'daily', initialValue: 1, step: 1,
  description: '', isActive: 1, hasIssuedSequences: 0, ...overrides,
})
const Slot = { template: '<div><slot/><slot name="actions"/><slot name="footer"/></div>' }
const Button = { props: ['disabled', 'loading'], emits: ['click'], template: '<button :disabled="disabled || loading" @click="$emit(\'click\')"><slot/></button>' }
const Table = { props: ['data'], template: '<div><slot/><div v-for="row in data" :key="row.id"><slot name="actions" :row="row"/></div></div>' }
const Dialog = { props: ['modelValue'], template: '<section v-if="modelValue"><slot/><slot name="footer"/></section>' }
const mountRulesUi = async rows => {
  mocks.getList.mockResolvedValue({ data: { list: rows, total: rows.length } })
  wrapper = mount(CodingRules, {
    global: {
      components: { ElForm, ElFormItem, ElInputNumber, ElInput },
      directives: { loading: () => {}, permission: () => {} },
      stubs: {
        PageHeader: Slot, FinanceQueryCard: true, AppDialog: Dialog, BusinessTable: Table,
        ElButton: Button, ElRow: Slot, ElCol: Slot, ElCard: Slot, ElIcon: Slot,
        ElSelect: true, ElOption: true, ElOptionGroup: true, ElSwitch: true,
        ElAlert: { props: ['title'], template: '<p>{{ title }}<slot/></p>' },
        ElTableColumn: true, ElTag: true, ElDrawer: true, EmptyState: true,
        ElDescriptions: true, ElDescriptionsItem: true, ElPopconfirm: true,
      },
    },
  })
  await flushPromises()
}
const button = label => wrapper.findAll('button').find(item => item.text() === label)

beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.getList.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.hasPermission.mockReturnValue(true)
  mocks.confirm.mockResolvedValue(true)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 8, 12, 10, 0, 0))
})

afterEach(() => {
  wrapper?.unmount()
  vi.useRealTimers()
})

describe('coding rule management', () => {
  test('deleting locks rendered edit/create buttons and handler saves until completion', async () => {
    const row = rule()
    let finish
    mocks.delete.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountRulesUi([row])
    await button('删除').trigger('click'); await flushPromises()
    expect(mocks.delete).toHaveBeenCalledWith(5)
    expect(button('编辑').element.disabled).toBe(true)
    expect(button('新增规则').element.disabled).toBe(true)
    wrapper.vm.openForm(row)
    expect(wrapper.vm.formVis).toBe(false)
    wrapper.vm.formVis = true; wrapper.vm.form = row
    await wrapper.vm.handleSave()
    expect(mocks.update).not.toHaveBeenCalled()
    finish({}); await flushPromises()
    expect(wrapper.vm.deleting).toBe(false)
  })
  test('real Element form can deactivate issued legacy rules with an empty prefix without clamping numeric history', async () => {
    const row = rule({ prefix: '', dateFormat: '', sequenceLength: 12, step: 101, hasIssuedSequences: 1 })
    await mountRulesUi([row])
    expect(button('删除').element.disabled).toBe(true)
    await button('编辑').trigger('click'); await flushPromises()
    expect(wrapper.vm.numberingLocked).toBe(true)
    expect(wrapper.findAllComponents(ElInputNumber)).toHaveLength(0)
    expect(wrapper.vm.form.sequenceLength).toBe(12); expect(wrapper.vm.form.step).toBe(101)
    wrapper.vm.form.isActive = 0
    await button('保存').trigger('click'); await flushPromises()
    expect(mocks.update).toHaveBeenCalledWith(5, expect.objectContaining({ prefix: '', dateFormat: '', sequenceLength: 12, step: 101, isActive: 0 }))
    expect(wrapper.vm.formVis).toBe(false)
  })
  test('issued delete is rejected by the handler before confirmation', async () => {
    await mountRules()
    await wrapper.vm.handleDelete(rule({ hasIssuedSequences: 1 }))
    expect(mocks.confirm).not.toHaveBeenCalled(); expect(mocks.delete).not.toHaveBeenCalled()
    expect(mocks.warning).toHaveBeenCalledWith(expect.stringContaining('停用'))
  })
  test('a conflict refreshes numbering safety while preserving unsaved editable metadata for retry', async () => {
    await mountRules()
    wrapper.vm.openForm(rule())
    Object.assign(wrapper.vm.form, { name: '保留名称', resetCycle: 'monthly', isActive: 0 })
    const latest = rule({ hasIssuedSequences: 1 })
    mocks.update.mockRejectedValueOnce({ response: { status: 409, data: { message: '规则已发号，编号配置不能修改' } } })
    mocks.getList.mockResolvedValueOnce({ data: { list: [latest], total: 1 } })
    await wrapper.vm.handleSave()
    expect(wrapper.vm.formVis).toBe(true); expect(wrapper.vm.numberingLocked).toBe(true)
    expect(wrapper.vm.form.resetCycle).toBe('daily'); expect(wrapper.vm.form.name).toBe('保留名称')
    expect(wrapper.vm.form.isActive).toBe(0); expect(wrapper.vm.dirty).toBe(true)
    await wrapper.vm.handleSave()
    expect(mocks.update).toHaveBeenLastCalledWith(5, expect.objectContaining({ resetCycle: 'daily', name: '保留名称', isActive: 0 }))
    expect(wrapper.vm.formVis).toBe(false)
  })
  test('a deleted record keeps input visible and blocks a second misleading save', async () => {
    await mountRules()
    wrapper.vm.openForm(rule())
    wrapper.vm.form.name = '保留以便复制'
    mocks.update.mockRejectedValueOnce({ response: { status: 404, data: { message: '编码规则已被删除' } } })
    await wrapper.vm.handleSave(); await wrapper.vm.handleSave()
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(wrapper.vm.formMissing).toBe(true); expect(wrapper.vm.formVis).toBe(true)
    expect(wrapper.vm.form.name).toBe('保留以便复制')
  })
  test('permission is checked again after asynchronous form validation', async () => {
    await mountRules(true)
    wrapper.vm.openForm(rule())
    let finish
    wrapper.vm.$.setupState.formRef = { validate: () => new Promise(resolve => { finish = resolve }) }
    const request = wrapper.vm.handleSave()
    mocks.hasPermission.mockReturnValue(false); finish(true); await request
    expect(mocks.update).not.toHaveBeenCalled(); expect(wrapper.vm.saving).toBe(false)
  })
  test.each([
    { dateFormat: '', resetCycle: 'daily' }, { dateFormat: 'YY', resetCycle: 'monthly' },
    { step: 0 }, { step: 0.5 }, { initialValue: -1 }, { sequenceLength: 11 },
  ])('unsafe new configuration %j never reaches the API', async overrides => {
    await mountRules()
    wrapper.vm.openForm(); Object.assign(wrapper.vm.form, rule({ id: undefined, ...overrides }))
    await wrapper.vm.handleSave()
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.warning).toHaveBeenCalled()
    expect(wrapper.vm.formVis).toBe(true); expect(wrapper.vm.saving).toBe(false)
  })
  test('saving locks editing, closing and leaving until completion and cannot create twice', async () => {
    let finish
    mocks.create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountRules(true)
    wrapper.vm.openForm()
    Object.assign(wrapper.vm.form, { businessType: 'new_type', name: '待保存', prefix: 'NP' })
    const save = wrapper.vm.handleSave()
    await flushPromises()
    expect(wrapper.find('el-form-stub').attributes('disabled')).toBe('true')
    expect(wrapper.find('el-form-stub').attributes()).toHaveProperty('inert')
    await wrapper.vm.closeForm()
    expect(wrapper.vm.formVis).toBe(true)
    expect(await mocks.leave.mock.calls[0][0]()).toBe(false)
    wrapper.vm.openForm({ id: 22, name: '不可换单' })
    expect(wrapper.vm.form.name).toBe('待保存')
    await wrapper.vm.handleSave()
    expect(mocks.create).toHaveBeenCalledTimes(1)
    finish({ data: { id: 21 } })
    await save
    expect(wrapper.vm.formVis).toBe(false)
    expect(await mocks.leave.mock.calls[0][0]()).toBe(true)
    await wrapper.vm.handleSave()
    expect(mocks.create).toHaveBeenCalledTimes(1)
  })
  test('failed saves preserve input and allow retry', async () => {
    mocks.create.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { id: 21 } })
    await mountRules()
    wrapper.vm.openForm()
    Object.assign(wrapper.vm.form, { businessType: 'new_type', name: '保留名称', prefix: 'NP' })
    await wrapper.vm.handleSave()
    expect(wrapper.vm.formVis).toBe(true)
    expect(wrapper.vm.saving).toBe(false)
    expect(wrapper.vm.form.name).toBe('保留名称')
    await wrapper.vm.handleSave()
    expect(mocks.create).toHaveBeenCalledTimes(2)
    expect(wrapper.vm.formVis).toBe(false)
  })
  test('a completed request cannot close a replacement form or report success after unmount', async () => {
    let finish
    mocks.create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountRules()
    wrapper.vm.openForm()
    const save = wrapper.vm.handleSave()
    wrapper.unmount()
    finish({ data: { id: 21 } })
    await save
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.getList).toHaveBeenCalledTimes(1)
  })
  test('unexpected later model edits are not silently marked saved or closed', async () => {
    let finish
    mocks.create.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    await mountRules()
    wrapper.vm.openForm()
    wrapper.vm.form.name = 'submitted name'
    const save = wrapper.vm.handleSave()
    wrapper.vm.form.name = 'unsent name'
    finish({ data: { id: 21 } })
    await save
    expect(mocks.create.mock.calls[0][0].name).toBe('submitted name')
    expect(wrapper.vm.dirty).toBe(true)
    expect(wrapper.vm.formVis).toBe(true)
  })
  test('loads every page so rules beyond the first page can be found and edited', async () => {
    const firstPage = Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: `规则${index + 1}` }))
    const lastRule = { id: 101, name: '出库单', businessType: 'inventory_outbound', preview: 'OUT260912002' }
    mocks.getList
      .mockResolvedValueOnce({ data: { list: firstPage, total: 101 } })
      .mockResolvedValueOnce({ data: { list: [lastRule], total: 101 } })

    await mountRules()
    wrapper.vm.keyword = '出库单'

    expect(mocks.getList).toHaveBeenNthCalledWith(1, { page: 1, pageSize: 100 })
    expect(mocks.getList).toHaveBeenNthCalledWith(2, { page: 2, pageSize: 100 })
    expect(wrapper.vm.tableData).toHaveLength(101)
    expect(wrapper.vm.filteredData).toEqual([lastRule])
  })

  test('previews and saves a new compact daily rule starting at 001', async () => {
    await mountRules()
    wrapper.vm.openForm()
    Object.assign(wrapper.vm.form, { businessType: 'inventory_outbound', name: '出库单', prefix: 'OUT' })

    expect(wrapper.vm.livePreview).toBe('OUT260912001')
    await wrapper.vm.handleSave()

    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      dateFormat: 'YYMMDD', separator: '', sequenceLength: 3, initialValue: 1, step: 1,
    }))
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test.each([
    ['YYMM', 7, 'PP2609007'],
    ['YY', 12, 'PP26012'],
    ['', 0, 'PP000'],
  ])('previews %s using the actual configured initial value', async (dateFormat, initialValue, code) => {
    await mountRules()
    wrapper.vm.openForm({ id: 1, prefix: 'PP', dateFormat, initialValue, sequenceLength: 3, separator: '' })

    expect(wrapper.vm.livePreview).toBe(code)
  })
})
