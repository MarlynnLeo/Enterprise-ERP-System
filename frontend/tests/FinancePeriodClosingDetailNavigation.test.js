import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import PeriodClosing from '@/views/finance/gl/PeriodClosing.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({ items: vi.fn(), unposted: vi.fn(), error: vi.fn() }))
vi.mock('@/api', () => ({ financeApi: {
  periods: { getList: async () => ({ data: { periods: [] } }) },
  glClosing: { getUnpostedEntries: mocks.unposted }, getEntryItems: mocks.items
} }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }), useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@/views/finance/gl/entries/VoucherDetailModal.vue', () => ({ default: { template: '<div />' } }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error } }))
const global = {
  config: { warnHandler: () => {} }, components: { AppDialog }, directives: financeDirectives,
  stubs: { ...financeStubs, teleport: true, AppDialog: false,
    ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot name="header"/><slot/><slot name="footer"/></section>' }
  }
}
const rows = [1, 2, 3].map(id => ({ id, entryNumber: `JE-${id}`, dateValid: true, postingReady: true }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
const button = label => wrapper.findAll('button').find(item => item.text().trim() === label)
const open = async () => {
  wrapper = mount(PeriodClosing, { global })
  await flushPromises()
  wrapper.vm.selectedPeriodId = 1
  wrapper.vm.unpostedEntries = rows
  wrapper.vm.unpostedDialogVisible = true
}
beforeEach(() => {
  mocks.items.mockReset().mockImplementation(async id => ({ data: [{ accountCode: `100${id}`, accountName: `科目${id}`, description: `分录${id}`, debitAmount: id }] }))
  mocks.unposted.mockReset().mockResolvedValue({ data: { entries: rows } })
  mocks.error.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { wrapper?.unmount(); vi.restoreAllMocks() })

describe('period closing unposted voucher detail navigation', () => {
  test('a failed initial switch after closing cannot reveal old voucher lines or accept a superseded result', async () => {
    await open()
    await wrapper.vm.openEntryDetail(rows[0])
    await nextTick()
    wrapper.vm.entryDetailVisible = false
    await nextTick()
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('新凭证失败'))
    const old = wrapper.vm.openEntryDetail(rows[1])
    await wrapper.vm.openEntryDetail(rows[2])
    await nextTick()
    expect(wrapper.vm.entryDetailVisible).toBe(false)
    expect(wrapper.find('[data-dialog^="凭证明细："]').exists()).toBe(false)
    pending.resolve({ data: [{ accountName: '过期科目' }] })
    await old
    expect(wrapper.vm.currentEntry.id).toBe(1)
    expect(wrapper.vm.currentEntryItems[0].accountName).toBe('科目1')
    await wrapper.vm.openEntryDetail(rows[2])
    mocks.items.mockRejectedValueOnce(new Error('切换失败'))
    await wrapper.vm.openEntryDetail(rows[1])
    expect(wrapper.vm.entryDetailVisible).toBe(true)
    expect(wrapper.vm.currentEntry.id).toBe(3)
  })

  test('real previous/next buttons follow the current unposted list and its boundaries', async () => {
    await open()
    await wrapper.vm.openEntryDetail(rows[0])
    await nextTick()
    expect(button('上一条').element.disabled).toBe(true)
    expect(button('下一条').element.disabled).toBe(false)
    await button('下一条').trigger('click'); await flushPromises()
    expect(mocks.items).toHaveBeenLastCalledWith(2)
    expect(wrapper.get('[data-dialog="凭证明细：JE-2"]').text()).toContain('科目2')
    await button('下一条').trigger('click'); await flushPromises()
    expect(button('下一条').element.disabled).toBe(true)
    await button('上一条').trigger('click'); await flushPromises()
    expect(mocks.items).toHaveBeenLastCalledWith(2)
  })

  test.each(['resolve', 'reject'])('a closed request cannot overwrite a reopened voucher after an old %s', async settle => {
    await open()
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise)
    const old = wrapper.vm.openEntryDetail(rows[0])
    await nextTick()
    expect(wrapper.vm.entryDetailVisible).toBe(true)
    expect(wrapper.find('[data-dialog^="凭证明细："]').exists()).toBe(false)
    expect(wrapper.vm.currentEntryItems).toEqual([])
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    await wrapper.vm.openEntryDetail(rows[1])
    pending[settle](settle === 'resolve' ? { data: [{ accountName: '旧科目' }] } : new Error('旧请求失败'))
    await old
    expect(wrapper.vm.currentEntry.id).toBe(2)
    expect(wrapper.vm.currentEntryItems[0].accountName).toBe('科目2')
    expect(mocks.error).not.toHaveBeenCalled()
  })

  test('a late first detail cannot reopen the closed dialog', async () => {
    await open()
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.openEntryDetail(rows[0])
    await nextTick()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    pending.resolve({ data: [{ accountName: '旧科目' }] })
    await request
    expect(wrapper.vm.entryDetailVisible).toBe(false)
    expect(wrapper.vm.currentEntry).toBeNull()
    expect(wrapper.vm.currentEntryItems).toEqual([])
  })

  test('leaving a cached page invalidates pending voucher details', async () => {
    const shown = ref(true)
    wrapper = mount(defineComponent({ setup: () => () => h(KeepAlive, null, { default: () => shown.value ? h(PeriodClosing) : null }) }), { global })
    await flushPromises()
    const vm = wrapper.findComponent(PeriodClosing).vm
    vm.selectedPeriodId = 1; vm.unpostedEntries = rows; vm.unpostedDialogVisible = true
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise)
    const request = vm.openEntryDetail(rows[0])
    shown.value = false
    await nextTick()
    pending.resolve({ data: [{ accountName: '离页后的科目' }] })
    await request
    expect(vm.entryDetailVisible).toBe(false)
    expect(vm.currentEntryItems).toEqual([])
  })

  test.each(['refresh', 'close-parent', 'change-period'])('%s invalidates the child detail and its unfinished request', async action => {
    await open()
    const pending = deferred()
    mocks.items.mockReturnValueOnce(pending.promise)
    const request = wrapper.vm.openEntryDetail(rows[0])
    if (action === 'refresh') await wrapper.vm.fetchUnpostedEntries()
    if (action === 'close-parent') wrapper.vm.unpostedDialogVisible = false
    if (action === 'change-period') wrapper.vm.selectedPeriodId = 2
    await nextTick()
    pending.resolve({ data: [{ accountName: '旧科目' }] })
    await request
    expect(wrapper.vm.entryDetailVisible).toBe(false)
    expect(wrapper.vm.currentEntryItems).toEqual([])
  })

  test('posting operations lock navigation and reject a direct attempt to change the record', async () => {
    await open()
    await wrapper.vm.openEntryDetail(rows[0])
    wrapper.vm.batchPosting = true
    await nextTick()
    expect(button('下一条').element.disabled).toBe(true)
    await wrapper.vm.openEntryDetail(rows[1])
    expect(mocks.items).toHaveBeenCalledOnce()
    expect(wrapper.vm.currentEntry.id).toBe(1)
  })
})
