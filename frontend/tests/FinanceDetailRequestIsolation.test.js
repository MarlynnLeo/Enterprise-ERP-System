import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import ActualCost from '@/views/finance/cost/ActualCost.vue'
import StandardCost from '@/views/finance/cost/StandardCost.vue'
import CostVariance from '@/views/finance/cost/CostVariance.vue'
import CostLedger from '@/views/finance/cost/CostLedger.vue'
import VoucherDetailModal from '@/views/finance/gl/entries/VoucherDetailModal.vue'
import TaxReturns from '@/views/finance/tax/TaxReturns.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({
  actual: vi.fn(), standard: vi.fn(), variance: vi.fn(), ledger: vi.fn(),
  entry: vi.fn(), items: vi.fn(), print: vi.fn(), preview: vi.fn(), error: vi.fn(),
  taxReturn: vi.fn(), taxSubmit: vi.fn(), confirm: vi.fn()
}))
vi.mock('@/api', () => ({ financeApi: { cost: {
  getActualCost: async () => ({ data: [] }), getActualCostDetail: mocks.actual,
  getStandardCostList: async () => ({ data: [] }), getStandardCost: mocks.standard,
  getVariance: async () => ({ data: [] }), getVarianceDetail: mocks.variance,
  getCostLedger: async () => ({ data: [] }), getCostLedgerTask: mocks.ledger,
  getCostCenterOptions: async () => ({ data: [] })
}, tax: { getReturns: async () => ({ data: [] }), getReturn: mocks.taxReturn, submitReturn: mocks.taxSubmit }
}, baseDataApi: {}, salesApi: {} }))
vi.mock('@/api/finance', () => ({ financeApi: { getEntry: mocks.entry, getEntryItems: mocks.items } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => true }) }))
vi.mock('@/stores/finance', () => ({ useFinanceStore: () => ({ isLoaded: false, taxConfig: {}, loadSettings: async () => {} }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/services/printService', () => ({ default: { generateByDefaultTemplate: mocks.print, previewDocument: mocks.preview } }))
vi.mock('element-plus', () => ({ ElMessage: { error: mocks.error } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error, success: vi.fn() } }))
vi.mock('element-plus/es/components/message-box/index', () => ({ ElMessageBox: { confirm: mocks.confirm } }))

const global = {
  config: { warnHandler: () => {} }, components: { AppDialog }, directives: financeDirectives,
  stubs: { ...financeStubs, teleport: true, AppDialog: false, ElTableColumn: true,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot name="header"/><slot/><slot name="footer"/></section>' },
    EntryVoucherSheet: { props: ['entry', 'items'], template: '<p data-sheet>{{ entry.id }}:{{ items.map(item => item.description).join() }}</p>' }
  }
}
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
const row = id => ({ id, productId: id, taskId: id, orderNumber: `PO-${id}`, productName: `产品${id}` })
const pages = [
  { Page: ActualCost, method: 'viewDetail', request: mocks.actual, visible: 'detailDialogVisible', current: 'currentDetail', rows: 'costList' },
  { Page: StandardCost, method: 'viewDetail', request: mocks.standard, visible: 'detailDialogVisible', current: 'currentDetail', rows: 'costList' },
  { Page: CostVariance, method: 'viewDetail', request: mocks.variance, visible: 'detailDialogVisible', current: 'currentDetail', rows: 'varianceList' },
  { Page: CostLedger, method: 'showDrilldown', request: mocks.ledger, visible: 'drilldownVisible', current: 'drilldownData', rows: 'ledgerList' }
]
let wrapper
const button = label => wrapper.findAll('button').find(item => item.text() === label)
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  for (const page of pages) page.request.mockImplementation(async id => ({ data: { ...row(id), details: {} } }))
  mocks.entry.mockImplementation(async id => ({ data: { id, entryNumber: `JE-${id}`, items: [{ description: `分录${id}` }] } }))
  mocks.print.mockResolvedValue('<p>凭证</p>')
  mocks.confirm.mockResolvedValue('confirm')
  mocks.taxReturn.mockImplementation(async id => ({ data: { id, returnPeriod: `2026-0${id}`, returnType: '企业所得税', status: '草稿' } }))
  mocks.taxSubmit.mockResolvedValue({ data: {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

describe.each(pages)('$Page.__name detail request ownership', page => {
  test('a failed initial switch after reopening cannot reveal a retained record or accept an obsolete response', async () => {
    wrapper = mount(page.Page, { global })
    await flushPromises()
    await wrapper.vm[page.method](row(1))
    await nextTick()
    wrapper.vm[page.visible] = false
    await nextTick()
    expect(wrapper.vm[page.current].id).toBe(1)

    const pending = deferred()
    page.request.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('新详情失败'))
    const old = wrapper.vm[page.method](row(2))
    await nextTick()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    await wrapper.vm[page.method](row(3))
    await nextTick()
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    pending.resolve({ data: row(2) })
    await old
    expect(wrapper.vm[page.current].id).toBe(1)
    expect(wrapper.vm[page.visible]).toBe(false)

    await wrapper.vm[page.method](row(3))
    page.request.mockRejectedValueOnce(new Error('切换失败'))
    await wrapper.vm[page.method](row(4))
    await nextTick()
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(wrapper.vm[page.current].id).toBe(3)
    expect(wrapper.find('[data-dialog]').exists()).toBe(true)
  })

  test.each(['resolve', 'reject'])('closing and reopening ignores an old %s', async settle => {
    wrapper = mount(page.Page, { global })
    await flushPromises()
    wrapper.vm[page.rows] = [row(1), row(2)]
    const pending = deferred()
    page.request.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm[page.method](row(1))
    await nextTick()
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(wrapper.vm[page.current]).toBeNull()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    await wrapper.vm[page.method](row(2))
    pending[settle](settle === 'resolve' ? { data: row(1) } : new Error('过期请求失败'))
    await old
    expect(wrapper.vm[page.current].id).toBe(2)
    expect(wrapper.vm[page.visible]).toBe(true)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('a late result cannot reopen a closed detail', async () => {
    wrapper = mount(page.Page, { global })
    await flushPromises()
    const pending = deferred()
    page.request.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm[page.method](row(1))
    await nextTick()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    pending.resolve({ data: row(1) })
    await request
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.vm[page.current]).toBeNull()
  })

  test('leaving a cached page invalidates pending details', async () => {
    const shown = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => shown.value ? h(page.Page) : null }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(page.Page).vm
    const pending = deferred()
    page.request.mockReturnValueOnce(pending.promise)
    const request = vm[page.method](row(1))
    shown.value = false
    await nextTick()
    pending.resolve({ data: row(1) })
    await request
    expect(vm[page.visible]).toBe(false)
    expect(vm[page.current]).toBeNull()
  })
})

describe('linked voucher detail isolation', () => {
  test('keeps the latest header and lines together when an older line request finishes later', async () => {
    mocks.entry.mockResolvedValueOnce({ data: { id: 1, entryNumber: 'JE-1' } })
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise)
    wrapper = mount(VoucherDetailModal, { props: { modelValue: true, voucherId: 1 }, global })
    await flushPromises()
    await wrapper.setProps({ voucherId: 2 })
    await flushPromises()
    pending.resolve({ data: [{ description: '旧分录' }] })
    await flushPromises()
    expect(wrapper.get('[data-sheet]').text()).toBe('2:分录2')
    expect(mocks.items).toHaveBeenCalledExactlyOnceWith(1)
  })

  test('closing invalidates data and an outstanding print preview', async () => {
    wrapper = mount(VoucherDetailModal, { props: { modelValue: true, voucherId: 1 }, global })
    await flushPromises()
    const pending = deferred()
    mocks.print.mockReturnValueOnce(pending.promise)
    await button('打印凭证').trigger('click')
    await wrapper.setProps({ modelValue: false })
    pending.resolve('<p>旧凭证</p>')
    await flushPromises()
    expect(mocks.preview).not.toHaveBeenCalled()
    expect(wrapper.vm.entry.id).toBe(1)
    expect(wrapper.find('[data-sheet]').exists()).toBe(false)
    expect(wrapper.vm.printLoading).toBe(false)
  })

  test('rejects a response for a different voucher before any action can use it', async () => {
    mocks.entry.mockResolvedValueOnce({ data: { id: 9, items: [] } })
    wrapper = mount(VoucherDetailModal, { props: { modelValue: true, voucherId: 1 }, global })
    await flushPromises()
    expect(wrapper.vm.entry).toBeNull()
    expect(wrapper.find('[data-sheet]').exists()).toBe(false)
    expect(button('打印凭证')).toBeUndefined()
  })
})

describe('tax return detail isolation', () => {
  test('a failed reopening keeps the retained tax return hidden and permits a fresh retry', async () => {
    wrapper = mount(TaxReturns, { global })
    await flushPromises()
    await wrapper.vm.handleView(row(1))
    await nextTick()
    wrapper.vm.viewDialogVisible = false
    await nextTick()
    mocks.taxReturn.mockRejectedValueOnce(new Error('详情失败'))
    await wrapper.vm.handleView(row(2))
    await nextTick()
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.viewData.id).toBe(1)
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    await wrapper.vm.handleView(row(2))
    expect(wrapper.vm.viewData.id).toBe(2)
    mocks.taxReturn.mockRejectedValueOnce(new Error('切换失败'))
    await wrapper.vm.handleView(row(3))
    expect(wrapper.vm.viewDialogVisible).toBe(true)
    expect(wrapper.vm.viewData.id).toBe(2)
  })

  test.each(['resolve', 'reject'])('a closed request cannot replace a reopened return after an old %s', async settle => {
    wrapper = mount(TaxReturns, { global })
    await flushPromises()
    const pending = deferred()
    mocks.taxReturn.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm.handleView(row(1))
    await nextTick()
    expect(wrapper.vm.viewDialogVisible).toBe(true)
    expect(button('提交申报')).toBeUndefined()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    await wrapper.vm.handleView(row(2))
    pending[settle](settle === 'resolve' ? { data: { id: 1 } } : new Error('旧请求失败'))
    await old
    expect(wrapper.vm.viewData.id).toBe(2)
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('closing during the first request does not reopen a detail', async () => {
    wrapper = mount(TaxReturns, { global })
    await flushPromises()
    const pending = deferred()
    mocks.taxReturn.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.handleView(row(1))
    await nextTick()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    pending.resolve({ data: { id: 1 } })
    await request
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.viewData).toEqual({})
  })

  test('leaving a cached page invalidates a pending return detail', async () => {
    const shown = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => shown.value ? h(TaxReturns) : null }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(TaxReturns).vm
    const pending = deferred()
    mocks.taxReturn.mockReturnValueOnce(pending.promise)
    const request = vm.handleView(row(1))
    shown.value = false
    await nextTick()
    pending.resolve({ data: { id: 1 } })
    await request
    expect(vm.viewDialogVisible).toBe(false)
    expect(vm.viewData).toEqual({})
  })

  test('submission locks navigation and retains its return ID when the dialog is closed', async () => {
    wrapper = mount(TaxReturns, { global })
    await flushPromises()
    wrapper.vm.tableData = [row(1), row(2)]
    await wrapper.vm.handleView(row(1))
    const confirmation = deferred()
    mocks.confirm.mockReturnValueOnce(confirmation.promise)
    const request = wrapper.vm.handleSubmit(wrapper.vm.viewData)
    await nextTick()
    expect(button('下一条').element.disabled).toBe(true)
    await wrapper.vm.handleView(row(2))
    expect(mocks.taxReturn).toHaveBeenCalledOnce()
    await button('关闭').trigger('click')
    confirmation.resolve('confirm')
    await request
    expect(mocks.taxSubmit).toHaveBeenCalledExactlyOnceWith(1, expect.objectContaining({ declarationDate: expect.any(String) }))
    expect(wrapper.vm.viewData.id).toBe(1)
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
  })

  test('a mismatched response cannot expose actions for another return', async () => {
    mocks.taxReturn.mockResolvedValueOnce({ data: { id: 9, status: '草稿' } })
    wrapper = mount(TaxReturns, { global })
    await flushPromises()
    await wrapper.vm.handleView(row(1))
    expect(wrapper.vm.viewDialogVisible).toBe(false)
    expect(wrapper.vm.viewData).toEqual({})
    expect(button('提交申报')).toBeUndefined()
  })

  test('a viewer without tax mutation permissions has no detail mutation buttons', async () => {
    wrapper = mount(TaxReturns, { global: { ...global, directives: { ...financeDirectives, permission: element => element.remove() } } })
    await flushPromises()
    await wrapper.vm.handleView(row(1))
    expect(wrapper.vm.viewData.id).toBe(1)
    expect(button('提交申报')).toBeUndefined()
    expect(button('删除')).toBeUndefined()
    expect(button('关闭')).toBeDefined()
  })
})
