import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import BomCompareDialog from '@/views/baseData/components/BomCompareDialog.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({ options: vi.fn(), detail: vi.fn(), error: vi.fn() }))
vi.mock('@/api', () => ({ bomApi: { getBom: mocks.detail } }))
vi.mock('@/utils/optionLoaders', () => ({ searchBomOptions: mocks.options, normalizeBomOption: value => value }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { warning: vi.fn(), error: mocks.error } }))
const deferred = () => {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
let wrapper
const open = async () => {
  wrapper = mount(BomCompareDialog, {
    props: { modelValue: true },
    global: { config: { warnHandler() {} }, components: { AppDialog }, directives: financeDirectives,
      stubs: { ...financeStubs, teleport: true, AppDialog: false,
        ElDialog: { props: ['modelValue'], template: '<section v-if="modelValue" data-dialog><slot/><slot name="footer"/></section>' },
      },
    },
  })
  await flushPromises()
}
beforeEach(() => {
  Object.values(mocks).forEach(mock => mock.mockReset())
  mocks.options.mockResolvedValue([{ id: 1 }, { id: 2 }])
  mocks.detail.mockImplementation(async id => ({ data: { id, productName: `产品${id}`, version: `V${id}`, details: [] } }))
})
afterEach(() => wrapper?.unmount())

test('BOM choices load before the dialog first opens', async () => {
  const pending = deferred()
  mocks.options.mockReturnValueOnce(pending.promise)
  await open()
  expect(wrapper.find('[data-dialog]').exists()).toBe(false)
  pending.resolve([{ id: 1 }, { id: 2 }])
  await flushPromises()
  expect(wrapper.find('[data-dialog]').exists()).toBe(true)
})

test.each(['resolve', 'reject'])('a prior comparison %s cannot replace a reopened comparison', async settle => {
  await open()
  wrapper.vm.selectedBomA = 1
  wrapper.vm.selectedBomB = 2
  const pending = deferred()
  mocks.detail.mockReturnValueOnce(pending.promise)
  const old = wrapper.vm.doCompare()
  await wrapper.setProps({ modelValue: false })
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  wrapper.vm.selectedBomA = 3
  wrapper.vm.selectedBomB = 4
  await wrapper.vm.doCompare()
  pending[settle](settle === 'resolve' ? { data: { id: 1, details: [] } } : new Error('旧请求失败'))
  await old
  expect(wrapper.vm.compareResult.bomA.id).toBe(3)
  expect(wrapper.vm.compareResult.bomB.id).toBe(4)
  expect(mocks.error).not.toHaveBeenCalled()
})
