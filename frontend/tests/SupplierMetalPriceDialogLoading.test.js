import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import SupplierMetalPriceDialog from '@/views/baseData/components/SupplierMetalPriceDialog.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({ list: vi.fn(), detail: vi.fn(), create: vi.fn(), update: vi.fn(), warning: vi.fn(), error: vi.fn() }))
vi.mock('@/api/supplier', () => ({ supplierApi: {
  getSupplierMetalPriceSchemes: mocks.list, getSupplierMetalPriceScheme: mocks.detail,
  createSupplierMetalPriceScheme: mocks.create,
  updateSupplierMetalPriceScheme: mocks.update,
} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { warning: mocks.warning, error: mocks.error, success: vi.fn() } }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
const open = () => {
  wrapper = mount(SupplierMetalPriceDialog, {
    props: { modelValue: true, supplier: { id: 1, name: '供应商甲' } },
    global: {
      config: { warnHandler: () => {} }, components: { AppDialog }, directives: financeDirectives,
      stubs: { ...financeStubs, teleport: true, AppDialog: false,
        ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
      },
    },
  })
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.list.mockResolvedValue({ data: [{ id: 10 }] })
  mocks.detail.mockImplementation(async id => ({ data: { id: id * 10, name: `方案${id}`, bands: [], items: [] } }))
})
afterEach(() => wrapper?.unmount())

describe('supplier metal price dialog loading', () => {
  test('loaded prices render and save the same band and material fields', async () => {
    mocks.detail.mockResolvedValueOnce({ data: {
      id: 10, name: '铜报价', metalSymbol: 'COPPER', bandStep: 100, isEnabled: false,
      bands: [{ metalPriceMin: 60000, metalPriceMax: 60999, label: '铜档位' }],
      items: [{ materialId: 5, materialCode: 'CU-5', bandPrices: [{ label: '铜档位', unitPrice: 7.5 }] }],
    } })
    open()
    await flushPromises()
    expect(wrapper.vm.form).toMatchObject({ metalSymbol: 'COPPER', isEnabled: false, items: [{ materialCode: 'CU-5', bandPrices: [7.5] }] })
    await wrapper.vm.handleSave()
    expect(mocks.update).toHaveBeenCalledWith(1, 10, expect.objectContaining({
      metal_symbol: 'COPPER', is_enabled: false,
      bands: [expect.objectContaining({ metal_price_min: 60000, metal_price_max: 60999 })],
      items: [expect.objectContaining({ material_code: 'CU-5', band_prices: [7.5] })],
    }))
  })

  test('prepares the whole scheme before opening without relying on the open event', async () => {
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    open()
    await flushPromises()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
    expect(wrapper.find('.app-dialog__cancel-pending').exists()).toBe(true)
    pending.resolve({ data: { id: 10, name: '完整方案', bands: [], items: [] } })
    await flushPromises()
    expect(wrapper.find('[data-dialog]').exists()).toBe(true)
    expect(wrapper.vm.form.name).toBe('完整方案')
  })

  test.each(['resolve', 'reject'])('an older supplier %s cannot replace the current scheme', async settle => {
    const pending = deferred()
    mocks.detail.mockReturnValueOnce(pending.promise)
    open()
    await flushPromises()
    await wrapper.setProps({ supplier: { id: 2, name: '供应商乙' } })
    await flushPromises()
    pending[settle](settle === 'resolve' ? { data: { id: 10, name: '旧方案' } } : new Error('旧请求失败'))
    await flushPromises()
    expect(wrapper.vm.form.name).toBe('方案2')
    expect(wrapper.vm.loading).toBe(false)
    expect(mocks.warning).not.toHaveBeenCalled()
  })

  test('cancelling initial loading prevents its response from opening or loading another request', async () => {
    const pending = deferred()
    mocks.list.mockReturnValueOnce(pending.promise)
    open()
    await wrapper.get('.app-dialog__cancel-pending').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    await wrapper.setProps({ modelValue: false })
    pending.resolve({ data: [{ id: 10 }] })
    await flushPromises()
    expect(mocks.detail).not.toHaveBeenCalled()
    expect(wrapper.find('[data-dialog]').exists()).toBe(false)
  })
})
