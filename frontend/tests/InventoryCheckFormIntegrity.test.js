import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import InventoryCheck from '@/views/inventory/InventoryCheck.vue'

const mocks = vi.hoisted(() => ({
  list: vi.fn(), stats: vi.fn(), detail: vi.fn(), create: vi.fn(), update: vi.fn(),
  stock: vi.fn(), stocks: vi.fn(), validate: vi.fn(), permission: vi.fn(),
  error: vi.fn(), warning: vi.fn(), success: vi.fn()
}))
vi.mock('@/api', () => ({ inventoryApi: {
  getCheckList: mocks.list, getCheckStatistics: mocks.stats, getCheckDetail: mocks.detail,
  createCheck: mocks.create, updateCheck: mocks.update,
  getWarehouseLocations: async () => ({ data: [{ id: 1, name: '仓库一' }, { id: 2, name: '仓库二' }] }),
  getMaterialStock: mocks.stock, getStocks: mocks.stocks
} }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: mocks.permission }) }))
vi.mock('@/utils/searchConfig', () => ({ SEARCH_CONFIG: {}, searchMaterials: async () => [], mapMaterialData: x => x }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: vi.fn() } }))

const slot = { template: '<div><slot/><slot name="footer"/></div>' }
const source = readFileSync(resolve(process.cwd(), 'src/views/inventory/InventoryCheck.vue'), 'utf8')
const stubs = Object.fromEntries([...source.matchAll(/<((?:el-|[A-Z])[\w-]+)/g)].map(match => [
  match[1].replace(/(^|-)(\w)/g, (_, _separator, letter) => letter.toUpperCase()), true
]))
const global = {
  config: { warnHandler() {} },
  directives: { loading() {}, permission: (el, binding) => { el.setAttribute('data-permission', binding.value) } },
  stubs: {
    ...stubs, ElRow: slot, ElCol: slot, ElCard: slot,
    AppDialog: { props: ['modelValue'], template: '<section v-if="modelValue"><slot/><slot name="footer"/></section>' },
    ElForm: { props: ['model', 'rules', 'disabled'], methods: { validate: (...args) => mocks.validate(...args), resetFields() {} }, template: '<form><slot/></form>' },
    ElFormItem: { props: ['prop'], template: '<label :data-field="prop"><slot/></label>' },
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
  wrapper = mount(InventoryCheck, { global })
  await flushPromises()
  await wrapper.vm.openCheckDialog()
  await flushPromises()
  Object.assign(wrapper.vm.checkForm, { checkDate: '2026-10-31', checkType: 'random', warehouseId: 1,
    items: [{ materialId: 1, materialCode: 'M1', bookQuantity: 5, actualQuantity: 0, remarks: '全部盘亏' }] })
  return wrapper.vm
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.permission.mockReturnValue(true)
  mocks.validate.mockResolvedValue(true)
  mocks.list.mockResolvedValue({ data: { list: [], total: 0 } })
  mocks.stats.mockResolvedValue({ data: {} })
  mocks.create.mockResolvedValue({ data: { id: 5 } })
  mocks.update.mockResolvedValue({ data: {} })
  mocks.stock.mockResolvedValue({ data: { quantity: 5 } })
  mocks.detail.mockResolvedValue({ data: {
    id: 7, locationId: 1, checkDate: '2026-10-31', checkType: 'random', status: 'draft',
    items: [{ id: 70, materialId: 1, materialCode: 'M1', specification: 'A', bookQuantity: 5, actualQuantity: 0, unitId: 2 }]
  } })
})
afterEach(() => { wrapper?.unmount(); wrapper = null })

describe('inventory check document input', () => {
  test('aligns required fields and create permission, and submits an explicit zero without trusting the book count', async () => {
    mocks.permission.mockImplementation(permission => permission !== 'inventory:check:update')
    const vm = await open()
    expect(wrapper.get('[data-field="checkDate"]').exists()).toBe(true)
    expect(vm.checkRules.checkDate[0].required).toBe(true)
    expect(vm.checkRules.checkType[0].required).toBe(true)
    expect(wrapper.findAll('button').find(button => button.text() === '保存').attributes('data-permission')).toBe('inventory:check:create')
    await vm.submitCheckForm()
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith({
      checkDate: '2026-10-31', checkType: 'random', locationId: 1, remarks: '',
      items: [{ materialId: 1, bookQuantity: 5, actualQuantity: 0, remarks: '全部盘亏' }]
    })
  })

  test.each([null, undefined, '', ' ', -1, Infinity, 'bad'])('rejects invalid or uncounted actual quantity %s without losing the form', async actualQuantity => {
    const vm = await open()
    vm.checkForm.items[0].actualQuantity = actualQuantity
    await vm.submitCheckForm()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(vm.checkDialogVisible).toBe(true)
    expect(vm.submitting).toBe(false)
    expect(vm.checkForm.items[0].actualQuantity).toBe(actualQuantity)
  })

  test('uncounted quantities are shown as unknown instead of a false stock loss', async () => {
    const vm = await open()
    expect(vm.getDiff(5, null)).toBe('—')
    expect(vm.getDiffClass(5, null)).toBe('')
    expect(vm.getDiff(5, 0)).toBe('-5')
    expect(vm.getDiff(0.3, 0.1)).toBe('-0.2')
  })

  test('locks before asynchronous validation and preserves all input after a failed write', async () => {
    const vm = await open()
    const pending = deferred()
    mocks.validate.mockReturnValueOnce(pending.promise)
    mocks.create.mockRejectedValueOnce(new Error('保存失败'))
    const first = vm.submitCheckForm()
    await vm.submitCheckForm()
    expect(mocks.validate).toHaveBeenCalledTimes(1)
    expect(vm.submitting).toBe(true)
    pending.resolve(true)
    await first
    expect(mocks.create).toHaveBeenCalledTimes(1)
    expect(vm.checkForm.items[0]).toMatchObject({ materialId: 1, actualQuantity: 0, remarks: '全部盘亏' })
    expect(vm.checkDialogVisible).toBe(true)
    expect(vm.submitting).toBe(false)
  })

  test('a rejected field validation sends no request and no misleading server error', async () => {
    const vm = await open()
    mocks.validate.mockRejectedValueOnce({ checkDate: [{ message: '请选择盘点日期' }] })
    await vm.submitCheckForm()
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('a changed snapshot response retains the count for refresh and reconciliation', async () => {
    const vm = await open()
    mocks.create.mockRejectedValueOnce({ response: { status: 409, data: { message: '库存已变动，请重新核对实盘数量' } } })
    await vm.submitCheckForm()
    expect(vm.checkDialogVisible).toBe(true)
    expect(vm.checkForm.items[0]).toMatchObject({ bookQuantity: 5, actualQuantity: 0 })
    expect(mocks.error).toHaveBeenCalledWith('库存已变动，请重新核对实盘数量')
  })

  test('editing fills API fields, preserves explicit zero and immutable scope, and saves the displayed count', async () => {
    const vm = await open()
    await vm.editCheck(7)
    expect(vm.checkForm).toMatchObject({ checkDate: '2026-10-31', checkType: 'random', warehouseId: 1,
      items: [{ id: 70, materialId: 1, specification: 'A', bookQuantity: 5, actualQuantity: 0 }] })
    vm.addCheckItem()
    vm.removeCheckItem(0)
    expect(vm.checkForm.items).toHaveLength(1)
    await vm.submitCheckForm()
    expect(mocks.update).toHaveBeenCalledWith(7, expect.objectContaining({ items: [expect.objectContaining({ id: 70, materialId: 1, actualQuantity: 0 })] }))
  })

  test('a late stock response cannot overwrite a newer warehouse or a manually entered count', async () => {
    const vm = await open()
    const old = deferred()
    mocks.stock.mockReturnValueOnce(old.promise)
    const pending = vm.handleMaterialChange(1, 0)
    vm.checkForm.warehouseId = 2
    await vm.handleWarehouseChange()
    vm.checkForm.items[0].actualQuantity = 3
    old.resolve({ data: { quantity: 99 } })
    await pending
    expect(vm.checkForm.items[0]).toMatchObject({ bookQuantity: 5, actualQuantity: 3 })
    expect(vm.materialStockPending).toBe(0)
  })

  test('loading every warehouse page preserves the displayed API quantity fields', async () => {
    const vm = await open()
    mocks.stocks.mockResolvedValueOnce({ data: { list: [{ materialId: 1, materialCode: 'M1', quantity: 5 }], total: 2, pageSize: 1 } })
      .mockResolvedValueOnce({ data: { list: [{ materialId: 2, materialCode: 'M2', quantity: 7 }], total: 2, pageSize: 1 } })
    vm.selectionType = 'auto'
    await vm.loadWarehouseItems()
    expect(mocks.stocks).toHaveBeenCalledTimes(2)
    expect(vm.checkForm.items.map(item => [item.materialId, item.bookQuantity, item.actualQuantity])).toEqual([[1, 5, 5], [2, 7, 7]])
    vm.checkForm.warehouseId = 2
    await vm.handleWarehouseChange()
    expect(vm.checkForm.items).toEqual([])
  })
})

describe('inventory check statistics truthfulness', () => {
  test('a failed global statistics query cannot fabricate page counts or an accuracy rate', async () => {
    const vm = await open()
    const prior = { total: 200, inProgressCount: 60, completedCount: 140, accuracyRate: 0.8, profitLossAmount: 123 }
    vm.checkStats = prior
    vm.checkList = [{ id: 1, status: 'completed', profitLoss: 999 }]
    mocks.stats.mockRejectedValueOnce(new Error('统计不可用'))
    await vm.loadCheckStats()
    expect(vm.checkStats).toEqual(prior)
    expect(vm.statisticsError).toBeTruthy()
    await flushPromises()
    expect(wrapper.findAll('.stat-value').map(card => card.text())).toEqual(['—', '—', '—', '—', '—'])
  })

  test('successful zero statistics recover the unavailable cards without using a page estimate', async () => {
    const vm = await open()
    mocks.stats.mockRejectedValueOnce(new Error('统计不可用'))
    await vm.loadCheckStats()
    // This is the controller's real aggregate contract: it reports document
    // states and does not report an accuracy rate or profit/loss amount.
    const actual = { total: 0, draft: 0, pendingCount: 0, inProgressCount: 0, completedCount: 0, cancelledCount: 0 }
    mocks.stats.mockResolvedValueOnce({ data: actual })
    await vm.loadCheckStats()
    expect(vm.statisticsError).toBe('')
    expect(vm.checkStats).toEqual(actual)
    await flushPromises()
    expect(wrapper.findAll('.stat-value').map(card => card.text())).toEqual(['0', '0', '0', '—', '—'])
  })

  test('uses in-progress and completed counts from the HTTP contract rather than pending and complete aliases', async () => {
    const vm = await open()
    mocks.stats.mockResolvedValueOnce({ data: {
      total: 10, draft: 2, pendingCount: 3, inProgressCount: 1, completedCount: 4, cancelledCount: 0
    } })
    await vm.loadCheckStats()
    await flushPromises()
    expect(wrapper.findAll('.stat-value').map(card => card.text())).toEqual(['10', '1', '4', '—', '—'])
  })

  test('preserves explicitly reported zero metrics while rejecting malformed or absent metrics', async () => {
    const vm = await open()
    mocks.stats.mockResolvedValueOnce({ data: {
      total: 1, inProgressCount: 0, completedCount: 1, accuracyRate: 0, profitLossAmount: '0.00'
    } })
    await vm.loadCheckStats()
    await flushPromises()
    expect(wrapper.findAll('.stat-value').map(card => card.text())).toEqual(['1', '0', '1', '0.00%', '¥0.00'])
    mocks.stats.mockResolvedValueOnce({ data: {
      total: 1, inProgressCount: 0, completedCount: 1, accuracyRate: 'invalid', profitLossAmount: null
    } })
    await vm.loadCheckStats()
    await flushPromises()
    expect(wrapper.findAll('.stat-value').map(card => card.text())).toEqual(['1', '0', '1', '—', '—'])
  })
})
