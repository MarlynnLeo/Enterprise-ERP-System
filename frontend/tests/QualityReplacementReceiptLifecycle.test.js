import './helpers/registerBusinessTable'
import { mount, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import ReplacementOrders from '@/views/quality/ReplacementOrders.vue'
import { financeStubs, financeDirectives, clickButton, fillField } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), stats: vi.fn(), receive: vi.fn(), update: vi.fn(),
  error: vi.fn(), success: vi.fn(), allowed: true }))
vi.mock('@/api/afterSales', () => ({ replacementOrderApi: { getReplacementOrders: mocks.list,
  getReplacementOrderById: mocks.detail, getStatistics: mocks.stats,
  confirmReceipt: mocks.receive, updateReplacementOrder: mocks.update } }))
vi.mock('@/stores/dictionary', () => ({ useDictionaryStore: () => ({ getOptions: () => [] }) }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ hasPermission: () => mocks.allowed }) }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: mocks }))
const original = { id: 1, replacementNo: 'RP-1', materialName: '换货零件', quantity: '0.30', receivedQuantity: '0.10', status: 'partial' }
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b }); return { promise, resolve, reject } }
let wrapper;
const dialog = () => wrapper.get('[data-dialog="换货收货确认"]')
const submit = () => dialog().findAll('button').find(button => button.text() === '确认收货')
const open = async () => {
  wrapper = mount(ReplacementOrders, { global: { stubs: financeStubs, directives: financeDirectives } })
  await flushPromises()
  await wrapper.get('[data-column="换货单号"] [data-row="0"] span').trigger('click')
  await clickButton(wrapper, '收货确认')
}
beforeEach(() => {
  mocks.allowed = true
  mocks.list.mockReset().mockResolvedValue({ data: { items: [{ ...original }], total: 1 } })
  mocks.detail.mockReset().mockResolvedValue({ data: { ...original } })
  mocks.stats.mockReset().mockResolvedValue({ data: {} })
  mocks.receive.mockReset().mockResolvedValue({ data: { receivedQuantity: 0.3, status: 'completed' } })
  mocks.update.mockReset().mockResolvedValue({ data: {} })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => wrapper?.unmount())

describe('replacement receipt buttons and recovery', () => {
  test('opens from a real selected row, reloads current quantities and submits a fixed receipt snapshot only once', async () => {
    await open()
    expect(mocks.detail).toHaveBeenCalledWith(1)
    expect(dialog().get('[data-field="本次收货数量"] input').element.value).toBe('0.2')
    const pending = deferred()
    mocks.receive.mockReturnValueOnce(pending.promise)
    await submit().trigger('click')
    await submit().trigger('click')
    expect(mocks.receive).toHaveBeenCalledTimes(1)
    expect(mocks.receive).toHaveBeenCalledWith(1, expect.objectContaining({ receivedQuantity: 0.2, expectedReceivedQuantity: '0.10' }))
    expect(submit().element.disabled).toBe(true)
    pending.resolve({ data: { receivedQuantity: 0.3, status: 'completed' } })
    await flushPromises()
    expect(wrapper.find('[data-dialog="换货收货确认"]').exists()).toBe(false)
  })

  test('failed source read disables confirmation and reload allows a deliberate retry', async () => {
    mocks.detail.mockRejectedValueOnce(new Error('暂时断网'))
    await open()
    expect(submit().element.disabled).toBe(true)
    await submit().trigger('click')
    expect(mocks.receive).not.toHaveBeenCalled()
    await clickButton(dialog(), '重新加载收货信息')
    expect(submit().element.disabled).toBe(false)
  })

  test('stale completed source is not actionable even when the list still said partial', async () => {
    mocks.detail.mockResolvedValueOnce({ data: { ...original, receivedQuantity: 0.3, status: 'completed' } })
    await open()
    expect(dialog().text()).toContain('当前不可收货')
    expect(submit().element.disabled).toBe(true)
    expect(mocks.receive).not.toHaveBeenCalled()
  })

  test.each([['本次收货数量', '0.201'], ['本次收货数量', '0'], ['本次收货数量', '1'], ['实际到货日期', '2099-01-01'], ['实际到货日期', '2026-02-30']])(
    'invalid %s blocks the actual confirmation button (%s)', async (field, value) => {
      await open()
      await fillField(dialog(), field, value)
      await clickButton(dialog(), '确认收货')
      expect(mocks.receive).not.toHaveBeenCalled()
      expect(mocks.error).toHaveBeenCalled()
    })

  test('write failure preserves entered values; a 409 requires a fresh source read', async () => {
    await open()
    await fillField(dialog(), '本次收货数量', '0.1')
    mocks.receive.mockRejectedValueOnce({ response: { status: 409, data: { message: '已收货数量已变化' } } })
    await clickButton(dialog(), '确认收货')
    expect(dialog().get('[data-field="本次收货数量"] input').element.value).toBe('0.1')
    expect(submit().element.disabled).toBe(true)
    await submit().trigger('click')
    expect(mocks.receive).toHaveBeenCalledTimes(1)
    mocks.detail.mockResolvedValueOnce({ data: { ...original, receivedQuantity: '0.20' } })
    await clickButton(dialog(), '重新加载收货信息')
    await clickButton(dialog(), '确认收货')
    expect(mocks.receive).toHaveBeenLastCalledWith(1, expect.objectContaining({ receivedQuantity: 0.1, expectedReceivedQuantity: '0.20' }))
  })

  test('successful write stays closed if refreshing the list fails, so it cannot be resubmitted', async () => {
    await open()
    mocks.list.mockRejectedValueOnce(new Error('列表暂时不可用'))
    await clickButton(dialog(), '确认收货')
    expect(wrapper.find('[data-dialog="换货收货确认"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('重新加载换货单')
    await wrapper.vm.submitReceipt()
    expect(mocks.receive).toHaveBeenCalledTimes(1)
  })

  test('revoked update permission blocks an already opened confirmation', async () => {
    await open()
    mocks.allowed = false
    await clickButton(dialog(), '确认收货')
    expect(mocks.receive).not.toHaveBeenCalled()
  })
});
