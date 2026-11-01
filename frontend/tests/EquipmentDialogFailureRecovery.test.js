import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import AppDialog from '@/components/ui/AppDialog.vue'
import EquipmentMonitoring from '@/views/production/EquipmentMonitoring.vue'
import { financeDirectives, financeStubs } from './helpers/financeFormHarness'

const mocks = vi.hoisted(() => ({ detail: vi.fn(), realtime: vi.fn(), error: vi.fn() }))
vi.mock('@/api/modules/business/equipmentMonitoring', () => ({ equipmentMonitoringAPI: {
  getEquipmentList: async () => ({ data: { list: [], total: 0 } }),
  getStatistics: async () => ({ data: {} }), getEquipmentDetail: mocks.detail,
  getEquipmentHealth: async () => ({ data: { score: 90 } }),
  getEquipmentRealTimeData: mocks.realtime,
} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error } }))
const deferred = () => {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
const cases = [
  { method: 'viewDetail', request: 'detail', visible: 'detailDialogVisible', current: 'selectedEquipment', title: '设备详情' },
  { method: 'viewRealTimeData', request: 'realtime', visible: 'realTimeDialogVisible', current: 'realTimeEquipment', title: '实时数据监控' },
]
let wrapper
beforeEach(() => {
  mocks.detail.mockReset().mockImplementation(async id => ({ data: { id, equipmentName: `设备${id}` } }))
  mocks.realtime.mockReset().mockImplementation(async id => ({ data: { sourceId: id } }))
  mocks.error.mockReset()
  wrapper = mount(EquipmentMonitoring, {
    global: {
      config: { warnHandler() {} }, components: { AppDialog }, directives: financeDirectives,
      stubs: { ...financeStubs, AppDialog: false, teleport: true, BusinessTable: true,
        ElDialog: { props: ['modelValue', 'title'], template: '<section v-if="modelValue" :data-dialog="title"><slot/><slot name="footer"/></section>' },
        EquipmentDetail: { props: ['equipmentId'], template: '<p>设备{{ equipmentId }}</p>' },
        EquipmentRealTimeData: { props: ['equipmentId'], template: '<p>实时设备{{ equipmentId }}</p>' },
      },
    },
  })
})
afterEach(() => wrapper.unmount())

describe.each(cases)('$title failure recovery', page => {
  test('a failed reopen cannot present the previous closed equipment', async () => {
    await wrapper.vm[page.method]({ id: 1 })
    await flushPromises()
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(true)
    wrapper.vm[page.visible] = false
    await flushPromises()
    mocks[page.request].mockRejectedValueOnce(new Error('设备2加载失败'))
    await wrapper.vm[page.method]({ id: 2 })
    await flushPromises()
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  })

  test('two requests in a new session still keep the old closed equipment hidden after failure', async () => {
    await wrapper.vm[page.method]({ id: 1 })
    await flushPromises()
    wrapper.vm[page.visible] = false
    await flushPromises()
    const pending = deferred()
    mocks[page.request].mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('设备3加载失败'))
    const old = wrapper.vm[page.method]({ id: 2 })
    await wrapper.vm[page.method]({ id: 3 })
    await flushPromises()
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
    pending.resolve({ data: {} })
    await old
    await flushPromises()
    expect(wrapper.vm[page.visible]).toBe(false)
    expect(wrapper.find(`[data-dialog="${page.title}"]`).exists()).toBe(false)
  })

  test('failure while the equipment is already presented preserves that same dialog and record', async () => {
    await wrapper.vm[page.method]({ id: 1 })
    await flushPromises()
    const original = wrapper.get(`[data-dialog="${page.title}"]`).element
    mocks[page.request].mockRejectedValueOnce(new Error('切换失败'))
    await wrapper.vm[page.method]({ id: 2 })
    await flushPromises()
    expect(wrapper.vm[page.current].id).toBe(1)
    expect(wrapper.get(`[data-dialog="${page.title}"]`).element).toBe(original)
  })
})
