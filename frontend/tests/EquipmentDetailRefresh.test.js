import { createPinia } from 'pinia'
import { shallowMount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import EquipmentDetail from '@/views/production/components/EquipmentDetail.vue'

const mocks = vi.hoisted(() => ({ detail: vi.fn(), health: vi.fn(), error: vi.fn() }))
vi.mock('@/api/modules/business/equipmentMonitoring', () => ({ equipmentMonitoringAPI: {
  getEquipmentDetail: mocks.detail,
  getEquipmentHealth: mocks.health,
} }))
vi.mock('element-plus/es/components/message/index', () => ({ ElMessage: { error: mocks.error } }))

let wrapper
beforeEach(() => {
  vi.clearAllMocks()
  mocks.detail.mockResolvedValue({ data: { id: 4, equipmentName: '更新后的设备' } })
  mocks.health.mockResolvedValue({ data: { score: 95 } })
  wrapper = shallowMount(EquipmentDetail, {
    props: { equipmentId: 4, initialData: { id: 4, equipmentName: '原设备' }, initialHealth: { score: 80 } },
    global: {
      plugins: [createPinia()], config: { warnHandler() {} }, directives: { permission() {} },
      stubs: { ElProgress: true, ElTable: true },
    },
  })
})
afterEach(() => wrapper?.unmount())

test('keeps successful equipment updates and explicitly reports a failed health refresh', async () => {
  mocks.health.mockRejectedValueOnce(new Error('健康数据服务不可用'))
  await wrapper.vm.refreshCurrentData()
  expect(wrapper.vm.equipment.equipmentName).toBe('更新后的设备')
  expect(wrapper.vm.healthData.score).toBe(80)
  expect(mocks.error).toHaveBeenCalledWith('设备数据未全部更新：健康数据服务不可用')
  expect(wrapper.vm.refreshing).toBe(false)
})

test('keeps health updates when the equipment detail request fails', async () => {
  mocks.detail.mockRejectedValueOnce(new Error('设备详情服务不可用'))
  await wrapper.vm.refreshCurrentData()
  expect(wrapper.vm.equipment.equipmentName).toBe('原设备')
  expect(wrapper.vm.healthData.score).toBe(95)
  expect(mocks.error).toHaveBeenCalledOnce()
})

test('a refresh completed after the dialog closes neither commits nor shows a stale error', async () => {
  let reject
  mocks.health.mockReturnValueOnce(new Promise((resolve, fail) => { reject = fail }))
  const request = wrapper.vm.refreshCurrentData()
  await wrapper.setProps({ active: false })
  reject(new Error('过期请求失败'))
  await request
  expect(wrapper.vm.equipment.equipmentName).toBe('原设备')
  expect(mocks.error).not.toHaveBeenCalled()
  expect(wrapper.vm.refreshing).toBe(false)
})
